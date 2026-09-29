"""Updater checks using disposable repositories only; no network or user media."""

import asyncio
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from gallery import updater
from gallery.server import GalleryServer, _cors_middleware


class RepositoryUpdateTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="comfygallery-update-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.remote = self.root / "remote.git"
        self.source = self.root / "source"
        self.client = self.root / "client"
        self.git(self.root, "init", "--bare", str(self.remote))
        self.git(self.root, "init", "-b", "main", str(self.source))
        self.identity(self.source)
        (self.source / "example.txt").write_text("original", encoding="utf-8")
        (self.source / ".gitignore").write_text("cache/\nsettings.json\n", encoding="utf-8")
        self.git(self.source, "add", ".")
        self.git(self.source, "commit", "-m", "Initial")
        self.git(self.source, "remote", "add", "origin", str(self.remote))
        self.git(self.source, "push", "-u", "origin", "main")
        self.git(self.root, "clone", "--branch", "main", str(self.remote), str(self.client))
        self.identity(self.client)

    def git(self, cwd, *args):
        return subprocess.run(
            ["git", "-c", f"core.hooksPath={os.devnull}", *args], cwd=cwd, check=True,
            capture_output=True, text=True,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        ).stdout.strip()

    def identity(self, repo):
        self.git(repo, "config", "user.name", "Synthetic Test")
        self.git(repo, "config", "user.email", "test@example.invalid")
        self.git(repo, "config", "commit.gpgsign", "false")

    def publish(self):
        (self.source / "example.txt").write_text("updated", encoding="utf-8")
        self.git(self.source, "commit", "-am", "Update")
        self.git(self.source, "push")

    def test_update_and_already_current_preserve_ignored_settings(self):
        (self.client / "settings.json").write_text('{"synthetic": true}', encoding="utf-8")
        self.publish()
        result = updater.update_repository(self.client)
        self.assertEqual(result["status"], "updated")
        self.assertEqual((self.client / "example.txt").read_text(), "updated")
        self.assertEqual((self.client / "settings.json").read_text(), '{"synthetic": true}')
        self.assertEqual(updater.update_repository(self.client)["status"], "current")

    def test_local_edits_and_untracked_files_are_preserved(self):
        self.publish()
        original_head = self.git(self.client, "rev-parse", "HEAD")
        (self.client / "example.txt").write_text("local edit", encoding="utf-8")
        with self.assertRaisesRegex(updater.UpdateError, "local changes"):
            updater.update_repository(self.client)
        self.assertEqual((self.client / "example.txt").read_text(), "local edit")
        (self.client / "example.txt").write_text("original", encoding="utf-8")
        (self.client / "unsaved.txt").write_text("keep", encoding="utf-8")
        with self.assertRaisesRegex(updater.UpdateError, "local changes"):
            updater.update_repository(self.client)
        self.assertEqual(self.git(self.client, "rev-parse", "HEAD"), original_head)
        self.assertEqual((self.client / "unsaved.txt").read_text(), "keep")

    def test_update_cannot_overwrite_ignored_local_files(self):
        (self.client / "settings.json").write_text("local settings", encoding="utf-8")
        (self.source / "settings.json").write_text("remote settings", encoding="utf-8")
        self.git(self.source, "add", "-f", "settings.json")
        self.git(self.source, "commit", "-m", "Track settings")
        self.git(self.source, "push")
        with self.assertRaisesRegex(updater.UpdateError, "could not be applied safely"):
            updater.update_repository(self.client)
        self.assertEqual((self.client / "settings.json").read_text(), "local settings")

    def test_local_commits_are_not_rebased_or_reset(self):
        (self.client / "example.txt").write_text("local commit", encoding="utf-8")
        self.git(self.client, "commit", "-am", "Local")
        original_head = self.git(self.client, "rev-parse", "HEAD")
        self.publish()
        with self.assertRaisesRegex(updater.UpdateError, "local commits"):
            updater.update_repository(self.client)
        self.assertEqual(self.git(self.client, "rev-parse", "HEAD"), original_head)
        self.assertEqual((self.client / "example.txt").read_text(), "local commit")

    def test_detached_missing_upstream_and_nested_install(self):
        self.git(self.client, "checkout", "--detach")
        with self.assertRaisesRegex(updater.UpdateError, "pinned"):
            updater.update_repository(self.client)
        self.git(self.client, "checkout", "main")
        self.git(self.client, "branch", "--unset-upstream")
        with self.assertRaisesRegex(updater.UpdateError, "no update source"):
            updater.update_repository(self.client)
        nested = self.client / "nested"
        nested.mkdir()
        with self.assertRaisesRegex(updater.UpdateError, "not a separate Git"):
            updater.update_repository(nested)
        archive = self.root / "archive"
        archive.mkdir()
        with self.assertRaisesRegex(updater.UpdateError, "not a Git installation"):
            updater.update_repository(archive)

    def test_unreachable_remote_keeps_checkout(self):
        original_head = self.git(self.client, "rev-parse", "HEAD")
        self.git(self.client, "remote", "set-url", "origin", str(self.root / "missing.git"))
        with self.assertRaisesRegex(updater.UpdateError, "Could not download"):
            updater.update_repository(self.client)
        self.assertEqual(self.git(self.client, "rev-parse", "HEAD"), original_head)


class UpdateRouteTest(unittest.TestCase):
    def test_missing_git_timeout_and_concurrent_update(self):
        with patch.object(updater.subprocess, "run", side_effect=FileNotFoundError):
            with self.assertRaisesRegex(updater.UpdateError, "Git is not installed"):
                updater.update_repository(".")
        with patch.object(updater.subprocess, "run", side_effect=subprocess.TimeoutExpired("git", 90)):
            with self.assertRaisesRegex(updater.UpdateError, "timed out"):
                updater.update_repository(".")
        updater._lock.acquire()
        try:
            with self.assertRaisesRegex(updater.UpdateError, "already running"):
                updater.update_repository(".")
        finally:
            updater._lock.release()

    def test_only_deliberate_same_origin_requests_reach_updater(self):
        class Request:
            host = "127.0.0.1:8190"
            remote = "127.0.0.1"
            scheme = "http"
            headers = {}

        # Avoid constructing a server or reading any configured folders.
        server = object.__new__(GalleryServer)
        request = Request()
        with patch("gallery.server.update_repository", return_value={"status": "current"}) as update:
            for headers in ({}, {"X-ComfyGallery-Update": "1", "Origin": "https://elsewhere.invalid"},
                            {"X-ComfyGallery-Update": "1", "Origin": "http://[invalid"},
                            {"X-ComfyGallery-Update": "1", "Sec-Fetch-Site": "cross-site"}):
                request.headers = headers
                response = asyncio.run(server.api_update(request))
                self.assertEqual(response.status, 403)
            update.assert_not_called()
            request.headers = {"X-ComfyGallery-Update": "1", "Origin": "http://127.0.0.1:8190", "Sec-Fetch-Site": "same-origin"}
            response = asyncio.run(server.api_update(request))
            self.assertEqual(response.status, 200)
            self.assertEqual(json.loads(response.text)["status"], "current")
        with patch("gallery.server.update_repository", side_effect=updater.UpdateError("local changes", 409)):
            response = asyncio.run(server.api_update(request))
            self.assertEqual(response.status, 409)
            self.assertEqual(json.loads(response.text)["error"], "local changes")


class BrowserSecurityTest(unittest.TestCase):
    def test_cors_only_allows_required_same_machine_bridge_routes(self):
        class Request:
            remote = "127.0.0.1"
            host = "127.0.0.1:8190"
            scheme = "http"
            method = "OPTIONS"

            def __init__(self, path, origin):
                self.path = path
                self.headers = {"Origin": origin}

        middleware = _cors_middleware()
        blocked = asyncio.run(middleware(
            Request("/api/directories/delete", "https://malicious.invalid"),
            lambda request: None,
        ))
        self.assertEqual(blocked.status, 403)
        allowed = asyncio.run(middleware(
            Request("/api/shutdown", "http://localhost:8188"),
            lambda request: None,
        ))
        self.assertEqual(allowed.status, 204)
        self.assertEqual(allowed.headers["Access-Control-Allow-Origin"], "http://localhost:8188")


if __name__ == "__main__":
    unittest.main()

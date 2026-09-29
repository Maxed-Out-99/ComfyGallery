"""Safe folder mutation checks against temporary media roots."""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from gallery.server import GalleryConfig, GalleryServer


class Request:
    remote = "127.0.0.1"
    host = "127.0.0.1:8190"
    scheme = "http"

    def __init__(self, payload, headers=None):
        self.payload = payload
        self.headers = headers or {}

    async def json(self):
        return self.payload


class FolderActionsTest(unittest.TestCase):
    def test_rename_and_recursive_delete_are_confined_to_subfolders(self):
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary)
            root = parent / "media"
            root.mkdir()
            outside = parent / "outside.txt"
            outside.write_text("keep", encoding="utf-8")
            nested = root / "group" / "deep"
            nested.mkdir(parents=True)
            (nested / "image.png").write_bytes(b"image")

            server = GalleryServer(GalleryConfig(
                media_paths=[str(root)],
                cache_dir=str(parent / "cache"),
                settings_path=str(parent / "settings.json"),
            ))
            category = server.library.categories()[0]

            rename = asyncio.run(server.api_rename_directory(Request({
                "category": category, "path": "group", "name": "renamed",
            })))
            self.assertEqual(rename.status, 200)
            self.assertEqual(json.loads(rename.text)["path"], "renamed")
            self.assertTrue((root / "renamed" / "deep" / "image.png").exists())
            invalid_name = asyncio.run(server.api_rename_directory(Request({
                "category": category, "path": "renamed", "name": "../outside",
            })))
            self.assertEqual(invalid_name.status, 400)
            (root / "another").mkdir()
            conflict = asyncio.run(server.api_rename_directory(Request({
                "category": category, "path": "renamed", "name": "another",
            })))
            self.assertEqual(conflict.status, 409)

            for path in ("", "../outside", "renamed/../renamed"):
                denied = asyncio.run(server.api_delete_directory(Request({
                    "category": category, "path": path,
                })))
                self.assertEqual(denied.status, 404)
            self.assertTrue(outside.exists())

            blocked = asyncio.run(server.api_delete_directory(Request({
                "category": category, "path": "renamed",
            }, {"Origin": "https://malicious.invalid"})))
            self.assertEqual(blocked.status, 403)
            self.assertTrue((root / "renamed").exists())

            deleted = asyncio.run(server.api_delete_directory(Request({
                "category": category, "path": "renamed",
            })))
            self.assertEqual(deleted.status, 200)
            self.assertFalse((root / "renamed").exists())
            self.assertTrue(root.exists())
            self.assertTrue(outside.exists())


if __name__ == "__main__":
    unittest.main()

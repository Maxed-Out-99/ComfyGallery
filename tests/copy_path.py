"""Copy As Path only exposes existing media in synthetic roots to local clients."""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from gallery.server import GalleryConfig, GalleryServer


class Request:
    def __init__(self, category, path, remote="127.0.0.1", headers=None):
        self.query = {"category": category, "path": path}
        self.remote = remote
        self.headers = headers or {}
        self.host = "127.0.0.1:8190"
        self.scheme = "http"


class CopyPathTest(unittest.TestCase):
    def test_resolves_only_local_media(self):
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary)
            root = parent / "media"
            root.mkdir()
            media = root / "sample.png"
            media.write_bytes(b"synthetic")
            outside = parent / "outside.png"
            outside.write_bytes(b"synthetic")
            server = GalleryServer(GalleryConfig(
                media_paths=[str(root)],
                cache_dir=str(parent / "cache"),
                settings_path=str(parent / "settings.json"),
            ))
            category = server.library.categories()[0]

            response = asyncio.run(server.api_path(Request(category, "sample.png")))
            self.assertEqual(response.status, 200)
            self.assertEqual(json.loads(response.text)["path"], str(media.resolve()))
            self.assertEqual(response.headers["Cache-Control"], "no-store")

            for path in ("missing.png", "../outside.png"):
                response = asyncio.run(server.api_path(Request(category, path)))
                self.assertEqual(response.status, 404)
            response = asyncio.run(server.api_path(Request(category, "sample.png", remote="192.0.2.1")))
            self.assertEqual(response.status, 403)
            response = asyncio.run(server.api_path(Request(
                category, "sample.png", headers={"Origin": "https://malicious.invalid"},
            )))
            self.assertEqual(response.status, 403)


if __name__ == "__main__":
    unittest.main()

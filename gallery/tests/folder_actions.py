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
    def test_root_aliases_preserve_category_keys_and_paths(self):
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary)
            built_in = parent / "output"
            custom = parent / "custom"
            built_in.mkdir()
            custom.mkdir()
            settings_path = parent / "settings.json"
            settings_path.write_text(json.dumps({
                "version": 1,
                "folders": [{"path": str(custom), "label": "Original"}],
            }), encoding="utf-8")
            config = GalleryConfig(
                media_paths=[str(built_in)],
                cache_dir=str(parent / "cache"),
                settings_path=str(settings_path),
            )
            server = GalleryServer(config)
            expected_paths = server.library.roots.copy()
            expected_names = ["output", "Original"]
            self.assertEqual(list(expected_paths), expected_names)

            for name in expected_names:
                response = asyncio.run(server.api_rename_folder(Request({
                    "name": name, "label": "  Favorite folders  ",
                })))
                self.assertEqual(response.status, 200)
                updated = json.loads(response.text)["config"]
                self.assertEqual(updated["categories"], expected_names)
                self.assertEqual(
                    [(root["name"], root["path"], root["custom"]) for root in updated["roots"]],
                    [(key, path, key == "Original") for key, path in expected_paths.items()],
                )
                display_names = {root["name"]: root["label"] for root in updated["roots"]}
                self.assertEqual(display_names[name], "Favorite folders")

            reloaded = GalleryServer(config)
            self.assertEqual(reloaded.library.roots, expected_paths)
            self.assertEqual(reloaded.library.labels, dict.fromkeys(expected_names, "Favorite folders"))
            removed = asyncio.run(reloaded.api_remove_folder(Request({"name": "Original"})))
            self.assertEqual(removed.status, 200)
            self.assertTrue(custom.is_dir())
            reloaded = GalleryServer(config)
            self.assertEqual(reloaded.library.categories(), ["output"])
            self.assertEqual(reloaded.library.labels["output"], "Favorite folders")
            self.assertEqual(list(reloaded.settings.folder_labels.values()), ["Favorite folders"])

    def test_root_alias_validation_and_failed_save(self):
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary)
            root = parent / "media"
            root.mkdir()
            settings_path = parent / "settings.json"
            server = GalleryServer(GalleryConfig(
                media_paths=[str(root)],
                cache_dir=str(parent / "cache"),
                settings_path=str(settings_path),
            ))
            category = server.library.categories()[0]
            valid = {"name": category, "label": "Favorite folder"}
            cases = [
                (Request(valid, {"Origin": "https://other.invalid"}), 403),
                (Request({**valid, "label": "   "}), 400),
                (Request({**valid, "label": []}), 400),
                (Request({**valid, "name": "missing"}), 404),
            ]
            for request, status in cases:
                with self.subTest(status=status, payload=request.payload):
                    self.assertEqual(asyncio.run(server.api_rename_folder(request)).status, status)
            self.assertFalse(settings_path.exists())

            settings_path.mkdir()  # A directory cannot be replaced by the settings file.
            response = asyncio.run(server.api_rename_folder(Request(valid)))
            self.assertEqual(response.status, 500)
            self.assertEqual(server.library.labels[category], "Media")
            self.assertFalse(server.settings.folder_labels)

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

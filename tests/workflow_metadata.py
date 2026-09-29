"""Small synthetic images only; no app, server, browser, or user media."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

from PIL import Image, PngImagePlugin

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("gallery_metadata", ROOT / "gallery" / "metadata.py")
metadata = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metadata)


class WorkflowMetadataTests(unittest.TestCase):
    def test_workflow_round_trip(self):
        workflow = {"nodes": [{"id": 1, "type": "KSampler"}], "links": []}
        prompt = {"1": {"class_type": "KSampler", "inputs": {"steps": 20}}}
        with tempfile.TemporaryDirectory(prefix="comfygallery-metadata-") as directory:
            for extension in ("png", "webp", "jpg"):
                with self.subTest(extension=extension):
                    target = Path(directory) / ("synthetic." + extension)
                    image = Image.new("RGB", (2, 2), "black")
                    if extension == "png":
                        info = PngImagePlugin.PngInfo()
                        info.add_text("workflow", json.dumps(workflow))
                        info.add_text("prompt", json.dumps(prompt))
                        image.save(target, pnginfo=info)
                    else:
                        exif = Image.Exif()
                        exif[0x010F] = "workflow:" + json.dumps(workflow)
                        exif[0x0110] = "prompt:" + json.dumps(prompt)
                        image.save(target, exif=exif)
                    self.assertEqual(metadata.get_workflow(target), workflow)
                    self.assertTrue(metadata.build_metadata(target)["has_prompt"])

    def test_plain_image_has_no_workflow(self):
        with tempfile.TemporaryDirectory(prefix="comfygallery-metadata-") as directory:
            target = Path(directory) / "plain.png"
            Image.new("RGB", (2, 2)).save(target)
            self.assertIsNone(metadata.get_workflow(target))


if __name__ == "__main__":
    unittest.main()

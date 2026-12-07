"""Synthetic media only; no app, server, browser, or user media."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from PIL import Image, PngImagePlugin
import imageio_ffmpeg

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("gallery_metadata", ROOT / "gallery" / "metadata.py")
metadata = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metadata)


class WorkflowMetadataTests(unittest.TestCase):
    def make_video(self, directory, extension, tags):
        target = Path(directory) / ("synthetic." + extension)
        command = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-v", "error",
                   "-f", "lavfi", "-i", "color=c=black:s=16x16:r=1",
                   "-frames:v", "1", "-c:v", "libvpx-vp9" if extension == "webm" else "mpeg4"]
        if extension != "webm":
            command += ["-movflags", "use_metadata_tags"]
        for key, value in tags.items():
            command += ["-metadata", f"{key}={value}"]
        subprocess.run(command + [str(target)], check=True, capture_output=True, timeout=30,
                       creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        return target

    def test_video_workflow_round_trip(self):
        workflow = {"nodes": [{"id": 1, "type": "SyntheticTest",
                               "title": "Unicode café; # = \\ and\na newline"}], "links": []}
        prompt = {"1": {"class_type": "KSampler", "inputs": {"steps": 23}}}
        with tempfile.TemporaryDirectory(prefix="comfygallery-video-metadata-") as directory:
            for extension in ("mp4", "webm", "mov"):
                for storage in ("tags", "comment", "string-comment"):
                    with self.subTest(extension=extension, storage=storage):
                        fields = {"workflow": json.dumps(workflow), "prompt": json.dumps(prompt)}
                        tags = fields if storage == "tags" else {"comment": json.dumps(
                            fields if storage == "string-comment" else {"workflow": workflow, "prompt": prompt})}
                        target = self.make_video(directory, extension, tags)
                        self.assertEqual(metadata.get_workflow(target), workflow)
                        result = metadata.build_metadata(target)
                        self.assertTrue(result["has_workflow"])
                        self.assertTrue(result["has_prompt"])
                        self.assertEqual(result["steps"], 23)

    def test_video_missing_or_invalid_metadata(self):
        with tempfile.TemporaryDirectory(prefix="comfygallery-video-metadata-") as directory:
            for tags in ({}, {"workflow": "invalid", "comment": "not JSON"},
                         {"comment": "[]"}, {"prompt": '{"1": {}}'}):
                with self.subTest(tags=tags):
                    target = self.make_video(directory, "mp4", tags)
                    self.assertIsNone(metadata.get_workflow(target))
                    self.assertFalse(metadata.build_metadata(target)["has_workflow"])
            target.write_bytes(b"synthetic invalid video")
            self.assertIsNone(metadata.get_workflow(target))
            self.assertFalse(metadata.build_metadata(target)["has_prompt"])

    def test_video_direct_tags_take_precedence(self):
        workflow = {"nodes": [], "links": []}
        with tempfile.TemporaryDirectory(prefix="comfygallery-video-metadata-") as directory:
            target = self.make_video(directory, "mp4", {
                "workflow": json.dumps(workflow),
                "comment": json.dumps({"workflow": {"nodes": [{"id": 99}]}}),
            })
            self.assertEqual(metadata.get_workflow(target), workflow)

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

    def test_linked_prompts_from_video_execution_graph(self):
        prompt = {
            "1": {"class_type": "CLIPTextEncode", "inputs": {"text": "Disconnected text"}},
            "2": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": "First line\nSecond line"}},
            "3": {"class_type": "StringConcatenate", "inputs": {
                "string_a": ["2", 0], "string_b": "Last line", "delimiter": ", ",
            }},
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": ["3", 0]}},
            "5": {"class_type": "Krea2PromptWeight", "inputs": {"text": ["6", 0]}},
            "6": {"class_type": "PrimitiveString", "inputs": {"value": "Extra limbs"}},
            "7": {"class_type": "CFGGuider", "inputs": {"positive": ["4", 0], "negative": ["5", 1]}},
            "8": {"class_type": "SamplerCustomAdvanced", "inputs": {"guider": ["7", 0]}},
        }
        with tempfile.TemporaryDirectory(prefix="comfygallery-video-prompt-") as directory:
            target = self.make_video(directory, "mp4", {"comment": json.dumps({"prompt": prompt})})
            result = metadata.build_metadata(target)
        self.assertEqual(result["prompt"], "First line\nSecond line, Last line")
        self.assertEqual(result["negative_prompt"], "Extra limbs")
        self.assertFalse(result["prompt_unresolved"])
        self.assertFalse(result["negative_prompt_unresolved"])

    def test_linked_prompts_from_workflow_only_png(self):
        workflow = {
            "nodes": [
                {"id": 1, "type": "PrimitiveStringMultiline", "widgets_values": ["A lighthouse"]},
                {"id": 2, "type": "StringConcatenate", "widgets_values": ["Stale widget", "after dark", " "],
                 "inputs": [{"name": "string_a", "link": 10}]},
                {"id": 3, "type": "CLIPTextEncode", "widgets_values": [""],
                 "inputs": [{"name": "clip"}, {"name": "text", "link": 11}]},
                {"id": 4, "type": "Krea2PromptWeight", "widgets_values": ["Blurry (edges:2)", 1]},
                {"id": 5, "type": "KSampler", "inputs": [
                    {"name": "model"}, {"name": "positive", "link": 12}, {"name": "negative", "link": 13},
                ]},
            ],
            "links": [
                [10, 1, 0, 2, 0, "STRING"],
                {"id": 11, "origin_id": 2, "origin_slot": 0, "target_id": 3, "target_slot": 1},
                [12, 3, 0, 5, 1, "CONDITIONING"],
                [13, 4, 1, 5, 2, "CONDITIONING"],
            ],
        }
        with tempfile.TemporaryDirectory(prefix="comfygallery-workflow-prompt-") as directory:
            target = Path(directory) / "synthetic.png"
            info = PngImagePlugin.PngInfo()
            info.add_text("workflow", json.dumps(workflow))
            Image.new("RGB", (2, 2)).save(target, pnginfo=info)
            result = metadata.build_metadata(target)
            self.assertTrue(result["has_workflow"])
            self.assertFalse(result["has_prompt"])
            self.assertEqual(result["prompt"], "A lighthouse after dark")
            self.assertEqual(result["negative_prompt"], "Blurry (edges:2)")

            image_only = {
                "1": {"class_type": "LoadImage", "inputs": {"image": "synthetic.png"}},
                "2": {"class_type": "SaveImage", "inputs": {"images": ["1", 0]}},
            }
            result = metadata.extract_prompt_metadata(image_only, workflow)
            self.assertIsNone(result["prompt"])
            self.assertIsNone(result["negative_prompt"])

            executed = {
                "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "Executed text"}},
                "5": {"class_type": "KSampler", "inputs": {"positive": ["3", 0], "negative": ["99", 0]}},
            }
            info.add_text("prompt", json.dumps(executed))
            Image.new("RGB", (2, 2)).save(target, pnginfo=info)
            result = metadata.build_metadata(target)
        self.assertEqual(result["prompt"], "Executed text")
        self.assertIsNone(result["negative_prompt"])
        self.assertTrue(result["negative_prompt_unresolved"])

    def test_unknown_nodes_cycles_and_ambiguous_paths(self):
        prompt = {
            "1": {"class_type": "KSampler", "inputs": {"positive": ["2", 0], "negative": ["3", 0]}},
            "2": {"class_type": "CLIPTextEncode", "inputs": {"text": ["4", 0]}},
            "3": {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
            "4": {"class_type": "RandomText", "inputs": {"text": "May never be used"}},
            "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "Disconnected"}},
        }
        unknown = metadata.extract_prompt_metadata(prompt)
        self.assertIsNone(unknown["prompt"])
        self.assertTrue(unknown["prompt_unresolved"])
        self.assertFalse(unknown["negative_prompt_unresolved"])

        prompt["4"] = {"class_type": "StringConcatenate", "inputs": {"string_a": ["4", 0], "string_b": "cycle"}}
        self.assertTrue(metadata.extract_prompt_metadata(prompt)["prompt_unresolved"])
        prompt["2"]["inputs"]["text"] = "First sampler"
        prompt["6"] = {"class_type": "KSampler", "inputs": {"positive": ["5", 0]}}
        self.assertTrue(metadata.extract_prompt_metadata(prompt)["prompt_unresolved"])

        del prompt["1"], prompt["6"]
        result = metadata.extract_prompt_metadata(prompt)
        self.assertIsNone(result["prompt"])
        self.assertIsNone(result["negative_prompt"])


if __name__ == "__main__":
    unittest.main()

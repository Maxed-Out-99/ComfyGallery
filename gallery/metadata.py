"""Extraction of ComfyUI workflow/prompt metadata embedded in media."""

import json
from pathlib import Path

import av

from PIL import Image


def read_image_text_fields(full_path):
    try:
        with Image.open(full_path) as image:
            text_data = {}
            image_text = getattr(image, "text", None)
            if isinstance(image_text, dict):
                text_data.update(image_text)
            image_info = getattr(image, "info", None)
            if isinstance(image_info, dict):
                for key, value in image_info.items():
                    if isinstance(value, str) and key not in text_data:
                        text_data[key] = value
            # WebP/JPEG encoders can store workflow/prompt JSON in EXIF string
            # fields instead of PNG text chunks. Read the explicit prefixes;
            # do not treat arbitrary camera metadata as a workflow.
            try:
                for value in image.getexif().values():
                    if isinstance(value, bytes):
                        if value.startswith(b"ASCII\x00\x00\x00"):
                            value = value[8:]
                        value = value.decode("utf-8", errors="replace").strip("\x00")
                    if not isinstance(value, str):
                        continue
                    for field in ("workflow", "prompt"):
                        prefix = field + ":"
                        if value.startswith(prefix) and field not in text_data:
                            text_data[field] = value[len(prefix):].strip()
            except Exception:
                pass  # Invalid EXIF must not discard valid PNG text fields.
            return text_data
    except Exception:
        return {}


def parse_json_field(value):
    if not value or not isinstance(value, str):
        return None
    try:
        return json.loads(value)
    except Exception:
        return None


def read_video_text_fields(full_path):
    """Read container tags without decoding frames or loading the whole video."""
    try:
        with av.open(str(full_path), mode="r") as container:
            # Some muxers put metadata on the video stream instead. Container
            # tags take precedence; Matroska/WebM commonly uppercases keys.
            tags = {str(key).lower(): value for key, value in container.metadata.items()}
            for stream in container.streams.video:
                for key, value in stream.metadata.items():
                    tags.setdefault(str(key).lower(), value)
    except (av.FFmpegError, OSError, ValueError):
        return {}

    fields = {key: tags[key] for key in ("workflow", "prompt") if key in tags}
    # ComfyUI video writers can store a JSON metadata object in the comment
    # tag, while VideoHelperSuite writes workflow/prompt as separate tags.
    comment = parse_json_field(tags.get("comment"))
    if isinstance(comment, dict):
        for key in ("workflow", "prompt"):
            if key in comment and not parse_json_field(fields.get(key)):
                value = comment[key]
                fields[key] = value if isinstance(value, str) else json.dumps(value)
    return fields


def read_media_text_fields(full_path):
    if Path(full_path).suffix.lower() in {".mp4", ".webm", ".mov"}:
        return read_video_text_fields(full_path)
    return read_image_text_fields(full_path)


def normalize_prompt_nodes(prompt_data):
    nodes = {}
    if isinstance(prompt_data, dict):
        if "nodes" in prompt_data:
            raw_nodes = prompt_data.get("nodes")
            if isinstance(raw_nodes, dict):
                nodes = raw_nodes
            elif isinstance(raw_nodes, list):
                for node in raw_nodes:
                    if not isinstance(node, dict):
                        continue
                    node_id = node.get("id")
                    if node_id is None:
                        continue
                    nodes[str(node_id)] = node
        else:
            nodes = prompt_data
    return nodes


def get_node_inputs(node):
    if not isinstance(node, dict):
        return {}
    inputs = node.get("inputs")
    if isinstance(inputs, dict):
        return inputs
    return {}


STRING_NODES = {"primitivestring", "primitivestringmultiline"}
CONDITIONING_PASSTHROUGH = {
    "conditioningsetarea", "conditioningsetmask", "conditioningsettimesteprange",
    "fluxguidance", "fluxdisableguidance",
}
MAX_TRACE_DEPTH = 64
MAX_PROMPT_LENGTH = 256_000


def node_type(node):
    return str(node.get("class_type") or node.get("type") or "").lower()


def widget_names(kind):
    if kind in STRING_NODES:
        return ("value",)
    if kind == "stringconcatenate":
        return ("string_a", "string_b", "delimiter")
    if kind in {"cliptextencode", "krea2promptweight"}:
        return ("text",)
    return ()


def workflow_prompt_nodes(workflow):
    """Read the saved editor graph's links and known widget layouts."""
    if not isinstance(workflow, dict) or not isinstance(workflow.get("nodes"), list):
        return {}
    links = {}
    raw_links = workflow.get("links")
    for link in raw_links if isinstance(raw_links, list) else []:
        if isinstance(link, list) and len(link) >= 6:
            link_id, origin_id, origin_slot, target_id, target_slot, _ = link[:6]
        elif isinstance(link, dict):
            link_id, origin_id, origin_slot, target_id, target_slot = (
                link.get(key) for key in ("id", "origin_id", "origin_slot", "target_id", "target_slot")
            )
        else:
            continue
        if type(target_slot) is int:
            links[str(link_id), str(target_id), target_slot] = [origin_id, origin_slot]

    nodes = {}
    for node_id, node in normalize_prompt_nodes(workflow).items():
        kind = node_type(node)
        widgets = node.get("widgets_values")
        inputs = dict(zip(widget_names(kind), widgets)) if isinstance(widgets, list) else {}
        slots = node.get("inputs")
        for index, slot in enumerate(slots if isinstance(slots, list) else []):
            if isinstance(slot, dict) and isinstance(slot.get("name"), str) and slot.get("link") is not None:
                # A wire overrides the saved widget, even when its source is missing.
                inputs[slot["name"]] = links.get((str(slot["link"]), node_id, index), [])
        nodes[node_id] = {"class_type": kind, "inputs": inputs}
    return nodes


class PromptTrace:
    def __init__(self, nodes):
        self.nodes = nodes
        self.text_cache = {}

    def linked_node(self, link, *, legacy_id=False):
        if legacy_id and isinstance(link, str):
            link = [link, 0]
        if (isinstance(link, (tuple, list)) and len(link) == 2
                and type(link[0]) in (str, int) and type(link[1]) is int):
            node_id, output = str(link[0]), link[1]
            node = self.nodes.get(node_id)
            if isinstance(node, dict):
                return node_id, output, node
        return None, None, {}

    def text(self, value, depth=0):
        if isinstance(value, str):
            return value if len(value) <= MAX_PROMPT_LENGTH else None
        if depth >= MAX_TRACE_DEPTH:
            return None
        node_id, output, node = self.linked_node(value)
        if output != 0:
            return None
        key = (node_id, depth)
        if key not in self.text_cache:
            inputs = get_node_inputs(node)
            result = None
            kind = node_type(node)
            if kind in STRING_NODES:
                result = self.text(inputs.get("value"), depth + 1)
            elif kind == "stringconcatenate":
                first = self.text(inputs.get("string_a"), depth + 1)
                second = self.text(inputs.get("string_b"), depth + 1)
                delimiter = self.text(inputs.get("delimiter", ""), depth + 1)
                if None not in (first, second, delimiter) and len(first) + len(second) + len(delimiter) <= MAX_PROMPT_LENGTH:
                    result = delimiter.join((first, second))
            self.text_cache[key] = result
        return self.text_cache[key]

    def conditioning(self, link, depth=0):
        if depth >= MAX_TRACE_DEPTH:
            return None
        _, output, node = self.linked_node(link, legacy_id=True)
        inputs = get_node_inputs(node)
        kind = node_type(node)
        if (output == 0 and "cliptextencode" in kind) or (output == 1 and kind == "krea2promptweight"):
            for name in ("text", "prompt", "string"):
                if name in inputs:
                    return self.text(inputs[name])
        if output == 0 and kind == "conditioningzeroout":
            return ""
        if output == 0 and kind in CONDITIONING_PASSTHROUGH:
            return self.conditioning(inputs.get("conditioning"), depth + 1)
        if output in (0, 1) and kind == "controlnetapplyadvanced":
            return self.conditioning(inputs.get(("positive", "negative")[output]), depth + 1)
        return None


def sampler_prompt_links(trace):
    links = {"positive": [], "negative": []}
    for node in trace.nodes.values():
        if not isinstance(node, dict):
            continue
        kind = node_type(node)
        inputs = get_node_inputs(node)
        if kind == "samplercustomadvanced":
            _, output, guider = trace.linked_node(inputs.get("guider"))
            if output != 0 or node_type(guider) not in {"basicguider", "cfgguider"}:
                if "guider" in inputs:
                    links["positive"].append(None)
                continue
            inputs = get_node_inputs(guider)
            if node_type(guider) == "basicguider":
                inputs = {"positive": inputs.get("conditioning")}
        elif "ksampler" not in kind and kind != "samplercustom":
            continue
        for role in links:
            if role in inputs:
                links[role].append(inputs[role])
    return links


def extract_prompt_metadata(prompt_data, workflow=None):
    metadata = {
        "model": None,
        "sampler": None,
        "scheduler": None,
        "steps": None,
        "cfg": None,
        "seed": None,
        "width": None,
        "height": None,
        "prompt": None,
        "negative_prompt": None,
        "prompt_unresolved": False,
        "negative_prompt_unresolved": False,
    }
    nodes = normalize_prompt_nodes(prompt_data)
    for node in nodes.values():
        if not isinstance(node, dict):
            continue
        class_type_lower = node_type(node)
        inputs = get_node_inputs(node)

        if metadata["width"] is None or metadata["height"] is None:
            width = inputs.get("width")
            height = inputs.get("height")
            if width is not None and height is not None:
                metadata["width"] = width
                metadata["height"] = height

        if metadata["model"] is None:
            for key in ("ckpt_name", "checkpoint", "model_name", "model"):
                value = inputs.get(key)
                if isinstance(value, str) and value:
                    metadata["model"] = value
                    break

        if "ksampler" in class_type_lower:
            if metadata["sampler"] is None:
                sampler = inputs.get("sampler_name")
                if isinstance(sampler, str) and sampler:
                    metadata["sampler"] = sampler
            if metadata["scheduler"] is None:
                scheduler = inputs.get("scheduler")
                if isinstance(scheduler, str) and scheduler:
                    metadata["scheduler"] = scheduler
            if metadata["steps"] is None:
                metadata["steps"] = inputs.get("steps")
            if metadata["cfg"] is None:
                metadata["cfg"] = inputs.get("cfg")
            if metadata["seed"] is None:
                    metadata["seed"] = inputs.get("seed") or inputs.get("noise_seed")

    # The execution graph takes precedence over editor widgets, which may
    # contain queued defaults or text from disconnected nodes.
    if not any(isinstance(node, dict) and node_type(node) for node in nodes.values()):
        nodes = workflow_prompt_nodes(workflow)
    trace = PromptTrace(nodes)
    links = sampler_prompt_links(trace)

    for role, field in (("positive", "prompt"), ("negative", "negative_prompt")):
        if not links[role]:
            continue
        texts = {trace.conditioning(link) for link in links[role]}
        if len(texts) == 1 and None not in texts:
            metadata[field] = texts.pop()
        else:
            metadata[field + "_unresolved"] = True

    return metadata


def get_workflow(full_path):
    """The raw workflow JSON embedded in the file, or None."""
    text_fields = read_media_text_fields(full_path)
    return parse_json_field(text_fields.get("workflow"))


def build_metadata(full_path):
    """Generation metadata plus workflow/prompt availability flags."""
    text_fields = read_media_text_fields(full_path)
    workflow = parse_json_field(text_fields.get("workflow"))
    prompt = parse_json_field(text_fields.get("prompt"))
    metadata = extract_prompt_metadata(prompt, workflow)
    metadata["has_workflow"] = bool(workflow)
    metadata["has_prompt"] = bool(prompt)
    return metadata

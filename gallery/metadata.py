"""Extraction of ComfyUI workflow/prompt metadata embedded in images."""

import json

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


def extract_text_from_node(node):
    inputs = get_node_inputs(node)
    for key in ("text", "prompt", "string"):
        value = inputs.get(key)
        if isinstance(value, str) and value:
            return value
    return None


def get_linked_node_id(link):
    if isinstance(link, (list, tuple)) and link:
        return str(link[0])
    if isinstance(link, str):
        return str(link)
    return None


def extract_prompt_metadata(prompt_data):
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
    }
    nodes = normalize_prompt_nodes(prompt_data)
    if not nodes:
        return metadata

    clip_texts = []
    for node in nodes.values():
        if not isinstance(node, dict):
            continue
        class_type = node.get("class_type") or node.get("type") or ""
        class_type_lower = str(class_type).lower()
        inputs = get_node_inputs(node)

        if "cliptextencode" in class_type_lower:
            text_value = extract_text_from_node(node)
            if text_value:
                clip_texts.append(text_value)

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

            if metadata["prompt"] is None:
                node_id = get_linked_node_id(inputs.get("positive"))
                if node_id and node_id in nodes:
                    text_value = extract_text_from_node(nodes.get(node_id))
                    if text_value:
                        metadata["prompt"] = text_value
            if metadata["negative_prompt"] is None:
                node_id = get_linked_node_id(inputs.get("negative"))
                if node_id and node_id in nodes:
                    text_value = extract_text_from_node(nodes.get(node_id))
                    if text_value:
                        metadata["negative_prompt"] = text_value

    if metadata["prompt"] is None and clip_texts:
        metadata["prompt"] = clip_texts[0]
    if metadata["negative_prompt"] is None and len(clip_texts) > 1:
        metadata["negative_prompt"] = clip_texts[1]

    return metadata


def get_workflow(full_path):
    """The raw workflow JSON embedded in the file, or None."""
    text_fields = read_image_text_fields(full_path)
    return parse_json_field(text_fields.get("workflow"))


def build_metadata(full_path):
    """Generation metadata plus workflow/prompt availability flags."""
    text_fields = read_image_text_fields(full_path)
    workflow = parse_json_field(text_fields.get("workflow"))
    prompt = parse_json_field(text_fields.get("prompt"))
    metadata = extract_prompt_metadata(prompt)
    metadata["has_workflow"] = bool(workflow)
    metadata["has_prompt"] = bool(prompt)
    return metadata

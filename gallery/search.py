"""Filename and embedded-workflow search across all media roots."""

from .media import file_info, is_video_extension
from .metadata import parse_json_field, read_image_text_fields

MAX_MATCHES_PER_FILE = 8
MATCH_SNIPPET_LENGTH = 160


def _filename_matches(name, terms):
    lowered = name.lower()
    return all(term in lowered for term in terms)


def _collect_json_matches(json_obj, terms, matches, key_hint=""):
    """Walk a workflow/prompt JSON tree collecting readable match snippets."""
    if len(matches) >= MAX_MATCHES_PER_FILE:
        return
    if isinstance(json_obj, dict):
        for key, value in json_obj.items():
            _collect_json_matches(value, terms, matches, key_hint=str(key))
            if len(matches) >= MAX_MATCHES_PER_FILE:
                return
    elif isinstance(json_obj, (list, tuple)):
        for item in json_obj:
            _collect_json_matches(item, terms, matches, key_hint=key_hint)
            if len(matches) >= MAX_MATCHES_PER_FILE:
                return
    else:
        text = str(json_obj)
        lowered = text.lower()
        if any(term in lowered for term in terms):
            snippet = text.strip()
            if len(snippet) > MATCH_SNIPPET_LENGTH:
                first_term = next((t for t in terms if t in lowered), "")
                start = max(0, lowered.find(first_term) - 40)
                snippet = ("…" if start else "") + snippet[start:start + MATCH_SNIPPET_LENGTH] + "…"
            label = f"{key_hint}: " if key_hint else ""
            entry = f"{label}{snippet}"
            if entry not in matches:
                matches.append(entry)


def _workflow_matches(full_path, terms):
    matches = []
    try:
        text_fields = read_image_text_fields(full_path)
    except Exception:
        return matches
    for field in ("workflow", "prompt"):
        parsed = parse_json_field(text_fields.get(field))
        if parsed:
            _collect_json_matches(parsed, terms, matches)
        if len(matches) >= MAX_MATCHES_PER_FILE:
            break
    return matches


def iter_search_results(library, query, category=None, path=""):
    """Yield result dicts for files whose name or embedded workflow/prompt
    matches every whitespace-separated term of the query.

    Scoped to `category`/`path` when given (the folder the user is looking at),
    otherwise the whole library."""
    terms = [term.lower() for term in query.split() if term.strip()]
    if not terms:
        return

    for file_category, rel_path, full_path in library.iter_files(category, path):
        name = rel_path.rsplit("/", 1)[-1]
        matches = []
        if _filename_matches(name, terms):
            matches.append("filename")
        else:
            _, dot, extension = name.rpartition(".")
            if not is_video_extension(f".{extension}" if dot else ""):
                matches = _workflow_matches(full_path, terms)
        if not matches:
            continue

        info = file_info(full_path, rel_path)
        if not info:
            continue
        info["category"] = file_category
        info["matches"] = matches
        yield info

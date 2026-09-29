"""Media root management: directory scanning, file info, path safety."""

import hashlib
import os
from datetime import datetime
from functools import lru_cache

from PIL import Image

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov"}
ALLOWED_EXTENSIONS = IMAGE_EXTENSIONS | VIDEO_EXTENSIONS


def log(message, level="info"):
    prefix = {"info": "", "warn": "Warning: ", "error": "Error: "}.get(level, "")
    print(f"[ComfyGallery] {prefix}{message}")


def is_video_extension(extension):
    return extension.lower() in VIDEO_EXTENSIONS


def is_media_extension(extension):
    return extension.lower() in ALLOWED_EXTENSIONS


def format_bytes(size_bytes):
    size = float(size_bytes)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024.0 or unit == "TB":
            if unit == "B":
                return f"{int(size)} {unit}"
            return f"{size:.1f} {unit}"
        size /= 1024.0


@lru_cache(maxsize=8192)
def image_dimensions(full_path, mtime_ns, size_bytes):
    """Read only the image header; reserve thumbnail space before lazy loading.

    Stat values invalidate cached dimensions when a file is replaced.
    """
    try:
        with Image.open(full_path) as image:
            return image.size
    except (OSError, ValueError, Image.DecompressionBombError):
        return None, None


def file_info(full_path, relative_path):
    """Build the JSON-safe description of a single media file."""
    try:
        stat_info = os.stat(full_path)
    except OSError:
        return None

    name = os.path.basename(relative_path)
    _, extension = os.path.splitext(name)
    extension = extension.lower()
    is_video = is_video_extension(extension)
    mtime = int(stat_info.st_mtime)
    width, height = (None, None) if is_video else image_dimensions(
        full_path, stat_info.st_mtime_ns, stat_info.st_size,
    )
    return {
        "path": relative_path.replace("\\", "/"),
        "name": name,
        "size_bytes": stat_info.st_size,
        "size_text": format_bytes(stat_info.st_size),
        "mtime": mtime,
        "mtime_text": datetime.fromtimestamp(mtime).strftime("%Y-%m-%d %H:%M"),
        "ext": extension,
        "kind": "video" if is_video else "image",
        "width": width,
        "height": height,
    }


def directory_stats(full_path):
    """Aggregate stats for everything under a subdirectory, so folders can
    be sorted by the same newest/oldest/largest/smallest criteria as files."""
    latest_mtime = 0
    total_size = 0
    for root, _, files in os.walk(full_path):
        for name in files:
            _, extension = os.path.splitext(name)
            if not is_media_extension(extension):
                continue
            try:
                stat_info = os.stat(os.path.join(root, name))
            except OSError:
                continue
            total_size += stat_info.st_size
            if stat_info.st_mtime > latest_mtime:
                latest_mtime = stat_info.st_mtime
    return int(latest_mtime), total_size


def default_label(path):
    """The name a folder gets in the UI when the user doesn't pick one."""
    return os.path.basename(path.rstrip("\\/")) or path.rstrip("\\/") or path


class MediaLibrary:
    """A set of named media roots ("categories") with safe path resolution.

    Roots added by the user from the UI are marked custom: they can be renamed
    and removed, while the ones passed on the command line (ComfyUI's own
    output/input) are fixed for the lifetime of the process."""

    def __init__(self, roots):
        self.roots = {}
        self.labels = {}
        self.custom = set()
        for root in roots:
            _name, error = self.add_root(root)
            if error:
                log(error, "warn")

    # -- roots ---------------------------------------------------------

    def add_root(self, path, label=None, custom=False):
        """Register a media root. Returns (category_name, error_message)."""
        if not path or not str(path).strip():
            return None, "Enter a folder path."

        root = os.path.realpath(str(path).strip())
        if not os.path.isdir(root):
            return None, f"That folder doesn't exist: {root}"

        for existing_name, existing_root in self.roots.items():
            if os.path.normcase(existing_root) == os.path.normcase(root):
                return None, f"That folder is already in the gallery, as “{self.labels[existing_name]}”."

        label = (label or "").strip()
        if "/" in label or "\\" in label:
            return None, "A folder name can't contain slashes."

        # The name doubles as the key used in URLs, so it has to be unique;
        # the display label only differs for ComfyUI's own output/input, which
        # read better capitalised than the raw folder name.
        name = label or default_label(root)
        if name in self.roots:
            return None, f"There's already a folder called “{name}”. Pick another name."

        self.roots[name] = root
        self.labels[name] = label or (name[:1].upper() + name[1:])
        if custom:
            self.custom.add(name)
        return name, None

    def remove_root(self, category):
        if category not in self.roots or category not in self.custom:
            return False
        del self.roots[category]
        self.labels.pop(category, None)
        self.custom.discard(category)
        return True

    def categories(self):
        return list(self.roots.keys())

    def root_infos(self):
        """Everything the UI needs to render the folder dropdown."""
        return [
            {
                "name": name,
                "label": self.labels.get(name, name),
                "path": path,
                "custom": name in self.custom,
            }
            for name, path in self.roots.items()
        ]

    def base_path(self, category):
        return self.roots.get(category)

    def resolve(self, category, relative_path):
        """Resolve a category-relative path to an absolute one, or None if
        the category is unknown or the path escapes its root."""
        base = self.roots.get(category)
        if base is None or relative_path is None:
            return None
        relative_path = relative_path.replace("\\", "/").lstrip("/")
        full_path = os.path.realpath(os.path.join(base, relative_path))
        if full_path != base and not full_path.startswith(base + os.sep):
            return None
        return full_path

    def resolve_file(self, category, relative_path):
        """Like resolve(), but also requires an existing media file."""
        full_path = self.resolve(category, relative_path)
        if not full_path or not os.path.isfile(full_path):
            return None
        _, extension = os.path.splitext(full_path)
        if not is_media_extension(extension):
            return None
        return full_path

    def resolve_subfolder(self, category, relative_path):
        """Resolve a real subfolder without following symlinks or selecting a root."""
        if not isinstance(category, str) or not isinstance(relative_path, str) or not relative_path:
            return None
        parts = relative_path.replace("\\", "/").split("/")
        if any(part in ("", ".", "..") for part in parts):
            return None
        base = self.roots.get(category)
        if not base:
            return None
        candidate = base
        for part in parts:
            candidate = os.path.join(candidate, part)
            if os.path.islink(candidate):
                return None
        full_path = self.resolve(category, relative_path)
        return full_path if full_path != base and os.path.isdir(full_path) else None

    def list_directory(self, category, relative_path=""):
        """Non-recursive listing: subdirectories and media files."""
        target = self.resolve(category, relative_path or "")
        result = {"directories": [], "files": []}
        if not target or not os.path.isdir(target):
            return result

        base = self.roots[category]
        try:
            entries = list(os.scandir(target))
        except OSError as exc:
            log(f"Failed to list '{category}/{relative_path}': {exc}", "error")
            return result

        for entry in entries:
            rel = os.path.relpath(entry.path, base).replace("\\", "/")
            try:
                if entry.is_dir(follow_symlinks=False):
                    latest_mtime, total_size = directory_stats(entry.path)
                    result["directories"].append({
                        "path": rel,
                        "name": entry.name,
                        "latest_mtime": latest_mtime,
                        "total_size": total_size,
                    })
                elif entry.is_file():
                    _, extension = os.path.splitext(entry.name)
                    if is_media_extension(extension):
                        info = file_info(entry.path, rel)
                        if info:
                            result["files"].append(info)
            except OSError:
                continue

        result["directories"].sort(key=lambda d: d["name"].lower())
        result["files"].sort(key=lambda f: f["mtime"], reverse=True)
        return result

    def directory_signature(self, category, relative_path=""):
        """Cheap change-detection token for a directory's direct children."""
        target = self.resolve(category, relative_path or "")
        if not target or not os.path.isdir(target):
            return ""
        names = []
        latest = 0
        try:
            for entry in os.scandir(target):
                names.append(entry.name)
                try:
                    latest = max(latest, int(entry.stat(follow_symlinks=False).st_mtime))
                except OSError:
                    continue
        except OSError:
            return ""
        digest = hashlib.sha1("\n".join(sorted(names)).encode("utf-8", "replace")).hexdigest()[:12]
        return f"{len(names)}:{latest}:{digest}"

    def iter_files(self, category=None, relative_path=""):
        """Yield (category, relative_path, full_path) for every media file.

        With no category this walks every root; with one it walks that root's
        `relative_path` subtree only, which is what search is scoped to."""
        if category is None:
            targets = [(name, base, base) for name, base in self.roots.items()]
        else:
            base = self.roots.get(category)
            start = self.resolve(category, relative_path or "") if base else None
            if not start or not os.path.isdir(start):
                return
            targets = [(category, base, start)]

        for name, base, start in targets:
            for root, _, files in os.walk(start):
                for file_name in files:
                    _, extension = os.path.splitext(file_name)
                    if not is_media_extension(extension):
                        continue
                    full_path = os.path.join(root, file_name)
                    rel = os.path.relpath(full_path, base).replace("\\", "/")
                    yield name, rel, full_path

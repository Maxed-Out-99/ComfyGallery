"""Thumbnail generation with an mtime-keyed disk cache."""

import hashlib
import io
import os
import shutil
import subprocess
import sys

from PIL import Image, ImageDraw

from .media import is_video_extension, log

THUMB_MAX_SIZE = 480
THUMB_QUALITY = 85


def find_ffmpeg():
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        return ffmpeg

    venv_bin = os.path.dirname(sys.executable)
    for candidate in (os.path.join(venv_bin, "ffmpeg"), os.path.join(venv_bin, "ffmpeg.exe")):
        if os.path.exists(candidate):
            return candidate

    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        if ffmpeg and os.path.exists(ffmpeg):
            return ffmpeg
    except Exception:
        pass

    return None


def _placeholder_bytes(width=480, height=270):
    """Dark placeholder with a play triangle, for videos without ffmpeg."""
    image = Image.new("RGB", (width, height), color=(24, 26, 32))
    draw = ImageDraw.Draw(image)
    cx, cy, r = width / 2, height / 2, height * 0.18
    draw.polygon(
        [(cx - r * 0.6, cy - r), (cx - r * 0.6, cy + r), (cx + r, cy)],
        fill=(210, 214, 222),
    )
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=THUMB_QUALITY)
    return buffer.getvalue()


class ThumbnailCache:
    def __init__(self, cache_dir):
        self.cache_dir = cache_dir
        os.makedirs(cache_dir, exist_ok=True)
        self.ffmpeg = find_ffmpeg()
        self._placeholder = None

    def placeholder(self):
        if self._placeholder is None:
            self._placeholder = _placeholder_bytes()
        return self._placeholder

    def _cache_path(self, full_path, stat_info):
        key = f"{full_path}|{stat_info.st_size}|{int(stat_info.st_mtime)}"
        digest = hashlib.sha256(key.encode("utf-8", "replace")).hexdigest()[:32]
        return os.path.join(self.cache_dir, f"t_{digest}.jpg")

    def get(self, full_path):
        """Return (jpeg_bytes, from_cache). Never raises; falls back to a
        placeholder for videos and b'' for unreadable images."""
        try:
            stat_info = os.stat(full_path)
        except OSError:
            return b"", False

        cache_path = self._cache_path(full_path, stat_info)
        if os.path.exists(cache_path):
            try:
                with open(cache_path, "rb") as cached:
                    return cached.read(), True
            except OSError:
                pass

        _, extension = os.path.splitext(full_path)
        if is_video_extension(extension):
            data = self._generate_video_thumb(full_path, cache_path)
        else:
            data = self._generate_image_thumb(full_path, cache_path)
        return data, False

    def _generate_image_thumb(self, full_path, cache_path):
        try:
            with Image.open(full_path) as image:
                image.thumbnail((THUMB_MAX_SIZE, THUMB_MAX_SIZE), Image.Resampling.LANCZOS)
                if image.mode in ("RGBA", "LA", "P"):
                    background = Image.new("RGB", image.size, (24, 26, 32))
                    converted = image.convert("RGBA")
                    background.paste(converted, mask=converted.split()[-1])
                    image = background
                elif image.mode != "RGB":
                    image = image.convert("RGB")
                buffer = io.BytesIO()
                image.save(buffer, "JPEG", quality=THUMB_QUALITY)
                data = buffer.getvalue()
        except OSError as exc:
            log(f"Could not thumbnail '{full_path}': {exc}", "error")
            return b""

        self._write_cache(cache_path, data)
        return data

    def _generate_video_thumb(self, full_path, cache_path):
        if self.ffmpeg:
            try:
                subprocess.run(
                    [
                        self.ffmpeg, "-y",
                        "-i", full_path,
                        "-vf", f"thumbnail,scale={THUMB_MAX_SIZE}:{THUMB_MAX_SIZE}:force_original_aspect_ratio=decrease",
                        "-frames:v", "1",
                        "-q:v", "4",
                        cache_path,
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=30,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
            except Exception:
                pass

            if os.path.exists(cache_path):
                try:
                    with open(cache_path, "rb") as cached:
                        return cached.read()
                except OSError:
                    pass

        # No ffmpeg (or it failed): serve the placeholder but do NOT cache it,
        # so a later ffmpeg install picks up real thumbnails.
        return self.placeholder()

    def _write_cache(self, cache_path, data):
        if not data:
            return
        try:
            with open(cache_path, "wb") as cached:
                cached.write(data)
        except OSError:
            pass

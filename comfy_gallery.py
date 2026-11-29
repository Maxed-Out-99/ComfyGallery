"""ComfyGallery entry point.

Parses CLI arguments and starts the gallery server. All real logic lives in
the `gallery` package; the frontend is served from the package.
"""

import argparse
import ctypes
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from gallery.media import log
from gallery.server import GalleryConfig, run

DEFAULT_MEDIA_PATHS = ["output", "input"]


def split_paths(arg):
    return [path.strip() for path in arg.split(",") if path.strip()]


def parse_args():
    parser = argparse.ArgumentParser(prog="comfy_gallery.py")
    parser.add_argument("--no-browser", action="store_true",
                        help="Do not launch the system browser when the server starts.")
    parser.add_argument("--background", action="store_true",
                        help="Run without a browser and write logs to temp/gallery.log.")
    parser.add_argument("--purge-cache", action="store_true",
                        help="Delete the thumbnail cache on startup.")
    parser.add_argument("--image-paths", type=split_paths, default=None,
                        help="Comma-separated list of additional media paths.")
    parser.add_argument("--host", type=str, default="127.0.0.1",
                        help="Host for the gallery server.")
    parser.add_argument("--port", type=int, default=8190,
                        help="Port for the gallery server.")
    parser.add_argument("--comfyui-path", type=str, default=None,
                        help="Path to the ComfyUI root directory.")
    parser.add_argument("--parent-pid", type=int, default=0,
                        help="Exit when the ComfyUI process that launched Gallery exits.")
    parser.add_argument("--comfyui-color-palette", type=str, default=None,
                        help=argparse.SUPPRESS)  # deprecated; themes are built in now
    return parser.parse_args()


def main():
    if os.name == "nt":
        try:
            ctypes.windll.kernel32.SetConsoleTitleW("ComfyGallery")
        except Exception:
            pass

    args = parse_args()
    if args.background:
        log_dir = os.path.join(ROOT, "temp")
        os.makedirs(log_dir, exist_ok=True)
        sys.stdout = sys.stderr = open(os.path.join(log_dir, "gallery.log"), "a", encoding="utf-8", buffering=1)
    if args.comfyui_color_palette:
        log("--comfyui-color-palette is deprecated and ignored (themes are built in).", "warn")

    base_dir = args.comfyui_path or ROOT
    media_paths = []
    for path in DEFAULT_MEDIA_PATHS + (args.image_paths or []):
        media_paths.append(path if os.path.isabs(path) else os.path.join(base_dir, path))

    config = GalleryConfig(
        host=args.host,
        port=args.port,
        media_paths=media_paths,
        open_browser=not (args.no_browser or args.background),
        background=args.background,
        purge_cache=args.purge_cache,
        restart_args=sys.argv[1:],
        parent_pid=args.parent_pid,
    )
    run(config)


if __name__ == "__main__":
    main()

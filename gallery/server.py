"""aiohttp application factory and route handlers."""

import asyncio
import ctypes
import json
import mimetypes
import os
import shutil
import subprocess
import sys
import threading
import webbrowser
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from aiohttp import web

from . import __version__
from .media import MediaLibrary, log
from .metadata import build_metadata, get_workflow
from .search import iter_search_results
from .settings import Settings
from .thumbnails import ThumbnailCache
from .updater import UpdateError, update_repository

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UI_DIR = os.path.join(os.path.dirname(__file__), "ui")
DEFAULT_CACHE_DIR = os.path.join(ROOT, "temp")
SETTINGS_PATH = os.path.join(ROOT, "settings.json")
FOLDER_PICKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "folder_picker.py")
PICKER_TIMEOUT_SECONDS = 300

FAVICON_SVG = '''<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" shape-rendering="geometricPrecision" image-rendering="optimizeQuality" fill-rule="evenodd" xmlns:v="https://vecta.io/nano"><path fill="#C1344E" d="M816.5 139.5c.762 1.762 2.096 2.762 4 3 125.583 111.584 181.75 251.584 168.5 420-21.063 159.595-99.897 281.095-236.5 364.5-102.486 57.637-211.82 76.64-328 57C286.266 955.677 179.1 882.51 103 764.5c-29.733-48.125-50.567-99.792-62.5-155-27.685-151.595 6.481-287.262 102.5-407C248.583 82.322 381.75 25.489 542.5 32c102.956 7.351 194.29 43.185 274 107.5zm71 331c7.284 56.848.117 111.848-21.5 165-19.757 51.712-49.09 97.046-88 136-64.708 66.104-143.208 105.271-235.5 117.5-50.532 4.638-99.532-2.028-147-20-33.858-12.091-65.191-28.591-94-49.5-.473-1.406-1.473-2.073-3-2 0-.667-.333-1-1-1a608.67 608.67 0 0 1-67.5-70c-42.768-57.276-68.102-121.609-76-193-2.956-46.221 4.044-90.887 21-134 15.195-41.082 36.528-78.415 64-112 32.099-38.788 69.599-70.955 112.5-96.5 35.984-19.662 73.984-33.995 114-43 56.31-10.79 111.31-6.123 165 14 50.397 17.513 95.064 44.18 134 80 27.031 25.32 50.864 53.154 71.5 83.5 23.534 39.115 40.7 80.782 51.5 125z" opacity=".996"/><path fill="#000001" d="M887.5 470.5c-10.8-44.218-27.966-85.885-51.5-125-20.636-30.346-44.469-58.18-71.5-83.5-38.936-35.82-83.603-62.487-134-80-53.69-20.123-108.69-24.79-165-14-40.016 9.005-78.016 23.338-114 43-42.901 25.545-80.401 57.712-112.5 96.5-27.472 33.585-48.805 70.918-64 112-16.956 43.113-23.956 87.779-21 134 7.898 71.391 33.232 135.724 76 193a608.67 608.67 0 0 0 67.5 70c-41.104-29.937-75.937-65.937-104.5-108-79.92-130.022-80.586-260.356-2-391 35.965-52.966 80.799-96.799 134.5-131.5 134.728-75.885 266.394-70.885 395 15 49.702 36.358 90.202 80.858 121.5 133.5 23.469 42.573 38.636 87.907 45.5 136z" opacity=".432"/><path fill="#C1344E" d="M682.5 281.5c.473 1.406 1.473 2.073 3 2 .667 0 1 .333 1 1 30.306 26.132 56.473 55.799 78.5 89 44.091 70.989 52.424 145.989 25 225-14.961 37.283-35.961 70.616-63 100-32.169 36.189-70.002 64.689-113.5 85.5-82.407 34.114-161.74 28.114-238-18-53.495-35.159-96.328-80.326-128.5-135.5-10.459-20.228-18.625-41.228-24.5-63-15.198-77.186.302-147.52 46.5-211 29.415-39.42 64.582-72.586 105.5-99.5 91.333-54 182.667-54 274 0 11.93 7.453 23.264 15.62 34 24.5z" opacity=".998"/><path fill="#000001" d="M686.5 284.5c43.046 31.208 78.213 69.542 105.5 115 39.782 74.119 45.448 150.786 17 230-14.726 35.146-34.726 66.813-60 95-24.558 27.247-52.058 50.747-82.5 70.5-76.32 45.405-156.32 53.072-240 23-35.146-14.726-66.813-34.726-95-60-30.748-27.721-56.581-59.221-77.5-94.5-16.814-29.941-27.314-61.941-31.5-96 5.875 21.772 14.041 42.772 24.5 63 32.172 55.174 75.005 100.341 128.5 135.5 76.26 46.114 155.593 52.114 238 18 43.498-20.811 81.331-49.311 113.5-85.5 27.039-29.384 48.039-62.717 63-100 27.424-79.011 19.091-154.011-25-225-22.027-33.201-48.194-62.868-78.5-89z" opacity=".419"/></svg>'''


@dataclass
class GalleryConfig:
    host: str = "127.0.0.1"
    port: int = 8190
    media_paths: list = field(default_factory=list)
    open_browser: bool = True
    background: bool = False
    purge_cache: bool = False
    cache_dir: str = DEFAULT_CACHE_DIR
    settings_path: str = SETTINGS_PATH
    restart_args: list = field(default_factory=list)
    parent_pid: int = 0


def _is_loopback(request):
    remote = getattr(request, "remote", None) or ""
    if remote in ("127.0.0.1", "::1", "localhost"):
        return True
    if remote.startswith("::ffff:"):
        remote = remote.split(":")[-1]
    return remote.startswith("127.")


def _is_same_machine_origin(request, *, same_origin=False):
    """Accept Gallery itself, or the ComfyUI host on another local port."""
    headers = getattr(request, "headers", {})
    origin = headers.get("Origin")
    if not origin:
        return headers.get("Sec-Fetch-Site") not in ("cross-site", "same-site")
    try:
        parsed = urlsplit(origin)
        request_host_value = getattr(request, "host", "127.0.0.1:8190")
        request_host = urlsplit(f"//{request_host_value}").hostname
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.hostname or not request_host:
        return False
    if same_origin:
        request_scheme = getattr(request, "scheme", "http")
        return parsed.scheme == request_scheme and parsed.netloc.lower() == request_host_value.lower()
    loopbacks = {"localhost", "127.0.0.1", "::1"}
    return parsed.hostname.lower() == request_host.lower() or (
        parsed.hostname.lower() in loopbacks and request_host.lower() in loopbacks
    )


def _is_trusted_local_request(request, *, allow_host_bridge=False):
    return _is_loopback(request) and _is_same_machine_origin(
        request, same_origin=not allow_host_bridge,
    )


def _cors_middleware():
    cross_origin_paths = {"/api/file", "/api/workflow", "/api/shutdown"}

    @web.middleware
    async def cors(request, handler):
        origin = request.headers.get("Origin")
        allow_cross_origin = (
            bool(origin)
            and request.path in cross_origin_paths
            and _is_same_machine_origin(request)
        )
        if request.method == "OPTIONS":
            if not allow_cross_origin:
                return web.json_response({"error": "Forbidden"}, status=403)
            response = web.Response(status=204)
        else:
            response = await handler(request)
        if allow_cross_origin:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Methods"] = "POST, GET, OPTIONS"
            response.headers["Vary"] = "Origin"
        # The UI (JS/CSS) is served statically. aiohttp only sends Last-Modified,
        # which browsers treat as heuristically cacheable, so edits to the
        # frontend silently keep running the old code until a hard reload. Force
        # revalidation on every load so restarts reliably pick up new UI code.
        if request.path.startswith("/ui/"):
            response.headers["Cache-Control"] = "no-cache"
        return response

    return cors


class GalleryServer:
    def __init__(self, config: GalleryConfig):
        self.config = config
        self.library = MediaLibrary(config.media_paths)
        self.thumbnails = ThumbnailCache(config.cache_dir)
        self.settings = Settings(config.settings_path)
        self._picker_lock = asyncio.Lock()
        self._parent_pid = 0
        self._parent_watch_stop = None
        self._restore_saved_folders()

    def bind_parent(self, parent_pid):
        if self._parent_pid == parent_pid:
            return
        if self._parent_watch_stop:
            self._parent_watch_stop.set()
        self._parent_pid = parent_pid
        self._parent_watch_stop = threading.Event()
        threading.Thread(
            target=_exit_with_parent,
            args=(parent_pid, self._parent_watch_stop),
            daemon=True,
        ).start()

    def _restore_saved_folders(self):
        """Re-add the folders the user added from the UI in earlier sessions.
        Entries that no longer resolve are kept in the file (the drive may just
        be disconnected) but simply don't show up this run."""
        for entry in self.settings.folders:
            _name, error = self.library.add_root(entry["path"], entry.get("label"), custom=True)
            if error:
                log(f"Added folder unavailable - {error}", "warn")
        for name, path in self.library.roots.items():
            label = self.settings.folder_labels.get(os.path.normcase(path))
            if label:
                self.library.labels[name] = label

    # -- basic pages ---------------------------------------------------

    async def index(self, request):
        return web.FileResponse(
            os.path.join(UI_DIR, "index.html"),
            headers={"Cache-Control": "no-cache"},
        )

    async def favicon(self, request):
        return web.Response(text=FAVICON_SVG, content_type="image/svg+xml")

    async def api_config(self, request):
        return web.json_response(self._config_payload())

    def _config_payload(self):
        return {
            "version": __version__,
            "categories": self.library.categories(),
            "roots": self.library.root_infos(),
            "ffmpeg": bool(self.thumbnails.ffmpeg),
        }

    # -- media folders -------------------------------------------------

    async def api_pick_folder(self, request):
        """Open the OS folder picker and return what the user chose. The
        dialog runs in its own process so it can't block the server."""
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        if self._picker_lock.locked():
            return web.json_response(
                {"error": "A folder picker is already open."}, status=409)

        start_dir = self.library.base_path(request.query.get("category", "")) or ""
        command = [sys.executable, "-s", FOLDER_PICKER, "--title", "Add a folder to ComfyGallery"]
        if start_dir:
            command += ["--start", start_dir]

        popen_kwargs = {"capture_output": True, "text": True, "timeout": PICKER_TIMEOUT_SECONDS}
        if os.name == "nt":
            popen_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW

        async with self._picker_lock:
            try:
                completed = await asyncio.to_thread(subprocess.run, command, **popen_kwargs)
            except subprocess.TimeoutExpired:
                return web.json_response({"error": "The folder picker timed out."}, status=504)
            except Exception as exc:
                return web.json_response({"error": f"Could not open the picker: {exc}"}, status=500)

        try:
            payload = json.loads((completed.stdout or "").strip().splitlines()[-1])
        except (ValueError, IndexError):
            detail = (completed.stderr or "").strip().splitlines()
            message = detail[-1] if detail else "The folder picker did not return a folder."
            return web.json_response({"error": message}, status=500)

        if payload.get("error"):
            return web.json_response({"error": payload["error"]}, status=500)
        if payload.get("cancelled") or not payload.get("path"):
            return web.json_response({"cancelled": True})

        path = payload["path"]
        return web.json_response({
            "path": path,
            "suggested_label": os.path.basename(path.rstrip("\\/")) or path,
        })

    async def api_add_folder(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        path = (payload.get("path") or "").strip()
        label = (payload.get("label") or "").strip()
        name, error = self.library.add_root(path, label, custom=True)
        if error:
            return web.json_response({"error": error}, status=400)

        base = self.library.base_path(name)
        if not self.settings.add_folder(base, name):
            self.library.remove_root(name)
            return web.json_response({"error": "Could not save the folder."}, status=500)
        log(f"Added folder '{name}' -> {base}")
        return web.json_response({"added": name, "config": self._config_payload()})

    async def api_rename_folder(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)
        if not isinstance(payload, dict):
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        name = payload.get("name")
        label = payload.get("label")
        if not isinstance(label, str) or not label.strip():
            return web.json_response({"error": "Enter a display name."}, status=400)
        base = self.library.base_path(name) if isinstance(name, str) else None
        if base is None:
            return web.json_response({"error": "Folder not found."}, status=404)

        label = label.strip()
        if not self.settings.set_folder_label(base, label):
            return web.json_response({"error": "Could not save the display name."}, status=500)
        self.library.labels[name] = label
        return web.json_response({"config": self._config_payload()})

    async def api_remove_folder(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        name = (payload.get("name") or "").strip()
        if name not in self.library.custom:
            return web.json_response({"error": f"“{name}” isn't a folder you added."}, status=400)

        if not self.settings.remove_folder(self.library.base_path(name)):
            return web.json_response({"error": "Could not save the folder list."}, status=500)
        self.library.remove_root(name)
        log(f"Removed folder '{name}' from the gallery (files untouched)")
        return web.json_response({"removed": name, "config": self._config_payload()})

    # -- browsing ------------------------------------------------------

    async def api_browse(self, request):
        category = request.query.get("category", "")
        path = request.query.get("path", "")
        if category not in self.library.roots:
            return web.json_response({"error": f"Unknown category '{category}'"}, status=404)
        listing = self.library.list_directory(category, path)
        listing["category"] = category
        listing["path"] = path.replace("\\", "/").strip("/")
        listing["signature"] = self.library.directory_signature(category, path)
        return web.json_response(listing)

    async def api_changes(self, request):
        category = request.query.get("category", "")
        path = request.query.get("path", "")
        return web.json_response({
            "signature": self.library.directory_signature(category, path),
        })

    async def api_thumb(self, request):
        category = request.query.get("category", "")
        path = request.query.get("path", "")
        full_path = self.library.resolve_file(category, path)
        if not full_path:
            return web.Response(status=404)
        data, from_cache = await asyncio.to_thread(self.thumbnails.get, full_path)
        if not data:
            return web.Response(status=404)
        return web.Response(
            body=data,
            content_type="image/jpeg",
            headers={"Cache-Control": "max-age=86400"},
        )

    async def api_file(self, request):
        category = request.query.get("category", "")
        path = request.query.get("path", "")
        full_path = self.library.resolve_file(category, path)
        if not full_path:
            return web.Response(status=404)

        headers = {"Accept-Ranges": "bytes"}
        if request.query.get("download"):
            filename = os.path.basename(full_path).replace('"', "")
            headers["Content-Disposition"] = f'attachment; filename="{filename}"'

        content_type, _ = mimetypes.guess_type(full_path)
        if content_type is None and full_path.lower().endswith(".webp"):
            content_type = "image/webp"

        response = web.FileResponse(full_path, headers=headers)
        if content_type:
            response.content_type = content_type
        return response

    async def api_path(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        full_path = self.library.resolve_file(
            request.query.get("category", ""), request.query.get("path", ""),
        )
        if not full_path:
            return web.json_response({"error": "File not found"}, status=404)
        return web.json_response({"path": full_path}, headers={"Cache-Control": "no-store"})

    # -- metadata ------------------------------------------------------

    async def api_metadata(self, request):
        category = request.query.get("category", "")
        path = request.query.get("path", "")
        full_path = self.library.resolve_file(category, path)
        if not full_path:
            return web.json_response({}, status=404)
        metadata = await asyncio.to_thread(build_metadata, full_path)
        return web.json_response(metadata)

    async def api_workflow(self, request):
        category = request.query.get("category", "")
        path = request.query.get("path", "")
        full_path = self.library.resolve_file(category, path)
        if not full_path:
            return web.json_response({}, status=404)
        workflow = await asyncio.to_thread(get_workflow, full_path)
        return web.json_response(workflow or {})

    # -- mutation ------------------------------------------------------

    async def api_delete(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)

        items = payload.get("items")
        if not isinstance(items, list) or not items:
            return web.json_response({"error": "Body must contain a non-empty 'items' list"}, status=400)

        results = []
        for item in items:
            category = (item or {}).get("category", "")
            path = (item or {}).get("path", "")
            full_path = self.library.resolve_file(category, path)
            entry = {"category": category, "path": path, "deleted": False}
            if full_path:
                try:
                    os.remove(full_path)
                    entry["deleted"] = True
                    log(f"Deleted {full_path}")
                except OSError as exc:
                    entry["error"] = str(exc)
                    log(f"Failed to delete {full_path}: {exc}", "error")
            else:
                entry["error"] = "File not found"
            results.append(entry)

        return web.json_response({"results": results})

    async def api_rename_directory(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        try:
            payload = await request.json()
            category, path, name = payload["category"], payload["path"], payload["name"]
        except (ValueError, KeyError, TypeError):
            return web.json_response({"error": "Invalid folder request"}, status=400)
        source = self.library.resolve_subfolder(category, path)
        if not source:
            return web.json_response({"error": "Folder not found"}, status=404)
        if not isinstance(name, str) or name != name.strip(" .") or not name or name in (".", "..") \
                or any(char in name for char in '<>:"/\\|?*') \
                or any(ord(char) < 32 for char in name):
            return web.json_response({"error": "Enter a valid folder name"}, status=400)
        destination = os.path.join(os.path.dirname(source), name)
        if os.path.normcase(destination) != os.path.normcase(source) and os.path.lexists(destination):
            return web.json_response({"error": "A folder with that name already exists"}, status=409)
        try:
            await asyncio.to_thread(os.rename, source, destination)
        except OSError as exc:
            return web.json_response({"error": str(exc)}, status=500)
        new_path = os.path.relpath(destination, self.library.base_path(category)).replace("\\", "/")
        return web.json_response({"path": new_path, "name": name})

    async def api_delete_directory(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        try:
            payload = await request.json()
            category, path = payload["category"], payload["path"]
        except (ValueError, KeyError, TypeError):
            return web.json_response({"error": "Invalid folder request"}, status=400)
        source = self.library.resolve_subfolder(category, path)
        if not source:
            return web.json_response({"error": "Folder not found"}, status=404)
        try:
            await asyncio.to_thread(shutil.rmtree, source)
        except OSError as exc:
            return web.json_response({"error": str(exc)}, status=500)
        return web.json_response({"deleted": True})

    async def api_update(self, request):
        # Require a deliberate same-origin UI request. Unlike the media API,
        # cross-origin callers must not be able to initiate code updates.
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Updates must be started from the Gallery menu."}, status=403)
        origin = request.headers.get("Origin")
        try:
            origin_host = urlsplit(origin).netloc if origin else None
        except ValueError:
            return web.json_response({"error": "Invalid update origin."}, status=403)
        if (request.headers.get("X-ComfyGallery-Update") != "1"
                or request.headers.get("Sec-Fetch-Site") not in (None, "same-origin")
                or (origin and origin_host != request.host)):
            return web.json_response({"error": "Updates must be started from the Gallery menu."}, status=403)
        try:
            result = await asyncio.to_thread(update_repository, ROOT)
        except UpdateError as exc:
            return web.json_response({"error": str(exc)}, status=exc.status)
        return web.json_response(result)

    async def api_restart(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)

        entry_script = os.path.join(ROOT, "comfy_gallery.py")
        restart_command = [sys.executable, entry_script] + list(self.config.restart_args)
        background = self.config.background or not self.config.open_browser
        if background and "--background" not in restart_command:
            restart_command.append("--background")
        if os.name == "nt":
            creation_flag = "CREATE_NO_WINDOW" if background else "CREATE_NEW_CONSOLE"
            helper_code = (
                "import subprocess,time;"
                "time.sleep(1.1);"
                f"subprocess.Popen({restart_command!r}, cwd={ROOT!r}, "
                f"creationflags=subprocess.{creation_flag})"
            )
        else:
            helper_code = (
                "import subprocess,time;"
                "time.sleep(1.1);"
                f"subprocess.Popen({restart_command!r}, cwd={ROOT!r})"
            )
        popen_kwargs = {"cwd": ROOT, "close_fds": True}
        if os.name == "nt":
            popen_kwargs["creationflags"] = (
                subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
            )
        try:
            subprocess.Popen([sys.executable, "-c", helper_code], **popen_kwargs)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

        asyncio.get_running_loop().call_later(0.35, lambda: os._exit(0))
        return web.json_response({"ok": True})

    async def api_shutdown(self, request):
        if not _is_trusted_local_request(request, allow_host_bridge=True):
            return web.json_response({"error": "Forbidden"}, status=403)
        asyncio.get_running_loop().call_later(0.35, lambda: os._exit(0))
        return web.json_response({"ok": True})

    async def api_bind_parent(self, request):
        if not _is_trusted_local_request(request):
            return web.json_response({"error": "Forbidden"}, status=403)
        try:
            parent_pid = (await request.json()).get("parent_pid")
        except (ValueError, AttributeError):
            return web.json_response({"error": "Invalid JSON body"}, status=400)
        if type(parent_pid) is not int or parent_pid <= 0:
            return web.json_response({"error": "Invalid parent PID"}, status=400)
        self.bind_parent(parent_pid)
        return web.json_response({"ok": True})

    # -- search --------------------------------------------------------

    async def api_search_stream(self, request):
        query = (request.query.get("query") or "").strip()
        # Search is scoped to the folder the user is currently looking at
        # (and everything under it). Without a category it spans every root,
        # which is what older links did.
        category = request.query.get("category") or None
        path = request.query.get("path") or ""
        if category is not None and category not in self.library.roots:
            return web.json_response({"error": f"Unknown category '{category}'"}, status=404)

        response = web.StreamResponse(
            status=200,
            headers={
                "Content-Type": "application/x-ndjson; charset=utf-8",
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )
        await response.prepare(request)

        async def write_payload(payload):
            await response.write((json.dumps(payload) + "\n").encode("utf-8"))

        if not query:
            await write_payload({"files": [], "done": True, "count": 0})
            await response.write_eof()
            return response

        batch = []
        total = 0
        try:
            iterator = iter_search_results(self.library, query, category, path)
            while True:
                result = await asyncio.to_thread(next, iterator, None)
                if result is None:
                    break
                batch.append(result)
                total += 1
                if len(batch) >= 24:
                    await write_payload({"files": batch, "done": False, "count": total})
                    batch = []
            await write_payload({"files": batch, "done": True, "count": total})
        except (ConnectionResetError, BrokenPipeError):
            return response
        try:
            await response.write_eof()
        except (ConnectionResetError, RuntimeError):
            pass
        return response

    # -- app wiring ----------------------------------------------------

    def build_app(self):
        app = web.Application(
            client_max_size=20 * 1024 * 1024,
            middlewares=[_cors_middleware()],
        )
        app.router.add_get("/", self.index)
        app.router.add_get("/favicon.svg", self.favicon)
        app.router.add_get("/api/config", self.api_config)
        app.router.add_get("/api/browse", self.api_browse)
        app.router.add_get("/api/changes", self.api_changes)
        app.router.add_get("/api/thumb", self.api_thumb)
        app.router.add_get("/api/file", self.api_file)
        app.router.add_get("/api/path", self.api_path)
        app.router.add_get("/api/metadata", self.api_metadata)
        app.router.add_get("/api/workflow", self.api_workflow)
        app.router.add_post("/api/delete", self.api_delete)
        app.router.add_post("/api/directories/rename", self.api_rename_directory)
        app.router.add_post("/api/directories/delete", self.api_delete_directory)
        app.router.add_post("/api/restart", self.api_restart)
        app.router.add_post("/api/update", self.api_update)
        app.router.add_post("/api/shutdown", self.api_shutdown)
        app.router.add_post("/api/bind-parent", self.api_bind_parent)
        app.router.add_post("/api/folders/pick", self.api_pick_folder)
        app.router.add_post("/api/folders/add", self.api_add_folder)
        app.router.add_post("/api/folders/rename", self.api_rename_folder)
        app.router.add_post("/api/folders/remove", self.api_remove_folder)
        app.router.add_get("/api/search/stream", self.api_search_stream)
        app.router.add_static("/ui/", UI_DIR)
        # Legacy direct mounts (old bookmarks / external tools). Folders added
        # from the UI aren't mounted - routes can't be added after startup, and
        # everything in the app goes through /api/file anyway.
        for category, base in self.library.roots.items():
            try:
                app.router.add_static(f"/{category}/", base)
            except ValueError:
                pass  # name isn't usable as a URL prefix; /api/file still works
        return app


def _exit_with_parent(parent_pid, stop_event):
    if parent_pid <= 0 or parent_pid == os.getpid():
        return
    if os.name == "nt":
        kernel32 = ctypes.windll.kernel32
        kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        kernel32.WaitForSingleObject.restype = ctypes.c_uint32
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel32.OpenProcess(0x00100000, False, parent_pid)  # SYNCHRONIZE
        if not handle:
            if not stop_event.is_set():
                os._exit(0)
            return
        # The process handle refers to this specific ComfyUI instance, even
        # if Windows later reuses its PID. An unexpected wait failure also
        # closes Gallery rather than leaving a background server orphaned.
        while not stop_event.is_set():
            result = kernel32.WaitForSingleObject(handle, 2000)
            if result != 0x00000102:  # WAIT_TIMEOUT
                if not stop_event.is_set():
                    os._exit(0)
                break
        kernel32.CloseHandle(handle)
    else:
        while not stop_event.is_set():
            try:
                os.kill(parent_pid, 0)
            except ProcessLookupError:
                if not stop_event.is_set():
                    os._exit(0)
                return
            except PermissionError:
                pass  # Existing process owned by a different user.
            stop_event.wait(2)


def run(config: GalleryConfig):
    if config.purge_cache and os.path.isdir(config.cache_dir):
        shutil.rmtree(config.cache_dir, ignore_errors=True)
    os.makedirs(config.cache_dir, exist_ok=True)

    server = GalleryServer(config)
    if config.parent_pid:
        server.bind_parent(config.parent_pid)
    if not server.library.roots:
        log("No valid media paths configured; the gallery will be empty.", "warn")
    log(f"v{__version__} - categories: {', '.join(server.library.categories()) or 'none'}")
    if server.thumbnails.ffmpeg:
        log(f"FFmpeg detected: {server.thumbnails.ffmpeg}")
    else:
        log("FFmpeg not found, video thumbnails will use a placeholder.", "warn")

    app = server.build_app()
    url = f"http://{config.host}:{config.port}"
    log(f"Serving at {url}")
    if config.open_browser:
        webbrowser.open_new_tab(url)
    web.run_app(app, host=config.host, port=config.port, print=None)

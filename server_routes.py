import asyncio
import ipaddress
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from aiohttp import web
from server import PromptServer

from .gallery import __version__ as LOCAL_GALLERY_VERSION


HOST = "127.0.0.1"
PORT = 8190
STARTUP_TIMEOUT_SECONDS = 20.0
PROBE_INTERVAL_SECONDS = 0.25

_routes = PromptServer.instance.routes
_process_lock = threading.Lock()
_gallery_process = None


def _gallery_url() -> str:
    return f"http://{HOST}:{PORT}"


def _comfyui_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _gallery_script() -> Path:
    return Path(__file__).resolve().parent / "comfy_gallery.py"


def _is_local_request(request: web.Request) -> bool:
    remote = request.remote
    if not remote:
        return False

    if remote in {"127.0.0.1", "::1", "localhost"}:
        return True

    if remote.startswith("::ffff:"):
        remote = remote.split(":")[-1]

    try:
        return ipaddress.ip_address(remote).is_loopback
    except ValueError:
        return False


def _cleanup_process_if_exited() -> None:
    global _gallery_process
    if _gallery_process is not None and _gallery_process.poll() is not None:
        _gallery_process = None


def _build_launch_command() -> list[str]:
    return [
        sys.executable,
        "-s",
        str(_gallery_script()),
        "--comfyui-path",
        str(_comfyui_root()),
        "--no-browser",
        "--background",
        "--host",
        HOST,
        "--port",
        str(PORT),
        "--parent-pid",
        str(os.getpid()),
    ]


def _probe_gallery(timeout_seconds: float = 1.0) -> tuple[bool, bool, str | None, str | None]:
    """Probe the gallery's own /api/config so we can also read its running version."""
    url = f"{_gallery_url()}/api/config"
    request = urllib.request.Request(url, headers={"User-Agent": "ComfyGalleryLauncher/1.0"})

    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            body = response.read(8192).decode("utf-8", errors="ignore")
            status_code = getattr(response, "status", response.getcode())
    except urllib.error.URLError as exc:
        return (False, False, str(exc.reason) if hasattr(exc, "reason") else str(exc), None)
    except Exception as exc:
        return (False, False, str(exc), None)

    if status_code >= 400:
        return (False, True, f"HTTP {status_code}", None)

    try:
        payload = json.loads(body)
    except ValueError:
        return (False, True, f"Port {PORT} is occupied by a different service.", None)

    if isinstance(payload, dict) and "version" in payload and "categories" in payload:
        return (True, True, None, payload.get("version"))

    return (False, True, f"Port {PORT} is occupied by a different service.", None)


async def _wait_for_gallery_start(process: subprocess.Popen) -> tuple[bool, str | None]:
    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS

    while time.monotonic() < deadline:
        is_gallery, is_reachable, error_message, _version = _probe_gallery(timeout_seconds=0.75)
        if is_gallery:
            return (True, None)

        if is_reachable and not is_gallery:
            return (False, error_message or f"Port {PORT} is occupied by another service.")

        if process.poll() is not None:
            return (False, f"ComfyGallery exited early with code {process.poll()}.")

        await asyncio.sleep(PROBE_INTERVAL_SECONDS)

    return (False, "Timed out waiting for ComfyGallery to start.")


async def _bind_gallery_parent() -> tuple[bool, str | None]:
    """Make a reused or restarted gallery exit with this ComfyUI process."""
    request = urllib.request.Request(
        f"{_gallery_url()}/api/bind-parent",
        data=json.dumps({"parent_pid": os.getpid()}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    def send():
        with urllib.request.urlopen(request, timeout=2.0) as response:
            return response.status == 200

    try:
        if await asyncio.to_thread(send):
            return (True, None)
    except Exception as exc:
        return (False, f"Could not link Gallery to ComfyUI's lifetime: {exc}")
    return (False, "Gallery did not accept its ComfyUI process link.")


async def _restart_stale_gallery() -> tuple[bool, str | None]:
    """Ask a running-but-outdated gallery instance to restart itself, then wait
    for the fresh instance (matching this install's code) to come back up."""
    request = urllib.request.Request(
        f"{_gallery_url()}/api/restart",
        method="POST",
        headers={"User-Agent": "ComfyGalleryLauncher/1.0"},
    )
    try:
        await asyncio.to_thread(urllib.request.urlopen, request, None, 2.0)
    except Exception:
        pass  # The process may tear down mid-response; that's expected.

    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        await asyncio.sleep(PROBE_INTERVAL_SECONDS)
        is_gallery, _is_reachable, _error, version = _probe_gallery(timeout_seconds=0.75)
        if is_gallery and version == LOCAL_GALLERY_VERSION:
            return (True, None)

    return (False, "Timed out waiting for the outdated ComfyGallery instance to restart.")


@_routes.get("/comfygallery/status")
async def comfygallery_status(_request: web.Request) -> web.Response:
    with _process_lock:
        _cleanup_process_if_exited()

    is_gallery, _, _, version = _probe_gallery(timeout_seconds=0.75)
    return web.json_response({
        "running": is_gallery,
        "url": _gallery_url(),
        "stale": bool(is_gallery and version != LOCAL_GALLERY_VERSION),
    })


@_routes.post("/comfygallery/launch")
async def comfygallery_launch(request: web.Request) -> web.Response:
    global _gallery_process

    if not _is_local_request(request):
        return web.json_response(
            {
                "status": "error",
                "url": _gallery_url(),
                "message": "Launch is restricted to local requests.",
            },
            status=403,
        )

    stale_restart_needed = False
    reuse_running = False

    with _process_lock:
        _cleanup_process_if_exited()

        is_gallery, is_reachable, error_message, version = _probe_gallery(timeout_seconds=0.75)
        if is_gallery and version == LOCAL_GALLERY_VERSION:
            reuse_running = True
        elif is_gallery:
            # A gallery instance is up, but it's running older code (e.g. left over
            # from before an update, or orphaned after a ComfyUI restart). Reusing
            # it would silently keep serving stale behavior forever, so cycle it.
            stale_restart_needed = True

        elif is_reachable:
            return web.json_response(
                {
                    "status": "error",
                    "url": _gallery_url(),
                    "message": error_message or f"Port {PORT} is occupied by another service.",
                },
                status=409,
            )

    if reuse_running:
        attached, attach_error = await _bind_gallery_parent()
        if not attached:
            return web.json_response({"status": "error", "message": attach_error}, status=500)
        return web.json_response({"status": "running", "url": _gallery_url()})

    if stale_restart_needed:
        restarted, restart_error = await _restart_stale_gallery()
        if restarted:
            attached, attach_error = await _bind_gallery_parent()
            if not attached:
                return web.json_response({"status": "error", "message": attach_error}, status=500)
            return web.json_response({"status": "restarted", "url": _gallery_url()})
        return web.json_response(
            {
                "status": "error",
                "url": _gallery_url(),
                "message": restart_error or "Detected an outdated ComfyGallery instance and failed to restart it.",
            },
            status=500,
        )

    with _process_lock:
        _cleanup_process_if_exited()

        process_running = _gallery_process is not None and _gallery_process.poll() is None

        if not process_running:
            command = _build_launch_command()
            popen_kwargs = {
                "cwd": str(_gallery_script().parent),
                "stdin": subprocess.DEVNULL,
                "stdout": subprocess.DEVNULL,
                "stderr": subprocess.DEVNULL,
            }

            if sys.platform == "win32":
                popen_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
            else:
                popen_kwargs["start_new_session"] = True

            try:
                _gallery_process = subprocess.Popen(command, **popen_kwargs)
            except Exception as exc:
                return web.json_response(
                    {
                        "status": "error",
                        "url": _gallery_url(),
                        "message": f"Failed to start ComfyGallery: {exc}",
                    },
                    status=500,
                )

            process = _gallery_process
            launch_status = "started"
        else:
            process = _gallery_process
            launch_status = "running"

    is_ready, message = await _wait_for_gallery_start(process)
    if is_ready:
        attached, attach_error = await _bind_gallery_parent()
        if not attached:
            return web.json_response({"status": "error", "message": attach_error}, status=500)
        return web.json_response({"status": launch_status, "url": _gallery_url()})

    with _process_lock:
        _cleanup_process_if_exited()

    return web.json_response(
        {
            "status": "error",
            "url": _gallery_url(),
            "message": message or "ComfyGallery failed to start.",
        },
        status=500,
    )

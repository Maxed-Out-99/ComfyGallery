"""Update this checkout without discarding edits or creating merge commits."""

import os
from pathlib import Path
import subprocess
import threading


class UpdateError(Exception):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status


_lock = threading.Lock()


def update_repository(root):
    if not _lock.acquire(blocking=False):
        raise UpdateError("An update is already running. Please wait.")
    try:
        return _update(Path(root).resolve())
    finally:
        _lock.release()


def _update(root):
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "Never"}
    # No interactive credential/SSH prompts in a background server.
    env["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes -o ConnectTimeout=15"

    def git(*args, message="Update failed. Check that Git can access this installation.", allow_failure=False):
        try:
            result = subprocess.run(
                ["git", "-c", f"core.hooksPath={os.devnull}", *args],
                cwd=root, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=90, creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        except FileNotFoundError:
            raise UpdateError("Git is not installed or is not on PATH. Install Git, then restart ComfyUI.", 400) from None
        except subprocess.TimeoutExpired:
            raise UpdateError("The update timed out. Check your connection and try again.", 504) from None
        except OSError:
            raise UpdateError("Cannot access this installation. Check its folder permissions.", 500) from None
        if result.returncode and not allow_failure:
            raise UpdateError(message)
        return result

    checkout = git("rev-parse", "--show-toplevel", message="This is not a Git installation. Install ComfyGallery using Git or ComfyUI Manager to enable updates.").stdout.strip()
    if Path(checkout).resolve() != root:
        raise UpdateError("This folder is not a separate Git installation of ComfyGallery.", 400)

    def require_clean():
        if git("status", "--porcelain", "--untracked-files=normal").stdout.strip():
            raise UpdateError("Update paused: this installation has local changes. Commit or back them up before updating; nothing was overwritten.")

    require_clean()
    branch = git("symbolic-ref", "--quiet", "--short", "HEAD",
                 message="This installation is pinned to a commit. Switch to a tracking branch before updating.").stdout.strip()
    remote = git("config", "--get", f"branch.{branch}.remote",
                 message="This branch has no update source. Configure its upstream branch first.").stdout.strip()
    remote_ref = git("config", "--get", f"branch.{branch}.merge",
                     message="This branch has no update source. Configure its upstream branch first.").stdout.strip()
    if not remote or remote == "." or remote.startswith("-") or not remote_ref.startswith("refs/heads/"):
        raise UpdateError("This branch has no supported remote update source.")
    before = git("rev-parse", "HEAD").stdout.strip()
    git("fetch", "--no-tags", "--", remote, remote_ref,
        message="Could not download the update. Check your connection and access to the repository.")
    target = git("rev-parse", "FETCH_HEAD").stdout.strip()
    # Recheck after network I/O in case someone edited or switched branches.
    require_clean()
    if git("rev-parse", "HEAD").stdout.strip() != before or git("symbolic-ref", "--short", "HEAD").stdout.strip() != branch:
        raise UpdateError("The checkout changed during the update. Please try again.")
    if before == target:
        return {"status": "current", "message": "You're up to date."}
    if git("merge-base", "--is-ancestor", before, target, allow_failure=True).returncode:
        raise UpdateError("Update paused: this branch has local commits that differ from the update source. Nothing was overwritten.")
    git("merge", "--ff-only", "--no-edit", "--no-overwrite-ignore", target,
        message="The update could not be applied safely. Check local changes and folder permissions.")
    return {"status": "updated", "message": "Update installed. Restart ComfyUI to finish. For standalone Gallery, restart its server."}

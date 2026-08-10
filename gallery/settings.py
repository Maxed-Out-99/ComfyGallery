"""Persisted user settings (currently: the folders added from the UI).

Kept as a small JSON file next to the code so added folders survive restarts.
A broken or unreadable file is treated as "no extra folders" rather than as a
fatal error - the gallery should always start.
"""

import json
import os

from .media import log

SETTINGS_VERSION = 1


class Settings:
    def __init__(self, path):
        self.path = path
        self.folders = []  # [{"path": str, "label": str}]
        self.load()

    def load(self):
        if not os.path.isfile(self.path):
            return
        try:
            with open(self.path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
        except (OSError, ValueError) as exc:
            log(f"Ignoring unreadable settings file: {exc}", "warn")
            return

        folders = []
        for entry in data.get("folders") or []:
            if not isinstance(entry, dict):
                continue
            path = str(entry.get("path") or "").strip()
            if not path:
                continue
            folders.append({"path": path, "label": str(entry.get("label") or "").strip()})
        self.folders = folders

    def save(self):
        payload = {"version": SETTINGS_VERSION, "folders": self.folders}
        try:
            temp_path = f"{self.path}.tmp"
            with open(temp_path, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, indent=2)
            os.replace(temp_path, self.path)
        except OSError as exc:
            log(f"Could not save settings: {exc}", "error")

    def add_folder(self, path, label):
        self.folders.append({"path": path, "label": label})
        self.save()

    def remove_label(self, label):
        before = len(self.folders)
        self.folders = [entry for entry in self.folders if entry["label"] != label]
        if len(self.folders) != before:
            self.save()
        return len(self.folders) != before

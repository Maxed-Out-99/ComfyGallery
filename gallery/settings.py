"""Persisted folder registrations and display names.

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
        self.folder_labels = {}  # {normalized root path: display label}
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

        if not isinstance(data, dict):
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

        labels = data.get("folder_labels")
        if isinstance(labels, dict):
            self.folder_labels = {
                os.path.normcase(path): label.strip()
                for path, label in labels.items()
                if path and isinstance(label, str) and label.strip()
            }

    def _save(self, folders, folder_labels):
        payload = {
            "version": SETTINGS_VERSION,
            "folders": folders,
            "folder_labels": folder_labels,
        }
        try:
            temp_path = f"{self.path}.tmp"
            with open(temp_path, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, indent=2)
            os.replace(temp_path, self.path)
        except OSError as exc:
            log(f"Could not save settings: {exc}", "error")
            return False
        self.folders = folders
        self.folder_labels = folder_labels
        return True

    def add_folder(self, path, label):
        return self._save([*self.folders, {"path": path, "label": label}], self.folder_labels)

    def remove_folder(self, path):
        key = os.path.normcase(path)
        folders = [
            entry for entry in self.folders
            if os.path.normcase(os.path.realpath(entry["path"])) != key
        ]
        labels = self.folder_labels.copy()
        labels.pop(key, None)
        return self._save(folders, labels)

    def set_folder_label(self, path, label):
        labels = {**self.folder_labels, os.path.normcase(path): label}
        return self._save(self.folders, labels)

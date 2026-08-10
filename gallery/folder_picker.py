"""Native "choose a folder" dialog.

Run as a script (``python folder_picker.py``); prints a single JSON line:
``{"path": "..."}``, ``{"cancelled": true}`` or ``{"error": "..."}``.

It runs in its own process because the dialog is modal and would otherwise
block the gallery's event loop for as long as it stays open.

On Windows this uses the modern Explorer picker (IFileOpenDialog in folder
mode) rather than the old tree-style browser, so it looks like the folder
dialog every other desktop app shows. tkinter is the fallback everywhere else.
"""

import argparse
import json
import os
import sys
import threading
import time

# --- Windows: IFileOpenDialog via ctypes -----------------------------------

CLSID_FILE_OPEN_DIALOG = "{DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7}"
IID_IFILE_OPEN_DIALOG = "{D57C7288-D4AD-4768-BE02-9D969532D960}"
IID_ISHELL_ITEM = "{43826D1E-E718-42EE-BC55-A1E261C37BFE}"

FOS_PICKFOLDERS = 0x00000020
FOS_FORCEFILESYSTEM = 0x00000040
FOS_NOCHANGEDIR = 0x00000008
FOS_PATHMUSTEXIST = 0x00000800

SIGDN_FILESYSPATH = 0x80058000
ERROR_CANCELLED_HRESULT = -2147023673  # 0x800704C7 as a signed long

# IFileDialog vtable slots (after the three IUnknown entries).
VT_RELEASE = 2
VT_SHOW = 3
VT_SET_OPTIONS = 9
VT_GET_OPTIONS = 10
VT_SET_DEFAULT_FOLDER = 11
VT_SET_TITLE = 17
VT_GET_RESULT = 20
# IShellItem
VT_GET_DISPLAY_NAME = 5


def _windows_pick(title, start_dir, show=True):
    import ctypes
    from ctypes import POINTER, byref, c_void_p, c_ulong, c_wchar_p

    ole32 = ctypes.windll.ole32
    shell32 = ctypes.windll.shell32

    class GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", ctypes.c_ulong),
            ("Data2", ctypes.c_ushort),
            ("Data3", ctypes.c_ushort),
            ("Data4", ctypes.c_ubyte * 8),
        ]

        def __init__(self, text):
            super().__init__()
            if ole32.CLSIDFromString(ctypes.c_wchar_p(text), byref(self)) != 0:
                raise OSError(f"Bad GUID {text}")

    def method(pointer, slot, *arg_types):
        """Bind vtable entry `slot` of the COM object at `pointer`."""
        vtable = ctypes.cast(pointer, POINTER(POINTER(c_void_p))).contents
        prototype = ctypes.WINFUNCTYPE(ctypes.c_long, c_void_p, *arg_types)
        return prototype(vtable[slot])

    try:
        # Without this the dialog renders blurry on scaled displays.
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass

    ole32.CoInitializeEx(None, 0x2)  # apartment-threaded, required for the shell
    dialog = c_void_p()
    result = ole32.CoCreateInstance(
        byref(GUID(CLSID_FILE_OPEN_DIALOG)), None, 1,
        byref(GUID(IID_IFILE_OPEN_DIALOG)), byref(dialog),
    )
    if result != 0:
        raise OSError(f"CoCreateInstance failed (0x{result & 0xFFFFFFFF:08X})")

    try:
        options = c_ulong()
        method(dialog, VT_GET_OPTIONS, POINTER(c_ulong))(dialog, byref(options))
        method(dialog, VT_SET_OPTIONS, c_ulong)(
            dialog,
            options.value | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM
            | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR,
        )
        method(dialog, VT_SET_TITLE, c_wchar_p)(dialog, title)

        if start_dir and os.path.isdir(start_dir):
            item = c_void_p()
            created = shell32.SHCreateItemFromParsingName(
                c_wchar_p(start_dir), None, byref(GUID(IID_ISHELL_ITEM)), byref(item),
            )
            if created == 0:
                # "Default" rather than "current" so Windows can still restore
                # the last folder the user picked on later visits.
                method(dialog, VT_SET_DEFAULT_FOLDER, c_void_p)(dialog, item)
                method(item, VT_RELEASE)(item)

        if not show:
            return None  # configuration-only path, used by the check script

        _raise_dialog_to_front()
        shown = method(dialog, VT_SHOW, c_void_p)(dialog, None)
        if shown == ERROR_CANCELLED_HRESULT:
            return None
        if shown != 0:
            raise OSError(f"Dialog failed (0x{shown & 0xFFFFFFFF:08X})")

        item = c_void_p()
        if method(dialog, VT_GET_RESULT, POINTER(c_void_p))(dialog, byref(item)) != 0:
            raise OSError("Could not read the selected folder")
        try:
            name = c_wchar_p()
            if method(item, VT_GET_DISPLAY_NAME, c_ulong, POINTER(c_wchar_p))(
                item, SIGDN_FILESYSPATH, byref(name),
            ) != 0:
                raise OSError("Could not read the selected folder")
            path = name.value
            ole32.CoTaskMemFree(name)
            return path
        finally:
            method(item, VT_RELEASE)(item)
    finally:
        method(dialog, VT_RELEASE)(dialog)
        ole32.CoUninitialize()


def _raise_dialog_to_front():
    """Windows only lets the foreground process hand out focus, and that's the
    browser, not us - so the picker would open behind it. Once the dialog
    exists, pull it forward by borrowing the foreground thread's input queue."""
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    thread_id = ctypes.windll.kernel32.GetCurrentThreadId()

    # Explicit signatures: HWND_TOPMOST (-1) must travel as a pointer-sized
    # value, which ctypes gets wrong on 64-bit without them.
    user32.SetWindowPos.argtypes = [
        wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int,
        ctypes.c_int, ctypes.c_int, wintypes.UINT,
    ]
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.BringWindowToTop.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, wintypes.LPDWORD]
    user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]

    def worker():
        callback_type = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
        deadline = time.monotonic() + 8.0

        while time.monotonic() < deadline:
            found = []

            def on_window(hwnd, _lparam):
                if user32.IsWindowVisible(hwnd):
                    found.append(hwnd)
                    return False
                return True

            user32.EnumThreadWindows(thread_id, callback_type(on_window), 0)
            if found:
                hwnd = found[0]
                # Topmost first: even if focus is refused, it stays on top.
                user32.SetWindowPos(hwnd, -1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010)
                foreground = user32.GetForegroundWindow()
                other = user32.GetWindowThreadProcessId(foreground, None)
                user32.AttachThreadInput(other, thread_id, True)
                user32.SetForegroundWindow(hwnd)
                user32.BringWindowToTop(hwnd)
                user32.AttachThreadInput(other, thread_id, False)
                return
            time.sleep(0.05)

    threading.Thread(target=worker, daemon=True).start()


# --- fallback --------------------------------------------------------------


def _tk_pick(title, start_dir):
    import tkinter
    from tkinter import filedialog

    root = tkinter.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        path = filedialog.askdirectory(
            title=title,
            initialdir=start_dir if start_dir and os.path.isdir(start_dir) else None,
            mustexist=True,
            parent=root,
        )
    finally:
        root.destroy()
    return path or None


def pick_folder(title="Add a folder to ComfyGallery", start_dir=None):
    """Return the chosen folder, or None if the user cancelled."""
    if os.name == "nt":
        try:
            return _windows_pick(title, start_dir)
        except Exception as exc:
            # Not fatal - tkinter can still put a dialog up - but worth saying
            # out loud in the gallery's console so it's diagnosable.
            print(f"Explorer picker unavailable ({exc!r}); using the basic dialog.",
                  file=sys.stderr)
    return _tk_pick(title, start_dir)


def main():
    parser = argparse.ArgumentParser(prog="folder_picker.py")
    parser.add_argument("--title", default="Add a folder to ComfyGallery")
    parser.add_argument("--start", default=None)
    args = parser.parse_args()

    try:
        path = pick_folder(args.title, args.start)
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        return 0

    print(json.dumps({"path": path} if path else {"cancelled": True}))
    return 0


if __name__ == "__main__":
    sys.exit(main())

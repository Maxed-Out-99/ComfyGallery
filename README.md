# ComfyGallery

A fast, modern media browser for ComfyUI. Hit **Gallery** in the top menu and your `output` and `input` folders open in a real gallery instead of a file explorer.

Originally based on [WASasquatch/ComfyGallery](https://github.com/WASasquatch/ComfyGallery). This version was vibe coded with a pile of AI agents, then fully refactored by Fable 5, and it has been feature complete since.

> **SCREENSHOT PLACEHOLDER:** main grid view

## Why you'd use it

Mostly because Explorer is a bad place to look at generations. A few things it does better:

- New files show up as they render, so you can leave it open on a second monitor and just watch a batch come in.
- You can pull images into a side panel with 2 to 16 slots and look at a whole batch at once, or wipe between two of them with a draggable divider when you're chasing a seed or a settings change.
- Search actually reads the prompt and workflow data baked into your PNGs, not just filenames, and the same metadata is one click away in the viewer along with the workflow JSON.
- Videos loop and preview on hover with real thumbnails, and folders sort by their newest file instead of alphabetically, which is how you'd want it when everything is named `ComfyUI_00042_`.

Point it at whatever folders you want, it remembers them, and it never moves or changes anything on disk. Press `?` in the gallery for the keyboard shortcuts.

> **SCREEN RECORDING PLACEHOLDER:** Multi-View and Compare in action

> **SCREENSHOT PLACEHOLDER:** lightbox with metadata panel open

## Install

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/Maxed-Out-99/ComfyGallery.git
```

Restart ComfyUI. That's it.

Video thumbnails use `ffmpeg` if it's on your PATH, otherwise the bundled `imageio-ffmpeg` from `requirements.txt` handles it.

## Launching

Click **Gallery** in the ComfyUI top menu. It starts the server if it isn't running and opens a new tab at `http://127.0.0.1:8190`.

You can also run `Launch.bat` (Windows) or `Launch.sh` (Linux/macOS) directly, with these optional arguments:

- `--host` and `--port` to change where it serves (default `127.0.0.1:8190`)
- `--no-browser` to skip opening a tab
- `--purge-cache` to wipe the thumbnail cache on start
- `--image-paths` for extra media folders, comma separated
- `--comfyui-path` to point at your ComfyUI root

## Support

If this saves you time, [Patreon](https://www.patreon.com/c/MaxedOut99) is the place. Entirely optional, the gallery is free and always will be.

## Credits and license

Built on the original [ComfyGallery by WASasquatch](https://github.com/WASasquatch/ComfyGallery). Big thanks for the starting point and for being cool about this fork growing into its own thing.

GPL-3.0, same as the original. See [LICENSE](LICENSE).

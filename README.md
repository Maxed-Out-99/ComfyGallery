# ComfyGallery

A fast, modern media browser for ComfyUI. Hit **Gallery** in the top menu and your `output` and `input` folders open in a real gallery instead of a file explorer.

Originally based on [WASasquatch/ComfyGallery](https://github.com/WASasquatch/ComfyGallery). This version was vibe coded with a pile of AI agents, then fully refactored by Fable 5, and it has been feature complete since.

> **SCREENSHOT PLACEHOLDER:** main grid view

## Why you'd use it

- **It's right there.** One button in the ComfyUI menu. Runs as its own lightweight server next to ComfyUI, so it never fights for the UI thread.
- **New generations show up live.** The folder you're looking at is watched, new files land highlighted, no refresh.
- **Multi-View.** A resizable side panel with 2, 4, 6, 9 or 16 slots. Drag images in and judge a batch side by side instead of clicking back and forth.
- **Compare.** A/B wipe with a draggable divider, standalone or inside any Multi-View slot. Good for seed and settings comparisons.
- **Real search.** Streamed search across filenames, prompts and embedded workflow data, scoped to the folder you're in and everything under it.
- **Metadata that's actually useful.** Model, sampler, steps, CFG, seed, prompt and negative prompt pulled from PNGs, one click to copy, one click to download the workflow JSON.
- **Video, properly.** ffmpeg thumbnails, hover previews with duration, seek, loop and mute.
- **Any folder you want.** Add folders from the picker in the top left. They stick between restarts, and removing one only takes it off the list. Nothing on disk is touched.
- **The rest.** Zoom, pan, rotate, slideshow, fullscreen, masonry or grid, thumbnail size slider, multi-select with bulk download and delete, dark and light themes, shareable folder URLs.

Press `?` in the gallery for every keyboard shortcut.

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

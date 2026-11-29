# ComfyGallery

An image and video gallery for ComfyUI when Windows File Explorer is annoying. 👌

<img width="2559" height="1392" alt="ComfyGallery main gallery" src="https://github.com/user-attachments/assets/375edaa2-218d-46e4-86ea-fddf3bfa6204" />

## Feature Walkthrough

https://github.com/user-attachments/assets/5e3cbd95-6162-4cb9-859d-f0647c9a50c4

## Install

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/Maxed-Out-99/ComfyGallery.git
```

Restart ComfyUI. Video thumbnails use `ffmpeg` when it is available on your PATH, otherwise ComfyGallery uses the bundled `imageio-ffmpeg` dependency.

## Launching

Click **Gallery** in the ComfyUI top menu.

<img width="2559" height="1391" alt="ComfyGallery launch button" src="https://github.com/user-attachments/assets/41e667e0-d628-44e7-84b1-144b97296442" />

- **ComfyUI Desktop (v1 or v2):** Gallery opens inside the existing Desktop window. Use the upper-right controls to minimize Gallery, dock or expand it, or close Gallery and stop its server. Drag an edge to move or resize a docked Gallery. Its position and width are remembered.
- **Portable or browser installs:** Gallery opens in a browser tab at `http://127.0.0.1:8190`. Allow pop-ups for ComfyUI if the tab is blocked.

You can also run `Launch.bat` on Windows or `Launch.sh` on Linux/macOS.

## Updating

For a Git installation, open Gallery's **three-dot menu → Update**. ComfyGallery safely downloads fast-forward updates from the current branch and tells you when to restart. It will stop instead of overwriting local edits or conflicting commits.

Git must be installed. ZIP downloads need to be reinstalled with Git or ComfyUI Manager before the in-app updater can be used.

## Features

- New files appear while ComfyUI is generating them.
- Masonry and grid layouts, adjustable thumbnail sizes, sorting, and filtering.
- Search reads filenames, prompts, and workflow metadata.
- Image and video viewer with zoom, pan, rotation, slideshow, metadata, and download controls.
- Video thumbnails, hover previews, looping, seeking, and audio controls.
- Multi-View for viewing 2–16 items together.
- Compare mode with a draggable A/B divider.
- Freeform mode for arranging, selecting, moving, and resizing groups of images on a canvas.
- Drag original media into ComfyUI, including embedded workflows.
- Execution progress inside the embedded Desktop gallery.
- Right-click actions for copying images or paths, opening workflows, and deleting media.
- Folder pinning, renaming, and deletion.

Browsing and viewing do not modify your files. Actions that rename or permanently delete a file or folder require an explicit menu choice and confirmation.

Press `?` inside Gallery to see the keyboard shortcuts.

### Multi-View

<img width="2559" height="1393" alt="ComfyGallery Multi-View" src="https://github.com/user-attachments/assets/0f2d65eb-ccfc-4af4-9dc2-7cee820fc47a" />

Click an item in Multi-View to open it in the viewer. Drag panels to swap or move them. The Freeform tab creates a collage that preserves each image's proportions; scroll to zoom, drag the canvas to pan, and Ctrl-drag to select multiple items.

### Workflow information

<img width="2559" height="1392" alt="ComfyGallery workflow information panel" src="https://github.com/user-attachments/assets/67ec8c40-584c-4b44-907b-ed8522a2ef08" />

PNG text metadata and prefixed WebP/JPEG EXIF workflow metadata are supported. **Open Workflow** sends a readable embedded workflow back to the ComfyUI window that launched Gallery.

### Compare

<img width="2559" height="1388" alt="ComfyGallery image comparison" src="https://github.com/user-attachments/assets/7effe5cb-50b8-4eca-a02f-0f55ed13c5c3" />

## Standalone options

- `--host` and `--port` change where Gallery is served (default `127.0.0.1:8190`).
- `--no-browser` prevents Gallery from opening a browser tab.
- `--purge-cache` clears the thumbnail cache at startup.
- `--image-paths` adds comma-separated media folders.
- `--comfyui-path` points Gallery at a ComfyUI installation.

## Feedback and support

Report bugs or request features through GitHub. For help or chat, join the [Maxed Out Discord](https://discord.gg/PnByrJPz5G).

If you would like to support the project, visit [Patreon](https://www.patreon.com/MaxedOut99). ComfyGallery is free and always will be.

## Credits and license

Originally based on [WASasquatch/ComfyGallery](https://github.com/WASasquatch/ComfyGallery). Thanks to the original project for the starting point.

Licensed under GPL-3.0, like the original. See [LICENSE](LICENSE).

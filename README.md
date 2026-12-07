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

Restart ComfyUI.

## Launching

Click **Gallery** in the ComfyUI top menu.

<img width="2559" height="1391" alt="ComfyGallery launch button" src="https://github.com/user-attachments/assets/41e667e0-d628-44e7-84b1-144b97296442" />

- **ComfyUI Desktop (v1 or v2):** Gallery opens inside the existing Desktop window. Press `G` to show or hide it while keeping your place. To change the key, find **Toggle ComfyGallery** in ComfyUI’s keybinding settings. Use the upper-right controls to minimize Gallery, dock or expand it, or close Gallery and stop its server. Drag the edge facing the canvas to resize a docked Gallery. Alt-drag that edge or drag the outside edge to move Gallery. Its position and width are remembered.
- **Portable or browser installs:** Gallery opens in a browser tab at `http://127.0.0.1:8190`.

To run Gallery on its own, use `Launch Comfy Gallery.bat` on Windows or `Launch Comfy Gallery.sh` on Linux/macOS.

## Updating

For a Git installation, open Gallery's **three-dot menu → Update**.

## Features

- **Reuse workflows from your outputs.** Drag media into ComfyUI to bring back its embedded workflow.
- **Find outputs by what made them.** Search prompts and workflow metadata to track down a generation.
- **Compare and curate outputs.** Review up to 16 items in Multi-View, inspect differences with a draggable A/B slider, or arrange images on a Freeform canvas.
- **Follow generations live.** New outputs appear as they’re created, and the docked ComfyUI Desktop gallery shows execution progress.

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

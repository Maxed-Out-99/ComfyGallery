import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const BUTTON_ID = "comfygallery-launch-button";
const EXTENSION_NAME = "Comfy.ComfyGalleryButton";

function showToast(severity, summary, detail) {
  const toast = app.extensionManager?.toast;
  if (toast?.add) {
    toast.add({ severity, summary, detail, life: 4000 });
    return;
  }

  if (severity === "error") {
    console.error(`${summary}: ${detail}`);
  } else {
    console.log(`${summary}: ${detail}`);
  }
}

async function launchGallery() {
  let response;

  try {
    response = await api.fetchApi("/comfygallery/launch", { method: "POST" });
  } catch (error) {
    showToast("error", "ComfyGallery", `Launch request failed: ${error}`);
    return;
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok || !payload || payload.status === "error") {
    const message = payload?.message || `Launch failed (HTTP ${response.status})`;
    showToast("error", "ComfyGallery", message);
    return;
  }

  const targetUrl = payload.url || "http://127.0.0.1:8190";
  window.open(targetUrl, "_blank", "noopener");

  if (payload.status === "started") {
    showToast("success", "ComfyGallery", "ComfyGallery started.");
  } else if (payload.status === "restarted") {
    showToast("success", "ComfyGallery", "An outdated ComfyGallery instance was detected and restarted.");
  }
}

// --- drag and drop from the gallery window ---------------------------------
//
// A drag between two browser windows can't carry a real file, so ComfyUI's own
// drop handler sees nothing to load. The gallery puts the media's URL on the
// drag instead (plus this custom type, which carries the real filenames), so
// here we fetch it, rebuild it as a File, and hand it to ComfyUI exactly as if
// it had been dropped in from Explorer -- workflow metadata and all.

const DRAG_TYPE = "application/x-comfygallery";

function readDragItems(dataTransfer) {
  if (!dataTransfer?.types?.includes(DRAG_TYPE)) {
    return null;
  }
  try {
    const items = JSON.parse(dataTransfer.getData(DRAG_TYPE));
    return Array.isArray(items) && items.length ? items : null;
  } catch {
    return null;
  }
}

async function fetchAsFile({ url, name }) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const blob = await response.blob();
  return new File([blob], name, { type: blob.type });
}

async function dropGalleryItems(items) {
  let files;
  try {
    files = await Promise.all(items.map(fetchAsFile));
  } catch (error) {
    showToast("error", "ComfyGallery", `Could not read the dragged file: ${error}`);
    return;
  }

  // Several images at once become a single batch node, which is what core does
  // for a multi-file drop; anything else is loaded one by one.
  const images = files.filter((file) => file.type.startsWith("image"));
  if (images.length > 1 && app.handleFileList) {
    await app.handleFileList(images);
    files = files.filter((file) => !images.includes(file));
  }
  for (const file of files) {
    await app.handleFile(file, "file_drop");
  }
}

function onGalleryDragOver(event) {
  if (!event.dataTransfer?.types?.includes(DRAG_TYPE)) return;
  // Without this the browser refuses the drop outright.
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
}

function onGalleryDrop(event) {
  const items = readDragItems(event.dataTransfer);
  if (!items) return;

  // Runs in the capture phase, so core's own document-level drop handler never
  // sees this event and can't also react to it.
  event.preventDefault();
  event.stopPropagation();

  // graph_mouse only tracks mousemove, so it is stale for a drag that came from
  // another window. Sync it here (before any await) so new nodes land under the
  // cursor rather than wherever the mouse last was.
  try {
    app.canvas.adjustMouseEvent(event);
    app.canvas.graph_mouse[0] = event.canvasX;
    app.canvas.graph_mouse[1] = event.canvasY;
  } catch {
    /* older canvas API; nodes just land at the last known position */
  }

  dropGalleryItems(items);
}

function registerDropHandler() {
  document.addEventListener("dragover", onGalleryDragOver, true);
  document.addEventListener("drop", onGalleryDrop, true);
}

function createLegacyButton() {
  const menu = document.querySelector(".comfy-menu");
  if (!menu || document.getElementById(BUTTON_ID)) {
    return;
  }

  const button = document.createElement("button");
  button.id = BUTTON_ID;
  button.textContent = "Gallery";
  button.onclick = launchGallery;
  menu.append(button);
}

const STYLE_ID = "comfygallery-button-style";

// The topbar this button sits in is Vue now, and `.comfyui-button` renders as a
// flat grey box beside the themed buttons around it. Restyle from the same CSS
// custom properties core's own <Button variant="secondary"> resolves to, so the
// button follows whatever colour palette is selected instead of hardcoding one.
function injectStyles() {
  if (document.getElementById(STYLE_ID)) {
    return;
  }

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
#${BUTTON_ID} {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: calc(var(--spacing, 0.25rem) * 2);
  height: calc(var(--spacing, 0.25rem) * 8);
  margin: 0;
  padding: calc(var(--spacing, 0.25rem) * 2);
  border: none;
  border-radius: var(--radius-lg, 0.5rem);
  background-color: var(--secondary-background, #3a3a3a);
  color: var(--base-foreground, #eee);
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s, background-color 0.15s;
}
#${BUTTON_ID}:hover {
  background-color: var(--secondary-background-hover, #4a4a4a);
}
/* ComfyButton nests our content inside its own <span>, so the icon and label
   need their own flex row to sit on one baseline with a gap. */
#${BUTTON_ID} .comfygallery-button-content {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--spacing, 0.25rem) * 2);
}
`;
  document.head.appendChild(style);
}

async function createModernButton() {
  if (!app.menu?.actionsGroup || document.getElementById(BUTTON_ID)) {
    return false;
  }

  injectStyles();

  // Icon is an iconify class, not ComfyButton's `icon` option: that emits
  // `mdi mdi-<name>` for a font the frontend no longer ships, which is why this
  // button used to show text only. `icon-[lucide--images]` is verified present
  // in the built CSS -- classes for icons unused at build time don't exist.
  const { ComfyButton } = await import("../../scripts/ui/components/button.js");
  const label = document.createElement("span");
  label.className = "comfygallery-button-content";
  label.innerHTML = '<i class="icon-[lucide--images] size-4"></i><span>Gallery</span>';

  const button = new ComfyButton({
    content: label,
    tooltip: "Open ComfyGallery",
    classList: "comfyui-menu-mobile-collapse",
    action: launchGallery,
  });

  button.element.id = BUTTON_ID;
  app.menu.actionsGroup.element.after(button.element);
  return true;
}

app.registerExtension({
  name: EXTENSION_NAME,
  async setup() {
    registerDropHandler();
    try {
      const created = await createModernButton();
      if (!created) {
        createLegacyButton();
      }
    } catch {
      createLegacyButton();
    }
  },
});
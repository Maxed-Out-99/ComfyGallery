import { app } from "../../scripts/app.js";
import { clearDesktopDragItems, getDesktopDragItems, normalizeGalleryItems } from "./gallery_host.js";
import { galleryDragEvent, galleryFileTransfer, galleryImageType, galleryNodeElement } from "./gallery_node_drop.js";

const DRAG_TYPE = "application/x-comfygallery";
const galleryOrigins = new Set(["http://127.0.0.1:8190"]);
let registered = false;
let importing = false;

export function registerGalleryOrigin(url) {
  galleryOrigins.add(new URL(url).origin);
}

function normalize(items) {
  for (const origin of galleryOrigins) {
    const result = normalizeGalleryItems(items, origin);
    if (result) return result;
  }
  return null;
}

function readDragItems(transfer) {
  // An embedded drag is authenticated by its iframe window and origin. This
  // survives Chromium stripping custom MIME types at the iframe boundary.
  const embedded = getDesktopDragItems();
  if (embedded) return embedded;
  if (!transfer) return null;
  try {
    const payload = transfer.getData(DRAG_TYPE);
    if (payload) {
      const items = normalize(JSON.parse(payload));
      if (items) return items;
    }
    // URI lists survive more browser/OS drag paths than custom formats.
    const urls = transfer.getData("text/uri-list").split(/\r?\n/)
      .map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
    return normalize(urls.map((value) => {
      const url = new URL(value);
      const name = url.searchParams.get("path")?.split(/[\\/]/).pop();
      return { url: url.href, name };
    }));
  } catch {
    return null;
  }
}

async function fetchAsFile({ url, name }) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const blob = await response.blob();
  return new File([blob], name, { type: blob.type });
}

async function loadEmbeddedWorkflow(item) {
  const url = new URL(item.url);
  url.pathname = "/api/workflow";
  url.searchParams.delete("download");
  let workflow;
  try {
    const response = await fetch(url);
    if (!response.ok) return false;
    workflow = await response.json();
  } catch {
    return false;
  }
  if (!Array.isArray(workflow?.nodes)) return false;
  // Use the same workflow loader as a normal file drop. Reading the embedded
  // JSON on the server also works when a browser's media parser lacks support
  // for that media format, and avoids downloading the entire original first.
  const name = item.name.replace(/\.[^.]+$/, "");
  const result = await app.loadGraphData(workflow, true, true, name, { openSource: "file_drop" });
  if (result === false) throw new Error(`Could not load the workflow in ${item.name}`);
  return true;
}

async function importItems(items, { workflowOnly = false, event, target } = {}) {
  let files;
  if (event) {
    const canvas = app.canvas;
    try {
      canvas.adjustMouseEvent(event);
      canvas.graph_mouse[0] = event.canvasX;
      canvas.graph_mouse[1] = event.canvasY;
    } catch { /* workflow loading also works with older canvas APIs */ }

    const nodeElement = galleryNodeElement(target);
    const graph = canvas?.graph;
    if (!workflowOnly && graph && items.every(galleryImageType) &&
        (target === (canvas.canvas || app.canvasEl) || nodeElement)) {
      const node = (nodeElement && graph.getNodeById?.(nodeElement.dataset.nodeId))
        || graph.getNodeOnPos?.(event.canvasX, event.canvasY);
      if (node?.onDragDrop) {
        files = await Promise.all(items.map(fetchAsFile));
        const point = { x: event.clientX, y: event.clientY };
        const transfer = galleryFileTransfer(files);
        const over = galleryDragEvent("dragover", point, transfer);
        // Let ComfyUI's node validate, upload and select the image as it does
        // for an OS file drop. A declined drop follows Gallery's usual route.
        if ((!node.onDragOver || node.onDragOver(over)) &&
            await node.onDragDrop(galleryDragEvent("drop", point, transfer))) return;
      }
    }
  }
  if (items.length === 1 && await loadEmbeddedWorkflow(items[0])) return;
  if (workflowOnly) throw new Error("This file has no readable embedded workflow.");
  files ??= await Promise.all(items.map(fetchAsFile));
  const images = files.filter((file) => file.type.startsWith("image/"));
  if (images.length > 1 && app.handleFileList) {
    await app.handleFileList(images);
    for (const file of files.filter((file) => !images.includes(file))) {
      await app.handleFile(file, "file_drop");
    }
  } else {
    for (const file of files) await app.handleFile(file, "file_drop");
  }
}

function insideGallery(event) {
  return event.target instanceof Element && Boolean(event.target.closest("#comfygallery-desktop-view"));
}

export function registerGalleryDropHandler(showToast) {
  if (registered) return;
  registered = true;
  window.addEventListener("comfygallery-import", async ({ detail }) => {
    const { items, point, workflowOnly, quiet, resolve, reject } = detail;
    if (importing) { reject(new Error("Wait for the current gallery import to finish.")); return; }
    importing = true;
    try {
      const event = point && new MouseEvent("drop", { clientX: point.x, clientY: point.y });
      await importItems(items, { workflowOnly, event, target: point?.target });
      resolve();
    } catch (error) {
      if (!quiet) showToast("error", "ComfyGallery", `Could not open media: ${error.message || error}`);
      reject(error);
    } finally { importing = false; }
  });
  const allowDrop = (event) => {
    if (insideGallery(event)) return;
    const types = Array.from(event.dataTransfer?.types || []);
    const ownDrag = Boolean(getDesktopDragItems()) || types.includes(DRAG_TYPE);
    // For a portable browser drag, the protected dragover payload can expose
    // only text/uri-list. Accept URLs over the canvas, then validate on drop.
    const canvas = app.canvas?.canvas || app.canvasEl;
    const uriOverCanvas = types.includes("text/uri-list") && event.target === canvas;
    if (!ownDrag && !uriOverCanvas) return;
    event.preventDefault();
    // A later canvas/extension dragover handler can set dropEffect to 'none'.
    // Claim our drag at window capture so the copy cursor and drop stay valid.
    event.stopImmediatePropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  window.addEventListener("dragenter", allowDrop, true);
  window.addEventListener("dragover", allowDrop, true);
  window.addEventListener("drop", (event) => {
    if (insideGallery(event)) return;
    const items = readDragItems(event.dataTransfer);
    if (!items) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearDesktopDragItems();
    if (importing) {
      showToast("info", "ComfyGallery", "Wait for the current gallery drop to finish.");
      return;
    }
    importing = true;
    importItems(items, { event, target: event.target })
      .catch((error) => showToast("error", "ComfyGallery", `Drop failed: ${error.message || error}`))
      .finally(() => { importing = false; });
  }, true);
  window.addEventListener("dragend", clearDesktopDragItems, true);
}

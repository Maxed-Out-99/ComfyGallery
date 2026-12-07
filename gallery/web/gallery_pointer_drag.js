import { app } from "../../scripts/app.js";
import { galleryDragEvent, galleryFileTransfer, galleryImageType, galleryNodeElement } from "./gallery_node_drop.js";

// Electron's native drag routing between an out-of-process iframe and its
// host can reject a drop before JS receives it. Embedded drags use pointer
// events on a transparent host overlay instead; portable tabs stay native.
export function beginGalleryPointerDrag({ frame, items, x, y, send, onDrop }) {
  const events = new AbortController();
  const { signal } = events;
  const layer = document.createElement("div");
  Object.assign(layer.style, { position: "fixed", inset: "0", zIndex: "2147483645", cursor: "grabbing", userSelect: "none" });
  layer.tabIndex = -1;
  layer.setAttribute("aria-label", "Drag gallery media. Escape cancels.");
  const ghost = document.createElement("div");
  Object.assign(ghost.style, {
    position: "absolute", pointerEvents: "none", padding: "8px 12px", borderRadius: "7px",
    background: "#17191fee", color: "white", font: "12px system-ui", maxWidth: "280px",
    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", boxShadow: "0 3px 18px #0005",
  });
  layer.appendChild(ghost);
  document.body.appendChild(layer);
  let finished = false;
  let insideFrame = false;
  let hovered = null;
  // Native hover only needs the file names and MIME types. Fetch the actual
  // bytes if the user releases over a node.
  const hoverTransfer = items.every(galleryImageType)
    ? galleryFileTransfer(items.map((item) => new File([], item.name, { type: galleryImageType(item) })))
    : null;

  function targetAt(clientX, clientY) {
    layer.style.pointerEvents = "none";
    const target = document.elementFromPoint(clientX, clientY);
    layer.style.pointerEvents = "";
    if (target === frame) return { kind: "gallery" };
    if (target?.closest("#comfygallery-desktop-view, [role=dialog]")) return { kind: "other" };
    const canvas = app.canvas?.canvas || app.canvasEl;
    const rect = canvas?.getBoundingClientRect();
    if (!rect || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return { kind: "other" };
    }
    return { kind: "workflow", target, hover: galleryNodeElement(target) || (target === canvas ? canvas : null) };
  }
  function updateHover(next, point) {
    if (hovered && hovered !== next) hovered.dispatchEvent(galleryDragEvent("dragleave", point, hoverTransfer));
    hovered = next;
    hovered?.dispatchEvent(galleryDragEvent("dragover", point, hoverTransfer));
  }
  function coordinates(clientX, clientY) {
    const rect = frame.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }
  function move(event) {
    if (finished) return;
    if (event.buttons & 2) { finish(); return; }
    // A release may first be observed as a move with no buttons held.
    // Commit at that position before cleaning up; a later pointerup is a no-op.
    if (event.buttons === 0) {
      release({ button: 0, clientX: event.clientX, clientY: event.clientY,
        preventDefault() {}, stopImmediatePropagation() {} });
      return;
    }
    const { kind: target, hover } = targetAt(event.clientX, event.clientY);
    if (hoverTransfer) updateHover(hover ?? null, { x: event.clientX, y: event.clientY });
    ghost.style.left = `${Math.max(8, Math.min(window.innerWidth - 300, event.clientX + 14))}px`;
    ghost.style.top = `${Math.max(8, Math.min(window.innerHeight - 40, event.clientY + 14))}px`;
    ghost.textContent = target === "workflow" ? "Release to open in ComfyUI" : items.length === 1 ? items[0].name : `${items.length} items`;
    layer.style.cursor = target === "workflow" ? "copy" : target === "gallery" ? "grabbing" : "not-allowed";
    if (target === "gallery") send("drag-over", coordinates(event.clientX, event.clientY));
    else if (insideFrame) send("drag-over", { x: -1, y: -1 });
    insideFrame = target === "gallery";
  }
  function finish() {
    if (finished) return;
    finished = true;
    updateHover(null, { x: -1, y: -1 });
    events.abort();
    layer.remove();
    send("drag-finish");
  }
  function release(event) {
    if (finished || event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const { kind, target } = targetAt(event.clientX, event.clientY);
    if (kind === "gallery") send("drag-drop", coordinates(event.clientX, event.clientY));
    const point = { x: event.clientX, y: event.clientY, target };
    finish();
    if (kind === "workflow") onDrop(items, point);
  }
  window.addEventListener("pointermove", move, { capture: true, signal });
  window.addEventListener("pointerup", release, { capture: true, signal });
  // Cancelling a native dragstart can leave only mouseup on some Electron builds.
  window.addEventListener("mouseup", release, { capture: true, signal });
  window.addEventListener("pointercancel", finish, { signal });
  const cancelRight = (event) => {
    if (event.button !== 2 && event.type !== "contextmenu") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finish();
  };
  window.addEventListener("pointerdown", cancelRight, { capture: true, signal });
  window.addEventListener("mousedown", cancelRight, { capture: true, signal });
  window.addEventListener("contextmenu", cancelRight, { capture: true, signal });
  window.addEventListener("blur", finish, { signal });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      finish();
    }
  }, { capture: true, signal });
  const rect = frame.getBoundingClientRect();
  move({ clientX: rect.left + x, clientY: rect.top + y });
  finish.move = (data) => {
    const rect = frame.getBoundingClientRect();
    move({ clientX: rect.left + data.x, clientY: rect.top + data.y });
  };
  finish.release = (data) => {
    const rect = frame.getBoundingClientRect();
    release({ button: 0, clientX: rect.left + data.x, clientY: rect.top + data.y,
      preventDefault() {}, stopImmediatePropagation() {} });
  };
  return finish;
}

import { subscribeGalleryProgress } from "./gallery_progress.js";
import { beginGalleryPointerDrag } from "./gallery_pointer_drag.js";

export function isDesktopHost() {
  // Detect the current window, including Desktop v1 and v2. The same Python
  // installation can also be visited through an ordinary browser.
  return Boolean(window.__comfyDesktop2 || window.electronAPI || /\bElectron\/[\d.]+/i.test(navigator.userAgent));
}

const HOST_ID = "comfygallery-desktop-view";
const STYLE_ID = "comfygallery-desktop-style";
const CHANNEL = "comfygallery-host";
const GEOMETRY_KEY = "comfygallery.desktop-layout";
const SNAP_DISTANCE = 48;
const MIN_PANEL_WIDTH = 600;
const TOP_GAP = 6;
let activeView = null;
let embeddedDrag = null;
const browserGalleries = new WeakMap();
let browserBridgeInstalled = false;

function importGalleryItems(items, options = {}) {
  return new Promise((resolve, reject) => {
    window.dispatchEvent(new CustomEvent("comfygallery-import", { detail: { items, ...options, resolve, reject } }));
  });
}

function openRequestedWorkflow(data, origin, reply) {
  const items = normalizeGalleryItems([data.item], origin);
  if (!items) return;
  importGalleryItems(items, { workflowOnly: true, quiet: true })
    .then(() => reply("result", { requestId: data.requestId, ok: true }))
    .catch((error) => reply("result", { requestId: data.requestId, ok: false, error: error.message || String(error) }));
}

export function connectBrowserGallery(tab, url) {
  const target = new URL(url);
  browserGalleries.set(tab, target.origin);
  if (!browserBridgeInstalled) {
    browserBridgeInstalled = true;
    window.addEventListener("message", (event) => {
      if (!event.source || browserGalleries.get(event.source) !== event.origin || event.data?.channel !== CHANNEL) return;
      const reply = (type, detail = {}) => event.source.postMessage({ channel: CHANNEL, type, ...detail }, event.origin);
      if (event.data.type === "hello") reply("connect");
      else if (event.data.type === "open-workflow") openRequestedWorkflow(event.data, event.origin, reply);
    });
  }
  target.searchParams.set("comfygalleryHost", location.origin);
  return target.href;
}

export function getDesktopDragItems() {
  return embeddedDrag?.items || null;
}

export function clearDesktopDragItems() {
  embeddedDrag = null;
}

export function minimizeDesktopGallery() {
  return activeView?.minimize() ?? false;
}

export function normalizeGalleryItems(items, origin) {
  if (!Array.isArray(items) || !items.length) return null;
  const normalized = [];
  for (const item of items) {
    try {
      const url = new URL(item.url);
      if (url.origin !== origin || url.pathname !== "/api/file" ||
          !url.searchParams.has("category") || !url.searchParams.has("path")) return null;
      if (typeof item.name !== "string" || !item.name) return null;
      normalized.push({ url: url.href, name: item.name });
    } catch {
      return null;
    }
  }
  return normalized;
}

function readGeometry() {
  try {
    const value = JSON.parse(localStorage.getItem(GEOMETRY_KEY));
    if (value && Number.isFinite(value.fraction)) {
      return { docked: Boolean(value.docked), fraction: Math.max(0.01, Math.min(0.99, value.fraction)), side: value.side === "left" ? "left" : "right" };
    }
  } catch { /* unavailable storage or old preferences */ }
  return { docked: false, fraction: 0.55, side: "right" };
}

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
/* Reserve rgthree's original layout space and restore it on close. Its
   execution tracking stays active; only the overlapping visual is hidden. */
html.comfygallery-host-open rgthree-progress-bar {
  visibility: hidden !important;
  pointer-events: none !important;
}
#${HOST_ID} {
  position: fixed;
  right: 0;
  bottom: 0;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--comfy-menu-bg, #17191f);
  color: var(--fg-color, #eee);
  box-shadow: -2px 0 18px #0005;
}
#${HOST_ID}[inert] { visibility: hidden; }
/* Let ComfyUI draw its notifications above the iframe while they are open. */
html:has([data-testid="error-overlay"], [data-testid="queue-notification-banner"]) #${HOST_ID} {
  z-index: 998;
}
.comfygallery-toolbar-connector {
  position: fixed;
  /* ComfyUI's graph chrome sits at 999. Keep its controls above this strip. */
  z-index: 998;
  pointer-events: none;
  background: var(--comfy-menu-bg, #17191f);
}
.comfygallery-toolbar-connector[hidden] { display: none; }
#${HOST_ID} .comfygallery-host-content { position: relative; flex: 1; min-height: 0; }
#${HOST_ID} iframe { display: block; width: 100%; height: 100%; border: 0; }
#${HOST_ID} .comfygallery-resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -5px;
  z-index: 3;
  width: 10px;
  cursor: col-resize;
  touch-action: none;
}
#${HOST_ID} .comfygallery-resizer.right { left: auto; right: -5px; }
#${HOST_ID}[data-full="true"] .comfygallery-resizer.right { left: auto; right: 0; }
#${HOST_ID}[data-full="false"][data-side="left"] .comfygallery-resizer.left,
#${HOST_ID}[data-full="false"][data-side="right"] .comfygallery-resizer.right { cursor: grab; }
#${HOST_ID}[data-full="true"] .comfygallery-resizer { left: 0; width: 6px; }
#${HOST_ID} .comfygallery-resizer::after {
  content: "";
  position: absolute;
  inset: 0 auto 0 4px;
  width: 2px;
  background: var(--border-color, #454545);
  transition: background 120ms;
}
#${HOST_ID}[data-full="true"] .comfygallery-resizer::after { left: 0; }
#${HOST_ID} .comfygallery-resizer.right::after { left: auto; right: 4px; }
#${HOST_ID}[data-full="true"] .comfygallery-resizer.right::after { right: 0; }
#${HOST_ID} .comfygallery-resizer:hover::after,
#${HOST_ID} .comfygallery-resizer:focus-visible::after { background: #80aaff; }
#${HOST_ID} .comfygallery-host-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 12px;
  background: var(--comfy-menu-bg, #17191f);
  font: 14px system-ui, sans-serif;
}
#${HOST_ID} .comfygallery-host-loading[hidden] { display: none; }
#${HOST_ID} .comfygallery-host-loading button {
  padding: 6px 12px;
  border: 1px solid var(--border-color, #454545);
  border-radius: 6px;
  color: inherit;
  background: var(--secondary-background, #30323a);
  cursor: pointer;
}
.comfygallery-resize-shield {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  cursor: col-resize;
  user-select: none;
  touch-action: none;
}
.comfygallery-resize-hint {
  position: absolute;
  bottom: 28px;
  left: 50%;
  transform: translateX(-50%);
  padding: 10px 16px;
  border-radius: 8px;
  background: #17191fee;
  color: white;
  font: 14px system-ui, sans-serif;
  pointer-events: none;
}
`;
  document.head.appendChild(style);
}

export function openDesktopGallery(url, { reload = false, getShortcut = () => null, onViewChange } = {}) {
  const frameUrl = new URL(url);
  frameUrl.searchParams.set("comfygalleryHost", location.origin);
  if (!reload && activeView?.url === frameUrl.href) {
    activeView.show();
    return;
  }
  activeView?.close();
  injectStyles();
  const geometry = readGeometry();
  let previousFocus = document.activeElement;
  const listeners = new AbortController();
  const { signal } = listeners;
  const host = document.createElement("section");
  host.id = HOST_ID;
  host.setAttribute("aria-label", "ComfyGallery");
  const connector = document.createElement("div");
  connector.className = "comfygallery-toolbar-connector";
  connector.setAttribute("aria-hidden", "true");
  connector.hidden = true;
  const content = document.createElement("div");
  content.className = "comfygallery-host-content";
  const frame = document.createElement("iframe");
  frame.title = "ComfyGallery media browser";
  frame.allow = "fullscreen; autoplay; clipboard-write";
  frame.allowFullscreen = true;
  frame.src = frameUrl.href;
  const loading = document.createElement("div");
  loading.className = "comfygallery-host-loading";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  status.textContent = "Loading ComfyGallery…";
  const closeFallback = document.createElement("button");
  closeFallback.type = "button";
  closeFallback.textContent = "Back to ComfyUI";
  loading.append(status, closeFallback);
  content.append(frame, loading);
  const resizer = document.createElement("div");
  resizer.className = "comfygallery-resizer left";
  resizer.tabIndex = 0;
  resizer.setAttribute("role", "separator");
  resizer.setAttribute("aria-orientation", "vertical");
  resizer.setAttribute("aria-label", "Resize gallery");
  resizer.setAttribute("aria-valuemax", "100");
  const rightResizer = document.createElement("div");
  rightResizer.className = "comfygallery-resizer right";
  rightResizer.tabIndex = 0;
  rightResizer.setAttribute("role", "separator");
  rightResizer.setAttribute("aria-orientation", "vertical");
  rightResizer.setAttribute("aria-label", "Resize gallery from right edge");
  rightResizer.setAttribute("aria-valuemax", "100");
  host.append(content, resizer, rightResizer);

  let width = window.innerWidth * (geometry.docked ? geometry.fraction : 1);
  let resize = null;
  let ready = false;
  let progress;
  const unsubscribeProgress = subscribeGalleryProgress((next) => {
    progress = next;
    if (ready) send("progress", progress);
  });
  let cancelPointerDrag = null;
  let lastSentDocked = null;
  let canvasGutter = null;
  let actionBar = null;
  let workflowTabs = null;
  let legacyTop = null;
  const topObserver = new ResizeObserver(updateTop);
  const loadingTimeout = setTimeout(() => {
    if (!ready) status.textContent = "Gallery did not finish loading. Close it, refresh ComfyUI, and try again.";
  }, 15000);

  function send(type, detail = {}) {
    frame.contentWindow?.postMessage({ channel: CHANNEL, type, ...detail }, frameUrl.origin);
  }
  function updateTop() {
    // Use the permanent action row. The canvas gutter sits below the error
    // and queue notifications too, so its top can jump when they appear.
    const actions = actionBar?.getBoundingClientRect();
    let bottom = actions ? actions.bottom : canvasGutter?.getBoundingClientRect().top ?? 0;
    const tabs = workflowTabs?.getBoundingClientRect();
    const legacy = legacyTop?.getBoundingClientRect();
    const hasTabs = tabs && tabs.bottom > tabs.top;
    if (hasTabs) bottom = Math.max(bottom, tabs.bottom);
    if (legacy && legacy.bottom > legacy.top) bottom = Math.max(bottom, legacy.bottom);
    const panelTop = Math.ceil(bottom) + TOP_GAP;
    host.style.top = `${panelTop}px`;
    connector.hidden = host.inert || !hasTabs;
    if (hasTabs) {
      connector.style.top = `${tabs.bottom}px`;
      connector.style.height = `${panelTop - tabs.bottom}px`;
    }
  }
  function positionPanel(left, right) {
    host.style.left = connector.style.left = left;
    host.style.right = connector.style.right = right;
  }
  function updateWidth(next) {
    const minimum = Math.min(MIN_PANEL_WIDTH, window.innerWidth);
    width = Math.max(minimum, Math.min(window.innerWidth, next));
    const full = width >= window.innerWidth - 1;
    host.style.width = connector.style.width = `${width}px`;
    host.dataset.full = String(full);
    host.dataset.side = geometry.side;
    positionPanel(geometry.side === "left" ? "0" : "auto", geometry.side === "right" ? "0" : "auto");
    const percent = Math.round(width / window.innerWidth * 100);
    for (const [handle, side] of [[resizer, "right"], [rightResizer, "left"]]) {
      handle.setAttribute("aria-valuemin", String(Math.round(minimum / window.innerWidth * 100)));
      handle.setAttribute("aria-valuenow", String(percent));
      handle.setAttribute("aria-valuetext", `Gallery width ${percent}%`);
      handle.title = full ? "Drag to resize Gallery. Double-click to dock."
        : side === geometry.side ? "Drag to resize Gallery. Alt-drag to move. Double-click to expand."
        : "Drag to move Gallery. Double-click to expand.";
    }
    if (ready && lastSentDocked !== !full) {
      lastSentDocked = !full;
      send("state", { docked: !full });
    }
  }
  function remember() {
    geometry.docked = width < window.innerWidth - 1;
    if (geometry.docked) geometry.fraction = width / window.innerWidth;
    try { localStorage.setItem(GEOMETRY_KEY, JSON.stringify(geometry)); } catch { /* optional */ }
  }
  function endResize() {
    if (!resize) return;
    const { pointerId, shield, handle } = resize;
    resize = null;
    shield.remove();
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  }
  function resetInteraction() {
    cancelPointerDrag?.();
    endResize();
    clearDesktopDragItems();
    topObserver.disconnect();
    document.documentElement.classList.remove("comfygallery-host-open");
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  function minimize() {
    if (host.inert) return false;
    // Leave the iframe laid out so scrolling and the current view survive.
    host.inert = true;
    connector.hidden = true;
    send("minimized");
    resetInteraction();
    onViewChange?.("minimized");
    return true;
  }
  function show() {
    if (host.inert) previousFocus = document.activeElement;
    host.inert = false;
    document.documentElement.classList.add("comfygallery-host-open");
    topObserver.disconnect();
    canvasGutter = document.querySelector('[data-testid="graph-canvas-gutter"]');
    actionBar = document.querySelector('[data-testid="top-menu-actionbars"]');
    workflowTabs = document.querySelector('[data-testid="topbar-workflow-tabs"]');
    legacyTop = document.getElementById("comfyui-body-top");
    for (const element of [actionBar ?? canvasGutter, workflowTabs, legacyTop]) {
      if (element) topObserver.observe(element);
    }
    updateTop();
    onViewChange?.("open");
    if (ready) {
      send("shortcut", { combo: getShortcut() });
      frame.focus();
    }
  }
  function close() {
    resetInteraction();
    listeners.abort();
    clearTimeout(loadingTimeout);
    unsubscribeProgress();
    connector.remove();
    host.remove();
    activeView = null;
    onViewChange?.("closed");
  }
  async function stopServer() {
    const response = await fetch(new URL("/api/shutdown", frameUrl), { method: "POST" });
    if (!response.ok) throw new Error(`Could not stop the gallery server (HTTP ${response.status}).`);
    if (host.isConnected) close();
  }
  function commitWidth(next) {
    if (next <= SNAP_DISTANCE) {
      close();
    } else {
      updateWidth(next >= window.innerWidth - SNAP_DISTANCE ? window.innerWidth : next);
      remember();
    }
  }
  function toggleDock() {
    updateWidth(width >= window.innerWidth - 1 ? window.innerWidth * geometry.fraction : window.innerWidth);
    remember();
  }

  const connect = () => send("connect", {
    docked: width < window.innerWidth - 1,
    combo: getShortcut(),
  });
  closeFallback.addEventListener("click", close, { signal });
  frame.addEventListener("load", () => {
    ready = false;
    lastSentDocked = null;
    clearDesktopDragItems();
    connect();
  }, { signal });
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.origin !== frameUrl.origin) return;
    const data = event.data;
    if (data?.channel !== CHANNEL) return;
    if (data.type === "ready") {
      ready = true;
      updateWidth(width);
      send("progress", progress);
      clearTimeout(loadingTimeout);
      loading.hidden = true;
      if (!host.inert) frame.focus();
    } else if (data.type === "hello") connect();
    else if (data.type === "shortcut-focus") send("shortcut", { combo: getShortcut() });
    else if (data.type === "open-workflow") {
      openRequestedWorkflow(data, frameUrl.origin, (type, result) => {
        send(type, result);
        if (result.ok) { updateWidth(window.innerWidth * geometry.fraction); remember(); }
      });
    } else if (data.type === "pointer-drag-start") {
      const items = normalizeGalleryItems(data.items, frameUrl.origin);
      if (!items) return;
      cancelPointerDrag?.();
      cancelPointerDrag = beginGalleryPointerDrag({
        frame, items, x: Number(data.x) || 0, y: Number(data.y) || 0, send,
        onDrop: (files, point) => importGalleryItems(files, { point }).catch(() => {}),
      });
    } else if (data.type === "pointer-drag-move") cancelPointerDrag?.move(data);
    else if (data.type === "pointer-drag-release") cancelPointerDrag?.release(data);
    else if (data.type === "pointer-drag-cancel") cancelPointerDrag?.();
    else if (data.type === "toggle-dock") toggleDock();
    else if (data.type === "minimize") minimize();
    else if (data.type === "close") close();
    else if (data.type === "stop-server") {
      stopServer()
        .catch((error) => send("stop-error", { error: error.message || String(error) }));
    }
    else if (data.type === "drag-start") {
      const items = normalizeGalleryItems(data.items, frameUrl.origin);
      embeddedDrag = items ? { items } : null;
    } else if (data.type === "drag-end") clearDesktopDragItems();
  }, { signal });

  function movePanel(clientX) {
    const travel = window.innerWidth - resize.startWidth;
    let left = Math.max(0, Math.min(travel, resize.startLeft + clientX - resize.startX));
    // Follow immediately when leaving the current dock; magnetize only near
    // the opposite dock. Never jump across the viewport's midpoint.
    const nearDestination = resize.startSide === "right" ? left <= Math.min(SNAP_DISTANCE, travel / 4)
      : left >= travel - Math.min(SNAP_DISTANCE, travel / 4);
    if (nearDestination) left = resize.startSide === "right" ? 0 : travel;
    resize.left = left;
    if (left === 0 || left === travel) {
      geometry.side = left === 0 ? "left" : "right";
      updateWidth(resize.startWidth);
    } else {
      positionPanel(`${left}px`, "auto");
    }
    resize.hint.hidden = !nearDestination;
    resize.hint.textContent = `Docked on the ${geometry.side}`;
  }
  for (const [handle, side] of [[resizer, "right"], [rightResizer, "left"]]) {
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || resize) return;
      event.preventDefault();
      event.stopPropagation();
      handle.focus({ preventScroll: true });
      const shield = document.createElement("div");
      shield.className = "comfygallery-resize-shield";
      const hint = document.createElement("div");
      hint.className = "comfygallery-resize-hint";
      hint.hidden = true;
      shield.appendChild(hint);
      document.body.appendChild(shield);
      const moving = width < window.innerWidth - 1 && (side !== geometry.side || event.altKey);
      resize = { pointerId: event.pointerId, startWidth: width, startSide: geometry.side, side, handle, shield, hint,
        moving, startX: event.clientX, startLeft: geometry.side === "left" ? 0 : window.innerWidth - width };
      if (moving) shield.style.cursor = "grabbing";
      else geometry.side = side;
      updateWidth(width);
      handle.setPointerCapture(event.pointerId);
    }, { signal });
  }
  window.addEventListener("pointermove", (event) => {
    if (!resize || event.pointerId !== resize.pointerId) return;
    event.preventDefault();
    if (resize.moving) {
      movePanel(event.clientX);
      return;
    }
    const next = resize.side === "right" ? window.innerWidth - event.clientX : event.clientX;
    const snap = next <= SNAP_DISTANCE ? "close" : next >= window.innerWidth - SNAP_DISTANCE ? "expand" : null;
    updateWidth(snap === "expand" ? window.innerWidth : next);
    resize.hint.hidden = !snap;
    resize.hint.textContent = snap === "close" ? "Release to close gallery" : "Release to expand gallery";
  }, { signal, capture: true });
  window.addEventListener("pointerup", (event) => {
    if (!resize || event.pointerId !== resize.pointerId) return;
    const { side, moving } = resize;
    if (moving) {
      movePanel(event.clientX);
      geometry.side = resize.left < (window.innerWidth - width) / 2 ? "left" : "right";
      updateWidth(width);
    }
    endResize();
    if (moving) remember();
    else commitWidth(side === "right" ? window.innerWidth - event.clientX : event.clientX);
  }, { signal, capture: true });
  function cancelResize() {
    if (!resize) return;
    const original = resize.startWidth;
    const originalSide = resize.startSide;
    endResize();
    geometry.side = originalSide;
    updateWidth(original);
  }
  for (const handle of [resizer, rightResizer]) {
    handle.addEventListener("lostpointercapture", cancelResize, { signal });
  }
  window.addEventListener("pointercancel", cancelResize, { signal });
  window.addEventListener("blur", cancelResize, { signal });
  window.addEventListener("keydown", (event) => {
    if (resize && event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelResize();
      return;
    }
    if (event.target !== resizer && event.target !== rightResizer) return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const side = event.target === resizer ? "right" : "left";
    if (event.key === "Enter") toggleDock();
    else if (event.key === "Home") commitWidth(window.innerWidth);
    else if (event.key === "End") close();
    else {
      geometry.side = side;
      commitWidth(width + (event.key === (side === "right" ? "ArrowLeft" : "ArrowRight") ? 40 : -40));
    }
  }, { signal, capture: true });
  resizer.addEventListener("dblclick", toggleDock, { signal });
  rightResizer.addEventListener("dblclick", toggleDock, { signal });
  window.addEventListener("resize", () => {
    cancelResize();
    updateTop();
    updateWidth(window.innerWidth * (geometry.docked ? geometry.fraction : 1));
  }, { signal });

  updateWidth(width);
  activeView = { url: frameUrl.href, show, minimize, close };
  document.body.append(connector, host);
  show();
}

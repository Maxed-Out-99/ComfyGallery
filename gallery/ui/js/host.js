// The gallery can run on its own or inside ComfyUI's Electron window. Only
// the embedded view gets host controls and the cross-frame drag bridge.
import { state } from "./state.js";
import { toast } from "./ui.js";

const CHANNEL = "comfygallery-host";
let hostOrigin = null;
let hostWindow = null;
let dockButton = null;
let stopButton = null;
let hostedDrag = null;
let ignoreClicksUntil = 0;
let pointerCandidate = null;
const requests = new Map();

function expectedHostOrigin() {
    try {
        const value = new URLSearchParams(location.search).get("comfygalleryHost");
        const url = new URL(value);
        return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
    } catch {
        return null;
    }
}

export function notifyHost(type, detail = {}) {
    if (hostOrigin && hostWindow) hostWindow.postMessage({ channel: CHANNEL, type, ...detail }, hostOrigin);
}

export function requestHost(type, detail = {}) {
    if (!hostWindow) return Promise.reject(new Error("Open Gallery from ComfyUI to use Open Workflow."));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            requests.delete(requestId);
            reject(new Error("ComfyUI did not respond. Make sure its window is still open."));
        }, 60000);
        requests.set(requestId, { resolve, reject, timeout });
        notifyHost(type, { ...detail, requestId });
    });
}

export function startHostedDrag(event, items) {
    if (!hostWindow || window.parent === window) return false;
    event.preventDefault();
    hostedDrag = { source: event.target, payload: state.dragPayload, target: null };
    notifyHost("pointer-drag-start", { items, x: event.clientX, y: event.clientY });
    return true;
}

function routeHostedDrag(type, data) {
    if (!hostedDrag) return;
    state.dragPayload = hostedDrag.payload;
    const target = document.elementFromPoint(data.x, data.y);
    const transfer = new DataTransfer();
    transfer.effectAllowed = "copyMove";
    const dispatch = (element, name, relatedTarget = null) => element?.dispatchEvent(new DragEvent(name, {
        bubbles: true, cancelable: true, clientX: data.x, clientY: data.y, dataTransfer: transfer, relatedTarget,
    }));
    if (hostedDrag.target && hostedDrag.target !== target) dispatch(hostedDrag.target, "dragleave", target);
    hostedDrag.target = target;
    if (type === "drag-over") {
        dispatch(target, "dragover");
        notifyHost("drag-feedback", { accepted: transfer.dropEffect !== "none" });
    } else if (type === "drag-drop") dispatch(target, "drop");
}

function endHostedDrag() {
    if (!hostedDrag) return;
    const { source } = hostedDrag;
    hostedDrag = null;
    releaseCandidate();
    ignoreClicksUntil = Date.now() + 150;
    source?.dispatchEvent(new Event("dragend", { bubbles: true }));
    state.dragPayload = null;
}

function releaseCandidate() {
    const candidate = pointerCandidate;
    pointerCandidate = null;
    if (candidate?.source.hasPointerCapture(candidate.id)) candidate.source.releasePointerCapture(candidate.id);
}

function startCandidateDrag(event) {
    const candidate = pointerCandidate;
    if (hostedDrag || !candidate || Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) < 5) return;
    candidate.source.dispatchEvent(new DragEvent("dragstart", {
        bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY,
        dataTransfer: new DataTransfer(),
    }));
}

// Start before Chromium enters native HTML dragging. Keep capture in the
// source frame and forward its release, even across Electron frame boundaries.
function initPointerDrags() {
    document.addEventListener("dragstart", (event) => {
        if (event.isTrusted && hostWindow && window.parent !== window) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
    document.addEventListener("pointerdown", (event) => {
        if (window.parent === window || !hostWindow) return;
        if (event.button === 2 && hostedDrag) {
            event.preventDefault();
            event.stopImmediatePropagation();
            notifyHost("pointer-drag-cancel");
            endHostedDrag();
            return;
        }
        if (event.button !== 0 || event.ctrlKey || event.target.closest("button, input, [data-wipe]")) return;
        if ((event.shiftKey || event.metaKey) && event.target.closest("#ws-body.freeform")) return;
        const source = event.target.closest('[draggable="true"]');
        if (!source) return;
        event.preventDefault();
        pointerCandidate = { source, id: event.pointerId, x: event.clientX, y: event.clientY };
        source.setPointerCapture(event.pointerId);
    }, true);
    document.addEventListener("pointermove", (event) => {
        const candidate = pointerCandidate;
        if (!candidate || event.pointerId !== candidate.id) return;
        // Additional mouse buttons produce pointermove, not pointerdown, while
        // the left button is held. Compatibility mousedown may be suppressed.
        if (event.buttons & 2) {
            event.preventDefault(); event.stopImmediatePropagation();
            notifyHost("pointer-drag-cancel");
            endHostedDrag();
            releaseCandidate();
            return;
        }
        // A quick release can arrive without an intermediate move with the
        // button held. Treat its final position as the drag destination.
        if (event.buttons === 0) {
            startCandidateDrag(event);
            if (hostedDrag) {
                notifyHost("pointer-drag-release", { x: event.clientX, y: event.clientY });
                ignoreClicksUntil = Date.now() + 250;
            }
            releaseCandidate();
            return;
        }
        startCandidateDrag(event);
        if (hostedDrag) notifyHost("pointer-drag-move", { x: event.clientX, y: event.clientY });
    }, true);
    document.addEventListener("pointerup", (event) => {
        if (!pointerCandidate || event.pointerId !== pointerCandidate.id || event.button !== 0) return;
        startCandidateDrag(event);
        if (hostedDrag) {
            notifyHost("pointer-drag-release", { x: event.clientX, y: event.clientY });
            // Keep the payload until the parent's ordered drop/finish messages.
            ignoreClicksUntil = Date.now() + 250;
        }
        releaseCandidate();
    }, true);
    const cancel = () => {
        if (hostedDrag) { notifyHost("pointer-drag-cancel"); endHostedDrag(); }
        releaseCandidate();
    };
    document.addEventListener("mousedown", (event) => {
        if (event.button === 2 && hostedDrag) {
            event.preventDefault(); event.stopImmediatePropagation(); cancel();
        }
    }, true);
    document.addEventListener("pointercancel", cancel, true);
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && hostedDrag) {
            event.preventDefault(); event.stopImmediatePropagation(); cancel();
        }
    }, true);
    document.addEventListener("contextmenu", (event) => {
        if (hostedDrag || Date.now() < ignoreClicksUntil) {
            event.preventDefault(); event.stopImmediatePropagation(); cancel();
        }
    }, true);
}

function addControls() {
    if (dockButton) return;
    const controls = document.querySelector("#gallery-toolbar");
    if (!controls) return;
    const group = document.createElement("div");
    group.className = "host-controls";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Gallery window controls");
    dockButton = document.createElement("button");
    dockButton.className = "icon-btn";
    dockButton.type = "button";
    dockButton.addEventListener("click", () => notifyHost("toggle-dock"));
    const minimize = document.createElement("button");
    minimize.className = "icon-btn";
    minimize.type = "button";
    minimize.title = "Minimize Gallery (keep server running)";
    minimize.setAttribute("aria-label", minimize.title);
    minimize.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    minimize.addEventListener("click", () => notifyHost("minimize"));
    stopButton = document.createElement("button");
    stopButton.className = "icon-btn host-stop";
    stopButton.type = "button";
    stopButton.title = "Close Gallery and stop its background server";
    stopButton.setAttribute("aria-label", stopButton.title);
    stopButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    stopButton.addEventListener("click", () => {
        if (stopButton.disabled) return;
        stopButton.disabled = true;
        notifyHost("stop-server");
    });
    group.append(minimize, dockButton, stopButton);
    controls.append(group);
}

function updateControls(docked) {
    if (!dockButton) return;
    dockButton.title = docked ? "Expand gallery" : "Dock beside workflow";
    dockButton.setAttribute("aria-label", dockButton.title);
    dockButton.setAttribute("aria-pressed", String(docked));
    dockButton.innerHTML = docked
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M13 4v16" stroke="currentColor" stroke-width="2"/></svg>';
}

export function initHostBridge() {
    const expected = expectedHostOrigin();
    if (!expected) return;
    const parent = window.parent !== window ? window.parent : window.opener;
    if (!parent) return;
    initPointerDrags();
    const embedded = window.parent !== window;
    let shortcut = null;
    if (embedded) {
        // Keyboard events in the embedded Gallery do not reach ComfyUI.
        window.addEventListener("keydown", (event) => {
            if (!shortcut || event.isComposing || event.key.toLowerCase() !== shortcut.key.toLowerCase() ||
                (event.ctrlKey || event.metaKey) !== shortcut.ctrl || event.altKey !== shortcut.alt ||
                event.shiftKey !== shortcut.shift) return;
            const target = event.composedPath()[0];
            if (target?.isContentEditable || target?.closest?.("input, textarea, select")) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!event.repeat) notifyHost("minimize");
        }, true);
        window.addEventListener("focus", () => notifyHost("shortcut-focus"));
    }
    window.addEventListener("message", (event) => {
        if (event.source !== parent || event.origin !== expected) return;
        const data = event.data;
        if (data?.channel !== CHANNEL) return;
        if (data.type === "connect") {
            hostOrigin = expected;
            hostWindow = parent;
            if (embedded) {
                shortcut = data.combo;
                document.documentElement.classList.add("gallery-embedded");
                addControls();
                updateControls(Boolean(data.docked));
            }
            notifyHost("ready");
        } else if (data.type === "shortcut" && hostOrigin) {
            shortcut = data.combo;
        } else if (data.type === "state" && hostOrigin) {
            updateControls(Boolean(data.docked));
        } else if (data.type === "progress" && hostOrigin && embedded) {
            const status = document.getElementById("host-job-status");
            if (status && typeof data.text === "string") {
                status.hidden = !data.text;
                status.textContent = status.title = data.text;
                const percent = Number.isFinite(data.percent) ? Math.max(0, Math.min(100, data.percent)) : null;
                if (percent === null) status.removeAttribute("aria-valuenow");
                else status.setAttribute("aria-valuenow", String(percent));
                status.setAttribute("aria-valuetext", data.text);
                status.style.setProperty("--job-progress", `${percent ?? 0}%`);
                status.dataset.error = String(Boolean(data.error));
            }
        } else if (data.type === "minimized" && hostOrigin) {
            for (const video of document.querySelectorAll("video")) video.pause();
        } else if (data.type === "result") {
            const pending = requests.get(data.requestId);
            if (!pending) return;
            requests.delete(data.requestId);
            clearTimeout(pending.timeout);
            if (data.ok) pending.resolve();
            else pending.reject(new Error(data.error || "Could not open workflow."));
        } else if (data.type === "stop-error") {
            if (stopButton) stopButton.disabled = false;
            toast(data.error || "Could not stop the gallery server.", "error", 6000);
        } else if (data.type === "drag-over" || data.type === "drag-drop") {
            routeHostedDrag(data.type, data);
        } else if (data.type === "drag-finish") {
            endHostedDrag();
        }
    });
    // Portable tabs initiate the handshake through their ComfyUI opener.
    parent.postMessage({ channel: CHANNEL, type: "hello" }, expected);
    document.addEventListener("click", (event) => {
        if (hostedDrag || Date.now() < ignoreClicksUntil) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
    // Native dragend belongs to the source document, even when the drop
    // happened over ComfyUI. It also fires when Escape cancels a drag.
    document.addEventListener("dragend", () => {
        if (!hostedDrag) notifyHost("drag-end");
    }, true);
    window.addEventListener("pagehide", () => notifyHost("drag-end"));
}

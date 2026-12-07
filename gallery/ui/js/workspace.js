// Workspace side panel: Multi-View slot grid and A/B wipe Compare.
// Multi-View has slot controls; Compare uses its toolbar and an A/B wipe handle.

import { state, prefs, setPref, on, itemKey } from "./state.js";
import * as api from "./api.js";
import { $, escapeHtml, toast } from "./ui.js";
import { openLightbox, lightboxOpen } from "./lightbox.js";
import { startMediaDrag } from "./drag.js";
import { packCollage, fitCollage, moveFreeformGroup, zoomFreeform } from "./collage.js";

const LAYOUTS = {
    2: { cols: 2, rows: 1 },
    4: { cols: 2, rows: 2 },
    6: { cols: 3, rows: 2 },
    9: { cols: 3, rows: 3 },
    16: { cols: 4, rows: 4 },
};

let mode = "multi";              // 'multi' | 'compare'
let isOpen = false;
let slots = [];                  // multi-view slots: { a, b, split }
let compareSlot = { a: null, b: null, split: 0.5 };
let workspaceFullscreen = false;
let suppressSlotClick = false;
let freeformFrame = null;
let freeformDrag = null;
let freeformView = { scale: 1, x: 0, y: 0 };
const freeformSelection = new Set();
let cancelCanvasGesture = null;
const mediaRatios = new Map();

function isFreeform() {
    return mode === "multi" && prefs.wsMode === "freeform";
}

function setMultiMode(next) {
    setPref("wsMode", next === "freeform" ? "freeform" : "grid");
    setMode("multi");
}

function toggleFreeformFit() {
    freeformView = { scale: 1, x: 0, y: 0 };
    setPref("wsFreeformFit", !prefs.wsFreeformFit);
    $("#ws-body").scrollTop = 0;
    syncChrome();
    scheduleFreeform();
}

export function initWorkspace() {
    ensureSlotCount(Number(prefs.wsLayout) || 4);
    $("#ws-layout").value = String(Number(prefs.wsLayout) || 4);

    $("#ws-tab-multi").addEventListener("click", () => setMultiMode("grid"));
    $("#ws-tab-freeform").addEventListener("click", () => setMultiMode("freeform"));
    $("#ws-freeform-size").value = String(prefs.wsFreeformSize);
    $("#ws-freeform-size").addEventListener("input", (event) => {
        const scale = Number(event.target.value) / (Number(prefs.wsFreeformSize) || 220);
        for (const slot of slots) if (slot.freeBox) {
            slot.freeBox = Object.fromEntries(Object.entries(slot.freeBox).map(([key, value]) => [key, value * scale]));
        }
        setPref("wsFreeformSize", Number(event.target.value));
        setPref("wsFreeformFit", false);
        syncChrome();
        scheduleFreeform();
    });
    $("#ws-fit").addEventListener("click", toggleFreeformFit);
    $("#ws-close").addEventListener("click", () => setOpen(false));
    $("#ws-fullscreen").addEventListener("click", toggleFullscreen);
    $("#ws-layout").addEventListener("change", (event) => {
        const count = Number(event.target.value);
        setPref("wsLayout", count);
        ensureSlotCount(count);
        render();
    });
    $("#ws-clear-all").addEventListener("click", () => {
        cancelCanvasGesture?.();
        freeformSelection.clear();
        freeformView = { scale: 1, x: 0, y: 0 };
        slots = slots.map(() => ({ a: null, b: null, split: 0.5 }));
        render();
    });
    $("#ws-freeform-clear").addEventListener("click", () => $("#ws-clear-all").click());
    $("#ws-swap").addEventListener("click", () => {
        [compareSlot.a, compareSlot.b] = [compareSlot.b, compareSlot.a];
        render();
    });
    $("#ws-compare-clear").addEventListener("click", () => {
        compareSlot = { a: null, b: null, split: 0.5 };
        render();
    });

    initResize();
    initFreeformCanvas();
    initDragAndDrop();
    applyWidthPref();
    new ResizeObserver(scheduleFreeform).observe($("#ws-body"));

    $("#workspace").addEventListener("pointermove", () => {
        if ($("#workspace").classList.contains("fullscreen")) showFsChrome();
    });
    document.addEventListener("keydown", (event) => {
        if (!lightboxOpen() && event.key === "Escape" && workspaceFullscreen) {
            toggleFullscreen();
        }
    });
    document.addEventListener("fullscreenchange", () => {
        if (!document.fullscreenElement) setFullscreenState(false);
    });

    on("workspace-toggle", ({ mode: requested }) => {
        if (isOpen && mode === requested) setOpen(false);
        else {
            setMode(requested);
            setOpen(true);
        }
    });

    on("add-to-workspace", ({ items }) => addItems(items));

    on("items-deleted", ({ keys }) => {
        let changed = false;
        const scrub = (slot) => {
            if (slot.a && keys.has(itemKey(slot.a))) { slot.a = slot.b; slot.b = null; changed = true; }
            if (slot.b && keys.has(itemKey(slot.b))) { slot.b = null; changed = true; }
        };
        slots.forEach(scrub);
        scrub(compareSlot);
        if (changed && isOpen) render();
    });
}

export function workspaceOpen() {
    return isOpen;
}

export function toggleWorkspace(requestedMode) {
    if (isOpen && mode === requestedMode) setOpen(false);
    else {
        setMode(requestedMode);
        setOpen(true);
    }
}

function setOpen(open) {
    cancelCanvasGesture?.();
    isOpen = open;
    document.body.classList.toggle("workspace-open", open);
    if (!open) {
        if (workspaceFullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
        setFullscreenState(false);
    }
    syncChrome();
    if (open) render();
    else $("#ws-body").innerHTML = "";
}

function setMode(next) {
    cancelCanvasGesture?.();
    mode = next;
    syncChrome();
    if (isOpen) render();
}

function syncChrome() {
    $("#ws-view-tabs").hidden = mode !== "multi";
    $("#ws-compare-title").hidden = mode !== "compare";
    $("#ws-tab-multi").classList.toggle("active", !isFreeform());
    $("#ws-tab-freeform").classList.toggle("active", isFreeform());
    $("#ws-tab-multi").setAttribute("aria-pressed", String(!isFreeform()));
    $("#ws-tab-freeform").setAttribute("aria-pressed", String(isFreeform()));
    $("#ws-toolbar-multi").hidden = mode !== "multi" || isFreeform();
    $("#ws-toolbar-freeform").hidden = !isFreeform();
    $("#ws-fit").classList.toggle("active", !!prefs.wsFreeformFit);
    $("#ws-fit").setAttribute("aria-pressed", String(!!prefs.wsFreeformFit));
    $("#ws-toolbar-compare").hidden = !(mode === "compare");
    $("#btn-multiview").classList.toggle("active", isOpen && mode === "multi");
    $("#btn-compare").classList.toggle("active", isOpen && mode === "compare");
}

let fsChromeTimer = null;

async function toggleFullscreen() {
    try {
        if (workspaceFullscreen) {
            if (document.fullscreenElement) await document.exitFullscreen();
            setFullscreenState(false);
        } else {
            // Include the viewer sibling so opening a panel image works in fullscreen.
            await document.documentElement.requestFullscreen();
            setFullscreenState(true);
        }
    } catch {
        toast("Could not change fullscreen mode", "error");
    }
}

function setFullscreenState(full) {
    workspaceFullscreen = full;
    const panel = $("#workspace");
    panel.classList.toggle("fullscreen", full);
    document.body.classList.toggle("workspace-fullscreen", full);
    $("#ws-fullscreen").classList.toggle("active", full);
    if (full) showFsChrome();
    else {
        clearTimeout(fsChromeTimer);
        panel.classList.remove("fs-chrome-hidden");
    }
}

function showFsChrome() {
    const panel = $("#workspace");
    if (!panel.classList.contains("fullscreen")) return;
    panel.classList.remove("fs-chrome-hidden");
    clearTimeout(fsChromeTimer);
    fsChromeTimer = setTimeout(() => {
        panel.classList.add("fs-chrome-hidden");
    }, 2200);
}

function ensureSlotCount(count) {
    // Reducing the grid must never discard images added in Freeform.
    const occupied = slots.filter((slot) => slot.a || slot.b);
    if (count < slots.length) slots = occupied;
    while (slots.length < count) slots.push({ a: null, b: null, split: 0.5 });
}

export function addItems(items) {
    if (!items?.length) return;
    if (!isOpen || mode !== "multi") {
        setMode("multi");
        setOpen(true);
    }
    let queue = [...items];
    if (isFreeform()) {
        slots = slots.filter((slot) => slot.a || slot.b);
        slots.push(...queue.map((a) => ({ a, b: null, split: 0.5 })));
        render();
        return;
    }

    // Grow the layout if the current one can't fit everything.
    const used = slots.filter((slot) => slot.a).length;
    const needed = used + queue.length;
    const sizes = Object.keys(LAYOUTS).map(Number).sort((a, b) => a - b);
    const target = sizes.find((size) => size >= needed && size >= slots.length);
    if (target && target > slots.length) {
        ensureSlotCount(target);
        setPref("wsLayout", target);
        $("#ws-layout").value = String(target);
    }

    for (const slot of slots) {
        if (!queue.length) break;
        if (!slot.a) slot.a = queue.shift();
    }
    if (queue.length) {
        toast(`No free slots for ${queue.length} item${queue.length === 1 ? "" : "s"}`, "info");
    }
    render();
}

// --- rendering ------------------------------------------------------------

function mediaHtml(item, layer = "") {
    if (!item) return "";
    const url = api.fileUrl(item);
    const inner = item.kind === "video"
        ? `<video src="${escapeHtml(url)}" muted loop autoplay playsinline></video>`
        : `<img src="${escapeHtml(url)}" alt="${escapeHtml(item.name)}" draggable="false">`;
    return `<div class="ws-layer ${layer}" title="${escapeHtml(item.name)}">${inner}</div>`;
}

function wipeLabel(split) {
    return split > 0.5 ? "A" : split < 0.5 ? "B" : "A/B";
}

function slotHtml(slot, slotIndex, { isCompareStage = false } = {}) {
    const occupied = !!(slot.a || slot.b);
    const hasCompare = !!(slot.a && slot.b);
    let html = `<div class="ws-slot${occupied ? " occupied" : ""}" data-slot="${slotIndex}" draggable="${occupied && !isCompareStage}" ${occupied && !isCompareStage ? `tabindex="0" role="${isFreeform() ? "option" : "button"}" aria-label="${isFreeform() ? "Select image; double-click or press Enter to open" : "Open image in viewer"}"` : ''} style="--split:${slot.split}">`;
    if (slot.a) html += mediaHtml(slot.a, "ws-layer-a");
    if (slot.b) html += mediaHtml(slot.b, hasCompare ? "ws-layer-b" : "ws-layer-only-b");
    if (hasCompare) {
        html += `<div class="ws-wipe" data-visible="${wipeLabel(slot.split)}"></div><div class="ws-wipe-hitbox" data-wipe></div>`;
    }
    if (hasCompare || isCompareStage) {
        html += `<span class="ws-ab-tag tag-a">A</span><span class="ws-ab-tag tag-b">B</span>`;
    }
    if (!occupied) {
        html += `<div class="ws-slot-empty">${isCompareStage ? "Drop two items to compare" : "Drop media here"}</div>`;
    }
    if (occupied && !isCompareStage) {
        html += `<div class="ws-slot-controls">`;
        if (hasCompare) {
            html += `<button class="slot-btn" data-action="swap" title="Swap A/B">⇄</button>`;
        }
        html += `<button class="slot-btn" data-action="clear" title="Clear slot">✕</button>`;
        html += `</div>`;
    }
    html += `</div>`;
    return html;
}

function render() {
    cancelCanvasGesture?.();
    for (const slot of freeformSelection) if (!slots.includes(slot) || (!slot.a && !slot.b)) freeformSelection.delete(slot);
    const body = $("#ws-body");
    body.classList.toggle("freeform", isFreeform());
    if (isFreeform()) {
        const occupied = slots.map((slot, index) => ({ slot, index })).filter(({ slot }) => slot.a || slot.b);
        body.innerHTML = occupied.length
            ? `<div class="ws-collage" role="listbox" aria-label="Freeform images" aria-multiselectable="true">${occupied.map(({ slot, index }) => slotHtml(slot, index)).join("")}</div><div class="ws-collage-drop-hint">Drop more images here</div>`
            : `<div class="ws-collage-empty">Drop images here to build your collage</div>`;
        for (const slotEl of body.querySelectorAll(".ws-slot")) {
            wireCompareVideos(slotEl);
            const item = slots[Number(slotEl.dataset.slot)].a || slots[Number(slotEl.dataset.slot)].b;
            const media = slotEl.querySelector("img, video");
            const rememberRatio = () => {
                const width = media.naturalWidth || media.videoWidth;
                const height = media.naturalHeight || media.videoHeight;
                if (width > 0 && height > 0) {
                    mediaRatios.set(itemKey(item), width / height);
                    scheduleFreeform();
                }
            };
            media.addEventListener(item.kind === "video" ? "loadedmetadata" : "load", rememberRatio, { once: true });
            rememberRatio();
        }
        scheduleFreeform();
        syncFreeformSelection();
    } else if (mode === "multi") {
        const layout = LAYOUTS[Number(prefs.wsLayout)] || LAYOUTS[4];
        const count = Math.max(Number(prefs.wsLayout) || 4, slots.length);
        ensureSlotCount(count);
        body.innerHTML = `
            <div class="ws-grid" style="grid-template-columns:repeat(${layout.cols},1fr);grid-template-rows:repeat(${Math.ceil(count / layout.cols)},1fr);">
                ${slots.map((slot, index) => slotHtml(slot, index)).join("")}
            </div>`;
        for (const slotEl of body.querySelectorAll(".ws-slot")) {
            wireCompareVideos(slotEl);
        }
    } else {
        body.innerHTML = `<div class="ws-grid" style="grid-template-columns:1fr;grid-template-rows:1fr;">
            ${slotHtml(compareSlot, -1, { isCompareStage: true })}
        </div>`;
        wireCompareVideos(body.querySelector(".ws-slot"));
    }
}

function scheduleFreeform() {
    if (freeformFrame !== null) cancelAnimationFrame(freeformFrame);
    freeformFrame = requestAnimationFrame(() => {
        freeformFrame = null;
        layoutFreeform();
    });
}

function layoutFreeform() {
    if (!isOpen || !isFreeform()) return;
    const body = $("#ws-body");
    const canvas = body.querySelector(".ws-collage");
    if (!canvas) return;
    const nodes = [...canvas.querySelectorAll(".ws-slot")];
    const ratios = nodes.map((node) => {
        const slot = slots[Number(node.dataset.slot)];
        const item = slot.a || slot.b;
        return mediaRatios.get(itemKey(item)) || (item.width > 0 && item.height > 0 ? item.width / item.height : item.kind === "video" ? 16 / 9 : 1);
    });
    const width = canvas.clientWidth;
    const padding = parseFloat(getComputedStyle(body).paddingTop) + parseFloat(getComputedStyle(body).paddingBottom);
    const height = Math.max(1, body.clientHeight - padding - 36);
    let layout = prefs.wsFreeformFit
        ? fitCollage(ratios, width, height)
        : packCollage(ratios, width, Number(prefs.wsFreeformSize) || 220);
    if (slots.some((slot) => slot.freeBox)) {
        let bottom = Math.max(0, ...slots.map((slot) => slot.freeBox ? slot.freeBox.y + slot.freeBox.height + 8 : 0));
        const boxes = nodes.map((node, index) => {
            const slot = slots[Number(node.dataset.slot)];
            if (!slot.freeBox) {
                const h = Number(prefs.wsFreeformSize) || 220;
                slot.freeBox = { x: 0, y: bottom, width: h * ratios[index], height: h };
                bottom += h + 8;
            }
            return slot.freeBox;
        });
        const boundsWidth = Math.max(1, ...boxes.map((box) => box.x + box.width));
        const boundsHeight = Math.max(1, ...boxes.map((box) => box.y + box.height));
        const scale = prefs.wsFreeformFit ? Math.min(width / boundsWidth, height / boundsHeight) : Math.min(1, width / boundsWidth);
        layout = { boxes: boxes.map((box) => ({ x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale })), height: boundsHeight * scale };
    }
    const contentWidth = Math.max(0, ...layout.boxes.map((box) => box.x + box.width));
    const offsetX = prefs.wsFreeformFit ? Math.max(0, (width - contentWidth) / 2) : 0;
    const offsetY = prefs.wsFreeformFit ? Math.max(0, (height - layout.height) / 2) : 0;
    canvas.style.height = `${prefs.wsFreeformFit ? height : layout.height}px`;
    nodes.forEach((node, index) => {
        const box = layout.boxes[index];
        if (!box) return;
        Object.assign(node.style, { left: `${box.x + offsetX}px`, top: `${box.y + offsetY}px`, width: `${box.width}px`, height: `${box.height}px` });
    });
    applyFreeformView();
}

function applyFreeformView() {
    const canvas = $("#ws-body").querySelector(".ws-collage");
    if (canvas) canvas.style.transform = `translate(${freeformView.x}px, ${freeformView.y}px) scale(${freeformView.scale})`;
}

function captureFreeformBoxes() {
    for (const node of $("#ws-body").querySelectorAll(".ws-slot")) {
        slots[Number(node.dataset.slot)].freeBox = {
            x: parseFloat(node.style.left), y: parseFloat(node.style.top),
            width: parseFloat(node.style.width), height: parseFloat(node.style.height),
        };
    }
    setPref("wsFreeformFit", false);
    syncChrome();
}

function syncFreeformSelection() {
    for (const node of $("#ws-body").querySelectorAll(".ws-slot")) {
        const selected = freeformSelection.has(slots[Number(node.dataset.slot)]);
        node.classList.toggle("freeform-selected", selected);
        node.setAttribute("aria-selected", String(selected));
    }
}

function initFreeformCanvas() {
    const body = $("#ws-body");
    body.addEventListener("wheel", (event) => {
        if (!isFreeform()) return;
        event.preventDefault();
        event.stopPropagation();
        if (freeformDrag || cancelCanvasGesture || state.dragPayload) return;
        const canvas = body.querySelector(".ws-collage");
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        if (prefs.wsFreeformFit || !slots.some((slot) => slot.freeBox)) captureFreeformBoxes();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? body.clientHeight : 1;
        freeformView = zoomFreeform(freeformView, {
            x: event.clientX - rect.left + freeformView.x,
            y: event.clientY - rect.top + freeformView.y,
        }, event.deltaY * unit);
        applyFreeformView();
    }, { passive: false });
    body.addEventListener("pointerdown", (event) => {
        if (!isFreeform() || event.button !== 0 || event.target.closest("button, [data-wipe]")) return;
        const node = event.target.closest(".ws-slot");
        if (node) {
            const slot = slots[Number(node.dataset.slot)];
            if (event.ctrlKey || event.metaKey || event.shiftKey) {
                event.preventDefault(); event.stopImmediatePropagation();
                if (freeformSelection.has(slot)) freeformSelection.delete(slot);
                else freeformSelection.add(slot);
            } else if (!freeformSelection.has(slot)) {
                freeformSelection.clear(); freeformSelection.add(slot);
            }
            syncFreeformSelection();
            return;
        }
        event.preventDefault(); event.stopImmediatePropagation();
        cancelCanvasGesture?.();
        const selecting = event.ctrlKey || event.metaKey;
        const start = { x: event.clientX, y: event.clientY };
        const view = { ...freeformView }, selection = new Set(freeformSelection);
        const boxes = slots.map((slot) => slot.freeBox), fit = prefs.wsFreeformFit;
        let moved = false;
        let marquee = null;
        if (selecting) {
            marquee = document.createElement("div");
            marquee.className = "ws-selection-box";
            body.appendChild(marquee);
        }
        const events = new AbortController();
        const { signal } = events;
        body.setPointerCapture(event.pointerId);
        const finish = (cancel = false) => {
            events.abort();
            cancelCanvasGesture = null;
            marquee?.remove();
            body.classList.remove("canvas-panning");
            if (body.hasPointerCapture(event.pointerId)) body.releasePointerCapture(event.pointerId);
            if (cancel) {
                freeformView = view;
                slots.forEach((slot, index) => { slot.freeBox = boxes[index]; });
                setPref("wsFreeformFit", fit);
                syncChrome();
                freeformSelection.clear(); selection.forEach((slot) => freeformSelection.add(slot));
                applyFreeformView();
            } else if (!moved && !selecting) freeformSelection.clear();
            syncFreeformSelection();
        };
        cancelCanvasGesture = () => finish(true);
        window.addEventListener("pointermove", (move) => {
            if (move.pointerId !== event.pointerId) return;
            if ((move.buttons & 2) || move.buttons === 0) { finish(true); return; }
            const dx = move.clientX - start.x, dy = move.clientY - start.y;
            if (!moved && Math.hypot(dx, dy) < 3) return;
            moved = true;
            if (!selecting) {
                if (prefs.wsFreeformFit) captureFreeformBoxes();
                freeformView = { ...view, x: view.x + dx, y: view.y + dy };
                body.classList.add("canvas-panning");
                applyFreeformView();
            } else {
                const rect = { left: Math.min(start.x, move.clientX), top: Math.min(start.y, move.clientY),
                    right: Math.max(start.x, move.clientX), bottom: Math.max(start.y, move.clientY) };
                const bounds = body.getBoundingClientRect();
                Object.assign(marquee.style, { left: `${rect.left - bounds.left}px`, top: `${rect.top - bounds.top}px`,
                    width: `${rect.right - rect.left}px`, height: `${rect.bottom - rect.top}px` });
                freeformSelection.clear();
                if (event.shiftKey) selection.forEach((slot) => freeformSelection.add(slot));
                for (const entry of body.querySelectorAll(".ws-slot")) {
                    const box = entry.getBoundingClientRect();
                    if (box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top) {
                        freeformSelection.add(slots[Number(entry.dataset.slot)]);
                    }
                }
                syncFreeformSelection();
            }
        }, { signal });
        window.addEventListener("pointerup", (up) => { if (up.pointerId === event.pointerId && up.button === 0) finish(); }, { signal });
        window.addEventListener("pointercancel", cancelCanvasGesture, { signal });
        body.addEventListener("lostpointercapture", cancelCanvasGesture, { signal });
        window.addEventListener("blur", cancelCanvasGesture, { signal });
        window.addEventListener("keydown", (key) => {
            if (key.key === "Escape") { key.preventDefault(); key.stopImmediatePropagation(); finish(true); }
        }, { signal, capture: true });
        window.addEventListener("contextmenu", (menu) => { menu.preventDefault(); finish(true); }, { signal, capture: true });
    });
    body.addEventListener("dblclick", (event) => {
        if (!isFreeform() || event.ctrlKey || event.shiftKey || event.target.closest("button, [data-wipe]")) return;
        const node = event.target.closest(".ws-slot");
        if (node) openSlot(Number(node.dataset.slot), !!event.target.closest(".ws-layer-b, .ws-layer-only-b"));
    });
}

function previewFreeform(event) {
    const source = state.dragPayload?.workspaceSlot;
    if (!Number.isInteger(source)) return false;
    const body = $("#ws-body"), canvas = body.querySelector(".ws-collage");
    if (!canvas || !slots[source]) return false;
    const nodes = [...canvas.querySelectorAll(".ws-slot")];
    const node = nodes.find((node) => Number(node.dataset.slot) === source);
    if (!node) return false;
    if (!freeformDrag) {
        freeformDrag = { boxes: slots.map((slot) => slot.freeBox), fit: prefs.wsFreeformFit, source, view: { ...freeformView } };
        captureFreeformBoxes();
        freeformDrag.originals = slots.map((slot) => slot.freeBox);
        freeformDrag.indices = (state.dragPayload.workspaceSlots || [source]).filter((index) => slots[index]?.freeBox);
    }
    const rect = canvas.getBoundingClientRect();
    const box = freeformDrag.originals[source];
    const scale = freeformView.scale;
    const offset = state.dragPayload.grabOffset || { x: box.width * scale / 2, y: box.height * scale / 2 };
    const indices = freeformDrag.indices;
    const moved = moveFreeformGroup(indices.map((index) => freeformDrag.originals[index]),
        (event.clientX - rect.left - offset.x) / scale - box.x, (event.clientY - rect.top - offset.y) / scale - box.y,
        slots.filter((slot, index) => !indices.includes(index) && slot.freeBox).map((slot) => slot.freeBox), canvas.clientWidth, 16 / scale);
    indices.forEach((index, i) => { slots[index].freeBox = moved[i]; });
    layoutFreeform();
    const bodyRect = body.getBoundingClientRect();
    if (event.clientY > bodyRect.bottom - 32) freeformView.y -= 12;
    else if (event.clientY < bodyRect.top + 32) freeformView.y += 12;
    applyFreeformView();
    return true;
}

function cancelFreeformPreview() {
    if (!freeformDrag) return;
    slots.forEach((slot, index) => { slot.freeBox = freeformDrag.boxes[index]; });
    setPref("wsFreeformFit", freeformDrag.fit);
    freeformView = freeformDrag.view;
    freeformDrag = null;
    syncChrome();
    layoutFreeform();
}

// Keep the A/B videos of a compare slot (Compare tab, or a Multi-View slot
// with two items) locked to the same playback position instead of each
// starting fresh and drifting apart.
function wireCompareVideos(slotEl) {
    if (!slotEl) return;
    const videoA = slotEl.querySelector(".ws-layer-a video");
    const videoB = slotEl.querySelector(".ws-layer-b video");
    if (!videoA) return;

    // Click-to-pause instead of native <video controls>: a real scrubber would
    // pop in and out while dragging the wipe divider back and forth. Driving
    // both A/B off videoA keeps them paused together via the sync below.
    const togglePlayback = () => {
        if (videoA.paused) videoA.play().catch(() => {});
        else videoA.pause();
    };
    if (mode === "compare") {
        videoA.addEventListener("click", togglePlayback);
        videoB?.addEventListener("click", togglePlayback);
    }

    if (!videoB) return;

    const sync = (source, target) => {
        if (Math.abs(target.currentTime - source.currentTime) > 0.15) {
            target.currentTime = source.currentTime;
        }
    };
    videoB.addEventListener("loadedmetadata", () => sync(videoA, videoB), { once: true });
    videoA.addEventListener("timeupdate", () => sync(videoA, videoB));
    videoB.addEventListener("timeupdate", () => sync(videoB, videoA));
    videoA.addEventListener("seeked", () => sync(videoA, videoB));
    videoB.addEventListener("seeked", () => sync(videoB, videoA));
    videoA.addEventListener("play", () => videoB.play().catch(() => {}));
    videoB.addEventListener("play", () => videoA.play().catch(() => {}));
    videoA.addEventListener("pause", () => videoB.pause());
    videoB.addEventListener("pause", () => videoA.pause());
}

function getSlot(slotIndex) {
    return slotIndex === -1 ? compareSlot : slots[slotIndex];
}

// --- slot interactions -------------------------------------------------------

function initDragAndDrop() {
    const body = $("#ws-body");

    body.addEventListener("dragstart", (event) => {
        const slotEl = event.target.closest(".ws-slot");
        if (mode !== "multi" || !slotEl || event.target.closest("button, [data-wipe]")) {
            event.preventDefault();
            return;
        }
        const slotIndex = Number(slotEl.dataset.slot);
        const slot = getSlot(slotIndex);
        const selected = isFreeform() && freeformSelection.has(slot)
            ? slots.map((entry, index) => freeformSelection.has(entry) ? index : -1).filter((index) => index >= 0) : [slotIndex];
        startMediaDrag(event, selected.flatMap((index) => [slots[index].a, slots[index].b].filter(Boolean)));
        state.dragPayload.workspaceSlot = slotIndex;
        state.dragPayload.workspaceSlots = selected;
        const rect = slotEl.getBoundingClientRect();
        state.dragPayload.grabOffset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        event.dataTransfer.effectAllowed = "copyMove";
        suppressSlotClick = true;
    });
    body.addEventListener("dragend", () => {
        cancelFreeformPreview();
        state.dragPayload = null;
        body.classList.remove("drop-active");
        body.querySelectorAll(".ws-slot").forEach(clearDropHints);
    });

    body.addEventListener("click", (event) => {
        if (suppressSlotClick) return;
        const button = event.target.closest(".slot-btn");
        if (!button) {
            if (isFreeform()) return;
            if (mode !== "multi" || !event.target.closest("img, video")) return;
            const slotEl = event.target.closest(".ws-slot");
            openSlot(Number(slotEl.dataset.slot), !!event.target.closest(".ws-layer-b, .ws-layer-only-b"));
            return;
        }
        const slotEl = button.closest(".ws-slot");
        const slot = getSlot(Number(slotEl.dataset.slot));
        const action = button.dataset.action;
        if (action === "clear") {
            slot.a = null;
            slot.b = null;
            slot.split = 0.5;
            delete slot.freeBox;
            render();
        } else if (action === "swap") {
            [slot.a, slot.b] = [slot.b, slot.a];
            render();
        }
    });
    body.addEventListener("keydown", (event) => {
        if (mode !== "multi" || !event.target.matches(".ws-slot") || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        openSlot(Number(event.target.dataset.slot));
    });

    // Wipe divider dragging.
    body.addEventListener("pointerdown", (event) => {
        suppressSlotClick = false;
        const hitbox = event.target.closest("[data-wipe]");
        if (!hitbox) return;
        suppressSlotClick = true;
        event.preventDefault();
        const slotEl = hitbox.closest(".ws-slot");
        const slot = getSlot(Number(slotEl.dataset.slot));
        const rect = slotEl.getBoundingClientRect();

        const onMove = (moveEvent) => {
            slot.split = Math.min(0.98, Math.max(0.02, (moveEvent.clientX - rect.left) / rect.width));
            slotEl.style.setProperty("--split", slot.split);
            slotEl.querySelector(".ws-wipe").dataset.visible = wipeLabel(slot.split);
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
        onMove(event);
    });

    // Drag & drop from the gallery grid.
    body.addEventListener("dragover", (event) => {
        const slotEl = event.target.closest(".ws-slot");
        if (isFreeform() && state.dragPayload) {
            event.preventDefault();
            event.dataTransfer.dropEffect = Number.isInteger(state.dragPayload.workspaceSlot) ? "move" : "copy";
            body.classList.add("drop-active");
            body.querySelectorAll(".ws-slot").forEach(clearDropHints);
            if (previewFreeform(event)) return;
            if (slotEl) {
                const rect = slotEl.getBoundingClientRect();
                slotEl.classList.add(event.clientX < rect.left + rect.width / 2 ? "drop-before" : "drop-after");
            }
            return;
        }
        if (!slotEl || !state.dragPayload) return;
        event.preventDefault();
        if (mode === "multi" && Number.isInteger(state.dragPayload.workspaceSlot)) {
            event.dataTransfer.dropEffect = "move";
            slotEl.classList.add("drag-over");
            return;
        }
        event.dataTransfer.dropEffect = "copy";

        const slot = getSlot(Number(slotEl.dataset.slot));
        const isCompareStage = mode === "compare";
        if (slot.a || isCompareStage) {
            ensureDropSplit(slotEl, isCompareStage);
            const rect = slotEl.getBoundingClientRect();
            const rightHalf = compareDropSide(slot, (event.clientX - rect.left) / rect.width > 0.5, isCompareStage);
            const zones = slotEl.querySelectorAll(".ws-drop-zone");
            zones[0]?.classList.toggle("hot", !rightHalf);
            zones[1]?.classList.toggle("hot", rightHalf);
        } else {
            slotEl.classList.add("drag-over");
        }
    });

    body.addEventListener("dragleave", (event) => {
        if (!body.contains(event.relatedTarget)) {
            // Synthetic cross-frame dragleave has no relatedTarget; use the
            // pointer position so moving between children keeps the preview.
            const rect = body.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) cancelFreeformPreview();
            body.classList.remove("drop-active");
            body.querySelectorAll(".ws-slot").forEach(clearDropHints);
        }
        const slotEl = event.target.closest(".ws-slot");
        if (!slotEl) return;
        if (slotEl.contains(event.relatedTarget)) return;
        clearDropHints(slotEl);
    });

    body.addEventListener("drop", (event) => {
        const slotEl = event.target.closest(".ws-slot");
        if (isFreeform() && state.dragPayload) {
            event.preventDefault();
            if (Number.isInteger(state.dragPayload.workspaceSlot)) {
                previewFreeform(event);
                freeformDrag = null;
                state.dragPayload = null;
                body.classList.remove("drop-active");
                return;
            }
            const payload = state.dragPayload;
            state.dragPayload = null;
            body.classList.remove("drop-active");
            const targetIndex = slotEl ? Number(slotEl.dataset.slot) : slots.length;
            const rect = slotEl?.getBoundingClientRect();
            insertFreeform(payload, targetIndex, !!rect && event.clientX >= rect.left + rect.width / 2);
            render();
            return;
        }
        if (!slotEl || !state.dragPayload) return;
        event.preventDefault();

        const sourceSlot = state.dragPayload.workspaceSlot;
        const items = state.dragPayload.items || [];
        state.dragPayload = null;
        if (!items.length) return;

        const slotIndex = Number(slotEl.dataset.slot);
        if (mode === "multi" && Number.isInteger(sourceSlot)) {
            if (!slots[sourceSlot] || !slots[slotIndex]) return;
            [slots[sourceSlot], slots[slotIndex]] = [slots[slotIndex], slots[sourceSlot]];
            render();
            return;
        }
        const slot = getSlot(slotIndex);
        const rect = slotEl.getBoundingClientRect();
        const rightHalf = compareDropSide(slot, (event.clientX - rect.left) / rect.width > 0.5, mode === "compare");
        clearDropHints(slotEl);

        if (mode === "compare") {
            if (rightHalf) compareSlot.b = items[0];
            else compareSlot.a = items[0];
            if (items[1]) {
                if (rightHalf) compareSlot.a = compareSlot.a || items[1];
                else compareSlot.b = compareSlot.b || items[1];
            }
            render();
            return;
        }

        if (slot.a) {
            if (rightHalf) slot.b = items[0];         // Compare zone
            else { slot.a = items[0]; }               // Replace zone
        } else {
            slot.a = items[0];
        }

        // Extra dragged items spill into the next free slots.
        let queue = items.slice(1);
        for (const nextSlot of slots) {
            if (!queue.length) break;
            if (!nextSlot.a) nextSlot.a = queue.shift();
        }
        render();
    });
}

function insertFreeform(payload, targetIndex, after = false) {
    let insertion = targetIndex + (after ? 1 : 0);
    if (Number.isInteger(payload.workspaceSlot)) {
        const source = payload.workspaceSlot;
        if (!slots[source] || source === targetIndex) return;
        const [slot] = slots.splice(source, 1);
        if (source < insertion) insertion--;
        slots.splice(insertion, 0, slot);
    } else {
        slots.splice(insertion, 0, ...(payload.items || []).map((a) => ({ a, b: null, split: 0.5 })));
    }
    slots = slots.filter((slot) => slot.a || slot.b);
}

function openSlot(slotIndex, useB = false) {
    const entries = (mode === "multi" ? slots : [compareSlot]).flatMap((slot, index) =>
        ["a", "b"].filter((side) => slot[side]).map((side) => ({ item: slot[side], index, side })),
    );
    const index = entries.findIndex((entry) => entry.index === (mode === "multi" ? slotIndex : 0)
        && entry.side === (useB ? "b" : "a"));
    if (index >= 0) openLightbox(index, entries.map((entry) => entry.item));
}

// Complete the pair before replacing either side. Use the same choice for
// the hover hint and the actual drop, including when B was populated first.
function compareDropSide(slot, rightHalf, isCompareStage) {
    if (isCompareStage && !!slot.a !== !!slot.b) return !!slot.a;
    return rightHalf;
}

function ensureDropSplit(slotEl, isCompareStage) {
    if (slotEl.querySelector(".ws-drop-split")) return;
    const overlay = document.createElement("div");
    overlay.className = "ws-drop-split";
    const slot = getSlot(Number(slotEl.dataset.slot));
    const labels = isCompareStage
        ? ["Set A (left)", "Set B (right)"]
        : [slot.a ? "Replace" : "Set", "Compare (B)"];
    overlay.innerHTML = `
        <div class="ws-drop-zone">${labels[0]}</div>
        <div class="ws-drop-zone">${labels[1]}</div>`;
    slotEl.appendChild(overlay);
}

function clearDropHints(slotEl) {
    slotEl.classList.remove("drag-over");
    slotEl.classList.remove("drop-before", "drop-after");
    slotEl.querySelector(".ws-drop-split")?.remove();
}

// --- panel resize --------------------------------------------------------------

function applyWidthPref() {
    if (prefs.wsWidth > 0) {
        document.documentElement.style.setProperty("--workspace-width", `${prefs.wsWidth}px`);
    }
}

function initResize() {
    const handle = $("#ws-resize");
    handle.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        handle.classList.add("dragging");

        const onMove = (moveEvent) => {
            const width = Math.min(
                window.innerWidth * 0.92,
                Math.max(340, window.innerWidth - moveEvent.clientX),
            );
            document.documentElement.style.setProperty("--workspace-width", `${width}px`);
            setPref("wsWidth", Math.round(width));
        };
        const onUp = () => {
            handle.classList.remove("dragging");
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    });
}

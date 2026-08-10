// Workspace side panel: Multi-View slot grid and A/B wipe Compare.
// One implementation, one chrome layer: slot controls only appear on
// slot hover and the toolbar reserves its own layout space.

import { state, prefs, setPref, on, itemKey } from "./state.js";
import * as api from "./api.js";
import { $, escapeHtml, toast } from "./ui.js";
import { openLightbox } from "./lightbox.js";
import { findVisibleIndex } from "./state.js";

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

export function initWorkspace() {
    ensureSlotCount(Number(prefs.wsLayout) || 4);
    $("#ws-layout").value = String(Number(prefs.wsLayout) || 4);

    $("#ws-tab-multi").addEventListener("click", () => setMode("multi"));
    $("#ws-tab-compare").addEventListener("click", () => setMode("compare"));
    $("#ws-close").addEventListener("click", () => setOpen(false));
    $("#ws-fullscreen").addEventListener("click", toggleFullscreen);
    $("#ws-layout").addEventListener("change", (event) => {
        const count = Number(event.target.value);
        setPref("wsLayout", count);
        ensureSlotCount(count);
        render();
    });
    $("#ws-clear-all").addEventListener("click", () => {
        slots = slots.map(() => ({ a: null, b: null, split: 0.5 }));
        render();
    });
    $("#ws-swap").addEventListener("click", () => {
        [compareSlot.a, compareSlot.b] = [compareSlot.b, compareSlot.a];
        render();
    });
    $("#ws-compare-clear").addEventListener("click", () => {
        compareSlot = { a: null, b: null, split: 0.5 };
        render();
    });

    initResize();
    initDragAndDrop();
    applyWidthPref();

    $("#workspace").addEventListener("pointermove", () => {
        if ($("#workspace").classList.contains("fullscreen")) showFsChrome();
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && $("#workspace").classList.contains("fullscreen")) {
            toggleFullscreen();
        }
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
    isOpen = open;
    document.body.classList.toggle("workspace-open", open);
    if (!open) {
        document.body.classList.remove("workspace-fullscreen");
        $("#workspace").classList.remove("fullscreen");
    }
    syncChrome();
    if (open) render();
    else $("#ws-body").innerHTML = "";
}

function setMode(next) {
    mode = next;
    syncChrome();
    if (isOpen) render();
}

function syncChrome() {
    $("#ws-tab-multi").classList.toggle("active", mode === "multi");
    $("#ws-tab-compare").classList.toggle("active", mode === "compare");
    $("#ws-toolbar-multi").hidden = !(mode === "multi");
    $("#ws-toolbar-compare").hidden = !(mode === "compare");
    $("#btn-multiview").classList.toggle("active", isOpen && mode === "multi");
    $("#btn-compare").classList.toggle("active", isOpen && mode === "compare");
}

let fsChromeTimer = null;

function toggleFullscreen() {
    const panel = $("#workspace");
    const full = !panel.classList.contains("fullscreen");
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
    while (slots.length < count) slots.push({ a: null, b: null, split: 0.5 });
    slots.length = count;
}

export function addItems(items) {
    if (!items?.length) return;
    if (!isOpen || mode !== "multi") {
        setMode("multi");
        setOpen(true);
    }
    let queue = [...items];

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

function slotHtml(slot, slotIndex, { isCompareStage = false } = {}) {
    const occupied = !!slot.a;
    const hasCompare = !!(slot.a && slot.b);
    let html = `<div class="ws-slot${occupied ? " occupied" : ""}" data-slot="${slotIndex}" style="--split:${slot.split}">`;
    if (slot.a) html += mediaHtml(slot.a, "ws-layer-a");
    if (hasCompare) {
        html += mediaHtml(slot.b, "ws-layer-b");
        html += `<span class="ws-ab-tag tag-a">A</span><span class="ws-ab-tag tag-b">B</span>`;
        html += `<div class="ws-wipe"></div><div class="ws-wipe-hitbox" data-wipe></div>`;
    }
    if (!occupied) {
        html += `<div class="ws-slot-empty">${isCompareStage ? "Drop two items to compare" : "Drop media here"}</div>`;
    }
    if (occupied) {
        html += `<div class="ws-slot-controls">`;
        html += `<button class="slot-btn" data-action="open" title="Open in viewer"><svg viewBox="0 0 24 24"><path d="M14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3zM19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7h-2z" fill="currentColor"/></svg></button>`;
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
    const body = $("#ws-body");
    if (mode === "multi") {
        const layout = LAYOUTS[slots.length] || LAYOUTS[4];
        body.innerHTML = `
            <div class="ws-grid" style="grid-template-columns:repeat(${layout.cols},1fr);grid-template-rows:repeat(${layout.rows},1fr);">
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
    videoA.addEventListener("click", togglePlayback);
    videoB?.addEventListener("click", togglePlayback);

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

    body.addEventListener("click", (event) => {
        const button = event.target.closest(".slot-btn");
        if (!button) return;
        const slotEl = button.closest(".ws-slot");
        const slot = getSlot(Number(slotEl.dataset.slot));
        const action = button.dataset.action;
        if (action === "clear") {
            slot.a = null;
            slot.b = null;
            slot.split = 0.5;
            render();
        } else if (action === "swap") {
            [slot.a, slot.b] = [slot.b, slot.a];
            render();
        } else if (action === "open" && slot.a) {
            const index = findVisibleIndex(itemKey(slot.a));
            if (index >= 0) openLightbox(index);
            else openLightbox(0, [slot.a]);
        }
    });

    // Wipe divider dragging.
    body.addEventListener("pointerdown", (event) => {
        const hitbox = event.target.closest("[data-wipe]");
        if (!hitbox) return;
        event.preventDefault();
        const slotEl = hitbox.closest(".ws-slot");
        const slot = getSlot(Number(slotEl.dataset.slot));
        const rect = slotEl.getBoundingClientRect();

        const onMove = (moveEvent) => {
            slot.split = Math.min(0.98, Math.max(0.02, (moveEvent.clientX - rect.left) / rect.width));
            slotEl.style.setProperty("--split", slot.split);
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        onMove(event);
    });

    // Drag & drop from the gallery grid.
    body.addEventListener("dragover", (event) => {
        const slotEl = event.target.closest(".ws-slot");
        if (!slotEl || !state.dragPayload) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";

        const slot = getSlot(Number(slotEl.dataset.slot));
        const isCompareStage = mode === "compare";
        if (slot.a || isCompareStage) {
            ensureDropSplit(slotEl, isCompareStage);
            const rect = slotEl.getBoundingClientRect();
            const rightHalf = (event.clientX - rect.left) / rect.width > 0.5;
            const zones = slotEl.querySelectorAll(".ws-drop-zone");
            zones[0]?.classList.toggle("hot", !rightHalf);
            zones[1]?.classList.toggle("hot", rightHalf);
        } else {
            slotEl.classList.add("drag-over");
        }
    });

    body.addEventListener("dragleave", (event) => {
        const slotEl = event.target.closest(".ws-slot");
        if (!slotEl) return;
        if (slotEl.contains(event.relatedTarget)) return;
        clearDropHints(slotEl);
    });

    body.addEventListener("drop", (event) => {
        const slotEl = event.target.closest(".ws-slot");
        if (!slotEl || !state.dragPayload) return;
        event.preventDefault();

        const items = state.dragPayload.items || [];
        state.dragPayload = null;
        if (!items.length) return;

        const slotIndex = Number(slotEl.dataset.slot);
        const slot = getSlot(slotIndex);
        const rect = slotEl.getBoundingClientRect();
        const rightHalf = (event.clientX - rect.left) / rect.width > 0.5;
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

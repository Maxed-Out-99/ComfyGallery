// Fullscreen viewer: images + videos, zoom/pan/rotate, metadata panel,
// slideshow, keyboard shortcuts. All chrome hides together on one idle timer.

import { state, prefs, setPref, emit, on, itemKey } from "./state.js";
import * as api from "./api.js";
import { $, toast, confirmDialog, escapeHtml, formatDuration, copyText, downloadBlob } from "./ui.js";

const IDLE_HIDE_MS = 2600;

const PLAY_ICON = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6zm8-14v14h4V5z" fill="currentColor"/></svg>';
const COPY_ICON = '<svg viewBox="0 0 24 24"><path d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11z" fill="currentColor"/></svg>';

let list = [];
let index = -1;
let isOpen = false;

let zoom = { scale: 1, x: 0, y: 0 };
let rotation = 0;
let panPointer = null;

let idleTimer = null;
let chromePinned = 0;
let manualHide = false;

let slideshowActive = false;
let slideshowTimer = null;

let seekDragging = false;
const metaCache = new Map();

const el = {};

export function initLightbox() {
    Object.assign(el, {
        root: $("#lightbox"),
        stage: $("#lb-stage"),
        wrap: $("#lb-media-wrap"),
        image: $("#lb-image"),
        video: $("#lb-video"),
        title: $("#lb-title"),
        counter: $("#lb-counter"),
        prev: $("#lb-prev"),
        next: $("#lb-next"),
        close: $("#lb-close"),
        slideshow: $("#lb-slideshow"),
        zoomIn: $("#lb-zoom-in"),
        zoomOut: $("#lb-zoom-out"),
        zoomLevel: $("#lb-zoom-level"),
        rotate: $("#lb-rotate"),
        fullscreen: $("#lb-fullscreen"),
        info: $("#lb-info"),
        download: $("#lb-download"),
        openOriginal: $("#lb-open"),
        del: $("#lb-delete"),
        videoControls: $("#lb-video-controls"),
        play: $("#lb-play"),
        seek: $("#lb-seek"),
        time: $("#lb-time"),
        loop: $("#lb-loop"),
        mute: $("#lb-mute"),
        infoPanel: $("#lb-info-panel"),
        infoName: $("#lb-info-name"),
        metaFile: $("#lb-meta-file"),
        metaGen: $("#lb-meta-gen"),
        metaMatches: $("#lb-meta-matches"),
    });

    el.close.addEventListener("click", closeLightbox);
    el.prev.addEventListener("click", () => navigate(-1));
    el.next.addEventListener("click", () => navigate(1));
    el.slideshow.addEventListener("click", toggleSlideshow);
    el.zoomIn.addEventListener("click", () => zoomBy(1.3));
    el.zoomOut.addEventListener("click", () => zoomBy(1 / 1.3));
    el.zoomLevel.addEventListener("click", resetView);
    el.rotate.addEventListener("click", () => { rotation = (rotation + 90) % 360; applyTransform(); });
    el.fullscreen.addEventListener("click", toggleFullscreen);
    el.info.addEventListener("click", toggleInfoPanel);
    el.download.addEventListener("click", downloadCurrent);
    el.openOriginal.addEventListener("click", () => {
        window.open(api.fileUrl(current()), "_blank", "noopener");
    });
    el.del.addEventListener("click", deleteCurrent);

    // Backdrop click closes (only when clicking the stage itself, not media).
    el.stage.addEventListener("click", (event) => {
        if (event.target === el.stage || event.target === el.wrap) closeLightbox();
    });

    // Zoom & pan.
    el.stage.addEventListener("wheel", onWheel, { passive: false });
    el.wrap.addEventListener("pointerdown", onPanStart);
    el.wrap.addEventListener("dblclick", onDoubleClick);

    // One idle timer for all chrome.
    el.root.addEventListener("pointermove", showChrome);
    for (const zone of el.root.querySelectorAll(".lb-top, .lb-bottom, .lb-arrow, .lb-info-panel")) {
        zone.addEventListener("mouseenter", () => { chromePinned++; showChrome(); });
        zone.addEventListener("mouseleave", () => { chromePinned = Math.max(0, chromePinned - 1); });
    }

    // Video transport.
    el.play.addEventListener("click", togglePlayback);
    el.video.addEventListener("click", togglePlayback);
    el.video.addEventListener("play", syncPlayButton);
    el.video.addEventListener("pause", syncPlayButton);
    el.video.addEventListener("timeupdate", syncVideoTime);
    el.video.addEventListener("loadedmetadata", syncVideoTime);
    el.video.addEventListener("ended", () => { if (slideshowActive) navigate(1); });
    el.seek.addEventListener("pointerdown", () => { seekDragging = true; });
    el.seek.addEventListener("pointerup", () => { seekDragging = false; });
    el.seek.addEventListener("input", () => {
        if (el.video.duration) {
            el.video.currentTime = (el.seek.value / 1000) * el.video.duration;
        }
    });
    el.loop.addEventListener("click", () => {
        setPref("videoLoop", !prefs.videoLoop);
        el.video.loop = prefs.videoLoop;
        el.loop.classList.toggle("active", prefs.videoLoop);
    });
    el.mute.addEventListener("click", () => {
        setPref("videoMuted", !prefs.videoMuted);
        el.video.muted = prefs.videoMuted;
        el.mute.classList.toggle("active", prefs.videoMuted);
    });

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("fullscreenchange", () => {
        el.fullscreen.classList.toggle("active", !!document.fullscreenElement);
    });

    on("items-deleted", ({ keys }) => {
        if (!isOpen) return;
        const currentKey = index >= 0 && list[index] ? itemKey(list[index]) : null;
        list = list.filter((item) => !keys.has(itemKey(item)));
        if (!list.length) {
            closeLightbox();
            return;
        }
        const stillThere = currentKey ? list.findIndex((item) => itemKey(item) === currentKey) : -1;
        index = stillThere !== -1 ? stillThere : Math.min(index, list.length - 1);
        render();
    });
}

export function lightboxOpen() {
    return isOpen;
}

export function openLightbox(startIndex, items = null) {
    list = items ? [...items] : [...state.visible];
    if (!list.length) return;
    index = Math.min(Math.max(0, startIndex), list.length - 1);
    isOpen = true;
    manualHide = false;
    el.root.hidden = false;
    document.body.style.overflow = "hidden";
    if (prefs.infoOpen) document.body.setAttribute("data-lb-info", "");
    syncLoopMuteButtons();
    render();
    showChrome();
}

export function closeLightbox() {
    if (!isOpen) return;
    isOpen = false;
    manualHide = false;
    stopSlideshow();
    stopVideo();
    el.root.hidden = true;
    document.body.style.overflow = "";
    document.body.removeAttribute("data-lb-info");
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    clearTimeout(idleTimer);
}

function current() {
    return list[index];
}

// --- rendering ----------------------------------------------------------

function render() {
    const item = current();
    if (!item) return;

    resetView();
    el.title.textContent = item.name;
    el.counter.textContent = `${index + 1} / ${list.length}`;

    if (item.kind === "video") {
        el.image.hidden = true;
        el.image.removeAttribute("src");
        el.video.hidden = false;
        el.video.src = api.fileUrl(item);
        el.video.loop = prefs.videoLoop;
        el.video.muted = prefs.videoMuted;
        el.videoControls.hidden = false;
        el.video.play().catch(() => {});
    } else {
        stopVideo();
        el.video.hidden = true;
        el.videoControls.hidden = true;
        el.image.hidden = false;
        el.image.src = api.fileUrl(item);
        preloadNeighbors();
    }

    renderInfoPanel(item);
}

function preloadNeighbors() {
    for (const offset of [1, -1]) {
        const neighbor = list[(index + offset + list.length) % list.length];
        if (neighbor && neighbor.kind === "image") {
            const img = new Image();
            img.src = api.fileUrl(neighbor);
        }
    }
}

function navigate(delta) {
    if (list.length < 2 && delta !== 0) return;
    index = (index + delta + list.length) % list.length;
    render();
    if (slideshowActive) restartSlideshowTimer();
}

function stopVideo() {
    el.video.pause();
    el.video.removeAttribute("src");
    el.video.load();
}

// --- zoom / pan / rotate --------------------------------------------------

function applyTransform() {
    el.wrap.style.transform =
        `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale}) rotate(${rotation}deg)`;
    const isFit = zoom.scale === 1 && !zoom.x && !zoom.y;
    el.zoomLevel.textContent = isFit ? "Fit" : `${Math.round(zoom.scale * 100)}%`;
    el.wrap.style.cursor = zoom.scale > 1 ? "grab" : "";
}

function resetView() {
    zoom = { scale: 1, x: 0, y: 0 };
    rotation = 0;
    applyTransform();
}

function zoomBy(factor, anchorX = null, anchorY = null) {
    const rect = el.stage.getBoundingClientRect();
    const cx = anchorX === null ? rect.left + rect.width / 2 : anchorX;
    const cy = anchorY === null ? rect.top + rect.height / 2 : anchorY;
    const px = cx - (rect.left + rect.width / 2);
    const py = cy - (rect.top + rect.height / 2);

    const next = Math.min(12, Math.max(0.2, zoom.scale * factor));
    const ratio = next / zoom.scale;
    zoom.x = px - (px - zoom.x) * ratio;
    zoom.y = py - (py - zoom.y) * ratio;
    zoom.scale = next;
    if (Math.abs(zoom.scale - 1) < 0.01) zoom.scale = 1;
    applyTransform();
}

function onWheel(event) {
    event.preventDefault();
    zoomBy(event.deltaY < 0 ? 1.18 : 1 / 1.18, event.clientX, event.clientY);
}

function onDoubleClick(event) {
    event.preventDefault();
    if (zoom.scale !== 1 || zoom.x || zoom.y) resetViewKeepRotation();
    else zoomBy(2.5, event.clientX, event.clientY);
}

function resetViewKeepRotation() {
    zoom = { scale: 1, x: 0, y: 0 };
    applyTransform();
}

function onPanStart(event) {
    if (zoom.scale <= 1) return;
    if (event.target === el.video) return; // keep click-to-pause on videos
    event.preventDefault();
    panPointer = { id: event.pointerId, startX: event.clientX, startY: event.clientY, baseX: zoom.x, baseY: zoom.y };
    el.wrap.setPointerCapture(event.pointerId);
    el.wrap.style.cursor = "grabbing";

    const onMove = (moveEvent) => {
        if (!panPointer || moveEvent.pointerId !== panPointer.id) return;
        zoom.x = panPointer.baseX + (moveEvent.clientX - panPointer.startX);
        zoom.y = panPointer.baseY + (moveEvent.clientY - panPointer.startY);
        applyTransform();
    };
    const onUp = () => {
        panPointer = null;
        el.wrap.style.cursor = "grab";
        el.wrap.removeEventListener("pointermove", onMove);
        el.wrap.removeEventListener("pointerup", onUp);
        el.wrap.removeEventListener("pointercancel", onUp);
    };
    el.wrap.addEventListener("pointermove", onMove);
    el.wrap.addEventListener("pointerup", onUp);
    el.wrap.addEventListener("pointercancel", onUp);
}

// --- chrome auto-hide -----------------------------------------------------

function showChrome() {
    if (manualHide) return;
    el.root.classList.remove("chrome-hidden");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        if (chromePinned > 0 || !isOpen) return;
        el.root.classList.add("chrome-hidden");
    }, IDLE_HIDE_MS);
}

function toggleManualHide() {
    manualHide = !manualHide;
    if (manualHide) {
        clearTimeout(idleTimer);
        el.root.classList.add("chrome-hidden");
        toast("Chrome hidden, press H to show", "info", 1500);
    } else {
        showChrome();
    }
}

// --- video transport --------------------------------------------------------

function togglePlayback() {
    if (el.video.hidden) return;
    if (el.video.paused) el.video.play().catch(() => {});
    else el.video.pause();
}

function syncPlayButton() {
    el.play.innerHTML = el.video.paused ? PLAY_ICON : PAUSE_ICON;
}

function syncVideoTime() {
    const { currentTime, duration } = el.video;
    if (!seekDragging && duration) {
        el.seek.value = Math.round((currentTime / duration) * 1000);
    }
    el.time.textContent = `${formatDuration(currentTime)} / ${formatDuration(duration || 0)}`;
}

function syncLoopMuteButtons() {
    el.loop.classList.toggle("active", prefs.videoLoop);
    el.mute.classList.toggle("active", prefs.videoMuted);
}

// --- slideshow ---------------------------------------------------------------

function toggleSlideshow() {
    slideshowActive ? stopSlideshow() : startSlideshow();
}

function startSlideshow() {
    slideshowActive = true;
    el.slideshow.classList.add("active");
    restartSlideshowTimer();
    toast(`Slideshow every ${prefs.slideshowSeconds}s, press S to stop`, "info", 2500);
}

function stopSlideshow() {
    slideshowActive = false;
    el.slideshow.classList.remove("active");
    clearTimeout(slideshowTimer);
}

function restartSlideshowTimer() {
    clearTimeout(slideshowTimer);
    slideshowTimer = setTimeout(() => {
        // Non-looping videos advance on 'ended' instead.
        const item = current();
        if (item?.kind === "video" && !el.video.ended && !prefs.videoLoop) {
            restartSlideshowTimer();
            return;
        }
        navigate(1);
    }, prefs.slideshowSeconds * 1000);
}

// --- fullscreen ----------------------------------------------------------------

function toggleFullscreen() {
    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
    } else {
        el.root.requestFullscreen().catch(() => {});
    }
}

// --- info panel ------------------------------------------------------------------

function toggleInfoPanel() {
    const open = !document.body.hasAttribute("data-lb-info");
    document.body.toggleAttribute("data-lb-info", open);
    setPref("infoOpen", open);
    el.info.classList.toggle("active", open);
}

function metaRow(label, value) {
    if (value === null || value === undefined || value === "") return "";
    return `<div class="meta-label">${escapeHtml(label)}</div><div class="meta-value">${escapeHtml(String(value))}</div>`;
}

async function renderInfoPanel(item) {
    el.info.classList.toggle("active", document.body.hasAttribute("data-lb-info"));
    el.infoName.textContent = item.name;
    el.metaFile.innerHTML =
        metaRow("Folder", `${item.category}/${item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : ""}`)
        + metaRow("Size", item.size_text)
        + metaRow("Modified", item.mtime_text)
        + metaRow("Type", item.ext.replace(".", "").toUpperCase());

    // Search matches, when arriving from a search.
    if (item.matches?.length) {
        el.metaMatches.hidden = false;
        el.metaMatches.innerHTML = `<h4>Matched</h4><div class="meta-block"><pre>${escapeHtml(item.matches.join("\n"))}</pre></div>`;
    } else {
        el.metaMatches.hidden = true;
        el.metaMatches.innerHTML = "";
    }

    if (item.kind === "video") {
        el.metaGen.innerHTML = `<h4>Generation</h4><div class="meta-empty">No embedded metadata in videos.</div>`;
        return;
    }

    el.metaGen.innerHTML = `<h4>Generation</h4><div class="meta-empty">Loading…</div>`;
    const key = itemKey(item);
    let meta = metaCache.get(key);
    if (!meta) {
        try {
            meta = await api.getMetadata(item);
            metaCache.set(key, meta);
        } catch {
            meta = null;
        }
    }
    if (itemKey(current() || {}) !== key) return; // user moved on

    if (!meta || (!meta.has_prompt && !meta.has_workflow)) {
        el.metaGen.innerHTML = `<h4>Generation</h4><div class="meta-empty">No generation metadata embedded in this file.</div>`;
        return;
    }

    const size = meta.width && meta.height ? `${meta.width} × ${meta.height}` : "";
    let html = `<h4>Generation</h4><div class="meta-grid">`
        + metaRow("Model", meta.model)
        + metaRow("Sampler", meta.sampler)
        + metaRow("Scheduler", meta.scheduler)
        + metaRow("Steps", meta.steps)
        + metaRow("CFG", meta.cfg)
        + metaRow("Seed", meta.seed)
        + metaRow("Size", size)
        + `</div>`;

    if (meta.prompt) {
        html += `<div class="meta-block"><h4>Prompt</h4><pre>${escapeHtml(meta.prompt)}</pre><button class="copy-btn" data-copy="prompt" title="Copy prompt">${COPY_ICON}</button></div>`;
    }
    if (meta.negative_prompt) {
        html += `<div class="meta-block"><h4>Negative prompt</h4><pre>${escapeHtml(meta.negative_prompt)}</pre><button class="copy-btn" data-copy="negative" title="Copy negative prompt">${COPY_ICON}</button></div>`;
    }
    if (meta.has_workflow) {
        html += `<button class="text-btn workflow-btn" data-workflow>Download workflow JSON</button>`;
    }
    el.metaGen.innerHTML = html;

    for (const button of el.metaGen.querySelectorAll(".copy-btn")) {
        button.addEventListener("click", () => {
            copyText(button.dataset.copy === "prompt" ? meta.prompt : meta.negative_prompt);
        });
    }
    const workflowButton = el.metaGen.querySelector("[data-workflow]");
    if (workflowButton) {
        workflowButton.addEventListener("click", async () => {
            try {
                const workflow = await api.getWorkflow(item);
                const base = item.name.replace(/\.[^.]+$/, "");
                downloadBlob(JSON.stringify(workflow, null, 2), `${base}.workflow.json`);
            } catch (err) {
                toast(String(err.message || err), "error");
            }
        });
    }
}

// --- actions --------------------------------------------------------------------

function downloadCurrent() {
    const item = current();
    const anchor = document.createElement("a");
    anchor.href = api.fileUrl(item, { download: true });
    anchor.download = item.name;
    anchor.click();
}

async function deleteCurrent() {
    const item = current();
    const ok = await confirmDialog({
        title: "Delete this file?",
        message: `“${item.name}” will be permanently deleted from disk.`,
    });
    if (!ok) return;
    try {
        const { results } = await api.deleteItems([item]);
        if (results[0]?.deleted) {
            toast("Deleted", "success");
            emit("items-deleted", { keys: new Set([itemKey(item)]) });
        } else {
            toast(results[0]?.error || "Could not delete the file", "error");
        }
    } catch (err) {
        toast(String(err.message || err), "error");
    }
}

// --- keyboard --------------------------------------------------------------------

function onKeyDown(event) {
    if (!isOpen) return;
    if (event.target.matches("input, textarea, select")) return;

    const handled = () => {
        event.preventDefault();
        event.stopPropagation();
        showChrome();
    };

    switch (event.key) {
        case "h": case "H":
            toggleManualHide();
            event.preventDefault();
            event.stopPropagation();
            break;
        case "Escape": closeLightbox(); handled(); break;
        case "ArrowLeft": navigate(-1); handled(); break;
        case "ArrowRight": navigate(1); handled(); break;
        case " ": togglePlayback(); handled(); break;
        case "f": case "F": toggleFullscreen(); handled(); break;
        case "i": case "I": toggleInfoPanel(); handled(); break;
        case "s": case "S": toggleSlideshow(); handled(); break;
        case "r": case "R": rotation = (rotation + 90) % 360; applyTransform(); handled(); break;
        case "l": case "L": el.loop.click(); handled(); break;
        case "m": case "M": el.mute.click(); handled(); break;
        case "+": case "=": zoomBy(1.3); handled(); break;
        case "-": case "_": zoomBy(1 / 1.3); handled(); break;
        case "0": resetView(); handled(); break;
        case "Delete": deleteCurrent(); handled(); break;
        default: break;
    }
}

// Browse view: breadcrumbs, folder chips, the media grid, lazy thumbnails,
// hover video previews and drag-out payloads.

import { state, prefs, setPref, emit, itemKey, rootLabel } from "./state.js";
import * as api from "./api.js";
import { startMediaDrag } from "./drag.js";
import { initThumbnailMenu, initContextMenu } from "./thumbnail_menu.js";
import { $, escapeHtml, formatDuration, toast, confirmDialog, promptDialog } from "./ui.js";
import { toggleSelection, rangeSelectTo, hasSelection } from "./selection.js";

let thumbObserver = null;
let hoverPreviewTimer = null;
let masonryFrame = null;
const videoAspects = new Map();

function aspectKey(item) {
    return `${itemKey(item)}:${item.mtime}:${item.size_bytes}`;
}

function mediaAspect(item) {
    return videoAspects.get(aspectKey(item)) || (Number(item.width) > 0 && Number(item.height) > 0
        ? Number(item.width) / Number(item.height) : (item.kind === "video" ? 16 / 9 : 1));
}

function learnVideoAspect(card, width, height) {
    const item = state.visible[Number(card?.dataset.index)];
    if (!item || !card.isConnected || card.dataset.key !== itemKey(item) || item.kind !== "video" || !(width > 0 && height > 0)) return;
    const ratio = width / height;
    videoAspects.set(aspectKey(item), ratio);
    if (videoAspects.size > 10000) videoAspects.delete(videoAspects.keys().next().value);
    if (Math.abs(Number(card.dataset.aspect) - ratio) < 0.001) return;
    card.dataset.aspect = String(ratio);
    card.style.setProperty("--media-aspect", String(ratio));
    scheduleMasonry();
}

const SORTERS = {
    "mtime-desc": (a, b) => b.mtime - a.mtime,
    "mtime-asc": (a, b) => a.mtime - b.mtime,
    "name-asc": (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
    "name-desc": (a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }),
    "size-desc": (a, b) => b.size_bytes - a.size_bytes,
    "size-asc": (a, b) => a.size_bytes - b.size_bytes,
};

// Folders react to the same sort as files: newest/oldest and
// largest/smallest are based on the latest file and total size found
// anywhere inside the folder (recursively), not the folder's own mtime.
const DIR_SORTERS = {
    "mtime-desc": (a, b) => b.latest_mtime - a.latest_mtime,
    "mtime-asc": (a, b) => a.latest_mtime - b.latest_mtime,
    "name-asc": (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
    "name-desc": (a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }),
    "size-desc": (a, b) => b.total_size - a.total_size,
    "size-asc": (a, b) => a.total_size - b.total_size,
};

export function initGrid() {
    thumbObserver = new IntersectionObserver(onThumbsVisible, { rootMargin: "600px" });

    const grid = $("#grid");
    initThumbnailMenu(grid);
    initContextMenu($("#folders"), (event) => {
        const chip = event.target.closest(".folder-chip");
        const folder = chip && state.dirs.find((dir) => dir.path === chip.dataset.path);
        return folder ? { folder, element: chip } : null;
    }, ({ folder }) => [
        ["Rename", () => renameFolder(folder)],
        [isPinned(folder) ? "Unpin" : "Pin", () => toggleFolderPin(folder)],
        ["Delete", () => deleteFolder(folder)],
    ]);
    let lastWidth = -1;
    new ResizeObserver(([entry]) => {
        if (entry.contentRect.width === lastWidth) return;
        lastWidth = entry.contentRect.width;
        scheduleMasonry();
    }).observe(grid);
    grid.addEventListener("click", onGridClick);
    grid.addEventListener("dblclick", (event) => event.preventDefault());
    grid.addEventListener("dragstart", onDragStart);
    grid.addEventListener("dragend", () => { state.dragPayload = null; });
    grid.addEventListener("mouseover", onCardMouseOver);
    grid.addEventListener("mouseout", onCardMouseOut);

    $("#folders").addEventListener("click", (event) => {
        const chip = event.target.closest(".folder-chip");
        if (chip) emit("navigate", { category: state.category, path: chip.dataset.path });
    });

    applyLayoutPref();
    applyThumbSizePref();
}

export function applyLayoutPref() {
    $("#grid").classList.toggle("layout-masonry", prefs.layout === "masonry");
    scheduleMasonry();
}

export function applyThumbSizePref() {
    document.documentElement.style.setProperty("--thumb-size", `${prefs.thumbSize}px`);
    scheduleMasonry();
}

function scheduleMasonry() {
    if (masonryFrame !== null) cancelAnimationFrame(masonryFrame);
    masonryFrame = requestAnimationFrame(() => {
        masonryFrame = null;
        layoutMasonry();
    });
}

// Place the next sorted card in the shortest column. Dimensions come from
// the listing, so lazy thumbnail loads never change placement while scrolling.
function layoutMasonry() {
    const grid = $("#grid");
    const cards = [...grid.children];
    if (prefs.layout !== "masonry") {
        for (const card of cards) {
            card.style.removeProperty("grid-column");
            card.style.removeProperty("grid-row");
        }
        return;
    }
    const gap = 12;
    const columns = Math.max(1, Math.floor((grid.clientWidth + gap) / (Number(prefs.thumbSize) + gap)));
    const width = (grid.clientWidth - gap * (columns - 1)) / columns;
    const bottoms = Array(columns).fill(0);
    for (const card of cards) {
        const column = bottoms.indexOf(Math.min(...bottoms));
        const ratio = Number(card.dataset.aspect) || 1;
        const height = Math.ceil(Math.max(1, width - 2) / ratio + 2);
        card.style.gridColumn = String(column + 1);
        card.style.gridRow = `${bottoms[column] + 1} / span ${height}`;
        bottoms[column] += height + gap;
    }
}

// --- rendering ----------------------------------------------------------

export function showSkeletons(count = 12) {
    $("#folders").hidden = true;
    $("#empty-state").hidden = true;
    $("#grid").innerHTML = '<div class="skeleton"></div>'.repeat(count);
    scheduleMasonry();
}

export function renderListing() {
    renderBreadcrumbs();
    applyView();
}

function renderFolders() {
    const container = $("#folders");
    if (state.mode !== "browse" || !state.dirs.length) {
        container.hidden = true;
        container.innerHTML = "";
        return;
    }
    container.hidden = false;
    const sorter = DIR_SORTERS[prefs.sort] || DIR_SORTERS["mtime-desc"];
    const dirs = [...state.dirs].sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)) || sorter(a, b));
    container.innerHTML = dirs.map((dir) => `
        <button class="folder-chip${isPinned(dir) ? " pinned" : ""}" data-path="${escapeHtml(dir.path)}" title="${escapeHtml(dir.name)}${isPinned(dir) ? " (pinned)" : ""}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z" fill="currentColor"/></svg>
            <span>${escapeHtml(dir.name)}</span>
            ${isPinned(dir) ? '<svg class="folder-pin" viewBox="0 0 24 24" role="img" aria-label="Pinned"><path d="m16 3 5 5-2 1-3 4v3l-2 2-4-4-6 7 2-9-4-4 2-2h3l4-3z" fill="currentColor"/></svg>' : ""}
        </button>
    `).join("");
}

function folderPinKey(path) {
    return `${state.category}::${path}`;
}

function pinnedFolders() {
    return Array.isArray(prefs.pinnedFolders) ? prefs.pinnedFolders : [];
}

function isPinned(folder) {
    return pinnedFolders().includes(folderPinKey(folder.path));
}

function toggleFolderPin(folder) {
    const key = folderPinKey(folder.path);
    const pins = pinnedFolders().filter((entry) => entry !== key);
    if (!isPinned(folder)) pins.push(key);
    setPref("pinnedFolders", pins);
    renderFolders();
}

async function renameFolder(folder) {
    const name = await promptDialog({ title: "Rename folder", label: "New name", value: folder.name, okText: "Rename" });
    if (name === null || name === folder.name) return;
    if (!name) throw new Error("Enter a folder name.");
    const category = state.category;
    const { path } = await api.renameDirectory(category, folder.path, name);
    const oldPrefix = `${category}::${folder.path}`;
    const newPrefix = `${category}::${path}`;
    setPref("pinnedFolders", pinnedFolders().map((entry) => entry === oldPrefix || entry.startsWith(oldPrefix + "/")
        ? newPrefix + entry.slice(oldPrefix.length) : entry));
    toast(`Renamed to “${name}”`, "success");
    emit("navigate", { category, path: state.path, force: true });
}

async function deleteFolder(folder) {
    const ok = await confirmDialog({
        title: `Delete “${folder.name}”?`,
        message: "This folder and everything inside it will be permanently deleted from disk. This cannot be undone.",
    });
    if (!ok) return;
    const category = state.category;
    await api.deleteDirectory(category, folder.path);
    const prefix = `${category}::${folder.path}`;
    setPref("pinnedFolders", pinnedFolders().filter((entry) => entry !== prefix && !entry.startsWith(prefix + "/")));
    toast(`Deleted “${folder.name}”`, "success");
    emit("navigate", { category, path: state.path, force: true });
}

// Recompute the visible (sorted + filtered) list and render the cards.
export function applyView(newKeys = null) {
    const sorter = SORTERS[prefs.sort] || SORTERS["mtime-desc"];
    let files = [...state.files];
    if (prefs.filter !== "all") {
        files = files.filter((file) => file.kind === prefs.filter);
    }
    files.sort(sorter);
    state.visible = files;

    renderFolders();
    renderCards(newKeys);
    renderStatus();
    renderEmptyState();
    emit("visible-changed");
}

function renderCards(newKeys) {
    const grid = $("#grid");
    thumbObserver.disconnect();
    const showLocation = state.mode === "search";

    grid.innerHTML = state.visible.map((item, index) => {
        const key = itemKey(item);
        const isNew = newKeys?.has(key);
        const selected = state.selection.has(key);
        const ratio = mediaAspect(item);
        const duration = item.kind === "video" ? getCachedDuration(key) : null;
        const badge = item.kind === "video"
            ? `<span class="card-badge video"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>${duration ? escapeHtml(duration) : ""}</span>`
            : "";
        const location = showLocation ? resultLocation(item) : "";
        const catBadge = location
            ? `<span class="card-badge" style="top:auto;bottom:8px;">${escapeHtml(location)}</span>`
            : "";
        return `
        <div class="card${selected ? " selected" : ""}${isNew ? " is-new" : ""}"
             data-key="${escapeHtml(key)}" data-index="${index}" data-aspect="${ratio}" style="--media-aspect:${ratio}" draggable="true" tabindex="0"
             title="${escapeHtml(item.name)}">
            <div class="card-thumb">
                <img data-src="${escapeHtml(api.thumbUrl(item))}" alt="${escapeHtml(item.name)}" draggable="false">
                ${badge}${catBadge}
            </div>
            <button class="card-check" title="Select">&#10003;</button>
            <div class="card-overlay">
                <div class="card-name">${escapeHtml(item.name)}</div>
                <div class="card-meta">${escapeHtml(item.size_text)} · ${escapeHtml(item.mtime_text)}</div>
            </div>
        </div>`;
    }).join("");
    layoutMasonry();

    for (const img of grid.querySelectorAll("img[data-src]")) {
        thumbObserver.observe(img);
    }
}

function renderEmptyState() {
    const empty = $("#empty-state");
    const showEmpty = !state.loading && !state.visible.length
        && (state.mode === "search" || !state.dirs.length);
    empty.hidden = !showEmpty;
    if (!showEmpty) return;

    if (state.mode === "search") {
        const scope = searchScopeText();
        empty.querySelector(".empty-title").textContent = "No matches";
        empty.querySelector(".empty-hint").textContent =
            `Nothing in ${scope || "the gallery"} matched “${state.searchQuery}”`
            + " in filenames, prompts, or workflows.";
    } else if (state.files.length && !state.visible.length) {
        empty.querySelector(".empty-title").textContent = "Nothing matches the current filter";
        empty.querySelector(".empty-hint").textContent = "Change the type filter in the top bar.";
    } else {
        empty.querySelector(".empty-title").textContent = "This folder is empty";
        empty.querySelector(".empty-hint").textContent = "Generated media will show up here automatically.";
    }
}

export function renderBreadcrumbs() {
    const nav = $("#breadcrumbs");
    if (state.mode === "search") {
        const scope = searchScopeText();
        nav.innerHTML = `<span class="crumb current">Search: “${escapeHtml(state.searchQuery)}”</span>`
            + (scope ? `<span class="crumb-word">in</span><button class="crumb" data-scope>${escapeHtml(scope)}</button>` : "");
        nav.querySelector("[data-scope]")?.addEventListener("click", () => {
            emit("navigate", { category: state.searchScope.category, path: state.searchScope.path });
        });
        return;
    }

    const parts = state.path ? state.path.split("/") : [];
    let html = `<button class="crumb${parts.length ? "" : " current"}" data-path="">${escapeHtml(displayName(state.category))}</button>`;
    let acc = [];
    for (const [index, part] of parts.entries()) {
        acc.push(part);
        const isLast = index === parts.length - 1;
        html += `<span class="crumb-sep">/</span>`;
        html += `<button class="crumb${isLast ? " current" : ""}" data-path="${escapeHtml(acc.join("/"))}">${escapeHtml(part)}</button>`;
    }
    nav.innerHTML = html;

    for (const crumb of nav.querySelectorAll(".crumb:not(.current)")) {
        crumb.addEventListener("click", () => {
            emit("navigate", { category: state.category, path: crumb.dataset.path });
        });
    }
}

function searchScopeText() {
    if (!state.searchScope) return "";
    const { category, path } = state.searchScope;
    return rootLabel(category) + (path ? "/" + path : "");
}

export function renderStatus(extra = "") {
    const status = $("#dir-status");
    let text;
    if (state.mode === "search") {
        text = state.loading
            ? `${state.visible.length} matches, searching...`
            : `${state.visible.length} matches`;
    } else {
        const parts = [];
        if (state.dirs.length) parts.push(`${state.dirs.length} folder${state.dirs.length === 1 ? "" : "s"}`);
        parts.push(`${state.visible.length} item${state.visible.length === 1 ? "" : "s"}`);
        text = parts.join(" · ");
    }
    status.innerHTML = `${extra ? escapeHtml(extra) + " · " : ""}${escapeHtml(text)}`
        + (state.mode === "browse" ? ' <span class="live-dot" title="Watching for new files"></span>' : "");
}

function displayName(category) {
    return rootLabel(category);
}

// Where a search hit lives, relative to the folder that was searched - blank
// for hits sitting directly in it, since that's where the user already is.
function resultLocation(item) {
    const parent = item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "";
    if (!state.searchScope) return parent || rootLabel(item.category);

    const scopePath = state.searchScope.path || "";
    if (!scopePath) return parent;
    if (parent === scopePath) return "";
    if (parent.startsWith(scopePath + "/")) return parent.slice(scopePath.length + 1);
    return parent;
}

// Re-render after a live change, highlighting additions.
export function mergeListing(listing) {
    const oldKeys = new Set(state.files.map(itemKey));
    state.dirs = listing.directories;
    state.files = listing.files.map((file) => ({ ...file, category: state.category }));
    state.signature = listing.signature;

    const newKeys = new Set(
        state.files.map(itemKey).filter((key) => !oldKeys.has(key)),
    );
    renderFolders();
    applyView(newKeys);
    return newKeys.size;
}

export function removeItemsByKey(keys) {
    state.files = state.files.filter((file) => !keys.has(itemKey(file)));
    applyView();
}

// --- lazy thumbnails ------------------------------------------------------

function onThumbsVisible(entries) {
    for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target;
        thumbObserver.unobserve(img);
        img.addEventListener("load", () => {
            img.classList.add("loaded");
            learnVideoAspect(img.closest(".card"), img.naturalWidth, img.naturalHeight);
        }, { once: true });
        img.addEventListener("error", () => img.classList.add("loaded"), { once: true });
        img.src = img.dataset.src;
        delete img.dataset.src;
    }
}

// --- interactions ---------------------------------------------------------

function onGridClick(event) {
    const card = event.target.closest(".card");
    if (!card) return;
    const key = card.dataset.key;

    if (event.target.closest(".card-check")) {
        if (event.shiftKey) rangeSelectTo(key);
        else toggleSelection(key);
        return;
    }
    if (event.ctrlKey || event.metaKey) {
        toggleSelection(key);
        return;
    }
    if (event.shiftKey) {
        rangeSelectTo(key);
        return;
    }
    if (hasSelection()) {
        toggleSelection(key);
        return;
    }
    emit("open-lightbox", { index: Number(card.dataset.index) });
}

function onDragStart(event) {
    const card = event.target.closest(".card");
    if (!card) return;
    const key = card.dataset.key;
    let items;
    if (state.selection.has(key) && state.selection.size > 1) {
        items = state.visible.filter((item) => state.selection.has(itemKey(item)));
    } else {
        items = state.visible.filter((item) => itemKey(item) === key);
    }
    startMediaDrag(event, items);
}

// Hover video previews (plays a muted inline clip and learns the duration).

function onCardMouseOver(event) {
    const thumb = event.target.closest(".card-thumb");
    if (!thumb || thumb.querySelector(".hover-preview")) return;
    const card = thumb.closest(".card");
    const item = state.visible[Number(card.dataset.index)];
    if (!item || item.kind !== "video") return;

    clearTimeout(hoverPreviewTimer);
    hoverPreviewTimer = setTimeout(() => {
        if (!thumb.matches(":hover")) return;
        const video = document.createElement("video");
        video.className = "hover-preview";
        video.muted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        video.src = api.fileUrl(item);
        video.addEventListener("loadedmetadata", () => {
            learnVideoAspect(card, video.videoWidth, video.videoHeight);
            cacheDuration(itemKey(item), video.duration);
            const badge = thumb.querySelector(".card-badge.video");
            if (badge) {
                badge.innerHTML = `<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>${formatDuration(video.duration)}`;
            }
        }, { once: true });
        thumb.appendChild(video);
    }, 220);
}

function onCardMouseOut(event) {
    const thumb = event.target.closest(".card-thumb");
    if (!thumb) return;
    if (thumb.contains(event.relatedTarget)) return;
    clearTimeout(hoverPreviewTimer);
    const video = thumb.querySelector(".hover-preview");
    if (video) {
        video.pause();
        video.removeAttribute("src");
        video.remove();
    }
}

function cacheDuration(key, seconds) {
    try {
        sessionStorage.setItem(`cgdur:${key}`, String(seconds));
    } catch { /* ignore */ }
}

function getCachedDuration(key) {
    const stored = sessionStorage.getItem(`cgdur:${key}`);
    return stored ? formatDuration(Number(stored)) : null;
}

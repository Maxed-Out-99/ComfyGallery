// App bootstrap: routing (hash = current folder), search orchestration,
// live folder polling and global keyboard shortcuts.

import { state, prefs, loadPrefs, on, emit } from "./state.js";
import * as api from "./api.js";
import { $, toast, toggleShortcuts, initOverlays } from "./ui.js";
import {
    initGrid, renderListing, showSkeletons, applyView,
    mergeListing, removeItemsByKey, renderStatus,
} from "./grid.js";
import {
    initToolbar, renderCategoryTabs, setSearchInputValue, setSearchScopeHint, applyTheme,
} from "./toolbar.js";
import { initSelection, clearSelection, selectAll, hasSelection, pruneSelection } from "./selection.js";
import { initLightbox, openLightbox, lightboxOpen } from "./lightbox.js";
import { initWorkspace } from "./workspace.js";
import { initHostBridge } from "./host.js";

const POLL_INTERVAL_MS = 3000;

let searchAbort = null;
let pollTimer = null;

// --- routing ---------------------------------------------------------------

function buildHash(category, path) {
    const segments = [category, ...(path ? path.split("/") : [])];
    return "#/" + segments.map(encodeURIComponent).join("/");
}

// Searches carry their scope in the URL so a reload (or a bookmark) still
// searches the same folder rather than silently widening.
function buildSearchHash(query, category, path) {
    const params = new URLSearchParams({ q: query });
    if (category) params.set("c", category);
    if (path) params.set("p", path);
    return "#/search?" + params.toString();
}

function parseHash() {
    const raw = location.hash.replace(/^#\/?/, "");
    if (!raw) return { mode: "browse", category: null, path: "" };

    if (raw.startsWith("search?")) {
        const params = new URLSearchParams(raw.slice("search?".length));
        return {
            mode: "search",
            query: params.get("q") || "",
            category: params.get("c") || null,
            path: params.get("p") || "",
        };
    }

    const segments = raw.split("/").map(decodeURIComponent);
    if (segments[0] === "search" && segments.length > 1) {
        // Older links carry no scope: fall back to the folder in view, or the
        // whole library when one is opened cold.
        return { mode: "search", query: segments.slice(1).join("/"), category: null, path: "" };
    }
    return { mode: "browse", category: segments[0], path: segments.slice(1).join("/") };
}

async function handleRoute() {
    const route = parseHash();
    if (route.mode === "search") {
        await runSearch(route.query, route.category, route.path);
    } else {
        const category = state.config.categories.includes(route.category)
            ? route.category
            : state.config.categories[0];
        if (!category) {
            renderStatus();
            return;
        }
        await browseTo(category, route.path || "");
    }
}

async function browseTo(category, path, { silent = false } = {}) {
    cancelSearch();
    state.mode = "browse";
    state.category = category;
    state.path = path.replace(/^\/+|\/+$/g, "");
    state.searchQuery = "";
    state.searchScope = null;
    setSearchInputValue("");
    renderCategoryTabs();
    setSearchScopeHint();
    document.title = `ComfyGallery - ${category}${state.path ? "/" + state.path : ""}`;

    if (!silent) {
        state.loading = true;
        showSkeletons();
    }
    try {
        const listing = await api.browse(state.category, state.path);
        state.dirs = listing.directories;
        state.files = listing.files.map((file) => ({ ...file, category }));
        state.signature = listing.signature;
    } catch (err) {
        state.dirs = [];
        state.files = [];
        toast(`Could not open ${category}/${state.path}: ${err.message || err}`, "error");
    }
    state.loading = false;
    clearSelection();
    renderListing();
}

// --- search ------------------------------------------------------------------

function cancelSearch() {
    if (searchAbort) {
        searchAbort.abort();
        searchAbort = null;
    }
}

async function runSearch(query, category = null, path = "") {
    cancelSearch();
    // A scoped search keeps the current folder as the place to return to when
    // the search is cleared; reloading a search link restores it instead.
    if (category && state.config.categories.includes(category)) {
        state.category = category;
        state.path = path;
    }
    const scopeCategory = state.config.categories.includes(state.category) ? state.category : null;

    state.mode = "search";
    state.searchQuery = query;
    state.searchScope = scopeCategory ? { category: scopeCategory, path: state.path } : null;
    state.dirs = [];
    state.files = [];
    state.loading = true;
    setSearchInputValue(query);
    renderCategoryTabs();
    clearSelection();
    document.title = `ComfyGallery - search "${query}"`;
    renderListing();

    searchAbort = new AbortController();
    try {
        await api.searchStream(query, {
            category: scopeCategory,
            path: scopeCategory ? state.path : "",
            signal: searchAbort.signal,
            onBatch: (files) => {
                if (state.mode !== "search") return;
                state.files.push(...files);
                applyView();
            },
            onDone: () => {
                state.loading = false;
                renderStatus();
                applyView();
            },
        });
    } catch (err) {
        if (err.name !== "AbortError") {
            state.loading = false;
            toast(`Search failed: ${err.message || err}`, "error");
            renderStatus();
        }
    }
}

// --- live updates ---------------------------------------------------------------

function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
        if (state.mode !== "browse" || state.loading || document.hidden || !state.category) return;
        try {
            const { signature } = await api.changes(state.category, state.path);
            if (!signature || signature === state.signature) return;
            const listing = await api.browse(state.category, state.path);
            const newCount = mergeListing(listing);
            pruneSelection();
            if (newCount > 0 && window.scrollY > 300) {
                showNewPill(newCount);
            }
        } catch { /* server briefly unreachable: retry next tick */ }
    }, POLL_INTERVAL_MS);
}

function showNewPill(count) {
    const pill = $("#new-pill");
    pill.textContent = `${count} new item${count === 1 ? "" : "s"} ↑`;
    pill.hidden = false;
}

// --- global events -----------------------------------------------------------------

function initGlobalEvents() {
    on("navigate", ({ category, path, force }) => {
        const target = buildHash(category, path || "");
        if (location.hash === target) {
            if (force || state.mode === "search") handleRoute();
        } else {
            location.hash = target;
        }
    });

    on("navigate-search", ({ query, category, path }) => {
        const target = buildSearchHash(query, category, path);
        if (location.hash === target) handleRoute();
        else location.hash = target;
    });

    on("open-lightbox", ({ index }) => openLightbox(index));

    on("items-deleted", ({ keys }) => {
        removeItemsByKey(keys);
        pruneSelection();
    });

    window.addEventListener("hashchange", handleRoute);

    const pill = $("#new-pill");
    pill.addEventListener("click", () => {
        window.scrollTo({ top: 0, behavior: "smooth" });
        pill.hidden = true;
    });
    window.addEventListener("scroll", () => {
        if (window.scrollY < 120) pill.hidden = true;
    }, { passive: true });

    document.addEventListener("keydown", (event) => {
        if (lightboxOpen()) return; // the lightbox has its own handler

        const inField = event.target.matches("input, textarea, select");
        if (inField) {
            return; // fields keep their native behavior (incl. Escape via toolbar)
        }

        if (event.key === "/") {
            event.preventDefault();
            $("#search-input").focus();
        } else if (event.key === "?") {
            toggleShortcuts();
        } else if (event.key === "Escape") {
            if (!$("#shortcuts-overlay").hidden) toggleShortcuts(false);
            else if (hasSelection()) clearSelection();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
            if (state.visible.length) {
                event.preventDefault();
                selectAll();
            }
        } else if (event.key === "Delete") {
            if (hasSelection()) $("#selbar-delete").click();
        } else if (event.key.toLowerCase() === "m") {
            emit("workspace-toggle", { mode: "multi" });
        } else if (event.key.toLowerCase() === "c" && !event.ctrlKey && !event.metaKey) {
            emit("workspace-toggle", { mode: "compare" });
        }
    });
}

// --- boot ---------------------------------------------------------------------------

async function boot() {
    initHostBridge();
    loadPrefs();
    applyTheme();

    initOverlays();
    initToolbar();
    initGrid();
    initSelection();
    initLightbox();
    initWorkspace();
    initGlobalEvents();

    try {
        state.config = await api.getConfig();
    } catch (err) {
        toast(`Could not reach the gallery server: ${err.message || err}`, "error", 10000);
        return;
    }

    if (!state.config.categories.length) {
        renderCategoryTabs();
        renderStatus();
        $("#empty-state").hidden = false;
        $("#empty-state .empty-title").textContent = "No media folders yet";
        $("#empty-state .empty-hint").textContent =
            "Use the folder button in the top left to add one.";
        return;
    }

    await handleRoute();
    startPolling();
}

boot();

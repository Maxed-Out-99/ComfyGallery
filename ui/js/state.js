// Central app state, preferences (localStorage) and a tiny event bus.

export const state = {
    config: { categories: [], roots: [], version: "", ffmpeg: false },
    category: null,
    path: "",
    mode: "browse",          // 'browse' | 'search'
    searchQuery: "",
    searchScope: null,       // { category, path } the search was run in
    dirs: [],
    files: [],               // items in the current listing (each has .category)
    visible: [],             // files after sort/filter, in the order the user sees
    signature: "",
    loading: false,
    selection: new Set(),    // item keys
    dragPayload: null,       // items being dragged from the grid
};

const PREFS_KEY = "comfygallery.prefs";

export const prefs = {
    theme: "dark",
    sort: "mtime-desc",
    filter: "all",
    layout: "masonry",       // 'grid' | 'masonry'
    layoutVersion: 1,
    thumbSize: 200,
    videoLoop: true,
    videoMuted: false,
    infoOpen: false,
    wsWidth: 0,              // px; 0 = default
    wsLayout: 4,
    wsMode: "grid",          // Multi-View: 'grid' | 'freeform'
    wsFreeformSize: 220,
    wsFreeformFit: true,
    slideshowSeconds: 4,
    pinnedFolders: [],
};

export function loadPrefs() {
    try {
        const stored = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
        for (const key of Object.keys(prefs)) {
            if (key in stored) prefs[key] = stored[key];
        }
        // Adopt the new default once; subsequent explicit layout choices stick.
        if (stored.layoutVersion !== 1) {
            prefs.layout = "masonry";
            prefs.layoutVersion = 1;
            savePrefs();
        }
    } catch { /* corrupted prefs: keep defaults */ }
}

export function savePrefs() {
    try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch { /* storage full/blocked: non-fatal */ }
}

export function setPref(key, value) {
    prefs[key] = value;
    savePrefs();
}

// --- events -----------------------------------------------------------

const listeners = new Map();

export function on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
}

export function emit(event, detail) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of set) {
        try {
            fn(detail);
        } catch (err) {
            console.error(`listener for '${event}' failed:`, err);
        }
    }
}

// --- helpers ----------------------------------------------------------

export function itemKey(item) {
    return `${item.category}::${item.path}`;
}

// The name a media root is shown under (falls back to its key).
export function rootLabel(category) {
    if (!category) return "";
    const root = state.config.roots?.find((entry) => entry.name === category);
    return root ? root.label : category;
}

export function findVisibleIndex(key) {
    return state.visible.findIndex((item) => itemKey(item) === key);
}

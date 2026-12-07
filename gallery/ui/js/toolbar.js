// Top bar wiring: category tabs, search box, sort/filter/layout/size,
// theme toggle and the overflow menu.

import { state, prefs, setPref, emit, rootLabel } from "./state.js";
import * as api from "./api.js";
import { $, toast, confirmDialog, promptDialog, toggleShortcuts, escapeHtml } from "./ui.js";
import { applyView, applyLayoutPref, applyThumbSizePref, renderBreadcrumbs } from "./grid.js";

export function initToolbar() {
    const topbar = $("#topbar");
    new ResizeObserver(() => {
        document.documentElement.style.setProperty("--topbar-height", `${topbar.offsetHeight}px`);
    }).observe(topbar);
    initRootSwitcher();
    initFolderDialog();

    // Sort / filter re-render the current listing.
    const sortSelect = $("#sort-select");
    const filterSelect = $("#filter-select");
    sortSelect.value = prefs.sort;
    filterSelect.value = prefs.filter;
    sortSelect.addEventListener("change", () => { setPref("sort", sortSelect.value); applyView(); });
    filterSelect.addEventListener("change", () => { setPref("filter", filterSelect.value); applyView(); });

    // Grid/masonry layout toggle.
    const viewToggle = $("#view-toggle");
    const syncViewToggle = () => {
        const masonry = prefs.layout === "masonry";
        viewToggle.classList.toggle("active", masonry);
        viewToggle.title = masonry ? "Switch to grid layout" : "Switch to masonry layout";
    };
    syncViewToggle();
    viewToggle.addEventListener("click", () => {
        setPref("layout", prefs.layout === "masonry" ? "grid" : "masonry");
        applyLayoutPref();
        syncViewToggle();
    });

    // Thumbnail size slider.
    const sizeSlider = $("#thumb-size");
    sizeSlider.value = prefs.thumbSize;
    sizeSlider.addEventListener("input", () => {
        setPref("thumbSize", Number(sizeSlider.value));
        applyThumbSizePref();
    });

    // Theme.
    applyTheme();
    $("#btn-theme").addEventListener("click", () => {
        setPref("theme", prefs.theme === "dark" ? "light" : "dark");
        applyTheme();
    });

    // Workspace toggles.
    $("#btn-multiview").addEventListener("click", () => emit("workspace-toggle", { mode: "multi" }));
    $("#btn-compare").addEventListener("click", () => emit("workspace-toggle", { mode: "compare" }));

    // Search.
    const searchInput = $("#search-input");
    const searchClear = $("#search-clear");
    searchInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            const query = searchInput.value.trim();
            // Search covers the folder being viewed (and everything under it).
            const scope = state.mode === "search" && state.searchScope
                ? state.searchScope
                : { category: state.category, path: state.path };
            if (query) emit("navigate-search", { query, ...scope });
        } else if (event.key === "Escape") {
            searchInput.blur();
        }
    });
    searchInput.addEventListener("input", () => {
        searchClear.hidden = !searchInput.value;
        if (!searchInput.value.trim() && state.mode === "search") {
            emit("navigate", { category: state.category, path: state.path });
        }
    });
    searchClear.addEventListener("click", () => {
        searchInput.value = "";
        searchClear.hidden = true;
        if (state.mode === "search") {
            emit("navigate", { category: state.category, path: state.path });
        }
    });

    // Overflow menu.
    const menuButton = $("#btn-menu");
    const dropdown = $("#menu-dropdown");
    menuButton.addEventListener("click", (event) => {
        event.stopPropagation();
        dropdown.hidden = !dropdown.hidden;
    });
    document.addEventListener("click", (event) => {
        if (!dropdown.hidden && !event.target.closest(".menu-anchor")) dropdown.hidden = true;
    });
    $("#menu-shortcuts").addEventListener("click", () => { dropdown.hidden = true; toggleShortcuts(true); });
    $("#menu-refresh").addEventListener("click", () => {
        dropdown.hidden = true;
        emit("navigate", { category: state.category, path: state.path, force: true });
    });
    $("#menu-update").addEventListener("click", updateGallery);
    $("#menu-restart").addEventListener("click", async () => {
        dropdown.hidden = true;
        const ok = await confirmDialog({
            title: "Restart gallery server?",
            message: "The page will reload once the server is back.",
            okText: "Restart",
        });
        if (!ok) return;
        try {
            await api.restart();
            toast("Restarting…", "info", 8000);
            waitForServer();
        } catch (err) {
            toast(String(err.message || err), "error");
        }
    });
}

async function updateGallery() {
    const button = $("#menu-update");
    if (button.disabled) return;
    $("#menu-dropdown").hidden = true;
    button.disabled = true;
    button.textContent = "Updating…";
    toast("Checking for updates…", "info", 5000);
    let installed = false;
    try {
        const result = await api.updateGallery();
        installed = result.status === "updated";
        toast(result.message, "success", installed ? 15000 : 5000);
        if (installed) {
            button.textContent = "Updated — restart to finish";
            button.title = result.message;
        }
    } catch (error) {
        toast(error.message || "Could not update Gallery. Please try again.", "error", 12000);
    } finally {
        if (!installed) {
            button.disabled = false;
            button.textContent = "Update";
        }
    }
}

export function applyTheme() {
    document.documentElement.dataset.theme = prefs.theme;
}

// --- folder switcher --------------------------------------------------

function initRootSwitcher() {
    const button = $("#root-button");
    const dropdown = $("#root-dropdown");

    button.addEventListener("click", (event) => {
        event.stopPropagation();
        setRootDropdownOpen(dropdown.hidden);
    });

    document.addEventListener("click", (event) => {
        if (!dropdown.hidden && !event.target.closest("#root-switcher")) {
            setRootDropdownOpen(false);
        }
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !dropdown.hidden) setRootDropdownOpen(false);
    });

    dropdown.addEventListener("click", async (event) => {
        const edit = event.target.closest("[data-edit-label]");
        if (edit) {
            setRootDropdownOpen(false);
            button.focus();
            await editFolderLabel(edit.dataset.editLabel);
            return;
        }
        const remove = event.target.closest("[data-remove]");
        if (remove) {
            event.stopPropagation();
            setRootDropdownOpen(false);
            await removeFolder(remove.dataset.remove);
            return;
        }
        const addButton = event.target.closest("#root-add-folder");
        if (addButton) {
            setRootDropdownOpen(false);
            openFolderDialog();
            return;
        }
        const row = event.target.closest("[data-category]");
        if (row) {
            setRootDropdownOpen(false);
            emit("navigate", { category: row.dataset.category, path: "" });
        }
    });
}

function setRootDropdownOpen(open) {
    $("#root-dropdown").hidden = !open;
    $("#root-button").setAttribute("aria-expanded", String(open));
    $("#root-button").classList.toggle("open", open);
}

// Kept under its original name: the top-left folder control replaced the
// old per-root tab strip, and everything that changed roots called this.
export function renderCategoryTabs() {
    const roots = state.config.roots || [];
    $("#root-button-label").textContent = rootLabel(state.category) || "Folders";

    const rows = roots.map((root) => `
        <div class="root-item${root.name === state.category ? " active" : ""}">
            <button class="root-item-select" type="button"
                    data-category="${escapeHtml(root.name)}" title="${escapeHtml(root.path)}">
                <span class="root-item-name">${escapeHtml(root.label)}</span>
            </button>
            <button class="root-item-action" type="button" data-edit-label="${escapeHtml(root.name)}"
                    aria-label="Edit display name for ${escapeHtml(root.label)}" title="Edit display name">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m16 4 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z"/>
                </svg>
            </button>
            ${root.custom ? `<button class="root-item-action root-item-remove" type="button"
                    data-remove="${escapeHtml(root.name)}"
                    aria-label="Remove ${escapeHtml(root.label)} from the gallery"
                    title="Remove from the gallery (keeps the files)">&#10005;</button>` : ""}
        </div>
    `).join("");

    $("#root-dropdown").innerHTML = `
        ${rows || '<div class="menu-empty">No folders yet</div>'}
        <div class="menu-sep"></div>
        <button class="menu-item" id="root-add-folder">
            <span>Add folder&hellip;</span>
            <svg viewBox="0 0 24 24" class="menu-icon" aria-hidden="true"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8zm3 6v2h2v2h-2v2h-2v-2H9v-2h2v-2z" fill="currentColor"/></svg>
        </button>`;
}

// --- manage folders ---------------------------------------------------

function initFolderDialog() {
    $("#folder-browse").addEventListener("click", browseForFolder);
    $("#folder-cancel").addEventListener("click", () => $("#folder-dialog").close());
    $("#folder-add").addEventListener("click", submitFolderDialog);
    $("#folder-dialog").addEventListener("close", () => setFolderError(""));

    for (const id of ["#folder-path", "#folder-label"]) {
        $(id).addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                submitFolderDialog();
            }
        });
    }

    // Typing a path by hand should still fill in a sensible display name.
    $("#folder-path").addEventListener("change", () => {
        const nameField = $("#folder-label");
        if (!nameField.value.trim()) nameField.value = leafName($("#folder-path").value);
    });
}

function leafName(path) {
    return String(path || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
}

function setFolderError(message) {
    const node = $("#folder-error");
    node.textContent = message || "";
    node.hidden = !message;
}

// Opens the picker first, so the common path is: click "Add folder…",
// choose in Explorer, confirm the name. The dialog is also the fallback
// when the picker can't run - the path can just be pasted in.
async function openFolderDialog() {
    const dialog = $("#folder-dialog");
    $("#folder-path").value = "";
    $("#folder-label").value = "";
    setFolderError("");

    const picked = await runPicker();
    if (picked === "cancelled") return;

    dialog.showModal();
    if (picked?.path) {
        $("#folder-path").value = picked.path;
        $("#folder-label").value = picked.suggested_label || leafName(picked.path);
        $("#folder-label").focus();
        $("#folder-label").select();
    } else {
        $("#folder-path").focus();
    }
}

async function browseForFolder() {
    const picked = await runPicker();
    if (!picked || picked === "cancelled") return;
    $("#folder-path").value = picked.path;
    if (!$("#folder-label").value.trim()) {
        $("#folder-label").value = picked.suggested_label || leafName(picked.path);
    }
}

// Returns { path, suggested_label }, "cancelled", or null when the picker
// itself failed (the caller then falls back to typing a path).
async function runPicker() {
    const button = $("#folder-browse");
    button.disabled = true;
    try {
        const result = await api.pickFolder(state.category);
        if (result.cancelled) return "cancelled";
        return result;
    } catch (err) {
        setFolderError(`Could not open the folder picker: ${err.message || err}`);
        return null;
    } finally {
        button.disabled = false;
    }
}

async function submitFolderDialog() {
    const path = $("#folder-path").value.trim();
    const label = $("#folder-label").value.trim();
    if (!path) {
        setFolderError("Choose a folder first.");
        return;
    }

    const addButton = $("#folder-add");
    addButton.disabled = true;
    try {
        const result = await api.addFolder(path, label);
        state.config = result.config;
        $("#folder-dialog").close();
        toast(`Added “${rootLabel(result.added)}”`, "success");
        emit("navigate", { category: result.added, path: "" });
    } catch (err) {
        setFolderError(String(err.message || err));
    } finally {
        addButton.disabled = false;
    }
}

async function editFolderLabel(name) {
    const currentLabel = rootLabel(name);
    const label = await promptDialog({
        title: "Edit folder display name",
        label: "Show as",
        value: currentLabel,
    });
    if (label === null || label === currentLabel) return;
    if (!label) {
        toast("Enter a display name.", "error");
        return;
    }

    try {
        const result = await api.renameFolderLabel(name, label);
        state.config = result.config;
        renderCategoryTabs();
        setSearchScopeHint();
        renderBreadcrumbs();
        toast(`Folder now shown as “${rootLabel(name)}”`, "success");
    } catch (err) {
        toast(String(err.message || err), "error");
    }
}

async function removeFolder(name) {
    const ok = await confirmDialog({
        title: `Remove “${rootLabel(name)}”?`,
        message: "This only takes it out of the gallery's folder list. Nothing on disk is deleted.",
        okText: "Remove",
    });
    if (!ok) return;

    try {
        const result = await api.removeFolder(name);
        const wasCurrent = state.category === name;
        state.config = result.config;
        toast("Folder removed from the gallery", "success");
        renderCategoryTabs();
        if (wasCurrent) {
            emit("navigate", { category: state.config.categories[0] || "", path: "" });
        }
    } catch (err) {
        toast(String(err.message || err), "error");
    }
}

export function setSearchScopeHint() {
    const label = rootLabel(state.category);
    $("#search-input").placeholder = label
        ? `Search in ${label}${state.path ? "/" + state.path : ""}…`
        : "Search filename, prompt, workflow…";
}

export function setSearchInputValue(value) {
    const input = $("#search-input");
    input.value = value;
    $("#search-clear").hidden = !value;
}

function waitForServer(attempt = 0) {
    if (attempt > 40) {
        toast("The server did not come back, reload manually.", "error", 8000);
        return;
    }
    setTimeout(async () => {
        try {
            const response = await fetch("/api/config", { cache: "no-store" });
            if (response.ok) {
                location.reload();
                return;
            }
        } catch { /* still down */ }
        waitForServer(attempt + 1);
    }, 800);
}

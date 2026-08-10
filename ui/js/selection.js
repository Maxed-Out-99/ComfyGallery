// Multi-select state and the bulk action bar.

import { state, emit, itemKey } from "./state.js";
import * as api from "./api.js";
import { $, toast, confirmDialog } from "./ui.js";

let anchorKey = null;

export function initSelection() {
    $("#selbar-clear").addEventListener("click", clearSelection);
    $("#selbar-delete").addEventListener("click", deleteSelected);
    $("#selbar-download").addEventListener("click", downloadSelected);
    $("#selbar-multiview").addEventListener("click", () => {
        emit("add-to-workspace", { items: getSelectedItems() });
        clearSelection();
    });
}

export function hasSelection() {
    return state.selection.size > 0;
}

export function getSelectedItems() {
    return state.visible.filter((item) => state.selection.has(itemKey(item)));
}

export function toggleSelection(key) {
    if (state.selection.has(key)) {
        state.selection.delete(key);
    } else {
        state.selection.add(key);
        anchorKey = key;
    }
    syncUi();
}

export function rangeSelectTo(key) {
    const keys = state.visible.map(itemKey);
    const from = anchorKey ? keys.indexOf(anchorKey) : -1;
    const to = keys.indexOf(key);
    if (from === -1 || to === -1) {
        toggleSelection(key);
        return;
    }
    const [start, end] = from < to ? [from, to] : [to, from];
    for (let index = start; index <= end; index++) {
        state.selection.add(keys[index]);
    }
    syncUi();
}

export function selectAll() {
    for (const item of state.visible) state.selection.add(itemKey(item));
    syncUi();
}

export function clearSelection() {
    if (!state.selection.size) return;
    state.selection.clear();
    anchorKey = null;
    syncUi();
}

// Drop keys that no longer exist (after deletions or navigation).
export function pruneSelection() {
    const valid = new Set(state.visible.map(itemKey));
    for (const key of [...state.selection]) {
        if (!valid.has(key)) state.selection.delete(key);
    }
    syncUi();
}

function syncUi() {
    const count = state.selection.size;
    document.body.classList.toggle("has-selection", count > 0);
    $("#selection-bar").hidden = count === 0;
    $("#selbar-count").textContent = `${count} selected`;

    for (const card of document.querySelectorAll("#grid .card")) {
        card.classList.toggle("selected", state.selection.has(card.dataset.key));
    }
    emit("selection-changed", { count });
}

// --- bulk actions -------------------------------------------------------

async function deleteSelected() {
    const items = getSelectedItems();
    if (!items.length) return;

    const ok = await confirmDialog({
        title: `Delete ${items.length} item${items.length === 1 ? "" : "s"}?`,
        message: items.length === 1
            ? `“${items[0].name}” will be permanently deleted from disk.`
            : `${items.length} files will be permanently deleted from disk. This cannot be undone.`,
    });
    if (!ok) return;

    try {
        const { results } = await api.deleteItems(items);
        const deleted = results.filter((result) => result.deleted);
        const failed = results.length - deleted.length;
        if (deleted.length) {
            toast(`Deleted ${deleted.length} item${deleted.length === 1 ? "" : "s"}`, "success");
        }
        if (failed) toast(`${failed} item${failed === 1 ? "" : "s"} could not be deleted`, "error");

        const keys = new Set(deleted.map((result) => `${result.category}::${result.path}`));
        clearSelection();
        emit("items-deleted", { keys });
    } catch (err) {
        toast(String(err.message || err), "error");
    }
}

function downloadSelected() {
    const items = getSelectedItems();
    items.forEach((item, index) => {
        setTimeout(() => {
            const anchor = document.createElement("a");
            anchor.href = api.fileUrl(item, { download: true });
            anchor.download = item.name;
            anchor.click();
        }, index * 350);
    });
    toast(`Downloading ${items.length} item${items.length === 1 ? "" : "s"}…`, "info");
}

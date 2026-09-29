// Small shared UI helpers: DOM shortcuts, toasts, dialogs, formatters.

export const $ = (selector) => document.querySelector(selector);
export const $$ = (selector) => [...document.querySelectorAll(selector)];

export function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

export function formatDuration(seconds) {
    if (!Number.isFinite(seconds)) return "0:00";
    const total = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(total / 60);
    const secs = String(total % 60).padStart(2, "0");
    return `${mins}:${secs}`;
}

export function debounce(fn, wait) {
    let timer = null;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), wait);
    };
}

// --- toasts -----------------------------------------------------------

export function toast(message, type = "info", duration = 3500) {
    const container = $("#toasts");
    const node = document.createElement("div");
    node.className = `toast ${type}`;
    node.textContent = message;
    container.appendChild(node);
    setTimeout(() => {
        node.classList.add("leaving");
        setTimeout(() => node.remove(), 300);
    }, duration);
}

// --- confirm dialog ---------------------------------------------------

export function confirmDialog({ title = "Are you sure?", message = "", okText = "Delete" } = {}) {
    const dialog = $("#confirm-dialog");
    $("#confirm-title").textContent = title;
    $("#confirm-message").textContent = message;
    $("#confirm-ok").textContent = okText;

    return new Promise((resolve) => {
        const done = (result) => {
            dialog.close();
            okButton.removeEventListener("click", onOk);
            cancelButton.removeEventListener("click", onCancel);
            dialog.removeEventListener("cancel", onDialogCancel);
            resolve(result);
        };
        const onOk = () => done(true);
        const onCancel = () => done(false);
        const onDialogCancel = (event) => { event.preventDefault(); done(false); };

        const okButton = $("#confirm-ok");
        const cancelButton = $("#confirm-cancel");
        okButton.addEventListener("click", onOk);
        cancelButton.addEventListener("click", onCancel);
        dialog.addEventListener("cancel", onDialogCancel);
        dialog.showModal();
        cancelButton.focus();
    });
}

export function promptDialog({ title, label, value = "", okText = "Save" }) {
    const dialog = $("#prompt-dialog");
    const input = $("#prompt-input");
    $("#prompt-title").textContent = title;
    $("#prompt-label").textContent = label;
    $("#prompt-ok").textContent = okText;
    input.value = value;
    return new Promise((resolve) => {
        const okButton = $("#prompt-ok");
        const cancelButton = $("#prompt-cancel");
        const done = (result) => {
            dialog.close();
            okButton.removeEventListener("click", onOk);
            cancelButton.removeEventListener("click", onCancel);
            dialog.removeEventListener("cancel", onDialogCancel);
            input.removeEventListener("keydown", onKeyDown);
            resolve(result);
        };
        const onOk = () => done(input.value.trim());
        const onCancel = () => done(null);
        const onDialogCancel = (event) => { event.preventDefault(); done(null); };
        const onKeyDown = (event) => {
            if (event.key === "Enter") { event.preventDefault(); onOk(); }
        };
        okButton.addEventListener("click", onOk);
        cancelButton.addEventListener("click", onCancel);
        dialog.addEventListener("cancel", onDialogCancel);
        input.addEventListener("keydown", onKeyDown);
        dialog.showModal();
        input.focus();
        input.select();
    });
}

// --- shortcuts overlay --------------------------------------------------

export function toggleShortcuts(force) {
    const overlay = $("#shortcuts-overlay");
    const show = force !== undefined ? force : overlay.hidden;
    overlay.hidden = !show;
}

export function initOverlays() {
    $("#shortcuts-close").addEventListener("click", () => toggleShortcuts(false));
    $("#shortcuts-overlay").addEventListener("click", (event) => {
        if (event.target === event.currentTarget) toggleShortcuts(false);
    });
}

// --- clipboard ----------------------------------------------------------

export async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        toast("Copied to clipboard", "success", 1600);
    } catch {
        toast("Could not access the clipboard", "error");
    }
}

export function downloadBlob(data, filename, type = "application/json") {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

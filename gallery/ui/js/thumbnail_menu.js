import { state, emit, itemKey } from "./state.js";
import * as api from "./api.js";
import { requestHost } from "./host.js";
import { toast, confirmDialog } from "./ui.js";

async function prepareClipboardImage(item) {
    const response = await fetch(item.kind === "video" ? api.thumbUrl(item) : api.fileUrl(item));
    if (!response.ok) throw new Error(`Could not read image (HTTP ${response.status}).`);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("Could not prepare image for the clipboard.");
    return png;
}

async function copyImage(item) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("Image copying is unavailable in this browser.");
    }
    // Request the write during the click. The browser can wait for the PNG
    // even if the user switches apps while Gallery is preparing it.
    const png = prepareClipboardImage(item);
    await Promise.all([png, navigator.clipboard.write([new ClipboardItem({ "image/png": png })])]);
    toast("Image copied", "success");
}

async function copyPath(item) {
    if (!navigator.clipboard?.writeText) {
        throw new Error("Path copying is unavailable in this browser.");
    }
    const { path } = await api.filePath(item);
    await navigator.clipboard.writeText(`"${path}"`);
    toast("Path copied", "success");
}

export async function deleteMediaItem(item) {
    const ok = await confirmDialog({
        title: "Delete this file?",
        message: `“${item.name}” will be permanently deleted from disk.`,
    });
    if (!ok) return;
    const { results } = await api.deleteItems([item]);
    if (!results[0]?.deleted) {
        throw new Error(results[0]?.error || "Could not delete the file");
    }
    toast("Deleted", "success");
    emit("items-deleted", { keys: new Set([itemKey(item)]) });
}

export function initContextMenu(container, resolveTarget, actionsFor) {
    let menu = null;
    let returnFocus = null;
    function close(restoreFocus = false) {
        menu?.remove();
        menu = null;
        if (restoreFocus && returnFocus?.isConnected) returnFocus.focus();
    }
    container.addEventListener("contextmenu", (event) => {
        const target = resolveTarget(event);
        if (!target || event.shiftKey) return; // Shift+right-click keeps the native menu.
        const { element } = target;
        event.preventDefault();
        event.stopPropagation();
        close();
        returnFocus = element;
        menu = document.createElement("div");
        menu.className = "thumbnail-context-menu";
        menu.setAttribute("role", "menu");
        const actions = actionsFor(target);
        for (const [label, action] of actions) {
            const button = document.createElement("button");
            button.type = "button";
            button.setAttribute("role", "menuitem");
            button.textContent = label;
            button.addEventListener("click", async (click) => {
                click.stopPropagation();
                close();
                try {
                    await action();
                } catch (error) {
                    toast(error.message || String(error), "error", 6000);
                }
            });
            menu.appendChild(button);
        }
        document.body.appendChild(menu);
        const rect = element.getBoundingClientRect();
        const x = event.clientX || rect.left;
        const y = event.clientY || rect.top;
        menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4))}px`;
        menu.firstElementChild.focus();
    });
    document.addEventListener("pointerdown", (event) => {
        if (menu && !menu.contains(event.target)) close();
    }, true);
    document.addEventListener("keydown", (event) => {
        if (!menu) return;
        if (event.key === "Escape" || event.key === "Tab") {
            if (event.key === "Escape") event.preventDefault();
            event.stopImmediatePropagation();
            close(true);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopImmediatePropagation();
            const buttons = [...menu.children];
            const current = buttons.indexOf(document.activeElement);
            buttons[(current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
        }
    }, true);
    window.addEventListener("scroll", () => close(), true);
    window.addEventListener("resize", () => close());
    window.addEventListener("blur", () => close());
    return close;
}

export function initMediaMenu(container, resolveTarget) {
    return initContextMenu(container, resolveTarget, ({ item }) => [
        [item.kind === "video" ? "Copy Preview Image" : "Copy Image", () => copyImage(item)],
        ["Copy As Path", () => copyPath(item)],
        ["Open Workflow", () => requestHost("open-workflow", {
            item: { name: item.name, url: new URL(api.fileUrl(item), location.href).href },
        }).then(() => toast("Workflow opened in ComfyUI", "success"))],
        ["Delete", () => deleteMediaItem(item)],
    ]);
}

export function initThumbnailMenu(grid) {
    return initMediaMenu(grid, (event) => {
        const card = event.target.closest(".card");
        const item = card && state.visible[Number(card.dataset.index)];
        return item ? { item, element: card } : null;
    });
}

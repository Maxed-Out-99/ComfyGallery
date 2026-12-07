// Thin wrappers around the backend /api/* endpoints.

function qs(params) {
    return new URLSearchParams(params).toString();
}

async function getJson(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`);
    return response.json();
}

export function getConfig() {
    return getJson("/api/config");
}

export function browse(category, path) {
    return getJson(`/api/browse?${qs({ category, path })}`);
}

export function changes(category, path) {
    return getJson(`/api/changes?${qs({ category, path })}`);
}

export function thumbUrl(item) {
    return `/api/thumb?${qs({ category: item.category, path: item.path })}`;
}

export function fileUrl(item, { download = false } = {}) {
    const params = { category: item.category, path: item.path };
    if (download) params.download = "1";
    return `/api/file?${qs(params)}`;
}

export function filePath(item) {
    return getJson(`/api/path?${qs({ category: item.category, path: item.path })}`);
}

export function getMetadata(item) {
    return getJson(`/api/metadata?${qs({ category: item.category, path: item.path })}`);
}

export function getWorkflow(item) {
    return getJson(`/api/workflow?${qs({ category: item.category, path: item.path })}`);
}

export async function deleteItems(items) {
    const response = await fetch("/api/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            items: items.map((item) => ({ category: item.category, path: item.path })),
        }),
    });
    if (!response.ok) throw new Error(`Delete failed (HTTP ${response.status})`);
    return response.json();
}

export async function restart() {
    const response = await fetch("/api/restart", { method: "POST" });
    if (!response.ok) throw new Error(`Restart failed (HTTP ${response.status})`);
    return response.json();
}

export async function updateGallery() {
    const response = await fetch("/api/update", {
        method: "POST", headers: { "X-ComfyGallery-Update": "1" },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `Update failed (HTTP ${response.status})`);
    if (!["updated", "current"].includes(payload.status)) throw new Error("Unexpected update response. Please try again.");
    return payload;
}

// --- media folders ---------------------------------------------------

async function postJson(url, body) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
    });
    let payload = {};
    try {
        payload = await response.json();
    } catch { /* non-JSON error page */ }
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    return payload;
}

// Opens the OS folder picker on the machine running the gallery.
// Resolves to { path, suggested_label } or { cancelled: true }.
export function pickFolder(category) {
    const query = category ? `?${qs({ category })}` : "";
    return postJson(`/api/folders/pick${query}`);
}

export function addFolder(path, label) {
    return postJson("/api/folders/add", { path, label });
}

export function renameFolderLabel(name, label) {
    return postJson("/api/folders/rename", { name, label });
}

export function removeFolder(name) {
    return postJson("/api/folders/remove", { name });
}

export function renameDirectory(category, path, name) {
    return postJson("/api/directories/rename", { category, path, name });
}

export function deleteDirectory(category, path) {
    return postJson("/api/directories/delete", { category, path });
}

// Streams NDJSON search results; calls onBatch(files, count) per chunk and
// onDone(totalCount) at the end. Returns nothing; abort via the signal.
export async function searchStream(query, { category, path = "", onBatch, onDone, signal }) {
    const params = category ? { query, category, path } : { query };
    const response = await fetch(`/api/search/stream?${qs(params)}`, { signal });
    if (!response.ok || !response.body) throw new Error(`Search failed (HTTP ${response.status})`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
            if (!line.trim()) continue;
            const payload = JSON.parse(line);
            if (payload.files?.length) onBatch(payload.files, payload.count);
            if (payload.done) onDone(payload.count);
        }
    }
}

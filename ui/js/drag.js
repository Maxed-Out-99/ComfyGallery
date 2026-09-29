import { state } from "./state.js";
import * as api from "./api.js";
import { notifyHost, startHostedDrag } from "./host.js";

// Shared by thumbnails and the viewer so ComfyUI receives original filenames
// and file URLs, including the embedded workflow in the original file.
export function startMediaDrag(event, items) {
    state.dragPayload = { items };
    event.dataTransfer.effectAllowed = "copy";
    const urls = items.map((item) => new URL(api.fileUrl(item), location.href).href);
    const payload = items.map((item, index) => ({ name: item.name, url: urls[index] }));
    if (startHostedDrag(event, payload)) return;
    event.dataTransfer.setData("text/uri-list", urls.join("\r\n"));
    event.dataTransfer.setData(
        "application/x-comfygallery",
        JSON.stringify(payload),
    );
    event.dataTransfer.setData("text/plain", items.map((item) => item.name).join(", "));
    // Chromium can filter custom drag formats between different origins.
    // Send the same payload directly to our verified parent as a fallback.
    notifyHost("drag-start", { items: payload });
}

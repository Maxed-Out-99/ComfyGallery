// Exercise the actual Gallery import handler without a browser or user files.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = (await readFile(new URL("../web/gallery_drop.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "")
  .replace(/export function /g, "function ");
for (const workflowOnly of [false, true]) {
  const handlers = new Map();
  const loads = [];
  const requests = [];
  const workflow = { nodes: [{ id: 1, type: "SyntheticTest" }], links: [] };
  const context = vm.createContext({
    URL, console,
    window: { addEventListener: (name, callback) => handlers.set(name, callback) },
    app: {
      loadGraphData: async (...args) => { loads.push(args); },
      handleFile: () => assert.fail("Embedded video workflow must load without a file fallback"),
    },
    clearDesktopDragItems() {},
    getDesktopDragItems: () => null,
    normalizeGalleryItems: (items) => items,
    fetch: async (url) => {
      requests.push(String(url));
      return { ok: true, json: async () => workflow };
    },
  });
  vm.runInContext(source + "\nregisterGalleryDropHandler(() => {});", context);
  await new Promise((resolve, reject) => handlers.get("comfygallery-import")({ detail: {
    items: [{ name: "synthetic.mp4", url: "http://127.0.0.1:8190/api/file?category=synthetic&path=synthetic.mp4&download=1" }],
    workflowOnly, resolve, reject,
  } }));
  assert.equal(loads.length, 1);
  assert.equal(loads[0][0], workflow);
  assert.equal(loads[0][1], true);
  assert.equal(loads[0][2], true);
  assert.equal(loads[0][3], "synthetic");
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0]).pathname, "/api/workflow");
  assert.equal(new URL(requests[0]).searchParams.has("download"), false);
}
console.log("Video drag import and Open Workflow passed with synthetic metadata.");

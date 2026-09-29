// Gallery-owned execution status. Uses ComfyUI's existing event stream, so
// it works without rgthree and adds no WebSocket or polling loop.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const subscribers = new Set();
let initialized = false;
let revision = 0;
let connected = true;
let queue = 0;
let phase = "idle";
let promptId = null;
let nodeId = null;
let value = 0;
let maximum = 0;
let errorText = "";
let promptNodes = {};

function publish() {
  revision++;
  for (const render of subscribers) render();
}

function start(id) {
  phase = "running";
  promptId = id || null;
  nodeId = null;
  value = maximum = 0;
  errorText = "";
  promptNodes = {};
}

function finish(nextPhase = "idle") {
  phase = nextPhase;
  value = maximum = 0;
  if (nextPhase === "idle") nodeId = null;
}

function executing(id) {
  if (id == null) {
    // Some servers send executing(null) after an error/interruption too.
    if (phase === "running") finish();
    return;
  }
  id = String(id);
  if (nodeId !== id) {
    nodeId = id;
    value = maximum = 0;
  }
  phase = "running";
}

function updateSteps(detail) {
  if (detail.prompt_id && detail.prompt_id !== promptId) start(detail.prompt_id);
  executing(detail.node ?? detail.node_id ?? nodeId);
  value = Math.max(0, Number(detail.value) || 0);
  maximum = Math.max(0, Number(detail.max) || 0);
}

async function readQueue() {
  const before = revision;
  try {
    const response = await api.fetchApi("/queue");
    if (!response.ok) return;
    const snapshot = await response.json();
    const running = snapshot.queue_running || [];
    const pending = snapshot.queue_pending || [];
    if (before === revision) {
      queue = running.length + pending.length;
      if (running.length) {
        if (promptId !== running[0][1]) start(running[0][1]);
      } else if (phase === "running") finish();
    }
    // Execution events may have arrived during this request. Attach metadata
    // only to the matching prompt; never overwrite a newer run's progress.
    const current = running.find((entry) => entry[1] === promptId);
    if (current) promptNodes = current[2] || {};
    publish();
  } catch { /* websocket events remain usable if queue details are unavailable */ }
}

export function initGalleryProgress() {
  if (initialized) return;
  initialized = true;
  const on = (name, handler) => api.addEventListener(name, (event) => {
    handler(event.detail);
    publish();
  });
  on("status", (detail) => {
    if (!detail) { connected = false; return; }
    connected = true;
    const count = detail.exec_info?.queue_remaining;
    if (Number.isFinite(count)) queue = count;
  });
  on("execution_start", (detail) => {
    start(detail?.prompt_id);
    readQueue();
  });
  on("executing", (detail) => executing(typeof detail === "object" && detail ? detail.node : detail));
  on("progress", (detail) => { if (detail) updateSteps(detail); });
  on("progress_state", (detail) => {
    if (!detail?.nodes) return;
    if (detail.prompt_id !== promptId) start(detail.prompt_id);
    const nodes = Object.values(detail.nodes);
    const running = nodes.find((node) => node.state === "running" && String(node.node_id) === nodeId)
      || nodes.find((node) => node.state === "running");
    if (running) updateSteps(running);
  });
  on("execution_success", (detail) => {
    if (!detail?.prompt_id || detail.prompt_id === promptId) finish();
  });
  on("execution_error", (detail) => {
    if (detail?.prompt_id && detail.prompt_id !== promptId) return;
    nodeId = detail?.node_id == null ? nodeId : String(detail.node_id);
    errorText = [detail?.exception_type, detail?.exception_message].filter(Boolean).join(": ") || "Execution failed";
    finish("error");
  });
  on("execution_interrupted", (detail) => {
    if (!detail?.prompt_id || detail.prompt_id === promptId) finish();
  });
  on("reconnecting", () => { connected = false; });
  on("reconnected", () => { connected = true; readQueue(); });
  // One initial snapshot covers opening ComfyUI while a run is already active.
  readQueue();
}

function nodeLabel() {
  if (nodeId == null) return "Running";
  const apiNode = promptNodes[nodeId];
  const graphNode = app.graph?.getNodeById?.(nodeId);
  return apiNode?._meta?.title || apiNode?.class_type || graphNode?.title || `Node ${nodeId}`;
}

function injectStyles() {
  if (document.getElementById("comfygallery-progress-style")) return;
  const style = document.createElement("style");
  style.id = "comfygallery-progress-style";
  style.textContent = `
.comfygallery-progress {
  position: relative; flex: 0 0 20px; height: 20px; overflow: hidden;
  background: var(--comfy-menu-bg, var(--bg-color, #17191f));
  color: var(--fg-color, #eee); font: 11px/20px system-ui, sans-serif;
}
.comfygallery-progress-fill {
  position: absolute; inset: 0 auto 0 0; width: 0; background: #008000;
  transition: width 80ms linear;
}
.comfygallery-progress-label {
  position: relative; display: block; padding: 0 9px; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; text-shadow: 0 1px 2px #000;
}
.comfygallery-progress[data-phase="error"] .comfygallery-progress-fill { background: #8f2934; }
`;
  document.head.appendChild(style);
}

export function createGalleryProgress() {
  initGalleryProgress();
  injectStyles();
  const element = document.createElement("div");
  element.className = "comfygallery-progress";
  element.setAttribute("role", "progressbar");
  element.setAttribute("aria-label", "Workflow execution");
  element.setAttribute("aria-valuemin", "0");
  element.setAttribute("aria-valuemax", "100");
  const steps = document.createElement("div");
  steps.className = "comfygallery-progress-fill";
  const label = document.createElement("span");
  label.className = "comfygallery-progress-label";
  element.append(steps, label);

  function render() {
    const running = connected && phase === "running";
    const percent = maximum ? Math.min(100, Math.round(value / maximum * 100)) : 0;
    let text = "Idle";
    if (!connected) text = "Disconnected from ComfyUI";
    else if (phase === "error") text = errorText;
    else if (running) {
      text = nodeLabel();
      if (maximum) text += ` · ${value}/${maximum} (${percent}%)`;
    }
    if (connected && queue) text += ` · Queue ${queue}`;
    label.textContent = text;
    element.title = text;
    element.dataset.phase = phase;
    steps.style.width = phase === "error" ? "100%" : running ? `${percent}%` : "0%";
    element.setAttribute("aria-valuetext", text);
    if (running && !maximum) element.removeAttribute("aria-valuenow");
    else element.setAttribute("aria-valuenow", String(running ? percent : 0));
  }
  subscribers.add(render);
  render();
  return { element, destroy: () => subscribers.delete(render) };
}

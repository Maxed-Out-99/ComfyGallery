// Isolated event/DOM mocks only. Never launches a browser, ComfyUI, a server,
// or a media file; these checks exercise the host/iframe protocol and cleanup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, listener, options = {}) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
    options?.signal?.addEventListener('abort', () => this.removeEventListener(type, listener), { once: true });
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  dispatchEvent(event) { this.fire(event.type, event); return true; }
  fire(type, init = {}) {
    const event = {
      type, target: this, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; },
      ...init,
    };
    for (const listener of this.listeners.get(type) || []) listener(event);
    return event;
  }
}

class Element extends Events {
  constructor(tag) {
    super();
    this.tag = tag; this.children = []; this.style = {}; this.dataset = {};
    this.attrs = new Map(); this.textContent = ''; this.classes = new Set();
    this.classList = { add: (v) => this.classes.add(v), remove: (v) => this.classes.delete(v), contains: (v) => this.classes.has(v) };
    if (tag === 'iframe') this.contentWindow = { messages: [], postMessage(data, origin) { this.messages.push({ data, origin }); } };
  }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  appendChild(child) { this.append(child); return child; }
  prepend(child) { child.parent = this; this.children.unshift(child); }
  get firstElementChild() { return this.children[0]; }
  contains(target) { return target === this || this.children.some((child) => child.contains(target)); }
  getBoundingClientRect() { return this.rect || { left: 0, top: 0, right: 1000, bottom: 800 }; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); this.parent = null; }
  setAttribute(key, value) { this.attrs.set(key, value); }
  removeAttribute(key) { this.attrs.delete(key); }
  get isConnected() { return Boolean(this.parent); }
  focus() { this.focused = true; }
  setPointerCapture(id) { this.pointerId = id; }
  hasPointerCapture(id) { return this.pointerId === id; }
  releasePointerCapture() { this.pointerId = null; this.fire('lostpointercapture'); }
  closest(selector) {
    return selector.startsWith('#') && this.id === selector.slice(1) ? this : this.parent?.closest(selector);
  }
}

function environment() {
  const document = new Events();
  document.documentElement = new Element('html');
  document.head = new Element('head'); document.body = new Element('body');
  document.documentElement.append(document.head, document.body);
  document.createElement = (tag) => new Element(tag);
  document.activeElement = new Element('button'); document.body.append(document.activeElement);
  document.getElementById = (id) => {
    const search = (element) => element.id === id ? element : element.children.map(search).find(Boolean);
    return search(document.documentElement);
  };
  const window = new Events(); window.innerWidth = 1000; window.innerHeight = 800;
  const storage = new Map();
  return {
    document, window, Element, URL, URLSearchParams, AbortController, console,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    navigator: { userAgent: 'Chrome/123' }, location: { origin: 'http://127.0.0.1:8000' },
    localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    setTimeout: () => 1, clearTimeout: () => {},
  };
}

function load(file, env, names) {
  const source = fs.readFileSync(path.join(root, file), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const context = vm.createContext(env);
  vm.runInContext(source + `\nthis.moduleExports = { ${names.join(', ')} };`, context, { filename: file });
  return context.moduleExports;
}

const galleryUrl = 'http://127.0.0.1:8190';
const item = { name: 'example.png', url: `${galleryUrl}/api/file?category=output&path=example.png` };
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function main() {
  const env = environment();
  const stopRequests = [];
  env.fetch = async (url, options) => { stopRequests.push({ url: String(url), options }); return { ok: true }; };
  let progressDestroyed = 0;
  env.createGalleryProgress = () => ({ element: new Element('progress'), destroy: () => progressDestroyed++ });
  const host = load('web/gallery_host.js', env, ['isDesktopHost', 'openDesktopGallery', 'getDesktopDragItems', 'clearDesktopDragItems', 'normalizeGalleryItems']);
  assert.equal(host.isDesktopHost(), false);
  env.window.__comfyDesktop2 = {}; assert.equal(host.isDesktopHost(), true);
  delete env.window.__comfyDesktop2; env.window.electronAPI = {}; assert.equal(host.isDesktopHost(), true);
  delete env.window.electronAPI; env.navigator.userAgent = 'Chrome/123 Electron/30'; assert.equal(host.isDesktopHost(), true);
  assert.equal(host.normalizeGalleryItems([{ ...item, url: 'https://example.com/api/file?category=x&path=y' }], galleryUrl), null);
  assert.equal(host.normalizeGalleryItems([{ ...item, url: `${galleryUrl}/api/delete` }], galleryUrl), null);

  host.openDesktopGallery(galleryUrl);
  let panel = env.document.getElementById('comfygallery-desktop-view');
  let frame = panel.children[1].children[0];
  let edge = panel.children[2];
  assert.equal(new URL(frame.src).searchParams.get('comfygalleryHost'), env.location.origin);
  assert.equal(panel.style.width, '1000px');
  frame.fire('load');
  assert.equal(frame.contentWindow.messages.at(-1).data.type, 'connect');
  const message = (type, detail = {}, source = frame.contentWindow, origin = galleryUrl) =>
    env.window.fire('message', { source, origin, data: { channel: 'comfygallery-host', type, ...detail } });
  message('drag-start', { items: [item] }, {}, galleryUrl);
  assert.equal(host.getDesktopDragItems(), null);
  message('drag-start', { items: [item] }, frame.contentWindow, 'https://example.com');
  assert.equal(host.getDesktopDragItems(), null);
  message('ready'); message('drag-start', { items: [item] });
  assert.equal(host.getDesktopDragItems()[0].name, item.name);
  message('drag-end'); assert.equal(host.getDesktopDragItems(), null);

  const resizeTo = (x, cancel = false) => {
    edge.fire('pointerdown', { button: 0, pointerId: 1, altKey: true });
    env.window.fire('pointermove', { pointerId: 1, clientX: x });
    if (cancel) env.window.fire('keydown', { key: 'Escape' });
    else env.window.fire('pointerup', { pointerId: 1, clientX: x });
  };
  resizeTo(600); assert.equal(panel.style.width, '400px');
  resizeTo(300, true); assert.equal(panel.style.width, '400px');
  assert.equal(edge.hasPointerCapture(1), false);
  resizeTo(20); assert.equal(panel.style.width, '1000px');
  message('toggle-dock'); assert.equal(panel.style.width, '400px');
  resizeTo(980); assert.equal(env.document.getElementById('comfygallery-desktop-view'), undefined);
  assert.equal(progressDestroyed, 1);
  assert.equal(env.document.documentElement.classList.contains('comfygallery-host-open'), false);
  assert.equal(env.window.listeners.get('message').size, 0);
  assert.equal(env.document.body.children.some((el) => el.className === 'comfygallery-resize-shield'), false);
  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[1].children[0]; edge = panel.children[2];
  assert.equal(panel.style.width, '400px');
  message('close');
  assert.equal(stopRequests.length, 0); // Quick close leaves the server available.
  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[1].children[0];
  message('stop-server');
  await settle();
  assert.equal(stopRequests.length, 1);
  assert.equal(stopRequests[0].url, `${galleryUrl}/api/shutdown`);
  assert.equal(stopRequests[0].options.method, 'POST');
  assert.equal(env.document.getElementById('comfygallery-desktop-view'), undefined);
  env.fetch = async () => ({ ok: false, status: 503 });
  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[1].children[0];
  message('stop-server');
  await settle();
  assert.equal(env.document.getElementById('comfygallery-desktop-view'), panel);
  assert.equal(frame.contentWindow.messages.at(-1).data.type, 'stop-error');
  message('close');

  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[1].children[0];
  message('toggle-dock');
  const rightEdge = panel.children[3];
  rightEdge.fire('pointerdown', { button: 0, pointerId: 2 });
  env.window.fire('pointermove', { pointerId: 2, clientX: 500 });
  assert.equal(panel.style.width, '500px');
  assert.equal(panel.dataset.side, 'left');
  assert.equal(panel.style.left, '0');
  env.window.fire('pointermove', { pointerId: 2, clientX: 985 });
  assert.equal(panel.style.width, '1000px'); // Snap is visible before release.
  env.window.fire('pointermove', { pointerId: 2, clientX: 600 });
  env.window.fire('pointerup', { pointerId: 2, clientX: 600 });
  assert.equal(panel.style.width, '600px');
  // Moving the outer edge keeps the width, and cancellation restores the side.
  const outer = panel.children[2];
  outer.fire('pointerdown', { button: 0, pointerId: 8, clientX: 0 });
  env.window.fire('pointermove', { pointerId: 8, clientX: 700 });
  assert.equal(panel.dataset.side, 'right');
  assert.equal(panel.style.width, '600px');
  env.window.fire('keydown', { key: 'Escape' });
  assert.equal(panel.dataset.side, 'left');
  assert.equal(panel.children.length, 4, 'top grip is removed');
  rightEdge.fire('pointerdown', { button: 0, pointerId: 9, clientX: 600 });
  env.window.fire('pointermove', { pointerId: 9, clientX: 625 });
  assert.equal(panel.style.left, '25px', 'panel follows immediately before any snap threshold');
  assert.equal(panel.style.width, '600px');
  env.window.fire('pointermove', { pointerId: 9, clientX: 800 });
  assert.equal(panel.style.left, '200px', 'panel slides continuously in between docks');
  env.window.fire('pointermove', { pointerId: 9, clientX: 960 });
  assert.equal(panel.dataset.side, 'right', 'panel snaps before mouse release');
  assert.equal(panel.style.right, '0');
  env.window.fire('pointerup', { pointerId: 9, clientX: 960 });
  assert.equal(panel.dataset.side, 'right');
  assert.equal(panel.style.width, '600px');
  outer.fire('pointerdown', { button: 0, pointerId: 10, clientX: 400 });
  env.window.fire('pointermove', { pointerId: 10, clientX: 375 });
  assert.equal(panel.style.left, '375px', 'left edge of right-docked panel moves the whole panel');
  env.window.fire('pointermove', { pointerId: 10, clientX: 40 });
  assert.equal(panel.dataset.side, 'left');
  assert.equal(panel.style.left, '0');
  env.window.fire('keydown', { key: 'Escape' });
  assert.equal(panel.dataset.side, 'right');
  message('close');
  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[1].children[0];
  assert.equal(panel.dataset.side, 'right');
  assert.equal(panel.style.width, '600px');
  message('close');
  // Simulate a fresh JS context after restarting ComfyUI, retaining only storage.
  const freshHost = load('web/gallery_host.js', { ...env }, ['openDesktopGallery']);
  freshHost.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[1].children[0];
  assert.equal(panel.dataset.side, 'right');
  assert.equal(panel.style.width, '600px');
  message('close');

  const menuEnv = environment();
  const deletedKeys = [], workflowRequests = [];
  menuEnv.state = { visible: [] };
  menuEnv.api = {
    fileUrl: () => '/api/file?category=output&path=example.png',
    filePath: async (item) => ({ path: `C:\\synthetic\\${item.path.replaceAll('/', '\\')}` }),
    thumbUrl: () => '/api/thumb?category=output&path=example.png',
    deleteItems: async () => ({ results: [{ deleted: true }] }),
  };
  menuEnv.confirmDialog = async () => true;
  menuEnv.requestHost = async (type) => { workflowRequests.push(type); };
  menuEnv.toast = () => {};
  menuEnv.emit = (type, detail) => { if (type === 'items-deleted') deletedKeys.push(...detail.keys); };
  menuEnv.itemKey = (media) => `${media.category}::${media.path}`;
  menuEnv.location.href = 'http://127.0.0.1:8190';
  const copiedPaths = [];
  menuEnv.navigator.clipboard = { writeText: async (value) => copiedPaths.push(value) };
  const menus = load('gallery/ui/js/thumbnail_menu.js', menuEnv, ['initMediaMenu']);
  const mediaItem = { name: 'example.png', category: 'output', path: 'example.png', kind: 'image' };
  const thumbnail = new Element('div');
  const viewerImage = new Element('img');
  menuEnv.document.body.append(thumbnail, viewerImage);
  const closeThumbnailMenu = menus.initMediaMenu(thumbnail, () => ({ item: mediaItem, element: thumbnail }));
  menus.initMediaMenu(viewerImage, () => ({ item: mediaItem, element: viewerImage }));
  const openMenu = (target) => {
    target.fire('contextmenu', { target, clientX: 10, clientY: 20 });
    return menuEnv.document.body.children.at(-1);
  };
  const labels = (menu) => menu.children.map((button) => button.textContent);
  assert.deepEqual(labels(openMenu(thumbnail)), ['Copy Image', 'Copy As Path', 'Open Workflow', 'Delete']);
  closeThumbnailMenu();
  const viewerMenu = openMenu(viewerImage);
  assert.deepEqual(labels(viewerMenu), ['Copy Image', 'Copy As Path', 'Open Workflow', 'Delete']);
  viewerMenu.children[1].fire('click');
  await settle();
  assert.deepEqual(copiedPaths, ['"C:\\synthetic\\example.png"']);
  openMenu(viewerImage).children[2].fire('click');
  await settle();
  assert.deepEqual(workflowRequests, ['open-workflow']);
  openMenu(viewerImage).children[3].fire('click');
  await settle();
  assert.deepEqual(deletedKeys, ['output::example.png']);
  const viewerVideo = new Element('video');
  menuEnv.document.body.append(viewerVideo);
  menus.initMediaMenu(viewerVideo, () => ({ item: { ...mediaItem, path: 'clip.mp4', kind: 'video' }, element: viewerVideo }));
  const videoMenu = openMenu(viewerVideo);
  assert.deepEqual(labels(videoMenu), ['Copy Preview Image', 'Copy As Path', 'Open Workflow', 'Delete']);
  videoMenu.children[1].fire('click');
  await settle();
  assert.equal(copiedPaths.at(-1), '"C:\\synthetic\\clip.mp4"');

  // Embedded pointer drags never depend on a native drop/DataTransfer event.
  const pointerEnv = environment();
  const pointerCanvas = new Element('canvas');
  const pointerFrame = new Element('iframe');
  pointerFrame.rect = { left: 600, top: 20, right: 1000, bottom: 800 };
  pointerEnv.app = { canvas: { canvas: pointerCanvas } };
  let underPointer = pointerCanvas;
  pointerEnv.document.elementFromPoint = () => underPointer;
  const sent = [], directDrops = [];
  const pointer = load('web/gallery_pointer_drag.js', pointerEnv, ['beginGalleryPointerDrag']);
  const startPointer = () => pointer.beginGalleryPointerDrag({
    frame: pointerFrame, items: [item], x: 20, y: 20,
    send: (type, data) => sent.push({ type, data }),
    onDrop: (items, point) => directDrops.push({ items, point }),
  });
  startPointer();
  pointerEnv.window.fire('pointermove', { clientX: 200, clientY: 100 });
  pointerEnv.window.fire('pointerup', { button: 0, clientX: 200, clientY: 100 });
  assert.equal(directDrops.length, 1);
  assert.equal(directDrops[0].point.x, 200);
  assert.equal(sent.at(-1).type, 'drag-finish');
  // A following compatibility mouseup must not import a second time.
  pointerEnv.window.fire('mouseup', { button: 0, clientX: 200, clientY: 100 });
  assert.equal(directDrops.length, 1);
  underPointer = pointerFrame;
  startPointer();
  pointerEnv.window.fire('pointerup', { button: 0, clientX: 650, clientY: 120 });
  const internalDrop = sent.find((message) => message.type === 'drag-drop');
  assert.equal(internalDrop.data.x, 50); assert.equal(internalDrop.data.y, 100);
  assert.equal(directDrops.length, 1);
  startPointer();
  pointerEnv.window.fire('keydown', { key: 'Escape' });
  assert.equal(pointerEnv.window.listeners.get('pointerup').size, 0);
  const captured = startPointer();
  underPointer = pointerCanvas;
  captured.move({ x: -400, y: 80 });
  captured.release({ x: -400, y: 80 });
  assert.equal(directDrops.length, 2, 'release forwarded from captured iframe drops immediately');
  captured.release({ x: -400, y: 80 });
  assert.equal(directDrops.length, 2, 'duplicate release is ignored');
  startPointer();
  pointerEnv.window.fire('mousedown', { button: 2 });
  pointerEnv.window.fire('pointerup', { button: 0, clientX: 200, clientY: 100 });
  assert.equal(directDrops.length, 2, 'right mouse cancels while left is still held');

  // Source frame starts on pointer motion, with no native dragstart or second click.
  const bridgeEnv = environment();
  const outbound = [];
  const parent = { postMessage: (data) => outbound.push(data) };
  bridgeEnv.window.parent = parent;
  bridgeEnv.location.search = '?comfygalleryHost=http://127.0.0.1:8000';
  bridgeEnv.document.querySelector = () => null;
  bridgeEnv.state = {};
  bridgeEnv.DataTransfer = class {};
  bridgeEnv.DragEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };
  bridgeEnv.Event = class { constructor(type) { this.type = type; } };
  const bridge = load('gallery/ui/js/host.js', bridgeEnv, ['initHostBridge', 'startHostedDrag']);
  bridge.initHostBridge();
  bridgeEnv.window.fire('message', { source: parent, origin: bridgeEnv.location.origin,
    data: { channel: 'comfygallery-host', type: 'connect' } });
  const sourceCard = new Element('div');
  sourceCard.closest = (selector) => selector === '[draggable="true"]' ? sourceCard : null;
  sourceCard.addEventListener('dragstart', (event) => {
    bridgeEnv.state.dragPayload = { items: [item] };
    bridge.startHostedDrag(event, [item]);
  });
  bridgeEnv.document.fire('pointerdown', { target: sourceCard, button: 0, pointerId: 3, clientX: 20, clientY: 20 });
  bridgeEnv.document.fire('pointermove', { target: sourceCard, pointerId: 3, clientX: 30, clientY: 20 });
  assert.equal(outbound.at(-2).type, 'pointer-drag-start');
  assert.equal(outbound.at(-1).type, 'pointer-drag-move');
  bridgeEnv.document.fire('pointerup', { target: sourceCard, button: 0, pointerId: 3, clientX: -100, clientY: 50 });
  assert.equal(outbound.at(-1).type, 'pointer-drag-release');
  assert.equal(sourceCard.hasPointerCapture(3), false);
  bridgeEnv.document.fire('mousedown', { button: 2 });
  assert.equal(outbound.at(-1).type, 'pointer-drag-cancel');
  bridgeEnv.document.fire('pointerdown', { target: sourceCard, button: 0, pointerId: 4, clientX: 20, clientY: 20 });
  bridgeEnv.document.fire('pointermove', { target: sourceCard, pointerId: 4, buttons: 1, clientX: 30, clientY: 20 });
  bridgeEnv.document.fire('pointermove', { target: sourceCard, pointerId: 4, buttons: 3, clientX: 30, clientY: 20 });
  assert.equal(outbound.at(-1).type, 'pointer-drag-cancel', 'right button chord cancels even when compatibility mouse events are suppressed');
  assert.equal(sourceCard.hasPointerCapture(4), false);
  // A fast gesture can have no intermediate move before the release arrives.
  bridgeEnv.document.fire('pointerdown', { target: sourceCard, button: 0, pointerId: 5, clientX: 20, clientY: 20 });
  bridgeEnv.document.fire('pointerup', { target: sourceCard, button: 0, pointerId: 5, clientX: -100, clientY: 50 });
  assert.equal(outbound.at(-2).type, 'pointer-drag-start');
  assert.equal(outbound.at(-1).type, 'pointer-drag-release');
  assert.equal(sourceCard.hasPointerCapture(5), false);
  bridgeEnv.window.fire('message', { source: parent, origin: bridgeEnv.location.origin,
    data: { channel: 'comfygallery-host', type: 'drag-finish' } });
  bridgeEnv.document.fire('pointerdown', { target: sourceCard, button: 0, pointerId: 6, clientX: 20, clientY: 20 });
  bridgeEnv.document.fire('pointermove', { target: sourceCard, pointerId: 6, buttons: 0, clientX: -100, clientY: 50 });
  assert.equal(outbound.at(-2).type, 'pointer-drag-start');
  assert.equal(outbound.at(-1).type, 'pointer-drag-release');
  assert.equal(sourceCard.hasPointerCapture(6), false);

  const dropEnv = environment();
  const canvas = new Element('canvas');
  let embedded = [item];
  const loads = [], errors = [], requests = [];
  const workflow = { nodes: [{ id: 1, type: 'KSampler' }], links: [] };
  dropEnv.app = {
    canvas: { canvas, graph_mouse: [0, 0], adjustMouseEvent(event) { event.canvasX = 25; event.canvasY = 50; } },
    loadGraphData: async (...args) => { loads.push(args); return true; },
  };
  dropEnv.getDesktopDragItems = () => embedded;
  dropEnv.clearDesktopDragItems = () => { embedded = null; };
  dropEnv.normalizeGalleryItems = host.normalizeGalleryItems;
  dropEnv.fetch = async (url) => { requests.push(String(url)); return { ok: true, json: async () => workflow }; };
  const drop = load('web/gallery_drop.js', dropEnv, ['registerGalleryDropHandler']);
  drop.registerGalleryDropHandler((...args) => errors.push(args));
  const filtered = { types: [], getData: () => '', dropEffect: 'none' };
  const over = dropEnv.window.fire('dragover', { target: canvas, dataTransfer: filtered });
  assert.equal(over.defaultPrevented, true); assert.equal(over.stopped, true);
  assert.equal(filtered.dropEffect, 'copy');
  const dropped = dropEnv.window.fire('drop', { target: canvas, dataTransfer: filtered });
  assert.equal(dropped.defaultPrevented, true);
  await settle();
  assert.equal(loads.length, 1); assert.equal(loads[0][0], workflow);
  assert.equal(loads[0][3], 'example');
  assert.match(requests[0], /\/api\/workflow\?/);
  assert.equal(errors.length, 0);
  const uri = { types: ['text/uri-list'], getData: (type) => type === 'text/uri-list' ? item.url : '' };
  assert.equal(dropEnv.window.fire('dragover', { target: canvas, dataTransfer: uri }).defaultPrevented, true);
  dropEnv.window.fire('drop', { target: canvas, dataTransfer: uri });
  await settle(); assert.equal(loads.length, 2);
  const foreign = { getData: (type) => type === 'text/uri-list' ? 'https://example.com/file.png' : '' };
  assert.equal(dropEnv.window.fire('drop', { target: canvas, dataTransfer: foreign }).defaultPrevented, false);
  dropEnv.app.loadGraphData = async () => { throw new Error('broken workflow'); };
  dropEnv.window.fire('drop', { target: canvas, dataTransfer: uri });
  await settle(); assert.match(errors[0][2], /broken workflow/);
  // Open Workflow gets an explicit result; no metadata must not create an image node.
  dropEnv.fetch = async () => ({ ok: true, json: async () => ({}) });
  let workflowFailure;
  dropEnv.window.fire('comfygallery-import', { detail: {
    items: [item], workflowOnly: true, quiet: true,
    resolve: () => assert.fail('missing workflow must not succeed'),
    reject: (error) => { workflowFailure = error; },
  } });
  await settle(); assert.match(workflowFailure.message, /no readable embedded workflow/);

  // Video thumbnail dimensions alter masonry ratios and survive re-rendering.
  const videoItem = { category: 'output', path: 'portrait.mp4', kind: 'video', mtime: 1, size_bytes: 20 };
  const gridEnv = environment();
  gridEnv.state = { visible: [videoItem] };
  gridEnv.itemKey = (item) => `${item.category}::${item.path}`;
  gridEnv.requestAnimationFrame = () => 1; gridEnv.cancelAnimationFrame = () => {};
  const grid = load('gallery/ui/js/grid.js', gridEnv, ['mediaAspect', 'learnVideoAspect']);
  const videoCard = new Element('div'); gridEnv.document.body.appendChild(videoCard);
  videoCard.dataset = { index: '0', key: gridEnv.itemKey(videoItem), aspect: String(16 / 9) };
  videoCard.style.setProperty = (key, value) => { videoCard.style[key] = value; };
  grid.learnVideoAspect(videoCard, 270, 480);
  assert.equal(grid.mediaAspect({ ...videoItem }), 270 / 480);
  assert.equal(videoCard.style['--media-aspect'], String(270 / 480));
  assert.equal(grid.mediaAspect({ ...videoItem, mtime: 2 }), 16 / 9);
  videoCard.remove();
  grid.learnVideoAspect(videoCard, 480, 270);
  assert.equal(grid.mediaAspect(videoItem), 270 / 480);

  const progressEnv = environment();
  progressEnv.app = { graph: { getNodeById: () => ({ title: 'KSampler' }) } };
  progressEnv.api = new Events();
  progressEnv.api.fetchApi = async () => ({ ok: true, json: async () => ({ queue_running: [], queue_pending: [] }) });
  const progress = load('web/gallery_progress.js', progressEnv, ['createGalleryProgress']);
  const bar = progress.createGalleryProgress();
  const label = bar.element.children.find((child) => child.className === 'comfygallery-progress-label');
  progressEnv.api.fire('execution_start', { detail: { prompt_id: 'run1' } });
  progressEnv.api.fire('progress', { detail: { prompt_id: 'run1', node: '1', value: 4, max: 20 } });
  await settle(); // An older /queue snapshot must not clear the newer progress.
  assert.match(label.textContent, /KSampler.*4\/20.*20%/);
  progressEnv.api.fire('execution_error', { detail: { prompt_id: 'run1', exception_message: 'Out of memory' } });
  progressEnv.api.fire('executing', { detail: null });
  assert.match(label.textContent, /Out of memory/);
  progressEnv.api.fire('execution_start', { detail: { prompt_id: 'run2' } });
  progressEnv.api.fire('progress', { detail: { prompt_id: 'run2', node: '1', value: 2, max: 10 } });
  assert.equal(bar.element.dataset.phase, 'running');
  progressEnv.api.fire('execution_interrupted', { detail: { prompt_id: 'run2' } });
  assert.equal(label.textContent, 'Idle');
  bar.destroy();
  progressEnv.api.fire('execution_start', { detail: { prompt_id: 'run3' } });
  assert.equal(label.textContent, 'Idle'); // Unsubscribed view stays untouched.
  console.log('PASS: desktop detection, frame trust, resizing, pointer/native drag routes, workflow loading/errors, video ratios, and progress lifecycle.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

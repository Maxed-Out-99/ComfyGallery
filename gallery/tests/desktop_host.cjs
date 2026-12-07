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
      ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
      composedPath() { return [this.target]; },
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
  const topElements = new Map();
  document.querySelector = (selector) => topElements.get(selector) ?? null;
  document.querySelectorAll = (selector) => selector.split(', ').map(document.querySelector).filter(Boolean);
  document.activeElement = new Element('button'); document.body.append(document.activeElement);
  document.getElementById = (id) => {
    const search = (element) => element.id === id ? element : element.children.map(search).find(Boolean);
    return search(document.documentElement);
  };
  const window = new Events(); window.innerWidth = 1000; window.innerHeight = 800;
  const storage = new Map();
  const observers = [];
  return {
    document, window, Element, URL, URLSearchParams, AbortController, console, topElements, observers,
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this); }
      observe(target) { this.targets.add(target); }
      disconnect() { this.targets.clear(); }
    },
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

function installFileDragMocks(env) {
  env.File = File;
  env.MouseEvent = env.DragEvent = class {
    constructor(type, init) { this.type = type; Object.assign(this, init); }
  };
  env.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  const names = ['galleryDragEvent', 'galleryFileTransfer', 'galleryImageType', 'galleryNodeElement'];
  Object.assign(env, load('web/gallery_node_drop.js', env, names));
}

const galleryUrl = 'http://127.0.0.1:8190';
const item = { name: 'example.png', url: `${galleryUrl}/api/file?category=output&path=example.png` };
const toggleKey = { key: 'g' };
const toggleCombo = { ...toggleKey, ctrl: false, alt: false, shift: false };
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function main() {
  const env = environment();
  const stopRequests = [];
  env.fetch = async (url, options) => { stopRequests.push({ url: String(url), options }); return { ok: true }; };
  let progressDestroyed = 0;
  let publishProgress;
  env.subscribeGalleryProgress = (listener) => {
    publishProgress = listener;
    listener({ text: '', error: false });
    return () => progressDestroyed++;
  };
  const host = load('web/gallery_host.js', env, ['isDesktopHost', 'openDesktopGallery', 'minimizeDesktopGallery', 'getDesktopDragItems', 'clearDesktopDragItems', 'normalizeGalleryItems']);
  assert.equal(host.isDesktopHost(), false);
  env.window.__comfyDesktop2 = {}; assert.equal(host.isDesktopHost(), true);
  delete env.window.__comfyDesktop2; env.window.electronAPI = {}; assert.equal(host.isDesktopHost(), true);
  delete env.window.electronAPI; env.navigator.userAgent = 'Chrome/123 Electron/30'; assert.equal(host.isDesktopHost(), true);
  assert.equal(host.normalizeGalleryItems([{ ...item, url: 'https://example.com/api/file?category=x&path=y' }], galleryUrl), null);
  assert.equal(host.normalizeGalleryItems([{ ...item, url: `${galleryUrl}/api/delete` }], galleryUrl), null);

  let extension;
  let launchCount = 0;
  const app = { registerExtension: (value) => { extension = value; } };
  const tabs = new Element('div');
  tabs.rect = { top: 0, bottom: 38 };
  const gutter = new Element('div');
  gutter.rect = { top: 84, bottom: 800 };
  const actionBar = new Element('div');
  actionBar.rect = { top: 40, bottom: 84 };
  const nativeMenu = new Element('div');
  env.document.body.append(nativeMenu);
  env.topElements.set('.comfy-menu', nativeMenu);
  env.topElements.set('[data-testid="topbar-workflow-tabs"]', tabs);
  env.topElements.set('[data-testid="graph-canvas-gutter"]', gutter);
  env.topElements.set('[data-testid="top-menu-actionbars"]', actionBar);
  load('web/comfy_gallery_button.js', {
    ...env, ...host,
    app,
    api: { fetchApi: async (route) => {
      assert.equal(route, '/comfygallery/launch');
      launchCount++;
      return { ok: true, json: async () => ({ status: 'running', url: galleryUrl }) };
    } },
    registerGalleryDropHandler() {}, registerGalleryOrigin() {}, initGalleryProgress() {},
  }, []);
  const toggle = extension.commands[0];
  const binding = extension.keybindings[0];
  assert.equal(binding.commandId, toggle.id);
  assert.equal(binding.combo.key, 'g');
  app.extensionManager = { command: { commands: [{ id: toggle.id, keybinding: { combo: binding.combo } }] } };
  await extension.setup();
  const launch = nativeMenu.firstElementChild;
  assert.equal(launch.textContent, 'Gallery');
  assert.equal(env.window.fire('keydown', { ...toggleKey, ctrlKey: true, repeat: true }).defaultPrevented, false);
  for (const edit of [{ isComposing: true }, { target: { isContentEditable: true } },
    { target: { closest: (selector) => selector.split(', ').includes('textarea') } }]) {
    assert.equal(env.window.fire('keydown', { ...toggleKey, repeat: true, ...edit }).defaultPrevented, false);
  }
  await toggle.function();
  assert.equal(launchCount, 1);
  let panel = env.document.getElementById('comfygallery-desktop-view');
  let frame = panel.children[0].children[0];
  let edge = panel.children[1];
  const connector = env.document.body.children.find((element) => element.className === 'comfygallery-toolbar-connector');
  assert.equal(new URL(frame.src).searchParams.get('comfygalleryHost'), env.location.origin);
  assert.equal(panel.style.width, '1000px');
  assert.equal(panel.style.top, '90px');
  assert.equal(connector.style.top, '38px');
  assert.equal(connector.style.height, '52px');
  assert.equal(connector.style.width, panel.style.width);
  assert.equal(connector.hidden, false);
  assert.equal(nativeMenu.children.length, 1, 'open Gallery does not add toolbar buttons beside the launcher');
  assert.equal(env.observers[0].targets.has(actionBar), true);
  gutter.rect.top = 220;
  env.observers[0].callback();
  assert.equal(panel.style.top, '90px', 'an error popup can grow the gutter without moving Gallery');
  assert.equal(connector.style.height, '52px');
  actionBar.rect.bottom = 110;
  env.observers[0].callback();
  assert.equal(panel.style.top, '116px');
  assert.equal(connector.style.height, '78px');
  actionBar.rect = { top: 20, bottom: 20 };
  env.observers[0].callback();
  assert.equal(panel.style.top, '44px', 'tabs remain clear with a collapsed menu');
  frame.fire('load');
  assert.equal(frame.contentWindow.messages.at(-1).data.type, 'connect');
  assert.equal(frame.contentWindow.messages.at(-1).data.combo.key, 'g');
  const message = (type, detail = {}, source = frame.contentWindow, origin = galleryUrl) =>
    env.window.fire('message', { source, origin, data: { channel: 'comfygallery-host', type, ...detail } });
  message('drag-start', { items: [item] }, {}, galleryUrl);
  assert.equal(host.getDesktopDragItems(), null);
  message('drag-start', { items: [item] }, frame.contentWindow, 'https://example.com');
  assert.equal(host.getDesktopDragItems(), null);
  message('ready');
  assert.equal(frame.contentWindow.messages.at(-1).data.type, 'progress');
  publishProgress({ text: 'Queue 2', error: false });
  assert.equal(frame.contentWindow.messages.at(-1).data.text, 'Queue 2');
  message('drag-start', { items: [item] });
  assert.equal(host.getDesktopDragItems()[0].name, item.name);
  message('drag-end'); assert.equal(host.getDesktopDragItems(), null);

  message('minimize', {}, {}, galleryUrl);
  assert.equal(panel.inert, false, 'only the attached Gallery can minimize its panel');
  frame.focused = false;
  message('minimize');
  assert.equal(panel.inert, true);
  assert.equal(connector.hidden, true);
  assert.equal(launch.textContent, 'Restore Gallery');
  assert.equal(env.observers[0].targets.size, 0);
  assert.equal(panel.isConnected, true);
  assert.equal(panel.children[0].children[0], frame);
  assert.equal(progressDestroyed, 0);
  assert.equal(stopRequests.length, 0);
  assert.equal(env.document.activeElement.focused, true);
  assert.equal(env.document.documentElement.classList.contains('comfygallery-host-open'), false);
  assert.equal(frame.contentWindow.messages.at(-1).data.type, 'minimized');
  await launch.onclick();
  assert.equal(panel.inert, false);
  assert.equal(connector.hidden, false);
  assert.equal(launch.textContent, 'Gallery');
  assert.equal(panel.children[0].children[0], frame, 'reopening keeps the original Gallery document');
  assert.equal(frame.focused, true);
  assert.equal(env.document.documentElement.classList.contains('comfygallery-host-open'), true);
  assert.equal(env.window.fire('keydown', { ...toggleKey, repeat: true }).defaultPrevented, true);
  assert.equal(panel.inert, false, 'holding the shortcut does not hide Gallery');
  await toggle.function();
  assert.equal(panel.inert, true);
  assert.equal(launchCount, 2);
  app.extensionManager.command.commands[0].keybinding = { combo: { key: 'j', ctrl: true } };
  await toggle.function();
  assert.equal(launchCount, 3);
  assert.equal(panel.inert, false);
  assert.equal(panel.children[0].children[0], frame, 'the shortcut restores the same document');
  assert.equal(frame.contentWindow.messages.at(-1).data.combo.key, 'j');
  message('toggle-dock');
  assert.equal(panel.style.width, '600px');
  message('toggle-dock');
  assert.equal(panel.style.width, '1000px');
  app.extensionManager.command.commands[0].keybinding = null;
  message('shortcut-focus');
  assert.equal(frame.contentWindow.messages.at(-1).data.combo, null);

  const resizeTo = (x, cancel = false) => {
    edge.fire('pointerdown', { button: 0, pointerId: 1, clientX: 1000 - parseFloat(panel.style.width) });
    env.window.fire('pointermove', { pointerId: 1, clientX: x });
    const previewWidth = panel.style.width;
    if (cancel) env.window.fire('keydown', { key: 'Escape' });
    else env.window.fire('pointerup', { pointerId: 1, clientX: x });
    return previewWidth;
  };
  resizeTo(350); assert.equal(panel.style.width, '650px');
  assert.equal(resizeTo(700), '600px', 'the drag preview respects the minimum width');
  assert.equal(panel.style.width, '600px');
  assert.equal(edge.attrs.get('aria-valuemin'), '60');
  env.window.fire('keydown', { target: edge, key: 'ArrowRight' });
  assert.equal(panel.style.width, '600px');
  assert.equal(panel.dataset.side, 'right');
  resizeTo(350); assert.equal(panel.style.width, '650px');
  resizeTo(300, true); assert.equal(panel.style.width, '650px');
  assert.equal(edge.hasPointerCapture(1), false);
  resizeTo(20); assert.equal(panel.style.width, '1000px');
  message('toggle-dock'); assert.equal(panel.style.width, '650px');
  resizeTo(980); assert.equal(env.document.getElementById('comfygallery-desktop-view'), undefined);
  assert.equal(progressDestroyed, 1);
  assert.equal(connector.isConnected, false);
  assert.equal(launch.textContent, 'Gallery');
  assert.equal(env.document.documentElement.classList.contains('comfygallery-host-open'), false);
  assert.equal(env.window.listeners.get('message').size, 0);
  assert.equal(env.document.body.children.some((el) => el.className === 'comfygallery-resize-shield'), false);
  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[0].children[0]; edge = panel.children[1];
  assert.equal(panel.style.width, '650px');
  message('close');
  assert.equal(stopRequests.length, 0); // Quick close leaves the server available.
  await toggle.function();
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[0].children[0];
  message('stop-server');
  await settle();
  assert.equal(stopRequests.length, 1);
  assert.equal(stopRequests[0].url, `${galleryUrl}/api/shutdown`);
  assert.equal(stopRequests[0].options.method, 'POST');
  assert.equal(env.document.getElementById('comfygallery-desktop-view'), undefined);
  env.fetch = async () => ({ ok: false, status: 503 });
  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[0].children[0];
  message('stop-server');
  await settle();
  assert.equal(env.document.getElementById('comfygallery-desktop-view'), panel);
  assert.equal(frame.contentWindow.messages.at(-1).data.type, 'stop-error');
  message('close');

  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[0].children[0];
  message('toggle-dock');
  const rightEdge = panel.children[2];
  rightEdge.fire('pointerdown', { button: 0, pointerId: 2 });
  env.window.fire('pointermove', { pointerId: 2, clientX: 500 });
  assert.equal(panel.style.width, '600px');
  assert.equal(panel.dataset.side, 'left');
  assert.equal(panel.style.left, '0');
  env.window.fire('pointermove', { pointerId: 2, clientX: 985 });
  assert.equal(panel.style.width, '1000px'); // Snap is visible before release.
  env.window.fire('pointermove', { pointerId: 2, clientX: 600 });
  env.window.fire('pointerup', { pointerId: 2, clientX: 600 });
  assert.equal(panel.style.width, '600px');
  rightEdge.fire('pointerdown', { button: 0, pointerId: 2, clientX: 600 });
  env.window.fire('pointermove', { pointerId: 2, clientX: 650 });
  assert.equal(panel.style.width, '650px');
  assert.equal(panel.dataset.side, 'left');
  env.window.fire('keydown', { key: 'Escape' });
  assert.equal(panel.style.width, '600px');
  // Moving the outer edge keeps the width, and cancellation restores the side.
  const outer = panel.children[1];
  outer.fire('pointerdown', { button: 0, pointerId: 8, clientX: 0 });
  env.window.fire('pointermove', { pointerId: 8, clientX: 700 });
  assert.equal(panel.dataset.side, 'right');
  assert.equal(panel.style.width, '600px');
  env.window.fire('keydown', { key: 'Escape' });
  assert.equal(panel.dataset.side, 'left');
  assert.equal(panel.children.length, 3, 'top grip is removed');
  rightEdge.fire('pointerdown', { button: 0, pointerId: 9, clientX: 600, altKey: true });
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
  outer.fire('pointerdown', { button: 0, pointerId: 10, clientX: 400, altKey: true });
  env.window.fire('pointermove', { pointerId: 10, clientX: 375 });
  assert.equal(panel.style.left, '375px', 'Alt-drag on the left edge moves the right-docked panel');
  env.window.fire('pointermove', { pointerId: 10, clientX: 40 });
  assert.equal(panel.dataset.side, 'left');
  assert.equal(panel.style.left, '0');
  env.window.fire('keydown', { key: 'Escape' });
  assert.equal(panel.dataset.side, 'right');
  message('close');
  host.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[0].children[0];
  assert.equal(panel.dataset.side, 'right');
  assert.equal(panel.style.width, '600px');
  message('minimize');
  host.openDesktopGallery(galleryUrl, { reload: true });
  const freshPanel = env.document.getElementById('comfygallery-desktop-view');
  assert.notEqual(freshPanel.children[0].children[0], frame, 'a restarted server gets a new Gallery document');
  assert.equal(panel.isConnected, false);
  frame = freshPanel.children[0].children[0];
  message('close');
  // Simulate a fresh JS context after restarting ComfyUI, retaining only storage.
  const freshHost = load('web/gallery_host.js', { ...env }, ['openDesktopGallery']);
  freshHost.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[0].children[0];
  assert.equal(panel.dataset.side, 'right');
  assert.equal(panel.style.width, '600px');
  message('close');

  env.localStorage.setItem('comfygallery.desktop-layout', JSON.stringify({ docked: true, side: 'left', fraction: 0.3 }));
  freshHost.openDesktopGallery(galleryUrl);
  panel = env.document.getElementById('comfygallery-desktop-view');
  frame = panel.children[0].children[0];
  assert.equal(panel.style.width, '600px', 'old saved widths respect the minimum');
  env.window.innerWidth = 480;
  env.window.fire('resize');
  assert.equal(panel.style.width, '480px', 'the viewport still bounds the panel');
  env.window.innerWidth = 1000;
  env.window.fire('resize');
  assert.equal(panel.style.width, '600px');
  message('close');

  const menuEnv = environment();
  const deletedKeys = [], workflowRequests = [];
  const menuToasts = [], copiedImages = [];
  let focused = true;
  let finishImageFetch;
  menuEnv.state = { visible: [] };
  menuEnv.api = {
    fileUrl: () => '/api/file?category=output&path=example.png',
    filePath: async (item) => ({ path: `C:\\synthetic\\${item.path.replaceAll('/', '\\')}` }),
    thumbUrl: () => '/api/thumb?category=output&path=example.png',
    deleteItems: async () => ({ results: [{ deleted: true }] }),
  };
  menuEnv.confirmDialog = async () => true;
  menuEnv.requestHost = async (type) => { workflowRequests.push(type); };
  menuEnv.toast = (message, type) => menuToasts.push([message, type]);
  menuEnv.emit = (type, detail) => { if (type === 'items-deleted') deletedKeys.push(...detail.keys); };
  menuEnv.itemKey = (media) => `${media.category}::${media.path}`;
  menuEnv.location.href = 'http://127.0.0.1:8190';
  const copiedPaths = [];
  const pngBlob = { type: 'image/png' };
  menuEnv.fetch = (url) => {
    assert.equal(url, menuEnv.api.fileUrl());
    return new Promise((resolve) => { finishImageFetch = resolve; });
  };
  menuEnv.createImageBitmap = async () => ({ width: 8, height: 8, close() {} });
  const createMenuElement = menuEnv.document.createElement;
  menuEnv.document.createElement = (tag) => tag === 'canvas'
    ? { getContext: () => ({ drawImage() {} }), toBlob: (callback) => callback(pngBlob) }
    : createMenuElement(tag);
  menuEnv.ClipboardItem = class { constructor(data) { this.data = data; } };
  menuEnv.navigator.clipboard = {
    async write([item]) {
      if (!focused) throw Error('Document is not focused.');
      copiedImages.push(await item.data['image/png']);
    },
    writeText: async (value) => copiedPaths.push(value),
  };
  const menus = load('ui/js/thumbnail_menu.js', menuEnv, ['initMediaMenu']);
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
  openMenu(thumbnail).children[0].fire('click');
  focused = false;
  await settle();
  assert.deepEqual(menuToasts, [], 'success waits for the clipboard write to finish');
  finishImageFetch({ ok: true, blob: async () => ({ type: 'image/jpeg' }) });
  await settle();
  assert.deepEqual(copiedImages, [pngBlob], 'copy finishes after the window loses focus');
  assert.deepEqual(menuToasts.pop(), ['Image copied', 'success']);
  focused = true;
  openMenu(thumbnail).children[0].fire('click');
  finishImageFetch({ ok: false, status: 404 });
  await settle();
  assert.deepEqual(menuToasts.pop(), ['Could not read image (HTTP 404).', 'error']);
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
  installFileDragMocks(pointerEnv);
  const pointerCanvas = new Element('canvas');
  const pointerFrame = new Element('iframe');
  pointerFrame.rect = { left: 600, top: 20, right: 1000, bottom: 800 };
  pointerEnv.app = { canvas: { canvas: pointerCanvas } };
  let underPointer = pointerCanvas;
  pointerEnv.document.elementFromPoint = () => underPointer;
  let hoverEvents = 0;
  pointerCanvas.addEventListener('dragover', () => hoverEvents++);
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
  assert.ok(hoverEvents > 0, 'the desktop drag forwards hover to ComfyUI');
  assert.equal(directDrops[0].point.target, pointerCanvas);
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

  underPointer = pointerFrame;
  const beforeRelease = sent.filter((message) => message.type === 'drag-drop').length;
  startPointer();
  pointerEnv.window.fire('pointermove', { buttons: 0, clientX: 650, clientY: 120 });
  pointerEnv.window.fire('pointerup', { button: 0, clientX: 650, clientY: 120 });
  assert.equal(sent.filter((message) => message.type === 'drag-drop').length, beforeRelease + 1,
    'a buttonless move commits exactly one drop before cleanup');
  assert.equal(sent.at(-1).type, 'drag-finish');

  // Source frame starts on pointer motion, with no native dragstart or second click.
  const bridgeEnv = environment();
  const outbound = [];
  const parent = { postMessage: (data) => outbound.push(data) };
  bridgeEnv.window.parent = parent;
  bridgeEnv.location.search = '?comfygalleryHost=http://127.0.0.1:8000';
  const topbar = new Element('header');
  const jobStatus = new Element('span');
  jobStatus.id = 'host-job-status';
  jobStatus.style.setProperty = (name, value) => { jobStatus.style[name] = value; };
  bridgeEnv.document.body.append(jobStatus);
  bridgeEnv.document.querySelector = (selector) => selector === '#gallery-toolbar' ? topbar : null;
  let pauses = 0;
  bridgeEnv.document.querySelectorAll = (selector) => selector === 'video' ? [{ pause: () => pauses++ }] : [];
  bridgeEnv.state = {};
  bridgeEnv.DataTransfer = class {};
  bridgeEnv.DragEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };
  bridgeEnv.Event = class { constructor(type) { this.type = type; } };
  const bridge = load('ui/js/host.js', bridgeEnv, ['initHostBridge', 'startHostedDrag']);
  bridge.initHostBridge();
  bridgeEnv.window.fire('message', { source: parent, origin: bridgeEnv.location.origin,
    data: { channel: 'comfygallery-host', type: 'connect', combo: toggleCombo } });
  assert.equal(bridgeEnv.document.documentElement.classList.contains('gallery-embedded'), true);
  assert.equal(topbar.children[0].children.length, 3, 'all three controls are in the Gallery header');
  const sendProgress = (text, error = false, percent = null) => bridgeEnv.window.fire('message', {
    source: parent, origin: bridgeEnv.location.origin,
    data: { channel: 'comfygallery-host', type: 'progress', text, error, percent },
  });
  sendProgress('KSampler · 4/20 (20%)', false, 20);
  assert.equal(jobStatus.attrs.get('aria-valuenow'), '20');
  assert.equal(jobStatus.attrs.get('aria-valuetext'), jobStatus.textContent);
  sendProgress('Workflow failed', true);
  assert.equal(jobStatus.attrs.has('aria-valuenow'), false);
  assert.equal(jobStatus.attrs.get('aria-valuetext'), 'Workflow failed');
  assert.equal(jobStatus.hidden, false);
  assert.equal(jobStatus.textContent, 'Workflow failed');
  assert.equal(jobStatus.dataset.error, 'true');
  sendProgress('');
  assert.equal(jobStatus.hidden, true);
  topbar.children[0].children[0].fire('click');
  assert.equal(outbound.at(-1).type, 'minimize');
  const beforeShortcut = outbound.length;
  bridgeEnv.window.fire('keydown', { ...toggleKey, repeat: true });
  bridgeEnv.window.fire('keydown', { ...toggleKey, shiftKey: true });
  bridgeEnv.window.fire('keydown', { ...toggleKey, target: { isContentEditable: true } });
  assert.equal(outbound.length, beforeShortcut);
  assert.equal(bridgeEnv.window.fire('keydown', toggleKey).defaultPrevented, true);
  assert.equal(outbound.length, beforeShortcut + 1);
  assert.equal(outbound.at(-1).type, 'minimize', 'the shortcut also hides Gallery from inside the iframe');
  bridgeEnv.window.fire('message', { source: parent, origin: bridgeEnv.location.origin,
    data: { channel: 'comfygallery-host', type: 'shortcut', combo: { ...toggleCombo, key: 'j', ctrl: true } } });
  assert.equal(bridgeEnv.window.fire('keydown', toggleKey).defaultPrevented, false);
  assert.equal(bridgeEnv.window.fire('keydown', { key: 'j', ctrlKey: true }).defaultPrevented, true);
  bridgeEnv.window.fire('message', { source: parent, origin: bridgeEnv.location.origin,
    data: { channel: 'comfygallery-host', type: 'minimized' } });
  assert.equal(pauses, 1, 'minimizing pauses video playback');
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

  // Moving between video children must not look like leaving the whole slot.
  const videoA = new Element('video');
  const videoB = new Element('video');
  let hit = videoA, leftFor, receivedDrop = false;
  bridgeEnv.document.elementFromPoint = () => hit;
  videoA.addEventListener('dragleave', (event) => { leftFor = event.relatedTarget; });
  videoB.addEventListener('drop', () => { receivedDrop = true; });
  const route = (type) => bridgeEnv.window.fire('message', {
    source: parent, origin: bridgeEnv.location.origin,
    data: { channel: 'comfygallery-host', type, x: 50, y: 50 },
  });
  route('drag-over');
  hit = videoB;
  route('drag-over');
  assert.equal(leftFor, videoB, 'dragleave identifies the next child for containment checks');
  route('drag-drop');
  assert.equal(receivedDrop, true);
  hit = null;
  route('drag-over');
  route('drag-finish');

  const dropEnv = environment();
  installFileDragMocks(dropEnv);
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
  const usedFiles = [];
  const node = {
    onDragOver: ({ dataTransfer }) => dataTransfer.files.every((file) => file.type === 'image/png'),
    async onDragDrop({ dataTransfer }) { usedFiles.push(...dataTransfer.files); return true; },
  };
  dropEnv.app.canvas.graph = {
    getNodeOnPos: (x, y) => x === 25 && y === 50 ? node : null,
    getNodeById: (id) => id === '123' ? node : null,
  };
  dropEnv.fetch = async (url) => {
    requests.push(String(url));
    return { ok: true, blob: async () => new Blob(['synthetic'], { type: 'image/png' }), json: async () => workflow };
  };
  dropEnv.window.fire('drop', { target: canvas, dataTransfer: uri });
  await settle();
  assert.equal(usedFiles[0].name, item.name);
  assert.equal(await usedFiles[0].text(), 'synthetic');
  assert.equal(loads.length, 2, 'the native node drop takes precedence over workflow metadata');
  assert.match(requests.at(-1), /\/api\/file\?/);
  const vueNode = new Element('div');
  vueNode.dataset.nodeId = '123';
  vueNode.closest = (selector) => selector === '.lg-node[data-node-id]' ? vueNode : null;
  await new Promise((resolve, reject) => dropEnv.window.fire('comfygallery-import', { detail: {
    items: [item], point: { x: 100, y: 150, target: vueNode }, resolve, reject,
  } }));
  assert.equal(usedFiles.length, 2, 'the desktop bridge reaches the Vue node handler too');
  node.onDragDrop = async () => false;
  dropEnv.window.fire('drop', { target: canvas, dataTransfer: uri });
  await settle();
  assert.equal(loads.length, 3, 'a declined node drop retains the usual Gallery fallback');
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
  const grid = load('ui/js/grid.js', gridEnv, ['mediaAspect', 'learnVideoAspect']);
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
  const progress = load('web/gallery_progress.js', progressEnv, ['subscribeGalleryProgress']);
  let status;
  const unsubscribe = progress.subscribeGalleryProgress((next) => { status = next; });
  assert.equal(status.text, '');
  progressEnv.api.fire('execution_start', { detail: { prompt_id: 'run1' } });
  assert.equal(status.percent, null);
  progressEnv.api.fire('progress', { detail: { prompt_id: 'run1', node: '1', value: 4, max: 20 } });
  await settle(); // An older /queue snapshot must not clear the newer progress.
  assert.match(status.text, /KSampler.*4\/20.*20%/);
  assert.equal(status.percent, 20);
  progressEnv.api.fire('execution_error', { detail: { prompt_id: 'run1', exception_message: 'Out of memory' } });
  progressEnv.api.fire('executing', { detail: null });
  assert.match(status.text, /Out of memory/);
  progressEnv.api.fire('execution_start', { detail: { prompt_id: 'run2' } });
  progressEnv.api.fire('progress', { detail: { prompt_id: 'run2', node: '1', value: 2, max: 10 } });
  assert.equal(status.error, false);
  progressEnv.api.fire('execution_interrupted', { detail: { prompt_id: 'run2' } });
  assert.equal(status.text, '');
  progressEnv.api.fire('status', { detail: { exec_info: { queue_remaining: 2 } } });
  assert.equal(status.text, 'Queue 2');
  progressEnv.api.fire('status', { detail: { exec_info: { queue_remaining: 0 } } });
  unsubscribe();
  progressEnv.api.fire('execution_start', { detail: { prompt_id: 'run3' } });
  assert.equal(status.text, ''); // Unsubscribed view stays untouched.
  console.log('PASS: desktop detection, frame trust, resizing, pointer/native drag routes, workflow loading/errors, video ratios, and progress lifecycle.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

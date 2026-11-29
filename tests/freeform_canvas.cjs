// Pure synthetic DOM and pointer events. No server, browser, or media access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

class Events {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, fn, options = {}) {
        const list = this.listeners.get(type) || [];
        const entry = { fn, capture: options.capture };
        list.push(entry); this.listeners.set(type, list);
        options.signal?.addEventListener('abort', () => {
            this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item !== entry));
        }, { once: true });
    }
    fire(type, init = {}) {
        const event = { type, target: this, button: 0, pointerId: 1, buttons: 1,
            preventDefault() { this.prevented = true; }, stopPropagation() {},
            stopImmediatePropagation() { this.stopped = true; }, ...init };
        for (const { fn } of [...(this.listeners.get(type) || [])].sort((a, b) => !!b.capture - !!a.capture)) {
            fn(event); if (event.stopped) break;
        }
        return event;
    }
}

const window = new Events();
const body = new Events();
const classes = () => ({ add() {}, remove() {}, toggle() {} });
Object.assign(body, {
    classList: classes(), clientHeight: 600, scrollTop: 0, children: [],
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 600 }),
    setPointerCapture(id) { this.pointer = id; },
    hasPointerCapture(id) { return this.pointer === id; },
    releasePointerCapture() { this.pointer = null; this.fire('lostpointercapture'); },
    appendChild(node) { this.children.push(node); node.remove = () => { this.children = this.children.filter((item) => item !== node); }; },
});
const document = { createElement: () => ({ style: {} }), body };
const env = { assert, window, body, document, AbortController, state: {}, prefs: { wsMode: 'freeform', wsFreeformFit: false },
    itemKey: (item) => item.name, getComputedStyle: () => ({ paddingTop: '0', paddingBottom: '0' }) };

vm.runInNewContext(source('gallery/ui/js/collage.js') + source('gallery/ui/js/workspace.js') + `
    const nodes = [0, 1, 2].map((index) => ({ dataset: { slot: String(index) },
        attrs: {}, classList: { add() {}, remove() {}, toggle() {} },
        style: { left: index * 108 + 'px', top: '0px', width: '100px', height: '200px' },
        setAttribute(key, value) { this.attrs[key] = value; },
        querySelector() { return null; },
        closest(selector) { return selector === '.ws-slot' ? this : null; },
        getBoundingClientRect() {
            const left = parseFloat(this.style.left) * freeformView.scale + freeformView.x;
            const top = parseFloat(this.style.top) * freeformView.scale + freeformView.y;
            const width = parseFloat(this.style.width) * freeformView.scale;
            const height = parseFloat(this.style.height) * freeformView.scale;
            return { left, top, width, height, right: left + width, bottom: top + height };
        },
    }));
    const canvas = { clientWidth: 400, style: {}, querySelectorAll: () => nodes,
        getBoundingClientRect: () => ({ left: freeformView.x, top: freeformView.y }) };
    body.querySelector = () => canvas;
    body.querySelectorAll = () => nodes;
    $ = () => body;
    syncChrome = () => {};
    scheduleFreeform = () => {};
    setPref = (key, value) => { prefs[key] = value; };
    slots = nodes.map((node, index) => ({ a: { name: index + '.png', width: 100, height: 200 }, b: null,
        freeBox: { x: index * 108, y: 0, width: 100, height: 200 } }));
    isOpen = true;
    startMediaDrag = (event, items) => { state.dragPayload = { items }; };
    let opened = 0;
    openSlot = () => { opened++; };
    initFreeformCanvas();
    initDragAndDrop();

    body.fire('pointerdown', { target: nodes[0] });
    body.fire('click', { target: nodes[0] });
    assert.equal(opened, 0, 'single click selects without opening viewer');
    assert.equal(nodes[0].attrs['aria-selected'], 'true');
    body.fire('pointerdown', { target: nodes[1], ctrlKey: true });
    assert.equal(freeformSelection.size, 2);
    body.fire('pointerdown', { target: nodes[1], shiftKey: true });
    assert.equal(freeformSelection.size, 1, 'modifier click toggles selection');
    body.fire('pointerdown', { target: nodes[1], shiftKey: true });
    body.fire('dblclick', { target: nodes[0] });
    assert.equal(opened, 1, 'double click opens viewer');

    const drag = () => body.fire('dragstart', { target: nodes[0], clientX: 50, clientY: 100, dataTransfer: {} });
    drag();
    assert.deepEqual(state.dragPayload.workspaceSlots, [0, 1]);
    assert.equal(state.dragPayload.items.length, 2, 'external drag payload contains all selected images');
    const drop = { clientX: 53, clientY: 311, dataTransfer: {} };
    body.fire('dragover', drop);
    assert.equal(nodes[0].style.top, '208px');
    assert.equal(nodes[1].style.top, '208px', 'selection previews together before release');
    assert.equal(slots[1].freeBox.x - slots[0].freeBox.x, 108, 'group spacing is preserved');
    body.fire('dragend');
    assert.equal(slots[0].freeBox.y, 0, 'cancellation restores the entire selection');
    drag(); body.fire('drop', drop); body.fire('dragend');
    assert.equal(slots[0].freeBox.y, 208);
    assert.equal(slots[1].freeBox.y, 208, 'release commits the entire selection');

    const saved = JSON.stringify(slots.map((slot) => slot.freeBox));
    const anchor = { x: 150, y: 120 };
    const zoom = body.fire('wheel', { clientX: anchor.x, clientY: anchor.y, deltaY: 100, deltaMode: 0 });
    assert.equal(zoom.prevented, true);
    assert.ok(freeformView.scale < 1);
    assert.ok(Math.abs((anchor.x - freeformView.x) / freeformView.scale - anchor.x) < 1e-9);
    assert.ok(Math.abs((anchor.y - freeformView.y) / freeformView.scale - anchor.y) < 1e-9);
    assert.equal(JSON.stringify(slots.map((slot) => slot.freeBox)), saved, 'zoom changes only the camera');
    const beforePan = { ...freeformView };
    body.fire('pointerdown', { clientX: 350, clientY: 500 });
    window.fire('pointermove', { clientX: 380, clientY: 520 });
    assert.equal(freeformView.x, beforePan.x + 30);
    assert.equal(freeformView.y, beforePan.y + 20);
    window.fire('pointerup');
    assert.equal(freeformSelection.size, 2, 'panning preserves selection');
    assert.equal(cancelCanvasGesture, null);
    assert.equal(body.pointer, null);

    const selectedBox = nodes[2].getBoundingClientRect();
    body.fire('pointerdown', { clientX: selectedBox.left - 2, clientY: selectedBox.top - 2, ctrlKey: true });
    window.fire('pointermove', { clientX: selectedBox.right + 2, clientY: selectedBox.bottom + 2 });
    assert.deepEqual([...freeformSelection], [slots[2]], 'box selection uses zoomed and panned screen coordinates');
    assert.equal(body.children.length, 1, 'selection rectangle is visible while held');
    window.fire('pointerup');
    assert.equal(body.children.length, 0);
    assert.equal(freeformSelection.size, 1);
    body.fire('pointerdown', { clientX: 0, clientY: 0, ctrlKey: true });
    window.fire('pointermove', { clientX: 400, clientY: 600 });
    assert.equal(freeformSelection.size, 3);
    window.fire('keydown', { key: 'Escape' });
    assert.deepEqual([...freeformSelection], [slots[2]], 'Escape restores pre-marquee selection');
    assert.equal(body.children.length, 0);

    const panSnapshot = { ...freeformView };
    body.fire('pointerdown', { clientX: 350, clientY: 500 });
    window.fire('pointermove', { clientX: 300, clientY: 450 });
    window.fire('pointercancel');
    assert.deepEqual(freeformView, panSnapshot, 'pointer cancellation restores the camera');
    body.fire('pointerdown', { clientX: 350, clientY: 500 });
    window.fire('pointerup');
    assert.equal(freeformSelection.size, 0, 'click on empty canvas clears selection');

    // A group drag after zoom and pan moves by screen distance / zoom.
    body.fire('pointerdown', { target: nodes[0] });
    body.fire('pointerdown', { target: nodes[1], ctrlKey: true });
    const grab = nodes[0].getBoundingClientRect();
    body.fire('dragstart', { target: nodes[0], clientX: grab.left + 25, clientY: grab.top + 25, dataTransfer: {} });
    const originalY = slots[0].freeBox.y;
    body.fire('drop', { clientX: grab.left + 25, clientY: grab.top + 25 + 80, dataTransfer: {} });
    assert.ok(Math.abs(slots[0].freeBox.y - originalY - 80 / freeformView.scale) < 1e-8);
    body.fire('dragend');
    const fittedView = { scale: 1, x: 0, y: 0 };
    for (let i = 0; i < 100; i++) Object.assign(fittedView, zoomFreeform(fittedView, { x: 100, y: 100 }, 200));
    assert.equal(fittedView.scale, .1);
    for (let i = 0; i < 100; i++) Object.assign(fittedView, zoomFreeform(fittedView, { x: 100, y: 100 }, -200));
    assert.equal(fittedView.scale, 8);
    prefs.wsMode = 'grid';
    assert.equal(body.fire('wheel', { deltaY: 100 }).prevented, undefined, 'normal Multi-View keeps normal scrolling');
`, env);
console.log('PASS: Freeform anchored wheel zoom, pan, click/modifier/marquee selection, group drag, cancellation, and viewer access.');

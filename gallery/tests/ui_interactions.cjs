// Synthetic checks only: no browser, server, network, or user media.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const moduleBody = (file) => source(file).replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

async function main() {
    for (const file of ['workspace', 'grid', 'lightbox', 'drag', 'collage', 'state', 'host', 'thumbnail_menu']) {
        const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
            input: source(`ui/js/${file}.js`), encoding: 'utf8',
        });
        assert.equal(result.status, 0, result.stderr);
    }

    await vm.runInNewContext(moduleBody('ui/js/workspace.js') + `
    (async () => {
        const a = { name: 'a.png', kind: 'image' };
        const b = { name: 'b.png', kind: 'image' };
        const c = { name: 'c.png', kind: 'image' };
        slots = [{ a, b: null, split: .5 }, { a: null, b: null, split: .5 }, { a: b, b: c, split: .3 }];
        let opened;
        openLightbox = (index, items) => { opened = { index, items }; };
        openSlot(2, true);
        assert.equal(opened.index, 2);
        assert.deepEqual(opened.items, [a, b, c]);
        openSlot(0);
        assert.equal(opened.index, 0);

        const compare = slotHtml({ a, b, split: .5 }, -1, { isCompareStage: true });
        assert.ok(!compare.includes('ws-slot-controls'));
        assert.ok(compare.includes('tag-a">A</span>'));
        assert.ok(compare.includes('tag-b">B</span>'));
        assert.ok(compare.includes('data-visible="A/B"'));
        assert.equal(wipeLabel(.8), 'A');
        assert.equal(wipeLabel(.2), 'B');
        const onlyB = slotHtml({ a: null, b, split: .5 }, -1, { isCompareStage: true });
        assert.ok(onlyB.includes('ws-layer-only-b'));
        assert.ok(!onlyB.includes('ws-slot-empty'));
        assert.ok(!slotHtml({ a, b: null, split: .5 }, 0).includes('data-action="open"'));

        const handlers = {};
        const classes = new Set();
        const node = {
            setAttribute() {},
            addEventListener(type, fn) { handlers[type] = fn; },
            querySelectorAll() { return []; },
            classList: {
                toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
                remove(name) { classes.delete(name); },
                contains(name) { return classes.has(name); },
            },
        };
        $ = () => node;
        document.body = node;
        initDragAndDrop();
        render = () => {};
        const drop = (from, to) => {
            state.dragPayload = { workspaceSlot: from, items: [slots[from].a] };
            handlers.drop({ target: { closest: () => ({ dataset: { slot: String(to) } }) }, preventDefault() {} });
        };
        drop(0, 2);
        assert.equal(slots[0].a, b);
        assert.equal(slots[0].b, c);
        assert.equal(slots[0].split, .3);
        assert.equal(slots[2].a, a);
        drop(2, 1);
        assert.equal(slots[1].a, a);
        assert.equal(slots[2].a, null);
        drop(1, 1);
        assert.equal(slots[1].a, a);
        assert.equal(state.dragPayload, null);

        // Two videos dropped on the same half must still complete the pair.
        mode = 'compare';
        const videoA = { name: 'synthetic-a.mp4', kind: 'video' };
        const videoB = { name: 'synthetic-b.mp4', kind: 'video' };
        const compareTarget = {
            dataset: { slot: '-1' }, classList: node.classList,
            closest() { return this; }, querySelector() { return null; },
            getBoundingClientRect() { return { left: 0, width: 100 }; },
        };
        const dropVideo = (item, x) => {
            state.dragPayload = { items: [item] };
            handlers.drop({ target: compareTarget, clientX: x, preventDefault() {} });
        };
        for (const x of [20, 80]) {
            compareSlot = { a: null, b: null, split: .5 };
            dropVideo(videoA, x);
            assert.equal(compareDropSide(compareSlot, x > 50, true), x < 50,
                'hover points to the vacant side');
            dropVideo(videoB, x);
            assert.ok(compareSlot.a && compareSlot.b);
            assert.ok(slotHtml(compareSlot, -1, { isCompareStage: true }).includes('data-wipe'));
            dropVideo(c, x);
            assert.equal(x > 50 ? compareSlot.b : compareSlot.a, c,
                'once full, the hovered side can be replaced');
        }
        mode = 'multi';

        // Freeform insertions move a whole panel, including a comparison pair.
        slots = [{ a, b: null, split: .5 }, { a: b, b: c, split: .3 }];
        insertFreeform({ workspaceSlot: 0 }, 1, true);
        assert.equal(slots[0].a, b);
        assert.equal(slots[0].b, c);
        assert.equal(slots[1].a, a);
        insertFreeform({ items: [c] }, 1);
        assert.deepEqual(slots.map((slot) => slot.a), [b, c, a]);
        ensureSlotCount(2);
        assert.equal(slots.length, 3, 'smaller grids must preserve occupied panels');
        setPref = (key, value) => { prefs[key] = value; };
        setMultiMode('freeform');
        assert.equal(isFreeform(), true);
        setMode('compare');
        assert.equal(isFreeform(), false);
        setMode('multi');
        assert.equal(isFreeform(), true, 'returning from Compare remembers Freeform');
        setMultiMode('grid');
        assert.equal(isFreeform(), false);

        document.documentElement = { async requestFullscreen() { document.fullscreenElement = this; } };
        document.exitFullscreen = async () => { document.fullscreenElement = null; };
        await toggleFullscreen();
        assert.equal(document.fullscreenElement, document.documentElement);
        assert.equal(workspaceFullscreen, true);
        await toggleFullscreen();
        assert.equal(document.fullscreenElement, null);
        assert.equal(workspaceFullscreen, false);
    })();`, {
        assert, state: {}, prefs: { wsMode: 'grid' }, document: {}, api: { fileUrl: (item) => '/' + item.name },
        escapeHtml: (value) => value, setTimeout: () => 1, clearTimeout() {},
    });

    vm.runInNewContext(moduleBody('ui/js/collage.js') + `
        const check = (layout, ratios, width, height = Infinity) => {
            assert.equal(layout.boxes.length, ratios.length);
            assert.ok(layout.height <= height + .01);
            for (let i = 0; i < layout.boxes.length; i++) {
                const box = layout.boxes[i];
                assert.ok(box.width > 0 && box.height > 0);
                assert.ok(Math.abs(box.width / box.height - ratios[i]) < .0001);
                assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + .01);
                assert.ok(box.y + box.height <= layout.height + .01);
                for (const other of layout.boxes.slice(0, i)) {
                    assert.ok(box.x >= other.x + other.width - .01 || other.x >= box.x + box.width - .01
                        || box.y >= other.y + other.height - .01 || other.y >= box.y + box.height - .01);
                }
            }
        };
        for (const ratios of [[], [1], [.5, 2, 1, .6, 1.8], Array(40).fill(.7), [.05, 20, 1, 2]]) {
            for (const width of [100, 340, 1200]) {
                check(packCollage(ratios, width, 220), ratios, width);
                check(fitCollage(ratios, width, 500), ratios, width, 500);
            }
        }
        assert.ok(packCollage([1, 1, 1, 1, 1, 1], 900, 400).height
            > packCollage([1, 1, 1, 1, 1, 1], 900, 100).height);
        const neighbour = { x: 0, y: 0, width: 100, height: 200 };
        assert.deepEqual(snapFreeform({ x: 3, y: 211, width: 100, height: 200 }, [neighbour], 400),
            { x: 0, y: 208, width: 100, height: 200 });
        assert.equal(snapFreeform({ x: 110, y: 3, width: 100, height: 200 }, [neighbour], 400).x, 108);
        const overlap = snapFreeform({ x: 10, y: 175, width: 100, height: 200 }, [neighbour], 400);
        assert.equal(overlap.y, 208, 'overlap near the bottom resolves below the neighbour');
    `, { assert });

    vm.runInNewContext(moduleBody('ui/js/collage.js') + moduleBody('ui/js/workspace.js') + `
        const handlers = {};
        const classes = { add() {}, remove() {}, toggle() {} };
        const nodes = [0, 1, 2].map((index) => ({ dataset: { slot: String(index) },
            style: { left: (index * 108) + 'px', top: '0px', width: '100px', height: '200px' },
            classList: classes, querySelector() { return null; } }));
        const canvas = { clientWidth: 400, style: {}, querySelectorAll() { return nodes; },
            getBoundingClientRect() { return { left: 0, top: 0 }; } };
        const body = { clientHeight: 600, scrollTop: 0, classList: classes,
            querySelector() { return canvas; }, querySelectorAll() { return nodes; },
            addEventListener(type, handler) { handlers[type] = handler; },
            getBoundingClientRect() { return { left: 0, top: 0, right: 400, bottom: 600 }; } };
        $ = () => body;
        syncChrome = () => {};
        scheduleFreeform = () => {};
        setPref = (key, value) => { prefs[key] = value; };
        slots = nodes.map((node, index) => ({ a: { name: index + '.png', width: 100, height: 200 }, b: null, split: .5 }));
        isOpen = true;
        prefs.wsMode = 'freeform'; prefs.wsFreeformFit = true;
        state.dragPayload = { workspaceSlot: 2, grabOffset: { x: 50, y: 100 } };
        const move = { clientX: 53, clientY: 311, target: { closest() { return null; } }, preventDefault() {} };
        assert.equal(previewFreeform(move), true);
        assert.equal(nodes[2].style.top, '208px', 'preview updates the actual panel before mouse release');
        assert.equal(nodes[2].style.left, '0px');
        assert.equal(prefs.wsFreeformFit, false);
        cancelFreeformPreview();
        assert.equal(prefs.wsFreeformFit, true);
        assert.ok(slots.every((slot) => slot.freeBox === undefined), 'cancel restores the original arrangement');
        // Restore known rendered rectangles before testing a committed drop.
        nodes.forEach((node, index) => Object.assign(node.style, { left: index * 108 + 'px', top: '0px', width: '100px', height: '200px' }));
        previewFreeform(move);
        initDragAndDrop();
        handlers.drop(move);
        handlers.dragend();
        assert.equal(slots[2].freeBox.y, 208, 'dragend preserves a committed placement below a neighbour');
        const saved = JSON.stringify(slots.map((slot) => slot.freeBox));
        toggleFreeformFit();
        assert.equal(prefs.wsFreeformFit, true);
        layoutFreeform();
        toggleFreeformFit();
        assert.equal(prefs.wsFreeformFit, false);
        assert.equal(JSON.stringify(slots.map((slot) => slot.freeBox)), saved, 'Fit preserves the arrangement');
    `, { assert, state: {}, prefs: {}, itemKey: (item) => item.name,
        getComputedStyle: () => ({ paddingTop: '0', paddingBottom: '0' }) });

    vm.runInNewContext(moduleBody('ui/js/state.js') + `
        assert.equal(prefs.layout, 'masonry');
        assert.equal(prefs.wsMode, 'grid');
        loadPrefs();
        assert.equal(prefs.layout, 'masonry');
        setPref('wsMode', 'freeform');
        setPref('layout', 'grid');
        prefs.wsMode = 'grid';
        prefs.layout = 'masonry';
        loadPrefs();
        assert.equal(prefs.wsMode, 'freeform');
        assert.equal(prefs.layout, 'grid', 'explicit choices survive after the default migration');
    `, {
        assert,
        localStorage: {
            value: JSON.stringify({ layout: 'grid' }),
            getItem() { return this.value; },
            setItem(key, value) { this.value = value; },
        },
    });

    vm.runInNewContext(moduleBody('ui/js/grid.js') + `
        const cards = [1, .5, 2, 1, 1, .75].map((aspect) => ({
            dataset: { aspect },
            style: { removeProperty(key) { delete this[key === 'grid-column' ? 'gridColumn' : 'gridRow']; } },
        }));
        const grid = { clientWidth: 624, children: cards };
        $ = () => grid;
        layoutMasonry();
        assert.deepEqual(cards.slice(0, 3).map((card) => card.style.gridColumn), ['1', '2', '3']);
        assert.equal(cards[3].style.gridColumn, '3');
        const tops = cards.map((card) => Number(card.style.gridRow.split(' / ')[0]));
        assert.deepEqual(tops, [...tops].sort((a, b) => a - b));
        const positions = cards.map((card) => card.style.gridRow);
        layoutMasonry();
        assert.deepEqual(cards.map((card) => card.style.gridRow), positions);
        grid.clientWidth = 180;
        layoutMasonry();
        assert.ok(cards.every((card) => card.style.gridColumn === '1'));
        prefs.layout = 'grid';
        layoutMasonry();
        assert.ok(cards.every((card) => !card.style.gridRow && !card.style.gridColumn));
    `, { assert, prefs: { layout: 'masonry', thumbSize: 200 } });

    vm.runInNewContext(moduleBody('ui/js/lightbox.js') + `
        el.wrap = { style: {} }; el.stage = { style: {} }; el.zoomLevel = {};
        el.title = {}; el.counter = {}; el.image = {}; el.video = {}; el.videoControls = {};
        el.root = {};
        stopVideo = () => {}; stopSlideshow = () => {};
        preloadNeighbors = () => {}; renderInfoPanel = () => {};
        list = [{ name: 'a.png', kind: 'image' }, { name: 'b.png', kind: 'image' }];
        index = 0; zoom = { scale: 2, x: 30, y: -20 }; rotation = 90;
        navigate(1);
        assert.equal(index, 1);
        assert.equal(zoom.scale, 2);
        assert.equal(zoom.x, 30);
        assert.equal(rotation, 90);
        let exits = 0;
        document.exitFullscreen = () => { exits++; return Promise.resolve(); };
        document.fullscreenElement = {};
        isOpen = true; closeLightbox();
        assert.equal(exits, 0);
        document.fullscreenElement = el.root;
        isOpen = true; closeLightbox();
        assert.equal(exits, 1);
    `, { assert, api: { fileUrl: () => '/synthetic.png' }, document: { body: { style: {}, removeAttribute() {} } }, clearTimeout() {} });
    await vm.runInNewContext(moduleBody('ui/js/lightbox.js') + `
    (async () => {
        el.info = { classList: { toggle() {} } };
        el.infoName = {}; el.metaFile = {}; el.metaMatches = {};
        el.metaGen = { querySelectorAll: () => [], querySelector: () => null };
        list = [{ name: 'synthetic.png', path: 'synthetic.png', category: 'output', ext: '.png' }];
        index = 0;
        api.getMetadata = async () => { throw Error('unavailable'); };
        await renderInfoPanel(list[0]);
        assert.ok(el.metaGen.innerHTML.includes('Couldn’t read generation metadata.'));

        api.getMetadata = async () => ({ has_prompt: false, has_workflow: false });
        await renderInfoPanel(list[0]);
        assert.ok(el.metaGen.innerHTML.includes('No generation metadata embedded in this file.'));

        metaCache.clear();
        api.getMetadata = async () => ({
            has_prompt: true, has_workflow: true, prompt: '<synthetic>',
            negative_prompt_unresolved: true,
        });
        await renderInfoPanel(list[0]);
        assert.ok(el.metaGen.innerHTML.includes('<pre>&lt;synthetic&gt;</pre>'));
        assert.ok(el.metaGen.innerHTML.includes('data-copy="prompt"'));
        assert.ok(el.metaGen.innerHTML.includes('<h4>Negative prompt</h4><div class="meta-empty">Couldn’t resolve'));
        assert.ok(!el.metaGen.innerHTML.includes('data-copy="negative"'));
        assert.ok(el.metaGen.innerHTML.includes('data-workflow'));

        metaCache.clear();
        api.getMetadata = async () => ({ has_workflow: true, prompt_unresolved: true });
        await renderInfoPanel(list[0]);
        assert.ok(el.metaGen.innerHTML.includes('<h4>Prompt</h4><div class="meta-empty">Couldn’t resolve'));
        assert.ok(!el.metaGen.innerHTML.includes('<h4>Negative prompt</h4>'));
    })();`, {
        assert, api: {}, document: { body: { hasAttribute: () => true } },
        itemKey: (item) => item.path, escapeHtml: (text) => text.replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    });
    console.log('PASS: collage packing/fit, Freeform reorder and preferences, gallery default migration, viewer scope, panel swaps/moves, Compare controls, fullscreen, masonry, retained transforms, and prompt metadata states.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

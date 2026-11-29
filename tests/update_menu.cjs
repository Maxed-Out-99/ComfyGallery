// Isolated menu/API checks; never contacts a running Gallery or repository.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = (file) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

async function main() {
    const button = { disabled: false, textContent: 'Update' };
    const dropdown = { hidden: false };
    const notices = [];
    let requests = 0, finish;
    const context = vm.createContext({
        $: (selector) => selector === '#menu-update' ? button : dropdown,
        toast: (...args) => notices.push(args),
        api: { updateGallery: () => { requests++; return new Promise((resolve) => { finish = resolve; }); } },
    });
    vm.runInContext(source('gallery/ui/js/toolbar.js'), context);
    const pending = context.updateGallery();
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, 'Updating…');
    assert.equal(dropdown.hidden, true);
    await context.updateGallery();
    assert.equal(requests, 1, 'double clicks do not start concurrent updates');
    finish({ status: 'current', message: "You're up to date." });
    await pending;
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, 'Update');
    context.api.updateGallery = async () => { throw new Error('Local changes; nothing overwritten.'); };
    await context.updateGallery();
    assert.equal(button.disabled, false);
    assert.equal(notices.at(-1)[0], 'Local changes; nothing overwritten.');
    context.api.updateGallery = async () => ({ status: 'updated', message: 'Restart ComfyUI to finish.' });
    await context.updateGallery();
    assert.equal(button.disabled, true);
    assert.match(button.textContent, /restart/);
    assert.equal(button.title, 'Restart ComfyUI to finish.');

    let request;
    const api = vm.createContext({ fetch: async (url, options) => {
        request = { url, options };
        return { ok: true, json: async () => ({ status: 'current' }) };
    } });
    vm.runInContext(source('gallery/ui/js/api.js'), api);
    await api.updateGallery();
    assert.equal(request.url, '/api/update');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['X-ComfyGallery-Update'], '1');
    api.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: 'Local edits exist.' }) });
    await assert.rejects(api.updateGallery(), /Local edits exist/);
    api.fetch = async () => ({ ok: true, json: async () => ({}) });
    await assert.rejects(api.updateGallery(), /Unexpected update response/);
    console.log('PASS: Update menu busy/success/failure states, duplicate clicks, and API request/error handling.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

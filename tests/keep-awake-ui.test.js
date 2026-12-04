const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

// The keep-awake switches in the UI: the session header's menu item (only for a session running in
// a CM terminal, ticked when on) and the Task Board checkbox in CM Settings.

const harness = { els: {}, calls: [], responses: {}, toasts: [] };

function el(id) {
  if (!harness.els[id]) harness.els[id] = { id, value: '', checked: false, textContent: '', style: { display: 'none' }, dataset: {}, classList: { toggle() {}, remove() {} } };
  return harness.els[id];
}

async function api(url, opts) {
  // JSON round trip: the body comes from the sandbox's realm
  harness.calls.push(JSON.parse(JSON.stringify([url, opts ? opts.method : 'GET', opts ? opts.body : null])));
  const r = harness.responses[`${opts ? opts.method : 'GET'} ${url}`];
  if (r instanceof Error) throw r;
  return r || {};
}

function sandbox(file, name) {
  const context = vm.createContext({
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      addEventListener: () => {},
      getElementById: id => el(id),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    setInterval: () => 0,
    clearInterval: () => {},
    api,
    escapeHtml: s => String(s),
    escapeAttr: s => String(s),
    debounce: fn => fn,
    toast: (msg, kind) => harness.toasts.push([msg, kind]),
    App: { navigate: () => {}, setHash: () => {} },
  });
  const src = fs.readFileSync(path.join(__dirname, '../public/js', file), 'utf-8');
  vm.runInContext(src + `\nglobalThis._mod = ${name};`, context);
  return context._mod;
}

const Sessions = sandbox('sessions.js', 'Sessions');
const ManagerSettings = sandbox('manager-settings.js', 'ManagerSettings');
const URL = '/api/projects/proj/sessions/s1/keep-awake';
const item = () => el('session-detail-keep-awake');

beforeEach(() => {
  harness.els = {};
  harness.calls = [];
  harness.responses = {};
  harness.toasts = [];
  Sessions.detailState = { slug: 'proj', sessionId: 's1' };
});

test('the menu item is hidden for a session that does not run in a CM terminal', async () => {
  harness.responses[`GET ${URL}`] = new Error('This session does not run in a CM terminal');
  await Sessions.syncKeepAwakeItem();
  assert.strictEqual(item().style.display, 'none');
});

test('the menu item shows for a CM terminal session and is ticked when on', async () => {
  harness.responses[`GET ${URL}`] = { on: false };
  await Sessions.syncKeepAwakeItem();
  assert.strictEqual(item().style.display, '');
  assert.strictEqual(item().textContent, 'Keep PC awake while working');

  harness.responses[`GET ${URL}`] = { on: true };
  await Sessions.syncKeepAwakeItem();
  assert.strictEqual(item().textContent, '✓ Keep PC awake while working');
});

test('clicking the menu item flips the switch', async () => {
  harness.responses[`GET ${URL}`] = { on: false };
  await Sessions.syncKeepAwakeItem();
  await Sessions.toggleKeepAwake();
  assert.deepStrictEqual(harness.calls.find(c => c[1] === 'PUT'), [URL, 'PUT', { on: true }]);

  harness.calls = [];
  harness.responses[`GET ${URL}`] = { on: true };
  await Sessions.syncKeepAwakeItem();
  await Sessions.toggleKeepAwake();
  assert.deepStrictEqual(harness.calls.find(c => c[1] === 'PUT'), [URL, 'PUT', { on: false }]);
});

test('CM Settings loads and saves the Task Board keep-awake switch', async () => {
  harness.responses['GET /api/task-board/settings'] = { maxParallel: 3, keepAwake: true };
  el('board-max-parallel');
  await ManagerSettings.loadMaxParallel();
  assert.strictEqual(el('board-keep-awake').checked, true);

  await ManagerSettings.saveBoardKeepAwake(false);
  assert.deepStrictEqual(harness.calls.find(c => c[1] === 'PUT'), ['/api/task-board/settings', 'PUT', { keepAwake: false }]);
});

test('a failed save shows the error and reloads the switch', async () => {
  harness.responses['PUT /api/task-board/settings'] = new Error('boom');
  harness.responses['GET /api/task-board/settings'] = { maxParallel: 3, keepAwake: false };
  el('board-max-parallel');
  el('board-keep-awake').checked = true;
  await ManagerSettings.saveBoardKeepAwake(true);
  await new Promise(r => setImmediate(r));
  assert.deepStrictEqual(harness.toasts[0], ['boom', 'error']);
  assert.strictEqual(el('board-keep-awake').checked, false);
});

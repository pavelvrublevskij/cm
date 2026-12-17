const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const escapeHtml = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decodeName = slug => slug.replace(/^[A-Za-z]--/, '').split('-').filter(Boolean).slice(-2).join('/');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', name), 'utf-8');
const context = vm.createContext({ escapeHtml, escapeAttr: escapeHtml, decodeName });
vm.runInContext(read('worktree-changes.js') + '\n' + read('task-board-flow.js') + '\n' + read('task-board.js') + '\nglobalThis._TaskBoard = TaskBoard; globalThis._Flow = TaskBoardFlow;', context);
const TaskBoard = context._TaskBoard;
const Flow = context._Flow;
const plain = v => JSON.parse(JSON.stringify(v));

const BOARD = {
  projects: { 'C--work-zeta': { parallel: true }, 'C--work-alpha': { parallel: false } },
  cards: [
    { id: '1', title: 'Zeta <task>', notes: 'first line\nsecond', project: 'C--work-zeta', column: 'todo', closed: false },
    { id: '2', title: '', notes: 'ABC-7 vibe idea\nmore', project: 'C--work-alpha', column: 'ready', closed: false },
    { id: '3', title: 'Stopped', notes: '', project: 'C--work-zeta', column: 'todo', closed: true }
  ]
};

test('one lane per project, sorted by name', () => {
  assert.deepStrictEqual(Array.from(TaskBoard.laneKeys(BOARD)), ['C--work-alpha', 'C--work-zeta']);
});

test('an empty board says how to start', () => {
  assert.match(TaskBoard.html({ cards: [], projects: {} }, []), /No tickets yet\. Add a project lane to start\./);
});

test('the board header has no New ticket button (lanes have + Ticket)', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf-8');
  assert.doesNotMatch(index, /task-board-new-btn/);
});

test('every lane has the fixed columns around its workflow', () => {
  const ids = Array.from(TaskBoard.laneColumns(BOARD, 'C--work-zeta'), c => c.id);
  assert.deepStrictEqual(ids, ['todo', 'ready', '', 'finalize', 'done']);
  const staged = { projects: { p: { stages: [{ id: 'plan', title: 'Plan' }, { id: 'impl', title: 'Implement' }] } } };
  assert.deepStrictEqual(Array.from(TaskBoard.laneColumns(staged, 'p'), c => c.id), ['todo', 'ready', 'plan', 'impl', 'finalize', 'done']);
});

test('only ToDo ↔ Ready and Done → ToDo are manual moves', () => {
  assert.ok(TaskBoard.canMove({ column: 'todo' }, 'ready'));
  assert.ok(TaskBoard.canMove({ column: 'ready' }, 'todo'));
  assert.ok(!TaskBoard.canMove({ column: 's-b' }, 'done'));
  assert.ok(TaskBoard.canMove({ column: 'done' }, 'done'));
  assert.ok(!TaskBoard.canMove({ column: 'todo' }, 'done'));
  assert.ok(TaskBoard.canMove({ column: 'done' }, 'todo'));
  assert.ok(!TaskBoard.canMove({ column: 'done' }, 'ready'));
  assert.ok(!TaskBoard.canMove({ column: 'ready' }, 'done'));
});

test('the board renders chips, lanes, escaped cards and the closed badge', () => {
  const html = TaskBoard.html(BOARD, []);
  assert.strictEqual((html.match(/class="tb-lane"/g) || []).length, 2);
  assert.match(html, /Zeta &lt;task&gt;/);
  assert.match(html, /first line</);
  assert.ok(!html.includes('second'));
  assert.match(html, /tb-badge--closed" title="">closed/);
  assert.match(html, /No workflow yet/);
  assert.strictEqual((html.match(/\+ Ticket/g) || []).length, 2);
});

test('every lane has a Parallel checkbox reflecting the lane setting', () => {
  const html = TaskBoard.html(BOARD, []);
  assert.strictEqual((html.match(/tb-parallel/g) || []).length, 2);
  assert.match(html, /<input type="checkbox" checked onchange="TaskBoard.setParallel\('C--work-zeta'/);
});

test('an empty project lane can be removed, a lane with cards cannot', () => {
  const html = TaskBoard.html({ projects: Object.assign({ 'C--work-empty': { parallel: false } }, BOARD.projects), cards: BOARD.cards }, []);
  assert.match(html, /TaskBoard.removeLane\('C--work-empty'\)/);
  assert.ok(!html.includes("TaskBoard.removeLane('C--work-alpha')"));
  assert.ok(!html.includes("TaskBoard.removeLane('C--work-zeta')"));
});

test('hidden lanes are left out and their chip is inactive', () => {
  const html = TaskBoard.html(BOARD, ['C--work-zeta']);
  assert.strictEqual((html.match(/class="tb-lane"/g) || []).length, 1);
  assert.ok(!html.includes('Zeta &lt;task&gt;'));
  assert.match(html, /class="tb-chip" onclick="TaskBoard.toggleLaneVisible\('C--work-zeta'\)"/);
});

test('a card without a title shows the first description line as its heading', () => {
  const html = TaskBoard.cardHtml({ id: 'x', title: '', notes: 'ABC-7 vibe idea\nmore detail\nhidden', column: 'todo' });
  assert.match(html, /tb-card-title" title="ABC-7 vibe idea">ABC-7 vibe idea</);
  assert.match(html, /tb-card-notes">more detail</);
  assert.ok(!html.includes('hidden'));
});

test('full-view card title and run message are clamped to two lines so cards share a max height', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf-8');
  for (const sel of ['tb-card-title', 'tb-card-run']) {
    const rule = css.match(new RegExp(`\\n\\.${sel}\\s*\\{([^}]*)\\}`))[1];
    assert.match(rule, /-webkit-line-clamp:\s*2;/);
    assert.match(rule, /overflow:\s*hidden;/);
  }
});

const STAGED = {
  projects: { p: { parallel: false, stages: [{ id: 's-a', title: 'Plan' }, { id: 's-b', title: 'Build' }, { id: 's-c', title: 'Review' }] } },
  cards: [{ id: 'w', title: 'Working', notes: '', project: 'p', column: 's-b', closed: false }],
  status: { p: { skillsChanged: true, missing: ['s-a'] } }
};

test('compact mode folds the stages into one In progress column', () => {
  assert.deepStrictEqual(Array.from(TaskBoard.laneColumns(STAGED, 'p', true), c => c.title), ['ToDo', 'Ready', 'In progress', 'Finalize', 'Done']);
  assert.match(TaskBoard.html(STAGED, [], true), /In progress <span class="tb-col-count">1</);
});

test('compact is the default until it is switched off', () => {
  const store = {};
  context.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } };
  assert.strictEqual(TaskBoard.compact(), true);
  store[TaskBoard.COMPACT_KEY] = '0';
  assert.strictEqual(TaskBoard.compact(), false);
  store[TaskBoard.COMPACT_KEY] = '1';
  assert.strictEqual(TaskBoard.compact(), true);
  delete context.localStorage;
});

test('full mode shows one column per stage and no step bar', () => {
  const html = TaskBoard.html(STAGED, [], false);
  assert.match(html, /data-column="s-b"/);
  assert.match(html, /Build <span class="tb-col-count">1</);
  assert.ok(!html.includes('tb-steps'));
});

test('a lane shows its workflow button and skill flags', () => {
  const html = TaskBoard.html(STAGED, [], false);
  assert.match(html, /TaskBoard.openWorkflow\('p'\)">Workflow · 3</);
  assert.match(html, /Missing skill/);
  assert.match(html, /Skills changed/);
  const plain = TaskBoard.html(BOARD, [], false);
  assert.match(plain, /Set up/);
  assert.ok(!plain.includes('Skills changed'));
});

const WF = {
  slug: 'p',
  stages: [
    { id: 's-a', title: 'Plan', type: 'skill', ref: 'gone-skill', prompt: '' },
    { id: 's-b', title: 'Do <it>', type: 'prompt', ref: '', prompt: 'Implement it' }
  ],
  available: [
    { kind: 'skill', name: 'writing-plans', source: 'project' },
    { kind: 'agent', name: 'tester', source: 'global' }
  ],
  recommended: [{ title: 'Plan', type: 'skill', ref: 'writing-plans', prompt: '' }],
  missing: ['s-a'],
  skillsChanged: true,
  diff: false
};
Flow.prepare(WF);

test('the workflow editor has the general rule as an editable text, saved with the stages', async () => {
  const html = TaskBoard.workflowHtml(Object.assign({}, WF, { rule: 'Never <push>.' }));
  assert.match(html, /<textarea id="tb-wf-rule"[^>]*oninput="TaskBoard\._wf\.rule = this\.value">Never &lt;push&gt;\.<\/textarea>/);
  const realApi = context.api, realToast = context.toast, realLoad = TaskBoard.load;
  let sent;
  context.api = async (url, opts) => { sent = opts; };
  context.toast = () => {};
  TaskBoard.load = () => {};
  TaskBoard._wf = Object.assign({}, WF, { rule: 'Push when done' });
  try {
    await TaskBoard.saveWorkflow();
  } finally {
    context.api = realApi; context.toast = realToast; TaskBoard.load = realLoad; TaskBoard._wf = null;
  }
  assert.strictEqual(sent.body.rule, 'Push when done');
});

test('the workflow editor draws Ready, the stages and Done, with arrows between them', () => {
  const html = TaskBoard.workflowHtml(WF);
  assert.match(html, /data-node="ready"/);
  assert.match(html, /data-node="done"/);
  assert.strictEqual((html.match(/tbf-node--stage/g) || []).length, 2);
  assert.match(html, /Do &lt;it&gt;/);
  assert.match(html, /tbf-node--stage tbf-node--missing" data-node="s-a"/);
  assert.match(html, /data-edge="ready\|start"/);
  assert.match(html, /data-edge="s-a\|next"/);
  assert.match(html, /data-edge="s-b\|next"/);
  assert.match(html, /Compare with recommended/);
  assert.match(html, /Auto-layout/);
});

test('an older workflow gets default arrows along the list and a left-to-right layout', () => {
  const wf = { stages: [{ id: 's-a', title: 'A' }, { id: 's-b', title: 'B' }] };
  Flow.prepare(wf);
  assert.deepStrictEqual(wf.stages.map(s => s.next), ['s-b', 'done']);
  assert.ok(wf.stages[1].pos.x > wf.stages[0].pos.x);
  assert.strictEqual(wf.stages[0].pos.y, wf.stages[1].pos.y);
  const done = Flow.nodes(wf).find(n => n.id === 'done');
  assert.ok(done.x > wf.stages[1].pos.x);
});

test('the stage panel shows type, reference with missing marker, and delete', () => {
  const html = Flow.panelHtml(Object.assign({}, WF, { sel: { node: 's-a' } }));
  assert.match(html, /value="Plan"/);
  assert.match(html, /tb-wf-ref--missing/);
  assert.match(html, /gone-skill \(missing\)/);
  assert.match(html, /writing-plans · project/);
  assert.ok(!html.includes('tester · global'), 'agents are not offered for a skill stage');
  assert.match(html, /Delete stage/);
  assert.strictEqual(Flow.panelHtml(Object.assign({}, WF, { sel: null })), '', 'nothing selected: the panel is empty and hidden');
});

test('the help text lives in the title-bar help icon, not in the side panel', () => {
  const icon = Flow.helpIconHtml();
  assert.match(icon, /^<span class="tbf-help-icon" tabindex="0"[^>]*>\?<span class="tbf-help-pop">/);
  assert.match(icon, /Drag<\/strong> a stage to move it/);
  assert.match(icon, /Ctrl \+ mouse wheel/);
});

test('zoom scales the diagram size and keeps its own coordinates in the viewBox', () => {
  const at100 = Flow.svgHtml(WF, null);
  const [, w, h] = at100.match(/width="(\d+)" height="(\d+)" viewBox="0 0 (?:\d+) (?:\d+)"/);
  assert.match(at100, new RegExp(`viewBox="0 0 ${w} ${h}"`));
  Flow._zoom = 0.5;
  try {
    const at50 = Flow.svgHtml(WF, null);
    assert.match(at50, new RegExp(`width="${Math.round(w * 0.5)}" height="${Math.round(h * 0.5)}" viewBox="0 0 ${w} ${h}"`));
  } finally {
    Flow._zoom = 1;
  }
});

test('zoom stays within 50%–200% and the toolbar shows it with the limits disabled', () => {
  assert.strictEqual(Flow.clampZoom(0.1), 0.5);
  assert.strictEqual(Flow.clampZoom(5), 2);
  assert.strictEqual(Flow.clampZoom(1 + 0.1 + 0.1), 1.2);
  assert.match(TaskBoard.workflowHtml(WF), /tbf-zoom-level"[^>]*>100%</);
  Flow._zoom = 2;
  try {
    const html = Flow.zoomHtml();
    assert.match(html, />200%</);
    assert.match(html, /title="Zoom in" disabled/);
    assert.doesNotMatch(html, /title="Zoom out" disabled/);
  } finally {
    Flow._zoom = 1;
  }
});

test('Ctrl+wheel zooms in proportion to the delta and ignores a zero vertical delta', () => {
  assert.strictEqual(Flow.wheelZoom(1, 0), 1);
  const small = Flow.wheelZoom(1, -3);
  assert.ok(small > 1 && small < 1.02, 'a small pinch step zooms a little, not a whole 10%');
  assert.ok(Flow.wheelZoom(1, 100) < 1);
  assert.strictEqual(Flow.wheelZoom(1.99, -1000), 2);
  assert.strictEqual(Flow.wheelZoom(0.51, 1000), 0.5);
});

/** A fake canvas DOM: a scrollable 400×300 canvas at (100, 50) with a 15px scrollbar, the SVG at its scroll offset. */
function fakeCanvasDom() {
  const listeners = {};
  const winListeners = {};
  const classes = new Set();
  const canvas = {
    scrollLeft: 0, scrollTop: 0, clientLeft: 0, clientTop: 0, clientWidth: 385, clientHeight: 285, innerHTML: '',
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 300 }),
    classList: { add: c => classes.add(c), remove: c => classes.delete(c) },
    addEventListener: (type, fn) => { listeners[type] = fn; }
  };
  const svg = { getBoundingClientRect: () => ({ left: 100 - canvas.scrollLeft, top: 50 - canvas.scrollTop }) };
  const document = {
    getElementById: id => (id === 'tbf-canvas' ? canvas : null),
    querySelector: sel => (sel === '#tbf-canvas svg' ? svg : null)
  };
  const window = {
    addEventListener: (type, fn) => { winListeners[type] = fn; },
    removeEventListener: type => { delete winListeners[type]; }
  };
  return { canvas, classes, listeners, winListeners, document, window };
}

function withDom(fn) {
  const dom = fakeCanvasDom();
  const saved = { document: context.document, window: context.window, wf: TaskBoard._wf };
  Object.assign(context, { document: dom.document, window: dom.window });
  TaskBoard._wf = plain(WF);
  Flow.prepare(TaskBoard._wf);
  TaskBoard._wf.sel = { node: 's-a' };
  Flow._zoom = 1;
  Flow._drag = null;
  try {
    Flow.bind();
    fn(dom);
  } finally {
    Object.assign(context, { document: saved.document, window: saved.window });
    TaskBoard._wf = saved.wf;
    Flow._zoom = 1;
    Flow._drag = null;
  }
}

const press = (x, y, target) => ({ button: 0, clientX: x, clientY: y, target: target || { closest: () => null }, preventDefault() {} });

test('pointer positions are divided by the zoom, so drags land on diagram coordinates', () => withDom(dom => {
  Flow._zoom = 2;
  assert.deepStrictEqual(plain(Flow.point({ clientX: 300, clientY: 250 })), { x: 100, y: 100 });
  dom.canvas.scrollLeft = 40;
  assert.deepStrictEqual(plain(Flow.point({ clientX: 300, clientY: 250 })), { x: 120, y: 100 });
}));

test('zooming keeps the diagram point under the cursor in place', () => withDom(dom => {
  dom.canvas.scrollLeft = 50;
  dom.canvas.scrollTop = 20;
  const before = Flow.point({ clientX: 200, clientY: 150 });
  Flow.setZoom(2, 200, 150);
  assert.strictEqual(Flow._zoom, 2);
  assert.deepStrictEqual(plain(Flow.point({ clientX: 200, clientY: 150 })), plain(before));
  assert.match(dom.canvas.innerHTML, /width="\d+" height="\d+" viewBox/);
}));

test('zoom buttons step to the next whole 10%', () => withDom(() => {
  Flow._zoom = 1.13;
  Flow.zoomBy(1);
  assert.strictEqual(Flow._zoom, 1.2);
  Flow._zoom = 1.13;
  Flow.zoomBy(-1);
  assert.strictEqual(Flow._zoom, 1.1);
  Flow.zoomBy(-1);
  assert.strictEqual(Flow._zoom, 1);
}));

test('a click on empty background clears the selection without scrolling', () => withDom(dom => {
  dom.listeners.pointerdown(press(200, 150));
  assert.ok(dom.classes.has('tbf-canvas--panning'));
  dom.winListeners.pointerup({ clientX: 201, clientY: 150 });
  assert.strictEqual(TaskBoard._wf.sel, null);
  assert.strictEqual(dom.canvas.scrollLeft, 0);
  assert.ok(!dom.classes.has('tbf-canvas--panning'));
}));

test('dragging empty background scrolls the canvas and keeps the selection', () => withDom(dom => {
  dom.canvas.scrollLeft = 100;
  dom.canvas.scrollTop = 80;
  dom.listeners.pointerdown(press(200, 150));
  dom.winListeners.pointermove({ clientX: 170, clientY: 130 });
  assert.strictEqual(dom.canvas.scrollLeft, 130);
  assert.strictEqual(dom.canvas.scrollTop, 100);
  dom.winListeners.pointerup({ clientX: 170, clientY: 130 });
  assert.deepStrictEqual(plain(TaskBoard._wf.sel), { node: 's-a' });
}));

test('zooming during a pan continues the pan from the new scroll position', () => withDom(dom => {
  dom.listeners.pointerdown(press(200, 150));
  dom.winListeners.pointermove({ clientX: 180, clientY: 150 });
  assert.strictEqual(dom.canvas.scrollLeft, 20);
  Flow.setZoom(2, 180, 150);
  const zoomed = dom.canvas.scrollLeft;
  dom.winListeners.pointermove({ clientX: 170, clientY: 150 });
  assert.strictEqual(dom.canvas.scrollLeft, zoomed + 10);
}));

test('a press on the canvas scrollbar is left to the browser', () => withDom(dom => {
  dom.listeners.pointerdown(press(100 + 390, 150));
  dom.listeners.pointerdown(press(200, 50 + 290));
  assert.strictEqual(Flow._drag, null);
  assert.strictEqual(dom.winListeners.pointerup, undefined);
  assert.deepStrictEqual(plain(TaskBoard._wf.sel), { node: 's-a' });
}));

test('switching a stage to Workflow drops its reference and fills the default prompt once', () => {
  const wf = { available: WF.available, stages: [{ id: 's-w', title: 'Deep review', type: 'skill', ref: 'writing-plans', prompt: '' }], sel: { node: 's-w' } };
  TaskBoard._wf = wf;
  const render = Flow.render;
  Flow.render = () => {};
  Flow.setStage('s-w', 'type', 'workflow');
  const s = wf.stages[0];
  assert.deepStrictEqual([s.ref, s.prompt], ['', Flow.WORKFLOW_PROMPT]);
  s.prompt = 'Mine';
  Flow.setStage('s-w', 'type', 'workflow');
  assert.strictEqual(s.prompt, 'Mine');
  const html = Flow.panelHtml(wf);
  assert.match(html, /<option value="workflow" selected>Workflow<\/option>/);
  assert.match(html, /What the workflow should do/);
  assert.ok(!html.includes('writing-plans · project'), 'no skill or agent picker');
  assert.strictEqual(TaskBoard.stageLabel(s), 'workflow: Mine');
  Flow.render = render;
  TaskBoard._wf = null;
});

test('the diff view shows current and recommended stages side by side', () => {
  const html = TaskBoard.workflowHtml(Object.assign({}, WF, { diff: true }));
  assert.match(html, /<h4>Current<\/h4>/);
  assert.match(html, /<h4>Recommended<\/h4>/);
  assert.match(html, /skill: writing-plans/);
  assert.match(html, /Use recommended/);
  assert.match(html, /Keep current/);
});

test('the toolbar has the Saved menu, Export and Import', () => {
  const none = TaskBoard.workflowHtml(WF);
  assert.match(none, />Saved <span class="dd-arrow">/);
  assert.match(none, /No saved workflows/);
  assert.match(none, /TaskBoard.wfSaveAs\(\)/);
  assert.match(none, /TaskBoard.wfExport\(\)"[^>]*>Export</);
  assert.match(none, /id="tb-wf-file"[^>]*onchange="TaskBoard.wfImportFile\(this\)"/);
  const html = TaskBoard.workflowHtml(Object.assign({}, WF, { saved: [{ name: 'Std <x>', stages: [] }, { name: 'Bugfix', stages: [] }] }));
  assert.match(html, />Saved · 2 </);
  assert.match(html, /TaskBoard.wfLoad\(0\)" title="Load into the editor">Std &lt;x&gt;</);
  assert.match(html, /TaskBoard.wfDeleteSaved\(1\)/);
  assert.ok(!html.includes('No saved workflows'));
});

test('the Saved menu marks the saved workflow the stages match, ignoring box positions', () => {
  const copy = WF.stages.map(s => Object.assign({}, s, { pos: { x: 999, y: 999 } }));
  const changed = WF.stages.map((s, i) => Object.assign({}, s, i ? { prompt: 'Other' } : {}));
  const html = TaskBoard.workflowHtml(Object.assign({}, WF, { saved: [{ name: 'Bugfix', stages: [] }, { name: 'Std <x>', stages: copy }] }));
  assert.match(html, />Saved: Std &lt;x&gt; </);
  assert.match(html, /id="tb-wf-saved-menu" data-active="1"/);
  assert.match(html, /tb-wf-saved-row active" aria-current="true">\s*<button[^>]*TaskBoard.wfLoad\(1\)" title="In use">&#10003; Std &lt;x&gt;</);
  assert.strictEqual((html.match(/tb-wf-saved-row active/g) || []).length, 1);
  const none = TaskBoard.workflowHtml(Object.assign({}, WF, { saved: [{ name: 'Std', stages: changed }] }));
  assert.match(none, />Saved · 1 </);
  assert.match(none, /data-active="-1"/);
  assert.ok(!none.includes('tb-wf-saved-row active'));
});

test('export keeps the stage fields and drops editor state', () => {
  const data = plain(TaskBoard.exportData(Object.assign({}, WF, { slug: 'C--work-alpha' })));
  assert.strictEqual(data.name, 'work/alpha');
  assert.deepStrictEqual(Object.keys(data.stages[0]).sort(), ['branches', 'id', 'next', 'pos', 'prompt', 'ref', 'title', 'type']);
  assert.deepStrictEqual(data.stages.map(s => s.title), ['Plan', 'Do <it>']);
});

test('an empty workflow invites Recommend', () => {
  const html = TaskBoard.workflowHtml(Object.assign({}, WF, { stages: [], skillsChanged: false }));
  assert.match(html, /No stages yet/);
  assert.ok(!html.includes('Compare with recommended'));
  assert.ok(!html.includes('data-edge'));
});

test('compact cards are one line: heading, closed badge and stage dots', () => {
  const html = TaskBoard.html(STAGED, [], true);
  assert.match(html, /tb-card tb-card--line" draggable="true" data-id="w"\s/);
  assert.match(html, /tb-line-text">Working</);
  assert.match(html, /tb-line-steps" title="Build \(2\/3\)"/);
  assert.strictEqual((html.match(/class="tb-dot/g) || []).length, 3);
  assert.ok(!html.includes('tb-card-notes'));
  const todo = TaskBoard.cardHtml({ id: 'x', title: '', notes: 'ABC-7 idea\nmore', column: 'todo', closed: true }, null, true);
  assert.match(todo, /tb-line-text">ABC-7 idea</);
  assert.match(todo, /tb-badge--closed/);
  assert.ok(!todo.includes('more'));
  assert.ok(!todo.includes('tb-line-steps'));
});

test('a ticket in the workflow shows its run status, and why it waits', () => {
  const card = { id: 'r', title: 'T', notes: '', project: 'p', column: 's-b', closed: false, run: { status: 'needs_input', message: 'Pick a <db>' } };
  assert.ok(TaskBoard.inWorkflow(card));
  const html = TaskBoard.cardHtml(card, null, false);
  assert.match(html, /tb-badge tb-badge--needs_input" title="Pick a &lt;db&gt;">needs input</);
  assert.match(html, /tb-card-run">Pick a &lt;db&gt;</);
  assert.match(html, /onclick="TaskBoard.openCard\('r'\)"/);
  assert.match(TaskBoard.cardHtml(card, null, true), /needs input</);
  assert.match(TaskBoard.badgeHtml(Object.assign({}, card, { run: { status: 'running' } })), /tb-badge--running" title="">running/);
});

test('background tasks of a running stage show with a spinner and the time elapsed', () => {
  const startedAt = new Date(Date.now() - 65 * 60000).toISOString();
  const card = { id: 'r', title: 'T', notes: '', project: 'p', column: 's-b',
    run: { status: 'running', message: 'full test gate ~40m', tasks: [{ id: 'b1', label: 'Full <test> gate', startedAt }] } };
  const html = TaskBoard.cardHtml(card, null, false);
  assert.match(html, /tb-card-run">full test gate ~40m</);
  assert.match(html, /<div class="tb-card-task" title="Full &lt;test&gt; gate"><span class="spinner"><\/span><span class="tb-card-task-label">Full &lt;test&gt; gate<\/span><span class="tb-card-task-time">1h 5m<\/span>/);
  assert.match(TaskBoard.cardHtml(card, null, true), /tb-line-tasks spinner" title="Full &lt;test&gt; gate · 1h 5m"/);
  assert.ok(!TaskBoard.cardHtml(Object.assign({}, card, { run: Object.assign({}, card.run, { status: 'needs_input' }) }), null, false).includes('tb-card-task'));
  assert.strictEqual(TaskBoard.elapsed(new Date().toISOString()), '<1m');
  assert.strictEqual(TaskBoard.elapsed(new Date(Date.now() - 12 * 60000).toISOString()), '12m');
});

test('no run badge outside the workflow; a closed ticket says why on hover', () => {
  assert.ok(!TaskBoard.inWorkflow({ column: 'done' }));
  assert.strictEqual(TaskBoard.badgeHtml({ column: 'done', run: { status: 'done' } }), '');
  assert.ok(!TaskBoard.badgeHtml({ column: 'ready', readyAt: new Date().toISOString(), run: { status: 'running' } }).includes('running'));
  const closed = TaskBoard.badgeHtml({ column: 'todo', closed: true, run: { status: 'closed', message: 'Session ended: exited (code 1)' } });
  assert.match(closed, /title="Session ended: exited \(code 1\)">closed/);
  assert.ok(!TaskBoard.cardHtml({ id: 'c', title: 'x', notes: '', column: 'todo', closed: true, run: { message: 'gone' } }, null, false).includes('tb-card-run'));
});

test('only ToDo and Done cards have a delete icon, in both card modes', () => {
  for (const compact of [false, true]) {
    for (const column of ['todo', 'done']) {
      const html = TaskBoard.cardHtml({ id: 'd', title: 'x', notes: '', column }, null, compact);
      assert.match(html, /tb-card-delete" draggable="false"/);
      assert.match(html, /event.stopPropagation\(\); TaskBoard.confirmDelete\('d'\)/);
    }
    for (const column of ['ready', 's-b']) {
      assert.ok(!TaskBoard.cardHtml({ id: 'd', title: 'x', notes: '', column }, null, compact).includes('tb-card-delete'));
    }
  }
});

test('a ticket in Ready counts down to its start, then shows queued', () => {
  const t0 = Date.parse('2026-11-11T10:00:00Z');
  const card = { column: 'ready', readyAt: '2026-11-11T10:00:00Z' };
  assert.match(TaskBoard.badgeHtml(card, t0 + 4500, 30000), />starts in 26s</);
  assert.match(TaskBoard.badgeHtml(card, t0 + 31000, 30000), />queued</);
});

test('attention: the toast counts waiting tickets and a waiting session gets its badge', () => {
  assert.strictEqual(TaskBoard.attentionMessage(1), 'Task Board: 1 ticket needs your input');
  assert.strictEqual(TaskBoard.attentionMessage(3), 'Task Board: 3 tickets need your input');
  TaskBoard.attention = [{ id: 'a', sessionId: 's1', status: 'needs_input', message: 'Pick <one>' }];
  assert.strictEqual(TaskBoard.attentionBadgeHtml('s1'), '<span class="tb-badge tb-badge--needs_input" title="Pick &lt;one&gt;">needs input</span>');
  assert.strictEqual(TaskBoard.attentionBadgeHtml('s2'), '');
  TaskBoard.attention = [];
});

test('all done: only when the last running ticket finishes into Done', () => {
  assert.ok(TaskBoard.allDone({ active: 2, done: 1 }, { active: 0, done: 3 }));
  assert.ok(!TaskBoard.allDone(null, { active: 0, done: 3 }), 'not on the first check');
  assert.ok(!TaskBoard.allDone({ active: 1, done: 1 }, { active: 0, done: 1 }), 'stopped, not done');
  assert.ok(!TaskBoard.allDone({ active: 2, done: 1 }, { active: 1, done: 2 }), 'one still running');
  assert.ok(!TaskBoard.allDone({ active: 0, done: 1 }, { active: 0, done: 2 }));
});

test('the session banner names the ticket and its stage', () => {
  const html = TaskBoard.sessionInfoHtml({ title: 'Fix <login>', notes: '', column: 's1', run: { status: 'running' } }, { index: 1, total: 3, title: 'Build' });
  assert.match(html, /<strong>Fix &lt;login&gt;<\/strong> · stage 2\/3: Build\./);
  assert.match(TaskBoard.sessionInfoHtml({ title: '', notes: 'first line\nmore', column: 's1' }, null), /<strong>first line<\/strong>\./);
});

function flowWf() {
  const wf = { available: [], missing: [], stages: [
    { id: 's-a', title: 'Triage', type: 'prompt', prompt: 'x', next: 's-b', branches: [{ when: 'a <bug>', to: 'done' }] },
    { id: 's-b', title: 'Fix', type: 'prompt', prompt: 'y', next: 'done', branches: [] }
  ] };
  Flow.prepare(wf);
  return wf;
}

test('a condition arrow carries its text; the default arrow then says otherwise', () => {
  const wf = flowWf();
  const html = Flow.svgHtml(wf, null);
  assert.match(html, /data-edge="s-a\|0"/);
  assert.match(html, /tbf-edge tbf-edge--branch/);
  assert.match(html, /a &lt;bug&gt;<title>/);
  assert.match(html, /tbf-label tbf-label--dim[^>]*>otherwise/);
  wf.sel = { edge: 's-a|0' };
  const panel = Flow.panelHtml(wf);
  assert.match(panel, /value="a &lt;bug&gt;"/);
  assert.match(panel, /<option value="done" selected>Done<\/option>/);
  assert.match(panel, /Make default/);
});

test('drawing arrows: Ready picks the first stage, a stage without a default gets it, then conditions', () => {
  const wf = flowWf();
  assert.strictEqual(Flow.connect(wf, 'ready', 's-b'), true);
  assert.deepStrictEqual(wf.stages.map(s => s.id), ['s-b', 's-a']);
  assert.strictEqual(Flow.connect(wf, 'ready', 'done'), false);
  assert.strictEqual(Flow.connect(wf, 's-a', 'ready'), false);
  const c = Flow.newStage(wf, 's-c');
  assert.strictEqual(c.next, '');
  assert.match(Flow.svgHtml(wf, null), /tbf-node--open" data-node="s-c"/);
  Flow.connect(wf, 's-c', 's-a');
  assert.strictEqual(c.next, 's-a');
  Flow.connect(wf, 's-c', 'done');
  assert.deepStrictEqual(plain(c.branches), [{ when: '', to: 'done' }]);
  assert.deepStrictEqual(plain(wf.sel), { edge: 's-c|0' });
  for (let i = 0; i < 3; i++) Flow.connect(wf, 's-c', 's-c');
  assert.strictEqual(Flow.connect(wf, 's-c', 's-b'), 'limit');
});

test('make default swaps a condition with the default arrow; arrows into a deleted stage go with it', () => {
  const wf = flowWf();
  Flow.makeDefault(wf, 's-a|0');
  assert.strictEqual(wf.stages[0].next, 'done');
  assert.deepStrictEqual(plain(wf.stages[0].branches), [{ when: 'a <bug>', to: 's-b' }]);
  Flow.removeStage(wf, 's-b');
  assert.deepStrictEqual(plain(wf.stages[0].branches), []);
  Flow.removeEdge(wf, 's-a|next');
  assert.strictEqual(wf.stages[0].next, '');
  assert.match(Flow.svgHtml(wf, null), /tbf-node--stage tbf-node--open/);
  Flow.removeEdge(wf, 'ready|start');
  assert.strictEqual(Flow.edges(wf)[0].kind, 'start', 'Ready always has its arrow');
});

test('an arrow can be pointed elsewhere: the Ready arrow, a default arrow and a condition', () => {
  const wf = flowWf();
  Flow.setTarget(wf, 'ready|start', 's-b');
  assert.strictEqual(wf.stages[0].id, 's-b');
  Flow.setTarget(wf, 's-a|next', 'done');
  assert.strictEqual(Flow.stageById(wf, 's-a').next, 'done');
  Flow.setTarget(wf, 's-a|0', 's-a');
  assert.strictEqual(Flow.stageById(wf, 's-a').branches[0].to, 's-a');
  wf.sel = { edge: 's-a|next' };
  assert.match(Flow.panelHtml(wf), /Default path from <strong>Triage<\/strong>/);
});

test('arrows bend apart between the same boxes, and loops go over the top', () => {
  const a = { x: 0, y: 100 };
  const b = { x: 300, y: 100 };
  assert.notStrictEqual(Flow.edgePath(a, b, 0).ly, Flow.edgePath(a, b, 1).ly);
  assert.ok(Flow.edgePath(a, a, 0).ly < a.y);
  assert.ok(Flow.edgePath(b, a, 0).ly < a.y, 'a backward arrow goes over the top');
});

test('Recommend loads a chain of stages ending in Done', () => {
  const render = TaskBoard.renderWorkflow;
  TaskBoard.renderWorkflow = () => {};
  context.toast = () => {};
  TaskBoard._wf = { stages: [], recommended: [{ title: 'Plan', type: 'prompt', ref: '', prompt: 'p' }, { title: 'Build', type: 'prompt', ref: '', prompt: 'b' }] };
  TaskBoard.wfRecommend();
  const [s1, s2] = TaskBoard._wf.stages;
  assert.match(s1.id, /^s-[a-z0-9]{8}$/);
  assert.strictEqual(s1.next, s2.id);
  assert.strictEqual(s2.next, 'done');
  TaskBoard._wf = null;
  TaskBoard.renderWorkflow = render;
  delete context.toast;
});

test('deleting a ticket with a worktree says the worktree goes and the branch goes only if merged', () => {
  for (const column of ['todo', 'finalize', 'done']) {
    assert.match(TaskBoard.deleteMessageHtml({ column, worktree: 'cm-ab12' }), /<code>\.claude\/worktrees\/cm-ab12<\/code> is removed; branch <code>worktree-cm-ab12<\/code> is deleted if merged, otherwise kept/);
  }
  assert.ok(!TaskBoard.deleteMessageHtml({ column: 'done' }).includes('worktree'));
  assert.match(TaskBoard.deleteMessageHtml({ column: 'finalize', finalized: true, worktree: 'cm-ab12', gitBranch: 'feature/login' }), /branch <code>feature\/login<\/code> is deleted if merged, otherwise kept/);
  assert.match(TaskBoard.deleteMessageHtml({ column: 'done', worktree: 'cm-ab12' }), /uncommitted changes, it is kept and you can force-remove it, which discards them/);
});

test('a Finalize ticket waiting on its branch: merge badge, deletable, no longer in the workflow', () => {
  const card = { id: 'w', title: 'Fix login', notes: '', project: 'p', column: 'finalize', finalized: true, worktree: 'cm-ab12',
    gitBranch: 'fix/login', baseBranch: 'main', run: { status: 'done', message: 'Ready: merge fix/login into main' } };
  assert.ok(!TaskBoard.inWorkflow(card));
  assert.ok(TaskBoard.canDelete(card));
  assert.ok(!TaskBoard.canDelete({ column: 'finalize' }));
  const html = TaskBoard.cardHtml(card, null, false);
  assert.match(html, /tb-badge--ready[^>]*>merge</);
  assert.match(html, /&#5833; fix\/login &larr; main</);
  assert.match(html, /tb-card-run">Ready: merge fix\/login into main</);
  assert.match(html, /tb-card-delete/);
});

test('the sidebar shows how many tickets are in workflow progress, hidden at zero', async () => {
  const badges = { 'nav-task-board-attention': { style: {} }, 'nav-task-board-progress': { style: {} } };
  const progress = badges['nav-task-board-progress'];
  Object.assign(context, {
    document: { getElementById: id => badges[id] },
    ActiveSessionsBar: { _render() {}, _renderSidebar() {} },
    App: { currentView: 'task-board' },
    toast() {}
  });
  context.api = async () => ({ waiting: [], active: 3, inProgress: 2, done: 0 });
  await TaskBoard.refreshAttention();
  assert.strictEqual(progress.textContent, 2);
  assert.strictEqual(progress.style.display, '');
  context.api = async () => ({ waiting: [], active: 0, inProgress: 0, done: 0 });
  await TaskBoard.refreshAttention();
  assert.strictEqual(progress.style.display, 'none');
  TaskBoard._progress = null;
});

test('the tab badge counts waiting tickets plus waiting browser-terminal sessions', async () => {
  const counts = [];
  Object.assign(context, {
    document: { getElementById: () => null },
    ActiveSessionsBar: { _render() {}, _renderSidebar() {} },
    App: { currentView: 'task-board' },
    TabBadge: { set: n => counts.push(n) }
  });
  context.api = async url => (url === '/api/terminal/attention'
    ? { waiting: 2 }
    : { waiting: [{ id: 'a', sessionId: 's1' }], active: 1, inProgress: 1, done: 0 });
  await TaskBoard.refreshAttention();
  context.api = async url => {
    if (url === '/api/terminal/attention') throw new Error('down');
    return { waiting: [], active: 0, inProgress: 0, done: 0 };
  };
  await TaskBoard.refreshAttention();
  context.api = async url => {
    if (url === '/api/terminal/attention') return { waiting: 1 };
    throw new Error('down');
  };
  TaskBoard.attention = [{ id: 'b', sessionId: 's2' }];
  await TaskBoard.refreshAttention();
  assert.deepStrictEqual(counts, [3, 0, 2], 'a failed ticket call still updates the sessions count');
  delete context.TabBadge;
  TaskBoard.attention = [];
  TaskBoard._progress = null;
});

test('a newly waiting ticket raises a 15s toast that opens its session on click', async () => {
  const toasts = [];
  Object.assign(context, {
    document: { getElementById: () => null },
    ActiveSessionsBar: { _render() {}, _renderSidebar() {} },
    App: { currentView: 'sessions' },
    toast: (msg, type, opts) => toasts.push({ msg, type, opts })
  });
  const opened = [];
  const openSession = TaskBoard.openSession;
  TaskBoard.openSession = card => opened.push(card.id);
  TaskBoard.attention = [{ id: 'a', sessionId: 's1' }];
  const waiting = [{ id: 'a', sessionId: 's1' }, { id: 'b', sessionId: 's2', sessionSlug: 'C--work-b' }];
  context.api = async () => ({ waiting, active: 2, inProgress: 2, done: 0 });
  await TaskBoard.refreshAttention();
  assert.strictEqual(toasts.length, 1);
  assert.strictEqual(toasts[0].msg, 'Task Board: 2 tickets need your input');
  assert.strictEqual(toasts[0].opts.duration, 15000);
  toasts[0].opts.onClick();
  assert.deepStrictEqual(opened, ['b']);
  context.api = async () => ({ waiting: [...waiting, { id: 'c', sessionId: '' }], active: 3, inProgress: 3, done: 0 });
  await TaskBoard.refreshAttention();
  assert.strictEqual(toasts[1].opts.onClick, undefined, 'no session yet: nothing to open');
  TaskBoard.openSession = openSession;
  TaskBoard.attention = [];
  TaskBoard._progress = null;
});

test('a re-render keeps each lane\'s horizontal scroll position', () => {
  const lanes = keys => keys.map(k => { const cols = { scrollLeft: 0 }; return { dataset: { lane: k }, cols, querySelector: s => (s === '.tb-cols' ? cols : null) }; });
  let current = lanes(['C--work-alpha', 'C--work-zeta']);
  const body = {
    querySelectorAll: () => current,
    set innerHTML(_) { current = lanes(['C--work-alpha', 'C--work-zeta']); }
  };
  Object.assign(context, { document: { getElementById: id => (id === 'task-board-body' ? body : null) }, getComputedStyle: () => ({ paddingLeft: '0', paddingRight: '0' }) });
  context.localStorage = { getItem: k => (k === TaskBoard.COMPACT_KEY ? '0' : null), setItem() {} };
  const board = TaskBoard.board;
  TaskBoard.board = BOARD;
  current[1].cols.scrollLeft = 240;
  TaskBoard.render();
  assert.strictEqual(current[0].cols.scrollLeft, 0);
  assert.strictEqual(current[1].cols.scrollLeft, 240);
  delete context.localStorage;
  delete context.getComputedStyle;
  TaskBoard.board = board;
});

test('a re-render keeps the board animations phase (Radar sweep, Pipeline track)', () => {
  const loop = () => ({ animationName: 'tb-rd-spin', startTime: null, effect: { getComputedTiming: () => ({ iterations: Infinity }) } });
  let anims = [loop()];
  // A new array on each swap: only animations read after the redraw count
  const body = { querySelectorAll: () => [], set innerHTML(_) { anims = [loop()]; }, getAnimations: () => anims };
  Object.assign(context, { document: { getElementById: id => (id === 'task-board-body' ? body : null) }, getComputedStyle: () => ({ paddingLeft: '0', paddingRight: '0' }) });
  context.localStorage = { getItem: () => null, setItem() {} };
  const board = TaskBoard.board;
  TaskBoard.board = BOARD;
  TaskBoard.render();
  assert.strictEqual(anims[0].startTime, 0);
  delete context.localStorage;
  delete context.getComputedStyle;
  TaskBoard.board = board;
});

test('each lane has a top scrollbar above its columns', () => {
  const html = TaskBoard.html(BOARD, []);
  assert.strictEqual((html.match(/class="tb-cols-top"/g) || []).length, 2);
  assert.match(html, /tb-cols-top"[^>]*onscroll="TaskBoard\.onColsScroll\(this\)"><div class="tb-cols-top-inner"><\/div><\/div><div class="tb-cols"[^>]*onscroll="TaskBoard\.onColsScroll\(this\)"/);
});

const scrollLane = (scrollWidth, clientWidth) => {
  const cols = { scrollLeft: 0, scrollWidth, clientWidth, classList: { contains: c => c === 'tb-cols' } };
  const top = { scrollLeft: 0, style: {}, firstElementChild: { style: {} }, classList: { contains: c => c === 'tb-cols-top' } };
  const lane = { querySelector: s => (s === '.tb-cols' ? cols : s === '.tb-cols-top' ? top : null) };
  cols.closest = top.closest = () => lane;
  return { lane, cols, top };
};

test('the top scrollbar matches the columns width and shows only when they overflow', () => {
  const wide = scrollLane(1200, 600);
  wide.cols.scrollLeft = 80;
  TaskBoard.syncTopScroll(wide.lane);
  assert.strictEqual(wide.top.firstElementChild.style.width, '1200px');
  assert.strictEqual(wide.top.style.display, '');
  assert.strictEqual(wide.top.scrollLeft, 80);
  const narrow = scrollLane(600, 600);
  TaskBoard.syncTopScroll(narrow.lane);
  assert.strictEqual(narrow.top.style.display, 'none');
});

test('the top scrollbar and the columns scroll together', () => {
  const { cols, top } = scrollLane(1200, 600);
  top.scrollLeft = 150;
  TaskBoard.onColsScroll(top);
  assert.strictEqual(cols.scrollLeft, 150);
  cols.scrollLeft = 40;
  TaskBoard.onColsScroll(cols);
  assert.strictEqual(top.scrollLeft, 40);
});

test('a sub-pixel difference between the bars is not echoed back', () => {
  const { cols, top } = scrollLane(1200, 600);
  cols.scrollLeft = 600.5;
  top.scrollLeft = 600;
  TaskBoard.onColsScroll(top);
  assert.strictEqual(cols.scrollLeft, 600.5);
});

test('the top scrollbar is re-measured when a lane\'s columns change width', () => {
  const { lane, cols, top } = scrollLane(600, 600);
  let callback;
  const observed = [];
  context.ResizeObserver = class { constructor(cb) { callback = cb; } observe(t) { observed.push(t); } disconnect() { observed.length = 0; } };
  const saved = TaskBoard._laneResize;
  TaskBoard._laneResize = null;
  TaskBoard.observeLaneSizes({ querySelectorAll: () => [cols] });
  assert.deepStrictEqual(observed, [cols]);
  cols.clientWidth = 400;
  callback([{ target: cols }]);
  assert.strictEqual(top.style.display, '');
  assert.strictEqual(lane.querySelector('.tb-cols-top'), top);
  TaskBoard._laneResize = saved;
  delete context.ResizeObserver;
});

test('a ticket that took a condition shows it on its card', () => {
  const card = { id: 'r', title: 'T', notes: '', project: 'p', column: 's-b', closed: false, run: { status: 'running' }, branch: { from: 'Triage', when: 'a <bug>' } };
  assert.match(TaskBoard.cardHtml(card, null, false), /tb-card-branch" title="Condition taken after Triage">If a &lt;bug&gt;</);
  assert.ok(!TaskBoard.cardHtml(Object.assign({}, card, { column: 'done' }), null, false).includes('tb-card-branch'));
});

test('a recognised ticket type shows its icon before the heading, in both card modes', () => {
  const card = { id: 'k', title: 'Fix login', notes: '', column: 'done', kind: 'bug' };
  assert.match(TaskBoard.cardHtml(card, null, false), /<div class="tb-card-title" title="Fix login"><span class="tb-card-kind tb-card-kind--bug" title="Bug"[^]*?<\/span>Fix login<\/div>/);
  assert.match(TaskBoard.cardHtml(card, null, true), /<span class="tb-line-text"><span class="tb-card-kind tb-card-kind--bug"/);
  for (const kind of ['feature', 'question', 'other']) assert.match(TaskBoard.kindIconHtml({ kind }), new RegExp('tb-card-kind--' + kind));
  assert.strictEqual(TaskBoard.kindIconHtml({}), '');
  assert.strictEqual(TaskBoard.kindIconHtml({ kind: 'chore' }), '');
});

test('a ticket with a worktree shows its branch on the card, in the hover preview header, and in the session banner', () => {
  const card = { id: 'g', title: 'Fix login', notes: '', project: 'p', column: 'done', worktree: 'cm-ab12', gitBranch: 'worktree-cm-ab12' };
  assert.match(TaskBoard.cardHtml(card, null, false), /class="tb-card-git" title="Ticket branch">&#5833; worktree-cm-ab12</);
  assert.ok(!/data-id="g" title=/.test(TaskBoard.cardHtml(card, null, true)), 'no card tooltip in compact mode');
  assert.strictEqual(TaskBoard.previewHeadHtml(card), '<div class="tb-preview-head"><button class="icon-btn tb-preview-pin" title="Pin preview" aria-label="Pin preview" aria-pressed="false"><svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor"><path d="m11.29 8.71 2.65-2.65a.75.75 0 0 0 0-1.06L11 2.06a.75.75 0 0 0-1.06 0L7.29 4.71 4.53 5.4a.75.75 0 0 0-.35 1.26l2.06 2.06-3.97 3.97a.75.75 0 1 0 1.06 1.06l3.97-3.97 2.06 2.06a.75.75 0 0 0 1.26-.35Z"/></svg></button><div class="tb-preview-title">Fix login</div><div class="tb-preview-branch">Branch: worktree-cm-ab12</div></div>');
  assert.match(TaskBoard.sessionInfoHtml(card, null), /on branch <code>worktree-cm-ab12<\/code>/);
  assert.strictEqual(TaskBoard.gitBranchOf({ worktree: 'cm-old' }), 'worktree-cm-old', 'tickets from before gitBranch was stored');
  assert.ok(!TaskBoard.cardHtml({ id: 'n', title: 'x', notes: '', column: 'todo' }, null, false).includes('tb-card-git'));
});

test('a worktree ticket shows its uncommitted and unmerged changes on the card, in every column', () => {
  const saved = TaskBoard.board;
  try {
    TaskBoard.board = { cards: [], projects: {}, worktreeStatus: {
      w: { base: 'main', files: [{ path: 'a.txt', label: 'modified' }], unmerged: [], unmergedCount: 0 },
      gone: { missing: true }
    } };
    const card = { id: 'w', title: 'Fix', notes: '', project: 'C--p', column: 'done', worktree: 'cm-ab12' };
    const out = TaskBoard.cardHtml(card, null, false);
    assert.match(out, /<div class="tb-card-wt"><span class="wt-changes wt-changes--pending"/);
    assert.match(out, /1 uncommitted/);
    assert.match(out, /data-slug="C--p--claude-worktrees-cm-ab12"/);
    assert.match(TaskBoard.cardHtml({ ...card, id: 'gone', column: 'todo' }, null, false), /worktree removed/);
    assert.ok(!TaskBoard.cardHtml({ ...card, id: 'unknown' }, null, false).includes('tb-card-wt'), 'no status yet');
    assert.ok(!TaskBoard.cardHtml({ id: 'n', title: 'x', notes: '', column: 'done' }, null, false).includes('tb-card-wt'), 'no worktree');
  } finally {
    TaskBoard.board = saved;
  }
});

test('a ticket in Finalize is still in the workflow and says so in the session banner', () => {
  assert.ok(TaskBoard.inWorkflow({ column: 'finalize' }));
  assert.ok(!TaskBoard.canMove({ column: 'finalize' }, 'done'));
  assert.ok(!TaskBoard.canMove({ column: 'finalize' }, 'todo'), 'running');
  assert.ok(!TaskBoard.canMove({ column: 'finalize', remoteStage: 0 }, 'ready'), 'running a Post-Finalize stage');
  assert.ok(TaskBoard.canMove({ column: 'finalize', finalized: true }, 'todo'), 'waiting');
  assert.ok(TaskBoard.canMove({ column: 'finalize', finalized: true }, 'ready'), 'waiting');
  assert.ok(!TaskBoard.canMove({ column: 'finalize', finalized: true }, 'done'));
  assert.match(TaskBoard.sessionInfoHtml({ title: 'T', notes: '', column: 'finalize' }, { finalize: true, title: 'Finalize' }), /<strong>T<\/strong> · Finalize\./);
});

test('a lane shows the project branch only when git gives one', () => {
  const withBranch = Object.assign({}, BOARD, { projectBranches: { 'C--work-zeta': 'feature/<x>', 'C--work-alpha': '' } });
  assert.match(TaskBoard.laneHtml(withBranch, 'C--work-zeta'), /class="btn btn-sm tb-card-git tb-lane-git"[^>]*>&#5833; feature\/&lt;x&gt; </);
  assert.doesNotMatch(TaskBoard.laneHtml(withBranch, 'C--work-alpha'), /tb-lane-git/);
  assert.doesNotMatch(TaskBoard.laneHtml(BOARD, 'C--work-zeta'), /tb-lane-git/);
});

test('the lane branch opens the branch picker only while no ticket is between To Do and Done', () => {
  const lane = cards => TaskBoard.laneHtml(Object.assign({}, BOARD, { cards, projectBranches: { 'C--work-zeta': 'main' } }), 'C--work-zeta');
  const card = column => ({ id: column, title: 'T', notes: '', project: 'C--work-zeta', column, closed: false });
  const open = /<button class="btn btn-sm tb-card-git tb-lane-git"[^>]*onclick="TaskBoard\.openBranchPicker\('C--work-zeta'\)">/;
  const enabled = html => !/class="btn btn-sm tb-card-git tb-lane-git"[^>]* disabled/.test(html);
  assert.match(lane([]), open);
  assert.match(lane([]), /id="tb-branch-picker-C--work-zeta"/);
  assert.ok(enabled(lane([card('todo'), card('done')])));
  for (const column of ['ready', 'stage-1', 'finalize']) {
    assert.ok(!enabled(lane([card('todo'), card(column)])), column + ' blocks switching');
  }
});

test('a lane has a New Session menu right after Workflow and Post-Finalize that starts a session in the lane project', () => {
  const html = TaskBoard.laneHtml(BOARD, 'C--work-zeta');
  assert.match(html, /tb-workflow-btn[^>]*>Workflow[^<]*<\/button>\s*<button class="btn btn-sm tb-post-btn"[^>]*>Post-Finalize[^<]*<\/button>\s*<div class="action-menu tb-new-session">/);
  assert.match(html, /Sessions\.newSessionOS\('C--work-zeta'\)">In OS terminal</);
  assert.match(html, /Sessions\.newSessionBrowser\('C--work-zeta'\)">In browser terminal</);
});

test('the board refresh waits while a drag is on or a lane menu is open', () => {
  const savedDoc = context.document;
  let open = null;
  let picker = null;
  context.document = { querySelector: sel => (sel === '#task-board-body .action-menu-panel.open' ? open
    : sel === '#task-board-body .git-branch-picker.open' ? picker : null) };
  try {
    TaskBoard._drag = null;
    assert.strictEqual(TaskBoard.pollPaused(), false);
    open = {};
    assert.strictEqual(TaskBoard.pollPaused(), true);
    open = null;
    picker = {};
    assert.strictEqual(TaskBoard.pollPaused(), true, 'a branch picker is open');
    picker = null;
    TaskBoard._drag = { id: '1' };
    assert.strictEqual(TaskBoard.pollPaused(), true);
  } finally {
    TaskBoard._drag = null;
    context.document = savedDoc;
  }
});

test('Finalize and Done cards show a to-dos button with the open count, or done/total once all are done', () => {
  const card = { id: '9', title: 'T', notes: '', project: 'C--work-zeta', column: 'done', closed: false, todos: [{ text: 'a', done: true }, { text: 'b', done: false }] };
  const html = TaskBoard.cardHtml(card, [], false);
  assert.match(html, /tb-card-memo tb-card-memo--has tb-card-memo--open/);
  assert.match(html, /tb-memo-count--open">1</);
  assert.match(html, /title="1 open to-do"/);
  assert.match(TaskBoard.cardHtml(card, [], true), /tb-card-memo/);
  assert.doesNotMatch(TaskBoard.cardHtml({ ...card, column: 'todo', todos: [] }, [], false), /tb-card-memo/);
  const done = TaskBoard.memoIconHtml({ ...card, todos: [{ text: 'a', done: true }, { text: 'b', done: true }] });
  assert.match(done, /tb-card-memo--has"/);
  assert.match(done, /tb-memo-count">2\/2</);
  const empty = TaskBoard.memoIconHtml({ ...card, todos: [] });
  assert.doesNotMatch(empty, /--has|tb-memo-count/);
  assert.match(empty, /title="Add to-dos"/);
});

test('to-dos stay visible on other stages, read-only there', () => {
  const card = { id: '9', title: 'T', notes: '', project: 'C--work-zeta', column: 'todo', closed: false, todos: [{ text: 'a', done: true }, { text: 'b', done: false }] };
  for (const column of ['todo', 'ready', 'stage-1']) {
    assert.match(TaskBoard.cardHtml({ ...card, column }, [], false), /tb-memo-count--open">1</);
    assert.match(TaskBoard.cardHtml({ ...card, column }, [], true), /tb-card-memo/);
  }
  const modals = [];
  context.openModal = m => { modals.push(m); };
  context.formGroup = (label, input) => `<label>${label}</label>${input}`;
  context.setTimeout = () => {};
  TaskBoard.board = { projects: {}, cards: [card] };
  TaskBoard.openMemo('9');
  assert.deepStrictEqual(modals[0].buttons.length, 0);
  assert.strictEqual(modals[0].cancelLabel, 'Close');
  assert.match(modals[0].body, /value="b" readonly/);
  assert.match(modals[0].body, /disabled/);
  assert.doesNotMatch(modals[0].body, /addTodoRow|todoToTicket|× |&times;/);
  TaskBoard.board.cards[0] = { ...card, column: 'done' };
  TaskBoard.openMemo('9');
  assert.strictEqual(modals[1].buttons[0].label, 'Save');
  assert.match(modals[1].body, /addTodoRow/);
});

test('a ticket with an unchecked to-do cannot be deleted', () => {
  const card = { id: '9', title: 'T', notes: '', project: 'C--work-zeta', column: 'done', closed: false, todos: [{ text: 'a', done: true }, { text: 'b', done: false }] };
  assert.ok(!TaskBoard.canDelete(card));
  assert.doesNotMatch(TaskBoard.cardHtml(card, [], false), /tb-card-delete/);
  assert.ok(TaskBoard.canDelete({ ...card, todos: [{ text: 'a', done: true }] }));
  assert.ok(TaskBoard.canDelete({ ...card, column: 'todo' }), 'reopened in ToDo, where its to-dos cannot be edited');
});

test('a to-do row has a make-ticket button', () => {
  assert.match(TaskBoard.todoRowHtml({ text: 'x', done: false }), /onclick="TaskBoard\.todoToTicket\(this\)"/);
  assert.match(TaskBoard.todoRowHtml({ text: 'x', done: false }, 2), /<div class="tb-todo-row" data-index="2">/);
  assert.doesNotMatch(TaskBoard.todoRowHtml({ text: 'x', done: false }), /data-index/);
});

test('a kept worktree on delete opens the Force remove dialog, which posts project and worktree', async () => {
  const load = TaskBoard.load;
  const modals = [];
  const calls = [];
  const toasts = [];
  let deleted = { ok: true, warning: 'The worktree .claude/worktrees/cm-ab12cd34 was kept: dirty', project: 'p', worktree: 'cm-ab12cd34' };
  let fail = false;
  TaskBoard.load = async () => {};
  Object.assign(context, {
    openModal: m => { modals.push(m); },
    api: async (url, opts) => {
      calls.push({ url, opts });
      if (opts.method === 'DELETE') return deleted;
      if (fail) throw new Error('nope');
      return { ok: true };
    },
    toast: (msg, type) => toasts.push({ msg, type })
  });
  TaskBoard.board = { projects: {}, cards: [{ id: 'x', project: 'p', column: 'done', worktree: 'cm-ab12cd34' }] };
  try {
    TaskBoard.confirmDelete('x');
    assert.strictEqual(modals[0].buttons[0].busyLabel, 'Deleting…', 'the Delete button shows a spinner while deleting');
    await modals[0].buttons[0].onClick();
    assert.strictEqual(modals.length, 2);
    assert.strictEqual(modals[1].title, 'Worktree kept');
    assert.match(modals[1].body, /was kept: dirty/);
    assert.strictEqual(modals[1].buttons[0].label, 'Force remove');
    assert.strictEqual(modals[1].buttons[0].busyLabel, 'Removing…');
    assert.strictEqual(toasts.length, 0, 'a dialog, not a toast');

    await modals[1].buttons[0].onClick();
    assert.deepStrictEqual(plain(calls[1]), { url: '/api/task-board/worktrees/force-remove', opts: { method: 'POST', body: { project: 'p', worktree: 'cm-ab12cd34' } } });
    fail = true;
    await modals[1].buttons[0].onClick();
    assert.deepStrictEqual(plain(toasts), [{ msg: 'nope', type: 'error' }]);

    deleted = { ok: true, warning: '' };
    TaskBoard.confirmDelete('x');
    await modals[2].buttons[0].onClick();
    assert.strictEqual(modals.length, 3, 'removed worktree: no dialog');
  } finally {
    TaskBoard.load = load;
  }
});

test('a ticket moved back to ToDo opens with a follow-up question and its notes to edit', () => {
  let modal = null;
  Object.assign(context, {
    openModal: m => { modal = m; },
    formGroup: (label, input) => `<label>${label}</label>${input}`,
    setTimeout: () => {},
    Projects: { data: [] }
  });
  TaskBoard.board = BOARD;
  TaskBoard.openEditor('1', null, true);
  assert.strictEqual(modal.title, 'Follow up ticket');
  assert.match(modal.body, /^<p class="tb-editor-question">What should change\?/);
  assert.match(modal.body, /<textarea id="tb-notes"[^>]*>first line\nsecond<\/textarea>/);
  assert.doesNotMatch(modal.body, /readonly/);
  TaskBoard.openEditor('1');
  assert.strictEqual(modal.title, 'Edit ticket');
  assert.doesNotMatch(modal.body, /tb-editor-question/);
});

test('every ticket dialog button locks the dialog with a spinner while it runs, so it is clicked once', () => {
  let modal = null;
  Object.assign(context, {
    openModal: m => { modal = m; },
    formGroup: (label, input) => `<label>${label}</label>${input}`,
    setTimeout: () => {},
    Projects: { data: [{ slug: 'p' }], selectHtml: () => '' }
  });
  const busy = () => Object.fromEntries(modal.buttons.map(b => [b.label, b.busyLabel]));
  TaskBoard.board = {
    projects: { p: { remoteStages: [{ id: 'r1' }] } },
    cards: [
      { id: 'f', project: 'p', column: 'finalize', finalized: true, worktree: 'cm-1', baseBranch: 'main', sessionId: 's1' },
      { id: 'w', project: 'p', column: 'stage1', sessionId: 's2' },
      { id: 't', project: 'p', column: 'todo' }
    ]
  };
  TaskBoard.openEditor('f');
  assert.deepStrictEqual(busy(), {
    'Open session': 'Opening…', 'Delete': undefined, 'Run Post-Finalize workflow': 'Starting…', 'Merge into main': 'Merging…'
  });
  TaskBoard.openEditor('w');
  assert.deepStrictEqual(busy(), { 'Open session': 'Opening…', 'Stop': 'Stopping…' });
  TaskBoard.openEditor('t');
  assert.deepStrictEqual(busy(), { 'Delete': undefined, 'Save': 'Saving…' });
  TaskBoard.openEditor(null, 'p');
  assert.deepStrictEqual(busy(), { 'Add': 'Adding…' });
});

test('To-dos, Workflow, Post-Finalize and Close session dialog buttons show a spinner while they run', async () => {
  const modals = [];
  const { renderWorkflow, renderRemote } = TaskBoard;
  TaskBoard.renderWorkflow = () => {};
  TaskBoard.renderRemote = () => {};
  Object.assign(context, {
    openModal: m => { modals.push(m); },
    formGroup: (label, input) => `<label>${label}</label>${input}`,
    setTimeout: () => {},
    TaskBoardFlow: { prepare: () => {} },
    api: async url => url.includes('/session/') ? { card: { id: 'a', title: 'T' } } : { stages: [], remoteStages: [] }
  });
  TaskBoard.board = { projects: {}, cards: [{ id: 'a', project: 'p', column: 'done', todos: [{ text: 'x' }] }] };
  try {
    TaskBoard.openMemo('a');
    await TaskBoard.openWorkflow('p');
    await TaskBoard.openPostFinalize('p');
    TaskBoard.confirmCloseSession('s1');
    await new Promise(r => setImmediate(r));
    assert.deepStrictEqual(plain(modals.map(m => m.buttons.map(b => [b.label, b.busyLabel]))), [
      [['Save', 'Saving…']],
      [['Save', 'Saving…']],
      [['Save', 'Saving…']],
      [['Close', 'Closing…'], ['Hide and keep running', 'Hiding…']]
    ]);
  } finally {
    TaskBoard.renderWorkflow = renderWorkflow;
    TaskBoard.renderRemote = renderRemote;
  }
});

test('dropping a ticket from Done or a waiting Finalize into ToDo opens the follow-up dialog, other drops (Ready to ToDo too) do not', async () => {
  const load = TaskBoard.load;
  const openEditor = TaskBoard.openEditor;
  const opened = [];
  let fail = false;
  TaskBoard.load = async () => {};
  TaskBoard.openEditor = (...args) => opened.push(args);
  Object.assign(context, {
    api: async () => { if (fail) throw new Error('nope'); },
    toast: () => {}
  });
  const drop = async (card, column) => {
    TaskBoard._drag = card;
    const col = { dataset: { lane: card.project, column }, classList: { remove() {} }, querySelectorAll: () => [] };
    await TaskBoard.onDrop({ currentTarget: col, clientY: 0, preventDefault() {} });
  };
  try {
    await drop({ id: 'd', project: 'p', column: 'done' }, 'todo');
    await drop({ id: 'r', project: 'p', column: 'ready' }, 'todo');
    await drop({ id: 't', project: 'p', column: 'todo' }, 'ready');
    await drop({ id: 'k', project: 'p', column: 'todo' }, 'todo');
    await drop({ id: 'w', project: 'p', column: 'finalize', finalized: true }, 'todo');
    await drop({ id: 'x', project: 'p', column: 'finalize', finalized: true }, 'ready');
    fail = true;
    await drop({ id: 'f', project: 'p', column: 'done' }, 'todo');
  } finally {
    TaskBoard.load = load;
    TaskBoard.openEditor = openEditor;
  }
  assert.deepStrictEqual(plain(opened), [['d', null, true], ['w', null, true]]);
});

/** The preview's message list: its innerHTML is the shown conversation. */
function fakeList() {
  return {
    innerHTML: '',
    insertAdjacentHTML(pos, h) { this.innerHTML += h; },
    querySelector() { const el = this; return el.innerHTML.includes('tb-preview-loader') ? { remove() { el.innerHTML = el.innerHTML.replace(/<div class="loading tb-preview-loader">.*?Loading\.\.\.<\/div>/, ''); } } : null; }
  };
}

function previewEnv({ cards, api }) {
  const timers = [];
  const intervals = [];
  const appended = [];
  const anchor = { getBoundingClientRect: () => ({ top: 100, left: 50, right: 250 }) };
  Object.assign(context, {
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: id => { if (id) timers[id - 1].cleared = true; },
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: id => { if (id) intervals[id - 1].cleared = true; },
    CSS: { escape: s => s },
    window: { innerWidth: 1600, innerHeight: 900 },
    document: {
      activeElement: null,
      elementFromPoint: () => null,
      querySelector: () => anchor,
      createElement: () => {
        const text = { value: '', disabled: true };
        const note = { textContent: '' };
        const list = fakeList();
        const input = { querySelector: s => (s === 'textarea' ? text : note) };
        const pin = { attrs: {}, classes: new Set(), title: '', classList: { toggle(c, on) { if (on) pin.classes.add(c); else pin.classes.delete(c); } }, setAttribute(k, v) { pin.attrs[k] = v; } };
        return {
          style: {}, offsetWidth: 520, offsetHeight: 480, scrollTop: 0, clientHeight: 480, scrollHeight: 2000,
          list, text, note, pin,
          contains: () => false,
          remove() { this.removed = true; },
          querySelector: s => (s === '.tb-preview-list' ? list : s === '.tb-preview-input textarea' ? text : s === '.tb-preview-input' ? input : s === '.tb-preview-pin' ? pin : null)
        };
      },
      body: { appendChild: el => appended.push(el) }
    },
    showLoading: (el, text) => { el.innerHTML = 'LOADING ' + text; },
    addCodeCopyButtons: () => {},
    Sessions: { renderMessage: m => `<msg>${m.text}</msg>`, refreshIntervalMs: () => 5000 },
    SessionInput: {
      NOTES: { none: 'no pty', busy: 'working', question: 'answer first', ready: '' },
      renderNote(note, state) { note.textContent = this.NOTES[state] || ''; }
    },
    SessionQuestions: { held: [], applied: [], setHeld(url, list) { this.held.push([url, list]); }, apply(root, url, can) { this.applied.push([url, can]); } },
    toast: () => {},
    ActiveSessionsBar: { _sessions: [], _render() {}, _renderSidebar() {} },
    api: (url, opts) => (url.endsWith('/input-state') || url.endsWith('/input') ? Promise.resolve({ state: 'none' }) : api(url, opts))
  });
  TaskBoard.board = { cards, projects: {} };
  TaskBoard._drag = null;
  TaskBoard._preview = { id: null };
  TaskBoard._pinned = [];
  TaskBoard._sessionTickets = {};
  return { timers, intervals, appended };
}

test('hovering a ticket with a session shows its last messages after a second, loading first', async () => {
  const calls = [];
  let release;
  const gate = new Promise(r => { release = r; });
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'C--p', sessionSlug: 'C--p-wt', sessionId: 's1' }],
    api: async url => {
      calls.push(url);
      await gate;
      return { total: 25, messages: [{ text: 'newest' }, { text: 'older' }] };
    }
  });
  TaskBoard.hoverCard('a');
  assert.strictEqual(timers.length, 1);
  assert.strictEqual(timers[0].ms, 1000);
  assert.strictEqual(appended.length, 0);
  const shown = timers[0].fn();
  assert.match(appended[0].list.innerHTML, /LOADING/);
  assert.strictEqual(appended[0].style.left, '258px');
  release();
  await shown;
  assert.deepStrictEqual(calls, ['/api/projects/C--p-wt/sessions/s1?offset=0&limit=20']);
  assert.strictEqual(appended[0].list.innerHTML, '<msg>newest</msg><msg>older</msg>');
});

test('leaving a ticket before a second shows no preview', () => {
  const { timers } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({}) });
  TaskBoard.hoverCard('a');
  TaskBoard.leavePreview();
  assert.ok(timers[0].cleared);
  assert.strictEqual(TaskBoard._preview.id, null);
});

test('a ticket without a session shows a header-only preview and loads nothing', async () => {
  const calls = [];
  const { timers, appended } = previewEnv({
    cards: [{ id: 'b', project: 'p', title: 'Plan <x>', notes: '', worktree: 'cm-1', gitBranch: 'worktree-cm-1' }],
    api: async url => { calls.push(url); return {}; }
  });
  TaskBoard.hoverCard('b');
  assert.strictEqual(timers[0].ms, 1000);
  await timers[0].fn();
  const el = appended[0];
  assert.strictEqual(el.className, 'tb-preview tb-preview--head');
  assert.strictEqual(el.innerHTML, '<div class="tb-preview-top"><div class="tb-preview-head"><button class="icon-btn tb-preview-pin" title="Pin preview" aria-label="Pin preview" aria-pressed="false"><svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor"><path d="m11.29 8.71 2.65-2.65a.75.75 0 0 0 0-1.06L11 2.06a.75.75 0 0 0-1.06 0L7.29 4.71 4.53 5.4a.75.75 0 0 0-.35 1.26l2.06 2.06-3.97 3.97a.75.75 0 1 0 1.06 1.06l3.97-3.97 2.06 2.06a.75.75 0 0 0 1.26-.35Z"/></svg></button><div class="tb-preview-title">Plan &lt;x&gt;</div><div class="tb-preview-branch">Branch: worktree-cm-1</div></div></div>');
  assert.strictEqual(el.style.left, '258px');
  assert.deepStrictEqual(calls, []);
});

test('a header-only preview becomes a full one when its ticket gets a session while hovered', async () => {
  const calls = [];
  const { timers, appended } = previewEnv({
    cards: [{ id: 'b', project: 'p', title: 'T', notes: '' }],
    api: async url => { calls.push(url); return { total: 0, messages: [] }; }
  });
  context.document.elementFromPoint = () => ({ closest: () => ({ dataset: { id: 'b' }, getBoundingClientRect: () => ({ top: 100, left: 50, right: 250 }) }) });
  TaskBoard.onPointerMove({ clientX: 1, clientY: 2 });
  TaskBoard.hoverCard('b');
  await timers[0].fn();
  TaskBoard.checkPreview();
  assert.strictEqual(appended.length, 1, 'no session yet: preview kept as is');
  TaskBoard.board.cards[0].sessionId = 's9';
  await TaskBoard.checkPreview();
  assert.ok(appended[0].removed);
  assert.strictEqual(appended.length, 2);
  assert.strictEqual(appended[1].className, 'tb-preview');
  assert.strictEqual(TaskBoard._preview.id, 'b');
  assert.ok(!TaskBoard._preview.headOnly);
});

test('the preview opens at the hovered ticket element while it is shown, else at the first one for the ticket', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', title: 'T', notes: '' }], api: async () => ({}) });
  const legend = { isConnected: true, getBoundingClientRect: () => ({ top: 300, left: 600, right: 700 }) };
  TaskBoard.hoverCard('a', legend);
  await timers[0].fn();
  assert.strictEqual(appended[0].style.top, '300px', 'at the hovered legend ticket, not the dot');
  assert.strictEqual(appended[0].style.left, '708px');
  TaskBoard.hidePreview();
  TaskBoard.hoverCard('a', { isConnected: false });
  await timers[timers.length - 1].fn();
  assert.strictEqual(appended[1].style.top, '100px', 're-rendered away, nothing under the pointer: the first element for the ticket');
});

test('preview anchor: a replaced hovered element is found again under the pointer', () => {
  previewEnv({ cards: [{ id: 'a', project: 'p', title: 'T', notes: '' }], api: async () => ({}) });
  const fresh = { dataset: { id: 'a' } };
  context.document.elementFromPoint = () => ({ closest: () => fresh });
  TaskBoard.onPointerMove({ clientX: 1, clientY: 2 });
  assert.strictEqual(TaskBoard.previewAnchor('a', { isConnected: false }), fresh);
  assert.notStrictEqual(TaskBoard.previewAnchor('b', { isConnected: false }), fresh, 'another ticket under the pointer');
});

test('preview anchor: hovering another element of the same pending ticket moves the anchor', () => {
  const { appended } = previewEnv({ cards: [{ id: 'a', project: 'p', title: 'T', notes: '' }], api: async () => ({}) });
  const dot = { isConnected: true }, legend = { isConnected: true };
  TaskBoard.hoverCard('a', dot);
  TaskBoard.hoverCard('a', legend);
  assert.strictEqual(TaskBoard._preview.anchor, legend);
  assert.strictEqual(appended.length, 0);
  TaskBoard.hidePreview();
});

test('preview anchor: grace end and a header-only preview gaining a session keep the hovered element', async () => {
  const { timers } = previewEnv({ cards: [{ id: 'a', project: 'p', title: 'T', notes: '' }, { id: 'b', project: 'p', title: 'U', notes: '' }], api: async () => ({ total: 0, messages: [] }) });
  const legendB = { isConnected: true, dataset: { id: 'b' }, getBoundingClientRect: () => ({ top: 300, left: 600, right: 700 }) };
  context.document.elementFromPoint = () => ({ closest: () => legendB });
  TaskBoard.onPointerMove({ clientX: 1, clientY: 2 });
  TaskBoard.previewGraceEnd();
  assert.strictEqual(TaskBoard._preview.anchor, legendB, 'grace end passes the element under the pointer');
  await timers[timers.length - 1].fn();
  TaskBoard.board.cards[1].sessionId = 's1';
  TaskBoard.checkPreview();
  assert.strictEqual(TaskBoard._preview.anchor, legendB, 're-shown with a session at the same element');
  TaskBoard.hidePreview();
});

test('a ticket with a session shows the header above the message box', async () => {
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1', title: '', notes: 'First line\nsecond' }],
    api: async () => ({ total: 0, messages: [] })
  });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  assert.match(appended[0].innerHTML, /^<div class="tb-preview-top"><div class="tb-preview-head"><button class="icon-btn tb-preview-pin"[^]*?<\/button><div class="tb-preview-title">First line<\/div><\/div><div class="tb-preview-input">/);
  assert.ok(!appended[0].innerHTML.includes('tb-preview-branch'));
  assert.strictEqual(appended[0].className, 'tb-preview');
});

test('a preview whose ticket was left before it loaded is not filled', async () => {
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }],
    api: async () => ({ total: 3, messages: [{ text: 'x' }] })
  });
  TaskBoard.hoverCard('a');
  const shown = timers[0].fn();
  TaskBoard.hidePreview();
  await shown;
  assert.ok(appended[0].removed);
  assert.match(appended[0].list.innerHTML, /LOADING/);
});

test('a shown preview stays while the pointer moves into it and closes after leaving it', async () => {
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }],
    api: async () => ({ total: 0, messages: [] })
  });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  assert.match(appended[0].list.innerHTML, /No messages/);
  TaskBoard.leavePreview();
  appended[0].onmouseenter();
  assert.ok(timers[1].cleared);
  appended[0].onmouseleave();
  assert.strictEqual(timers[2].ms, 600);
  context.document.elementFromPoint = () => null;
  timers[2].fn();
  assert.ok(appended[0].removed);
});

test('passing over other cards keeps the open preview; once it closes, the card under the pointer starts its own', async () => {
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }, { id: 'b', project: 'p', sessionId: 's2' }],
    api: async () => ({ total: 0, messages: [] })
  });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  TaskBoard.leavePreview();
  TaskBoard.hoverCard('b');
  assert.strictEqual(TaskBoard._preview.id, 'a');
  assert.ok(!appended[0].removed);
  TaskBoard.onPointerMove({ clientX: 1, clientY: 2 });
  context.document.elementFromPoint = () => ({ closest: () => ({ dataset: { id: 'b' } }) });
  timers[1].fn();
  assert.ok(appended[0].removed);
  assert.strictEqual(TaskBoard._preview.id, 'b');
  assert.strictEqual(timers[2].ms, 1000);
});

test('pointer events only start or leave a preview when crossing a card edge', () => {
  const { timers } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({}) });
  const inner = {};
  const card = { dataset: { id: 'a' }, contains: n => n === inner };
  const target = { closest: () => card };
  TaskBoard.onCardOver({ target, relatedTarget: inner });
  assert.strictEqual(timers.length, 0);
  TaskBoard.onCardOver({ target, relatedTarget: null });
  assert.strictEqual(TaskBoard._preview.id, 'a');
  TaskBoard.onCardOut({ target, relatedTarget: inner });
  assert.strictEqual(TaskBoard._preview.id, 'a');
  TaskBoard.onCardOut({ target, relatedTarget: {} });
  assert.strictEqual(TaskBoard._preview.id, null);
  TaskBoard.onCardOver({ target: { closest: () => null }, relatedTarget: null });
  assert.strictEqual(TaskBoard._preview.id, null);
});

test('after a re-render the preview stays only while the pointer is on its card or in it', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({ total: 0, messages: [] }) });
  let under = null;
  context.document.elementFromPoint = () => under;
  TaskBoard.onPointerMove({ clientX: 10, clientY: 20 });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  under = { closest: () => ({ dataset: { id: 'a' } }) };
  TaskBoard.checkPreview();
  assert.strictEqual(TaskBoard._preview.id, 'a');
  appended[0].contains = n => n === under;
  under = { closest: () => null };
  TaskBoard.checkPreview();
  assert.strictEqual(TaskBoard._preview.id, 'a');
  appended[0].contains = () => false;
  TaskBoard.checkPreview();
  assert.strictEqual(TaskBoard._preview.id, null);
  assert.ok(appended[0].removed);
});

test('opening or dragging a ticket closes its preview', () => {
  const { timers } = previewEnv({ cards: [], api: async () => ({}) });
  TaskBoard.board.cards = [{ id: 'a', project: 'p', sessionId: 's1', column: 'todo' }];
  TaskBoard.hoverCard('a');
  TaskBoard.onDragStart({ target: { closest: () => null } });
  assert.ok(timers[0].cleared);
  TaskBoard.hoverCard('a');
  const openEditor = TaskBoard.openEditor;
  TaskBoard.openEditor = () => {};
  TaskBoard.openCard('a');
  TaskBoard.openEditor = openEditor;
  assert.ok(timers[1].cleared);
  assert.strictEqual(TaskBoard._preview.id, null);
});

test('a pinned preview stays after leaving, re-renders, other cards, dragging and view switches; unpinning closes it as usual', async () => {
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }, { id: 'b', project: 'p', sessionId: 's2' }],
    api: async () => ({ total: 0, messages: [] })
  });
  context.document.elementFromPoint = () => null;
  TaskBoard.onPointerMove({ clientX: 1, clientY: 2 });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  const el = appended[0];
  el.onclick({ target: { closest: s => (s === '.tb-preview-pin' ? {} : null) } });
  assert.strictEqual(TaskBoard._preview.pinned, true);
  assert.ok(el.pin.classes.has('is-pinned'));
  assert.strictEqual(el.pin.attrs['aria-pressed'], 'true');
  assert.strictEqual(el.pin.title, 'Unpin preview');
  const before = timers.length;
  TaskBoard.leavePreview();
  el.onmouseleave();
  assert.strictEqual(timers.length, before, 'no close timer while pinned');
  TaskBoard.checkPreview();
  TaskBoard.hoverCard('b');
  TaskBoard.onDragStart({ target: { closest: () => null } });
  const render = TaskBoard.render;
  TaskBoard.render = () => {};
  context.localStorage = { setItem() {} };
  context.document.querySelectorAll = () => [];
  TaskBoard.setView('radar');
  TaskBoard.render = render;
  const p = TaskBoard._pinned[0];
  assert.strictEqual(p.id, 'a', 'set aside by the hover on b');
  assert.ok(!el.removed);
  el.onclick({ target: { closest: () => null } });
  assert.strictEqual(p.pinned, true, 'a click elsewhere in the preview keeps the pin');
  el.onclick({ target: { closest: s => (s === '.tb-preview-pin' ? {} : null) } });
  assert.strictEqual(el.pin.attrs['aria-pressed'], 'false');
  assert.ok(el.removed, 'unpinned with the pointer outside: closed');
  assert.strictEqual(TaskBoard._preview.id, null);
});

test('unpinning while the pointer is in the preview keeps it until the pointer leaves', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({ total: 0, messages: [] }) });
  const under = { closest: () => null };
  context.document.elementFromPoint = () => under;
  TaskBoard.onPointerMove({ clientX: 1, clientY: 2 });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  appended[0].contains = n => n === under;
  TaskBoard.togglePin();
  TaskBoard.togglePin();
  assert.ok(!appended[0].removed);
  appended[0].onmouseleave();
  assert.strictEqual(timers[timers.length - 1].ms, 600);
});

test('a pinned preview closes when its ticket is opened or deleted', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1', column: 'todo' }], api: async () => ({ total: 0, messages: [] }) });
  context.document.elementFromPoint = () => null;
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  TaskBoard.togglePin();
  const openEditor = TaskBoard.openEditor;
  TaskBoard.openEditor = () => {};
  TaskBoard.openCard('a');
  TaskBoard.openEditor = openEditor;
  assert.ok(appended[0].removed);
  TaskBoard.hoverCard('a');
  await timers[timers.length - 1].fn();
  TaskBoard.togglePin();
  TaskBoard.board.cards = [];
  TaskBoard.checkPreview();
  assert.ok(appended[1].removed);
  assert.strictEqual(TaskBoard._preview.id, null);
});

test('a pinned header-only preview turns full in place and stays pinned when its ticket gets a session', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'b', project: 'p', title: 'T', notes: '' }], api: async () => ({ total: 0, messages: [] }) });
  context.document.elementFromPoint = () => null;
  context.document.querySelector = () => null;
  TaskBoard.hoverCard('b', { isConnected: true, getBoundingClientRect: () => ({ top: 300, left: 600, right: 700 }) });
  await timers[0].fn();
  TaskBoard.togglePin();
  TaskBoard.board.cards[0].sessionId = 's9';
  TaskBoard.checkPreview();
  assert.ok(appended[0].removed);
  assert.strictEqual(appended[1].className, 'tb-preview');
  assert.deepStrictEqual([appended[1].style.left, appended[1].style.top], ['708px', '300px']);
  assert.strictEqual(TaskBoard._preview.pinned, true);
  assert.match(appended[1].innerHTML, /tb-preview-pin is-pinned" title="Unpin preview" aria-label="Pin preview" aria-pressed="true"/);
  TaskBoard.hidePreview();
});

test('a pinned header-only preview near the window bottom stays inside the window once it turns full', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'b', project: 'p', title: 'T', notes: '' }], api: async () => ({ total: 0, messages: [] }) });
  context.document.elementFromPoint = () => null;
  TaskBoard.hoverCard('b');
  await timers[0].fn();
  appended[0].style.top = '840px';
  TaskBoard.togglePin();
  TaskBoard.board.cards[0].sessionId = 's9';
  TaskBoard.checkPreview();
  assert.strictEqual(appended[1].style.top, '412px', '900 - 480 - 8');
  assert.strictEqual(appended[1].style.left, '258px');
  TaskBoard.hidePreview();
});

test('pressing the pin does not focus it, so an unpinned preview still closes on leave', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({ total: 0, messages: [] }) });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  let prevented = 0;
  appended[0].onmousedown({ target: { closest: s => (s === '.tb-preview-pin' ? {} : null) }, preventDefault: () => { prevented++; } });
  appended[0].onmousedown({ target: { closest: () => null }, preventDefault: () => { prevented++; } });
  assert.strictEqual(prevented, 1, 'only the pin keeps focus where it was');
});

test('scrolling a preview near its end loads the older messages below, with a loader meanwhile', async () => {
  const calls = [];
  let release;
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }],
    api: async url => {
      calls.push(url);
      if (url.includes('offset=0&')) return { total: 30, hasMore: true, messages: [{ text: 'new' }, { text: 'mid' }] };
      await new Promise(r => { release = r; });
      return { total: 30, hasMore: false, messages: [{ text: 'old' }] };
    }
  });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  const el = appended[0];
  assert.strictEqual(el.list.innerHTML, '<msg>new</msg><msg>mid</msg>');
  el.onscroll();
  assert.strictEqual(calls.length, 1);
  el.scrollTop = 1300;
  const more = TaskBoard.loadPreviewPage(TaskBoard._preview);
  el.onscroll();
  assert.match(el.list.innerHTML, /tb-preview-loader/);
  release();
  await more;
  assert.deepStrictEqual(calls, ['/api/projects/p/sessions/s1?offset=0&limit=20', '/api/projects/p/sessions/s1?offset=2&limit=20']);
  assert.strictEqual(el.list.innerHTML, '<msg>new</msg><msg>mid</msg><msg>old</msg>');
  el.onscroll();
  assert.strictEqual(calls.length, 2);
});

test('new ticket and add lane use the shared project select', () => {
  const calls = [];
  let modal = null;
  Object.assign(context, {
    openModal: m => { modal = m; },
    formGroup: (label, input) => `<label>${label}</label>${input}`,
    setTimeout: () => {},
    toast: () => {},
    Projects: {
      data: [{ slug: 'C--work-zeta' }, { slug: 'C--work-alpha' }, { slug: 'C--work-new' }],
      selectHtml: (...args) => { calls.push(args); return `<select id="${args[0]}"></select>`; }
    }
  });
  TaskBoard.board = BOARD;
  TaskBoard.openEditor(null, 'C--work-alpha');
  assert.match(modal.body, /<select id="tb-project">/);
  assert.deepStrictEqual(calls[0].slice(0, 2), ['tb-project', 'C--work-alpha']);

  TaskBoard.openAddLane();
  assert.match(modal.body, /<select id="tb-lane-project">/);
  assert.strictEqual(modal.buttons[0].busyLabel, 'Adding…');
  const [id, , { filter }] = calls[1];
  assert.strictEqual(id, 'tb-lane-project');
  assert.ok(filter('C--work-new'));
  assert.ok(filter('C--work-zeta'), 'a project with a lane can get another one');
  assert.ok(!filter('C--work-new--claude-worktrees-wt1'));
});

test('add lane offers a project that has a lane already and posts it to the lanes endpoint', async () => {
  const calls = [];
  let modal = null;
  Object.assign(context, {
    openModal: m => { modal = m; },
    formGroup: (label, input) => `<label>${label}</label>${input}`,
    toast: () => {},
    document: { getElementById: () => ({ value: 'C--work-zeta' }) },
    api: async (url, opts) => { calls.push([url, opts]); return {}; },
    Projects: { data: [{ slug: 'C--work-zeta' }], selectHtml: () => '' }
  });
  TaskBoard.board = BOARD;
  const load = TaskBoard.load;
  TaskBoard.load = async () => {};
  try {
    TaskBoard.openAddLane();
    await modal.buttons[0].onClick();
  } finally {
    TaskBoard.load = load;
  }
  assert.deepStrictEqual(plain(calls), [['/api/task-board/lanes', { method: 'POST', body: { project: 'C--work-zeta' } }]]);
});

test('add lane says so when there are no projects', () => {
  const toasts = [];
  let modal = null;
  Object.assign(context, {
    openModal: m => { modal = m; },
    toast: (...a) => toasts.push(a),
    Projects: { data: [{ slug: 'C--work-new--claude-worktrees-wt1' }], selectHtml: () => '' }
  });
  TaskBoard.board = BOARD;
  TaskBoard.openAddLane();
  assert.strictEqual(modal, null);
  assert.strictEqual(toasts[0][0], 'No projects found');
});

const TWO_LANES = {
  projects: {
    'C--work-zeta': { parallel: false, stages: [{ id: 'plan', title: 'Plan' }] },
    'C--work-zeta~2': { parallel: true, stages: [{ id: 'fix', title: 'Fix' }, { id: 'test', title: 'Test' }] }
  },
  projectBranches: { 'C--work-zeta': 'main', 'C--work-zeta~2': 'main' },
  cards: [
    { id: 'a', title: 'First lane', notes: '', project: 'C--work-zeta', column: 'todo' },
    { id: 'b', title: 'Second lane', notes: '', project: 'C--work-zeta', lane: 'C--work-zeta~2', column: 'fix' }
  ]
};

test('another lane of the same project is named "#n" and maps back to its project', () => {
  assert.strictEqual(TaskBoard.projectOf('C--work-zeta~2'), 'C--work-zeta');
  assert.strictEqual(TaskBoard.projectOf('C--work-zeta'), 'C--work-zeta');
  assert.strictEqual(TaskBoard.laneName('C--work-zeta~2'), 'work/zeta #2');
  assert.strictEqual(TaskBoard.laneName('C--work-zeta'), 'work/zeta');
  assert.strictEqual(TaskBoard.laneOf(TWO_LANES.cards[1]), 'C--work-zeta~2');
  assert.strictEqual(TaskBoard.laneOf(TWO_LANES.cards[0]), 'C--work-zeta');
  assert.deepStrictEqual(Array.from(TaskBoard.laneKeys(TWO_LANES)), ['C--work-zeta', 'C--work-zeta~2']);
});

test('two lanes of one project each show their own workflow and tickets', () => {
  const html = TaskBoard.html(TWO_LANES, []);
  const lanes = html.split('<section class="tb-lane"').slice(1);
  assert.strictEqual(lanes.length, 2);
  assert.match(lanes[0], /tb-lane-name">work\/zeta</);
  assert.match(lanes[0], /First lane/);
  assert.ok(!lanes[0].includes('Second lane'));
  assert.ok(!lanes[0].includes('>Fix '));
  assert.match(lanes[1], /tb-lane-name">work\/zeta #2</);
  assert.match(lanes[1], /Second lane/);
  assert.ok(!lanes[1].includes('First lane'));
  assert.match(lanes[1], /Fix <span class="tb-col-count">1</);
  assert.match(lanes[1], /TaskBoard.openWorkflow\('C--work-zeta~2'\)/);
  assert.match(lanes[1], /Sessions.newSessionOS\('C--work-zeta'\)/);
  assert.match(html, />work\/zeta #2<\/button>/, 'the lane has its own chip');
});

test('lanes of a project sort by number, #10 after #9', () => {
  const projects = {};
  ['', '~10', '~2', '~9'].forEach(k => { projects['C--work-zeta' + k] = {}; });
  assert.deepStrictEqual(Array.from(TaskBoard.laneKeys({ projects })), ['C--work-zeta', 'C--work-zeta~2', 'C--work-zeta~9', 'C--work-zeta~10']);
});

test('an empty first lane can be removed only after the project\'s other lanes', () => {
  const board = { projects: { 'C--work-zeta': {}, 'C--work-zeta~2': {} }, cards: [] };
  let html = TaskBoard.html(board, []);
  assert.ok(!html.includes("TaskBoard.removeLane('C--work-zeta')"));
  assert.match(html, /TaskBoard.removeLane\('C--work-zeta~2'\)/);
  html = TaskBoard.html({ projects: { 'C--work-zeta': {} }, cards: [] }, []);
  assert.match(html, /TaskBoard.removeLane\('C--work-zeta'\)/);
});

test('a ticket running in one lane blocks switching branch in every lane of the project', () => {
  const html = TaskBoard.html(TWO_LANES, []);
  const lanes = html.split('<section class="tb-lane"').slice(1);
  lanes.forEach(l => assert.match(l, /tb-lane-git"[^>]*disabled/));
});

test('a new ticket from another lane of a project is added to that lane', async () => {
  const calls = [];
  let modal = null;
  const fields = { 'tb-title': { value: 'T' }, 'tb-notes': { value: 'N' } };
  Object.assign(context, {
    openModal: m => { modal = m; },
    formGroup: (label, input) => `<label>${label}</label>${input}`,
    setTimeout: () => {},
    toast: () => {},
    document: { getElementById: id => fields[id] || null, querySelectorAll: () => [] },
    api: async (url, opts) => { calls.push([url, opts]); return {}; },
    Projects: { data: [{ slug: 'C--work-zeta' }], selectHtml: id => `<select id="${id}"></select>` }
  });
  TaskBoard.board = TWO_LANES;
  const load = TaskBoard.load;
  TaskBoard.load = async () => {};
  try {
    TaskBoard.openEditor(null, 'C--work-zeta~2');
    assert.doesNotMatch(modal.body, /<select/);
    assert.match(modal.body, /work\/zeta #2/);
    assert.match(modal.body, /Fix/);
    await modal.buttons[modal.buttons.length - 1].onClick();
  } finally {
    TaskBoard.load = load;
  }
  assert.deepStrictEqual(plain(calls), [['/api/task-board/cards', { method: 'POST', body: { title: 'T', notes: 'N', skip: [], project: 'C--work-zeta', lane: 'C--work-zeta~2' } }]]);
});

test('the preview message box sends to the ticket session, also while Claude works; Shift+Enter does not send', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'C--p', sessionSlug: 'C--p-wt', sessionId: 's1' }], api: async () => ({}) });
  const calls = [];
  let state = 'busy';
  context.api = async (url, opts) => {
    calls.push([url, opts && opts.body && opts.body.text]);
    if (url.endsWith('/input-state')) return { state };
    if (url.endsWith('/input')) return { ok: true };
    return { total: 0, messages: [] };
  };
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  await new Promise(r => setImmediate(r));
  const el = appended[0];
  assert.strictEqual(el.text.disabled, false, 'busy: a message can still be sent');
  assert.strictEqual(el.note.textContent, 'working');
  el.text.value = 'line\nmore';
  let prevented = 0;
  el.text.onkeydown({ key: 'Enter', shiftKey: true, preventDefault: () => prevented++ });
  assert.strictEqual(prevented, 0);
  el.text.onkeydown({ key: 'Enter', shiftKey: false, preventDefault: () => prevented++ });
  await new Promise(r => setImmediate(r));
  assert.strictEqual(prevented, 1);
  assert.deepStrictEqual(calls.filter(c => c[1]), [['/api/projects/C--p-wt/sessions/s1/input', 'line\nmore']]);
  assert.strictEqual(el.text.value, '');
  state = 'question';
  await TaskBoard.loadPreviewInput(TaskBoard._preview);
  assert.strictEqual(el.text.disabled, true);
  assert.strictEqual(el.note.textContent, 'answer first');
});

test('a sent preview message shows in the conversation right away', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({}) });
  let messages = [{ text: 'old' }];
  context.api = async url => {
    if (url.endsWith('/input-state')) return { state: 'ready' };
    if (url.endsWith('/input')) { messages = [{ text: 'mine' }, ...messages]; return { ok: true }; }
    return { total: messages.length, hasMore: false, messages };
  };
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  await new Promise(r => setImmediate(r));
  const el = appended[0];
  assert.strictEqual(el.list.innerHTML, '<msg>old</msg>');
  el.text.value = 'hi';
  await TaskBoard.sendPreviewInput(TaskBoard._preview);
  await new Promise(r => setImmediate(r));
  assert.strictEqual(el.list.innerHTML, '<msg>mine</msg><msg>old</msg>');
});

test('an open preview refreshes its conversation at the refresh rate and stops once closed', async () => {
  let messages = [{ text: 'a' }];
  const calls = [];
  const { timers, intervals, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }],
    api: async url => { calls.push(url); return { total: messages.length, hasMore: false, messages }; }
  });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  const el = appended[0];
  assert.strictEqual(intervals.length, 1);
  assert.strictEqual(intervals[0].ms, 5000);
  messages = [{ text: 'reply' }, { text: 'a' }];
  await intervals[0].fn();
  assert.strictEqual(el.list.innerHTML, '<msg>reply</msg><msg>a</msg>');
  assert.strictEqual(calls[1], '/api/projects/p/sessions/s1?offset=0&limit=20');
  TaskBoard.hidePreview();
  assert.ok(intervals[0].cleared);
});

test('a sent preview message logged a moment later still shows: short refreshes until it does', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({}) });
  let messages = [{ text: 'old' }];
  context.api = async url => {
    if (url.endsWith('/input-state')) return { state: 'ready' };
    if (url.endsWith('/input')) return { ok: true };
    return { total: messages.length, hasMore: false, messages };
  };
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  await new Promise(r => setImmediate(r));
  const el = appended[0];
  el.text.value = 'hi';
  await TaskBoard.sendPreviewInput(TaskBoard._preview);
  await new Promise(r => setImmediate(r));
  assert.strictEqual(el.list.innerHTML, '<msg>old</msg>');
  const retry = timers[timers.length - 1];
  assert.strictEqual(retry.ms, 500);
  messages = [{ text: 'hi' }, { text: 'old' }];
  retry.fn();
  await new Promise(r => setImmediate(r));
  assert.strictEqual(el.list.innerHTML, '<msg>hi</msg><msg>old</msg>');
  const count = timers.length;
  await new Promise(r => setImmediate(r));
  assert.strictEqual(timers.length, count, 'no more retries once it shows');
});

test('a preview refresh with unchanged messages leaves the list as is, though rendering differs each time', async () => {
  const { timers, intervals, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }],
    api: async () => ({ total: 1, hasMore: false, messages: [{ text: 'tool' }] })
  });
  let n = 0;
  context.Sessions.renderMessage = m => `<msg id="${++n}">${m.text}</msg>`;
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  const el = appended[0];
  const before = el.list.innerHTML;
  await intervals[0].fn();
  assert.strictEqual(el.list.innerHTML, before);
});

test('a preview refresh waits out a page load, keeps the paging place, and fills nothing once the preview closed', async () => {
  const calls = [];
  let release;
  const page = i => ({ text: 'm' + i });
  const { timers, intervals, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }],
    api: async url => {
      calls.push(url);
      if (url.includes('offset=20&')) { await new Promise(r => { release = r; }); return { total: 30, hasMore: false, messages: [page(20)] }; }
      if (url.includes('limit=21')) { await new Promise(r => { release = r; }); return { total: 31, hasMore: true, messages: [page('new')] }; }
      return { total: 30, hasMore: true, messages: Array.from({ length: 20 }, (_, i) => page(i)) };
    }
  });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  const p = TaskBoard._preview, el = appended[0];
  const more = TaskBoard.loadPreviewPage(p);
  await intervals[0].fn();
  assert.strictEqual(calls.length, 2, 'no refresh while a page loads');
  release();
  await more;
  assert.strictEqual(p.offset, 21);
  const refresh = intervals[0].fn();
  el.scrollTop = 1600;
  el.onscroll();
  assert.strictEqual(calls.length, 3, 'no page load while a refresh runs');
  assert.match(calls[2], /offset=0&limit=21$/);
  TaskBoard.hidePreview();
  const html = el.list.innerHTML;
  release();
  await refresh;
  assert.strictEqual(el.list.innerHTML, html);
});

test('a preview refresh after paging reloads all shown messages and pages on from there', async () => {
  const calls = [];
  const { timers, intervals, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }],
    api: async url => {
      calls.push(url);
      if (url.includes('limit=25')) return { total: 40, hasMore: true, messages: Array.from({ length: 25 }, (_, i) => ({ text: 'r' + i })) };
      if (url.includes('offset=20&')) return { total: 40, hasMore: true, messages: Array.from({ length: 5 }, (_, i) => ({ text: 'o' + i })) };
      return { total: 40, hasMore: true, messages: Array.from({ length: 20 }, (_, i) => ({ text: 'n' + i })) };
    }
  });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  const el = appended[0];
  el.scrollTop = 0;
  await TaskBoard.loadPreviewPage(TaskBoard._preview);
  el.scrollTop = 0;
  await intervals[0].fn();
  assert.match(calls[2], /offset=0&limit=25$/);
  assert.strictEqual(TaskBoard._preview.offset, 25);
  el.scrollTop = 1600;
  el.onscroll();
  assert.match(calls[3], /offset=25&limit=20$/);
});

test('the preview stays open while its message box has focus', async () => {
  const { timers, appended } = previewEnv({ cards: [{ id: 'a', project: 'p', sessionId: 's1' }], api: async () => ({ total: 0, messages: [] }) });
  TaskBoard.hoverCard('a');
  await timers[0].fn();
  const el = appended[0];
  context.document.activeElement = el.text;
  el.contains = n => n === el.text;
  context.document.elementFromPoint = () => null;
  TaskBoard.leavePreview();
  TaskBoard.checkPreview();
  assert.strictEqual(TaskBoard._preview.id, 'a');
  assert.ok(!el.removed);
  context.document.activeElement = null;
  el.text.onblur();
  assert.ok(el.removed, 'closes once the box loses focus with the pointer outside');
});

test('view: Compact by default, Board when the old Compact switch was off, else the chosen view', () => {
  const store = {};
  context.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } };
  assert.strictEqual(TaskBoard.view(), 'compact');
  store[TaskBoard.COMPACT_KEY] = '0';
  assert.strictEqual(TaskBoard.view(), 'board');
  for (const v of ['pipeline', 'radar', 'board', 'compact']) {
    store[TaskBoard.VIEW_KEY] = v;
    assert.strictEqual(TaskBoard.view(), v);
    assert.strictEqual(TaskBoard.compact(), v === 'compact');
  }
  store[TaskBoard.VIEW_KEY] = 'bogus';
  assert.strictEqual(TaskBoard.view(), 'board');
  delete context.localStorage;
});

test('the board header has a View menu with Board, Compact, Pipeline and Radar', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf-8');
  assert.doesNotMatch(index, /task-board-compact-btn/);
  for (const v of ['board', 'compact', 'pipeline', 'radar']) assert.ok(index.includes(`TaskBoard.setView('${v}')`), v);
});

test('Board and Compact views render the Kanban', () => {
  assert.strictEqual(TaskBoard.viewHtml(STAGED, [], 'board'), TaskBoard.html(STAGED, [], false));
  assert.strictEqual(TaskBoard.viewHtml(STAGED, [], 'compact'), TaskBoard.html(STAGED, [], true));
});

const VIZ = {
  projects: { p: { parallel: false, stages: [
    { id: 's-a', title: 'Plan', branches: [{ when: 'question', to: 'done' }] },
    { id: 's-b', title: 'Build' },
    { id: 's-c', title: 'Review', next: 's-a' }] } },
  cards: [
    { id: 't', title: 'Todo <x>', notes: '', project: 'p', column: 'todo' },
    { id: 'r', title: 'Run', notes: '', project: 'p', column: 's-b', run: { status: 'running' } },
    { id: 'n', title: 'Ask', notes: '', project: 'p', column: 's-c', run: { status: 'needs_input' } },
    { id: 'd', title: 'Done', notes: '', project: 'p', column: 'done' }
  ]
};

test('ticket status for the Pipeline and Radar colours', () => {
  assert.strictEqual(TaskBoard.vizStatus({ column: 'todo', closed: true }), 'closed');
  assert.strictEqual(TaskBoard.vizStatus({ column: 'ready' }), 'starting');
  assert.strictEqual(TaskBoard.vizStatus({ column: 'finalize', finalized: true }), 'ready');
  assert.strictEqual(TaskBoard.vizStatus({ column: 's-b', run: { status: 'conflict' } }), 'conflict');
  assert.strictEqual(TaskBoard.vizStatus({ column: 'done' }), 'done');
  assert.strictEqual(TaskBoard.vizStatus({ column: 'todo' }), 'idle');
});

test('Pipeline: one station per column, tickets under their station, branch and jump arcs', () => {
  const html = TaskBoard.viewHtml(VIZ, [], 'pipeline');
  assert.strictEqual((html.match(/class="tb-pl-station/g) || []).length, 7);
  assert.deepStrictEqual(Array.from(html.matchAll(/tb-pl-name" title="([^"]+)"/g), m => m[1]), ['ToDo', 'Ready', 'Plan', 'Build', 'Review', 'Finalize', 'Done']);
  assert.match(html, /tb-viz-ticket tb-viz--running" draggable="true" data-id="r"/);
  assert.match(html, /Todo &lt;x&gt;/);
  assert.match(html, /<title>If question<\/title>/);
  assert.match(html, /<title>Next<\/title>/);
  assert.match(html, /tb-pl-station--alert/);
  assert.match(html, /tb-pl-track tb-pl-track--live/);
  assert.match(html, /class="tb-chips"/);
});

test('Pipeline: the lane head shows the project branch like Board/Compact; Radar does not', () => {
  const withBranch = Object.assign({}, VIZ, { projectBranches: { p: 'feature/<x>' } });
  assert.match(TaskBoard.viewHtml(withBranch, [], 'pipeline'),
    /tb-lane-name">p<\/span>\s*<div class="git-menu tb-lane-branch git-branch-host">\s*<button class="btn btn-sm tb-card-git tb-lane-git"[^>]*onclick="TaskBoard\.openBranchPicker\('p'\)">&#5833; feature\/&lt;x&gt; /);
  assert.doesNotMatch(TaskBoard.viewHtml(Object.assign({}, VIZ, { projectBranches: { p: '' } }), [], 'pipeline'), /tb-lane-git/);
  assert.doesNotMatch(TaskBoard.viewHtml(VIZ, [], 'pipeline'), /tb-lane-git/);
  assert.doesNotMatch(TaskBoard.viewHtml(withBranch, [], 'radar'), /tb-lane-git/);
});

test('Pipeline: a lane without a workflow offers Set up', () => {
  assert.match(TaskBoard.viewHtml(BOARD, [], 'pipeline'), /No workflow yet/);
});

test('Radar: a ring per column but Done, ticket dots, a beacon for a waiting ticket, the Done count in the centre', () => {
  const html = TaskBoard.viewHtml(VIZ, [], 'radar');
  assert.strictEqual((html.match(/class="tb-rd-svg"/g) || []).length, 1);
  assert.strictEqual((html.match(/class="tb-rd-ring/g) || []).length, 6);
  assert.strictEqual((html.match(/<g class="tb-viz-ticket/g) || []).length, 3, 'Done tickets are counted, not drawn');
  assert.strictEqual((html.match(/tb-rd-beacon/g) || []).length, 1);
  assert.match(html, /tb-rd-core-text"[^>]*>1</);
  assert.match(html, /class="tb-rd-sweep"/);
  assert.match(html, /aria-label="Todo &lt;x&gt;"/);
});

test('Radar: the disc scales by viewBox, no fixed width or height', () => {
  const svg = TaskBoard.viewHtml(VIZ, [], 'radar').match(/<svg class="tb-rd-svg"[^>]*>/)[0];
  assert.match(svg, /viewBox="0 0 300 300"/);
  assert.doesNotMatch(svg, /\s(width|height)=/);
});

test('Radar: fits the view height, the disc sized by height and the legend scrolling', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf-8');
  const rule = sel => css.match(new RegExp(`\\n${sel.replace(/[\\^$.*+?()[\]{}|>:]/g, '\\$&')}\\s*\\{([^}]*)\\}`))[1];
  assert.match(rule('#task-board-body:has(> .tb-rd-lane)'), /height:\s*100%;/);
  assert.match(rule('.tb-rd-lane'), /min-height:\s*0;/);
  assert.match(rule('.tb-rd-body'), /min-height:\s*0;/);
  assert.match(rule('.tb-rd-svg'), /height:\s*100%;/);
  assert.match(rule('.tb-rd-svg'), /aspect-ratio:\s*1;/);
  assert.match(rule('.tb-rd-legend'), /overflow-y:\s*auto;/);
});

test('Radar and Pipeline: a refresh keeps the animations phase (each starts at the timeline origin)', () => {
  const timing = iterations => ({ getComputedTiming: () => ({ iterations }) });
  const anims = [
    { animationName: 'tb-pl-flow', startTime: 812, effect: timing(Infinity) },
    { animationName: 'tb-rd-spin', startTime: null, effect: timing(Infinity) },
    { animationName: 'fadeIn', startTime: 300, effect: timing(1) },
    { transitionProperty: 'width', startTime: 400, effect: timing(1) }
  ];
  let opts;
  TaskBoard.keepAnimationPhase({ getAnimations: o => { opts = o; return anims; } });
  assert.strictEqual(opts.subtree, true); // opts comes from the vm realm, so no deepStrictEqual
  assert.deepStrictEqual(anims.map(a => a.startTime), [0, 0, 300, 400], 'one-shot animations and transitions are left alone');
});

test('Radar: no sweep while nothing runs', () => {
  const idle = { projects: VIZ.projects, cards: [VIZ.cards[0], { id: 'q', title: 'q', notes: '', project: 'p', column: 'ready' }] };
  assert.doesNotMatch(TaskBoard.viewHtml(idle, [], 'radar'), /tb-rd-sweep/);
});

test('Pipeline and Radar: hidden lanes and an empty board', () => {
  for (const v of ['pipeline', 'radar']) {
    assert.match(TaskBoard.viewHtml(VIZ, ['p'], v), /All lanes are hidden/);
    assert.match(TaskBoard.viewHtml({ cards: [], projects: {} }, [], v), /No tickets yet/);
  }
});

test('Pipeline: tickets drag, show the to-do and delete icons, and each station is a drop target', () => {
  const board = { projects: VIZ.projects, cards: VIZ.cards.concat([{ id: 'f', title: 'Fin', notes: '', project: 'p', column: 'finalize' }]) };
  const html = TaskBoard.viewHtml(board, [], 'pipeline');
  assert.match(html, /tb-viz-ticket tb-viz--idle" draggable="true" data-id="t"[\s\S]*?ondragstart="TaskBoard\.onDragStart\(event\)"/);
  const ticket = id => html.match(new RegExp(`data-id="${id}"[\\s\\S]*?</div>`))[0];
  assert.match(ticket('t'), /tb-card-delete/, 'ToDo can be deleted');
  assert.match(ticket('d'), /tb-card-delete/, 'Done can be deleted');
  assert.match(ticket('d'), /tb-card-memo/, 'Done has to-dos');
  assert.match(ticket('f'), /tb-card-memo/, 'Finalize has to-dos');
  assert.doesNotMatch(ticket('r'), /tb-card-delete|tb-card-memo/, 'a running stage has neither');
  for (const col of ['todo', 'ready', 's-a', 'finalize', 'done']) {
    assert.match(html, new RegExp(`class="tb-pl-col" data-lane="p" data-column="${col}"\\s+ondragover="TaskBoard\\.onDragOver\\(event\\)"`), col);
  }
});

const RADAR = {
  projects: {
    'C--work-alpha': { stages: [{ id: 'a1', title: 'Plan' }, { id: 'a2', title: 'Build' }] },
    'C--work-zeta': { stages: [{ id: 'z1', title: 'Plan' }, { id: 'z2', title: 'Test' }, { id: 'z3', title: 'Review' }] }
  },
  cards: [
    { id: 'at', title: 'Alpha todo', notes: '', project: 'C--work-alpha', column: 'todo' },
    { id: 'a2', title: 'Alpha build', notes: '', project: 'C--work-alpha', column: 'a2', run: { status: 'running' } },
    { id: 'z2', title: 'Zeta test', notes: '', project: 'C--work-zeta', column: 'z2', run: { status: 'running' } },
    { id: 'z3', title: 'Zeta review', notes: '', project: 'C--work-zeta', column: 'z3', run: { status: 'running' } },
    { id: 'zd', title: 'Zeta done', notes: '', project: 'C--work-zeta', column: 'done' }
  ]
};
const legendRows = html => Array.from(html.matchAll(/<li class="[^"]*"([^>]*)>\s*<div class="tb-rd-leg-head"><span class="tb-rd-leg-name">([^<]+)<\/span><span class="tb-col-count">(\d+)<\/span>/g),
  m => ({ title: m[2], count: Number(m[3]), drop: (m[1].match(/data-column="([^"]+)"/) || [])[1] || '' }));

test('Radar: one disc for all shown projects, a ring per stage position, shared or "Stage k" titles', () => {
  const html = TaskBoard.viewHtml(RADAR, [], 'radar');
  assert.strictEqual((html.match(/class="tb-rd-svg"/g) || []).length, 1);
  assert.strictEqual((html.match(/class="tb-rd-ring/g) || []).length, 6, 'ToDo, Ready, 3 positions, Finalize');
  assert.deepStrictEqual(legendRows(html).map(r => [r.title, r.count]),
    [['ToDo', 1], ['Ready', 0], ['Plan', 0], ['Stage 2', 2], ['Review', 1], ['Finalize', 0], ['Done', 1]]);
  assert.match(html, /tb-rd-core-text"[^>]*>1</);
  assert.match(html, /<span class="tb-lane-name">2 projects<\/span><span class="git-count-badge">5<\/span>/);
  assert.doesNotMatch(html, /\+ Ticket|tb-workflow-btn/, 'no single project to add to');
});

test('Radar: legend tickets carry project and differing stage, icons, and only ToDo, Ready and Done take drops', () => {
  const html = TaskBoard.viewHtml(RADAR, [], 'radar');
  assert.match(html, /data-id="a2"[\s\S]*?class="tb-viz-tag" title="work\/alpha · Build"/);
  assert.match(html, /data-id="z3"[\s\S]*?class="tb-viz-tag" title="work\/zeta"/, 'stage named like its row is not repeated');
  assert.match(html, /tb-viz-ticket tb-viz--idle" draggable="true" data-id="at"[\s\S]*?tb-card-delete/);
  assert.match(html, /tb-viz-ticket tb-viz--done" draggable="true" data-id="zd"[\s\S]*?tb-card-memo[\s\S]*?tb-card-delete/);
  assert.deepStrictEqual(legendRows(html).filter(r => r.drop).map(r => r.drop), ['todo', 'ready', 'done']);
  assert.doesNotMatch(html, /<li[^>]*data-lane=/, 'rows span projects');
});

test('Radar: filtered to one project it uses its stage titles and has its Workflow and + Ticket', () => {
  const html = TaskBoard.viewHtml(RADAR, ['C--work-alpha'], 'radar');
  assert.deepStrictEqual(legendRows(html).map(r => r.title), ['ToDo', 'Ready', 'Plan', 'Test', 'Review', 'Finalize', 'Done']);
  assert.match(html, /TaskBoard\.openEditor\(null, 'C--work-zeta'\)/);
  assert.doesNotMatch(html, /Alpha/);
  assert.doesNotMatch(html, /class="tb-viz-tag"/, 'no project tag for one project');
});

test('Radar: an All chip, active while no project is hidden; other views have none', () => {
  assert.match(TaskBoard.viewHtml(RADAR, [], 'radar'), /<button class="tb-chip tb-chip--all active" onclick="TaskBoard\.toggleAllLanes\(\)">All<\/button>/);
  assert.match(TaskBoard.viewHtml(RADAR, ['C--work-zeta'], 'radar'), /<button class="tb-chip tb-chip--all" onclick/);
  for (const v of ['board', 'compact', 'pipeline']) assert.doesNotMatch(TaskBoard.viewHtml(RADAR, [], v), /tb-chip--all/, v);
});

test('All chip: shows every lane when any is hidden, else hides them all', () => {
  const store = { [TaskBoard.HIDDEN_KEY]: JSON.stringify(['C--work-zeta']) };
  context.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } };
  const board = TaskBoard.board, render = TaskBoard.render;
  TaskBoard.board = RADAR;
  TaskBoard.render = () => {};
  TaskBoard.toggleAllLanes();
  assert.deepStrictEqual(JSON.parse(store[TaskBoard.HIDDEN_KEY]), []);
  TaskBoard.toggleAllLanes();
  assert.deepStrictEqual(JSON.parse(store[TaskBoard.HIDDEN_KEY]), ['C--work-alpha', 'C--work-zeta']);
  TaskBoard.board = board;
  TaskBoard.render = render;
  delete context.localStorage;
});

test('drops: a Radar row (no lane) takes any project, a lane column only its own; index counts only that project', () => {
  const board = TaskBoard.board;
  TaskBoard.board = RADAR;
  TaskBoard._drag = RADAR.cards.find(c => c.id === 'zd');
  assert.strictEqual(TaskBoard.dropAllowed({ dataset: { column: 'todo' } }), true);
  assert.strictEqual(TaskBoard.dropAllowed({ dataset: { column: 'ready' } }), false);
  assert.strictEqual(TaskBoard.dropAllowed({ dataset: { lane: 'C--work-alpha', column: 'todo' } }), false);
  assert.strictEqual(TaskBoard.dropAllowed({ dataset: { lane: 'C--work-zeta', column: 'todo' } }), true);
  const el = (id, top) => ({ dataset: { id }, getBoundingClientRect: () => ({ top, height: 10 }) });
  const col = { querySelectorAll: () => [el('at', 0), el('z2', 20), el('z3', 40)] };
  assert.strictEqual(TaskBoard.dropIndex(col, 25), 1, 'the Alpha ticket above is not counted');
  TaskBoard._drag = null;
  TaskBoard.board = board;
});

test('a ticket waiting in Finalize says what it waits for: merge, the Post-Finalize workflow or both', () => {
  const saved = TaskBoard.board;
  try {
    TaskBoard.board = { projects: { r: { remoteStages: [{ id: 's-r1', title: 'Push', type: 'prompt', ref: '', prompt: 'p' }] }, p: {} }, cards: [] };
    assert.strictEqual(TaskBoard.finalizedLabel({ project: 'r', worktree: 'cm-1' }), 'merge or Post-Finalize');
    assert.strictEqual(TaskBoard.finalizedLabel({ project: 'r' }), 'Post-Finalize');
    assert.strictEqual(TaskBoard.finalizedLabel({ project: 'p', worktree: 'cm-1' }), 'merge');
    assert.match(TaskBoard.badgeHtml({ project: 'r', column: 'finalize', finalized: true, run: {} }), /tb-badge--ready[^>]*>Post-Finalize</);
  } finally {
    TaskBoard.board = saved;
  }
});

test('the session banner names a Post-Finalize stage', () => {
  assert.match(TaskBoard.sessionInfoHtml({ title: 'T', notes: '', column: 'finalize' }, { remote: true, index: 0, total: 2, title: 'Push <x>' }),
    /<strong>T<\/strong> · Post-Finalize stage 1\/2: Push &lt;x&gt;\./);
});

test('the Post-Finalize editor lists its stages, each with name, type, skill and prompt, and can add more', () => {
  const html = TaskBoard.remoteHtml(Object.assign({}, WF, { remoteStages: [
    { id: 's-r1', title: 'Push <it>', type: 'prompt', ref: '', prompt: 'git push' },
    { id: 's-r2', title: 'Docs', type: 'skill', ref: 'writing-plans', prompt: '' }
  ] }));
  assert.match(html, /may push, open a pull request or call other systems/);
  assert.strictEqual((html.match(/tb-wf-remote-row/g) || []).length, 2);
  assert.match(html, /value="Push &lt;it&gt;"/);
  assert.match(html, />git push<\/textarea>/);
  assert.match(html, /<option value="writing-plans" selected>/);
  assert.match(html, /TaskBoard\.wfRemoteRemove\(1\)/);
  assert.match(html, /\+ Add stage<\/button>/);
  assert.match(html, /<textarea rows="3"/);
  assert.doesNotMatch(TaskBoard.remoteHtml(Object.assign({}, WF, { remoteStages: [] })), /tb-wf-remote-list/);
});

test('the Post-Finalize editor picks one new session for all stages or one per stage', () => {
  context.formGroup = (label, input) => `<label>${label}</label>${input}`;
  const html = TaskBoard.remoteHtml(Object.assign({}, WF, { remoteStages: [] }));
  assert.match(html, /<label>Sessions<\/label><select id="tb-pf-sessions"/);
  assert.match(html, /<option value="shared" selected>One new session for all stages<\/option><option value="stage">A new session for each stage<\/option>/);
  assert.match(TaskBoard.remoteHtml(Object.assign({}, WF, { remoteStages: [], remoteSessions: 'stage' })), /<option value="stage" selected>/);
});

test('a ticket window links its Post-Finalize sessions', () => {
  let modal = null;
  Object.assign(context, {
    openModal: m => { modal = m; },
    formGroup: (label, input) => `<label>${label}</label>${input}`,
    setTimeout: () => {},
    Projects: { data: [{ slug: 'p' }], selectHtml: () => '' }
  });
  TaskBoard.board = {
    projects: { p: {} },
    cards: [
      { id: 'd', project: 'p', column: 'done', sessionId: 's1', postSessions: [{ sessionId: 'a1', sessionSlug: 'wt', title: 'Push <x>' }, { sessionId: 'a2', title: 'PR' }] },
      { id: 'e', project: 'p', column: 'done', sessionId: 's2' }
    ]
  };
  TaskBoard.openEditor('d');
  assert.match(modal.body, /<label>Post-Finalize sessions<\/label><a href="#session-detail\/wt\/a1"[^>]*>Push &lt;x&gt;<\/a> · <a href="#session-detail\/p\/a2"[^>]*>PR<\/a>/);
  TaskBoard.openEditor('e');
  assert.doesNotMatch(modal.body, /Post-Finalize sessions/);
});

test('the main workflow editor has no Post-Finalize list, and says to keep stages up to Finalize local', () => {
  const html = TaskBoard.workflowHtml(Object.assign({}, WF, { remoteStages: [{ id: 's-r1', title: 'Push', type: 'prompt', ref: '', prompt: 'git push' }] }));
  assert.doesNotMatch(html, /tb-wf-remote/);
  assert.match(html, /Keep every stage up to Finalize local: no push, pull request or calls to other systems\. Put those in the Post-Finalize workflow\./);
});

test('each lane head has a Post-Finalize button with its stage count', () => {
  const board = { projects: { p: { stages: [{ id: 'plan', title: 'Plan' }], remoteStages: [{ id: 's-r1', title: 'Push' }, { id: 's-r2', title: 'PR' }] }, q: { stages: [] } }, cards: [] };
  assert.match(TaskBoard.laneHtml(board, 'p'), /TaskBoard\.openPostFinalize\('p'\)"[^>]*>Post-Finalize · 2<\/button>/);
  assert.match(TaskBoard.laneHtml(board, 'q'), /TaskBoard\.openPostFinalize\('q'\)"[^>]*>Post-Finalize<\/button>/);
  assert.match(TaskBoard.pipelineLaneHtml(board, 'p'), /Post-Finalize · 2<\/button>/);
});

const POST_BOARD = {
  projects: { p: { stages: [{ id: 'plan', title: 'Plan' }], remoteStages: [{ id: 's-r1', title: 'Push' }, { id: 's-r2', title: 'PR' }] } },
  cards: [
    { id: 'w', project: 'p', column: 'finalize', finalized: true, title: 'Waiting', run: { status: 'done' } },
    { id: 'r', project: 'p', column: 'finalize', remoteStage: 1, title: 'Running', run: { status: 'running' } }
  ]
};
const colCards = (html, title) => {
  const at = html.indexOf(`<div class="tb-col-head">${title} `);
  const next = html.indexOf('<div class="tb-col-head">', at + 1);
  return html.slice(at, next === -1 ? undefined : next);
};

test('the Post-Finalize stages are columns between Finalize and Done, showing who runs which; nothing drops there', () => {
  const columns = TaskBoard.laneColumns(POST_BOARD, 'p');
  assert.deepStrictEqual(Array.from(columns, c => c.title), ['ToDo', 'Ready', 'Plan', 'Finalize', 'Push', 'PR', 'Done']);
  assert.deepStrictEqual(Array.from(TaskBoard.laneColumns(POST_BOARD, 'p', true), c => c.title), ['ToDo', 'Ready', 'In progress', 'Finalize', 'Post-Finalize', 'Done']);
  const html = TaskBoard.laneHtml(POST_BOARD, 'p');
  assert.match(colCards(html, 'Finalize'), /data-id="w"/);
  assert.doesNotMatch(colCards(html, 'Finalize'), /data-id="r"/);
  assert.doesNotMatch(colCards(html, 'Push'), /data-id="/);
  assert.match(colCards(html, 'PR'), /data-id="r"/);
  assert.strictEqual((html.match(/tb-col--post/g) || []).length, 2);
  assert.doesNotMatch(html, /data-column="post/);
  assert.match(colCards(TaskBoard.laneHtml(POST_BOARD, 'p', true), 'Post-Finalize'), /data-id="r"/);
});

test('a ticket skipping a Post-Finalize stage shows in the column of the stage it runs', () => {
  const board = Object.assign({}, POST_BOARD, { cards: [
    { id: 'r', project: 'p', column: 'finalize', remoteStage: 0, skip: ['s-r1'], title: 'Running', run: { status: 'running' } }
  ] });
  const html = TaskBoard.laneHtml(board, 'p');
  assert.doesNotMatch(colCards(html, 'Push'), /data-id="/);
  assert.match(colCards(html, 'PR'), /data-id="r"/);
});

test('a ticket skipping every Post-Finalize stage offers no Post-Finalize run', () => {
  const saved = TaskBoard.board;
  try {
    TaskBoard.board = POST_BOARD;
    const card = { project: 'p', worktree: 'cm-1', skip: ['s-r1', 's-r2'] };
    assert.deepStrictEqual(TaskBoard.remoteStagesOf(card), []);
    assert.strictEqual(TaskBoard.finalizedLabel(card), 'merge');
    assert.deepStrictEqual(TaskBoard.remoteStagesOf({ project: 'p', skip: ['s-r1'] }).map(s => s.id), ['s-r2']);
  } finally {
    TaskBoard.board = saved;
  }
});

test('a Pipeline lane without main stages offers Set up, even when it has Post-Finalize stages', () => {
  const board = { projects: { p: { stages: [], remoteStages: [{ id: 's-r1', title: 'Push' }] } }, cards: [] };
  assert.match(TaskBoard.pipelineLaneHtml(board, 'p'), /No workflow yet/);
  assert.doesNotMatch(TaskBoard.pipelineLaneHtml(POST_BOARD, 'p'), /No workflow yet/);
});

test('Pipeline stations share the lane width, never narrower than PL_STATION_W', () => {
  assert.strictEqual(TaskBoard.plStationWidth(5, 1400), 280);
  assert.strictEqual(TaskBoard.plStationWidth(5, 500), TaskBoard.PL_STATION_W);
  assert.strictEqual(TaskBoard.plStationWidth(5, undefined), TaskBoard.PL_STATION_W);
  const n = TaskBoard.stations(POST_BOARD, 'p').length;
  const pl = TaskBoard.pipelineLaneHtml(POST_BOARD, 'p', n * 200 + 3);
  assert.match(pl, new RegExp(`class="tb-pl-map" style="width:${n * 200}px"`));
  assert.match(pl, /grid-template-columns:repeat\(\d+, 200px\)/);
  assert.match(pl, new RegExp(`<svg class="tb-pl-svg" width="${n * 200}"`));
  assert.match(TaskBoard.viewHtml(POST_BOARD, [], 'pipeline', n * 200), /repeat\(\d+, 200px\)/);
});

test('the lane width is the board body less its padding and the lane border', () => {
  context.getComputedStyle = () => ({ paddingLeft: '16px', paddingRight: '16px' });
  assert.strictEqual(TaskBoard.plLaneWidth({ clientWidth: 1000 }), 965);
  delete context.getComputedStyle;
});

test('the Pipeline view redraws when the board width changes, not in other views or during a drag', () => {
  let fire;
  context.ResizeObserver = class { constructor(cb) { fire = cb; } observe() {} };
  context.getComputedStyle = () => ({ paddingLeft: '0', paddingRight: '0' });
  let view = 'pipeline';
  context.localStorage = { getItem: k => (k === TaskBoard.VIEW_KEY ? view : null), setItem() {} };
  const doc = context.document;
  context.document = { querySelector: () => null };
  const el = { clientWidth: 1002 };
  const render = TaskBoard.render;
  let renders = 0;
  TaskBoard.render = () => { renders++; };
  TaskBoard._bodyResize = null;
  TaskBoard._plWidth = 999;
  TaskBoard.observeBodyWidth(el);
  fire();
  assert.strictEqual(renders, 0, 'same width');
  el.clientWidth = 0;
  fire();
  assert.strictEqual(renders, 0, 'board hidden');
  el.clientWidth = 1402;
  TaskBoard._drag = {};
  fire();
  assert.strictEqual(renders, 0, 'during a drag');
  TaskBoard._drag = null;
  view = 'board';
  fire();
  assert.strictEqual(renders, 0, 'another view');
  view = 'pipeline';
  fire();
  assert.strictEqual(renders, 1);
  TaskBoard.render = render;
  TaskBoard._bodyResize = null;
  context.document = doc;
  delete context.ResizeObserver;
  delete context.getComputedStyle;
  delete context.localStorage;
});

test('a Pipeline ticket shows its heading and description; Radar only the heading', () => {
  const titled = { id: 't', title: 'Fix <it>', notes: 'Line one\nLine two', column: 'todo' };
  const html = TaskBoard.vizTicketHtml(titled, '', true);
  assert.match(html, /<span class="tb-viz-title">Fix &lt;it&gt;<\/span><span class="tb-viz-desc">Line one\nLine two<\/span>/);
  const untitled = TaskBoard.vizTicketHtml({ id: 'u', title: '', notes: 'Heading\nRest of it', column: 'todo' }, '', true);
  assert.match(untitled, /<span class="tb-viz-title">Heading<\/span><span class="tb-viz-desc">Rest of it<\/span>/);
  assert.doesNotMatch(TaskBoard.vizTicketHtml({ id: 'v', title: 'Only', notes: '', column: 'todo' }, '', true), /tb-viz-desc/);
  assert.doesNotMatch(TaskBoard.vizTicketHtml(titled, 'tag'), /tb-viz-desc|tb-viz-title/);
  assert.match(TaskBoard.pipelineLaneHtml(POST_BOARD, 'p'), /tb-viz-text--full/);
});

test('Pipeline and Radar show the Post-Finalize stages as stations after Finalize', () => {
  assert.deepStrictEqual(Array.from(TaskBoard.stations(POST_BOARD, 'p'), s => s.title), ['ToDo', 'Ready', 'Plan', 'Finalize', 'Push', 'PR', 'Done']);
  const pl = TaskBoard.pipelineLaneHtml(POST_BOARD, 'p');
  const col = name => pl.slice(pl.indexOf(`title="${name}">${name}</div>`), pl.indexOf('</div></div>', pl.indexOf(`title="${name}">${name}</div>`)) + 12);
  assert.match(col('PR'), /data-id="r"/);
  assert.doesNotMatch(col('Finalize'), /data-id="r"/);
  assert.match(col('Finalize'), /data-id="w"/);
  const radar = TaskBoard.radarStations(POST_BOARD, ['p']);
  assert.deepStrictEqual(Array.from(radar, s => s.title), ['ToDo', 'Ready', 'Plan', 'Finalize', 'Push', 'PR', 'Done']);
  const has = title => POST_BOARD.cards.filter(radar.find(s => s.title === title).has).map(c => c.id);
  assert.deepStrictEqual([has('Finalize'), has('Push'), has('PR')], [['w'], [], ['r']]);
});

test('Radar puts a ticket skipping a Post-Finalize stage on the ring of the stage it runs', () => {
  const board = Object.assign({}, POST_BOARD, { cards: [
    { id: 'r', project: 'p', column: 'finalize', remoteStage: 0, skip: ['s-r1'], title: 'Running', run: { status: 'running' } }
  ] });
  const radar = TaskBoard.radarStations(board, ['p']);
  const has = title => board.cards.filter(radar.find(s => s.title === title).has).map(c => c.id);
  assert.deepStrictEqual([has('Push'), has('PR')], [[], ['r']]);
});

test('a skill stage whose skill only the user can run warns in the stage panel and the remote list', () => {
  const available = [{ kind: 'skill', name: 'qa-note', source: 'project', modelInvocable: false }, { kind: 'skill', name: 'plans', source: 'project', modelInvocable: true }];
  const stage = { id: 's-a', title: 'QA', type: 'skill', ref: 'qa-note', prompt: '' };
  const wf = { slug: 'p', stages: [stage], available, missing: [], sel: { node: 's-a' } };
  assert.match(Flow.panelHtml(wf), /Claude cannot run this skill/);
  assert.ok(!Flow.panelHtml(Object.assign({}, wf, { stages: [Object.assign({}, stage, { ref: 'plans' })] })).includes('Claude cannot run this skill'));
  assert.match(TaskBoard.remoteHtml({ remoteStages: [stage], available }), /Claude cannot run this skill/);
});

test('a card whose stage message was not sent says so with Send again', () => {
  const card = { id: 'c1', title: 'T', notes: '', project: 'p', column: 's-a', run: { status: 'needs_input', message: 'The message was not sent', unsent: true } };
  const html = TaskBoard.cardHtml(card, null, false);
  assert.match(html, /tb-card-unsent/);
  assert.match(html, />not sent</);
  assert.match(html, /TaskBoard\.land\('c1', 'resend'\)">Send again/);
  const plainCard = TaskBoard.cardHtml(Object.assign({}, card, { run: { status: 'needs_input', message: 'x' } }), null, false);
  assert.ok(!plainCard.includes('Send again'));
});

test('the session banner names Finalize after the last stage on the path', () => {
  const card = { id: 'c1', title: 'T', notes: '', column: 's-a', run: { status: 'running' } };
  assert.match(TaskBoard.sessionInfoHtml(card, { index: 4, total: 5, last: true, title: 'QA note' }), /stage 5\/5: QA note → Finalize/);
  assert.ok(!TaskBoard.sessionInfoHtml(card, { index: 0, total: 5, last: false, title: 'Plan' }).includes('Finalize'));
});

test('a card names the stages it skips; the editor lists the lane stages to skip', () => {
  const saved = TaskBoard.board;
  TaskBoard.board = { cards: [], projects: { p: { stages: [{ id: 's-a', title: 'Read' }, { id: 's-b', title: 'Plan <x>' }] } } };
  try {
    const card = { id: 'k', title: 't', notes: '', project: 'p', column: 'todo', skip: ['s-b'] };
    assert.match(TaskBoard.cardHtml(card, null, false), /tb-card-skip" title="Skips: Plan &lt;x&gt;">Skips 1 stage</);
    assert.ok(!TaskBoard.cardHtml(Object.assign({}, card, { skip: [] }), null, false).includes('tb-card-skip'));
    const field = TaskBoard.skipFieldHtml('p', ['s-b'], true);
    assert.match(field, /value="s-a"> Read/);
    assert.match(field, /value="s-b" checked> Plan &lt;x&gt;/);
    assert.match(TaskBoard.skipFieldHtml('p', [], false), /value="s-a" disabled>/);
    assert.strictEqual(TaskBoard.skipFieldHtml('none', [], true), '');
    assert.doesNotMatch(field, /Skip Post-Finalize stages/);
    TaskBoard.board.projects.p.remoteStages = [{ id: 's-r1', title: 'Push' }];
    const post = TaskBoard.skipFieldHtml('p', ['s-r1'], true);
    assert.match(post, /Skip Post-Finalize stages[\s\S]*value="s-r1" checked> Push/);
    const waiting = TaskBoard.skipFieldHtml('p', [], false, true);
    assert.match(waiting, /value="s-a" disabled>/, 'in Finalize the workflow stages stay read-only');
    assert.match(waiting, /value="s-r1"> Push/, 'the Post-Finalize ones can still be picked');
    assert.match(TaskBoard.cardHtml(Object.assign({}, card, { skip: ['s-b', 's-r1'] }), null, false), /title="Skips: Plan &lt;x&gt;, Push">Skips 2 stages</);
  } finally {
    TaskBoard.board = saved;
  }
});

test('several previews stay pinned at once: a pinned one no longer blocks hovering another, and the same ticket opens once', async () => {
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }, { id: 'b', project: 'p', sessionId: 's2' }, { id: 'c', project: 'p', sessionId: 's3' }],
    api: async () => ({ total: 0, messages: [] })
  });
  context.document.elementFromPoint = () => null;
  const pinClick = { target: { closest: s => (s === '.tb-preview-pin' ? {} : null) } };
  TaskBoard.hoverCard('a');
  await timers[timers.length - 1].fn();
  appended[0].onclick(pinClick);
  TaskBoard.hoverCard('b');
  await timers[timers.length - 1].fn();
  appended[1].onclick(pinClick);
  TaskBoard.hoverCard('c');
  await timers[timers.length - 1].fn();
  assert.strictEqual(appended.length, 3);
  assert.deepStrictEqual(TaskBoard._pinned.map(p => p.id), ['a', 'b']);
  assert.strictEqual(TaskBoard._preview.id, 'c');
  assert.ok(!appended[0].removed && !appended[1].removed);
  const before = timers.length;
  TaskBoard.leavePreview();
  timers[timers.length - 1].fn(); // grace over: c closes, the pinned ones stay
  assert.ok(appended[2].removed);
  TaskBoard.hoverCard('a');
  assert.strictEqual(timers.length, before + 1, 'a pinned ticket gets no second preview');
  appended[0].onclick(pinClick); // unpinned with the pointer outside: only a closes
  assert.ok(appended[0].removed);
  assert.ok(!appended[1].removed);
  assert.deepStrictEqual(TaskBoard._pinned.map(p => p.id), ['b']);
  TaskBoard.hidePreview(TaskBoard._pinned[0]);
  assert.deepStrictEqual(TaskBoard._pinned, []);
});

test('a pinned preview set aside by another hover still fills its conversation', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1' }, { id: 'b', project: 'p', sessionId: 's2' }],
    api: async url => { if (url.includes('/s1?')) await gate; return { total: 1, messages: [{ text: url.includes('/s1?') ? 'from a' : 'from b' }] }; }
  });
  context.document.elementFromPoint = () => null;
  TaskBoard.hoverCard('a');
  const shown = timers[0].fn();
  TaskBoard.togglePin();
  TaskBoard.hoverCard('b');
  release();
  await shown;
  assert.strictEqual(appended[0].list.innerHTML, '<msg>from a</msg>');
  TaskBoard.hidePreview(TaskBoard._pinned[0]);
});

test('opening a ticket closes its own previews, while other pinned ones stay; a view switch keeps pinned ones', async () => {
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1', column: 'todo' }, { id: 'b', project: 'p', sessionId: 's2', column: 'todo' }],
    api: async () => ({ total: 0, messages: [] })
  });
  context.document.elementFromPoint = () => null;
  TaskBoard.hoverCard('a');
  await timers[timers.length - 1].fn();
  TaskBoard.togglePin();
  TaskBoard.hoverCard('b');
  await timers[timers.length - 1].fn();
  TaskBoard.togglePin();
  TaskBoard.hideUnpinned();
  assert.ok(!appended[0].removed && !appended[1].removed);
  const openEditor = TaskBoard.openEditor;
  TaskBoard.openEditor = () => {};
  TaskBoard.openCard('a');
  TaskBoard.openEditor = openEditor;
  assert.ok(appended[0].removed);
  assert.ok(!appended[1].removed);
  TaskBoard.hidePreview();
});

test('hovering an active sessions bar pill previews its session above the bar: its ticket, else its title and branch', async () => {
  const calls = [];
  const { timers, appended } = previewEnv({
    cards: [{ id: 'a', project: 'p', sessionId: 's1', title: 'Ticket' }],
    api: async url => { calls.push(url); return { total: 0, messages: [] }; }
  });
  context.document.elementFromPoint = () => null;
  context.ActiveSessionsBar._sessions = [{ slug: 'C--x', sessionId: 's5', title: 'Plain <s>', lastGitBranch: 'main' }];
  const pill = { isConnected: true, dataset: { asbSession: 's5', asbKind: 'os' }, getBoundingClientRect: () => ({ top: 860, bottom: 890, left: 100, right: 220 }) };
  TaskBoard.hoverSession('C--x', 's5', pill);
  assert.strictEqual(TaskBoard._preview.id, 'session:s5');
  await timers[timers.length - 1].fn();
  assert.match(appended[0].innerHTML, /Plain &lt;s&gt;/);
  assert.match(appended[0].innerHTML, /Branch: main/);
  assert.ok(calls.some(u => u.startsWith('/api/projects/C--x/sessions/s5?')));
  assert.deepStrictEqual([appended[0].style.left, appended[0].style.top], ['100px', '372px'], '860 - 8 - 480');
  TaskBoard.hidePreview();
  TaskBoard.hoverSession('C--p', 's1', { isConnected: true, dataset: { asbSession: 's1', asbKind: 'os' }, getBoundingClientRect: () => ({ top: 0, bottom: 30, left: 1500, right: 1590 }) });
  assert.strictEqual(TaskBoard._preview.id, 'a', 'a ticket session previews its ticket');
  await timers[timers.length - 1].fn();
  assert.deepStrictEqual([appended[1].style.left, appended[1].style.top], ['1072px', '38px'], 'bar at the top: below it, inside the window');
  TaskBoard.hidePreview();
});

test('a pinned session preview closes once its session leaves the active sessions bar', async () => {
  const { timers, appended } = previewEnv({ cards: [], api: async () => ({ total: 0, messages: [] }) });
  context.document.elementFromPoint = () => null;
  context.ActiveSessionsBar._sessions = [{ slug: 'C--x', sessionId: 's5', title: 'Plain' }];
  TaskBoard.hoverSession('C--x', 's5', { isConnected: true, dataset: { asbSession: 's5', asbKind: 'os' }, getBoundingClientRect: () => ({ top: 860, bottom: 890, left: 100, right: 220 }) });
  await timers[timers.length - 1].fn();
  TaskBoard.togglePin();
  TaskBoard.checkPreview();
  assert.ok(!appended[0].removed);
  context.ActiveSessionsBar._sessions = [];
  TaskBoard.checkPreview();
  assert.ok(appended[0].removed);
});

test('a pill of a ticket session previews its ticket though the board was never loaded, so the ticket card gets no second preview', async () => {
  const ticket = { id: 'a', project: 'p', sessionSlug: 'C--x', sessionId: 's5', title: 'Ticket' };
  const { timers, appended } = previewEnv({
    cards: [],
    api: async url => (url === '/api/task-board/session/s5' ? { card: ticket } : { total: 0, messages: [] })
  });
  context.document.elementFromPoint = () => null;
  context.ActiveSessionsBar._sessions = [{ slug: 'C--x', sessionId: 's5', title: 'Plain' }];
  TaskBoard.hoverSession('C--x', 's5', { isConnected: true, dataset: { asbSession: 's5', asbKind: 'os' }, getBoundingClientRect: () => ({ top: 860, bottom: 890, left: 100, right: 220 }) });
  assert.strictEqual(TaskBoard._preview.id, 'session:s5', 'unknown at first');
  await new Promise(r => setImmediate(r));
  assert.strictEqual(TaskBoard._preview.id, 'a', 'switched to the ticket while pending');
  await timers[timers.length - 1].fn();
  assert.match(appended[0].innerHTML, /Ticket/);
  TaskBoard.togglePin();
  const before = timers.length;
  TaskBoard.hoverCard('a');
  assert.strictEqual(timers.length, before);
  TaskBoard.checkPreview();
  assert.ok(!appended[0].removed, 'a pinned ticket preview known only from the lookup stays');
  TaskBoard.hidePreview();
});

test('a bar preview finds its own pill again after a redraw, also when the session has several pills', async () => {
  const { timers } = previewEnv({ cards: [], api: async () => ({ total: 0, messages: [] }) });
  const asked = [];
  context.document.elementFromPoint = () => null;
  context.ActiveSessionsBar._sessions = [{ slug: 'C--x', sessionId: 's5', title: 'Plain' }];
  context.document.querySelector = sel => { asked.push(sel); return { getBoundingClientRect: () => ({ top: 860, bottom: 890, left: 100, right: 220 }) }; };
  TaskBoard.hoverSession('C--x', 's5', { isConnected: false, dataset: { asbSession: 's5', asbKind: 'readonly', asbInstance: 'i2' } });
  await timers[timers.length - 1].fn();
  assert.deepStrictEqual(asked, ['.asb-pill[data-asb-session="s5"][data-asb-kind="readonly"][data-asb-instance="i2"]']);
  assert.strictEqual(TaskBoard.pillSelector({ dataset: { asbSession: 's5', asbKind: 'os' } }), '.asb-pill[data-asb-session="s5"][data-asb-kind="os"]:not([data-asb-instance])');
  TaskBoard.hidePreview();
});

test('a bar preview taller than the room above the pill stays inside the window', () => {
  context.window = { innerWidth: 1600, innerHeight: 500 };
  const el = { style: {}, offsetWidth: 520, offsetHeight: 480 };
  TaskBoard.placePreviewOverBar(el, { top: 470, bottom: 495, left: 100, right: 200 });
  assert.strictEqual(el.style.top, '8px');
  TaskBoard.placePreviewOverBar(el, { top: 0, bottom: 30, left: 100, right: 200 });
  assert.strictEqual(el.style.top, '12px', 'bar at the top: 500 - 480 - 8 caps the 38px below it');
});

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

// Load active-sessions-bar.js in a browser-like sandbox so closing a pill can be asserted
// without a browser: the bar, the cached session list, the dashboard and the session view
// must all stop treating the session as active.
const src = fs.readFileSync(path.join(__dirname, '../public/js/worktree-changes.js'), 'utf-8') + '\n'
  + fs.readFileSync(path.join(__dirname, '../public/js/active-sessions-bar.js'), 'utf-8');

const SLUG = 'proj-a';
const SESSION_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SESSION_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

const harness = {
  apiCalls: [],
  dots: [],
  navigations: [],
  removedDots: 0,
  terminalClosed: false,
  autoRefreshStopped: false,
  dashboardRendered: null,
};

function makeEl() {
  return {
    innerHTML: '',
    title: '',
    style: { display: '', cssText: '' },
    dataset: {},
    classList: {
      _set: new Set(),
      toggle(cls, force) {
        const has = this._set.has(cls);
        const add = force === undefined ? !has : force;
        if (add) this._set.add(cls); else this._set.delete(cls);
        return add;
      },
      contains(cls) { return this._set.has(cls); },
    },
    querySelectorAll: () => [],
    addEventListener() {},
    remove() {},
  };
}

const elementsById = {};
const localStorageStore = {};

const context = vm.createContext({
  document: {
    addEventListener: () => {},
    getElementById: id => (elementsById[id] || (elementsById[id] = makeEl())),
    querySelector: () => null,
    querySelectorAll: sel => (sel.includes('.session-active-dot') ? harness.dots : []),
    createElement: () => makeEl(),
    body: { appendChild() {} },
  },
  window: { innerWidth: 1200, innerHeight: 800 },
  localStorage: {
    getItem: k => (k in localStorageStore ? localStorageStore[k] : null),
    setItem: (k, v) => { localStorageStore[k] = v; },
  },
  setInterval: () => 1,
  clearInterval: () => {},
  api: async url => { harness.apiCalls.push(url); return {}; },
  // As in utils.js: escapeHtml leaves quotes, escapeAttr does not.
  escapeHtml: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  escapeAttr: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
  decodeName: s => s,
  ActiveCount: { refresh: () => {} },
});
vm.runInContext(src + '\nglobalThis._ActiveSessionsBar = ActiveSessionsBar;', context);
const ActiveSessionsBar = context._ActiveSessionsBar;

function dot() {
  return { remove: () => { harness.removedDots++; } };
}

beforeEach(() => {
  harness.apiCalls = [];
  harness.dots = [dot()];
  harness.navigations = [];
  harness.removedDots = 0;
  harness.terminalClosed = false;
  harness.autoRefreshStopped = false;
  harness.dashboardRendered = null;
  Object.keys(elementsById).forEach(id => delete elementsById[id]);
  Object.keys(localStorageStore).forEach(k => delete localStorageStore[k]);

  ActiveSessionsBar._sessions = [
    { slug: SLUG, sessionId: SESSION_A, kind: 'os', title: 'A' },
    { slug: SLUG, sessionId: SESSION_B, kind: 'browser', title: 'B' },
  ];
  ActiveSessionsBar._lastSidebarKey = null;

  context.Sessions = {
    cache: {
      [SLUG]: [
        { sessionId: SESSION_A, active: true, activeKind: 'os' },
        { sessionId: SESSION_B, active: true, activeKind: 'browser' },
      ],
    },
    detailState: { slug: null, sessionId: null },
    stopAutoRefresh: () => { harness.autoRefreshStopped = true; },
  };
  context.App = {
    currentView: 'project-detail',
    navigate: (view, opts) => { harness.navigations.push({ view, opts }); },
  };
  context.TerminalPanel = {
    state: { slug: SLUG, sessionId: SESSION_A },
    isOpen: () => true,
    close: () => { harness.terminalClosed = true; },
  };
  context.Dashboard = {
    _sessions: [{ slug: SLUG, sessionId: SESSION_A, active: true, activeKind: 'os' }],
    _activeSessions: [{ slug: SLUG, sessionId: SESSION_A }, { slug: SLUG, sessionId: SESSION_B }],
    renderActiveSessions: list => { harness.dashboardRendered = list; },
  };
});

test('closing a pill deactivates on the server and drops it from the bar', async () => {
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  assert.deepStrictEqual(harness.apiCalls, [`/api/projects/${SLUG}/sessions/${SESSION_A}/deactivate`]);
  assert.deepStrictEqual(ActiveSessionsBar._sessions.map(s => s.sessionId), [SESSION_B]);
});

test('closing a pill clears the cached active flags for that session only', async () => {
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  const cached = context.Sessions.cache[SLUG];
  assert.strictEqual(cached[0].active, false);
  assert.strictEqual(cached[0].activeKind, null);
  assert.strictEqual(cached[1].active, true);
  assert.strictEqual(cached[1].activeKind, 'browser');
});

test('closing a pill strips rendered active dots for that session', async () => {
  harness.dots = [dot(), dot()];
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  assert.strictEqual(harness.removedDots, 2);
});

test('closing a pill removes the session from the dashboard active list', async () => {
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  assert.deepStrictEqual(harness.dashboardRendered.map(s => s.sessionId), [SESSION_B]);
  assert.strictEqual(context.Dashboard._sessions[0].active, false);
  assert.strictEqual(context.Dashboard._sessions[0].activeKind, null);
});

test('closing the session being viewed stops polling, closes the terminal and goes back to the list', async () => {
  context.App.currentView = 'session-detail';
  context.Sessions.detailState = { slug: SLUG, sessionId: SESSION_A };
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  assert.strictEqual(harness.autoRefreshStopped, true);
  assert.strictEqual(harness.terminalClosed, true);
  assert.strictEqual(harness.navigations.length, 1);
  assert.strictEqual(harness.navigations[0].view, 'project-detail');
  assert.strictEqual(harness.navigations[0].opts.slug, SLUG);
});

test('defaults to the bottom position when nothing is stored', () => {
  ActiveSessionsBar._applyPosition(context.localStorage.getItem(ActiveSessionsBar.POSITION_KEY) || 'bottom');
  const bar = elementsById['active-sessions-bar'];
  const toggle = elementsById['asb-position-toggle'];
  assert.strictEqual(bar.classList.contains('asb-position-top'), false);
  assert.strictEqual(toggle.title, 'Move to top');
});

test('toggling the position moves the bar to the top and persists the choice', () => {
  ActiveSessionsBar._applyPosition('bottom');
  ActiveSessionsBar._togglePosition();
  const bar = elementsById['active-sessions-bar'];
  const toggle = elementsById['asb-position-toggle'];
  assert.strictEqual(bar.classList.contains('asb-position-top'), true);
  assert.strictEqual(toggle.title, 'Move to bottom');
  assert.strictEqual(context.localStorage.getItem(ActiveSessionsBar.POSITION_KEY), 'top');
});

test('toggling twice returns the bar to the bottom', () => {
  ActiveSessionsBar._applyPosition('bottom');
  ActiveSessionsBar._togglePosition();
  ActiveSessionsBar._togglePosition();
  const bar = elementsById['active-sessions-bar'];
  assert.strictEqual(bar.classList.contains('asb-position-top'), false);
  assert.strictEqual(context.localStorage.getItem(ActiveSessionsBar.POSITION_KEY), 'bottom');
});

test('start restores a previously stored top position', () => {
  localStorageStore[ActiveSessionsBar.POSITION_KEY] = 'top';
  ActiveSessionsBar.start();
  const bar = elementsById['active-sessions-bar'];
  assert.strictEqual(bar.classList.contains('asb-position-top'), true);
});

test('closing another session while viewing one leaves the current view alone', async () => {
  context.App.currentView = 'session-detail';
  context.Sessions.detailState = { slug: SLUG, sessionId: SESSION_A };
  await ActiveSessionsBar.close(SLUG, SESSION_B);
  assert.strictEqual(harness.autoRefreshStopped, false);
  assert.strictEqual(harness.terminalClosed, false);
  assert.deepStrictEqual(harness.navigations, []);
});

test('a terminal attached to a different session is left open', async () => {
  context.App.currentView = 'session-detail';
  context.Sessions.detailState = { slug: SLUG, sessionId: SESSION_A };
  context.TerminalPanel.state = { slug: SLUG, sessionId: SESSION_B };
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  assert.strictEqual(harness.terminalClosed, false);
  assert.strictEqual(harness.navigations.length, 1);
  assert.strictEqual(harness.navigations[0].view, 'project-detail');
});

test('closing a real session while viewing it read-only leaves the read-only view alone', async () => {
  context.App.currentView = 'session-detail';
  context.Sessions.detailState = { slug: SLUG, sessionId: SESSION_A, readOnly: true, readOnlyInstanceId: 'instance-1' };
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  assert.strictEqual(harness.autoRefreshStopped, false);
  assert.strictEqual(harness.terminalClosed, false);
  assert.deepStrictEqual(harness.navigations, []);
});

// ── read-only instances ──────────────────────────────────────────────────────

test('open() with readOnly navigates with the read-only flag set', () => {
  ActiveSessionsBar.open(SLUG, SESSION_A, true);
  assert.strictEqual(harness.navigations.length, 1);
  assert.strictEqual(harness.navigations[0].opts.readOnly, true);
});

test('open() without readOnly navigates without the flag', () => {
  ActiveSessionsBar.open(SLUG, SESSION_A);
  assert.strictEqual(harness.navigations[0].opts.readOnly, false);
});

test('_isCurrent: a readonly pill matches only my own instance id', () => {
  const pill = { sessionId: SESSION_A, kind: 'readonly', instanceId: 'instance-1' };
  assert.strictEqual(ActiveSessionsBar._isCurrent(pill, SESSION_A, true, 'instance-1'), true);
  assert.strictEqual(ActiveSessionsBar._isCurrent(pill, SESSION_A, true, 'instance-2'), false);
  assert.strictEqual(ActiveSessionsBar._isCurrent(pill, SESSION_A, false, null), false);
});

test('_isCurrent: an os/browser pill does not match while I am viewing that session read-only', () => {
  const pill = { sessionId: SESSION_A, kind: 'os' };
  assert.strictEqual(ActiveSessionsBar._isCurrent(pill, SESSION_A, true, 'instance-1'), false);
  assert.strictEqual(ActiveSessionsBar._isCurrent(pill, SESSION_A, false, null), true);
});

test('closeReadonly deactivates on the server and drops only the matching instance', async () => {
  ActiveSessionsBar._sessions = [
    { slug: SLUG, sessionId: SESSION_A, kind: 'readonly', instanceId: 'instance-1', title: 'A' },
    { slug: SLUG, sessionId: SESSION_A, kind: 'readonly', instanceId: 'instance-2', title: 'A' },
  ];
  await ActiveSessionsBar.closeReadonly(SLUG, SESSION_A, 'instance-1');
  assert.deepStrictEqual(harness.apiCalls, [`/api/projects/${SLUG}/sessions/${SESSION_A}/close-readonly`]);
  assert.deepStrictEqual(ActiveSessionsBar._sessions.map(s => s.instanceId), ['instance-2']);
});

test('closing a real session preserves a readonly kind still present in the cache', async () => {
  context.Sessions.cache[SLUG][0].activeKinds = ['os', 'readonly'];
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  const cached = context.Sessions.cache[SLUG][0];
  assert.deepStrictEqual(cached.activeKinds, ['readonly']);
  assert.strictEqual(cached.active, true);
  assert.strictEqual(cached.activeKind, 'readonly');
});

test('closing a real session with no readonly kind clears active entirely', async () => {
  context.Sessions.cache[SLUG][0].activeKinds = ['os'];
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  const cached = context.Sessions.cache[SLUG][0];
  assert.deepStrictEqual(cached.activeKinds, []);
  assert.strictEqual(cached.active, false);
  assert.strictEqual(cached.activeKind, null);
});

test('closing a real session keeps the dashboard active-sessions row when readonly survives', async () => {
  context.Dashboard._activeSessions = [
    { slug: SLUG, sessionId: SESSION_A, activeKinds: ['os', 'readonly'] },
    { slug: SLUG, sessionId: SESSION_B },
  ];
  await ActiveSessionsBar.close(SLUG, SESSION_A);
  assert.deepStrictEqual(harness.dashboardRendered.map(s => s.sessionId), [SESSION_A, SESSION_B]);
  const a = harness.dashboardRendered.find(s => s.sessionId === SESSION_A);
  assert.strictEqual(a.activeKind, 'readonly');
  assert.deepStrictEqual(a.activeKinds, ['readonly']);
});

test('closeReadonly navigates away only when closing the instance I am currently viewing', async () => {
  ActiveSessionsBar._sessions = [
    { slug: SLUG, sessionId: SESSION_A, kind: 'readonly', instanceId: 'instance-1', title: 'A' },
  ];
  context.App.currentView = 'session-detail';
  context.Sessions.detailState = { slug: SLUG, sessionId: SESSION_A, readOnly: true, readOnlyInstanceId: 'instance-2' };
  await ActiveSessionsBar.closeReadonly(SLUG, SESSION_A, 'instance-1');
  assert.deepStrictEqual(harness.navigations, []);

  context.Sessions.detailState.readOnlyInstanceId = 'instance-1';
  ActiveSessionsBar._sessions = [
    { slug: SLUG, sessionId: SESSION_A, kind: 'readonly', instanceId: 'instance-1', title: 'A' },
  ];
  await ActiveSessionsBar.closeReadonly(SLUG, SESSION_A, 'instance-1');
  assert.strictEqual(harness.navigations.length, 1);
  assert.strictEqual(harness.navigations[0].view, 'project-detail');
});

// ── session colors ────────────────────────────────────────────────────────────

test('a colored session renders its pill tinted with the stored color', () => {
  ActiveSessionsBar._sessions[0].color = '#3fb950';
  ActiveSessionsBar._render();
  const html = elementsById['asb-groups'].innerHTML;
  assert.ok(html.includes('asb-pill--colored'));
  assert.ok(html.includes('--session-color:#3fb950'));
  assert.strictEqual(html.split('asb-pill--colored').length - 1, 1, 'only the colored session is tinted');
});

test('applyColor updates the pill and resetting removes the tint', () => {
  ActiveSessionsBar.applyColor(SLUG, SESSION_B, '#388bfd');
  assert.strictEqual(ActiveSessionsBar._sessions[1].color, '#388bfd');
  assert.ok(elementsById['asb-groups'].innerHTML.includes('--session-color:#388bfd'));

  ActiveSessionsBar.applyColor(SLUG, SESSION_B, null);
  assert.strictEqual(ActiveSessionsBar._sessions[1].color, null);
  assert.strictEqual(elementsById['asb-groups'].innerHTML.includes('asb-pill--colored'), false);
});

test('a Task Board session waiting for input shows its badge on the pill', () => {
  context.TaskBoard = { checkPreview() {}, attentionBadgeHtml: sid => (sid === SESSION_A ? '<span class="tb-badge tb-badge--needs_input">needs input</span>' : '') };
  ActiveSessionsBar._render();
  const html = elementsById['asb-groups'].innerHTML;
  assert.strictEqual(html.split('tb-badge--needs_input').length - 1, 1, 'only the waiting session has the badge');
  delete context.TaskBoard;
});

test('a worktree session with changes not yet in its base shows a dot, only on worktree slugs', async () => {
  const wtSlug = 'C--p--claude-worktrees-cm-1';
  const saved = ActiveSessionsBar._sessions;
  const savedApi = context.api;
  const asked = [];
  context.api = async url => {
    asked.push(url);
    return { worktree: true, base: 'main', files: [{ path: 'a.txt', label: 'modified' }], unmerged: [], unmergedCount: 2 };
  };
  try {
    ActiveSessionsBar._sessions = [
      { slug: wtSlug, sessionId: 'wt-session', kind: 'pty', title: 'wt' },
      { slug: SLUG, sessionId: 'plain-session', kind: 'pty', title: 'plain' }
    ];
    await ActiveSessionsBar._fetchWorktreeStatus();
    assert.deepStrictEqual(asked, [`/api/projects/${wtSlug}/git/worktree`], 'only worktree slugs are asked');
    ActiveSessionsBar._render();
    const html = elementsById['asb-groups'].innerHTML;
    assert.strictEqual(html.split('asb-worktree-icon').length - 1, 1);
    assert.ok(html.includes('Worktree changes: 1 uncommitted, 2 unmerged into main'));

    context.api = async () => ({ worktree: true, base: 'main', files: [], unmerged: [], unmergedCount: 0 });
    await ActiveSessionsBar._fetchWorktreeStatus();
    ActiveSessionsBar._render();
    assert.ok(!elementsById['asb-groups'].innerHTML.includes('asb-worktree-icon'), 'nothing pending, no dot');
  } finally {
    ActiveSessionsBar._sessions = saved;
    ActiveSessionsBar._worktreeStatus = {};
    context.api = savedApi;
  }
});

test('hovering a pill starts the session preview, and leaving it lets the preview close', () => {
  const calls = [];
  context.TaskBoard = {
    attentionBadgeHtml: () => '',
    hoverSession: (...args) => calls.push(['hover', ...args]),
    leavePreview: () => calls.push(['leave']),
    checkPreview: () => calls.push(['check']),
    onPointerMove: () => {}
  };
  const handlers = {};
  const pill = { dataset: { asbSlug: SLUG, asbSession: SESSION_A, asbKind: 'os' }, addEventListener: (ev, fn) => { handlers[ev] = fn; } };
  const groups = elementsById['asb-groups'] || (elementsById['asb-groups'] = makeEl());
  groups.querySelectorAll = sel => (sel === '.asb-pill' ? [pill] : []);
  ActiveSessionsBar._sessions = [{ slug: SLUG, sessionId: SESSION_A, kind: 'os', title: 'T' }];
  try {
    ActiveSessionsBar._render();
    assert.deepStrictEqual(calls.shift(), ['check'], 'a redraw rechecks the open preview');
    handlers.mouseenter();
    handlers.mouseleave();
    ActiveSessionsBar._sessions = [];
    ActiveSessionsBar._render();
  } finally {
    groups.querySelectorAll = () => [];
    delete context.TaskBoard;
  }
  assert.deepStrictEqual(calls[0].slice(0, 3), ['hover', SLUG, SESSION_A]);
  assert.strictEqual(calls[0][3], pill);
  assert.deepStrictEqual(calls[1], ['leave']);
  assert.deepStrictEqual(calls[2], ['check'], 'the bar emptied: its preview is rechecked');
});

test('a pill has no browser tooltip (hovering it shows the session preview), and a quote in its title stays text', () => {
  ActiveSessionsBar._sessions = [{ slug: SLUG, sessionId: SESSION_A, kind: 'os', title: 'Board "never push" hidden notes' }];
  ActiveSessionsBar._render();
  const html = elementsById['asb-groups'].innerHTML;
  const pill = html.match(/<div class="asb-pill[^>]*>/)[0];
  assert.ok(!pill.includes('title='));
  assert.ok(html.includes('<span class="asb-session">Board "never push" hidden notes</span>'));
});

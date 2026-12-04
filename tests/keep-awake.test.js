const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { EventEmitter } = require('events');
const request = require('supertest');
const { app } = require('./helpers/app');
const paths = require('../lib/paths');
const keepAwake = require('../lib/keep-awake');
const terminalServer = require('../lib/terminal-server');

// A switch per session and one for the Task Board keep the PC awake (no idle sleep or hibernate)
// while claude works in a session that wants it, through one OS helper process.

const SLUG = 'C--work-awake-proj';
const SID = '12121212-3434-5656-7878-909090909090';
const TOKEN = 'awake-token';

let spawned;

function fakeSpawn(cmd, args) {
  const proc = new EventEmitter();
  proc.killed = false;
  proc.kill = () => { proc.killed = true; proc.emit('exit', null); };
  spawned.push({ cmd, args, proc });
  return proc;
}

const hook = body => request(app).post('/api/terminal/hook').send(Object.assign({ token: TOKEN }, body));
const url = `/api/projects/${SLUG}/sessions/${SID}/keep-awake`;

function setBoardKeepAwake(value) {
  const config = JSON.parse(fs.existsSync(paths.APP_CONFIG_FILE) ? fs.readFileSync(paths.APP_CONFIG_FILE, 'utf-8') : '{}');
  if (value === undefined) delete config.boardKeepAwake;
  else config.boardKeepAwake = value;
  fs.writeFileSync(paths.APP_CONFIG_FILE, JSON.stringify(config));
}

beforeEach(() => {
  spawned = [];
  keepAwake._setSpawn(fakeSpawn);
});

afterEach(() => {
  terminalServer._clearAll();
  terminalServer.refreshKeepAwake();
  keepAwake._reset();
  setBoardKeepAwake(undefined);
});

test('each OS gets its own helper, which watches CM\'s pid; other platforms get none', () => {
  const win = keepAwake.command('win32', 42);
  assert.strictEqual(win.cmd, 'powershell.exe');
  const script = Buffer.from(win.args[win.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  assert.match(script, /SetThreadExecutionState\(\[uint32\]2147483649\)/);
  assert.match(script, /Wait-Process -Id 42/);
  assert.deepStrictEqual(keepAwake.command('darwin', 42), { cmd: 'caffeinate', args: ['-i', '-w', '42'] });
  const linux = keepAwake.command('linux', 42);
  assert.strictEqual(linux.cmd, 'systemd-inhibit');
  assert.ok(linux.args.includes('--what=sleep:idle'));
  assert.ok(linux.args.includes('--pid=42'));
  assert.strictEqual(keepAwake.command('freebsd', 42), null);
});

test('set starts one helper and stops it; a helper that cannot start is not retried', () => {
  keepAwake.set(true);
  keepAwake.set(true);
  assert.strictEqual(spawned.length, 1);
  assert.strictEqual(keepAwake.isOn(), true);
  keepAwake.set(false);
  assert.strictEqual(spawned[0].proc.killed, true);
  assert.strictEqual(keepAwake.isOn(), false);

  keepAwake.set(true);
  spawned[1].proc.emit('error', new Error('ENOENT'));
  assert.strictEqual(keepAwake.isOn(), false);
  keepAwake.set(true);
  assert.strictEqual(spawned.length, 2);
});

test('a helper that ends on its own is not started again', () => {
  keepAwake.set(true);
  spawned[0].proc.emit('exit', 1);
  assert.strictEqual(keepAwake.isOn(), false);
  keepAwake.set(true);
  assert.strictEqual(spawned.length, 1);
});

test('an open question or permission prompt lets the PC sleep', async () => {
  terminalServer._injectFakeEntry(SLUG, SID, { hookToken: TOKEN, keepAwake: true });
  await hook({ event: 'UserPromptSubmit' });
  assert.strictEqual(keepAwake.isOn(), true);
  await hook({ event: 'PreToolUse', toolUseId: 'q1', toolName: 'AskUserQuestion' });
  assert.strictEqual(keepAwake.isOn(), false, 'question open');
  await hook({ event: 'PostToolUse', toolUseId: 'q1', toolName: 'AskUserQuestion' });
  assert.strictEqual(keepAwake.isOn(), true, 'answered: working again');
  await hook({ event: 'PreToolUse', toolUseId: 't1', toolName: 'Bash' });
  await hook({ event: 'Notification', notificationType: 'permission_prompt' });
  assert.strictEqual(keepAwake.isOn(), false, 'permission prompt');
  await hook({ event: 'PostToolUse', toolUseId: 't1', toolName: 'Bash' });
  assert.strictEqual(keepAwake.isOn(), true);
});

test('a subagent whose SubagentStop was lost is forgotten on SessionStart or by the board runner', async () => {
  const entry = terminalServer._injectFakeEntry(SLUG, SID, { hookToken: TOKEN, keepAwake: true });
  await hook({ event: 'SubagentStart', agentId: 'a1' });
  assert.strictEqual(keepAwake.isOn(), true);
  await hook({ event: 'SessionStart' });
  assert.strictEqual(keepAwake.isOn(), false, '/clear or compaction');

  await hook({ event: 'SubagentStart', agentId: 'a2' });
  assert.strictEqual(keepAwake.isOn(), true);
  terminalServer.forgetSubagents(entry);
  assert.strictEqual(keepAwake.isOn(), false, 'a board stage reported its result');
});

test('the session switch is only there for a session running in a CM terminal', async () => {
  assert.strictEqual((await request(app).get(url)).status, 404);
  assert.strictEqual((await request(app).put(url).send({ on: true })).status, 404);
  terminalServer._injectFakeEntry(SLUG, SID, { mode: 'shell' });
  assert.strictEqual((await request(app).get(url)).status, 404);
  terminalServer._clearAll();
  terminalServer._injectFakeEntry(SLUG, SID, { hookToken: TOKEN });
  assert.deepStrictEqual((await request(app).get(url)).body, { on: false });
  assert.strictEqual((await request(app).put(url).send({ on: 'yes' })).status, 400);
  assert.deepStrictEqual((await request(app).put(url).send({ on: true })).body, { on: true });
  assert.deepStrictEqual((await request(app).get(url)).body, { on: true });
});

test('with the session switch on, the PC stays awake only while claude works', async () => {
  terminalServer._injectFakeEntry(SLUG, SID, { hookToken: TOKEN });
  await hook({ event: 'UserPromptSubmit' });
  assert.strictEqual(keepAwake.isOn(), false, 'switch off: no helper');

  await request(app).put(url).send({ on: true });
  assert.strictEqual(keepAwake.isOn(), true, 'working with the switch on');

  await hook({ event: 'Stop' });
  assert.strictEqual(keepAwake.isOn(), false, 'at the prompt the PC may sleep');

  await hook({ event: 'UserPromptSubmit' });
  assert.strictEqual(keepAwake.isOn(), true);
  await request(app).put(url).send({ on: false });
  assert.strictEqual(keepAwake.isOn(), false, 'switched off');
});

test('a running subagent keeps the PC awake after the main session went idle', async () => {
  terminalServer._injectFakeEntry(SLUG, SID, { hookToken: TOKEN, keepAwake: true });
  await hook({ event: 'UserPromptSubmit' });
  await hook({ event: 'SubagentStart', agentId: 'a1' });
  await hook({ event: 'Notification', notificationType: 'idle_prompt' });
  assert.strictEqual(keepAwake.isOn(), true);
  await hook({ event: 'SubagentStop', agentId: 'a1' });
  assert.strictEqual(keepAwake.isOn(), false);
});

test('a working session that ends lets the PC sleep', () => {
  const entry = terminalServer._injectFakeEntry(SLUG, SID, { keepAwake: true, busy: true });
  terminalServer.refreshKeepAwake();
  assert.strictEqual(keepAwake.isOn(), true);
  entry.terminate();
  assert.strictEqual(keepAwake.isOn(), false);
});

test('the Task Board switch is a CM setting, off by default, and covers only board sessions', async () => {
  assert.strictEqual((await request(app).get('/api/task-board/settings')).body.keepAwake, false);
  assert.strictEqual((await request(app).put('/api/task-board/settings').send({ keepAwake: 'on' })).status, 400);
  // An invalid keepAwake saves nothing, not even a valid maxParallel sent with it.
  const before = (await request(app).get('/api/task-board/settings')).body.maxParallel;
  assert.strictEqual((await request(app).put('/api/task-board/settings').send({ maxParallel: before === 5 ? 4 : 5, keepAwake: 'on' })).status, 400);
  assert.strictEqual((await request(app).get('/api/task-board/settings')).body.maxParallel, before);

  const boardEntry = terminalServer._injectFakeEntry(SLUG, SID, { boardHooks: true });
  terminalServer.trackHookEvent(boardEntry, { event: 'UserPromptSubmit' });
  assert.strictEqual(keepAwake.isOn(), false);

  assert.deepStrictEqual((await request(app).put('/api/task-board/settings').send({ keepAwake: true })).body, { keepAwake: true });
  assert.strictEqual((await request(app).get('/api/task-board/settings')).body.keepAwake, true);
  assert.strictEqual(keepAwake.isOn(), true, 'a working board session keeps the PC awake');

  terminalServer._clearAll();
  terminalServer._injectFakeEntry(SLUG, SID, { hookToken: TOKEN, busy: true });
  terminalServer.refreshKeepAwake();
  assert.strictEqual(keepAwake.isOn(), false, 'a browser session needs its own switch');

  await request(app).put('/api/task-board/settings').send({ keepAwake: false });
  assert.strictEqual((await request(app).get('/api/task-board/settings')).body.keepAwake, false);
});

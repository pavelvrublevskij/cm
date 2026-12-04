const path = require('path');
const fs = require('fs');
const url = require('url');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');
const { safeSlug, writeDataJson } = require('./file-helpers');
const { DATA_DIR } = require('./paths');
const { decodeSlug, sessionDir } = require('./slug');
const activeSessions = require('./active-sessions');
const { questionHookGroup, answersError } = require('./question-hook');
const { bracketedPaste } = require('./terminal-paste');
const keepAwake = require('./keep-awake');
const board = require('./task-board');

let pty = null;
try { pty = require('node-pty'); } catch (_) { /* pty unavailable; WS will reject */ }

function nodePtyRoot() {
  try {
    return path.dirname(require.resolve('node-pty/package.json'));
  } catch (_) {
    return null;
  }
}

/**
 * node-pty puts spawn-helper under build/Release when it is compiled from source and under
 * prebuilds/<platform>-<arch> when it comes from a prebuild, which is the default since 1.1.
 * Checking only the build path made every prebuild install look like a missing helper, hiding
 * the permission and quarantine cases below — the two this actually exists to report.
 */
function spawnHelperPath() {
  const root = nodePtyRoot();
  if (!root) return null;
  const candidates = [
    path.join(root, 'build', 'Release', 'spawn-helper'),
    path.join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
  ];
  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

/**
 * node-pty's native addon throws a hardcoded "posix_spawnp failed." on macOS/Linux with no errno,
 * so a spawn failure alone tells the user nothing actionable. spawn-helper (the binary posix_spawn
 * actually launches — see src/unix/pty.cc) is the one thing that can be inspected after the fact:
 * missing, non-executable, or quarantined are the three causes reinstalling node-pty doesn't always
 * fix, and each has a one-line manual workaround worth surfacing. spawn-helper is a macOS-only build
 * target (see node-pty's binding.gyp — only built under 'OS=="mac"'); Linux's pty.cc calls forkpty()
 * directly, so there is nothing to inspect there even on a perfectly good install.
 */
function diagnoseSpawnFailure() {
  if (process.platform === 'win32' || !pty) return null;
  if (process.platform === 'darwin' && nodePtyRoot()) {
    const helperPath = spawnHelperPath();
    if (!helperPath) {
      return 'spawn-helper is missing from the node-pty install — click Fix & Restart App to reinstall it.';
    }
    try {
      const mode = fs.statSync(helperPath).mode;
      if (!(mode & 0o111)) {
        return `spawn-helper lacks execute permission. Run: chmod +x "${helperPath}"`;
      }
    } catch (_) { /* stat failed; nothing more to say */ }
    try {
      const xattrOut = execFileSync('xattr', [helperPath], { encoding: 'utf-8' });
      if (xattrOut.includes('com.apple.quarantine')) {
        return `spawn-helper is quarantined by macOS Gatekeeper. Run: xattr -d com.apple.quarantine "${helperPath}"`;
      }
    } catch (_) { /* xattr unavailable or nothing set; not diagnostic */ }
  }
  // Nothing platform-specific left to inspect — the remaining common cause is exhausted pty/fd
  // slots from long-running background terminals (each stays open until its process exits or is
  // closed). Restarting the app (Fix & Restart App) releases every fd it holds, which clears this
  // case too.
  return 'This may be exhausted pty slots from background terminals. Fix & Restart App will release them.';
}

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch (_) {
    return false;
  }
}

const wss = new WebSocket.Server({ noServer: true });

const BUFFER_MAX_BYTES = 256 * 1024;
const GC_INTERVAL_MS = 5 * 60 * 1000;

// Long-lived ptys keyed by entry.key. An entry can be in three states:
//   - attached:   entry.ws !== null (active browser connection)
//   - detached:   entry.ws === null, entry.term alive (running in background)
//   - terminated: entry.terminated === true (removed from map)
// New-session ptys (no sessionId at spawn) are stored under a temporary key until the JSONL file
// is discovered on disk (see startNewSessionDiscovery) or the client sends {t:'session', id}.
const activeTerminals = new Map();
const activeKey = (slug, sessionId) => sessionId ? `${slug}|${sessionId}` : null;

// A project's git shell is keyed per project, not per session: it runs no claude session, so it is
// never registered as an active session and one project can hold at most one shell at a time.
const shellKey = slug => `${slug}|@shell`;

// A browser-terminal claude reports through hooks loaded with --settings whether it waits for the
// user (a permission prompt, a question, idle at the prompt), so the browser tab can show a badge.
const SESSION_HOOKS_FILE = path.join(DATA_DIR, 'session-hooks.json');
const SESSION_HOOK_SCRIPT = path.join(__dirname, '..', 'scripts', 'session-hook.js');
const SESSION_HOOK_EVENTS = [
  'Notification', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SubagentStart', 'SubagentStop',
  'SessionStart'
];
let hookUrl = '';   // CM's address once initHooks() runs; until then sessions start without hooks

const fwd = p => p.replace(/\\/g, '/');

/** Write the hooks file and remember CM's address; browser-terminal sessions started from now on report to it. */
function initHooks(cmUrl) {
  const command = `"${fwd(process.execPath)}" "${fwd(SESSION_HOOK_SCRIPT)}"`;
  const hook = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
  const hooks = Object.fromEntries(SESSION_HOOK_EVENTS.map(e => [e, hook]));
  hooks.PreToolUse = hook.concat(questionHookGroup());
  writeDataJson(SESSION_HOOKS_FILE, { hooks });
  hookUrl = cmUrl;
}

/** The running claude pty a question hook's token belongs to: a browser-terminal session or a Task Board run. */
function entryByToken(token) {
  if (typeof token !== 'string' || !token) return null;
  return Array.from(activeTerminals.values()).find(e => !e.terminated && (e.hookToken === token || e.boardToken === token)) || null;
}

/**
 * Hold an AskUserQuestion from scripts/question-hook.js until it is answered in CM or released to
 * the terminal; `reply` gets { answers } or {}. Returns { cancel } (the hook went away) or { status, error }.
 */
function holdQuestion(body, reply) {
  const entry = entryByToken(body.token);
  if (!entry) return { status: 403, error: 'Unknown session' };
  const { toolUseId, questions } = body;
  if (typeof toolUseId !== 'string' || !toolUseId || !Array.isArray(questions) || !questions.length
    || !questions.every(q => q && typeof q.question === 'string' && Array.isArray(q.options))) {
    return { status: 400, error: 'Invalid question' };
  }
  if (!entry.heldQuestions) entry.heldQuestions = new Map();
  const held = { toolUseId, questions, reply };
  entry.heldQuestions.set(toolUseId, held);
  return { cancel: () => { if (entry.heldQuestions.get(toolUseId) === held) entry.heldQuestions.delete(toolUseId); } };
}

/** The questions held for this session's CM view: [{ toolUseId, questions }]. */
function heldQuestions(slug, sessionId) {
  const entry = activeTerminals.get(activeKey(slug, sessionId));
  if (!entry || entry.terminated || !entry.heldQuestions) return [];
  return Array.from(entry.heldQuestions.values()).map(h => ({ toolUseId: h.toolUseId, questions: h.questions }));
}

function heldQuestion(slug, sessionId, toolUseId) {
  const entry = activeTerminals.get(activeKey(slug, sessionId));
  const held = entry && !entry.terminated && entry.heldQuestions && entry.heldQuestions.get(toolUseId);
  return held ? { entry, held } : null;
}

/** Answer a held question: { "<question text>": "<label(s) or own text>" }. Returns { ok } or { status, error }. */
function answerQuestion(slug, sessionId, toolUseId, answers) {
  const found = heldQuestion(slug, sessionId, toolUseId);
  if (!found) return { status: 404, error: 'This question is no longer open here' };
  const { entry, held } = found;
  const error = answersError(held.questions, answers);
  if (error) return { status: 400, error };
  entry.heldQuestions.delete(toolUseId);
  held.reply({ answers: Object.fromEntries(held.questions.map(q => [q.question, answers[q.question]])) });
  return { ok: true };
}

/** Let claude show a held question in the terminal instead. Returns { ok } or { status, error }. */
function releaseQuestion(slug, sessionId, toolUseId) {
  const found = heldQuestion(slug, sessionId, toolUseId);
  if (!found) return { status: 404, error: 'This question is no longer open here' };
  found.entry.heldQuestions.delete(toolUseId);
  found.held.reply({});
  return { ok: true };
}

/** A hook call from scripts/session-hook.js. Returns { ok } or { status, error }. */
function handleHook(body) {
  const entry = typeof body.token === 'string' && body.token
    ? Array.from(activeTerminals.values()).find(e => e.hookToken === body.token)
    : null;
  if (!entry) return { status: 403, error: 'Unknown session' };
  return trackHookEvent(entry, body);
}

/**
 * Follow one claude hook event for a pty: whether it waits for the user, works, or shows a
 * question. The Task Board runner forwards its sessions' events here too.
 */
function trackHookEvent(entry, body) {
  const result = applyHookEvent(entry, body);
  refreshKeepAwake();
  return result;
}

function applyHookEvent(entry, body) {
  if (!entry.tools) entry.tools = new Set();
  if (!entry.subagents) entry.subagents = new Set();
  if (!entry.questions) entry.questions = new Set();
  if (body.event === 'Notification') {
    // A login confirmation only informs; it does not wait for the user.
    if (body.notificationType === 'auth_success') return { ok: true };
    // claude idles at its prompt: nothing runs and no question is open, even after an interrupt
    // (Esc), which fires no Stop or PostToolUse.
    if (body.notificationType === 'idle_prompt') {
      entry.busy = false;
      entry.tools.clear();
      entry.questions.clear();
    }
    // While a subagent works the main session sits idle; that is not waiting for the user.
    if (body.notificationType === 'idle_prompt' && entry.subagents.size) return { ok: true };
    entry.waiting = true;
  } else if (body.event === 'PreToolUse') {
    if (body.toolUseId) entry.tools.add(body.toolUseId);
    if (body.toolUseId && body.toolName === 'AskUserQuestion') entry.questions.add(body.toolUseId);
  } else if (body.event === 'PostToolUse' || body.event === 'PostToolUseFailure') {
    // A tool waiting for permission has started but not finished; another one finishing does not answer it.
    entry.tools.delete(body.toolUseId);
    entry.questions.delete(body.toolUseId);
    if (!entry.tools.size) entry.waiting = false;
  } else if (body.event === 'SubagentStart') {
    if (body.agentId) entry.subagents.add(body.agentId);
  } else if (body.event === 'SubagentStop') {
    entry.subagents.delete(body.agentId);
  } else if (body.event === 'SessionStart') {
    // Also fires after /clear or a compaction: a subagent whose SubagentStop was lost is forgotten.
    entry.subagents.clear();
  } else if (body.event === 'UserPromptSubmit' || body.event === 'Stop') {
    entry.tools.clear();
    entry.questions.clear();
    entry.waiting = false;
    entry.busy = body.event === 'UserPromptSubmit';
    if (body.event === 'UserPromptSubmit') entry.awaitingSubmit = false;
  }
  return { ok: true };
}

/**
 * Whether the conversation view may send a message to this session: 'none' (no CM pty runs it, or
 * it runs without hooks reporting its state),
 * 'question' (a question or permission prompt is open), 'busy' (claude works on a prompt; a message
 * sent now waits in claude's own queue) or 'ready'.
 */
function inputState(slug, sessionId) {
  return entryInputState(activeTerminals.get(activeKey(slug, sessionId)));
}

function entryInputState(entry) {
  // A hidden Task Board session takes messages too (from the board's hover preview) and stays hidden.
  if (!entry || entry.terminated || entry.mode !== 'claude' || !(entry.hookToken || entry.boardHooks)) return 'none';
  if ((entry.questions && entry.questions.size) || (entry.waiting && entry.tools && entry.tools.size)) return 'question';
  if (entry.busy) return 'busy';
  return 'ready';
}

const INPUT_ENTER_DELAY_MS = 150;
const INPUT_SUBMIT_CHECK_MS = 1500;
const INPUT_SUBMIT_TRIES = 3;

/** Paste a message into the session's claude and submit it. Returns { ok } or { status, error }. */
function sendInput(slug, sessionId, text) {
  return submitInput(activeTerminals.get(activeKey(slug, sessionId)), text);
}

/** sendInput() for a known pty — also used over the terminal's WebSocket by a new session that has no id yet. */
function submitInput(entry, text) {
  const state = entryInputState(entry);
  if (state === 'none') return { status: 404, error: 'This session does not run in a CM terminal' };
  if (state === 'question') return { status: 409, error: 'A question is open' };
  entry.term.write(bracketedPaste(text));
  // An Enter right after the paste can be taken by the input box (autocomplete) instead of sending,
  // so it presses again until claude's UserPromptSubmit hook confirms the message went out. A message
  // queued while claude works is submitted only after its turn, so it gets one Enter; and no Enter
  // is pressed once a question opens, where it would pick an answer.
  entry.awaitingSubmit = true;
  entry.busy = true;
  refreshKeepAwake();
  const tries = state === 'busy' ? 1 : INPUT_SUBMIT_TRIES;
  const press = n => {
    if (entry.terminated || !entry.awaitingSubmit || n === tries || entryInputState(entry) === 'question') return;
    entry.term.write('\r');
    setTimeout(() => press(n + 1), INPUT_SUBMIT_CHECK_MS);
  };
  setTimeout(() => press(0), INPUT_ENTER_DELAY_MS);
  return { ok: true };
}

/** How many running browser-terminal sessions wait for the user. */
function attentionCount() {
  let count = 0;
  for (const entry of activeTerminals.values()) {
    // A Task Board session's waiting is counted by the board itself.
    if (entry.waiting && !entry.terminated && !entry.hidden && !entry.boardHooks) count++;
  }
  return count;
}

const TERMINAL_PATH_RE = /^\/api\/projects\/([^/]+)\/terminal$/;

function validateTerminal(slug, sessionId, mode) {
  if (!slug) return { ok: false, status: 400, error: 'Invalid slug' };
  const dir = safeSlug(slug);
  if (!dir) return { ok: false, status: 400, error: 'Invalid slug' };

  if (mode === 'shell') {
    const projectPath = decodeSlug(slug);
    if (!projectPath) return { ok: false, status: 400, error: 'Cannot resolve project path' };
    return { ok: true, projectPath, sessionId: '', mode: 'shell' };
  }

  if (sessionId) {
    if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
      return { ok: false, status: 400, error: 'Invalid session ID' };
    }
    const filePath = path.join(dir, sessionId + '.jsonl');
    if (!fs.existsSync(filePath)) return { ok: false, status: 404, error: 'Session not found' };
  }

  const projectPath = sessionDir(slug);
  return { ok: true, projectPath, sessionId: sessionId || '', mode: 'claude' };
}

function rejectUpgrade(socket, status, error) {
  const reason = status === 400 ? 'Bad Request' : status === 404 ? 'Not Found' : 'Service Unavailable';
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n` +
    'Content-Type: text/plain\r\n' +
    `Content-Length: ${Buffer.byteLength(error)}\r\n` +
    'Connection: close\r\n' +
    '\r\n' +
    error
  );
  socket.destroy();
}

function handleUpgrade(req, socket, head) {
  const parsed = url.parse(req.url, true);
  const match = (parsed.pathname || '').match(TERMINAL_PATH_RE);
  if (!match) return false;

  if (!pty) {
    rejectUpgrade(socket, 503, 'node-pty is not installed');
    return true;
  }

  const slug = decodeURIComponent(match[1]);
  const sessionId = (parsed.query && parsed.query.sessionId) || '';
  const mode = (parsed.query && parsed.query.mode) === 'shell' ? 'shell' : 'claude';
  const result = validateTerminal(slug, sessionId, mode);
  if (!result.ok) {
    rejectUpgrade(socket, result.status, result.error);
    return true;
  }

  wss.handleUpgrade(req, socket, head, ws => {
    setupSession(ws, result.projectPath, slug, result.sessionId, result.mode);
  });
  return true;
}

/**
 * Claude Code stamps these into every process it launches, so they are present whenever this
 * server was itself started from inside a session (`claude` -> `npm start`, or the app's own
 * restart). Forwarding them makes the terminal's claude come up as a *nested child* session: it
 * writes no transcript of its own, so startNewSessionDiscovery never finds a session id to bind,
 * the pty dies unrecoverably on disconnect, and /resume lists nothing. A browser terminal is a
 * new top-level session, and the messaging socket/token belong to the parent, not to it.
 */
const INHERITED_SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_PID'
];

/** The environment every terminal here spawns with: ours, minus what belongs to our own session. */
function terminalEnv(base) {
  const env = Object.assign({}, base, { TERM: 'xterm-256color' });
  for (const key of INHERITED_SESSION_VARS) delete env[key];
  return env;
}

/** Spawn a pty in the project directory. Every terminal here wants the same size and environment. */
function spawnPty(cmd, args, projectPath, opts) {
  return pty.spawn(cmd, args, {
    name: 'xterm-256color',
    cols: opts.cols,
    rows: opts.rows,
    cwd: projectPath,
    env: terminalEnv(Object.assign({}, process.env, opts.env))
  });
}

/** The user's own shell, so `git`, `gh` and interactive rebases behave as they do in a real terminal. */
function shellCommand() {
  if (process.platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoLogo'] };
  return { cmd: process.env.SHELL || '/bin/bash', args: [] };
}

function claudeCommand(sessionId, extraArgs) {
  const resumeArgs = (sessionId ? ['--resume', sessionId] : []).concat(extraArgs || []);
  return process.platform === 'win32'
    ? { cmd: 'cmd.exe', args: ['/c', 'claude'].concat(resumeArgs) }
    : { cmd: '/bin/sh', args: ['-c', 'claude "$@"', '--'].concat(resumeArgs) };
}

function spawnShellPty(projectPath, opts) {
  const { cmd, args } = shellCommand();
  return spawnPty(cmd, args, projectPath, opts);
}

function spawnClaudePty(projectPath, sessionId, opts) {
  const { cmd, args } = claudeCommand(sessionId, opts.args);
  return spawnPty(cmd, args, projectPath, opts);
}

function appendBuffer(entry, data) {
  entry.buffer.push(data);
  entry.bufferBytes += Buffer.byteLength(data, 'utf-8');
  while (entry.bufferBytes > BUFFER_MAX_BYTES && entry.buffer.length > 1) {
    const dropped = entry.buffer.shift();
    entry.bufferBytes -= Buffer.byteLength(dropped, 'utf-8');
  }
}

function safeSend(ws, data) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try { ws.send(data); } catch (_) {}
}

const NEW_SESSION_POLL_MS = 1500;
const NEW_SESSION_POLL_MAX_MS = 5 * 60 * 1000;

function listJsonlIds(dir) {
  const ids = new Set();
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.jsonl')) ids.add(name.slice(0, -'.jsonl'.length));
    }
  } catch (_) { /* unreadable */ }
  return ids;
}

function startNewSessionDiscovery(entry, slug) {
  const dir = safeSlug(slug);
  if (!dir) return;
  const before = listJsonlIds(dir);
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (entry.terminated || entry.sessionId) {
      clearInterval(timer);
      return;
    }
    if (Date.now() - startedAt > NEW_SESSION_POLL_MAX_MS) {
      clearInterval(timer);
      return;
    }
    const now = listJsonlIds(dir);
    for (const id of now) {
      if (!before.has(id)) {
        bindSessionId(entry, id);
        clearInterval(timer);
        return;
      }
    }
  }, NEW_SESSION_POLL_MS);
  if (timer.unref) timer.unref();
  entry._discoveryTimer = timer;
}

function bindSessionId(entry, newId) {
  if (!newId || typeof newId !== 'string') return;
  // A shell has no claude session to bind, and re-keying it would register it as one.
  if (entry.mode === 'shell') return;
  if (newId.includes('..') || newId.includes('/') || newId.includes('\\')) return;
  if (entry.sessionId) return;
  const newKey = activeKey(entry.slug, newId);
  if (!newKey) return;
  if (activeTerminals.has(newKey)) return;
  activeTerminals.delete(entry.key);
  entry.key = newKey;
  entry.sessionId = newId;
  activeTerminals.set(newKey, entry);
  if (!entry.hidden) activeSessions.register(entry.slug, newId, 'browser-terminal');
}

function bindWs(entry, ws) {
  entry.ws = ws;
  entry.detachedAt = null;

  ws.on('error', () => { /* swallow */ });

  ws.on('message', msg => {
    if (entry.terminated) return;
    let payload;
    try { payload = JSON.parse(msg.toString()); } catch (_) { return; }
    if (!payload || typeof payload !== 'object') return;
    if (payload.t === 'i' && typeof payload.d === 'string') {
      try { entry.term.write(payload.d); } catch (_) {}
    } else if (payload.t === 'r' && Number.isFinite(payload.c) && Number.isFinite(payload.r) && payload.c > 0 && payload.r > 0) {
      try { entry.term.resize(payload.c, payload.r); } catch (_) {}
    } else if (payload.t === 'close') {
      entry.terminate('Closed by user');
    } else if (payload.t === 'session' && typeof payload.id === 'string') {
      bindSessionId(entry, payload.id);
    } else if (payload.t === 'send' && typeof payload.text === 'string' && payload.text.trim()) {
      const result = submitInput(entry, payload.text);
      if (!result.ok) safeSend(ws, JSON.stringify({ t: 'send-error', error: result.error }));
    }
  });

  ws.on('close', () => {
    if (entry.terminated) return;
    if (entry.ws !== ws) return;
    if (entry.mode === 'shell') {
      // A shell survives its connection, so closing the git panel mid-rebase does not kill it.
      // Reopening reattaches and replays the scrollback; the footer marks a running shell so it is
      // never invisible, and the panel's close action terminates it explicitly.
      entry.ws = null;
      entry.detachedAt = Date.now();
      return;
    }
    if (!entry.sessionId) {
      // New-session pty never got a sessionId — there's no way to find it again, so don't keep it.
      entry.terminate();
      return;
    }
    entry.ws = null;
    entry.detachedAt = Date.now();
  });
}

/**
 * Register a spawned pty as a long-lived entry: buffers its output for reattaching, and cleans up
 * (unregistering its session) when it exits or is terminated. `entry.onEnd` is called once either way.
 */
function trackEntry(term, slug, sessionId, mode, key) {
  const isShell = mode === 'shell';
  const entryKey = key || `${slug}|@new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const entry = {
    ws: null,
    term,
    slug,
    sessionId: sessionId || '',
    mode,
    key: entryKey,
    terminated: false,
    detachedAt: null,
    buffer: [],
    bufferBytes: 0,
    lastOutputAt: Date.now(),
    onEnd: null,
    terminate(reason) {
      if (this.terminated) return;
      this.terminated = true;
      if (this._discoveryTimer) { clearInterval(this._discoveryTimer); this._discoveryTimer = null; }
      if (reason && this.ws) {
        safeSend(this.ws, `\r\n\x1b[33m${reason}\x1b[0m\r\n`);
      }
      try { this.term.kill(); } catch (_) {}
      if (this.ws) { try { this.ws.close(); } catch (_) {} }
      activeTerminals.delete(this.key);
      refreshKeepAwake();
      if (this.sessionId) activeSessions.unregister(this.slug, this.sessionId);
      if (this.onEnd) this.onEnd(reason || 'terminated');
    }
  };
  activeTerminals.set(entryKey, entry);
  // A shell runs no claude session, so it neither registers as one nor waits for a JSONL to appear.
  if (!isShell && sessionId) activeSessions.register(slug, sessionId, 'browser-terminal');
  if (!isShell && !sessionId) startNewSessionDiscovery(entry, slug);

  term.onData(data => {
    entry.lastOutputAt = Date.now();
    appendBuffer(entry, data);
    safeSend(entry.ws, data);
  });

  term.onExit(({ exitCode }) => {
    if (entry.terminated) return;
    entry.terminated = true;
    safeSend(entry.ws, `\r\n\x1b[33m[${isShell ? 'shell' : 'claude'} exited (code ${exitCode})]\x1b[0m\r\n`);
    if (entry.ws) { try { entry.ws.close(); } catch (_) {} }
    activeTerminals.delete(entry.key);
    refreshKeepAwake();
    if (entry.sessionId) activeSessions.unregister(entry.slug, entry.sessionId);
    if (entry.onEnd) entry.onEnd(`exited (code ${exitCode})`);
  });

  return entry;
}

/**
 * Start claude with no browser attached — a background session another part of CM drives through
 * its pty. Kept under a temporary key until bindSessionId() learns its session id.
 */
function spawnBackground(projectPath, slug, opts) {
  const term = spawnClaudePty(projectPath, '', { cols: 120, rows: 40, args: opts.args, env: opts.env });
  const entry = trackEntry(term, slug, '', 'claude', null);
  entry.boardHooks = true;   // its driver forwards its hook events to trackHookEvent()
  // Its driver learns the session id from claude's own hook; guessing from a new JSONL file could
  // pick up another session started in the same project at the same time.
  clearInterval(entry._discoveryTimer);
  entry._discoveryTimer = null;
  // Not listed as an active session until reveal(): it shows up only once someone opens it.
  entry.hidden = true;
  entry.background = true;
  return entry;
}

/** Make a background session visible like any other running session. */
function reveal(slug, sessionId) {
  const entry = activeTerminals.get(activeKey(slug, sessionId));
  if (!entry || !entry.hidden) return false;
  entry.hidden = false;
  activeSessions.register(slug, sessionId, 'browser-terminal');
  return true;
}

/** Put a revealed background session back out of sight; it keeps running. */
function hide(slug, sessionId) {
  const entry = activeTerminals.get(activeKey(slug, sessionId));
  if (!entry || entry.hidden || !entry.background) return false;
  entry.hidden = true;
  activeSessions.unregister(slug, sessionId);
  return true;
}

/**
 * Pty options for a browser terminal. Once initHooks() ran, a claude session also gets the session
 * hooks and a random token to report with; a shell gets neither.
 */
function spawnOptions(isShell) {
  if (isShell || !hookUrl) return { hookToken: '', opts: { cols: 80, rows: 24 } };
  const hookToken = crypto.randomBytes(16).toString('hex');
  return {
    hookToken,
    opts: {
      cols: 80, rows: 24,
      args: ['--settings', SESSION_HOOKS_FILE],
      env: { CM_SESSION_URL: hookUrl, CM_SESSION_TOKEN: hookToken }
    }
  };
}

function setupSession(ws, projectPath, slug, sessionId, mode) {
  ws.on('error', () => { /* swallow */ });

  const isShell = mode === 'shell';
  const key = isShell ? shellKey(slug) : activeKey(slug, sessionId);

  // Reconnect to a detached pty for the same session.
  if (key && activeTerminals.has(key)) {
    const existing = activeTerminals.get(key);
    if (existing.ws) {
      try {
        ws.send(isShell
          ? '\r\n\x1b[31mA shell is already open for this project in another tab.\x1b[0m\r\n'
          : '\r\n\x1b[31mAnother browser terminal is already connected to this session.\x1b[0m\r\n');
        ws.send('\x1b[31mClose it before opening a new one.\x1b[0m\r\n');
      } catch (_) {}
      ws.close();
      return;
    }
    safeSend(ws, '\x1b[33m[reconnected to background session]\x1b[0m\r\n');
    for (const chunk of existing.buffer) safeSend(ws, chunk);
    bindWs(existing, ws);
    return;
  }

  // node-pty cannot chdir into a directory that is gone, and that failure surfaces as an
  // immediate exit(1) with no output — indistinguishable from claude itself crashing. A session
  // whose git worktree was removed hits this every time, so name the real cause instead.
  if (!isDirectory(projectPath)) {
    try {
      ws.send(JSON.stringify({
        t: 'spawn-error',
        cmd: isShell ? shellCommand().cmd : 'claude',
        message: `Project directory no longer exists: ${projectPath}`,
        hint: 'The folder or git worktree for this session was moved or deleted. Reopen the project from a path that still exists.'
      }));
    } catch (_) {}
    ws.close();
    return;
  }

  const { hookToken, opts } = spawnOptions(isShell);
  let term;
  try {
    term = isShell
      ? spawnShellPty(projectPath, opts)
      : spawnClaudePty(projectPath, sessionId, opts);
  } catch (e) {
    try {
      ws.send(JSON.stringify({
        t: 'spawn-error',
        cmd: isShell ? shellCommand().cmd : 'claude',
        message: e.message,
        hint: diagnoseSpawnFailure()
      }));
    } catch (_) {}
    ws.close();
    return;
  }

  const entry = trackEntry(term, slug, sessionId, isShell ? 'shell' : 'claude', key);
  entry.hookToken = hookToken;
  bindWs(entry, ws);
}

function disconnectFor(slug, sessionId, reason) {
  const key = activeKey(slug, sessionId);
  if (!key) return false;
  const entry = activeTerminals.get(key);
  if (!entry) return false;
  entry.terminate(reason || 'Terminal closed by another action.');
  return true;
}

function hasActiveTerminal(slug, sessionId) {
  const entry = activeTerminals.get(activeKey(slug, sessionId));
  return !!(entry && !entry.hidden);
}

function isAttached(slug, sessionId) {
  const key = activeKey(slug, sessionId);
  if (!key) return false;
  const entry = activeTerminals.get(key);
  return !!(entry && entry.ws);
}

function getActiveTerminals() {
  const list = [];
  for (const entry of activeTerminals.values()) {
    if (entry.mode === 'shell' || entry.hidden) continue;
    list.push({ slug: entry.slug, sessionId: entry.sessionId, attached: !!entry.ws });
  }
  return list;
}

function hasShellTerminal(slug) {
  return activeTerminals.has(shellKey(slug));
}

function gcSweep() {
  for (const [key, entry] of activeTerminals) {
    if (entry.terminated) {
      activeTerminals.delete(key);
      continue;
    }
    const pid = entry.term && entry.term.pid;
    if (!pid) continue;
    try {
      process.kill(pid, 0);
    } catch (_) {
      entry.terminated = true;
      activeTerminals.delete(key);
      if (entry.sessionId) activeSessions.unregister(entry.slug, entry.sessionId);
    }
  }
  refreshKeepAwake();
}

/**
 * Whether claude works in this pty: on a prompt, or a subagent of it still runs — not while a
 * question or permission prompt waits for the user.
 */
function entryWorking(entry) {
  if (entry.terminated || entry.mode !== 'claude') return false;
  if ((entry.questions && entry.questions.size) || (entry.waiting && entry.tools && entry.tools.size)) return false;
  return !!(entry.busy || (entry.subagents && entry.subagents.size));
}

/** The Task Board runner forgets a pty's subagents once a stage reports its result. */
function forgetSubagents(entry) {
  if (entry.subagents) entry.subagents.clear();
  refreshKeepAwake();
}

/**
 * Keep the PC awake while a working session wants it: its own switch is on, or it is a Task Board
 * session and the board's switch is on.
 */
function refreshKeepAwake() {
  let boardOn;
  const on = Array.from(activeTerminals.values()).some(e =>
    entryWorking(e) && (e.keepAwake || (e.boardHooks && (boardOn === undefined ? (boardOn = board.keepAwake()) : boardOn))));
  keepAwake.set(on);
}

/** A running claude pty's own keep-awake switch: { on } or null when no CM pty runs the session. */
function getKeepAwake(slug, sessionId) {
  const entry = activeTerminals.get(activeKey(slug, sessionId));
  if (!entry || entry.terminated || entry.mode !== 'claude') return null;
  return { on: !!entry.keepAwake };
}

function setKeepAwake(slug, sessionId, on) {
  const entry = activeTerminals.get(activeKey(slug, sessionId));
  if (!entry || entry.terminated || entry.mode !== 'claude') return null;
  entry.keepAwake = !!on;
  refreshKeepAwake();
  return { on: entry.keepAwake };
}

const gcTimer = setInterval(gcSweep, GC_INTERVAL_MS);
if (gcTimer.unref) gcTimer.unref();

function _injectFakeEntry(slug, sessionId, fake) {
  const key = (fake && fake.mode === 'shell') ? shellKey(slug) : activeKey(slug, sessionId);
  if (!key) return null;
  const entry = Object.assign({
    slug,
    sessionId,
    mode: 'claude',
    key,
    ws: null,
    term: { kill() {}, pid: process.pid },
    terminated: false,
    detachedAt: null,
    buffer: [],
    bufferBytes: 0,
    terminate(reason) {
      if (this.terminated) return;
      this.terminated = true;
      try { this.term.kill(); } catch (_) {}
      activeTerminals.delete(this.key);
      refreshKeepAwake();
      if (this.sessionId) activeSessions.unregister(this.slug, this.sessionId);
    }
  }, fake || {});
  activeTerminals.set(key, entry);
  return entry;
}

function _clearAll() {
  for (const entry of activeTerminals.values()) entry.terminated = true;
  activeTerminals.clear();
}

module.exports = {
  handleUpgrade,
  validateTerminal,
  initHooks,
  handleHook,
  trackHookEvent,
  attentionCount,
  inputState,
  sendInput,
  refreshKeepAwake,
  forgetSubagents,
  getKeepAwake,
  setKeepAwake,
  holdQuestion,
  heldQuestions,
  answerQuestion,
  releaseQuestion,
  SESSION_HOOKS_FILE,
  SESSION_HOOK_EVENTS,
  spawnBackground,
  bindSessionId,
  reveal,
  hide,
  disconnectFor,
  hasActiveTerminal,
  isAttached,
  getActiveTerminals,
  hasShellTerminal,
  shellCommand,
  gcSweep,
  _injectFakeEntry,
  _clearAll,
  _bindSessionId: bindSessionId,
  _bindWs: bindWs,
  ptyAvailable: () => !!pty,
  _diagnoseSpawnFailure: diagnoseSpawnFailure,
  _spawnHelperPath: spawnHelperPath,
  _setupSession: setupSession,
  _spawnOptions: spawnOptions,
  _resetHooks: () => { hookUrl = ''; },
  _terminalEnv: terminalEnv
};

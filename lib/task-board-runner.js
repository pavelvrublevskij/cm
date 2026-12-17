const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, PROJECTS_DIR } = require('./paths');
const { writeDataJson, safeSlug, isSafeKey } = require('./file-helpers');
const { decodeSlug } = require('./slug');
const { gitCommonDir } = require('./worktree-group');
const { git, nestedRepos } = require('./git');
const board = require('./task-board');
const { bracketedPaste } = require('./terminal-paste');
const { renameSession } = require('./session-rename');
const { questionHookGroup } = require('./question-hook');
const { stripPastedTags } = require('./session-scan');
const commands = require('./task-board-commands');
const { skipStages } = require('./task-board-workflow');

// Runs Task Board tickets: a ticket moved to Ready gets a background claude session that works
// through the lane's stages — one at a time per lane, or up to the parallel limit in a Parallel
// lane. In a git project each ticket gets its own worktree and branch from the project's branch. claude
// reports back through hooks loaded with --settings; each stage reply ends with a "CM-STAGE: …"
// line saying whether the stage is done.

const HOOKS_FILE = path.join(DATA_DIR, 'board-hooks.json');
const HOOK_SCRIPT = path.join(__dirname, '..', 'scripts', 'board-hook.js');
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'Notification', 'SubagentStart', 'SubagentStop', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure'];
const MARKER_RE = /^[ \t>*_`]*CM-STAGE:\s*(done|running|needs_input|conflict)\b(.*)$/gim;
const TYPE_RE = /^[ \t>*_`]*CM-TYPE:\s*([a-z]+)/gim;
const KINDS = ['bug', 'feature', 'question', 'other'];
// Every stage-like message asks claude to say so when a job it started outlives its reply.
const RUNNING_RULE = 'If a job outlives your reply, end with "CM-STAGE: running <what> <estimate>"; never end a turn silently while work continues.';
const SESSION_ID_RE = /^[A-Za-z0-9-]{8,80}$/;
// A ticket waits this long in Ready before it starts, so a wrong drag can still be undone.
const READY_DELAY_MS = 30000;
// How often one ticket may enter the same stage; conditions can jump back, so this ends a loop.
const MAX_STAGE_VISITS = 3;
// How often claude may fix a failing command stage before the ticket waits for the user.
const MAX_FIX_TRIES = 3;
const LOGS_DIR = path.join(DATA_DIR, 'task-board-logs');
// basename: the id comes from the URL; the log stays in LOGS_DIR.
const logFileOf = id => path.join(LOGS_DIR, path.basename(String(id)) + '.log');

let driver = null;   // { spawn, bind, url, idleMs, maxWaitMs, readyDelayMs } once init() runs; until then nothing starts
const runs = new Map(); // card id -> { token, entry, sessionId, finishing }
const keptWorktrees = []; // { project, worktree } of deleted tickets whose worktree had to stay
let wakeTimer = null;

const fwd = p => p.replace(/\\/g, '/');

function writeHooksFile() {
  const command = `"${fwd(process.execPath)}" "${fwd(HOOK_SCRIPT)}"`;
  const hook = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
  const hooks = Object.fromEntries(HOOK_EVENTS.map(e => [e, hook]));
  // An AskUserQuestion is held for CM's question card (the token is the run's, see launch()).
  hooks.PreToolUse = hook.concat(questionHookGroup());
  writeDataJson(HOOKS_FILE, { hooks });
}

/**
 * Where a ticket is along the path it actually takes: the stages it went through, then the ones
 * left on the default route from here (conditions are not followed). { number, total, last }.
 */
function pathPosition(card, stages, index) {
  const number = Array.isArray(card.path) && card.path.length ? card.path.length : index + 1;
  let left = 0;
  const seen = new Set([index]);
  for (let i = index; ;) {
    const next = stages[i].next;
    i = next ? stages.findIndex(s => s.id === next) : i + 1 < stages.length ? i + 1 : -1;
    if (i === -1 || seen.has(i)) break;
    seen.add(i);
    left++;
  }
  return { number, total: number + left, last: left === 0 };
}

/** The project's general rule as a paragraph of every message up to Finalize; none when the rule is empty. */
function ruleParts(card) {
  const rule = board.ruleOf(board.readBoard().projects[board.laneOf(card)]);
  return rule ? ['General rule for this project: ' + rule] : [];
}

const ticketText = card => [card.title, (card.notes || '').trim()].filter(Boolean).join('\n\n');

/**
 * What one stage asks for, and how to report its result. The first stage leads with the ticket, as
 * does the first message of a session that has not seen it yet (withTicket: command stages ran first).
 */
function stageMessage(card, stages, index, withTicket = index === 0) {
  const at = pathPosition(card, stages, index);
  const stage = stages[index];
  const action = stage.type === 'skill' ? `Use the "${stage.ref}" skill for this stage.`
    : stage.type === 'agent' ? `Use the "${stage.ref}" subagent for this stage.`
    : stage.type === 'workflow' ? 'Use a workflow (the Workflow tool) for this stage, and wait for it to finish before you end this stage.'
    : stage.prompt;
  const extra = stage.type !== 'prompt' && stage.prompt ? '\n' + stage.prompt : '';
  const branches = stage.branches || [];
  const finished = branches.length
    ? 'When it is finished, end your reply with the line of the first condition that holds:\n'
      + branches.map((b, i) => `- if ${b.when}: "CM-STAGE: done #${i + 1}"`).join('\n')
      + '\n- otherwise: "CM-STAGE: done"\n'
    : 'When it is finished, end your reply with the line "CM-STAGE: done". ';
  const parts = [
    `[Task Board · stage ${at.number}/${at.total}: ${stage.title}${at.last ? ' → Finalize' : ''}]`,
    action + extra,
    ...ruleParts(card),
    'Do only this stage. ' + finished
      + 'If you need my answer or decision, end with "CM-STAGE: needs_input <short reason>"; '
      + 'for a merge conflict or another blocker, "CM-STAGE: conflict <short reason>". ' + RUNNING_RULE
  ];
  if (withTicket) {
    parts.push('Also, before the CM-STAGE line, add the line "CM-TYPE: <type>" saying what this ticket is: '
      + KINDS.join(', ') + '.');
    parts.unshift(ticketText(card));
  }
  return parts.join('\n\n');
}

/** A command stage failed: claude fixes the cause, then CM runs the commands again. */
function fixMessage(card, stage, result, withTicket, remote) {
  const lines = commands.commandLines(stage.prompt);
  const parts = [`[Task Board · ${remote ? 'Post-Finalize stage' : 'stage'}: ${stage.title} · command failed]`];
  if (withTicket) parts.push(remote ? ticketContext(card) : ticketText(card));
  parts.push(`CM ran these commands here with ${stage.shell}, one after another:\n` + lines.map(l => '  ' + l).join('\n'),
    `"${result.line}" failed with exit code ${result.code}. The end of its output:\n${result.tail}`,
    'Find and fix the cause. CM runs the commands again once you are done, so you need not run them yourself.');
  if (!remote) parts.push(...ruleParts(card));
  parts.push('When it is fixed, end your reply with the line "CM-STAGE: done". '
    + 'If you need my answer or decision, end with "CM-STAGE: needs_input <short reason>"; '
    + 'if you cannot fix it, "CM-STAGE: conflict <short reason>". ' + RUNNING_RULE);
  return parts.join('\n\n');
}

/** What a new Post-Finalize session is told about the ticket it works on. */
function ticketContext(card) {
  const ticket = ticketText(card);
  const subs = card.subprojects || [];
  const where = card.worktree
    ? `This folder is the ticket's worktree on branch "${card.gitBranch}", started from "${card.baseBranch}". `
      + `Finalize committed the ticket's changes, merged in "${card.baseBranch}" and the tests pass.`
      + (subs.length ? ' Subprojects, each a separate git repo here: '
        + subs.map(s => `"${s.path}" on branch "${s.gitBranch}" from "${s.baseBranch}"`).join(', ') + '.' : '')
    : 'The ticket\'s changes are in this project folder; Finalize ran the tests and they pass.';
  return 'The ticket:\n' + ticket + '\n\n' + where;
}

/**
 * One remote stage, run by hand after Finalize, in a session of its own (newSession: its first
 * message, which carries the ticket). It may push and call other systems.
 */
function remoteStageMessage(card, stages, index, newSession) {
  const stage = stages[index];
  const action = stage.type === 'skill' ? `Use the "${stage.ref}" skill for this stage.`
    : stage.type === 'agent' ? `Use the "${stage.ref}" subagent for this stage.`
    : stage.type === 'workflow' ? 'Use a workflow (the Workflow tool) for this stage, and wait for it to finish before you end this stage.'
    : stage.prompt;
  const extra = stage.type !== 'prompt' && stage.prompt ? '\n' + stage.prompt : '';
  const parts = [
    `[Task Board · Post-Finalize stage ${index + 1}/${stages.length}: ${stage.title}]`,
    ...(newSession ? [ticketContext(card)] : []),
    action + extra,
    'This ticket is finished and tested. In this Post-Finalize stage you may push and call other systems as the stage asks.'
  ];
  parts.push('Do only this stage. When it is finished, end your reply with the line "CM-STAGE: done". '
    + 'If you need my answer or decision, end with "CM-STAGE: needs_input <short reason>"; '
    + 'for a blocker, "CM-STAGE: conflict <short reason>". ' + RUNNING_RULE);
  return parts.join('\n\n');
}

/** The last CM-STAGE line of a reply: { status, message, branch? }, or null when there is none. */
function parseMarker(text) {
  let last = null;
  for (const m of String(text || '').matchAll(MARKER_RE)) last = m;
  if (!last) return null;
  // A loop, not /[*_`]+$/: that regex is quadratic on long runs of those characters.
  let end = last[2].length;
  while (end > 0 && '*_`'.includes(last[2][end - 1])) end--;
  const result = { status: last[1].toLowerCase(), message: last[2].slice(0, end).trim() };
  const branch = result.status === 'done' && /^#(\d+)\b/.exec(result.message);
  if (branch) result.branch = Number(branch[1]);
  return result;
}

/** The ticket type from the last CM-TYPE line of a reply (one of KINDS), or null. */
function parseType(text) {
  let last = null;
  for (const m of String(text || '').matchAll(TYPE_RE)) last = m;
  const kind = last && last[1].toLowerCase();
  return KINDS.includes(kind) ? kind : null;
}

/** Text of the last assistant message in a session transcript under ~/.claude/projects. */
function lastAssistantText(transcriptPath) {
  const resolved = path.resolve(String(transcriptPath || ''));
  if (!resolved.startsWith(path.resolve(PROJECTS_DIR) + path.sep) || !resolved.endsWith('.jsonl')) return '';
  let lines;
  try { lines = fs.readFileSync(resolved, 'utf-8').split('\n'); }
  catch (_) { return ''; }
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch (_) { continue; }
    if (entry.type !== 'assistant' || !entry.message) continue;
    const content = entry.message.content;
    const text = typeof content === 'string' ? content
      : Array.isArray(content) ? content.filter(c => c && c.type === 'text').map(c => c.text).join('\n') : '';
    if (text.trim()) return text;
  }
  return '';
}

function setRun(id, column, status, message, extra) {
  return board.mutateCard(id, card => {
    if (column) card.column = column;
    card.run = Object.assign({ status, message: message || '', updatedAt: new Date().toISOString() }, extra);
  });
}

/**
 * The card shows the run as running: what claude said still runs in the background (CM-STAGE: running),
 * else the stage's status, with the background tasks claude started.
 */
function runningRun(run) {
  const r = { status: 'running', message: run.background ? run.background.message : run.statusMessage || '', updatedAt: new Date().toISOString() };
  if (run.background) r.background = true;
  if (run.tasks.length) r.tasks = run.tasks.slice();
  return r;
}
const showRunning = (id, run) => board.mutateCard(id, c => { c.run = runningRun(run); });

const UNSENT = 'The message was not sent — open the session and press Enter, or Send again';
/** The start of a message as claude's prompt shows it, to tell which pasted message was submitted. */
// Claude Code wraps a pasted prompt in <pasted_content id="…"> tags; stripPastedTags() is applied to the
// submitted prompt only, since the message as sent has no wrapper.
const headOf = text => String(text || '').replace(/\x1b/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);

/** The lane's stages this ticket runs: the ones it skips are left out. */
function stagesOf(b, card) {
  return skipStages((b.projects[board.laneOf(card)] && b.projects[board.laneOf(card)].stages) || [], card.skip);
}

/** The lane's Post-Finalize stages this ticket runs: the ones it skips are left out. */
function remoteStagesOf(b, card) {
  const skip = card.skip || [];
  return ((b.projects[board.laneOf(card)] && b.projects[board.laneOf(card)].remoteStages) || []).filter(s => !skip.includes(s.id));
}

const inRemote = card => Number.isInteger(card.remoteStage);

/** 'shared': one new session for all Post-Finalize stages; 'stage': a new one for each stage. */
function remoteSessionsOf(b, card) {
  return board.remoteSessionsOf(b.projects[board.laneOf(card)]);
}

/**
 * While Post-Finalize runs, card.sessionId is its session and the ticket's own one waits in
 * card.ticketSession; this puts the ticket's session back.
 */
function restoreTicketSession(c) {
  if (!c.ticketSession) return;
  c.sessionId = c.ticketSession.sessionId;
  c.sessionSlug = c.ticketSession.sessionSlug;
  delete c.ticketSession;
}

/**
 * Paste text into claude once its screen has settled, then press Enter. An Enter that follows the
 * paste too closely can be taken by the input box (autocomplete) instead of sending, so it waits a
 * moment, and presses again until claude's UserPromptSubmit hook confirms the message went out.
 */
function sendWhenIdle(run, cardId, text) {
  const { idleMs, maxWaitMs, enterDelayMs, submitCheckMs, submitTries } = driver;
  const startedAt = Date.now();
  // Kept until claude confirms it: a stage is not done before then, and a lost one can be sent again.
  run.pending = text;
  run.sending = true;
  // A newer send ends this one's timers, so a leftover Enter loop cannot run into the next message.
  const seq = run.sendSeq = (run.sendSeq || 0) + 1;
  const write = s => { try { run.entry.term.write(s); } catch (_) { /* the pty is gone; onEnd handles the card */ } };
  const press = tries => {
    if (run.entry.terminated || !run.awaitingSubmit || seq !== run.sendSeq) return;
    if (tries === submitTries) {
      run.awaitingSubmit = false;
      run.sending = false;
      setRun(cardId, null, 'needs_input', UNSENT, { unsent: true });
      return;
    }
    write('\r');
    setTimeout(() => press(tries + 1), submitCheckMs);
  };
  const tick = () => {
    if (run.entry.terminated || seq !== run.sendSeq) return;
    const idle = Date.now() - run.entry.lastOutputAt >= idleMs;
    if (!idle && Date.now() - startedAt < maxWaitMs) { setTimeout(tick, Math.min(200, idleMs)); return; }
    run.awaitingSubmit = true;
    write(bracketedPaste(text));
    setTimeout(() => press(0), enterDelayMs);
  };
  tick();
}

function closeCard(id, message) {
  board.mutateCard(id, card => {
    card.column = 'todo';
    card.closed = true;
    card.autoMerge = false;
    card.run = { status: 'closed', message, updatedAt: new Date().toISOString() };
  });
}

/**
 * The project folder (under ~/.claude/projects) a session transcript lives in. A ticket run in a
 * worktree has its session under the worktree's own slug, not the lane's.
 */
function sessionSlugOf(transcriptPath) {
  if (!transcriptPath) return '';
  const resolved = path.resolve(String(transcriptPath));
  const dir = path.dirname(resolved);
  if (path.dirname(dir) !== path.resolve(PROJECTS_DIR)) return '';
  const slug = path.basename(dir);
  return safeSlug(slug) ? slug : '';
}

/** Worktree a ticket of a git project runs in; stays the same, so a restarted ticket continues there. */
function worktreeName(card) {
  return 'cm-' + card.id.slice(0, 8);
}

const worktreePath = (projectPath, name) => path.join(projectPath, '.claude', 'worktrees', name);
const worktreeBranch = name => 'worktree-' + name;
const firstLine = text => String(text || '').split(/\r?\n/)[0];

/**
 * The ticket's worktree, branched from the branch the project is on now (claude --worktree would
 * branch from the default branch). An existing one is reused, so a restarted ticket continues its work.
 */
async function prepareWorktree(projectPath, card) {
  const name = worktreeName(card);
  const branch = worktreeBranch(name);
  const dir = worktreePath(projectPath, name);
  const base = await git(['rev-parse', '--abbrev-ref', 'HEAD'], projectPath);
  if (base === 'HEAD') throw new Error('the project is on a detached HEAD — check out a branch first');
  // Finalize renames the branch after the project's rules, so an existing worktree tells its own.
  const current = fs.existsSync(dir) ? await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir) : await addWorktree(projectPath, dir, branch, base);
  const subprojects = await prepareSubprojects(projectPath, dir, branch);
  return { name, branch: current, dir, base, subprojects };
}

/** A new worktree at dir on branch: the existing one, or a new one from base. Returns the branch. */
async function addWorktree(repoPath, dir, branch, base) {
  let hasBranch = true;
  try { await git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], repoPath); } catch (_) { hasBranch = false; }
  await git(hasBranch ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, base], repoPath);
  return branch;
}

/**
 * Separate git repos nested in the project (subprojects) get their own worktree at the same path
 * inside the ticket's worktree, on a ticket branch from the branch each one is on now. A nested
 * repo on a detached HEAD or without commits, or one the project tracks as a submodule, is left out.
 * Returns [{ path, baseBranch, gitBranch }].
 */
async function prepareSubprojects(projectPath, dir, branch) {
  const subs = [];
  for (const rel of nestedRepos(projectPath)) {
    const main = path.join(projectPath, rel);
    const subDir = path.join(dir, rel);
    if (/^160000 /m.test(await git(['ls-files', '--stage', '--', rel], projectPath))) continue;
    let base;
    try { base = await git(['rev-parse', '--abbrev-ref', 'HEAD'], main); } catch (_) { continue; }
    if (base === 'HEAD') continue;
    const gitBranch = fs.existsSync(path.join(subDir, '.git'))
      ? await git(['rev-parse', '--abbrev-ref', 'HEAD'], subDir)
      : await addWorktree(main, subDir, branch, base);
    subs.push({ path: rel, baseBranch: base, gitBranch });
  }
  return subs;
}

/**
 * Put the ticket into stage 1 and start its claude. In a git project it runs in its own worktree,
 * which is created first.
 */
function start(card, stages, lane) {
  const projectPath = decodeSlug(card.project);
  if (!fs.existsSync(projectPath)) { closeCard(card.id, 'Project folder not found: ' + projectPath); return; }
  board.mutateCard(card.id, c => {
    c.column = stages[0].id;
    c.closed = false;
    c.sessionId = null;
    c.sessionSlug = null;
    c.worktree = null;
    c.baseBranch = null;
    c.visits = { [stages[0].id]: 1 };
    c.path = [stages[0].id];
    c.branch = null;
    c.kind = null;
    c.finalized = false;
    c.prUrl = null;
    delete c.remoteStage;
    delete c.ticketSession;
    c.postSessions = [];
    c.subprojects = [];
    c.run = { status: 'starting', message: '', updatedAt: new Date().toISOString() };
  });
  fs.rmSync(logFileOf(card.id), { force: true });
  if (!gitCommonDir(projectPath)) { begin(card, projectPath, stages); return; }
  prepareWorktree(projectPath, card).then(wt => {
    const now = board.mutateCard(card.id, c => { c.worktree = wt.name; c.gitBranch = wt.branch; c.baseBranch = wt.base; c.subprojects = wt.subprojects; });
    // Stopped while the worktree was being made.
    if (now && !now.closed && board.inWorkflow(now.column)) begin(card, wt.dir, stages);
  }).catch(e => {
    // A worktree made before the failure stays recorded, so deleting the ticket removes it.
    const name = worktreeName(card);
    if (fs.existsSync(worktreePath(projectPath, name))) board.mutateCard(card.id, c => { c.worktree = name; });
    closeCard(card.id, 'Could not create the worktree: ' + firstLine(e.message));
    schedule();
  });
}

/** Stage 1 runs: claude starts with it, or CM runs its commands (claude starts when a later stage needs it). */
function begin(card, cwd, stages) {
  if (stages[0].type !== 'command') { launch(card, cwd); return; }
  const run = commandRun();
  runs.set(card.id, run);
  runCommandStage(card.id, run);
}

/** A run with no claude yet: CM runs a command stage. */
const commandRun = extra => Object.assign({ token: '', entry: null, sessionId: '', finishing: false, awaitingSubmit: false, finishStep: false, subagents: new Set(), tasks: [] }, extra);

/**
 * Send claude a message: in the run's live session, or in a session started for it (the ticket's own,
 * resumed, or a new one when there is none yet). message(fresh) builds it; fresh: a new session.
 */
function toClaude(id, run, message, statusMessage) {
  run.statusMessage = statusMessage;
  if (run.entry && !run.entry.terminated) { sendWhenIdle(run, id, message(false)); return; }
  const card = board.readBoard().cards.find(c => c.id === id);
  const fresh = !card.sessionId;
  runs.delete(id);
  launch(card, ticketCwd(card), {
    remote: run.remote, finishStep: run.finishStep, fixing: run.fixing, fixTries: run.fixTries,
    newSession: fresh, firstMessage: message(fresh), statusMessage
  });
}

/** The command stage the ticket is in, or null. */
function commandStageOf(b, card) {
  const stage = inRemote(card) ? remoteStagesOf(b, card)[card.remoteStage] : stagesOf(b, card).find(s => s.id === card.column);
  return stage && stage.type === 'command' ? stage : null;
}

/** What the commands get to tell this ticket's folder and branch from the others running in parallel. */
async function commandEnv(card, cwd) {
  let branch = '';
  if (card.worktree) { try { branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd); } catch (_) { /* left empty */ } }
  return Object.assign({}, process.env, {
    CM_TICKET_ID: card.id,
    CM_TITLE: ticketTitle(card),
    CM_PROJECT_DIR: decodeSlug(card.project),
    CM_WORKTREE_DIR: card.worktree ? cwd : '',
    CM_BRANCH: branch,
    CM_BASE_BRANCH: card.baseBranch || ''
  });
}

/**
 * CM runs the command stage's lines one after another in the ticket's folder; when all pass the ticket
 * goes on. The first failing line stops the rest: the ticket waits for the user (Run again), or with
 * onFail 'claude' claude fixes the cause and the lines run again.
 */
function runCommandStage(id, run) {
  const b = board.readBoard();
  const card = b.cards.find(c => c.id === id);
  const stage = card && commandStageOf(b, card);
  if (!stage) return;
  const cwd = ticketCwd(card);
  const status = inRemote(card) ? remoteStatus(remoteStagesOf(b, card), card.remoteStage) : 'Running commands';
  run.statusMessage = status;
  setRun(id, null, 'running', status);
  const control = run.commands = {};
  commandEnv(card, cwd)
    .then(env => commands.runCommands({ lines: commands.commandLines(stage.prompt), shell: stage.shell, cwd, env, logFile: logFileOf(id), title: stage.title, control }))
    .catch(e => ({ ok: false, line: '', code: null, tail: e.message }))
    .then(result => {
      if (runs.get(id) !== run || run.commands !== control || result.killed) return;
      run.commands = null;
      if (result.ok) { run.fixTries = 0; advance(id, run); return; }
      commandFailed(id, run, stage, result);
    });
}

function commandFailed(id, run, stage, result) {
  const message = (result.code === null ? result.tail : `Command failed (exit ${result.code}): ${result.line}`).slice(0, 300);
  const tries = run.fixTries || 0;
  if (stage.onFail === 'claude' && result.code !== null && tries < MAX_FIX_TRIES) {
    run.fixTries = tries + 1;
    run.fixing = true;
    const card = board.readBoard().cards.find(c => c.id === id);
    const remote = inRemote(card);
    toClaude(id, run, fresh => fixMessage(card, stage, result, fresh, remote), `Claude fixes: ${message}`.slice(0, 300));
    return;
  }
  const gaveUp = stage.onFail === 'claude' && result.code !== null ? ` — Claude tried ${tries} times` : '';
  setRun(id, null, 'needs_input', message + gaveUp, { commandFailed: true, output: result.tail });
}

/** The user fixed what made a command stage fail: its lines run again from the first one. */
function rerun(id) {
  const card = board.readBoard().cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  const run = runs.get(id);
  if (!run || !(card.run && card.run.commandFailed)) return { error: 'there is no failed command to run again' };
  run.fixTries = 0;
  runCommandStage(id, run);
  return { card: board.readBoard().cards.find(c => c.id === id) };
}

/** The full output of the ticket's command stages. */
function commandLog(id) {
  if (!board.readBoard().cards.some(c => c.id === id)) return { notFound: true };
  let text = '';
  try { text = fs.readFileSync(logFileOf(id), 'utf8'); } catch (_) { /* no commands ran */ }
  return { text: text.slice(-200000) };
}

/**
 * Start claude for a ticket. A resumed run continues the ticket's session and is sent firstMessage
 * instead of stage 1; with newSession it starts a new session instead (Post-Finalize).
 */
function launch(card, cwd, resumed) {
  const token = crypto.randomBytes(16).toString('hex');
  let entry;
  try {
    writeHooksFile();
    entry = driver.spawn(cwd, card.project, {
      args: ['--settings', HOOKS_FILE].concat(resumed && !resumed.newSession ? ['--resume', card.sessionId] : []),
      env: { CM_BOARD_URL: driver.url, CM_BOARD_CARD: card.id, CM_BOARD_TOKEN: token }
    });
  } catch (e) {
    // A ticket resumed from Finalize keeps waiting there to be merged or run remotely.
    if (resumed && (resumed.autoMerge || resumed.remote)) backToFinalize(card.id, 'Could not start claude: ' + e.message);
    else closeCard(card.id, 'Could not start claude: ' + e.message);
    return;
  }
  const run = Object.assign({ token, entry, sessionId: '', finishing: false, awaitingSubmit: false, finishStep: false, subagents: new Set(), tasks: [] }, resumed);
  runs.set(card.id, run);
  entry.boardToken = token;   // lets its question hook reach CM's question card
  entry.onEnd = reason => onEnded(card.id, reason, run);
}

/**
 * Start Ready tickets in board order while their lane has room (one running ticket, or the
 * parallel limit in a Parallel lane), each once it has waited its delay in Ready; wakes up again
 * when the next waiting ticket is due.
 */
function schedule() {
  if (!driver) return;
  clearTimeout(wakeTimer);
  wakeTimer = null;
  const b = board.readBoard();
  const limit = board.maxParallel();
  let nextDue = Infinity;
  for (const [laneId, lane] of Object.entries(b.projects)) {
    const stages = lane.stages || [];
    if (!stages.length) continue;
    const cards = b.cards.filter(c => board.laneOf(c) === laneId);
    const room = (lane.parallel ? limit : 1) - runningIn(b, laneId);
    // A waiting ticket the workflow was changed under so that it skips every stage left cannot run.
    const ready = cards.filter(c => c.column === 'ready');
    ready.filter(c => !stagesOf(b, c).length).forEach(c => closeCard(c.id, 'The ticket skips every stage of the workflow'));
    for (const next of ready.filter(c => stagesOf(b, c).length).slice(0, Math.max(room, 0))) {
      const due = (Date.parse(next.readyAt) || 0) + driver.readyDelayMs;
      if (due > Date.now()) { nextDue = Math.min(nextDue, due); break; }
      start(next, stagesOf(b, next), lane);
    }
  }
  if (nextDue !== Infinity) {
    wakeTimer = setTimeout(schedule, nextDue - Date.now());
    if (wakeTimer.unref) wakeTimer.unref();
  }
}

/** A ticket back waiting in Finalize, no longer running: to be merged or to run the Post-Finalize workflow. */
function backToFinalize(id, message) {
  board.mutateCard(id, c => {
    c.column = 'finalize';
    c.finalized = true;
    c.autoMerge = false;
    delete c.remoteStage;
    restoreTicketSession(c);
    c.run = { status: 'done', message, updatedAt: new Date().toISOString() };
  });
}

/** The workflow is over: claude ends, the ticket goes to Done (or waits in Finalize to be merged). */
function finish(id, run, message, column = 'done') {
  run.finishing = true;
  runs.delete(id);
  const card = setRun(id, column, 'done', message);
  if (run.entry) run.entry.terminate('Workflow finished — the ticket is in ' + (column === 'done' ? 'Done' : 'Finalize') + '.');
  if (card && card.title && card.sessionId) {
    // After claude has exited, so the title line is not written while it still appends to the file.
    setTimeout(() => { try { renameSession(card.sessionSlug || card.project, card.sessionId, card.title); } catch (_) {} }, driver.cleanupDelayMs);
  }
  schedule();
}

/**
 * A ticket was deleted: its worktree goes, in any column. Its branch goes too when it is merged
 * ("git branch -d"); an unmerged one stays, for the user to remove by hand. Returns '' or why the
 * worktree had to stay (e.g. uncommitted changes in it); force removes it even then, discarding
 * those changes.
 */
async function removeWorktree(card, force) {
  const projectPath = decodeSlug(card.project);
  const dir = worktreePath(projectPath, card.worktree);
  const removed = []; // { repo, branch } of each worktree removed
  try {
    // claude --worktree locks the worktrees it makes.
    // Subprojects' worktrees sit inside the ticket's one: they go first. Found from the folders, so
    // ones a start that failed half-way never recorded go too.
    for (const rel of nestedRepos(projectPath)) {
      const subDir = path.join(dir, rel);
      if (!fs.existsSync(path.join(subDir, '.git'))) continue;
      const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], subDir);
      await git(['worktree', 'remove'].concat(force ? ['--force'] : [], subDir), path.join(projectPath, rel));
      removed.push({ repo: path.join(projectPath, rel), branch });
    }
    try { await git(['worktree', 'unlock', dir], projectPath); } catch (_) { /* not locked */ }
    if (fs.existsSync(dir)) {
      const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
      await git(['worktree', 'remove'].concat(force ? ['--force'] : [], dir), projectPath);
      removed.push({ repo: projectPath, branch });
    }
  } catch (e) {
    await deleteMergedBranches(removed);
    if (!force) keptWorktrees.push({ project: card.project, worktree: card.worktree });
    return `The worktree .claude/worktrees/${card.worktree} was kept: ${firstLine(e.message)}`;
  }
  await deleteMergedBranches(removed);
  return '';
}

/** "git branch -d" each removed worktree's branch: git refuses an unmerged one, which then stays. */
async function deleteMergedBranches(removed) {
  for (const { repo, branch } of removed) {
    if (branch === 'HEAD') continue;
    try { await git(['branch', '-d', branch], repo); } catch (_) { /* not merged: stays */ }
  }
}

/**
 * The user chose to force-remove the worktree a deleted ticket left behind ({ project, worktree }).
 * Returns { ok } or { error }.
 */
async function forceRemoveWorktree({ project, worktree } = {}) {
  if (typeof project !== 'string' || project === '' || !isSafeKey(project) || !safeSlug(project)) return { error: 'invalid project' };
  if (typeof worktree !== 'string' || !/^cm-[0-9a-f]{8}$/.test(worktree)) return { error: 'invalid worktree' };
  if (!fs.existsSync(decodeSlug(project))) return { error: 'Project folder not found' };
  if (board.readBoard().cards.some(c => c.project === project && c.worktree === worktree)) return { error: 'The worktree belongs to a ticket on the board' };
  // The path is built from what CM recorded on delete, never from the request.
  const i = keptWorktrees.findIndex(k => k.project === project && k.worktree === worktree);
  if (i < 0) return { error: 'No kept worktree with that name' };
  const warning = await removeWorktree(keptWorktrees[i], true);
  if (warning) return { error: warning };
  keptWorktrees.splice(i, 1);
  return { ok: true };
}

/**
 * The Finalize step every ticket goes through before Done: the project's tests run and pass. A
 * worktree ticket first commits its own changes and merges in the latest of its base branch.
 */
function finalizeMessage(card, withTicket) {
  const tests = 'Run the project\'s tests (find the test command in package.json, a Makefile, CLAUDE.md or similar) '
    + 'and fix what this ticket broke until they pass. If the project has no tests, say so.';
  const parts = [...(withTicket ? [ticketText(card)] : []), '[Task Board · Finalize]', ...ruleParts(card)];
  if (card.worktree) {
    parts.push('Commit only the changes that belong to this ticket on this branch; leave anything unrelated uncommitted. '
      + `Then run "git merge ${card.baseBranch}" here to bring in the latest changes of the branch this ticket started from, `
      + 'resolve any conflicts and commit the result. '
      + 'Rename this branch to follow the project\'s branch naming rules (CLAUDE.md, project docs, memories), '
      + 'e.g. "git branch -m feature/<short-name>", unless it already does. Do not switch branches.');
    const subs = card.subprojects || [];
    if (subs.length) {
      parts.push('Subprojects, each a separate git repo with its own worktree and ticket branch here: '
        + subs.map(s => `"${s.path}" (from "${s.baseBranch}")`).join(', ') + '. '
        + 'In each subproject this ticket changed, do the same in its folder: commit only this ticket\'s changes, '
        + 'run "git merge <its base branch>" there, resolve any conflicts and commit, and rename its branch the same way. '
        + 'Never add a subproject folder to this repo.');
    }
    parts.push(tests + ' Commit any fixes.');
  } else {
    parts.push(tests);
  }
  parts.push('When everything passes, end your reply with the line "CM-STAGE: done". '
    + 'If you cannot resolve a conflict or a failing test, or need my decision, end with "CM-STAGE: conflict <short reason>" or "CM-STAGE: needs_input <short reason>". ' + RUNNING_RULE);
  return parts.join('\n\n');
}

/**
 * Finalize passed in a worktree: the ticket waits in Finalize on its own branch until the user merges
 * it or creates a PR. Only when the branch already holds the latest base; otherwise claude merges it in first.
 */
async function readyToLand(id, run) {
  const card = board.readBoard().cards.find(c => c.id === id);
  if (!card) return;
  const projectPath = decodeSlug(card.project);
  const wait = why => setRun(id, null, 'needs_input', why + ' Then tell Claude to finish again.');
  const dir = worktreePath(projectPath, card.worktree);
  const subs = card.subprojects || [];
  let branch;
  const subBranches = [];
  try {
    branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
    if (branch === 'HEAD') return wait('The worktree is on a detached HEAD: check out the ticket branch.');
    for (const s of subs) {
      const b = await git(['rev-parse', '--abbrev-ref', 'HEAD'], path.join(dir, s.path));
      if (b === 'HEAD') return wait(`Subproject ${s.path} is on a detached HEAD: check out its ticket branch.`);
      subBranches.push(b);
    }
    // After conflicts from a Merge click, the merge itself brings in what the base got since.
    const behind = [];
    if (!run.autoMerge) {
      try { await git(['merge-base', '--is-ancestor', card.baseBranch, branch], projectPath); }
      catch (_) { behind.push(card.baseBranch); }
      // Only subprojects the ticket changed: claude leaves the others alone.
      for (let i = 0; i < subs.length; i++) {
        const main = path.join(projectPath, subs[i].path);
        if (!(await ahead(main, subs[i].baseBranch, subBranches[i]))) continue;
        try { await git(['merge-base', '--is-ancestor', subs[i].baseBranch, subBranches[i]], main); }
        catch (_) { behind.push(`${subs[i].baseBranch} of ${subs[i].path}`); }
      }
    }
    if (behind.length) {
      // Kept as the run's status, so claude taking the message does not replace it.
      run.statusMessage = `${behind.join(', ')} ${behind.length > 1 ? 'have' : 'has'} new changes; merging them in first`;
      setRun(id, null, 'running', run.statusMessage);
      sendWhenIdle(run, id, finalizeMessage(card));
      return;
    }
  } catch (e) {
    return wait(`Reading the ticket branch failed: ${firstLine(e.message)}.`);
  }
  if (runs.get(id) !== run) return;
  board.mutateCard(id, c => {
    c.gitBranch = branch;
    c.subprojects = subs.map((s, i) => Object.assign({}, s, { gitBranch: subBranches[i] }));
    c.finalized = true;
    c.autoMerge = false;
  });
  const remote = remoteStagesOf(board.readBoard(), card).length ? ' or run the Post-Finalize workflow' : '';
  finish(id, run, `Ready: merge ${branch} into ${card.baseBranch}${remote}`, 'finalize');
  // Conflicts from a Merge click are resolved: the merge it asked for goes on, once claude has
  // exited and its session is renamed, as new conflicts resume that session again.
  if (run.autoMerge) {
    mergeQueued.add(id);
    setTimeout(async () => {
      mergeQueued.delete(id);
      const result = await merge(id);
      if (result.error) setRun(id, null, 'done', 'Merge failed: ' + result.error);
    }, driver.cleanupDelayMs);
  }
}

/**
 * Running tickets that count against a lane's room: its own, or in a project without git (where every
 * ticket runs in the project folder) those of every lane of the project.
 */
function runningIn(b, laneId) {
  const project = board.projectOfLane(laneId);
  const shared = !gitCommonDir(decodeSlug(project) || '');
  return b.cards.filter(c => (shared ? c.project === project : board.laneOf(c) === laneId) && (runs.has(c.id) || board.isRunning(c))).length;
}

/** Whether the ticket's lane has room for one more running claude (see schedule()). */
function laneHasRoom(card) {
  const b = board.readBoard();
  const lane = b.projects[board.laneOf(card)] || {};
  return runningIn(b, board.laneOf(card)) < (lane.parallel ? board.maxParallel() : 1);
}

/** After a Merge click, merging the base into the ticket branch conflicted: claude resolves it. */
function conflictMessage(card) {
  const subs = card.subprojects || [];
  const inSubs = subs.length
    ? 'The same may have happened in the subprojects (separate git repos here): '
      + subs.map(s => `"${s.path}" merging "${s.baseBranch}"`).join(', ') + '; check each with "git status". '
    : '';
  return ['[Task Board · Merge conflicts]',
    `Merging the latest "${card.baseBranch}" into this branch stopped with conflicts. ` + inSubs
      + 'Resolve them, keeping the intent of both sides, and commit the merge. Do not switch branches. '
      + 'Then run the project\'s tests and fix what the merge broke until they pass; commit any fixes.',
    ...ruleParts(card),
    'When everything passes, end your reply with the line "CM-STAGE: done". '
      + 'If a conflict needs my decision, end with "CM-STAGE: needs_input <short reason>"; '
      + 'if you cannot resolve it, "CM-STAGE: conflict <short reason>". ' + RUNNING_RULE
  ].join('\n\n');
}

/** Resume the ticket's session in its worktree to resolve the conflicts; then the merge goes on. */
function resolveConflicts(id, projectPath) {
  const card = board.mutateCard(id, c => {
    c.finalized = false;
    c.autoMerge = true;
    c.run ={ status: 'running', message: `Resolving conflicts with ${c.baseBranch}`, updatedAt: new Date().toISOString() };
  });
  launch(card, worktreePath(projectPath, card.worktree),
    { finishStep: true, autoMerge: true, firstMessage: conflictMessage(card), statusMessage: card.run.message });
  return card;
}

const landing = new Set();
const mergeQueued = new Set();   // tickets whose Merge goes on once claude resolved its conflicts
/** A ticket whose Merge is running or queued: it must stay waiting in Finalize until that ends. */
const landingBusy = id => landing.has(id) || mergeQueued.has(id);
const ticketTitle = card => card.title || firstLine((card.notes || '').trim()) || 'Task Board ticket';

/** A Finalize ticket waiting to be merged: run the action, then the ticket goes to Done. */
async function land(id, action) {
  const card = board.readBoard().cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  if (!(card.column === 'finalize' && card.finalized && card.worktree && card.gitBranch)) {
    return { error: 'the ticket is not ready to merge' };
  }
  if (landing.has(id)) return { error: 'already in progress' };
  landing.add(id);
  try {
    const projectPath = decodeSlug(card.project);
    const result = await action(card, projectPath);
    if (result.error) return result;
    if (result.conflicts) return { card: resolveConflicts(id, projectPath) };
    return { card: board.mutateCard(id, c => {
      c.column = 'done';
      c.finalized = false;
      Object.assign(c, result.fields);
      c.run = { status: 'done', message: result.message, updatedAt: new Date().toISOString() };
    }) };
  } finally {
    landing.delete(id);
  }
}

/** Whether branch has commits that base has not. */
async function ahead(repoPath, base, branch) {
  return Number(await git(['rev-list', '--count', `${base}..${branch}`], repoPath)) > 0;
}

/**
 * What a ticket lands: each subproject whose ticket branch has commits, then the project itself.
 * Each { sub, prefix, folder, main, dir, base, branch }: main is its checkout, dir its worktree.
 */
async function landingRepos(card, projectPath) {
  const wt = worktreePath(projectPath, card.worktree);
  const repos = [];
  for (const s of card.subprojects || []) {
    const main = path.join(projectPath, s.path);
    if (!s.gitBranch || !(await ahead(main, s.baseBranch, s.gitBranch))) continue;
    repos.push({ sub: s, prefix: `Subproject ${s.path}: `, folder: `The subproject folder ${s.path}`, main, dir: path.join(wt, s.path), base: s.baseBranch, branch: s.gitBranch });
  }
  repos.push({ sub: null, prefix: '', folder: 'Your project folder', main: projectPath, dir: wt, base: card.baseBranch, branch: card.gitBranch });
  return repos;
}

/**
 * Merge the ticket branch into its base in the project folder with a merge commit (never squashed,
 * so the history shows where it branched off), and the same in each subproject the ticket changed,
 * before the project. Only when each folder is on its base and nothing is staged there.
 * First each base is pulled from its upstream and merged into the ticket branch; conflicts there
 * go to claude in the ticket's worktree, and the merge goes on once they are resolved.
 */
function merge(id) {
  return land(id, async (card, projectPath) => {
    const base = card.baseBranch;
    let repos;
    try {
      repos = await landingRepos(card, projectPath);
      for (const r of repos) {
        const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], r.main);
        if (head !== r.base) return { error: `${r.folder} is on "${head}": switch it to "${r.base}" first` };
        try { await git(['diff', '--cached', '--quiet'], r.main); }
        catch (_) { return { error: `${r.folder} has staged changes: commit or unstage them first` }; }
        let upstream = '';
        try { upstream = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], r.main); }
        catch (_) { /* no upstream: nothing to pull */ }
        if (upstream) {
          try { await git(['pull', '--ff-only'], r.main); }
          catch (e) { return { error: `${r.prefix}Could not pull ${r.base}: ${firstLine(e.message)}` }; }
        }
      }
      const conflicted = [];
      const abortConflicted = async () => { for (const r of conflicted) await git(['merge', '--abort'], r.dir); };
      for (const r of repos) {
        try { await git(['merge', '--no-edit', r.base], r.dir); }
        catch (e) {
          if (!(await git(['diff', '--name-only', '--diff-filter=U'], r.dir))) {
            await abortConflicted();
            return { error: `${r.prefix}Could not merge ${r.base} into ${r.branch}: ${firstLine(e.message)}` };
          }
          conflicted.push(r);
        }
      }
      if (conflicted.length) {
        if (laneHasRoom(card)) return { conflicts: true };
        await abortConflicted();
        const r = conflicted[0];
        return { error: `${r.prefix}${r.base} conflicts with ${r.branch} and the lane is busy: merge again once its running ticket is done` };
      }
      for (const r of repos) {
        try {
          await git(['merge', '--no-ff', '-m', `Merge branch '${r.branch}' into ${r.base}\n\n${ticketTitle(card)}`, r.branch], r.main);
        } catch (e) {
          // A conflict leaves a merge in progress: undo it, and say how to get past it.
          try { await git(['merge', '--abort'], r.main); }
          catch (_) { return { error: `${r.prefix}Could not merge into ${r.base}: ${firstLine(e.message)}` }; }
          return { error: `${r.prefix}${r.branch} conflicts with ${r.base}: merge again` };
        }
        // Kept at once: if the project's merge fails after this, a later Merge still reports it.
        if (r.sub) board.mutateCard(id, c => {
          const s = (c.subprojects || []).find(x => x.path === r.sub.path);
          if (s) s.merged = true;
        });
      }
    } catch (e) {
      return { error: `Merging into ${base} failed: ${firstLine(e.message)}` };
    }
    const now = board.readBoard().cards.find(c => c.id === id) || card;
    const subs = (now.subprojects || []).filter(s => s.merged).map(s => s.path);
    return { message: 'Merged into ' + base + (subs.length ? '; subprojects: ' + subs.join(', ') : '') };
  });
}

/**
 * Go on from the finished stage: to the target of the condition claude picked (#n), otherwise along
 * its default arrow (a workflow saved before arrows: the next stage, or Done after the last one).
 */
function advance(id, run, branchNo) {
  const b = board.readBoard();
  const card = b.cards.find(c => c.id === id);
  if (!card) return;
  const stages = stagesOf(b, card);
  const at = stages.findIndex(s => s.id === card.column);
  // claude fixed what made the command stage fail: its commands run again.
  if (run.fixing) { run.fixing = false; runCommandStage(id, run); return; }
  if (run.remote) { advanceRemote(id, run, card, b); return; }
  // Finalize passed: a worktree ticket waits in Finalize to be merged, a ticket of a lane with remote
  // stages to run them.
  if (run.finishStep) {
    if (card.worktree) readyToLand(id, run);
    else if (remoteStagesOf(b, card).length) {
      board.mutateCard(id, c => { c.finalized = true; });
      finish(id, run, 'Ready: run the Post-Finalize workflow', 'finalize');
    } else finish(id, run, '');
    return;
  }
  if (at === -1) { toFinalize(id, run, card); return; }
  const branch = branchNo ? (stages[at].branches || [])[branchNo - 1] : null;
  const to = branch ? branch.to : stages[at].next || (at === stages.length - 1 ? 'done' : stages[at + 1].id);
  if (to === 'done') { toFinalize(id, run, card); return; }
  const next = stages.findIndex(s => s.id === to);
  const visits = (card.visits && card.visits[to]) || 0;
  if (visits >= MAX_STAGE_VISITS) {
    setRun(id, null, 'needs_input', `Loop limit: stage "${stages[next].title}" already ran ${visits} times`);
    return;
  }
  const now = board.mutateCard(id, c => {
    c.column = to;
    // A ticket started before paths were kept counts the stages up to here as its path.
    c.path = (c.path || stages.slice(0, at + 1).map(s => s.id)).concat(to);
    c.visits = Object.assign({}, c.visits, { [to]: visits + 1 });
    c.branch = branch ? { from: stages[at].title, when: branch.when } : null;
    c.run = { status: 'running', message: '', updatedAt: new Date().toISOString() };
  });
  run.fixTries = 0;
  if (stages[next].type === 'command') { runCommandStage(id, run); return; }
  toClaude(id, run, fresh => stageMessage(now, stages, next, fresh || next === 0), '');
}

/** A remote stage is done: the next one, or Done after the last. */
function advanceRemote(id, run, card, b) {
  const stages = remoteStagesOf(b, card);
  const next = card.remoteStage + 1;
  if (next >= stages.length) {
    board.mutateCard(id, c => { delete c.remoteStage; c.finalized = false; restoreTicketSession(c); });
    finish(id, run, 'Post-Finalize workflow finished');
    return;
  }
  const statusMessage = remoteStatus(stages, next);
  if (remoteSessionsOf(b, card) === 'stage' && run.entry) {
    // This stage's session ends; the next stage starts a new one in the same folder.
    run.finishing = true;
    runs.delete(id);
    run.entry.terminate('Post-Finalize stage finished — the next stage runs in a new session.');
    board.mutateCard(id, c => {
      c.remoteStage = next;
      c.sessionId = null;
      c.sessionSlug = null;
      c.run = { status: 'running', message: statusMessage, updatedAt: new Date().toISOString() };
    });
    enterRemoteStage(id, null, next);
    return;
  }
  board.mutateCard(id, c => {
    c.remoteStage = next;
    c.run = { status: 'running', message: statusMessage, updatedAt: new Date().toISOString() };
  });
  enterRemoteStage(id, run, next);
}

/** Post-Finalize stage index runs: CM runs a command stage, claude the others (in the run's session or a new one). */
function enterRemoteStage(id, run, index) {
  const b = board.readBoard();
  const card = b.cards.find(c => c.id === id);
  const stages = remoteStagesOf(b, card);
  if (!run) { run = commandRun({ remote: true }); runs.set(id, run); }
  run.fixTries = 0;
  if (stages[index].type === 'command') { runCommandStage(id, run); return; }
  toClaude(id, run, fresh => remoteStageMessage(card, stages, index, fresh), remoteStatus(stages, index));
}

const ticketCwd = card => {
  const projectPath = decodeSlug(card.project);
  return card.worktree ? worktreePath(projectPath, card.worktree) : projectPath;
};

const remoteStatus = (stages, index) => `Post-Finalize ${index + 1}/${stages.length}: ${stages[index].title}`;

/**
 * Run the lane's remote stages on a ticket waiting in Finalize, in new sessions (one for all stages,
 * or one per stage; the ticket's own session is kept), and after the last stage the ticket goes to Done.
 */
function runRemote(id, skipInput) {
  const b = board.readBoard();
  let card = b.cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  const laneRemote = (b.projects[board.laneOf(card)] && b.projects[board.laneOf(card)].remoteStages) || [];
  if (!laneRemote.length) return { error: 'this project has no Post-Finalize workflow' };
  if (!(card.column === 'finalize' && card.finalized)) return { error: 'the ticket is not waiting in Finalize' };
  if (skipInput !== undefined) {
    // The Post-Finalize stages to skip are picked again in the ticket's window when it runs them.
    if (!Array.isArray(skipInput)) return { error: 'skip must be a list' };
    const remoteIds = new Set(laneRemote.map(s => s.id));
    const skip = (card.skip || []).filter(s => !remoteIds.has(s)).concat([...new Set(skipInput.filter(s => remoteIds.has(s)))]);
    if (laneRemote.every(s => skip.includes(s.id))) {
      if (card.worktree) return { error: 'every Post-Finalize stage is skipped: merge the ticket instead' };
      return { card: board.mutateCard(id, c => {
        Object.assign(c, { skip, column: 'done', finalized: false });
        c.run = { status: 'done', message: 'Post-Finalize stages skipped', updatedAt: new Date().toISOString() };
      }) };
    }
    card = board.mutateCard(id, c => { c.skip = skip; });
  }
  const stages = remoteStagesOf(b, card);
  if (!stages.length) return { error: 'every Post-Finalize stage is skipped' };
  if (!driver) return { error: 'the Task Board runner is not running' };
  if (runs.has(id) || landing.has(id) || mergeQueued.has(id)) return { error: 'already in progress' };
  if (!laneHasRoom(card)) return { error: 'the lane is busy: run it once its running ticket is done' };
  const cwd = ticketCwd(card);
  if (!fs.existsSync(cwd)) return { error: 'Folder not found: ' + cwd };
  const statusMessage = remoteStatus(stages, 0);
  const now = board.mutateCard(id, c => {
    c.finalized = false;
    c.remoteStage = 0;
    c.ticketSession = { sessionId: c.sessionId || null, sessionSlug: c.sessionSlug || null };
    c.sessionId = null;
    c.sessionSlug = null;
    c.run = { status: 'running', message: statusMessage, updatedAt: new Date().toISOString() };
  });
  enterRemoteStage(now.id, null, 0);
  return { card: board.readBoard().cards.find(c => c.id === id) };
}

/** On the way to Done every ticket goes through Finalize. */
function toFinalize(id, run, card) {
  run.finishStep = true;
  run.statusMessage = card.worktree ? 'Commit, merge in ' + card.baseBranch + ', name the branch, run the tests' : 'Run the tests';
  setRun(id, 'finalize', 'running', run.statusMessage);
  toClaude(id, run, fresh => finalizeMessage(card, fresh), run.statusMessage);
}

function onEnded(id, reason, ended) {
  const run = runs.get(id);
  // A Post-Finalize stage's session ending after the next stage started its own is not this run.
  if (!run || run.finishing || run !== ended) return;
  runs.delete(id);
  if (run.commands) commands.kill(run.commands);
  // A remote run that ends early leaves the ticket waiting in Finalize, as it was before.
  if (run.remote) backToFinalize(id, 'Post-Finalize workflow ended: ' + reason);
  else closeCard(id, 'Session ended: ' + reason);
  schedule();
}

/** A hook call from scripts/board-hook.js. Returns { ok } or { status, error }. */
function handleHook(body) {
  const run = runs.get(body.card);
  if (!run || typeof body.token !== 'string' || body.token !== run.token) return { status: 403, error: 'Unknown run' };
  // The conversation's message box follows the session through these events (busy, open question).
  if (driver.trackHook) driver.trackHook(run.entry, body);
  if (body.event === 'PreToolUse' || body.event === 'PostToolUse' || body.event === 'PostToolUseFailure') {
    // A question waits for the user in CM's question card (or the terminal) until its tool finishes.
    if (body.toolName === 'AskUserQuestion') {
      if (body.event === 'PreToolUse') setRun(body.card, null, 'needs_input', 'Claude asks a question');
      else showRunning(body.card, run);
    }
    // A Bash command started in the background shows on the card until the stage reports its result.
    if (body.event === 'PostToolUse' && body.toolName === 'Bash' && body.background) {
      run.tasks.push({ id: body.toolUseId, label: body.taskLabel || 'Background task', startedAt: new Date().toISOString() });
      board.mutateCard(body.card, c => { if (c.run) c.run.tasks = run.tasks.slice(); });
    }
    return { ok: true };
  }
  const b = board.readBoard();
  const card = b.cards.find(c => c.id === body.card);
  if (!card) return { status: 404, error: 'Not found' };

  if (body.event === 'SessionStart') {
    // Also fires after /clear or a compaction; only the first one starts the workflow.
    // A later one forgets the subagents, so one whose SubagentStop was lost cannot keep the ticket running.
    if (run.sessionId) run.subagents.clear();
    if (run.sessionId || !SESSION_ID_RE.test(body.sessionId || '')) return { ok: true };
    run.sessionId = body.sessionId;
    const sessionSlug = sessionSlugOf(body.transcriptPath) || card.project;
    run.entry.slug = sessionSlug;
    driver.bind(run.entry, body.sessionId);
    board.mutateCard(card.id, c => {
      c.sessionId = body.sessionId;
      c.sessionSlug = sessionSlug;
      if (run.remote && !(c.postSessions || []).some(p => p.sessionId === body.sessionId)) {
        const stage = remoteStagesOf(b, c)[c.remoteStage];
        const title = remoteSessionsOf(b, c) === 'stage' && stage ? stage.title : 'Post-Finalize';
        c.postSessions = (c.postSessions || []).concat({ sessionId: body.sessionId, sessionSlug, title });
      }
      // A ticket resumed after a restart while it waited for the user keeps waiting.
      if (!run.waiting) c.run = runningRun(run);
    });
    if (run.waiting) return { ok: true };
    sendWhenIdle(run, card.id, run.firstMessage || stageMessage(card, stagesOf(b, card), 0));
  } else if (body.event === 'UserPromptSubmit') {
    // Any submit ends the Enter presses; a message other than the pending one leaves it unsent.
    run.awaitingSubmit = false;
    run.sending = false;
    if (run.pending && headOf(stripPastedTags(String(body.prompt || ''))) === headOf(run.pending)) run.pending = '';
    // A new prompt starts a turn that must report its own result; a reported running job no longer covers it.
    run.background = null;
    showRunning(card.id, run);
  } else if (body.event === 'SubagentStart') {
    if (body.agentId) run.subagents.add(body.agentId);
  } else if (body.event === 'SubagentStop') {
    run.subagents.delete(body.agentId);
  } else if (body.event === 'Notification') {
    // A login confirmation only informs; it does not wait for the user.
    if (body.notificationType === 'auth_success') return { ok: true };
    // While a subagent works the main session sits idle; that is not waiting for the user.
    // Nor while a job claude reported with CM-STAGE: running goes on.
    if (body.notificationType === 'idle_prompt' && (run.subagents.size || run.background)) return { ok: true };
    // A message that was not sent stays on the card, with Send again, until it goes out.
    if (card.run && card.run.unsent) return { ok: true };
    // claude sits idle while CM runs a command stage, or after one failed (Run again).
    if (run.commands || (card.run && card.run.commandFailed)) return { ok: true };
    setRun(card.id, null, 'needs_input', String(body.message || 'Claude is waiting for you').slice(0, 300));
  } else if (body.event === 'Stop') {
    const text = body.lastAssistantMessage || lastAssistantText(body.transcriptPath);
    const kind = parseType(text);
    if (kind) board.mutateCard(card.id, c => { c.kind = kind; });
    const result = parseMarker(text);
    // A reported stage result ends that stage's subagents and background work, so a lost SubagentStop does not outlive it.
    if (result && result.status !== 'running') {
      run.subagents.clear();
      if (driver.forgetSubagents) driver.forgetSubagents(run.entry);
      run.background = null;
      run.tasks = [];
    }
    // A message that was not sent stays on the card, with Send again, until it goes out.
    if (!result && card.run && card.run.unsent) return { ok: true };
    if (!result && run.subagents.size) showRunning(card.id, run);
    // A running job covers the turn that reported it; the turn claude starts when it ends must report the result.
    else if (!result) {
      run.background = null;
      setRun(card.id, null, 'needs_input', 'Claude stopped without reporting the stage result');
    }
    // done counts only once the stage's message was submitted, so a lost one is never skipped;
    // while it is still being sent its stage reports later.
    else if ((result.status === 'done' || result.status === 'running') && run.pending) {
      if (!run.sending) setRun(card.id, null, 'needs_input', UNSENT, { unsent: true });
    } else if (result.status === 'done') advance(card.id, run, result.branch);
    // A job outlives the reply: the stage keeps running until claude, woken when it ends, reports the result.
    else if (result.status === 'running') {
      run.background = { message: result.message.slice(0, 300) || 'Background work running' };
      showRunning(card.id, run);
    }
    // Marked as asked, so a restart keeps it waiting for the answer (see resumeAfterRestart()).
    else board.mutateCard(card.id, c => {
      c.run = { status: result.status, message: result.message.slice(0, 300), asked: true, updatedAt: new Date().toISOString() };
    });
  }
  return { ok: true };
}

/** Paste the stage message claude did not get again, and press Enter. */
function resend(id) {
  const run = runs.get(id);
  if (!run) return board.readBoard().cards.some(c => c.id === id) ? { error: 'the ticket is not running' } : { notFound: true };
  const card = board.readBoard().cards.find(c => c.id === id);
  if (!run.pending || !(card.run && card.run.unsent)) return { error: 'there is no unsent message' };
  if (run.sending) return { error: 'the message is still being sent' };
  showRunning(id, run);
  // The lost message may still sit in claude's input box: Enter first, and paste only if that sends nothing.
  const text = run.pending;
  const seq = run.sendSeq = (run.sendSeq || 0) + 1;
  run.sending = true;
  run.awaitingSubmit = true;
  try { run.entry.term.write('\r'); } catch (_) { /* the pty is gone; onEnd handles the card */ }
  setTimeout(() => {
    if (run.entry.terminated || seq !== run.sendSeq || run.pending !== text) return;
    sendWhenIdle(run, id, text);
  }, driver.submitCheckMs);
  return { card: board.readBoard().cards.find(c => c.id === id) };
}

/** Stop a running ticket: its session ends, the ticket goes back to ToDo marked closed. */
function stop(id) {
  const run = runs.get(id);
  if (run) {
    if (run.commands) commands.kill(run.commands);
    if (run.entry) run.entry.terminate('Stopped from the Task Board.');
    else onEnded(id, 'Stopped from the Task Board.', run);
  } else {
    const b = board.readBoard();
    const card = b.cards.find(c => c.id === id);
    if (!card) return { notFound: true };
    if (!board.isRunning(card)) return { error: 'the ticket is not running' };
    if (inRemote(card)) backToFinalize(id, 'Post-Finalize workflow ended: Stopped from the Task Board.');
    else closeCard(id, 'Stopped from the Task Board.');
  }
  return { card: board.readBoard().cards.find(c => c.id === id) };
}

/**
 * A ticket's session runs hidden from the active-session lists; opening it from the board makes
 * it a normal visible session.
 */
function reveal(id) {
  const run = runs.get(id);
  const card = board.readBoard().cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  if (run && run.sessionId) driver.reveal(run.entry.slug, run.sessionId);
  return { ok: true };
}

/** Hide and keep running: the opened session goes back out of the active-session lists. */
function hide(id) {
  const run = runs.get(id);
  if (!board.readBoard().cards.some(c => c.id === id)) return { notFound: true };
  if (run && run.sessionId) driver.hide(run.entry.slug, run.sessionId);
  return { ok: true };
}

/** The running ticket a session belongs to, or null. */
function cardForSession(sessionId) {
  const card = board.readBoard().cards.find(c => c.sessionId === sessionId && runs.has(c.id));
  return card || null;
}

/** The stage a running ticket is in: { index, total, title }, or null. */
function stageOf(card) {
  const b = board.readBoard();
  if (inRemote(card)) {
    const remote = remoteStagesOf(b, card);
    if (card.remoteStage < remote.length) return { remote: true, index: card.remoteStage, total: remote.length, title: remote[card.remoteStage].title };
  }
  const stages = stagesOf(b, card);
  if (card.column === 'finalize') return { finalize: true, title: 'Finalize' };
  const index = stages.findIndex(s => s.id === card.column);
  if (index === -1) return null;
  const at = pathPosition(card, stages, index);
  return { index: at.number - 1, total: at.total, last: at.last, title: stages[index].title };
}

/**
 * A ticket left inside a workflow by a previous CM process: its session is resumed in the same
 * folder and the stage it was in runs again (conflicts from a Merge click: resolving them, then the
 * merge). A ticket whose stage asked the user something keeps waiting for the answer. Without a
 * session to resume it goes back to ToDo marked closed.
 */
function resumeAfterRestart(card) {
  const projectPath = decodeSlug(card.project);
  const cwd = card.worktree ? worktreePath(projectPath, card.worktree) : projectPath;
  if (commandStageOf(board.readBoard(), card)) { resumeCommands(card, cwd); return; }
  if (inRemote(card)) { resumeRemote(card, cwd); return; }
  if (!card.sessionId || !fs.existsSync(cwd)) { closeCard(card.id, 'Stopped: CM was restarted'); return; }
  const finalizing = card.column === 'finalize';
  const stages = stagesOf(board.readBoard(), card);
  const index = stages.findIndex(s => s.id === card.column);
  if (!finalizing && index === -1) { closeCard(card.id, 'Stopped: CM was restarted'); return; }
  const waiting = !!(card.run && card.run.asked);
  const autoMerge = finalizing && !!card.autoMerge;
  const message = autoMerge ? conflictMessage(card) : finalizing ? finalizeMessage(card) : stageMessage(card, stages, index);
  if (!waiting) setRun(card.id, null, 'starting', 'Resuming after CM restart');
  launch(card, cwd, {
    finishStep: finalizing,
    autoMerge,
    waiting,
    firstMessage: '[Task Board] CM was restarted and this stage was interrupted. Do it again from where it stopped.\n\n' + message,
    statusMessage: autoMerge ? `Resolving conflicts with ${card.baseBranch}` : 'Resumed after CM restart'
  });
}

/**
 * A command stage cut off by a CM restart runs again from its first line; one that had failed keeps
 * waiting for Run again.
 */
function resumeCommands(card, cwd) {
  if (!fs.existsSync(cwd)) {
    if (inRemote(card)) backToFinalize(card.id, 'Post-Finalize workflow stopped: CM was restarted');
    else closeCard(card.id, 'Stopped: CM was restarted');
    return;
  }
  const run = commandRun({ remote: inRemote(card) });
  runs.set(card.id, run);
  if (!(card.run && card.run.commandFailed)) runCommandStage(card.id, run);
}

/** A remote run left by a previous CM process: its stage runs again, or the ticket waits in Finalize. */
function resumeRemote(card, cwd) {
  const stages = remoteStagesOf(board.readBoard(), card);
  if (!card.sessionId || !fs.existsSync(cwd) || card.remoteStage >= stages.length) {
    backToFinalize(card.id, 'Post-Finalize workflow stopped: CM was restarted');
    return;
  }
  const waiting = !!(card.run && card.run.asked);
  if (!waiting) setRun(card.id, null, 'starting', 'Resuming after CM restart');
  launch(card, cwd, {
    remote: true,
    waiting,
    firstMessage: '[Task Board] CM was restarted and this stage was interrupted. Do it again from where it stopped.\n\n'
      + remoteStageMessage(card, stages, card.remoteStage),
    statusMessage: 'Resumed after CM restart'
  });
}

/**
 * Turn the runner on. Tickets left inside a workflow by a previous CM process are resumed; then
 * waiting Ready tickets start.
 */
function init(opts) {
  driver = Object.assign({
    idleMs: 800, maxWaitMs: 15000, enterDelayMs: 1000, submitCheckMs: 3000, submitTries: 3, readyDelayMs: READY_DELAY_MS,
    cleanupDelayMs: 1500
  }, opts);
  const b = board.readBoard();
  for (const card of b.cards) {
    if (!runs.has(card.id) && board.isRunning(card)) resumeAfterRestart(card);
  }
  schedule();
}

function readyDelayMs() {
  return driver ? driver.readyDelayMs : READY_DELAY_MS;
}

function _reset() {
  clearTimeout(wakeTimer);
  wakeTimer = null;
  driver = null;
  for (const run of runs.values()) if (run.commands) commands.kill(run.commands);
  runs.clear();
}

module.exports = {
  HOOKS_FILE, HOOK_EVENTS, MAX_STAGE_VISITS, KINDS, readyDelayMs,
  init, schedule, handleHook, stop, resend, rerun, commandLog, logFileOf, reveal, hide, merge, landingBusy, runRemote, cardForSession, stageOf, removeWorktree, forceRemoveWorktree, stageMessage, remoteStageMessage, finalizeMessage, conflictMessage, fixMessage, parseMarker, parseType, lastAssistantText, sessionSlugOf, _reset,
  _isSending: id => !!(runs.get(id) && runs.get(id).sending)
};

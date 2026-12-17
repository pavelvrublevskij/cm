const crypto = require('crypto');
const { TASK_BOARD_FILE, TASK_BOARD_WORKFLOWS_FILE, APP_CONFIG_FILE } = require('./paths');
const { readJson, writeDataJson, safeSlug, isSafeKey } = require('./file-helpers');
const workflow = require('./task-board-workflow');
const commands = require('./task-board-commands');

// Columns every lane has and the user can never remove. The project's workflow stages sit between
// Ready and Done.
const FIXED_COLUMNS = ['todo', 'ready', 'finalize', 'done'];
// Columns a running ticket moves through: its stages, then Finalize (commit, merge in, test).
const inWorkflow = column => column === 'finalize' || !FIXED_COLUMNS.includes(column);
// A ticket that passed Finalize waits there, no longer running, to be merged or to run the Post-Finalize workflow.
const isRunning = card => inWorkflow(card.column) && !card.finalized;
// Columns a card can be deleted from — anywhere else it is part of a running workflow. A Finalize
// ticket waiting to be merged can be deleted too.
const DELETABLE_COLUMNS = ['todo', 'done'];
const deletable = card => DELETABLE_COLUMNS.includes(card.column) || (card.column === 'finalize' && !!card.finalized);
const hasOpenTodos = card => (card.todos || []).some(t => !t.done);
// Moves the user may make by hand; every other move belongs to the workflow runner. Done → ToDo
// reopens a ticket whose manual test failed: it runs again in the same worktree. A ticket waiting in
// Finalize can go back to ToDo or Ready to run the workflow again.
const USER_MOVES = { todo: ['ready'], ready: ['todo'], done: ['todo'], finalize: ['todo', 'ready'] };
// How many tickets a Parallel lane runs at once (CM Settings); every other lane runs one.
const DEFAULT_MAX_PARALLEL = 3;
const MAX_PARALLEL_LIMIT = 10;
const MAX_TITLE = 300;
const MAX_NOTES = 20000;
const MAX_WORKFLOW_NAME = 60;
const MAX_RULE = 2000;
const DEFAULT_RULE = 'Never push.';
const REMOTE_SESSIONS = ['shared', 'stage'];
// Columns where the user keeps own to-dos on a ticket (never sent to Claude).
const MEMO_COLUMNS = ['finalize', 'done'];
const MAX_TODOS = 50;
const MAX_TODO_TEXT = 300;

function readBoard() {
  const data = readJson(TASK_BOARD_FILE, {});
  const cards = Array.isArray(data.cards) ? data.cards : [];
  // The Move to PR column was removed: tickets left there are finished.
  cards.forEach(c => { if (c.column === 'move-to-pr') c.column = 'done'; });
  return {
    cards,
    projects: data.projects && typeof data.projects === 'object' ? data.projects : {}
  };
}

function writeBoard(board) {
  writeDataJson(TASK_BOARD_FILE, board);
}

// A project's first lane is keyed by its slug; another lane of the same project by "<slug>~<n>" (n ≥ 2).
const EXTRA_LANE = /^(.+)~([2-9]|[1-9]\d+)$/;

function validProject(project) {
  return typeof project === 'string' && project !== '' && !project.includes('~') && isSafeKey(project) && !!safeSlug(project);
}

/** The project slug a lane id belongs to. */
function projectOfLane(laneId) {
  const m = EXTRA_LANE.exec(laneId);
  return m ? m[1] : laneId;
}

function validLane(laneId) {
  return typeof laneId === 'string' && isSafeKey(laneId) && validProject(projectOfLane(laneId));
}

/** The lane a card sits in: card.lane for another lane of its project, else the project's first lane. */
const laneOf = card => card.lane || card.project;

/** Validate the editable card fields. Returns { fields } or { error }. */
function validateFields(body) {
  const title = String(body.title || '').trim();
  const notes = String(body.notes || '');
  if (!title && !notes.trim()) return { error: 'enter a title or a description' };
  if (title.length > MAX_TITLE) return { error: 'title is too long' };
  if (notes.length > MAX_NOTES) return { error: 'description is too long' };
  return { fields: { title, notes } };
}

/** The stages a ticket skips: ids of the lane's stages and Post-Finalize stages only. */
function skipOf(board, laneId, input) {
  if (input !== undefined && !Array.isArray(input)) return { error: 'skip must be a list' };
  const lane = board.projects[laneId] || {};
  const ids = new Set((lane.stages || []).concat(lane.remoteStages || []).map(s => s.id));
  return { skip: [...new Set((input || []).filter(id => ids.has(id)))] };
}

function ensureLane(board, project) {
  if (!board.projects[project]) board.projects[project] = { parallel: false };
}

function createCard(body) {
  const { fields, error } = validateFields(body);
  if (error) return { error };
  const project = body.project;
  if (!project) return { error: 'project is required' };
  if (!validProject(project)) return { error: 'invalid project' };
  const laneId = body.lane || project;
  if (!validLane(laneId) || projectOfLane(laneId) !== project) return { error: 'invalid lane' };
  const board = readBoard();
  if (laneId !== project && !board.projects[laneId]) return { error: 'unknown lane' };
  const { skip, error: skipError } = skipOf(board, laneId, body.skip);
  if (skipError) return { error: skipError };
  const now = new Date().toISOString();
  const card = { id: crypto.randomUUID(), ...fields, skip, project, column: 'todo', closed: false, sessionId: null, createdAt: now, updatedAt: now };
  if (laneId !== project) card.lane = laneId;
  board.cards.push(card);
  ensureLane(board, laneId);
  writeBoard(board);
  return { card };
}

function updateCard(id, body) {
  const { fields, error } = validateFields(body);
  if (error) return { error };
  const board = readBoard();
  const card = board.cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  if (card.column !== 'todo') return { error: 'A ticket can be edited only in ToDo' };
  const { skip, error: skipError } = skipOf(board, laneOf(card), body.skip);
  if (skipError) return { error: skipError };
  Object.assign(card, fields, { skip, updatedAt: new Date().toISOString() });
  writeBoard(board);
  return { card };
}

/** Save the user's own to-do list on a ticket in Finalize or Done. A note left from before is dropped. */
function updateMemo(id, body) {
  if (!Array.isArray(body.todos || [])) return { error: 'todos must be a list' };
  const todos = (body.todos || []).map(t => ({ text: String((t && t.text) || '').trim(), done: !!(t && t.done) })).filter(t => t.text);
  if (todos.length > MAX_TODOS) return { error: 'too many to-dos' };
  if (todos.some(t => t.text.length > MAX_TODO_TEXT)) return { error: 'to-do is too long' };
  const board = readBoard();
  const card = board.cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  if (!MEMO_COLUMNS.includes(card.column)) return { error: 'notes can be added only in Finalize or Done' };
  delete card.memo;
  Object.assign(card, { todos, updatedAt: new Date().toISOString() });
  writeBoard(board);
  return { card };
}

function laneColumns(board, laneId) {
  const stages = (board.projects[laneId] && board.projects[laneId].stages) || [];
  return ['todo', 'ready'].concat(stages.map(s => s.id), ['finalize', 'done']);
}

/**
 * Move a card by hand to `column` at position `index` among that lane's cards in the column
 * (appended when omitted). Reordering within a column is always allowed; changing column only along
 * USER_MOVES (out of Finalize only while the ticket waits there). Moving back to Ready clears the closed mark.
 */
function moveCard(id, column, index) {
  const board = readBoard();
  const card = board.cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  if (!laneColumns(board, laneOf(card)).includes(column)) return { error: 'unknown column' };
  if (column !== card.column && !(USER_MOVES[card.column] || []).includes(column)) {
    return { error: `cannot move a card from ${card.column} to ${column}` };
  }
  if (column !== card.column && card.column === 'finalize' && !card.finalized) {
    return { error: 'the ticket is still running in Finalize' };
  }
  if (column === 'ready' && !(board.projects[laneOf(card)].stages || []).length) {
    return { error: 'set up the workflow for this project first' };
  }
  if (column === 'ready' && !workflow.skipStages(board.projects[laneOf(card)].stages, card.skip).length) {
    return { error: 'the ticket skips every stage' };
  }
  board.cards = board.cards.filter(c => c !== card);
  if (column !== card.column) {
    card.column = column;
    card.updatedAt = new Date().toISOString();
    card.finalized = false;
    if (column === 'ready') {
      card.closed = false;
      card.readyAt = card.updatedAt;
    } else {
      delete card.readyAt;
    }
  }
  // A ticket running a Post-Finalize stage shows in that stage's column, not among Finalize's.
  const peers = board.cards.filter(c => laneOf(c) === laneOf(card) && c.column === column
    && !(column === 'finalize' && Number.isInteger(c.remoteStage)));
  const at = Number.isInteger(index) && index >= 0 && index < peers.length ? board.cards.indexOf(peers[index]) : -1;
  if (at === -1) board.cards.push(card);
  else board.cards.splice(at, 0, card);
  writeBoard(board);
  return { card };
}

function deleteCard(id) {
  const board = readBoard();
  const card = board.cards.find(c => c.id === id);
  if (!card) return { notFound: true };
  if (!deletable(card)) return { error: 'only cards in ToDo, Done or waiting in Finalize can be deleted' };
  if (MEMO_COLUMNS.includes(card.column) && hasOpenTodos(card)) return { error: 'finish or remove its open to-dos first' };
  board.cards = board.cards.filter(c => c !== card);
  writeBoard(board);
  return { ok: true, card };
}

function setLane(laneId, body) {
  if (!validLane(laneId)) return { error: 'invalid project' };
  const board = readBoard();
  if (laneId !== projectOfLane(laneId) && !board.projects[laneId]) return { notFound: true };
  ensureLane(board, laneId);
  if (body.parallel !== undefined) board.projects[laneId].parallel = !!body.parallel;
  writeBoard(board);
  return { lane: board.projects[laneId] };
}

/** Add a lane for the project: its first lane, or the next "<slug>~<n>" when it has one already. */
function addLane(project) {
  if (!validProject(project)) return { error: 'invalid project' };
  const board = readBoard();
  let laneId = project;
  for (let n = 2; board.projects[laneId]; n++) laneId = project + '~' + n;
  ensureLane(board, laneId);
  writeBoard(board);
  return { id: laneId, lane: board.projects[laneId] };
}

function removeLane(laneId) {
  const board = readBoard();
  if (!board.projects[laneId]) return { notFound: true };
  if (board.cards.some(c => laneOf(c) === laneId)) return { error: 'the lane still has cards' };
  if (laneId === projectOfLane(laneId) && Object.keys(board.projects).some(id => id !== laneId && projectOfLane(id) === laneId)) {
    return { error: "remove the project's other lanes first" };
  }
  delete board.projects[laneId];
  writeBoard(board);
  return { ok: true };
}

/** Per lane: whether its skills or agents changed since the workflow was saved, and stages whose skill is gone. */
function laneStatus(board) {
  const status = {};
  for (const [laneId, lane] of Object.entries(board.projects)) {
    const available = workflow.availableFor(projectOfLane(laneId));
    const snapshot = workflow.snapshotOf(available);
    status[laneId] = {
      skillsChanged: Array.isArray(lane.skillsSnapshot) && lane.skillsSnapshot.join('|') !== snapshot.join('|'),
      missing: workflow.missingRefs(lane.stages, available)
    };
  }
  return status;
}

/** The lane's general rule, sent with every message up to Finalize; "Never push." until the user writes one. */
function ruleOf(lane) {
  return lane && typeof lane.rule === 'string' ? lane.rule : DEFAULT_RULE;
}

/** How the lane's Post-Finalize stages run: 'shared' (one new session for all) or 'stage' (a new one each). */
function remoteSessionsOf(lane) {
  return lane && REMOTE_SESSIONS.includes(lane.remoteSessions) ? lane.remoteSessions : 'shared';
}

function getWorkflow(laneId) {
  if (!validLane(laneId)) return { error: 'invalid project' };
  const board = readBoard();
  const lane = board.projects[laneId];
  if (!lane) return { notFound: true };
  const project = projectOfLane(laneId);
  const available = workflow.availableFor(project);
  return {
    stages: lane.stages || [],
    remoteStages: lane.remoteStages || [],
    remoteSessions: remoteSessionsOf(lane),
    defaultShell: commands.defaultShell(),
    rule: ruleOf(lane),
    available,
    recommended: workflow.recommend(available),
    skillsChanged: laneStatus({ projects: { [laneId]: lane } })[laneId].skillsChanged,
    missing: workflow.missingRefs(lane.stages, available),
    saved: savedWorkflows(project)
  };
}

/**
 * Validate stages that come from a saved or imported workflow. A skill or agent the project does not
 * have is kept and reported in `missing`, for the editor to mark until the user picks another.
 */
function checkStages(laneId, input) {
  if (!validLane(laneId)) return { error: 'invalid project' };
  const project = projectOfLane(laneId);
  const available = workflow.availableFor(project);
  const refs = (Array.isArray(input) ? input : [])
    .filter(s => s && workflow.STAGE_TYPES.includes(s.type) && s.type !== 'prompt')
    .map(s => ({ kind: s.type, name: String(s.ref || '').trim() }))
    .filter(a => a.name);
  const { stages, error } = workflow.validateStages(input, available.concat(refs));
  if (error) return { error };
  return { stages, missing: workflow.missingRefs(stages, available) };
}

/** Named workflows saved for a project (shared by its lanes); they stay when its lanes are removed. */
function savedWorkflows(laneId) {
  const project = projectOfLane(laneId);
  const list = readJson(TASK_BOARD_WORKFLOWS_FILE, {})[project];
  return Array.isArray(list) ? list : [];
}

/** Save the stages under a name; an existing workflow with that name is replaced. */
function saveNamedWorkflow(laneId, name, input) {
  name = String(name || '').trim();
  if (!name) return { error: 'enter a name' };
  if (name.length > MAX_WORKFLOW_NAME) return { error: 'name is too long' };
  const { stages, error } = checkStages(laneId, input);
  if (error) return { error };
  const project = projectOfLane(laneId);
  const all = readJson(TASK_BOARD_WORKFLOWS_FILE, {});
  const list = savedWorkflows(project).filter(w => w.name !== name);
  list.push({ name, stages, savedAt: new Date().toISOString() });
  list.sort((a, b) => a.name.localeCompare(b.name));
  all[project] = list;
  writeDataJson(TASK_BOARD_WORKFLOWS_FILE, all);
  return { saved: list };
}

function deleteNamedWorkflow(laneId, name) {
  if (!validLane(laneId)) return { error: 'invalid project' };
  const project = projectOfLane(laneId);
  const all = readJson(TASK_BOARD_WORKFLOWS_FILE, {});
  const list = savedWorkflows(project);
  if (!list.some(w => w.name === name)) return { notFound: true };
  all[project] = list.filter(w => w.name !== name);
  if (!all[project].length) delete all[project];
  writeDataJson(TASK_BOARD_WORKFLOWS_FILE, all);
  return { saved: all[project] || [] };
}

/**
 * Replace the lane's stages, its Post-Finalize (remote) stages, its general rule and how its
 * Post-Finalize sessions run, each only when given. A stage that still holds tickets cannot be removed.
 */
function saveWorkflow(laneId, input, remoteInput, ruleInput, sessionsInput) {
  if (!validLane(laneId)) return { error: 'invalid project' };
  const board = readBoard();
  const lane = board.projects[laneId];
  if (!lane) return { notFound: true };
  const available = workflow.availableFor(projectOfLane(laneId));
  let stages = lane.stages || [];
  if (input !== undefined) {
    const checked = workflow.validateStages(input, available);
    if (checked.error) return { error: checked.error };
    stages = checked.stages;
    const kept = new Set(stages.map(s => s.id));
    const stranded = (lane.stages || []).find(s => !kept.has(s.id) && board.cards.some(c => laneOf(c) === laneId && c.column === s.id));
    if (stranded) return { error: `stage "${stranded.title}" still has tickets` };
  }
  if (ruleInput !== undefined) {
    if (typeof ruleInput !== 'string') return { error: 'invalid rule' };
    if (ruleInput.trim().length > MAX_RULE) return { error: 'the general rule is too long' };
  }
  if (sessionsInput !== undefined && !REMOTE_SESSIONS.includes(sessionsInput)) return { error: 'invalid Post-Finalize sessions' };
  let remoteStages = lane.remoteStages || [];
  if (remoteInput !== undefined) {
    const remote = workflow.validateRemoteStages(remoteInput, available);
    if (remote.error) return { error: remote.error };
    // A running ticket keeps its place by index: the list cannot change under it.
    const key = list => JSON.stringify(list.map(s => [s.id, s.title, s.type, s.ref, s.prompt, s.shell, s.onFail]));
    const running = board.cards.some(c => laneOf(c) === laneId && Number.isInteger(c.remoteStage));
    if (running && key(remote.stages) !== key(remoteStages)) return { error: 'Post-Finalize stages are running on a ticket: change them once it is done' };
    remoteStages = remote.stages;
  }
  // A ticket's skip list holds ids of both lists: they must not share one.
  const mainIds = new Set(stages.map(s => s.id));
  if (remoteStages.some(s => mainIds.has(s.id))) return { error: 'a Post-Finalize stage has the id of a workflow stage' };
  // Without Post-Finalize stages it runs, a ticket without a worktree has nothing left to wait for in Finalize.
  for (const c of board.cards) {
    if (laneOf(c) === laneId && c.column === 'finalize' && c.finalized && !c.worktree
      && !remoteStages.some(s => !(c.skip || []).includes(s.id))) {
      Object.assign(c, { column: 'done', finalized: false, updatedAt: new Date().toISOString() });
      c.run = { status: 'done', message: 'Post-Finalize stages removed', updatedAt: c.updatedAt };
    }
  }
  lane.stages = stages;
  lane.remoteStages = remoteStages;
  if (ruleInput !== undefined) lane.rule = ruleInput.trim();
  if (sessionsInput !== undefined) lane.remoteSessions = sessionsInput;
  // Only a save of the main stages answers "Skills changed"; the Post-Finalize editor leaves it standing.
  if (input !== undefined) lane.skillsSnapshot = workflow.snapshotOf(available);
  writeBoard(board);
  return { stages, remoteStages, remoteSessions: remoteSessionsOf(lane) };
}

/** Keep the current stages but stop flagging the skill change. */
function dismissSkillsChange(laneId) {
  if (!validLane(laneId)) return { error: 'invalid project' };
  const board = readBoard();
  const lane = board.projects[laneId];
  if (!lane) return { notFound: true };
  lane.skillsSnapshot = workflow.snapshotOf(workflow.availableFor(projectOfLane(laneId)));
  writeBoard(board);
  return { ok: true };
}

/** Change a card in place (for the workflow runner). Returns the updated card, or null when it is gone. */
function mutateCard(id, fn) {
  const board = readBoard();
  const card = board.cards.find(c => c.id === id);
  if (!card) return null;
  fn(card, board);
  card.updatedAt = new Date().toISOString();
  writeBoard(board);
  return card;
}

/**
 * What the board needs from the user, watched from every view: tickets in a stage waiting for them
 * (Claude asked something or hit a conflict), how many are still in Ready or a stage, how many are in a stage,
 * and how many are Done.
 */
function attention(board) {
  const inStage = c => isRunning(c) && !c.closed;
  return {
    waiting: board.cards
      .filter(c => inStage(c) && c.run && ['needs_input', 'conflict'].includes(c.run.status))
      .map(c => ({ id: c.id, project: c.project, sessionId: c.sessionId || '', sessionSlug: c.sessionSlug || '', status: c.run.status, message: c.run.message || '' })),
    active: board.cards.filter(c => c.column === 'ready' || inStage(c)).length,
    inProgress: board.cards.filter(inStage).length,
    done: board.cards.filter(c => c.column === 'done').length
  };
}

function maxParallel() {
  const n = readJson(APP_CONFIG_FILE, {}).boardMaxParallel;
  return Number.isInteger(n) && n >= 1 && n <= MAX_PARALLEL_LIMIT ? n : DEFAULT_MAX_PARALLEL;
}

function setMaxParallel(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARALLEL_LIMIT) {
    return { error: `Parallel tickets per project must be a whole number from 1 to ${MAX_PARALLEL_LIMIT}` };
  }
  const config = readJson(APP_CONFIG_FILE, {});
  config.boardMaxParallel = n;
  writeDataJson(APP_CONFIG_FILE, config);
  return { maxParallel: n };
}

/** Whether Task Board sessions keep the PC awake while they work. */
function keepAwake() {
  return readJson(APP_CONFIG_FILE, {}).boardKeepAwake === true;
}

function setKeepAwake(value) {
  if (typeof value !== 'boolean') return { error: 'Keep awake must be true or false' };
  const config = readJson(APP_CONFIG_FILE, {});
  config.boardKeepAwake = value;
  writeDataJson(APP_CONFIG_FILE, config);
  return { keepAwake: value };
}

module.exports = {
  FIXED_COLUMNS, DELETABLE_COLUMNS, MEMO_COLUMNS, USER_MOVES, DEFAULT_MAX_PARALLEL, inWorkflow, isRunning,
  readBoard, createCard, updateCard, updateMemo, moveCard, deleteCard, setLane, addLane, removeLane, laneOf, projectOfLane,
  laneStatus, getWorkflow, saveWorkflow, ruleOf, DEFAULT_RULE, remoteSessionsOf, dismissSkillsChange, checkStages, savedWorkflows, saveNamedWorkflow, deleteNamedWorkflow, mutateCard, attention, maxParallel, setMaxParallel, keepAwake, setKeepAwake
};

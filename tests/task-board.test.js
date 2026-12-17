const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const fs = require('fs');
const { app, paths } = require('./helpers/app');

const SLUG = 'C--work-task-board-proj';

beforeEach(() => {
  fs.rmSync(paths.TASK_BOARD_FILE, { force: true });
});

async function addCard(body) {
  const res = await request(app).post('/api/task-board/cards').send(body);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.card;
}

async function withWorkflow(slug) {
  const res = await request(app).put(`/api/task-board/lanes/${slug}/workflow`).send({ stages: [{ title: 'Do', type: 'prompt', prompt: 'Do it' }] });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
}

/** Moving to Ready needs a workflow, so the lane gets a one-stage one first. */
async function move(id, column, index) {
  if (column === 'ready') await withWorkflow(SLUG);
  return request(app).post(`/api/task-board/cards/${id}/move`).send({ column, index });
}

test('a ticket cannot go to Ready before its project has a workflow', async () => {
  const card = await addCard({ title: 'Task', project: SLUG });
  const res = await request(app).post(`/api/task-board/cards/${card.id}/move`).send({ column: 'ready' });
  assert.strictEqual(res.status, 400);
  assert.match(res.body.error, /workflow/);
});

test('GET /api/task-board starts empty', async () => {
  const res = await request(app).get('/api/task-board');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, { cards: [], projects: {}, status: {}, projectBranches: {}, worktreeStatus: {}, readyDelayMs: 30000 });
});

test('a new card lands in ToDo and adds its project lane', async () => {
  const card = await addCard({ title: ' Fix login ', notes: 'ABC-1 details', project: SLUG });
  assert.strictEqual(card.column, 'todo');
  assert.strictEqual(card.title, 'Fix login');
  assert.strictEqual(card.closed, false);
  assert.strictEqual(card.sessionId, null);
  const board = (await request(app).get('/api/task-board')).body;
  assert.strictEqual(board.cards.length, 1);
  assert.deepStrictEqual(board.projects[SLUG], { parallel: false });
});

test('title and description are optional, but a card cannot be empty', async () => {
  const titleOnly = await addCard({ title: 'Try an idea', project: SLUG });
  assert.strictEqual(titleOnly.notes, '');
  const notesOnly = await addCard({ notes: 'only notes', project: SLUG });
  assert.strictEqual(notesOnly.title, '');
  const res = await request(app).post('/api/task-board/cards').send({ title: ' ', notes: '  ', project: SLUG });
  assert.strictEqual(res.status, 400);
});

test('a card needs a project', async () => {
  const res = await request(app).post('/api/task-board/cards').send({ title: 'x' });
  assert.strictEqual(res.status, 400);
  assert.match(res.body.error, /project is required/);
});

test('an unsafe project slug is rejected', async () => {
  const res = await request(app).post('/api/task-board/cards').send({ title: 'x', project: '../etc' });
  assert.strictEqual(res.status, 400);
  assert.strictEqual((await request(app).put('/api/task-board/lanes/..%2Fetc').send({})).status, 400);
});

test('editing a card changes its fields but keeps its column and project', async () => {
  const card = await addCard({ title: 'Old', project: SLUG });
  const res = await request(app).put('/api/task-board/cards/' + card.id).send({ title: 'New', notes: 'n', project: null });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.card.title, 'New');
  assert.strictEqual(res.body.card.project, SLUG);
  assert.strictEqual(res.body.card.column, 'todo');
  assert.strictEqual((await request(app).put('/api/task-board/cards/nope').send({ title: 'x' })).status, 404);
});

test('by hand a card moves ToDo → Ready and back, never into the workflow or Done', async () => {
  const card = await addCard({ title: 'Task', project: SLUG });
  assert.strictEqual((await move(card.id, 'done')).status, 400);
  assert.strictEqual((await move(card.id, 'nowhere')).status, 400);
  let res = await move(card.id, 'ready');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.card.column, 'ready');
  res = await move(card.id, 'todo');
  assert.strictEqual(res.body.card.column, 'todo');
});

test('moving a closed card to Ready clears the closed mark', async () => {
  const card = await addCard({ title: 'Task', project: SLUG });
  const board = JSON.parse(fs.readFileSync(paths.TASK_BOARD_FILE, 'utf-8'));
  board.cards[0].closed = true;
  fs.writeFileSync(paths.TASK_BOARD_FILE, JSON.stringify(board));
  const res = await move(card.id, 'ready');
  assert.strictEqual(res.body.card.closed, false);
});

test('a ticket left in the removed Move to PR column reads as Done', async () => {
  const card = await addCard({ title: 'Task', project: SLUG });
  const board = JSON.parse(fs.readFileSync(paths.TASK_BOARD_FILE, 'utf-8'));
  board.cards[0].column = 'move-to-pr';
  fs.writeFileSync(paths.TASK_BOARD_FILE, JSON.stringify(board));
  const res = await request(app).get('/api/task-board');
  assert.strictEqual(res.body.cards.find(c => c.id === card.id).column, 'done');
});

test('reordering inside a column puts the card at the given index within its lane', async () => {
  const a = await addCard({ title: 'A', project: SLUG });
  const other = await addCard({ title: 'Other lane', project: 'C--work-other' });
  const b = await addCard({ title: 'B', project: SLUG });
  const c = await addCard({ title: 'C', project: SLUG });
  await move(c.id, 'todo', 0);
  let titles = (await request(app).get('/api/task-board')).body.cards.filter(x => x.project === SLUG).map(x => x.title);
  assert.deepStrictEqual(titles, ['C', 'A', 'B']);
  await move(c.id, 'todo', 5);
  titles = (await request(app).get('/api/task-board')).body.cards.filter(x => x.project === SLUG).map(x => x.title);
  assert.deepStrictEqual(titles, ['A', 'B', 'C']);
  assert.ok(a && b && other);
});

test('cards are deleted only from ToDo or Done', async () => {
  const card = await addCard({ title: 'Task', project: SLUG });
  await move(card.id, 'ready');
  let res = await request(app).delete('/api/task-board/cards/' + card.id);
  assert.strictEqual(res.status, 400);
  await move(card.id, 'todo');
  res = await request(app).delete('/api/task-board/cards/' + card.id);
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await request(app).get('/api/task-board')).body.cards.length, 0);
  assert.strictEqual((await request(app).delete('/api/task-board/cards/' + card.id)).status, 404);
});

test('lanes: add, set parallel, and remove only when empty', async () => {
  let res = await request(app).put('/api/task-board/lanes/' + SLUG).send({});
  assert.deepStrictEqual(res.body.lane, { parallel: false });
  res = await request(app).put('/api/task-board/lanes/' + SLUG).send({ parallel: true });
  assert.deepStrictEqual(res.body.lane, { parallel: true });
  const card = await addCard({ title: 'Task', project: SLUG });
  assert.strictEqual((await request(app).delete('/api/task-board/lanes/' + SLUG)).status, 400);
  await request(app).delete('/api/task-board/cards/' + card.id);
  assert.strictEqual((await request(app).delete('/api/task-board/lanes/' + SLUG)).status, 200);
  assert.deepStrictEqual((await request(app).get('/api/task-board')).body.projects, {});
});

test('the board is stored in data/, not in ~/.claude', async () => {
  await addCard({ title: 'Task', project: SLUG });
  assert.ok(fs.existsSync(paths.TASK_BOARD_FILE));
  assert.ok(paths.TASK_BOARD_FILE.startsWith(paths.DATA_DIR));
});

test('attention lists only open tickets in a stage that need input or hit a conflict', async () => {
  const lib = require('../lib/task-board');
  const put = async (title, column, status, closed = false) => {
    const card = await addCard({ title, project: SLUG });
    lib.mutateCard(card.id, c => { c.column = column; c.closed = closed; c.sessionId = 'sid-' + title; c.run = { status, message: 'why ' + title }; });
    return card;
  };
  await put('later', 'todo', 'needs_input');
  await withWorkflow(SLUG);
  const stage = (await request(app).get('/api/task-board')).body.projects[SLUG].stages[0].id;
  const asking = await put('ask', stage, 'needs_input');
  lib.mutateCard(asking.id, c => { c.sessionSlug = 'C--work-ask'; });
  const blocked = await put('block', stage, 'conflict');
  await put('busy', stage, 'running');
  await put('stopped', stage, 'needs_input', true);
  await put('queued', 'ready', 'waiting');
  const res = await request(app).get('/api/task-board/attention');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(res.body, {
    waiting: [
      { id: asking.id, project: SLUG, sessionId: 'sid-ask', sessionSlug: 'C--work-ask', status: 'needs_input', message: 'why ask' },
      { id: blocked.id, project: SLUG, sessionId: 'sid-block', sessionSlug: '', status: 'conflict', message: 'why block' }
    ],
    active: 4,
    inProgress: 3,
    done: 0
  });
});

test('a ticket is edited only in ToDo', async () => {
  const card = await addCard({ title: 'Locked', project: SLUG });
  assert.strictEqual((await move(card.id, 'ready')).status, 200);
  const res = await request(app).put('/api/task-board/cards/' + card.id).send({ title: 'Changed', notes: 'x' });
  assert.strictEqual(res.status, 400);
  assert.match(res.body.error, /only in ToDo/);
  assert.strictEqual((await request(app).get('/api/task-board')).body.cards[0].title, 'Locked');
});

test('a ticket in Finalize counts as in progress and cannot be moved by hand', async () => {
  const lib = require('../lib/task-board');
  const card = await addCard({ title: 'Wrapping up', project: SLUG });
  lib.mutateCard(card.id, c => { c.column = 'finalize'; c.run = { status: 'needs_input', message: 'tests fail' }; });
  const res = (await request(app).get('/api/task-board/attention')).body;
  assert.deepStrictEqual([res.waiting.length, res.active, res.inProgress], [1, 1, 1]);
  assert.strictEqual((await request(app).post(`/api/task-board/cards/${card.id}/move`).send({ column: 'done' })).status, 400);
  assert.strictEqual((await request(app).delete('/api/task-board/cards/' + card.id)).status, 400, 'running in Finalize');
});

test('a ticket waiting in Finalize moves back to ToDo or Ready, never while Finalize runs', async () => {
  const lib = require('../lib/task-board');
  const card = await addCard({ title: 'Again', project: SLUG });
  await withWorkflow(SLUG);
  lib.mutateCard(card.id, c => { c.column = 'finalize'; c.finalized = false; c.worktree = 'wt'; });
  assert.strictEqual((await move(card.id, 'todo')).status, 400, 'running in Finalize');
  lib.mutateCard(card.id, c => { c.finalized = true; });
  let res = await move(card.id, 'todo');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual([res.body.card.column, res.body.card.finalized], ['todo', false]);
  lib.mutateCard(card.id, c => { c.column = 'finalize'; c.finalized = true; });
  res = await request(app).post(`/api/task-board/cards/${card.id}/move`).send({ column: 'ready' });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.deepStrictEqual([res.body.card.column, res.body.card.finalized], ['ready', false]);
});

test('a Finalize ticket waiting to be merged no longer counts as in progress and can be deleted', async () => {
  const lib = require('../lib/task-board');
  const card = await addCard({ title: 'Waiting', project: SLUG });
  lib.mutateCard(card.id, c => { c.column = 'finalize'; c.finalized = true; c.run = { status: 'done', message: 'Ready' }; });
  assert.ok(!lib.isRunning(lib.readBoard().cards[0]));
  const res = (await request(app).get('/api/task-board/attention')).body;
  assert.deepStrictEqual([res.waiting.length, res.active, res.inProgress], [0, 0, 0]);
  assert.strictEqual((await request(app).post(`/api/task-board/cards/${card.id}/stop`)).status, 400);
  assert.deepStrictEqual((await request(app).delete('/api/task-board/cards/' + card.id)).body, { ok: true, warning: '' });
});

async function inColumn(column) {
  const card = await addCard({ title: 'Task', project: SLUG });
  const board = JSON.parse(fs.readFileSync(paths.TASK_BOARD_FILE, 'utf-8'));
  board.cards.find(c => c.id === card.id).column = column;
  fs.writeFileSync(paths.TASK_BOARD_FILE, JSON.stringify(board));
  return card;
}

test('to-dos can be saved on a ticket in Finalize or Done', async () => {
  for (const column of ['finalize', 'done']) {
    const card = await inColumn(column);
    const res = await request(app).put(`/api/task-board/cards/${card.id}/memo`)
      .send({ todos: [{ text: ' ask Bob ', done: true }, { text: '  ' }, { text: 'retest' }] });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body.card.todos, [{ text: 'ask Bob', done: true }, { text: 'retest', done: false }]);
  }
});

test('saving to-dos drops a note left from before', async () => {
  const card = await inColumn('done');
  const board = JSON.parse(fs.readFileSync(paths.TASK_BOARD_FILE, 'utf-8'));
  board.cards.find(c => c.id === card.id).memo = 'old note';
  fs.writeFileSync(paths.TASK_BOARD_FILE, JSON.stringify(board));
  const res = await request(app).put(`/api/task-board/cards/${card.id}/memo`).send({ memo: 'ignored', todos: [{ text: 'a' }] });
  assert.strictEqual(res.status, 200);
  assert.ok(!('memo' in res.body.card));
});

test('a ticket with an unchecked to-do cannot be deleted', async () => {
  const card = await inColumn('done');
  const url = `/api/task-board/cards/${card.id}/memo`;
  await request(app).put(url).send({ todos: [{ text: 'a', done: true }, { text: 'b' }] });
  const res = await request(app).delete('/api/task-board/cards/' + card.id);
  assert.strictEqual(res.status, 400);
  assert.match(res.body.error, /open to-dos/);
  await request(app).put(url).send({ todos: [{ text: 'a', done: true }, { text: 'b', done: true }] });
  assert.strictEqual((await request(app).delete('/api/task-board/cards/' + card.id)).status, 200);
});

test('a ticket reopened in ToDo with an open to-do can still be deleted', async () => {
  const card = await inColumn('done');
  await request(app).put(`/api/task-board/cards/${card.id}/memo`).send({ todos: [{ text: 'b' }] });
  await move(card.id, 'todo');
  assert.strictEqual((await request(app).delete('/api/task-board/cards/' + card.id)).status, 200);
});

test('to-dos cannot be added before Finalize', async () => {
  const card = await addCard({ title: 'Task', project: SLUG });
  const res = await request(app).put(`/api/task-board/cards/${card.id}/memo`).send({ todos: [{ text: 'x' }] });
  assert.strictEqual(res.status, 400);
});

test('invalid to-dos are refused', async () => {
  const card = await inColumn('done');
  const url = `/api/task-board/cards/${card.id}/memo`;
  assert.strictEqual((await request(app).put(url).send({ todos: 'nope' })).status, 400);
  assert.strictEqual((await request(app).put(url).send({ todos: [{ text: 'x'.repeat(301) }] })).status, 400);
  assert.strictEqual((await request(app).put(url).send({ todos: Array.from({ length: 51 }, () => ({ text: 'a' })) })).status, 400);
  assert.strictEqual((await request(app).put('/api/task-board/cards/missing/memo').send({})).status, 404);
});

test('to-dos stay on a ticket moved from Done back to ToDo', async () => {
  const card = await inColumn('done');
  await request(app).put(`/api/task-board/cards/${card.id}/memo`).send({ todos: [{ text: 'a' }] });
  const res = await move(card.id, 'todo');
  assert.strictEqual(res.body.card.todos.length, 1);
});

test('a ticket keeps the lane stages it skips; unknown ids are dropped', async () => {
  await request(app).put(`/api/task-board/lanes/${SLUG}`).send({});
  const stages = (await request(app).put(`/api/task-board/lanes/${SLUG}/workflow`).send({ stages: [
    { title: 'Plan', type: 'prompt', prompt: 'Plan' }, { title: 'Do', type: 'prompt', prompt: 'Do' }
  ] })).body.stages;
  const card = await addCard({ title: 'Task', project: SLUG, skip: [stages[0].id, 's-unknown00'] });
  assert.deepStrictEqual(card.skip, [stages[0].id]);
  const res = await request(app).put(`/api/task-board/cards/${card.id}`).send({ title: 'Task', skip: [stages[1].id] });
  assert.deepStrictEqual(res.body.card.skip, [stages[1].id]);
  const bad = await request(app).put(`/api/task-board/cards/${card.id}`).send({ title: 'Task', skip: 'x' });
  assert.strictEqual(bad.status, 400);
});

test('a ticket keeps the Post-Finalize stages it skips', async () => {
  await request(app).put(`/api/task-board/lanes/${SLUG}`).send({});
  const saved = (await request(app).put(`/api/task-board/lanes/${SLUG}/workflow`).send({
    stages: [{ title: 'Do', type: 'prompt', prompt: 'Do' }],
    remoteStages: [{ title: 'Push', type: 'prompt', prompt: 'Push' }]
  })).body;
  const card = await addCard({ title: 'Task', project: SLUG, skip: [saved.remoteStages[0].id] });
  assert.deepStrictEqual(card.skip, [saved.remoteStages[0].id]);
  const res = await request(app).post(`/api/task-board/cards/${card.id}/move`).send({ column: 'ready' });
  assert.strictEqual(res.status, 200, 'its main stages still run');
  const clash = await request(app).put(`/api/task-board/lanes/${SLUG}/workflow`).send({
    remoteStages: [{ id: saved.stages[0].id, title: 'Push', type: 'prompt', prompt: 'Push' }]
  });
  assert.strictEqual(clash.status, 400, 'a Post-Finalize stage cannot take a workflow stage id');
});

test('a ticket that skips every stage cannot go to Ready', async () => {
  await request(app).put(`/api/task-board/lanes/${SLUG}`).send({});
  const stages = (await request(app).put(`/api/task-board/lanes/${SLUG}/workflow`).send({ stages: [{ title: 'Do', type: 'prompt', prompt: 'Do' }] })).body.stages;
  const card = await addCard({ title: 'Task', project: SLUG, skip: [stages[0].id] });
  const res = await request(app).post(`/api/task-board/cards/${card.id}/move`).send({ column: 'ready' });
  assert.strictEqual(res.status, 400);
  assert.match(res.body.error, /skips every stage/);
});

test('a project can get another lane, numbered ~2, ~3, with its own workflow', async () => {
  let res = await request(app).post('/api/task-board/lanes').send({ project: SLUG });
  assert.strictEqual(res.body.id, SLUG);
  res = await request(app).post('/api/task-board/lanes').send({ project: SLUG });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.id, SLUG + '~2');
  assert.strictEqual((await request(app).post('/api/task-board/lanes').send({ project: SLUG })).body.id, SLUG + '~3');
  assert.strictEqual((await request(app).post('/api/task-board/lanes').send({ project: '..' })).status, 400);

  await request(app).put(`/api/task-board/lanes/${SLUG}/workflow`).send({ stages: [{ title: 'Plan', type: 'prompt', prompt: 'Plan' }] });
  await request(app).put(`/api/task-board/lanes/${SLUG}~2/workflow`).send({ stages: [{ title: 'Fix', type: 'prompt', prompt: 'Fix' }, { title: 'Test', type: 'prompt', prompt: 'Test' }] });
  const board = (await request(app).get('/api/task-board')).body;
  assert.deepStrictEqual(board.projects[SLUG].stages.map(s => s.title), ['Plan']);
  assert.deepStrictEqual(board.projects[SLUG + '~2'].stages.map(s => s.title), ['Fix', 'Test']);
  assert.ok(SLUG + '~2' in board.status);
  assert.strictEqual(board.projectBranches[SLUG + '~2'], board.projectBranches[SLUG]);
});

test('a ticket added to another lane of a project keeps its project and sits in that lane', async () => {
  await request(app).post('/api/task-board/lanes').send({ project: SLUG });
  const lane = (await request(app).post('/api/task-board/lanes').send({ project: SLUG })).body.id;
  const stages = (await request(app).put(`/api/task-board/lanes/${lane}/workflow`).send({ stages: [{ title: 'Fix', type: 'prompt', prompt: 'Fix' }] })).body.stages;
  const card = await addCard({ title: 'In lane 2', project: SLUG, lane, skip: [stages[0].id, 'nope'] });
  assert.strictEqual(card.project, SLUG);
  assert.strictEqual(card.lane, lane);
  assert.deepStrictEqual(card.skip, [stages[0].id]);
  const first = await addCard({ title: 'In lane 1', project: SLUG });
  assert.strictEqual(first.lane, undefined);

  // The first lane has no workflow, the second one has: Ready follows the ticket's lane
  const two = await addCard({ title: 'Runs', project: SLUG, lane });
  assert.strictEqual((await request(app).post(`/api/task-board/cards/${first.id}/move`).send({ column: 'ready' })).status, 400);
  assert.strictEqual((await request(app).post(`/api/task-board/cards/${two.id}/move`).send({ column: 'ready' })).status, 200);

  assert.strictEqual((await request(app).post('/api/task-board/cards').send({ title: 'x', project: SLUG, lane: 'C--other~2' })).status, 400);
  assert.strictEqual((await request(app).post('/api/task-board/cards').send({ title: 'x', project: SLUG, lane: SLUG + '~9' })).status, 400);
});

test('each lane of a project is removed on its own, only when its tickets are gone', async () => {
  await request(app).post('/api/task-board/lanes').send({ project: SLUG });
  const lane = (await request(app).post('/api/task-board/lanes').send({ project: SLUG })).body.id;
  const card = await addCard({ title: 'In lane 2', project: SLUG, lane });
  const first = await request(app).delete('/api/task-board/lanes/' + SLUG);
  assert.strictEqual(first.status, 400, 'the first lane goes after the others');
  assert.match(first.body.error, /other lanes first/);
  assert.strictEqual((await request(app).delete('/api/task-board/lanes/' + encodeURIComponent(lane))).status, 400);
  await request(app).delete('/api/task-board/cards/' + card.id);
  assert.strictEqual((await request(app).delete('/api/task-board/lanes/' + encodeURIComponent(lane))).status, 200);
  assert.strictEqual((await request(app).delete('/api/task-board/lanes/' + SLUG)).status, 200);
  assert.deepStrictEqual((await request(app).get('/api/task-board')).body.projects, {});
});

test('parallel is set per lane; another lane must exist before it is set', async () => {
  assert.strictEqual((await request(app).put(`/api/task-board/lanes/${SLUG}~2`).send({ parallel: true })).status, 404);
  await request(app).post('/api/task-board/lanes').send({ project: SLUG });
  await request(app).post('/api/task-board/lanes').send({ project: SLUG });
  assert.strictEqual((await request(app).put(`/api/task-board/lanes/${SLUG}~2`).send({ parallel: true })).status, 200);
  const projects = (await request(app).get('/api/task-board')).body.projects;
  assert.strictEqual(projects[SLUG].parallel, false);
  assert.strictEqual(projects[SLUG + '~2'].parallel, true);
});

test('a project slug cannot look like another lane, and nested lane ids are refused', async () => {
  assert.strictEqual((await request(app).post('/api/task-board/lanes').send({ project: SLUG + '~2' })).status, 400);
  assert.strictEqual((await request(app).post('/api/task-board/cards').send({ title: 'x', project: SLUG + '~2' })).status, 400);
  assert.strictEqual((await request(app).post(`/api/task-board/lanes/${SLUG}~2~3/workflows`).send({ name: 'w', stages: [] })).status, 400);
  assert.strictEqual((await request(app).put(`/api/task-board/lanes/${SLUG}~x`).send({})).status, 400);
});

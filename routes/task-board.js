const router = require('express').Router();
const { wrapRoute } = require('../lib/file-helpers');
const board = require('../lib/task-board');
const runner = require('../lib/task-board-runner');
const terminalServer = require('../lib/terminal-server');
const fs = require('fs');
const path = require('path');
const { headInfo, cachedWorktreeStatus, clearWorktreeStatusCache } = require('../lib/git');
const { decodeSlug } = require('../lib/slug');

function send(res, result) {
  if (result.notFound) return res.status(404).json({ error: 'Not found' });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
}

/** Each lane's current git branch ('' without git or on a detached HEAD): where worktree tickets merge back. */
async function projectBranches(data) {
  const lanes = Object.keys(data.projects || {});
  const slugs = [...new Set(lanes.map(board.projectOfLane))];
  const branches = await Promise.all(slugs.map(async slug => {
    const projectPath = decodeSlug(slug);
    if (!projectPath) return '';
    const { branch, detached } = await headInfo(projectPath);
    return detached ? '' : (branch || '');
  }));
  const bySlug = Object.fromEntries(slugs.map((slug, i) => [slug, branches[i]]));
  return Object.fromEntries(lanes.map(id => [id, bySlug[board.projectOfLane(id)]]));
}

/**
 * Each worktree ticket's uncommitted files and commits not yet in its base branch, by card id:
 * { missing: true } when the worktree folder is gone.
 */
async function worktreeStatuses(data) {
  const cards = (data.cards || []).filter(c => c.worktree);
  const entries = await Promise.all(cards.map(async card => {
    const projectPath = decodeSlug(card.project);
    if (!projectPath) return [card.id, { missing: true }];
    const dir = path.join(projectPath, '.claude', 'worktrees', card.worktree);
    if (!fs.existsSync(dir)) return [card.id, { missing: true }];
    try {
      return [card.id, await cachedWorktreeStatus(dir, card.baseBranch)];
    } catch (_) {
      return [card.id, null];
    }
  }));
  return Object.fromEntries(entries.filter(([, s]) => s));
}

/** GET /api/task-board — all cards, project lanes, per-lane workflow status, current git branch and worktree changes */
router.get('/', wrapRoute(async (req, res) => {
  const data = board.readBoard();
  const [branches, worktrees] = await Promise.all([projectBranches(data), worktreeStatuses(data)]);
  const cards = data.cards.map(c => (fs.existsSync(runner.logFileOf(c.id)) ? { ...c, hasLog: true } : c));
  res.json({ ...data, cards, status: board.laneStatus(data), projectBranches: branches, worktreeStatus: worktrees, readyDelayMs: runner.readyDelayMs() });
}));

/** GET /api/task-board/attention — { waiting: tickets that need the user, active: tickets in Ready or a stage, inProgress: tickets in a stage, done } */
router.get('/attention', wrapRoute((req, res) => {
  res.json(board.attention(board.readBoard()));
}));

/** POST /api/task-board/cards — new card in ToDo */
router.post('/cards', wrapRoute((req, res) => {
  send(res, board.createCard(req.body || {}));
}));

/** PUT /api/task-board/cards/:id — edit title and description */
router.put('/cards/:id', wrapRoute((req, res) => {
  send(res, board.updateCard(req.params.id, req.body || {}));
}));

/** PUT /api/task-board/cards/:id/memo — { todos: [{ text, done }] }: the user's own to-dos in Finalize or Done */
router.put('/cards/:id/memo', wrapRoute((req, res) => {
  send(res, board.updateMemo(req.params.id, req.body || {}));
}));

/** POST /api/task-board/cards/:id/move — { column, index } */
router.post('/cards/:id/move', wrapRoute((req, res) => {
  const { column, index } = req.body || {};
  if (runner.landingBusy(req.params.id)) return send(res, { error: 'the ticket is being merged' });
  const result = board.moveCard(req.params.id, String(column || ''), index);
  send(res, result);
  if (!result.error && !result.notFound) runner.schedule();
}));

/** POST /api/task-board/cards/:id/stop — end a running ticket's session; it goes back to ToDo, closed */
router.post('/cards/:id/stop', wrapRoute((req, res) => {
  send(res, runner.stop(req.params.id));
}));

/** POST /api/task-board/cards/:id/resend — paste the stage message claude did not get again */
router.post('/cards/:id/resend', wrapRoute((req, res) => {
  send(res, runner.resend(req.params.id));
}));

/** POST /api/task-board/cards/:id/rerun — run a failed command stage again from its first line */
router.post('/cards/:id/rerun', wrapRoute((req, res) => {
  send(res, runner.rerun(req.params.id));
}));

/** GET /api/task-board/cards/:id/log — { text }: the full output of the ticket's command stages */
router.get('/cards/:id/log', wrapRoute((req, res) => {
  send(res, runner.commandLog(req.params.id));
}));

/** POST /api/task-board/cards/:id/reveal — the ticket's session is being opened: list it like any running session */
router.post('/cards/:id/reveal', wrapRoute((req, res) => {
  send(res, runner.reveal(req.params.id));
}));

/** POST /api/task-board/cards/:id/hide — hide the opened session again; the ticket keeps running */
router.post('/cards/:id/hide', wrapRoute((req, res) => {
  send(res, runner.hide(req.params.id));
}));

/** GET /api/task-board/session/:sessionId — the running ticket this session belongs to and its stage, if any */
router.get('/session/:sessionId', wrapRoute((req, res) => {
  const card = runner.cardForSession(req.params.sessionId);
  res.json({ card, stage: card ? runner.stageOf(card) : null });
}));

/** POST /api/task-board/hook — events from scripts/board-hook.js, authenticated by the run's token */
router.post('/hook', wrapRoute((req, res) => {
  const result = runner.handleHook(req.body || {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
}));

/** POST /api/task-board/cards/:id/merge — merge a Finalize ticket's branch into its base (no squash); it goes to Done */
router.post('/cards/:id/merge', wrapRoute(async (req, res) => {
  const result = await runner.merge(req.params.id);
  clearWorktreeStatusCache();
  send(res, result);
}));

/** POST /api/task-board/cards/:id/remote — { skip? } run the lane's Post-Finalize stages (less the ones skipped) on a ticket waiting in Finalize; then it goes to Done */
router.post('/cards/:id/remote', wrapRoute((req, res) => {
  send(res, runner.runRemote(req.params.id, (req.body || {}).skip));
}));

/**
 * DELETE /api/task-board/cards/:id — only from ToDo, Done or waiting in Finalize; the card's session
 * stays in history. Deleting a ticket also removes its worktree (and its branch if merged):
 * { ok, warning, project, worktree } when the worktree had to stay, so it can be force-removed.
 */
router.delete('/cards/:id', wrapRoute(async (req, res) => {
  const result = board.deleteCard(req.params.id);
  if (result.error || result.notFound) return send(res, result);
  const { card } = result;
  fs.rmSync(runner.logFileOf(card.id), { force: true });
  const warning = card.worktree ? await runner.removeWorktree(card) : '';
  res.json(warning ? { ok: true, warning, project: card.project, worktree: card.worktree } : { ok: true, warning });
}));

/** POST /api/task-board/worktrees/force-remove — { project, worktree }: remove a kept worktree, discarding its changes; its branch goes only if merged */
router.post('/worktrees/force-remove', wrapRoute(async (req, res) => {
  send(res, await runner.forceRemoveWorktree(req.body || {}));
}));

/** POST /api/task-board/lanes — { project }: add a lane for the project (another one when it has one) → { id, lane } */
router.post('/lanes', wrapRoute((req, res) => {
  send(res, board.addLane((req.body || {}).project));
}));

/** PUT /api/task-board/lanes/:slug — add a project lane or change its settings ({ parallel }) */
router.put('/lanes/:slug', wrapRoute((req, res) => {
  const result = board.setLane(req.params.slug, req.body || {});
  send(res, result);
  if (!result.error && !result.notFound) runner.schedule();
}));

/**
 * GET /api/task-board/settings — { maxParallel, keepAwake }: tickets a Parallel lane runs at once,
 * and whether board sessions keep the PC awake while they work
 */
router.get('/settings', wrapRoute((req, res) => {
  res.json({ maxParallel: board.maxParallel(), keepAwake: board.keepAwake() });
}));

/** PUT /api/task-board/settings — { maxParallel } and/or { keepAwake } */
router.put('/settings', wrapRoute((req, res) => {
  const body = req.body || {};
  if ('keepAwake' in body && typeof body.keepAwake !== 'boolean') return send(res, { error: 'Keep awake must be true or false' });
  const result = {};
  if ('maxParallel' in body || !('keepAwake' in body)) Object.assign(result, board.setMaxParallel(body.maxParallel));
  if (!result.error && 'keepAwake' in body) Object.assign(result, board.setKeepAwake(body.keepAwake));
  send(res, result);
  if (result.error) return;
  runner.schedule();
  terminalServer.refreshKeepAwake();
}));

/** DELETE /api/task-board/lanes/:slug — only an empty lane */
router.delete('/lanes/:slug', wrapRoute((req, res) => {
  send(res, board.removeLane(req.params.slug));
}));

/** GET /api/task-board/lanes/:slug/workflow — stages, available skills/agents, recommended flow */
router.get('/lanes/:slug/workflow', wrapRoute((req, res) => {
  send(res, board.getWorkflow(req.params.slug));
}));

/** PUT /api/task-board/lanes/:slug/workflow — { stages?, remoteStages?, rule?, remoteSessions? } (each kept when left out) */
router.put('/lanes/:slug/workflow', wrapRoute((req, res) => {
  const body = req.body || {};
  send(res, board.saveWorkflow(req.params.slug, body.stages, body.remoteStages, body.rule, body.remoteSessions));
}));

/** POST /api/task-board/lanes/:slug/workflow/dismiss — keep the stages after a skill change */
router.post('/lanes/:slug/workflow/dismiss', wrapRoute((req, res) => {
  send(res, board.dismissSkillsChange(req.params.slug));
}));

/** POST /api/task-board/lanes/:slug/workflow/check — { stages } from a saved or imported workflow → { stages, missing } */
router.post('/lanes/:slug/workflow/check', wrapRoute((req, res) => {
  send(res, board.checkStages(req.params.slug, (req.body || {}).stages));
}));

/** POST /api/task-board/lanes/:slug/workflows — { name, stages }: save a named workflow (replaces one of that name) */
router.post('/lanes/:slug/workflows', wrapRoute((req, res) => {
  const body = req.body || {};
  send(res, board.saveNamedWorkflow(req.params.slug, body.name, body.stages));
}));

/** DELETE /api/task-board/lanes/:slug/workflows/:name — remove a named workflow */
router.delete('/lanes/:slug/workflows/:name', wrapRoute((req, res) => {
  send(res, board.deleteNamedWorkflow(req.params.slug, req.params.name));
}));

module.exports = router;

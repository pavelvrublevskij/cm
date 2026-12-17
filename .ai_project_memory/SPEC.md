# CM (Claude Manager) — Project Spec

The source of truth for what CM is, how it runs, and the rules every change must keep.
Read it before planning a change. Update it in the same change when behavior described here changes.

## 1. Purpose

A local web UI for managing Claude Code configuration (`~/.claude/`, `~/.claude.json`, project `.claude/`),
browsing sessions, tracking token usage, and working in projects (files, git, terminal).
It runs entirely on the user's machine. No cloud, no accounts.

## 2. Runtime & launch

### 2.1 Launch paths

CM can be started, stopped or restarted in all of these ways. **Any change to startup behavior
(port, env vars, args, process identity) must be checked against every one of them.**

| # | Path | Where | Notes |
|---|------|-------|-------|
| L1 | `run.sh` / `run.bat` — Start (1) | repo root, menu in `scripts/run-menu.ps1` (Windows) | Prompts for the port when interactive, saves it, stops a previous CM on that port, installs deps, verifies node-pty, starts the server hidden in the background, opens the browser |
| L2 | `run.sh` / `run.bat` — Stop (2) | repo root | Stops only CM on the saved port |
| L3 | `run.sh 1` / `run.bat 1` | repo root | Non-interactive Start: no prompt, uses the saved port |
| L4 | `npm start` / `npm run dev` | `package.json` | Plain `node server.js`; never opens the browser |
| L5 | OS autostart at login | `lib/autostart.js`, toggled in the UI (`/api/autostart`) | Windows: Startup-folder shortcut → hidden PowerShell → `node <abs>/server.js --autostart-open`. macOS: LaunchAgent plist. Linux: XDG `.desktop`. Opens the browser once |
| L6 | In-app self-restart | `server.js`: `/api/update/zip`, `/api/terminal/repair` | Spawns a detached `node <abs>/server.js` with the current env + `RESTART_DELAY_MS`, then exits |

### 2.2 Port

- Resolved by `lib/port.js` `getPort()`: `PORT` env var → `port` in `data/app-config.json` → `3000`.
- The run scripts read and save it through `scripts/port.js` (`node scripts/port.js` prints, `node scripts/port.js 3001` saves).
- The last port chosen in Start is reused by Stop, by autostart (L5) and by any start without `PORT`.
- Host is always `127.0.0.1` (`HOST` env may override; never bind to the network by default).
- `/api` and the SPA fallback are rate-limited per client IP: 10000 requests/min, `CM_RATE_LIMIT` env overrides; `/api/task-board/hook`, `/api/terminal/hook` and `/api/terminal/question` are exempt.

### 2.3 Process identity

- CM is always launched with the **absolute** path to this repo's `server.js` (L1, L5, L6).
- The run scripts identify a CM process by its command line containing that path (slash- and case-insensitive on Windows).
- Start/Stop must **never** kill a process that isn't CM, even if it holds the CM port. Start refuses with
  "Port N is used by another application"; Stop reports it and leaves it alone.

### 2.4 Startup tasks

On listen: optionally open the browser (`CM_AUTOSTART_OPEN=1` or `--autostart-open`), and refresh pricing if older than 24h.
Uncaught exceptions and rejections are logged, never fatal.

## 3. Architecture

- **Server:** Node.js ≥ 18 + Express. `server.js` mounts route modules and holds the version, update, repair and pricing endpoints.
  - `lib/` — shared helpers (paths, file I/O, slug decoding, frontmatter, git, pty bridge, usage index, port, …)
  - `routes/` — one Express Router per API group; handlers are thin and wrapped in `wrapRoute()`
- **Client:** vanilla JS SPA in `public/`, no build step, no framework, no ES modules. Scripts load via `<script>` tags:
  `utils.js` first, `modal.js` second, feature modules, `app.js` last.
- **Terminal:** `lib/terminal-server.js` bridges WebSocket ↔ node-pty (Claude sessions and project shells).
- **Dependencies:** `express`, `gray-matter`, `node-pty`, `ws`, `adm-zip`; dev: `supertest`.

## 4. Data & files

### 4.1 Read/written in the user's Claude config (always `backup()` first, to `~/.claude/backups/`)

| Area | File(s) |
|------|---------|
| Settings | `~/.claude/settings.json` |
| Global CLAUDE.md | `~/.claude/CLAUDE.md` |
| User-scope MCP | `~/.claude.json` → `mcpServers` |
| Local-scope MCP | `~/.claude.json` → `projects["<path>"].mcpServers` |
| Project-scope MCP | `<project>/.mcp.json` |
| Keybindings | `~/.claude/keybindings.json` |
| Skills | `~/.claude/skills/*/SKILL.md`, `<project>/.claude/skills/*/SKILL.md` |
| Agents | `~/.claude/agents/*.md`, `<project>/.claude/agents/*.md` |
| Output styles | `~/.claude/output-styles/*.md`, `<project>/.claude/output-styles/*.md` |
| Project memory | `~/.claude/projects/<slug>/memory/*.md` + `MEMORY.md` index |
| Project settings | `<project>/.claude/settings.json`, `settings.local.json` |
| Project files | `<project>/**` (Files tab; written directly, last write wins) |

Read-only: sessions (`~/.claude/projects/<slug>/*.jsonl`), plugins (`~/.claude/plugins/`), plans,
`~/.claude/.credentials.json` (cloud MCP display only, never written).

### 4.2 App data — `data/` (gitignored; override with `CLAUDE_MANAGER_DATA_DIR`)

Written only through `writeDataJson()` / `safeDataWrite()`, which refuse any path outside `data/` or inside `~/.claude/`.

| File | Contents |
|------|----------|
| `app-config.json` | App settings: `port`, `autostartPrompted`, `boardMaxParallel` (Task Board tickets per Parallel lane, 1–10, default 3), `boardKeepAwake` (Task Board sessions keep the PC awake while they work, default false), … |
| `usage-index.json` | Token usage index |
| `pricing-history.json` | Model pricing history and fetch URL |
| `usage-marks.json`, `usage-mark-dismissed.json` | Usage chart marks |
| `usage-insights-history.json` | Saved AI efficiency reports |
| `artifact-index.json` | Session artifact index |
| `archived-sessions.json`, `session-colors.json` | Session archive and colors |
| `skill-usage.json` | Skill usage counts |
| `task-board.json` | Task board: cards (title, notes = description, project, lane (only in another lane of its project), column, closed, sessionId, todos = [{ text, done }] (Finalize/Done only; an old `memo` note is dropped on save), run = { status, message }, worktree, gitBranch, baseBranch, finalized, remoteStage (index while the Post-Finalize stages run), prUrl (older tickets), subprojects = [{ path, baseBranch, gitBranch, prUrl, merged }], postSessions = [{ sessionId, sessionSlug, title }] (its Post-Finalize sessions), ticketSession = { sessionId, sessionSlug } (the ticket's own session while Post-Finalize runs)) and lanes keyed by project slug, or `<slug>~<n>` (n ≥ 2) for another lane of the same project (`parallel`, `stages` = [{ id, title, type skill|agent|prompt|workflow, ref, prompt, next = stage id or done (default arrow), branches = [{ when, to }], pos = { x, y } }], first stage = the one Ready leads to, stored in default-arrow order, `remoteStages` = [{ id, title, type, ref, prompt }] (the Post-Finalize workflow: optional, linear, run after Finalize), `remoteSessions` (`shared` or `stage`: one new session for all Post-Finalize stages or one per stage), `skillsSnapshot`) |
| `board-hooks.json` | Claude Code hooks (SessionStart, UserPromptSubmit, Stop, Notification, SubagentStart, SubagentStop, PreToolUse, PostToolUse, PostToolUseFailure → `scripts/board-hook.js`; PreToolUse matcher AskUserQuestion → `scripts/question-hook.js`), passed only to Task Board sessions with `--settings`; rewritten on each ticket start |
| `session-hooks.json` | Claude Code hooks (Notification, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop, SubagentStart, SubagentStop, SessionStart → `scripts/session-hook.js`; PreToolUse matcher AskUserQuestion → `scripts/question-hook.js`), passed with `--settings` and env `CM_SESSION_URL/TOKEN` to claude sessions started in the browser terminal; written on listen |

**Settings shared by several launch paths or by server and scripts belong in `app-config.json`**, never in script-local files.

## 5. Features (UI views)

Hash routing (`#view/slug/sessionId[/readonly]`) — the URL survives refresh.

| View | What it does |
|------|--------------|
| Dashboard | Recent sessions, usage summary, quick links |
| Projects | Project list → project tabs: sessions, memory, CLAUDE.md, MCP, settings, agents, skills, output styles, git, artifacts. A removed Claude worktree (`<project>/.claude/worktrees/<name>` gone, project still listed) is hidden from the project list and its sessions are always listed and searched with its project (`removedWorktreeSlugs`). New session (bar +, sidebar row, project page; browser or OS terminal) for a Claude worktree starts in its project (`Sessions._newSessionSlug`, slug before `--claude-worktrees-`); resume/open keep the worktree, or start in its project once the worktree is removed (`sessionDir`) |
| Sessions | History, rename, color (cards, active bar, session header line), archive, search, conversation with tool-use views, subagents, activity, Files/Scratchpad tabs, in-page terminal, new/resume session, active sessions bar (the open session's pill and sidebar row get a full accent ring), branch-mismatch warning |
| Usage | Token/cost stats, charts, period/project breakdowns, marks, hints, AI efficiency insights |
| Task Board | Tickets across projects (Finalize/Done tickets keep the user's own to-do list, never sent to Claude: the card's checklist button shows the open count as a filled badge, or done/total; "→ Ticket" turns a to-do into a new ToDo ticket in the same project; on other columns the button shows only when the ticket has to-dos, and its list opens read-only): one swimlane per project, and more via Add project lane (`POST /api/task-board/lanes` { project }: "Project #2", "#3"…, each with its own workflow, Post-Finalize, rule and Parallel; they share the project folder, branch and saved workflows; the branch switch is blocked while a ticket of any of them runs; without git a lane's room counts every lane's running tickets of the project, since they all run in its folder; the first lane is removed only after the others) (project required; optional title + description/ticket number, not both empty; editable only in ToDo (read-only elsewhere); the title and description become the first prompt of the ticket's session); fixed columns ToDo, Ready, Finalize, Done with the project's workflow stages between Ready and Finalize and its Post-Finalize stages between Finalize and Done (a ticket running one shows in its column, not in Finalize; no drops there; Compact folds them into one Post-Finalize column; pushing, merge requests and notifications belong in the lane's Post-Finalize workflow); by hand only ToDo ↔ Ready, Done → ToDo (reopen after a failed manual test: edit the description, Ready reruns it in the same worktree) and a ticket waiting in Finalize → ToDo/Ready (rerun the workflow; refused while Finalize, a Post-Finalize stage or its Merge runs; to ToDo opens the follow-up editor like Done → ToDo); delete only from ToDo/Done or a Finalize ticket waiting to be merged, and not while a Finalize/Done ticket has an unchecked to-do, via the card's hover trash icon or the edit modal (sessions stay); per-lane Parallel checkbox; per-lane Post-Finalize button (with its stage count) after Workflow, then New Session menu (browser or OS terminal, a plain session in the lane's project, no ticket); lane filter chips (Radar adds an All chip: shows every lane when any is hidden, else hides them all); View menu (`claude-manager-task-board-view` in localStorage, Compact by default): Board, Compact (stages folded into In progress; one-line cards with stage dots), Pipeline (each lane a subway line, columns as stations, condition branches and non-default next as arcs, running station glows, waiting one blinks, Post-Finalize stages as stations between Finalize and Done, stations share the board width (at least 150px each, redrawn on resize), tickets listed under stations with their heading and description snippet (each up to 2 lines), each station but the Post-Finalize ones a drop target; lane head shows the project branch button like Board/Compact) and Radar (one disc for the shown lanes, rings ToDo → Ready → stage positions 1…N (N: most stages of a shown lane; titled by the stage when all lanes having it agree, else "Stage k") → Finalize → Post-Finalize positions 1…M (titled the same way, else "Post-Finalize k") from the outside in, Done count in the centre, tickets as dots, beacon on a waiting ticket, sweep while one runs; the legend lists each station's tickets, tagged with project (several lanes) and stage (when it differs from the row), ToDo/Ready/Done rows take drops; Workflow and + Ticket only when one lane is shown); Pipeline tickets and Radar legend tickets have the cards' hover preview (at the hovered element), click, drag, to-do and delete icons, same move/delete rules. Hover preview (after 1 s: heading, branch, and with a session its latest conversation and message box): its pin keeps it open, and several can be pinned at once — hovering another ticket sets the pinned one aside and opens a new preview, a ticket gets one preview at a time, unpinning one lets it close as usual, a click brings it to the front; pinned previews stay across views, opening a ticket closes its own. The active sessions bar's pills have the same preview (the session's ticket when it runs one — from the board, else looked up with `GET /api/task-board/session/:id` — else the session title and branch; a pinned one closes when its session leaves the bar), above the bar or below it when the bar is at the top; the pills have no browser tooltip. Workflow editor per lane (notes to keep every stage up to Finalize local: no push, pull request or calls to other systems; those go in the Post-Finalize workflow): ordered stages (skill, agent, prompt or workflow) from the project's skills/agents, global ones and user-scope or this-project plugin skills; a workflow stage asks claude to run its prompt with Claude Code's Workflow tool and wait for it (prompt prefilled with a default multi-agent review); Recommend = free name/description matching (Plan, Implement, Test, Review); lane flags "Skills changed" (compare with recommended or keep current) and "Missing skill"; a skill stage (or Post-Finalize stage) whose skill has `disable-model-invocation: true` (`modelInvocable: false` in the available list) warns that Claude cannot run it and the stage would stall; a stage holding tickets cannot be removed. Runner (`lib/task-board-runner.js`, started on listen): Ready needs a workflow; a ticket waits 30 s in Ready (countdown; move it back to cancel), then starts in board order while its lane has room — one running ticket, or up to `boardMaxParallel` (CM Settings, default 3) in a Parallel lane, so two Parallel projects can run 6; in a git project (Parallel or not) each ticket runs in its own worktree that CM creates with git from the branch the project is on (`<project>/.claude/worktrees/cm-<card id 8>` on branch `worktree-cm-…`, base kept as `baseBranch`, the branch as `gitBranch`, shown on the card as `branch ← base` (compact: on hover), in its editor and in the session banner; a restarted ticket continues in it, on its current branch; under it, in every column, the worktree's changes: `● N uncommitted · M unmerged into <base>`, `✓ all merged into <base>` or `worktree removed`, files and commits in the tooltip, a click opens the worktree's git window — `GET /api/task-board` carries them as `worktreeStatus` { card id → { branch, base, files, unmerged, unmergedCount } | { missing } }, not in compact mode). Every ticket reaches Done through Finalize (after its last stage or a condition jump to Done): claude finds and runs the project's tests and fixes failures; a worktree ticket first commits only its own changes, merges the latest base branch in, resolving conflicts (or reports needs_input/conflict), and renames its branch after the project's naming rules (`git branch -m`); then CM reads the branch from the worktree — if the base has something newer claude merges it in again — and the ticket waits in Finalize (`finalized`, no longer running: frees its lane slot, not counted as in progress, badge "merge", "Post-Finalize" or "merge or Post-Finalize"); a ticket without a worktree waits there only when it runs at least one of its lane's Post-Finalize stages, else goes to Done (also when a lane save leaves it none to run). A ticket's "Skip stages" (`card.skip`, editable in ToDo) lists workflow stages and, in a "Skip Post-Finalize stages" group, Post-Finalize stages it leaves out; `remoteStage` and "Post-Finalize n/N" count only the stages it runs; while the ticket waits in Finalize its window keeps the Post-Finalize checkboxes editable and Run Post-Finalize sends them (`POST /cards/:id/remote` { skip }): all skipped → a ticket without a worktree goes to Done, a worktree ticket is told to merge; a lane save is refused when a Post-Finalize stage id equals a workflow stage id. Post-Finalize workflow (stored as `remoteStages`; its own editor window from the lane head's Post-Finalize button, a plain list of stages with name, type, skill/agent and a full-width prompt, plus a Sessions choice `remoteSessions`: one new session for all stages (`shared`, default) or a new session for each stage (`stage`); saved with `PUT …/workflow` { remoteStages, remoteSessions } — each of `stages`, `remoteStages` and `remoteSessions` is kept when left out, and only a save of `stages` updates `skillsSnapshot`): "Run Post-Finalize workflow" in the ticket's editor (`POST /cards/:id/remote`, needs lane room) starts a new claude session (never the ticket's own, so the general rule up to Finalize does not reach it; in its worktree or the project folder) and sends each Post-Finalize stage (`[Task Board · Post-Finalize stage n/N: …]`; may push; a new session's first message also carries the ticket and its branch/base) with the CM-STAGE protocol, card stays in Finalize with `remoteStage`; while it runs `sessionId` is the Post-Finalize session and the ticket's own waits in `ticketSession`, put back when the run ends; with `stage` each stage's session ends and the next stage starts a new one; each Post-Finalize session is kept in `postSessions` and linked from the ticket's editor; after the last one → Done; Stop or claude exiting puts it back waiting in Finalize; a CM restart resumes the running Post-Finalize session. From its editor the user picks Merge into `<base>` (`POST /cards/:id/merge`: `git merge --no-ff` in the project folder, message `Merge branch '<branch>' into <base>` + ticket title; refused while the folder is off the base branch or has staged changes; a failed merge is aborted) — it moves it to Done (Create PR was removed: Post-Finalize stages push and open merge requests); the worktree stays until the ticket is deleted (from ToDo, Finalize or Done), which removes it (unlocking claude-made ones; the delete confirmation warns that a worktree with uncommitted changes is kept: the DELETE answer then carries `warning`, `project`, `worktree` and a "Worktree kept" dialog offers Force remove — `POST /worktrees/force-remove` `{ project, worktree }`, `git worktree remove --force`, discarding its changes, refused for a worktree a ticket on the board still uses, and for one CM did not report as kept since it started); the removed worktree's branch (and each subproject's) is then deleted with `git branch -d`, so only a merged one goes — an unmerged one stays; subprojects (separate git repos nested in the project, `nestedRepos()` in `lib/git.js`, up to 3 levels; not submodules, not on a detached HEAD or without commits) each get their own worktree at the same path inside the ticket's worktree, on a ticket branch from the branch each is on (`subprojects` on the card, shown in its editor); Finalize asks claude to commit, merge the base and rename the branch in each one it changed, and only those are checked for a newer base; Merge checks, pulls and merges each changed subproject the same way, before the project (each one merged is kept as `merged`, so a failed project merge leaves them reported); delete removes the subprojects' worktrees first; CM itself never pushes, without git they share the project folder; the session is tracked under the slug its transcript lives in (`sessionSlug`); it gets a background claude pty (`--settings data/board-hooks.json`, env `CM_BOARD_URL/CARD/TOKEN`), which on SessionStart gets title + description + stage 1 pasted and Enter pressed 1 s later, again until UserPromptSubmit confirms (its `prompt`, first 300 chars, starts like the pasted message once Claude Code's `<pasted_content …>` wrapper is removed; 3 tries, then needs input with `run.unsent`: badge "not sent" and a box with Send again on the card — `POST /cards/:id/resend` presses Enter, and pastes the message again only if that sends nothing; a Stop without a marker or a notification keeps it). A stage's (or Finalize's) `done` counts only once its message was submitted, else the card shows it as not sent; the stage is never skipped. Stage messages are numbered along the path taken (`card.path`: stages run so far, plus those left on the default route), the last one as `stage n/n: <title> → Finalize`. The board polls at the conversation refresh rate (skipped while dragging or a lane menu is open) and shows it in the footer. and each stage reply ends with `CM-STAGE: done | needs_input <why> | conflict <why>` read on Stop (done → next stage; after the last → Done, claude ends, card title becomes the session title); Notification → needs input, UserPromptSubmit → running; while a subagent is working (SubagentStart without SubagentStop) a Stop without a marker and an idle notification keep the ticket running, and a reported stage result or a later SessionStart (/clear, compaction) forgets them. A job that outlives claude's reply is reported with `CM-STAGE: running <what> <estimate>` (every stage, fix, Finalize, conflict and Post-Finalize message asks for it): the ticket stays running with that message (`run.background`) and idle notifications keep it so; the turn claude starts when the job ends must report done/needs_input/conflict (a Stop without a marker → needs input), and a new prompt (UserPromptSubmit) ends the cover as well. A later SessionStart or Send again keeps the running message and tasks. A Bash command run in the background (PostToolUse with `run_in_background`, forwarded by the hook as `background` + `taskLabel`) is listed in `run.tasks` { id, label, startedAt } and shown on the card with a spinner and the time elapsed (compact: one spinner, tasks in its tooltip) until the stage reports done/needs_input/conflict. A ticket's session runs hidden (not in the active sessions bar, badges or active lists) until it is opened from the ticket; clicking a running ticket reveals it and opens its session (live terminal), after which it behaves like any running session. Tickets waiting for the user (needs input or conflict) are watched from every view at the refresh rate: a count badge on the Task Board nav item, a warning toast when a ticket starts waiting while the board is not open, and the status badge on its session in the active sessions bar and sidebar; a toast says when the last running ticket finished and all tickets are done. Session-detail of a running ticket shows a banner with the ticket, stage (n/total along the path, "→ Finalize" on the last) and status. Close session (header, menu, bar or sidebar) on a running ticket asks Hide and keep running (hidden again, back to the board) / Close / Cancel; Close, Stop, or claude exiting → ToDo, closed. On CM start, tickets left in a stage are closed |
| Health | Checks for broken settings, failing MCP servers, weak skills, oversized CLAUDE.md, stale memories |
| Settings | Tree editor + raw JSON for `settings.json` |
| Global CLAUDE.md | Markdown editor with preview |
| MCP Servers | User scope + cloud integrations (read-only) |
| Keybindings, Skills, Agents, Output Styles, Plugins | Global CRUD (plugins read-only) |
| Skills/Agents transfer | Global and project Skills/Agents lists (`transferKind` in `crud-frontmatter.js`): Export all / Import buttons and a per-card ⋮ menu (Export, Copy to… Global or another project, Delete). Zip: agents as `<name>.md`, skills as whole `<name>/` folders. Import/copy answer 409 with the clashing names, `?overwrite=1` replaces (agents via `backup()`, skills backed up as whole folders); import stages every file first so a failed write changes nothing. Names must be valid on every OS (`lib/config-transfer.js`) |
| Artifacts | Artifacts across sessions |
| CM Settings (`manager-settings`) | Pricing URL/history/manual pricing, editor autosave, autostart toggle |
| Changelog | Renders `CHANGELOG.md` |

Also: worktree changes (`public/js/worktree-changes.js`, `worktreeStatus()` in `lib/git.js`): a session whose folder is a linked git worktree (not a submodule) shows a `Worktree: <name> on <branch>` line in the session header with its uncommitted files and the commits not yet in the branch the main checkout is on now (`GET /api/projects/:slug/git/worktree` → `{ worktree: false }` or `{ worktree: true, name, branch, base, files, unmerged, unmergedCount }`); the active sessions bar and sidebar show a dot on worktree sessions with such changes. Statuses are cached 10 s (shared by board, header and bar), cleared after any `POST …/git/*` or Merge.

Also: tab badge (`public/js/tab-badge.js`): while Task Board tickets need input or browser-terminal sessions wait for the user, the tab title shows `(N) CM` and the favicon a red dot, updated at the refresh rate. A browser-terminal session waits after a Notification (not `auth_success`, not `idle_prompt` while a subagent runs) until UserPromptSubmit or Stop, or until no started tool is left unfinished (PreToolUse → PostToolUse/PostToolUseFailure); hidden board sessions are not counted. Sessions started outside CM's terminal are not tracked.

Also: session detail layout: left tabs Files / Activity / Scratchpad / Artifacts (a saved `conversation` tab opens Files); right pane (`#session-right-pane`, width from the splitter, saved in localStorage) with Terminal (default on every session open) and Chat (beta; internal tab id `conversation`, default for read-only views) tabs (`Sessions.switchRightTab`; the inactive tab is only made invisible so xterm keeps its size). A read-only view hides the Terminal tab. Collapsing the left panel with the splitter gives the right pane the full width and does not pause message polling.

Also: conversation message box (`public/js/session-input.js`) under the Chat tab (hidden in a read-only view), a textarea with no Send button: Enter sends, Shift+Enter adds a line. `GET /api/projects/:slug/sessions/:id/input-state` → `none` (no CM pty that reports its state runs it: outside terminal, shell, a pty started before `initHooks`; a Task Board session, hidden or revealed, reports through the runner, which forwards its hook events — PreToolUse/PostToolUse included — to `trackHookEvent()`, and is not counted in the terminal attention count), `question` (an AskUserQuestion is open — PreToolUse with `toolName` until its PostToolUse — or a permission prompt waits), `busy` (UserPromptSubmit or a send until Stop or an `idle_prompt` notification; `idle_prompt` also drops tools and questions an interrupt left open) or `ready`, polled at the refresh rate (a poll started before a send is ignored); `none` and `question` disable the box with a note, `busy` keeps it enabled with a note (claude takes the message mid-turn). `POST …/input` `{ text }` pastes it (bracketed paste) into the pty and presses Enter 150 ms later — when ready again every 1.5 s (3 presses at most) until UserPromptSubmit, when busy once — never once a question is open; 404 without such a pty, 409 while a question is open, 400 when empty. A new session has no id until its first JSONL line: the box is `ready` and sends through the terminal panel's WebSocket (`{ t: 'send', text }`, same rules; a refusal comes back as `{ t: 'send-error', error }` and shows as a toast), then shows busy until the session is found. The message is not drawn locally; it appears when it reaches the JSONL — a message claude took mid-turn is logged as an `attachment` entry (`attachment.type: 'queued_command'`, `commandMode: 'prompt'`), which the conversation shows as a user message. The Task Board's ticket hover preview has the same box (sticky above the messages, same endpoints and rules): it sends to the ticket's session without revealing it, and the preview stays open while the box has focus.

Also: keep PC awake (`lib/keep-awake.js`): while a CM pty's claude works (busy: UserPromptSubmit or a send until Stop or `idle_prompt`, or a subagent still runs — forgotten on SessionStart and, for a Task Board session, on a stage result; never while a question or permission prompt is open) and wants it — its own switch (`GET`/`PUT /api/projects/:slug/sessions/:id/keep-awake` `{ on }`, in memory on the pty, reset when it ends; 404 without a CM claude pty; the session header's ⋮ menu shows "Keep PC awake while working", ticked when on, only for such a session) or, for a Task Board session, `boardKeepAwake` (CM Settings → Task Board; `GET`/`PUT /api/task-board/settings` `{ keepAwake }`) — CM runs one helper that blocks idle sleep/hibernate: Windows a hidden PowerShell calling `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`, macOS `caffeinate -i`, Linux `systemd-inhibit --what=sleep:idle`; it waits on CM's pid and ends with it, and is stopped when no such session works (re-checked on every hook event, send, pty end and switch change). A helper that fails to start or ends on its own is not retried until restart; other platforms have none. It does not stop a manual shutdown, lid close or a forced sleep.

Also: AskUserQuestion cards (`public/js/session-questions.js`) in the conversation and the Task Board preview, for every session, live and past. The JSONL parser keeps `id` on `tool_use` and `toolUseId` on `tool_result`, plus `answers` (`{ "<question text>": "<answer>" }`, `{}` when declined) from `toolUseResult` when it has `questions`. A card shows the header chip, question, options (label + description) and a "Multiple choice" marker; once its tool_result is loaded it is read-only with the chosen options ticked and any own text as "Other:" (multi-select answers are labels joined with `", "`), or "Not answered". Answering (sessions CM runs in its pty, browser terminal or Task Board): the PreToolUse question hook (`scripts/question-hook.js`, token from `CM_SESSION_*` or `CM_BOARD_*`) posts `{ token, toolUseId, questions }` to `POST /api/terminal/question` and waits; CM holds it — claude shows no menu meanwhile — until it is answered in CM (reply `{ answers }`, the hook prints `permissionDecision: "allow"` with `updatedInput` = tool input + `answers`), released (reply `{}`, the hook prints nothing and claude shows its own menu), or the hook goes away; the hook gives up after 600 s (hook timeout 610 s), then the menu shows. `input-state` also returns `questions` (held ones: `[{ toolUseId, questions }]`), polled at the refresh rate (in the preview too); a held question is a form — radios, checkboxes for multi-select, an Other text field, Submit and "Answer in terminal" — except in a read-only view; one not yet in the JSONL shows as a live card on top until the logged one appears. `POST …/question/answer` `{ toolUseId, answers }` (one non-empty string per question text, else 400; 404 when not held) and `POST …/question/release` `{ toolUseId }`. Otherwise (outside terminal, released, timed out) an open card says it waits for an answer in the terminal. A Task Board ticket whose session asks (PreToolUse AskUserQuestion) shows needs input "Claude asks a question" until the tool's PostToolUse, then running.

Also: sidebar compact mode (switch in the sidebar footer, `public/js/compact-mode.js`, localStorage; shows only General and Projects), onboarding tour (`public/js/tour.js`, re-triggered by a minor version bump), update check and in-app update, 12 themes chosen from the footer dropdown (`Theme` in `public/js/utils.js`).

## 6. API

All JSON, all under `/api`. Groups map 1:1 to `routes/*.js`:
`dashboard`, `settings`, `projects` (projects, sessions, terminal, memory, git, scratchpad, project-files), `claude-md`, `mcp`,
`keybindings`, `skills`, `agents`, `output-styles`, `plugins`, `project-settings`, `usage`, `health`, `artifacts`, `plans`,
`file-history`, `autostart`, `task-board`, plus `version`, `changelog`, `update/zip`, `terminal/repair`, `terminal/hook`, `terminal/question`, `terminal/attention`, `pricing*` in `server.js`.
`skills` and `agents` also get `GET /export/{global|project/:slug}[?names=…]`, `POST /import/{scope}` (zip body) and `POST /copy/{scope}/:name` `{ target: 'global' | slug }` from `lib/config-transfer.js`.
Terminal and shells use WebSocket upgrades on the same server.

## 7. Invariants (never break)

- Server binds to `127.0.0.1` by default.
- `~/.claude/` is written only through feature endpoints with `backup()` first; app data never goes into `~/.claude/`.
- Path traversal is blocked: `safeSlug()`, `safeMemoryFile()`, `safeJoin()` for any name from a request, validated filenames, hex-only commit shas.
- Request values used as object keys go through `isSafeKey()` (no `__proto__`); OS terminals get the project folder as cwd/env, never inside a command line (`lib/terminal-launch.js`).
- Text pasted into a pty goes through `bracketedPaste()` (`lib/terminal-paste.js`), which removes ESC so the text cannot end the paste early.
- Credentials are read, never written.
- `/api/task-board/hook` acts only for a running ticket and only with that run's random token.
- `/api/terminal/hook` acts only for a running browser-terminal session and only with that session's random token.
- `/api/terminal/question` holds a question only for a running CM pty and only with its session's or Task Board run's random token.
- Git runs non-interactive with a timeout; only safe operations are buttons (`pull --ff-only`, `fetch --prune`, no force push).
- Run scripts never stop a process that isn't this CM (§2.3).
- Everything works on Windows, macOS and Linux (`process.platform` branches, `path.join`, per-OS process spawning).

## 8. Conventions

- Client modules: singleton object literals on `window`; no classes, no ES modules, no frameworks, no build step, no TypeScript.
- Modals via `openModal({ title, body, buttons })`; form helpers `formGroup`, `formRow`, `selectHtml`.
- Client API calls via `api(url, opts)`; errors via `toast(message, 'error')`, never silent.
- Per-row actions use the `.action-menu` kebab dropdown; all dropdowns use the drawn `.dd-arrow`.
- Never put `active` on a `.view` div in HTML (initial-view flash).
- Branches: `release/x.y.z`, `fix/…`, `feature/…` (never bare version names).
- CHANGELOG: one-line bullets per version.

## 9. Testing & release

- `npm test` runs the full suite (`node --test`, `tests/*.test.js`, isolated HOME and data dir via `tests/helpers/app.js`).
  Every feature or fix gets tests; always run the full suite.
- CI (`.github/workflows/test.yml`): Ubuntu + macOS × Node 22/24.
- CodeQL (`.github/workflows/codeql.yml`, config `.github/codeql/codeql-config.yml`) on every PR and push to `main`; GitHub's CodeQL default setup must stay off. Locally `npm run codeql` (CLI from `.codeql/codeql`, `CODEQL_PATH` or `PATH`) must report 0 findings; `.githooks/pre-push` runs it once `git config core.hooksPath .githooks` is set.
- Release: bump `package.json` version, add a CHANGELOG section, branch `release/x.y.z`, PR to `main`, tag `vx.y.z`.

## 10. Change checklist

Before implementing, answer for the change:

1. **Launch paths (§2.1)** — which of L1–L6 are affected? Covered on Windows, macOS and Linux?
2. **Data (§4)** — new persistent setting? Goes into `data/app-config.json` (or a dedicated `data/*.json`), not a script-local file.
3. **Invariants (§7)** — any of them touched?
4. **UI** — does the tour need a step? Is the README/CHANGELOG affected?
5. **Tests** — new tests added, full `npm test` green.
6. **This spec** — updated if any of the above changed.

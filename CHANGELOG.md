## v2.2.0

### Features

- **More lanes per project** — Add project lane can add a project again as "Project #2", with its own workflow.
- **Skip Post-Finalize stages** — pick the Post-Finalize stages a ticket skips, also in the Finalize window; skipping all of them sends it from Finalize straight to Done (or merge only).
- **Several pinned previews** — more than one ticket preview can be pinned at once; active sessions bar pills show the hover preview too.

### Fixes

- **Browser terminal on macOS/Linux** — project paths are decoded correctly, so sessions open in the right folder (PR #33).
- **CodeQL fix** — task board lane ids are checked against prototype pollution.
- **Dependency updates** — security fixes for proxy-addr, body-parser, form-data, js-yaml, ws and qs.

## v2.1.0

### Features

- **Command stages** — a workflow stage can run shell commands itself (bash, sh, PowerShell or cmd); on failure it stops or lets Claude fix it, and the output is kept in a log.
- **Remote stages in new sessions** — remote stages run in new sessions, one for all stages or one per stage.
- **General rule per project** — each lane has its own general rule sent with every stage, instead of the fixed "never push".
- **Restart from Finalize** — a ticket waiting in Finalize can be dragged back to ToDo (opens it to update) or Ready to run the workflow again.
- **Keep PC awake** — a session's ⋮ menu and a CM Settings switch for Task Board sessions keep the PC from sleeping or hibernating while Claude works.
- **Ticket to-dos on every stage** — to-dos show on all stages, read-only outside Finalize and Done.
- **Pipeline view** — stations share the board width; tickets show their heading and description.

### Fixes

- **Chat message box on top** — in Session Details the Chat box sits above the newest messages, as in the ticket preview; the scroll-up button shows a dot when new messages arrive while you're scrolled down.
- **Resume sessions of removed worktrees** — resuming a session whose worktree was deleted (browser or OS terminal) starts Claude in its project instead of failing.
- **Dialog buttons click once** — a dialog button shows a spinner and locks the dialog while its action runs.
- **Faster usage date filter** — the project usage date filter uses an in-memory index.
- **Pasted text tags** — pasted_content tags no longer show in session titles, and a stage message sent with them counts as submitted.
- **Session pill tooltip** — quotes in a session name no longer break its tooltip.
- **Command log path check** — a command stage log name uses only the ticket id (CodeQL path-injection fix).

## v2.0.0

### Features

- **Task Board** — tickets for all projects on one board, one lane per project; drag from ToDo to Ready, delete from ToDo/Done only, with a trash icon on the card.
- **Project workflows** — stages between Ready and Done built from the project's skills and agents; Recommend picks them for you, and you're told when skills change.
- **Workflow diagram** — draw the workflow: drag stages around and drag arrows between them; extra arrows are conditions ("if it's a bug, go to Bugfix"); loops stop after 3 runs of a stage.
- **Finalize** — before Done every ticket runs the project's tests; a worktree ticket first commits, merges in the latest of your branch and names its branch after the project's rules, then waits for you to Merge (merge commit, no squash) or run the remote stages.
- **Tickets run by themselves** — moving a ticket to Ready starts a background Claude session that works through the stages; click it to open the live terminal, it waits for you when it needs input. A sidebar count and toasts tell you when tickets need your input and when all are done.
- **Parallel lanes** — a project with Parallel checked runs up to 3 tickets at once (CM Settings); in a git project every ticket gets its own worktree and branch from your current branch. Move it back to ToDo to fix it on the same branch; deleting it removes the worktree; the branch is kept.
- **Remote stages** — optional stages after Finalize (push, merge requests, docs, notifications) that you start on a waiting ticket; then it goes to Done. Replaces Create PR.
- **Follow up a ticket** — dragging a ticket from Done back to ToDo opens it with its notes, asking what should change or be followed up.
- **Worktree changes in view** — worktree tickets, sessions and their active-bar pills show uncommitted files and commits not yet merged into the base branch; click to open the worktree's git panel.
- **New session from the board** — each lane has a New Session menu next to Workflow to start a plain chat session in that project.
- **Project branch on the board** — each lane shows the project's current git branch, where worktree tickets merge at Finalize.
- **Favorite projects** — star a project to pin it on top of the sidebar and All Projects; the rest fold into "Other projects".
- **Saved workflows** — save a project's workflow under a name and load it again, even after the lane was removed; Export/Import a workflow as a JSON file to reuse it in another project. The Saved menu marks the saved workflow in use.
- **Fullscreen workflow editor** — a button in the workflow dialog's title bar maximizes it to the full window.
- **Ticket to-dos** — on Finalize and Done tickets keep your own to-do list (never sent to Claude); the card shows open to-dos as a badge, a ticket with open to-dos cannot be deleted, and "→ Ticket" turns a to-do into a new ticket.
- **Ticket type icon** — when a ticket starts, Claude recognises it as a bug, feature, question or other, and the card shows a matching icon before its title.
- **Compact sidebar** — a Compact switch at the bottom of the sidebar shows only General and Projects.
- **Ticket conversation on hover** — hold the pointer on a ticket for a second to see its latest conversation lines.
- **Question cards** — Claude's multiple-choice questions show as cards in the conversation and ticket preview; answer them there for sessions running in CM, or hand them to the terminal.
- **Export, import and copy skills and agents** — global and project skills and agents export to a zip and import from one; the card menu copies one to Global or another project.
- **Easier to spot the open session** — its pill in the active sessions bar and its sidebar row get a full accent border.
- **Close icon on every dialog** — a × in the dialog's title bar closes it, like Cancel.
- **Chat next to the terminal** — the session's conversation moved to the right pane as a Chat (beta) tab next to Terminal; Terminal opens by default.

### Fixes

- **Security hardening** — API rate limiting, stricter name and path checks, and safer terminal launch; CodeQL now runs in CI and with `npm run codeql`.
- **Projects sidebar refreshes itself** — new and changed projects show up within 15 seconds, no page reload needed.
- **Sessions of removed worktrees stay with their project** — after a ticket's worktree is deleted, its sessions show in the project's Sessions list, and the worktree no longer shows as a project.
- **New session starts in the project, not a worktree** — New session from a worktree's group (bar, sidebar or project page) starts in the project it was made from.
- **Worktree usage counts for its project** — Token Usage counts Claude worktree sessions under the project they were made from, also after the worktree is removed.
- **Terminal Skills filter** — Up/Down move through the matches and Enter types the highlighted one.
- **Notifications stay longer** — toasts stay visible for at least 15 seconds.
- **Dialogs stay open on outside clicks** — clicking or releasing the mouse outside a dialog no longer closes it.
- **Worktree sessions list main-checkout changes** — files a worktree session edited in its main checkout (e.g. git-ignored sources) show in "Changed in this session" with their session diff, also after the worktree is removed.

## v1.9.1

### Features

- **Choose the port** — `run.sh` / `run.bat` Start asks for the port (default 3000) and remembers it for Stop and autostart; Stop only stops CM, never another app on that port.

## v1.9.0

### Features

- **Usage marks** — mark a change on the usage chart and compare usage before vs after it; suggested marks for setup changes.
- **Efficiency insights** — AI review of the filtered usage with saved reports; free quick checks under the summary.
- **Health Check** — flags broken settings, failing MCP servers, weak skills, oversized CLAUDE.md and stale memories.
- **Global agents** — new Agents page for `~/.claude/agents/`.
- **Skill and agent dropdowns** — model, effort and other fixed values are picked, not typed.
- **Git panel** — menu bar with branch picker, AI commit messages, resizable columns.
- **Arrow-key run menu** — `run.sh` / `run.bat` menu with ↑/↓ and Enter; version in the header.

### Bug fixes

- **Agent file names are validated** — they can no longer point outside `.claude/agents`.

### Removed

- **CM.app** — use `./run.sh` on macOS instead.

## v1.8.1

### Features

- **Files edited by script** — shell-edited files with no recorded "before" snapshot are marked "edited by script"; click to see the exact commands that touched them.
- **Close session button** — one-click "Close session" next to Back (and in the ⋮ menu) ends a running session.

## v1.8.0

### Features

- **Shell-edited files in the Files tab** — files changed by Bash/PowerShell commands (sed -i, redirects, cp/mv, etc.) now appear with diffs.
- **Session search filters** — narrow session search with `n:` (name), `f:` (edited file), `t:` (tool) and `b:` (branch); combine them with free text, quote values with spaces. Hints appear in the search dropdown.
- **Changes grouped by prompt** — "By prompt" in the Files tab groups changed files under the prompt that changed them; "From prompt" shows only changes from a chosen prompt on.
- **Changes only view** — one scrollable diff of every file the session changed, with the project tree hidden.

### Bug fixes

- **Long memory lists pushed the editor off screen** — the Memory tab's file list now scrolls on its own, separate from the editor.

### Performance

- **Much faster dashboard** — session files are scanned once and cached until they change (15s+ → under 0.1s on repeat loads).
- **Faster session lists, project list and Git panel** — cached session metadata, pricing and path lookups; Git panel runs its git commands in parallel.

## v1.7.1

### Bug fixes

- **Missing source for files moved during a session** — files created then deleted/moved later in the same session were mislabeled "new" instead of "deleted", and a moved directory could show a duplicate row in the changed-files tree.

## v1.7.0

### Features

- **Jump from diff to source** — hover a line in a file's diff view for a "→ source" button that opens the file in Source mode at that line.
- **Clearer read-only diffs** — diff views now note they're read-only, and the Files-tab footer's Save/autosave controls are hidden while viewing a diff.
- **Open a session in a new browser tab** — "Open in new tab ↗" in a session's ⋮ menu (list and detail view) pops it out read-only, so it doesn't compete with the current tab for the terminal.

## v1.6.1

### Features

- **Autostart at login** — asks once on first launch whether to start Claude Manager automatically at login (Windows/macOS/Linux); toggle it anytime in Manager Settings.
- **Read-only-by-default setting** — a Manager Settings toggle to open sessions read-only by default (off by default).

## v1.6.0

### Features

- **Skills palette in the session terminal** — a Skills button lists the project's `.claude/skills/` and `.claude/commands/` entries, with a filter box and the five most-used pinned on top; clicking one types `/name ` into the running claude.
- **Git worktrees and linked repos grouped under one project** — worktrees, symlink aliases, and workspaces linking sibling repos now show as a single nested group, with a "Subprojects" filter that folds the group's sessions into the list and search.
- **Drag-to-resize sidebar** — the collapse toggle doubles as a drag handle, and the width persists; a plain click still collapses.

### Bug fixes

- **The Git tab looked stuck while loading** — the initial status fetch now shows a loading spinner instead of a blank panel.

## v1.5.2

### Features

- **Open a session read-only** — "Open (read-only)" in a session's ⋮ menu opens Files/Conversation/Activity/Scratchpad without starting a terminal; the same session can be opened read-only from several tabs at once, each tracked and closable separately.
- **Active Sessions now shows read-only viewers too** — Dashboard, project lists, and the Active Sessions bar/sidebar mark a read-only session with its own blue dot; a session that's both genuinely active and read-only-viewed shows as two separate, independently-clickable cards instead of one merged, misleading indicator.

## v1.5.1

### Bug fixes

- **Untracked directories collapsed to a single entry in the Git tab** — every file in a new folder is now listed individually, and the changes list defaults to Tree view.
- **A broken node-pty install left the terminal panel silently unusable** — startup now verifies and repairs the pty binding, and a spawn failure shows a "Fix & Restart App" banner.
- **Files changed via a Bash command could be wrongly attributed to a session** — the mtime-based git-status fallback is removed; the Files tab now relies solely on recorded tool calls.
- **The Git tab's Push button stayed disabled on a branch with no upstream yet** — Push now also enables when a remote exists, and uses `git push -u` on the first push.
- **A changed Markdown or HTML file opened on its diff instead of its preview** — preview now wins for previewable files regardless of how the file was opened.
- **Markdown preview showed the file's YAML frontmatter as text** — frontmatter is now stripped before rendering.
- **Links to a heading inside a markdown preview did nothing** — headings now get a GitHub-style slug id, and same-page anchor clicks scroll instead of being routed away.
- **Background subagent token usage was invisible in usage stats** — a subagent's resolved model and token count are now picked up and folded into per-model usage totals instead of being dropped.

## v1.5.0

### Features

- **Project file structure and source editor in the session's Files tab** — File Changes is now Files and holds the whole project, changed files pinned at the top, split into a tree on the left and a source pane on the right.
- **Reading and editing any project file** — click any file for Source / Preview / Diff, with a CodeMirror editor and syntax highlighting across most common languages.
- **Scratchpad tab rebuilt on the same layout** — the flat list and modal preview are gone; it now uses the same split file-list/pane layout as Files, read-only.
- **Session detail defaults to a 25 / 50 / 25 split** — file structure, source pane, and terminal, with the terminal's default width now 25%.
- **Save state always visible** — an unsaved file is marked with ● everywhere it appears; save with the button or Ctrl/Cmd+S, edits survive switching files.
- **Autosave, configurable in CM Settings** — a new Editor section toggles autosave and its idle delay (off by default).
- **Line endings are preserved on save** — a CRLF file is written back with CRLF instead of being rewritten line by line.
- **Syntax colours in diffs** — diff lines are tokenized and colored like the source they came from.
- **Diff shows only the diff** — Markdown/HTML preview is now a first-class pane mode, so the diff view no longer doubles as a preview.
- **Diff window still available** — moved to "Open diff in window" in the pane's ⋮ menu, with prev/next navigation across changed files.

### Bug fixes

- **Edited files disappeared from a session's file list** — newer Claude Code versions stopped recording the snapshot entries CM used to map files to backups; the mapping is now recomputed instead.
- **Closing an active session from the footer bar only cleared the footer** — closing now also clears cached active state everywhere and, if you're viewing that session, backs you out of it.
- **Markdown Preview/Diff toggle broke outside the diff modal** — its buttons were looked up through the modal's wrapper; they're now resolved relative to the preview itself.
- **Files changed via a Bash command never showed up in a session's Files tab** — `git status` is now also checked (for git projects) alongside the recorded tool calls.

## v1.4.0

### Features

- **Scratchpad tab in session detail** — a new tab alongside File Changes / Conversation / Activity shows files Claude created in its temporary scratchpad directory (`<tmp>/claude/<project>/<session>/scratchpad/`) for that session: a file list with size and modified time, inline text preview, and per-file actions to open in the default editor or reveal in the OS file explorer. Sessions with no scratchpad files show an explanatory empty state instead of an error.
- **Open in editor / show in file explorer for changed files** — File Changes rows and the diff modal now offer "Open in editor" and "Show in file explorer" for each changed file, via the same kebab (⋮) dropdown already used for session-card actions rather than stacking separate buttons per row. In the diff modal these actions follow prev/next navigation between files and are disabled once a file no longer exists on disk.
- **One-click code block copy in conversation view** — hovering a code block in the session conversation now reveals a "Copy" button that copies the block's contents to the clipboard.

### Bug fixes

- **File Changes stopped refreshing until the session was reopened** — the File Changes list polls on its own timer, but `startAutoRefresh()` cleared that timer along with the conversation one and only restarted the conversation poll. Collapsing/expanding the conversation pane, changing the refresh interval, or letting a new terminal session be auto-discovered therefore killed file-change polling for good, so the list only caught up when the session was reopened. Conversation refresh and File Changes polling now have separate start/stop controls, hiding the conversation no longer stops file polling, and a discovered session starts it.
- **File Changes missed updates after switching sessions** — the poll compared the incoming file list against the last rendered one, but that cache was never reset per session and was skipped entirely for sessions with no files, so a new session's files could be diffed against another session's snapshot and dismissed as unchanged. The cache is now session-scoped, and change detection also catches files dropping out of the list, new/deleted status flips, and plans updated without a change in count.

## v1.3.2

### Bug fixes

- **Switching sessions left the browser terminal attached to the previous one** — navigating directly from one session's detail view to another (e.g. resuming a different session while one was already open) kept the in-page terminal pane connected to the old project/session, since the cleanup that closes it only ran when leaving the `session-detail` view entirely. Input typed there was silently sent to the previous session's `claude` process instead of the one shown on screen. `App.navigate()` now also treats a same-view switch to a different slug/sessionId as "leaving," closing the stale terminal (and prompting to keep it running in the background, same as before) before the new one opens.
- **New session showed the previous project's name in the header** — opening a new session for one project right after closing a session in another briefly showed the old project's name in the session-detail header chip. `loadDetail()` rendered the header before resetting its internal state to the new project, so it read the stale slug from the session just left.

## v1.3.1

### Features

- **Settings reference audit** — the Settings page's reference panel now reflects the current `settings.json` schema: added previously undocumented keys (`cleanupPeriodDays`, `attribution`, `fallbackModel`, `ultracode`, and many more across new Skills/Memory, Session & Workflow, UI & Display, Notifications, and Remote/Voice sections), flagged deprecated/incorrect keys (`includeCoAuthoredBy`, `notificationCommand`, a bogus root-level `defaultMode`) in a dedicated struck-through section, and split enterprise/managed-settings-only keys into their own section.
- **Session retention warning** — if `cleanupPeriodDays` is missing from `settings.json` (meaning Claude Code silently deletes local session transcripts after its 30-day default), a warning banner now appears on both the Settings page and the per-project Sessions tab. Clicking it opens a dialog explaining why the setting matters and lets you set a retention period, defaulting to 365 days, in one step.

### Bug fixes

- **Browser terminal failing on macOS** — clicking "Open browser terminal" raised `posix_spawnp failed` because `node-pty` tried to exec `claude` directly, which requires the binary to already be on the Node process's stripped PATH. Fixed by running claude through `/bin/sh -c 'claude "$@"' -- ...` so the shell resolves it from the user's full login PATH, mirroring the existing Windows fix that uses `cmd.exe /c claude`.
- **Session title missing for summarized sessions** — `getCustomTitle` only checked for `custom-title` JSONL entries; sessions with a `summary` entry but no custom title now fall back to that summary text instead of showing a blank title.

## v1.3.0

### Features

- **Branch mismatch warning** — when a session's last recorded branch differs from the project's current git branch, an amber warning banner appears at the top of the session header with the two branch names and a prompt to switch before continuing. Only shown when git is available in the project.
- **Branch mismatch indicator on active sessions** — the active sessions bar (bottom pill strip) and the sidebar session sub-items now show a ⚠ icon when a background session's branch no longer matches the current project branch, with a tooltip showing both names. Refreshed on every poll cycle.
- **Session archiving** — sessions can be archived via the ⋮ action menu in the session list or in the session detail view. Archived sessions are hidden from the session list and excluded from search results but remain fully counted in token usage and cost statistics. An "Archive" toggle button in the session list header switches to the archived view, where sessions can be unarchived. In the session detail view, archiving shows an amber warning banner; if the session is still active, an "Unarchive" button also appears so an accidental archive can be immediately undone.

## v1.2.1

### Bug fixes

- **Search suggestion re-appearing after selection** — clicking a history suggestion caused the dropdown to hide then immediately reappear; fixed by removing the `input.focus()` call that was re-triggering `onfocus` → `showHistory()`, and instead calling `input.blur()` so the next click correctly re-opens the dropdown
- **Search suggestion not dismissing on mouse-away** — the dropdown only closed on input blur, not when the mouse left the search area; now the container uses `onmouseleave` with a 150 ms delayed hide (cancelled by `onmouseenter`) to bridge any gap between the input and the dropdown panel
- **Search history shared across all projects** — history suggestions were stored under a single global localStorage key, so searches in one project appeared as suggestions in every other project; keys are now scoped per project (`claude-manager-search-history-<slug>`)
- **Intermediate keystrokes saved to history** — typing "te", "tes", "test" in quick succession saved all three as separate history entries; history is now written with a 1.5 s debounce so only the query the user settles on is recorded
- **Message timestamps missing date** — conversation messages in session detail only showed time (`09:34 AM`), making multi-day sessions hard to follow; messages from a previous day now include a short date prefix (`Jun 17 09:34 AM`)
- **Auto-update link not working** — the update banner's "Update now" link was broken due to GitHub releases having a conflicting branch and tag with the same name (e.g. branch `v1.2.0` and tag `v1.2.0`), causing GitHub's API to return HTTP 300 "Multiple Choices"; fixed by using `release/v*` branch naming convention so release tags are unambiguous

## v1.2.0

### Features

- **Session Activity tab** — a third tab in the session detail view (next to File Changes and Conversation) showing every tool call Claude made during the session: shell commands, file operations, web fetches, searches, and sub-agents spawned. Filter by category with the top bar; click any expandable row to see the full command, path, or URL; click WebFetch URLs to open them in a new browser tab.
- **Sub-agent visibility** — tool calls from sub-agents (spawned via the `Agent` or `Workflow` tool) are included and grouped under collapsible headers showing the agent's task description. Each group shows the number of tool calls made by that agent.
- **Live activity refresh** — when a session is active, the Activity tab silently re-fetches and updates alongside the Conversation auto-refresh.
- **Active sessions bar** — a persistent pill strip at the bottom of the window shows all background sessions (project name + session title); click a pill to jump to that session, click × to close it. Active session sub-items also appear under each project entry in the sidebar (hidden when sidebar is collapsed). Works for both browser-terminal and OS-terminal sessions.

### Bug fixes

- **Conversation table rendering** — markdown tables in assistant messages now render as styled grids with borders, header background, and alternating rows
- **Session messages resize** — chat container no longer has a max-width cap; messages fill the full panel width as the terminal splitter is dragged; panel enforces a 400 px minimum so messages never collapse below a readable width; terminal pane is CSS-capped to prevent overflow
- **Session search bar width** — search input in the conversation header now fills the available width (a `width: auto` override was preventing `width: 100%` from taking effect)
- **Closed session reappearing** — clicking × on a background session could cause it to reappear after the next poll if it was created within the 30-second new-session discovery window; the session registry now blocks re-registration for 2 minutes after an explicit close
- **Collapsed sidebar badge** — active-session count badge in icon-only sidebar mode now shows the session count as a solid green number pill, matching the green used by active-session dots elsewhere

## v1.1.3

### Bug fixes

- **Token Usage timezone** — hour-bucketed data and the "Day" period grouping now convert UTC hour keys to local time before labeling and filtering; previously, usage near midnight could appear on the wrong day
- **Session list date filter** — filter bounds are now compared as timestamps instead of ISO strings, so sessions are no longer incorrectly excluded when `modified` includes a timezone offset
- **File Changes — new files missing** — files created by a `Write` tool call during a session but never modified again (no backup entry) now appear in the File Changes list

## v1.1.2

### Bug fixes

- **Token/cost calculation over-counting** — Claude Code splits a single API response into multiple JSONL entries (one per content block: thinking, text, tool_use), each carrying identical usage data and the same `requestId`. The usage indexer now deduplicates by `requestId`, counting each API call only once. Previously, sessions with extended thinking or mixed content types reported 2–3× the real token count and cost.

## v1.1.1

### Features

- **Markdown preview in File Changes** — `.md` files now open in a rendered Preview by default; a **Preview / Diff** toggle lets you switch to the raw diff view at any time
- **Markdown table styling** — tables in the preview pane render as proper grids with borders, header background, and alternating row shading

### Bug fixes

- **Search debounce** — session list and session detail search now wait 500 ms after the last keystroke before firing; previously 300 ms / 250 ms caused requests on nearly every character
- **Session detail stale messages** — `loadMore` race condition could insert a previous session's messages into the new one; bails out if `detailState` changed while fetch was in-flight
- **Session detail stale search filter** — `_detailSearchQuery` was not reset on session open, causing the previous search term to filter the new session's messages
- **Markdown checkbox rendering** — checked task-list items (`- [x]`) now show a filled accent checkbox; the global `:disabled` background override no longer hides the `:checked` state

## v1.1.0

- **Git integration** — footer git button (commit / push / commit & push) with file checkboxes, branch name, and uncommitted-file badge; visible only in git repos
- **Session grouping** — sessions grouped by ticket, branch, or proximity (30 min); collapsible with day-gap indicators; sort order preserved
- **Dashboard** — Recent/Active sessions toggle between flat and by-project views; remote-controlled sessions show wifi icon
- **File Changes tab** — files grouped by directory; `.claude/` entries hidden; files flash on load and on each edit during live polling
- **Token Usage** — filter state persisted in localStorage; Yesterday period added
- **Session detail** — header restored correctly on page refresh; stale file context from previous session no longer bleeds in
- **Page refresh flash** — wrong view no longer briefly appears before routing kicks in

## v1.0.1

### Bug fixes

- **Plan detection false positives**: replaced the ±30-minute mtime overlap heuristic with exact content matching — plans are now linked to sessions via the `ExitPlanMode` tool call's `planFilePath`; unrelated plan files no longer appear under a session
- **Session titles show `/clear` or system caveat text**: sessions that start with a `/clear` command or the "Caveat: The messages below were generated…" system message now skip those entries and surface the first real user message as the title
- **Skill invocations shown with raw XML**: session cards whose first prompt was a skill call (e.g. `/review`) were rendering the raw `<command-name>` XML wrapper; they now show a styled `/skill` badge
- **Active-session badge hidden in collapsed sidebar**: the green count badge was clipped by overflow in icon-only sidebar mode; fixed with absolute positioning
- **Plan badge duplicated on session cards**: plan annotation could fire from two code paths, inserting the badge twice; refactored to use the server-provided `hasPlan` flag with a single `_rerenderPlans()` pass
- **Session detail missing project context**: added a clickable project chip in the session detail header so you can navigate back to the project without using the browser back button

## v1.0.0

### Browser terminals run in background

- Leaving a session no longer kills the browser terminal pty — it keeps running. Returning to the session reattaches and replays the last 256 KB of output
- A modal on leaving a session lets you choose **Run in background** or **Close session**
- New browser sessions with no input yet are closed immediately on leave (no orphan ptys)

### Active-session indicators

- Green pulsing dot on session cards marks sessions that are still running — **solid** for browser-terminal ptys, **outlined** for recent OS-terminal launches
- **Active count badges** on the Dashboard nav item and each project in the sidebar; updates every 15s
- Sessions list refreshes automatically when navigating back so dots reflect current state
- **Remote-controlled marker** — a phone icon appears on session cards that were ever driven via the mobile/web bridge

### Themes

- Three new themes: **Terminal** (amber CRT), **Dracula** (purple/pink dark), **Sepia** (warm paper light)
- Theme picker added to **Manager Settings → General** as a dropdown — alongside the existing footer toggle that cycles all 7 themes

### UX

- Navigating back from a session lands on the **Sessions** tab instead of resetting to Memory
- Favicon added — replaces the "CM" text in the footer

## v0.9.1

### Bug fixes

- **Usage charts empty state**: "No data / No model usage / No project usage" messages were visible even when data was present — author CSS `display: flex` on `.chart-empty` overrode the HTML `hidden` attribute; fixed by adding `[hidden] { display: none !important; }` to the global stylesheet
- **Usage charts timezone**: period grouping (day/hour labels) was bucketed in UTC instead of local time, causing data to appear shifted by the UTC offset; index now uses local time methods and reindexes automatically
- **Dashboard session cards**: created/modified dates were not shown on dashboard session cards
- **Dashboard session cards**: "just now" time label was obscured by the `⋮` action menu button; fixed by increasing session card right padding to clear the absolutely-positioned button

## v0.9.0

### Removed

- **Docker support dropped** — Dockerfile, docker-compose.yml, and .dockerignore deleted; Docker-specific server guards and client conditionals removed

### Run scripts

- **Stop** option (2) — kills the running server process by port
- **Update (git)** option (3) — `git pull` + `npm install`
- **Update (zip)** option (4) — fetches the latest release zip from GitHub, extracts, copies files, and reinstalls deps

### Auto-update from UI

- Version update banner now includes an **Update now** link — downloads the latest release zip, applies it in-place, runs `npm install`, auto-restarts the server, and reloads the page; no manual restart needed
- Update endpoint checks that the fetched version is actually newer before downloading anything

### Bug fixes

- **File Changes — files not shown**: `null.split('@')` threw on newly created files (no pre-existing backup), causing the entire snapshot entry to be skipped — fixed with a null guard
- **File Changes — plans disappear on refresh**: plans were skipped when `?from`/`?to` params were absent (no session cache on page refresh) — server now falls back to timestamps extracted from the session JSONL
- **Conversation ANSI codes**: ANSI escape sequences (e.g. `ESC[2m`) now stripped before markdown rendering — no more raw control characters in message output

### Refactor

- Frontend and server code split into focused modules for reusability (`session-context.js`, `session-messages.js`, `session-search.js`, `usage-filters.js`, `crud-frontmatter.js`, `date-filter.js`, `project-mcp-tab.js`, `project-settings-tab.js`)
- Test coverage added: unit tests for lib utilities (`lib-utils.test.js`) and integration tests for file history and plans endpoints (`file-history.test.js`, `plans.test.js`)

### UI

- **Footer**: theme toggle moved from sidebar header to footer — shows current theme name with `Theme:` label; cycles through all 4 themes on click
- **Sidebar**: removed header block (logo + toggle); nav starts at top
- **Token Usage**: now the default view and first item in sidebar nav
- **Onboarding tour**: 6-step spotlight walkthrough on first load — covers navigation, usage summary, filters, table/charts toggle, and period breakdown; re-triggers automatically when the minor version increments; skippable at any step
- **Cache terminology**: "Cache Read" renamed to "Cache Hits & Refreshes" (stat card) / "Cache Hits" (table columns, charts, badges) to match Claude's official terminology

## v0.8.2

### Bug fixes

- **Modal overflow**: modals now scroll when content exceeds viewport height (`max-height: 90vh`, flex layout, `.modal-body` with `overflow-y: auto`)
- **File Changes — diff vs current**: replaced version-pair filter pills with a direct "snapshot vs current file" model — clicking a file diffs its first recorded snapshot against the live file on disk; new `/diff-current` endpoint handles the comparison
- **Terminal Ctrl+V**: removed clipboard-to-WebSocket paste (key is consumed but no longer reads from clipboard — terminal handles paste natively)

## v0.8.1

### Bug fixes

- **Conversation scroll**: fixed — `min-height: 0` added to `session-messages-wrap` and `session-messages-pane` so the flex layout properly constrains the pane height and `overflow-y: auto` triggers
- **File Changes panel bleed**: `pollContext` (called on every auto-refresh) was forcing the file-changes panel visible even when the user was on the Conversation tab, stealing height and breaking scroll — fixed by letting `switchTab` be the sole owner of panel visibility
- **New session in browser**: replaced the small popup terminal modal with the full in-page terminal panel — new sessions now open in the same split view as resumed sessions, with auto-discovery polling that detects the new session and starts live message refresh automatically
- **Terminal modal window size**: removed the now-unused `TerminalModal` and its CSS

## v0.8.0

### Session Detail — File Changes & Plans

- New **File Changes / Conversation** tab bar in session detail view — File Changes is the default tab
- If a session has no file history or plans, the view auto-switches to Conversation
- **Files edited**: version filter pills (v1→v2, v2→v3, …) at the top; clicking filters the file list to only files changed in that version; clicking a file opens the diff modal
- File list sortable: **Default** / **A→Z** / **Z→A**
- **Plans**: sessions show any plan files whose mtime overlaps the session's time window (±30 min)
- Clicking a plan opens it in a markdown modal
- Session cards in the sessions list show a **plan** badge for sessions with associated plans

### Code cleanup

- Removed global Plans and File History sidebar views and project tabs — all functionality now lives in session detail
- Dead code removed: `plans.js`, `ProjectPlans`, `ProjectFileHistory` (~400 lines)
- `routes/file-history.js` and `routes/plans.js` trimmed to only the endpoints still in use

### TODO

- File Changes: show full file content for first snapshot (v1 — no previous version to diff against)
- Plans: display plan name alongside session card badge (tooltip or inline)
- File Changes: show timestamp per version so user knows when each edit happened
- Session context: allow navigating to a related session directly from its plan row

## v0.7.3

### Token Usage
- From / To filters are now datetime pickers — filter by date and time of day
- New **Hour** group in the period breakdown tabs

### Sessions
- Branch display: all branches shown (removed +N overflow), each on its own line below the model/cost badges
- Session detail header: per-model cost breakdown — each model badge shows its individual cost

### App
- Footer: "Raise Issue" link opens GitHub Issues in a new tab

## v0.7.2

### Session Conversation
- Bug fix: multi-line user messages now display all lines (single newlines were collapsed by the Markdown renderer)

### In-Session Terminal
- Ctrl+C copies selected text to clipboard (when text is selected); passes through as SIGINT otherwise
- Ctrl+V pastes from clipboard into the terminal
- "Copied" toast confirmation when text is copied

## v0.7.1

### Token Usage — Charts

- Bug fix: charts did not show today's data on initial page load or after clicking Refresh
- Bug fix: changing the date range preset (e.g. "Today", "Last 7 days") now auto-selects an appropriate period grouping — Today/7d/30d/Month → Day, Year/All time → Month

### Session Conversation — Tool Use Display

- Tool calls now show a key parameter inline in the header (filename, command, pattern, etc.) without needing to expand
- `Edit` tool renders a structured before/after diff view instead of raw JSON
- `Bash` tool shows the command in a code block; `Read`/`Write`/`Glob`/`Grep`/`Agent`/`WebFetch`/`WebSearch` each have tailored displays

## v0.7.0

### Sidebar
- Collapsible to compact icon-only mode (48 px) — labels hidden, icons remain, native tooltips on hover
- Toggle strip on the divider line; state persisted across page refreshes

### Sessions
- Period filter (Today / Last 7 days / etc.) now also filters the session list, not only the usage bar
- Sessions tab label shows filtered count `(n/total)` when a period or date range is active
- Bug fix: clicking a search result opened the wrong session (index was relative to search results, not the full cache)

### App
- Footer version badge was silently broken (missing element reference stopped the version from rendering)

## v0.6.0

### In-Session Terminal
- In-page terminal panel on the session detail view (xterm.js + node-pty + WebSocket)
- Pane is always visible in the session view; `Open Terminal` button lives inside it
- Auto-opens on subsequent sessions once enabled
- Splitter click toggles conversation hide/show; drag resizes; persisted width
- Restart icon, OS-terminal launch moved to the action menu
- Single active terminal per `(slug, sessionId)` — duplicate connection is rejected with a notice
- `Resume in OS Terminal` disconnects any in-page terminal for the same session
- Warning note in the pane: keep one terminal per session
- Bug fix: silent server abort caused by double `term.kill()` on Windows ConPTY (idempotent termination)
- Top-level `uncaughtException` / `unhandledRejection` safety net on the server

### Conversation
- Auto-refresh every 5s while open; instant refresh on show; paused while hidden
- Refresh rate configurable in Manager Settings (min 1s)
- Removed manual Refresh button (auto-refresh covers it)

### Token Usage
- New **Charts** view: Cost & Tokens over Time, Cost by Model, Top Projects by Cost
- Theme-aware, respects existing filters
- Default period: **This month**; new **Today** option

### Sessions
- Cards show full branch chain (every branch the session touched)
- New `gitBranches` field on list / search / dashboard recents APIs
- Scroll-to-top button now lives inside the conversation pane (no longer overlaps the footer or terminal)

### App
- Sticky app footer (version, host, live status indicator)
- Manager Settings: vertical-nav layout (General / Pricing Source / Pricing History / Model Pricing)

## v0.5.3

### Session ID
- Session ID is now visible at a glance — short truncated badge in every session card's meta row, click to copy the full ID
- Session detail header shows the full session ID under the title with a dedicated **Copy** button
- New **Copy session ID** action in the `⋮` menu, both on session cards and the detail header
- New shared `copyToClipboard()` helper — uses the modern Clipboard API with a textarea fallback for non-secure contexts

## v0.5.2

No new features, just quality improvement to have tests.

## v0.5.1

### Token Usage Filters
- New filter bar at the top of the Token Usage view replaces the per-row filter buttons and floating pills
- Multi-select **Models** and **Projects** dropdowns with search — pick any combination
- **Period** selector with presets (Last 7 / 30 days, This month, This year, All time) plus custom From/To date pickers; presets populate the date inputs, and editing a date switches the preset to Custom
- **Clear all** button resets every filter in one click
- Project names render as basenames with the full path preserved as a hover tooltip; dropdown search matches basenames, not full paths

### Project Detail
- Period/date filter above the per-project usage strip — same presets and custom range as the main Usage view; filters the project totals on the fly

### Fixes
- Token formatter now renders values above 1 billion as e.g. `1.0B` instead of overflowing into `1035.6M`

## v0.5.0

### Session Rename
- Display custom titles set via Claude Code's `/rename` command — reads `type: "custom-title"` entries from session JSONL files
- Rename sessions from Claude Manager via a new `⋮` action menu on session cards and the session detail header
- Server writes the new title as a `custom-title` line to the session JSONL (matching Claude Code's format) and also patches `sessions-index.json` when present
- Search now matches against custom titles and the scanned first prompt, not just index metadata — renamed sessions are findable by their new name

### UI
- Scroll-to-top button in the session detail view — appears after scrolling past ~400px, smoothly returns to the top on click
- Action menu (`⋮`) replaces the single Resume button with an extensible dropdown (Resume + Rename, ready for future actions)
- Project path in project cards and the project detail header is now clickable — opens the folder in the OS file explorer (Explorer on Windows, Finder on macOS, `xdg-open` on Linux). Disabled in Docker.

## v0.4.2

### Memory
- Memory tab button now shows the file count (e.g. `Memory (5)`)
- Export all memory files for a project as a `.zip` of the raw `.md` files
- Import memory files from a `.zip` — on conflict, prompts for confirmation before overwriting (backups are always created)

### Project Usage
- Project detail header now shows per-project token totals and cost (input, output, cache write/read, total cost)

## v0.4.0

### New Session Management
- New Session button in project sessions list — opens a new Claude terminal in the project directory
- Resume and New Session automatically check for pricing updates before launching
- Session back button now returns to the sessions list instead of the project overview
- In-session search — filter messages and highlight matches within a single session
- Auto-loads all messages when searching so the full session is covered

### AI Model Display
- Session cards show model badges (Opus, Sonnet, Haiku) with version numbers
- Session detail view shows model name on each assistant message
- Dashboard recent sessions include model badges
- Shared `renderSessionCard()` replaces duplicated card templates in dashboard and sessions

### Dynamic Pricing
- Auto-fetches model pricing from Anthropic on server startup (daily)
- Manual "Update Pricing" button in Token Usage view
- Pricing history with timestamped entries — only records when pricing actually changes
- Historical pricing used for cost calculations based on session dates
- Fuzzy model matching resolves session model IDs (e.g. `claude-haiku-4-5-20251001`) to pricing entries
- Fallback to built-in pricing when fetch is unavailable

### Manager Settings (new view)
- Pricing Fetch URL — configurable for when Anthropic changes their docs URL
- Pricing History table — browse all entries, view changes between them
- Manual pricing editor — add/edit/remove models with editable price fields
- Update existing history entries in-place to correct historical calculations
- Save as new entry for actual pricing changes
- Editable entry date for backdating corrections

### Docker Support
- Dockerfile and docker-compose.yml for containerized deployment
- Read-write volume mount for `~/.claude` with user confirmation prompt
- Run scripts (option 2 and 6) ask for permission before mounting with write access
- Persistent `app-data` volume for usage index and pricing history

### UI Restructure
- Sidebar reorganized into four sections: General, Claude Code, Projects, Claude Manager
- Claude Code section groups settings, CLAUDE.md, MCP, keybindings, skills, output styles, plugins
- Claude Manager section with Settings and Changelog (moved from footer)
- Session card meta items vertically centered

### Bug Fixes
- Fixed pricing page fetch failing on relative redirect URLs (307 with relative path)
- Fixed Token Usage showing $0.00 for models with date-suffixed IDs (fuzzy matching)
- Fixed pricing history reversed index loading wrong entry when clicked
- Removed session delete to preserve token usage calculation integrity

## v0.3.1

### Bug Fixes
- Run scripts now launch server as a background process instead of blocking the terminal
- Terminal auto-closes after server starts and browser opens
- Server continues running after the launch terminal is closed
- Fix Skills view crashing when SKILL.md files have corrupt or unreadable content
- Wrap skills list routes in error handler for proper JSON error responses
- Fix run.bat Node.js version check comparing minor version instead of major

## v0.3.0

### Themes
- Theme system with 4 built-in themes: Dark, Light, Matrix, Default (Catppuccin)
- Theme CSS extracted to individual files (`public/css/themes/`)
- Cycle through themes via sidebar button

### Session Search
- Full-text search across all session messages in a project
- Server-side search endpoint with context snippets and match highlighting
- Searches user messages, assistant responses, tool calls, and tool results

### Run Scripts
- One-click startup scripts (`run.sh`, `run.bat`) for all platforms
- Auto-installs Node.js if missing (via brew, apt, winget, choco, pacman, dnf)
- Kills previous instance on same port before starting
- Opens browser automatically after launch

### Project-Level Output Styles
- Browse, create, edit, and delete output styles scoped to individual projects
- New Output Styles tab in project detail view with count badge

### Settings Reference
- Inline reference panel for all Claude Code settings keys
- Covers general, permissions, sandbox, auto mode, hooks, and plugins
- Includes hook format documentation and links to official docs

### UI Improvements
- Version badge and update banner with remote version check
- Changelog view accessible from sidebar footer
- Session cards show git branch transitions (initial → latest)
- Sidechain session indicator badge

### Internal
- Consolidated duplicate `fmtTokens` helper to shared `utils.js`

## v0.2.1

### Pricing Fixes
- Updated model pricing to current Anthropic rates (Opus 4.6: $5/$25, Haiku 4.5: $1/$5)
- Fixed cost mismatch between summary and period breakdown (period aggregation now uses per-model rates)
- Added pricing verification date and source link to Anthropic docs

## v0.2.0

### Token Usage Statistics
- New **Token Usage** view with aggregated consumption and estimated costs
- Summary stat cards: input, output, cache write, cache read tokens with cost breakdown
- Usage breakdown by period (day, week, month, year) with visual cost bars
- Usage breakdown by project with session counts
- Pricing rates table (Claude Opus 4 API rates) with historical tracking
- Color-coded values across all stats, tables, and session cards
- Token and cost badges on session cards in project view
- File-based usage index (`data/usage-index.json`) with mtime caching for fast subsequent loads

### Project-Level Skills
- Browse, create, edit, and delete skills scoped to individual projects
- New Skills tab in project detail view

### UI Improvements
- Collapsible Projects section in sidebar navigation
- Color-coded stat cards and table columns for token types
- Token/cost badge styling for session cards
- `npm run dev` script for auto-reload during development

### Internal
- Extracted `lib/usage-index.js` shared module for token aggregation
- Added `lib/file-helpers.js` guards: `safeDataWrite()`, `writeDataJson()`
- Added `data/` directory for app-local storage (gitignored)
- Semver-aware version comparison for update check
- Added filesystem safety rule to CLAUDE.md

## v0.1.0

Initial release. Local web UI for managing Claude Code configuration:
- Settings editor (visual tree + raw JSON)
- Global and project CLAUDE.md with live preview
- MCP server management (global + project)
- Cloud integration display (read-only)
- Keybindings editor
- Skills management
- Output styles management
- Plugins viewer (read-only)
- Project memory CRUD with frontmatter
- Session browser with paginated conversation view
- Project settings and agents
- Dashboard with stats overview
- Dark/light theme
- Cross-platform (Windows, macOS, Linux)

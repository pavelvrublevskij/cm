const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { safeSlug, safeJoin, wrapRoute, backup } = require('../lib/file-helpers');
const { CLAUDE_DIR } = require('../lib/paths');
const planCache = require('../lib/plan-cache');
const { getProjectUsageMap, getSessionUsage, calcCost } = require('../lib/usage-index');
const { decodeSlug, parentSlug, sessionDir } = require('../lib/slug');
const { listProjectDirs, removedWorktreeSlugs } = require('../lib/project-list');
const { scanSession, firstMeaningfulPrompt, stripPastedTags } = require('../lib/session-scan');
const terminalServer = require('../lib/terminal-server');
const activeSessions = require('../lib/active-sessions');
const { stampActive, listAllActiveSessions } = require('../lib/session-status');
const { MAX_SNIPPETS, extractEntrySnippets, extractMetaSnippet, parseSearchQuery, collectEntryFacts, matchFilters } = require('../lib/session-search');
const { collectFromJsonl, collectFromDir } = require('../lib/session-activity');
const { getArchivedIds, archiveSession, unarchiveSession } = require('../lib/session-archive');
const { getAllSessionColors, getSessionColors, setSessionColor, isValidColor } = require('../lib/session-colors');
const { groupMemberSlugs } = require('../lib/project-grouping');
const { getProjectArtifacts, getSessionArtifacts } = require('../lib/artifact-index');
const { renameSession } = require('../lib/session-rename');
const { launchTerminal } = require('../lib/terminal-launch');

const router = express.Router({ mergeParams: true });

// Shared by the active-session routes (deactivate / open-readonly / close-readonly): validates
// :slug and :sessionId from the URL, writing the 400 response itself on failure. Returns null on
// failure so callers can `if (!p) return;` instead of repeating the checks.
function validateSessionParams(req, res) {
  const slug = req.params.slug;
  if (!safeSlug(slug)) { res.status(400).json({ error: 'Invalid slug' }); return null; }
  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    res.status(400).json({ error: 'Invalid session ID' });
    return null;
  }
  return { slug, sessionId };
}

// Validates the read-only viewer instance id carried in the request body, writing the 400
// response itself on failure.
function validateInstanceId(req, res) {
  const instanceId = req.body && req.body.instanceId;
  if (typeof instanceId !== 'string' || !instanceId || instanceId.length > 100) {
    res.status(400).json({ error: 'Invalid instance ID' });
    return null;
  }
  return instanceId;
}

function sessionTitle(meta) {
  if (!meta) return '';
  return meta.customTitle || meta.summaryTitle || firstMeaningfulPrompt(meta, isSkippablePrompt, normalizePrompt);
}

function normalizePrompt(text) {
  text = stripPastedTags(text);
  const m = (text || '').match(/<command-name>(\/[\w-]+)<\/command-name>/);
  if (!m) return (text || '');
  const args = (text || '').match(/<command-args>([\s\S]*?)<\/command-args>/);
  const trimmedArgs = args ? args[1].trim() : '';
  return trimmedArgs ? m[1] + ' ' + trimmedArgs : m[1];
}

function isSkippablePrompt(text) {
  const t = (text || '').trim();
  if (t.includes('Caveat: The messages below were generated')) return true;
  return normalizePrompt(t) === '/clear';
}

router.get('/active', wrapRoute((req, res) => {
  const all = listAllActiveSessions();
  const archivedBySlug = {};
  const colorsBySlug = {};
  const result = all
    .filter(({ sessionId }) => !sessionId.includes('..') && !sessionId.includes('/') && !sessionId.includes('\\'))
    .map(({ slug, sessionId, kind, instanceId }) => {
      const dir = safeSlug(slug);
      let title = '';
      let lastGitBranch = '';
      if (dir) {
        const filePath = path.join(dir, sessionId + '.jsonl');
        const meta = scanSession(filePath);
        title = sessionTitle(meta);
        const branches = meta ? meta.gitBranches : [];
        lastGitBranch = branches.length ? branches[branches.length - 1] : '';
      }
      if (!archivedBySlug[slug]) archivedBySlug[slug] = getArchivedIds(slug);
      const archived = archivedBySlug[slug].has(sessionId);
      if (!colorsBySlug[slug]) colorsBySlug[slug] = getSessionColors(slug);
      const color = colorsBySlug[slug][sessionId] || null;
      return { slug, sessionId, title: title || '', kind, instanceId, lastGitBranch, archived, color };
    });
  res.json(result);
}));

router.get('/session-colors', wrapRoute((req, res) => {
  res.json(getAllSessionColors());
}));

/** Newest first, tolerating entries whose timestamp never got recorded. */
/**
 * A tool_result block for the conversation view: the tool call it answers and, for an AskUserQuestion,
 * the answers Claude Code logged with it ({ "<question text>": "<answer>" }; none when it was declined).
 */
function toolResultBlock(block, text, toolUseResult, questionIds) {
  const tr = { type: 'tool_result', toolUseId: block.tool_use_id || '', text };
  if (toolUseResult && typeof toolUseResult === 'object' && Array.isArray(toolUseResult.questions)) {
    tr.answers = toolUseResult.answers && typeof toolUseResult.answers === 'object' ? toolUseResult.answers : {};
  } else if (questionIds.has(tr.toolUseId)) {
    // Cancelled (Esc, interrupt): claude logs an error string instead of the questions and answers.
    tr.answers = {};
  }
  return tr;
}

function byNewestFirst(a, b) {
  return new Date(b.modified || 0) - new Date(a.modified || 0);
}

/**
 * One project's session list. Every entry carries its own `slug` so a group-wide listing can tell
 * the caller which project each session belongs to.
 */
function listProjectSessions(slug, dir, showArchived) {
  const archivedIds = getArchivedIds(slug);

  const indexFile = path.join(dir, 'sessions-index.json');
  if (fs.existsSync(indexFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(indexFile, 'utf-8'));
      const sessions = (data.entries || []).map(e => ({
        slug,
        sessionId: e.sessionId,
        summary: e.summary || '',
        firstPrompt: stripPastedTags(e.firstPrompt),
        messageCount: e.messageCount || 0,
        created: e.created || null,
        modified: e.modified || null,
        gitBranch: e.gitBranch || '',
        gitBranches: [],
        isSidechain: e.isSidechain || false
      })).filter(s => showArchived ? archivedIds.has(s.sessionId) : !archivedIds.has(s.sessionId));
      sessions.forEach(s => {
        const filePath = path.join(dir, s.sessionId + '.jsonl');
        const meta = scanSession(filePath);
        const custom = meta ? (meta.customTitle || meta.summaryTitle) : '';
        if (custom) s.summary = custom;
        s.gitBranches = meta ? meta.gitBranches : [];
        if (s.gitBranches.length) {
          if (!s.gitBranch) s.gitBranch = s.gitBranches[0];
          s.lastGitBranch = s.gitBranches[s.gitBranches.length - 1];
        }
        s.remoteControlled = !!meta?.remoteControlled;
        if (isSkippablePrompt(s.firstPrompt)) s.firstPrompt = firstMeaningfulPrompt(meta, isSkippablePrompt, normalizePrompt);
      });
      const usageMap = getProjectUsageMap(slug);
      sessions.forEach(s => {
        const u = usageMap[s.sessionId];
        if (u) { s.tokens = u.totals; s.cost = u.cost; s.models = Object.keys(u.byModel || {}); }
      });
      sessions.sort(byNewestFirst);
      stampActive(slug, sessions);
      return sessions;
    } catch (_) { /* malformed index, fall through to JSONL parsing */ }
  }

  // Fallback: parse .jsonl files directly
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'));
  const sessions = files.map(f => {
    const meta = scanSession(path.join(dir, f));
    if (!meta) return { slug, sessionId: f.replace('.jsonl', ''), messageCount: 0 };
    const { stat } = meta;
    return {
      slug,
      sessionId: f.replace('.jsonl', ''),
      summary: meta.customTitle,
      firstPrompt: firstMeaningfulPrompt(meta, isSkippablePrompt, normalizePrompt),
      messageCount: meta.userCount,
      created: meta.firstUserTimestamp || stat.birthtime.toISOString(),
      modified: meta.lastUserTimestamp || stat.mtime.toISOString(),
      gitBranch: meta.firstUserBranch,
      lastGitBranch: meta.lastUserBranch,
      gitBranches: meta.gitBranches,
      isSidechain: false,
      remoteControlled: meta.remoteControlled
    };
  });

  const usageMap = getProjectUsageMap(slug);
  const filtered = sessions.filter(s => s.messageCount > 0 && (showArchived ? archivedIds.has(s.sessionId) : !archivedIds.has(s.sessionId)));
  filtered.forEach(s => {
    const u = usageMap[s.sessionId];
    if (u) { s.tokens = u.totals; s.cost = u.cost; s.models = Object.keys(u.byModel || {}); }
  });
  filtered.sort(byNewestFirst);
  stampActive(slug, filtered);
  return filtered;
}

/** Runs `fn` for this project, or for every project grouped with it when scope=group. */
/**
 * Collects `fn(slug, dir)` across this project alone, or across every project grouped with it when
 * the request asks for scope=group — which folds in sibling worktrees and linked-in repos so their
 * sessions are listed and searched alongside this project's own. Assumes the request's own slug has
 * already been validated; members resolved from the group are validated here. Removed Claude
 * worktrees of the included projects are always folded in.
 */
function forProjectScope(req, fn) {
  const ownSlug = req.params.slug;
  const slugs = req.query.scope === 'group' ? groupMemberSlugs(ownSlug) : [ownSlug];
  for (const removed of removedWorktreeSlugs(listProjectDirs())) {
    if (slugs.includes(parentSlug(removed))) slugs.push(removed);
  }

  const out = [];
  for (const memberSlug of slugs) {
    const memberDir = safeSlug(memberSlug);
    if (!memberDir || !fs.existsSync(memberDir)) continue;
    out.push(...fn(memberSlug, memberDir));
  }
  return out;
}

router.get('/:slug/sessions', wrapRoute((req, res) => {
  if (!safeSlug(req.params.slug)) return res.status(400).json({ error: 'Invalid slug' });

  const showArchived = req.query.archived === 'true';
  const sessions = forProjectScope(req, (slug, dir) => listProjectSessions(slug, dir, showArchived));
  res.json(sessions.sort(byNewestFirst));
}));

/**
 * Full-text search over one project's sessions, narrowed by any n:/f:/t:/b: filters in `query`
 * (see parseSearchQuery). Every result carries its own `slug` so a group-wide search can tell the
 * caller which project each hit came from.
 */
function searchProjectSessions(slug, dir, query) {
  const { text: q, textLower: qLower, filters, hasFilters } = query;
  const archivedIds = getArchivedIds(slug);

  // Load index metadata if available
  const indexMeta = {};
  const indexFile = path.join(dir, 'sessions-index.json');
  if (fs.existsSync(indexFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(indexFile, 'utf-8'));
      for (const e of (data.entries || [])) {
        indexMeta[e.sessionId] = e;
      }
    } catch (_) {}
  }

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl') && !archivedIds.has(f.replace('.jsonl', '')));
  const results = [];

  for (const f of files) {
    const sessionId = f.replace('.jsonl', '');
    const filePath = path.join(dir, f);
    const snippets = [];
    let messageCount = 0;
    let firstPrompt = '';
    let created = null;
    let modified = null;
    let gitBranch = '';
    let lastGitBranch = '';
    const gitBranches = [];
    const branchSeen = new Set();
    let customTitle = '';
    const facts = { files: new Set(), tools: new Map() };

    try {
      const lines = fs.readFileSync(filePath, 'utf-8').split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const entry = JSON.parse(line);
          if (entry.type === 'custom-title' && entry.customTitle) {
            customTitle = entry.customTitle;
            continue;
          }
          if (entry.type !== 'user' && entry.type !== 'assistant') continue;
          if (hasFilters) collectEntryFacts(entry, facts);

          if (entry.type === 'user') {
            messageCount++;
            if (messageCount === 1) {
              created = entry.timestamp;
              gitBranch = entry.gitBranch || '';
            }
            if (!firstPrompt) {
              const raw = typeof entry.message?.content === 'string' ? entry.message.content : '';
              if (!isSkippablePrompt(raw)) firstPrompt = normalizePrompt(raw).slice(0, 200);
            }
            if (entry.gitBranch) {
              lastGitBranch = entry.gitBranch;
              if (!branchSeen.has(entry.gitBranch)) {
                branchSeen.add(entry.gitBranch);
                gitBranches.push(entry.gitBranch);
              }
            }
            modified = entry.timestamp;
          }

          if (!q || snippets.length >= MAX_SNIPPETS) continue;

          const newSnippets = extractEntrySnippets(entry, q, qLower, snippets.length);
          snippets.push(...newSnippets);
        } catch (_) {}
      }
    } catch (_) { continue; }

    // Also search sub-agent conversations
    if ((q && snippets.length < MAX_SNIPPETS) || hasFilters) {
      const subagentDir = path.join(dir, sessionId, 'subagents');
      if (fs.existsSync(subagentDir)) {
        try {
          for (const sf of fs.readdirSync(subagentDir).filter(sf => sf.endsWith('.jsonl'))) {
            if (!hasFilters && snippets.length >= MAX_SNIPPETS) break;
            try {
              const subLines = fs.readFileSync(path.join(subagentDir, sf), 'utf-8').split('\n').filter(Boolean);
              for (const line of subLines) {
                try {
                  const entry = JSON.parse(line);
                  if (hasFilters) collectEntryFacts(entry, facts);
                  if (q && snippets.length < MAX_SNIPPETS) snippets.push(...extractEntrySnippets(entry, q, qLower, snippets.length));
                } catch (_) {}
              }
            } catch (_) {}
          }
        } catch (_) {}
      }
    }

    // Also check title/metadata fields (custom title, index summary, first prompt)
    const meta = indexMeta[sessionId];
    const metaFirstPrompt = stripPastedTags(meta?.firstPrompt);
    if (q && snippets.length === 0) {
      const metaSnippet = extractMetaSnippet([customTitle, meta?.summary, metaFirstPrompt, firstPrompt], q, qLower);
      if (metaSnippet) snippets.push(metaSnippet);
    }

    if (q && snippets.length === 0) continue;

    if (hasFilters) {
      const name = customTitle || meta?.summary || metaFirstPrompt || firstPrompt;
      const filterSnippets = matchFilters(filters, { ...facts, name, branches: gitBranches });
      if (!filterSnippets) continue;
      snippets.unshift(...filterSnippets);
    }

    const session = {
      slug,
      sessionId,
      summary: customTitle || meta?.summary || '',
      firstPrompt: metaFirstPrompt || firstPrompt,
      messageCount: meta?.messageCount || messageCount,
      created: meta?.created || created,
      modified: meta?.modified || modified,
      gitBranch: meta?.gitBranch || gitBranch,
      lastGitBranch: meta?.lastGitBranch || lastGitBranch,
      gitBranches,
      isSidechain: meta?.isSidechain || false,
      snippets
    };
    results.push(session);
  }

  const usageMap = getProjectUsageMap(slug);
  results.forEach(s => {
    const u = usageMap[s.sessionId];
    if (u) { s.tokens = u.totals; s.cost = u.cost; s.models = Object.keys(u.byModel || {}); }
  });
  return results;
}

router.get('/:slug/sessions/search', wrapRoute((req, res) => {
  if (!safeSlug(req.params.slug)) return res.status(400).json({ error: 'Invalid slug' });

  const q = (req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const query = parseSearchQuery(q);
  if (!query.text && !query.hasFilters) return res.json([]);

  const results = forProjectScope(req, (slug, dir) => searchProjectSessions(slug, dir, query));
  res.json(results.sort(byNewestFirst));
}));

router.get('/:slug/sessions/with-plans', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const plansDir = path.join(CLAUDE_DIR, 'plans');
  let planStems = [];
  if (fs.existsSync(plansDir)) {
    planStems = fs.readdirSync(plansDir)
      .filter(f => f.endsWith('.md'))
      .map(f => f.slice(0, -3));
  }
  if (!planStems.length) return res.json([]);

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'));
  const sessionIds = [];
  for (const f of files) {
    const sessionId = f.replace('.jsonl', '');
    if (planCache.get(sessionId)) { sessionIds.push(sessionId); continue; }
    const meta = scanSession(path.join(dir, f), planStems);
    if (meta?.hasPlan) { planCache.set(sessionId, true); sessionIds.push(sessionId); }
  }
  res.json(sessionIds);
}));

router.get('/:slug/sessions/with-artifacts', wrapRoute((req, res) => {
  if (!safeSlug(req.params.slug)) return res.status(400).json({ error: 'Invalid slug' });
  res.json([...new Set(getProjectArtifacts(req.params.slug).map(a => a.sessionId))]);
}));

router.get('/:slug/sessions/:sessionId/artifacts', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  res.json(getSessionArtifacts(p.slug, p.sessionId));
}));

router.get('/:slug/sessions/:sessionId', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const filePath = path.join(dir, sessionId + '.jsonl');
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Session not found' });

  const lines = fs.readFileSync(filePath, 'utf-8').split('\n').filter(Boolean);
  const messages = [];
  let isSidechain = false;
  let userMessageCount = 0;
  let firstPrompt = '';
  let indexSummary = '';
  let created = null;
  let hasPlan = planCache.get(sessionId) === true;
  const questionIds = new Set();   // AskUserQuestion calls, so a cancelled one's result reads as declined

  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.isSidechain) isSidechain = true;
      if (entry.type === 'summary' && entry.summary) indexSummary = entry.summary;
      if (entry.type === 'user') {
        userMessageCount++;
        if (!created && entry.timestamp) created = entry.timestamp;
      }
      if (entry.type === 'user' && !firstPrompt) {
        const c = entry.message?.content;
        let raw = '';
        if (typeof c === 'string' && c.trim()) raw = c;
        else if (Array.isArray(c)) {
          const tb = c.find(b => b.type === 'text' && b.text?.trim());
          if (tb) raw = tb.text;
        }
        if (raw && !isSkippablePrompt(raw)) firstPrompt = normalizePrompt(raw).slice(0, 200);
      }
      if (!hasPlan && entry.type === 'assistant') {
        const content = entry.message && entry.message.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'tool_use' && block.name === 'ExitPlanMode' && block.input && block.input.planFilePath) {
              const stem = path.basename(block.input.planFilePath, '.md');
              hasPlan = fs.existsSync(path.join(CLAUDE_DIR, 'plans', stem + '.md'));
              if (hasPlan) break;
            }
          }
        }
      }
      if (entry.type === 'user' || entry.type === 'assistant') {
        const msg = {
          role: entry.type,
          timestamp: entry.timestamp,
          gitBranch: entry.gitBranch || '',
          model: entry.message?.model || '',
          content: []
        };

        const content = entry.message?.content;
        if (typeof content === 'string') {
          msg.content.push({ type: 'text', text: content });
        } else if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'text') {
              msg.content.push({ type: 'text', text: block.text });
            } else if (block.type === 'tool_use') {
              if (block.name === 'AskUserQuestion') questionIds.add(block.id);
              msg.content.push({
                type: 'tool_use',
                id: block.id,
                name: block.name,
                input: block.input
              });
            } else if (block.type === 'tool_result') {
              let resultText = '';
              if (typeof block.content === 'string') {
                resultText = block.content.slice(0, 2000);
              } else if (Array.isArray(block.content)) {
                resultText = block.content
                  .filter(c => c.type === 'text')
                  .map(c => c.text)
                  .join('\n')
                  .slice(0, 2000);
              }
              const tr = toolResultBlock(block, resultText, entry.toolUseResult, questionIds);
              if (entry.toolUseResult?.agentId) {
                tr.agentId = entry.toolUseResult.agentId;
                tr.agentType = entry.toolUseResult.agentType || '';
              }
              msg.content.push(tr);
            } else if (block.type === 'thinking') {
              // skip thinking blocks
            }
          }
        }

        if (msg.content.length > 0) {
          messages.push(msg);
        }
      }
      // A message sent while claude works reaches it mid-turn and is logged as a queued_command
      // attachment, not as a user entry.
      const att = entry.type === 'attachment' && entry.attachment;
      if (att && att.type === 'queued_command' && att.commandMode === 'prompt' && typeof att.prompt === 'string' && att.prompt.trim()) {
        messages.push({
          role: 'user',
          timestamp: entry.timestamp || att.timestamp,
          gitBranch: entry.gitBranch || '',
          model: '',
          content: [{ type: 'text', text: att.prompt }]
        });
      }
    } catch (_) { /* malformed JSONL line, skip */ }
  }

  messages.reverse();
  const offset = parseInt(req.query.offset) || 0;
  const limit = parseInt(req.query.limit) || 20;
  const page = messages.slice(offset, offset + limit);

  const meta = scanSession(filePath);
  const gitBranches = meta ? meta.gitBranches : [];
  const lastGitBranch = gitBranches.length ? gitBranches[gitBranches.length - 1] : '';
  const usage = getSessionUsage(req.params.slug, sessionId);
  const customTitle = meta ? (meta.customTitle || meta.summaryTitle) : '';
  planCache.set(sessionId, hasPlan);

  const gitBranch = gitBranches[0] || '';
  const activeList = listAllActiveSessions();
  const isActive = activeList.some(s => s.sessionId === sessionId && s.slug === req.params.slug);
  const archivedIds = getArchivedIds(req.params.slug);
  const stats = {
    messageCount: userMessageCount,
    summary: customTitle || indexSummary || firstPrompt.slice(0, 80) || '',
    firstPrompt,
    created,
    gitBranch,
    gitBranches,
    lastGitBranch,
    isSidechain,
    hasPlan,
    remoteControlled: !!meta?.remoteControlled,
    active: isActive,
    archived: archivedIds.has(sessionId),
  };
  if (usage) {
    stats.tokens = usage.totals;
    stats.cost = (usage.cost && typeof usage.cost.total === 'number') ? usage.cost.total : 0;
    stats.models = Object.keys(usage.byModel || {});
    stats.modelCosts = Object.fromEntries(
      Object.entries(usage.byModel || {}).map(([m, t]) => [m, calcCost(t, m)])
    );
  }

  res.json({ messages: page, total: messages.length, hasMore: offset + limit < messages.length, stats });
}));

router.get('/:slug/sessions/:sessionId/activity', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const filePath = path.join(dir, sessionId + '.jsonl');
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Session not found' });

  const items = collectFromJsonl(filePath, null);

  const sessionSubDir = path.join(dir, sessionId);
  if (fs.existsSync(sessionSubDir)) {
    items.push(...collectFromDir(sessionSubDir, 500));
  }

  items.sort((a, b) => {
    if (!a.timestamp && !b.timestamp) return 0;
    if (!a.timestamp) return 1;
    if (!b.timestamp) return -1;
    return new Date(a.timestamp) - new Date(b.timestamp);
  });

  const byCategory = { agent: 0, web: 0, shell: 0, file: 0, other: 0 };
  for (const item of items) byCategory[item.category]++;

  res.json({ items, stats: { total: items.length, byCategory } });
}));

router.get('/:slug/sessions/:sessionId/download', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const filePath = path.join(dir, sessionId + '.jsonl');
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Session not found' });

  res.setHeader('Content-Type', 'application/x-ndjson');
  res.setHeader('Content-Disposition', `attachment; filename="${sessionId}.jsonl"`);
  res.send(fs.readFileSync(filePath));
}));

router.get('/:slug/sessions/:sessionId/subagents/:agentId', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionDir = safeJoin(dir, req.params.sessionId);
  if (!sessionDir) return res.status(400).json({ error: 'Invalid session ID' });

  const agentId = req.params.agentId;
  if (!/^[a-zA-Z0-9_-]+$/.test(agentId)) {
    return res.status(400).json({ error: 'Invalid agent ID' });
  }

  const filePath = safeJoin(path.join(sessionDir, 'subagents'), 'agent-' + agentId + '.jsonl');
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'Sub-agent session not found' });

  const lines = fs.readFileSync(filePath, 'utf-8').split('\n').filter(Boolean);
  const messages = [];
  const questionIds = new Set();

  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.type !== 'user' && entry.type !== 'assistant') continue;
      const msg = {
        role: entry.type,
        timestamp: entry.timestamp,
        model: entry.message?.model || '',
        content: []
      };
      const content = entry.message?.content;
      if (typeof content === 'string') {
        msg.content.push({ type: 'text', text: content });
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'text') {
            msg.content.push({ type: 'text', text: block.text });
          } else if (block.type === 'tool_use') {
            if (block.name === 'AskUserQuestion') questionIds.add(block.id);
            msg.content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input });
          } else if (block.type === 'tool_result') {
            let resultText = '';
            if (typeof block.content === 'string') {
              resultText = block.content.slice(0, 2000);
            } else if (Array.isArray(block.content)) {
              resultText = block.content.filter(c => c.type === 'text').map(c => c.text).join('\n').slice(0, 2000);
            }
            const tr = toolResultBlock(block, resultText, entry.toolUseResult, questionIds);
            if (entry.toolUseResult?.agentId) {
              tr.agentId = entry.toolUseResult.agentId;
              tr.agentType = entry.toolUseResult.agentType || '';
            }
            msg.content.push(tr);
          }
        }
      }
      if (msg.content.length > 0) messages.push(msg);
    } catch (_) {}
  }

  messages.reverse();
  res.json({ messages });
}));

router.post('/:slug/sessions/new', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const projectPath = decodeSlug(req.params.slug);
  try {
    launchTerminal(projectPath, 'claude');
    activeSessions.registerPendingNew(req.params.slug);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Failed to open terminal: ' + e.message });
  }
}));

router.post('/:slug/sessions/:sessionId/resume', wrapRoute((req, res) => {

  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }
  // It also goes into a terminal command line: session IDs are UUIDs, so allow nothing else.
  if (!/^[\w-]+$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const filePath = path.join(dir, sessionId + '.jsonl');
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Session not found' });

  const projectPath = sessionDir(req.params.slug);
  try {
    terminalServer.disconnectFor(req.params.slug, sessionId, 'Resumed in OS terminal.');
    launchTerminal(projectPath, `claude --resume "${sessionId}"`);
    activeSessions.register(req.params.slug, sessionId, 'os-terminal');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Failed to open terminal: ' + e.message });
  }
}));

router.post('/:slug/sessions/:sessionId/deactivate', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  activeSessions.deactivate(p.slug, p.sessionId);
  terminalServer.disconnectFor(p.slug, p.sessionId, 'Closed by user.');
  res.json({ ok: true });
}));

router.get('/:slug/sessions/:sessionId/input-state', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  res.json({
    state: terminalServer.inputState(p.slug, p.sessionId),
    questions: terminalServer.heldQuestions(p.slug, p.sessionId)
  });
}));

/** GET …/keep-awake — { on } for a session running in a CM terminal, 404 otherwise */
router.get('/:slug/sessions/:sessionId/keep-awake', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  const result = terminalServer.getKeepAwake(p.slug, p.sessionId);
  if (!result) return res.status(404).json({ error: 'This session does not run in a CM terminal' });
  res.json(result);
}));

/** PUT …/keep-awake { on } — keep the PC awake while this session's claude works */
router.put('/:slug/sessions/:sessionId/keep-awake', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  const on = (req.body || {}).on;
  if (typeof on !== 'boolean') return res.status(400).json({ error: 'on must be true or false' });
  const result = terminalServer.setKeepAwake(p.slug, p.sessionId, on);
  if (!result) return res.status(404).json({ error: 'This session does not run in a CM terminal' });
  res.json(result);
}));

/** POST …/question/answer { toolUseId, answers } — answer an AskUserQuestion held by CM's question hook */
router.post('/:slug/sessions/:sessionId/question/answer', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  const { toolUseId, answers } = req.body || {};
  const result = terminalServer.answerQuestion(p.slug, p.sessionId, toolUseId, answers);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true });
}));

/** POST …/question/release { toolUseId } — let claude show the held question in the terminal instead */
router.post('/:slug/sessions/:sessionId/question/release', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  const result = terminalServer.releaseQuestion(p.slug, p.sessionId, (req.body || {}).toolUseId);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true });
}));

router.post('/:slug/sessions/:sessionId/input', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  const text = req.body && req.body.text;
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Message is empty' });
  const result = terminalServer.sendInput(p.slug, p.sessionId, text);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true });
}));

router.post('/:slug/sessions/:sessionId/open-readonly', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  const instanceId = validateInstanceId(req, res);
  if (!instanceId) return;
  activeSessions.registerReadonly(p.slug, p.sessionId, instanceId);
  res.json({ ok: true });
}));

router.post('/:slug/sessions/:sessionId/close-readonly', wrapRoute((req, res) => {
  const p = validateSessionParams(req, res);
  if (!p) return;
  const instanceId = validateInstanceId(req, res);
  if (!instanceId) return;
  activeSessions.deactivateReadonly(p.slug, p.sessionId, instanceId);
  res.json({ ok: true });
}));

router.post('/:slug/sessions/:sessionId/rename', wrapRoute((req, res) => {
  const result = renameSession(req.params.slug, req.params.sessionId, req.body?.title);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true, title: result.title });
}));

router.post('/:slug/sessions/:sessionId/color', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const color = req.body && req.body.color;
  if (color != null && !isValidColor(color)) {
    return res.status(400).json({ error: 'Color must be a #rrggbb hex value or null' });
  }

  setSessionColor(req.params.slug, sessionId, color || null);
  res.json({ ok: true, color: color ? color.toLowerCase() : null });
}));

router.post('/:slug/sessions/:sessionId/archive', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  if (!fs.existsSync(path.join(dir, sessionId + '.jsonl'))) {
    return res.status(404).json({ error: 'Session not found' });
  }

  archiveSession(req.params.slug, sessionId);
  res.json({ ok: true });
}));

router.post('/:slug/sessions/:sessionId/unarchive', wrapRoute((req, res) => {
  const dir = safeSlug(req.params.slug);
  if (!dir) return res.status(400).json({ error: 'Invalid slug' });

  const sessionId = req.params.sessionId;
  if (sessionId.includes('..') || sessionId.includes('/') || sessionId.includes('\\')) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  unarchiveSession(req.params.slug, sessionId);
  res.json({ ok: true });
}));

module.exports = router;

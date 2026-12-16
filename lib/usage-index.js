const fs = require('fs');
const path = require('path');
const { PROJECTS_DIR, USAGE_DB } = require('./paths');
const { readJson, writeDataJson, safeJoin } = require('./file-helpers');
const { parentSlug } = require('./slug');
const { getCurrentPricing, resolveModelPrice, FALLBACK_PRICING } = require('./pricing');

function resolveModel(model) {
  // Token counts are tracked for any real model name, whether or not it can currently be
  // priced — getPricing() below falls back to a default rate rather than losing the tokens
  // when a model (e.g. one newer than the last pricing fetch) isn't in the pricing map yet.
  if (!model || model === '<synthetic>') return null;
  return model;
}

function getPricing(model, pricing) {
  return resolveModelPrice(model, pricing || getCurrentPricing()) || FALLBACK_PRICING['claude-sonnet-4-6'];
}

function getModelPricingMap() {
  return getCurrentPricing();
}

function calcCost(tokens, model, pricing) {
  const r = getPricing(model, pricing);
  const input = (tokens.input_tokens || 0) * r.input / 1_000_000;
  const output = (tokens.output_tokens || 0) * r.output / 1_000_000;
  const cache_write = (tokens.cache_creation_input_tokens || 0) * r.cache_write / 1_000_000;
  const cache_read = (tokens.cache_read_input_tokens || 0) * r.cache_read / 1_000_000;
  return { input, output, cache_write, cache_read, total: input + output + cache_write + cache_read };
}

function calcCostMultiModel(byModel, pricing) {
  pricing = pricing || getCurrentPricing();
  let total = { input: 0, output: 0, cache_write: 0, cache_read: 0, total: 0 };
  for (const [model, tokens] of Object.entries(byModel)) {
    const c = calcCost(tokens, model, pricing);
    total.input += c.input;
    total.output += c.output;
    total.cache_write += c.cache_write;
    total.cache_read += c.cache_read;
    total.total += c.total;
  }
  return total;
}

function addTokens(target, usage) {
  target.input_tokens = (target.input_tokens || 0) + (usage.input_tokens || 0);
  target.output_tokens = (target.output_tokens || 0) + (usage.output_tokens || 0);
  target.cache_creation_input_tokens = (target.cache_creation_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  target.cache_read_input_tokens = (target.cache_read_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
}

function emptyTokens() {
  return { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
}

const TASK_ID_RE = /<task-id>([^<]+)<\/task-id>/;
const SUBAGENT_TOKENS_RE = /<subagent_tokens>(\d+)<\/subagent_tokens>/;

/** "2026-10-03T14" for a timestamp, in UTC like the hourly buckets; '' when there is none. */
function utcHourKey(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (isNaN(d)) return '';
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0') + 'T' + String(d.getUTCHours()).padStart(2, '0');
}

/** "2026-10-03T14:05" for a timestamp, in UTC like utcHourKey; '' when there is none. */
function utcMinuteKey(timestamp) {
  const hour = utcHourKey(timestamp);
  if (!hour) return '';
  return hour + ':' + String(new Date(timestamp).getUTCMinutes()).padStart(2, '0');
}

function bucketByDay(byModel, daily, hourly, model, timestamp, usage, minutely) {
  const d = timestamp ? new Date(timestamp) : null;
  const day = d ? d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0') : '';
  if (day) {
    if (!daily[day]) daily[day] = {};
    if (!daily[day][model]) daily[day][model] = emptyTokens();
    addTokens(daily[day][model], usage);
  }
  const hour = day ? day + 'T' + String(d.getUTCHours()).padStart(2, '0') : '';
  if (hour) {
    if (!hourly[hour]) hourly[hour] = {};
    if (!hourly[hour][model]) hourly[hour][model] = emptyTokens();
    addTokens(hourly[hour][model], usage);
  }
  // Minute buckets let a time-of-day filter (e.g. from 23:45) cut inside an hour.
  const minute = utcMinuteKey(timestamp);
  if (minute) {
    if (!minutely[minute]) minutely[minute] = {};
    if (!minutely[minute][model]) minutely[minute][model] = emptyTokens();
    addTokens(minutely[minute][model], usage);
  }
}

/** Sub-agent transcripts Claude Code writes beside the session: <sessionId>/subagents/agent-<agentId>.jsonl. */
function subagentFiles(filePath) {
  const dir = path.join(filePath.replace(/\.jsonl$/, ''), 'subagents');
  let names;
  try { names = fs.readdirSync(dir).filter(f => f.startsWith('agent-') && f.endsWith('.jsonl')); }
  catch (_) { return []; }
  return names.map(f => ({ agentId: f.slice('agent-'.length, -'.jsonl'.length), filePath: path.join(dir, f) }));
}

function parseSessionUsage(filePath) {
  const byModel = {};
  const daily = {};
  const hourly = {};
  const minutely = {};
  // API requests per UTC hour key (main-thread assistant turns only; sub-agent totals have no
  // request count), so efficiency can be measured as tokens per request.
  const hourlyRequests = {};
  const seenRequests = new Set();
  const agentModels = {};
  const agentNotifications = {};

  const lines = fs.readFileSync(filePath, 'utf-8').split('\n').filter(Boolean);
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);

      if (entry.type === 'assistant' && entry.message?.usage) {
        if (entry.requestId && seenRequests.has(entry.requestId)) continue;
        if (entry.requestId) seenRequests.add(entry.requestId);
        const usage = entry.message.usage;
        const model = resolveModel(entry.message.model);
        if (!model) continue;

        if (!byModel[model]) byModel[model] = emptyTokens();
        addTokens(byModel[model], usage);
        bucketByDay(byModel, daily, hourly, model, entry.timestamp, usage, minutely);
        const hourKey = utcHourKey(entry.timestamp);
        if (hourKey) hourlyRequests[hourKey] = (hourlyRequests[hourKey] || 0) + 1;
        continue;
      }

      if (entry.toolUseResult?.agentId && entry.toolUseResult?.resolvedModel) {
        agentModels[entry.toolUseResult.agentId] = entry.toolUseResult.resolvedModel;
        continue;
      }

      // The task-notification payload's shape has varied across Claude Code versions: an
      // 'attachment' entry with a commandMode, a 'queue-operation' entry, or a plain 'user'
      // message whose content is a raw string. Rather than track each shape, scan every
      // plausible string field for the marker text - duplicates across shapes for the same
      // event carry identical values, and taking the max per agentId below is idempotent.
      const candidates = [
        entry.attachment?.prompt,
        typeof entry.content === 'string' ? entry.content : null,
        typeof entry.message?.content === 'string' ? entry.message.content : null
      ];
      for (const text of candidates) {
        if (!text || !text.includes('<task-notification')) continue;
        const taskId = text.match(TASK_ID_RE)?.[1];
        const tokens = text.match(SUBAGENT_TOKENS_RE)?.[1];
        if (taskId && tokens) {
          const count = parseInt(tokens, 10);
          const prev = agentNotifications[taskId];
          if (!prev || count > prev.tokens) {
            agentNotifications[taskId] = { tokens: count, timestamp: entry.timestamp };
          }
        }
      }
    } catch (_) {}
  }

  // Sub-agent runs don't appear as assistant turns in the parent transcript. When the sub-agent's
  // own transcript exists, count its assistant turns with their real input/output/cache split.
  const agentsWithTranscript = new Set();
  for (const sub of subagentFiles(filePath)) {
    agentsWithTranscript.add(sub.agentId);
    const subLines = fs.readFileSync(sub.filePath, 'utf-8').split('\n').filter(Boolean);
    for (const line of subLines) {
      try {
        const entry = JSON.parse(line);
        if (entry.type !== 'assistant' || !entry.message?.usage) continue;
        if (entry.requestId && seenRequests.has(entry.requestId)) continue;
        if (entry.requestId) seenRequests.add(entry.requestId);
        const model = resolveModel(entry.message.model);
        if (!model) continue;
        if (!byModel[model]) byModel[model] = emptyTokens();
        addTokens(byModel[model], entry.message.usage);
        bucketByDay(byModel, daily, hourly, model, entry.timestamp, entry.message.usage, minutely);
      } catch (_) {}
    }
  }

  // Without a sub-agent transcript, attribute the lump-sum total from its task-notification to
  // the model that agent resolved to; the notification carries no input/output/cache split, so
  // it's counted as output_tokens (an approximation, not a precise breakdown).
  for (const [agentId, notification] of Object.entries(agentNotifications)) {
    if (agentsWithTranscript.has(agentId)) continue;
    const model = resolveModel(agentModels[agentId]);
    if (!model) continue;

    const usage = emptyTokens();
    usage.output_tokens = notification.tokens;

    if (!byModel[model]) byModel[model] = emptyTokens();
    addTokens(byModel[model], usage);
    bucketByDay(byModel, daily, hourly, model, notification.timestamp, usage, minutely);
  }

  const totals = emptyTokens();
  for (const t of Object.values(byModel)) addTokens(totals, t);

  return { totals, byModel, daily, hourly, minutely, hourlyRequests };
}

// The index lives in memory once loaded, so a request doesn't re-read and re-parse the whole
// usage-index.json; the file is only rewritten when an entry actually changed.
let memIndex = null;
// True while memIndex holds changes the file doesn't have yet, so a failed write is retried.
let unsaved = false;

function loadIndex() {
  if (!memIndex) {
    memIndex = readJson(USAGE_DB, { version: 10, sessions: {} });
    if (!memIndex.sessions) memIndex.sessions = {};
  }
  return memIndex;
}

function saveIndex(index) {
  unsaved = true;
  writeDataJson(USAGE_DB, index);
  unsaved = false;
}

function listProjectSlugs() {
  try { return fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); }
  catch (_) { return null; }
}

/** Drops entries of `slugs` whose session key was not seen. Returns true when any was dropped. */
function dropUnseen(index, slugs, seen) {
  let changed = false;
  for (const [key, entry] of Object.entries(index.sessions)) {
    if (slugs.has(entry.slug) && !seen.has(key)) { delete index.sessions[key]; changed = true; }
  }
  return changed;
}

function buildIndex() {
  const index = loadIndex();
  const forceReindex = index.version !== 10;

  const slugs = listProjectSlugs();
  if (!slugs) return index;

  const seen = new Set();
  let changed = forceReindex;
  for (const slug of slugs) if (refreshProject(index, slug, forceReindex, seen)) changed = true;

  for (const key of Object.keys(index.sessions)) {
    if (!seen.has(key)) { delete index.sessions[key]; changed = true; }
  }

  index.version = 10;
  if (changed || unsaved) saveIndex(index);
  return index;
}

/**
 * Brings one project's entries in `index` up to date, adding each session key found to `seen`.
 * Returns true when an entry was added or re-parsed.
 */
function refreshProject(index, slug, forceReindex, seen) {
  // The slug can come from a request: only a plain folder name directly under PROJECTS_DIR.
  const projectDir = safeJoin(PROJECTS_DIR, slug);
  if (!projectDir) return false;
  let files;
  try { files = fs.readdirSync(projectDir).filter(f => f.endsWith('.jsonl')); }
  catch (_) { return false; }

  let changed = false;
  for (const f of files) {
    const sessionId = f.replace('.jsonl', '');
    const key = slug + '/' + sessionId;
    seen.add(key);

    const filePath = path.join(projectDir, f);
    let mtime;
    try {
      // Sub-agent transcripts change after the parent file, so they also invalidate the entry.
      mtime = fs.statSync(filePath).mtimeMs;
      for (const sub of subagentFiles(filePath)) mtime = Math.max(mtime, fs.statSync(sub.filePath).mtimeMs);
    }
    catch (_) { continue; }

    if (!forceReindex && index.sessions[key] && index.sessions[key].mtime === mtime) continue;

    const { totals, byModel, daily, hourly, minutely, hourlyRequests } = parseSessionUsage(filePath);
    index.sessions[key] = { mtime, slug, sessionId, totals, byModel, daily, hourly, minutely, hourlyRequests };
    changed = true;
  }
  return changed;
}

/** Refreshes only `slugs`' entries, leaving every other project's as stored. */
function refreshSlugs(slugs) {
  const index = loadIndex();
  if (index.version !== 10) return buildIndex();

  const seen = new Set();
  let changed = false;
  for (const slug of slugs) if (refreshProject(index, slug, false, seen)) changed = true;
  if (dropUnseen(index, new Set(slugs), seen)) changed = true;

  if (changed || unsaved) saveIndex(index);
  return index;
}

/**
 * Like buildIndex, but only refreshes one project's entries — so a single project's session list
 * doesn't walk and re-parse every project.
 */
function buildProjectIndex(slug) {
  return refreshSlugs([slug]);
}

/**
 * Index with `slug` and its Claude worktree folders brought up to date (every folder whose
 * parentSlug is `slug`); other projects are left as stored. Folders that are gone are dropped.
 */
function getProjectIndex(slug) {
  const index = loadIndex();
  if (index.version !== 10) return buildIndex();
  const dirs = listProjectSlugs() || [];
  const slugs = new Set(dirs.filter(d => d === slug || parentSlug(d) === slug));
  // Indexed worktree folders that no longer exist: their sessions are gone too.
  for (const entry of Object.values(index.sessions)) {
    if (entry.slug === slug || parentSlug(entry.slug) === slug) slugs.add(entry.slug);
  }
  return refreshSlugs([...slugs]);
}

function getSessionUsage(slug, sessionId) {
  const index = buildProjectIndex(slug);
  const entry = index.sessions[slug + '/' + sessionId];
  if (!entry) return null;
  return { totals: entry.totals, byModel: entry.byModel, cost: calcCostMultiModel(entry.byModel || {}) };
}

function getProjectUsageMap(slug) {
  const index = buildProjectIndex(slug);
  const map = {};
  for (const [key, entry] of Object.entries(index.sessions)) {
    if (entry.slug === slug) {
      map[entry.sessionId] = {
        totals: entry.totals,
        byModel: entry.byModel,
        cost: calcCostMultiModel(entry.byModel || {}).total
      };
    }
  }
  return map;
}

function removeSessionFromIndex(slug, sessionId) {
  const index = loadIndex();
  const key = slug + '/' + sessionId;
  if (index.sessions[key]) {
    delete index.sessions[key];
    saveIndex(index);
  }
}

module.exports = { getModelPricingMap, calcCost, calcCostMultiModel, addTokens, emptyTokens, buildIndex, getProjectIndex, getSessionUsage, getProjectUsageMap, removeSessionFromIndex, parseSessionUsage };

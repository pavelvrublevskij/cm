const path = require('path');
const fs = require('fs');

/**
 * Decode a Claude project slug back to a filesystem path.
 * Windows: C--Users-Name-code -> C:\Users\Name\code
 * Linux/Mac: -home-user-code -> /home/user/code (the leading dash is the root slash)
 */
// decodeSlug walks the filesystem per path segment and runs for every project on every list
// request, so results are reused briefly. Short TTL keeps renames/moves on disk picked up.
const DECODE_TTL_MS = 30000;
const decodeCache = new Map();

function decodeSlug(slug) {
  const hit = decodeCache.get(slug);
  if (hit && Date.now() - hit.at < DECODE_TTL_MS) return hit.path;
  const decoded = decodeSlugUncached(slug);
  decodeCache.set(slug, { path: decoded, at: Date.now() });
  return decoded;
}

function decodeSlugUncached(slug) {
  const winMatch = slug.match(/^([A-Za-z])--(.*)/i);
  if (winMatch) {
    return resolveSlugParts(winMatch[1] + ':\\', winMatch[2].split('-'), 0);
  }
  // Claude Code encodes the leading "/" of an absolute macOS/Linux path as "-" too
  // (/Users/name/code -> -Users-name-code). Left in, it splits into an empty first segment that
  // matches no directory, so every real project resolved to a bogus /-Users-name-code.
  return resolveSlugParts('/', slug.replace(/^-/, '').split('-'), 0);
}

/**
 * Greedily matches the LONGEST run of remaining segments against a real directory entry before
 * falling back to a shorter one. Two sibling directories where one name is a hyphen-bounded prefix
 * of the other (e.g. "main-repo" and "main-repo-hotfix" — the default git-worktree naming pattern)
 * would otherwise resolve to the shorter one first and strand the rest as a bogus nested path.
 */
function resolveSlugParts(resolved, parts, index) {
  if (index >= parts.length) return resolved;

  // One listing per level, reused across every candidate length — decodeSlug runs for every project
  // on every project-list request, so re-reading the directory per candidate would be O(segments²)
  // syscalls on a deep path.
  const names = subdirNames(resolved);
  for (let end = parts.length; end > index; end--) {
    const candidate = parts.slice(index, end).join('-');
    const match = matchName(names, candidate);
    if (match) return resolveSlugParts(path.join(resolved, match), parts, end);
  }

  // Nothing on disk matches any combination of the remaining segments (e.g. the directory was
  // moved or deleted since the project was registered) — fall back to one literal joined segment.
  return path.join(resolved, parts.slice(index).join('-'));
}

/**
 * Names of the directories directly inside `dir`, or [] when it can't be read. Symlinks are
 * resolved rather than skipped: a Dirent reports a symlink as a link, not a directory, and project
 * paths legitimately run through symlinked folders.
 */
function subdirNames(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }

  return entries
    .filter(d => d.isDirectory() || (d.isSymbolicLink() && isDirectory(path.join(dir, d.name))))
    .map(d => d.name);
}

function isDirectory(fullPath) {
  try { return fs.statSync(fullPath).isDirectory(); } catch (_) { return false; }
}

/** Match a slug segment to a directory name, accounting for . _ and whitespace -> - encoding. */
function matchName(names, slug) {
  if (names.includes(slug)) return slug;
  return names.find(n => n.replace(/[._]/g, '-').replace(/\s/g, '-') === slug) || null;
}

/**
 * Slug of the project a Claude worktree session belongs to. A worktree at
 * <project>/.claude/worktrees/<name> gets its own slug, <project-slug>--claude-worktrees-<name>;
 * read from the slug alone so its sessions stay with the project after the worktree is removed.
 */
function parentSlug(slug) {
  const i = slug.indexOf('--claude-worktrees-');
  return i > 0 ? slug.slice(0, i) : slug;
}

/**
 * Directory to run claude in for a project's session. A removed Claude worktree's folder is gone,
 * so its sessions run in the project it was made from — `claude --resume <id>` still finds them.
 */
function sessionDir(slug) {
  const dir = decodeSlug(slug);
  const parent = parentSlug(slug);
  if (parent === slug || isDirectory(dir)) return dir;
  return decodeSlug(parent);
}

module.exports = { decodeSlug, parentSlug, sessionDir, _clearDecodeCache() { decodeCache.clear(); } };

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { decodeSlug, sessionDir } = require('../lib/slug');

const TMP_BASE = path.join(__dirname, 'tmp', `slug-test-${process.pid}`);

function mkTmpRoot(name) {
  const dir = path.join(TMP_BASE, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('decodeSlug resolves underscores in directory names, not just dots', () => {
  const root = mkTmpRoot('underscore');
  const projectDir = path.join(root, 'my_project');
  fs.mkdirSync(projectDir, { recursive: true });

  const isWin = process.platform === 'win32';
  const slug = isWin
    ? `${root[0].toUpperCase()}--${root.slice(3).replace(/[\\/]/g, '-')}-my-project`
    : `${root.replace(/^\//, '').replace(/\//g, '-')}-my-project`;

  const resolved = decodeSlug(slug);
  assert.strictEqual(path.resolve(resolved), path.resolve(projectDir));
});

test('decodeSlug still resolves dots in directory names', () => {
  const root = mkTmpRoot('dot');
  const projectDir = path.join(root, 'my.project');
  fs.mkdirSync(projectDir, { recursive: true });

  const isWin = process.platform === 'win32';
  const slug = isWin
    ? `${root[0].toUpperCase()}--${root.slice(3).replace(/[\\/]/g, '-')}-my-project`
    : `${root.replace(/^\//, '').replace(/\//g, '-')}-my-project`;

  const resolved = decodeSlug(slug);
  assert.strictEqual(path.resolve(resolved), path.resolve(projectDir));
});

test('decodeSlug resolves real macOS/Linux slugs, which keep the root slash as a leading dash', { skip: process.platform === 'win32' }, () => {
  // Claude Code turns /Users/first.last/Documents/my-project into -Users-first-last-Documents-my-project.
  const root = mkTmpRoot('leading-dash');
  const projectDir = path.join(root, 'first.last', 'Documents', 'my-project');
  fs.mkdirSync(projectDir, { recursive: true });
  const slug = path.resolve(projectDir).replace(/[/._]/g, '-');
  assert.ok(slug.startsWith('-'));

  assert.strictEqual(path.resolve(decodeSlug(slug)), path.resolve(projectDir));
  assert.strictEqual(path.resolve(sessionDir(slug)), path.resolve(projectDir));
});

test('decodeSlug prefers the longest matching sibling when one directory name prefixes another', () => {
  // The default git-worktree naming convention is "<repo>-<branch>", so "main-repo" and
  // "main-repo-hotfix" commonly exist side by side. A greedy-shortest match would commit to
  // "main-repo" first and strand "hotfix" as a bogus nested path.
  const root = mkTmpRoot('prefix-collision');
  const repoDir = path.join(root, 'main-repo');
  const worktreeDir = path.join(root, 'main-repo-hotfix');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(worktreeDir, { recursive: true });

  const isWin = process.platform === 'win32';
  const toSlug = full => isWin
    ? `${full[0].toUpperCase()}--${full.slice(3).replace(/[\\/]/g, '-')}`
    : full.replace(/^\//, '').replace(/\//g, '-');

  assert.strictEqual(path.resolve(decodeSlug(toSlug(repoDir))), path.resolve(repoDir));
  assert.strictEqual(path.resolve(decodeSlug(toSlug(worktreeDir))), path.resolve(worktreeDir));
});

test('decodeSlug resolves a path running through a symlinked directory', () => {
  // A Dirent reports a symlink as a link, never as a directory, so a listing that filters on
  // isDirectory() alone would fail to match here — and project paths legitimately run through
  // symlinked folders (see lib/project-grouping.js).
  const root = mkTmpRoot('symlinked');
  const real = path.join(root, 'real-target');
  fs.mkdirSync(path.join(real, 'inner'), { recursive: true });
  const link = path.join(root, 'via-link');
  try {
    fs.symlinkSync(real, link, 'junction');
  } catch (_) {
    return;   // symlink creation can need elevated privileges; skip where unavailable
  }

  const isWin = process.platform === 'win32';
  const target = path.join(link, 'inner');
  const slug = isWin
    ? `${target[0].toUpperCase()}--${target.slice(3).replace(/[\\/]/g, '-')}`
    : target.replace(/^\//, '').replace(/\//g, '-');

  assert.strictEqual(path.resolve(decodeSlug(slug)), path.resolve(target));
});

function slugFor(dir) {
  return process.platform === 'win32'
    ? `${dir[0].toUpperCase()}--${dir.slice(3).replace(/[\\/._]/g, '-')}`
    : dir.replace(/^\//, '').replace(/[/._]/g, '-');
}

test('sessionDir runs a removed worktree\'s sessions in its project, and keeps a live worktree', () => {
  const project = mkTmpRoot('wtproj');
  const live = path.join(project, '.claude', 'worktrees', 'cm-live');
  fs.mkdirSync(live, { recursive: true });
  const slug = slugFor(project);

  assert.strictEqual(path.resolve(sessionDir(slug)), path.resolve(project));
  assert.strictEqual(path.resolve(sessionDir(slug + '--claude-worktrees-cm-live')), path.resolve(live));
  assert.strictEqual(path.resolve(sessionDir(slug + '--claude-worktrees-cm-gone')), path.resolve(project));
});

after(() => {
  fs.rmSync(TMP_BASE, { recursive: true, force: true });
});

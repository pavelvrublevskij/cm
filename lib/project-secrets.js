const fs = require('fs');
const { PROJECT_SECRETS_FILE } = require('./paths');
const { readJson, safeDataWrite, safeSlug, isSafeKey } = require('./file-helpers');

// Per-project secrets (API keys) as { project slug: { NAME: value } } in CM's data folder, never in
// the project. Values only leave this module as the environment of a Task Board remote run; the API
// lists their names only.

const NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
const MAX_NAME = 100;
const MAX_VALUE = 10000;
const MAX_SECRETS = 50;
// Variables claude, its shell or CM itself rely on: a secret must not replace them.
const RESERVED = ['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SHELL', 'TERM',
  'TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'USER', 'USERNAME', 'LANG'];
const RESERVED_PREFIXES = ['NODE_', 'NPM_', 'CLAUDE', 'ANTHROPIC_', 'CM_', 'LC_'];
const reserved = name => RESERVED.includes(name) || RESERVED_PREFIXES.some(p => name.startsWith(p));

function validProject(project) {
  return typeof project === 'string' && project !== '' && isSafeKey(project) && !!safeSlug(project);
}

/** Only the user may read the file: it holds API keys in plain text. */
function writeAll(all) {
  const file = safeDataWrite(PROJECT_SECRETS_FILE);
  fs.writeFileSync(file, JSON.stringify(all, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function readAll() {
  const all = readJson(PROJECT_SECRETS_FILE, {});
  return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
}

function secretsOf(all, project) {
  const own = Object.prototype.hasOwnProperty.call(all, project) ? all[project] : null;
  return own && typeof own === 'object' ? own : {};
}

/** Names of the project's secrets, sorted. */
function names(project) {
  if (!validProject(project)) return [];
  return Object.keys(secretsOf(readAll(), project)).sort();
}

/** Add or replace one secret. Returns { names } or { error }. */
function setSecret(project, name, value) {
  if (!validProject(project)) return { error: 'invalid project' };
  name = String(name || '').trim();
  if (!NAME_RE.test(name) || name.length > MAX_NAME) return { error: 'name must be upper-case letters, digits and _, not starting with a digit' };
  if (reserved(name)) return { error: `${name} is a system or CM variable; choose another name` };
  if (typeof value !== 'string' || value === '') return { error: 'value is required' };
  if (value.length > MAX_VALUE) return { error: 'value is too long' };
  const all = readAll();
  const own = Object.assign({}, secretsOf(all, project));
  if (!Object.prototype.hasOwnProperty.call(own, name) && Object.keys(own).length >= MAX_SECRETS) return { error: `at most ${MAX_SECRETS} secrets per project` };
  own[name] = value;
  all[project] = own;
  writeAll(all);
  return { names: Object.keys(own).sort() };
}

/** Remove one secret. Returns { names }, { notFound } or { error }. */
function deleteSecret(project, name) {
  if (!validProject(project)) return { error: 'invalid project' };
  const all = readAll();
  const own = Object.assign({}, secretsOf(all, project));
  if (!Object.prototype.hasOwnProperty.call(own, name)) return { notFound: true };
  delete own[name];
  if (Object.keys(own).length) all[project] = own;
  else delete all[project];
  writeAll(all);
  return { names: Object.keys(own).sort() };
}

/** The project's secrets as environment variables, for a remote run's claude. */
function envFor(project) {
  if (!validProject(project)) return {};
  return Object.assign({}, secretsOf(readAll(), project));
}

module.exports = { NAME_RE, names, setSecret, deleteSecret, envFor };

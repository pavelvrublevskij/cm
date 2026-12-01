const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const request = require('supertest');
const { app, paths } = require('./helpers/app');
const secrets = require('../lib/project-secrets');

const SLUG = 'C--work-secret-proj';
const url = (name = '') => '/api/project-secrets/' + SLUG + (name ? '/' + name : '');

beforeEach(() => fs.rmSync(paths.PROJECT_SECRETS_FILE, { force: true }));

test('secrets are kept in CM\'s data folder; the API lists names only, never values', async () => {
  assert.deepStrictEqual((await request(app).get(url())).body, { names: [] });
  let res = await request(app).put(url('GITLAB_API_KEY')).send({ value: 'glpat-secret-1' });
  assert.deepStrictEqual(res.body, { names: ['GITLAB_API_KEY'] });
  res = await request(app).put(url('GITHUB_API_KEY')).send({ value: 'ghp-secret-2' });
  assert.deepStrictEqual(res.body, { names: ['GITHUB_API_KEY', 'GITLAB_API_KEY'] });
  res = await request(app).get(url());
  assert.deepStrictEqual(res.body, { names: ['GITHUB_API_KEY', 'GITLAB_API_KEY'] });
  assert.ok(!JSON.stringify(res.body).includes('secret-'), 'no value in the answer');
  assert.ok(path.resolve(paths.PROJECT_SECRETS_FILE).startsWith(path.resolve(paths.DATA_DIR) + path.sep));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(paths.PROJECT_SECRETS_FILE, 'utf-8')),
    { [SLUG]: { GITLAB_API_KEY: 'glpat-secret-1', GITHUB_API_KEY: 'ghp-secret-2' } });
});

test('saving a name again replaces its value; delete removes it', async () => {
  await request(app).put(url('JIRA_API_KEY')).send({ value: 'one' });
  await request(app).put(url('JIRA_API_KEY')).send({ value: 'two' });
  assert.deepStrictEqual(secrets.envFor(SLUG), { JIRA_API_KEY: 'two' });
  const res = await request(app).delete(url('JIRA_API_KEY'));
  assert.deepStrictEqual(res.body, { names: [] });
  assert.strictEqual((await request(app).delete(url('JIRA_API_KEY'))).status, 404);
  assert.deepStrictEqual(secrets.envFor(SLUG), {});
});

test('names must be environment variable names; a value is required', async () => {
  for (const bad of ['lower', '1ABC', 'A-B', '__proto__']) {
    const res = await request(app).put(url(bad)).send({ value: 'x' });
    assert.strictEqual(res.status, 400, bad);
  }
  assert.strictEqual((await request(app).put(url('OK_NAME')).send({ value: '' })).status, 400);
  assert.strictEqual((await request(app).put(url('OK_NAME')).send({})).status, 400);
  assert.strictEqual((await request(app).put('/api/project-secrets/__proto__/OK_NAME').send({ value: 'x' })).status, 400);
  assert.deepStrictEqual((await request(app).get(url())).body, { names: [] });
});

test('each project has its own secrets', async () => {
  await request(app).put(url('A_KEY')).send({ value: 'a' });
  await request(app).put('/api/project-secrets/C--work-other/B_KEY').send({ value: 'b' });
  assert.deepStrictEqual(secrets.envFor(SLUG), { A_KEY: 'a' });
  assert.deepStrictEqual(secrets.envFor('C--work-other'), { B_KEY: 'b' });
});

test('the project settings tab lists secret names with a delete button and an add form, never values', () => {
  const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const context = vm.createContext({ escapeHtml: esc, escapeAttr: esc });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'project-settings-tab.js'), 'utf-8') + '\nglobalThis._PS = ProjectSettings;', context);
  const html = context._PS.secretsHtml(SLUG, ['GITLAB_API_KEY']);
  assert.match(html, /<code>GITLAB_API_KEY<\/code>/);
  assert.match(html, /onclick="ProjectSettings\.deleteSecret\(&quot;C--work-secret-proj&quot;, &quot;GITLAB_API_KEY&quot;\)"/);
  assert.match(html, /type="password" id="proj-secret-value"/);
  assert.match(context._PS.secretsHtml(SLUG, []), /No secrets/);
});

test('system and CM variable names cannot be secrets', async () => {
  for (const name of ['PATH', 'HOME', 'USERPROFILE', 'NODE_OPTIONS', 'ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'CM_BOARD_TOKEN']) {
    const res = await request(app).put(url(name)).send({ value: 'x' });
    assert.deepStrictEqual([res.status, res.body.error], [400, `${name} is a system or CM variable; choose another name`]);
  }
});

test('the secrets file is readable by its owner only', { skip: process.platform === 'win32' }, async () => {
  await request(app).put(url('A_KEY')).send({ value: 'a' });
  assert.strictEqual(fs.statSync(paths.PROJECT_SECRETS_FILE).mode & 0o777, 0o600);
});

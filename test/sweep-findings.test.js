'use strict';
// Each of these was found by running the plugin against many real repositories.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { project, tools, readRules } = require('./helpers');
const { makeScrubber } = require('../solution/lib/scrub');

const env = (text, files = {}) => {
  const p = project({ '.env': text, '.gitignore': '.env\n', ...files });
  return { p, s: makeScrubber(p.root, {}) };
};

test('PWD, drivers and placeholder words in .env do not blank out paths and prose', () => {
  const { s } = env('PWD=/src\nDB_CONNECTION=mysql\nDB_PASSWORD=password\nDB_USERNAME=root\nAPI_KEY=port\n',
    { 'src/src/passwords.php': 'x', 'src/mysql/report.js': 'x' });
  for (const t of ['src/src/passwords.php', 'src/mysql/report.js', 'Reset the password for the root report', 'src/mysql/**']) assert.equal(s.text(t), t);
});

test('a secret that is also a word in a real file path keeps the path, and is still removed from prose', () => {
  const { s } = env('SERVICE_TOKEN=billingsecret\n', { 'src/billingsecret/client.py': 'x' });
  assert.equal(s.text('Leave src/billingsecret/client.py alone'), 'Leave src/billingsecret/client.py alone');
  assert.equal(s.text('src/billingsecret/**'), 'src/billingsecret/**');
  assert.equal(s.text('the token billingsecret expired'), 'the token [redacted] expired');
});

test('multi-line keys, short numeric passwords, *_PASS and .envrc values are removed', () => {
  const body = 'MIIBIjANBgkqhkiGabcdefgh';
  const { p } = env(`JWT_KEY="-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----"\nVTU_PASSWORD=4821\nDB_PASS=hunt3r\n`);
  p.write('.envrc', 'export DEPLOY_TOKEN=quartz-9-lamp\n');
  const s = makeScrubber(p.root, {});
  for (const v of [body, '4821', 'hunt3r', 'quartz-9-lamp']) assert.ok(!s.text(`use ${v} now`).includes(v), v);
});

for (const target of ['dev', 'develop', 'staging', 'feature/current']) {
  test(`merging into ${target} ends the rule`, () => {
    const p = project();
    p.git('checkout', '-qb', target);
    p.git('checkout', '-qb', 'work');
    p.write('w.txt', 'w\n');
    p.commit('work');
    p.git('checkout', '-q', target);
    tools.remember(p.root, { statement: 'Wait for work', ends_when: { type: 'branch_merged', value: 'work' } });
    p.git('merge', '-q', '--no-ff', 'work', '-m', 'merge');
    p.hook('SessionStart', {}, 's2');
    assert.equal(readRules(p.root)[0].status, 'expired');
  });
}

test('a deleted empty file is stale, not "renamed" to another empty file', () => {
  const p = project({ 'a/__init__.py': '', 'b/__init__.py': '' });
  tools.remember(p.root, { statement: 'Keep package a empty', paths: ['a/__init__.py'] });
  fs.rmSync(path.join(p.root, 'a/__init__.py'));
  p.hook('SessionStart', {}, 's2');
  assert.equal(readRules(p.root)[0].status, 'stale');
});

test('a rename that changes the extension is followed', () => {
  const p = project({ 'src/helper.js': 'export const helper = () => "a reasonably long line of code";\n' });
  tools.remember(p.root, { statement: 'Keep the helper pure', paths: ['src/helper.js'] });
  fs.renameSync(path.join(p.root, 'src/helper.js'), path.join(p.root, 'src/helper.mjs'));
  p.hook('SessionStart', {}, 's2');
  assert.deepEqual(readRules(p.root)[0].scope.paths, ['src/helper.mjs']);
});

test('pnpm flags and binaries are not missing scripts', () => {
  const p = project({ 'CLAUDE.md': '- `pnpm --filter web build`, `pnpm turbo lint`, `pnpm run --silent x`, `npm run nope`.\n', 'package.json': '{"scripts":{}}' });
  const { staleReferences } = require('../solution/lib/instructions');
  assert.deepEqual(staleReferences(p.root).map((s) => s.ref), ['npm run nope']);
});

test('checks stay fast with large watched files', () => {
  const p = project({ 'data/big.csv': 'a,b,c\n'.repeat(3e6) });
  tools.remember(p.root, { statement: 'Do not reorder the columns', paths: ['data/**'] });
  const t = Date.now();
  for (let i = 0; i < 3; i++) p.hook('UserPromptSubmit', { prompt: 'hello' });
  assert.ok((Date.now() - t) / 3 < 400, `${(Date.now() - t) / 3}ms per prompt`);
});

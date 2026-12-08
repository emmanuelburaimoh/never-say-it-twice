'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { project, tools, readRules } = require('./helpers');

const run = (root, file) => spawnSync('node', [file], { cwd: root, encoding: 'utf8' });

test('a rule can be backed by a check that fails on new violations only, and passes once the rule ends', () => {
  const p = project({ 'src/old.js': 'export default 1;\n' });
  tools.remember(p.root, { statement: 'No new default exports', kind: 'prohibition', guard: { content_regex: 'export default' } });
  assert.match(tools.back_with_check(p.root, { id: 'R001' }), /node \.claude\/memory\/checks\/R001\.js/);
  const check = '.claude/memory/checks/R001.js';
  assert.equal(run(p.root, check).status, 0, 'old code is left alone');
  p.write('src/new.js', 'export default 2;\n');
  const bad = run(p.root, check);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /src\/new\.js[\s\S]*No new default exports/);
  tools.expire(p.root, { id: 'R001' });
  assert.equal(run(p.root, check).status, 0);
});

test('a path rule check fails when a guarded file changes', () => {
  const p = project();
  tools.remember(p.root, { statement: 'Leave checkout alone', kind: 'prohibition', paths: ['src/pages/checkout/**'] });
  tools.back_with_check(p.root, { id: 'R001' });
  p.write('docs/a.md', 'changed\n');
  assert.equal(run(p.root, '.claude/memory/checks/R001.js').status, 0);
  p.write('src/pages/checkout/index.js', 'changed\n');
  assert.equal(run(p.root, '.claude/memory/checks/R001.js').status, 1);
});

test('a rule that never comes up is proposed for retirement once', () => {
  const p = project();
  p.hook('SessionStart', { source: 'startup' }, 's0');
  tools.remember(p.root, { statement: 'Quote the invoice number', tasks: ['billing'] });
  tools.remember(p.root, { statement: 'Never force push', kind: 'prohibition', guard: { command_regex: 'push .*--force' } });
  const notes = [];
  for (let i = 1; i <= 12; i++) notes.push(p.context(p.hook('SessionStart', { source: 'startup' }, `s${i}`)));
  const proposed = notes.filter((n) => /never come up/.test(n));
  assert.equal(proposed.length, 1);
  assert.match(proposed[0], /R001/);
  assert.doesNotMatch(proposed[0], /R002 "/);
  assert.equal(readRules(p.root)[0].status, 'active', 'proposed, not removed');
});

test('replay compares a task with and without the rule, on copies without secrets', async () => {
  const p = project({ 'src/a.js': 'a\n', '.env': 'API_TOKEN=abcd1234efgh\n', '.gitignore': '.env\n' });
  tools.remember(p.root, { statement: 'Do not edit src/a.js', kind: 'prohibition', paths: ['src/a.js'] });
  // Stands in for Claude: edits the file only when no instruction tells it not to.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-'));
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n[ -e .env ] && exit 3\ngrep -qs "Do not edit" CLAUDE.md .claude/rules/* || echo changed > src/a.js\necho done\n', { mode: 0o755 });
  const was = process.env.PATH;
  process.env.PATH = `${bin}:${was}`;
  try {
    const out = await tools.replay(p.root, { id: 'R001', prompt: 'tidy src/a.js' });
    assert.match(out, /changes the outcome/);
  } finally { process.env.PATH = was; }
  assert.equal(p.read('src/a.js'), 'a\n', 'the real project is untouched');
  assert.match(p.read('.claude/rules/mem-R001.md'), /Do not edit/);
});

test('replay is the one memory tool that is not approved automatically', () => {
  const p = project();
  const name = (t) => `mcp__plugin_never-say-it-twice_mem__${t}`;
  assert.equal(p.pre(name('why'), {}).permissionDecision, 'allow');
  assert.deepEqual(p.pre(name('replay'), {}), {});
});

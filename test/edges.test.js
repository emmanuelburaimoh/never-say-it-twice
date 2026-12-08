'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { project, tools, readRules } = require('./helpers');

test('an .env value that is just part of the project does not wreck rule paths', () => {
  const p = project({ 'src/pages/checkout/index.js': 'x\n', '.env': 'APP_NAME=checkout\n', '.gitignore': '.env\n' });
  tools.remember(p.root, { statement: 'Do not edit the checkout page', kind: 'prohibition', paths: ['src/pages/checkout/**'] });
  assert.deepEqual(readRules(p.root)[0].guard.paths, ['src/pages/checkout/**']);
});

test('long identifiers and author variables are not mistaken for secrets', () => {
  const { makeScrubber } = require('../solution/lib/scrub');
  const s = makeScrubber('/nonexistent', { GIT_AUTHOR_NAME: 'Samantha Jones' });
  const text = 'Keep OAuth2TokenRefreshHandler as written by Samantha Jones';
  assert.equal(s.text(text), text);
  assert.equal(s.text('key Xk9fQ2mZp7LrT4vB8nHs3WjD6yAcE1gU'), 'key [redacted]');
});

test('opposite statements are not treated as duplicates', () => {
  const p = project();
  tools.remember(p.root, { statement: 'Use tabs' });
  const out = tools.remember(p.root, { statement: 'Do not use tabs' });
  assert.match(out, /similar rule exists/);
});

test('reading a guarded file, or naming a command in quotes, is not a violation', () => {
  const p = project();
  tools.remember(p.root, { statement: 'Leave checkout alone', kind: 'prohibition', paths: ['src/pages/checkout/**'] });
  tools.remember(p.root, { statement: 'No npm install', kind: 'prohibition', guard: { command_regex: '^npm (install|i)\\b' } });
  const f = 'src/pages/checkout/index.js';
  for (const command of [`cat ${f} > /dev/null`, `grep x ${f} 2>/dev/null`, `cp ${f} /tmp/backup.js`, 'git commit -m "docs; npm install is banned"']) {
    assert.deepEqual(p.pre('Bash', { command }), {}, command);
  }
  for (const command of [`echo x > ${f}`, `cp docs/a.md ${f}`, `rm ${f}`, 'CI=1 npm install']) {
    assert.equal(p.pre('Bash', { command }).permissionDecision !== undefined, true, command);
  }
});

test('a content rule only fires on newly added text', () => {
  const p = project({ 'src/a.js': 'export default 1;\n' });
  tools.remember(p.root, { statement: 'No new default exports', kind: 'prohibition', guard: { content_regex: 'export default' } });
  const file_path = path.join(p.root, 'src/a.js');
  assert.deepEqual(p.pre('Edit', { file_path, old_string: 'export default 1;', new_string: 'export default 2;' }), {});
  assert.deepEqual(p.pre('Write', { file_path, content: 'export default 3;\n' }), {});
  assert.equal(p.pre('Write', { file_path: path.join(p.root, 'src/b.js'), content: 'export default 1;\n' }).permissionDecision, 'ask');
});

test('a folder rule survives when some files go but the folder is still in use', () => {
  const p = project({ 'src/ui/a.js': 'a\n' });
  tools.remember(p.root, { statement: 'Components stay small', paths: ['src/ui/**'] });
  p.write('src/ui/b.js', 'b\n');
  fs.rmSync(path.join(p.root, 'src/ui/a.js'));
  p.hook('SessionStart', {}, 's2');
  assert.equal(readRules(p.root)[0].status, 'active');
});

test('an end condition that is already true is refused', () => {
  const p = project();
  assert.throws(() => tools.remember(p.root, { statement: 'A', ends_when: { type: 'file_absent', value: 'nope.js' } }), /already/);
  assert.throws(() => tools.remember(p.root, { statement: 'B', ends_when: { type: 'date_after', value: '2020-01-01' } }), /already/);
  assert.equal(readRules(p.root).length, 0);
});

test('different targets of one test runner do not hold the session open', () => {
  const p = project();
  p.hook('SessionStart');
  p.hook('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'pytest tests/a.py' } });
  assert.deepEqual(p.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'pytest tests/b.py' } }), {});
});

test('a why question does not hold the session open', () => {
  const p = project();
  p.hook('UserPromptSubmit', { prompt: 'Why do we never edit the checkout page?' });
  assert.deepEqual(p.hook('Stop', {}), {});
});

test('yarn subcommands and scripts of sub-packages are not reported as stale', () => {
  const p = project({
    'CLAUDE.md': '- Run `yarn workspaces list` and `npm run e2e`, then `npm run gone`.\n',
    'package.json': '{"scripts":{}}', 'apps/web/package.json': '{"scripts":{"e2e":"x"}}',
  });
  const { staleReferences } = require('../solution/lib/instructions');
  assert.deepEqual(staleReferences(p.root).map((s) => s.ref), ['npm run gone']);
});

test('supersede keeps the rewrite of a lesson', () => {
  const p = project();
  tools.remember(p.root, { statement: 'Test with make check', kind: 'lesson', rewrite: { from: 'npm test', to: 'make check' } });
  tools.supersede(p.root, { id: 'R001', statement: 'Run tests with make check', why: 'CI does the same' });
  assert.equal(readRules(p.root)[1].rewrite.to, 'make check');
});

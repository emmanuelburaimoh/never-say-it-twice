'use strict';
// Findings from a code review of the plugin.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { project, plugin, tools, readRules } = require('./helpers');

const two = { 'src/checkout/a.js': 'export const a = "first file of checkout";\n', 'src/checkout/b.js': 'export const b = "second file of checkout";\n', 'src/shared/x.js': 'x\n' };
const guarded = (statement, paths) => ({ statement, kind: 'prohibition', paths });

test('moving one file out of a protected folder leaves the rule where it was', () => {
  const p = project(two);
  tools.remember(p.root, guarded('Do not edit checkout', ['src/checkout/**']));
  p.git('mv', 'src/checkout/a.js', 'src/shared/a.js');
  p.hook('SessionStart', {}, 's2');
  assert.deepEqual(readRules(p.root)[0].guard.paths, ['src/checkout/**']);
  assert.equal(p.edit('src/checkout/b.js').permissionDecision, 'ask');
});

test('a command rule scoped to a folder does not block edits there', () => {
  const p = project({ 'e2e/a.js': 'x\n' });
  tools.remember(p.root, { statement: 'Never run npm in e2e', kind: 'prohibition', paths: ['e2e/**'], guard: { command_regex: '^npm\\b' } });
  assert.deepEqual(p.edit('e2e/a.js'), {});
});

test('superseding with new paths moves the guard', () => {
  const p = project({ 'a/f.js': 'x\n', 'b/f.js': 'y\n' });
  tools.remember(p.root, guarded('Do not edit folder a', ['a/**']));
  tools.supersede(p.root, { id: 'R001', statement: 'Do not edit folder b', paths: ['b/**'] });
  assert.deepEqual(p.edit('a/f.js'), {});
  assert.equal(p.edit('b/f.js').permissionDecision, 'ask');
});

test('guard patterns are stored as written, and variable references are not secrets', () => {
  const p = project();
  tools.remember(p.root, { statement: 'No untyped tokens', kind: 'prohibition', guard: { content_regex: 'token:\\s*string' } });
  assert.equal(readRules(p.root)[0].guard.content_regex, 'token:\\s*string');
  for (const content of ['Set API_KEY=$MY_API_KEY_2 first', 'password: ${DB_PASS_1}', 'token = process.env.TOKEN_V2']) {
    assert.deepEqual(p.pre('Write', { file_path: path.join(p.root, 'CLAUDE.local.md'), content }), {}, content);
  }
});

test('a broken .env link does not switch enforcement off', () => {
  const p = project();
  tools.remember(p.root, guarded('Do not edit docs', ['docs/**']));
  fs.symlinkSync('/nonexistent/secrets', path.join(p.root, '.env'));
  assert.equal(p.edit('docs/a.md').permissionDecision, 'ask');
  assert.match(tools.remember(p.root, { statement: 'Something else entirely' }), /^Recorded/);
});

test('a linked CLAUDE.md stays a link, and never writes outside the project', () => {
  const p = project({ 'AGENTS.md': '# Agents\n' });
  fs.symlinkSync('AGENTS.md', path.join(p.root, 'CLAUDE.md'));
  tools.remember(p.root, { statement: 'Alpha rule' });
  assert.ok(fs.lstatSync(path.join(p.root, 'CLAUDE.md')).isSymbolicLink());
  assert.match(p.read('AGENTS.md'), /Alpha rule/);
  const q = project();
  const outside = path.join(os.tmpdir(), `nsit-out-${process.pid}.md`);
  fs.writeFileSync(outside, 'untouched\n');
  fs.symlinkSync(outside, path.join(q.root, 'CLAUDE.md'));
  tools.remember(q.root, { statement: 'Alpha rule' });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched\n');
  fs.rmSync(outside);
});

test('keeping a rule whose symbol disappeared sticks', () => {
  const p = project({ 'a.js': 'function foo() {}\n' });
  tools.remember(p.root, { statement: 'Keep foo small', symbol: 'foo' });
  p.write('a.js', 'function bar() {}\n');
  p.hook('SessionStart', {}, 's2');
  assert.equal(readRules(p.root)[0].status, 'stale');
  tools.review_stale(p.root, { id: 'R001', action: 'keep' });
  p.hook('UserPromptSubmit', { prompt: 'hi' }, 's2');
  assert.equal(readRules(p.root)[0].status, 'active');
});

test('switching to a branch without the files does not end the rule for good', () => {
  const p = project();
  p.git('checkout', '-qb', 'feat');
  p.write('n/a.js', 'only on feat\n');
  p.commit('feat');
  tools.remember(p.root, guarded('Do not edit n', ['n/**']));
  tools.remember(p.root, { statement: 'Mock the service', ends_when: { type: 'file_exists', value: 'SERVICE' } });
  p.git('checkout', '-q', 'main');
  p.write('SERVICE', '');
  p.hook('SessionStart', {}, 's2');
  p.git('add', 'SERVICE');
  p.git('commit', '-qm', 'service');
  p.git('checkout', '-q', 'feat');
  p.hook('SessionStart', {}, 's3');
  assert.deepEqual(readRules(p.root).map((r) => r.status), ['active', 'active']);
});

test('cd does not get around a path guard', () => {
  const p = project();
  tools.remember(p.root, guarded('Do not edit checkout', ['src/pages/checkout/**']));
  assert.equal(p.pre('Bash', { command: 'cd src/pages/checkout && rm index.js' }).permissionDecision, 'ask');
  const out = p.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'rm index.js' }, cwd: path.join(p.root, 'src/pages/checkout') });
  assert.ok(out.hookSpecificOutput?.permissionDecision);
  assert.deepEqual(p.pre('Bash', { command: 'cd docs && rm index.js' }), {});
});

test('two branches that each record R001 end up with two different ids', () => {
  const p = project();
  p.git('checkout', '-qb', 'other');
  tools.remember(p.root, { statement: 'From the other branch', paths: ['docs/**'] });
  fs.rmSync(path.join(p.root, '.claude/rules'), { recursive: true });
  p.commit('other');
  p.git('checkout', '-q', 'main');
  tools.remember(p.root, { statement: 'From main entirely', paths: ['src/**'] });
  fs.rmSync(path.join(p.root, '.claude/rules'), { recursive: true });
  p.git('add', '.claude/memory');
  p.git('commit', '-qm', 'main');
  p.git('merge', '-q', 'other', '-m', 'merge');
  p.hook('SessionStart', {}, 's2');
  assert.deepEqual(readRules(p.root).map((r) => r.id).sort(), ['R001', 'R002']);
  assert.match(p.read('.claude/rules/mem-R001.md') + p.read('.claude/rules/mem-R002.md'), /other branch[\s\S]*|main entirely/);
});

test('enforcing a lesson makes it block', () => {
  const p = project();
  tools.remember(p.root, { statement: 'Use make check', kind: 'lesson', rewrite: { from: 'npm test', to: 'make check' } });
  tools.enforce(p.root, { id: 'R001', guard: { command_regex: '^npm test' } });
  assert.match(p.pre('Bash', { command: 'npm test' }).permissionDecisionReason, /breaks a project rule/);
});

test('check scripts judge only the branch, also for a project in a subfolder', () => {
  const p = project({ 'app/src/a.js': 'a\n', 'app/src/b.js': 'b\n' });
  const app = path.join(p.root, 'app');
  p.write('app/.claude/memory/.keep', '');
  tools.remember(app, guarded('Do not edit a', ['src/a.js']));
  tools.back_with_check(app, { id: 'R001' });
  p.commit('rule');
  p.git('checkout', '-qb', 'work');
  p.git('checkout', '-q', 'main');
  p.write('app/src/a.js', 'changed on main\n');
  p.commit('main moved');
  p.git('checkout', '-q', 'work');
  const run = () => spawnSync('node', [path.join(app, '.claude/memory/checks/R001.js'), 'main'], { cwd: app }).status;
  assert.equal(run(), 0);
  p.write('app/src/a.js', 'changed here\n');
  assert.equal(run(), 1);
});

test('a second session open at the same time does not end the first one\'s session rule', () => {
  const p = project();
  p.write('.claude/memory/.keep', '');
  p.hook('SessionStart', {}, 'one');
  tools.remember(p.root, { statement: 'Skip slow tests', ends_when: { type: 'end_of_session' } });
  p.hook('SessionStart', {}, 'two');
  assert.equal(readRules(p.root)[0].status, 'active');
  p.hook('SessionEnd', {}, 'one');
  p.hook('SessionStart', {}, 'three');
  assert.equal(readRules(p.root)[0].status, 'expired');
});

test('rule files checked out with CRLF still apply', () => {
  const p = project();
  tools.remember(p.root, guarded('Do not edit docs', ['docs/**']));
  const dir = path.join(p.root, '.claude/memory/rules');
  const file = path.join(dir, fs.readdirSync(dir)[0]);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(p.edit('docs/a.md').permissionDecision, 'ask');
});

test('remembering a failed command leaves git status clean', () => {
  const p = project();
  p.hook('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  assert.equal(p.git('status', '--porcelain'), '');
});

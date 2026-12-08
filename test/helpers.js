'use strict';
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const plugin = path.join(__dirname, '..', 'solution');
const tools = require(path.join(plugin, 'lib', 'tools'));
const { readRules } = require(path.join(plugin, 'lib', 'store'));

function project(files = { 'src/pages/checkout/index.js': 'export function CheckoutPage() {}\n', 'docs/a.md': 'docs\n' }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-')));
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  const read = (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
  const commit = (m = 'c') => { git('add', '-A'); git('commit', '-qm', m, '--allow-empty'); };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Sam');
  git('config', 'user.email', 'sam@example.invalid');
  for (const [f, text] of Object.entries(files)) write(f, text);
  commit('init');
  const hook = (hook_event_name, extra = {}, session = 's1') => {
    const r = spawnSync('node', [path.join(plugin, 'src', 'hook.js')], {
      input: JSON.stringify({ hook_event_name, session_id: session, cwd: root, ...extra }), encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });
    assert.equal(r.stderr, '');
    if (!r.stdout) return {};
    try { return JSON.parse(r.stdout); } catch { return { stdout: r.stdout }; }
  };
  const pre = (tool_name, tool_input) => hook('PreToolUse', { tool_name, tool_input }).hookSpecificOutput || {};
  const edit = (f, s = 'x') => pre('Edit', { file_path: path.join(root, f), old_string: 'a', new_string: s });
  const context = (r) => r.hookSpecificOutput?.additionalContext || '';
  return { root, git, write, read, commit, hook, pre, edit, context };
}

module.exports = { project, plugin, tools, readRules };

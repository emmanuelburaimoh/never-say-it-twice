'use strict';
const { test } = require('node:test');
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

const checkout = {
  statement: 'Do not edit the checkout page', why: 'The redesign branch rewrites it', kind: 'prohibition',
  paths: ['src/pages/checkout/**'], ends_when: { type: 'branch_merged', value: 'redesign' },
};

test('job 1: a decision is kept with who, when and why', () => {
  const p = project();
  p.hook('SessionStart', { source: 'startup' });
  assert.match(p.context(p.hook('UserPromptSubmit', { prompt: 'leave that page alone until the redesign is merged' })), /remember/);
  assert.match(p.hook('Stop', { stop_hook_active: false }).reason, /remember/);
  tools.remember(p.root, { statement: 'Dates are stored in UTC', why: 'Reports span time zones' });
  assert.match(p.read('CLAUDE.md'), /Dates are stored in UTC\. Why: Reports span time zones\. \(R001, Sam, \d{4}-/);
  assert.match(tools.why(p.root, { query: 'why UTC dates?' }), /Reports span time zones[\s\S]*Sam/);
});

test('job 2: merging the branch ends the rule, an empty branch does not', () => {
  const p = project();
  p.git('branch', 'redesign');
  tools.remember(p.root, checkout);
  p.hook('SessionStart', {}, 's2');
  assert.equal(readRules(p.root)[0].status, 'active', 'a branch with no commits is not merged');
  p.git('checkout', '-q', 'redesign');
  p.write('src/pages/checkout/new.js', 'x\n');
  p.git('add', 'src');
  p.git('commit', '-qm', 'redesign work');
  p.hook('SessionStart', {}, 's3');
  p.git('checkout', '-q', 'main');
  p.git('merge', '-q', '--no-ff', 'redesign', '-m', "Merge branch 'redesign'");
  const out = p.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'git merge redesign' } });
  assert.match(p.context(out), /R001 has ended/);
  assert.equal(readRules(p.root)[0].status, 'expired');
  assert.equal(p.read('.claude/rules/mem-R001.md'), '');
});

test('job 2: renames are followed, deleted files make the rule stale, stale CLAUDE.md lines are reported', () => {
  const p = project({ 'src/api/client.js': 'const a = 1;\n', 'CLAUDE.md': '- Add endpoints in `src/api/client.js`.\n' });
  tools.remember(p.root, { statement: 'Keep one request helper', paths: ['src/api/client.js'] });
  fs.renameSync(path.join(p.root, 'src/api/client.js'), path.join(p.root, 'src/api/http.js'));
  p.hook('SessionStart', {}, 's2');
  assert.deepEqual(readRules(p.root)[0].scope.paths, ['src/api/http.js']);
  p.git('add', '-A');
  p.git('commit', '-qm', 'rename');
  fs.rmSync(path.join(p.root, 'src/api/http.js'));
  const out = p.context(p.hook('SessionStart', {}, 's3'));
  assert.match(out, /R001 is stale/);
  assert.match(out, /CLAUDE\.md:1 src\/api\/client\.js/);
});

test('job 2: a rule for one session ends in the next', () => {
  const p = project();
  p.hook('PreToolUse', { tool_name: 'mcp__plugin_never-say-it-twice_mem__remember', tool_input: {} });
  tools.remember(p.root, { statement: 'Skip the slow tests today', ends_when: { type: 'end_of_session' } });
  p.hook('SessionStart', {}, 's1');
  assert.equal(readRules(p.root)[0].status, 'active');
  p.hook('SessionStart', {}, 's2');
  assert.equal(readRules(p.root)[0].status, 'expired');
});

test('job 3: a path rule is delivered by path, a task rule only on matching prompts', () => {
  const p = project();
  tools.remember(p.root, checkout);
  tools.remember(p.root, { statement: 'Bump the changelog first', tasks: ['release'] });
  assert.match(p.read('.claude/rules/mem-R001.md'), /paths:\n  - "src\/pages\/checkout\/\*\*"/);
  assert.doesNotMatch(p.read('CLAUDE.md'), /checkout|changelog/);
  assert.match(p.context(p.hook('UserPromptSubmit', { prompt: 'prepare the release' })), /changelog/);
  assert.equal(p.context(p.hook('UserPromptSubmit', { prompt: 'fix a typo in docs' })), '');
});

test('job 4: a command that failed is paired with the one that worked, then rewritten', () => {
  const p = project();
  p.hook('SessionStart');
  p.hook('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1' });
  const ask = p.context(p.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'pnpm test:unit' } }));
  assert.match(ask, /rewrite \{"from": "npm test", "to": "pnpm test:unit"\}/);
  tools.remember(p.root, { statement: 'Run tests with pnpm test:unit', kind: 'lesson', rewrite: { from: 'npm test', to: 'pnpm test:unit' } });
  assert.match(p.read('CLAUDE.md'), /pnpm test:unit/);
  const out = p.pre('Bash', { command: 'cd . && npm test -- --watch' });
  assert.equal(out.permissionDecision, 'ask');
  assert.equal(out.updatedInput.command, 'cd . && pnpm test:unit -- --watch');
  assert.deepEqual(p.pre('Bash', { command: 'npm testing' }), {});
});

test('job 5: a changed rule replaces the old one, duplicates are refused, written text is kept', () => {
  const p = project({ 'CLAUDE.md': '# Mine\n\nKeep this line.\n' });
  tools.remember(p.root, { statement: 'Use yarn for installing packages' });
  assert.match(tools.remember(p.root, { statement: 'Use yarn for installing packages.' }), /Already recorded/);
  assert.match(tools.remember(p.root, { statement: 'Use pnpm for installing packages' }), /similar rule exists/);
  tools.supersede(p.root, { id: 'R001', statement: 'Use pnpm for installing packages' });
  const md = p.read('CLAUDE.md');
  assert.match(md, /Keep this line\./);
  assert.match(md, /pnpm/);
  assert.doesNotMatch(md, /yarn/);
  assert.equal(md.match(/mem:begin/g).length, 1);
  tools.expire(p.root, { id: 'R002' });
  assert.equal(p.read('CLAUDE.md'), '# Mine\n\nKeep this line.\n');
});

test('job 6: ask twice, then deny with who, when and why', () => {
  const p = project();
  tools.remember(p.root, checkout);
  const file = 'src/pages/checkout/index.js';
  assert.equal(p.edit(file).permissionDecision, 'ask');
  assert.equal(p.pre('Bash', { command: `sed -i '' s/a/b/ ${file}` }).permissionDecision, 'ask');
  const third = p.edit(file);
  assert.equal(third.permissionDecision, 'deny');
  assert.match(third.permissionDecisionReason, /The redesign branch rewrites it[\s\S]*R001, Sam, \d{4}/);
  assert.deepEqual(p.edit('docs/a.md'), {});
  assert.deepEqual(p.pre('Bash', { command: `cat ${file}` }), {});
});

test('job 6: command and content guards', () => {
  const p = project();
  tools.remember(p.root, { statement: 'Use pnpm, never npm install', kind: 'prohibition', guard: { command_regex: '^npm (install|i)\\b' } });
  tools.remember(p.root, { statement: 'No default exports', kind: 'prohibition', guard: { content_regex: 'export default' } });
  assert.equal(p.pre('Bash', { command: 'npm i lodash' }).permissionDecision, 'ask');
  assert.deepEqual(p.pre('Bash', { command: 'pnpm install' }), {});
  assert.equal(p.edit('src/x.js', 'export default 1').permissionDecision, 'ask');
  assert.deepEqual(p.edit('src/x.js', 'export const a = 1'), {});
});

test('secrets are never kept', () => {
  const p = project({ '.env': 'DB_PASSWORD=hunter2horse\nSTRIPE=zebra-lantern-quartz\n', '.gitignore': '.env\n' });
  const planted = ['hunter2horse', 'zebra-lantern-quartz', ['sk', 'ant', 'abcdefghijklmnopqrstuvwx'].join('-'), 'Tr0ub4dor'];
  p.hook('SessionStart');
  tools.remember(p.root, { statement: `Connect with hunter2horse and key ${planted[2]}`, why: 'password is Tr0ub4dor', quote: 'use zebra-lantern-quartz', tasks: ['database'] });
  p.hook('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'psql -W hunter2horse' }, error: 'Exit code 1' });
  p.hook('UserPromptSubmit', { prompt: 'always use hunter2horse for the database' });
  const kept = execFileSync('sh', ['-c', 'cat CLAUDE.md .claude/memory/rules/* .claude/memory/.state/state.json .claude/rules/* 2>/dev/null || true'], { cwd: p.root, encoding: 'utf8' });
  for (const s of planted) assert.ok(!kept.includes(s), `kept ${s}`);
  assert.equal(p.pre('Write', { file_path: path.join(p.root, 'CLAUDE.md'), content: 'db password: hunter2horse' }).permissionDecision, 'deny');
});

test('a project with nothing to remember is left untouched', () => {
  const p = project();
  p.hook('SessionStart');
  p.hook('UserPromptSubmit', { prompt: 'what does this do?' });
  p.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'node -v' } });
  p.pre('Bash', { command: 'node -v' });
  p.hook('Stop', {});
  assert.equal(p.git('status', '--porcelain'), '');
});

test('a one-off instruction does not hold the session open or create files', () => {
  const p = project();
  p.hook('UserPromptSubmit', { prompt: "What should I know? Don't edit anything." });
  assert.deepEqual(p.hook('Stop', {}), {});
  assert.equal(p.git('status', '--porcelain'), '');
});

test('a line already in CLAUDE.md is credited to its author and not copied', () => {
  const p = project({ 'CLAUDE.md': '- Never use npm install, we use pnpm.\n' });
  p.git('config', 'user.name', 'Someone Else');
  tools.remember(p.root, { statement: 'Never use npm install; use pnpm', from_claude_md: true, guard: { command_regex: '^npm i' } });
  assert.equal(readRules(p.root)[0].said_by, 'Sam in CLAUDE.md');
  assert.equal(p.read('CLAUDE.md'), '- Never use npm install, we use pnpm.\n');
});

test('the MCP server lists its tools and records a rule', () => {
  const p = project();
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'remember', arguments: { statement: 'Tabs not spaces' } } },
  ];
  const r = spawnSync('node', [path.join(plugin, 'src', 'mcp.js')], { input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: p.root } });
  const replies = r.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length, 3);
  assert.equal(replies[1].result.tools.length, 7);
  assert.match(replies[2].result.content[0].text, /Recorded Tabs not spaces/);
});

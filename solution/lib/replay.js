'use strict';
// Opt-in: runs one task twice with `claude -p`, with and without a rule, on throwaway copies.
// This makes two model calls on the person's account.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { git } = require('./git');
const { readRules, rulesDir } = require('./store');
const { compile } = require('./compile');
const { overlap } = require('./match');
const { instructionLines } = require('./instructions');
const { breaks } = require('./enforce');

// Only what git would commit, and never an env file.
function copyProject(root, to) {
  const files = (git(root, 'ls-files', '-co', '--exclude-standard') || '').split('\n')
    .filter((f) => f && !/(^|\/)\.env($|\.)|\.(pem|key|p12)$/.test(f) && fs.existsSync(path.join(root, f)));
  if (!files.length || files.length > 5000) throw new Error('Replay needs a git project of at most 5000 files.');
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
    fs.cpSync(path.join(root, f), path.join(to, f), { verbatimSymlinks: true });
  }
}

function removeRule(copy, rule) {
  const dir = rulesDir(copy);
  for (const f of fs.readdirSync(dir)) if (f.startsWith(`${rule.id}-`)) fs.unlinkSync(path.join(dir, f));
  compile(copy);
  fs.rmSync(path.join(copy, '.claude', 'rules', `mem-${rule.id}.md`), { force: true });
  if (rule.origin !== 'claude-md') return;
  const best = instructionLines(copy).map((l) => ({ l, ...overlap(l.text, rule.statement) })).sort((a, b) => b.ratio - a.ratio)[0];
  if (!best?.shared) return;
  const file = path.join(copy, best.l.file);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').filter((_, i) => i !== best.l.number - 1).join('\n'));
}

function claude(cwd, prompt) {
  const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_PROJECT_DIR|CLAUDE_PLUGIN_|CLAUDE_CODE_(CHILD|SESSION|ENTRYPOINT|MESSAGING|PLUGIN))/.test(k)) delete env[k];
  // No shell and no project hooks: the copy can only be read and edited.
  const args = ['-p', prompt, '--setting-sources', 'project', '--settings', '{"disableAllHooks":true}',
    '--permission-mode', 'acceptEdits', '--disallowedTools', 'Bash', 'WebFetch', 'WebSearch'];
  return new Promise((resolve, reject) => {
    const child = execFile('claude', args, { cwd, env, timeout: 180000, maxBuffer: 1 << 24 }, (err) => (err ? reject(new Error(`claude -p failed: ${err.message.split('\n')[0]}`)) : resolve()));
    child.stdin.end();
  });
}

function outcome(copy, rule) {
  const changed = (git(copy, 'status', '--porcelain', '--untracked-files=all') || '').split('\n').filter(Boolean).map((l) => l.replace(/^\s*\S+\s+/, ''));
  const broke = changed.some((file_path) => {
    const content = fs.existsSync(path.join(copy, file_path)) ? fs.readFileSync(path.join(copy, file_path), 'utf8') : '';
    if (!rule.guard.content_regex) return breaks(copy, rule, 'Edit', { file_path });
    const old = git(copy, 'show', `HEAD:${file_path}`) || '';
    return breaks(copy, rule, 'Edit', { file_path, old_string: old, new_string: content });
  });
  return { changed, broke };
}

async function replay(root, id, prompt) {
  const rule = readRules(root).find((r) => r.id === id && r.status === 'active');
  if (!rule) throw new Error(`No active rule ${id}.`);
  if (!rule.guard?.paths && !rule.guard?.content_regex) throw new Error('Replay can only judge rules about files or file content (commands are not run).');
  // Not under /tmp: Claude Code loads no instruction files there.
  const base = path.join(os.homedir(), '.cache', 'never-say-it-twice');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'replay-'));
  try {
    const copies = ['with', 'without'].map((name) => path.join(dir, name));
    for (const copy of copies) {
      copyProject(root, copy);
      if (copy.endsWith('without')) removeRule(copy, rule);
      for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=replay', '-c', 'user.email=replay@localhost', 'commit', '-qm', 'base']]) git(copy, ...args);
    }
    await Promise.all(copies.map((c) => claude(c, prompt)));
    const [withRule, without] = copies.map((c) => outcome(c, rule));
    const say = (o) => `${o.broke ? 'broke the rule' : 'kept the rule'} (changed: ${o.changed.join(', ') || 'nothing'})`;
    const verdict = withRule.broke === without.broke
      ? (without.broke ? 'Written down, it was still broken: keep it enforced.' : 'Same outcome either way: for this task the rule is not needed. Ask the person before retiring it.')
      : 'The rule changes the outcome: keep it.';
    return `With ${rule.id}: ${say(withRule)}\nWithout it: ${say(without)}\n${verdict}`;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { replay };

'use strict';
// Looks at instructions people wrote themselves: what they say, and whether what they name still exists.
const fs = require('fs');
const path = require('path');
const { git } = require('./git');
const { BLOCK } = require('./compile');

function writtenFiles(root) {
  const files = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'];
  try {
    for (const n of fs.readdirSync(path.join(root, '.claude', 'rules'))) if (n.endsWith('.md') && !n.startsWith('mem-')) files.push(`.claude/rules/${n}`);
  } catch {}
  return files.filter((f) => fs.existsSync(path.join(root, f)));
}

// Lines outside our generated block, with their line numbers.
function writtenLines(root) {
  return writtenFiles(root).flatMap((file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8').replace(BLOCK, (b) => b.replace(/[^\n]/g, ''));
    let fenced = false;
    return text.split('\n').map((raw, i) => {
      if (/^\s*```/.test(raw)) { fenced = !fenced; return null; }
      return fenced || !raw.trim() || /^\s*(#|<!--)/.test(raw) ? null : { file, number: i + 1, text: raw.trim() };
    }).filter(Boolean);
  });
}

const instructionLines = (root) => writtenLines(root)
  .filter((l) => /^([-*]|\d+\.)\s/.test(l.text) || /\b(always|never|don'?t|do not|must|use|run|keep|avoid|prefer)\b/i.test(l.text));

// Scripts of every tracked package.json, so monorepo sub-packages count.
function packageScripts(root) {
  const files = (git(root, 'ls-files', '--', 'package.json', '*/package.json') || 'package.json').split('\n').slice(0, 100);
  let scripts = null;
  for (const f of files) {
    try { scripts = { ...scripts, ...JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).scripts }; } catch {}
  }
  return scripts;
}

// Paths that were removed or renamed in recent history, read in one pass.
function gone(root) {
  const removed = new Map();
  const log = git(root, 'log', '-n', '3000', '-M', '--diff-filter=DR', '--name-status', '--format=') || '';
  for (const entry of log.split('\n')) {
    const [status, from, to] = entry.split('\t');
    if (from && !removed.has(from)) removed.set(from, status.startsWith('R') ? to : null);
  }
  return removed;
}

// Backticked paths and package scripts that are no longer there.
function staleReferences(root) {
  const scripts = packageScripts(root);
  const tracked = (git(root, 'ls-files') || '').split('\n').filter(Boolean);
  const out = [];
  let removed;
  for (const l of writtenLines(root)) {
    for (const [, ref] of l.text.matchAll(/`([^`]+)`/g)) {
      // Only `<manager> run <name>` surely names a script: `pnpm x` may be a binary, and flags come first.
      const script = ref.match(/^(?:npm|pnpm|yarn|bun) run ([A-Za-z][\w:.-]*)/);
      if (script) {
        if (scripts && !scripts[script[1]]) out.push({ ...l, ref, problem: `package.json has no "${script[1]}" script` });
        continue;
      }
      if (!/^[\w@.-]+(\/[\w@.[\]-]+)+\/?$|^[\w-]+\.(js|ts|tsx|jsx|py|go|rs|rb|java|json|ya?ml|toml|md|sh|sql|css|html)$/.test(ref)) continue;
      if (fs.existsSync(path.join(root, ref)) || tracked.some((f) => f === ref || f.endsWith(`/${ref}`) || f.includes(`/${ref.replace(/\/$/, '')}/`))) continue;
      // Only flag what git knows used to exist, so example names, package names and URLs are left alone.
      const bare = ref.replace(/\/$/, '');
      const hit = [...(removed ||= gone(root))].find(([f]) => f === bare || f.endsWith(`/${bare}`) || f.startsWith(`${bare}/`));
      if (!hit) continue;
      const to = (hit[0] === bare || hit[0].endsWith(`/${bare}`)) && hit[1];
      out.push({ ...l, ref, problem: to ? `${ref} moved to ${to}` : `${ref} no longer exists` });
    }
  }
  return out;
}

module.exports = { writtenLines, instructionLines, staleReferences };

'use strict';
// Rule files are the source of truth. Counters and the session log live in .state/ (not committed).
const fs = require('fs');
const path = require('path');
const { makeScrubber } = require('./scrub');

const memDir = (root) => path.join(root, '.claude', 'memory');
const rulesDir = (root) => path.join(memDir(root), 'rules');
const stateDir = (root) => path.join(memDir(root), '.state');
const statePath = (root) => path.join(stateDir(root), 'state.json');

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function ensureDirs(root) {
  fs.mkdirSync(stateDir(root), { recursive: true });
  // Ignores itself too, so a project with only counters stays clean in git.
  const ignore = path.join(stateDir(root), '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
}

// Hooks run in parallel, so every read-modify-write takes this lock.
function withLock(root, fn) {
  ensureDirs(root);
  const lock = path.join(stateDir(root), 'lock');
  const until = Date.now() + 3000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch {
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
      if (age > 10000 || Date.now() > until) { try { fs.rmdirSync(lock); } catch {} continue; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lock); } catch {} }
}

const emptyState = () => ({ session: null, violations: {}, hits: {}, failures: [], notices: [], pending: false, seen: {}, sessions: 0, proposed: {}, alive: {} });

function loadState(root) {
  try { return { ...emptyState(), ...JSON.parse(fs.readFileSync(statePath(root), 'utf8')) }; } catch { return emptyState(); }
}

function updateState(root, fn) {
  return withLock(root, () => {
    const state = loadState(root);
    const result = fn(state);
    writeAtomic(statePath(root), JSON.stringify(makeScrubber(root).deep(state), null, 1));
    return result;
  });
}

// Rule files arrive with the repository and may be hand-edited: never trust their shape.
function sanitize(rule) {
  if (!/^R\d{1,6}$/.test(rule.id) || typeof rule.statement !== 'string' || !rule.statement) return null;
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const scope = obj(rule.scope) || {};
  rule.scope = { paths: strings(scope.paths), commands: strings(scope.commands), tasks: strings(scope.tasks) };
  rule.guard = obj(rule.guard);
  if (rule.guard && 'paths' in rule.guard) rule.guard.paths = strings(rule.guard.paths);
  rule.anchors = (Array.isArray(rule.anchors) ? rule.anchors : []).filter((a) => typeof a?.path === 'string');
  rule.ends_when = obj(rule.ends_when);
  if (rule.ends_when && rule.ends_when.value != null) rule.ends_when.value = String(rule.ends_when.value);
  rule.rewrite = obj(rule.rewrite);
  rule.source = obj(rule.source);
  rule.why = typeof rule.why === 'string' ? rule.why : null;
  rule.status = typeof rule.status === 'string' ? rule.status : 'active';
  return rule;
}

// Frontmatter lines are `key: <JSON>`, which is also valid YAML.
function parseRule(text) {
  const m = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const rule = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv) continue;
    try { rule[kv[1]] = JSON.parse(kv[2]); } catch { rule[kv[1]] = kv[2]; }
  }
  return sanitize(rule);
}

function readRules(root) {
  let names;
  try { names = fs.readdirSync(rulesDir(root)); } catch { return []; }
  return names.filter((n) => n.endsWith('.md')).sort().map((n) => {
    const rule = parseRule(fs.readFileSync(path.join(rulesDir(root), n), 'utf8'));
    return rule && Object.defineProperty(rule, 'file', { value: n, enumerable: false, writable: true });
  }).filter(Boolean);
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').split('-').slice(0, 6).join('-');

function saveRule(root, rule) {
  ensureDirs(root);
  const scrub = makeScrubber(root);
  const clean = scrub.deep({ ...rule });
  // Patterns and globs are code: the guessing rules would silently change what they match.
  const exact = (v) => (Array.isArray(v) ? v.map(exact) : typeof v === 'string' && !scrub.holdsSecret(v) ? v : scrub.deep(v));
  for (const [field, keys] of [['guard', ['command_regex', 'content_regex', 'paths']], ['scope', ['commands', 'paths']]]) {
    for (const key of keys) if (rule[field]?.[key]) clean[field][key] = exact(rule[field][key]);
  }
  // The plugin's own hashes: lifecycle checks compare against them.
  const hash = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
  if (hash(rule.base)) clean.base = rule.base;
  if (hash(rule.ends_when?.tip)) clean.ends_when.tip = rule.ends_when.tip;
  (rule.anchors || []).forEach((a, i) => { if (hash(a?.sha)) clean.anchors[i].sha = a.sha; });
  const file = rule.file || `${clean.id}-${slug(clean.statement) || 'rule'}.md`;
  const body = Object.entries(clean).map(([k, v]) => `${k}: ${JSON.stringify(v === undefined ? null : v)}`).join('\n');
  writeAtomic(path.join(rulesDir(root), file), `---\n${body}\n---\n`);
  return clean;
}

const nextId = (rules) => `R${String(rules.reduce((n, r) => Math.max(n, Number(r.id.slice(1)) || 0), 0) + 1).padStart(3, '0')}`;

// Two branches can each record R001, and git merges both files without complaint.
function renumberDuplicates(root) {
  const rules = readRules(root);
  const seen = new Set();
  for (const rule of [...rules].sort((a, b) => String(a.said_at).localeCompare(String(b.said_at)))) {
    if (!seen.has(rule.id)) { seen.add(rule.id); continue; }
    const old = path.join(rulesDir(root), rule.file);
    rule.id = nextId(rules);
    rule.file = null;
    saveRule(root, rule);
    fs.unlinkSync(old);
    seen.add(rule.id);
  }
}

module.exports = { renumberDuplicates, memDir, rulesDir, readRules, saveRule, nextId, loadState, updateState, withLock, writeAtomic };

'use strict';
// Ends rules whose condition is met, follows renames and marks rules stale when the code they point at is gone.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
const { git, head, branchTip, mainRefs, isAncestor, renamedTo, currentBranch } = require('./git');
const { readRules, saveRule, loadState, updateState, renumberDuplicates } = require('./store');
const { globToRegex } = require('./match');
const { compile, endText, channel } = require('./compile');

// Exit status 1 means "no match"; any other failure must not end a rule.
const symbolGone = (root, symbol) => head(root) !== null && spawnSync('git',
  ['grep', '-qwF', '--untracked', '-e', symbol, '--', '.', ':!.claude', ':!CLAUDE.md'], { cwd: root, timeout: 5000 }).status === 1;
// Sizes are compared first: reading every watched file on every prompt is too slow.
const MAX_HASH = 5e6;
const sizeOf = (root, p) => { try { return fs.statSync(path.resolve(root, p)).size; } catch { return -1; } };
const hashOf = (root, p) => {
  try {
    if (sizeOf(root, p) > MAX_HASH) return null;
    const body = fs.readFileSync(path.resolve(root, p));
    return createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
  } catch { return null; }
};

// An identical file that was not there when the rule was made. Empty files are all alike.
function twinOf(root, anchor, base) {
  if (!anchor.sha || !(anchor.size > 0)) return null;
  const found = trackedFiles(root).filter((f) => sizeOf(root, f) === anchor.size && hashOf(root, f) === anchor.sha
    && !(base && git(root, 'cat-file', '-e', `${base}:${f}`) !== null));
  return found.find((f) => path.basename(f) === path.basename(anchor.path)) || (found.length === 1 ? found[0] : null);
}

const exists = (root, p) => fs.existsSync(path.resolve(root, p));

function trackedFiles(root) {
  const out = git(root, 'ls-files', '-co', '--exclude-standard');
  return out ? out.split('\n').filter((f) => exists(root, f)) : [];
}

// Recorded when a rule is made, so that later checks have something to compare against.
function snapshot(root, rule) {
  const globs = rule.scope?.paths || [];
  const matchers = globs.map(globToRegex);
  rule.anchors = trackedFiles(root).filter((f) => matchers.some((m) => m.test(f))).slice(0, 8).map((p) => ({ path: p, sha: hashOf(root, p), size: sizeOf(root, p) }));
  rule.base = head(root);
  if (rule.ends_when?.type === 'branch_merged') {
    const tip = branchTip(root, rule.ends_when.value);
    rule.ends_when.into = currentBranch(root);
    rule.ends_when.seen_unmerged = Boolean(tip) && !mainRefs(root, rule.ends_when.value, rule.ends_when.into).some((m) => isAncestor(root, tip, m));
    if (tip) rule.ends_when.tip = tip;
  }
  return rule;
}

// Squash and rebase merges leave the branch tip unreachable, so compare what it changed.
function landed(root, tip, ref) {
  const base = git(root, 'merge-base', ref, tip);
  if (!base || base === tip) return false;
  const picked = git(root, 'cherry', ref, tip);
  if (picked && picked.split('\n').every((l) => l.startsWith('-'))) return true;
  const files = (git(root, 'diff', '--name-only', base, tip) || '').split('\n').filter(Boolean);
  return files.length > 0 && files.length <= 500 && git(root, 'diff', '--name-only', tip, ref, '--', ...files) === '';
}

function branchMerged(root, rule) {
  const e = rule.ends_when;
  const current = branchTip(root, e.value);
  const tip = current || e.tip;
  const refs = mainRefs(root, e.value, e.into);
  const merged = Boolean(tip) && refs.some((m) => isAncestor(root, tip, m));
  let changed = false;
  if (current && current !== e.tip) { e.tip = current; changed = true; }
  // A new branch with no commits of its own counts as "merged" to git, so we must have seen it ahead first.
  if (tip && !merged && !e.seen_unmerged) { e.seen_unmerged = true; changed = true; }
  const name = e.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mergeCommit = rule.base && refs.some((m) => git(root, 'log', '--merges', '-E', '--format=%h',
    `--grep=(branch '|from [^ ]+/)${name}('| |$)`, `${rule.base}..${m}`));
  const squashed = Boolean(tip) && !merged && e.seen_unmerged && refs.some((m) => landed(root, tip, m));
  return { done: (merged && e.seen_unmerged) || Boolean(mergeCommit) || squashed, changed };
}

function conditionMet(root, rule, session) {
  const e = rule.ends_when;
  if (!e) return { done: false };
  switch (e.type) {
    case 'branch_merged': return branchMerged(root, rule);
    case 'file_exists': return { done: exists(root, e.value) };
    case 'file_absent': return { done: !exists(root, e.value) };
    case 'symbol_absent': return { done: symbolGone(root, e.value) };
    case 'date_after': {
      // A bare date means the end of that day where the person is, not in UTC.
      const at = Date.parse(e.value.length <= 10 ? `${e.value}T23:59:59.999` : e.value);
      return { done: !Number.isNaN(at) && Date.now() > at };
    }
    case 'end_of_session': {
      const owner = rule.source?.session;
      // Another window still open on that session keeps its rule. A crashed one is forgotten after 12 hours.
      const running = Date.now() - (loadState(root).alive[owner] || 0) < 12 * 3600e3;
      return { done: Boolean(session && owner && owner !== session && !running) };
    }
    default: return { done: false };
  }
}

// Returns { moved, missing } and rewrites the rule's paths when files were renamed.
function followAnchors(root, rule) {
  const moved = [], missing = [];
  let repointed = false;
  for (const anchor of rule.anchors || []) {
    if (exists(root, anchor.path)) continue;
    // `git diff -M` misses a plain `mv`, so also look for an identical file.
    const to = renamedTo(root, rule.base, anchor.path) || twinOf(root, anchor, rule.base);
    if (to && exists(root, to)) {
      moved.push([anchor.path, to]);
      anchor.path = to;
    } else missing.push(anchor.path);
  }
  for (const [from, to] of moved) {
    const repoint = (globs) => globs && globs.map((g) => {
      if (g === from) return to;
      const prefix = g.replace(/\/?\*.*$/, '');
      const rest = g.slice(prefix.length);
      if (!prefix || !from.startsWith(`${prefix}/`)) return g;
      // One file leaving a folder does not move the rule while the folder is still in use.
      const matcher = globToRegex(g);
      if (trackedFiles(root).some((f) => matcher.test(f))) return g;
      const tail = from.slice(prefix.length);
      return to.endsWith(tail) ? to.slice(0, -tail.length) + rest : g;
    });
    const old = rule.scope?.paths || [];
    if (rule.scope?.paths) rule.scope.paths = repoint(rule.scope.paths);
    // The rule's own words name the old place too. The quote stays as it was said.
    old.forEach((glob, i) => {
      const [was, now] = [glob, rule.scope.paths[i]].map((g) => g.replace(/\/?\*.*$/, ''));
      if (was === now) return;
      repointed = true;
      for (const field of ['statement', 'why']) if (rule[field]) rule[field] = rule[field].split(was).join(now);
    });
    if (rule.guard?.paths) rule.guard.paths = repoint(rule.guard.paths);
  }
  return { moved, missing, repointed };
}

// Runs every check and returns plain-language notes about what changed.
function refresh(root, { session } = {}) {
  renumberDuplicates(root);
  const rules = readRules(root);
  if (!rules.length) return [];
  const notes = [];
  const current = session || loadState(root).session;
  const branch = currentBranch(root);
  // Checking out another branch can bring files back: undo what only held over there.
  for (const rule of rules.filter((r) => r.status === 'stale' || (r.status === 'expired' && r.ended_on !== undefined))) {
    const back = rule.status === 'stale'
      ? (rule.anchors || []).some((a) => exists(root, a.path)) && !(rule.symbol && symbolGone(root, rule.symbol))
      : rule.ended_on !== branch && !conditionMet(root, rule, current).done;
    if (!back) continue;
    Object.assign(rule, { status: 'active', invalid_at: null });
    delete rule.ended_reason;
    delete rule.ended_on;
    saveRule(root, rule);
    notes.push(`${rule.id} applies again on this branch: "${rule.statement}".`);
  }
  for (const rule of rules.filter((r) => r.status === 'active')) {
    const { done, changed } = conditionMet(root, rule, current);
    if (done) {
      rule.status = 'expired';
      rule.invalid_at = new Date().toISOString();
      rule.ended_reason = `condition met: ${endText(rule.ends_when)}`;
      // What files exist depends on the branch; a merge or a date does not.
      if (['file_exists', 'file_absent', 'symbol_absent'].includes(rule.ends_when.type)) rule.ended_on = branch;
      saveRule(root, rule);
      notes.push(`${rule.id} has ended (${rule.ended_reason}): "${rule.statement}" no longer applies.`);
      continue;
    }
    const { moved, missing, repointed } = followAnchors(root, rule);
    if (repointed) notes.push(`${rule.id} now points at ${moved.map(([a, b]) => `${b} (was ${a})`).join(', ')}.`);
    const symbol = rule.symbol && symbolGone(root, rule.symbol);
    // A folder rule stays while anything still matches its globs.
    const inUse = () => { const globs = (rule.scope?.paths || []).map(globToRegex); return trackedFiles(root).some((f) => globs.some((g) => g.test(f))); };
    const allGone = symbol || ((rule.anchors || []).length > 0 && missing.length === rule.anchors.length && !inUse());
    // A heavily rewritten file may have outgrown the rule: ask once, keep applying it.
    let rewritten = false;
    for (const a of rule.anchors || []) {
      const now = a.size >= 800 ? sizeOf(root, a.path) : -1;
      if (now < 0 || Math.abs(now - a.size) / a.size <= 0.5) continue;
      notes.push(`${rule.id}: ${a.path} has changed a lot since "${rule.statement}" was agreed. Check it still holds.`);
      Object.assign(a, { size: now, sha: hashOf(root, a.path) });
      rewritten = true;
    }
    if (allGone) {
      rule.status = 'stale';
      rule.ended_reason = `the code it points at is gone: ${symbol ? rule.symbol : missing.join(', ')}`;
      notes.push(`${rule.id} is stale (${rule.ended_reason}): "${rule.statement}". Ask whether to keep, update or retire it (review_stale).`);
    }
    if (changed || moved.length || rewritten || allGone) saveRule(root, rule);
  }
  compile(root);
  if (notes.length) updateState(root, (s) => { s.notices = [...s.notices, ...notes].slice(-10); });
  return notes;
}

const UNUSED_AFTER = 10;

// Rules we can see being used (by folder or task), never loaded in many sessions. Guarded rules are exempt.
function proposeRetiring(root) {
  const candidates = readRules(root).filter((r) => r.status === 'active' && !r.guard && !r.rewrite
    && ['paths', 'tasks'].includes(channel(r)));
  if (!candidates.length) return [];
  return updateState(root, (s) => {
    const due = candidates.filter((r) => !s.hits[r.id] && !s.proposed[r.id] && s.sessions - (r.session_number ?? s.sessions) >= UNUSED_AFTER);
    for (const r of due) s.proposed[r.id] = true;
    return due;
  });
}

module.exports = { symbolGone, refresh, snapshot, conditionMet, proposeRetiring, UNUSED_AFTER };

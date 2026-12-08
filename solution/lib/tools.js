'use strict';
// What Claude can do with the memory. Used by the MCP server and the tests.
const { readRules, saveRule, nextId, loadState, updateState, withLock } = require('./store');
const { git, userName } = require('./git');
const { instructionLines } = require('./instructions');
const checks = require('./checks');
const { replay: runReplay } = require('./replay');
const { snapshot, refresh, conditionMet } = require('./lifecycle');
const { compile, line, channel, endText } = require('./compile');
const { overlap, words, compileRegex } = require('./match');

const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String).filter(Boolean);
// For a line a person wrote, "who and when" comes from git, not from whoever is in this session.
function author(root, statement) {
  const best = instructionLines(root).map((l) => ({ l, ...overlap(l.text, statement) })).sort((a, b) => b.ratio - a.ratio)[0];
  if (!best || !best.shared) return null;
  const blame = git(root, 'blame', '--porcelain', '-L', `${best.l.number},${best.l.number}`, '--', best.l.file) || '';
  const name = blame.match(/^author (.+)$/m)?.[1];
  const time = blame.match(/^author-time (\d+)$/m)?.[1];
  if (!name || name === 'Not Committed Yet') return { name: `written in ${best.l.file}` };
  return { name: `${name} in ${best.l.file}`, at: new Date(Number(time) * 1000).toISOString() };
}

const END_TYPES = ['branch_merged', 'file_exists', 'file_absent', 'symbol_absent', 'date_after', 'end_of_session', 'manual'];

function build(root, a) {
  const kind = a.kind || 'practice';
  const paths = list(a.paths), commands = list(a.commands), tasks = list(a.tasks);
  const g = a.guard || {};
  const guard = {};
  const guardPaths = list(g.paths || g.path_glob);
  if (guardPaths.length) guard.paths = guardPaths;
  else if (paths.length && (kind === 'prohibition' || g.content_regex)) guard.paths = paths;
  for (const key of ['command_regex', 'content_regex']) {
    if (!g[key]) continue;
    if (!compileRegex(g[key])) throw new Error(`guard.${key} is not a valid regular expression: ${g[key]}`);
    guard[key] = g[key];
  }
  if (a.ends_when && !END_TYPES.includes(a.ends_when.type)) throw new Error(`ends_when.type must be one of ${END_TYPES.join(', ')}`);
  const now = new Date().toISOString();
  const name = userName(root);
  const inferred = a.said_by === 'inferred-from-failure';
  const written = a.from_claude_md ? author(root, String(a.statement)) : null;
  return {
    id: null,
    session_number: loadState(root).sessions,
    statement: String(a.statement).trim(),
    why: a.why ? String(a.why).trim() : null,
    kind,
    said_by: written?.name || (inferred ? 'learned from a failure' : name || 'user'),
    said_at: written?.at || now,
    source: { session: loadState(root).session, quote: a.quote ? String(a.quote).slice(0, 200) : null },
    origin: a.from_claude_md ? 'claude-md' : 'session',
    scope: { paths, commands, tasks },
    symbol: a.symbol ? String(a.symbol) : null,
    guard: Object.keys(guard).length ? guard : null,
    rewrite: a.rewrite?.from && a.rewrite?.to ? { from: a.rewrite.from.trim(), to: a.rewrite.to.trim() } : null,
    ends_when: a.ends_when ? { type: a.ends_when.type, value: a.ends_when.value ?? null } : null,
    valid_from: now,
    invalid_at: null,
    status: 'active',
    superseded_by: null,
  };
}

const find = (root, id) => {
  const rule = readRules(root).find((r) => r.id === String(id).toUpperCase());
  if (!rule) throw new Error(`No rule ${id}. Use list_rules to see them.`);
  return rule;
};

function done(root, text) {
  compile(root);
  updateState(root, (s) => { s.pending = false; s.lesson = false; });
  return text;
}

function retire(root, rule, status, reason, by) {
  rule.status = status;
  rule.invalid_at = new Date().toISOString();
  rule.ended_reason = reason;
  if (by) rule.superseded_by = by;
  saveRule(root, rule);
  updateState(root, (s) => { delete s.violations[rule.id]; });
}

function remember(root, a) {
  if (!a.statement) throw new Error('statement is required');
  const result = withLock(root, () => {
    const rules = readRules(root);
    const active = rules.filter((r) => r.status === 'active');
    const old = a.supersedes ? find(root, a.supersedes) : null;
    if (!old) {
      const plain = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const same = active.find((r) => plain(r.statement) === plain(a.statement));
      if (same) return { duplicate: same };
      const close = active.find((r) => overlap(r.statement, a.statement).ratio >= 0.5);
      if (close && !a.distinct) return { close };
    }
    const rule = build(root, a);
    rule.id = nextId(rules);
    snapshot(root, rule);
    if (rule.ends_when && rule.ends_when.type !== 'end_of_session' && conditionMet(root, structuredClone(rule), null).done) {
      throw new Error(`Not recorded: "${endText(rule.ends_when)}" is already true, so the rule would end at once. Check the name or date.`);
    }
    return { rule: saveRule(root, rule), old };
  });
  if (result.duplicate) return done(root, `Already recorded: ${line(result.duplicate)} Nothing changed.`);
  if (result.close) return `A similar rule exists: ${line(result.close)}\nIf the new one replaces it, call remember again with supersedes "${result.close.id}". If both are true at once, call again with distinct true.`;
  const { rule, old } = result;
  if (old) retire(root, old, 'superseded', `replaced by ${rule.id}`, rule.id);
  const where = {
    written: 'It stays where it is written; the plugin now watches it.',
    paths: `It loads when files in ${rule.scope.paths.join(', ')} are touched.`,
    tasks: `It is added to prompts about ${rule.scope.tasks.join(', ')}.`,
    'claude-md': 'It is in the generated block of CLAUDE.md.',
  }[channel(rule)];
  const notes = [`Recorded ${line(rule)}`, where];
  if (old) notes.push(`${old.id} is superseded.`);
  if (rule.guard) notes.push('Breaking it asks the person first; the third time it is blocked.');
  if (a.replaces_line) notes.push(`Now delete or correct this outdated line with the Edit tool, so the instructions don't contradict each other: ${a.replaces_line}`);
  return done(root, notes.join('\n'));
}

const supersede = (root, a) => {
  const old = find(root, a.id);
  return remember(root, {
    kind: old.kind, why: old.why, paths: old.scope?.paths, commands: old.scope?.commands, tasks: old.scope?.tasks,
    guard: old.guard || undefined, ends_when: old.ends_when || undefined,
    rewrite: old.rewrite || undefined, symbol: old.symbol || undefined, ...a, supersedes: old.id,
  });
};

function expire(root, a) {
  const rule = find(root, a.id);
  retire(root, rule, 'expired', a.reason || 'lifted');
  return done(root, `${rule.id} no longer applies.`);
}

function enforce(root, a) {
  const rule = find(root, a.id);
  const built = build(root, { statement: rule.statement, kind: 'prohibition', paths: rule.scope?.paths, guard: a.guard });
  if (!built.guard) throw new Error('guard needs paths, command_regex or content_regex');
  rule.guard = built.guard;
  saveRule(root, rule);
  return done(root, `${rule.id} is now enforced.`);
}

const describe = (r) => [
  `${r.id} [${r.status}] ${r.statement}`,
  `  why: ${r.why || 'not given'}`,
  `  said by ${r.said_by} on ${r.said_at}${r.source?.quote ? `: "${r.source.quote}"` : ''}`,
  r.ends_when ? `  ends: ${r.ends_when.type} ${r.ends_when.value || ''}` : null,
  r.ended_reason ? `  ${r.ended_reason}` : null,
].filter(Boolean).join('\n');

function why(root, a) {
  refresh(root);
  const rules = readRules(root);
  const q = String(a.query || '');
  const asked = words(q);
  const hits = rules.map((r) => ({
    r,
    score: r.id === q.toUpperCase() ? 100 : [...words(`${r.statement} ${r.why || ''} ${(r.scope?.paths || []).join(' ')} ${(r.scope?.tasks || []).join(' ')}`)].filter((w) => asked.has(w)).length,
  })).filter((h) => h.score).sort((x, y) => y.score - x.score).slice(0, 4);
  return hits.length ? hits.map((h) => describe(h.r)).join('\n') : 'No recorded rule matches that.';
}

function list_rules(root, a = {}) {
  refresh(root);
  const rules = readRules(root).filter((r) => a.all || r.status === 'active' || r.status === 'stale');
  const state = loadState(root);
  return rules.length ? rules.map((r) => `${describe(r)}\n  loaded or applied ${state.hits[r.id] || 0} times, broken ${state.violations[r.id] || 0} times`).join('\n') : 'No rules recorded yet.';
}

function review_stale(root, a) {
  const rule = find(root, a.id);
  if (a.action === 'retire') { retire(root, rule, 'expired', 'retired after going stale'); return done(root, `${rule.id} retired.`); }
  if (a.action === 'update' && !list(a.paths).length) throw new Error('update needs paths');
  if (a.action === 'update') {
    if (rule.guard?.paths) rule.guard.paths = list(a.paths);
    rule.scope.paths = list(a.paths);
  }
  rule.status = 'active';
  delete rule.ended_reason;
  snapshot(root, rule);
  saveRule(root, rule);
  return done(root, `${rule.id} is active again.`);
}

const back_with_check = (root, a) => {
  const file = checks.write(root, find(root, a.id));
  return `Written. Run it with: node ${file} (add a base ref such as origin/main in CI). It passes once the rule ends. Offer to add it to the project's pre-commit hook or CI.`;
};

const replay = (root, a) => runReplay(root, String(a.id).toUpperCase(), String(a.prompt));

module.exports = { remember, supersede, expire, enforce, why, list_rules, review_stale, back_with_check, replay, END_TYPES };

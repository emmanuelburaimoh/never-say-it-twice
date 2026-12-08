'use strict';
// Stops an action that breaks a rule: ask the person twice, then deny.
const { readRules, updateState } = require('./store');
const { matchesAny, relative, compileRegex } = require('./match');
const { line, channel } = require('./compile');

const DENY_FROM = 3;
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const WRITES = /(^|[|;&(]\s*)(sed\s+(-\S+\s+)*-i|tee\b|mv\b|rm\b|cp\b|truncate\b|dd\b|git\s+(checkout|restore|rm|mv)\b)|(^|[^0-9&>])>{1,2}\s*[^&\s]/;

const newText = (input) => [input.content, input.new_string, input.new_source, ...(input.edits || []).map((e) => e.new_string)].filter(Boolean).join('\n');
const segments = (command) => command.split(/&&|\|\||;|\n|\|/).map((s) => s.trim());

function breaks(root, rule, tool, input) {
  const g = rule.guard;
  if (!g) return false;
  if (EDIT_TOOLS.test(tool)) {
    const file = input.file_path || input.notebook_path;
    if (!file || (!g.paths?.length && !g.content_regex)) return false;
    const rel = relative(root, file);
    if (rel.startsWith('.claude/memory/') || (g.paths?.length && !matchesAny(g.paths, rel))) return false;
    if (g.content_regex) return Boolean(compileRegex(g.content_regex)?.test(newText(input)));
    return true;
  }
  if (tool === 'Bash') {
    const command = input.command || '';
    if (g.command_regex) return segments(command).some((s) => compileRegex(g.command_regex)?.test(s));
    if (g.paths?.length && !g.content_regex && WRITES.test(command)) {
      return command.split(/[\s'"=<>]+/).filter(Boolean).some((t) => matchesAny(g.paths, relative(root, t)));
    }
  }
  return false;
}

// Lessons: swap a command known to fail for the one known to work.
function rewrite(command, rules) {
  for (const rule of rules) {
    const { from, to } = rule.rewrite || {};
    if (!from || !to || to.includes('[redacted]')) continue;
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|&&\\s*|;\\s*|\\|\\|\\s*)${escaped}(?=$|\\s|&&|;|\\|)`);
    if (re.test(command) && !command.includes(to)) return { rule, command: command.replace(re, (_, lead) => lead + to) };
  }
  return null;
}

// Returns the PreToolUse answer, or null to let the call through untouched.
function check(root, tool, input) {
  const rules = readRules(root).filter((r) => r.status === 'active');
  const broken = rules.filter((r) => !r.rewrite && breaks(root, r, tool, input));
  if (broken.length) {
    const counts = updateState(root, (s) => broken.map((r) => (s.violations[r.id] = (s.violations[r.id] || 0) + 1)));
    const deny = counts.some((n) => n >= DENY_FROM);
    const why = broken.map((r, i) => `${line(r)} Attempt ${counts[i]} against this rule.`).join('\n');
    return {
      permissionDecision: deny ? 'deny' : 'ask',
      permissionDecisionReason: deny
        ? `Blocked: this rule has now been broken ${Math.max(...counts)} times.\n${why}\nDo not work around it. If the rule should change, ask the person and use the expire or supersede tool.`
        : `This breaks a project rule.\n${why}`,
    };
  }
  if (tool === 'Bash') {
    const fix = rewrite(input.command || '', rules);
    if (fix) {
      updateState(root, (s) => { s.hits[fix.rule.id] = (s.hits[fix.rule.id] || 0) + 1; });
      return {
        permissionDecision: 'ask',
        permissionDecisionReason: `Changed to \`${fix.command}\`. ${line(fix.rule)}`,
        updatedInput: { ...input, command: fix.command },
        additionalContext: `The command was changed to \`${fix.command}\` because of ${fix.rule.id}: ${fix.rule.statement}`,
      };
    }
  }
  // Rules scoped to a command, with nothing to block: remind once per session.
  if (tool === 'Bash') {
    const due = rules.filter((r) => channel(r) !== 'paths' && (r.scope?.commands || []).some((c) => compileRegex(c)?.test(input.command || '')));
    const fresh = !due.length ? [] : updateState(root, (s) => due.filter((r) => {
      if (s.seen[r.id] === s.session) return false;
      s.seen[r.id] = s.session;
      s.hits[r.id] = (s.hits[r.id] || 0) + 1;
      return true;
    }));
    if (fresh.length) return { additionalContext: `Project rules for this command:\n${fresh.map(line).join('\n')}` };
  }
  return null;
}

module.exports = { check, breaks, rewrite, DENY_FROM };

'use strict';
// Stops an action that breaks a rule: ask the person twice, then deny.
const fs = require('fs');
const path = require('path');
const { readRules, updateState } = require('./store');
const { matchesAny, relative, compileRegex } = require('./match');
const { line, channel } = require('./compile');

const DENY_FROM = 3;
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const CHANGES_ARGS = /^(sed\s+(\S+\s+)*?-i|tee\b|mv\b|rm\b|truncate\b|git\s+(checkout|restore|rm|mv)\b)/;

// Splits on ; && || | but not inside quotes, and drops leading VAR=x, sudo and env.
function segments(command) {
  const parts = (String(command).match(/'[^']*'|"(?:\\.|[^"\\])*"|&&|\|\||[;|\n]|[^'";|&\n]+|./g) || []).reduce((out, t) => {
    if (/^(&&|\|\||[;|\n])$/.test(t)) out.push(''); else out[out.length - 1] += t;
    return out;
  }, ['']);
  return parts.map((s) => s.trim().replace(/^((\w+=\S*|sudo|env)\s+)+/, '')).filter(Boolean);
}

// The files a shell segment would change: redirect targets, and arguments of commands that write.
function written(segment) {
  const unquote = (t) => t.replace(/["']/g, '').replace(/\\(.)/g, '$1');
  // Words as the shell would see them: quotes and backslashes keep spaces together.
  const words = (s) => s.match(/(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\])+/g) || [];
  const tokens = words(segment);
  const targets = [], args = [];
  for (let i = 0; i < tokens.length; i++) {
    const redirect = tokens[i].match(/^\d?>{1,2}(.*)$/) || tokens[i].match(/^[^"']*?>{1,2}(.*)$/);
    if (!redirect) { args.push(tokens[i]); continue; }
    const target = redirect[1] || tokens[++i] || '';
    if (!target.startsWith('&')) targets.push(target);
  }
  if (CHANGES_ARGS.test(segment)) targets.push(...args.slice(1));
  else if (args[0] === 'cp') targets.push(args[args.length - 1]);
  return targets.map(unquote).filter((t) => t && !t.startsWith('-'));
}

// How many more matches the edit adds than were there before.
function adds(root, tool, input, re) {
  const count = (s) => (String(s || '').match(new RegExp(re.source, 'gm')) || []).length;
  if (tool === 'Write') {
    let before = '';
    try { before = fs.readFileSync(path.resolve(root, input.file_path), 'utf8'); } catch {}
    return count(input.content) > count(before);
  }
  const edits = input.edits || [input];
  return edits.some((e) => count(e.new_string ?? e.new_source) > count(e.old_string));
}

function breaks(root, rule, tool, input, cwd = root) {
  const g = rule.guard;
  if (!g) return false;
  if (EDIT_TOOLS.test(tool)) {
    const file = input.file_path || input.notebook_path;
    if (!file || (!g.paths?.length && !g.content_regex)) return false;
    const rel = relative(root, file);
    if (rel.startsWith('.claude/memory/') || (g.paths?.length && !matchesAny(g.paths, rel))) return false;
    if (g.content_regex) {
      const re = compileRegex(g.content_regex);
      return Boolean(re) && adds(root, tool, input, re);
    }
    return true;
  }
  if (tool === 'Bash') {
    const command = input.command || '';
    if (g.command_regex) return segments(command).some((s) => compileRegex(g.command_regex)?.test(s));
    if (g.paths?.length && !g.content_regex) {
      // Follow `cd`, so a path is judged from where the command would really run.
      let dir = path.resolve(root, cwd);
      return segments(command).some((s) => {
        const cd = s.match(/^\(?\s*(?:cd|pushd)\s+["']?([^"')\s]+)/);
        if (cd) { dir = path.resolve(dir, cd[1]); return false; }
        return written(s).some((t) => matchesAny(g.paths, relative(root, path.resolve(dir, t))));
      });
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
function check(root, tool, input, cwd) {
  const rules = readRules(root).filter((r) => r.status === 'active');
  const broken = rules.filter((r) => !r.rewrite && breaks(root, r, tool, input, cwd));
  if (broken.length) {
    // Failing to count must never let the action through.
    let counts = broken.map(() => 1);
    try { counts = updateState(root, (s) => broken.map((r) => (s.violations[r.id] = (s.violations[r.id] || 0) + 1))); } catch {}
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

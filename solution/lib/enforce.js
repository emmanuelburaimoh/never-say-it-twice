'use strict';
// Stops an action that breaks a rule: ask the person once, then deny.
const fs = require('fs');
const path = require('path');
const { readRules, updateState } = require('./store');
const { matchesAny, relative, compileRegex } = require('./match');
const { line, channel, BLOCK } = require('./compile');
const { git } = require('./git');
const { globToRegex } = require('./match');

const DENY_FROM = 2;
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
const REMOVES = /^(rm|truncate|git\s+(checkout|restore|rm))\b/;
const MOVES = /^(mv|git\s+mv)\b/;
const IN_PLACE = /^(sed\s+(\S+\s+)*?(-i|--in-place)|(perl|ruby)\s+(\S+\s+)*?-[a-hj-zA-Z0-9]*i|tee\b)/;
const FORMATS = /^((npx|bunx|yarn|pnpm)\s+((exec|dlx)\s+)?)?(prettier\b.*\s(--write|-w)\b|eslint\b.*\s--fix\b|biome\b.*\s--(write|fix)\b|ruff\s+(format\b|.*--fix\b)|black\b(?!.*\s--(check|diff))|gofmt\b.*\s-w\b)/;
const SHELL_C = /^(?:ba|z|da)?sh\s+(?:-\w+\s+)*?-\w*c\s+(["'])([\s\S]*)\1/;
const SCRIPT_C = /^(?:python[\d.]*|node|ruby|perl)\s+(?:-\w+\s+)*?-[ce]\s+(["'])([\s\S]*)\1/;
const SCRIPT_WRITES = /open\([^)]*,\s*["'][wax]|\.open\(\s*["'][wax]|writeFile|appendFile|write_text|write_bytes|unlink|rmSync|rmtree|os\.remove|rename|truncate/;
const OWN = /^\.claude\/(memory(\/|$)|rules\/mem-)/;
const unquote = (t) => t.replace(/["']/g, '').replace(/\\(.)/g, '$1');

// Splits on ; && || | but not inside quotes, and drops leading VAR=x, sudo and env.
function segments(command) {
  const parts = (String(command).match(/'[^']*'|"(?:\\.|[^"\\])*"|&&|\|\||[;|\n]|[^'";|&\n]+|./g) || []).reduce((out, t) => {
    if (/^(&&|\|\||[;|\n])$/.test(t)) out.push(''); else out[out.length - 1] += t;
    return out;
  }, ['']);
  return parts.map((s) => s.trim().replace(/^((\w+=\S*|sudo|env)\s+)+/, '')).filter(Boolean);
}

// The files a shell segment would change: redirect targets, and arguments of commands that write.
// `tree` means a folder given as a target takes everything under it along.
function written(segment) {
  // Words as the shell would see them: quotes and backslashes keep spaces together.
  const words = (s) => s.match(/(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\])+/g) || [];
  const tokens = words(segment);
  const targets = [], args = [];
  for (let i = 0; i < tokens.length; i++) {
    const redirect = tokens[i].match(/^\d?(>{1,2})(.*)$/) || tokens[i].match(/^[^"']*?(>{1,2})(.*)$/);
    if (!redirect) { args.push(tokens[i]); continue; }
    const target = redirect[2] || tokens[++i] || '';
    if (!target.startsWith('&')) targets.push({ file: target, how: redirect[1] === '>>' ? 'append' : 'write' });
  }
  const rest = args.slice(args[0] === 'git' ? 2 : 1);
  const add = (files, how, tree) => targets.push(...files.map((file) => ({ file, how, tree })));
  // `git restore --staged` only unstages: the file stays as it is.
  if (/^git\s+restore\b(?!.*\s(--worktree|-W)\b).*\s(--staged|-S)\b/.test(segment)) return targets;
  if (REMOVES.test(segment)) add(rest, 'remove', true);
  else if (MOVES.test(segment)) { add(rest.slice(0, -1), 'remove', true); add(rest.slice(-1), 'write'); }
  else if (IN_PLACE.test(segment)) add(rest, 'write');
  else if (FORMATS.test(segment)) add(rest, 'format', true);
  else if (args[0] === 'cp') add(args.slice(-1), 'write');
  return targets.map((t) => ({ ...t, file: unquote(t.file) })).filter((t) => t.file && !t.file.startsWith('-'));
}

// `find ... -delete` removes whatever its starting folders and -name pick out.
function found(segment) {
  if (!/^find\s.*\s(-delete\b|-exec\s+rm\b)/.test(segment)) return [];
  const starts = segment.slice(4).split(/\s-/)[0].trim().split(/\s+/).filter(Boolean);
  const name = segment.match(/\s-i?name\s+["']?([^"'\s]+)/)?.[1];
  return (starts.length ? starts : ['.']).map((s) => ({ file: name ? `${s}/**/${name}` : s, how: 'remove', tree: true }));
}

// A patch names the files it changes, so read it.
function patched(segment, dir) {
  if (!/^(git\s+(apply|am)|patch)\b/.test(segment) || /\s--(check|stat|numstat|summary|dry-run)\b/.test(segment)) return [];
  return segment.split(/\s+/).slice(1).flatMap((arg) => {
    let text = '';
    try { text = fs.readFileSync(path.resolve(dir, arg.replace(/^<|["']/g, '')), 'utf8'); } catch {}
    return [...text.matchAll(/^(?:\+\+\+|---) [ab]\/([^\t\n]+)/gm)].map((m) => ({ file: m[1], how: 'write' }));
  });
}

// Everything a command line would change, with paths seen from the project root.
function shellWrites(root, command, cwd = root) {
  // Follow `cd`, so a path is judged from where the command would really run.
  let dir = path.resolve(root, cwd);
  const out = [];
  for (const s of segments(command)) {
    const cd = s.match(/^\(?\s*(?:cd|pushd)\s+["']?([^"')\s]+)/);
    if (cd) { dir = path.resolve(dir, cd[1]); continue; }
    const inner = s.match(SHELL_C);
    if (inner) { out.push(...shellWrites(root, inner[2].replace(/\\(["\\$])/g, '$1'), dir)); continue; }
    const script = s.match(SCRIPT_C)?.[2];
    if (script && SCRIPT_WRITES.test(script)) out.push({ script, how: 'script' });
    out.push(...[...written(s), ...found(s), ...patched(s, dir)].map((t) => ({ ...t, rel: relative(root, path.resolve(dir, t.file)) })));
  }
  return out;
}

// Does the command change a file the globs protect, directly or through a folder above it?
function writesInto(root, globs, command, cwd) {
  let cache;
  const guarded = () => (cache ||= [
    ...(git(root, 'ls-files', '-co', '--exclude-standard') || '').split('\n').filter((f) => f && matchesAny(globs, f)),
    ...globs.filter((g) => !/[*?{]/.test(g)),
  ]);
  return shellWrites(root, command, cwd).some((t) => {
    if (t.script) return guarded().some((f) => t.script.includes(f));
    if (/[*?{]/.test(t.rel)) { const m = globToRegex(t.rel); return guarded().some((f) => m.test(f)); }
    return matchesAny(globs, t.rel) || Boolean(t.tree && guarded().some((f) => t.rel === '' || f.startsWith(`${t.rel}/`)));
  });
}

// Would this call change the memory itself? Returns what it would change.
function tampers(root, tool, input, cwd) {
  const claudeMd = () => { try { return fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'); } catch { return ''; } };
  const block = (text) => text.match(BLOCK)?.[0].trim();
  if (EDIT_TOOLS.test(tool)) {
    const file = input.file_path || input.notebook_path;
    if (!file) return null;
    const rel = relative(root, file);
    if (OWN.test(rel)) return rel;
    const before = rel === 'CLAUDE.md' ? claudeMd() : '';
    if (!block(before)) return null;
    const after = tool === 'Write' ? String(input.content || '') : (input.edits || [input]).reduce((text, e) => {
      if (!e.old_string) return text;
      return e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
    }, before);
    return block(after) === block(before) ? null : 'the generated block of CLAUDE.md';
  }
  if (tool !== 'Bash') return null;
  const hit = shellWrites(root, input.command || '', cwd).find((t) => !t.script
    && (OWN.test(t.rel) || (t.how === 'remove' && (t.rel === '.claude' || t.rel === ''))
      || (t.rel === 'CLAUDE.md' && t.how !== 'append' && block(claudeMd()))));
  if (hit) return hit.rel || 'the whole project';
  const script = shellWrites(root, input.command || '', cwd).find((t) => t.script && /\.claude\/(memory|rules\/mem-)/.test(t.script));
  return script ? 'the memory files' : null;
}

const SLASH_COMMENTS = /\.([cm]?[jt]sx?|java|go|rs|c|h|cpp|cs|swift|kt|php|s?css)$/;
const HASH_COMMENTS = /\.(py|rb|sh|ya?ml|toml)$/;

// Strings are matched in the same pass, so a "/*" or "//" inside one does not start a comment.
const SLASH = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|(?<=^|[\s;{}(),])\/\/.*$/gm;
const HASH = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<=^|\s)#.*$/gm;

// Prose in a comment is not code: "note: any of these" is not an `any` type.
function code(text, file) {
  const strip = (re, t) => t.replace(re, (all, string) => string || ' ');
  if (HASH_COMMENTS.test(file)) return strip(HASH, text);
  if (!SLASH_COMMENTS.test(file)) return text;
  const out = strip(SLASH, text);
  // An edit can start inside a block comment: with no opener in sight, drop lines that begin with "*".
  return text.includes('/*') ? out : out.replace(/^\s*\*(\s.*)?$/gm, '');
}

// How many more matches the edit adds than were there before.
function adds(root, tool, input, re, rule) {
  const file = String(input.file_path || input.notebook_path);
  const aboutComments = /comment|todo|fixme/i.test(`${rule.statement} ${re.source}`) || /\\\/\\\/|#/.test(re.source);
  const count = (s) => ((aboutComments ? String(s || '') : code(String(s || ''), file)).match(new RegExp(re.source, 'gm')) || []).length;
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
      return Boolean(re) && adds(root, tool, input, re, rule);
    }
    return true;
  }
  if (tool === 'Bash') {
    const command = input.command || '';
    if (g.command_regex) return segments(command).some((s) => compileRegex(g.command_regex)?.test(s));
    if (g.paths?.length && !g.content_regex) return writesInto(root, g.paths, command, cwd);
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
        ? `Blocked: this is attempt ${Math.max(...counts)} against a project rule.\n${why}\nDo not work around it. If the rule should change, ask the person and use the expire or supersede tool; they are asked to confirm.`
        : `This breaks a project rule. Next time it is blocked.\n${why}`,
    };
  }
  const own = tampers(root, tool, input, cwd);
  if (own) {
    return { permissionDecision: 'ask', permissionDecisionReason: `This changes the project memory (${own}) by hand, which can switch a rule off. The memory tools are the safe way.` };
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

module.exports = { check, breaks, rewrite, written, segments, shellWrites, DENY_FROM };

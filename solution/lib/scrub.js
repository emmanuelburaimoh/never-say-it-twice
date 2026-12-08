'use strict';
// Removes secrets from anything the plugin is about to keep.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MARK = '[redacted]';
const SECRET_NAME = /(key|token|secret|pass|pwd|credential|auth|private|dsn|salt|jwt|database_url|conn(ection)?_?str)/i;
// Values that say nothing: switches, drivers and placeholder words.
const BORING = /^(true|false|yes|no|on|off|null|none|localhost|127\.0\.0\.1|0\.0\.0\.0|development|production|staging|local|test|debug|info|warn|error|password|secret|changeme|default|root|admin|user|mysql|postgres|postgresql|sqlite|redis|mongodb|smtp|file|sync|stack|daily|database)$/i;
// Set by the shell, not secrets, even when an .env repeats them.
const SHELL = /^(PWD|OLDPWD|HOME|PATH|SHELL|USER)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '.next', 'target', 'venv', '.venv', 'Pods']);

const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-(ant-)?[A-Za-z0-9_-]{16,}/g,
  /\b(ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
  /\bhttps:\/\/(hooks\.slack(-gov)?\.com|(ptb\.|canary\.)?discord(app)?\.com\/api\/webhooks)\/[A-Za-z0-9_\/+-]+/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bwhsec_[A-Za-z0-9+/=_-]{16,}/g,
  /\b[srp]k_(live|test)_[A-Za-z0-9]{16,}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
  // Resend: has a capital or a digit, which a snake_case name starting re_ does not.
  /\bre_(?=[a-z_]*[A-Z0-9])[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@'"]+:[^/\s@'"]+@[^\s'"]*/gi,
  /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{12,}=*/g,
];

function envFiles(dir, depth, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0 && !SKIP_DIRS.has(e.name)) envFiles(p, depth - 1, out);
    } else if (/^\.env(rc)?($|\.)|\.env$/.test(e.name) && !/\.(example|sample|template)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

const git = (root, args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
  } catch { return []; }
};

// Files and folders that really exist: naming one is not leaking a secret.
function projectPaths(root) {
  const paths = new Set();
  for (const file of git(root, ['ls-files', '-co', '--exclude-standard'])) {
    const parts = file.split('/');
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join('/'));
  }
  return paths;
}

// Words that are visibly part of the project (folder, file and branch names) are not secrets.
function projectNames(root, paths) {
  const names = new Set([path.basename(root)]);
  for (const p of [...paths, ...git(root, ['branch', '--format=%(refname:short)'])]) {
    for (const part of p.split('/')) { names.add(part); names.add(part.replace(/\.[^.]+$/, '')); }
  }
  return names;
}

function knownValues(root, env, paths) {
  const values = new Set();
  let names;
  const add = (name, raw) => {
    const v = String(raw).trim();
    if (!v || SHELL.test(name) || BORING.test(v)) return;
    if (SECRET_NAME.test(name)) { if (v.length >= 4) values.add(v); return; }
    if (v.length >= 8 && !/^\d{1,6}$/.test(v) && !(names ||= projectNames(root, paths())).has(v)) values.add(v);
  };
  // A value may be quoted over several lines, as private keys often are.
  const assignment = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*[=:][ \t]*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\n]*))/gm;
  for (const file of envFiles(root, 5, [])) {
    // A dangling link or an unreadable file must not stop everything else.
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch {}
    for (const m of text.matchAll(assignment)) {
      const value = m[2] ?? m[3] ?? m[4].replace(/\s+#.*$/, '');
      add(m[1], value);
      for (const part of value.split(/\n|\\n/)) if (part !== value && part.length >= 16 && !part.startsWith('-----')) add(m[1], part);
    }
  }
  for (const [name, v] of Object.entries(env)) if (v && SECRET_NAME.test(name) && !/author/i.test(name) && !/^\//.test(v)) add(name, v);
  return [...values].sort((a, b) => b.length - a.length);
}

// A plain word is only removed where it stands alone, not inside a longer word.
function remover(value) {
  if (!/^[A-Za-z]+$/.test(value) && !/^\d+$/.test(value)) return (s) => s.split(value).join(MARK);
  const re = new RegExp(`(?<![A-Za-z0-9])${value}(?![A-Za-z0-9])`, 'g');
  return (s) => s.replace(re, MARK);
}

// "admin / Tr0ub4dor", "login: jane / hunter2": keep the name, drop the password.
const LOGINS = [
  /([\w.+-]+@[\w-]+\.[\w.-]+\s*\/\s*)(?=[^\s"',;]*[\d!@#$%^&*])([^\s"',;]{4,})/g,
  // "pass: x1y2": a letter and a digit or symbol, so "tests pass: 12/12" stays.
  /\b(pass\s*[:=]\s*["']?)(?!\$|<|process\.env|env\.)(?=[^\s"',;]*[A-Za-z])(?=[^\s"',;]*[\d!@#$%^&*])([^\s"',;]{4,})/gi,
  /\b((?:admin|administrator|root|user|username)\s*\/\s*)(?=[^\s"',;]*[\d!@#$%^&*])([^\s"',;]{4,})/gi,
  /\b((?:log ?in|sign ?in|credentials)\b[^\n/]{0,40}?[\w.@+-]+\s*\/\s*)(?=[^\s"',;]*[\d!@#$%^&*])([^\s"',;]{4,})/gi,
];
// Long hex is a key unless git knows it as a commit or file of this project.
const HEX = /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g;

function looksRandom(t) {
  // Identifiers like OAuth2TokenHandler have a digit or two; random keys have several, scattered.
  return t.length >= 24 && /[a-z]/.test(t) && /[A-Z]/.test(t) && (t.match(/\d+/g) || []).length >= 3;
}

function makeScrubber(root, env = process.env) {
  let cache;
  const paths = () => (cache ||= projectPaths(root));
  const removers = knownValues(root, env, paths).map(remover);
  // Real values and key formats only, without the guesswork below.
  const certain = (s) => {
    let out = s;
    for (const remove of removers) out = remove(out);
    for (const re of PATTERNS) out = out.replace(re, MARK);
    return out;
  };
  const redact = (s) => {
    let out = certain(s);
    // "password is hunter2", "API_KEY=abc123": keep the label, drop the value.
    out = out.replace(
      /((?:password|passwd|passcode|pwd|secret|token|api[_-]?key|access[_-]?key)[A-Za-z0-9_]*["']?\s*(?:is\b|=|:)\s*["']?)([^\s"',;]{4,})/gi,
      // "$DB_PASS" and "process.env.TOKEN" name a secret without being one.
      (all, label, v) => (/[\d!@#$%^&*+=]/.test(v) && v !== MARK && !/^(\$|<|process\.env|os\.environ|env\.|ENV\[)/.test(v) ? label + MARK : all));
    for (const re of LOGINS) out = out.replace(re, (all, label, v) => (v === MARK ? all : label + MARK));
    out = out.replace(HEX, (t) => (git(root, ['cat-file', '-t', t]).length ? t : MARK));
    return out.replace(/[A-Za-z0-9_+=-]{24,}/g, (t) => (looksRandom(t) ? MARK : t));
  };
  const text = (s) => {
    const input = String(s);
    if (redact(input) === input) return input;
    // Set existing paths and globs aside, redact the rest, then put them back.
    const kept = [];
    const masked = input.replace(/[^\s"'`,;()=:]+/g, (token) => {
      const bare = token.replace(/\/?\*.*$/, '').replace(/[./]+$/, '');
      if (!/[./]/.test(token) || !paths().has(bare)) return token;
      kept.push(token);
      return `\u0000${kept.length - 1}\u0000`;
    });
    return redact(masked).replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
  };
  const deep = (v) => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(deep);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]));
    return v;
  };
  return { text, deep, hasSecret: (s) => text(s) !== String(s), holdsSecret: (s) => certain(String(s)) !== String(s) };
}

module.exports = { makeScrubber, MARK };

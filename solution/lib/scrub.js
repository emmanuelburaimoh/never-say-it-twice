'use strict';
// Removes secrets from anything the plugin is about to keep.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MARK = '[redacted]';
const SECRET_NAME = /(key|token|secret|passw|pwd|credential|auth|private|dsn|database_url|connection)/i;
const BORING = /^(true|false|yes|no|on|off|null|none|localhost|127\.0\.0\.1|development|production|staging|test|debug|info|warn|error|\d{1,6})$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '.next', 'target']);

const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-(ant-)?[A-Za-z0-9_-]{16,}/g,
  /\b(ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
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
    } else if (/^\.env($|\.)|\.env$/.test(e.name) && !/\.(example|sample|template)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

// Words that are visibly part of the project (folder, file and branch names) are not secrets.
function projectNames(root) {
  try {
    const run = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    const names = new Set([path.basename(root)]);
    for (const p of `${run(['ls-files'])}\n${run(['branch', '--format=%(refname:short)'])}`.split('\n')) {
      for (const part of p.split('/')) { names.add(part); names.add(part.replace(/\.[^.]+$/, '')); }
    }
    return names;
  } catch { return new Set(); }
}

function knownValues(root, env = process.env) {
  const values = new Set();
  let names;
  const add = (name, raw) => {
    const v = String(raw).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!v || BORING.test(v)) return;
    if (SECRET_NAME.test(name)) { if (v.length >= 4) values.add(v); return; }
    if (v.length >= 8 && !(names ||= projectNames(root)).has(v)) values.add(v);
  };
  for (const file of envFiles(root, 3, [])) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*?)\s*$/);
      if (m) add(m[1], m[2].replace(/\s+#.*$/, ''));
    }
  }
  for (const [name, v] of Object.entries(env)) if (v && SECRET_NAME.test(name) && !/author/i.test(name) && !/^\//.test(v)) add(name, v);
  return [...values].sort((a, b) => b.length - a.length);
}

function looksRandom(t) {
  // Identifiers like OAuth2TokenHandler have a digit or two; random keys have several, scattered.
  return t.length >= 24 && /[a-z]/.test(t) && /[A-Z]/.test(t) && (t.match(/\d+/g) || []).length >= 3;
}

function makeScrubber(root, env) {
  const values = knownValues(root, env);
  const text = (s) => {
    let out = String(s);
    for (const v of values) out = out.split(v).join(MARK);
    for (const re of PATTERNS) out = out.replace(re, MARK);
    // "password is hunter2", "API_KEY=abc123": keep the label, drop the value.
    out = out.replace(
      /((?:password|passwd|passcode|pwd|secret|token|api[_-]?key|access[_-]?key)[A-Za-z0-9_]*["']?\s*(?:is\b|=|:)\s*["']?)([^\s"',;]{4,})/gi,
      (all, label, v) => (/[\d!@#$%^&*+=]/.test(v) && v !== MARK ? label + MARK : all));
    return out.replace(/[A-Za-z0-9_+=-]{24,}/g, (t) => (looksRandom(t) ? MARK : t));
  };
  const deep = (v) => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(deep);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]));
    return v;
  };
  return { text, deep, hasSecret: (s) => text(s) !== String(s) };
}

module.exports = { makeScrubber, MARK };

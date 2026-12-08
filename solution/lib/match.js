'use strict';
const path = require('path');

// `**` any depth, `*` within one segment, `{a,b}` alternatives. A plain folder also matches what is inside it.
function globToRegex(glob) {
  const g = String(glob).replace(/^\.\//, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end < 0) { re += '\\{'; continue; }
      re += `(?:${g.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\}]/g, '\\$&');
  }
  return new RegExp(`^${re}(?:/.*)?$`);
}

const matchesAny = (globs, rel) => (globs || []).some((g) => globToRegex(g).test(rel));
const relative = (root, file) => path.relative(root, path.resolve(root, file)).split(path.sep).join('/');

const STOP = new Set(('the and for with that this from not but are was were you your our all any can will just into when then than them they ' +
  'its has have had use using used please make sure should would could must dont does did done about what why how where who which ' +
  'file files code project run').split(' '));

function words(text) {
  return new Set(String(text).toLowerCase().split(/[^a-z0-9]+/)
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w))
    .filter((w) => w.length > 2 && !STOP.has(w)));
}

function overlap(a, b) {
  const x = words(a), y = words(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  return { shared, ratio: shared / (new Set([...x, ...y]).size || 1) };
}

// A repeated group that itself repeats, as in (a+)+, can take forever on the wrong input.
const RUNAWAY = /\([^()]*(?:[+*]|\{\d+,\d*\})[^()]*\)(?:[+*]|\{\d+,)/;
// "(-\S+\s+)*", any number of flags, is safe: each round must start with a dash after a space.
const FLAGS = /\((?:\?:)?-{1,2}\\S[+*]\\s\+\)[*+?]/g;
const runaway = (s) => RUNAWAY.test(String(s).replace(FLAGS, 'x*'));
const compileRegex = (s) => {
  try { return s && s.length <= 300 && !runaway(s) ? new RegExp(s, 'm') : null; } catch { return null; }
};

module.exports = { globToRegex, matchesAny, relative, words, overlap, compileRegex, runaway };

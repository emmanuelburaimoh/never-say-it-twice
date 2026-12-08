'use strict';
// Notices "this failed, that worked" and asks Claude whether it is how the project really works.
const { updateState, loadState } = require('./store');

const NOISE = /^(cd|ls|cat|echo|pwd|grep|rg|find|head|tail|which|git (status|diff|log|show))\b/;
const core = (c) => String(c).trim().replace(/^cd\s+\S+\s*&&\s*/, '').replace(/\s*(\d?>&?\d|\|\s*(head|tail)\b.*)$/g, '').trim();
const FAMILY = [/test|jest|vitest|pytest|rspec/, /build|compile|tsc/, /lint|format|eslint|ruff|prettier/, /install|\badd\b/, /start|\bdev\b|serve/, /migrat|seed|\bdb\b/, /typecheck|mypy/];

// Another way of doing the same job, not the same tool pointed at another file.
const runner = (c) => c.split(/\s+/).filter((t) => !t.startsWith('-') && !/[/.]/.test(t)).join(' ');
const related = (a, b) => FAMILY.some((f) => f.test(a) && f.test(b)) && runner(a) !== runner(b);

function failed(root, command) {
  const cmd = core(command);
  if (!cmd || NOISE.test(cmd)) return;
  updateState(root, (s) => { s.failures = [...s.failures.filter((f) => f.command !== cmd), { command: cmd, session: s.session, then: [], edited: false }].slice(-5); });
}

function edited(root) {
  updateState(root, (s) => { for (const f of s.failures) f.edited = true; });
}

// Returns a question for Claude, or null.
function succeeded(root, command) {
  const cmd = core(command);
  if (!cmd || NOISE.test(cmd) || !loadState(root).failures.length) return null;
  return updateState(root, (s) => {
    const mine = s.failures.filter((f) => f.session === s.session);
    const same = mine.find((f) => f.command === cmd);
    if (same) {
      s.failures = s.failures.filter((f) => f !== same);
      if (same.edited || !same.then.length) return null; // a code fix or a flaky run, not a lesson about the project
      s.lesson = true;
      return `\`${cmd}\` failed earlier and now works after running: ${same.then.map((c) => `\`${c}\``).join(', ')}. If one of these is a step this project always needs, record it with the remember tool (kind "lesson", commands, tasks).`;
    }
    for (const f of mine) f.then = [...f.then, cmd].slice(-4);
    const other = [...mine].reverse().find((f) => related(f.command, cmd) && !f.asked?.includes(cmd));
    if (!other) return null;
    other.asked = [...(other.asked || []), cmd];
    s.lesson = true;
    return `\`${other.command}\` failed and \`${cmd}\` worked. If \`${cmd}\` is the right way to do this here (not just a different task or a real code bug), record it with the remember tool: kind "lesson", rewrite {"from": "${other.command}", "to": "${cmd}"}, and why it failed.`;
  });
}

module.exports = { failed, succeeded, edited };

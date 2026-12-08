'use strict';
// Notices "this failed, that worked" and asks Claude whether it is how the project really works.
const { updateState, loadState } = require('./store');

const NOISE = /^(cd|ls|cat|echo|pwd|grep|rg|find|head|tail|which|git (status|diff|log|show))\b/;
const core = (c) => String(c).trim().replace(/^cd\s+\S+\s*&&\s*/, '').replace(/\s*(\d?>&?\d|\|\s*(head|tail)\b.*)$/g, '').trim();
const FAMILY = [/test|jest|vitest|pytest|rspec/, /build|compile|\btsc\b/, /lint|format|eslint|ruff|prettier/, /install|\badd\b/, /start|\bdev\b|serve/, /migrat|seed|\bdb\b/, /type-?check|check:?types|\btsc\b|mypy|pyright/];
const NO_SCRIPT = /missing script|ERR_PNPM_NO_SCRIPT|error Command "[^"]+" not found|No rule to make target/i;
const NO_COMMAND = /command not found|: not found\b|is not a docker command|executable file not found/i;
const RUNNER = /^(npm|pnpm|yarn|bun|npx|bunx|make|just|node|poetry|uv)\b/;

// Looking around or installing is not another way of running a script.
const SETUP = /^((npm|pnpm|yarn|bun)( run)?$|(npm|pnpm|yarn|bun)\s+(i|ci|install|add)\b|node\s+-[ep]\b)/;
const SERVES = /\b(dev|start|serve|watch)\b/;
const families = (c) => FAMILY.filter((f) => f.test(c));

// A missing script is replaced by the first real command after it, unless that plainly does another job.
function standsIn(f, cmd) {
  if (!RUNNER.test(cmd) || SETUP.test(cmd) || !f.then.every((c) => SETUP.test(c))) return false;
  const [was, now] = [families(f.command), families(cmd)];
  if (was.some((x) => now.includes(x))) return true;
  return !(was.length && now.length) && !(SERVES.test(cmd) && !SERVES.test(f.command));
}

// Only what kind of failure it was is kept, never the output.
const kind = (output) => (NO_SCRIPT.test(output) ? 'script' : NO_COMMAND.test(output) ? 'command' : null);
// python and python3, or docker-compose and docker compose, are one program under two names.
const bare = (name) => name.replace(/[-\s]/g, '').replace(/[\d.]+$/, '');

// The program was not there: what did the same job under another name, or through a runner?
function replacement(failedCmd, cmd) {
  const [was] = failedCmd.split(/\s+/);
  const words = cmd.split(/\s+/);
  for (const now of [words[0], words.slice(0, 2).join(' ')]) {
    if (now !== was && bare(now) === bare(was)) return { from: was, to: now };
  }
  return words.slice(1).includes(was) ? { from: failedCmd, to: cmd } : null;
}

// Returns the rewrite to suggest, or null if the two commands have nothing to do with each other.
function pair(f, cmd) {
  if (f.kind === 'command') {
    const found = replacement(f.command, cmd);
    if (found) return found;
  }
  const whole = { from: f.command, to: cmd };
  if (f.kind === 'script' && standsIn(f, cmd)) return whole;
  return related(f.command, cmd) ? whole : null;
}

// Another way of doing the same job, not the same tool pointed at another file.
const runner = (c) => c.split(/\s+/).filter((t) => !t.startsWith('-') && !/[/.]/.test(t)).join(' ');
const related = (a, b) => FAMILY.some((f) => f.test(a) && f.test(b)) && runner(a) !== runner(b);

function failed(root, command, output = '') {
  const cmd = core(command);
  if (!cmd || NOISE.test(cmd)) return;
  updateState(root, (s) => { s.failures = [...s.failures.filter((f) => f.command !== cmd), { command: cmd, kind: kind(String(output)), session: s.session, then: [], edited: false }].slice(-5); });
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
    const other = [...mine].reverse().map((f) => ({ f, fix: !f.asked?.includes(cmd) && pair(f, cmd) })).find((o) => o.fix);
    for (const f of mine) f.then = [...f.then, cmd].slice(-4);
    if (!other) return null;
    other.f.asked = [...(other.f.asked || []), cmd];
    s.lesson = true;
    return `\`${other.f.command}\` failed and \`${cmd}\` worked. If \`${cmd}\` is the right way to do this here (not just a different task or a real code bug), record it with the remember tool: kind "lesson", rewrite {"from": "${other.fix.from}", "to": "${other.fix.to}"}, and why it failed.`;
  });
}

module.exports = { failed, succeeded, edited };

#!/usr/bin/env node
'use strict';
// One entry point for every hook. A bug here must never break the session, so errors exit 0.
const fs = require('fs');
const store = require('../lib/store');
const { refresh, proposeRetiring, UNUSED_AFTER } = require('../lib/lifecycle');
const { channel, line } = require('../lib/compile');
const { check, shellWrites } = require('../lib/enforce');
const detect = require('../lib/detect');
const lessons = require('../lib/lessons');
const { instructionLines, staleReferences } = require('../lib/instructions');
const { makeScrubber } = require('../lib/scrub');
const { findRoot } = require('../lib/root');
const { matchesAny, relative, words } = require('../lib/match');

const TOOL = 'mcp__plugin_never-say-it-twice_mem__';
const EDITS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;

const hasMemory = (root) => fs.existsSync(store.memDir(root));
const context = (event, text, extra) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text }, ...extra });

function takeNotices(root) {
  if (!hasMemory(root)) return [];
  return store.updateState(root, (s) => s.notices.splice(0));
}

function sessionStart(root, input) {
  if (hasMemory(root)) {
    store.updateState(root, (s) => {
      if (input.source !== 'compact' && s.session !== input.session_id) s.sessions += 1;
      s.session = input.session_id;
      s.alive[input.session_id] = Date.now();
      s.pending = false;
      s.lesson = false;
    });
    refresh(root, { session: input.session_id });
  }
  const notes = takeNotices(root);
  const rules = store.readRules(root);
  const stale = rules.filter((r) => r.status === 'stale');
  const parts = [
    `Today is ${new Date().toLocaleDateString('en-US', { weekday: 'long' })} ${new Date().toLocaleDateString('sv')}.`,
    `Project memory is on. When the person states a decision, a preference, a way of doing things or a temporary restriction, even in passing, record it with ${TOOL}remember: the statement, why, who it applies to (paths, commands, tasks), when it ends (ends_when) and a guard if breaking it can be detected. Load it with ToolSearch if needed. Skip one-off instructions for the current task. Never put secrets in a rule. For questions about why something is done, use ${TOOL}why.`,
  ];
  if (notes.length) parts.push(`Changed since last time:\n${notes.join('\n')}`);
  const unseen = stale.filter((r) => !notes.some((n) => n.startsWith(r.id)));
  if (unseen.length) parts.push(`Stale, waiting for a decision: ${unseen.map((r) => `${r.id} "${r.statement}"`).join('; ')}`);
  const unused = hasMemory(root) ? proposeRetiring(root) : [];
  if (unused.length) parts.push(`These have never come up in ${UNUSED_AFTER} sessions: ${unused.map((r) => `${r.id} "${r.statement}"`).join('; ')}. Mention it and ask whether to retire them (expire).`);
  const outdated = staleReferences(root).slice(0, 5);
  if (outdated.length) parts.push(`Written instructions that no longer match the code. Tell the person and offer to fix the line:\n${outdated.map((o) => `${o.file}:${o.number} ${o.problem} ("${o.text}")`).join('\n')}`);
  const tracked = rules.filter((r) => r.origin === 'claude-md').length;
  const written = instructionLines(root).length;
  if (written && !tracked) parts.push(`CLAUDE.md holds instructions the memory does not enforce yet. At the start of your first task, for each line that forbids or requires something a tool call would show (files, commands, text), call ${TOOL}remember with from_claude_md true and a guard. This records them for blocking and does not edit CLAUDE.md. Then carry on with the task.`);
  const message = notes.length || outdated.length ? `memory: ${[...notes, ...outdated.map((o) => `${o.file}:${o.number} ${o.problem}`)].join(' | ')}` : undefined;
  return context('SessionStart', parts.join('\n\n'), message ? { systemMessage: message } : undefined);
}

function relevantTo(prompt, rules) {
  const asked = words(prompt);
  return rules.map((r) => {
    const tasks = [...words((r.scope?.tasks || []).join(' '))].filter((w) => asked.has(w)).length;
    const text = [...words(`${r.statement} ${r.why || ''}`)].filter((w) => asked.has(w)).length;
    return { r, tasks, text };
  });
}

function userPrompt(root, input) {
  const prompt = String(input.prompt || '');
  if (hasMemory(root)) {
    store.updateState(root, (s) => { s.session = input.session_id; s.alive[input.session_id] = Date.now(); });
    refresh(root, { session: input.session_id });
  }
  const parts = takeNotices(root);
  const active = store.readRules(root).filter((r) => r.status === 'active');
  const whyQuestion = /\bwhy\b|who (said|decided)|when did (we|i)/i.test(prompt);
  const matched = relevantTo(prompt, active)
    .filter((m) => (channel(m.r) === 'tasks' && m.tasks) || (whyQuestion && m.text) || (detect.isCorrection(prompt) && m.text >= 2))
    .sort((a, b) => b.tasks + b.text - (a.tasks + a.text)).slice(0, 4).map((m) => m.r);
  if (matched.length) {
    parts.push(`Project rules that apply here:\n${matched.map(line).join('\n')}`);
    store.updateState(root, (s) => { for (const r of matched) s.hits[r.id] = (s.hits[r.id] || 0) + 1; });
  }
  if (detect.isDecision(prompt)) {
    if (detect.isLasting(prompt)) store.updateState(root, (s) => { s.pending = true; s.session = input.session_id; });
    parts.push(`This message may carry a decision worth keeping. If it states something that should still hold later, record it with ${TOOL}remember (ask what ends it only if that is unclear). If it is only about the task at hand, ignore this.`);
  }
  if (detect.isCorrection(prompt)) {
    parts.push(`The person is repeating themselves, so a rule is being broken. Find it (list_rules) and make it enforceable with ${TOOL}enforce, or record it with a guard if it is missing.`);
  }
  return parts.length ? context('UserPromptSubmit', parts.join('\n\n')) : null;
}

// Claude's own edits and commands must not carry a secret into the files that hold instructions.
const INSTRUCTIONS = /(^|\/)(CLAUDE(\.local)?\.md$|\.claude\/(memory|rules)\/)/;

function leaks(root, input) {
  const t = input.tool_input || {};
  let added;
  if (input.tool_name === 'Bash') {
    if (!shellWrites(root, t.command || '', input.cwd).some((w) => !w.script && INSTRUCTIONS.test(w.rel))) return false;
    added = t.command;
  } else {
    if (!EDITS.test(input.tool_name) || !t.file_path || !INSTRUCTIONS.test(relative(root, t.file_path))) return false;
    added = [t.content, t.new_string, ...(t.edits || []).map((e) => e.new_string)].filter(Boolean).join('\n');
  }
  return makeScrubber(root).hasSecret(added);
}

// Tool calls that can switch off or weaken a rule that blocks something.
const LOOSENS = { expire: () => true, supersede: () => true, enforce: () => true, review_stale: (a) => a.action !== 'keep', remember: (a) => Boolean(a.supersedes) };

function loosened(root, name, args) {
  if (!LOOSENS[name]?.(args)) return null;
  const id = String(args.supersedes || args.id || '').toUpperCase();
  return store.readRules(root).find((r) => r.id === id && (r.guard || r.rewrite) && ['active', 'stale'].includes(r.status));
}

function preToolUse(root, input) {
  const answer = (h) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...h } });
  // replay costs model calls, so it goes through the normal permission prompt.
  if (input.tool_name.startsWith(TOOL) && input.tool_name !== `${TOOL}replay`) {
    store.updateState(root, (s) => { s.session = input.session_id; });
    const rule = loosened(root, input.tool_name.slice(TOOL.length), input.tool_input || {});
    if (rule) return answer({ permissionDecision: 'ask', permissionDecisionReason: `Claude wants to lift or change a rule that is enforced. Allow only if you want that.\n${line(rule)}` });
    return answer({ permissionDecision: 'allow' });
  }
  if (leaks(root, input)) {
    return answer({ permissionDecision: 'deny', permissionDecisionReason: 'That would write a secret into an instruction file. Refer to it by its variable name instead.' });
  }
  if (!hasMemory(root)) return null;
  const result = check(root, input.tool_name, input.tool_input || {}, input.cwd);
  return result ? answer(result) : null;
}

function postToolUse(root, input) {
  const command = input.tool_input?.command;
  const parts = [];
  if (input.tool_name === 'Bash') {
    const question = lessons.succeeded(root, command);
    if (question) parts.push(question);
    if (hasMemory(root) && /\b(git|gh|mv|rm)\b/.test(command)) refresh(root);
  } else if (hasMemory(root)) {
    lessons.edited(root);
    refresh(root);
  }
  parts.push(...takeNotices(root));
  return parts.length ? context('PostToolUse', parts.join('\n')) : null;
}

function postToolUseFailure(root, input) {
  if (input.tool_name === 'Bash' && !input.is_interrupt) lessons.failed(root, input.tool_input.command, input.error);
  return null;
}

// Ask once, before finishing, if something worth keeping has not been recorded.
function stop(root, input) {
  if (!hasMemory(root) || input.stop_hook_active) return null;
  const open = store.updateState(root, (s) => {
    const was = { pending: s.pending, lesson: s.lesson };
    s.pending = false;
    s.lesson = false;
    return was;
  });
  if (!open.pending && !open.lesson) return null;
  const what = open.pending ? 'a decision the person stated' : 'a lesson from a failed command';
  return { decision: 'block', reason: `Before finishing: if there was ${what} that should hold in later sessions and it is not recorded yet, record it with ${TOOL}remember. If there is nothing lasting, just finish without mentioning this.` };
}

function instructionsLoaded(root, input) {
  const m = String(input.file_path || '').match(/mem-(R\d+)\.md$/);
  if (m && hasMemory(root)) store.updateState(root, (s) => { s.hits[m[1]] = (s.hits[m[1]] || 0) + 1; });
  return null;
}

function preCompact(root) {
  const ids = store.readRules(root).filter((r) => r.status === 'active').map((r) => r.id);
  if (ids.length) process.stdout.write(`Keep any project rule ids that came up (${ids.join(', ')}) and any decision not yet recorded.`);
  return null;
}

function sessionEnd(root, input) {
  if (hasMemory(root)) store.updateState(root, (s) => { delete s.alive[input.session_id]; });
  return null;
}

const HANDLERS = {
  SessionEnd: sessionEnd,
  SessionStart: sessionStart,
  UserPromptSubmit: userPrompt,
  PreToolUse: preToolUse,
  PostToolUse: postToolUse,
  PostToolUseFailure: postToolUseFailure,
  Stop: stop,
  InstructionsLoaded: instructionsLoaded,
  PreCompact: preCompact,
};

function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const root = findRoot(process.env.CLAUDE_PROJECT_DIR || input.cwd);
  const out = HANDLERS[input.hook_event_name]?.(root, input);
  if (out) process.stdout.write(JSON.stringify(out));
}

try { main(); } catch (err) { process.stderr.write(`never-say-it-twice: ${err.message}\n`); }

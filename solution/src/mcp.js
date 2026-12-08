#!/usr/bin/env node
'use strict';
// A minimal MCP server over stdio, with no dependencies.
const readline = require('readline');
const tools = require('../lib/tools');

const root = require('../lib/root').findRoot(process.env.CLAUDE_PROJECT_DIR || process.cwd());
const str = (description) => ({ type: 'string', description });
const strs = (description) => ({ type: 'array', items: { type: 'string' }, description });
const guard = {
  type: 'object',
  description: 'How to detect the rule being broken',
  properties: {
    paths: strs('Globs of files that must not be edited'),
    command_regex: str('Matches a shell command that breaks the rule, e.g. "^npm (install|i)\\b"'),
    content_regex: str('Matches new file text that breaks the rule, e.g. "export default"'),
  },
};
const fields = {
  statement: str('The rule, as one short imperative sentence'),
  why: str('The reason given'),
  kind: { type: 'string', enum: ['prohibition', 'practice', 'lesson', 'fact'] },
  paths: strs('Globs where it applies, e.g. "src/checkout/**". Needed for restrictions on files; leave out if it applies everywhere'),
  symbol: str('A function or class name the rule is about; the rule goes stale if it disappears'),
  commands: strs('Regexes of shell commands it is about'),
  tasks: strs('Words for the kind of task it is about, e.g. "release", "migration". Leave out if general'),
  guard,
  rewrite: { type: 'object', description: 'For lessons: a failing command and the one that works', properties: { from: str(''), to: str('') } },
  ends_when: {
    type: 'object',
    description: 'What makes the rule stop applying',
    properties: { type: { type: 'string', enum: tools.END_TYPES }, value: str('Branch name, path, symbol, ISO date, or a description') },
    required: ['type'],
  },
  quote: str('The words the person used'),
  said_by: { type: 'string', enum: ['user', 'inferred-from-failure'] },
  from_claude_md: { type: 'boolean', description: 'True when the line is already written in CLAUDE.md' },
  replaces_line: str('An outdated line in CLAUDE.md that this contradicts'),
  supersedes: str('Id of the rule this replaces'),
  unenforceable: { type: 'boolean', description: 'True only if no file or command could show the restriction being broken' },
  distinct: { type: 'boolean', description: 'True to keep it next to a similar rule' },
};
const object = (properties, required = []) => ({ type: 'object', properties, required });

const TOOLS = {
  remember: ['Record a project decision, preference, restriction or lesson so later sessions follow it. For a restriction give kind "prohibition" and paths or a guard; give ends_when if the person said what ends it.', object(fields, ['statement'])],
  supersede: ['Replace a rule with a new version. Unset fields are carried over.', object({ ...fields, id: str('Rule to replace') }, ['id', 'statement'])],
  why: ['Who said a rule, when, and why.', object({ query: str('Rule id or words about it') }, ['query'])],
  expire: ['Lift a rule, when the person says it no longer applies.', object({ id: str(''), reason: str('') }, ['id'])],
  enforce: ['Make an existing rule block the action that breaks it.', object({ id: str(''), guard }, ['id', 'guard'])],
  list_rules: ['List recorded rules.', object({ all: { type: 'boolean', description: 'Include ended rules' } })],
  back_with_check: ['Generate a script that fails when a rule about files is broken, for pre-commit or CI.', object({ id: str('') }, ['id'])],
  replay: ['Only when the person asks: run a task twice with claude -p, with and without a rule, to see if the rule changes the outcome. Costs two model runs.', object({ id: str(''), prompt: str('The task to replay') }, ['id', 'prompt'])],
  review_stale: ['Settle a stale rule.', object({ id: str(''), action: { type: 'string', enum: ['keep', 'update', 'retire'] }, paths: strs('New globs, for update') }, ['id', 'action'])],
};

const send = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`);

readline.createInterface({ input: process.stdin }).on('line', async (raw) => {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  const { id, method, params = {} } = msg || {};
  if (id === undefined) return;
  if (method === 'initialize') {
    send(id, { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mem', version: '0.1.0' } } });
  } else if (method === 'tools/list') {
    send(id, { result: { tools: Object.entries(TOOLS).map(([name, [description, inputSchema]]) => ({ name, description, inputSchema })) } });
  } else if (method === 'tools/call') {
    try {
      if (!Object.hasOwn(TOOLS, params.name)) throw new Error(`Unknown tool ${params.name}`);
      send(id, { result: { content: [{ type: 'text', text: await tools[params.name](root, params.arguments || {}) }] } });
    } catch (err) {
      send(id, { result: { content: [{ type: 'text', text: err.message }], isError: true } });
    }
  } else if (method === 'ping') send(id, { result: {} });
  else send(id, { error: { code: -32601, message: 'Method not found' } });
});

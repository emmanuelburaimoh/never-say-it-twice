'use strict';
// A model may fill the tool in poorly: the plugin should not depend on it being thorough.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { project, tools, readRules } = require('./helpers');

const sloppy = { statement: 'Do not modify the checkout page until the redesign branch is merged.', ends_when: { type: 'manual', value: 'The redesign branch has been merged' } };

test('a "manual" ending that really names a branch becomes a merge condition', () => {
  const p = project();
  p.git('branch', 'redesign');
  tools.remember(p.root, { ...sloppy, paths: ['src/pages/checkout/**'] });
  assert.equal(readRules(p.root)[0].ends_when.type, 'branch_merged');
  assert.equal(readRules(p.root)[0].ends_when.value, 'redesign');
  assert.equal(p.edit('src/pages/checkout/index.js').permissionDecision, 'ask');
});

test('a branch name written as "the redesign branch" is understood', () => {
  const p = project();
  p.git('branch', 'redesign');
  tools.remember(p.root, { statement: 'Wait for it', ends_when: { type: 'branch_merged', value: 'the redesign branch' } });
  assert.equal(readRules(p.root)[0].ends_when.value, 'redesign');
});

test('a prohibition without files or a guard is sent back with likely paths', () => {
  const p = project();
  p.git('branch', 'redesign');
  const out = tools.remember(p.root, sloppy);
  assert.match(out, /Not recorded yet[\s\S]*src\/pages\/checkout\/\*\*/);
  assert.equal(readRules(p.root).length, 0);
  assert.match(tools.remember(p.root, { ...sloppy, unenforceable: true }), /^Recorded/);
});

test('"for this session" and "today" endings are recognised', () => {
  const p = project();
  tools.remember(p.root, { statement: 'Skip the changelog', quote: 'for this session, skip the changelog' });
  tools.remember(p.root, { statement: 'Deploys are frozen', quote: 'no deploys, today only' });
  const [a, b] = readRules(p.root);
  assert.equal(a.ends_when.type, 'end_of_session');
  assert.equal(b.ends_when.type, 'date_after');
});

test('an ordinary preference is recorded straight away', () => {
  const p = project();
  assert.match(tools.remember(p.root, { statement: 'Prefer early returns' }), /^Recorded/);
  assert.equal(readRules(p.root)[0].ends_when, null);
});

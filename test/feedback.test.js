'use strict';
// Findings from hands-on testing of commit bda7299.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { project, plugin, tools, readRules } = require('./helpers');
const store = require(path.join(plugin, 'lib', 'store'));

const TOOL = 'mcp__plugin_never-say-it-twice_mem__';
const CSS = 'src/app/globals.css';
const site = () => project({ [CSS]: 'body {}\n', 'src/components/Button.tsx': 'export const Button = 1;\n', 'docs/a.md': 'docs\n' });
const protect = (p) => tools.remember(p.root, { statement: 'Do not edit globals.css', paths: [CSS], why: 'redesign' });

test('lifting or weakening a guarded rule asks the person, quoting it', () => {
  const p = site();
  protect(p);
  tools.remember(p.root, { statement: 'Write release notes in plain English', tasks: ['release'] });
  const calls = [
    ['expire', { id: 'r001' }], ['supersede', { id: 'R001', statement: 'x' }], ['remember', { statement: 'x', supersedes: 'R001' }],
    ['enforce', { id: 'R001', guard: { paths: ['nothing'] } }], ['review_stale', { id: 'R001', action: 'retire' }],
  ];
  for (const [name, input] of calls) {
    const answer = p.pre(TOOL + name, input);
    assert.equal(answer.permissionDecision, 'ask', name);
    assert.match(answer.permissionDecisionReason, /Do not edit globals\.css[\s\S]*Sam, \d{4}/, name);
  }
  assert.equal(p.pre(TOOL + 'expire', { id: 'R002' }).permissionDecision, 'allow');
  assert.equal(p.pre(TOOL + 'remember', { statement: 'Another rule' }).permissionDecision, 'allow');
  assert.equal(p.pre(TOOL + 'review_stale', { id: 'R001', action: 'keep' }).permissionDecision, 'allow');
});

test('a rule is asked about once, then blocked, and lifting and re-recording it keeps the count', () => {
  const p = site();
  protect(p);
  assert.equal(p.edit(CSS).permissionDecision, 'ask');
  assert.equal(p.edit(CSS).permissionDecision, 'deny');
  tools.expire(p.root, { id: 'R001' });
  protect(p);
  assert.equal(readRules(p.root).at(-1).id, 'R002');
  assert.equal(store.loadState(p.root).violations.R002, 2);
  assert.equal(p.edit(CSS).permissionDecision, 'deny');
  tools.supersede(p.root, { id: 'R002', statement: 'Never touch globals.css' });
  assert.equal(store.loadState(p.root).violations.R003, 3);
});

test('changing the memory itself asks first', () => {
  const p = site();
  protect(p);
  tools.remember(p.root, { statement: 'Prefer short commit messages' });
  const rule = '.claude/memory/rules/R001-do-not-edit-globals-css.md';
  assert.equal(p.edit(rule).permissionDecision, 'ask');
  assert.equal(p.edit('.claude/rules/mem-R001.md').permissionDecision, 'ask');
  for (const command of [`rm ${rule}`, 'rm -rf .claude', 'rm -rf .claude/memory', `sed -i '' s/active/expired/ ${rule}`, 'echo x > CLAUDE.md', 'bash -c "rm -rf .claude/memory"']) {
    assert.equal(p.pre('Bash', { command }).permissionDecision, 'ask', command);
  }
  for (const command of ['cat CLAUDE.md', 'echo note >> CLAUDE.md', 'git add .claude', `cat ${rule}`]) {
    assert.equal(p.pre('Bash', { command }).permissionDecision, undefined, command);
  }
  const block = p.read('CLAUDE.md');
  assert.equal(p.pre('Write', { file_path: path.join(p.root, 'CLAUDE.md'), content: '# empty\n' }).permissionDecision, 'ask');
  assert.equal(p.pre('Write', { file_path: path.join(p.root, 'CLAUDE.md'), content: `# Title\n\n${block}` }).permissionDecision, undefined);
  assert.equal(p.pre('Edit', { file_path: path.join(p.root, 'CLAUDE.md'), old_string: 'short commit', new_string: 'long commit' }).permissionDecision, 'ask');
});

test('more ways of writing a protected file from the shell are caught', () => {
  const p = site();
  protect(p);
  const caught = [
    `perl -pi -e 's/a/b/' ${CSS}`, `python3 -c "open('${CSS}','w').write('')"`, `node -e "require('fs').writeFileSync('${CSS}','')"`,
    `bash -c "echo x > ${CSS}"`, `sh -lc 'rm ${CSS}'`, `npx prettier --write ${CSS}`, 'npx prettier --write .', 'prettier --write "src/**/*.css"',
    'rm -rf src/app', 'rm -rf src', 'mv src/app src/old', 'git checkout .',
  ];
  const harmless = [
    `cat ${CSS}`, `python3 -c "print(open('${CSS}').read())"`, 'npx prettier --check .', 'npx prettier --write docs', 'rm -rf node_modules',
    'rm -f docs/*.md', 'mv docs/a.md src/', 'git checkout main', 'git restore --staged .', `git restore -S ${CSS}`, 'perl -ne "print" src/app/globals.css',
  ];
  const { breaks } = require(path.join(plugin, 'lib', 'enforce'));
  const [rule] = readRules(p.root);
  for (const command of caught) assert.equal(breaks(p.root, rule, 'Bash', { command }), true, command);
  for (const command of harmless) assert.equal(breaks(p.root, rule, 'Bash', { command }), false, command);
});

// Built at run time, so this file holds nothing that looks like a real key.
const fake = (...parts) => parts.join('');
const letters = 'abcDEFghijKLmnopQRstuvwxYZabcdEFgh';

test('more key formats and login pairs are redacted, commit ids are not', () => {
  const p = site();
  const { makeScrubber } = require(path.join(plugin, 'lib', 'scrub'));
  const scrub = makeScrubber(p.root, {});
  const secrets = [
    fake('whsec', '_', letters), fake('AI', 'za', letters, 'xyz'), fake('SG', '.', letters.slice(0, 22), '.', letters), fake('re', '_', letters),
    fake('sk', '_live_', letters), fake('9f86d081884c7d65', '9a2feaa0c55ad015a3bf4f1b'),
  ];
  for (const s of secrets) assert.equal(scrub.text(`use ${s} for it`), 'use [redacted] for it', s);
  assert.equal(scrub.text('log in with admin / Tr0ub4dor&3 please'), 'log in with admin / [redacted] please');
  assert.equal(scrub.text('login: jane@x.io / hunter2horse'), 'login: jane@x.io / [redacted]');
  const sha = p.git('rev-parse', 'HEAD').trim();
  for (const text of [`fixed in ${sha}`, 'open admin / settings', 'call re_compile_the_pattern_once_here']) assert.equal(scrub.text(text), text);
});

test('a quote is scrubbed before it is cut', () => {
  const p = site();
  const token = fake('ghp', '_', letters, '12');
  tools.remember(p.root, { statement: 'Use the CI account', quote: `${'x'.repeat(179)} ${token}` });
  assert.doesNotMatch(p.read('.claude/memory/rules/R001-use-the-ci-account.md'), /ghp_/);
});

test('hashes the plugin keeps for itself survive scrubbing', () => {
  const p = site();
  p.git('checkout', '-qb', 'redesign');
  p.write('docs/a.md', 'new\n');
  p.commit('redesign');
  p.git('checkout', '-q', 'main');
  p.write('src/components/Button.tsx', 'not committed\n');
  tools.remember(p.root, { statement: 'Leave the button', paths: ['src/components/**'], ends_when: { type: 'branch_merged', value: 'redesign' } });
  const [rule] = readRules(p.root);
  for (const hash of [rule.base, rule.ends_when.tip, rule.anchors[0].sha]) assert.match(hash, /^[0-9a-f]{40}$/);
});

test('a shell command cannot put a secret into the instructions', () => {
  const p = site();
  const token = fake('ghp', '_', letters, '12');
  for (const command of [`echo "token ${token}" >> CLAUDE.md`, `printf '%s' ${token} | tee -a .claude/rules/x.md`, `cat <<EOF >> CLAUDE.md\n${token}\nEOF`]) {
    assert.equal(p.pre('Bash', { command }).permissionDecision, 'deny', command);
  }
  assert.deepEqual(p.pre('Bash', { command: `echo ${token} > /dev/null` }), {});
  assert.deepEqual(p.pre('Bash', { command: 'echo "use $GH_TOKEN" >> CLAUDE.md' }), {});
});

// Fail one command, then run another; return what the plugin tells Claude.
function failThenWork(fails, error, works) {
  const p = site();
  p.hook('SessionStart');
  p.hook('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: fails }, error: `Exit code 1\n${error}` });
  return { p, said: p.context(p.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: works } })) };
}

test('lessons are noticed when the working command looks different', () => {
  const pairs = [
    ['npm run typecheck', 'src/a.ts(1,1): error TS2304', 'npx tsc --noEmit'],
    ['npm run typecheck', 'npm error Missing script: "typecheck"', 'npx tsc --noEmit'],
    ['python scripts/seed.py', 'zsh: command not found: python', 'python3 scripts/seed.py'],
    ['docker-compose up -d', 'bash: docker-compose: command not found', 'docker compose up -d'],
    ['pytest -q', 'zsh: command not found: pytest', 'poetry run pytest -q'],
    ['npm run unit', 'npm error Missing script: "unit"', 'npm run spec'],
  ];
  for (const [fails, error, works] of pairs) assert.match(failThenWork(fails, error, works).said, /failed and .* worked/, fails);
  assert.match(failThenWork(pairs[2][0], pairs[2][1], pairs[2][2]).said, /"from": "python", "to": "python3"/);
  assert.match(failThenWork(pairs[3][0], pairs[3][1], pairs[3][2]).said, /"from": "docker-compose", "to": "docker compose"/);
});

test('unrelated successes are not lessons, and no output is kept', () => {
  assert.equal(failThenWork('python scripts/seed.py', 'zsh: command not found: python', 'npm run build').said, '');
  assert.equal(failThenWork('node a.js', 'TypeError: x is not a function', 'npm run lint').said, '');
  const { p } = failThenWork('make deploy', 'zsh: command not found: make-marker-output', 'git status');
  assert.doesNotMatch(p.read('.claude/memory/.state/state.json'), /marker-output/);
});

test('a safe repeated-flag pattern is accepted, a runaway one is named as such', () => {
  const p = site();
  assert.match(tools.remember(p.root, { statement: 'No force push', kind: 'prohibition', guard: { command_regex: 'git\\s+(-\\S+\\s+)*push\\s+--force' } }), /^Recorded/);
  assert.equal(p.pre('Bash', { command: 'git --no-pager push --force' }).permissionDecision, 'ask');
  assert.throws(() => tools.remember(p.root, { statement: 'Another thing', guard: { command_regex: '(a+)+$' } }), /run forever/);
  assert.throws(() => tools.remember(p.root, { statement: 'Third thing', guard: { command_regex: '(' } }), /not a valid/);
});

test('a rule that moved says so in its own words', () => {
  const p = site();
  tools.remember(p.root, { statement: 'Use named exports in src/components', why: 'src/components is tree shaken', paths: ['src/components/**'], quote: 'named exports in src/components' });
  p.git('mv', 'src/components', 'src/ui');
  p.commit('move');
  p.hook('SessionStart', {}, 's2');
  const [rule] = readRules(p.root);
  assert.equal(rule.statement, 'Use named exports in src/ui');
  assert.equal(rule.why, 'src/ui is tree shaken');
  assert.equal(rule.source.quote, 'named exports in src/components');
});

test('comments do not break a content rule, unless the rule is about them', () => {
  const p = site();
  tools.remember(p.root, { statement: 'No any types', kind: 'prohibition', guard: { content_regex: ':\\s*any\\b' } });
  for (const text of ['// note: any of these works', 'const a = 1; // ratio: any', '/* returns: any */', ' * @returns: any value']) {
    assert.deepEqual(p.edit('src/components/Button.tsx', text), {}, text);
  }
  assert.equal(p.edit('src/components/Button.tsx', 'const a: any = 1').permissionDecision, 'ask');
  tools.remember(p.root, { statement: 'No TODO comments', kind: 'prohibition', guard: { content_regex: 'TODO' } });
  assert.equal(p.edit('src/components/Button.tsx', '// TODO later').permissionDecision, 'ask');
});

test('a bug report is not taken for a decision', () => {
  const detect = require(path.join(plugin, 'lib', 'detect'));
  for (const text of ['Fix the bug where the menu never closes', 'The build never finishes, can you look?', 'The spinner is always visible']) {
    assert.equal(detect.isDecision(text), false, text);
    assert.equal(detect.isLasting(text), false, text);
  }
  for (const text of ['Never commit to main', 'we never ship on Fridays', 'Please always use named exports', 'Good. Never touch that file', 'You should never edit it by hand']) {
    assert.equal(detect.isLasting(text), true, text);
  }
});

test('"until Friday" runs through that Friday, whatever date the model worked out', () => {
  const p = site();
  tools.remember(p.root, { statement: 'No deploys until Friday', ends_when: { type: 'date_after', value: '2000-01-06' } });
  const [rule] = readRules(p.root);
  const end = new Date(`${rule.ends_when.value}T12:00:00`);
  assert.equal(end.getDay(), 5);
  const days = Math.round((end - new Date(new Date().toLocaleDateString('sv') + 'T12:00:00')) / 864e5);
  assert.ok(days >= 1 && days <= 7, String(days));
  assert.match(p.context(p.hook('SessionStart')), /Today is (Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day \d{4}-\d{2}-\d{2}/);
});

// Retest of commit f6f909c.
test('comment skipping does not hide code that follows a string', () => {
  const p = site();
  tools.remember(p.root, { statement: 'No any types', kind: 'prohibition', guard: { content_regex: ':\\s*any\\b' } });
  const { breaks } = require(path.join(plugin, 'lib', 'enforce'));
  const [rule] = readRules(p.root);
  const writes = (content, file = 'a.tsx') => breaks(p.root, rule, 'Write', { file_path: path.join(p.root, file), content });
  for (const text of [
    'const a = <input accept="image/*" />;\nconst x: any = 1;', 'const g = "src/*";\nconst x: any = 1;\n/* end */',
    'const u = "a //b"; const x: any = 1;', "const s = '/*'; const x: any = 1;", 'const t = `/*`;\nconst x: any = 1;',
    "<p>Don't</p> // can't\nconst x: any = 1;", 'const total = price\n  * (rate as unknown as { r: any }).r;\n/* x */',
  ]) assert.equal(writes(text), true, text);
  for (const text of ['// note: any', 'const a = 1; // ratio: any', '/* returns: any */\nconst a = 1;', 'x = 1  # note: any']) {
    assert.equal(writes(text, text.startsWith('x') ? 'a.py' : 'a.tsx'), false, text);
  }
});

test('listing scripts or installing is not the fix for a missing script', () => {
  const missing = (script) => `npm error Missing script: "${script}"`;
  for (const works of ['npm run', 'npm install', 'pnpm i', "node -e \"console.log(1)\""]) {
    assert.equal(failThenWork('npm run typecheck', missing('typecheck'), works).said, '', works);
  }
  assert.equal(failThenWork('npm run format', missing('format'), 'npm run dev').said, '');
  const { p } = failThenWork('npm run verify', missing('verify'), 'npm run');
  assert.match(p.context(p.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm run check:all' } })), /failed and `npm run check:all` worked/);
});

test('the remaining key formats are redacted', () => {
  const p = site();
  const { makeScrubber } = require(path.join(plugin, 'lib', 'scrub'));
  const scrub = makeScrubber(p.root, {});
  for (const s of [
    fake('glpat', '-', letters), fake('hf', '_', letters),
    fake('https://hooks.slack', '.com/services/', 'T0000/B0000/', letters), fake('https://discord', '.com/api/webhooks/', '123456/', letters),
  ]) assert.equal(scrub.text(`post to ${s} now`), 'post to [redacted] now', s);
  const pw = fake('Tr0ub', '4dor9');
  assert.equal(scrub.text(`jane@example.com / ${pw}`), 'jane@example.com / [redacted]');
  assert.equal(scrub.text(`user jane, pass: ${pw}`), 'user jane, pass: [redacted]');
  for (const text of ['tests pass: 12/12', 'pass: $DB_PASS2', 'bypass: v2cache', 'mail jane@example.com / support']) assert.equal(scrub.text(text), text);
});

test('find, patches and pathlib are seen changing a protected file', () => {
  const p = site();
  protect(p);
  p.write('fix.patch', `--- a/${CSS}\n+++ b/${CSS}\n@@ -1 +1 @@\n-body {}\n+p {}\n`);
  p.write('docs.patch', '--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-docs\n+d\n');
  const { breaks } = require(path.join(plugin, 'lib', 'enforce'));
  const [rule] = readRules(p.root);
  const is = (command) => breaks(p.root, rule, 'Bash', { command });
  for (const command of [
    'find . -name globals.css -delete', 'find src -type f -delete', "find . -name '*.css' -exec rm {} +",
    'git apply fix.patch', 'git apply --3way ./fix.patch', 'patch -p1 < fix.patch',
    `python3 -c "import pathlib; pathlib.Path('${CSS}').open('a').write('x')"`,
  ]) assert.equal(is(command), true, command);
  for (const command of ['find . -name globals.css', 'find docs -delete', "find . -name '*.pyc' -delete", 'git apply --check fix.patch', 'git apply docs.patch']) {
    assert.equal(is(command), false, command);
  }
});

test('"no more questions" does not hold the session open', () => {
  const detect = require(path.join(plugin, 'lib', 'detect'));
  assert.equal(detect.isLasting('No more questions, ship it'), false);
  assert.equal(detect.isLasting('No more committing straight to main'), true);
});

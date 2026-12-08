'use strict';
const { execFileSync } = require('child_process');

function git(root, ...args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  } catch { return null; }
}

const head = (root) => git(root, 'rev-parse', '--verify', '-q', 'HEAD');
const userName = (root) => git(root, 'config', 'user.name') || null;
const isAncestor = (root, a, b) => git(root, 'merge-base', '--is-ancestor', a, b) !== null;

function branchTip(root, branch) {
  return git(root, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`)
    || git(root, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`);
}

function mainRefs(root, except) {
  const refs = ['main', 'master', 'origin/main', 'origin/master']
    .filter((r) => r !== except && git(root, 'rev-parse', '--verify', '-q', r));
  return refs.length ? refs : ['HEAD'];
}

// Where did a file go since the given commit? Covers committed and uncommitted renames.
function renamedTo(root, since, file) {
  const diffs = [since && git(root, 'diff', '--name-status', '-M', since), git(root, 'diff', '--name-status', '-M', 'HEAD')];
  for (const diff of diffs) {
    for (const line of (diff || '').split('\n')) {
      const [status, from, to] = line.split('\t');
      if (status && status.startsWith('R') && from === file) return to;
    }
  }
  return null;
}

module.exports = { git, head, userName, isAncestor, branchTip, mainRefs, renamedTo };

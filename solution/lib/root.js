'use strict';
// A session may start in a subfolder: the memory belongs to the project, so look upwards.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { git } = require('./git');

function findRoot(start) {
  const from = path.resolve(start);
  let top = git(from, 'rev-parse', '--show-toplevel');
  // A home folder under version control (dotfiles) is not "the project".
  if (!top || path.resolve(top) === os.homedir()) return from;
  top = path.resolve(top);
  const real = fs.realpathSync(from);
  for (let dir = real; dir.startsWith(top) && dir !== top; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.claude', 'memory'))) return dir;
  }
  return real === top ? from : top;
}

module.exports = { findRoot };

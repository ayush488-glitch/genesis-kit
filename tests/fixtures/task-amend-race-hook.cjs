const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const rename = fs.renameSync;
const write = fs.writeFileSync;
const exists = fs.existsSync;
fs.writeFileSync = function(file, ...args) {
  try { return write(file, ...args); }
  catch (error) {
    if (error.code === 'EEXIST' && String(file).endsWith('.lock') && process.env.TASK_AMEND_RACE_SLOT === '2') {
      write(path.join(process.env.TASK_AMEND_RACE_DIR, 'waiting-2'), '');
    }
    throw error;
  }
};
fs.renameSync = function(from, to) {
  if (String(to).replaceAll('\\', '/').toLowerCase().endsWith('/.genesis/project.json') && process.env.TASK_AMEND_RACE_DIR) {
    const dir = process.env.TASK_AMEND_RACE_DIR;
    const slot = process.env.TASK_AMEND_RACE_SLOT;
    write(path.join(dir, `ready-${slot}`), String(process.pid));
    if (slot === '1') {
      const deadline = Date.now() + 10000;
      while (!exists(path.join(dir, 'release-1'))) {
        if (Date.now() >= deadline) throw new Error('task-amend race barrier timed out');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  }
  return rename(from, to);
};
syncBuiltinESMExports();

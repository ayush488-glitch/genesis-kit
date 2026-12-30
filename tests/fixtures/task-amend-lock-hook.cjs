const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const write = fs.writeFileSync;
let signaled = false;
fs.writeFileSync = function(path, ...args) {
  try { return write.call(this, path, ...args); }
  catch (error) {
    if (!signaled && String(path).endsWith('.lock') && error.code === 'EEXIST' && process.send) {
      signaled = true;
      process.send({ kind: 'task-amend-lock-wait' });
    }
    throw error;
  }
};
syncBuiltinESMExports();

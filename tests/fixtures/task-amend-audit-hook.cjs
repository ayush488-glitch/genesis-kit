const fs = require('node:fs');
const cp = require('node:child_process');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { syncBuiltinESMExports } = require('node:module');
const names = ['appendFileSync', 'writeSync', 'readSync', 'readFileSync', 'writeFileSync', 'openSync', 'closeSync',
  'mkdirSync', 'renameSync', 'unlinkSync', 'rmSync', 'readdirSync', 'lstatSync', 'statSync', 'realpathSync',
  'existsSync', 'fstatSync', 'fsyncSync'];
const original = Object.fromEntries(names.map(name => [name, fs[name]])), fds = new Map();
function log(event) {
  if (!process.env.TASK_AMEND_AUDIT_LOG) return;
  const fd = original.openSync(process.env.TASK_AMEND_AUDIT_LOG, 'a');
  try { original.writeSync(fd, JSON.stringify(event) + '\n'); } finally { original.closeSync(fd); }
}
function inside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function fault(op) {
  if (process.env.TASK_AMEND_FAULT === op) {
    const error = new Error('synthetic injected ' + op + ' failure');
    error.code = 'EIO';
    throw error;
  }
}
function canonical(value) { return String(value).replaceAll('\\', '/').endsWith('/.genesis/project.json'); }
function temporary(value) { return /\/\.genesis\/project\.json\..+\.tmp$/.test(String(value).replaceAll('\\', '/')); }
for (const name of names) {
  if (['fsyncSync', 'writeSync'].includes(name)) continue;
  fs[name] = function(arg, ...args) {
    const target = typeof arg === 'number' ? fds.get(arg) || '<fd:' + arg + '>' : arg instanceof URL ? fileURLToPath(arg) : String(arg);
    const event = { op: name, path: target, ...(name === 'openSync' ? { flags: args[0] } : {}) };
    if (name === 'readSync') {
      const options = typeof args[1] === 'object' && args[1] !== null ? args[1] : null;
      const offset = options?.offset ?? (options ? 0 : args[1]) ?? 0;
      event.requestedLength = options?.length ?? (options ? args[0].byteLength - offset : args[2]) ?? args[0].byteLength - offset;
    } else log(event);
    if (process.env.TASK_AMEND_PROTECTED && inside(process.env.TASK_AMEND_PROTECTED, target) &&
      ['readFileSync', 'readSync', 'readdirSync', 'openSync'].includes(name)) {
      if (name === 'readSync') log(event);
      throw new Error('AUDIT_PROTECTED_CONTENT');
    }
    if (name === 'rmSync' && String(target).endsWith('.lock')) fault('lock-cleanup');
    if (name === 'openSync' && temporary(target)) fault('create');
    if (name === 'writeFileSync' && temporary(target)) fault('write');
    if (name === 'closeSync' && temporary(fds.get(arg))) fault('close');
    if (name === 'renameSync') {
      log({ op: name, path: target, to: args[0] });
      if (canonical(args[0])) {
        fault('rename');
        if (process.env.TASK_AMEND_FAULT === 'exit-before-commit') process.exit(91);
      }
    }
    const result = original[name].call(this, arg, ...args);
    if (name === 'readSync') log({ ...event, actualLength: result });
    if (name === 'openSync') fds.set(result, target);
    if (name === 'closeSync') {
      fds.delete(arg);
      if (temporary(target) && process.env.TASK_AMEND_SPEC_AT_CLOSE) {
        original.writeFileSync(process.env.TASK_AMEND_SPEC_AT_CLOSE, '\nchanged after preview validation\n', { flag: 'a' });
      }
    }
    if (name === 'renameSync' && canonical(args[0]) && process.env.TASK_AMEND_FAULT === 'exit-after-commit') process.exit(92);
    return result;
  };
}
fs.fsyncSync = function(fd, ...args) {
  const target = fds.get(fd);
  log({ op: 'fsyncSync', path: target });
  if (temporary(target)) fault('flush');
  return original.fsyncSync.call(this, fd, ...args);
};
for (const name of ['spawn', 'spawnSync', 'execFileSync']) {
  const fn = cp[name];
  cp[name] = function(command, ...args) {
    log({ op: name, path: String(command) });
    return fn.call(this, command, ...args);
  };
}
syncBuiltinESMExports();

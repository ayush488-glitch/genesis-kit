import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fork, spawnSync } from 'node:child_process';
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { testBase, writeAuditHook, writeLockHook, writerLockPath } from './task-amend-test-helpers.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = testBase('batch-c'), cli = join(root, 'tools/genesis.mjs');
mkdirSync(join(base, 'logs'), { recursive: true });
const hash = value => createHash('sha256').update(value).digest('hex');
const spec = '# Synthetic\n' + ['Problem', 'Users', 'Functional requirements', 'Non-functional requirements', 'Constraints', 'Non-goals', 'Acceptance criteria', 'Risks', 'Open questions']
  .map(s => `\n## ${s}\nSynthetic.\n`).join('') + '\n- FR-1: Functional.\n- NFR-1: Reliable.\n- AC-1: Observable.\n';
const gate = { id: 'proof', kind: 'command', command: 'node -e "process.exit(0)"', mandatory: true, status: 'pending', evidence: null };
const scenario = { id: 'save', actor: 'user', scope: 'app.txt', environment: 'synthetic', duration: 'one', observable: 'saved', gate: 'proof' };
const bytes = r => readFileSync(r.path), state = r => JSON.parse(bytes(r));
const save = (r, s) => writeFileSync(r.path, JSON.stringify(s, null, 2) + '\n');
const patch = (r, changes, extra = {}) => writeFileSync(r.file, JSON.stringify({ version: 1, task: 'TARGET', changes, ...extra }));
function fixture() {
  const dir = mkdtempSync(join(base, 'fixtures', 'case-')); mkdirSync(join(dir, '.genesis/evidence'), { recursive: true });
  writeFileSync(join(dir, 'SPEC.md'), spec); writeFileSync(join(dir, 'app.txt'), 'synthetic\n');
  const task = { id: 'TARGET', state: 'queued', risk: 'low', owner: 'synthetic-maker', outcome: 'Synthetic task', next_action: 'Plan',
    scope: ['app.txt'], inputs: [], environment: [], requirements: ['FR-1', 'NFR-1', 'AC-1'], dependencies: [], scenarios: [],
    notes: [], failures: [], limitations: [], gates: [structuredClone(gate)], created_at: '2026-01-01', updated_at: '2026-01-01' };
  const history = { ...structuredClone(task), id: 'HISTORY', state: 'done', base_manifest: {}, gates: [{ ...gate, status: 'pass', evidence: { path: '.genesis/evidence/old.json', hash: 'historical-only' } }] };
  const s = { schema_version: 2, project: { name: 'batch-c-synthetic', updated_at: '2026-01-01' }, policy: { ponytail: 'full' },
    lifecycle: { phase: 'planning', status: 'active', active_task: null, next_action: 'Plan' },
    workflow: { type: 'new-product', spec_check: { source_hash: hash(spec) }, plan_check: null, plan_approval: null },
    artifacts: [{ id: 'SPEC-1', type: 'specification', path: 'SPEC.md', status: 'approved', approval: { source_hash: hash(spec), human: 'synthetic-owner', reason: 'Fixture only' } }],
    tasks: [task, history], attempts: [{ task: 'HISTORY', status: 'passed' }], controls: [{ task: 'HISTORY', action: 'approve', human: 'synthetic-reviewer' }],
    authorizations: [], experiments: [], incidents: [], amendments: [], knowledge: [], decisions: [], assumptions: [], invariants: [], learning_proposals: [], cleanup_proposals: [] };
  const r = { dir, path: join(dir, '.genesis/project.json'), file: join(dir, 'amendment.json') };
  save(r, s); writeFileSync(join(dir, '.genesis/evidence/old.json'), '{"historical":"immutable"}\n'); patch(r, { scope: ['new.txt'] }); return r;
}
const args = r => ['task', 'amend', r.dir, '--id', 'TARGET', '--file', r.file];
function run(r, command = args(r), options = {}) {
  const before = bytes(r), audit = options.audit ? join(base, 'logs', `audit-${process.pid}-${++sequence}.jsonl`) : null;
  const out = spawnSync(process.execPath, [...(audit ? ['--require', writeAuditHook(base)] : []), cli, ...command], {
    encoding: 'utf8', timeout: options.timeout || 15000, env: { ...process.env, ...options.env,
      ...(audit ? { TASK_AMEND_AUDIT_LOG: audit, TASK_AMEND_PROTECTED: options.protected || '' } : {}) },
  });
  const result = { status: out.status, stdout: out.stdout || '', stderr: out.stderr || '', error: out.error?.message,
    audit, events: audit && existsSync(audit) ? readFileSync(audit, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [] };
  return result;
}
let sequence = 0;
const applyArgs = (r, fp) => [...args(r), '--apply', '--fingerprint', fp, '--human', 'synthetic-owner', '--reason', 'Synthetic regression only'];
function fingerprint(r) { const out = run(r); assert.equal(out.status, 0, out.stderr); return JSON.parse(out.stdout).fingerprint; }
function rejected(r, command = args(r), options = {}) {
  const before = bytes(r), out = run(r, command, options); assert.notEqual(out.status, 0, out.stdout);
  assert.doesNotMatch(out.stderr, /AUDIT_PROTECTED/, 'test hook must not be the reason production rejects');
  assert.deepEqual(bytes(r), before); return out;
}
const writeOpenFlags = constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND | constants.O_EXCL;
const readOnlyOpen = flags => typeof flags === 'number'
  ? (flags & writeOpenFlags) === 0
  : (flags === undefined || /^r[^+]*$/.test(flags) || flags === 'sr');
const writes = out => out.events.filter(e => ['mkdirSync', 'writeFileSync', 'appendFileSync', 'renameSync', 'unlinkSync', 'rmSync', 'rmdirSync', 'truncateSync', 'utimesSync', 'fsyncSync'].includes(e.op) ||
  e.op === 'openSync' && !readOnlyOpen(e.flags));
const enumeration = out => out.events.filter(e => e.op === 'readdirSync' || ['spawn', 'spawnSync', 'execFileSync'].includes(e.op));
function tree(dir, prefix = '', result = {}) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name), key = `${prefix}${name}`, stat = lstatSync(path);
    if (stat.isDirectory()) { result[`${key}/`] = 'directory'; tree(path, `${key}/`, result); }
    else if (!stat.isSymbolicLink()) result[key] = { sha256: hash(readFileSync(path)), mtime: stat.mtimeMs };
  }
  return result;
}
function approvedPlan(r) {
  const s = state(r), tasks = s.tasks.map(t => ({ id: t.id, outcome: t.outcome, risk: t.risk, review: t.review, scope: t.scope,
    dependencies: t.dependencies, scenarios: t.scenarios, inputs: t.inputs, environment: t.environment, requirements: t.requirements,
    gates: t.gates.map(({ id, command, mandatory, kind, max_age }) => ({ id, command, mandatory, kind, max_age })) }));
  const source_hash = hash(JSON.stringify(tasks));
  s.workflow.plan_check = { source_hash, at: 'historical' };
  s.workflow.plan_approval = { source_hash, human: 'synthetic-human', reason: 'Fixture data only', at: 'historical' };
  save(r, s);
}

test('M1 approved --from/--expect interface and versioned document without redundant task', () => {
  const r = fixture(); writeFileSync(r.file, JSON.stringify({ version: 1, changes: { scope: ['new.txt'] } }));
  const command = ['task', 'amend', r.dir, '--id', 'TARGET', '--from', r.file, '--dry-run'];
  const p = run(r, command); assert.equal(p.status, 0, p.stderr);
  const a = run(r, [...command.slice(0, -1), '--apply', '--expect', JSON.parse(p.stdout).fingerprint, '--human', 'synthetic', '--reason', 'Fixture only']);
  assert.equal(a.status, 0, a.stderr);
});
for (const [name, text] of [
  ['duplicate root member', '{"version":1,"task":"TARGET","task":"TARGET","changes":{"scope":["new.txt"]}}'],
  ['duplicate changes member', '{"task":"TARGET","changes":{"scope":["old"],"scope":["new.txt"]}}'],
  ['escaped duplicate member', '{"task":"TARGET","changes":{"scope":["old"],"sc\\u006fpe":["new.txt"]}}'],
  ['duplicate gate member', '{"task":"TARGET","changes":{"gates":[{"id":"proof","command":"true","mandatory":false,"mandatory":true}]}}'],
  ['duplicate scenario member', JSON.stringify({ task: 'TARGET', changes: { scenarios: [scenario] } }).replace('"actor":"user"', '"actor":"user","actor":"user"')],
  ['prototype key', '{"task":"TARGET","changes":{"__proto__":{"scope":["new.txt"]},"scope":["new.txt"]}}'],
  ['escaped prototype key', '{"task":"TARGET","changes":{"scenarios":[{"\\u005f_proto__":{}}]}}'],
  ['constructor key', '{"task":"TARGET","changes":{"constructor":{},"scope":["new.txt"]}}'],
  ['prototype nested in gate', '{"task":"TARGET","changes":{"gates":[{"id":"proof","command":"true","prototype":{}}]}}'],
  ['trailing comma', '{"task":"TARGET","changes":{"scope":["new.txt"],}}'],
  ['trailing value', '{"task":"TARGET","changes":{"scope":["new.txt"]}} true'],
  ['unterminated string', '{"task":"TARGET","changes":{"scope":["new.txt]}}'],
  ['unquoted member', '{task:"TARGET","changes":{"scope":["new.txt"]}}'],
  ['non-JSON whitespace', '\u00a0{"task":"TARGET","changes":{"scope":["new.txt"]}}'],
  ['excess nesting', '{"task":"TARGET","changes":{"scope":' + '['.repeat(100) + '"new.txt"' + ']'.repeat(100) + '}}'],
]) test(`M1 strict JSON rejects ${name}`, () => {
  const r = fixture(); writeFileSync(r.file, text); rejected(r);
});
for (const [name, invalid] of [
  ['invalid lead', [0xff]], ['overlong', [0xc0, 0xaf]], ['truncated', [0xe2, 0x82]], ['surrogate', [0xed, 0xa0, 0x80]], ['bad continuation', [0xe2, 0x28, 0xa1]],
]) test(`M1 strict UTF-8 rejects ${name}`, () => {
  const r = fixture();
  writeFileSync(r.file, Buffer.concat([Buffer.from('{"task":"TARGET","changes":{"scope":["'), Buffer.from(invalid), Buffer.from('"]}}')]));
  rejected(r);
});
test('M1 bounds amendment reads below, at and above 64 KiB', () => {
  const r = fixture(), body = readFileSync(r.file), limit = 65536;
  for (const size of [limit - 1, limit, limit + 1]) {
    writeFileSync(r.file, Buffer.concat([body, Buffer.alloc(size - body.length, 32)]));
    const out = size > limit ? rejected(r, args(r), { audit: true }) : run(r, args(r), { audit: true });
    const inputReads = out.events.filter(e => e.path === r.file && ['readFileSync', 'readSync'].includes(e.op));
    assert.deepEqual(inputReads.filter(e => e.op === 'readFileSync'), [], `unbounded read at ${size}`);
    if (size > limit) {
      assert.notEqual(out.status, 0);
      assert.match(out.stderr, /64 KiB/);
      assert.deepEqual(inputReads, [], 'oversized input must not be read');
      continue;
    }
    assert.equal(out.status, 0, out.stderr);
    assert.ok(inputReads.length > 0, 'accepted input must be read through readSync');
    let total = 0;
    for (const read of inputReads) {
      assert.ok(Number.isInteger(read.requestedLength) && read.requestedLength > 0 && read.requestedLength <= limit + 1 - total,
        `invalid requested length: ${JSON.stringify(read)}`);
      assert.ok(Number.isInteger(read.actualLength) && read.actualLength >= 0 && read.actualLength <= read.requestedLength,
        `invalid actual length: ${JSON.stringify(read)}`);
      total += read.actualLength;
    }
    assert.equal(total, size);
  }
});
for (const field of ['outcome', 'inputs', 'environment', 'next_action']) test(`M1 rejects forbidden changes.${field}`, () => {
  const r = fixture(); patch(r, { [field]: ['inputs', 'environment'].includes(field) ? ['app.txt'] : 'changed' }); rejected(r);
});
for (const [name, document] of [
  ['root unknown', { version: 1, task: 'TARGET', changes: { scope: ['new.txt'] }, extra: true }],
  ['changes unknown', { task: 'TARGET', changes: { scope: ['new.txt'], extra: true } }],
  ['gate unknown', { task: 'TARGET', changes: { gates: [{ id: 'proof', command: 'true', extra: true }] } }],
  ['scenario unknown', { task: 'TARGET', changes: { scenarios: [{ ...scenario, extra: true }] } }],
  ['scope type', { task: 'TARGET', changes: { scope: 'new.txt' } }],
  ['requirements type', { task: 'TARGET', changes: { requirements: [42] } }],
  ['dependency type', { task: 'TARGET', changes: { dependencies: null } }],
  ['version type', { version: '1', task: 'TARGET', changes: { scope: ['new.txt'] } }],
  ['unsupported version', { version: 2, task: 'TARGET', changes: { scope: ['new.txt'] } }],
  ['duplicate gate IDs', { task: 'TARGET', changes: { gates: [{ id: 'proof', command: 'true' }, { id: 'proof', command: 'true' }] } }],
  ['duplicate scenario IDs', { task: 'TARGET', changes: { scenarios: [scenario, scenario] } }],
]) test(`M1 schema rejects ${name}`, () => {
  const r = fixture(); writeFileSync(r.file, JSON.stringify(document)); rejected(r);
});
for (const [name, extra] of [
  ['unknown flag', ['--unknown', 'value']], ['repeated dry-run', ['--dry-run', '--dry-run']],
  ['repeated apply', ['--apply', '--apply']], ['repeated write', ['--write', '--write']],
  ['repeated id', ['--id', 'TARGET']], ['repeated file', ['--file', 'amendment.json']],
  ['file aliases', ['--from', 'amendment.json']], ['missing human value', ['--human']],
  ['missing reason value', ['--reason']], ['missing fingerprint value', ['--fingerprint']],
  ['missing expect value', ['--expect']], ['missing from value', ['--from']],
  ['missing id value', ['--id']], ['apply without authorization', ['--apply']],
  ['contradictory dry-run/apply', ['--dry-run', '--apply']],
  ['extra positional', ['unexpected']], ['boolean assigned a value', ['--dry-run', 'false']],
]) test(`M1 CLI rejects ${name}`, () => {
  const r = fixture(); rejected(r, [...args(r), ...extra]);
});
test('M1 repeated human/reason/fingerprint and their aliases reject before mutation', () => {
  const r = fixture(), fp = fingerprint(r);
  for (const extra of [['--human', 'other'], ['--reason', 'other'], ['--fingerprint', fp], ['--expect', fp], ['--write']]) rejected(r, [...applyArgs(r, fp), ...extra]);
  for (const flag of ['--from', '--amendment']) {
    const command = ['task', 'amend', r.dir, '--id', 'TARGET', flag, r.file, flag, r.file]; rejected(r, command);
  }
  rejected(r, [...args(r), '--help', '--help']);
});
test('M1 key-like text inside command strings is not mistaken for JSON member syntax', () => {
  const r = fixture(); patch(r, { gates: [{ id: 'proof', command: 'node -e "/* \\"scope\\":1, \\"scope\\":2, __proto__ */ process.exit(0)"' }] });
  assert.equal(run(r).status, 0);
});

test('M2 valid dry-run has zero filesystem writes and complete deterministic preview', () => {
  const r = fixture(), before = tree(r.dir), a = run(r, args(r), { audit: true }), b = run(r, args(r), { audit: true });
  assert.equal(a.status, 0, a.stderr); assert.deepEqual(JSON.parse(a.stdout), JSON.parse(b.stdout));
  assert.deepEqual(writes(a), []); assert.deepEqual(writes(b), []); assert.deepEqual(enumeration(a), []); assert.deepEqual(tree(r.dir), before);
  const p = JSON.parse(a.stdout);
  for (const key of ['before', 'after', 'diff', 'contract_hashes', 'plan_hashes', 'coverage']) assert.ok(key in p, key);
  assert.deepEqual(p.before.scope, ['app.txt']); assert.deepEqual(p.after.scope, ['new.txt']); assert.ok(p.diff.scope);
  writeFileSync(r.file, '{"changes":');
  const invalid = rejected(r, args(r), { audit: true }); assert.deepEqual(writes(invalid), []); assert.deepEqual(enumeration(invalid), []);
});
test('M2 preview does not create a nonexistent temporary directory', () => {
  const r = fixture(), temp = join(r.dir, 'must-not-exist'), out = run(r, args(r), { audit: true, env: { TEMP: temp, TMP: temp } });
  assert.equal(out.status, 0, out.stderr); assert.equal(existsSync(temp), false); assert.deepEqual(writes(out), []);
});
test('M2 preview does not acquire or wait for an existing writer lock', () => {
  const r = fixture(), lock = writerLockPath(r.dir); writeFileSync(lock, String(process.pid), { flag: 'wx' });
  try { const out = run(r, args(r), { audit: true, timeout: 1500 }); assert.equal(out.status, 0, `${out.stderr} ${out.error}`); assert.deepEqual(writes(out), []); }
  finally { rmSync(lock, { force: true }); }
});
for (const [name, changes] of [
  ['scope', { scope: ['app.txt'] }], ['requirements', { requirements: ['FR-1', 'NFR-1', 'AC-1'] }],
  ['dependencies', { dependencies: [] }], ['scenarios', { scenarios: [] }],
  ['gate defaults', { gates: [{ id: 'proof', command: gate.command }] }],
  ['gate object order', { gates: [{ mandatory: true, command: gate.command, kind: 'command', id: 'proof' }] }],
  ['all fields', { scope: ['app.txt'], requirements: ['FR-1', 'NFR-1', 'AC-1'], dependencies: [], scenarios: [], gates: [{ id: 'proof', command: gate.command }] }],
]) test(`M2 effective no-op ${name} preserves bytes, timestamps, approval and filesystem`, () => {
  const r = fixture(); approvedPlan(r); patch(r, changes);
  const before = tree(r.dir), canonical = bytes(r), initial = state(r), p = run(r, args(r), { audit: true });
  assert.equal(p.status, 0, p.stderr); const preview = JSON.parse(p.stdout);
  const a = run(r, applyArgs(r, preview.fingerprint), { audit: true }); assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(bytes(r), canonical); assert.deepEqual(tree(r.dir), before); assert.deepEqual(state(r), initial);
  assert.equal(preview.invalidates_plan_approval, false); assert.equal(preview.effective_noop, true);
  assert.equal(JSON.parse(a.stdout).no_op, true); assert.deepEqual(writes(p), []); assert.deepEqual(enumeration(a), []);
  assert.ok(writes(a).every(e => e.path.endsWith('.lock') || e.op === 'mkdirSync' && resolve(e.path) === resolve(tmpdir())), JSON.stringify(writes(a)));
});
test('M2 stale no-op fingerprint still rejects', () => {
  const r = fixture(); patch(r, { scope: ['app.txt'] }); const fp = fingerprint(r), s = state(r); s.project.extra = true; save(r, s); rejected(r, applyArgs(r, fp));
});
test('M2 no-op application still acquires the writer lock', { timeout: 15000 }, async () => {
  const r = fixture(); patch(r, { scope: ['app.txt'] }); const fp = fingerprint(r), before = bytes(r);
  const lock = writerLockPath(r.dir); writeFileSync(lock, String(process.pid), { flag: 'wx' });
  let child;
  try {
    child = fork(cli, applyArgs(r, fp), { execPath: process.execPath, execArgv: ['--require', writeLockHook(base)], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const closed = new Promise((done, fail) => { child.on('close', done); child.on('error', fail); });
    await new Promise((done, fail) => { child.on('message', m => { if (m.kind === 'task-amend-lock-wait') done(); }); child.on('exit', c => fail(new Error(`early exit ${c}`))); child.on('error', fail); });
    rmSync(lock); assert.equal(await closed, 0); assert.deepEqual(bytes(r), before);
  } finally { rmSync(lock, { force: true }); if (child?.exitCode === null) child.kill(); }
});

for (const name of ['../outside', 'a/../../outside', '/outside', 'C:app.txt', 'C:/outside', 'C:\\outside', '\\\\host\\share\\file',
  '//host/share/file', '\\\\?\\C:\\outside', '\\\\.\\pipe\\synthetic', '//?/C:/outside', 'a\\b/c', 'app.txt:stream', 'a/../app.txt']) {
  test(`M3 rejects lexical escape ${JSON.stringify(name)} without external metadata/content`, () => {
    const r = fixture(); patch(r, { scope: [name] }); const out = rejected(r, args(r), { audit: true }); assert.deepEqual(enumeration(out), []);
  });
}
for (const [scope, mode] of [...['escape', 'escape/existing', 'escape/new/deep', 'inside/escape', 'ESCAPE'].map(scope => [scope, 'outside']), ['escape', 'internal'], ['escape', 'dangling']]) test(`M3 rejects Windows junction ${scope} (${mode}) with minimum metadata and no target reads`, t => {
  if (process.platform !== 'win32') return t.skip('Windows junction behavior requires Windows');
  const r = fixture(), outside = mkdtempSync(join(base, 'fixtures', 'outside-'));
  mkdirSync(join(outside, 'existing')); writeFileSync(join(outside, 'sentinel.txt'), 'DO NOT READ');
  mkdirSync(join(r.dir, 'inside'));
  const link = join(r.dir, scope.startsWith('inside/') ? 'inside/escape' : 'escape');
  const target = mode === 'internal' ? join(r.dir, 'internal-target') : mode === 'dangling' ? join(outside, 'nonexistent-target') : outside;
  if (mode === 'internal') mkdirSync(target);
  symlinkSync(target, link, 'junction');
  patch(r, { scope: [scope] }); const before = bytes(r), p = run(r, args(r), { audit: true, protected: outside });
  const fp = p.status === 0 ? JSON.parse(p.stdout).fingerprint : 'invalid', a = run(r, applyArgs(r, fp), { audit: true, protected: outside });
  assert.notEqual(p.status, 0, p.stdout); assert.notEqual(a.status, 0, a.stdout);
  assert.doesNotMatch(`${p.stderr}${a.stderr}`, /AUDIT_PROTECTED|AUDIT_FORBIDDEN/); assert.deepEqual(bytes(r), before);
  for (const out of [p, a]) {
    assert.deepEqual(enumeration(out), []);
    assert.equal(out.events.some(e => ['readFileSync', 'openSync'].includes(e.op) && e.path.startsWith(outside)), false);
    assert.equal(out.events.some(e => ['lstatSync', 'statSync'].includes(e.op) && e.path.toLowerCase().startsWith(`${link.toLowerCase()}\\`)), false);
  }
});
for (const [type, internal] of [['file', false], ['dir', false], ['file', true], ['dir', true]]) test(`M3 rejects ${internal ? 'internal' : 'external'} ${type} symbolic link without contents`, t => {
  const r = fixture(), outside = mkdtempSync(join(base, 'fixtures', 'symlink-target-'));
  const parent = internal ? r.dir : outside; mkdirSync(join(parent, 'directory')); writeFileSync(join(parent, 'target.txt'), 'DO NOT READ');
  try { symlinkSync(join(parent, type === 'file' ? 'target.txt' : 'directory'), join(r.dir, 'link'), type); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip(`symbolic-link setup unavailable: ${error.code}`); throw error; }
  patch(r, { scope: ['link'] }); rejected(r, args(r), { audit: true, protected: internal ? '' : outside });
});
test('M3 rejects a junction introduced after preview, including nonexistent descendants', () => {
  const r = fixture(); patch(r, { scope: ['future/new/deep'] }); const fp = fingerprint(r), outside = mkdtempSync(join(base, 'fixtures', 'redirect-target-'));
  symlinkSync(outside, join(r.dir, 'future'), process.platform === 'win32' ? 'junction' : 'dir');
  rejected(r, applyArgs(r, fp), { audit: true, protected: outside });
});
test('M3 permits contained normal paths, nonexistent descendants, and Windows case aliases', () => {
  const r = fixture(); mkdirSync(join(r.dir, 'inside')); patch(r, { scope: ['inside/new/deep'] });
  assert.equal(run(r).status, 0);
  if (process.platform === 'win32') {
    patch(r, { scope: ['InSiDe/new/deep'] }); const command = args(r); command[2] = r.dir.toUpperCase();
    const p = run(r, command); assert.equal(p.status, 0, p.stderr);
    assert.equal(run(r, [...command, '--apply', '--fingerprint', JSON.parse(p.stdout).fingerprint, '--human', 'synthetic', '--reason', 'Fixture']).status, 0);
  }
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fork, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { testBase, writeAuditHook, writeLockHook, writerLockPath, legacyPlanHash, legacyTaskConfig } from './task-amend-test-helpers.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = testBase('batch-b');
const cli = join(root, 'tools/genesis.mjs');
const hash = value => createHash('sha256').update(Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const spec = '# Synthetic specification\n' + ['Problem', 'Users', 'Functional requirements', 'Non-functional requirements',
  'Constraints', 'Non-goals', 'Acceptance criteria', 'Risks', 'Open questions'].map(s => `\n## ${s}\nSynthetic.\n`).join('') +
  '\n- FR-1: Functional.\n- NFR-1: Reliable.\n- AC-1: Observable.\n';
const gate = { id: 'proof', kind: 'command', command: 'node -e "process.exit(0)"', mandatory: true, status: 'pending', evidence: null };
const review = { id: 'independent-review', kind: 'review', command: '', mandatory: true, max_age: 300, status: 'pending', evidence: null };
const scenario = { id: 'save', actor: 'user', scope: 'app.txt', environment: 'synthetic', duration: 'one operation', observable: 'saved', gate: 'proof' };
const task = id => ({ id, state: 'queued', risk: 'low', owner: 'synthetic-maker', outcome: id, next_action: 'Synthetic next',
  scope: ['app.txt'], inputs: [], environment: [], requirements: ['FR-1', 'NFR-1', 'AC-1'], dependencies: [], scenarios: [],
  notes: [], failures: [], limitations: [], created_at: '2026-01-01', updated_at: '2026-01-01', gates: [structuredClone(gate)] });
const bytes = r => readFileSync(r.path);
const state = r => JSON.parse(bytes(r));
const save = (r, s) => writeFileSync(r.path, JSON.stringify(s, null, 2) + '\n');
const patch = (r, changes, extra = {}) => writeFileSync(r.file, JSON.stringify({ task: 'TARGET', changes, ...extra }));
function fixture(mutate = () => {}) {
  const dir = mkdtempSync(join(base, 'fixtures', 'case-'));
  mkdirSync(join(dir, '.genesis/evidence'), { recursive: true });
  writeFileSync(join(dir, 'SPEC.md'), spec); writeFileSync(join(dir, 'app.txt'), 'synthetic\n');
  const history = task('HISTORY');
  history.state = 'done'; history.requirements = ['FR-1']; history.base_manifest = { old: 'preserved' };
  history.gates[0].status = 'pass'; history.gates[0].evidence = { path: '.genesis/evidence/old.json', hash: 'historical-only' };
  const other = task('OTHER'); other.requirements = ['FR-1'];
  const s = { schema_version: 2, project: { name: 'batch-b-synthetic' }, policy: { ponytail: 'full' },
    lifecycle: { phase: 'planning', status: 'active', active_task: null, next_action: 'Plan' },
    workflow: { type: 'new-product', spec_check: { source_hash: hash(spec) }, plan_check: null, plan_approval: null },
    artifacts: [{ id: 'SPEC-1', type: 'specification', path: 'SPEC.md', status: 'approved',
      approval: { human: 'synthetic-owner', reason: 'Fixture data only, not actual approval', source_hash: hash(spec) } }],
    tasks: [task('TARGET'), other, history], attempts: [{ id: 'old-attempt', task: 'HISTORY', status: 'passed' }],
    controls: [{ action: 'approve', task: 'HISTORY', human: 'synthetic-reviewer', reason: 'Historical fixture data only' }],
    authorizations: [], experiments: [], incidents: [], amendments: [], knowledge: [], decisions: [], assumptions: [], invariants: [],
    learning_proposals: [], cleanup_proposals: [] };
  mutate(s, dir);
  const r = { dir, path: join(dir, '.genesis/project.json'), file: join(dir, 'amendment.json') };
  save(r, s); writeFileSync(join(dir, '.genesis/evidence/old.json'), '{"historical":"receipt bytes"}\n');
  patch(r, { scope: ['new.txt'] });
  return r;
}
function record(r, args, out, before) {
  const result = { status: out.status, stdout: out.stdout || '', stderr: out.stderr || '', error: out.error?.message };
  return result;
}
function run(r, args, options = {}) {
  const before = bytes(r);
  const out = spawnSync(process.execPath, [...(options.preload ? ['--require', options.preload] : []), options.cli || cli, ...args],
    { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...options.env } });
  return record(r, args, out, before);
}
const args = r => ['task', 'amend', r.dir, '--id', 'TARGET', '--file', r.file];
const preview = r => run(r, args(r));
const apply = (r, fingerprint, options) => run(r, [...args(r), '--apply', '--fingerprint', fingerprint, '--human', 'synthetic-owner', '--reason', 'Synthetic regression only'], options);
function fingerprint(r) {
  const p = preview(r); assert.equal(p.status, 0, p.stderr); return JSON.parse(p.stdout).fingerprint;
}
function amend(r) { const out = apply(r, fingerprint(r)); assert.equal(out.status, 0, out.stderr); }
function historical(r) {
  const s = state(r);
  return { tasks: s.tasks.filter(t => t.id !== 'TARGET'), attempts: s.attempts, controls: s.controls, artifacts: s.artifacts,
    authorizations: s.authorizations, experiments: s.experiments, amendments: s.amendments,
    receipt: readFileSync(join(r.dir, '.genesis/evidence/old.json'), 'utf8') };
}
function rejectCandidate(r, message) {
  const before = bytes(r), history = historical(r), p = preview(r), a = apply(r, 'invalid');
  assert.notEqual(p.status, 0, `unexpected preview success: ${p.stdout}`);
  assert.notEqual(a.status, 0, `unexpected application success: ${a.stdout}`);
  if (message) { assert.match(p.stderr, message); assert.match(a.stderr, message); }
  assert.deepEqual(bytes(r), before); assert.deepEqual(historical(r), history);
}
function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`), end = source.indexOf('\nfunction ', start + 1);
  assert.notEqual(start, -1, `missing ${name}`);
  return source.slice(start, end < 0 ? source.length : end);
}
function fingerprintFunction() {
  return runInNewContext(`(${functionSource(readFileSync(cli, 'utf8'), 'amendmentFingerprint')})`,
    { createHash, digest: value => hash(JSON.stringify(value)) });
}
const bindingInput = () => ({ stateBytes: Buffer.from('{"state":1}\n'), specBytes: Buffer.from('approved SPEC\n'),
  amendmentBytes: Buffer.from('{"version":1}\n'), taskId: 'TARGET', contract: { scope: ['app.txt'] }, version: 1,
  verifier: { source: 'verifier-one', node: process.version, platform: process.platform, arch: process.arch } });
for (const [name, mutate] of [
  ['exact canonical state bytes', x => { x.stateBytes = Buffer.from('{"state":1}\n \n'); }],
  ['exact approved SPEC bytes', x => { x.specBytes = Buffer.from('approved SPEC\n\n'); }],
  ['exact amendment input bytes', x => { x.amendmentBytes = Buffer.from('{"version":1}\n\n'); }],
  ['target identity', x => { x.taskId = 'OTHER'; }],
  ['resulting contract', x => { x.contract = { scope: ['new.txt'] }; }],
  ['format version', x => { x.version = 2; }],
  ['actual verifier identity', x => { x.verifier.source = 'verifier-two'; }],
]) test(`H4 independently binds ${name}`, () => {
  const fn = fingerprintFunction(), input = bindingInput(), changed = structuredClone(input);
  // structuredClone converts Buffers to Uint8Arrays, both are accepted byte inputs.
  mutate(changed);
  assert.notEqual(fn(input), fn(changed));
  assert.equal(fn(input), fn(input));
});
test('H4 CLI fingerprint agrees with independently reconstructed bindings and contract', () => {
  const r = fixture(), s = state(r), { updated_at, ...contract } = s.tasks[0];
  contract.scope = ['new.txt'];
  const expected = fingerprintFunction()({ stateBytes: bytes(r), specBytes: readFileSync(join(r.dir, 'SPEC.md')),
    amendmentBytes: readFileSync(r.file), taskId: 'TARGET', contract, version: 1,
    verifier: { source: hash(readFileSync(cli)), node: process.version, platform: process.platform, arch: process.arch } });
  assert.equal(fingerprint(r), expected);
});
for (const kind of ['canonical-state', 'canonical-whitespace', 'spec', 'amendment-whitespace', 'verifier']) {
  test(`H4 original stale-${kind} reproduction rejects and preserves canonical/history bytes`, () => {
    const r = fixture(); amend(r); patch(r, { scope: ['next.txt'] });
    const fp = fingerprint(r), history = historical(r); let options = {};
    if (kind === 'canonical-state') { const s = state(r); s.project.extra = true; save(r, s); }
    if (kind === 'canonical-whitespace') writeFileSync(r.path, bytes(r).toString('utf8') + ' \n');
    if (kind === 'spec') writeFileSync(join(r.dir, 'SPEC.md'), spec + '\nChanged SPEC bytes.\n');
    if (kind === 'amendment-whitespace') writeFileSync(r.file, readFileSync(r.file, 'utf8') + '\n');
    if (kind === 'verifier') {
      const dest = join(r.dir, 'alternate-tools'); cpSync(dirname(cli), dest, { recursive: true });
      const alternate = join(dest, 'genesis.mjs');
      writeFileSync(alternate, readFileSync(cli, 'utf8') + '\n// Independent identity-only fixture\n'); options.cli = alternate;
    }
    const before = bytes(r), out = apply(r, fp, options);
    assert.notEqual(out.status, 0, out.stdout);
    assert.deepEqual(bytes(r), before); assert.deepEqual(historical(r), history);
  });
}
test('H4 accepts supported explicit version and retains implicit version-1 compatibility', () => {
  const r = fixture(), implicit = fingerprint(r);
  patch(r, { scope: ['new.txt'] }, { version: 1 });
  const explicit = fingerprint(r); assert.notEqual(explicit, implicit);
  const before = bytes(r);
  assert.notEqual(apply(r, implicit).status, 0); assert.deepEqual(bytes(r), before);
  assert.equal(apply(r, explicit).status, 0);
});
for (const version of [0, 2, '1', null]) test(`H4 rejects unsupported format version ${JSON.stringify(version)}`, () => {
  const r = fixture(); patch(r, { scope: ['new.txt'] }, { version }); rejectCandidate(r, /version/);
});
for (const kind of ['canonical', 'amendment', 'spec']) test(`H4 rechecks ${kind} after waiting for writer lock`, { timeout: 15000 }, async () => {
  const r = fixture(), fp = fingerprint(r), history = historical(r);
  const lock = writerLockPath(r.dir);
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  let child, changed;
  try {
    const command = [...args(r), '--apply', '--fingerprint', fp, '--human', 'synthetic', '--reason', 'Fixture'];
    child = fork(cli, command, { execPath: process.execPath, execArgv: ['--require', writeLockHook(base)], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    const closed = new Promise((resolveClose, reject) => { child.on('close', status => resolveClose({ status, stdout, stderr })); child.on('error', reject); });
    await new Promise((resolveWait, reject) => {
      child.on('message', message => { if (message.kind === 'task-amend-lock-wait') resolveWait(); });
      child.on('exit', code => reject(new Error(`exited before lock wait: ${code} ${stderr}`))); child.on('error', reject);
    });
    if (kind === 'canonical') writeFileSync(r.path, bytes(r).toString('utf8') + '\n');
    if (kind === 'amendment') writeFileSync(r.file, readFileSync(r.file, 'utf8') + '\n');
    if (kind === 'spec') writeFileSync(join(r.dir, 'SPEC.md'), spec + '\nchanged\n');
    changed = bytes(r); rmSync(lock);
    const out = await closed; record(r, command, out, changed);
    assert.notEqual(out.status, 0, out.stdout);
    assert.deepEqual(bytes(r), changed); assert.deepEqual(historical(r), history);
  } finally {
    rmSync(lock, { force: true });
    if (child?.exitCode === null) child.kill();
  }
});

const definitions = (...gates) => gates.map(({ status, evidence, ...g }) => g);
const invalidCandidates = [
  ['no mandatory executable gate', { gates: definitions({ ...gate, mandatory: false }) }, /mandatory executable/],
  ['duplicate executable IDs', { gates: definitions(gate, gate) }, /duplicate gate/],
  ['unsafe executable ID', { gates: definitions({ ...gate, id: '../escape' }) }, /gate/],
  ['unsupported gate kind', { gates: definitions({ ...gate, kind: 'shell' }) }, /gate/],
  ['null gate kind', { gates: definitions({ ...gate, kind: null }) }, /gate/],
  ['empty gate kind', { gates: definitions({ ...gate, kind: '' }) }, /gate/],
  ['missing gate command', { gates: [{ id: 'proof', kind: 'command', mandatory: true }] }, /gate/],
  ['nonboolean mandatory', { gates: definitions({ ...gate, mandatory: 'yes' }) }, /gate/],
  ['invalid gate expiry', { gates: definitions({ ...gate, kind: 'runtime', max_age: 0 }) }, /max_age/],
  ['duplicate scenario IDs', { scenarios: [scenario, scenario] }, /scenario/],
  ['scenario prototype key', { scenarios: [JSON.parse(JSON.stringify(scenario).slice(0, -1) + ',"__proto__":{"unsafe":true}}')] }, /scenario/],
  ['scenario constructor key', { scenarios: [{ ...scenario, constructor: 'unsafe' }] }, /scenario/],
  ['scenario unknown key', { scenarios: [{ ...scenario, extra: 'not approved' }] }, /scenario/],
  ['unsafe scenario ID', { scenarios: [{ ...scenario, id: '../escape' }] }, /scenario/],
  ['incomplete scenario', { scenarios: [{ ...scenario, observable: '' }] }, /scenario/],
  ['missing scenario gate', { scenarios: [{ ...scenario, gate: 'unknown' }] }, /scenario/],
  ['optional scenario gate', { gates: definitions(gate, { ...gate, id: 'optional', mandatory: false }), scenarios: [{ ...scenario, gate: 'optional' }] }, /scenario/],
  ['manual scenario gate', { gates: definitions(gate, review), scenarios: [{ ...scenario, gate: 'independent-review' }] }, /scenario/],
  ['unknown requirement', { requirements: ['FR-999'] }, /unknown requirement/],
  ['duplicate requirements', { requirements: ['FR-1', 'FR-1'] }, /duplicates/],
  ['no requirement references', { requirements: [] }, /requirement/],
  ['lost whole-plan coverage', { requirements: ['FR-1'] }, /covered/],
  ['missing dependency', { dependencies: ['UNKNOWN'] }, /dependency/],
  ['self dependency', { dependencies: ['TARGET'] }, /dependency/],
  ['duplicate dependencies', { dependencies: ['OTHER', 'OTHER'] }, /duplicates/],
];
for (const [name, changes, message] of invalidCandidates) test(`H5 rejects ${name} without rewriting canonical or history`, () => {
  const r = fixture(); patch(r, changes); rejectCandidate(r, message);
});
for (const [name, mutate, changes, message] of [
  ['dependency cycle', s => { s.tasks[1].dependencies = ['TARGET']; }, { dependencies: ['OTHER'] }, /cyclic/],
  ['rejected prerequisite', s => { s.tasks[1].state = 'rejected'; }, { dependencies: ['OTHER'] }, /unsatisfiable|rejected/],
  ['transitively rejected prerequisite', s => { const t = task('REJECTED'); t.state = 'rejected'; s.tasks.push(t); s.tasks[1].dependencies = ['REJECTED']; }, { dependencies: ['OTHER'] }, /unsatisfiable|rejected/],
  ['unrelated unsatisfiable queued task', s => { const t = task('REJECTED'); t.state = 'rejected'; s.tasks.push(t); s.tasks[1].dependencies = ['REJECTED']; }, { scope: ['new.txt'] }, /unsatisfiable|rejected/],
  ['coverage supplied only by rejected work', s => { s.tasks[1].state = 'rejected'; s.tasks[1].requirements = ['AC-1']; }, { requirements: ['FR-1', 'NFR-1'] }, /covered/],
  ['unrelated unknown requirement', s => { s.tasks[1].requirements = ['FR-999']; }, { scope: ['new.txt'] }, /unknown requirement/],
  ['unrelated missing requirement references', s => { s.tasks[1].requirements = []; }, { scope: ['new.txt'] }, /requirement/],
  ['unrelated missing mandatory executable', s => { s.tasks[1].gates[0].mandatory = false; }, { scope: ['new.txt'] }, /mandatory executable/],
  ['unrelated duplicate scenario IDs', s => { s.tasks[1].scenarios = [scenario, scenario]; }, { scope: ['new.txt'] }, /scenario/],
  ['unrelated duplicate requirement references', s => { s.tasks[1].requirements = ['FR-1', 'FR-1']; }, { scope: ['new.txt'] }, /duplicates/],
  ['unrelated missing mandatory review policy', s => { s.tasks[1].risk = 'medium'; }, { scope: ['new.txt'] }, /review/],
]) test(`H5 whole-plan validation rejects ${name} without mutations`, () => {
  const r = fixture(mutate); patch(r, changes); rejectCandidate(r, message);
});
test('H5 valid combined amendment preserves complete manual review and all historical records', () => {
  const r = fixture(s => { s.tasks[0].gates.push(structuredClone(review)); s.tasks[0].review = 'human'; });
  const before = historical(r), original = state(r).tasks[0];
  patch(r, { scope: ['app.txt', 'new.txt'], requirements: ['FR-1', 'NFR-1', 'AC-1'], dependencies: ['OTHER'],
    gates: definitions({ ...gate, command: 'node -e "process.exit(0); /* amended */"' }, review), scenarios: [scenario] });
  amend(r);
  const after = state(r), { amendments, ...history } = historical(r), { amendments: priorAmendments, ...priorHistory } = before;
  assert.deepEqual(history, priorHistory); assert.equal(after.amendments.length, 1);
  assert.deepEqual(after.tasks[0].gates[1], original.gates[1]); assert.equal(after.tasks[0].review, original.review);
  patch(r, { review: 'model' }); rejectCandidate(r, /governance/);
});
test('H5 validation does not serialize normalization defaults into unrelated historical records', () => {
  const r = fixture(s => { delete s.tasks[2].gates[0].kind; });
  const before = historical(r); amend(r);
  const { amendments, ...history } = historical(r), { amendments: priorAmendments, ...priorHistory } = before;
  assert.deepEqual(history, priorHistory);
  assert.equal(Object.hasOwn(state(r).tasks[2].gates[0], 'kind'), false);
});
test('H5 accepts runtime gates with bounded default expiry', () => {
  const r = fixture(); patch(r, { gates: definitions({ ...gate, kind: 'runtime' }), scenarios: [scenario] }); amend(r);
  assert.equal(state(r).tasks[0].gates[0].max_age, 300);
});
test('H5 permits fulfilled historical dependencies despite later rejected ancestors', () => {
  const r = fixture(s => { const t = task('REJECTED'); t.state = 'rejected'; s.tasks.push(t); s.tasks[2].dependencies = ['REJECTED']; });
  patch(r, { dependencies: ['HISTORY'] }); amend(r);
});
test('R2 amendment and official plan validation agree on obsolete rejected-task requirements', () => {
  const r = fixture(s => {
    s.tasks[1].state = 'rejected';
    s.tasks[1].requirements = ['FR-99'];
    s.tasks[1].gates[0].evidence = structuredClone(s.tasks[2].gates[0].evidence);
  });
  const status = run(r, ['plan', 'status', r.dir]);
  assert.equal(status.status, 0, status.stderr);
  const problem = /OTHER references unknown requirement FR-99/;
  assert.deepEqual(JSON.parse(status.stdout).problems, ['OTHER references unknown requirement FR-99']);
  const before = bytes(r);
  const check = run(r, ['plan', 'check', r.dir]);
  assert.equal(check.status, 1);
  assert.match(check.stderr, problem);
  assert.deepEqual(bytes(r), before);
  rejectCandidate(r, problem);

  // Positive control: a separate fixture with a still-current rejected reference.
  const valid = fixture(s => {
    s.tasks[1].state = 'rejected';
    s.tasks[1].gates[0].evidence = structuredClone(s.tasks[2].gates[0].evidence);
  });
  const { amendments: prior, ...priorHistory } = historical(valid);
  amend(valid);
  const checked = run(valid, ['plan', 'check', valid.dir]);
  assert.equal(checked.status, 0, checked.stderr);
  const { amendments, ...history } = historical(valid);
  assert.equal(amendments.length, prior.length + 1);
  assert.deepEqual(history, priorHistory);
});

test('H5 a valid queued prerequisite still blocks official resume and gate execution', () => {
  const r = fixture(); patch(r, { dependencies: ['OTHER'] }); amend(r);
  assert.equal(run(r, ['plan', 'check', r.dir]).status, 0);
  const s = state(r);
  // Synthetic positive approval data only; no CLI approval or self-review.
  s.workflow.plan_approval = { source_hash: s.workflow.plan_check.source_hash, human: 'synthetic-human', reason: 'Fixture only' };
  s.lifecycle.phase = 'build'; save(r, s);
  const before = bytes(r), resume = run(r, ['control', 'resume', r.dir, 'TARGET']), gated = run(r, ['gate', r.dir, 'TARGET']);
  assert.notEqual(resume.status, 0); assert.match(resume.stderr, /dependencies/);
  assert.notEqual(gated.status, 0); assert.match(gated.stderr, /dependencies/); assert.deepEqual(bytes(r), before);
});
test('H4/H5 amendment performs no source enumeration, gate/index/checkpoint child or protected read', () => {
  const r = fixture(), protectedDir = join(r.dir, 'protected-synthetic');
  mkdirSync(protectedDir); writeFileSync(join(protectedDir, 'sentinel.txt'), 'untouched');
  patch(r, { scope: ['protected-synthetic'] }); const fp = fingerprint(r), log = join(r.dir, 'audit.jsonl');
  const hook = writeAuditHook(base);
  assert.equal(apply(r, fp, { preload: hook, env: { TASK_AMEND_AUDIT_LOG: log, TASK_AMEND_PROTECTED: protectedDir } }).status, 0);
  const events = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.filter(e => e.op === 'readdirSync' || ['spawn', 'spawnSync', 'execFileSync'].includes(e.op) ||
    ['openSync', 'readFileSync'].includes(e.op) && e.path.startsWith(protectedDir)), []);
});
for (const name of ['planHash', 'taskConfig']) test(`H4 preserves legacy ${name} serialization exactly`, () => {
  const current = functionSource(readFileSync(cli, 'utf8'), name);
  const context = { createHash, digest: value => hash(JSON.stringify(value)) };
  const after = runInNewContext(`(${current})`, context), r = fixture(), s = state(r);
  const expected = name === 'planHash' ? legacyPlanHash(s) : legacyTaskConfig(s, s.tasks[0]);
  assert.equal(name === 'planHash' ? after(s) : after(s, s.tasks[0]), expected);
});

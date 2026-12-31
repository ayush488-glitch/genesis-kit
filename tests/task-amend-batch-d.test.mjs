import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { testBase, writeAuditHook, writerLockPath, legacyPlanHash, legacyTaskConfig } from './task-amend-test-helpers.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), base = testBase('batch-d');
const cli = join(root, 'tools/genesis.mjs');
const hash = x => createHash('sha256').update(Buffer.isBuffer(x) || typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const projection = x => Array.isArray(x) ? x.map(projection) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, projection(x[k])])) : x;
const contract = task => { const { updated_at, ...rest } = task; return rest; };
const spec = '# Synthetic specification\n' + ['Problem', 'Users', 'Functional requirements', 'Non-functional requirements', 'Constraints', 'Non-goals', 'Acceptance criteria', 'Risks', 'Open questions']
  .map(s => `\n## ${s}\nSynthetic.\n`).join('') + '\n- FR-1: Functional.\n- NFR-1: Reliable.\n- AC-1: Observable.\n';
const gate = { id: 'proof', kind: 'command', command: 'node -e "process.exit(0)"', mandatory: true, status: 'pending', evidence: null };
const task = id => ({ id, state: 'queued', risk: 'low', owner: 'synthetic-maker', outcome: id, next_action: 'Plan', scope: ['app.txt'],
  requirements: ['FR-1', 'NFR-1', 'AC-1'], dependencies: [], inputs: [], environment: [], scenarios: [], gates: [structuredClone(gate)],
  notes: [], failures: [], limitations: ['synthetic limitation'], created_at: '2026-01-01', updated_at: '2026-01-01', legacy_extension: { retained: true } });
const bytes = r => readFileSync(r.path), state = r => JSON.parse(bytes(r));
const save = (r, s) => writeFileSync(r.path, JSON.stringify(s, null, 2) + '\n');
const patch = (r, changes = { scope: ['new.txt'] }) => writeFileSync(r.file, JSON.stringify({ version: 1, task: 'TARGET', changes }));
function fixture(mutate = () => {}) {
  const dir = mkdtempSync(join(base, 'fixtures', 'case-')); mkdirSync(join(dir, '.genesis/evidence'), { recursive: true });
  writeFileSync(join(dir, 'SPEC.md'), spec); writeFileSync(join(dir, 'app.txt'), 'synthetic\n');
  const history = task('HISTORY'); history.state = 'done'; history.base_manifest = { 'old.txt': 'historical-content-hash' };
  history.gates[0].status = 'pass'; history.gates[0].evidence = { path: '.genesis/evidence/old.json', hash: 'historical-only' };
  history.gates[0].legacy_policy = { keep: 'opaque' }; delete history.gates[0].kind;
  const s = { schema_version: 2, project: { name: 'legacy-synthetic', updated_at: '2026-01-01', extra: 'keep' }, policy: { ponytail: 'full', extra: 'keep' },
    lifecycle: { phase: 'planning', status: 'active', active_task: null, next_action: 'Plan', extra: 'keep' },
    workflow: { type: 'new-product', spec_check: { source_hash: hash(spec) }, plan_check: null, plan_approval: null, extra: 'keep' },
    artifacts: [{ id: 'SPEC-1', type: 'specification', path: 'SPEC.md', status: 'approved', approval: { source_hash: hash(spec), human: 'synthetic-owner', reason: 'Fixture only', legacy_extension: 'keep' } }],
    tasks: [history, task('TARGET'), task('OTHER')], attempts: [{ id: 'historical-attempt', task: 'HISTORY', status: 'passed', extra: ['keep'] }],
    controls: [{ id: 'historical-review', task: 'HISTORY', action: 'approve', human: 'synthetic-reviewer', extra: 'keep' }],
    authorizations: [], experiments: [], incidents: [], amendments: [], knowledge: [], decisions: [], assumptions: [], invariants: [],
    learning_proposals: [], cleanup_proposals: [], unknown_legacy_record: { nested: ['keep', { value: 7 }] } };
  mutate(s);
  const r = { dir, path: join(dir, '.genesis/project.json'), file: join(dir, 'amendment.json') };
  save(r, s); writeFileSync(join(dir, '.genesis/evidence/old.json'), '{"historical":"receipt bytes"}\n'); patch(r); return r;
}
function run(r, args, options = {}) {
  const before = bytes(r), out = spawnSync(process.execPath, [...(options.preload ? ['--require', options.preload] : []), cli, ...args],
    { encoding: 'utf8', timeout: 20000, env: { ...process.env, ...options.env } });
  const result = { status: out.status, stdout: out.stdout || '', stderr: out.stderr || '', error: out.error?.message };
  return result;
}
const args = r => ['task', 'amend', r.dir, '--id', 'TARGET', '--from', r.file];
const preview = r => { const out = run(r, args(r)); assert.equal(out.status, 0, out.stderr); return JSON.parse(out.stdout); };
const applyArgs = (r, fp) => [...args(r), '--apply', '--expect', fp, '--human', 'synthetic-owner', '--reason', 'Synthetic regression only'];
const apply = (r, fp, options) => run(r, applyArgs(r, fp), options);
function amend(r) { const p = preview(r), out = apply(r, p.fingerprint); assert.equal(out.status, 0, out.stderr); return { p, out }; }
function historical(r) {
  const s = state(r);
  return { tasks: s.tasks.filter(t => t.id !== 'TARGET'), attempts: s.attempts, controls: s.controls, artifacts: s.artifacts,
    authorizations: s.authorizations, experiments: s.experiments, unknown: s.unknown_legacy_record, receipt: readFileSync(join(r.dir, '.genesis/evidence/old.json'), 'utf8') };
}
function reject(r, argsToRun) { const before = bytes(r), out = run(r, argsToRun); assert.notEqual(out.status, 0, out.stdout); assert.deepEqual(bytes(r), before); return out; }
function functionSource(text, name) { const a = text.indexOf(`function ${name}(`), b = text.indexOf('\nfunction ', a + 1); assert.notEqual(a, -1); return text.slice(a, b < 0 ? text.length : b); }
function normalizeKinds(s) {
  const result = structuredClone(s);
  for (const t of result.tasks) for (const g of t.gates) g.kind ||= g.command ? 'command' : 'review';
  return result;
}
function legacyFunction(name) {
  return name === 'planHash' ? legacyPlanHash : legacyTaskConfig;
}
function seedPlan(r) {
  const s = state(r), source_hash = legacyFunction('planHash')(normalizeKinds(s));
  s.workflow.plan_check = { source_hash, at: 'historical-check', extra: 'keep' };
  s.workflow.plan_approval = { source_hash, human: 'synthetic-human', reason: 'Fixture only', at: 'historical-approval', extra: 'keep' }; save(r, s);
}

for (const fields of [['inputs'], ['environment'], ['scenarios'], ['inputs', 'environment', 'scenarios']]) {
  test(`M4 absent legacy ${fields.join('/')} remain readable and amendable without default persistence`, () => {
    const r = fixture(s => { for (const name of fields) { delete s.tasks[1][name]; delete s.tasks[2][name]; } delete s.amendments; });
    const before = state(r), history = historical(r);
    assert.equal(run(r, ['authorize', 'list', r.dir]).status, 0);
    amend(r); const after = state(r), target = after.tasks.find(t => t.id === 'TARGET');
    for (const name of fields) assert.equal(Object.hasOwn(target, name), false);
    assert.deepEqual(historical(r), history); assert.deepEqual(after.tasks.map(t => t.id), before.tasks.map(t => t.id));
    assert.equal(after.schema_version, 2); assert.equal(after.amendments.length, 1);
  });
}
test('M4 validation alone does not mutate historical gates', () => {
  const r = fixture(), s = state(r), before = structuredClone(s);
  const validate = runInNewContext(`(${functionSource(readFileSync(cli, 'utf8'), 'validateState')})`, {
    SCHEMA_VERSION: 2, SAFE_ID: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, RISK: new Set(['low', 'medium', 'high', 'critical']),
    TASK_STATES: new Set(['queued', 'active', 'paused', 'blocked', 'failed', 'verified', 'done', 'rejected']),
    WORKFLOWS: new Set(['new-product']), validateAmendmentLedger: () => {},
  });
  validate(s); assert.deepEqual(s, before);
});
test('M4 absent legacy scope/dependencies are validation defaults, not persisted task edits', () => {
  const r = fixture(s => { for (const t of [s.tasks[1], s.tasks[2]]) { delete t.scope; delete t.dependencies; } });
  const history = historical(r);
  patch(r, { gates: [{ id: 'proof', command: 'node -e "process.exit(0); /* revised */"' }] }); amend(r);
  for (const name of ['scope', 'dependencies']) assert.equal(Object.hasOwn(state(r).tasks[1], name), false);
  assert.deepEqual(historical(r), history);
});
test('M4 successful amendment changes only requested task fields and required governance metadata', () => {
  const r = fixture(s => { delete s.tasks[1].gates[0].kind; delete s.tasks[1].inputs; }), before = state(r), history = historical(r);
  seedPlan(r); const approved = state(r); amend(r); const after = state(r), target = after.tasks.find(t => t.id === 'TARGET');
  const expected = { ...before.tasks[1], scope: ['new.txt'], updated_at: target.updated_at };
  assert.deepEqual(target, expected); assert.deepEqual(historical(r), history);
  for (const key of Object.keys(approved).filter(k => !['tasks', 'project', 'workflow', 'lifecycle', 'amendments'].includes(k))) assert.deepEqual(after[key], approved[key]);
  assert.deepEqual(after.project, { ...approved.project, updated_at: after.project.updated_at });
  assert.deepEqual(after.workflow, { ...approved.workflow, plan_check: null, plan_approval: null });
  assert.equal(after.lifecycle.extra, 'keep');
});
test('M4 failed amendments and legacy effective no-ops preserve exact bytes', () => {
  const r = fixture(s => { delete s.tasks[1].inputs; delete s.tasks[1].environment; delete s.tasks[1].scenarios; delete s.tasks[1].gates[0].kind; });
  const before = bytes(r); patch(r, { scenarios: [] });
  const p = preview(r); assert.equal(p.effective_noop, true); assert.equal(apply(r, p.fingerprint).status, 0); assert.deepEqual(bytes(r), before);
  patch(r, { dependencies: ['MISSING'] }); reject(r, args(r));
});
test('M4 official subsequent operations retain raw historical gates, unknown fields and defaults', () => {
  const r = fixture(s => { delete s.incidents; delete s.experiments; }), history = historical(r);
  amend(r);
  for (const command of [
    ['task', 'set', r.dir, '--id', 'TARGET', '--next', 'Official next'],
    ['record', 'knowledge', r.dir, '--id', 'K-1', '--title', 'Synthetic', '--text', 'Fixture only'],
    ['plan', 'check', r.dir],
  ]) { assert.equal(run(r, command).status, 0); assert.deepEqual(historical(r), history); }
  const s = state(r); assert.equal(Object.hasOwn(s, 'incidents'), false); assert.equal(Object.hasOwn(s, 'experiments'), false);
  assert.equal(Object.hasOwn(s.tasks[0].gates[0], 'kind'), false);
});
test('M4 malformed explicit optional fields still reject rather than being defaulted', () => {
  for (const name of ['inputs', 'environment', 'scenarios']) {
    const r = fixture(s => { s.tasks[1][name] = null; }); reject(r, args(r));
  }
});
for (const name of ['planHash', 'taskConfig']) test(`M4 legacy ${name} serialization remains byte-for-byte compatible`, () => {
  const current = functionSource(readFileSync(cli, 'utf8'), name);
  const r = fixture(s => { delete s.tasks[1].inputs; delete s.tasks[1].environment; delete s.tasks[1].scenarios; });
  const s = normalizeKinds(state(r)), fn = legacyFunction(name);
  assert.equal(runInNewContext(`(${current})`, { createHash, digest: hash })(s, s.tasks[1]), fn(s, s.tasks[1]));
});
test('M4 operational plan hashes retain legacy inferred gate-kind serialization without persisting it', () => {
  const r = fixture(), expected = legacyFunction('planHash')(normalizeKinds(state(r)));
  assert.equal(run(r, ['plan', 'check', r.dir]).status, 0);
  assert.equal(state(r).workflow.plan_check.source_hash, expected);
  assert.equal(Object.hasOwn(state(r).tasks[0].gates[0], 'kind'), false);
});
test('M4 operational proof keeps legacy taskConfig identity and raw historical records', () => {
  const r = fixture(s => { delete s.tasks[1].gates[0].kind; });
  execFileSync('git', ['init', '-q'], { cwd: r.dir }); seedPlan(r);
  const s = state(r); s.tasks[1].state = 'active'; s.lifecycle.phase = 'build'; s.lifecycle.active_task = 'TARGET'; save(r, s);
  const expectedState = normalizeKinds(s), expected = legacyFunction('taskConfig')(expectedState, expectedState.tasks[1]), history = historical(r);
  const out = run(r, ['gate', r.dir, 'TARGET']); assert.equal(out.status, 0, out.stderr);
  assert.equal(state(r).tasks[1].gates[0].evidence.config_hash, expected);
  const afterHistory = historical(r);
  assert.deepEqual(afterHistory.attempts.slice(0, history.attempts.length), history.attempts);
  assert.ok(afterHistory.attempts.slice(history.attempts.length).every(attempt => attempt.task === 'TARGET' && attempt.kind === 'gate'));
  assert.deepEqual({ ...afterHistory, attempts: history.attempts }, history);
  assert.equal(Object.hasOwn(state(r).tasks[1].gates[0], 'kind'), false);
});

test('M5 effective event records independently verifiable complete provenance and superseded references', () => {
  const r = fixture(s => { delete s.tasks[1].inputs; delete s.tasks[1].gates[0].kind; }); seedPlan(r);
  const raw = bytes(r), before = state(r), input = readFileSync(r.file), p = preview(r);
  const out = apply(r, p.fingerprint); assert.equal(out.status, 0, out.stderr);
  const after = state(r), record = after.amendments[0];
  assert.equal(record.version, 1); assert.match(record.id, /^AM-[a-f0-9-]{36}$/); assert.ok(Number.isFinite(Date.parse(record.at)));
  assert.equal(record.task, 'TARGET'); assert.equal(record.human, 'synthetic-owner'); assert.equal(record.reason, 'Synthetic regression only');
  assert.equal(record.amendment_version, 1); assert.equal(record.amendment_fingerprint, hash(input)); assert.equal(record.state_fingerprint, hash(raw));
  assert.equal(record.preview_fingerprint, p.fingerprint); assert.equal(record.fingerprint, p.fingerprint);
  assert.deepEqual(record.before_contract, contract(before.tasks[1])); assert.deepEqual(record.after_contract, contract(after.tasks[1]));
  assert.equal(record.before_contract_hash, hash(projection(record.before_contract))); assert.equal(record.after_contract_hash, hash(projection(record.after_contract)));
  assert.equal(record.before_plan_hash, legacyFunction('planHash')(normalizeKinds(before)));
  assert.equal(record.after_plan_hash, legacyFunction('planHash')(normalizeKinds(after)));
  assert.equal(record.spec_fingerprint, hash(spec)); assert.deepEqual(record.verifier, { source: hash(readFileSync(cli)), node: process.version, platform: process.platform, arch: process.arch });
  assert.deepEqual(record.invalidated_plan_approval, before.workflow.plan_approval); assert.deepEqual(record.invalidated_plan_check, before.workflow.plan_check);
  const { hash: eventHash, ...body } = record; assert.equal(eventHash, hash(body));
  assert.equal(record.preview_fingerprint, hash({ format: 'genesis.task-amend', version: record.amendment_version, state: record.state_fingerprint,
    spec: record.spec_fingerprint, amendment: record.amendment_fingerprint, task: record.task, contract: record.after_contract, verifier: record.verifier }));
});
const required = ['amendment_fingerprint', 'preview_fingerprint', 'state_fingerprint', 'before_contract', 'after_contract', 'before_contract_hash',
  'after_contract_hash', 'before_plan_hash', 'after_plan_hash', 'spec_fingerprint', 'verifier', 'invalidated_plan_approval', 'invalidated_plan_check'];
function rehash(record) { const { hash: old, ...body } = record; record.hash = hash(body); }
function corrupt(mutator) {
  const r = fixture(); amend(r); const s = state(r); mutator(s.amendments[0], s); rehash(s.amendments[0]); save(r, s);
  reject(r, ['authorize', 'list', r.dir]); reject(r, ['task', 'set', r.dir, '--id', 'TARGET', '--next', 'must not write']);
}
for (const field of required) test(`M5 rejects missing provenance ${field} even with a recomputed outer hash`, () => corrupt(record => { delete record[field]; }));
for (const [name, mutate] of [
  ['contract content hash mismatch', r => { r.before_contract.scope = ['altered']; }],
  ['contract digest mismatch', r => { r.before_contract_hash = '0'.repeat(64); }],
  ['preview alias mismatch', r => { r.preview_fingerprint = '0'.repeat(64); }],
  ['changed resulting contract despite recomputed contract digest', r => { r.after_contract.scope = ['altered']; r.after_contract_hash = hash(projection(r.after_contract)); }],
  ['malformed plan digest', r => { r.after_plan_hash = 'invalid'; }],
  ['malformed verifier identity', r => { r.verifier.source = 'invalid'; }],
  ['unsupported record version', r => { r.version = 2; }],
  ['version removal/downgrade', r => { delete r.version; }],
  ['empty human attribution', r => { r.human = ' '; }],
  ['empty reason', r => { r.reason = ''; }],
  ['invalid timestamp', r => { r.at = 'not-a-date'; }],
  ['mismatched target contract identity', r => { r.before_contract.id = 'OTHER'; r.before_contract_hash = hash(projection(r.before_contract)); }],
]) test(`M5 detects ${name}`, () => corrupt(mutate));
test('M5 detects duplicate event IDs and broken chain relationships after rehashing', () => {
  for (const mode of ['duplicate', 'previous', 'reordered']) {
    const r = fixture(); amend(r); patch(r, { scope: ['next.txt'] }); amend(r); const s = state(r);
    if (mode === 'duplicate') { s.amendments[1].id = s.amendments[0].id; rehash(s.amendments[1]); }
    if (mode === 'previous') { s.amendments[1].previous_hash = '0'.repeat(64); rehash(s.amendments[1]); }
    if (mode === 'reordered') s.amendments.reverse();
    save(r, s); reject(r, ['authorize', 'list', r.dir]);
  }
});
test('M5 accepts intact legacy ledger prefix, preserves it and disallows legacy events after versioned events', () => {
  const r = fixture(s => {
    const old = { id: 'AM-legacy', task: 'HISTORY', fingerprint: hash('legacy preview'), changes: { scope: ['old.txt'] },
      human: 'synthetic-owner', reason: 'Historical fixture only', at: '2026-01-01T00:00:00.000Z', previous_hash: null, extra: { keep: true } };
    rehash(old); s.amendments = [old];
  });
  const original = state(r).amendments[0]; amend(r);
  assert.deepEqual(state(r).amendments[0], original); assert.equal(state(r).amendments[1].previous_hash, original.hash);
  const s = state(r), old = { ...original, id: 'AM-late-legacy', previous_hash: s.amendments.at(-1).hash }; rehash(old); s.amendments.push(old); save(r, s);
  reject(r, ['authorize', 'list', r.dir]);
});
test('M5 subsequent official operations preserve complete chained amendment records', () => {
  const r = fixture(); amend(r); patch(r, { scope: ['next.txt'] }); amend(r);
  const history = state(r).amendments;
  for (const command of [['task', 'set', r.dir, '--id', 'TARGET', '--next', 'Official'], ['record', 'knowledge', r.dir, '--id', 'K-1', '--title', 'Synthetic', '--text', 'Fixture'], ['plan', 'check', r.dir]]) {
    const out = run(r, command); assert.equal(out.status, 0, out.stderr); assert.deepEqual(state(r).amendments, history);
  }
});
test('M5 rejects malformed ledger containers without writing canonical state', () => {
  for (const value of [{}, '', false, 42]) {
    const r = fixture(s => { s.amendments = value; }); reject(r, ['authorize', 'list', r.dir]);
  }
});
test('M5 failed apply, preview and effective no-op append no events', () => {
  const r = fixture(), before = bytes(r); const p = preview(r); assert.deepEqual(bytes(r), before);
  reject(r, applyArgs(r, 'invalid')); patch(r, { scope: ['app.txt'] }); const noop = preview(r);
  assert.equal(apply(r, noop.fingerprint).status, 0); assert.equal(state(r).amendments.length, 0); assert.deepEqual(bytes(r), before);
  patch(r); assert.equal(apply(r, p.fingerprint).status, 0); assert.equal(state(r).amendments.length, 1);
  reject(r, applyArgs(r, p.fingerprint)); assert.equal(state(r).amendments.length, 1);
});
test('M5 concurrent same-preview writers append exactly one unique event', async () => {
  const r = fixture(), fp = preview(r).fingerprint;
  const outcomes = await Promise.all([1, 2, 3, 4].map(() => new Promise((done, fail) => {
    const child = spawn(process.execPath, [cli, ...applyArgs(r, fp)], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.on('close', done); child.on('error', fail);
  })));
  assert.equal(outcomes.filter(x => x === 0).length, 1); assert.equal(state(r).amendments.length, 1);
});
for (const when of ['before', 'after']) test(`M5 uncertain ${when}-commit retry cannot duplicate an event`, () => {
  const r = fixture(), fp = preview(r).fingerprint, before = bytes(r), hook = writeAuditHook(base);
  const out = apply(r, fp, { preload: hook, env: { TASK_AMEND_FAULT: `exit-${when}-commit` } });
  assert.equal(out.status, when === 'before' ? 91 : 92);
  const count = state(r).amendments.length; assert.equal(count, when === 'before' ? 0 : 1);
  if (when === 'before') assert.deepEqual(bytes(r), before);
  const lock = writerLockPath(r.dir);
  if (existsSync(lock)) rmSync(lock); // Only the lock left by this dead synthetic child.
  const retry = apply(r, fp); assert.equal(retry.status === 0, when === 'before'); assert.equal(state(r).amendments.length, 1);
});
test('M4/M5 effective amendment still performs no source enumeration or child execution', () => {
  const r = fixture(), fp = preview(r).fingerprint, log = join(r.dir, 'audit.jsonl');
  const out = apply(r, fp, { preload: writeAuditHook(base), env: { TASK_AMEND_AUDIT_LOG: log } }); assert.equal(out.status, 0, out.stderr);
  const events = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.filter(e => e.op === 'readdirSync' || ['spawn', 'spawnSync', 'execFileSync'].includes(e.op)), []);
});

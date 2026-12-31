import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'tools', 'genesis.mjs');
const fixtures = join(tmpdir(), 'genesis-task-amend-focused');
mkdirSync(fixtures, { recursive: true });
function repo(input = null) {
  const dir = mkdtempSync(join(fixtures, 'genesis-amend-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Genesis test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# synthetic\n');
  execFileSync('git', ['add', '.'], { cwd: dir }); execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: dir });
  // REVIEW.md H1 / criterion 10: positive fixtures require a specification
  // workflow in quiescent planning, not a task-only project with active work.
  run(['init', dir, '--workflow', 'new-product']);
  const spec = `# Product specification\n\n## Problem\nA problem.\n\n## Users\nUsers.\n\n## Functional requirements\n- FR-1: Do the thing.\n\n## Non-functional requirements\n- NFR-1: Be reliable.\n\n## Constraints\nLocal only.\n\n## Non-goals\nNone.\n\n## Acceptance criteria\n- AC-1: It works.\n\n## Risks\nNone.\n\n## Open questions\nNone.\n`;
  writeFileSync(join(dir, 'SPEC.md'), spec);
  const state = readState(dir), source_hash = createHash('sha256').update(spec).digest('hex');
  // Synthetic seed data, not an actual approval of this implementation.
  state.artifacts[0].status = 'approved';
  state.artifacts[0].approval = { human: 'synthetic-owner', reason: 'Fixture data only', source_hash };
  state.workflow.spec_check = { source_hash };
  state.tasks[0].state = 'done';
  state.lifecycle = { phase: 'planning', status: 'active', active_task: null, next_action: 'Plan' };
  writeFileSync(join(dir, '.genesis', 'project.json'), JSON.stringify(state));
  run(['task', 'add', dir, '--id', 'ACTIVE', '--requirement', 'FR-1', '--gate', 'proof:node -e "process.exit(0)"']);
  run(['task', 'add', dir, '--id', 'QUEUED', '--depends', 'ACTIVE', '--requirement', 'NFR-1', '--requirement', 'AC-1', '--outcome', 'old', '--gate', 'proof:node -e "process.exit(0)"', ...(input ? ['--input', input] : [])]);
  return dir;
}
function run(args, { ok = true } = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  if (ok) assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  else assert.notEqual(result.status, 0, `unexpected success: ${args.join(' ')}`);
  return result;
}
function readState(dir) { return JSON.parse(readFileSync(join(dir, '.genesis', 'project.json'), 'utf8')); }
function amendment(dir, changes = { scope: ['new.txt'] }) {
  const path = join(dir, 'amendment.json');
  writeFileSync(path, JSON.stringify({ task: 'QUEUED', changes }));
  return path;
}

test('dry-run is deterministic, write-free, and previews only allowed changes', () => {
  const dir = repo(), file = amendment(dir, { scope: ['new.txt'] });
  const before = readFileSync(join(dir, '.genesis', 'project.json'));
  const first = run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file]);
  const second = run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file]);
  assert.deepEqual(JSON.parse(first.stdout), JSON.parse(second.stdout));
  assert.deepEqual(readFileSync(join(dir, '.genesis', 'project.json')), before);
  assert.equal(readState(dir).amendments.length, 0);
});

test('apply requires the exact preview fingerprint and preserves governance evidence', () => {
  const dir = repo(), file = amendment(dir, { scope: ['new.txt'] });
  const before = readState(dir).tasks.find(item => item.id === 'QUEUED');
  const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file]).stdout);
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file, '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'approved']);
  const state = readState(dir), task = state.tasks.find(item => item.id === 'QUEUED');
  assert.deepEqual(task.scope, ['new.txt']); assert.equal(task.outcome, before.outcome); assert.equal(task.state, 'queued'); assert.equal(task.created_at, before.created_at);
  assert.equal(task.gates[0].evidence, null); assert.equal(state.amendments.length, 1);
  assert.equal(state.amendments[0].previous_hash, null);
  run(['task', 'set', dir, '--id', 'QUEUED', '--next', 'official operation']);
  assert.equal(readState(dir).amendments.length, 1);
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file, '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'replay'], { ok: false });
});

test('malformed, governance, stale, terminal, and dependency-cycle amendments fail closed', () => {
  const dir = repo();
  const bad = amendment(dir, { state: 'done' });
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', bad], { ok: false });
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', amendment(dir, { outcome: 42 })], { ok: false });
  const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'QUEUED', '--file', amendment(dir, { scope: ['new.txt'] })]).stdout);
  writeFileSync(join(dir, 'amendment.json'), JSON.stringify({ task: 'QUEUED', changes: { base_manifest: {} } }));
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', join(dir, 'amendment.json')], { ok: false });
  writeFileSync(join(dir, 'amendment.json'), JSON.stringify({ task: 'QUEUED', changes: { dependencies: ['QUEUED'] } }));
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', join(dir, 'amendment.json')], { ok: false });
  const review = join(dir, 'review.json');
  writeFileSync(review, JSON.stringify({ task: 'QUEUED', changes: { review: null } }));
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', review], { ok: false });
  run(['task', 'set', dir, '--id', 'QUEUED', '--next', 'changed after preview']);
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', amendment(dir, { scope: ['new.txt'] }), '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'stale'], { ok: false });
});

test('workflow amendments validate requirements and clear live approval while preserving its history', () => {
  const dir = repo();
  run(['plan', 'check', dir]);
  const state = readState(dir);
  const approval = { source_hash: state.workflow.plan_check.source_hash, human: 'synthetic-owner', reason: 'Fixture data only' };
  state.workflow.plan_approval = approval;
  writeFileSync(join(dir, '.genesis', 'project.json'), JSON.stringify(state));
  // H1 / criterion 10 forbids the former build-with-an-active-task fixture.
  // H3 / criterion 7 requires clearing live approval/check, not merely staling them.
  const file = join(dir, 'workflow-amendment.json');
  writeFileSync(file, JSON.stringify({ task: 'QUEUED', changes: { scope: ['amended.txt'] } }));
  const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file]).stdout);
  assert.equal(preview.invalidates_plan_approval, true);
  writeFileSync(file, JSON.stringify({ task: 'QUEUED', changes: { requirements: ['FR-999'] } }));
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file], { ok: false });
  writeFileSync(file, JSON.stringify({ task: 'QUEUED', changes: { scope: ['amended.txt'] } }));
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file, '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'approved change']);
  const status = JSON.parse(run(['plan', 'status', dir]).stdout);
  assert.equal(status.status, 'draft'); assert.equal(status.approval, null);
  const after = readState(dir);
  assert.equal(after.workflow.plan_check, null);
  assert.deepEqual(after.amendments[0].invalidated_plan_approval, approval);
});

test('amendment cannot remove a mandatory human-review gate', () => {
  const dir = repo();
  run(['task', 'add', dir, '--id', 'MED', '--risk', 'medium', '--owner', 'maker', '--requirement', 'FR-1', '--depends', 'ACTIVE', '--gate', 'proof:node -e "process.exit(0)"']);
  const file = join(dir, 'review-preservation.json');
  writeFileSync(file, JSON.stringify({ task: 'MED', changes: { gates: [{ id: 'proof', command: 'node -e "process.exit(0)"' }] } }));
  run(['task', 'amend', dir, '--id', 'MED', '--file', file], { ok: false });
});

test('amendment cannot weaken an existing mandatory review gate', () => {
  const dir = repo();
  run(['task', 'add', dir, '--id', 'MED', '--risk', 'medium', '--owner', 'maker', '--requirement', 'FR-1', '--depends', 'ACTIVE', '--gate', 'proof:node -e "process.exit(0)"']);
  const state = readState(dir);
  const task = state.tasks.find(item => item.id === 'MED');
  const gates = task.gates.map(({ id, kind, command, mandatory, max_age }) => ({
    id, kind, command: command || '', mandatory: id === 'independent-review' ? false : mandatory,
    ...(max_age === undefined ? {} : { max_age }),
  }));
  const file = join(dir, 'weaken-review.json');
  writeFileSync(file, JSON.stringify({ task: 'MED', changes: { gates } }));
  run(['task', 'amend', dir, '--id', 'MED', '--file', file], { ok: false });
  gates.find(gate => gate.id === 'independent-review').mandatory = true;
  gates.find(gate => gate.id === 'independent-review').max_age = 1;
  writeFileSync(file, JSON.stringify({ task: 'MED', changes: { gates } }));
  run(['task', 'amend', dir, '--id', 'MED', '--file', file], { ok: false });
});

test('completed tasks and approval bypass attempts cannot be amended', () => {
  const dir = repo();
  const path = join(dir, '.genesis', 'project.json'), state = readState(dir);
  state.tasks.find(task => task.id === 'QUEUED').state = 'done';
  writeFileSync(path, JSON.stringify(state));
  const before = readFileSync(path);
  const rejected = run(['task', 'amend', dir, '--id', 'QUEUED', '--file', amendment(dir, { scope: ['changed.txt'] })], { ok: false });
  assert.match(rejected.stderr, /unstarted queued task/);
  assert.deepEqual(readFileSync(path), before);
});

test('concurrent applications accept one preview and reject the stale writer', async () => {
  const dir = repo(), file = amendment(dir, { scope: ['concurrent.txt'] });
  const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file]).stdout);
  const args = ['task', 'amend', dir, '--id', 'QUEUED', '--file', file, '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'one'];
  const children = [1, 2].map(() => spawn(process.execPath, [cli, ...args], { encoding: 'utf8' }));
  const results = await Promise.all(children.map(child => new Promise(resolveResult => child.on('close', (code, signal) => resolveResult({ code, signal })))));
  assert.equal(results.filter(item => item.code === 0).length, 1);
  assert.equal(results.filter(item => item.code !== 0).length, 1);
  assert.equal(readState(dir).amendments.length, 1);
});

test('protected or outside paths are rejected without enumeration', () => {
  const dir = repo(), sentinel = mkdtempSync(join(fixtures, 'genesis-protected-')), marker = join(sentinel, 'sentinel.txt');
  writeFileSync(marker, 'untouched');
  const file = amendment(dir, { scope: [sentinel] });
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file], { ok: false });
  assert.equal(readFileSync(marker, 'utf8'), 'untouched');
  assert.equal(readState(dir).amendments.length, 0);
});

test('tampered amendment ledger blocks all subsequent official operations', () => {
  const dir = repo(), path = join(dir, '.genesis', 'project.json'), state = readState(dir);
  state.amendments = [{ id: 'AM-1', task: 'QUEUED', fingerprint: 'x', changes: {}, human: 'h', reason: 'r', at: new Date().toISOString(), previous_hash: null, hash: 'tampered' }];
  writeFileSync(path, JSON.stringify(state));
  run(['status', dir], { ok: false });
});

test('amended equivalent file and directory scopes enforce boundaries through completion', () => {
  for (const directory of ['./src/', 'src/./', './src', 'src//./']) {
    const dir = repo(), scope = ['./search.cjs', directory];
    const file = amendment(dir, { scope });
    const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file]).stdout);
    run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file, '--apply', '--fingerprint', preview.fingerprint, '--human', 'synthetic-owner', '--reason', 'Fixture only']);
    assert.deepEqual(readState(dir).tasks.find(task => task.id === 'QUEUED').scope, scope);
    run(['plan', 'check', dir]);
    run(['plan', 'approve', dir, '--human', 'synthetic-owner', '--reason', 'Fixture only', '--next', 'ACTIVE']);
    run(['gate', dir, 'ACTIVE']);
    run(['task', 'complete', dir, '--id', 'ACTIVE']);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'search.cjs'), 'synthetic file\n');
    writeFileSync(join(dir, 'src', 'inside.txt'), 'synthetic file\n');
    mkdirSync(join(dir, 'src-sibling'), { recursive: true });
    const sibling = join(dir, 'src-sibling', 'outside.txt');
    writeFileSync(sibling, 'outside scope\n');
    run(['gate', dir, 'QUEUED']);
    const rejected = run(['task', 'complete', dir, '--id', 'QUEUED'], { ok: false });
    assert.match(rejected.stderr, /changes outside task scope: src-sibling\/outside\.txt\s*$/);
    unlinkSync(sibling);
    run(['gate', dir, 'QUEUED']);
    run(['task', 'complete', dir, '--id', 'QUEUED']);
    assert.equal(readState(dir).tasks.find(task => task.id === 'QUEUED').state, 'done');
    assert.deepEqual(readState(dir).tasks.find(task => task.id === 'QUEUED').scope, scope);
  }
});

for (const input of ['src/schema.json', './src/schema.json']) test(`completion compares manifest input ${input} with src scope`, () => {
  const dir = repo(input), scope = ['src'];
  mkdirSync(join(dir, 'src'), { recursive: true });
  const schema = join(dir, 'src', 'schema.json');
  writeFileSync(schema, 'before');
  const file = amendment(dir, { scope });
  const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file]).stdout);
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', file, '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'fixture']);
  const ledger = readState(dir).amendments;
  run(['plan', 'check', dir]);
  run(['plan', 'approve', dir, '--human', 'owner', '--reason', 'fixture', '--next', 'ACTIVE']);
  run(['gate', dir, 'ACTIVE']);
  run(['task', 'complete', dir, '--id', 'ACTIVE']);
  const base = readState(dir).tasks.find(task => task.id === 'QUEUED').base_manifest;
  assert.ok(Object.hasOwn(base, input));
  writeFileSync(schema, 'after');
  run(['gate', dir, 'QUEUED']);
  run(['task', 'complete', dir, '--id', 'QUEUED']);
  const after = readState(dir), task = after.tasks.find(item => item.id === 'QUEUED');
  assert.deepEqual(task.scope, scope);
  assert.deepEqual(task.inputs, [input]);
  assert.deepEqual(task.base_manifest, base);
  assert.deepEqual(after.amendments, ledger);
});

test('unchanged legacy scenarios accepted by task add survive amendments and ledger reconstruction', () => {
  const dir = repo();
  const legacy = { id: 'legacy scenario', actor: 'user', scope: 'src', environment: 'test', duration: 'once', observable: 'works', gate: 'proof', extra: 'preserve' };
  for (const id of ['LEGACY', 'OTHER']) run(['task', 'add', dir, '--id', id, '--requirement', 'FR-1', '--gate', 'proof:node -e "process.exit(0)"', '--scenario', JSON.stringify(legacy)]);
  const before = readState(dir), target = before.tasks.find(task => task.id === 'LEGACY'), other = before.tasks.find(task => task.id === 'OTHER');
  const file = join(dir, 'legacy-amendment.json');
  const change = changes => writeFileSync(file, JSON.stringify({ task: 'LEGACY', changes }));
  const apply = () => {
    const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'LEGACY', '--file', file]).stdout);
    run(['task', 'amend', dir, '--id', 'LEGACY', '--file', file, '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'fixture']);
  };
  change({ scope: ['src'], scenarios: [legacy] }); apply();
  const first = readState(dir);
  assert.deepEqual(first.tasks.find(task => task.id === 'LEGACY').scenarios, target.scenarios);
  assert.equal(JSON.stringify(first.tasks.find(task => task.id === 'LEGACY').scenarios), JSON.stringify(target.scenarios));
  assert.deepEqual(first.tasks.find(task => task.id === 'OTHER'), other);
  change({ scope: ['src', 'test'] }); apply();
  const after = readState(dir);
  assert.deepEqual(after.amendments[0], first.amendments[0]);
  assert.equal(after.amendments.length, 2);
  assert.deepEqual(after.tasks.find(task => task.id === 'LEGACY').scenarios, target.scenarios);
  assert.deepEqual(after.tasks.find(task => task.id === 'OTHER'), other);
  const spaceId = { id: 'legacy scenario', actor: 'user', scope: 'src', environment: 'test', duration: 'once', observable: 'works', gate: 'proof' };
  for (const scenarios of [[{ ...legacy, observable: 'changed' }], [spaceId], [{ ...legacy, gate: 'missing' }]]) {
    change({ scenarios });
    run(['task', 'amend', dir, '--id', 'LEGACY', '--file', file], { ok: false });
  }
  change({ scenarios: [legacy, legacy] });
  assert.match(run(['task', 'amend', dir, '--id', 'LEGACY', '--file', file], { ok: false }).stderr, /duplicate scenario id/);
  change({ gates: [{ id: 'other', command: 'node -e \"process.exit(0)\"' }] });
  assert.match(run(['task', 'amend', dir, '--id', 'LEGACY', '--file', file], { ok: false }).stderr, /scenario.*mandatory executable gate/);

  const unrelated = amendment(dir, { scope: ['other.txt'] });
  const preview = JSON.parse(run(['task', 'amend', dir, '--id', 'QUEUED', '--file', unrelated]).stdout);
  run(['task', 'amend', dir, '--id', 'QUEUED', '--file', unrelated, '--apply', '--fingerprint', preview.fingerprint, '--human', 'owner', '--reason', 'fixture']);
  assert.deepEqual(readState(dir).tasks.find(task => task.id === 'OTHER'), other);
});

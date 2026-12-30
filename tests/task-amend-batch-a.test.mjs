import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'tools/genesis.mjs');
const base = join(tmpdir(), 'genesis-task-amend-batch-a');
mkdirSync(base, { recursive: true });
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const spec = '# Synthetic specification\n' + ['Problem', 'Users', 'Functional requirements', 'Non-functional requirements',
  'Constraints', 'Non-goals', 'Acceptance criteria', 'Risks', 'Open questions'].map(section => `\n## ${section}\nSynthetic.\n`).join('') +
  '\n- FR-1: Functional.\n- NFR-1: Reliable.\n- AC-1: Observable.\n';
const commandGate = { id: 'proof', kind: 'command', command: 'node -e "process.exit(0)"', mandatory: true, status: 'pending', evidence: null };
const reviewGate = { id: 'independent-review', kind: 'review', command: '', mandatory: true, status: 'pending', evidence: null, max_age: 300 };
const task = id => ({ id, state: 'queued', risk: 'low', owner: 'synthetic-maker', outcome: id, next_action: 'Synthetic next',
  scope: ['app.txt'], inputs: [], environment: [], requirements: ['FR-1', 'NFR-1', 'AC-1'], dependencies: [], scenarios: [],
  notes: [], failures: [], limitations: [], created_at: '2026-01-01', updated_at: '2026-01-01', gates: [structuredClone(commandGate)] });
const planHash = state => hash(state.tasks.filter(t => t.id !== 'SPEC-1').map(t => ({
  id: t.id, outcome: t.outcome, risk: t.risk, review: t.review, scope: t.scope, dependencies: t.dependencies, scenarios: t.scenarios,
  inputs: t.inputs, environment: t.environment, requirements: t.requirements || [],
  gates: t.gates.map(({ id, command, mandatory, kind, max_age }) => ({ id, command, mandatory, kind, max_age })),
})));
function fixture(mutate = () => {}) {
  const dir = mkdtempSync(join(base, 'case-'));
  mkdirSync(join(dir, '.genesis'));
  writeFileSync(join(dir, 'SPEC.md'), spec);
  writeFileSync(join(dir, 'app.txt'), 'synthetic\n');
  const state = { schema_version: 2, project: { name: 'batch-a-synthetic' }, policy: { ponytail: 'full' },
    lifecycle: { phase: 'planning', status: 'active', active_task: null, next_action: 'Plan' },
    workflow: { type: 'new-product', spec_check: { source_hash: hash(spec) }, plan_check: null, plan_approval: null },
    artifacts: [{ id: 'SPEC-1', type: 'specification', path: 'SPEC.md', status: 'approved',
      approval: { human: 'synthetic-owner', reason: 'Fixture data only, not a real approval', source_hash: hash(spec) } }],
    tasks: [task('TARGET'), task('OTHER')], attempts: [], controls: [], authorizations: [], experiments: [], incidents: [],
    amendments: [], knowledge: [], decisions: [], assumptions: [], invariants: [], learning_proposals: [], cleanup_proposals: [] };
  mutate(state, dir);
  const r = { dir, path: join(dir, '.genesis', 'project.json'), file: join(dir, 'amendment.json') };
  save(r, state);
  patch(r, { scope: ['new.txt'] });
  return r;
}
const bytes = r => readFileSync(r.path);
const state = r => JSON.parse(bytes(r));
const save = (r, s) => writeFileSync(r.path, JSON.stringify(s, null, 2) + '\n');
const patch = (r, changes) => writeFileSync(r.file, JSON.stringify({ task: 'TARGET', changes }));
function run(r, args) {
  const out = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 30000 });
  const result = { status: out.status, stdout: out.stdout || '', stderr: out.stderr || '', error: out.error?.message };
  return result;
}
const args = r => ['task', 'amend', r.dir, '--id', 'TARGET', '--file', r.file];
const preview = r => run(r, args(r));
const apply = (r, fingerprint) => run(r, [...args(r), '--apply', '--fingerprint', fingerprint, '--human', 'synthetic-owner', '--reason', 'Synthetic regression only']);
function amend(r) {
  const p = preview(r);
  assert.equal(p.status, 0, p.stderr);
  const a = apply(r, JSON.parse(p.stdout).fingerprint);
  assert.equal(a.status, 0, a.stderr);
}
function rejectUnchanged(r, invoke, message) {
  const before = bytes(r), out = invoke();
  assert.notEqual(out.status, 0, `unexpected success: ${out.stdout}`);
  if (message) assert.match(out.stderr, message);
  assert.deepEqual(bytes(r), before);
  return out;
}
// Only writes synthetic fixture records; never records approval through the CLI or reviews our own work.
function seedPlanApproval(r, label = 'historical') {
  const s = state(r), source_hash = planHash(s);
  s.workflow.plan_check = { source_hash, at: label };
  s.workflow.plan_approval = { source_hash, human: 'synthetic-human', reason: 'Fixture data only', at: label };
  save(r, s);
  return s.workflow.plan_approval;
}

// REVIEW.md H1 and acceptance criterion 10: specification planning, approved unchanged SPEC,
// global quiescence, and a never-activated implementation task are all prerequisites.
const ineligible = [
  ['no-workflow', s => { s.workflow = null; }, /specification workflow/],
  ...['discovery', 'specification', 'build', 'verify', 'release'].map(phase => [phase, s => { s.lifecycle.phase = phase; }, /planning/]),
  ['active-pointer', s => { s.lifecycle.active_task = 'OTHER'; }, /active task/],
  ['active-task-record', s => { s.tasks[1].state = 'active'; }, /active task/],
  ...['worker', 'gate', 'verification'].map(kind => [`running-${kind}`, s => { s.attempts.push({ task: 'OTHER', kind, status: 'running' }); }, /running/]),
  ['running-experiment', s => { s.experiments.push({ status: 'running' }); }, /running/],
  ['target-grant', s => { s.authorizations.push({ task: 'TARGET', status: 'active', expires_at: '2099-01-01' }); }, /authorization/],
  ['other-task-grant', s => { s.authorizations.push({ task: 'OTHER', status: 'active', expires_at: '2099-01-01' }); }, /authorization/],
  ['stale-spec', (s, dir) => { writeFileSync(join(dir, 'SPEC.md'), spec + '\nchanged\n'); }, /approved.*specification|specification.*approved/],
  ['unapproved-spec', s => { s.artifacts[0].status = 'checked'; delete s.artifacts[0].approval; }, /approved.*specification|specification.*approved/],
  ['specification-target', s => { s.tasks[0].id = 'SPEC-1'; }, /implementation task|unstarted/],
  ...['resume', 'retry', 'requeue', 'pause', 'rollback', 'approve'].map(action => [`prior-${action}`, s => { s.controls.push({ action, task: 'TARGET' }); }, /unstarted/]),
  ...['active', 'paused', 'blocked', 'failed', 'verified', 'done', 'rejected'].map(status => [`target-${status}`, s => { s.tasks[0].state = status; }, /unstarted|active task/]),
  ['base-manifest', s => { s.tasks[0].base_manifest = {}; }, /unstarted/],
  ['target-attempt', s => { s.attempts.push({ task: 'TARGET', status: 'failed' }); }, /unstarted/],
  ['target-review-evidence', s => { s.tasks[0].gates[0].evidence = { human: 'synthetic' }; }, /unstarted/],
  ['target-passed-gate', s => { s.tasks[0].gates[0].status = 'pass'; }, /unstarted/],
];
for (const [name, mutate, message] of ineligible) test(`H1 rejects ${name} in preview and apply without changing canonical bytes`, () => {
  const r = fixture(mutate);
  if (name === 'specification-target') {
    writeFileSync(r.file, JSON.stringify({ task: 'SPEC-1', changes: { scope: ['new.txt'] } }));
    const a = ['task', 'amend', r.dir, '--id', 'SPEC-1', '--file', r.file];
    rejectUnchanged(r, () => run(r, a), message);
    rejectUnchanged(r, () => run(r, [...a, '--apply', '--fingerprint', 'invalid', '--human', 'synthetic', '--reason', 'fixture']), message);
  } else {
    rejectUnchanged(r, () => preview(r), message);
    rejectUnchanged(r, () => apply(r, 'invalid'), message);
  }
});
test('H1 apply rechecks quiescence after an eligible preview', () => {
  const r = fixture(), p = preview(r);
  assert.equal(p.status, 0, p.stderr);
  const s = state(r); s.attempts.push({ task: 'OTHER', kind: 'worker', status: 'running' }); save(r, s);
  rejectUnchanged(r, () => apply(r, JSON.parse(p.stdout).fingerprint), /running/);
});
test('H1 permits quiescent planning with unrelated historical work and inactive grants', () => {
  const r = fixture(s => {
    s.tasks[1].state = 'done'; s.tasks[1].base_manifest = {};
    s.attempts.push({ task: 'OTHER', status: 'passed' });
    s.controls.push({ action: 'resume', task: 'OTHER' });
    s.experiments.push({ status: 'passed' });
    s.authorizations.push({ task: 'OTHER', status: 'revoked' });
  });
  amend(r);
});

for (const [name, change] of [
  ['optionalization', g => { g.mandatory = false; }],
  ['expiry', g => { g.max_age = 1; }],
  ['removal', (g, gates) => { gates.pop(); }],
  ['conversion-to-executable', g => { g.kind = 'command'; g.command = 'node -e "process.exit(0)"'; }],
]) test(`H2 rejects manual-review ${name} and preserves policy and bytes`, () => {
  const r = fixture(s => { s.tasks[0].gates.push(structuredClone(reviewGate)); s.tasks[0].review = 'human'; });
  const gates = state(r).tasks[0].gates.map(({ status, evidence, ...definition }) => definition);
  change(gates[1], gates); patch(r, { gates });
  rejectUnchanged(r, () => preview(r));
  rejectUnchanged(r, () => apply(r, 'invalid'));
});
test('H2 preserves complete review definitions and policy while executable gates change', () => {
  const r = fixture(s => { s.tasks[0].gates.push(structuredClone(reviewGate)); s.tasks[0].review = 'human'; });
  const before = state(r).tasks[0], gates = before.gates.map(({ status, evidence, ...g }) => g);
  gates[0].command = 'node -e "process.exit(0); /* amended */"'; patch(r, { gates }); amend(r);
  const after = state(r).tasks[0];
  assert.deepEqual(after.gates[1], before.gates[1]);
  assert.equal(after.review, before.review);
  patch(r, { review: 'model' });
  rejectUnchanged(r, () => preview(r), /governance/);
});
for (const workflow of [false, true]) test(`H2 original low-risk completion-without-review reproduction (${workflow ? 'eligible workflow' : 'original no-workflow'})`, () => {
  const r = fixture(s => { if (!workflow) s.workflow = null; s.tasks[0].scope = []; s.tasks[0].gates.push(structuredClone(reviewGate)); });
  patch(r, { gates: [commandGate, { ...reviewGate, mandatory: false }].map(({ status, evidence, ...g }) => g) });
  const before = bytes(r), p = preview(r);
  const applied = apply(r, p.status === 0 ? JSON.parse(p.stdout).fingerprint : 'invalid');
  const preserved = bytes(r).equals(before);
  if (workflow) seedPlanApproval(r, 'fresh-synthetic-human-plan-approval');
  const s = state(r); s.lifecycle.phase = 'build'; save(r, s);
  const resume = run(r, ['control', 'resume', r.dir, 'TARGET']);
  const gate = run(r, ['gate', r.dir, 'TARGET']);
  const complete = run(r, ['task', 'complete', r.dir, '--id', 'TARGET']);
  assert.equal(resume.status, 0, resume.stderr);
  assert.equal(gate.status, 0, gate.stderr);
  assert.equal(preserved, true, 'rejected review weakening must preserve canonical bytes');
  assert.notEqual(applied.status, 0);
  assert.notEqual(complete.status, 0, 'must not complete without human review');
  assert.match(complete.stderr, /independent-review:pending/);
  const target = state(r).tasks[0];
  assert.equal(target.state, 'active');
  assert.equal(target.gates[1].mandatory, true);
  assert.equal(target.gates[1].evidence, null);
});
test('H3 restoring an earlier contract cannot revive historical plan authorization', () => {
  const r = fixture(), approval = seedPlanApproval(r), history = state(r).controls;
  assert.equal(JSON.parse(run(r, ['plan', 'status', r.dir]).stdout).status, 'approved');
  amend(r);
  const first = state(r);
  patch(r, { scope: ['app.txt'] }); amend(r);
  const restored = state(r), status = JSON.parse(run(r, ['plan', 'status', r.dir]).stdout);
  assert.equal(status.problems.length, 0);
  assert.equal(status.status, 'draft');
  assert.equal(first.workflow.plan_check, null);
  assert.equal(first.workflow.plan_approval, null);
  assert.equal(restored.workflow.plan_check, null);
  assert.equal(restored.workflow.plan_approval, null);
  assert.equal(restored.lifecycle.phase, 'planning');
  assert.equal(restored.lifecycle.active_task, null);
  assert.deepEqual(restored.controls, history);
  assert.deepEqual(restored.amendments[0].invalidated_plan_approval, approval);
  assert.deepEqual(restored.amendments[0], first.amendments[0]);
  for (const command of [['control', 'resume', r.dir, 'TARGET'], ['gate', r.dir, 'TARGET'], ['task', 'complete', r.dir, '--id', 'TARGET']]) {
    rejectUnchanged(r, () => run(r, command), /approval/);
  }
  assert.equal(run(r, ['plan', 'check', r.dir]).status, 0);
  rejectUnchanged(r, () => run(r, ['control', 'resume', r.dir, 'TARGET']), /approval/);
  // A fixture-only fresh human approval is the positive control; no actual owner approval is recorded.
  seedPlanApproval(r, 'fresh-synthetic-human-plan-approval');
  const fresh = state(r); fresh.lifecycle.phase = 'build'; save(r, fresh);
  assert.equal(run(r, ['control', 'resume', r.dir, 'TARGET']).status, 0);
  assert.equal(run(r, ['gate', r.dir, 'TARGET']).status, 0);
  assert.deepEqual(state(r).amendments[0].invalidated_plan_approval, approval);
});

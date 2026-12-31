import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, unlinkSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { testBase, writeAuditHook, writerLockPath } from './task-amend-test-helpers.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'tools', 'genesis.mjs');
const base = testBase('batch-e');
const raceHook = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'task-amend-race-hook.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const spec = '# Synthetic specification\n' + ['Problem', 'Users', 'Functional requirements', 'Non-functional requirements',
  'Constraints', 'Non-goals', 'Acceptance criteria', 'Risks', 'Open questions'].map(section => `\n## ${section}\nSynthetic.\n`).join('') +
  '\n- FR-1: Functional.\n- NFR-1: Reliable.\n- AC-1: Observable.\n';
const gate = { id: 'proof', kind: 'command', command: 'node -e "process.exit(0)"', mandatory: true, status: 'pending', evidence: null };
const bytes = r => readFileSync(r.path);
const state = r => JSON.parse(bytes(r));
const save = (r, s) => writeFileSync(r.path, `${JSON.stringify(s, null, 2)}\n`);
const patch = (r, changes = { scope: ['next.txt'] }) => writeFileSync(r.file, JSON.stringify({ version: 1, task: 'TARGET', changes }));
function fixture(mutate = () => {}) {
  const dir = mkdtempSync(join(base, 'fixtures', 'case-'));
  mkdirSync(join(dir, '.genesis/evidence'), { recursive: true });
  writeFileSync(join(dir, 'SPEC.md'), spec);
  writeFileSync(join(dir, 'app.txt'), 'synthetic\n');
  const task = id => ({ id, state: 'queued', risk: 'low', owner: 'synthetic-maker', outcome: 'Synthetic outcome',
    next_action: 'Plan', scope: ['app.txt'], inputs: [], environment: [], requirements: ['FR-1', 'NFR-1', 'AC-1'],
    dependencies: [], scenarios: [], gates: [structuredClone(gate)], notes: [], failures: [], limitations: [],
    created_at: '2026-01-01', updated_at: '2026-01-01' });
  const s = { schema_version: 2, project: { name: 'batch-e-synthetic' }, policy: { ponytail: 'full' },
    lifecycle: { phase: 'planning', status: 'active', active_task: null, next_action: 'Plan' },
    workflow: { type: 'new-product', spec_check: { source_hash: hash(spec) }, plan_check: null, plan_approval: null },
    artifacts: [{ id: 'SPEC-1', type: 'specification', path: 'SPEC.md', status: 'approved',
      approval: { source_hash: hash(spec), human: 'synthetic-owner', reason: 'Fixture only' } }],
    tasks: [task('TARGET'), task('OTHER')], amendments: [], attempts: [], controls: [], authorizations: [],
    experiments: [], incidents: [], knowledge: [], decisions: [], assumptions: [], invariants: [], learning_proposals: [], cleanup_proposals: [] };
  mutate(s, dir);
  const r = { dir, path: join(dir, '.genesis/project.json'), file: join(dir, 'amendment.json') };
  save(r, s);
  patch(r);
  return r;
}
function run(r, args = argsFor(r), options = {}) {
  const result = spawnSync(process.execPath, [...(options.preload ? ['--require', options.preload] : []), cli, ...args], {
    encoding: 'utf8', timeout: options.timeout || 20000, env: { ...process.env, ...options.env },
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}
const argsFor = r => ['task', 'amend', r.dir, '--id', 'TARGET', '--from', r.file];
const applyArgs = (r, fp, repo = r.dir) => ['task', 'amend', repo, '--id', 'TARGET', '--from', r.file,
  '--apply', '--expect', fp, '--human', 'synthetic-owner', '--reason', 'Synthetic regression only'];
function preview(r) {
  const out = run(r);
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
}
function launch(r, fp, repo, barrierDir, slot, env) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--require', raceHook, cli, ...applyArgs({ ...r, file: 'amendment.json' }, fp, repo)], {
      cwd: dirname(r.dir),
      env: { ...process.env, ...env, TASK_AMEND_RACE_DIR: barrierDir, TASK_AMEND_RACE_SLOT: slot },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', fail);
    child.on('close', status => done({ status, stdout, stderr }));
  });
}
async function waitForMarker(dir, ...markers) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const marker = markers.find(name => existsSync(join(dir, name)));
    if (marker) return marker;
    await delay(10);
  }
  assert.fail(`no marker received: ${markers.join(', ')}`);
}

async function raceThroughAlias(r, alias, firstEnv, secondEnv) {
  const barrierDir = join(r.dir, 'barrier');
  mkdirSync(barrierDir);
  const fp = preview(r).fingerprint;
  const first = launch(r, fp, r.dir, barrierDir, '1', firstEnv);
  let second;
  try {
    await waitForMarker(barrierDir, 'ready-1');
    second = launch(r, fp, alias, barrierDir, '2', secondEnv);
    assert.equal(await waitForMarker(barrierDir, 'waiting-2', 'ready-2'), 'waiting-2');
    if (secondEnv) {
      const before = bytes(r);
      const recover = run(r, ['recover', r.dir], { env: secondEnv });
      assert.equal(recover.status, 1);
      assert.match(recover.stderr, /writer may still be alive/);
      assert.deepEqual(bytes(r), before);
    }
  } finally {
    writeFileSync(join(barrierDir, 'release-1'), 'release');
    await Promise.all([first, second]);
  }
  const outcomes = await Promise.all([first, second]);
  assert.equal(outcomes[0].status, 0, outcomes[0].stderr);
  assert.equal(outcomes[1].status, 1);
  assert.match(outcomes[1].stderr, /fingerprint/);
  assert.equal(state(r).amendments.length, 1);
  assert.equal(existsSync(join(barrierDir, 'ready-2')), false);
  assert.deepEqual(state(r).tasks[0].scope, ['next.txt']);
}

test('R1 writers and recovery share the same lock across different temp roots', async () => {
  const r = fixture();
  const first = mkdtempSync(join(base, 'first-temp-'));
  const second = mkdtempSync(join(base, 'second-temp-'));
  const tempEnv = path => ({ TMPDIR: path, TMP: path, TEMP: path });
  await raceThroughAlias(r, r.dir, tempEnv(first), tempEnv(second));
  const [committed] = state(r).amendments;
  assert.deepEqual(readdirSync(first), []);
  assert.deepEqual(readdirSync(second), []);

  // A fresh amendment still succeeds with a configured temp directory that does not exist.
  patch(r, { scope: ['later.txt'] });
  const missing = join(second, 'not-created'), env = tempEnv(missing);
  const out = run(r, applyArgs(r, preview(r).fingerprint), { env });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).applied, true);
  const after = state(r);
  assert.deepEqual(after.tasks[0].scope, ['later.txt']);
  assert.equal(after.amendments.length, 2);
  assert.deepEqual(after.amendments[0], committed);
  assert.equal(after.amendments[1].previous_hash, committed.hash);
  assert.equal(existsSync(missing), false);
  assert.equal(existsSync(writerLockPath(r.dir)), false);
});

test('NF1 relative and trailing-separator repository aliases contend for one writer lock', async () => {
  const r = fixture();
  await raceThroughAlias(r, `.${sep}${basename(r.dir)}${sep}.${sep}`);
});

test('NF1 Windows case and mixed-separator aliases contend for one writer lock', async t => {
  if (process.platform !== 'win32') return t.skip('Windows path spelling');
  const r = fixture();
  const alias = r.dir.toUpperCase().replace('\\', '/');
  if (!existsSync(alias)) return t.skip('fixture volume is case-sensitive');
  await raceThroughAlias(r, alias);
});

const directoryLink = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
test('NF1 a directory junction or symlink aliases the same writer lock', async () => {
  const r = fixture(), alias = `${r.dir}-alias`;
  directoryLink(r.dir, alias);
  await raceThroughAlias(r, alias);
});

test('NF1 distinct case-sensitive repositories do not contend', async t => {
  const r = fixture(), alias = join(dirname(r.dir), basename(r.dir).toUpperCase());
  if (existsSync(alias)) return t.skip('fixture volume is case-insensitive');
  const barrier = join(r.dir, 'barrier');
  mkdirSync(barrier);
  const other = { dir: alias, file: join(alias, 'amendment.json'), path: join(alias, '.genesis/project.json') };
  mkdirSync(dirname(other.path), { recursive: true });
  writeFileSync(other.file, readFileSync(r.file));
  writeFileSync(other.path, bytes(r));
  writeFileSync(join(alias, 'SPEC.md'), spec);
  const first = launch(r, preview(r).fingerprint, r.dir, barrier, '1');
  try {
    await waitForMarker(barrier, 'ready-1');
    const out = await launch(other, preview(other).fingerprint, alias, barrier, '2');
    assert.equal(out.status, 0, out.stderr);
    assert.equal(state(other).amendments.length, 1);
  } finally {
    writeFileSync(join(barrier, 'release-1'), '');
    assert.equal((await first).status, 0);
  }
});

test('NF2 .genesis junction before preview is rejected without external writes or temp artifacts', t => {
  if (process.platform !== 'win32') return t.skip('Windows junction fixture requires Windows');
  const r = fixture();
  const external = mkdtempSync(join(base, 'outside-genesis-'));
  const externalGenesis = join(external, 'redirected-genesis');
  renameSync(join(r.dir, '.genesis'), externalGenesis);
  symlinkSync(externalGenesis, join(r.dir, '.genesis'), 'junction');
  const externalState = join(externalGenesis, 'project.json');
  const before = readFileSync(externalState);
  const sentinel = join(external, 'sentinel.txt');
  writeFileSync(sentinel, 'outside sentinel');
  const inventoryBefore = readdirSync(external).sort();
  const out = run(r);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /symbolic link|junction|governance path/);
  assert.deepEqual(readFileSync(externalState), before);
  assert.equal(readFileSync(sentinel, 'utf8'), 'outside sentinel');
  assert.deepEqual(readdirSync(external).sort(), inventoryBefore);
  assert.deepEqual(readdirSync(externalGenesis).filter(name => name.endsWith('.tmp')), []);
});

test('NF2 .genesis junction introduced after preview rejects while canonical bytes stay unchanged', t => {
  if (process.platform !== 'win32') return t.skip('Windows junction fixture requires Windows');
  const r = fixture();
  const p = preview(r);
  const external = mkdtempSync(join(base, 'outside-genesis-'));
  const externalGenesis = join(external, 'redirected-genesis');
  renameSync(join(r.dir, '.genesis'), externalGenesis);
  symlinkSync(externalGenesis, join(r.dir, '.genesis'), 'junction');
  const externalState = join(externalGenesis, 'project.json');
  const before = readFileSync(externalState);
  const out = run(r, applyArgs(r, p.fingerprint));
  assert.notEqual(out.status, 0);
  assert.deepEqual(readFileSync(externalState), before);
  assert.deepEqual(readdirSync(externalGenesis).filter(name => name.endsWith('.tmp')), []);
});

test('NF2 normal amendment remains functional after containment hardening', () => {
  const r = fixture();
  const p = preview(r);
  const out = run(r, applyArgs(r, p.fingerprint));
  assert.equal(out.status, 0, out.stderr);
  assert.equal(state(r).tasks.find(task => task.id === 'TARGET').scope[0], 'next.txt');
  assert.equal(state(r).amendments.length, 1);
});

test('NF2 trace writes, trace reads and ordinary saves reject a redirected audit parent', () => {
  const r = fixture(), outside = mkdtempSync(join(base, 'outside-audit-'));
  const sentinel = join(outside, 'events.jsonl'), before = bytes(r);
  writeFileSync(sentinel, '{"event":"outside-sentinel"}\n');
  directoryLink(outside, join(r.dir, '.genesis/local'));
  for (const command of [
    ['trace', r.dir, '--event', 'synthetic'], ['trace', r.dir, '--list'], ['task', 'set', r.dir, '--id', 'TARGET', '--next', 'synthetic'],
  ]) {
    const out = run(r, command);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /symbolic link or junction/);
    assert.doesNotMatch(out.stdout, /outside-sentinel/);
  }
  assert.deepEqual(bytes(r), before);
  assert.deepEqual(readdirSync(outside), ['events.jsonl']);
  assert.equal(readFileSync(sentinel, 'utf8'), '{"event":"outside-sentinel"}\n');
});

test('NF2 a dangling canonical directory redirect is rejected before access', () => {
  const r = fixture(), local = join(r.dir, '.genesis'), original = `${local}-original`, missing = `${r.dir}-missing`;
  renameSync(local, original);
  directoryLink(missing, local);
  const out = run(r);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /symbolic link or junction/);
  assert.equal(existsSync(missing), false);
  assert.equal(JSON.parse(readFileSync(join(original, 'project.json'))).amendments.length, 0);
});

test('NF2 apply and recover reject a redirected lock entry', () => {
  const r = fixture(), fp = preview(r), before = bytes(r), lock = writerLockPath(r.dir);
  const outside = mkdtempSync(join(base, 'outside-lock-'));
  directoryLink(outside, lock);
  try {
    for (const command of [applyArgs(r, fp), ['recover', r.dir]]) {
      const out = run(r, command);
      assert.equal(out.status, 1);
      assert.match(out.stderr, /not a regular file/);
    }
    assert.deepEqual(bytes(r), before);
    assert.deepEqual(readdirSync(outside), []);
    assert.ok(existsSync(lock));
  } finally {
    unlinkSync(lock);
  }
});

test('NF2 replacement rechecks approved SPEC after the temporary write and cleans its own temp', () => {
  const r = fixture(), fp = preview(r).fingerprint, before = bytes(r);
  const out = run(r, applyArgs(r, fp), { preload: writeAuditHook(), env: {
    TASK_AMEND_SPEC_AT_CLOSE: join(r.dir, 'SPEC.md'), TASK_AMEND_AUDIT_LOG: join(base, 'logs', 'before-replace.jsonl'),
  } });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /specification changed before amendment replacement/);
  assert.deepEqual(bytes(r), before);
  assert.deepEqual(readdirSync(dirname(r.path)).sort(), ['evidence', 'project.json']);
});

const unsafeSpecPaths = [
  '../outside-spec-sentinel.md', '../missing.md', 'a/../../outside-spec.md', '..\\outside-spec.md', 'docs\\nested/SPEC.md',
  'C:outside-spec.md', 'C:/outside-spec.md', 'C:\\outside-spec.md', '\\\\host\\share\\outside-spec.md', '//host/share/outside-spec.md',
];
for (const artifactPath of unsafeSpecPaths) test(`NF3 approved SPEC path rejects unsafe path ${JSON.stringify(artifactPath)} without external read`, () => {
  const r = fixture((s) => { s.artifacts[0].path = artifactPath; });
  const external = join(dirname(r.dir), 'outside-spec-sentinel.md');
  writeFileSync(external, spec);
  const sentinel = `${external}.sentinel`;
  writeFileSync(sentinel, 'outside sentinel');
  const log = join(base, 'logs', `spec-${process.pid}-${Date.now()}.jsonl`);
  const out = run(r, argsFor(r), { preload: writeAuditHook(), env: { TASK_AMEND_AUDIT_LOG: log } });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /unsafe governance path/);
  assert.equal(readFileSync(external, 'utf8'), spec);
  assert.equal(readFileSync(sentinel, 'utf8'), 'outside sentinel');
  if (existsSync(log)) {
    const events = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(events.some(event => event.path === external && ['readFileSync', 'openSync', 'readSync'].includes(event.op)), false);
  }
});

test('NF3 approved SPEC path rejects absolute external path without external read', () => {
  const externalDir = mkdtempSync(join(base, 'outside-spec-'));
  const external = join(externalDir, 'spec.md');
  writeFileSync(external, spec);
  const r = fixture((s) => { s.artifacts[0].path = external; });
  const log = join(base, 'logs', `spec-abs-${process.pid}-${Date.now()}.jsonl`);
  const out = run(r, argsFor(r), { preload: writeAuditHook(), env: { TASK_AMEND_AUDIT_LOG: log } });
  assert.notEqual(out.status, 0);
  assert.equal(readFileSync(external, 'utf8'), spec);
  if (existsSync(log)) {
    const events = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(events.some(event => event.path === external && ['readFileSync', 'openSync', 'readSync'].includes(event.op)), false);
  }
});

test('NF3 approved SPEC path rejects junction escape without external read', t => {
  const r = fixture();
  const outside = mkdtempSync(join(base, 'outside-spec-'));
  const external = join(outside, 'spec.md');
  writeFileSync(external, spec);
  try { symlinkSync(outside, join(r.dir, 'spec-link'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip(`symlink setup unavailable: ${error.code}`);
    throw error;
  }
  const s = state(r);
  s.artifacts[0].path = 'spec-link/spec.md';
  save(r, s);
  const log = join(base, 'logs', `spec-link-${process.pid}-${Date.now()}.jsonl`);
  const out = run(r, argsFor(r), { preload: writeAuditHook(), env: { TASK_AMEND_AUDIT_LOG: log } });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /symbolic link or junction/);
  assert.equal(readFileSync(external, 'utf8'), spec);
  if (existsSync(log)) {
    const events = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(events.some(event => [external, join(r.dir, 'spec-link/spec.md')].includes(event.path) &&
      ['readFileSync', 'openSync', 'readSync'].includes(event.op)), false);
  }
});

test('NF3 rejects missing specifications and dangling parents in preview and apply', () => {
  const r = fixture(), fp = preview(r), s = state(r);
  for (const name of ['missing.md', 'missing-parent/SPEC.md']) {
    s.artifacts[0].path = name;
    save(r, s);
    const before = bytes(r);
    for (const command of [argsFor(r), applyArgs(r, fp)]) {
      const out = run(r, command);
      assert.equal(out.status, 1);
      assert.match(out.stderr, /missing specification artifact/);
    }
    assert.deepEqual(bytes(r), before);
  }
  directoryLink(`${r.dir}-absent`, join(r.dir, 'missing-parent'));
  const out = run(r);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /symbolic link or junction/);
});

test('NF3 valid internal specification path remains accepted', () => {
  const r = fixture((s, dir) => {
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs', 'SPEC.md'), spec);
    s.artifacts[0].path = 'docs/SPEC.md';
  });
  const out = run(r);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).task, 'TARGET');
});
for (const aliasRoot of [false, true]) {
  for (const mode of ['init', 'start']) test(`SPEC workflow ${mode} works through ${aliasRoot ? 'root alias' : 'physical root'}`, () => {
    const dir = mkdtempSync(join(base, 'fixtures', 'workflow-'));
    const repo = aliasRoot ? `${dir}-alias` : dir;
    if (aliasRoot) directoryLink(dir, repo);
    if (mode === 'start') {
      const initial = run({}, ['init', repo]);
      assert.equal(initial.status, 0, initial.stderr);
    }
    const out = run({}, mode === 'init' ? ['init', repo, '--workflow', 'new-product'] : ['spec', 'start', repo]);
    assert.equal(out.status, 0, out.stderr);
    assert.ok(existsSync(join(dir, 'SPEC.md')));
    const project = JSON.parse(readFileSync(join(dir, '.genesis', 'project.json')));
    assert.equal(project.workflow.type, 'new-product');
    assert.equal(project.artifacts.find(item => item.id === 'SPEC-1').path, 'SPEC.md');
  });
}

for (const mode of ['init', 'start']) test(`SPEC workflow ${mode} rejects a redirected destination`, () => {
  const dir = mkdtempSync(join(base, 'fixtures', 'workflow-redirect-'));
  const alias = `${dir}-alias`, outside = mkdtempSync(join(base, 'outside-workflow-'));
  directoryLink(dir, alias);
  if (mode === 'start') {
    const initial = run({}, ['init', alias]);
    assert.equal(initial.status, 0, initial.stderr);
  }
  const before = mode === 'start' ? readFileSync(join(dir, '.genesis', 'project.json')) : null;
  directoryLink(outside, join(dir, 'SPEC.md'));
  const out = run({}, mode === 'init' ? ['init', alias, '--workflow', 'new-product'] : ['spec', 'start', alias]);
  assert.notEqual(out.status, 0);
  assert.deepEqual(readdirSync(outside), []);
  if (before) assert.deepEqual(readFileSync(join(dir, '.genesis', 'project.json')), before);
  else assert.equal(existsSync(join(dir, '.genesis')), false);
});

for (const spelling of ['relative', 'physical absolute', 'alias absolute']) {
  test(`amendment ${spelling} input works through a root alias in preview and apply`, () => {
    const r = fixture(), alias = `${r.dir}-alias`;
    directoryLink(r.dir, alias);
    const input = spelling === 'relative' ? 'amendment.json' : spelling === 'physical absolute' ? r.file : join(alias, 'amendment.json');
    const args = ['task', 'amend', alias, '--id', 'TARGET', '--from', input];
    const before = bytes(r), p = run(r, args);
    assert.equal(p.status, 0, p.stderr);
    assert.deepEqual(bytes(r), before);
    const out = run(r, [...args, '--apply', '--expect', JSON.parse(p.stdout).fingerprint,
      '--human', 'synthetic-owner', '--reason', 'Synthetic regression only']);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(state(r).tasks[0].scope, ['next.txt']);
    assert.equal(state(r).amendments.length, 1);
  });
}

test('amendment paths through a root alias reject traversal, outside paths and redirected descendants', () => {
  const r = fixture(), alias = `${r.dir}-alias`, outside = mkdtempSync(join(base, 'outside-amend-'));
  directoryLink(r.dir, alias);
  const external = join(outside, 'amendment.json');
  writeFileSync(external, readFileSync(r.file));
  directoryLink(outside, join(r.dir, 'redirect'));
  const good = run(r, ['task', 'amend', alias, '--id', 'TARGET', '--from', 'amendment.json']);
  assert.equal(good.status, 0, good.stderr);
  const fp = JSON.parse(good.stdout).fingerprint, before = bytes(r);
  for (const input of ['../amendment.json', `${r.dir}${sep}..${sep}${basename(r.dir)}${sep}amendment.json`,
    external, 'redirect/amendment.json', join(alias, 'redirect', 'amendment.json'), join(r.dir, 'redirect', 'amendment.json')]) {
    const args = ['task', 'amend', alias, '--id', 'TARGET', '--from', input];
    for (const command of [args, [...args, '--apply', '--expect', fp, '--human', 'synthetic-owner', '--reason', 'Synthetic regression only']]) {
      const out = run(r, command);
      assert.notEqual(out.status, 0, `accepted ${input}`);
      assert.deepEqual(bytes(r), before);
    }
  }
  assert.equal(readFileSync(external, 'utf8'), readFileSync(r.file, 'utf8'));
});

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

export const digest = value => createHash('sha256').update(
  Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value),
).digest('hex');

export function testBase(name) {
  const base = mkdtempSync(join(tmpdir(), `genesis-task-amend-${name}-`));
  mkdirSync(join(base, 'fixtures'));
  mkdirSync(join(base, 'logs'));
  return base;
}

export function legacyPlanHash(state) {
  const tasks = state.tasks.filter(task => task.id !== 'SPEC-1').map(task => ({
    id: task.id, outcome: task.outcome, risk: task.risk, review: task.review, scope: task.scope,
    dependencies: task.dependencies, scenarios: task.scenarios, inputs: task.inputs, environment: task.environment,
    requirements: task.requirements || [],
    gates: task.gates.map(({ id, command, mandatory, kind, max_age }) => ({ id, command, mandatory, kind, max_age })),
  }));
  return createHash('sha256').update(JSON.stringify(tasks)).digest('hex');
}

export function legacyTaskConfig(state, task) {
  return digest({
    policy: state.policy, spec: state.workflow?.spec_check?.source_hash, plan: state.workflow?.plan_approval?.source_hash,
    id: task.id, risk: task.risk, outcome: task.outcome, owner: task.owner, review: task.review, scope: task.scope,
    inputs: task.inputs, environment: task.environment, dependencies: task.dependencies, scenarios: task.scenarios,
    gates: task.gates.map(({ id, command, mandatory, kind, max_age }) => ({ id, command, mandatory, kind, max_age })),
  });
}

export function writerLockPath(repo) {
  return join(realpathSync(repo), '.genesis-writer.lock');
}

export function writeLockHook() {
  return join(fixtures, 'task-amend-lock-hook.cjs');
}

export function writeAuditHook() {
  return join(fixtures, 'task-amend-audit-hook.cjs');
}

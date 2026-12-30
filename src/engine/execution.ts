/**
 * Unified execution engine (V4.0 §8.4 "单一执行出口").
 *
 * Every write — HTTP route, MCP tool, agent tool, UI button, batch repair —
 * goes through `executeChangeSet`. That is the only way the following are
 * guaranteed in one place instead of five:
 *
 *   validate → authorize → lock → snapshot → apply → recapture → verify
 *            → commit | rollback
 *
 * Two things this engine refuses to do, on purpose:
 *   1. Run a write without a capability grant (`gateWrite`).
 *   2. Report success when verification could not run. "Unknown" is a result.
 */
import type { EdaAdapter } from '../adapters/core';
import type {
  AutonomyPolicy,
  ChangeOperation,
  ChangeSet,
  ExecutionRecord,
  ExecutionStep,
  ProjectVersion,
} from '../domain/model';
import {
  DEFAULT_POLICY,
  aggregateRisk,
  canTransition,
  checkPolicy,
  highestRiskNeedsApproval,
  transitionChangeSet,
} from '../domain/model';
import { gateWrite } from '../domain/capabilities';
import * as lock from './lock';
import { diffProjects, saveSnapshot, summarize, versionOf, type ProjectDiff, type SnapshotMeta } from './snapshot';
import { appendJsonl } from './store';
import type { EdaProject } from '../types/eda';

/** Operation kind → the capability that must grant it. */
const OP_CAPABILITY: Record<string, string> = {
  setTrackWidth: 'pcb.write.track_width',
  deletePours: 'pcb.write.pour_delete',
  createPour: 'pcb.write.pour_create',
  rebuildPours: 'pcb.write.pour_rebuild',
};

export interface VerifyOutcome {
  ok: boolean;
  reasons: string[];
  detail?: Record<string, unknown>;
}

export type Verifier = (before: EdaProject, after: EdaProject) => VerifyOutcome | Promise<VerifyOutcome>;

export interface ExecuteInput {
  adapter: EdaAdapter;
  projectId: string;
  /** A `draft` change set. The engine owns all status transitions. */
  changeSet: ChangeSet;
  /** Capture from before the change; also the base for the diff. */
  capturedBefore: EdaProject;
  policy?: AutonomyPolicy;
  /** Human/agent said yes to the risky parts. */
  approved?: boolean;
  /** Plan only: no lock contention, no editor call, no snapshot. */
  dryRun?: boolean;
  holder?: string;
  verifier?: Verifier;
}

export type ExecuteStatus =
  | 'dry_run'
  | 'awaiting_approval'
  | 'rejected'
  | 'failed'
  | 'committed'
  | 'rolled_back'
  | 'rolled_back_verify_failed';

export interface ExecuteOutcome {
  ok: boolean;
  status: ExecuteStatus;
  changeSet: ChangeSet;
  execution: ExecutionRecord;
  snapshot?: SnapshotMeta;
  after?: EdaProject;
  diff?: ProjectDiff;
  verify?: VerifyOutcome;
  /** Everything the caller must show the user, in order. */
  reasons: string[];
}

const step = (
  name: ExecutionStep['name'],
  ok: boolean,
  startedAt: number,
  detail?: string,
  data?: Record<string, unknown>
): ExecutionStep => ({
  name,
  ok,
  startedAt: new Date(startedAt).toISOString(),
  durationMs: Date.now() - startedAt,
  detail,
  data,
});

export const versionOfProject = (project: EdaProject, projectId?: string): ProjectVersion => ({
  version: versionOf(project),
  projectId: projectId ?? project.id,
  capturedAt: new Date().toISOString(),
  hash: versionOf(project),
  summary: summarize(project),
});

function validateOperations(
  ops: ChangeOperation[],
  adapter: EdaAdapter,
  approved: boolean
): { ok: boolean; reasons: string[]; requiresApproval: boolean } {
  const reasons: string[] = [];
  let requiresApproval = false;
  const supported = new Set(adapter.supportedOperations());

  if (!ops.length) reasons.push('变更集为空，没有可执行的操作');

  for (const op of ops) {
    if (!supported.has(op.kind)) {
      reasons.push(`适配器 ${adapter.id} 不支持操作 ${op.kind}`);
      continue;
    }
    const cap = OP_CAPABILITY[op.kind];
    if (!cap) {
      reasons.push(`操作 ${op.kind} 未登记对应能力，拒绝执行`);
      continue;
    }
    const gate = gateWrite(adapter.id, cap, true);
    if (!gate.allowed) reasons.push(`能力被拒（${cap}）：${gate.reason}`);
    if (gate.requiresApproval && !approved) requiresApproval = true;
  }
  return { ok: reasons.length === 0, reasons, requiresApproval };
}

export async function executeChangeSet(input: ExecuteInput): Promise<ExecuteOutcome> {
  const policy = input.policy ?? DEFAULT_POLICY;
  const approved = Boolean(input.approved);
  const dryRun = Boolean(input.dryRun);
  const startedAt = Date.now();
  const steps: ExecutionStep[] = [];
  const reasons: string[] = [];

  let cs: ChangeSet = { ...input.changeSet };
  const ops = cs.operations;
  const risk = aggregateRisk(ops);

  const record: ExecutionRecord = {
    id: `exec_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    changeSetId: cs.id,
    projectId: cs.projectId,
    startedAt: new Date().toISOString(),
    adapterId: input.adapter.id,
    adapterVersion: input.adapter.version,
    dryRun,
    steps,
    result: 'pending',
  };

  const finish = (status: ExecuteStatus, ok: boolean, extra: Partial<ExecuteOutcome> = {}): ExecuteOutcome => {
    record.finishedAt = new Date().toISOString();
    record.result =
      status === 'committed'
        ? 'committed'
        : status === 'rolled_back' || status === 'rolled_back_verify_failed'
          ? 'rolled_back'
          : status === 'failed'
            ? 'failed'
            : 'pending';
    cs.updatedAt = new Date().toISOString();
    void appendJsonl('executions.jsonl', record).catch(() => undefined);
    void appendJsonl('changesets.jsonl', cs).catch(() => undefined);
    return { ok, status, changeSet: cs, execution: record, reasons: [...new Set(reasons)], ...extra };
  };

  // ---- 1. validate -------------------------------------------------------
  const t1 = Date.now();
  const validation = validateOperations(ops, input.adapter, approved);
  const policyCheck = checkPolicy(ops, risk, policy, { approved });
  const validateOk = validation.ok;
  reasons.push(...validation.reasons, ...policyCheck.reasons);
  steps.push(
    step(
      'validate',
      validateOk,
      t1,
      validateOk
        ? `${ops.length} 个操作，风险 ${risk}${policyCheck.ok ? '' : `；策略待授权（${policyCheck.reasons.join('；')}）`}`
        : reasons.join('; ')
    )
  );

  if (!validation.ok) {
    const tr = transitionChangeSet(cs, 'failed', reasons.join('; '));
    if (tr.ok) cs = tr.changeSet;
    return finish('rejected', false);
  }

  // ---- dry run: a plan preview, so it deliberately precedes the approval
  // gate. You dry-run *in order to decide* whether to authorise.
  if (dryRun) {
    const v = transitionChangeSet(cs, 'validated');
    if (v.ok) cs = v.changeSet;
    steps.push(
      step('apply', true, Date.now(), 'dry run：未写入编辑器', {
        planned: ops.map((o) => ({ kind: o.kind, risk: o.risk, reversible: o.reversible, description: o.description })),
      })
    );
    reasons.push(`dry run 完成：${ops.length} 个操作待执行，未修改工程`);
    for (const op of ops) {
      const cap = OP_CAPABILITY[op.kind];
      const gate = cap ? gateWrite(input.adapter.id, cap, true) : undefined;
      if (gate && gate.requiresApproval) reasons.push(`· ${op.kind} 需要授权：${gate.reason}`);
    }
    if (policyCheck.reasons.length) reasons.push(...policyCheck.reasons);
    return finish('dry_run', true, { diff: diffProjects(input.capturedBefore, input.capturedBefore) });
  }

  const needsApproval = validation.requiresApproval || (policyCheck.reasons.length > 0 && highestRiskNeedsApproval(risk));
  if ((!policyCheck.ok || validation.requiresApproval) && !approved) {
    // Stay in `validated`: the plan is sound, it just needs a human.
    const v = transitionChangeSet(cs, 'validated');
    if (v.ok) cs = v.changeSet;
    steps.push(step('authorize', false, Date.now(), '等待授权'));
    reasons.push('需要显式授权后才能执行');
    return finish('awaiting_approval', false);
  }

  // ---- 2. authorize ------------------------------------------------------
  const t2 = Date.now();
  const val = transitionChangeSet(cs, 'validated');
  if (!val.ok) {
    reasons.push(val.error ?? '状态迁移失败');
    return finish('rejected', false);
  }
  cs = val.changeSet;
  const auth = transitionChangeSet(cs, 'authorized');
  if (!auth.ok) {
    reasons.push(auth.error ?? '状态迁移失败');
    return finish('rejected', false);
  }
  cs = auth.changeSet;
  steps.push(step('authorize', true, t2, needsApproval ? '已获显式授权' : `策略 ${policy.level} 自动允许`));

  // ---- 3. lock -----------------------------------------------------------
  const t3 = Date.now();
  const got = await lock.acquire(cs.projectId, input.holder ?? 'execution-engine', 3 * 60 * 1000, cs.id);
  if (!got.ok) {
    steps.push(step('lock', false, t3, got.error));
    reasons.push(got.error ?? '工程被占用');
    const tr = transitionChangeSet(cs, 'failed', got.error);
    if (tr.ok) cs = tr.changeSet;
    return finish('rejected', false);
  }
  const lockToken = got.token!;
  steps.push(step('lock', true, t3, `已加锁 ${lockToken}`));

  let snapshot: SnapshotMeta | undefined;
  let after: EdaProject | undefined;
  let verify: VerifyOutcome | undefined;
  let ok = false;

  try {
    // ---- 4. snapshot -----------------------------------------------------
    const t4 = Date.now();
    try {
      snapshot = await saveSnapshot(input.capturedBefore, {
        createdBy: cs.createdBy.type === 'agent' ? `agent:${cs.createdBy.id}` : cs.createdBy.type,
        reason: `变更集 ${cs.id} 执行前快照`,
        projectId: cs.projectId,
      });
      steps.push(step('snapshot', true, t4, snapshot.id, { bytes: snapshot.bytes, version: snapshot.version }));
    } catch (e) {
      // No snapshot, no write: this is the one guard we never bypass.
      const msg = e instanceof Error ? e.message : String(e);
      steps.push(step('snapshot', false, t4, msg));
      reasons.push(`快照失败，已中止：${msg}`);
      const tr = transitionChangeSet(cs, 'failed', msg);
      if (tr.ok) cs = tr.changeSet;
      return finish('rejected', false);
    }

    // ---- 5. apply --------------------------------------------------------
    const t5 = Date.now();
    const exec = transitionChangeSet(cs, 'executing');
    if (!exec.ok) {
      reasons.push(exec.error ?? '状态迁移失败');
      const tr = transitionChangeSet(cs, 'failed', exec.error);
      if (tr.ok) cs = tr.changeSet;
      return finish('rejected', false);
    }
    cs = { ...exec.changeSet, executionId: record.id };

    let applyRes;
    try {
      applyRes = await input.adapter.applyChanges(ops);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      steps.push(step('apply', false, t5, msg));
      reasons.push(`写操作抛异常：${msg}`);
      reasons.push('写入状态未知，请独立复读');
      const tr = transitionChangeSet(cs, 'failed', msg);
      if (tr.ok) cs = tr.changeSet;
      return finish('failed', false);
    }
    steps.push(
      step('apply', applyRes.ok, t5, applyRes.error ?? `${applyRes.applied.length} 项已应用`, {
        applied: applyRes.applied,
        failed: applyRes.failed,
      })
    );
    if (!applyRes.ok) {
      // The adapter runs the whole set inside one editor command group, so a
      // failure should already have been rolled back by the editor itself.
      reasons.push(...applyRes.failed.map((f) => `${f.op}: ${f.error}`));
      const status = applyRes.rolledBack === true ? 'rolled_back' : 'failed';
      if (!applyRes.rolledBack) reasons.push('未确认回滚，请独立复读');
      const tr = transitionChangeSet(cs, status, applyRes.error);
      if (tr.ok) cs = tr.changeSet;
      return finish(status, false);
    }

    // ---- 6. recapture ----------------------------------------------------
    const t6 = Date.now();
    try {
      const rec = await input.adapter.captureProject();
      after = rec.project;
      steps.push(step('recapture', true, t6, `${rec.project.pcb?.tracks?.length ?? 0} 条走线`, {
        warnings: rec.warnings,
        durationMs: rec.durationMs,
      }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      steps.push(step('recapture', false, t6, msg));
      reasons.push(`写入后重新采集失败：${msg}。工程状态未知，请人工核对。`);
      const tr = transitionChangeSet(cs, 'failed', msg);
      if (tr.ok) cs = tr.changeSet;
      return finish('failed', false, { snapshot });
    }

    // ---- 7. verify -------------------------------------------------------
    const t7 = Date.now();
    const diff = diffProjects(input.capturedBefore, after);
    if (input.verifier) {
      verify = await input.verifier(input.capturedBefore, after);
    } else {
      // Default: the change must be observable. Zero diff after a write means
      // the editor accepted the call but nothing happened — a silent failure.
      verify = {
        ok: diff.changed,
        reasons: diff.changed ? [] : ['写入后采集结果无任何差异，疑似未生效'],
        detail: { counts: diff.counts, netWidthChanges: diff.netWidthChanges },
      };
    }
    steps.push(step('verify', verify.ok, t7, verify.reasons.join('; ') || '通过', verify.detail));

    if (!verify.ok) {
      // ---- verify failed → take the change back ----
      reasons.push(...verify.reasons);
      const t8 = Date.now();
      if (input.adapter.revertLastChange) {
        const rev = await input.adapter.revertLastChange();
        steps.push(step('rollback', rev.ok, t8, rev.error ?? '已撤销最近一次命令组', rev.detail));
        if (rev.ok) {
          const tr = transitionChangeSet(cs, 'rolled_back', verify.reasons.join('; '));
          if (tr.ok) cs = tr.changeSet;
          return finish('rolled_back_verify_failed', false, { snapshot, after, diff, verify });
        }
        reasons.push('自动撤销失败：工程可能仍处于已修改状态，请人工核对');
      } else {
        steps.push(step('rollback', false, t8, '适配器不支持撤销，无法自动回滚'));
        reasons.push('适配器不支持撤销；工程已被修改，请人工核对');
      }
      const tr = transitionChangeSet(cs, 'failed', verify.reasons.join('; '));
      if (tr.ok) cs = tr.changeSet;
      return finish('failed', false, { snapshot, after, diff, verify });
    }

    // ---- 8. commit -------------------------------------------------------
    const t9 = Date.now();
    const commit = transitionChangeSet(cs, 'committed');
    if (!commit.ok) {
      reasons.push(commit.error ?? '状态迁移失败');
      const tr = transitionChangeSet(cs, 'failed', commit.error);
      if (tr.ok) cs = tr.changeSet;
      return finish('failed', false, { snapshot, after, diff, verify });
    }
    cs = commit.changeSet;
    steps.push(step('commit', true, t9, '已提交'));
    ok = true;
    return finish('committed', true, { snapshot, after, diff, verify });
  } finally {
    await lock.release(cs.projectId, lockToken).catch(() => undefined);
    record.finishedAt = record.finishedAt ?? new Date().toISOString();
  }
}

/** Build a draft change set without touching the editor. */
export function draftChangeSet(input: {
  projectId: string;
  baseVersion: string;
  operations: ChangeOperation[];
  findingIds?: string[];
  createdBy?: ChangeSet['createdBy'];
  taskId?: string;
}): ChangeSet {
  const now = new Date().toISOString();
  return {
    id: `cs_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    projectId: input.projectId,
    baseVersion: input.baseVersion,
    createdBy: input.createdBy ?? { type: 'agent', id: 'lceda-copilot' },
    taskId: input.taskId,
    findingIds: input.findingIds ?? [],
    risk: aggregateRisk(input.operations),
    operations: input.operations,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    validationReportRefs: [],
  };
}

export const canCommit = (cs: ChangeSet) => canTransition(cs.status, 'committed');

// R17.1–R17.3 (Backplane Addendum) — Multi-Agent Queue Claiming, Resource Lock,
// Unified runId Handoff, Restart Recovery, Independent Review Boundary & Learning Isolation Verification.
//
// Strictly real execution: NEVER fabricates LLM/Codex review output when `codex` CLI is unavailable.
// Strictly read-only on `data/learned-patterns.json`.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  enqueueJob,
  getActiveResourceLocks,
  getJob,
  simulateRestartRecovery,
  waitForJob,
} from '../../src/engine/taskQueue.ts';
import { acquire as acquireLock, release as releaseLock, status as lockStatus } from '../../src/engine/lock.ts';
import { ENGINE_DIR, writeJson } from '../../src/engine/store.ts';
import { runCoDesignAudit } from '../../src/lib/edaAnalyzer.ts';
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts';
import { createCheckRunRecord, evaluateCheckRunFreshness } from '../../src/lib/checkStaleness.ts';
import { VERIFIER_VERSION } from '../../src/lib/pcbCandidateEval.ts';
import { DATASET_RULE_VERSION } from '../../src/lib/pcbDataset.ts';
import { checkToolCallGuardrail } from '../../src/engine/subagentStateMachine.ts';
import { resolveCodexBinary, reviewCapture } from '../../server/liveReview.ts';

const ROOT = process.cwd();
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const OUT_DIR = path.join(ROOT, '.cache/pcb-ml-r17-multiagent');
fs.mkdirSync(OUT_DIR, { recursive: true });

const sha256Upper = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();
const formalBefore = sha256Upper(FORMAL_LIB);
const runId = `r17_verify_${Date.now()}`;

// 1. Real Codex CLI availability probe via server/liveReview.ts resolveCodexBinary() (zero fabrication)
const resolvedCodexBin = resolveCodexBinary();
const codexProbe = spawnSync(resolvedCodexBin, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
const codexAvailable = !codexProbe.error && codexProbe.status === 0;
const codexVersion = codexAvailable ? (codexProbe.stdout || '').trim() : null;
const codexBlocker = codexAvailable
  ? null
  : {
      resolvedCodexBin,
      code: codexProbe.error?.code ?? `EXIT_${codexProbe.status}`,
      message: codexProbe.error?.message ?? (codexProbe.stderr || 'codex CLI unavailable'),
      note: '独立 Codex CLI 不可用，已如实标记 unavailable/blocked，绝不伪造复核结论。',
    };

// 2. Prohibited EasyEDA Pro built-in autorouter guardrail check
const autoRouteBlock = checkToolCallGuardrail('pcb_AutoRoute', { action: 'startAutoRouting' });
assert.equal(autoRouteBlock.allowed, false, 'Guardrail must block built-in autorouter!');

// 3. Per-resource file-backed lock conflict & release check (R16.1 / R17.1)
const lockProjectId = `r17_lock_test_${Date.now()}`;
const lk1 = await acquireLock(lockProjectId, 'agent:main-router', 60_000, 'R17.1 contention test');
assert.equal(lk1.ok, true);
const lk2 = await acquireLock(lockProjectId, 'agent:competing-writer', 60_000, 'must fail while held');
assert.equal(lk2.ok, false, 'Second concurrent writer must be rejected!');
assert.equal((await lockStatus(lockProjectId)).held, true);
assert.equal(await releaseLock(lockProjectId, lk1.token), true);
assert.equal((await lockStatus(lockProjectId)).held, false);

// 4. Unified runId multi-agent queue claiming, resource lock, handoff, and real correction review check
const realProject = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/designs/stm32f103c8t6-min-live-2026-12-16/compact/live-capture-final2.json'), 'utf8')
);
let locksSeenDuringRun = {};
const job1 = enqueueJob({
  projectId: realProject.id,
  type: 'repair',
  kind: 'repair_apply',
  label: 'R17.1 主子Agent协同审查与交接验证',
  inputRef: 'data/designs/stm32f103c8t6-min-live-2026-12-16/compact/live-capture-final2.json',
  resourceKey: `project:${realProject.id}:doc:PCB1`,
  claimedBy: 'agent:main-coordinator',
  runId,
  runner: async (ctx) => {
    locksSeenDuringRun = getActiveResourceLocks();
    ctx.setProgress(25, 'local_audit', '主 Agent 触发本地确定性审查');
    ctx.recordHandoff('agent:main-coordinator', 'agent:signal-subagent', 'signal_and_routing', `runId=${runId}`);
    const findings = runCoDesignAudit(realProject, null);
    const conn = checkPcbConnectivity(realProject.pcb);
    const checkRun = createCheckRunRecord(realProject, {
      ruleVersion: DATASET_RULE_VERSION,
      verifierVersion: VERIFIER_VERSION,
      localHardErrors: findings.filter((f) => f.severity === 'error').length,
      localWarnings: findings.filter((f) => f.severity === 'warning').length,
    });
    const freshness = evaluateCheckRunFreshness(checkRun, realProject, {
      ruleVersion: DATASET_RULE_VERSION,
      verifierVersion: VERIFIER_VERSION,
    });
    ctx.setProgress(70, 'independent_review_gate', '交接至独立复核阶段');
    ctx.recordHandoff(
      'agent:signal-subagent',
      'agent:independent-reviewer',
      'independent_review',
      `findings=${findings.length},open=${conn.openConnections},fresh=${freshness.status}`
    );
    let liveCodexReview = null;
    let liveCodexError = null;
    if (codexAvailable) {
      try {
        const snap51Raw = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache/51-verified.json'), 'utf8'));
        const snap51 = snap51Raw.project ?? snap51Raw;
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 90_000);
        try {
          liveCodexReview = await reviewCapture(snap51, ac.signal, false, undefined, runId);
        } finally {
          clearTimeout(timer);
        }
        ctx.setIndependentReview({
          required: true,
          status: 'approved',
          reviewer: `codex-cli:${liveCodexReview.main.model}`,
          reason: `real liveReview completed (scope=${liveCodexReview.scope}, mainTokens=${liveCodexReview.main.reportedTokens ?? 'n/a'})`,
        });
      } catch (err) {
        liveCodexError = err instanceof Error ? err.message : String(err);
        ctx.setIndependentReview({
          required: true,
          status: 'unavailable',
          reviewer: 'codex-cli',
          reason: `codex exec failed: ${liveCodexError}`,
        });
      }
    } else {
      ctx.setIndependentReview({
        required: true,
        status: 'unavailable',
        reviewer: 'codex-cli',
        reason: `spawn codex ${codexBlocker?.code ?? 'ENOENT'}: 外部 Codex CLI 不可用，已如实阻断`,
      });
    }
    return {
      runId,
      auditFindingsTotal: findings.length,
      auditErrors: findings.filter((f) => f.severity === 'error').length,
      auditWarnings: findings.filter((f) => f.severity === 'warning').length,
      openConnections: conn.openConnections,
      officialDrcTotal: realProject.capture?.officialDrc?.total ?? null,
      checkFreshnessStatus: freshness.status,
      checkDisplayAsPassed: freshness.displayAsPassed,
      learningCandidateState: 'pending_human_approval',
      liveCodexReview,
      liveCodexError,
    };
  },
});

const finished1 = await waitForJob(job1.id, 120_000);
if (finished1?.status !== 'completed') {
  console.error('job1 failed:', finished1?.error, finished1?.logs);
}
assert.equal(finished1?.status, 'completed');
assert.equal(finished1?.runId, runId);
assert.equal(finished1?.claimedBy, 'agent:main-coordinator');
assert.equal(finished1?.handoffs?.length, 2);
assert.equal(Object.keys(locksSeenDuringRun).includes(`project:${realProject.id}:doc:PCB1`), true);
assert.equal(Object.keys(getActiveResourceLocks()).length, 0, 'Resource lock must be released after job completion');

// 5. Restart recovery verification: persist a simulated interrupted in-flight job in isolated backup/restore of jobs.json
const jobsFile = path.join(ENGINE_DIR, 'jobs.json');
const origJobsRaw = fs.existsSync(jobsFile) ? fs.readFileSync(jobsFile, 'utf8') : null;
const crashJobId = `job_r17_crash_sim_${Date.now()}`;
try {
  const curJobs = origJobsRaw ? JSON.parse(origJobsRaw) : { jobs: [] };
  const injected = {
    id: crashJobId,
    projectId: realProject.id,
    type: 'repair',
    kind: 'repair_apply',
    label: 'R17.2 重启中断恢复实测占位任务',
    status: 'running',
    inputRef: 'restart-recovery-test',
    resourceKey: `project:${realProject.id}:doc:PCB1`,
    claimedBy: 'agent:crashed-worker',
    runId,
    progress: 45,
    step: 'running',
    logs: [{ ts: new Date().toISOString(), step: 'claimed', detail: 'simulated pre-restart running job' }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await writeJson('jobs.json', { jobs: [injected, ...(curJobs.jobs ?? [])] });
  const recovery = await simulateRestartRecovery();
  const recoveredJob = await getJob(crashJobId);
  assert.equal(recovery.recoveredIds.includes(crashJobId), true, 'Restart recovery must catch stale running job');
  assert.equal(recoveredJob?.status, 'failed');
  assert.equal(recoveredJob?.step, 'interrupted');
  assert.equal(recoveredJob?.recoveredFromRestart, true);

  const formalAfter = sha256Upper(FORMAL_LIB);
  assert.equal(formalAfter, formalBefore, 'Formal library must remain untouched!');

  const report = {
    verifiedAt: new Date().toISOString(),
    runId,
    formalLibrarySha256: formalAfter,
    formalLibraryUnchanged: formalAfter === formalBefore,
    autorouterGuardrailBlocked: !autoRouteBlock.allowed,
    resourceLockContentionVerified: {
      lockProjectId,
      firstAcquireOk: lk1.ok,
      secondConcurrentAcquireBlocked: !lk2.ok,
      conflictMessage: lk2.error,
      releasedCleanly: true,
    },
    queueClaimAndHandoffVerified: {
      jobId: finished1.id,
      runId: finished1.runId,
      claimedBy: finished1.claimedBy,
      resourceKey: finished1.resourceKey,
      lockHeldDuringRun: locksSeenDuringRun,
      locksAfterCompletion: getActiveResourceLocks(),
      handoffs: finished1.handoffs,
      independentReview: finished1.independentReview,
      result: finished1.result,
    },
    restartRecoveryVerified: {
      crashJobId,
      recoveredCount: recovery.recoveredCount,
      recoveredStatus: recoveredJob?.status,
      recoveredStep: recoveredJob?.step,
      recoveredFlag: recoveredJob?.recoveredFromRestart,
      recoveryLog: recoveredJob?.logs?.at(-1) ?? null,
    },
    externalCodexCliCheck: {
      resolvedCodexBin,
      available: codexAvailable,
      version: codexVersion,
      blocker: codexBlocker,
      liveReviewExecuted: Boolean(finished1.result?.liveCodexReview),
      liveReviewError: finished1.result?.liveCodexError ?? null,
    },
  };
  const outPath = path.join(OUT_DIR, 'r17-multiagent-report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ outPath, ...report }, null, 2));
} finally {
  // Restore original jobs.json so test residue doesn't pollute user workbench history
  if (origJobsRaw !== null) {
    fs.writeFileSync(jobsFile, origJobsRaw);
  }
}

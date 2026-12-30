// R15 Full 196-Task Paired Acceptance Runner (Frozen R04 Evaluator)
// + Simultaneous R15.1 Dual-Evaluator Structured Violation Diff Audit on 100% Identical Geometry & Findings
// + Simultaneous R14 Same-Pool Ranking Comparison on the Regenerated 28-Task Pool!
//
// Strictly read-only on `.cache/pcb-ml/`, `.cache/pcb-ml-r01-archive-20261225/`, `.cache/pcb-ml-r04-retest/`,
// `src/lib/edaAnalyzer.ts`, and `data/learned-patterns.json`.
// R15 frozen-evaluator outputs go ONLY to `.cache/pcb-ml-r15-full196/`;
// R15.1 structured-diff dual-eval reports go ONLY to `.cache/pcb-ml-r15-1-dual-eval/` (NEVER blended into R15 routing gain!).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import {
  CANDIDATE_ENGINE_VERSION,
  VERIFIER_VERSION,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
  evaluatePolicyOnOutcomes,
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';
import { computeStructuredViolationDiff, countSignalViasByNet } from '../../src/lib/violationDiff.ts';

setPriorsIsolationMode(true);

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : def;
};
const outDir = path.resolve(process.cwd(), getArg('--out', '.cache/pcb-ml-r15-full196'));
const r151Dir = path.resolve(process.cwd(), getArg('--r151-out', '.cache/pcb-ml-r15-1-dual-eval'));
const r14Dir = path.resolve(process.cwd(), getArg('--r14-out', '.cache/pcb-ml-r14-retest'));
const runId = getArg('--run', 'r15-full196');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(r151Dir, { recursive: true });
fs.mkdirSync(r14Dir, { recursive: true });

const ROOT = process.cwd();
const ARCH_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_BOARDS_DIR = path.join(ROOT, '.cache/pcb-ml-r02-dataset-preview/boards');
const R04_DIR = path.join(ROOT, '.cache/pcb-ml-r04-retest/full196');
const R12_DIR = path.join(ROOT, '.cache/pcb-ml-r12-retest');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const ANALYZER_PATH = path.join(ROOT, 'src/lib/edaAnalyzer.ts');

const sha256Upper = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();
const readJsonl = (fp) =>
  fs
    .readFileSync(fp, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const formalBefore = sha256Upper(FORMAL_LIB);
const analyzerBefore = sha256Upper(ANALYZER_PATH);

const allLockedTasks = readJsonl(path.join(ARCH_DIR, 'tasks.jsonl'));
const tasks = [
  ...allLockedTasks.filter((t) => t.split === 'test_holdout'),
  ...allLockedTasks.filter((t) => t.split !== 'test_holdout'),
];

const r01Cands = readJsonl(path.join(ARCH_DIR, 'runs/m4-multilayer-v2/candidates.jsonl'));
const r01Outs = readJsonl(path.join(ARCH_DIR, 'runs/m4-multilayer-v2/outcomes.jsonl'));
const r04Cands = readJsonl(path.join(R04_DIR, 'candidates.jsonl'));
const r04Outs = readJsonl(path.join(R04_DIR, 'outcomes.jsonl'));
const r12Cands = readJsonl(path.join(R12_DIR, 'candidates.jsonl'));
const r12Outs = readJsonl(path.join(R12_DIR, 'outcomes.jsonl'));

const UNION_8 = [
  'epro_5092405b03f4_crystal_group_2',
  'epro_5092405b03f4_local_signal_cluster_5',
  'epro_5092405b03f4_local_signal_cluster_6',
  'epro_51217a03ce55_local_signal_cluster_1', // 01
  'epro_51217a03ce55_local_signal_cluster_6',
  'epro_e85b1019a269_crystal_group_2',
  'epro_e85b1019a269_local_signal_cluster_2',
  'epro_e85b1019a269_local_signal_cluster_3',
];

const FOCUS_04_05 = new Set([
  'epro_5092405b03f4_local_signal_cluster_7', // 04
  'epro_51217a03ce55_local_signal_cluster_7', // 05
]);

const scoreOldR04 = (f) =>
  f.cand_pad_endpoint_hit_ratio * 100 +
  f.cand_nets_with_copper_ratio * 50 -
  f.cand_stub_segment_count * 4 -
  f.cand_acute_angle_count * 6 -
  f.cand_right_angle_count * 0.5 -
  f.cand_near_clearance_count * 2 -
  f.cand_via_count * 1.5 -
  Math.min(10, f.cand_length_over_hpwl) * 3 +
  Math.min(1.0, Math.max(-0.5, f.cand_min_foreign_clearance_mm)) * 10;

const selectPolicyB = (_task, pool) => {
  const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
  if (!valid.length) return null;
  valid.sort(
    (a, b) =>
      scoreCandidateByDeterministicRules(b.cand.preDecisionFeatures) -
        scoreCandidateByDeterministicRules(a.cand.preDecisionFeatures) ||
      a.cand.candidateId.localeCompare(b.cand.candidateId)
  );
  return valid[0].cand;
};

const selectPolicyBOld = (_task, pool) => {
  const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
  if (!valid.length) return null;
  valid.sort(
    (a, b) =>
      scoreOldR04(b.cand.preDecisionFeatures) - scoreOldR04(a.cand.preDecisionFeatures) ||
      a.cand.candidateId.localeCompare(b.cand.candidateId)
  );
  return valid[0].cand;
};

const selectOracle = (_task, pool) => {
  const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
  if (!valid.length) return null;
  return (valid.find((x) => x.out.outcomeRank === 1) ?? valid[0]).cand;
};

function perTaskPassMap(taskList, cands, outs, selector) {
  const cByT = new Map();
  for (const c of cands) {
    const arr = cByT.get(c.taskId) ?? [];
    arr.push(c);
    cByT.set(c.taskId, arr);
  }
  const oByC = new Map(outs.map((o) => [o.candidateId, o]));
  const res = new Map();
  for (const t of taskList) {
    const tCands = cByT.get(t.taskId) ?? [];
    const pool = tCands.map((cand) => ({ cand, out: oByC.get(cand.candidateId) })).filter((x) => Boolean(x.out));
    const chosenB = selector(t, pool);
    const outB = chosenB ? oByC.get(chosenB.candidateId) : null;
    const bcUniq = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId);
    const bcGate = bcUniq.filter((x) => x.cand.hardGate.passed);
    const bcPass = bcGate.filter((x) => x.out.passed);
    const bcZero = bcGate.filter((x) => x.out.targetOpenConnections === 0 && x.out.newForeignOpens === 0);
    res.set(t.taskId, {
      poolPassed: bcPass.length > 0,
      poolPassCount: bcPass.length,
      poolZeroOpenCount: bcZero.length,
      bcUniqueCount: bcUniq.length,
      bcGatePassedCount: bcGate.length,
      emptyAll7: tCands.filter((c) => c.status === 'empty_output' || c.geometryDiffSummary.addedTrackCount === 0).length,
      minTargetOpens: bcGate.length ? Math.min(...bcGate.map((x) => x.out.targetOpenConnections)) : t.targetPadCount,
      rulesBPassed: Boolean(outB?.passed),
      rulesBStrategy: chosenB?.strategyId ?? null,
      rulesBFailure: outB?.failureReason ?? null,
      rulesBHardErrors: outB?.hardErrorsDelta ?? 0,
      rulesBNewForeignOpens: outB?.newForeignOpens ?? 0,
      anyHardViol: bcGate.filter((x) => x.out.hardErrorsDelta > 0 || x.out.newForeignOpens > 0).length,
    });
  }
  return res;
}

const r01Map = perTaskPassMap(tasks, r01Cands, r01Outs, selectPolicyBOld);
const r04Map = perTaskPassMap(tasks, r04Cands, r04Outs, selectPolicyBOld);
const r12Map = perTaskPassMap(tasks.slice(0, 28), r12Cands, r12Outs, selectPolicyBOld);

// R15.1 Dual-Evaluator state (strictly isolated from R15 frozen outcomes)
const r151ObsByTask = new Map();
const r151FocusDetails = [];
const r151DecisionChanges = [];
const r151ReverseCases = [];

function buildR151Report(scopeLabel, scopeTasks) {
  let oldPoolPass = 0;
  let newPoolPass = 0;
  let oldCandPass = 0;
  let newCandPass = 0;
  let totalUniqueCands = 0;
  const scopeSet = new Set(scopeTasks.map((t) => t.taskId));
  for (const t of scopeTasks) {
    const arr = r151ObsByTask.get(t.taskId) ?? [];
    totalUniqueCands += arr.length;
    if (arr.some((x) => x.oldPassed)) oldPoolPass++;
    if (arr.some((x) => x.newPassed)) newPoolPass++;
    for (const x of arr) {
      if (x.oldPassed) oldCandPass++;
      if (x.newPassed) newCandPass++;
    }
  }
  const scopeChanges = r151DecisionChanges.filter((c) => scopeSet.has(c.taskId));
  const scopeReverse = r151ReverseCases.filter((c) => scopeSet.has(c.taskId));
  return {
    verifiedAt: new Date().toISOString(),
    runId: `r15-1-dual-eval-${scopeLabel}`,
    scope: scopeLabel,
    note: '同一批候选几何与同一批 AuditFinding[] 下的双口径对照；R15.1 判定变化严禁计作 R15 布线增益。',
    candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
    frozenVerifierVersion: VERIFIER_VERSION,
    edaAnalyzerSha256: analyzerBefore,
    formalLibrarySha256: formalBefore,
    totalTasks: scopeTasks.length,
    totalUniqueBcCandidatesEvaluated: totalUniqueCands,
    frozenEvaluator: { poolPassTasks: oldPoolPass, candPassCount: oldCandPass },
    structuredEvaluator: { poolPassTasks: newPoolPass, candPassCount: newCandPass },
    evaluatorDeltaOnly: {
      poolPassTaskDelta: newPoolPass - oldPoolPass,
      candPassDelta: newCandPass - oldCandPass,
      decisionChangesCount: scopeChanges.length,
      failToPassCount: scopeChanges.filter((c) => c.direction === 'FAIL_to_PASS').length,
      passToFailCount: scopeChanges.filter((c) => c.direction === 'PASS_to_FAIL').length,
    },
    reverseVerificationCasesCount: scopeReverse.length,
    allReverseCasesBlockedUnderStructured: scopeReverse.every((c) => c.verdictConsistent),
    focus04And05: r151FocusDetails,
    reverseVerificationCases: scopeReverse.slice(0, 20),
    decisionChanges: scopeChanges,
  };
}

const boardCtxCache = new Map();
const r15Cands = [];
const r15Outs = [];
const tStart = performance.now();

for (let i = 0; i < tasks.length; i++) {
  const task = tasks[i];
  const tt0 = performance.now();
  let ctx = boardCtxCache.get(task.boardId);
  if (!ctx) {
    const geomPath = path.join(R02_BOARDS_DIR, `${task.boardId}.geometry.json`);
    ctx = prepareBoardEvalContext(JSON.parse(fs.readFileSync(geomPath, 'utf8')));
    boardCtxCache.set(task.boardId, ctx);
  }
  const taskObs = [];
  const { candidates, outcomes } = runTaskCandidateExperiment(runId, task, ctx, 42, (obs) => {
    const structDiff = computeStructuredViolationDiff({
      baselineProject: obs.baselineSlice,
      baselineFindings: obs.baselineFindings,
      candidateProject: obs.candidateSlice,
      candidateFindings: obs.candidateFindings,
    });
    const newPassed =
      obs.status === 'generated' &&
      obs.hardGatePassed &&
      obs.targetOpenConnections === 0 &&
      obs.newForeignOpens === 0 &&
      structDiff.blockingErrors.length === 0 &&
      structDiff.blockingWarnings.length === 0;
    taskObs.push({ candidateId: obs.candidateId, oldPassed: obs.frozenPassed, newPassed });

    const viaBlocking = [...structDiff.added, ...structDiff.worsened].filter((e) => e.code === 'PCB-VIA-LIMIT-01');
    if (viaBlocking.length > 0 && r151ReverseCases.length < 30) {
      r151ReverseCases.push({
        taskId: task.taskId,
        candidateId: obs.candidateId,
        targetOpen: obs.targetOpenConnections,
        oldPassed: obs.frozenPassed,
        newPassed,
        oldWarnCodes: [...new Set(obs.frozenNewWarnings.map((w) => w.code))],
        structuredViaBlocking: viaBlocking,
        verdictConsistent: !newPassed,
      });
    }

    if (FOCUS_04_05.has(task.taskId)) {
      const baseVias = Object.fromEntries(countSignalViasByNet(obs.baselineSlice));
      const candVias = Object.fromEntries(countSignalViasByNet(obs.candidateSlice));
      r151FocusDetails.push({
        taskId: task.taskId,
        candidateId: obs.candidateId,
        targetOpen: obs.targetOpenConnections,
        oldPassed: obs.frozenPassed,
        newPassed,
        oldNewWarnCodes: obs.frozenNewWarnings.map((w) => ({ code: w.code, nets: w.affectedNets, title: w.title })),
        structuredCounts: structDiff.counts,
        structuredAdded: structDiff.added,
        structuredWorsened: structDiff.worsened,
        structuredPersistentVia: structDiff.persistent.filter((e) => e.code === 'PCB-VIA-LIMIT-01'),
        structuredResolved: structDiff.resolved,
        structuredUnverified: structDiff.unverified,
        baseTargetNetVias: Object.fromEntries(task.targetNets.map((n) => [n, baseVias[n] ?? 0])),
        candTargetNetVias: Object.fromEntries(task.targetNets.map((n) => [n, candVias[n] ?? 0])),
      });
    }

    if (obs.frozenPassed !== newPassed) {
      r151DecisionChanges.push({
        taskId: task.taskId,
        candidateId: obs.candidateId,
        targetOpen: obs.targetOpenConnections,
        oldPassed: obs.frozenPassed,
        newPassed,
        direction: newPassed ? 'FAIL_to_PASS' : 'PASS_to_FAIL',
        oldNewWarnCodes: obs.frozenNewWarnings.map((w) => ({ code: w.code, nets: w.affectedNets })),
        structuredBlocking: [...structDiff.blockingErrors, ...structDiff.blockingWarnings],
        structuredResolved: structDiff.resolved,
        structuredPersistentVia: structDiff.persistent.filter((e) => e.code === 'PCB-VIA-LIMIT-01'),
        reason:
          newPassed && obs.frozenNewWarnings.every((w) => w.code === 'PCB-VIA-LIMIT-01')
            ? `旧聚合 diff 因候选减少既有超限网络过孔导致 affectedNets 集合收缩而误判新增 PCB-VIA-LIMIT-01；按网分拆核验无新增/加重超限网络（resolved=${structDiff.resolved.map((r) => r.net).join(',')}）`
            : `oldWarn=${obs.frozenNewWarnings.map((w) => w.code).join(',')} vs newBlocking=${structDiff.blockingWarnings.map((w) => `${w.code}:${w.status}`).join(',')}`,
      });
    }
  });
  r151ObsByTask.set(task.taskId, taskObs);
  r15Cands.push(...candidates);
  r15Outs.push(...outcomes);

  if (i < 28 || (i + 1) % 10 === 0 || i === tasks.length - 1) {
    const bcPass = outcomes.filter((o) => o.poolGroup === 'policy_bc' && o.passed).length;
    const elapsed = ((performance.now() - tStart) / 1000).toFixed(1);
    const rss = (process.memoryUsage().rss / (1024 * 1024)).toFixed(0);
    console.log(
      `[${runId}] ${String(i + 1).padStart(3, '0')}/${tasks.length} ${task.taskId} (${((performance.now() - tt0) / 1000).toFixed(1)}s, bcPass=${bcPass}, total ${elapsed}s, RSS ${rss}MB)`
    );
  }

  // Emit 28-task Holdout Checkpoint + R14 Same-Pool Report + R15.1 28-Task Dual-Eval Report immediately at i === 27!
  if (i === 27) {
    const h28Tasks = tasks.slice(0, 28);
    const h28NewMap = perTaskPassMap(h28Tasks, r15Cands, r15Outs, selectPolicyB);
    const h28OldMap = perTaskPassMap(h28Tasks, r15Cands, r15Outs, selectPolicyBOld);
    const h28PoolPass = h28Tasks.filter((t) => h28NewMap.get(t.taskId).poolPassed).length;
    const h28Top1New = h28Tasks.filter((t) => h28NewMap.get(t.taskId).rulesBPassed).length;
    const h28Top1Old = h28Tasks.filter((t) => h28OldMap.get(t.taskId).rulesBPassed).length;
    const h28ZeroOpen = h28Tasks.filter((t) => h28NewMap.get(t.taskId).poolZeroOpenCount > 0).length;
    const h28SumOpen = h28Tasks.reduce((s, t) => s + h28NewMap.get(t.taskId).minTargetOpens, 0);
    const h28HardViol = h28Tasks.reduce((s, t) => s + h28NewMap.get(t.taskId).anyHardViol, 0);
    const h28Empty = h28Tasks.reduce((s, t) => s + h28NewMap.get(t.taskId).emptyAll7, 0);
    const union8Protected = UNION_8.filter((tid) => h28NewMap.get(tid)?.rulesBPassed).length;
    const r12PoolPassing = h28Tasks.filter((t) => r12Map.get(t.taskId)?.poolPassed).map((t) => t.taskId);
    const r12PoolRegressions = r12PoolPassing.filter((tid) => !h28NewMap.get(tid)?.poolPassed);

    fs.writeFileSync(
      path.join(outDir, 'r15-holdout28-checkpoint.json'),
      JSON.stringify(
        {
          checkpointAt: new Date().toISOString(),
          elapsedMs: Number((performance.now() - tStart).toFixed(1)),
          candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
          verifierVersion: VERIFIER_VERSION,
          holdoutPoolPass: h28PoolPass,
          holdoutTop1New: h28Top1New,
          holdoutTop1OldSamePool: h28Top1Old,
          union8Protected,
          r12PoolRegressions,
          holdoutZeroOpen: h28ZeroOpen,
          holdoutSumMinOpen: h28SumOpen,
          holdoutEmptyAll7: h28Empty,
          holdoutHardViol: h28HardViol,
          perTask: h28Tasks.map((t) => ({ taskId: t.taskId, ...h28NewMap.get(t.taskId) })),
        },
        null,
        2
      ) + '\n'
    );

    // Save R14 dedicated regenerated 28-task same-pool report
    const task01Breakdown = r15Cands
      .filter((c) => c.taskId === 'epro_51217a03ce55_local_signal_cluster_1' && c.poolGroup === 'policy_bc')
      .map((c) => {
        const o = r15Outs.find((x) => x.candidateId === c.candidateId);
        return {
          strategyId: c.strategyId,
          duplicateOf: c.duplicateOfCandidateId,
          passed: o?.passed,
          failureReason: o?.failureReason,
          oldScore: Number(scoreOldR04(c.preDecisionFeatures).toFixed(4)),
          newScore: Number(scoreCandidateByDeterministicRules(c.preDecisionFeatures).toFixed(4)),
          features: {
            hit: c.preDecisionFeatures.cand_pad_endpoint_hit_ratio,
            stub: c.preDecisionFeatures.cand_stub_segment_count,
            r90: c.preDecisionFeatures.cand_right_angle_count,
            acute: c.preDecisionFeatures.cand_acute_angle_count,
            near: c.preDecisionFeatures.cand_near_clearance_count,
            via: c.preDecisionFeatures.cand_via_count,
            hpwl: c.preDecisionFeatures.cand_length_over_hpwl,
            minClr: c.preDecisionFeatures.cand_min_foreign_clearance_mm,
          },
        };
      });
    fs.writeFileSync(path.join(r14Dir, 'candidates.jsonl'), r15Cands.map((c) => JSON.stringify(c)).join('\n') + '\n');
    fs.writeFileSync(path.join(r14Dir, 'outcomes.jsonl'), r15Outs.map((o) => JSON.stringify(o)).join('\n') + '\n');
    fs.writeFileSync(
      path.join(r14Dir, 'r14-regenerated28-report.json'),
      JSON.stringify(
        {
          verifiedAt: new Date().toISOString(),
          runId,
          candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
          verifierVersion: VERIFIER_VERSION,
          holdoutPoolPass: h28PoolPass,
          samePoolOldTop1: h28Top1Old,
          samePoolNewTop1: h28Top1New,
          union8Protected,
          union8Details: UNION_8.map((tid) => ({ taskId: tid, ...h28NewMap.get(tid) })),
          r12PoolPassingCount: r12PoolPassing.length,
          r12PoolRegressions,
          task01Breakdown,
        },
        null,
        2
      ) + '\n'
    );

    // Save R15.1 28-task dual-eval report
    const r151Report28 = buildR151Report('28', h28Tasks);
    fs.writeFileSync(path.join(r151Dir, 'r15-1-dual-eval-28-report.json'), JSON.stringify(r151Report28, null, 2) + '\n');
    console.log(
      `[CHECKPOINT-28] frozen: pool=${h28PoolPass}/28 top1New=${h28Top1New}/28 (oldSamePool=${h28Top1Old}/28) union8=${union8Protected}/8 zeroOpen=${h28ZeroOpen}/28 sumOpen=${h28SumOpen} hardViol=${h28HardViol} | R15.1 dual-eval: frozenPool=${r151Report28.frozenEvaluator.poolPassTasks}/28 -> structPool=${r151Report28.structuredEvaluator.poolPassTasks}/28 (changes=${r151Report28.evaluatorDeltaOnly.decisionChangesCount})`
    );
  }
}

const totalWallMs = Number((performance.now() - tStart).toFixed(1));
const peakRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

fs.writeFileSync(path.join(outDir, 'candidates.jsonl'), r15Cands.map((c) => JSON.stringify(c)).join('\n') + '\n');
fs.writeFileSync(path.join(outDir, 'outcomes.jsonl'), r15Outs.map((o) => JSON.stringify(o)).join('\n') + '\n');

const r15Map = perTaskPassMap(tasks, r15Cands, r15Outs, selectPolicyB);
const evalR04B = evaluatePolicyOnOutcomes('R04_rules_B_geom', 'full196', tasks, r04Cands, r04Outs, selectPolicyBOld);
const evalR15B = evaluatePolicyOnOutcomes('R15_rules_B_geom', 'full196', tasks, r15Cands, r15Outs, selectPolicyB);
const evalR15Oracle = evaluatePolicyOnOutcomes('R15_pool_oracle', 'full196', tasks, r15Cands, r15Outs, selectOracle);

const r04Top1Regressions = [];
const r04PoolRegressions = [];
const r01Top1Regressions = [];
const newHardViolations = [];
const moonpilotWatch = [];

for (const t of tasks) {
  const m01 = r01Map.get(t.taskId);
  const m04 = r04Map.get(t.taskId);
  const m15 = r15Map.get(t.taskId);
  const boardName = boardCtxCache.get(t.boardId).geometry.project.name;
  if (m04.rulesBPassed && !m15.rulesBPassed) {
    r04Top1Regressions.push({ taskId: t.taskId, split: t.split, boardName, poolStillPassed: m15.poolPassed, failure: m15.rulesBFailure });
  }
  if (m04.poolPassed && !m15.poolPassed) {
    r04PoolRegressions.push({ taskId: t.taskId, split: t.split, boardName, failure: m15.rulesBFailure });
  }
  if (m01.rulesBPassed && !m15.rulesBPassed) {
    r01Top1Regressions.push({ taskId: t.taskId, split: t.split, boardName, poolStillPassed: m15.poolPassed, r04Passed: m04.rulesBPassed, failure: m15.rulesBFailure });
  }
  if (m15.anyHardViol > 0 || m15.rulesBHardErrors > 0 || m15.rulesBNewForeignOpens > 0) {
    newHardViolations.push({ taskId: t.taskId, split: t.split, boardName, anyHardViol: m15.anyHardViol, hardErrors: m15.rulesBHardErrors, foreignOpens: m15.rulesBNewForeignOpens, failure: m15.rulesBFailure });
  }
  if (/MOONPILOT|H743/i.test(boardName) && (t.taskId.endsWith('cluster_1') || t.taskId.endsWith('cluster_7'))) {
    moonpilotWatch.push({ taskId: t.taskId, boardName, r01: m01, r04: m04, r15: m15 });
  }
}

const h28Tasks = tasks.slice(0, 28);
const holdout28 = {
  total: 28,
  poolPass: h28Tasks.filter((t) => r15Map.get(t.taskId).poolPassed).length,
  top1Pass: h28Tasks.filter((t) => r15Map.get(t.taskId).rulesBPassed).length,
  zeroOpen: h28Tasks.filter((t) => r15Map.get(t.taskId).poolZeroOpenCount > 0).length,
  sumMinOpen: h28Tasks.reduce((s, t) => s + r15Map.get(t.taskId).minTargetOpens, 0),
  emptyAll7: h28Tasks.reduce((s, t) => s + r15Map.get(t.taskId).emptyAll7, 0),
  byBoard: ['epro_5092405b03f4', 'epro_51217a03ce55', 'epro_e85b1019a269'].map((bid) => {
    const bt = h28Tasks.filter((t) => t.boardId === bid);
    return {
      boardId: bid,
      total: bt.length,
      poolPass: bt.filter((t) => r15Map.get(t.taskId).poolPassed).length,
      top1Pass: bt.filter((t) => r15Map.get(t.taskId).rulesBPassed).length,
      zeroOpen: bt.filter((t) => r15Map.get(t.taskId).poolZeroOpenCount > 0).length,
    };
  }),
};

const full196 = {
  total: tasks.length,
  r04PoolPass: tasks.filter((t) => r04Map.get(t.taskId).poolPassed).length,
  r04Top1Pass: tasks.filter((t) => r04Map.get(t.taskId).rulesBPassed).length,
  r15PoolPass: tasks.filter((t) => r15Map.get(t.taskId).poolPassed).length,
  r15Top1Pass: tasks.filter((t) => r15Map.get(t.taskId).rulesBPassed).length,
  r15ZeroOpen: tasks.filter((t) => r15Map.get(t.taskId).poolZeroOpenCount > 0).length,
  r15SumMinOpen: tasks.reduce((s, t) => s + r15Map.get(t.taskId).minTargetOpens, 0),
  r15EmptyAll7: tasks.reduce((s, t) => s + r15Map.get(t.taskId).emptyAll7, 0),
  r04Top1RegressionsCount: r04Top1Regressions.length,
  r04PoolRegressionsCount: r04PoolRegressions.length,
  r01Top1RegressionsCount: r01Top1Regressions.length,
  newHardViolationsCount: newHardViolations.length,
};

const formalAfter = sha256Upper(FORMAL_LIB);
const analyzerAfter = sha256Upper(ANALYZER_PATH);
assert.equal(formalAfter, formalBefore, 'Formal library modified!');
assert.equal(analyzerAfter, analyzerBefore, 'edaAnalyzer.ts modified!');

const r151Report196 = buildR151Report('196', tasks);
const r151Path196 = path.join(r151Dir, 'r15-1-dual-eval-196-report.json');
fs.writeFileSync(r151Path196, JSON.stringify(r151Report196, null, 2) + '\n');

const report = {
  runId,
  ranAt: new Date().toISOString(),
  candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
  verifierVersion: VERIFIER_VERSION,
  totalWallMs,
  peakRssMb,
  formalLibrarySha256: formalAfter,
  edaAnalyzerSha256: analyzerAfter,
  holdout28,
  full196,
  evalR04B,
  evalR15B,
  evalR15Oracle,
  r04Top1Regressions,
  r04PoolRegressions,
  r01Top1Regressions,
  newHardViolations,
  moonpilotWatch,
};

const reportPath = path.join(outDir, 'r15-full196-report.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log('\n=== R15 FULL 196-TASK SUMMARY (FROZEN R04 EVALUATOR) ===');
console.log(JSON.stringify({ holdout28, full196, wallSec: (totalWallMs / 1000).toFixed(1), peakRssMb }, null, 2));
console.log('\n=== R15.1 DUAL-EVAL SUMMARY (SEPARATE EVALUATOR DELTA ONLY) ===');
console.log(JSON.stringify({
  frozenPool196: r151Report196.frozenEvaluator.poolPassTasks,
  structPool196: r151Report196.structuredEvaluator.poolPassTasks,
  changes196: r151Report196.evaluatorDeltaOnly.decisionChangesCount,
  reverseCases196: r151Report196.reverseVerificationCasesCount,
  allReverseBlocked: r151Report196.allReverseCasesBlockedUnderStructured,
}, null, 2));
console.log(`Reports saved to ${reportPath} and ${r151Path196}`);

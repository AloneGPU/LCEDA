// R04 Paired Retest & Full 196-Task Regression Script
// Usage:
//   node --import tsx scripts/pcb-ml/run-r04-paired-retest.mjs --scope holdout28
//   node --import tsx scripts/pcb-ml/run-r04-paired-retest.mjs --scope full196
// Strictly uses the locked R00/R01 task list (196 tasks / 28 holdout) + frozen R02 calibrated geometries + frozen R02 verifier.
// Never mutates `.cache/pcb-ml/`, `.cache/pcb-ml-r01-archive-20261225/`, or `data/learned-patterns.json`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import {
  CANDIDATE_ENGINE_VERSION,
  CANDIDATE_STRATEGIES,
  POLICY_A_LEGACY_STRATEGY,
  VERIFIER_VERSION,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
  evaluatePolicyOnOutcomes,
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const args = process.argv.slice(2);
const scopeIdx = args.indexOf('--scope');
const scope = scopeIdx >= 0 ? args[scopeIdx + 1] : 'holdout28';
if (scope !== 'holdout28' && scope !== 'full196') {
  console.error('Usage: --scope holdout28 | full196');
  process.exit(2);
}

const ROOT = process.cwd();
const ARCH_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_BOARDS_DIR = path.join(ROOT, '.cache/pcb-ml-r02-dataset-preview/boards');
const R04_DIR = path.join(ROOT, '.cache/pcb-ml-r04-retest', scope);
fs.mkdirSync(R04_DIR, { recursive: true });

const formalLibPath = path.join(ROOT, 'data/learned-patterns.json');
const formalLibBefore = crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex');

const allLockedTasks = fs
  .readFileSync(path.join(ARCH_DIR, 'tasks.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));

// Process test_holdout (28 tasks) first so holdout28 report is materialized immediately before remaining 168 tasks
const tasks =
  scope === 'holdout28'
    ? allLockedTasks.filter((t) => t.split === 'test_holdout')
    : [
        ...allLockedTasks.filter((t) => t.split === 'test_holdout'),
        ...allLockedTasks.filter((t) => t.split !== 'test_holdout'),
      ];

// Load sealed R01 baseline candidates & outcomes for paired comparison
const r01Cands = fs
  .readFileSync(path.join(ARCH_DIR, 'runs/m4-multilayer-v2/candidates.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const r01Outs = fs
  .readFileSync(path.join(ARCH_DIR, 'runs/m4-multilayer-v2/outcomes.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const selectPolicyB = (_task, pool) => {
  const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
  if (!valid.length) return null;
  valid.sort((a, b) => scoreCandidateByDeterministicRules(b.cand.preDecisionFeatures) - scoreCandidateByDeterministicRules(a.cand.preDecisionFeatures));
  return valid[0].cand;
};

const selectPolicyBDefault = (_task, pool) => {
  const s1 = pool.find((x) => x.cand.strategyId === 'S1_rules_default');
  return s1 ? s1.cand : null;
};

const selectOracle = (_task, pool) => {
  const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
  if (!valid.length) return null;
  const best = valid.find((x) => x.out.outcomeRank === 1) ?? valid[0];
  return best.cand;
};

// Precompute R01 per-task pass maps (both rules_B_geom Top-1 and pool Oracle)
function perTaskPassMap(taskList, cands, outs) {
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
    const chosenB = selectPolicyB(t, pool);
    const outB = chosenB ? oByC.get(chosenB.candidateId) : null;
    const chosenS1 = selectPolicyBDefault(t, pool);
    const outS1 = chosenS1 ? oByC.get(chosenS1.candidateId) : null;
    const bcUniq = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId);
    const bcPass = bcUniq.filter((x) => x.out.passed);
    const bcZero = bcUniq.filter((x) => x.out.gatePassed && x.out.targetOpenConnections === 0 && x.out.newForeignOpens === 0);
    res.set(t.taskId, {
      poolPassed: bcPass.length > 0,
      poolPassCount: bcPass.length,
      poolZeroOpenCount: bcZero.length,
      bcUniqueCount: bcUniq.length,
      bcGatePassedCount: bcUniq.filter((x) => x.cand.hardGate.passed).length,
      emptyAll7: tCands.filter((c) => c.status === 'empty_output').length,
      minTargetOpens: bcUniq.length ? Math.min(...bcUniq.map((x) => x.out.targetOpenConnections)) : t.targetPadCount,
      rulesBPassed: Boolean(outB?.passed),
      rulesBS1Passed: Boolean(outS1?.passed),
      rulesBStrategy: chosenB?.strategyId ?? null,
      rulesBFailure: outB?.failureReason ?? null,
      rulesBHardErrors: outB?.hardErrorsDelta ?? 0,
      rulesBNewForeignOpens: outB?.newForeignOpens ?? 0,
    });
  }
  return res;
}

const r01Map = perTaskPassMap(tasks, r01Cands, r01Outs);

const boardCtxCache = new Map();
const r04Cands = [];
const r04Outs = [];
const runId = `r04-${scope}`;
const tStart = performance.now();

for (let i = 0; i < tasks.length; i++) {
  const task = tasks[i];
  const tt0 = performance.now();
  let ctx = boardCtxCache.get(task.boardId);
  if (!ctx) {
    const geomPath = path.join(R02_BOARDS_DIR, `${task.boardId}.geometry.json`);
    if (!fs.existsSync(geomPath)) {
      console.error(`Missing calibrated board geometry: ${geomPath}`);
      process.exit(2);
    }
    ctx = prepareBoardEvalContext(JSON.parse(fs.readFileSync(geomPath, 'utf8')));
    boardCtxCache.set(task.boardId, ctx);
  }
  const { candidates, outcomes } = runTaskCandidateExperiment(runId, task, ctx, 42);
  r04Cands.push(...candidates);
  r04Outs.push(...outcomes);
  if (scope === 'holdout28' || i < 28 || (i + 1) % 10 === 0 || i === tasks.length - 1) {
    const bcPass = outcomes.filter((o) => o.poolGroup === 'policy_bc' && o.passed).length;
    const elapsed = ((performance.now() - tStart) / 1000).toFixed(1);
    const rss = (process.memoryUsage().rss / (1024 * 1024)).toFixed(0);
    console.error(
      `[r04-${scope}] ${i + 1}/${tasks.length} ${task.taskId} (${((performance.now() - tt0) / 1000).toFixed(1)}s, bcPass=${bcPass}, total ${elapsed}s, RSS ${rss}MB)`
    );
  }
  // Emit early holdout28 checkpoint right after the first 28 tasks in full196 mode!
  if (scope === 'full196' && i === 27) {
    const h28Tasks = tasks.slice(0, 28);
    const h28Dir = path.join(ROOT, '.cache/pcb-ml-r04-retest/holdout28');
    fs.mkdirSync(h28Dir, { recursive: true });
    fs.writeFileSync(path.join(h28Dir, 'candidates.jsonl'), r04Cands.map((c) => JSON.stringify(c)).join('\n') + '\n');
    fs.writeFileSync(path.join(h28Dir, 'outcomes.jsonl'), r04Outs.map((o) => JSON.stringify(o)).join('\n') + '\n');
    const h28Map = perTaskPassMap(h28Tasks, r04Cands, r04Outs);
    const h28PoolPass = h28Tasks.filter((t) => h28Map.get(t.taskId).poolPassed).length;
    const h28RulesBPass = h28Tasks.filter((t) => h28Map.get(t.taskId).rulesBPassed).length;
    const h28S1Pass = h28Tasks.filter((t) => h28Map.get(t.taskId).rulesBS1Passed).length;
    const h28Summary = {
      checkpointAt: new Date().toISOString(),
      elapsedMs: Number((performance.now() - tStart).toFixed(1)),
      holdoutPoolPass: h28PoolPass,
      holdoutRulesBPass: h28RulesBPass,
      holdoutS1Pass: h28S1Pass,
      perTask: h28Tasks.map((t) => ({ taskId: t.taskId, board: boardCtxCache.get(t.boardId).geometry.project.name, ...h28Map.get(t.taskId) })),
    };
    fs.writeFileSync(path.join(h28Dir, 'r04-holdout28-checkpoint.json'), JSON.stringify(h28Summary, null, 2));
    console.error(`[r04-holdout28-checkpoint] poolPass=${h28PoolPass}/28, rulesBPass=${h28RulesBPass}/28, s1Pass=${h28S1Pass}/28`);
  }
}

const totalWallMs = Number((performance.now() - tStart).toFixed(1));
const peakRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

fs.writeFileSync(path.join(R04_DIR, 'candidates.jsonl'), r04Cands.map((c) => JSON.stringify(c)).join('\n') + '\n');
fs.writeFileSync(path.join(R04_DIR, 'outcomes.jsonl'), r04Outs.map((o) => JSON.stringify(o)).join('\n') + '\n');

const r04Map = perTaskPassMap(tasks, r04Cands, r04Outs);

const evalR01B = evaluatePolicyOnOutcomes('R01_rules_B_geom', scope, tasks, r01Cands, r01Outs, selectPolicyB);
const evalR04B = evaluatePolicyOnOutcomes('R04_rules_B_geom', scope, tasks, r04Cands, r04Outs, selectPolicyB);
const evalR04S1 = evaluatePolicyOnOutcomes('R04_rules_B_default_S1', scope, tasks, r04Cands, r04Outs, selectPolicyBDefault);
const evalR04Oracle = evaluatePolicyOnOutcomes('R04_pool_oracle', scope, tasks, r04Cands, r04Outs, selectOracle);

// Paired regression checks
const rulesBRegressions = [];
const rulesBGains = [];
const poolRegressions = [];
const poolGains = [];
const newHardViolationTasks = [];
const perTaskTable = [];

for (const t of tasks) {
  const prev = r01Map.get(t.taskId);
  const curr = r04Map.get(t.taskId);
  const boardName = boardCtxCache.get(t.boardId).geometry.project.name;
  if (prev.rulesBPassed && !curr.rulesBPassed) {
    // True apples-to-apples check: run OLD router on the EXACT SAME frozen R02 calibrated geometry & frozen verifier!
    const ctx = boardCtxCache.get(t.boardId);
    const savedStrategies = CANDIDATE_STRATEGIES.map((s) => ({ ...s.strategy }));
    for (const s of CANDIDATE_STRATEGIES) {
      s.strategy = { ...s.strategy, respectBoardRules: false, localRoiGrid: false, padEscapeAndLayerFix: false, cleanDfmGeometry: false };
    }
    const oldOnR02 = runTaskCandidateExperiment('r04-paired-old-check', t, ctx, 42);
    for (let k = 0; k < CANDIDATE_STRATEGIES.length; k++) CANDIDATE_STRATEGIES[k].strategy = savedStrategies[k];
    const oldOnR02Map = perTaskPassMap([t], oldOnR02.candidates, oldOnR02.outcomes).get(t.taskId);
    rulesBRegressions.push({
      taskId: t.taskId,
      split: t.split,
      boardName,
      newFailure: curr.rulesBFailure,
      poolStillPassed: curr.poolPassed,
      oldRouterOnSameR02GeomPassed: oldOnR02Map.rulesBPassed,
      oldRouterOnSameR02GeomPoolPassed: oldOnR02Map.poolPassed,
      oldRouterOnSameR02GeomFailure: oldOnR02Map.rulesBFailure,
      trueRouterRegression: oldOnR02Map.rulesBPassed && !curr.rulesBPassed,
    });
  }
  if (!prev.rulesBPassed && curr.rulesBPassed) {
    rulesBGains.push({ taskId: t.taskId, split: t.split, boardName, strategy: curr.rulesBStrategy });
  }
  if (prev.poolPassed && !curr.poolPassed) {
    poolRegressions.push({ taskId: t.taskId, split: t.split, boardName, newFailure: curr.rulesBFailure });
  }
  if (!prev.poolPassed && curr.poolPassed) {
    poolGains.push({ taskId: t.taskId, split: t.split, boardName, passCount: curr.poolPassCount });
  }
  if (curr.rulesBHardErrors > prev.rulesBHardErrors || curr.rulesBNewForeignOpens > 0) {
    newHardViolationTasks.push({
      taskId: t.taskId,
      split: t.split,
      boardName,
      prevHardErrors: prev.rulesBHardErrors,
      currHardErrors: curr.rulesBHardErrors,
      currNewForeignOpens: curr.rulesBNewForeignOpens,
      failure: curr.rulesBFailure,
    });
  }
  perTaskTable.push({
    taskId: t.taskId,
    boardId: t.boardId,
    boardName,
    split: t.split,
    r01PoolPassed: prev.poolPassed,
    r01RulesBPassed: prev.rulesBPassed,
    bcUnique: curr.bcUniqueCount,
    bcGatePassed: curr.bcGatePassedCount,
    emptyAll7: curr.emptyAll7,
    minTargetOpens: curr.minTargetOpens,
    poolZeroOpenCount: curr.poolZeroOpenCount,
    poolPassCount: curr.poolPassCount,
    poolPassed: curr.poolPassed,
    rulesBPassed: curr.rulesBPassed,
    rulesBS1Passed: curr.rulesBS1Passed,
    rulesBStrategy: curr.rulesBStrategy,
    rulesBFailure: curr.rulesBFailure,
  });
}

// Per-board summary
const byBoard = {};
for (const row of perTaskTable) {
  const b = byBoard[row.boardName] ?? {
    boardId: row.boardId,
    split: row.split,
    tasks: 0,
    emptyAll7: 0,
    bcUnique: 0,
    bcGatePassed: 0,
    tasksZeroOpen: 0,
    tasksPoolPassed: 0,
    tasksRulesBPassed: 0,
    tasksRulesBS1Passed: 0,
    r01TasksPoolPassed: 0,
    r01TasksRulesBPassed: 0,
  };
  b.tasks++;
  b.emptyAll7 += row.emptyAll7;
  b.bcUnique += row.bcUnique;
  b.bcGatePassed += row.bcGatePassed;
  if (row.poolZeroOpenCount > 0) b.tasksZeroOpen++;
  if (row.poolPassed) b.tasksPoolPassed++;
  if (row.rulesBPassed) b.tasksRulesBPassed++;
  if (row.rulesBS1Passed) b.tasksRulesBS1Passed++;
  if (row.r01PoolPassed) b.r01TasksPoolPassed++;
  if (row.r01RulesBPassed) b.r01TasksRulesBPassed++;
  byBoard[row.boardName] = b;
}

const formalLibAfter = crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex');

const report = {
  generatedAt: new Date().toISOString(),
  runId,
  scope,
  candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
  verifierVersion: VERIFIER_VERSION,
  modelTop1Status: '未测（按整改计划 R04 达标前暂停重训与模型推理）',
  totalWallMs,
  peakRssMb,
  formalLibraryUnchanged: formalLibBefore === formalLibAfter,
  formalLibrarySha256: formalLibAfter,
  totalTasks: tasks.length,
  totalEmptyAll7: perTaskTable.reduce((s, r) => s + r.emptyAll7, 0),
  poolSolvableTasks: perTaskTable.filter((r) => r.poolPassed).length,
  rulesBTop1PassedTasks: perTaskTable.filter((r) => r.rulesBPassed).length,
  rulesBS1Top1PassedTasks: perTaskTable.filter((r) => r.rulesBS1Passed).length,
  r01PoolSolvableTasks: perTaskTable.filter((r) => r.r01PoolPassed).length,
  r01RulesBTop1PassedTasks: perTaskTable.filter((r) => r.r01RulesBPassed).length,
  evalSummaries: {
    r01RulesB: evalR01B,
    r04RulesB: evalR04B,
    r04RulesBS1: evalR04S1,
    r04PoolOracle: evalR04Oracle,
  },
    pairedDiff: {
    rulesBGainsCount: rulesBGains.length,
    rulesBRegressionsCount: rulesBRegressions.length,
    trueRouterRegressionsCount: rulesBRegressions.filter((x) => x.trueRouterRegression).length,
    poolGainsCount: poolGains.length,
    poolRegressionsCount: poolRegressions.length,
    newHardViolationCount: newHardViolationTasks.length,
    rulesBGains,
    rulesBRegressions,
    poolRegressions,
    newHardViolationTasks,
  },
  byBoard,
  perTaskTable,
};

fs.writeFileSync(path.join(R04_DIR, `r04-${scope}-report.json`), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
      runId: report.runId,
      scope: report.scope,
      candidateEngineVersion: report.candidateEngineVersion,
      verifierVersion: report.verifierVersion,
      totalWallMs: report.totalWallMs,
      peakRssMb: report.peakRssMb,
      formalLibraryUnchanged: report.formalLibraryUnchanged,
      totalTasks: report.totalTasks,
      totalEmptyAll7: report.totalEmptyAll7,
      r01PoolSolvableTasks: report.r01PoolSolvableTasks,
      poolSolvableTasks: report.poolSolvableTasks,
      r01RulesBTop1PassedTasks: report.r01RulesBTop1PassedTasks,
      rulesBTop1PassedTasks: report.rulesBTop1PassedTasks,
      rulesBS1Top1PassedTasks: report.rulesBS1Top1PassedTasks,
      pairedDiffSummary: {
        rulesBGainsCount: report.pairedDiff.rulesBGainsCount,
        rulesBRegressionsCount: report.pairedDiff.rulesBRegressionsCount,
        trueRouterRegressionsCount: report.pairedDiff.trueRouterRegressionsCount,
        poolGainsCount: report.pairedDiff.poolGainsCount,
        poolRegressionsCount: report.pairedDiff.poolRegressionsCount,
        newHardViolationCount: report.pairedDiff.newHardViolationCount,
      },
      byBoard: report.byBoard,
    },
    null,
    2
  )
);

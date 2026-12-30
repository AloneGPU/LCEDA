// R11 Single-Factor Ablation (Tasks 01-05) and Isolated 28-Task Regression Runner.
// Strictly read-only on `.cache/pcb-ml-r01-archive-20261225/`, `.cache/pcb-ml-r04-retest/`, `.cache/pcb-ml/`, and `data/learned-patterns.json`.
// Outputs ONLY into `.cache/pcb-ml-r11-retest/` (or `--out`).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import {
  CANDIDATE_STRATEGIES,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const ROOT = process.cwd();
const R01_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_BOARDS_DIR = path.join(ROOT, '.cache/pcb-ml-r02-dataset-preview/boards');
const R04_DIR = path.join(ROOT, '.cache/pcb-ml-r04-retest/full196');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : def;
};
const mode = getArg('--mode', 'ablation5');
const outDir = path.resolve(ROOT, getArg('--out', '.cache/pcb-ml-r11-retest'));
const runId = getArg('--run', `r11-${mode}`);

const sha256Upper = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();
const readJsonl = (fp) =>
  fs
    .readFileSync(fp, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const formalBefore = sha256Upper(FORMAL_LIB);
fs.mkdirSync(outDir, { recursive: true });

const allTasks = readJsonl(path.join(R01_DIR, 'tasks.jsonl'));
const diag28 = allTasks.filter((t) => t.split === 'test_holdout');
const taskById = new Map(diag28.map((t) => [t.taskId, t]));

const r04Outs = readJsonl(path.join(R04_DIR, 'outcomes.jsonl'));
const r04Cands = readJsonl(path.join(R04_DIR, 'candidates.jsonl'));
const r04OutById = new Map(r04Outs.map((o) => [o.candidateId, o]));

const boardCtxCache = new Map();
const getCtx = (boardId) => {
  if (!boardCtxCache.has(boardId)) {
    const geom = JSON.parse(fs.readFileSync(path.join(R02_BOARDS_DIR, `${boardId}.geometry.json`), 'utf8'));
    boardCtxCache.set(boardId, prepareBoardEvalContext(geom));
  }
  return boardCtxCache.get(boardId);
};

const TASKS_01_05 = [
  'epro_51217a03ce55_local_signal_cluster_1', // 01
  'epro_e85b1019a269_local_signal_cluster_3', // 02
  'epro_5092405b03f4_local_signal_cluster_10', // 03
  'epro_5092405b03f4_local_signal_cluster_7', // 04
  'epro_51217a03ce55_local_signal_cluster_7', // 05
];

const ORIG_4_PASS = new Set([
  'epro_5092405b03f4_crystal_group_2',
  'epro_5092405b03f4_local_signal_cluster_5',
  'epro_51217a03ce55_local_signal_cluster_6',
  'epro_e85b1019a269_local_signal_cluster_2',
]);

function summarizeTaskExperiment(task, candidates, outcomes) {
  const outMap = new Map(outcomes.map((o) => [o.candidateId, o]));
  const bcAll = candidates.filter((c) => c.poolGroup === 'policy_bc');
  const bcUnique = bcAll.filter((c) => !c.duplicateOfCandidateId);
  const bcGate = bcUnique.filter((c) => c.hardGate.passed);
  const bcGateOuts = bcGate.map((c) => ({ cand: c, out: outMap.get(c.candidateId) })).filter((x) => Boolean(x.out));
  const fullPass = bcGateOuts.filter((x) => x.out.passed);
  const zeroOpen = bcGateOuts.filter((x) => x.out.targetOpenConnections === 0 && x.out.newForeignOpens === 0);
  const minOpen = bcGateOuts.length
    ? Math.min(...bcGateOuts.map((x) => x.out.targetOpenConnections))
    : task.targetPadCount;
  const emptyCount = candidates.filter((c) => c.status === 'empty_output' || c.trackCount === 0).length;
  const newHardViol = bcGateOuts.filter((x) => x.out.hardErrorsDelta > 0 || x.out.newForeignOpens > 0).length;

  // rules_B_geom Top-1
  const sortedB = [...bcGateOuts].sort(
    (a, b) =>
      scoreCandidateByDeterministicRules(b.cand.preDecisionFeatures) -
        scoreCandidateByDeterministicRules(a.cand.preDecisionFeatures) ||
      a.cand.candidateId.localeCompare(b.cand.candidateId)
  );
  const topB = sortedB[0] ?? null;

  return {
    taskId: task.taskId,
    boardId: task.boardId,
    uniqueCount: bcUnique.length,
    gatePassCount: bcGate.length,
    emptyCount,
    minOpen,
    zeroOpenCount: zeroOpen.length,
    fullPassCount: fullPass.length,
    fullPassStrategies: fullPass.map((x) => x.cand.strategyId),
    topBStrategy: topB?.cand.strategyId ?? null,
    topBPassed: Boolean(topB?.out.passed),
    topBOpen: topB?.out.targetOpenConnections ?? null,
    topBReason: topB?.out.failureReason ?? 'NO_VALID_CANDIDATE',
    newHardViol,
  };
}

function withStrategyPatch(patch, fn) {
  const saved = CANDIDATE_STRATEGIES.map((s) => ({ ...s.strategy }));
  try {
    for (const s of CANDIDATE_STRATEGIES) {
      Object.assign(s.strategy, patch);
    }
    return fn();
  } finally {
    for (let i = 0; i < CANDIDATE_STRATEGIES.length; i++) {
      CANDIDATE_STRATEGIES[i].strategy = saved[i];
    }
  }
}

if (mode === 'ablation5') {
  const configs = [
    { name: 'F0_r04_base', patch: { r11LayerKeepout: false, r11GuidedRipup: false, r11FineTraceGrid: false, r11RotatedEscape: false } },
    { name: 'F1_+LayerKeepout', patch: { r11LayerKeepout: true, r11GuidedRipup: false, r11FineTraceGrid: false, r11RotatedEscape: false } },
    { name: 'F2_+GuidedRipup', patch: { r11LayerKeepout: true, r11GuidedRipup: true, r11FineTraceGrid: false, r11RotatedEscape: false } },
    { name: 'F3_+FineTraceGrid', patch: { r11LayerKeepout: true, r11GuidedRipup: true, r11FineTraceGrid: true, r11RotatedEscape: false } },
    { name: 'F4_+RotatedEscape', patch: { r11LayerKeepout: true, r11GuidedRipup: true, r11FineTraceGrid: true, r11RotatedEscape: true } },
  ];

  const report = { ranAt: new Date().toISOString(), configs: [] };
  for (const cfg of configs) {
    const t0 = performance.now();
    const rows = withStrategyPatch(cfg.patch, () =>
      TASKS_01_05.map((tid) => {
        const task = taskById.get(tid);
        const { candidates, outcomes } = runTaskCandidateExperiment(`${runId}_${cfg.name}`, task, getCtx(task.boardId), 42);
        return summarizeTaskExperiment(task, candidates, outcomes);
      })
    );
    const wallMs = Number((performance.now() - t0).toFixed(1));
    const entry = {
      name: cfg.name,
      wallMs,
      zeroOpenTasks: rows.filter((r) => r.zeroOpenCount > 0).length,
      fullPassTasks: rows.filter((r) => r.fullPassCount > 0).length,
      topBPassTasks: rows.filter((r) => r.topBPassed).length,
      sumMinOpen: rows.reduce((s, r) => s + r.minOpen, 0),
      totalNewHardViol: rows.reduce((s, r) => s + r.newHardViol, 0),
      rows,
    };
    report.configs.push(entry);
    console.log(
      `\n[${cfg.name}] wall=${wallMs}ms | zeroOpen=${entry.zeroOpenTasks}/5 | fullPass=${entry.fullPassTasks}/5 | topB=${entry.topBPassTasks}/5 | sumMinOpen=${entry.sumMinOpen} | hardViol=${entry.totalNewHardViol}`
    );
    for (const r of rows) {
      console.log(
        `  ${r.taskId}: minOpen=${r.minOpen}, zeroOpen=${r.zeroOpenCount}, fullPass=${r.fullPassCount} [${r.fullPassStrategies.join(',')}], topB=${r.topBPassed ? 'PASS' : 'FAIL'}(${r.topBStrategy}: ${r.topBReason})`
      );
    }
  }
  const outPath = path.join(outDir, 'r11-ablation-01-05.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  assert.equal(sha256Upper(FORMAL_LIB), formalBefore, 'Formal library modified!');
  console.log(`\nSaved ablation report to ${outPath}`);
} else if (mode === 'full28') {
  const t0 = performance.now();
  const allCands = [];
  const allOuts = [];
  const taskSummaries = [];
  let regressionsOnOrig4 = [];

  for (let i = 0; i < diag28.length; i++) {
    const task = diag28[i];
    const tt0 = performance.now();
    const { candidates, outcomes } = runTaskCandidateExperiment(runId, task, getCtx(task.boardId), 42);
    allCands.push(...candidates);
    allOuts.push(...outcomes);
    const sum = summarizeTaskExperiment(task, candidates, outcomes);
    taskSummaries.push(sum);
    if (ORIG_4_PASS.has(task.taskId) && sum.fullPassCount === 0) {
      regressionsOnOrig4.push(sum);
    }
    console.log(
      `[${String(i + 1).padStart(2, '0')}/${diag28.length}] ${task.taskId} (${((performance.now() - tt0) / 1000).toFixed(1)}s) | minOpen=${sum.minOpen} zeroOpen=${sum.zeroOpenCount} fullPass=${sum.fullPassCount} topB=${sum.topBPassed ? 'PASS' : 'FAIL'}`
    );
  }

  fs.writeFileSync(path.join(outDir, 'candidates.jsonl'), allCands.map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'outcomes.jsonl'), allOuts.map((x) => JSON.stringify(x)).join('\n') + '\n');

  const poolPassTasks = taskSummaries.filter((t) => t.fullPassCount > 0);
  const zeroOpenTasks = taskSummaries.filter((t) => t.zeroOpenCount > 0);
  const topBPassTasks = taskSummaries.filter((t) => t.topBPassed);
  const byBoard = {};
  for (const t of taskSummaries) {
    const b = (byBoard[t.boardId] ??= { tasks: 0, zeroOpen: 0, poolPass: 0, topBPass: 0, sumMinOpen: 0, emptyCount: 0 });
    b.tasks++;
    if (t.zeroOpenCount > 0) b.zeroOpen++;
    if (t.fullPassCount > 0) b.poolPass++;
    if (t.topBPassed) b.topBPass++;
    b.sumMinOpen += t.minOpen;
    b.emptyCount += t.emptyCount;
  }

  const summary = {
    verifiedAt: new Date().toISOString(),
    runId,
    wallMs: Number((performance.now() - t0).toFixed(1)),
    peakRssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
    totalTasks: diag28.length,
    zeroOpenTasks: zeroOpenTasks.length,
    poolPassTasks: poolPassTasks.length,
    poolPassRatePct: Number(((poolPassTasks.length / diag28.length) * 100).toFixed(2)),
    topBPassTasks: topBPassTasks.length,
    topBPassRatePct: Number(((topBPassTasks.length / diag28.length) * 100).toFixed(2)),
    sumMinOpenAll28: taskSummaries.reduce((s, t) => s + t.minOpen, 0),
    totalEmptyOutputs: taskSummaries.reduce((s, t) => s + t.emptyCount, 0),
    totalNewHardViol: taskSummaries.reduce((s, t) => s + t.newHardViol, 0),
    regressionsOnOrig4Count: regressionsOnOrig4.length,
    regressionsOnOrig4,
    byBoard,
    formalLibraryUnchanged: sha256Upper(FORMAL_LIB) === formalBefore,
    taskSummaries,
  };
  const outPath = path.join(outDir, `${runId}-report.json`);
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
  assert.equal(summary.formalLibraryUnchanged, true, 'Formal library modified!');
  console.log(JSON.stringify({ ...summary, taskSummaries: undefined, reportPath: outPath }, null, 2));
  for (const t of taskSummaries) {
    console.log(
      `  ${t.taskId}: minOpen=${t.minOpen} zeroOpen=${t.zeroOpenCount} fullPass=${t.fullPassCount} topB=${t.topBPassed ? 'PASS' : 'FAIL'}(${t.topBStrategy}:${t.topBReason}) empty=${t.emptyCount} hardV=${t.newHardViol}`
    );
  }
}

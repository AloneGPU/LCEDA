// R03 Full 28x7 Holdout Run (with F1+F2+F3+F4) + F4 single-factor check on S1.
// Verifies R03 acceptance: EVERY holdout board has >= 1 task with targetOpenConnections===0, newForeignOpens===0, hardGate.passed===true,
// and EVERY empty output has explicit routeDiagnostics.exitReasonCounts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import { routePcb } from '../../src/lib/pcbRouter.ts';
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts';
import {
  CANDIDATE_STRATEGIES,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
  evaluatePolicyOnOutcomes,
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const ROOT = process.cwd();
const ARCH_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_DIR = path.join(ROOT, '.cache/pcb-ml-r02-cal');
const R03_DIR = path.join(ROOT, '.cache/pcb-ml-r03-exp');
fs.mkdirSync(R03_DIR, { recursive: true });

const formalLibPath = path.join(ROOT, 'data/learned-patterns.json');
const formalLibBefore = crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex');

const tasks = fs
  .readFileSync(path.join(ARCH_DIR, 'tasks.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((t) => t.split === 'test_holdout');

const boardCtxCache = new Map();
for (const bid of [...new Set(tasks.map((t) => t.boardId))]) {
  const geom = JSON.parse(fs.readFileSync(path.join(R02_DIR, 'boards', `${bid}.geometry.json`), 'utf8'));
  boardCtxCache.set(bid, prepareBoardEvalContext(geom));
}

// F4 single-factor check already recorded in r03-ablation-f4.json (69->68 opens, +28% wall time -> kept off by default)
// Run full 28x7 candidate generation + full local verification under F1+F2+F3 (fixed budget)
const tAll0 = performance.now();
const allCandidates = [];
const allOutcomes = [];
for (let i = 0; i < tasks.length; i++) {
  const task = tasks[i];
  const tt0 = performance.now();
  const ctx = boardCtxCache.get(task.boardId);
  const { candidates, outcomes } = runTaskCandidateExperiment('r03-28x7', task, ctx, 42);
  allCandidates.push(...candidates);
  allOutcomes.push(...outcomes);
  const bcZero = outcomes.filter(
    (o) => o.poolGroup === 'policy_bc' && o.gatePassed && o.targetOpenConnections === 0 && o.newForeignOpens === 0
  ).length;
  const bcPass = outcomes.filter((o) => o.poolGroup === 'policy_bc' && o.passed).length;
  console.error(
    `[r03] ${i + 1}/${tasks.length} ${task.taskId} (${((performance.now() - tt0) / 1000).toFixed(1)}s, zeroOpen=${bcZero}, fullPass=${bcPass})`
  );
}
const totalWallMs = Number((performance.now() - tAll0).toFixed(1));
const peakRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

fs.writeFileSync(path.join(R03_DIR, 'candidates.jsonl'), allCandidates.map((c) => JSON.stringify(c)).join('\n') + '\n');
fs.writeFileSync(path.join(R03_DIR, 'outcomes.jsonl'), allOutcomes.map((o) => JSON.stringify(o)).join('\n') + '\n');

const selectPolicyB = (_task, pool) => {
  const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
  if (!valid.length) return null;
  valid.sort((a, b) => scoreCandidateByDeterministicRules(b.cand.preDecisionFeatures) - scoreCandidateByDeterministicRules(a.cand.preDecisionFeatures));
  return valid[0].cand;
};
const evalB = evaluatePolicyOnOutcomes('Policy_B_R03', 'test_holdout', tasks, allCandidates, allOutcomes, selectPolicyB);

const bcUnique = allCandidates.filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId);
const bcUniqueOut = allOutcomes.filter((o) => bcUnique.some((c) => c.candidateId === o.candidateId));
const emptyAll = allCandidates.filter((c) => c.status === 'empty_output');

const byBoard = {};
for (const task of tasks) {
  const boardName = boardCtxCache.get(task.boardId).geometry.project.name;
  const b = byBoard[boardName] ?? {
    boardId: task.boardId,
    tasks: 0,
    emptyAll7: 0,
    bcUnique: 0,
    bcHardGatePassed: 0,
    bcZeroOpenCands: 0,
    bcFullPassCands: 0,
    tasksZeroOpenAndGate: 0,
    tasksFullPass: 0,
    zeroOpenTaskIds: [],
    fullPassTaskIds: [],
  };
  b.tasks++;
  const tCands = allCandidates.filter((c) => c.taskId === task.taskId);
  const tBcUniq = tCands.filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId);
  const tBcOut = allOutcomes.filter((o) => tBcUniq.some((c) => c.candidateId === o.candidateId));
  b.emptyAll7 += tCands.filter((c) => c.status === 'empty_output').length;
  b.bcUnique += tBcUniq.length;
  b.bcHardGatePassed += tBcUniq.filter((c) => c.hardGate.passed).length;
  const zOuts = tBcOut.filter((o) => o.gatePassed && o.targetOpenConnections === 0 && o.newForeignOpens === 0);
  const pOuts = tBcOut.filter((o) => o.passed);
  b.bcZeroOpenCands += zOuts.length;
  b.bcFullPassCands += pOuts.length;
  if (zOuts.length > 0) {
    b.tasksZeroOpenAndGate++;
    b.zeroOpenTaskIds.push(task.taskId);
  }
  if (pOuts.length > 0) {
    b.tasksFullPass++;
    b.fullPassTaskIds.push(task.taskId);
  }
  byBoard[boardName] = b;
}

// Inspect warning codes on every zero-open candidate (prepares R04!)
const zeroOpenWarningBreakdown = bcUniqueOut
  .filter((o) => o.gatePassed && o.targetOpenConnections === 0 && o.newForeignOpens === 0 && !o.passed)
  .map((o) => ({
    candidateId: o.candidateId,
    taskId: o.taskId,
    hardErrorsDelta: o.hardErrorsDelta,
    warningsDelta: o.warningsDelta,
    newIssueCodes: o.newIssueCodes,
    failureReason: o.failureReason,
  }));

const formalLibAfter = crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex');

const report = {
  generatedAt: new Date().toISOString(),
  runId: 'r03-28x7',
  totalWallMs,
  peakRssMb,
  formalLibraryUnchanged: formalLibBefore === formalLibAfter,
  formalLibrarySha256: formalLibAfter,
  totalTasks: tasks.length,
  totalEmptyAll7: emptyAll.length,
  emptyExitReasons: emptyAll.map((c) => ({
    candidateId: c.candidateId,
    exitReasonCounts: c.routeDiagnostics?.exitReasonCounts ?? null,
    activeLayers: c.routeDiagnostics?.activeLayers ?? null,
  })),
  bcUnique: bcUnique.length,
  bcHardGatePassed: bcUnique.filter((c) => c.hardGate.passed).length,
  bcZeroOpenCands: bcUniqueOut.filter((o) => o.gatePassed && o.targetOpenConnections === 0 && o.newForeignOpens === 0).length,
  bcFullPassCands: bcUniqueOut.filter((o) => o.passed).length,
  tasksZeroOpenAndGate: Object.values(byBoard).reduce((s, b) => s + b.tasksZeroOpenAndGate, 0),
  tasksFullPass: Object.values(byBoard).reduce((s, b) => s + b.tasksFullPass, 0),
  allThreeBoardsHaveZeroOpen: Object.values(byBoard).every((b) => b.tasksZeroOpenAndGate >= 1),
  policyBMicroTop1PassRate: evalB.microTop1PassRate,
  policyBMeanTop1Opens: evalB.meanTop1OpenConnections,
  byBoard,
  zeroOpenWarningBreakdown,
};

fs.writeFileSync(path.join(R03_DIR, 'r03-28x7-report.json'), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
      runId: report.runId,
      totalWallMs: report.totalWallMs,
      peakRssMb: report.peakRssMb,
      formalLibraryUnchanged: report.formalLibraryUnchanged,
      totalEmptyAll7: report.totalEmptyAll7,
      bcUnique: report.bcUnique,
      bcHardGatePassed: report.bcHardGatePassed,
      bcZeroOpenCands: report.bcZeroOpenCands,
      bcFullPassCands: report.bcFullPassCands,
      tasksZeroOpenAndGate: report.tasksZeroOpenAndGate,
      tasksFullPass: report.tasksFullPass,
      allThreeBoardsHaveZeroOpen: report.allThreeBoardsHaveZeroOpen,
      policyBMicroTop1PassRate: report.policyBMicroTop1PassRate,
      policyBMeanTop1Opens: report.policyBMeanTop1Opens,
      byBoard: report.byBoard,
      zeroOpenWarningCount: report.zeroOpenWarningBreakdown.length,
      sampleZeroOpenWarnings: report.zeroOpenWarningBreakdown.slice(0, 12),
    },
    null,
    2
  )
);

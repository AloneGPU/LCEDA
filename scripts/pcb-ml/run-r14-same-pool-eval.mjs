// R14 Batch 3: Same-Pool Ranking Comparison & Regenerated 28-Task Regression
// Evaluates:
//   Part A: Exact same archived R12 candidate pool (`.cache/pcb-ml-r12-retest/`) — old vs new rule ranking
//   Part B: Exact same regenerated R14 28-task candidate pool (`.cache/pcb-ml-r14-retest/`) — old vs new rule ranking,
//           01 (`epro_51217a03ce55_local_signal_cluster_1`) detailed breakdown, R11∪R12 Union-8 protection,
//           and R12 pool-passing task protection.
// Strictly zero label leakage, zero task-ID hardcoding, read-only on archives and formal library.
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
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const ROOT = process.cwd();
const R01_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_BOARDS_DIR = path.join(ROOT, '.cache/pcb-ml-r02-dataset-preview/boards');
const R12_DIR = path.join(ROOT, '.cache/pcb-ml-r12-retest');
const R04_DIR = path.join(ROOT, '.cache/pcb-ml-r04-retest/full196');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const ANALYZER_PATH = path.join(ROOT, 'src/lib/edaAnalyzer.ts');

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : def;
};
const outDir = path.resolve(ROOT, getArg('--out', '.cache/pcb-ml-r14-retest'));
const runId = getArg('--run', 'r14-full28');
const skipRegen = args.includes('--same-pool-only');
fs.mkdirSync(outDir, { recursive: true });

const sha256Upper = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();
const readJsonl = (fp) =>
  fs
    .readFileSync(fp, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const formalBefore = sha256Upper(FORMAL_LIB);
const analyzerBefore = sha256Upper(ANALYZER_PATH);

const allTasks = readJsonl(path.join(R01_DIR, 'tasks.jsonl'));
const diag28 = allTasks.filter((t) => t.split === 'test_holdout');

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

function evalPool(tasks, cands, outs, scoreFn) {
  const cByT = new Map();
  for (const c of cands) {
    const arr = cByT.get(c.taskId) ?? [];
    arr.push(c);
    cByT.set(c.taskId, arr);
  }
  const oByC = new Map(outs.map((o) => [o.candidateId, o]));
  const rows = [];
  for (const t of tasks) {
    const valid = (cByT.get(t.taskId) ?? [])
      .filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId && c.hardGate.passed)
      .map((cand) => ({ cand, out: oByC.get(cand.candidateId) }))
      .filter((x) => Boolean(x.out));
    const poolPassed = valid.some((x) => x.out.passed);
    const zeroOpen = valid.some((x) => x.out.targetOpenConnections === 0 && x.out.newForeignOpens === 0);
    const minOpen = valid.length ? Math.min(...valid.map((x) => x.out.targetOpenConnections)) : t.targetPadCount;
    const hardViol = valid.filter((x) => x.out.hardErrorsDelta > 0 || x.out.newForeignOpens > 0).length;
    const sorted = [...valid].sort(
      (a, b) =>
        scoreFn(b.cand.preDecisionFeatures) - scoreFn(a.cand.preDecisionFeatures) ||
        a.cand.candidateId.localeCompare(b.cand.candidateId)
    );
    const top = sorted[0] ?? null;
    rows.push({
      taskId: t.taskId,
      boardId: t.boardId,
      poolPassed,
      fullPassCount: valid.filter((x) => x.out.passed).length,
      zeroOpen,
      minOpen,
      hardViol,
      topStrategy: top?.cand.strategyId ?? null,
      topPassed: Boolean(top?.out.passed),
      topScore: top ? Number(scoreFn(top.cand.preDecisionFeatures).toFixed(4)) : null,
      topFailure: top?.out.failureReason ?? 'NO_VALID_CANDIDATE',
    });
  }
  return {
    total: rows.length,
    poolPass: rows.filter((r) => r.poolPassed).length,
    top1Pass: rows.filter((r) => r.topPassed).length,
    zeroOpen: rows.filter((r) => r.zeroOpen).length,
    sumMinOpen: rows.reduce((s, r) => s + r.minOpen, 0),
    hardViol: rows.reduce((s, r) => s + r.hardViol, 0),
    union8Protected: UNION_8.filter((tid) => rows.find((r) => r.taskId === tid)?.topPassed).length,
    union8Details: UNION_8.map((tid) => {
      const r = rows.find((x) => x.taskId === tid);
      return { taskId: tid, poolPassed: r?.poolPassed, topPassed: r?.topPassed, topStrategy: r?.topStrategy, topFailure: r?.topFailure };
    }),
    rows,
  };
}

// Part A1: Exact archived R12 28-task pool (read-only)
const r12Cands = readJsonl(path.join(R12_DIR, 'candidates.jsonl'));
const r12Outs = readJsonl(path.join(R12_DIR, 'outcomes.jsonl'));
const r12Old = evalPool(diag28, r12Cands, r12Outs, scoreOldR04);
const r12NewOnOldFeatures = evalPool(diag28, r12Cands, r12Outs, scoreCandidateByDeterministicRules);

// Part A2: Exact archived R04 196-task pool (read-only, sanity check on old features)
const r04Cands = readJsonl(path.join(R04_DIR, 'candidates.jsonl'));
const r04Outs = readJsonl(path.join(R04_DIR, 'outcomes.jsonl'));
const r04Old = evalPool(allTasks, r04Cands, r04Outs, scoreOldR04);
const r04NewOnOldFeatures = evalPool(allTasks, r04Cands, r04Outs, scoreCandidateByDeterministicRules);

console.log('=== PART A: Archived Pool Sanity Check ===');
console.log(`R12(28) archived features | old=${r12Old.top1Pass}/28 (union8=${r12Old.union8Protected}/8) | new=${r12NewOnOldFeatures.top1Pass}/28 (union8=${r12NewOnOldFeatures.union8Protected}/8)`);
console.log(`R04(196) archived features | old=${r04Old.top1Pass}/196 | new=${r04NewOnOldFeatures.top1Pass}/196`);

let partB = null;
if (!skipRegen) {
  const boardCtxCache = new Map();
  const getCtx = (boardId) => {
    if (!boardCtxCache.has(boardId)) {
      const geom = JSON.parse(fs.readFileSync(path.join(R02_BOARDS_DIR, `${boardId}.geometry.json`), 'utf8'));
      boardCtxCache.set(boardId, prepareBoardEvalContext(geom));
    }
    return boardCtxCache.get(boardId);
  };

  const t0 = performance.now();
  const regenCands = [];
  const regenOuts = [];
  for (let i = 0; i < diag28.length; i++) {
    const task = diag28[i];
    const tt0 = performance.now();
    const { candidates, outcomes } = runTaskCandidateExperiment(runId, task, getCtx(task.boardId), 42);
    regenCands.push(...candidates);
    regenOuts.push(...outcomes);
    const bcPass = outcomes.filter((o) => o.poolGroup === 'policy_bc' && o.passed).length;
    const valid = candidates
      .filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId && c.hardGate.passed)
      .map((cand) => ({ cand, out: outcomes.find((o) => o.candidateId === cand.candidateId) }))
      .filter((x) => Boolean(x.out));
    const topNew = [...valid].sort(
      (a, b) =>
        scoreCandidateByDeterministicRules(b.cand.preDecisionFeatures) -
          scoreCandidateByDeterministicRules(a.cand.preDecisionFeatures) ||
        a.cand.candidateId.localeCompare(b.cand.candidateId)
    )[0];
    console.log(
      `[${String(i + 1).padStart(2, '0')}/28] ${task.taskId} (${((performance.now() - tt0) / 1000).toFixed(1)}s) | fullPass=${bcPass} topNew=${topNew?.out.passed ? 'PASS' : 'FAIL'}(${topNew?.cand.strategyId ?? 'NONE'})`
    );
  }
  const wallMs = Number((performance.now() - t0).toFixed(1));
  fs.writeFileSync(path.join(outDir, 'candidates.jsonl'), regenCands.map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'outcomes.jsonl'), regenOuts.map((x) => JSON.stringify(x)).join('\n') + '\n');

  const regenOld = evalPool(diag28, regenCands, regenOuts, scoreOldR04);
  const regenNew = evalPool(diag28, regenCands, regenOuts, scoreCandidateByDeterministicRules);

  const task01Cands = regenCands
    .filter((c) => c.taskId === 'epro_51217a03ce55_local_signal_cluster_1' && c.poolGroup === 'policy_bc')
    .map((c) => {
      const o = regenOuts.find((x) => x.candidateId === c.candidateId);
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

  const r12PoolPassing = r12Old.rows.filter((r) => r.poolPassed).map((r) => r.taskId);
  const r12PoolRegressions = r12PoolPassing.filter((tid) => !regenNew.rows.find((r) => r.taskId === tid)?.poolPassed);

  partB = {
    wallMs,
    regenOldSummary: {
      poolPass: regenOld.poolPass,
      top1Pass: regenOld.top1Pass,
      union8Protected: regenOld.union8Protected,
      zeroOpen: regenOld.zeroOpen,
      sumMinOpen: regenOld.sumMinOpen,
      hardViol: regenOld.hardViol,
    },
    regenNewSummary: {
      poolPass: regenNew.poolPass,
      top1Pass: regenNew.top1Pass,
      union8Protected: regenNew.union8Protected,
      zeroOpen: regenNew.zeroOpen,
      sumMinOpen: regenNew.sumMinOpen,
      hardViol: regenNew.hardViol,
    },
    r12PoolPassingCount: r12PoolPassing.length,
    r12PoolRegressions,
    union8Details: regenNew.union8Details,
    task01Breakdown: task01Cands,
    byBoard: ['epro_5092405b03f4', 'epro_51217a03ce55', 'epro_e85b1019a269'].map((bid) => {
      const br = regenNew.rows.filter((r) => r.boardId === bid);
      return {
        boardId: bid,
        total: br.length,
        poolPass: br.filter((r) => r.poolPassed).length,
        top1Pass: br.filter((r) => r.topPassed).length,
        zeroOpen: br.filter((r) => r.zeroOpen).length,
      };
    }),
    rows: regenNew.rows,
  };

  console.log('\n=== PART B: R14 Regenerated 28-Task Same-Pool Comparison ===');
  console.log(JSON.stringify({ regenOldSummary: partB.regenOldSummary, regenNewSummary: partB.regenNewSummary, r12PoolRegressions, byBoard: partB.byBoard }, null, 2));
}

assert.equal(sha256Upper(FORMAL_LIB), formalBefore, 'Formal library modified!');
assert.equal(sha256Upper(ANALYZER_PATH), analyzerBefore, 'edaAnalyzer.ts modified!');

const reportPath = path.join(outDir, 'r14-same-pool-report.json');
fs.writeFileSync(
  reportPath,
  JSON.stringify(
    {
      runId,
      ranAt: new Date().toISOString(),
      candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
      verifierVersion: VERIFIER_VERSION,
      formalLibrarySha256: formalBefore,
      edaAnalyzerSha256: analyzerBefore,
      partA_r12Archived: {
        oldTop1: r12Old.top1Pass,
        oldUnion8: r12Old.union8Protected,
        newTop1OnOldFeatures: r12NewOnOldFeatures.top1Pass,
        newUnion8OnOldFeatures: r12NewOnOldFeatures.union8Protected,
      },
      partA_r04Archived: {
        oldTop1: r04Old.top1Pass,
        newTop1OnOldFeatures: r04NewOnOldFeatures.top1Pass,
      },
      partB_regenerated28: partB,
    },
    null,
    2
  ) + '\n'
);
console.log(`Saved R14 report to ${reportPath}`);

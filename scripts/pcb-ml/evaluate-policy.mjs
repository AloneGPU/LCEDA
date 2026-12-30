import { checkRunDataset } from './task-file-hash.mjs'
import { isExcludedPcbSource } from '../../src/lib/pcbSourcePolicy.ts'
// M4 Baseline Policy Evaluator (Policy A legacy, Policy B rules, Policy B-geom, Oracle upper bound).
// Usage: npm run pcb:evaluate -- --run m4-baseline --policy rules [--dataset .cache/pcb-ml]
import fs from 'node:fs';
import path from 'node:path';
import { getActivePriorsProvenance, setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import {
  evaluatePolicyOnOutcomes,
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const runId = getArg('--run');
const policyArg = getArg('--policy') || 'all';
const datasetDir = path.resolve(process.cwd(), getArg('--dataset') || '.cache/pcb-ml');
if (!runId) {
  console.error('错误：必须指定 --run <运行编号>');
  process.exit(2);
}

const runDir = path.join(datasetDir, 'runs', runId);
const tasksPath = path.join(datasetDir, 'tasks.jsonl');
const candsPath = path.join(runDir, 'candidates.jsonl');
const outsPath = path.join(runDir, 'outcomes.jsonl');
for (const p of [tasksPath, candsPath, outsPath]) {
  if (!fs.existsSync(p)) {
    console.error(`错误：找不到输入文件 ${p}`);
    process.exit(2);
  }
}

checkRunDataset(datasetDir, runDir);
const tasks = fs.readFileSync(tasksPath, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(row => !isExcludedPcbSource(row));
const candidates = fs.readFileSync(candsPath, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(row => !isExcludedPcbSource(row));
const outcomes = fs.readFileSync(outsPath, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(row => !isExcludedPcbSource(row));

const selectors = {
  legacy_A: (_task, pool) => {
    const a = pool.find((x) => x.cand.poolGroup === 'policy_a_legacy');
    return a && a.cand.hardGate.passed ? a.cand : null;
  },
  rules_B_default: (_task, pool) => {
    const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
    if (!valid.length) return null;
    const def = valid.find((x) => x.cand.strategyId === 'S1_rules_default');
    return (def ?? valid[0]).cand;
  },
  rules_B_geom: (_task, pool) => {
    const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
    if (!valid.length) return null;
    valid.sort(
      (a, b) =>
        scoreCandidateByDeterministicRules(b.cand.preDecisionFeatures) -
          scoreCandidateByDeterministicRules(a.cand.preDecisionFeatures) ||
        a.cand.candidateId.localeCompare(b.cand.candidateId)
    );
    return valid[0].cand;
  },
  oracle_upper_bound: (_task, pool) => {
    const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
    if (!valid.length) return null;
    valid.sort((a, b) => (a.out.outcomeRank ?? 999) - (b.out.outcomeRank ?? 999));
    return valid[0].cand;
  },
};

const policyKeys =
  policyArg === 'rules'
    ? ['rules_B_default', 'rules_B_geom']
    : policyArg === 'legacy'
      ? ['legacy_A']
      : ['legacy_A', 'rules_B_default', 'rules_B_geom', 'oracle_upper_bound'];

const splits = ['all', 'dev_regression', 'train', 'val', 'test_holdout'];
const results = {};
for (const pk of policyKeys) {
  results[pk] = {};
  for (const sp of splits) {
    const subset = sp === 'all' ? tasks : tasks.filter((t) => t.split === sp);
    if (!subset.length) continue;
    results[pk][sp] = evaluatePolicyOnOutcomes(pk, sp, subset, candidates, outcomes, selectors[pk]);
  }
}

// Compute explicit failure cases where B fails or has multi-candidate headroom vs Oracle
const outMap = new Map(outcomes.map((o) => [o.candidateId, o]));
const failureCases = [];
for (const task of tasks) {
  const bcPool = candidates
    .filter((c) => c.taskId === task.taskId && c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId && c.hardGate.passed)
    .map((c) => ({ cand: c, out: outMap.get(c.candidateId) }))
    .filter((x) => Boolean(x.out));
  const bDef = bcPool.find((x) => x.cand.strategyId === 'S1_rules_default') ?? bcPool[0];
  const best = [...bcPool].sort((a, b) => (a.out.outcomeRank ?? 999) - (b.out.outcomeRank ?? 999))[0];
  if (!bDef || !bDef.out.passed) {
    failureCases.push({
      taskId: task.taskId,
      boardId: task.boardId,
      split: task.split,
      taskKind: task.taskKind,
      validCandidates: bcPool.length,
      bPassed: Boolean(bDef?.out.passed),
      bReason: bDef?.out.failureReason ?? '无通过硬门控候选',
      oraclePassed: Boolean(best?.out.passed),
      oracleBestStrategy: best?.cand.strategyId ?? null,
    });
  }
}

const report = {
  runId,
  evaluatedAt: new Date().toISOString(),
  priorsProvenance: getActivePriorsProvenance(),
  policies: results,
  failureCasesCount: failureCases.length,
  oracleRecoverableFailures: failureCases.filter((f) => f.oraclePassed).length,
  sampleFailureCases: failureCases.slice(0, 20),
};

const outPath = path.join(runDir, `baseline-eval-${policyArg}.json`);
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

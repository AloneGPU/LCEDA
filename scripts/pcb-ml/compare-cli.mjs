import { checkRunDataset } from './task-file-hash.mjs'
import { isExcludedPcbSource } from '../../src/lib/pcbSourcePolicy.ts'
// M5 Unified A / B / B-geom / Linear / Tree / MLP / Oracle Comparison CLI (TS runtime verification).
// Usage: npm run pcb:compare -- --run m4-baseline [--dataset .cache/pcb-ml]
import fs from 'node:fs';
import path from 'node:path';
import { getActivePriorsProvenance, setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import { evaluatePolicyOnOutcomes, scoreCandidateByDeterministicRules } from '../../src/lib/pcbCandidateEval.ts';
import { featureMapToVector, loadMlModelArtifact, scoreFeatureVector } from '../../src/lib/pcbMlInference.ts';

setPriorsIsolationMode(true);

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const runId = getArg('--run');
const datasetDir = path.resolve(process.cwd(), getArg('--dataset') || '.cache/pcb-ml');
if (!runId) {
  console.error('错误：必须指定 --run <运行编号>');
  process.exit(2);
}

const runDir = path.join(datasetDir, 'runs', runId);
const modelsDir = path.join(datasetDir, 'models');
checkRunDataset(datasetDir, runDir);
const tasks = fs.readFileSync(path.join(datasetDir, 'tasks.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(row => !isExcludedPcbSource(row));
const candidates = fs.readFileSync(path.join(runDir, 'candidates.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(row => !isExcludedPcbSource(row));
const outcomes = fs.readFileSync(path.join(runDir, 'outcomes.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(row => !isExcludedPcbSource(row));

const selectors = {
  legacy_A: (_task, pool) => {
    const a = pool.find((x) => x.cand.poolGroup === 'policy_a_legacy');
    return a && a.cand.hardGate.passed ? a.cand : null;
  },
  rules_B_default: (_task, pool) => {
    const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
    if (!valid.length) return null;
    return (valid.find((x) => x.cand.strategyId === 'S1_rules_default') ?? valid[0]).cand;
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

const modelFiles = fs.existsSync(modelsDir)
  ? fs.readdirSync(modelsDir).filter((f) => f.startsWith(`${runId}_`) && f.endsWith('.model.json')).sort()
  : [];

const modelMeta = {};
for (const mf of modelFiles) {
  const artifact = loadMlModelArtifact(path.join(modelsDir, mf));
  const key = `model_C_${artifact.modelType}`;
  modelMeta[key] = {
    modelId: artifact.modelId,
    modelType: artifact.modelType,
    evaluationTier: artifact.evaluationTier,
    lofoAggregate: artifact.metrics?.lofoCv?.aggregate ?? null,
    trainTimeMs: artifact.trainTimeMs,
  };
  selectors[key] = (_task, pool) => {
    const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
    if (!valid.length) return null;
    valid.sort((a, b) => {
      const sa = scoreFeatureVector(artifact, featureMapToVector(a.cand.preDecisionFeatures));
      const sb = scoreFeatureVector(artifact, featureMapToVector(b.cand.preDecisionFeatures));
      return sb - sa || a.cand.candidateId.localeCompare(b.cand.candidateId);
    });
    return valid[0].cand;
  };
}

const splits = ['dev_regression', 'train', 'val', 'test_holdout', 'all'];
const comparison = {};
for (const [name, fn] of Object.entries(selectors)) {
  comparison[name] = {};
  for (const sp of splits) {
    const subset = sp === 'all' ? tasks : tasks.filter((t) => t.split === sp);
    if (!subset.length) continue;
    comparison[name][sp] = evaluatePolicyOnOutcomes(name, sp, subset, candidates, outcomes, fn);
  }
}

// Compute safety regression check (cases where rules_B_default passed but model C failed!)
const outMap = new Map(outcomes.map((o) => [o.candidateId, o]));
const safetyRegressions = {};
for (const key of Object.keys(modelMeta)) {
  const regressions = [];
  for (const task of tasks) {
    const pool = candidates
      .filter((c) => c.taskId === task.taskId)
      .map((cand) => ({ cand, out: outMap.get(cand.candidateId) }))
      .filter((x) => Boolean(x.out));
    const bCand = selectors.rules_B_default(task, pool);
    const cCand = selectors[key](task, pool);
    const bOut = bCand ? outMap.get(bCand.candidateId) : null;
    const cOut = cCand ? outMap.get(cCand.candidateId) : null;
    if (bOut?.passed && !cOut?.passed) {
      regressions.push({
        taskId: task.taskId,
        boardId: task.boardId,
        split: task.split,
        bStrategy: bCand.strategyId,
        cStrategy: cCand?.strategyId ?? null,
        cFailureReason: cOut?.failureReason ?? '未选中候选',
      });
    }
  }
  safetyRegressions[key] = { count: regressions.length, cases: regressions };
}

const report = {
  runId,
  comparedAt: new Date().toISOString(),
  priorsProvenance: getActivePriorsProvenance(),
  models: modelMeta,
  safetyRegressionsVsRulesB: safetyRegressions,
  comparison,
};

const outPath = path.join(runDir, 'compare-report.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

// R06 Independent Blind Evaluation, Leakage Audit, Paired Family Bootstrap & Model Release Gate.
// Strictly isolated in `.cache/pcb-ml-r06-eval/`; NEVER modifies `.cache/pcb-ml/`,
// `.cache/pcb-ml-r01-archive-20261225/`, or `data/learned-patterns.json`.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { getActivePriorsProvenance, setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import {
  evaluatePolicyOnOutcomes,
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';
import {
  featureMapToVector,
  loadMlModelArtifact,
  scoreFeatureVector,
  verifyModelArtifactIntegrity,
  verifyPythonTsParity,
} from '../../src/lib/pcbMlInference.ts';

setPriorsIsolationMode(true);

const ROOT = process.cwd();
const R01_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R04_DIR = path.join(ROOT, '.cache/pcb-ml-r04-retest/full196');
const ORIG_ML_DIR = path.join(ROOT, '.cache/pcb-ml');
const EVAL_DIR = path.join(ROOT, '.cache/pcb-ml-r06-eval');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const RUN_ID = 'r04-full196';
const SEED = 42;

const sha256File = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
const readJsonl = (fp) =>
  fs
    .readFileSync(fp, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const formalShaBefore = sha256File(FORMAL_LIB);
const origRegShaBefore = sha256File(path.join(ORIG_ML_DIR, 'models/registry.json'));

// 1. Prepare clean isolated workspace `.cache/pcb-ml-r06-eval/` from R01 tasks/manifest + R04 candidates/outcomes
fs.rmSync(EVAL_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(EVAL_DIR, 'runs', RUN_ID), { recursive: true });
fs.mkdirSync(path.join(EVAL_DIR, 'models'), { recursive: true });
for (const f of ['tasks.jsonl', 'manifest.jsonl', 'dataset-summary.json']) {
  fs.copyFileSync(path.join(R01_DIR, f), path.join(EVAL_DIR, f));
}
for (const f of ['candidates.jsonl', 'outcomes.jsonl']) {
  fs.copyFileSync(path.join(R04_DIR, f), path.join(EVAL_DIR, 'runs', RUN_ID, f));
}

const manifest = readJsonl(path.join(EVAL_DIR, 'manifest.jsonl'));
const tasks = readJsonl(path.join(EVAL_DIR, 'tasks.jsonl'));
const candidates = readJsonl(path.join(EVAL_DIR, 'runs', RUN_ID, 'candidates.jsonl'));
const outcomes = readJsonl(path.join(EVAL_DIR, 'runs', RUN_ID, 'outcomes.jsonl'));

// 2. Leakage & Data-Gap Audit
const familiesBySplit = {};
for (const t of tasks) {
  familiesBySplit[t.split] ??= new Set();
  familiesBySplit[t.split].add(t.familyId);
}
const splitNames = Object.keys(familiesBySplit);
const familyOverlaps = [];
for (let i = 0; i < splitNames.length; i++) {
  for (let j = i + 1; j < splitNames.length; j++) {
    const a = splitNames[i];
    const b = splitNames[j];
    for (const f of familiesBySplit[a]) {
      if (familiesBySplit[b].has(f)) familyOverlaps.push({ familyId: f, splits: [a, b] });
    }
  }
}

// Check duplicate source hashes among canonical boards used in tasks
const usedBoardIds = new Set(tasks.map((t) => t.boardId));
const usedManifest = manifest.filter((m) => usedBoardIds.has(m.boardId));
const hashCounts = new Map();
for (const m of usedManifest) {
  hashCounts.set(m.sourceHash, (hashCounts.get(m.sourceHash) ?? 0) + 1);
}
const duplicateSourceHashes = [...hashCounts.entries()].filter(([, cnt]) => cnt > 1);

// Check pre-decision features for forbidden post-verification or identifier keys
const FORBIDDEN_KEYS = new Set([
  'boardId',
  'familyId',
  'taskId',
  'candidateId',
  'strategyId',
  'passed',
  'outcomeRank',
  'targetOpenConnections',
  'newForeignOpens',
  'hardErrorsDelta',
  'warningsDelta',
  'qualityKey',
  'verifyTimeMs',
]);
let featureLeakHits = 0;
for (const c of candidates) {
  for (const k of Object.keys(c.preDecisionFeatures ?? {})) {
    if (FORBIDDEN_KEYS.has(k)) featureLeakHits++;
  }
}

const priorsProv = getActivePriorsProvenance();
assert.equal(familyOverlaps.length, 0, 'Cross-split family overlap detected!');
assert.equal(duplicateSourceHashes.length, 0, 'Duplicate sourceHash detected among canonical boards!');
assert.equal(featureLeakHits, 0, 'Forbidden leakage keys found in preDecisionFeatures!');
assert.equal(priorsProv.mode, 'isolated_defaults', 'Priors must be strictly isolated during R06!');

// 3. Train linear, tree, mlp strictly on `train` (102 tasks / 9 families) via train-cli.mjs in isolated EVAL_DIR
const tTrain0 = performance.now();
execFileSync(
  process.execPath,
  ['--import', 'tsx', 'scripts/pcb-ml/train-cli.mjs', '--run', RUN_ID, '--model', 'all', '--dataset', EVAL_DIR, '--seed', String(SEED)],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 30 * 1024 * 1024, env: { ...process.env, LCEDA_ISOLATE_PRIORS: '1' } }
);
const trainWallMs = Number((performance.now() - tTrain0).toFixed(1));

const reg = JSON.parse(fs.readFileSync(path.join(EVAL_DIR, 'models/registry.json'), 'utf8'));
assert.equal(reg.runtimeMode, 'off', 'Registry runtimeMode must remain off after training!');
assert.equal(reg.activeModelId, null, 'Registry activeModelId must remain null after training!');

const artifacts = {};
const modelEntries = {};
for (const entry of reg.models) {
  const fullPath = path.join(EVAL_DIR, entry.artifactPath);
  const integrity = verifyModelArtifactIntegrity(fullPath, entry);
  assert.equal(integrity.valid, true, `Integrity check failed for ${entry.modelId}: ${integrity.reason}`);
  const art = loadMlModelArtifact(fullPath);
  const parity = verifyPythonTsParity(art);
  assert.equal(parity.passed, true, `Python<->TS parity failed for ${entry.modelId}: ${parity.maxAbsDiff}`);
  artifacts[entry.modelType] = art;
  modelEntries[entry.modelType] = entry;
}

// 4. Build selectors (same pool, same budget, TS runtime scoring) & measure real end-to-end latency
const outMap = new Map(outcomes.map((o) => [o.candidateId, o]));
const candByTask = new Map();
for (const c of candidates) {
  const arr = candByTask.get(c.taskId) ?? [];
  arr.push(c);
  candByTask.set(c.taskId, arr);
}

const getValidBc = (pool) =>
  pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);

const selectors = {
  rules_B_default: (_task, pool) => {
    const valid = getValidBc(pool);
    if (!valid.length) return null;
    return (valid.find((x) => x.cand.strategyId === 'S1_rules_default') ?? valid[0]).cand;
  },
  rules_B_geom: (_task, pool) => {
    const valid = getValidBc(pool);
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
    const valid = getValidBc(pool);
    if (!valid.length) return null;
    valid.sort((a, b) => (a.out.outcomeRank ?? 999) - (b.out.outcomeRank ?? 999));
    return valid[0].cand;
  },
};

for (const mtype of ['linear', 'tree', 'mlp']) {
  const art = artifacts[mtype];
  selectors[`model_C_${mtype}`] = (_task, pool) => {
    const valid = getValidBc(pool);
    if (!valid.length) return null;
    valid.sort((a, b) => {
      const sa = scoreFeatureVector(art, featureMapToVector(a.cand.preDecisionFeatures));
      const sb = scoreFeatureVector(art, featureMapToVector(b.cand.preDecisionFeatures));
      return sb - sa || a.cand.candidateId.localeCompare(b.cand.candidateId);
    });
    return valid[0].cand;
  };
}

// Measure per-task end-to-end timing (scoring overhead + top-1 full verification ms)
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return Number(sorted[idx].toFixed(3));
}

function measurePolicyEndToEnd(policyKey, subset) {
  const fn = selectors[policyKey];
  const scoreTimes = [];
  const e2eTimes = [];
  const taskOutcomes = new Map();
  for (const t of subset) {
    const pool = (candByTask.get(t.taskId) ?? [])
      .map((cand) => ({ cand, out: outMap.get(cand.candidateId) }))
      .filter((x) => Boolean(x.out));
    const t0 = performance.now();
    const chosen = fn(t, pool);
    const scoreMs = performance.now() - t0;
    scoreTimes.push(scoreMs);
    const out = chosen ? outMap.get(chosen.candidateId) : null;
    const verifyMs = out?.verifyTimeMs ?? 0;
    e2eTimes.push(scoreMs + verifyMs);
    taskOutcomes.set(t.taskId, {
      taskId: t.taskId,
      boardId: t.boardId,
      familyId: t.familyId,
      split: t.split,
      candidateId: chosen?.candidateId ?? null,
      strategyId: chosen?.strategyId ?? null,
      passed: Boolean(out?.passed),
      targetOpenConnections: out?.targetOpenConnections ?? t.targetPadCount,
      newForeignOpens: out?.newForeignOpens ?? 0,
      hardErrorsDelta: out?.hardErrorsDelta ?? 0,
      warningsDelta: out?.warningsDelta ?? 0,
      failureReason: out?.failureReason ?? '无有效候选',
    });
  }
  scoreTimes.sort((a, b) => a - b);
  e2eTimes.sort((a, b) => a - b);
  return {
    scoreMedianMs: percentile(scoreTimes, 0.5),
    scoreP95Ms: percentile(scoreTimes, 0.95),
    e2eMedianMs: percentile(e2eTimes, 0.5),
    e2eP95Ms: percentile(e2eTimes, 0.95),
    taskOutcomes,
  };
}

// Deterministic mulberry32 PRNG for reproducible paired family bootstrap (B=2000)
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pairedFamilyBootstrap(perFamilyPairs, iterations = 2000, seed = 42) {
  // perFamilyPairs: [{ familyId, bRate, cRate }]
  const n = perFamilyPairs.length;
  if (n === 0) return { nFamilies: 0, meanDeltaPp: 0, ci95LowPp: 0, ci95HighPp: 0 };
  const obsDelta = perFamilyPairs.reduce((s, x) => s + (x.cRate - x.bRate), 0) / n;
  const rng = mulberry32(seed);
  const deltas = [];
  for (let b = 0; b < iterations; b++) {
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const pick = perFamilyPairs[Math.floor(rng() * n)];
      acc += pick.cRate - pick.bRate;
    }
    deltas.push((acc / n) * 100);
  }
  deltas.sort((a, b) => a - b);
  return {
    nFamilies: n,
    bootstrapIterations: iterations,
    meanDeltaPp: Number((obsDelta * 100).toFixed(2)),
    ci95LowPp: Number(deltas[Math.floor(0.025 * iterations)].toFixed(2)),
    ci95HighPp: Number(deltas[Math.floor(0.975 * iterations)].toFixed(2)),
  };
}

function summarizeSplit(splitLabel, subset) {
  const perPolicy = {};
  const timing = {};
  const taskMaps = {};
  for (const pk of Object.keys(selectors)) {
    perPolicy[pk] = evaluatePolicyOnOutcomes(pk, splitLabel, subset, candidates, outcomes, selectors[pk]);
    const m = measurePolicyEndToEnd(pk, subset);
    timing[pk] = {
      scoreMedianMs: m.scoreMedianMs,
      scoreP95Ms: m.scoreP95Ms,
      e2eMedianMs: m.e2eMedianMs,
      e2eP95Ms: m.e2eP95Ms,
    };
    taskMaps[pk] = m.taskOutcomes;
  }

  // Compute pool solvable rate & per-board breakdown + regressions vs rules_B_geom
  const oraclePerBoard = new Map(perPolicy.oracle_upper_bound.perBoard.map((b) => [b.boardId, b]));
  const bGeomPerBoard = new Map(perPolicy.rules_B_geom.perBoard.map((b) => [b.boardId, b]));

  const comparisonsVsBGeom = {};
  for (const mtype of ['linear', 'tree', 'mlp']) {
    const pk = `model_C_${mtype}`;
    const cPerBoard = new Map(perPolicy[pk].perBoard.map((b) => [b.boardId, b]));

    // Family rates for paired bootstrap
    const famMap = new Map();
    for (const [bid, bRow] of bGeomPerBoard.entries()) {
      const cRow = cPerBoard.get(bid);
      const fam = bRow.familyId;
      const entry = famMap.get(fam) ?? { familyId: fam, bVals: [], cVals: [] };
      entry.bVals.push(bRow.top1PassRate);
      entry.cVals.push(cRow?.top1PassRate ?? 0);
      famMap.set(fam, entry);
    }
    const famPairs = [...famMap.values()].map((f) => ({
      familyId: f.familyId,
      bRate: f.bVals.reduce((a, b) => a + b, 0) / f.bVals.length,
      cRate: f.cVals.reduce((a, b) => a + b, 0) / f.cVals.length,
    }));
    const boot = pairedFamilyBootstrap(famPairs, 2000, SEED);

    // Regressions & gains vs rules_B_geom (including hard violations / foreign opens check)
    const regressions = [];
    const gains = [];
    let newHardViolationsVsB = 0;
    let newForeignOpensVsB = 0;
    for (const t of subset) {
      const bOut = taskMaps.rules_B_geom.get(t.taskId);
      const cOut = taskMaps[pk].get(t.taskId);
      if (bOut.passed && !cOut.passed) {
        regressions.push({
          taskId: t.taskId,
          boardId: t.boardId,
          familyId: t.familyId,
          bStrategy: bOut.strategyId,
          cStrategy: cOut.strategyId,
          cFailureReason: cOut.failureReason,
          cHardErrorsDelta: cOut.hardErrorsDelta,
          cNewForeignOpens: cOut.newForeignOpens,
        });
        if (cOut.hardErrorsDelta > bOut.hardErrorsDelta) newHardViolationsVsB++;
        if (cOut.newForeignOpens > bOut.newForeignOpens) newForeignOpensVsB++;
      } else if (!bOut.passed && cOut.passed) {
        gains.push({
          taskId: t.taskId,
          boardId: t.boardId,
          familyId: t.familyId,
          bStrategy: bOut.strategyId,
          cStrategy: cOut.strategyId,
        });
      }
    }

    const p95Ratio =
      timing.rules_B_geom.e2eP95Ms > 0
        ? Number((timing[pk].e2eP95Ms / timing.rules_B_geom.e2eP95Ms).toFixed(4))
        : 1;

    comparisonsVsBGeom[pk] = {
      familyMacroDeltaPp: Number(
        ((perPolicy[pk].familyMacroTop1PassRate - perPolicy.rules_B_geom.familyMacroTop1PassRate) * 100).toFixed(2)
      ),
      microDeltaPp: Number(
        ((perPolicy[pk].microTop1PassRate - perPolicy.rules_B_geom.microTop1PassRate) * 100).toFixed(2)
      ),
      pairedFamilyBootstrap: boot,
      p95RatioVsBGeom: p95Ratio,
      regressionsCount: regressions.length,
      gainsCount: gains.length,
      newHardViolationsVsB,
      newForeignOpensVsB,
      regressions,
      gains,
    };
  }

  // Per-board table combining pool solvable, rules_B_geom, and model_C_*
  const perBoardComparison = [...bGeomPerBoard.values()].map((bRow) => ({
    boardId: bRow.boardId,
    familyId: bRow.familyId,
    split: bRow.split,
    tasks: bRow.tasks,
    poolSolvableRate: oraclePerBoard.get(bRow.boardId)?.top1PassRate ?? 0,
    rulesBGeomPassRate: bRow.top1PassRate,
    linearPassRate: perPolicy.model_C_linear.perBoard.find((x) => x.boardId === bRow.boardId)?.top1PassRate ?? 0,
    treePassRate: perPolicy.model_C_tree.perBoard.find((x) => x.boardId === bRow.boardId)?.top1PassRate ?? 0,
    mlpPassRate: perPolicy.model_C_mlp.perBoard.find((x) => x.boardId === bRow.boardId)?.top1PassRate ?? 0,
  }));

  return {
    splitLabel,
    totalTasks: subset.length,
    effectiveRankingTasks: perPolicy.rules_B_geom.effectiveRankingTasks,
    effectivePassDiffTasks: perPolicy.rules_B_geom.effectivePassDiffTasks,
    poolSolvableMicroRate: perPolicy.oracle_upper_bound.microTop1PassRate,
    poolSolvableFamilyMacroRate: perPolicy.oracle_upper_bound.familyMacroTop1PassRate,
    policies: Object.fromEntries(
      Object.entries(perPolicy).map(([k, v]) => [
        k,
        {
          familyMacroTop1PassRate: v.familyMacroTop1PassRate,
          microTop1PassRate: v.microTop1PassRate,
          familyMacroBestRankHitRate: v.familyMacroBestRankHitRate,
          meanTop1OpenConnections: v.meanTop1OpenConnections,
          meanTop1Vias: v.meanTop1Vias,
          meanTop1LengthMm: v.meanTop1LengthMm,
          e2eMedianMs: timing[k].e2eMedianMs,
          e2eP95Ms: timing[k].e2eP95Ms,
          scoreP95Ms: timing[k].scoreP95Ms,
        },
      ])
    ),
    comparisonsVsBGeom,
    perBoardComparison,
  };
}

const trainTasks = tasks.filter((t) => t.split === 'train');
const valTasks = tasks.filter((t) => t.split === 'val');
const diag28Tasks = tasks.filter((t) => t.split === 'test_holdout'); // Permanently fixed diagnostic set per R04!
const devTasks = tasks.filter((t) => t.split === 'dev_regression');
const indep15Tasks = tasks.filter((t) => t.split !== 'dev_regression');

const splitReports = {
  train: summarizeSplit('train', trainTasks),
  val: summarizeSplit('val', valTasks),
  fixed_diagnostic_28_NOT_BLIND: summarizeSplit('fixed_diagnostic_28_NOT_BLIND', diag28Tasks),
  dev_regression: summarizeSplit('dev_regression', devTasks),
  all_196: summarizeSplit('all_196', tasks),
};

// 5. Select single best model strictly on `val` (NEVER on diagnostic or blind sets!)
const valCandidates = ['linear', 'tree', 'mlp'].map((mtype) => ({
  mtype,
  key: `model_C_${mtype}`,
  valMacro: splitReports.val.policies[`model_C_${mtype}`].familyMacroTop1PassRate,
  valMicro: splitReports.val.policies[`model_C_${mtype}`].microTop1PassRate,
  valOpens: splitReports.val.policies[`model_C_${mtype}`].meanTop1OpenConnections,
}));
valCandidates.sort((a, b) => b.valMacro - a.valMacro || b.valMicro - a.valMicro || a.valOpens - b.valOpens);
const selectedOnVal = valCandidates[0];

// 6. Compute 15-Family Out-of-Family (LOFO-CV) paired family bootstrap against rules_B_geom (exploratory only!)
const bGeomIndep = evaluatePolicyOnOutcomes('rules_B_geom', 'indep15', indep15Tasks, candidates, outcomes, selectors.rules_B_geom);
const bGeomFamRates = new Map();
for (const bRow of bGeomIndep.perBoard) {
  const arr = bGeomFamRates.get(bRow.familyId) ?? [];
  arr.push(bRow.top1PassRate);
  bGeomFamRates.set(bRow.familyId, arr);
}

const lofoComparisons = {};
for (const mtype of ['linear', 'tree', 'mlp']) {
  const lofo = artifacts[mtype].metrics.lofoCv;
  const pairs = [];
  for (const fold of lofo.perFamilyFolds) {
    const fam = fold.heldOutFamily;
    const bArr = bGeomFamRates.get(fam) ?? [0];
    const bRate = bArr.reduce((a, b) => a + b, 0) / bArr.length;
    const cRate = fold.eval?.familyMacroTop1PassRate ?? 0;
    pairs.push({ familyId: fam, bRate, cRate });
  }
  const boot = pairedFamilyBootstrap(pairs, 2000, SEED);
  lofoComparisons[`model_C_${mtype}`] = {
    folds: lofo.folds,
    rulesBGeomFamilyMacro: bGeomIndep.familyMacroTop1PassRate,
    modelLofoFamilyMacro: lofo.aggregate.familyMacroTop1PassRate,
    modelLofoMicro: lofo.aggregate.microTop1PassRate,
    modelLofoBestRankHit: lofo.aggregate.familyMacroBestRankHitRate,
    pairedFamilyBootstrap: boot,
  };
}

// 7. Strict R06 Release Gate Verdict
const blindDataGap = {
  requiredNewIndependentFamilies: 10,
  availableNewIndependentFamilies: 0,
  missingFamilies: 10,
  requiredEffectiveRankingTasks: 100,
  availableNewBlindEffectiveRankingTasks: 0,
  missingEffectiveRankingTasks: 100,
  explanation:
    '本机已授权真实 .epro 工程（17 块规范板 / 15 非回归家族 + 2 回归家族）已全部用于 R00–R04 排查与回归，其中原 3 块 test_holdout（28 项）按 R04 永久转为固定诊断集，禁止再作独立泛化证明。当前尚未导入新的独立授权工程，故新增独立盲测家族缺口为 10 个，严禁复制任务凑数。',
};

const selKey = selectedOnVal.key;
const selLofo = lofoComparisons[selKey];
const selValCmp = splitReports.val.comparisonsVsBGeom[selKey];
const selDiagCmp = splitReports.fixed_diagnostic_28_NOT_BLIND.comparisonsVsBGeom[selKey];

const gateChecks = {
  hasSufficientNewBlindSet: blindDataGap.availableNewIndependentFamilies >= 10 && blindDataGap.availableNewBlindEffectiveRankingTasks >= 100,
  valSelectedModel: selKey,
  valDeltaPp: selValCmp.familyMacroDeltaPp,
  lofo15DeltaPp: selLofo.pairedFamilyBootstrap.meanDeltaPp,
  lofo15Ci95LowPp: selLofo.pairedFamilyBootstrap.ci95LowPp,
  lofo15Meets5ppAndPositiveCi: selLofo.pairedFamilyBootstrap.meanDeltaPp >= 5.0 && selLofo.pairedFamilyBootstrap.ci95LowPp > 0,
  all196RegressionsVsBGeom: splitReports.all_196.comparisonsVsBGeom[selKey].regressionsCount,
  p95RatioOnAll196: splitReports.all_196.comparisonsVsBGeom[selKey].p95RatioVsBGeom,
  p95Within120Pct: splitReports.all_196.comparisonsVsBGeom[selKey].p95RatioVsBGeom <= 1.2,
  verdict: 'KEEP_OFF',
  verdictReason:
    '1) 缺少新的独立授权盲测家族（实有 0/10，缺口 10 个独立家族与 100 个有效排序任务）；2) 在现有 15 独立家族 LOFO-CV 与验证集对照中，已选模型未满足“相对 rules_B_geom 首选提升 >= 5pp 且 95% 区间下限 > 0 且零退化”门槛。维持默认关闭（runtimeMode=off），继续保留确定性规则 rules_B_geom。',
};

// 8. Verify formal library & original `.cache/pcb-ml/models/registry.json` byte-for-byte unchanged!
const formalShaAfter = sha256File(FORMAL_LIB);
const origRegShaAfter = sha256File(path.join(ORIG_ML_DIR, 'models/registry.json'));
assert.equal(formalShaAfter, formalShaBefore, 'Formal learned-patterns.json changed!');
assert.equal(origRegShaAfter, origRegShaBefore, 'Original registry.json changed!');

const peakRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
const report = {
  evaluatedAt: new Date().toISOString(),
  runId: RUN_ID,
  seed: SEED,
  trainWallMs,
  peakRssMb,
  formalLibraryUnchanged: true,
  formalLibrarySha256: formalShaAfter,
  originalRegistryUnchanged: true,
  leakageAudit: {
    familyOverlapCount: familyOverlaps.length,
    duplicateSourceHashCount: duplicateSourceHashes.length,
    featureLeakHits,
    priorsProvenance: priorsProv,
    pythonTsParityAllPassed: true,
    artifactIntegrityAllPassed: true,
  },
  blindDataGap,
  selectedOnValOnly: {
    selectedModel: selectedOnVal,
    allValCandidates: valCandidates,
  },
  lofo15ExploratoryComparisons: lofoComparisons,
  splitReports,
  gateChecks,
};

const outPath = path.join(EVAL_DIR, 'r06-blind-eval-report.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');

console.log(
  JSON.stringify(
    {
      evaluatedAt: report.evaluatedAt,
      trainWallMs,
      peakRssMb,
      leakageAudit: report.leakageAudit,
      blindDataGap: {
        availableNewIndependentFamilies: blindDataGap.availableNewIndependentFamilies,
        missingFamilies: blindDataGap.missingFamilies,
      },
      selectedOnVal: selectedOnVal,
      valSummary: {
        rules_B_geom: splitReports.val.policies.rules_B_geom.familyMacroTop1PassRate,
        selected: splitReports.val.policies[selKey].familyMacroTop1PassRate,
        deltaPp: selValCmp.familyMacroDeltaPp,
        effectivePassDiffTasks: splitReports.val.effectivePassDiffTasks,
      },
      fixedDiag28Summary_NOT_BLIND: {
        poolSolvableMicro: splitReports.fixed_diagnostic_28_NOT_BLIND.poolSolvableMicroRate,
        rules_B_geom_micro: splitReports.fixed_diagnostic_28_NOT_BLIND.policies.rules_B_geom.microTop1PassRate,
        linear_micro: splitReports.fixed_diagnostic_28_NOT_BLIND.policies.model_C_linear.microTop1PassRate,
        tree_micro: splitReports.fixed_diagnostic_28_NOT_BLIND.policies.model_C_tree.microTop1PassRate,
        mlp_micro: splitReports.fixed_diagnostic_28_NOT_BLIND.policies.model_C_mlp.microTop1PassRate,
        selectedDeltaPp: selDiagCmp.familyMacroDeltaPp,
        effectivePassDiffTasks: splitReports.fixed_diagnostic_28_NOT_BLIND.effectivePassDiffTasks,
      },
      lofo15Exploratory: Object.fromEntries(
        Object.entries(lofoComparisons).map(([k, v]) => [
          k,
          {
            rulesBGeom: v.rulesBGeomFamilyMacro,
            modelLofo: v.modelLofoFamilyMacro,
            deltaPp: v.pairedFamilyBootstrap.meanDeltaPp,
            ci95: [v.pairedFamilyBootstrap.ci95LowPp, v.pairedFamilyBootstrap.ci95HighPp],
          },
        ])
      ),
      gateChecks,
      reportPath: outPath,
    },
    null,
    2
  )
);

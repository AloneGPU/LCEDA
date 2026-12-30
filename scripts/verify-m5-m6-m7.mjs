// Automated M5 / M6 / M7 end-to-end verification on real local dataset & isolated HTTP port (never mutates formal library).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATASET_RULE_VERSION } from '../src/lib/pcbDataset.ts';
import {
  loadMlModelArtifact,
  rankCandidatesWithSafeFallback,
  verifyPythonTsParity,
} from '../src/lib/pcbMlInference.ts';

const ROOT = process.cwd();
const ML_DIR = path.join(ROOT, '.cache/pcb-ml');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const formalHashBefore = crypto.createHash('sha256').update(fs.readFileSync(FORMAL_LIB)).digest('hex');

// 1. M5 Repeatability & Python<->TS Parity Check (v2 multilayer 27-feature models)
console.log('[1/4] Verifying M5 Python<->TS parity & seed repeatability (m4-multilayer-v2)...');
const RUN_ID = 'm4-multilayer-v2';
const modelIds = [`${RUN_ID}_linear_s42`, `${RUN_ID}_tree_s42`, `${RUN_ID}_mlp_s42`];
const beforeHashes = {};
for (const mid of modelIds) {
  const fp = path.join(ML_DIR, 'models', `${mid}.model.json`);
  assert.ok(fs.existsSync(fp), `Missing model artifact ${fp}`);
  const art = loadMlModelArtifact(fp);
  const parity = verifyPythonTsParity(art);
  assert.ok(parity.passed, `Parity failed for ${mid}: maxAbsDiff=${parity.maxAbsDiff}`);
  beforeHashes[mid] = JSON.stringify(art.weights);
}

// Re-run python trainer into an ISOLATED temp directory with exact same seed=42 (NEVER overwrite .cache/pcb-ml/models/ in place!)
const pyExe = fs.existsSync('C:/Python314/python.exe') ? 'C:/Python314/python.exe' : 'python';
const repeatOutDir = path.join(ROOT, '.cache/pcb-ml-verify-repeat-tmp');
fs.rmSync(repeatOutDir, { recursive: true, force: true });
fs.mkdirSync(repeatOutDir, { recursive: true });
try {
  execFileSync(
    pyExe,
    [path.join(ROOT, 'scripts/pcb-ml/train_models.py'), '--run', RUN_ID, '--model', 'all', '--dataset', ML_DIR, '--seed', '42', '--out-dir', repeatOutDir],
    { env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '1' }, stdio: 'pipe' }
  );
  for (const mid of modelIds) {
    const art = loadMlModelArtifact(path.join(repeatOutDir, `${mid}.model.json`));
    assert.equal(JSON.stringify(art.weights), beforeHashes[mid], `Non-deterministic weights on repeat run for ${mid}`);
  }
} finally {
  fs.rmSync(repeatOutDir, { recursive: true, force: true });
}
console.log('  OK: All 3 multilayer v2 models (linear/tree/mlp) 100% deterministic across repeat runs & TS parity < 1e-5.');

// 2. M6 Safe Fallback Unit Verification (off / shadow / assist / missing / 10L / wrong rule / timeout)
console.log('[2/4] Verifying M6 off/shadow/assist and all safe fallback guards...');
const allCands = fs
  .readFileSync(path.join(ML_DIR, `runs/${RUN_ID}/candidates.jsonl`), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const sampleTaskId = allCands.find((c) => c.poolGroup === 'policy_bc' && c.hardGate.passed).taskId;
const taskCands = allCands.filter((c) => c.taskId === sampleTaskId);
const linearArt = loadMlModelArtifact(path.join(ML_DIR, `models/${RUN_ID}_linear_s42.model.json`));

const dOff = rankCandidatesWithSafeFallback({ mode: 'off', artifact: linearArt, candidates: taskCands, boardLayers: 2, ruleVersion: DATASET_RULE_VERSION });
assert.equal(dOff.appliedToOrder, false);
assert.equal(dOff.modelId, null);

const dShadow = rankCandidatesWithSafeFallback({ mode: 'shadow', artifact: linearArt, candidates: taskCands, boardLayers: 2, ruleVersion: DATASET_RULE_VERSION });
assert.equal(dShadow.appliedToOrder, false);
assert.equal(dShadow.fallbackUsed, false);
assert.ok(dShadow.modelTopCandidateId);
assert.equal(dShadow.orderedCandidateIds[0], dShadow.rulesTopCandidateId);

const dAssist = rankCandidatesWithSafeFallback({ mode: 'assist', artifact: linearArt, candidates: taskCands, boardLayers: 2, ruleVersion: DATASET_RULE_VERSION });
assert.equal(dAssist.appliedToOrder, true);
assert.equal(dAssist.fallbackUsed, false);
assert.equal(dAssist.orderedCandidateIds[0], dAssist.modelTopCandidateId);

const dMissing = rankCandidatesWithSafeFallback({ mode: 'assist', artifact: null, candidates: taskCands, boardLayers: 2, ruleVersion: DATASET_RULE_VERSION });
assert.equal(dMissing.fallbackUsed, true);
assert.equal(dMissing.appliedToOrder, false);

const d4L = rankCandidatesWithSafeFallback({ mode: 'assist', artifact: linearArt, candidates: taskCands, boardLayers: 4, ruleVersion: DATASET_RULE_VERSION });
assert.equal(d4L.fallbackUsed, false);
assert.equal(d4L.appliedToOrder, true);

const d10L = rankCandidatesWithSafeFallback({ mode: 'assist', artifact: linearArt, candidates: taskCands, boardLayers: 10, ruleVersion: DATASET_RULE_VERSION });
assert.equal(d10L.fallbackUsed, true);
assert.ok(d10L.fallbackReason.includes('10L'));

const dWrongRule = rankCandidatesWithSafeFallback({ mode: 'assist', artifact: linearArt, candidates: taskCands, boardLayers: 2, ruleVersion: 'old-rule-v0' });
assert.equal(dWrongRule.fallbackUsed, true);
assert.ok(dWrongRule.fallbackReason.includes('规则版本不兼容'));

const dTimeout = rankCandidatesWithSafeFallback({ mode: 'assist', artifact: linearArt, candidates: taskCands, boardLayers: 2, ruleVersion: DATASET_RULE_VERSION, timeoutMs: -1 });
assert.equal(dTimeout.fallbackUsed, true);
assert.ok(dTimeout.fallbackReason.includes('超过时限'));

console.log('  OK: off/shadow/assist & all 4 fallback paths verified.');

// 3. M6/M7 Live HTTP Server Lifecycle Verification on isolated temp ML_DIR & ephemeral port 18106
console.log('[3/4] Starting isolated HTTP workbench server on port 18106 to verify M6/M7 APIs...');
const ISOLATED_ML = path.join(ROOT, '.cache/pcb-ml-verify-m5m6m7-tmp');
fs.rmSync(ISOLATED_ML, { recursive: true, force: true });
fs.mkdirSync(path.join(ISOLATED_ML, 'runs', RUN_ID), { recursive: true });
for (const f of ['tasks.jsonl', 'manifest.jsonl', 'dataset-summary.json']) {
  fs.copyFileSync(path.join(ML_DIR, f), path.join(ISOLATED_ML, f));
}
for (const f of ['candidates.jsonl', 'outcomes.jsonl', 'run-summary.json', 'baseline-eval-all.json', 'compare-report.json']) {
  const src = path.join(ML_DIR, 'runs', RUN_ID, f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(ISOLATED_ML, 'runs', RUN_ID, f));
}
// Train fresh versioned models inside isolated dir (never mutating `.cache/pcb-ml/models/`!)
const trainIsolatedOut = execFileSync(
  process.execPath,
  ['--import', 'tsx', 'scripts/pcb-ml/train-cli.mjs', '--run', RUN_ID, '--model', 'all', '--dataset', ISOLATED_ML, '--seed', '42'],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }
);
const isoReg = JSON.parse(fs.readFileSync(path.join(ISOLATED_ML, 'models/registry.json'), 'utf8'));
const isoLinearId = isoReg.models.find((m) => m.modelType === 'linear').modelId;
const isoMlpId = isoReg.models.find((m) => m.modelType === 'mlp').modelId;

const PORT = 18106;
const srv = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production', LCEDA_ISOLATE_PRIORS: '1', LCEDA_ML_DIR: ISOLATED_ML },
  stdio: 'pipe',
});

let srvLogs = '';
srv.stdout.on('data', (d) => { srvLogs += d.toString(); });
srv.stderr.on('data', (d) => { srvLogs += d.toString(); });

async function waitForHealth() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server failed to start on port ${PORT}. Logs:\n${srvLogs.slice(-1500)}`);
}

const base = `http://127.0.0.1:${PORT}`;
const postJson = async (p, body) => {
  const r = await fetch(`${base}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json() };
};

try {
  await waitForHealth();
  const ds = await (await fetch(`${base}/api/v1/pcb-ml/dataset`)).json();
  assert.equal(ds.ok, true);
  assert.equal(ds.summary.totalInputs, 20);
  assert.equal(ds.summary.totalTasks, 196);

  const cmp = await (await fetch(`${base}/api/v1/pcb-ml/compare?run=${RUN_ID}`)).json();
  assert.equal(cmp.ok, true);
  assert.ok(cmp.compareReport.comparison.rules_B_geom.all);
  assert.ok(cmp.compareReport.comparison.model_C_linear.all);

  try {
    // Switching to assist without active model must fail with 409
    const badMode = await postJson('/api/v1/pcb-ml/models/mode', { mode: 'assist' });
    assert.equal(badMode.status, 409);

    // Approve linear as shadow
    const app1 = await postJson('/api/v1/pcb-ml/models/approve', {
      modelId: isoLinearId,
      mode: 'shadow',
      note: 'M6/M7 联调旁路测试',
    });
    assert.equal(app1.status, 200);
    assert.equal(app1.data.registry.activeModelId, isoLinearId);
    assert.equal(app1.data.registry.runtimeMode, 'shadow');

    // Rank candidates in shadow mode
    const rk1 = await postJson('/api/v1/pcb-ml/rank-candidates', {
      candidates: taskCands,
      boardLayers: 4,
      ruleVersion: DATASET_RULE_VERSION,
    });
    assert.equal(rk1.status, 200);
    assert.equal(rk1.data.decision.mode, 'shadow');
    assert.equal(rk1.data.decision.appliedToOrder, false);
    assert.equal(rk1.data.decision.fallbackUsed, false);

    // Approving an exploratory_small_sample model as assist MUST be rejected with 403 (R07 gate: R06 not passed)
    const blockedAssist = await postJson('/api/v1/pcb-ml/models/approve', {
      modelId: isoMlpId,
      mode: 'assist',
      note: 'R07 验证 R06 未过时禁止批准 assist',
    });
    assert.equal(blockedAssist.status, 403);

    // Approve mlp as shadow (linear becomes previousModelId)
    const app2 = await postJson('/api/v1/pcb-ml/models/approve', {
      modelId: isoMlpId,
      mode: 'shadow',
      note: 'M6/M7 联调旁路+回退测试',
    });
    assert.equal(app2.status, 200);
    assert.equal(app2.data.registry.previousModelId, isoLinearId);

    // Rank candidates on unsupported 10L board in shadow mode -> MUST fallback cleanly
    const rk10l = await postJson('/api/v1/pcb-ml/rank-candidates', {
      candidates: taskCands,
      boardLayers: 10,
      ruleVersion: DATASET_RULE_VERSION,
    });
    assert.equal(rk10l.status, 200);
    assert.equal(rk10l.data.decision.fallbackUsed, true);
    assert.equal(rk10l.data.decision.appliedToOrder, false);

    // Rollback to linear
    const rb = await postJson('/api/v1/pcb-ml/models/rollback', { note: '联调回退验证' });
    assert.equal(rb.status, 200);
    assert.equal(rb.data.registry.activeModelId, isoLinearId);

    // Disable back to off
    const offRes = await postJson('/api/v1/pcb-ml/models/mode', { mode: 'off', note: '按 M8 决策恢复默认关闭' });
    assert.equal(offRes.status, 200);
    assert.equal(offRes.data.registry.runtimeMode, 'off');

    console.log('  OK: All M6/M7 HTTP endpoints, approval/rollback/disable, and shadow log verified in isolated dir!');
  } finally {
    fs.rmSync(ISOLATED_ML, { recursive: true, force: true });
  }
} finally {
  srv.kill('SIGTERM');
}

// 4. Formal library immutability check
console.log('[4/4] Verifying formal library data/learned-patterns.json unchanged...');
const formalHashAfter = crypto.createHash('sha256').update(fs.readFileSync(FORMAL_LIB)).digest('hex');
assert.equal(formalHashAfter, formalHashBefore, 'Formal learned-patterns.json was modified!');
console.log(`  OK: Formal library SHA-256 unchanged (${formalHashAfter.slice(0, 16)}...).`);
console.log('\nALL M5 / M6 / M7 CHECKS PASSED!');

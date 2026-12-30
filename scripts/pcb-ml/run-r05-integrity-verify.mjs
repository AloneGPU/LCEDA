// R05 Model Integrity, Versioned Isolation, Rejection, Fallback & Rollback End-to-End Verification.
// Strictly read-only on `.cache/pcb-ml/`, `.cache/pcb-ml-r01-archive-20261225/`, and `data/learned-patterns.json`.
// Runs all mutating lifecycle tests inside isolated `.cache/pcb-ml-r05-verify/` via `LCEDA_ML_DIR`.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATASET_RULE_VERSION } from '../../src/lib/pcbDataset.ts';
import { verifyModelArtifactIntegrity } from '../../src/lib/pcbMlInference.ts';

const ROOT = process.cwd();
const ORIG_ML_DIR = path.join(ROOT, '.cache/pcb-ml');
const VERIFY_DIR = path.join(ROOT, '.cache/pcb-ml-r05-verify');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const pyExe = fs.existsSync('C:/Python314/python.exe') ? 'C:/Python314/python.exe' : 'python';

const sha256File = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');

const formalShaBefore = sha256File(FORMAL_LIB);
const origRegShaBefore = sha256File(path.join(ORIG_ML_DIR, 'models/registry.json'));

// 1. Forensic 6-item reconciliation table on untouched original `.cache/pcb-ml/models/`
const pyForensic = execFileSync(
  pyExe,
  [
    '-c',
    `
import hashlib, json
from pathlib import Path
ml = Path(r"${ORIG_ML_DIR}")
reg = json.loads((ml / "models/registry.json").read_text(encoding="utf-8"))
rows = []
for m in reg["models"]:
    fp = ml / m["artifactPath"]
    raw_bytes = fp.read_bytes()
    file_sha = hashlib.sha256(raw_bytes).hexdigest()
    art = json.loads(raw_bytes.decode("utf-8"))
    emb_sha = art.pop("artifactSha256", None)
    recomputed_content_sha = hashlib.sha256(json.dumps(art, ensure_ascii=False, indent=2).encode("utf-8")).hexdigest()
    rows.append({
        "modelId": m["modelId"],
        "runId": m["runId"],
        "ruleVersion": m["ruleVersion"],
        "regCreatedAt": m["createdAt"],
        "artCreatedAt": art["createdAt"],
        "regTrainTimeMs": m["trainTimeMs"],
        "artTrainTimeMs": art["trainTimeMs"],
        "registryArtifactSha256": m["artifactSha256"],
        "embeddedContentSha256": emb_sha,
        "recomputedContentSha256": recomputed_content_sha,
        "currentFileByteSha256": file_sha,
        "embeddedMatchesRecomputedContent": emb_sha == recomputed_content_sha,
        "registryMatchesEmbedded": m["artifactSha256"] == emb_sha,
        "registryMatchesFileBytes": m["artifactSha256"] == file_sha,
    })
print(json.dumps(rows, ensure_ascii=False))
`,
  ],
  { encoding: 'utf8' }
);
const forensicSixTable = JSON.parse(pyForensic);
assert.equal(forensicSixTable.length, 6, 'Expected 6 historical model entries');
for (const row of forensicSixTable) {
  assert.equal(row.embeddedMatchesRecomputedContent, true, `Embedded content SHA should recompute cleanly for ${row.modelId}`);
  assert.equal(row.registryMatchesEmbedded, false, `Historical mismatch expected for ${row.modelId}`);
  assert.equal(row.registryMatchesFileBytes, false, `Historical file SHA mismatch expected for ${row.modelId}`);
}

// 2. Prepare isolated copy `.cache/pcb-ml-r05-verify/` preserving all 6 real historical mismatched entries intact!
fs.rmSync(VERIFY_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(VERIFY_DIR, 'models'), { recursive: true });
fs.mkdirSync(path.join(VERIFY_DIR, 'runs/m4-multilayer-v2'), { recursive: true });
for (const f of ['tasks.jsonl', 'manifest.jsonl', 'dataset-summary.json']) {
  fs.copyFileSync(path.join(ORIG_ML_DIR, f), path.join(VERIFY_DIR, f));
}
for (const f of ['candidates.jsonl', 'outcomes.jsonl']) {
  fs.copyFileSync(path.join(ORIG_ML_DIR, 'runs/m4-multilayer-v2', f), path.join(VERIFY_DIR, 'runs/m4-multilayer-v2', f));
}
for (const f of fs.readdirSync(path.join(ORIG_ML_DIR, 'models'))) {
  const src = path.join(ORIG_ML_DIR, 'models', f);
  if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(VERIFY_DIR, 'models', f));
}

// Load real task candidates from m4-multilayer-v2
const allCands = fs
  .readFileSync(path.join(VERIFY_DIR, 'runs/m4-multilayer-v2/candidates.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const sampleTaskId = allCands.find((c) => c.poolGroup === 'policy_bc' && c.hardGate.passed).taskId;
const taskCands = allCands.filter((c) => c.taskId === sampleTaskId);

// 3. Start isolated HTTP workbench server pointing at `LCEDA_ML_DIR = VERIFY_DIR` (port 18108)
const PORT = 18108;
const srv = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production', LCEDA_ISOLATE_PRIORS: '1', LCEDA_ML_DIR: VERIFY_DIR },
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
  throw new Error(`Server failed to start on ${PORT}:\n${srvLogs.slice(-1500)}`);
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

const receipts = {};

try {
  await waitForHealth();

  // Receipt A: All 6 real historical mismatched models MUST be rejected (HTTP 409) on approve!
  const legacyApproveChecks = [];
  for (const row of forensicSixTable) {
    const res = await postJson('/api/v1/pcb-ml/models/approve', {
      modelId: row.modelId,
      mode: 'shadow',
      note: 'R05 实测拒绝现存摘要错配模型',
    });
    assert.equal(res.status, 409, `Expected 409 for mismatched ${row.modelId}, got ${res.status}`);
    assert.ok(String(res.data.error).includes('摘要不匹配'), `Expected digest mismatch error for ${row.modelId}: ${res.data.error}`);
    legacyApproveChecks.push({ modelId: row.modelId, status: res.status, error: res.data.error });
  }
  receipts.legacyMismatchApproveRejections = legacyApproveChecks;

  // Receipt B: Inference targeting real mismatched historical model MUST fall back to rules cleanly!
  const legacyInfer = await postJson('/api/v1/pcb-ml/rank-candidates', {
    candidates: taskCands,
    boardLayers: 4,
    ruleVersion: DATASET_RULE_VERSION,
    overrideMode: 'shadow',
    modelId: 'm4-multilayer-v2_linear_s42',
  });
  assert.equal(legacyInfer.status, 200);
  assert.equal(legacyInfer.data.decision.fallbackUsed, true);
  assert.equal(legacyInfer.data.decision.appliedToOrder, false);
  assert.ok(String(legacyInfer.data.decision.fallbackReason).includes('摘要不匹配'));
  assert.equal(legacyInfer.data.decision.orderedCandidateIds[0], legacyInfer.data.decision.rulesTopCandidateId);
  receipts.legacyMismatchInferenceFallback = {
    status: legacyInfer.status,
    fallbackUsed: legacyInfer.data.decision.fallbackUsed,
    appliedToOrder: legacyInfer.data.decision.appliedToOrder,
    fallbackReason: legacyInfer.data.decision.fallbackReason,
    rulesTopCandidateId: legacyInfer.data.decision.rulesTopCandidateId,
  };

  // Receipt C: Request parameter CANNOT force assist mode when unapproved!
  const forceAssist = await postJson('/api/v1/pcb-ml/rank-candidates', {
    candidates: taskCands,
    boardLayers: 4,
    ruleVersion: DATASET_RULE_VERSION,
    overrideMode: 'assist',
    modelId: 'm4-multilayer-v2_linear_s42',
  });
  assert.equal(forceAssist.status, 403);
  receipts.unapprovedForceAssistRejected = { status: forceAssist.status, error: forceAssist.data.error };

  // Receipt D: Train new versioned models into isolated `models/versions/<versionTag>/` via train-cli.mjs
  // Confirm legacy files untouched, new entries have both fileSha256 & contentSha256, and runtimeMode remains off!
  const legacyFileShasBefore = Object.fromEntries(
    forensicSixTable.map((r) => [r.modelId, sha256File(path.join(VERIFY_DIR, 'models', `${r.modelId}.model.json`))])
  );
  const trainOut = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/pcb-ml/train-cli.mjs', '--run', 'm4-multilayer-v2', '--model', 'all', '--dataset', VERIFY_DIR, '--seed', '42'],
    { encoding: 'utf8', cwd: ROOT, maxBuffer: 20 * 1024 * 1024 }
  );
  const trainJson = JSON.parse(trainOut);
  const regAfterTrain = JSON.parse(fs.readFileSync(path.join(VERIFY_DIR, 'models/registry.json'), 'utf8'));
  assert.equal(regAfterTrain.runtimeMode, 'off', 'Training must NEVER auto-activate runtimeMode');
  assert.equal(regAfterTrain.activeModelId, null, 'Training must NEVER auto-activate activeModelId');
  assert.equal(regAfterTrain.models.length, 9, 'Expected 6 legacy + 3 newly versioned candidate models');
  // Verify ALL 6 legacy files untouched!
  for (const r of forensicSixTable) {
    assert.equal(
      sha256File(path.join(VERIFY_DIR, 'models', `${r.modelId}.model.json`)),
      legacyFileShasBefore[r.modelId],
      `Legacy model file ${r.modelId} was unexpectedly modified!`
    );
  }
  const newLinear = regAfterTrain.models.find((m) => m.modelType === 'linear' && m.versionTag);
  const newMlp = regAfterTrain.models.find((m) => m.modelType === 'mlp' && m.versionTag);
  assert.ok(newLinear && newLinear.artifactPath.startsWith('models/versions/'), 'New linear must live in models/versions/');
  assert.ok(newMlp && newMlp.artifactPath.startsWith('models/versions/'), 'New mlp must live in models/versions/');
  assert.equal(verifyModelArtifactIntegrity(path.join(VERIFY_DIR, newLinear.artifactPath), newLinear).valid, true);
  assert.equal(verifyModelArtifactIntegrity(path.join(VERIFY_DIR, newMlp.artifactPath), newMlp).valid, true);
  receipts.versionedTrainingIsolation = {
    versionTag: newLinear.versionTag,
    newModelIds: [newLinear.modelId, newMlp.modelId],
    legacyFilesUntouched: true,
    runtimeModeAfterTrain: regAfterTrain.runtimeMode,
    activeModelIdAfterTrain: regAfterTrain.activeModelId,
    newLinearFileSha256: newLinear.fileSha256,
    newLinearContentSha256: newLinear.contentSha256,
  };

  // Receipt E: Atomic approve A (shadow) -> shadow inference OK -> approve B (shadow) -> rollback to A -> disable to off
  const appA = await postJson('/api/v1/pcb-ml/models/approve', { modelId: newLinear.modelId, mode: 'shadow', note: 'R05 批准版本 A（旁路）' });
  assert.equal(appA.status, 200);
  assert.equal(appA.data.registry.activeModelId, newLinear.modelId);
  const infA = await postJson('/api/v1/pcb-ml/rank-candidates', { candidates: taskCands, boardLayers: 4, ruleVersion: DATASET_RULE_VERSION });
  assert.equal(infA.status, 200);
  assert.equal(infA.data.decision.fallbackUsed, false);
  assert.equal(infA.data.decision.appliedToOrder, false);
  assert.ok(infA.data.decision.modelTopCandidateId);

  const appB = await postJson('/api/v1/pcb-ml/models/approve', { modelId: newMlp.modelId, mode: 'shadow', note: 'R05 批准版本 B（旁路）' });
  assert.equal(appB.status, 200);
  assert.equal(appB.data.registry.activeModelId, newMlp.modelId);
  assert.equal(appB.data.registry.previousModelId, newLinear.modelId);

  const rbToA = await postJson('/api/v1/pcb-ml/models/rollback', { note: 'R05 原子回退至版本 A' });
  assert.equal(rbToA.status, 200);
  assert.equal(rbToA.data.registry.activeModelId, newLinear.modelId);
  assert.equal(rbToA.data.registry.runtimeMode, 'shadow');

  // Receipt F: Tamper version A file bytes -> mode switch rejects (409), inference falls back to rules, and rollback from B when A tampered falls back safely to off!
  const appB2 = await postJson('/api/v1/pcb-ml/models/approve', { modelId: newMlp.modelId, mode: 'shadow', note: 'R05 切回 B 后测试 A 篡改保护' });
  assert.equal(appB2.status, 200);
  const linearFull = path.join(VERIFY_DIR, newLinear.artifactPath);
  fs.appendFileSync(linearFull, ' '); // 1-byte tamper on previous version A!
  const rbCorrupted = await postJson('/api/v1/pcb-ml/models/rollback', { note: 'R05 实测回退目标损坏时安全降级 off' });
  assert.equal(rbCorrupted.status, 200);
  assert.equal(rbCorrupted.data.registry.activeModelId, null);
  assert.equal(rbCorrupted.data.registry.runtimeMode, 'off');

  // Also verify tampering active model B blocks mode switch (409) & falls back on inference
  const appB3 = await postJson('/api/v1/pcb-ml/models/approve', { modelId: newMlp.modelId, mode: 'shadow', note: 'R05 激活 B 测试运行期篡改拦截' });
  assert.equal(appB3.status, 200);
  fs.appendFileSync(path.join(VERIFY_DIR, newMlp.artifactPath), ' '); // 1-byte tamper on active B!
  const modeTampered = await postJson('/api/v1/pcb-ml/models/mode', { mode: 'shadow' });
  assert.equal(modeTampered.status, 409);
  const inferTampered = await postJson('/api/v1/pcb-ml/rank-candidates', { candidates: taskCands, boardLayers: 4, ruleVersion: DATASET_RULE_VERSION });
  assert.equal(inferTampered.status, 200);
  assert.equal(inferTampered.data.decision.fallbackUsed, true);
  assert.equal(inferTampered.data.decision.appliedToOrder, false);
  assert.ok(String(inferTampered.data.decision.fallbackReason).includes('摘要不匹配'));

  receipts.lifecycleAndTamperReceipts = {
    approveA: { status: appA.status, activeModelId: appA.data.registry.activeModelId },
    inferA: { fallbackUsed: infA.data.decision.fallbackUsed, modelTop: infA.data.decision.modelTopCandidateId, rulesTop: infA.data.decision.rulesTopCandidateId },
    approveB: { status: appB.status, activeModelId: appB.data.registry.activeModelId, previousModelId: appB.data.registry.previousModelId },
    rollbackToValidA: { status: rbToA.status, activeModelId: rbToA.data.registry.activeModelId, runtimeMode: rbToA.data.registry.runtimeMode },
    rollbackToTamperedA: { status: rbCorrupted.status, activeModelId: rbCorrupted.data.registry.activeModelId, runtimeMode: rbCorrupted.data.registry.runtimeMode, note: rbCorrupted.data.registry.approvalHistory[0]?.note },
    modeSwitchOnTamperedB: { status: modeTampered.status, error: modeTampered.data.error },
    inferOnTamperedB: { fallbackUsed: inferTampered.data.decision.fallbackUsed, fallbackReason: inferTampered.data.decision.fallbackReason },
  };

  // Receipt G: Self-learning isolation — POST /api/v1/learn/epro on a real authorized .epro only produces
  // a pending preview candidate (`previewOnly: true`), unapproved activate returns 403, and formal library is untouched!
  const sourcesPath = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225/local-sources.json');
  const sourcesCfg = JSON.parse(fs.readFileSync(sourcesPath, 'utf8'));
  const sampleRealEpro = (sourcesCfg.sources ?? []).find((x) => x.sourceKind === 'epro' && fs.existsSync(x.sourcePath));
  assert.ok(sampleRealEpro, 'Expected at least one real .epro source in sealed local-sources.json');
  const learnPreview = await postJson('/api/v1/learn/epro', {
    filePath: sampleRealEpro.sourcePath,
    notes: 'R05 自学习待审候选隔离验证（严禁写入正式库）',
  });
  assert.equal(learnPreview.status, 200, `Expected 200 on /api/v1/learn/epro preview, got ${learnPreview.status}`);
  assert.equal(learnPreview.data.previewOnly, true, 'Self-learning must return previewOnly=true');
  assert.ok(learnPreview.data.ticket, 'Self-learning preview must return pending candidate ticket');
  const unapprovedAct = await postJson('/api/v1/learn/activate', {
    ticket: learnPreview.data.ticket,
    approved: false,
  });
  assert.equal(unapprovedAct.status, 403, `Expected 403 on unapproved /api/v1/learn/activate, got ${unapprovedAct.status}`);
  assert.equal(sha256File(FORMAL_LIB), formalShaBefore, 'Formal library changed during self-learning preview!');
  receipts.selfLearningIsolation = {
    sourceProject: path.basename(sampleRealEpro.sourcePath),
    previewStatus: learnPreview.status,
    previewOnly: learnPreview.data.previewOnly,
    ticketIssued: Boolean(learnPreview.data.ticket),
    unapprovedActivateStatus: unapprovedAct.status,
    unapprovedActivateError: unapprovedAct.data.error,
    formalLibUnchangedAfterPreview: sha256File(FORMAL_LIB) === formalShaBefore,
  };
} finally {
  srv.kill('SIGTERM');
}

// 4. Verify formal library & original `.cache/pcb-ml/models/registry.json` byte-for-byte unchanged!
const formalShaAfter = sha256File(FORMAL_LIB);
const origRegShaAfter = sha256File(path.join(ORIG_ML_DIR, 'models/registry.json'));
assert.equal(formalShaAfter, formalShaBefore, 'Formal learned-patterns.json was modified!');
assert.equal(origRegShaAfter, origRegShaBefore, 'Original registry.json was modified!');

const report = {
  verifiedAt: new Date().toISOString(),
  formalLibraryUnchanged: formalShaAfter === formalShaBefore,
  formalLibrarySha256: formalShaAfter,
  originalRegistryUnchanged: origRegShaAfter === origRegShaBefore,
  originalRegistrySha256: origRegShaAfter,
  rootCauseConclusion: {
    schemaConflation: 'train_models.py 此前把不含 artifactSha256 字段的 JSON 内容摘要写入 artifactSha256，与磁盘文件字节摘要混用，导致即使新生成文件的内嵌摘要也不等于磁盘文件字节 SHA-256。',
    inPlaceOverwriteConfirmed: '经 6 份模型文件 createdAt/trainTimeMs 与注册表逐项比对证实：m4-baseline（12:52:39→12:55:25）与 m4-multilayer-v2（14:13:22→14:15:43）均被 scripts/verify-m5-m6-m7.mjs 在同目录重训覆盖，而脚本 finally 仅还原了 registry.json，留下新时间戳与新摘要的磁盘文件。',
  },
  forensicSixTable,
  receipts,
};

const outPath = path.join(VERIFY_DIR, 'r05-integrity-report.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({
  verifiedAt: report.verifiedAt,
  formalLibraryUnchanged: report.formalLibraryUnchanged,
  formalLibrarySha256: report.formalLibrarySha256,
  originalRegistryUnchanged: report.originalRegistryUnchanged,
  legacyRejectionsCount: receipts.legacyMismatchApproveRejections.length,
  legacyFallbackReason: receipts.legacyMismatchInferenceFallback.fallbackReason,
  forceAssistStatus: receipts.unapprovedForceAssistRejected.status,
  versionedTrainingIsolation: receipts.versionedTrainingIsolation,
  lifecycleAndTamperReceipts: receipts.lifecycleAndTamperReceipts,
  selfLearningIsolation: receipts.selfLearningIsolation,
  reportPath: outPath,
}, null, 2));

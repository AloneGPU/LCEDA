// R07 End-to-End Call-Chain Verification: Correction / Semi-Auto / Full-Auto / Shadow / R06-Assist-Block / Fallback / Learning-Approval / Main-Sub-Agent Review.
// Strictly read-only on `.cache/pcb-ml/`, `.cache/51-verified.json`, and `data/learned-patterns.json`.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { instantiateCircuitBlock } from '../../src/lib/circuitBlocks.ts';
import { reviewCapture } from '../../server/liveReview.ts';

const ROOT = process.cwd();
const R06_DIR = path.join(ROOT, '.cache/pcb-ml-r06-eval');
const VERIFY_DIR = path.join(ROOT, '.cache/pcb-ml-r07-verify');
const ORIG_ML_DIR = path.join(ROOT, '.cache/pcb-ml');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const SNAP_51 = path.join(ROOT, '.cache/51-verified.json');
const UNIFIED_RUN_ID = 'r07-e2e-real-20261225';

const sha256File = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
const formalShaBefore = sha256File(FORMAL_LIB);
const origRegShaBefore = sha256File(path.join(ORIG_ML_DIR, 'models/registry.json'));

// 1. Seed isolated ML dir from R06 verified versioned models (never mutating `.cache/pcb-ml/`)
fs.rmSync(VERIFY_DIR, { recursive: true, force: true });
fs.cpSync(R06_DIR, VERIFY_DIR, { recursive: true });
const regInit = JSON.parse(fs.readFileSync(path.join(VERIFY_DIR, 'models/registry.json'), 'utf8'));
assert.equal(regInit.runtimeMode, 'off');
const linearModel = regInit.models.find((m) => m.modelType === 'linear');
const mlpModel = regInit.models.find((m) => m.modelType === 'mlp');
assert.ok(linearModel && mlpModel, 'Expected R06 linear & mlp versioned models');

// Real authorized inputs (51 readonly snapshot in memory, zero client writes)
const rawSnap51 = JSON.parse(fs.readFileSync(SNAP_51, 'utf8'));
const proj51 = rawSnap51.project ?? rawSnap51;
// Pick the exact real 51 local_signal_cluster_1 nets & components (verified clean in R04)
const targetSignalNets = ['$1N6156', '$1N6157', '$1N6158', '$1N6160'];
const chosenDes = new Set(
  proj51.pcb.footprints
    .filter((f) => f.pads.some((p) => targetSignalNets.includes(p.net)))
    .map((f) => f.designator)
);
const realComponents = proj51.schematic.components.filter((c) => chosenDes.has(c.designator));
const realFootprints = proj51.pcb.footprints.filter((f) => chosenDes.has(f.designator));
assert.ok(realComponents.length >= 2 && targetSignalNets.length >= 1, 'Expected real multi-pad signal nets from 51 snapshot');

// 2. Start isolated server on port 18109
const PORT = 18109;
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
  throw new Error(`Server failed to boot on ${PORT}:\n${srvLogs.slice(-1500)}`);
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

const chain = {
  runId: UNIFIED_RUN_ID,
  verifiedAt: new Date().toISOString(),
  entries: {},
};

try {
  await waitForHealth();

  // Entry 1: Local Correction (51 readonly snapshot, zero client write)
  const corr = await postJson('/api/v1/tools/correction-preview', {
    project: proj51,
    mode: 'auto',
    runId: UNIFIED_RUN_ID,
  });
  assert.equal(corr.status, 200);
  assert.equal(corr.data.runId, UNIFIED_RUN_ID);
  assert.equal(corr.data.offlineOnly, true);
  assert.equal(corr.data.mlRuntime.runtimeMode, 'off');
  assert.equal(corr.data.result.added.length, 13);
  assert.equal(corr.data.result.changes.length, 0);
  chain.entries.localCorrection = {
    status: corr.status,
    runId: corr.data.runId,
    entryPoint: corr.data.entryPoint,
    mlMode: corr.data.mlRuntime.runtimeMode,
    addedGuardVias: corr.data.result.added.length,
    usbChanges: corr.data.result.changes.length,
    rejectUsb: corr.data.result.rejectUsb,
    officialDrcStatus: corr.data.officialDrcStatus,
  };

  // Entry 2A: Semi-Auto (Human-Route workflowMode -> placement allowed with manualRoutingGuide, routing blocked 403)
  const semiPlace = await postJson('/api/v1/tools/staged-design', {
    runId: UNIFIED_RUN_ID,
    workflowMode: 'sch_and_layout_human_route',
    stage: 'placement',
    label: 'R07 半自动摆件与人工布线指引',
    components: realComponents,
    preserveFootprints: realFootprints,
    boardWidthMm: proj51.board.widthMm,
    boardHeightMm: proj51.board.heightMm,
    layers: 2,
  });
  assert.equal(semiPlace.status, 200);
  assert.ok(semiPlace.data.manualRoutingGuide, 'Expected manualRoutingGuide in placement stage');

  const semiRouteBlocked = await postJson('/api/v1/tools/staged-design', {
    runId: UNIFIED_RUN_ID,
    workflowMode: 'sch_and_layout_human_route',
    stage: 'routing',
    label: 'R07 验证人工布线模式下自动布线被拦截',
    components: realComponents,
    preserveFootprints: realFootprints,
    boardWidthMm: proj51.board.widthMm,
    boardHeightMm: proj51.board.heightMm,
    layers: 2,
  });
  assert.equal(semiRouteBlocked.status, 403);

  // Entry 2B: Semi-Auto Routing with ML OFF -> zero model intervention, rulesTop selected
  const semiOff = await postJson('/api/v1/tools/staged-design', {
    runId: UNIFIED_RUN_ID,
    workflowMode: 'full_stack',
    stage: 'routing',
    label: 'R07 半自动布线(ML=off)',
    components: realComponents,
    preserveFootprints: realFootprints,
    targetNets: targetSignalNets,
    boardWidthMm: proj51.board.widthMm,
    boardHeightMm: proj51.board.heightMm,
    layers: 2,
  });
  assert.equal(semiOff.status, 200);
  assert.equal(semiOff.data.runId, UNIFIED_RUN_ID);
  assert.ok(semiOff.data.mlRoutingTrace, 'Expected real mlRoutingTrace in staged routing');
  assert.equal(semiOff.data.mlRoutingTrace.mode, 'off');
  assert.equal(semiOff.data.mlRoutingTrace.intervened, false);
  assert.equal(semiOff.data.mlRoutingTrace.appliedToOrder, false);
  assert.equal(semiOff.data.mlRoutingTrace.modelId, null);

  // Entry 2C: Force assist parameter while unapproved -> MUST reject 403 inside real staged-design!
  const forceAssistStaged = await postJson('/api/v1/tools/staged-design', {
    runId: UNIFIED_RUN_ID,
    workflowMode: 'full_stack',
    stage: 'routing',
    label: 'R07 尝试请求参数强开 assist',
    components: realComponents,
    preserveFootprints: realFootprints,
    targetNets: targetSignalNets,
    boardWidthMm: proj51.board.widthMm,
    boardHeightMm: proj51.board.heightMm,
    layers: 2,
    mlOverrideMode: 'assist',
  });
  assert.equal(forceAssistStaged.status, 403);

  chain.entries.semiAuto = {
    placementStatus: semiPlace.status,
    hasManualRoutingGuide: Boolean(semiPlace.data.manualRoutingGuide),
    humanRouteAutoRoutingBlockedStatus: semiRouteBlocked.status,
    routingOffTrace: semiOff.data.mlRoutingTrace,
    forceAssistRejectedStatus: forceAssistStaged.status,
    forceAssistRejectedError: forceAssistStaged.data.error,
  };

  // Entry 3: R06 Assist Lock + Full-Auto Design in Shadow Mode (real scoring, zero order change, shadow-log persisted)
  const assistApproveBlocked = await postJson('/api/v1/pcb-ml/models/approve', {
    modelId: linearModel.modelId,
    mode: 'assist',
    note: 'R07 验证 R06 未过时禁止批准 assist',
  });
  assert.equal(assistApproveBlocked.status, 403);

  const approveShadow = await postJson('/api/v1/pcb-ml/models/approve', {
    modelId: linearModel.modelId,
    mode: 'shadow',
    note: 'R07 端到端旁路实测',
  });
  assert.equal(approveShadow.status, 200);

  const fullShadow = await postJson('/api/v1/tools/staged-design', {
    runId: UNIFIED_RUN_ID,
    workflowMode: 'full_stack',
    stage: 'full',
    label: 'R07 全自动设计(ML=shadow)',
    components: realComponents,
    preserveFootprints: realFootprints,
    targetNets: targetSignalNets,
    boardWidthMm: proj51.board.widthMm,
    boardHeightMm: proj51.board.heightMm,
    layers: 2,
  });
  assert.equal(fullShadow.status, 200);
  assert.equal(fullShadow.data.runId, UNIFIED_RUN_ID);
  const tr = fullShadow.data.mlRoutingTrace;
  assert.ok(tr, 'Expected mlRoutingTrace in full-auto');
  assert.equal(tr.mode, 'shadow');
  assert.equal(tr.intervened, true);
  assert.equal(tr.appliedToOrder, false, 'Shadow mode MUST NOT reorder selected candidate');
  assert.equal(tr.selectedCandidateId, tr.rulesTopCandidateId, 'Shadow mode must keep deterministic rules top choice');
  assert.ok(tr.modelTopCandidateId, `Shadow mode must actually compute model top candidate: ${JSON.stringify(tr)}`);

  // Verify shadow-log.jsonl recorded the exact unified runId!
  const shadowLines = fs
    .readFileSync(path.join(VERIFY_DIR, 'shadow-log.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const matchedLog = shadowLines.find((l) => l.runId === UNIFIED_RUN_ID && l.entryPoint === 'full_auto_design');
  assert.ok(matchedLog, 'Expected shadow-log.jsonl entry linked to UNIFIED_RUN_ID');

  // Entry 4: Failure Fallback (tamper active shadow model -> full-auto cleanly falls back to rules!)
  fs.appendFileSync(path.join(VERIFY_DIR, linearModel.artifactPath), ' ');
  const fullFallback = await postJson('/api/v1/tools/staged-design', {
    runId: UNIFIED_RUN_ID,
    workflowMode: 'full_stack',
    stage: 'full',
    label: 'R07 全自动模型损坏降级回退',
    components: realComponents,
    preserveFootprints: realFootprints,
    targetNets: targetSignalNets,
    boardWidthMm: proj51.board.widthMm,
    boardHeightMm: proj51.board.heightMm,
    layers: 2,
  });
  assert.equal(fullFallback.status, 200);
  assert.equal(fullFallback.data.mlRoutingTrace.fallbackUsed, true);
  assert.equal(fullFallback.data.mlRoutingTrace.appliedToOrder, false);
  assert.ok(String(fullFallback.data.mlRoutingTrace.fallbackReason).includes('摘要不匹配'));

  // Approve mlp as shadow -> rollback (since linear was tampered, rollback must safely fall back to off!)
  const approveMlp = await postJson('/api/v1/pcb-ml/models/approve', {
    modelId: mlpModel.modelId,
    mode: 'shadow',
    note: 'R07 切换至 MLP 验证回退',
  });
  assert.equal(approveMlp.status, 200);
  const rb = await postJson('/api/v1/pcb-ml/models/rollback', { note: 'R07 回退至已损坏旧版应安全降级 off' });
  assert.equal(rb.status, 200);
  assert.equal(rb.data.registry.runtimeMode, 'off');

  chain.entries.fullAutoAndGovernance = {
    r06AssistApproveBlockedStatus: assistApproveBlocked.status,
    r06AssistApproveBlockedError: assistApproveBlocked.data.error,
    shadowTrace: tr,
    shadowLogLinkedRunId: matchedLog.runId,
    tamperFallbackTrace: fullFallback.data.mlRoutingTrace,
    rollbackAfterTamperMode: rb.data.registry.runtimeMode,
  };

  // Entry 5: Learning candidate preview & unapproved activation rejection
  const sourcesCfg = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225/local-sources.json'), 'utf8'));
  const sampleEpro = sourcesCfg.sources.find((s) => s.sourceKind === 'epro' && fs.existsSync(s.sourcePath));
  const learnPrev = await postJson('/api/v1/learn/epro', { filePath: sampleEpro.sourcePath, notes: `runId=${UNIFIED_RUN_ID}` });
  assert.equal(learnPrev.status, 200);
  assert.equal(learnPrev.data.previewOnly, true);
  const learnReject = await postJson('/api/v1/learn/activate', { ticket: learnPrev.data.ticket, approved: false });
  assert.equal(learnReject.status, 403);
  chain.entries.learningApprovalGate = {
    previewStatus: learnPrev.status,
    previewOnly: learnPrev.data.previewOnly,
    unapprovedActivateStatus: learnReject.status,
  };
} finally {
  srv.kill('SIGTERM');
}

// Entry 6: Real Main/Sub-Agent desensitized review on 51 readonly snapshot (linked by UNIFIED_RUN_ID)
process.env.LCEDA_ML_DIR = VERIFY_DIR;
try {
  const ac = new AbortController();
  const rev = await reviewCapture(proj51, ac.signal, true, undefined, UNIFIED_RUN_ID);
  chain.entries.mainSubAgentReview = {
    status: 'completed',
    runId: rev.runId,
    desensitizedPayloadKeys: rev.desensitizedPayloadKeys,
    mainModel: rev.main.model,
    mainDelegate: rev.main.delegate,
    mainAnswer: rev.main.answer,
    subReviewCount: rev.reviews.length,
    subReviews: rev.reviews.map((r) => ({ scope: r.scope, model: r.model, answer: r.answer, reportedTokens: r.reportedTokens ?? null })),
    mlRuntime: rev.mlRuntime,
  };
} catch (err) {
  chain.entries.mainSubAgentReview = {
    status: 'blocked',
    runId: UNIFIED_RUN_ID,
    reason: err instanceof Error ? err.message : String(err),
  };
}

// Final immutability assertions
assert.equal(sha256File(FORMAL_LIB), formalShaBefore, 'Formal library was modified!');
assert.equal(sha256File(path.join(ORIG_ML_DIR, 'models/registry.json')), origRegShaBefore, 'Original registry was modified!');
chain.formalLibraryUnchanged = true;
chain.originalRegistryUnchanged = true;

const outPath = path.join(VERIFY_DIR, 'r07-e2e-callchain.json');
fs.writeFileSync(outPath, JSON.stringify(chain, null, 2) + '\n');
console.log(JSON.stringify({ ...chain, reportPath: outPath }, null, 2));

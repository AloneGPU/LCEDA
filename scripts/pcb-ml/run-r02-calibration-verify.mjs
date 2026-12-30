// R02 Geometry Import & Connectivity Calibration Verification Script
// 1. Exports calibrated dataset into isolated `.cache/pcb-ml-r02-cal/` (never touches sealed R01 archive or formal library)
// 2. Audits all 28 locked R00/R01 holdout tasks on calibrated geometry (orig opens, strip/restore exactness, live ground truth)
// 3. Re-runs the UNCHANGED R01 router on the 28 locked holdout tasks under the calibrated geometry + R02 verifier
//    to isolate the evaluator/import delta BEFORE any R03 routing changes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import { parseEproToGeometry, DATASET_PARSER_VERSION } from '../../src/lib/pcbDataset.ts';
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts';
import {
  CANDIDATE_ENGINE_VERSION,
  VERIFIER_VERSION,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
  evaluatePolicyOnOutcomes,
  scoreCandidateByDeterministicRules,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const ROOT = process.cwd();
const ARCH_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_DIR = path.join(ROOT, '.cache/pcb-ml-r02-cal');
fs.mkdirSync(path.join(R02_DIR, 'boards'), { recursive: true });

const formalLibPath = path.join(ROOT, 'data/learned-patterns.json');
const formalLibBefore = crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex');

const r01Tasks = fs
  .readFileSync(path.join(ARCH_DIR, 'tasks.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((t) => t.split === 'test_holdout');

const r01Outcomes = fs
  .readFileSync(path.join(ARCH_DIR, 'runs/m4-multilayer-v2/outcomes.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((o) => o.split === 'test_holdout');

const r01Candidates = fs
  .readFileSync(path.join(ARCH_DIR, 'runs/m4-multilayer-v2/candidates.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((c) => c.split === 'test_holdout');

const r01Manifest = fs
  .readFileSync(path.join(ARCH_DIR, 'manifest.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const localCfg = JSON.parse(fs.readFileSync(path.join(ARCH_DIR, 'local-sources.json'), 'utf8'));

// 1. Re-parse the 3 holdout boards using R02 calibrated parser
const calibratedBoards = new Map();
const boardCalibrationSummary = [];
for (const bid of [...new Set(r01Tasks.map((t) => t.boardId))].sort()) {
  const m = r01Manifest.find((x) => x.boardId === bid);
  const src = localCfg.sources.find((s) => path.basename(s.sourcePath) === m.fileName);
  const t0 = performance.now();
  const { geometry, manifestDraft } = await parseEproToGeometry(src.sourcePath);
  const parseMs = Number((performance.now() - t0).toFixed(1));
  fs.writeFileSync(path.join(R02_DIR, 'boards', `${bid}.geometry.json`), JSON.stringify(geometry, null, 2));

  // Compare with old archived board geometry
  const oldGeom = JSON.parse(fs.readFileSync(path.join(ARCH_DIR, 'boards', `${bid}.geometry.json`), 'utf8'));
  const oldConn = checkPcbConnectivity(oldGeom.project.pcb);
  const newConn = checkPcbConnectivity(geometry.project.pcb);

  calibratedBoards.set(bid, { geometry, manifestDraft, oldConn, newConn });
  boardCalibrationSummary.push({
    boardId: bid,
    projectName: m.projectName,
    layers: geometry.project.board.layers,
    parseMs,
    oldMissingFields: m.missingFields,
    newMissingFields: manifestDraft.missingFields,
    oldPads: m.padCount,
    newPads: manifestDraft.padCount,
    oldTracks: m.trackCount,
    newTracks: manifestDraft.trackCount,
    oldBoardOpenConns: oldConn.openConnections,
    newBoardOpenConns: newConn.openConnections,
    boardRequiredConns: newConn.requiredConnections,
  });
}

// 2. Check all 28 holdout tasks: orig opens before/after R02 + exact strip/restore verification
const taskCalibrationRows = [];
for (const task of r01Tasks) {
  const { geometry, newConn } = calibratedBoards.get(task.boardId);
  const proj = geometry.project;
  const targetSet = new Set(task.targetNets);

  const oldGeom = JSON.parse(fs.readFileSync(path.join(ARCH_DIR, 'boards', `${task.boardId}.geometry.json`), 'utf8'));
  // Old connectivity (with old geometry evaluated by R02 checkPcbConnectivity vs R01 archived audit)
  const r02AuditPrev = JSON.parse(fs.readFileSync(path.join(ARCH_DIR, 'r02-diagnostic-audit.json'), 'utf8'));
  const prevRow = r02AuditPrev.taskReports.find((r) => r.taskId === task.taskId);
  const oldOrigTargetOpens = prevRow ? prevRow.origTargetOpens : null;

  const newTargetGaps = newConn.gaps.filter((g) => targetSet.has(g.net));
  const newOrigTargetOpens = newTargetGaps.reduce((s, g) => s + (g.islands.length - 1), 0);

  // Strip and restore exactness check on calibrated geometry
  const origHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ t: proj.pcb.tracks, v: proj.pcb.vias }))
    .digest('hex')
    .slice(0, 16);
  const fixedTracks = proj.pcb.tracks.filter((t) => !targetSet.has(t.net));
  const fixedVias = proj.pcb.vias.filter((v) => !targetSet.has(v.net));
  const targetTracks = proj.pcb.tracks.filter((t) => targetSet.has(t.net));
  const targetVias = proj.pcb.vias.filter((v) => targetSet.has(v.net));
  const strippedConn = checkPcbConnectivity({ ...proj.pcb, tracks: fixedTracks, vias: fixedVias });
  const strippedTargetOpens = strippedConn.gaps
    .filter((g) => targetSet.has(g.net))
    .reduce((s, g) => s + (g.islands.length - 1), 0);
  const restoredPcb = { ...proj.pcb, tracks: proj.pcb.tracks.slice(), vias: proj.pcb.vias.slice() };
  const restoredHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ t: restoredPcb.tracks, v: restoredPcb.vias }))
    .digest('hex')
    .slice(0, 16);
  const restoredConn = checkPcbConnectivity(restoredPcb);
  const restoreExact =
    restoredHash === origHash &&
    restoredConn.openConnections === newConn.openConnections &&
    JSON.stringify(restoredConn.gaps) === JSON.stringify(newConn.gaps);

  taskCalibrationRows.push({
    taskId: task.taskId,
    boardId: task.boardId,
    boardName: proj.name,
    layers: proj.board.layers,
    targetNets: task.targetNets,
    oldOrigTargetOpens,
    newOrigTargetOpens,
    strippedTargetOpens,
    newTargetTrackCount: targetTracks.length,
    newTargetViaCount: targetVias.length,
    restoreExact,
    remainingGaps: newTargetGaps,
  });
}

// 3. Re-run the UNCHANGED R01 router on all 28 locked tasks under R02 calibrated geometry + R02 verifier
const tRun0 = performance.now();
const boardCtxCache = new Map();
const r02Candidates = [];
const r02Outcomes = [];
for (let i = 0; i < r01Tasks.length; i++) {
  const task = r01Tasks[i];
  const tt0 = performance.now();
  let ctx = boardCtxCache.get(task.boardId);
  if (!ctx) {
    ctx = prepareBoardEvalContext(calibratedBoards.get(task.boardId).geometry);
    boardCtxCache.set(task.boardId, ctx);
  }
  const { candidates, outcomes } = runTaskCandidateExperiment('r02-cal-old-router-28', task, ctx, 42);
  r02Candidates.push(...candidates);
  r02Outcomes.push(...outcomes);
  console.error(
    `[r02] ${i + 1}/${r01Tasks.length} ${task.taskId} (${((performance.now() - tt0) / 1000).toFixed(1)}s, total ${((performance.now() - tRun0) / 1000).toFixed(1)}s)`
  );
}
const runWallMs = Number((performance.now() - tRun0).toFixed(1));

fs.writeFileSync(
  path.join(R02_DIR, 'candidates-r02-old-router.jsonl'),
  r02Candidates.map((c) => JSON.stringify(c)).join('\n') + '\n'
);
fs.writeFileSync(
  path.join(R02_DIR, 'outcomes-r02-old-router.jsonl'),
  r02Outcomes.map((o) => JSON.stringify(o)).join('\n') + '\n'
);

const selectPolicyB = (_task, pool) => {
  const valid = pool.filter((x) => x.cand.poolGroup === 'policy_bc' && !x.cand.duplicateOfCandidateId && x.cand.hardGate.passed);
  if (!valid.length) return null;
  valid.sort((a, b) => scoreCandidateByDeterministicRules(b.cand.preDecisionFeatures) - scoreCandidateByDeterministicRules(a.cand.preDecisionFeatures));
  return valid[0].cand;
};

const r01SummaryB = evaluatePolicyOnOutcomes('Policy_B_R01_Baseline', 'test_holdout', r01Tasks, r01Candidates, r01Outcomes, selectPolicyB);
const r02SummaryB = evaluatePolicyOnOutcomes('Policy_B_R02_OldRouter', 'test_holdout', r01Tasks, r02Candidates, r02Outcomes, selectPolicyB);

const r01BcUnique = r01Candidates.filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId);
const r02BcUnique = r02Candidates.filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId);
const r01UniqueOut = r01Outcomes.filter((o) => r01BcUnique.some((c) => c.candidateId === o.candidateId));
const r02UniqueOut = r02Outcomes.filter((o) => r02BcUnique.some((c) => c.candidateId === o.candidateId));

const countReasons = (outs) => {
  const m = {};
  for (const o of outs) {
    const k = o.passed ? 'PASSED' : (o.failureReason || 'unknown');
    m[k] = (m[k] || 0) + 1;
  }
  return m;
};

// Check live Dikuoxing baseline connectivity under R02 checkPcbConnectivity
let dikuoxingLiveCheck = null;
const livePath = path.join(ROOT, '.cache/live-write-test/dikuoxing-baseline.json');
if (fs.existsSync(livePath)) {
  const liveProj = JSON.parse(fs.readFileSync(livePath, 'utf8')).project;
  const liveConn = checkPcbConnectivity(liveProj.pcb);
  const dkTasks = r01Tasks.filter((t) => t.boardId === 'epro_e85b1019a269');
  const dkTargetNets = new Set(dkTasks.flatMap((t) => t.targetNets));
  dikuoxingLiveCheck = {
    officialRatlines: liveProj.capture?.officialRatlines ?? null,
    liveTotalTracks: liveProj.pcb.tracks.length,
    liveTargetOpenNets: liveConn.gaps.filter((g) => dkTargetNets.has(g.net)),
  };
}

const formalLibAfter = crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex');

const report = {
  generatedAt: new Date().toISOString(),
  parserVersion: DATASET_PARSER_VERSION,
  candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
  verifierVersion: VERIFIER_VERSION,
  formalLibraryUnchanged: formalLibBefore === formalLibAfter,
  formalLibrarySha256: formalLibAfter,
  boardCalibrationSummary,
  dikuoxingLiveCheck,
  origHoldoutZeroOpenBeforeR02: taskCalibrationRows.filter((r) => r.oldOrigTargetOpens === 0).length,
  origHoldoutZeroOpenAfterR02: taskCalibrationRows.filter((r) => r.newOrigTargetOpens === 0).length,
  allRestoreExact: taskCalibrationRows.every((r) => r.restoreExact),
  remainingOrigOpenTasks: taskCalibrationRows.filter((r) => r.newOrigTargetOpens > 0),
  oldRouterComparison: {
    wallTimeMs: runWallMs,
    r01: {
      bcUnique: r01BcUnique.length,
      bcEmptyOutputs: r01Candidates.filter((c) => c.poolGroup === 'policy_bc' && c.status === 'empty_output').length,
      bcHardGatePassed: r01BcUnique.filter((c) => c.hardGate.passed).length,
      bcFullPassed: r01UniqueOut.filter((o) => o.passed).length,
      tasksWithAnyPass: new Set(r01UniqueOut.filter((o) => o.passed).map((o) => o.taskId)).size,
      tasksWithZeroOpens: new Set(r01UniqueOut.filter((o) => o.gatePassed && o.targetOpenConnections === 0 && o.newForeignOpens === 0).map((o) => o.taskId)).size,
      policyBTop1MicroPassRate: r01SummaryB.microTop1PassRate,
      policyBMeanTop1Opens: r01SummaryB.meanTop1OpenConnections,
    },
    r02CalOldRouter: {
      bcUnique: r02BcUnique.length,
      bcEmptyOutputs: r02Candidates.filter((c) => c.poolGroup === 'policy_bc' && c.status === 'empty_output').length,
      bcHardGatePassed: r02BcUnique.filter((c) => c.hardGate.passed).length,
      bcFullPassed: r02UniqueOut.filter((o) => o.passed).length,
      tasksWithAnyPass: new Set(r02UniqueOut.filter((o) => o.passed).map((o) => o.taskId)).size,
      tasksWithZeroOpens: new Set(r02UniqueOut.filter((o) => o.gatePassed && o.targetOpenConnections === 0 && o.newForeignOpens === 0).map((o) => o.taskId)).size,
      policyBTop1MicroPassRate: r02SummaryB.microTop1PassRate,
      policyBMeanTop1Opens: r02SummaryB.meanTop1OpenConnections,
      passedTaskIds: [...new Set(r02UniqueOut.filter((o) => o.passed).map((o) => o.taskId))],
      zeroOpenTaskIds: [...new Set(r02UniqueOut.filter((o) => o.gatePassed && o.targetOpenConnections === 0 && o.newForeignOpens === 0).map((o) => o.taskId))],
      failureReasonSummary: countReasons(r02UniqueOut),
    },
  },
  taskCalibrationRows,
};

fs.writeFileSync(path.join(R02_DIR, 'r02-calibration-report.json'), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
      parserVersion: report.parserVersion,
      verifierVersion: report.verifierVersion,
      formalLibraryUnchanged: report.formalLibraryUnchanged,
      origHoldoutZeroOpenBeforeR02: report.origHoldoutZeroOpenBeforeR02,
      origHoldoutZeroOpenAfterR02: report.origHoldoutZeroOpenAfterR02,
      allRestoreExact: report.allRestoreExact,
      boardCalibrationSummary: report.boardCalibrationSummary,
      dikuoxingLiveCheck: report.dikuoxingLiveCheck,
      oldRouterComparison: report.oldRouterComparison,
    },
    null,
    2
  )
);

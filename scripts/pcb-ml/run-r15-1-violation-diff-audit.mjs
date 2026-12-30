// R15.1 (Backplane Addendum) — Dual-Evaluator Violation Diff Audit on Identical Geometry.
//
// Evaluates the EXACT SAME candidate geometry under BOTH:
//   1. Frozen R04 evaluator (`diffNewFindings`, exact string `affectedNets.join(',')`)
//   2. R15.1 Structured Violation Diff (`computeStructuredViolationDiff`, per-net `PCB-VIA-LIMIT-01`
//      with real via counts/limits/overages + object/layer/location/count tracking + added/worsened/persistent/resolved/unverified)
//
// Strictly read-only on all archived runs, `edaAnalyzer.ts`, and `data/learned-patterns.json`.
// NEVER blends R15.1 deltas into R15 routing gain!
//
// Usage:
//   node --import tsx scripts/pcb-ml/run-r15-1-violation-diff-audit.mjs --run-dir .cache/pcb-ml-r14-retest --scope 04_05_and_28
//   node --import tsx scripts/pcb-ml/run-r15-1-violation-diff-audit.mjs --run-dir .cache/pcb-ml-r15-full196 --scope full196
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import { runCoDesignAudit } from '../../src/lib/edaAnalyzer.ts';
import {
  CANDIDATE_STRATEGIES,
  VERIFIER_VERSION,
  prepareBoardEvalContext,
} from '../../src/lib/pcbCandidateEval.ts';
import { routePcb } from '../../src/lib/pcbRouter.ts';
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts';
import { computeStructuredViolationDiff, countSignalViasByNet } from '../../src/lib/violationDiff.ts';

setPriorsIsolationMode(true);

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : def;
};
const scope = getArg('--scope', '28'); // '28' | '196'
const outDir = path.resolve(process.cwd(), getArg('--out', '.cache/pcb-ml-r15-1-dual-eval'));
fs.mkdirSync(outDir, { recursive: true });

const ROOT = process.cwd();
const R01_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_BOARDS_DIR = path.join(ROOT, '.cache/pcb-ml-r02-dataset-preview/boards');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const ANALYZER_PATH = path.join(ROOT, 'src/lib/edaAnalyzer.ts');

const sha256Upper = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();
const readJsonl = (fp) =>
  fs
    .readFileSync(fp, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const formalBefore = sha256Upper(FORMAL_LIB);
const analyzerSha = sha256Upper(ANALYZER_PATH);

const allTasks = readJsonl(path.join(R01_DIR, 'tasks.jsonl'));
const tasks = scope === '196' ? allTasks : allTasks.filter((t) => t.split === 'test_holdout');

// Exact copy of frozen R04 diffNewFindings so dual-eval runs on 100% identical AuditFinding[] objects
function frozenFindingBaseKey(f) {
  return `${f.code}::${(f.affectedNets ?? []).slice().sort().join(',')}`;
}
function frozenFindingLocatedKey(f) {
  const base = frozenFindingBaseKey(f);
  if (f.location && typeof f.location.x === 'number' && typeof f.location.y === 'number') {
    const rx = Math.round(f.location.x * 2) / 2;
    const ry = Math.round(f.location.y * 2) / 2;
    return `${base}@${rx},${ry}`;
  }
  const des = (f.affectedDesignators ?? []).slice().sort().join(',');
  return `${base}#${des}`;
}
function frozenDiffNewFindings(baseline, current, severity) {
  const baseLocCounts = new Map();
  const baseNetCounts = new Map();
  for (const f of baseline) {
    if (f.severity !== severity) continue;
    const lk = frozenFindingLocatedKey(f);
    const bk = frozenFindingBaseKey(f);
    baseLocCounts.set(lk, (baseLocCounts.get(lk) ?? 0) + 1);
    baseNetCounts.set(bk, (baseNetCounts.get(bk) ?? 0) + 1);
  }
  const remLoc = new Map(baseLocCounts);
  const remNet = new Map(baseNetCounts);
  const unmatched = [];
  for (const f of current) {
    if (f.severity !== severity) continue;
    const lk = frozenFindingLocatedKey(f);
    const bk = frozenFindingBaseKey(f);
    const lc = remLoc.get(lk) ?? 0;
    if (lc > 0) {
      remLoc.set(lk, lc - 1);
      remNet.set(bk, Math.max(0, (remNet.get(bk) ?? 0) - 1));
    } else {
      unmatched.push(f);
    }
  }
  const added = [];
  for (const f of unmatched) {
    const bk = frozenFindingBaseKey(f);
    const nc = remNet.get(bk) ?? 0;
    const hasCoords = Boolean(f.location && typeof f.location.x === 'number' && typeof f.location.y === 'number');
    if (!hasCoords && nc > 0) {
      remNet.set(bk, nc - 1);
    } else {
      added.push(f);
    }
  }
  return added;
}

function buildLocalAuditSlice(project, targetNetSet, bbox, padMm = 8) {
  const minX = bbox.minX - padMm;
  const maxX = bbox.maxX + padMm;
  const minY = bbox.minY - padMm;
  const maxY = bbox.maxY + padMm;
  const inBox = (x, y) => x >= minX && x <= maxX && y >= minY && y <= maxY;
  const footprints = project.pcb.footprints.filter(
    (fp) => inBox(fp.x, fp.y) || fp.pads.some((p) => p.net && targetNetSet.has(p.net))
  );
  const tracks = project.pcb.tracks.filter(
    (t) => targetNetSet.has(t.net) || t.points.some((p) => inBox(p.x, p.y))
  );
  const vias = project.pcb.vias.filter((v) => targetNetSet.has(v.net) || inBox(v.x, v.y));
  const zones = project.pcb.zones.filter((z) => !(z.x + z.width < minX || z.x > maxX || z.y + z.height < minY || z.y > maxY));
  return { ...project, pcb: { ...project.pcb, footprints, tracks, vias, zones } };
}

const boardCache = new Map();
const getCtx = (boardId) => {
  if (!boardCache.has(boardId)) {
    const geom = JSON.parse(fs.readFileSync(path.join(R02_BOARDS_DIR, `${boardId}.geometry.json`), 'utf8'));
    boardCache.set(boardId, prepareBoardEvalContext(geom));
  }
  return boardCache.get(boardId);
};

const FOCUS_04_05 = new Set([
  'epro_5092405b03f4_local_signal_cluster_7', // 04
  'epro_51217a03ce55_local_signal_cluster_7', // 05
]);

const t0 = performance.now();
const decisionChanges = [];
const focusDetails = [];
const reverseVerificationCases = [];

let oldPoolPass = 0;
let newPoolPass = 0;
let totalCandidatesEvaluated = 0;
let oldCandPassCount = 0;
let newCandPassCount = 0;

for (let ti = 0; ti < tasks.length; ti++) {
  const task = tasks[ti];
  const ctx = getCtx(task.boardId);
  const project = ctx.geometry.project;
  const targetNetSet = new Set(task.targetNets);
  const fixedTracks = project.pcb.tracks.filter((t) => !targetNetSet.has(t.net));
  const fixedVias = project.pcb.vias.filter((v) => !targetNetSet.has(v.net));
  const baselineSlice = ctx.useLocalAuditWindow
    ? buildLocalAuditSlice(project, targetNetSet, task.targetBboxMm)
    : project;
  const baselineFindings = ctx.useLocalAuditWindow
    ? runCoDesignAudit(baselineSlice, null)
    : ctx.originalFindings;
  const baseViasByNet = Object.fromEntries(countSignalViasByNet(baselineSlice));

  let taskOldPassed = false;
  let taskNewPassed = false;

  for (const spec of CANDIDATE_STRATEGIES) {
    totalCandidatesEvaluated++;
    const candidateId = `${task.taskId}__${spec.id}`;
    const routed = routePcb({
      board: project.board,
      footprints: project.pcb.footprints,
      customPads: project.pcb.customPads,
      obstacles: { tracks: fixedTracks, vias: fixedVias },
      onlyNets: task.targetNets,
      netRoles: ctx.netRoles,
      strategy: spec.strategy,
    });
    const candTracks = routed.tracks.map((t, idx) => ({ ...t, id: `cand-${spec.id}-t-${idx}` }));
    const candVias = routed.vias.map((v, idx) => ({ ...v, id: `cand-${spec.id}-v-${idx}` }));
    const mergedProject = {
      ...project,
      pcb: {
        ...project.pcb,
        tracks: [...fixedTracks, ...candTracks],
        vias: [...fixedVias, ...candVias],
      },
    };
    const targetFps = project.pcb.footprints.map((fp) => ({
      ...fp,
      pads: fp.pads.filter((p) => Boolean(p.net && targetNetSet.has(p.net))),
    }));
    const targetCustom = (project.pcb.customPads ?? []).filter((p) => targetNetSet.has(p.net));
    const targetOpen = checkPcbConnectivity({
      footprints: targetFps,
      customPads: targetCustom,
      tracks: candTracks,
      vias: candVias,
      zones: [],
    }).openConnections;

    const candSlice = ctx.useLocalAuditWindow
      ? buildLocalAuditSlice(mergedProject, targetNetSet, task.targetBboxMm)
      : mergedProject;
    const candFindings = runCoDesignAudit(candSlice, null);

    // 1. Old frozen R04 diff
    const oldNewErrs = frozenDiffNewFindings(baselineFindings, candFindings, 'error');
    const oldNewWarns = frozenDiffNewFindings(baselineFindings, candFindings, 'warning');
    const oldPassed = candTracks.length > 0 && targetOpen === 0 && oldNewErrs.length === 0 && oldNewWarns.length === 0;

    // 2. New R15.1 structured diff (identical geometry & identical findings!)
    const structDiff = computeStructuredViolationDiff({
      baselineProject: baselineSlice,
      baselineFindings,
      candidateProject: candSlice,
      candidateFindings: candFindings,
    });
    const newPassed =
      candTracks.length > 0 &&
      targetOpen === 0 &&
      structDiff.blockingErrors.length === 0 &&
      structDiff.blockingWarnings.length === 0;

    if (oldPassed) { oldCandPassCount++; taskOldPassed = true; }
    if (newPassed) { newCandPassCount++; taskNewPassed = true; }

    // Capture real negative / worsened reverse-verification cases!
    const viaAddedOrWorsened = [...structDiff.added, ...structDiff.worsened].filter(
      (e) => e.code === 'PCB-VIA-LIMIT-01'
    );
    if (viaAddedOrWorsened.length > 0 && reverseVerificationCases.length < 15) {
      reverseVerificationCases.push({
        taskId: task.taskId,
        candidateId,
        targetOpen,
        oldPassed,
        newPassed,
        oldWarnCodes: [...new Set(oldNewWarns.map((w) => w.code))],
        structuredViaBlocking: viaAddedOrWorsened,
        verdictConsistent: !newPassed,
      });
    }

    if (FOCUS_04_05.has(task.taskId)) {
      const candViasByNet = Object.fromEntries(countSignalViasByNet(candSlice));
      focusDetails.push({
        taskId: task.taskId,
        candidateId,
        targetOpen,
        oldPassed,
        newPassed,
        oldNewWarnCodes: oldNewWarns.map((w) => ({ code: w.code, nets: w.affectedNets, title: w.title })),
        structuredCounts: structDiff.counts,
        structuredAdded: structDiff.added,
        structuredWorsened: structDiff.worsened,
        structuredPersistent: structDiff.persistent.filter((e) => e.code === 'PCB-VIA-LIMIT-01' || e.code === 'DFM-CROSS-01'),
        structuredResolved: structDiff.resolved,
        structuredUnverified: structDiff.unverified,
        baseTargetNetVias: Object.fromEntries(task.targetNets.map((n) => [n, baseViasByNet[n] ?? 0])),
        candTargetNetVias: Object.fromEntries(task.targetNets.map((n) => [n, candViasByNet[n] ?? 0])),
      });
    }

    if (oldPassed !== newPassed) {
      decisionChanges.push({
        taskId: task.taskId,
        candidateId,
        targetOpen,
        oldPassed,
        newPassed,
        direction: newPassed ? 'FAIL_to_PASS' : 'PASS_to_FAIL',
        oldNewWarnCodes: oldNewWarns.map((w) => ({ code: w.code, nets: w.affectedNets })),
        structuredBlocking: [...structDiff.blockingErrors, ...structDiff.blockingWarnings],
        structuredResolved: structDiff.resolved,
        structuredPersistent: structDiff.persistent.filter((e) => e.code === 'PCB-VIA-LIMIT-01'),
        reason:
          newPassed && oldNewWarns.every((w) => w.code === 'PCB-VIA-LIMIT-01')
            ? `旧整串 diff 因候选减少既有超限网络过孔导致 affectedNets 集合收缩而误报新增 PCB-VIA-LIMIT-01；按网分拆核验无新增/加重超限网络（resolved=${structDiff.resolved.map((r) => r.net).join(',')}）`
            : `oldWarn=${oldNewWarns.map((w) => w.code).join(',')} vs newBlocking=${structDiff.blockingWarnings.map((w) => `${w.code}:${w.status}`).join(',')}`,
      });
    }
  }

  if (taskOldPassed) oldPoolPass++;
  if (taskNewPassed) newPoolPass++;
  if ((ti + 1) % 10 === 0 || ti + 1 === tasks.length) {
    console.log(`[R15.1 scope=${scope}] ${ti + 1}/${tasks.length} | oldPool=${oldPoolPass} newPool=${newPoolPass} changes=${decisionChanges.length}`);
  }
}

const report = {
  verifiedAt: new Date().toISOString(),
  scope,
  note: 'Strictly dual-evaluator comparison on identical candidate geometry. R15.1 evaluator changes are NEVER counted as routing gains.',
  frozenVerifierVersion: VERIFIER_VERSION,
  structuredDiffVersion: 'r15.1-structured-diff-v1',
  edaAnalyzerSha256: analyzerSha,
  formalLibraryUnchanged: sha256Upper(FORMAL_LIB) === formalBefore,
  wallMs: Number((performance.now() - t0).toFixed(1)),
  totalTasks: tasks.length,
  totalCandidatesEvaluated,
  oldFrozenEvaluator: {
    poolPassTasks: oldPoolPass,
    poolPassRatePct: Number(((oldPoolPass / tasks.length) * 100).toFixed(2)),
    candidatePassCount: oldCandPassCount,
  },
  newR15_1StructuredDiff: {
    poolPassTasks: newPoolPass,
    poolPassRatePct: Number(((newPoolPass / tasks.length) * 100).toFixed(2)),
    candidatePassCount: newCandPassCount,
  },
  evaluatorDeltaOnlyNotRoutingGain: {
    poolPassTasksDelta: newPoolPass - oldPoolPass,
    candidatePassDelta: newCandPassCount - oldCandPassCount,
    totalDecisionChanges: decisionChanges.length,
  },
  reverseVerificationNegativeCasesCount: reverseVerificationCases.length,
  reverseVerificationAllBlocked: reverseVerificationCases.every((c) => c.verdictConsistent),
  focus04_05Details: focusDetails,
  decisionChanges,
  reverseVerificationCases,
};

const outPath = path.join(outDir, `r15-1-dual-eval-${scope}.json`);
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
assert.equal(report.formalLibraryUnchanged, true, 'Formal library modified!');
console.log(
  JSON.stringify(
    {
      outPath,
      scope,
      wallMs: report.wallMs,
      oldPoolPass: `${oldPoolPass}/${tasks.length}`,
      newPoolPass: `${newPoolPass}/${tasks.length}`,
      evaluatorDelta: newPoolPass - oldPoolPass,
      decisionChangesCount: decisionChanges.length,
      reverseCases: reverseVerificationCases.length,
      reverseAllBlocked: report.reverseVerificationAllBlocked,
    },
    null,
    2
  )
);

// R03 Controlled One-Factor-At-A-Time Ablation on the 28 Locked Holdout Tasks (Calibrated R02 Geometry)
// Tests:
//   Step 0 (Base): respectBoardRules=false, localRoiGrid=false, padEscapeAndLayerFix=false (R02 old router)
//   Step 1 (+F1):  respectBoardRules=true,  localRoiGrid=false, padEscapeAndLayerFix=false
//   Step 2 (+F2):  respectBoardRules=true,  localRoiGrid=true,  padEscapeAndLayerFix=false
//   Step 3 (+F3):  respectBoardRules=true,  localRoiGrid=true,  padEscapeAndLayerFix=true
// Evaluates S1_rules_default (fixed budget) across all 28 tasks per step, then runs full 6+1 strategy pool on Step 3!
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import { routePcb } from '../../src/lib/pcbRouter.ts';
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts';
import {
  CANDIDATE_BUDGET,
  CANDIDATE_STRATEGIES,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const ROOT = process.cwd();
const ARCH_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_DIR = path.join(ROOT, '.cache/pcb-ml-r02-cal');
const R03_DIR = path.join(ROOT, '.cache/pcb-ml-r03-exp');
fs.mkdirSync(R03_DIR, { recursive: true });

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

const steps = [
  { name: 'F0_Base_OldRouter', flags: { respectBoardRules: false, localRoiGrid: false, padEscapeAndLayerFix: false } },
  { name: 'F1_BoardRulesAndRealLayers', flags: { respectBoardRules: true, localRoiGrid: false, padEscapeAndLayerFix: false } },
  { name: 'F2_PlusLocalFineRoiGrid', flags: { respectBoardRules: true, localRoiGrid: true, padEscapeAndLayerFix: false } },
  { name: 'F3_PlusPadEscapeAndLayerFix', flags: { respectBoardRules: true, localRoiGrid: true, padEscapeAndLayerFix: true } },
];

const ablationResults = [];
for (const st of steps) {
  const t0 = performance.now();
  let emptyOutputs = 0;
  let zeroOpenTasks = 0;
  let totalTargetOpens = 0;
  const zeroOpenByBoard = {};
  const perTask = [];
  const exitAgg = {};

  for (const task of tasks) {
    const ctx = boardCtxCache.get(task.boardId);
    const proj = ctx.geometry.project;
    const targetSet = new Set(task.targetNets);
    const fixedTracks = proj.pcb.tracks.filter((t) => !targetSet.has(t.net));
    const fixedVias = proj.pcb.vias.filter((v) => !targetSet.has(v.net));
    const routed = routePcb({
      board: proj.board,
      footprints: proj.pcb.footprints,
      customPads: proj.pcb.customPads,
      obstacles: { tracks: fixedTracks, vias: fixedVias },
      onlyNets: task.targetNets,
      netRoles: ctx.netRoles,
      strategy: { ...CANDIDATE_STRATEGIES[0].strategy, ...st.flags },
    });
    const isEmpty = routed.tracks.length === 0;
    if (isEmpty) emptyOutputs++;
    const conn = checkPcbConnectivity({
      ...proj.pcb,
      tracks: [...fixedTracks, ...routed.tracks],
      vias: [...fixedVias, ...routed.vias],
    });
    let targetOpens = 0;
    let newForeignOpens = 0;
    for (const g of conn.gaps) {
      const opens = Math.max(0, g.islands.length - 1);
      if (targetSet.has(g.net)) targetOpens += opens;
      else {
        const origOpens = ctx.originalForeignOpenByNet.get(g.net) ?? 0;
        if (opens > origOpens) newForeignOpens += opens - origOpens;
      }
    }
    totalTargetOpens += targetOpens;
    if (!isEmpty && targetOpens === 0 && newForeignOpens === 0) {
      zeroOpenTasks++;
      zeroOpenByBoard[proj.name] = (zeroOpenByBoard[proj.name] || 0) + 1;
    }
    for (const [k, v] of Object.entries(routed.diagnostics?.exitReasonCounts ?? {})) {
      exitAgg[k] = (exitAgg[k] || 0) + v;
    }
    perTask.push({
      taskId: task.taskId,
      board: proj.name,
      tracks: routed.tracks.length,
      vias: routed.vias.length,
      targetOpens,
      newForeignOpens,
      gridStep: routed.diagnostics?.gridStepMm,
      activeLayers: routed.diagnostics?.activeLayers,
      routeTimeMs: routed.diagnostics?.routeTimeMs,
      exitReasons: routed.diagnostics?.exitReasonCounts,
    });
  }
  const wallMs = Number((performance.now() - t0).toFixed(1));
  const summary = {
    step: st.name,
    wallMs,
    emptyOutputs,
    zeroOpenTasks,
    totalTargetOpens,
    meanTargetOpens: Number((totalTargetOpens / tasks.length).toFixed(4)),
    zeroOpenByBoard,
    exitReasonCounts: exitAgg,
    perTask,
  };
  ablationResults.push(summary);
  console.error(
    `[r03-ablation] ${st.name}: ${wallMs}ms, empty=${emptyOutputs}/28, zeroOpen=${zeroOpenTasks}/28, totalOpens=${totalTargetOpens}, byBoard=${JSON.stringify(zeroOpenByBoard)}`
  );
}

fs.writeFileSync(path.join(R03_DIR, 'r03-ablation-s1.json'), JSON.stringify(ablationResults, null, 2));
console.log(
  JSON.stringify(
    ablationResults.map(({ perTask, ...rest }) => rest),
    null,
    2
  )
);

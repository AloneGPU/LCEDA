// R11 Baseline Fingerprint Verification, 28-Task Isolated Reproduction, and 22-Task Deep Per-Net Breakpoint Diagnostic.
// Strictly read-only on `.cache/pcb-ml/`, `.cache/pcb-ml-r01-archive-20261225/`, `.cache/pcb-ml-r04-retest/`, and `data/learned-patterns.json`.
// Outputs ONLY into `.cache/pcb-ml-r11-baseline/`.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts';
import { routePcb } from '../../src/lib/pcbRouter.ts';
import {
  CANDIDATE_ENGINE_VERSION,
  CANDIDATE_STRATEGIES,
  VERIFIER_VERSION,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
} from '../../src/lib/pcbCandidateEval.ts';
import { resolveProjectNetRoles } from '../../src/lib/netRoleResolver.ts';
import { distToSegment } from '../../src/lib/autoLayoutEngine.ts';

setPriorsIsolationMode(true);

const ROOT = process.cwd();
const R01_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const R02_BOARDS_DIR = path.join(ROOT, '.cache/pcb-ml-r02-dataset-preview/boards');
const R04_DIR = path.join(ROOT, '.cache/pcb-ml-r04-retest/full196');
const OUT_DIR = path.join(ROOT, '.cache/pcb-ml-r11-baseline');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const ORIG_REG = path.join(ROOT, '.cache/pcb-ml/models/registry.json');

const args = process.argv.slice(2);
const modeIdx = args.indexOf('--mode');
const mode = modeIdx >= 0 ? args[modeIdx + 1] : 'diag22';

const sha256Upper = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();
const readJsonl = (fp) =>
  fs
    .readFileSync(fp, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));

// 1. Verify R10 locked fingerprints & model off state
const EXPECTED_SHA = {
  tasks: 'D1D1C92605B43F00D351759B1FC32A87E37D7115D702E54EF577C7192098C992',
  r04Candidates: 'D554E573223931CA49BD4B2BFA11100FC871C9A4B3F325FE5C23380B20FD70B4',
  r04Outcomes: 'CF27D869A7ADB6EC073E1AC154ED8003FCDCF7DC698155A50A568700417A556D',
  formalLib: 'E841FE2E533DE6EFF22D9D330299512EA2EDA73949823822466E103A3C0D363F',
};

assert.equal(sha256Upper(path.join(R01_DIR, 'tasks.jsonl')), EXPECTED_SHA.tasks, 'tasks.jsonl SHA mismatch!');
assert.equal(sha256Upper(path.join(R04_DIR, 'candidates.jsonl')), EXPECTED_SHA.r04Candidates, 'r04 candidates SHA mismatch!');
assert.equal(sha256Upper(path.join(R04_DIR, 'outcomes.jsonl')), EXPECTED_SHA.r04Outcomes, 'r04 outcomes SHA mismatch!');
assert.equal(sha256Upper(FORMAL_LIB), EXPECTED_SHA.formalLib, 'formal library SHA mismatch!');
const reg = JSON.parse(fs.readFileSync(ORIG_REG, 'utf8'));
assert.equal(reg.runtimeMode, 'off', 'ML runtimeMode must be off!');

fs.mkdirSync(OUT_DIR, { recursive: true });

const allTasks = readJsonl(path.join(R01_DIR, 'tasks.jsonl'));
const diag28Tasks = allTasks.filter((t) => t.split === 'test_holdout');
assert.equal(diag28Tasks.length, 28, 'Expected 28 fixed diagnostic tasks');

const r04Cands = readJsonl(path.join(R04_DIR, 'candidates.jsonl'));
const r04Outs = readJsonl(path.join(R04_DIR, 'outcomes.jsonl'));
const r04CandById = new Map(r04Cands.map((c) => [c.candidateId, c]));
const r04OutById = new Map(r04Outs.map((o) => [o.candidateId, o]));

const boardCache = new Map();
const loadBoardGeom = (boardId) => {
  if (!boardCache.has(boardId)) {
    const geom = JSON.parse(fs.readFileSync(path.join(R02_BOARDS_DIR, `${boardId}.geometry.json`), 'utf8'));
    boardCache.set(boardId, geom);
  }
  return boardCache.get(boardId);
};

// The exact 22 disconnected tasks ordered 01..22 per R10 table
const TASKS_22_ORDER = [
  { no: '01', taskId: 'epro_51217a03ce55_local_signal_cluster_1', bestStrat: 'S1_rules_default' },
  { no: '02', taskId: 'epro_e85b1019a269_local_signal_cluster_3', bestStrat: 'S1_rules_default' },
  { no: '03', taskId: 'epro_5092405b03f4_local_signal_cluster_10', bestStrat: 'S4_reverse_bottom_bias' },
  { no: '04', taskId: 'epro_5092405b03f4_local_signal_cluster_7', bestStrat: 'S1_rules_default' },
  { no: '05', taskId: 'epro_51217a03ce55_local_signal_cluster_7', bestStrat: 'S1_rules_default' },
  { no: '06', taskId: 'epro_51217a03ce55_usb_diff_group_1', bestStrat: 'S3_long_first_low_via' },
  { no: '07', taskId: 'epro_e85b1019a269_crystal_group_1', bestStrat: 'S1_rules_default' },
  { no: '08', taskId: 'epro_5092405b03f4_local_signal_cluster_12', bestStrat: 'S1_rules_default' },
  { no: '09', taskId: 'epro_5092405b03f4_local_signal_cluster_4', bestStrat: 'S1_rules_default' },
  { no: '10', taskId: 'epro_51217a03ce55_local_signal_cluster_2', bestStrat: 'S4_reverse_bottom_bias' },
  { no: '11', taskId: 'epro_51217a03ce55_local_signal_cluster_3', bestStrat: 'S1_rules_default' },
  { no: '12', taskId: 'epro_51217a03ce55_local_signal_cluster_5', bestStrat: 'S1_rules_default' },
  { no: '13', taskId: 'epro_51217a03ce55_local_signal_cluster_4', bestStrat: 'S1_rules_default' },
  { no: '14', taskId: 'epro_51217a03ce55_local_signal_cluster_8', bestStrat: 'S1_rules_default' },
  { no: '15', taskId: 'epro_51217a03ce55_local_signal_cluster_9', bestStrat: 'S1_rules_default' },
  { no: '16', taskId: 'epro_5092405b03f4_local_signal_cluster_2', bestStrat: 'S4_reverse_bottom_bias' },
  { no: '17', taskId: 'epro_5092405b03f4_local_signal_cluster_8', bestStrat: 'S1_rules_default' },
  { no: '18', taskId: 'epro_5092405b03f4_local_signal_cluster_11', bestStrat: 'S1_rules_default' },
  { no: '19', taskId: 'epro_5092405b03f4_local_signal_cluster_1', bestStrat: 'S4_reverse_bottom_bias' },
  { no: '20', taskId: 'epro_5092405b03f4_local_signal_cluster_3', bestStrat: 'S1_rules_default' },
  { no: '21', taskId: 'epro_5092405b03f4_local_signal_cluster_9', bestStrat: 'S1_rules_default' },
  { no: '22', taskId: 'epro_e85b1019a269_local_signal_cluster_1', bestStrat: 'S1_rules_default' },
];

function padWorld(fp, p) {
  return {
    ref: `${fp.designator}.${p.number}`,
    designator: fp.designator,
    pin: p.number,
    net: p.net || '',
    x: Number((fp.x + p.x).toFixed(4)),
    y: Number((fp.y + p.y).toFixed(4)),
    w: Number(p.width.toFixed(4)),
    h: Number(p.height.toFixed(4)),
    rotation: p.rotation ?? 0,
    shape: p.shape ?? 'rect',
    throughHole: Boolean(p.throughHole),
    layer: p.throughHole ? 'ALL' : (p.layer ?? fp.layer),
  };
}

function inspectNearbyObstacles(pt, net, project, routedTracks, radiusMm = 0.8) {
  const foreignPads = [];
  for (const fp of project.pcb.footprints) {
    for (const p of fp.pads) {
      if (p.net === net) continue;
      const wx = fp.x + p.x, wy = fp.y + p.y;
      const d = Math.hypot(wx - pt.x, wy - pt.y);
      if (d <= radiusMm + Math.hypot(p.width, p.height) / 2) {
        foreignPads.push({
          ref: `${fp.designator}.${p.number}`,
          net: p.net || '',
          layer: p.throughHole ? 'ALL' : (p.layer ?? fp.layer),
          centerDistMm: Number(d.toFixed(3)),
          size: `${p.width.toFixed(2)}x${p.height.toFixed(2)}`,
        });
      }
    }
  }
  foreignPads.sort((a, b) => a.centerDistMm - b.centerDistMm);

  const foreignTracks = [];
  for (const t of project.pcb.tracks) {
    if (t.net === net) continue;
    let minD = Infinity;
    for (let i = 1; i < t.points.length; i++) {
      const d = distToSegment(pt, t.points[i - 1], t.points[i]);
      if (d < minD) minD = d;
    }
    if (minD <= radiusMm + t.widthMm / 2) {
      foreignTracks.push({ net: t.net, layer: t.layer, widthMm: Number(t.widthMm.toFixed(3)), distMm: Number(minD.toFixed(3)) });
    }
  }
  foreignTracks.sort((a, b) => a.distMm - b.distMm);

  const ownTaskRoutedTracks = [];
  for (const t of routedTracks) {
    if (t.net === net) continue;
    let minD = Infinity;
    for (let i = 1; i < t.points.length; i++) {
      const d = distToSegment(pt, t.points[i - 1], t.points[i]);
      if (d < minD) minD = d;
    }
    if (minD <= radiusMm + t.widthMm / 2) {
      ownTaskRoutedTracks.push({ net: t.net, layer: t.layer, widthMm: Number(t.widthMm.toFixed(3)), distMm: Number(minD.toFixed(3)) });
    }
  }

  const foreignVias = [];
  for (const v of project.pcb.vias) {
    if (v.net === net) continue;
    const d = Math.hypot(v.x - pt.x, v.y - pt.y);
    if (d <= radiusMm + v.outerMm / 2) {
      foreignVias.push({ net: v.net, outerMm: Number(v.outerMm.toFixed(3)), distMm: Number(d.toFixed(3)) });
    }
  }
  foreignVias.sort((a, b) => a.distMm - b.distMm);

  return {
    nearestForeignPads: foreignPads.slice(0, 6),
    nearestForeignTracks: foreignTracks.slice(0, 6),
    nearestOwnTaskTracks: ownTaskRoutedTracks.slice(0, 4),
    nearestForeignVias: foreignVias.slice(0, 4),
  };
}

if (mode === 'diag22') {
  const t0 = performance.now();
  const taskMap = new Map(diag28Tasks.map((t) => [t.taskId, t]));
  const stratMap = new Map(CANDIDATE_STRATEGIES.map((s) => [s.id, s]));
  const results = [];

  for (const item of TASKS_22_ORDER) {
    const task = taskMap.get(item.taskId);
    assert.ok(task, `Missing task ${item.taskId}`);
    const geom = loadBoardGeom(task.boardId);
    const project = geom.project;
    const targetNetSet = new Set(task.targetNets);
    const fixedTracks = project.pcb.tracks.filter((t) => !targetNetSet.has(t.net));
    const fixedVias = project.pcb.vias.filter((v) => !targetNetSet.has(v.net));
    const netRoles = resolveProjectNetRoles(project);
    const origConn = checkPcbConnectivity(project.pcb);
    const origOpenByNet = new Map(origConn.gaps.map((g) => [g.net, g.islands.length - 1]));

    const spec = stratMap.get(item.bestStrat);
    const routed = routePcb({
      board: project.board,
      footprints: project.pcb.footprints,
      customPads: project.pcb.customPads,
      obstacles: { tracks: fixedTracks, vias: fixedVias },
      onlyNets: task.targetNets,
      netRoles,
      strategy: spec.strategy,
    });

    // Build pad lookup for this task's nets
    const padsByNet = new Map();
    for (const fp of project.pcb.footprints) {
      for (const p of fp.pads) {
        if (!p.net || !targetNetSet.has(p.net)) continue;
        const arr = padsByNet.get(p.net) ?? [];
        arr.push(padWorld(fp, p));
        padsByNet.set(p.net, arr);
      }
    }

    // Check full-board connectivity on target nets after routing
    const targetFps = project.pcb.footprints.map((fp) => ({
      ...fp,
      pads: fp.pads.filter((p) => p.net && targetNetSet.has(p.net)),
    }));
    const postConn = checkPcbConnectivity({
      footprints: targetFps,
      customPads: (project.pcb.customPads ?? []).filter((p) => targetNetSet.has(p.net)),
      tracks: routed.tracks,
      vias: routed.vias,
      zones: [],
    });

    const disconnectedNets = [];
    for (const gap of postConn.gaps) {
      const netPads = padsByNet.get(gap.net) ?? [];
      const padByRef = new Map(netPads.map((p) => [p.ref, p]));
      const islandsDetail = gap.islands.map((refs) =>
        refs.map((ref) => {
          const pd = padByRef.get(ref);
          return pd
            ? {
                ...pd,
                obstacles: inspectNearbyObstacles(
                  { x: pd.x, y: pd.y },
                  gap.net,
                  { ...project, pcb: { ...project.pcb, tracks: fixedTracks, vias: fixedVias } },
                  routed.tracks,
                  0.8
                ),
              }
            : { ref };
        })
      );
      const netFailures = routed.failures.filter((f) => f.net === gap.net);
      // Compute min distance between islands
      let minIslandDistMm = Infinity;
      for (let i = 0; i < islandsDetail.length; i++) {
        for (let j = i + 1; j < islandsDetail.length; j++) {
          for (const pa of islandsDetail[i]) {
            for (const pb of islandsDetail[j]) {
              if (pa.x !== undefined && pb.x !== undefined) {
                minIslandDistMm = Math.min(minIslandDistMm, Math.hypot(pa.x - pb.x, pa.y - pb.y));
              }
            }
          }
        }
      }
      // Check if original board used tracks/vias on inner layers for this net
      const origNetTracks = project.pcb.tracks.filter((t) => t.net === gap.net);
      const origNetVias = project.pcb.vias.filter((v) => v.net === gap.net);
      const origLayers = [...new Set(origNetTracks.map((t) => t.layer))];
      const origTrackBbox = origNetTracks.length
        ? {
            minX: Number(Math.min(...origNetTracks.flatMap((t) => t.points.map((p) => p.x))).toFixed(2)),
            maxX: Number(Math.max(...origNetTracks.flatMap((t) => t.points.map((p) => p.x))).toFixed(2)),
            minY: Number(Math.min(...origNetTracks.flatMap((t) => t.points.map((p) => p.y))).toFixed(2)),
            maxY: Number(Math.max(...origNetTracks.flatMap((t) => t.points.map((p) => p.y))).toFixed(2)),
          }
        : null;

      disconnectedNets.push({
        net: gap.net,
        role: netRoles.rolesByNet.get(gap.net)?.role ?? 'SIGNAL',
        openCount: gap.islands.length - 1,
        origBoardOpenCount: origOpenByNet.get(gap.net) ?? 0,
        islandCount: gap.islands.length,
        minIslandDistMm: Number.isFinite(minIslandDistMm) ? Number(minIslandDistMm.toFixed(2)) : null,
        origTrackCount: origNetTracks.length,
        origViaCount: origNetVias.length,
        origLayersUsed: origLayers,
        origTrackBbox,
        routedTrackCount: routed.tracks.filter((t) => t.net === gap.net).length,
        routedViaCount: routed.vias.filter((v) => v.net === gap.net).length,
        failureRecords: netFailures.map((f) => ({
          from: f.from,
          to: f.to,
          reason: f.reason,
          sourceAnchors: f.sourceAnchors,
          goalAnchors: f.goalAnchors,
          expandedNodes: f.expandedNodes,
          distMm: Number(Math.hypot(f.source.x - f.target.x, f.source.y - f.target.y).toFixed(2)),
        })),
        islands: islandsDetail,
      });
    }

    const r04BestOut = r04OutById.get(`${item.taskId}__${item.bestStrat}`);
    results.push({
      no: item.no,
      taskId: item.taskId,
      boardId: task.boardId,
      projectName: geom.projectName,
      boardLayers: project.board.layers,
      bestStrat: item.bestStrat,
      r04OpenConnections: r04BestOut?.targetOpenConnections ?? null,
      liveDiagOpenConnections: postConn.openConnections,
      diagnostics: routed.diagnostics,
      disconnectedNets,
    });
  }

  const outPath = path.join(OUT_DIR, 'r11-22tasks-breakpoint-map.json');
  const payload = {
    generatedAt: new Date().toISOString(),
    candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
    verifierVersion: VERIFIER_VERSION,
    wallMs: Number((performance.now() - t0).toFixed(1)),
    fingerprintsVerified: EXPECTED_SHA,
    tasksCount: results.length,
    totalLiveOpens: results.reduce((s, r) => s + r.liveDiagOpenConnections, 0),
    tasks: results,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');

  // Print concise human-readable summary of all 22 tasks!
  for (const r of results) {
    const netStr = r.disconnectedNets
      .map((n) => {
        const rs = [...new Set(n.failureRecords.map((f) => `${f.reason}(srcA=${f.sourceAnchors},dstA=${f.goalAnchors},exp=${f.expandedNodes},d=${f.distMm}mm)`))];
        const islLayers = n.islands.map((isl) => isl.map((p) => `${p.ref}@${p.layer}`).join('+')).join(' | ');
        return `${n.net}[open=${n.openCount},origOpen=${n.origBoardOpenCount},origL=${n.origLayersUsed.join('/')},dist=${n.minIslandDistMm}mm,isl=(${islLayers}),fail=${rs.slice(0, 2).join(';')}]`;
      })
      .join(' ; ');
    console.log(
      `${r.no} ${r.taskId} (${r.boardLayers}L, step=${r.diagnostics.gridStepMm}, actL=${r.diagnostics.activeLayers.join(',')}, open=${r.liveDiagOpenConnections}/${r.r04OpenConnections}) => ${netStr}`
    );
  }
  console.log(`\nSaved 22-task breakpoint map to ${outPath} (${payload.wallMs}ms)`);
} else if (mode === 'repro28') {
  const t0 = performance.now();
  const candsOut = [];
  const outsOut = [];
  const boardCtxCache = new Map();
  let diffCount = 0;
  const diffs = [];

  for (const task of diag28Tasks) {
    if (!boardCtxCache.has(task.boardId)) {
      boardCtxCache.set(task.boardId, prepareBoardEvalContext(loadBoardGeom(task.boardId)));
    }
    const ctx = boardCtxCache.get(task.boardId);
    const { candidates, outcomes } = runTaskCandidateExperiment('r11-baseline-repro-28', task, ctx, 42);
    for (const c of candidates) {
      candsOut.push(c);
      const ref = r04CandById.get(c.candidateId);
      if (!ref || ref.geometryHash !== c.geometryHash || ref.hardGate.passed !== c.hardGate.passed) {
        diffCount++;
        diffs.push({ kind: 'cand', id: c.candidateId, refHash: ref?.geometryHash, newHash: c.geometryHash });
      }
    }
    for (const o of outcomes) {
      outsOut.push(o);
      const ref = r04OutById.get(o.candidateId);
      if (!ref || ref.passed !== o.passed || ref.targetOpenConnections !== o.targetOpenConnections) {
        diffCount++;
        diffs.push({ kind: 'out', id: o.candidateId, refPassed: ref?.passed, newPassed: o.passed, refOpen: ref?.targetOpenConnections, newOpen: o.targetOpenConnections });
      }
    }
  }

  fs.writeFileSync(path.join(OUT_DIR, 'candidates-r11-repro28.jsonl'), candsOut.map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'outcomes-r11-repro28.jsonl'), outsOut.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const reproReport = {
    verifiedAt: new Date().toISOString(),
    runId: 'r11-baseline-repro-28',
    wallMs: Number((performance.now() - t0).toFixed(1)),
    peakRssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
    candidateCount: candsOut.length,
    outcomeCount: outsOut.length,
    diffCount,
    diffs: diffs.slice(0, 20),
    formalLibraryUnchanged: sha256Upper(FORMAL_LIB) === EXPECTED_SHA.formalLib,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'r11-repro28-report.json'), JSON.stringify(reproReport, null, 2) + '\n');
  console.log(JSON.stringify(reproReport, null, 2));
}

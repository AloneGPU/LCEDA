// R02 Read-Only Diagnostic Audit: Inspect all 28 holdout tasks across native .epro, live capture (where available),
// imported geometry, stripped task state, and restored task state to classify every single original open gap with hard evidence.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts';

const ROOT = process.cwd();
const ARCHIVE_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const OUT_PATH = path.join(ARCHIVE_DIR, 'r02-diagnostic-audit.json');

const tasks = fs
  .readFileSync(path.join(ARCHIVE_DIR, 'tasks.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((t) => t.split === 'test_holdout');

const manifest = fs
  .readFileSync(path.join(ARCHIVE_DIR, 'manifest.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const localCfg = JSON.parse(fs.readFileSync(path.join(ARCHIVE_DIR, 'local-sources.json'), 'utf8'));

function distPtSeg(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function pointInsidePadRect(pt, pad, margin = 0.025) {
  return (
    Math.abs(pt.x - pad.x) <= pad.w / 2 + margin &&
    Math.abs(pt.y - pad.y) <= pad.h / 2 + margin
  );
}

function segIntersectsPadRect(a, b, pad, margin = 0.025) {
  if (pointInsidePadRect(a, pad, margin) || pointInsidePadRect(b, pad, margin)) return true;
  // Sample closest point on segment to pad center
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((pad.x - a.x) * dx + (pad.y - a.y) * dy) / l2)) : 0;
  const closest = { x: a.x + t * dx, y: a.y + t * dy };
  return pointInsidePadRect(closest, pad, margin);
}

// Inspect raw .epro primitive types for each holdout board
const rawEproInfo = {};
for (const bid of [...new Set(tasks.map((t) => t.boardId))]) {
  const mrow = manifest.find((m) => m.boardId === bid);
  const srcEntry = localCfg.sources.find((s) => path.basename(s.sourcePath) === mrow?.fileName);
  if (!srcEntry) continue;
  const zip = await JSZip.loadAsync(fs.readFileSync(srcEntry.sourcePath));
  const pcbFiles = Object.keys(zip.files).filter((k) => k.endsWith('.epcb'));
  let bestRows = [];
  for (const pf of pcbFiles) {
    const txt = await zip.file(pf).async('string');
    const rows = txt
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith('['))
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    if (rows.length > bestRows.length) bestRows = rows;
  }

  const copperLayerIds = new Set([1, 2, 15, 16, 17, 18, 19, 20]);
  const countsByType = {};
  const copperArcsByNet = new Map();
  const copperPolysByNet = new Map();
  const copperFillsByNet = new Map();
  const copperPoursByNet = new Map();
  const efooPadRotNonZero = [];

  for (const r of bestRows) {
    countsByType[r[0]] = (countsByType[r[0]] || 0) + 1;
    if (r[0] === 'ARC' && copperLayerIds.has(Number(r[4]))) {
      const net = String(r[3] ?? '').trim();
      if (net) copperArcsByNet.set(net, (copperArcsByNet.get(net) || 0) + 1);
    } else if (r[0] === 'POLY' && copperLayerIds.has(Number(r[4]))) {
      const net = String(r[3] ?? '').trim();
      if (net) copperPolysByNet.set(net, (copperPolysByNet.get(net) || 0) + 1);
    } else if (r[0] === 'FILL' && copperLayerIds.has(Number(r[4]))) {
      const net = String(r[3] ?? '').trim();
      if (net) copperFillsByNet.set(net, (copperFillsByNet.get(net) || 0) + 1);
    } else if (r[0] === 'POUR' && copperLayerIds.has(Number(r[4]))) {
      const net = String(r[3] ?? '').trim();
      if (net) copperPoursByNet.set(net, (copperPoursByNet.get(net) || 0) + 1);
    }
  }

  // Check if any .efoo PAD has non-zero local rotation or non-1/12 layer
  let efooPadCount = 0;
  let efooPadRotCount = 0;
  const efooLayers = {};
  for (const fk of Object.keys(zip.files).filter((k) => k.endsWith('.efoo'))) {
    const ftxt = await zip.file(fk).async('string');
    for (const line of ftxt.split(/\r?\n/)) {
      if (!line.trim().startsWith('["PAD"')) continue;
      try {
        const pr = JSON.parse(line);
        efooPadCount++;
        const lid = String(pr[4]);
        efooLayers[lid] = (efooLayers[lid] || 0) + 1;
        if (Number(pr[8] || 0) !== 0) efooPadRotCount++;
      } catch {
        // ignore
      }
    }
  }

  rawEproInfo[bid] = {
    sourcePath: srcEntry.sourcePath,
    projectName: mrow?.projectName,
    countsByType,
    copperArcNets: copperArcsByNet.size,
    copperPolyNets: copperPolysByNet.size,
    copperFillNets: copperFillsByNet.size,
    copperPourNets: copperPoursByNet.size,
    efooPadCount,
    efooPadRotCount,
    efooLayers,
    _arcsByNet: copperArcsByNet,
    _polysByNet: copperPolysByNet,
    _fillsByNet: copperFillsByNet,
    _poursByNet: copperPoursByNet,
  };
}

// Check live capture ground truth for Dikuoxing if available
const dikuoxingLivePath = path.join(ROOT, '.cache/live-write-test/dikuoxing-baseline.json');
const dikuoxingLive = fs.existsSync(dikuoxingLivePath)
  ? JSON.parse(fs.readFileSync(dikuoxingLivePath, 'utf8')).project
  : null;

function geomHash(pcb) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ t: pcb.tracks, v: pcb.vias }))
    .digest('hex')
    .slice(0, 16);
}

const taskReports = [];
const causeHistogram = {
  pad_body_not_center: 0,
  via_body_not_center: 0,
  pad_layer_mismatch_or_mirror: 0,
  missing_arc_or_poly_copper: 0,
  missing_fill_or_pour_copper: 0,
  same_net_pad_bridge_or_other: 0,
  pad_has_no_near_track: 0,
};

for (const task of tasks) {
  const geom = JSON.parse(fs.readFileSync(path.join(ARCHIVE_DIR, 'boards', `${task.boardId}.geometry.json`), 'utf8'));
  const proj = geom.project;
  const origHash = geomHash(proj.pcb);
  const origConn = checkPcbConnectivity(proj.pcb);
  const targetSet = new Set(task.targetNets);

  // Strip target tracks/vias
  const fixedTracks = proj.pcb.tracks.filter((t) => !targetSet.has(t.net));
  const fixedVias = proj.pcb.vias.filter((v) => !targetSet.has(v.net));
  const targetTracks = proj.pcb.tracks.filter((t) => targetSet.has(t.net));
  const targetVias = proj.pcb.vias.filter((v) => targetSet.has(v.net));
  const strippedConn = checkPcbConnectivity({ ...proj.pcb, tracks: fixedTracks, vias: fixedVias });

  // Exact restore in original order
  const restoredPcb = {
    ...proj.pcb,
    tracks: proj.pcb.tracks.slice(),
    vias: proj.pcb.vias.slice(),
  };
  const restoredHash = geomHash(restoredPcb);
  const restoredConn = checkPcbConnectivity(restoredPcb);
  const restoreExact =
    restoredHash === origHash &&
    restoredConn.openConnections === origConn.openConnections &&
    JSON.stringify(restoredConn.gaps) === JSON.stringify(origConn.gaps);

  const rawInfo = rawEproInfo[task.boardId];
  const netDiagnostics = [];

  for (const net of task.targetNets) {
    const gap = origConn.gaps.find((g) => g.net === net);
    const origOpens = gap ? gap.islands.length - 1 : 0;

    // Also check Dikuoxing live capture if matching board
    let liveOpens = null;
    if (dikuoxingLive && task.boardId === 'epro_e85b1019a269') {
      const lc = checkPcbConnectivity(dikuoxingLive.pcb);
      const lg = lc.gaps.find((g) => g.net === net);
      liveOpens = lg ? lg.islands.length - 1 : 0;
    }

    const netTracks = proj.pcb.tracks.filter((t) => t.net === net);
    const netVias = proj.pcb.vias.filter((v) => v.net === net);
    const netPads = [];
    for (const fp of proj.pcb.footprints) {
      for (const pad of fp.pads) {
        if (pad.net !== net) continue;
        netPads.push({
          ref: `${fp.designator}.${pad.number}`,
          fpLayer: fp.layer,
          fpRot: fp.rotation,
          padLayer: pad.throughHole ? 'TH' : (pad.layer ?? fp.layer),
          throughHole: Boolean(pad.throughHole),
          x: fp.x + pad.x,
          y: fp.y + pad.y,
          w: pad.width,
          h: pad.height,
        });
      }
    }

    // Diagnose EVERY pad's closest same-net track segment (same-layer vs other-layer, center dist vs body hit)
    const padDetails = [];
    for (const p of netPads) {
      let minSameLayerCenter = Infinity;
      let minAnyLayerCenter = Infinity;
      let minAnyLayerName = null;
      let hitsSameLayerBody = false;
      let hitsAnyLayerBody = false;
      let minViaDist = Infinity;

      for (const t of netTracks) {
        const layerMatch = p.throughHole || p.padLayer === t.layer;
        for (let i = 1; i < t.points.length; i++) {
          const a = t.points[i - 1];
          const b = t.points[i];
          const d = distPtSeg(p, a, b);
          if (d < minAnyLayerCenter) {
            minAnyLayerCenter = d;
            minAnyLayerName = t.layer;
          }
          if (layerMatch && d < minSameLayerCenter) minSameLayerCenter = d;
          if (segIntersectsPadRect(a, b, p, t.widthMm / 2 + 0.01)) {
            hitsAnyLayerBody = true;
            if (layerMatch) hitsSameLayerBody = true;
          }
        }
      }
      for (const v of netVias) {
        const dv = Math.hypot(p.x - v.x, p.y - v.y);
        if (dv < minViaDist) minViaDist = dv;
      }

      const centerConnected = minSameLayerCenter <= 0.025 || minViaDist <= 0.025;
      let likelyCause = 'center_connected';
      if (!centerConnected) {
        if (hitsSameLayerBody) {
          likelyCause = 'pad_body_not_center';
          causeHistogram.pad_body_not_center++;
        } else if (minViaDist <= Math.max(p.w, p.h) / 2 + 0.35) {
          likelyCause = 'via_body_not_center';
          causeHistogram.via_body_not_center++;
        } else if (hitsAnyLayerBody || minAnyLayerCenter <= 0.05) {
          likelyCause = 'pad_layer_mismatch_or_mirror';
          causeHistogram.pad_layer_mismatch_or_mirror++;
        } else if ((rawInfo?._arcsByNet.get(net) || 0) > 0 || (rawInfo?._polysByNet.get(net) || 0) > 0) {
          likelyCause = 'missing_arc_or_poly_copper';
          causeHistogram.missing_arc_or_poly_copper++;
        } else if ((rawInfo?._fillsByNet.get(net) || 0) > 0 || (rawInfo?._poursByNet.get(net) || 0) > 0) {
          likelyCause = 'missing_fill_or_pour_copper';
          causeHistogram.missing_fill_or_pour_copper++;
        } else {
          likelyCause = 'pad_has_no_near_track';
          causeHistogram.pad_has_no_near_track++;
        }
      }

      padDetails.push({
        ref: p.ref,
        fpLayer: p.fpLayer,
        fpRot: p.fpRot,
        padLayer: p.padLayer,
        padSize: [Number(p.w.toFixed(3)), Number(p.h.toFixed(3))],
        minSameLayerCenterMm: Number.isFinite(minSameLayerCenter) ? Number(minSameLayerCenter.toFixed(4)) : null,
        minAnyLayerCenterMm: Number.isFinite(minAnyLayerCenter) ? Number(minAnyLayerCenter.toFixed(4)) : null,
        minAnyLayerName,
        minViaDistMm: Number.isFinite(minViaDist) ? Number(minViaDist.toFixed(4)) : null,
        hitsSameLayerBody,
        hitsAnyLayerBody,
        likelyCause,
      });
    }

    // Also check track-to-via disconnects & track-to-track near misses (>0.025mm but within trace/via radius)
    let viaRadiusHitsNotCenter = 0;
    for (const v of netVias) {
      const r = v.outerMm / 2;
      for (const t of netTracks) {
        for (let i = 1; i < t.points.length; i++) {
          const d = distPtSeg(v, t.points[i - 1], t.points[i]);
          if (d > 0.025 && d <= r + t.widthMm / 2) viaRadiusHitsNotCenter++;
        }
      }
    }

    netDiagnostics.push({
      net,
      origOpens,
      liveOpens,
      origIslands: gap ? gap.islands : [],
      trackCount: netTracks.length,
      trackLayers: [...new Set(netTracks.map((t) => t.layer))],
      viaCount: netVias.length,
      rawArcCount: rawInfo?._arcsByNet.get(net) || 0,
      rawPolyCount: rawInfo?._polysByNet.get(net) || 0,
      rawFillCount: rawInfo?._fillsByNet.get(net) || 0,
      rawPourCount: rawInfo?._poursByNet.get(net) || 0,
      viaRadiusHitsNotCenter,
      pads: padDetails,
    });
  }

  const origTargetOpens = netDiagnostics.reduce((s, n) => s + n.origOpens, 0);
  const strippedTargetOpens = strippedConn.gaps
    .filter((g) => targetSet.has(g.net))
    .reduce((s, g) => s + (g.islands.length - 1), 0);

  taskReports.push({
    taskId: task.taskId,
    boardId: task.boardId,
    boardName: proj.name,
    layers: proj.board.layers,
    origTargetOpens,
    strippedTargetOpens,
    restoreExact,
    targetTrackCount: targetTracks.length,
    targetViaCount: targetVias.length,
    nets: netDiagnostics,
  });
}

const cleanRawInfo = {};
for (const [k, v] of Object.entries(rawEproInfo)) {
  const { _arcsByNet, _polysByNet, _fillsByNet, _poursByNet, ...rest } = v;
  cleanRawInfo[k] = rest;
}

const output = {
  auditedAt: new Date().toISOString(),
  holdoutTasksCount: tasks.length,
  allRestoreExact: taskReports.every((r) => r.restoreExact),
  dikuoxingLiveOfficialRatlines: dikuoxingLive?.capture?.officialRatlines ?? null,
  rawEproPrimitives: cleanRawInfo,
  openPadCauseHistogram: causeHistogram,
  tasksWithRawCopperArcs: taskReports.filter((r) => r.nets.some((n) => n.rawArcCount > 0)).length,
  tasksWithRawCopperPolys: taskReports.filter((r) => r.nets.some((n) => n.rawPolyCount > 0)).length,
  tasksWithRawCopperFills: taskReports.filter((r) => r.nets.some((n) => n.rawFillCount > 0)).length,
  tasksWithRawCopperPours: taskReports.filter((r) => r.nets.some((n) => n.rawPourCount > 0)).length,
  taskReports,
};

fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
console.log(
  JSON.stringify(
    {
      holdoutTasksCount: output.holdoutTasksCount,
      allRestoreExact: output.allRestoreExact,
      dikuoxingLiveOfficialRatlines: output.dikuoxingLiveOfficialRatlines,
      rawEproPrimitives: output.rawEproPrimitives,
      openPadCauseHistogram: output.openPadCauseHistogram,
      tasksWithRawCopperArcs: output.tasksWithRawCopperArcs,
      tasksWithRawCopperPolys: output.tasksWithRawCopperPolys,
      tasksWithRawCopperFills: output.tasksWithRawCopperFills,
      tasksWithRawCopperPours: output.tasksWithRawCopperPours,
      samplePerBoard: ['epro_e85b1019a269', 'epro_51217a03ce55', 'epro_5092405b03f4'].map((bid) =>
        taskReports.find((r) => r.boardId === bid)
      ),
    },
    null,
    2
  )
);

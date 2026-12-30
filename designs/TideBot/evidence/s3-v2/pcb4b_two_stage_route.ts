import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';
import { comparePadNets, readPcbGeometryScript, type NativePcb } from '../../../../src/lib/livePcbRouting.ts';
import { routePcb } from '../../../../src/lib/pcbRouter.ts';
import { resolveProjectNetRoles } from '../../../../src/lib/netRoleResolver.ts';
import type { EdaProject, PcbFootprint, PcbTrack, PcbVia } from '../../../../src/types/eda.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const MM_PER_MIL = 0.0254;

function countCrossings(tracks: PcbTrack[]): number {
  const segs: Array<{ net: string; layer: string; a: { x: number; y: number }; b: { x: number; y: number } }> = [];
  for (const t of tracks) {
    for (let i = 1; i < t.points.length; i++) {
      segs.push({ net: t.net, layer: t.layer, a: t.points[i - 1], b: t.points[i] });
    }
  }
  const orient = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const hit = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }) =>
    orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (segs[i].layer !== segs[j].layer || segs[i].net === segs[j].net) continue;
      if (hit(segs[i].a, segs[i].b, segs[j].a, segs[j].b)) n++;
    }
  }
  return n;
}

// 1. Shift F1 right to (34.0, 4.5), try importChanges to refresh J2's layer 48, clear old lines/vias
const prep = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
// Already prepped/cleared on previous run; only clear if anything remains
const grp = await eda.pcb_Document.beginCommandGroup('微调F1并清空旧布线准备两阶段重布');
if (!grp?.groupId) throw Error('no group');
let cleared = { lines: 0, vias: 0 };
try {
  const comps = await eda.pcb_PrimitiveComponent.getAll();
  const f1 = comps.find(c => c.getState_Designator() === 'F1');
  if (f1) await eda.pcb_PrimitiveComponent.modify(f1.getState_PrimitiveId(), { x: Math.round(34.0 / 0.0254), y: Math.round(4.5 / 0.0254), rotation: 0, layer: 1 });
  const j2 = comps.find(c => c.getState_Designator() === 'J2');
  if (j2) await eda.pcb_PrimitiveComponent.modify(j2.getState_PrimitiveId(), { x: Math.round(25.0 / 0.0254), y: Math.round(48.0 / 0.0254), rotation: 0, layer: 1 });
  for (const l of (await eda.pcb_PrimitiveLine.getAll())) {
    if ([1, 2].includes(l.getState_Layer())) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      cleared.lines++;
    }
  }
  for (const v of (await eda.pcb_PrimitiveVia.getAll())) {
    await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
    cleared.vias++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}
const saved = await eda.pcb_Document.save();
return { cleared, saved };
`;
const prepRes = await invokeScript(prep, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!prepRes.ok) {
  console.error('PREP FAILED:', prepRes);
  process.exit(1);
}
console.log('PREP OK:', prepRes.value);

// 2. Capture live PCB1
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.16, minDrillMm: 0.3 },
  }),
});
const project = (await capResp.json()).project as EdaProject;
fs.writeFileSync(path.join(OUT_DIR, 'pre-route-capture.json'), JSON.stringify(project, null, 2), 'utf8');

const reader = readPcbGeometryScript(PCB_ID);
const read = await invokeScript(reader + 'return await readBoard();', { sessionId: SESSION_ID, mutating: false });
const native = read.value as NativePcb;
const mismatches = comparePadNets(native, project);
if (mismatches.length) {
  console.error('PAD MISMATCHES:', mismatches);
  process.exit(1);
}

const x0Mil = Math.min(...native.outline.map((p) => p.x));
const y0Mil = Math.min(...native.outline.map((p) => p.y));
const extraBlockers = [
  { number: 'ANT_BLK', net: '__ANT_KEEPOUT__', x: x0Mil + 3.6 / MM_PER_MIL, y: y0Mil + 29.0 / MM_PER_MIL, width: 6.4 / MM_PER_MIL, height: 17.6 / MM_PER_MIL, layer: 12, hole: true, shape: 'rect' as const },
  { number: 'J1_SL1', net: '__J1_SLOT__', x: x0Mil + 22.1 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.4 / MM_PER_MIL, height: 1.4 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
  { number: 'J1_SL2', net: '__J1_SLOT__', x: x0Mil + 27.9 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.4 / MM_PER_MIL, height: 1.4 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
];
const normOutline = native.outline.map((p) => ({ x: (p.x - x0Mil) * MM_PER_MIL, y: (p.y - y0Mil) * MM_PER_MIL }));
const normBoard = {
  ...project.board,
  minTraceMm: 0.127,
  minSpaceMm: 0.16,
  minDrillMm: 0.3,
  outline: normOutline,
  widthMm: Math.max(...normOutline.map((p) => p.x)),
  heightMm: Math.max(...normOutline.map((p) => p.y)),
};
const normFootprints: PcbFootprint[] = [...native.pads, ...extraBlockers].map((p, i) => ({
  id: 'pad-' + i,
  designator: p.ref ?? 'Pad' + i,
  name: p.number,
  package: '',
  x: (p.x - x0Mil) * MM_PER_MIL,
  y: (p.y - y0Mil) * MM_PER_MIL,
  width: p.width * MM_PER_MIL,
  height: p.height * MM_PER_MIL,
  rotation: 0,
  layer: p.layer === 2 ? 'BOTTOM' : 'TOP',
  pads: [{
    number: p.number,
    net: p.net,
    x: 0,
    y: 0,
    width: p.width * MM_PER_MIL,
    height: p.height * MM_PER_MIL,
    shape: p.shape ?? 'rect',
    throughHole: p.hole,
  }],
}));
const netRoles = resolveProjectNetRoles(project);

// STAGE 1: Fast full-board coarse grid (0.25mm, minSpace 0.16mm, short_first)
const t1 = Date.now();
const s1 = routePcb({
  board: normBoard,
  footprints: normFootprints,
  netRoles,
  strategy: {
    gridStepMm: 0.25,
    maxSearchNodes: 50000,
    maxRetryPasses: 4,
    maxPowerPasses: 3,
    maxRepairPasses: 6,
    netOrder: 'short_first',
  },
});
console.log('STAGE 1:', {
  sec: ((Date.now() - t1) / 1000).toFixed(1),
  tracks: s1.tracks.length,
  vias: s1.vias.length,
  open: s1.connectivity.openConnections,
  gaps: s1.connectivity.gaps.map((g) => `${g.net}(${g.islands.length})`),
  crossings: countCrossings(s1.tracks),
});

let curTracks: PcbTrack[] = [...s1.tracks];
let curVias: PcbVia[] = [...s1.vias];

// STAGE 2: Local 0.125mm fine-grid incremental routing for each remaining non-GND open net
// Try both normal order AND ripping GND (since Step 4 solid Top+Bottom GND pours connect GND!)
const openNonGnd = s1.connectivity.gaps.filter((g) => g.net !== 'GND').map((g) => ({ net: g.net, open: Math.max(0, g.islands.length - 1) }));
const stage2Log: Array<Record<string, unknown>> = [];
if (openNonGnd.length > 0) {
  // First try routing ALL open non-GND nets TOGETHER via onlyNets with current obstacles (including other non-GND tracks)
  const targetSet = new Set(openNonGnd.map((x) => x.net));
  const otherTracks = curTracks.filter((t) => !targetSet.has(t.net));
  const otherVias = curVias.filter((v) => !targetSet.has(v.net));
  const t2 = Date.now();
  const s2 = routePcb({
    board: normBoard,
    footprints: normFootprints,
    obstacles: { tracks: otherTracks, vias: otherVias },
    onlyNets: [...targetSet],
    netRoles,
    strategy: {
      gridStepMm: 0.125,
      localRoiGrid: true,
      cleanDfmGeometry: true,
      maxSearchNodes: 80000,
      maxRetryPasses: 4,
      maxRepairPasses: 6,
    },
  });
  const oldOpenSum = openNonGnd.reduce((s, x) => s + x.open, 0);
  const newOpenSum = s2.connectivity.gaps
    .filter((g) => targetSet.has(g.net))
    .reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
  const candTracks = [...otherTracks, ...s2.tracks];
  const candCross = countCrossings(candTracks);
  const accepted = s2.tracks.length > 0 && newOpenSum < oldOpenSum && candCross === 0;
  if (accepted) {
    curTracks = candTracks;
    curVias = [...otherVias, ...s2.vias];
  }
  stage2Log.push({ mode: 'onlyNets_keep_gnd', sec: ((Date.now() - t2) / 1000).toFixed(1), oldOpenSum, newOpenSum, candCross, accepted });

  // Also test high-fanout/long-first full reroute WITHOUT choking GND tracks if still open!
  if (newOpenSum > 0) {
    const nonGndFootprints = normFootprints.map((fp) => ({
      ...fp,
      pads: fp.pads.map((p) => (p.net === 'GND' ? { ...p, net: '' } : p)),
    }));
    const t3 = Date.now();
    const s3 = routePcb({
      board: normBoard,
      footprints: nonGndFootprints,
      netRoles,
      strategy: {
        gridStepMm: 0.25,
        maxSearchNodes: 55000,
        maxRetryPasses: 5,
        maxPowerPasses: 4,
        maxRepairPasses: 8,
        netOrder: 'short_first',
      },
    });
    const s3Cross = countCrossings(s3.tracks);
    const s3NonGndOpen = s3.connectivity.gaps
      .filter((g) => g.net !== 'GND' && g.net !== '')
      .reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
    // Keep s3 if it achieves FEWER non-GND open connections with zero crossings! (GND is connected by Step 4 dual-layer pours + stitching vias!)
    const s3Accepted = s3Cross === 0 && s3NonGndOpen < (accepted ? newOpenSum : oldOpenSum);
    stage2Log.push({
      mode: 'signal_only_gnd_by_pour',
      sec: ((Date.now() - t3) / 1000).toFixed(1),
      s3Tracks: s3.tracks.length,
      s3Vias: s3.vias.length,
      s3NonGndOpen,
      s3Cross,
      s3Gaps: s3.connectivity.gaps.map((g) => `${g.net}(${g.islands.length})`),
      accepted: s3Accepted,
    });
    if (s3Accepted) {
      curTracks = [...s3.tracks];
      curVias = [...s3.vias];
    }
  }
}
console.log('STAGE 2:', stage2Log);

// Check final antenna & crossing counts
let antHits = 0;
const x0Mm = x0Mil * MM_PER_MIL, y0Mm = y0Mil * MM_PER_MIL;
for (const t of curTracks) {
  for (let i = 1; i < t.points.length; i++) {
    const ax = x0Mm + t.points[i - 1].x, ay = y0Mm + t.points[i - 1].y;
    const bx = x0Mm + t.points[i].x, by = y0Mm + t.points[i].y;
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const px = ax + u * (bx - ax), py = ay + u * (by - ay);
      if (px >= 0.0 && px <= 7.4 && py >= 19.8 && py <= 38.2) { antHits++; break; }
    }
  }
}
const finalCrossings = countCrossings(curTracks);

// Recompute connectivity accurately via checkPcbConnectivity
const { checkPcbConnectivity } = await import('../../../../src/lib/pcbConnectivity.ts');
const finalConn = checkPcbConnectivity({ footprints: normFootprints, tracks: curTracks, vias: curVias });
const finalNonGndOpen = finalConn.gaps
  .filter((g) => g.net !== 'GND')
  .reduce((sum, g) => sum + Math.max(0, g.islands.length - 1), 0);

console.log('FINAL PLAN:', {
  tracks: curTracks.length,
  vias: curVias.length,
  crossings: finalCrossings,
  antHits,
  openTotal: finalConn.openConnections,
  nonGndOpen: finalNonGndOpen,
  gaps: finalConn.gaps.map((g) => ({ net: g.net, islands: g.islands })),
});

fs.writeFileSync(path.join(OUT_DIR, 'pcb4b-plan.json'), JSON.stringify({
  stage1Summary: { open: s1.connectivity.openConnections, gaps: s1.connectivity.gaps },
  stage2Log,
  finalCrossings,
  antHits,
  finalConn,
  tracks: curTracks,
  vias: curVias,
  x0: x0Mil,
  y0: y0Mil,
}, null, 2), 'utf8');

// Write tracks & vias to PCB1 transactionally (even if 1-2 nets need manual surgical patch in pcb4c, save clean zero-crossing base!)
const write = await invokeScript(reader + `
const tracks = ${JSON.stringify(curTracks)};
const vias = ${JSON.stringify(curVias)};
const x0 = ${JSON.stringify(x0Mil)};
const y0 = ${JSON.stringify(y0Mil)};
const grp = await eda.pcb_Document.beginCommandGroup('TideBot S3-v2 两阶段本地 A* 无交叉布线');
if (!grp?.groupId) throw Error('no group');
const x = p => x0 + p.x / 0.0254;
const y = p => y0 + p.y / 0.0254;
let segCount = 0, viaCount = 0;
try {
  for (const t of tracks) {
    if (!['TOP', 'BOTTOM'].includes(t.layer)) continue;
    for (let i = 1; i < t.points.length; i++) {
      const a = t.points[i - 1], b = t.points[i];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.005) continue;
      await eda.pcb_PrimitiveLine.create(t.net, t.layer === 'TOP' ? 1 : 2, x(a), y(a), x(b), y(b), t.widthMm / 0.0254, false);
      segCount++;
    }
  }
  for (const v of vias) {
    await eda.pcb_PrimitiveVia.create(v.net, x(v), y(v), v.drillMm / 0.0254, v.outerMm / 0.0254);
    viaCount++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}
const saved = await eda.pcb_Document.save();
return { segCount, viaCount, saved };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 300_000 });
console.log('WRITE OK:', write.value);

// Verify ratlines & official DRC
const verify = await invokeScript(reader + `
await activate();
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 800));
}
const rats = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
return { ratlines: rats?.total ?? null, ratsItems: rats?.items || [], drcCount: list.length, byRule };
`, { sessionId: SESSION_ID, mutating: false, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb4b-verify.json'), JSON.stringify(verify.value, null, 2), 'utf8');
console.log('VERIFY:', JSON.stringify(verify.value, null, 2));

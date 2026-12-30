import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';
import { comparePadNets, readPcbGeometryScript, type NativePcb } from '../../../../src/lib/livePcbRouting.ts';
import { routePcb } from '../../../../src/lib/pcbRouter.ts';
import { checkPcbConnectivity } from '../../../../src/lib/pcbConnectivity.ts';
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

// 1. Live capture of 67-part 54x60mm PCB1
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2-Bat-CH340',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.16, minDrillMm: 0.3 },
  }),
});
const project = (await capResp.json()).project as EdaProject;
fs.writeFileSync(path.join(OUT_DIR, 'pre-route-capture.json'), JSON.stringify(project, null, 2), 'utf8');
console.log('CAPTURED:', {
  widthMm: project.board.widthMm,
  heightMm: project.board.heightMm,
  footprints: project.pcb.footprints.length,
  components: project.schematic.components.length,
});

// 2. Read native PCB geometry & check pad-net sync
const reader = readPcbGeometryScript(PCB_ID);
const read = await invokeScript(reader + 'return await readBoard();', { sessionId: SESSION_ID, mutating: false });
const native = read.value as NativePcb;
if (native.project !== PROJ_UUID) throw Error('Wrong project: ' + native.project);
const mismatches = comparePadNets(native, project);
if (mismatches.length) {
  console.error('PAD MISMATCHES:', mismatches);
  process.exit(1);
}

const x0Mil = Math.min(...native.outline.map((p) => p.x));
const y0Mil = Math.min(...native.outline.map((p) => p.y));
// Virtual blockers: U1 left antenna (x=[0..8.8], y=[21.8..40.2]) + J1 internal locating slots (J1 at (27,3.8) -> 24.1 & 29.9)
const extraBlockers = [
  { number: 'ANT_BLK', net: '__ANT_KEEPOUT__', x: x0Mil + 4.3 / MM_PER_MIL, y: y0Mil + 31.0 / MM_PER_MIL, width: 8.6 / MM_PER_MIL, height: 18.0 / MM_PER_MIL, layer: 12, hole: true, shape: 'rect' as const },
  { number: 'J1_SL1', net: '__J1_SLOT__', x: x0Mil + 24.1 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.4 / MM_PER_MIL, height: 1.4 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
  { number: 'J1_SL2', net: '__J1_SLOT__', x: x0Mil + 29.9 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.4 / MM_PER_MIL, height: 1.4 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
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
const allFootprints: PcbFootprint[] = [...native.pads, ...extraBlockers].map((p, i) => ({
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
const nonGndFootprints: PcbFootprint[] = allFootprints.map((fp) => ({
  ...fp,
  pads: fp.pads.map((p) => (p.net === 'GND' ? { ...p, net: '' } : p)),
}));
const netRoles = resolveProjectNetRoles(project);

// 3. Stage 1: Proven winning deterministic A* pass (0.20_short, 0 crossings, 0 antHits)
const t0 = Date.now();
const s1 = routePcb({
  board: normBoard,
  footprints: nonGndFootprints,
  netRoles,
  strategy: {
    gridStepMm: 0.20,
    maxSearchNodes: 140000,
    maxRetryPasses: 6,
    maxPowerPasses: 4,
    maxRepairPasses: 12,
    netOrder: 'short_first',
  },
});
let curTracks: PcbTrack[] = [...s1.tracks];
let curVias: PcbVia[] = [...s1.vias];
console.log('STAGE 1 (0.20_short):', {
  sec: ((Date.now() - t0) / 1000).toFixed(1),
  tracks: curTracks.length,
  vias: curVias.length,
  openN: s1.connectivity.gaps.filter((g) => g.net && g.net !== 'GND').reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0),
  xings: countCrossings(curTracks),
  gaps: s1.connectivity.gaps.map((g) => `${g.net}(${g.islands.length})`),
});

// Stage 2: Fine 0.125mm local rip-up & reroute (first only open nets; if still open, expand to neighboring USB/power nets)
const stage2Rounds = [
  { label: 'S2a_open_only', extra: [] as string[], grid: 0.125 },
  { label: 'S2b_plus_usb', extra: ['D+', 'D-', 'CC1', 'CC2', 'VIN5'], grid: 0.125 },
  { label: 'S2c_plus_usb_010', extra: ['D+', 'D-', 'CC1', 'CC2', 'VIN5', 'VSYS', 'VBAT'], grid: 0.10 },
];
for (const rd of stage2Rounds) {
  const openGaps = checkPcbConnectivity({ footprints: nonGndFootprints, tracks: curTracks, vias: curVias }).gaps.filter((g) => g.net && g.net !== 'GND');
  const oldOpen = openGaps.reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
  if (oldOpen === 0) break;
  const targetSet = new Set([...openGaps.map((g) => g.net), ...rd.extra]);
  const otherTracks = curTracks.filter((t) => !targetSet.has(t.net));
  const otherVias = curVias.filter((v) => !targetSet.has(v.net));
  const s2 = routePcb({
    board: { ...normBoard, minSpaceMm: 0.16 },
    footprints: nonGndFootprints,
    obstacles: { tracks: otherTracks, vias: otherVias },
    onlyNets: [...targetSet],
    netRoles,
    strategy: {
      gridStepMm: rd.grid,
      localRoiGrid: true,
      cleanDfmGeometry: true,
      maxSearchNodes: 180000,
      maxRetryPasses: 8,
      maxPowerPasses: 6,
      maxRepairPasses: 12,
    },
  });
  const candTracks = [...otherTracks, ...s2.tracks];
  const candVias = [...otherVias, ...s2.vias];
  const candOpen = checkPcbConnectivity({ footprints: nonGndFootprints, tracks: candTracks, vias: candVias }).gaps
    .filter((g) => g.net && g.net !== 'GND')
    .reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
  const candXings = countCrossings(candTracks);
  console.log(rd.label + ':', { oldOpen, candOpen, candXings, accepted: candXings === 0 && candOpen < oldOpen, rem: s2.connectivity.gaps.filter((g) => targetSet.has(g.net)).map((g) => `${g.net}(${g.islands.length})`) });
  if (candXings === 0 && candOpen < oldOpen) {
    curTracks = candTracks;
    curVias = candVias;
  }
}

const finalCrossings = countCrossings(curTracks);
let antHits = 0;
const x0Mm = x0Mil * MM_PER_MIL, y0Mm = y0Mil * MM_PER_MIL;
for (const t of curTracks) {
  for (let i = 1; i < t.points.length; i++) {
    const ax = x0Mm + t.points[i - 1].x, ay = y0Mm + t.points[i - 1].y;
    const bx = x0Mm + t.points[i].x, by = y0Mm + t.points[i].y;
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const px = ax + u * (bx - ax), py = ay + u * (by - ay);
      if (px >= 0.0 && px <= 8.6 && py >= 21.8 && py <= 40.2) { antHits++; break; }
    }
  }
}
const finalConn = checkPcbConnectivity({ footprints: nonGndFootprints, tracks: curTracks, vias: curVias });
const nonGndOpen = finalConn.gaps.filter((g) => g.net && g.net !== 'GND').reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
console.log('FINAL SIGNAL PLAN:', { tracks: curTracks.length, vias: curVias.length, crossings: finalCrossings, antHits, nonGndOpen, gaps: finalConn.gaps.map((g) => `${g.net}(${g.islands.length})`) });
fs.writeFileSync(path.join(OUT_DIR, 'bat3-plan.json'), JSON.stringify({ finalCrossings, antHits, nonGndOpen, finalConn, tracks: curTracks, vias: curVias, x0: x0Mil, y0: y0Mil }, null, 2), 'utf8');

if (finalCrossings > 0 || antHits > 0 || nonGndOpen > 0) {
  console.error('ABORT WRITE: gate failed!', { finalCrossings, antHits, nonGndOpen });
  process.exit(3);
}

// 4. Write tracks & vias (enforce >=12/20 mil vias!)
const write = await invokeScript(reader + `
const tracks = ${JSON.stringify(curTracks)};
const vias = ${JSON.stringify(curVias)};
const x0 = ${JSON.stringify(x0Mil)};
const y0 = ${JSON.stringify(y0Mil)};
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 54x60mm 本地 A* 无交叉信号布线');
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
    const drill = Math.max(12, Math.round(v.drillMm / 0.0254));
    const outer = Math.max(20, Math.round(v.outerMm / 0.0254));
    await eda.pcb_PrimitiveVia.create(v.net, x(v), y(v), drill, outer);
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

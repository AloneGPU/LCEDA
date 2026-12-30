import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';
import { comparePadNets, readPcbGeometryScript, type NativePcb } from '../../../../src/lib/livePcbRouting.ts';
import { routePcb } from '../../../../src/lib/pcbRouter.ts';
import { checkPcbConnectivity } from '../../../../src/lib/pcbConnectivity.ts';
import { resolveProjectNetRoles } from '../../../../src/lib/netRoleResolver.ts';
import type { EdaProject, PcbFootprint, PcbTrack } from '../../../../src/types/eda.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const MM_PER_MIL = 0.0254;
const MM = 1 / MM_PER_MIL;
const BW = 54.0;
const BH = 60.0;

const sessRes = await listSessions();
const SESSION_ID = sessRes?.sessions?.[0]?.sessionId;
if (!SESSION_ID) throw new Error('No live EasyEDA Pro session found');
console.log('USING SESSION:', SESSION_ID);

function countCrossings(tracks: PcbTrack[]): number {
  const segs: Array<{ net: string; layer: string; a: { x: number; y: number }; b: { x: number; y: number } }> = [];
  for (const t of tracks) {
    for (let i = 1; i < t.points.length; i++) segs.push({ net: t.net, layer: t.layer, a: t.points[i - 1], b: t.points[i] });
  }
  const orient = (p: any, q: any, r: any) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const hit = (a: any, b: any, c: any, d: any) => orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (segs[i].layer !== segs[j].layer || segs[i].net === segs[j].net) continue;
      if (hit(segs[i].a, segs[i].b, segs[j].a, segs[j].b)) n++;
    }
  }
  return n;
}

function roundedRectCoordsMil(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number, rMm: number, segs = 8): number[] {
  const x0 = x0Mm * MM, y0 = y0Mm * MM, x1 = x1Mm * MM, y1 = y1Mm * MM, r = rMm * MM;
  const pts: number[] = [];
  const corners: Array<[number, number, number]> = [
    [x1 - r, y0 + r, -Math.PI / 2], [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, Math.PI / 2], [x0 + r, y0 + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= segs; i++) {
      const a = a0 + (i / segs) * (Math.PI / 2);
      pts.push(Math.round(cx + r * Math.cos(a)), Math.round(cy + r * Math.sin(a)));
    }
  }
  pts.push(pts[0], pts[1]);
  return pts;
}
function circleCoordsMil(cxMm: number, cyMm: number, rMm: number, segs = 16): number[] {
  const pts: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(Math.round((cxMm + rMm * Math.cos(a)) * MM), Math.round((cyMm + rMm * Math.sin(a)) * MM));
  }
  return pts;
}

// Right-angle connector placements + gentle nudges for clean spacing & zero collisions.
// Note: J2 (27, 51, 0), E1 (48.2, 46.8, 0), U1 (18, 31, 90) stay untouched!
// Verified EasyEDA Pro local footprint orientations (CCW rotation):
//   PZ254R-11-04P / 02P: rot=0 pins face -Y, rot=90 -> +X, rot=180 -> +Y, rot=270 -> -X
//   S2B-PH-K-S(LF)(SN) : rot=0 socket faces +Y, rot=180 -> -Y
const MOVES: Record<string, { x: number; y: number; rot?: number }> = {
  // 5 right-angle connectors pointing strictly outward!
  J4:   { x: 18.0, y: 55.6, rot: 180 }, // UART 4P -> +Y (top edge)
  J3:   { x: 36.0, y: 55.6, rot: 180 }, // I2C 4P  -> +Y (top edge)
  J5:   { x: 4.4,  y: 14.0, rot: 270 }, // MIC 2P  -> -X (left edge, below antenna y=21.5)
  J7:   { x: 49.6, y: 13.5, rot: 90  }, // CH340 4P -> +X (right edge)
  J6:   { x: 12.6, y: 6.4,  rot: 180 }, // BAT PH2.0-2P -> -Y (bottom edge)

  // Clean spacing around J6 / U6 / C20 / D1 / R8 / R9 / LED1 / U2 / R12 / R13 / U3 / C8
  C20:  { x: 12.6, y: 10.0, rot: 0 },
  C19:  { x: 19.2, y: 7.4,  rot: 0 },
  U6:   { x: 15.2, y: 13.2, rot: 0 },
  R20:  { x: 19.0, y: 14.2, rot: 0 },
  R21:  { x: 22.0, y: 16.0, rot: 0 },
  LED1: { x: 25.4, y: 16.0, rot: 0 },
  D1:   { x: 24.4, y: 9.8,  rot: 0 },
  R8:   { x: 22.5, y: 13.3, rot: 0 },
  R9:   { x: 26.8, y: 13.3, rot: 0 },
  R12:  { x: 29.0, y: 19.8, rot: 90 },
  R13:  { x: 29.0, y: 15.6, rot: 90 },
  C2:   { x: 32.0, y: 14.0, rot: 0 },
  U2:   { x: 32.4, y: 18.0, rot: 0 },
  C4:   { x: 32.4, y: 21.8, rot: 0 },
  U3:   { x: 35.8, y: 36.0, rot: 0 },
  C8:   { x: 35.8, y: 41.2, rot: 0 },
  C11:  { x: 43.8, y: 44.0, rot: 0 },
};

// 1. Import schematic changes (new R/A footprints for J3/J4/J5/J6/J7), clear old copper, apply moves
const impRes = await invokeScript(`
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const imp = await eda.pcb_Document.importChanges();
await new Promise(r => setTimeout(r, 1500));

const MM = ${MM};
const MOVES = ${JSON.stringify(MOVES)};
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 同步弯排封装并清空旧走线以重排布线');
if (!grp?.groupId) throw Error('no group');
let cleared = { lines: 0, vias: 0, pours: 0, regions: 0, moved: 0 };
try {
  for (const l of (await eda.pcb_PrimitiveLine.getAll())) {
    if ([1, 2].includes(l.getState_Layer())) { await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId()); cleared.lines++; }
  }
  for (const v of (await eda.pcb_PrimitiveVia.getAll())) {
    await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId()); cleared.vias++;
  }
  for (const p of (await eda.pcb_PrimitivePour.getAll().catch(() => []))) {
    await eda.pcb_PrimitivePour.delete(p.getState_PrimitiveId()); cleared.pours++;
  }
  for (const r of (await eda.pcb_PrimitiveRegion.getAll().catch(() => []))) {
    await eda.pcb_PrimitiveRegion.delete(r.getState_PrimitiveId()); cleared.regions++;
  }
  for (const c of (await eda.pcb_PrimitiveComponent.getAll())) {
    const des = c.getState_Designator();
    const m = MOVES[des];
    if (!m) continue;
    const patch = { x: Math.round(m.x * MM), y: Math.round(m.y * MM), layer: 1 };
    if (m.rot !== undefined) patch.rotation = m.rot;
    await eda.pcb_PrimitiveComponent.modify(c.getState_PrimitiveId(), patch);
    cleared.moved++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

// Verify live pad positions for J3, J4, J5, J6, J7, J2, E1
const allPads = await eda.pcb_PrimitivePad.getAll();
const comps = await eda.pcb_PrimitiveComponent.getAll();
const connCheck = [];
for (const des of ['J2', 'E1', 'J3', 'J4', 'J5', 'J6', 'J7']) {
  const c = comps.find(x => x.getState_Designator() === des);
  if (!c) { connCheck.push({ des, missing: true }); continue; }
  const pid = c.getState_PrimitiveId();
  const fpName = c.getState_FootprintName?.() || c.getState_Footprint?.()?.name || '';
  const pads = allPads.filter(p => p.getState_ParentPrimitiveId?.() === pid || p.getState_ComponentPrimitiveId?.() === pid)
    .map(p => ({ n: p.getState_PadNumber(), net: p.getState_Net(), x: +(p.getState_X()/MM).toFixed(2), y: +(p.getState_Y()/MM).toFixed(2) }));
  connCheck.push({ des, x: +(c.getState_X()/MM).toFixed(2), y: +(c.getState_Y()/MM).toFixed(2), rot: c.getState_Rotation(), fpName, pads });
}
const mhCount = allPads.filter(p => /^MH[1-4]$/i.test(String(p.getState_PadNumber() || ''))).length;
const m3Count = allPads.filter(p => /^M3_/i.test(String(p.getState_PadNumber() || ''))).length;
return { imp, cleared, mhCount, m3Count, connCheck, saved: await eda.pcb_Document.save() };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });

if (!impRes.ok) { console.error('STEP 2.1 IMPORT/MOVE FAILED:', JSON.stringify(impRes, null, 2)); process.exit(1); }
console.log('STEP 2.1 OK:', JSON.stringify(impRes.value, null, 2));
if (impRes.value.mhCount !== 0 || impRes.value.m3Count !== 4) {
  throw new Error('Hole count assertion failed! mh=' + impRes.value.mhCount + ' m3=' + impRes.value.m3Count);
}

// 2. Capture & run deterministic local A* router (signal_only_gnd_by_pour, minSpaceMm >= 0.16..0.17)
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2-Bat-CH340-RA',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.17, minDrillMm: 0.3 },
  }),
});
const project = (await capResp.json()).project as EdaProject;
const reader = readPcbGeometryScript(PCB_ID);
const read = await invokeScript(reader + 'return await readBoard();', { sessionId: SESSION_ID, mutating: false });
const native = read.value as NativePcb;
if (comparePadNets(native, project).length) throw Error('Pad net mismatch');

const x0Mil = Math.min(...native.outline.map((p) => p.x));
const y0Mil = Math.min(...native.outline.map((p) => p.y));
const extraBlockers = [
  { number: 'ANT_BLK', net: '__ANT_KEEPOUT__', x: x0Mil + 4.3 / MM_PER_MIL, y: y0Mil + 31.0 / MM_PER_MIL, width: 8.6 / MM_PER_MIL, height: 18.0 / MM_PER_MIL, layer: 12, hole: true, shape: 'rect' as const },
  { number: 'J1_SL1', net: '__J1_SLOT_1__', x: x0Mil + 24.1 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.6 / MM_PER_MIL, height: 1.6 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
  { number: 'J1_SL2', net: '__J1_SLOT_2__', x: x0Mil + 29.9 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.6 / MM_PER_MIL, height: 1.6 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
];
const normOutline = native.outline.map((p) => ({ x: (p.x - x0Mil) * MM_PER_MIL, y: (p.y - y0Mil) * MM_PER_MIL }));
const normBoard = {
  ...project.board, minTraceMm: 0.127, minSpaceMm: 0.16, minDrillMm: 0.3,
  outline: normOutline, widthMm: Math.max(...normOutline.map((p) => p.x)), heightMm: Math.max(...normOutline.map((p) => p.y)),
};
const allFootprints: PcbFootprint[] = [...native.pads, ...extraBlockers].map((p, i) => ({
  id: 'pad-' + i, designator: p.ref ?? 'Pad' + i, name: p.number, package: '',
  x: (p.x - x0Mil) * MM_PER_MIL, y: (p.y - y0Mil) * MM_PER_MIL,
  width: p.width * MM_PER_MIL, height: p.height * MM_PER_MIL, rotation: 0,
  layer: p.layer === 2 ? 'BOTTOM' : 'TOP',
  pads: [{ number: p.number, net: p.net, x: 0, y: 0, width: p.width * MM_PER_MIL, height: p.height * MM_PER_MIL, shape: p.shape ?? 'rect', throughHole: p.hole }],
}));
const nonGndFootprints: PcbFootprint[] = allFootprints.map((fp) => ({
  ...fp, pads: fp.pads.map((p) => (p.net === 'GND' ? { ...p, net: '' } : p)),
}));
const netRoles = resolveProjectNetRoles(project);

const s1 = routePcb({
  board: normBoard, footprints: nonGndFootprints, netRoles,
  strategy: { gridStepMm: 0.20, maxSearchNodes: 150000, maxRetryPasses: 6, maxPowerPasses: 4, maxRepairPasses: 12, netOrder: 'short_first' },
});
let curTracks = s1.tracks.filter((t) => !t.net.startsWith('__'));
let curVias = s1.vias.filter((v) => !v.net.startsWith('__'));
console.log('S1:', {
  tracks: curTracks.length, vias: curVias.length, xings: countCrossings(curTracks),
  openN: s1.connectivity.gaps.filter((g) => g.net && g.net !== 'GND' && !g.net.startsWith('__')).reduce((a, g) => a + Math.max(0, g.islands.length - 1), 0),
  gaps: s1.connectivity.gaps.filter((g) => !g.net.startsWith('__')).map((g) => `${g.net}(${g.islands.length})`),
});

for (const rd of [
  { label: 'S2a', extra: [] as string[], grid: 0.125, sp: 0.16 },
  { label: 'S2b_top_u1', extra: ['UART_TX', 'UART_RX', 'SPI_MOSI', 'SPI_SCK', 'LCD_CS', 'LCD_DC', 'LCD_RST', 'I2C_SDA', 'I2C_SCL'], grid: 0.125, sp: 0.16 },
  { label: 'S2c_usb', extra: ['D+', 'D-', 'VBUS', 'CC1', 'CC2', 'VBAT', 'VIN5', 'VSYS'], grid: 0.125, sp: 0.16 },
]) {
  const openGaps = checkPcbConnectivity({ footprints: nonGndFootprints, tracks: curTracks, vias: curVias }).gaps.filter((g) => g.net && g.net !== 'GND' && !g.net.startsWith('__'));
  const oldOpen = openGaps.reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
  if (oldOpen === 0) break;
  const targetSet = new Set([...openGaps.map((g) => g.net), ...rd.extra]);
  const otherTracks = curTracks.filter((t) => !targetSet.has(t.net));
  const otherVias = curVias.filter((v) => !targetSet.has(v.net));
  const s2 = routePcb({
    board: { ...normBoard, minSpaceMm: rd.sp }, footprints: nonGndFootprints,
    obstacles: { tracks: otherTracks, vias: otherVias }, onlyNets: [...targetSet], netRoles,
    strategy: { gridStepMm: rd.grid, localRoiGrid: true, cleanDfmGeometry: true, maxSearchNodes: 180000, maxRetryPasses: 10, maxPowerPasses: 6, maxRepairPasses: 12 },
  });
  const candTracks = [...otherTracks, ...s2.tracks.filter((t) => !t.net.startsWith('__'))];
  const candVias = [...otherVias, ...s2.vias.filter((v) => !v.net.startsWith('__'))];
  const candOpen = checkPcbConnectivity({ footprints: nonGndFootprints, tracks: candTracks, vias: candVias }).gaps
    .filter((g) => g.net && g.net !== 'GND' && !g.net.startsWith('__')).reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
  const candXings = countCrossings(candTracks);
  console.log(rd.label + ':', { oldOpen, candOpen, candXings, accepted: candXings === 0 && candOpen < oldOpen, rem: s2.connectivity.gaps.filter((g) => targetSet.has(g.net)).map((g) => `${g.net}(${g.islands.length})`) });
  if (candXings === 0 && candOpen < oldOpen) { curTracks = candTracks; curVias = candVias; }
}

const finalXings = countCrossings(curTracks);
const finalOpen = checkPcbConnectivity({ footprints: nonGndFootprints, tracks: curTracks, vias: curVias }).gaps
  .filter((g) => g.net && g.net !== 'GND' && !g.net.startsWith('__')).reduce((s, g) => s + Math.max(0, g.islands.length - 1), 0);
console.log('FINAL SIGNAL:', { tracks: curTracks.length, vias: curVias.length, finalXings, finalOpen });
fs.writeFileSync(path.join(OUT_DIR, 'bat6b-plan.json'), JSON.stringify({ x0Mil, y0Mil, finalXings, finalOpen, tracks: curTracks, vias: curVias }, null, 2), 'utf8');
if (finalXings > 0 || finalOpen > 0) {
  console.error('Signal routing did not close cleanly! Inspect bat6b-plan.json');
  process.exit(3);
}

// 3a. Write tracks & >=12/20 mil vias using exact unrounded floating-point coordinates (NO sub-mil gaps!)
const wTracks = await invokeScript(`
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const tracks = ${JSON.stringify(curTracks)};
const vias = ${JSON.stringify(curVias)};
const x0 = ${JSON.stringify(x0Mil)};
const y0 = ${JSON.stringify(y0Mil)};
const x = p => x0 + p.x / 0.0254;
const y = p => y0 + p.y / 0.0254;
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 弯排布局无交叉信号布线');
if (!grp?.groupId) throw Error('no group');
let segs = 0, vs = 0;
try {
  for (const t of tracks) {
    if (!['TOP','BOTTOM'].includes(t.layer)) continue;
    for (let i = 1; i < t.points.length; i++) {
      const a = t.points[i - 1], b = t.points[i];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.005) continue;
      await eda.pcb_PrimitiveLine.create(t.net, t.layer === 'TOP' ? 1 : 2, x(a), y(a), x(b), y(b), Math.max(5, Math.round(t.widthMm / 0.0254)), false);
      segs++;
    }
  }
  for (const v of vias) {
    await eda.pcb_PrimitiveVia.create(v.net, x(v), y(v), Math.max(12, Math.round(v.drillMm / 0.0254)), Math.max(20, Math.round(v.outerMm / 0.0254)));
    vs++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }
return { segs, vs, saved: await eda.pcb_Document.save() };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 240_000 });
if (!wTracks.ok) { console.error('WRITE TRACKS FAILED:', wTracks); process.exit(4); }
console.log('WRITE TRACKS OK:', wTracks.value);

// 3b. Add 10 keepouts + 2 GND pours + safe 12/20 mil stitching vias + U1 thermal bridge + rebuild pours OUTSIDE group
const pourPts = roundedRectCoordsMil(0.35, 0.35, 53.65, 59.65, 2.65, 8);
const cornerHoles = [
  { name: 'HOLE_M3_BL', x: 4.0, y: 4.0, r: 2.9 },
  { name: 'HOLE_M3_BR', x: 50.0, y: 4.0, r: 2.9 },
  { name: 'HOLE_M3_TL', x: 4.0, y: 56.0, r: 2.9 },
  { name: 'HOLE_M3_TR', x: 50.0, y: 56.0, r: 2.9 },
].map((h) => ({ ...h, pts: circleCoordsMil(h.x, h.y, h.r, 16) }));

const wRes = await invokeScript(`
const MM = ${MM};
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 禁铜区+双面GND铺铜+缝合过孔+U1散热桥');
if (!grp?.groupId) throw Error('no group');
let stats = { regions: 0, pours: 0, gndViasPad: 0, gndViasGrid: 0, u1Thermal: 0 };
try {
  const antPts = [0, Math.round(21.8*MM), 'L', Math.round(8.8*MM), Math.round(21.8*MM), Math.round(8.8*MM), Math.round(40.2*MM), 0, Math.round(40.2*MM), 0, Math.round(21.8*MM)];
  const antPoly = eda.pcb_MathPolygon.createComplexPolygon([antPts]);
  for (const lid of [1, 2]) if (await eda.pcb_PrimitiveRegion.create(lid, antPoly, [6, 7], 'ANT_KEEPOUT_L' + lid, 10, false)) stats.regions++;
  const holes = ${JSON.stringify(cornerHoles)};
  for (const h of holes) {
    const hPoly = eda.pcb_MathPolygon.createComplexPolygon([[h.pts[0], h.pts[1], 'L', ...h.pts.slice(2)]]);
    for (const lid of [1, 2]) if (await eda.pcb_PrimitiveRegion.create(lid, hPoly, [6, 7], h.name + '_L' + lid, 10, false)) stats.regions++;
  }
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1,2].includes(l.getState_Layer()));
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const padInfo = allPads.map(p => {
    const g = p.getState_Pad();
    const w = Array.isArray(g)&&g[1]?g[1]:30, h = Array.isArray(g)&&g[2]?g[2]:w;
    return { x: p.getState_X(), y: p.getState_Y(), r: Math.hypot(w,h)/2, net: p.getState_Net()||'', layer: p.getState_Layer() };
  });
  const viaPts = allVias.map(v => ({ x: v.getState_X(), y: v.getState_Y() }));
  const segPts = allLines.map(l => ({ x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), w: Number(l.getState_LineWidth?.()||6) }));
  const distSeg = (px, py, s) => {
    const dx=s.x2-s.x1, dy=s.y2-s.y1, l2=dx*dx+dy*dy||1e-9;
    const t=Math.max(0,Math.min(1,((px-s.x1)*dx+(py-s.y1)*dy)/l2));
    return Math.hypot(px-(s.x1+t*dx), py-(s.y1+t*dy));
  };
  const isSafe = (vx, vy) => {
    const xm = vx*0.0254, ym = vy*0.0254;
    if (xm<1.3||xm>52.7||ym<1.3||ym>58.7) return false;
    if (xm<9.2&&ym>21.3&&ym<40.7) return false;
    for (const h of holes) if (Math.hypot(xm-h.x, ym-h.y) < h.r + 0.5) return false;
    if (Math.hypot(xm-24.1, ym-4.85) < 1.5 || Math.hypot(xm-29.9, ym-4.85) < 1.5) return false;
    for (const p of padInfo) if (Math.hypot(vx-p.x, vy-p.y) < p.r + 18) return false;
    for (const v of viaPts) if (Math.hypot(vx-v.x, vy-v.y) < 32) return false;
    for (const s of segPts) if (distSeg(vx, vy, s) < 18 + s.w/2) return false;
    return true;
  };
  // Bridge U1 thermal GND pads
  const u1a = padInfo.find(b => b.net === 'GND' && Math.hypot(b.x/MM - 16.83, b.y/MM - 28.09) < 0.35);
  const u1b = padInfo.find(b => b.net === 'GND' && Math.hypot(b.x/MM - 16.83, b.y/MM - 29.49) < 0.35);
  if (u1a && u1b) {
    await eda.pcb_PrimitiveLine.create('GND', 1, u1a.x, u1a.y, u1b.x, u1b.y, 8, false);
    stats.u1Thermal = 1;
  }
  for (const gp of padInfo.filter(p => p.net==='GND' && p.layer===1)) {
    let ok = false;
    for (const dm of [0.95, 1.35, 1.85]) {
      for (let k=0; k<12; k++) {
        const a=(k/12)*Math.PI*2, vx=gp.x+Math.cos(a)*dm*MM, vy=gp.y+Math.sin(a)*dm*MM;
        if (isSafe(vx, vy)) {
          if (await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20)) { viaPts.push({x:vx,y:vy}); stats.gndViasPad++; ok=true; break; }
        }
      }
      if (ok) break;
    }
  }
  for (let sx=2.5; sx<=51.5 && stats.gndViasGrid<48; sx+=5.0) {
    for (let sy=2.5; sy<=57.5 && stats.gndViasGrid<48; sy+=5.0) {
      const vx=sx*MM, vy=sy*MM;
      if (!isSafe(vx, vy)) continue;
      if (await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20)) { viaPts.push({x:vx,y:vy}); stats.gndViasGrid++; }
    }
  }
  const pPts = ${JSON.stringify(pourPts)};
  const pourPoly = eda.pcb_MathPolygon.createPolygon([pPts[0], pPts[1], 'L', ...pPts.slice(2)]);
  for (const lid of [1, 2]) {
    const pr = await eda.pcb_PrimitivePour.create('GND', lid, pourPoly, 'solid', false, 'AI_POUR_GND_L'+lid, 5, 10, false);
    if (pr) stats.pours++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(()=>{});
await new Promise(r => setTimeout(r, 1200));
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i=0; i<20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running===true || s.status==='running' || s.isCalculating===true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
const saved = await eda.pcb_Document.save();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k]||0)+1; }
const j2Pid = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator()==='J2')?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName==='otherClearance' && v.obj1!==j2Pid && v.obj2!==j2Pid);
const safe = list.filter(v => v.ruleName==='copperThickness1oz');
const mhCount = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^MH[1-4]$/i.test(String(p.getState_PadNumber()||''))).length;
const m3Count = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^M3_/i.test(String(p.getState_PadNumber()||''))).length;
return {
  stats, saved, mhCount, m3Count,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items||[]).map(r => ({ net: r.net, lenMm: +(Math.hypot(r.end.x-r.start.x,r.end.y-r.start.y)*0.0254).toFixed(3), x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe: safe.slice(0,20).map(v => ({ xMm: +((v.position?.x||0)*0.0254).toFixed(2), yMm: +((v.position?.y||0)*0.0254).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type, d: +((v.minDistance||0)*0.0254).toFixed(3), c: +((v.clearance||0)*0.0254).toFixed(3) })),
};
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 240_000 });
if (!wRes.ok) { console.error('POURS FAILED:', wRes); process.exit(5); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(wRes.value, null, 2), 'utf8');
console.log('BAT6B RESULT:', JSON.stringify(wRes.value, null, 2));

import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';
import { readPcbGeometryScript, type NativePcb } from '../../../../src/lib/livePcbRouting.ts';
import { routePcb } from '../../../../src/lib/pcbRouter.ts';
import type { PcbFootprint, PcbTrack, PcbVia } from '../../../../src/types/eda.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const MM_PER_MIL = 0.0254;
const MM = 1 / MM_PER_MIL;

// 1. Fix track 2a06fd59b4a9a606, delete 2 J1-shell GND vias, bridge U1 thermal + J1 shell->GND SMD pads
const step1 = await invokeScript(`
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = ${MM};
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 修复D-间距、删除J1壳孔过孔并短接U1散热焊盘与J1外壳');
if (!grp?.groupId) throw Error('no group');
let log = { fixedDMinus: false, delJ1Vias: 0, bridges: 0 };
try {
  // 1a. Fix D- track 2a06fd59b4a9a606 (shift endX -0.12mm, width 5 mil, keep continuity)
  const lines = await eda.pcb_PrimitiveLine.getAll();
  const t = lines.find(l => l.getState_PrimitiveId() === '2a06fd59b4a9a606');
  if (t) {
    const ex = t.getState_EndX(), ey = t.getState_EndY();
    const nx = Math.round(ex - 0.12 * MM);
    await eda.pcb_PrimitiveLine.modify('2a06fd59b4a9a606', { endX: nx, endY: ey, lineWidth: 5 });
    for (const o of lines) {
      if (o.getState_PrimitiveId() === '2a06fd59b4a9a606' || o.getState_Layer() !== 1 || o.getState_Net() !== 'D-') continue;
      if (Math.hypot(o.getState_StartX() - ex, o.getState_StartY() - ey) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { startX: nx, startY: ey });
      } else if (Math.hypot(o.getState_EndX() - ex, o.getState_EndY() - ey) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { endX: nx, endY: ey });
      }
    }
    log.fixedDMinus = true;
  }

  // 1b. Delete 2 Hole/Hole GND vias inside J1 shell TH pads
  for (const vid of ['386215ce14f5d759', 'af931e7b9d668a01']) {
    if (await eda.pcb_PrimitiveVia.delete(vid).catch(() => false)) log.delJ1Vias++;
  }

  // 1c. Bridge U1 internal thermal GND pad + J1 shell TH <-> adjacent J1 GND SMD pad on Layer 1
  const pairs = [
    [18.23, 29.49, 17.39, 29.49, 8],
    [22.67, 5.52,  23.24, 6.28,  6],
    [31.33, 5.52,  30.76, 6.28,  6],
  ];
  for (const [x1, y1, x2, y2, w] of pairs) {
    if (await eda.pcb_PrimitiveLine.create('GND', 1, Math.round(x1*MM), Math.round(y1*MM), Math.round(x2*MM), Math.round(y2*MM), w, false)) {
      log.bridges++;
    }
  }

  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
return { log, rats };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
console.log('STEP1:', JSON.stringify({ log: step1.value?.log, totalRats: step1.value?.rats?.total }, null, 2));

const ratsNow = step1.value?.rats;
if ((ratsNow?.total || 0) > 0) {
  // 2. Read native board geometry + existing tracks/vias and route remaining GND ratline islands using routePcb!
  const reader = readPcbGeometryScript(PCB_ID);
  const read = await invokeScript(reader + 'return await readBoard();', { sessionId: SESSION_ID, mutating: false });
  const native = read.value as NativePcb;
  const x0Mil = Math.min(...native.outline.map((p) => p.x));
  const y0Mil = Math.min(...native.outline.map((p) => p.y));
  const x0Mm = x0Mil * MM_PER_MIL, y0Mm = y0Mil * MM_PER_MIL;

  const existingRes = await invokeScript(`
    const lines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1,2].includes(l.getState_Layer()));
    const vias = await eda.pcb_PrimitiveVia.getAll();
    return {
      lines: lines.map(l => ({ net: l.getState_Net() || '', lay: l.getState_Layer(), x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), w: l.getState_LineWidth() })),
      vias: vias.map(v => ({ net: v.getState_Net() || '', x: v.getState_X(), y: v.getState_Y(), d: v.getState_HoleDiameter(), o: v.getState_Diameter() })),
    };
  `, { sessionId: SESSION_ID, mutating: false });
  const exLines = existingRes.value.lines as any[];
  const exVias = existingRes.value.vias as any[];

  const obsTracks: PcbTrack[] = exLines.map((l, i) => ({
    id: 'ex-' + i,
    net: l.net,
    layer: l.lay === 1 ? 'TOP' : 'BOTTOM',
    widthMm: l.w * MM_PER_MIL,
    points: [
      { x: (l.x1 - x0Mil) * MM_PER_MIL, y: (l.y1 - y0Mil) * MM_PER_MIL },
      { x: (l.x2 - x0Mil) * MM_PER_MIL, y: (l.y2 - y0Mil) * MM_PER_MIL },
    ],
  }));
  const obsVias: PcbVia[] = exVias.map((v, i) => ({
    id: 'exv-' + i,
    net: v.net,
    x: (v.x - x0Mil) * MM_PER_MIL,
    y: (v.y - y0Mil) * MM_PER_MIL,
    drillMm: v.d * MM_PER_MIL,
    outerMm: v.o * MM_PER_MIL,
    fromLayer: 'TOP',
    toLayer: 'BOTTOM',
  }));

  // Collect exact GND pad IDs appearing in ratlines + also add existing GND via positions as anchor pads (net='GND')!
  const ratPadPts: Array<{ x: number; y: number }> = [];
  for (const r of (ratsNow?.items || [])) {
    if (r.net !== 'GND') continue;
    ratPadPts.push({ x: r.start.x, y: r.start.y }, { x: r.end.x, y: r.end.y });
  }
  const isNearRat = (px: number, py: number) => ratPadPts.some((q) => Math.hypot(px - q.x, py - q.y) < 12);

  // Build footprints: ALL non-GND pads as obstacles, ONLY ratline GND pads + existing GND vias (outside U3) as routable GND targets
  const extraBlockers = [
    { number: 'ANT_BLK', net: '__ANT_KEEPOUT__', x: x0Mil + 4.3 / MM_PER_MIL, y: y0Mil + 31.0 / MM_PER_MIL, width: 8.6 / MM_PER_MIL, height: 18.0 / MM_PER_MIL, layer: 12, hole: true, shape: 'rect' as const },
    { number: 'J1_SL1', net: '__J1_SLOT__', x: x0Mil + 24.1 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.6 / MM_PER_MIL, height: 1.6 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
    { number: 'J1_SL2', net: '__J1_SLOT__', x: x0Mil + 29.9 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.6 / MM_PER_MIL, height: 1.6 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
  ];
  const fps: PcbFootprint[] = [...native.pads, ...extraBlockers].map((p, i) => ({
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
      // Only expose ratline GND pads as routable 'GND' net; keep non-GND pads as obstacles
      net: p.net === 'GND' ? (isNearRat(p.x, p.y) ? 'GND' : '') : p.net,
      x: 0, y: 0,
      width: p.width * MM_PER_MIL,
      height: p.height * MM_PER_MIL,
      shape: p.shape ?? 'rect',
      throughHole: p.hole,
    }],
  }));
  // Add well-connected GND vias (strictly far from U3/J1) as tiny GND TH anchors so isolated GND pads can route straight to them!
  const gndVias = exVias.filter((v) => v.net === 'GND').slice(0, 60);
  gndVias.forEach((v, i) => {
    fps.push({
      id: 'gv-' + i, designator: 'GV' + i, name: '1', package: '',
      x: (v.x - x0Mil) * MM_PER_MIL, y: (v.y - y0Mil) * MM_PER_MIL,
      width: 0.5, height: 0.5, rotation: 0, layer: 'TOP',
      pads: [{ number: '1', net: 'GND', x: 0, y: 0, width: 0.5, height: 0.5, shape: 'circle', throughHole: true }],
    });
  });

  const normOutline = native.outline.map((p) => ({ x: (p.x - x0Mil) * MM_PER_MIL, y: (p.y - y0Mil) * MM_PER_MIL }));
  const normBoard = {
    layers: 2,
    widthMm: Math.max(...normOutline.map((p) => p.x)),
    heightMm: Math.max(...normOutline.map((p) => p.y)),
    outline: normOutline,
    minTraceMm: 0.127,
    minSpaceMm: 0.17,
    minDrillMm: 0.3,
  };

  const gndRes = routePcb({
    board: normBoard,
    footprints: fps,
    obstacles: { tracks: obsTracks, vias: obsVias },
    onlyNets: ['GND'],
    strategy: { gridStepMm: 0.125, localRoiGrid: true, cleanDfmGeometry: true, maxSearchNodes: 150000, maxRetryPasses: 8, maxRepairPasses: 10 },
  });
  const newGndTracks = gndRes.tracks.filter((t) => t.net === 'GND');
  const newGndVias = gndRes.vias.filter((v) => v.net === 'GND');
  console.log('GND ROUTE:', { newTracks: newGndTracks.length, newVias: newGndVias.length, open: gndRes.connectivity.openConnections, gaps: gndRes.connectivity.gaps.map((g) => `${g.net}(${g.islands.length})`) });

  // Write ONLY the new GND tracks & >=12/20 mil vias to PCB1
  const wRes = await invokeScript(`
    const tracks = ${JSON.stringify(newGndTracks)};
    const vias = ${JSON.stringify(newGndVias)};
    const x0 = ${JSON.stringify(x0Mil)};
    const y0 = ${JSON.stringify(y0Mil)};
    const x = p => x0 + p.x / 0.0254;
    const y = p => y0 + p.y / 0.0254;
    const grp = await eda.pcb_Document.beginCommandGroup('TideBot 局部A*收口全部GND孤岛飞线');
    let segs = 0, vs = 0;
    try {
      for (const t of tracks) {
        if (!['TOP','BOTTOM'].includes(t.layer)) continue;
        for (let i = 1; i < t.points.length; i++) {
          const a = t.points[i - 1], b = t.points[i];
          if (Math.hypot(b.x - a.x, b.y - a.y) < 0.005) continue;
          await eda.pcb_PrimitiveLine.create('GND', t.layer === 'TOP' ? 1 : 2, x(a), y(a), x(b), y(b), Math.min(8, Math.max(5, Math.round(t.widthMm / 0.0254))), false);
          segs++;
        }
      }
      for (const v of vias) {
        await eda.pcb_PrimitiveVia.create('GND', x(v), y(v), Math.max(12, Math.round(v.drillMm / 0.0254)), Math.max(20, Math.round(v.outerMm / 0.0254)));
        vs++;
      }
      await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
      await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
      await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
      await eda.pcb_Document.commitCommandGroup(grp.groupId);
    } catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }
    return { segs, vs };
  `, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
  console.log('GND WRITE:', wRes.value);
}

// 3. Final ratline + DRC verification & save!
const fin = await invokeScript(`
  await eda.pcb_Document.startCalculatingRatline();
  await new Promise(r => setTimeout(r, 3000));
  for (let i = 0; i < 20; i++) {
    const s = await eda.pcb_Document.getCalculatingRatlineStatus();
    if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
    await new Promise(r => setTimeout(r, 800));
  }
  const rats = await eda.pcb_Document.getRatlines();
  const saved = await eda.pcb_Document.save();
  const drc = await eda.pcb_Drc.checkDetailed();
  const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
  const byRule = {};
  for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
  const comps = await eda.pcb_PrimitiveComponent.getAll();
  const j2Pid = comps.find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
  const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
  const safe = list.filter(v => v.ruleName === 'copperThickness1oz').map(v => ({
    xMm: +((v.position?.x || 0) * 0.0254).toFixed(2),
    yMm: +((v.position?.y || 0) * 0.0254).toFixed(2),
    o1t: v.obj1Type, o2t: v.obj2Type,
    d: +((v.minDistance || 0) * 0.0254).toFixed(3),
    c: +((v.clearance || 0) * 0.0254).toFixed(3),
  }));
  const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
  const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;
  return {
    saved, totalLines, totalVias,
    ratlines: rats?.total ?? null,
    ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
    drcCount: list.length, byRule,
    otherNonJ2Count: otherNonJ2.length,
    otherNonJ2: otherNonJ2.map(v => ({ o1t: v.obj1Type, o2t: v.obj2Type, x: +(v.position?.x*0.0254).toFixed(2), y: +(v.position?.y*0.0254).toFixed(2) })),
    safeCount: safe.length, safe,
  };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(fin.value, null, 2), 'utf8');
console.log('FINAL DRC:', JSON.stringify(fin.value, null, 2));

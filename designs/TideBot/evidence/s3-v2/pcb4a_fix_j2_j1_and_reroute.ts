import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';
import { comparePadNets, readPcbGeometryScript, type NativePcb } from '../../../../src/lib/livePcbRouting.ts';
import { routePcb } from '../../../../src/lib/pcbRouter.ts';
import { resolveProjectNetRoles } from '../../../../src/lib/netRoleResolver.ts';
import type { EdaProject, PcbFootprint } from '../../../../src/types/eda.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PERS_LIB = '511284459eea43799a7167b93da981ce';
const FP_PERS = '54ef98daecda443ea9b94b7f10735dc3';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const MM_PER_MIL = 0.0254;

// 1. Fix J2 layerId=48 (Component Shape) in personal lib & PCB1's footprint copy to the REAL 1x8P header socket body (2.4 x 20.72mm),
//    keeping ALL 32x43.72mm LCD silkscreen (layer 3), assembly (layer 9), document (layer 13), AA marks & 4x Phi3.50mm NPTH holes!
//    Also shift J1 y: 3.2 -> 3.8 mm (clear of BoardOutline y=0), D1 y: 9.2 -> 9.6 mm, and clear old copper/vias for clean reroute.
const prep = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');

// Fix personal-lib master footprint layer 48
let fpFixed = [];
const fixFpLayer48 = async (uuid, libUuid) => {
  await eda.lib_Footprint.openInEditor(uuid, libUuid);
  await new Promise(r => setTimeout(r, 1200));
  const polys = await eda.pcb_PrimitivePolyline.getAll().catch(() => []);
  let deleted = 0;
  for (const p of polys) {
    if (p.getState_Layer() === 48) {
      await eda.pcb_PrimitivePolyline.delete(p.getState_PrimitiveId());
      deleted++;
    }
  }
  const poly = eda.pcb_MathPolygon.createPolygon([-407.9, -47.2, 'L', 407.9, -47.2, 407.9, 47.2, -407.9, 47.2, -407.9, -47.2]);
  const made = await eda.pcb_PrimitivePolyline.create('', 48, poly, 4, false);
  const saved = await eda.pcb_Document.save();
  fpFixed.push({ uuid, libUuid, deleted, created: !!made, saved });
};

await fixFpLayer48('${FP_PERS}', '${PERS_LIB}');

// Open PCB1 & check J2's project-lib footprint UUID
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const j2 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
const j2FpUuid = j2?.getState_Footprint?.()?.uuid;
if (j2FpUuid && j2FpUuid !== '${FP_PERS}') {
  await fixFpLayer48(j2FpUuid, '${PROJ_UUID}').catch(e => fpFixed.push({ uuid: j2FpUuid, err: String(e) }));
  await eda.dmt_EditorControl.openDocument('${PCB_ID}');
  await eda.dmt_EditorControl.waitForDocumentReady('${PCB_ID}', 15000);
}

// Move J1 y=3.8mm, D1 y=9.6mm, and clear old tracks/vias/regions/pours for clean Fix Round 1 reroute
const grp = await eda.pcb_Document.beginCommandGroup('修正J1/D1边距并清理旧走线准备重布');
if (!grp?.groupId) throw Error('no group');
let cleared = { lines: 0, vias: 0 };
try {
  const j1 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J1');
  if (j1) await eda.pcb_PrimitiveComponent.modify(j1.getState_PrimitiveId(), { x: Math.round(25.0 / 0.0254), y: Math.round(3.8 / 0.0254), rotation: 0, layer: 1 });
  const d1 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'D1');
  if (d1) await eda.pcb_PrimitiveComponent.modify(d1.getState_PrimitiveId(), { x: Math.round(21.2 / 0.0254), y: Math.round(9.6 / 0.0254), rotation: 0, layer: 1 });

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

// Read J1 internal locating slots (if any) from regions or primitives
const slots = (await eda.pcb_PrimitiveRegion.getAll().catch(() => [])).map(r => ({
  name: r.getState_RegionName?.(),
  layer: r.getState_Layer(),
  poly: r.getState_Polygon?.()?.polygon,
}));
const saved = await eda.pcb_Document.save();
return { fpFixed, cleared, slots, saved };
`;

const prepRes = await invokeScript(prep, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!prepRes.ok) {
  console.error('PREP FAILED:', prepRes);
  process.exit(1);
}
console.log('PREP OK:', JSON.stringify(prepRes.value, null, 2));

// 2. Re-capture live PCB1
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.17, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
const project = capJson.project as EdaProject;
fs.writeFileSync(path.join(OUT_DIR, 'pre-route-capture.json'), JSON.stringify(project, null, 2), 'utf8');

// 3. Read native PCB geometry & route cleanly with minSpaceMm = 0.17mm (> EasyEDA 0.152mm/6mil rule!)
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

// Memory-only blockers (NOT written to PCB1):
//   - Left antenna keepout: x=[0.4..6.8], y=[20.2..37.8] mm
//   - J1 internal locating slots (shifted +0.6mm with J1 to y~4.85mm): (22.0, 4.85), (27.75, 4.85)
const extraBlockers = [
  { number: 'ANT_BLK', net: '__ANT_KEEPOUT__', x: x0Mil + 3.6 / MM_PER_MIL, y: y0Mil + 29.0 / MM_PER_MIL, width: 6.4 / MM_PER_MIL, height: 17.6 / MM_PER_MIL, layer: 12, hole: true, shape: 'rect' as const },
  { number: 'J1_SL1', net: '__J1_SLOT__', x: x0Mil + 22.1 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.4 / MM_PER_MIL, height: 1.4 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
  { number: 'J1_SL2', net: '__J1_SLOT__', x: x0Mil + 27.9 / MM_PER_MIL, y: y0Mil + 4.85 / MM_PER_MIL, width: 1.4 / MM_PER_MIL, height: 1.4 / MM_PER_MIL, layer: 12, hole: true, shape: 'circle' as const },
];
const normOutline = native.outline.map((p) => ({ x: (p.x - x0Mil) * MM_PER_MIL, y: (p.y - y0Mil) * MM_PER_MIL }));
const normBoard = {
  ...project.board,
  minTraceMm: 0.127,
  minSpaceMm: 0.17, // strictly > EasyEDA copperThickness1oz (0.152mm / 6mil)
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

const t0 = Date.now();
const routed = routePcb({
  board: normBoard,
  footprints: normFootprints,
  netRoles: resolveProjectNetRoles(project),
  strategy: {
    gridStepMm: 0.2,
    maxSearchNodes: 55000,
    maxRetryPasses: 4,
    maxPowerPasses: 3,
    maxRepairPasses: 6,
    netOrder: 'short_first',
  },
});
console.log('ROUTER FINISHED IN', ((Date.now() - t0) / 1000).toFixed(1), 's');
const plan = { ...routed, x0: x0Mil, y0: y0Mil };

// Check antenna keepout
let antHits = 0;
const x0Mm = plan.x0 * MM_PER_MIL, y0Mm = plan.y0 * MM_PER_MIL;
for (const t of plan.tracks) {
  for (let i = 1; i < t.points.length; i++) {
    const ax = x0Mm + t.points[i - 1].x, ay = y0Mm + t.points[i - 1].y;
    const bx = x0Mm + t.points[i].x, by = y0Mm + t.points[i].y;
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const px = ax + u * (bx - ax), py = ay + u * (by - ay);
      if (px >= 0.0 && px <= 7.4 && py >= 19.8 && py <= 38.2) { antHits++; break; }
    }
  }
}
console.log('PLAN SUMMARY:', {
  tracks: plan.tracks.length,
  vias: plan.vias.length,
  openConnections: plan.connectivity.openConnections,
  gaps: plan.connectivity.gaps.map((g) => ({ net: g.net, islands: g.islands })),
  antHits,
});
fs.writeFileSync(path.join(OUT_DIR, 'pcb4a-plan.json'), JSON.stringify({ plan, antHits }, null, 2), 'utf8');

if (antHits > 0) {
  console.error('ABORT: tracks hit left antenna keepout:', antHits);
  process.exit(3);
}

// 4. Write tracks & vias transactionally
const write = await invokeScript(reader + `
const plan = ${JSON.stringify(plan)};
const grp = await eda.pcb_Document.beginCommandGroup('TideBot S3-v2 修复重布（0.17mm间距/避开J1槽孔与天线）');
if (!grp?.groupId) throw Error('no group');
const x = p => plan.x0 + p.x / 0.0254;
const y = p => plan.y0 + p.y / 0.0254;
let segments = 0, vias = 0;
try {
  for (const track of plan.tracks) {
    if (!['TOP', 'BOTTOM'].includes(track.layer)) continue;
    for (let i = 1; i < track.points.length; i++) {
      const a = track.points[i - 1], b = track.points[i];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.005) continue;
      await eda.pcb_PrimitiveLine.create(track.net, track.layer === 'TOP' ? 1 : 2, x(a), y(a), x(b), y(b), track.widthMm / 0.0254, false);
      segments++;
    }
  }
  for (const via of plan.vias) {
    await eda.pcb_PrimitiveVia.create(via.net, x(via), y(via), via.drillMm / 0.0254, via.outerMm / 0.0254);
    vias++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}
const saved = await eda.pcb_Document.save();
return { segments, vias, saved };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 300_000 });
console.log('WRITE OK:', write.value);

// 5. Verify ratlines & official DRC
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
return { ratlines: rats?.total ?? null, ratsItems: rats?.items || [], drcCount: list.length, byRule, sample: list.slice(0, 20) };
`, { sessionId: SESSION_ID, mutating: false, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb4a-verify.json'), JSON.stringify(verify.value, null, 2), 'utf8');
console.log('VERIFY:', JSON.stringify(verify.value, null, 2));

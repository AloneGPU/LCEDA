import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';
import { comparePadNets, readPcbGeometryScript, type NativePcb } from '../../../../src/lib/livePcbRouting.ts';
import { routePcb } from '../../../../src/lib/pcbRouter.ts';
import { resolveProjectNetRoles } from '../../../../src/lib/netRoleResolver.ts';
import type { EdaProject, PcbFootprint } from '../../../../src/types/eda.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const MM_PER_MIL = 0.0254;

// 1. Fresh live capture of PCB1 -> pre-route-capture.json
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
if (!capResp.ok || !capJson?.project) {
  console.error('CAPTURE FAILED:', capResp.status, capJson);
  process.exit(1);
}
const project = capJson.project as EdaProject;
fs.writeFileSync(path.join(OUT_DIR, 'pre-route-capture.json'), JSON.stringify(project, null, 2), 'utf8');
console.log('CAPTURED:', {
  widthMm: project.board.widthMm,
  heightMm: project.board.heightMm,
  outlinePts: project.board.outline?.length,
  footprints: project.pcb.footprints.length,
  components: project.schematic.components.length,
});

// 2. Read live PCB geometry
const reader = readPcbGeometryScript(PCB_ID);
const read = await invokeScript(reader + 'return await readBoard();', { sessionId: SESSION_ID, mutating: false });
if (!read.ok || !read.value) {
  console.error('READ PCB FAILED:', read);
  process.exit(1);
}
const native = read.value as NativePcb;
if (native.project !== PROJ_UUID) {
  console.error('WRONG PROJECT:', native.project);
  process.exit(1);
}
const mismatches = comparePadNets(native, project);
if (mismatches.length) {
  console.error('PAD NET MISMATCHES:', mismatches);
  process.exit(1);
}
if (native.copper || native.vias || native.regions || native.pours) {
  console.error('PCB NOT CLEAN:', { copper: native.copper, vias: native.vias, regions: native.regions, pours: native.pours });
  process.exit(1);
}

// 3. Build memory-only router copy with virtual left-antenna blocker (NOT written to PCB1!)
// Antenna keepout zone: x in [0.0, 7.4] mm, y in [19.8, 38.2] mm (clear of U1 pin 1/40 at x=7.72mm)
const boardX0 = Math.min(...native.outline.map((p) => p.x));
const boardY0 = Math.min(...native.outline.map((p) => p.y));
const antennaBlockMil = {
  number: 'ANT_BLK',
  net: '__ANT_KEEPOUT__',
  x: boardX0 + (3.6 / MM_PER_MIL),
  y: boardY0 + (29.0 / MM_PER_MIL),
  width: 6.4 / MM_PER_MIL,  // covers x=[0.4..6.8] mm
  height: 17.6 / MM_PER_MIL, // covers y=[20.2..37.8] mm
  layer: 12,
  hole: true,
  shape: 'rect' as const,
};
const nativeForRouter: NativePcb = {
  ...native,
  pads: [...native.pads, antennaBlockMil],
};

const netRoles = resolveProjectNetRoles(project);
console.log('PADS FOR ROUTER:', nativeForRouter.pads.length, '(incl. 8 NPTH holes + 1 virtual antenna blocker)');
const x0Mil = Math.min(...nativeForRouter.outline.map((p) => p.x));
const y0Mil = Math.min(...nativeForRouter.outline.map((p) => p.y));
const normOutline = nativeForRouter.outline.map((p) => ({ x: (p.x - x0Mil) * MM_PER_MIL, y: (p.y - y0Mil) * MM_PER_MIL }));
const normBoard = {
  ...project.board,
  outline: normOutline,
  widthMm: Math.max(...normOutline.map((p) => p.x)),
  heightMm: Math.max(...normOutline.map((p) => p.y)),
};
const normFootprints: PcbFootprint[] = nativeForRouter.pads.map((p, i) => ({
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
  netRoles,
  strategy: {
    gridStepMm: 0.25,
    maxSearchNodes: 40000,
    maxRetryPasses: 4,
    maxPowerPasses: 3,
    maxRepairPasses: 6,
    netOrder: 'short_first',
  },
});
console.log('ROUTER FINISHED IN', ((Date.now() - t0) / 1000).toFixed(1), 's');
const plan = { ...routed, x0: x0Mil, y0: y0Mil };

if (!plan.tracks.length) {
  console.error('ROUTER PRODUCED 0 TRACKS:', plan.connectivity, plan.stats);
  process.exit(1);
}

const trackLen = (net: string) =>
  plan.tracks
    .filter((t) => t.net === net)
    .reduce(
      (sum, t) =>
        sum +
        t.points
          .slice(1)
          .reduce((s, p, i) => s + Math.hypot(p.x - t.points[i].x, p.y - t.points[i].y), 0),
      0,
    );

const usbStats = {
  D_plus: Number(trackLen('D+').toFixed(3)),
  D_minus: Number(trackLen('D-').toFixed(3)),
  USB_DP: Number(trackLen('USB_DP').toFixed(3)),
  USB_DM: Number(trackLen('USB_DM').toFixed(3)),
  totalP: Number((trackLen('D+') + trackLen('USB_DP')).toFixed(3)),
  totalN: Number((trackLen('D-') + trackLen('USB_DM')).toFixed(3)),
  skewMm: Number(Math.abs((trackLen('D+') + trackLen('USB_DP')) - (trackLen('D-') + trackLen('USB_DM'))).toFixed(3)),
};
console.log('USB LENGTH CHECK:', usbStats);

// Audit ALL 8 mounting holes + left antenna keepout x=[0..7.4], y=[19.8..38.2]
const HOLES: Array<[string, number, number, number]> = [
  ['M3_BL', 4.0, 4.0, 2.0],
  ['M3_BR', 46.0, 4.0, 2.0],
  ['M3_TL', 4.0, 52.0, 2.0],
  ['M3_TR', 46.0, 52.0, 2.0],
  ['MH1', 11.49, 47.51, 2.15],
  ['MH2', 38.49, 47.51, 2.15],
  ['MH3', 11.49, 9.79, 2.15],
  ['MH4', 38.49, 9.79, 2.15],
];
const holeViolations: string[] = [];
const antViolations: string[] = [];
const x0Mm = plan.x0 * MM_PER_MIL;
const y0Mm = plan.y0 * MM_PER_MIL;
for (const t of plan.tracks) {
  for (let i = 1; i < t.points.length; i++) {
    const ax = x0Mm + t.points[i - 1].x, ay = y0Mm + t.points[i - 1].y;
    const bx = x0Mm + t.points[i].x, by = y0Mm + t.points[i].y;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
    for (const [lbl, hx, hy, minR] of HOLES) {
      const u = Math.max(0, Math.min(1, ((hx - ax) * dx + (hy - ay) * dy) / l2));
      const d = Math.hypot(hx - (ax + u * dx), hy - (ay + u * dy));
      if (d < minR) holeViolations.push(`${t.net}@${t.layer} d=${d.toFixed(2)}mm to ${lbl}`);
    }
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const px = ax + u * dx, py = ay + u * dy;
      if (px >= 0.0 && px <= 7.4 && py >= 19.8 && py <= 38.2) {
        antViolations.push(`${t.net}@${t.layer} (${px.toFixed(1)},${py.toFixed(1)})`);
        break;
      }
    }
  }
}

const summary = {
  tracks: plan.tracks.length,
  vias: plan.vias.length,
  requiredConnections: plan.connectivity.requiredConnections,
  openConnections: plan.connectivity.openConnections,
  gaps: plan.connectivity.gaps.map((g) => ({ net: g.net, islands: g.islands })),
  holeViolations: holeViolations.length,
  holeSample: holeViolations.slice(0, 10),
  antViolations: antViolations.length,
  antSample: antViolations.slice(0, 10),
};
console.log('PLAN SUMMARY:', JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(OUT_DIR, 'pcb3-plan.json'), JSON.stringify({ usbStats, summary, plan, holeViolations, antViolations }, null, 2), 'utf8');

if (antViolations.length > 0) {
  console.error('ABORT WRITE: tracks entered U1 left antenna keepout!');
  process.exit(3);
}
if (plan.connectivity.openConnections > 5) {
  console.error('ABORT WRITE: openConnections > 5 (triggers re-plan)!', plan.connectivity.openConnections);
  process.exit(4);
}

// 4. Write tracks & vias transactionally (ZERO built-in auto-routing!)
const write = await invokeScript(reader + `
const plan = ${JSON.stringify(plan)};
const group = await eda.pcb_Document.beginCommandGroup('TideBot S3-v2 本地确定性 A* 布线（避开8孔与左侧天线）');
if (!group?.groupId) throw new Error('无法取得命令组');
const x = p => plan.x0 + p.x / 0.0254;
const y = p => plan.y0 + p.y / 0.0254;
let segments = 0;
let vias = 0;
try {
  for (const track of plan.tracks) {
    if (!['TOP', 'BOTTOM'].includes(track.layer)) throw Error('受保护的内层不能写入普通信号线');
    for (let i = 1; i < track.points.length; i++) {
      const a = track.points[i - 1], b = track.points[i];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.005) continue;
      const made = await eda.pcb_PrimitiveLine.create(track.net, track.layer === 'TOP' ? 1 : 2, x(a), y(a), x(b), y(b), track.widthMm / 0.0254, false);
      if (!made) throw new Error('无法写入走线 ' + track.net);
      segments++;
    }
  }
  for (const via of plan.vias) {
    const made = await eda.pcb_PrimitiveVia.create(via.net, x(via), y(via), via.drillMm / 0.0254, via.outerMm / 0.0254);
    if (!made) throw new Error('无法写入过孔 ' + via.net);
    vias++;
  }
  if (!await eda.pcb_Document.commitCommandGroup(group.groupId)) throw new Error('提交失败');
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(group.groupId);
  throw e;
}
const saved = await eda.pcb_Document.save();
return { segments, vias, saved };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 300_000 });

if (!write.ok) {
  console.error('WRITE FAILED:', write);
  process.exit(1);
}
console.log('WRITE OK:', write.value);

// 5. Verify ratlines & official DRC
const verify = await invokeScript(reader + `
await activate();
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  const busy = s && typeof s === 'object' && (s.running === true || s.status === 'running' || s.isCalculating === true);
  if (!busy) break;
  await new Promise(r => setTimeout(r, 800));
}
const rats = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc && (drc.violations || drc.items)) ? (drc.violations || drc.items) : [];
return {
  ratlines: rats?.total ?? null,
  drcCount: Math.max(drc?.totalCount ?? 0, list.length),
  drcSummary: list.slice(0, 60).map(v => ({ type: v.errorType ?? v.type ?? v.ruleName ?? null, x: v.x ?? null, y: v.y ?? null, desc: v.description ?? v.message ?? null })),
};
`, { sessionId: SESSION_ID, mutating: false, timeoutMs: 120_000 });

const result = { usbStats, summary, write: write.value, verify: verify.value };
fs.writeFileSync(path.join(OUT_DIR, 'pcb3-route-result.json'), JSON.stringify(result, null, 2), 'utf8');
console.log('VERIFY:', JSON.stringify(verify.value, null, 2));

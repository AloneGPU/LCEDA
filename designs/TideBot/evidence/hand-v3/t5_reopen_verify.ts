import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');
fs.mkdirSync(OUT_DIR, { recursive: true });

const sessRes = await listSessions();
const sid = sessRes?.sessions?.[0]?.sessionId;
if (!sid) throw new Error('No live EasyEDA Pro session found');

// 1. Save, CLOSE, REOPEN PCB1, rebuild pours OUTSIDE group, recalc ratlines, checkDetailed, export geometry + preview PNG
const reopenScript = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);

// Open & save first
const tab1 = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab1 || '${PCB_ID}', 15000);
const savedBeforeClose = await eda.pcb_Document.save();

// Explicitly CLOSE PCB1 (try tab id, then doc uuid)
let closedOk = false;
try {
  const cRes = await eda.dmt_EditorControl.closeDocument(tab1 || '${PCB_ID}');
  closedOk = cRes !== false;
} catch (e) {
  closedOk = false;
}
await new Promise(r => setTimeout(r, 1200));

// Explicitly REOPEN PCB1 from disk
const tab2 = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab2 || '${PCB_ID}', 20000);
await new Promise(r => setTimeout(r, 1000));

// Rebuild pours (outside any command group)
await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
await new Promise(r => setTimeout(r, 1500));

// Recalculate ratlines
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2000));
for (let i = 0; i < 25; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
const drcRaw = await eda.pcb_Drc.checkDetailed();
const drcList = Array.isArray(drcRaw) ? drcRaw : (drcRaw?.violations || drcRaw?.items || []);

const MM = 1 / 0.0254;
const comps = await eda.pcb_PrimitiveComponent.getAll();
const pads = await eda.pcb_PrimitivePad.getAll();
const lines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const vias = await eda.pcb_PrimitiveVia.getAll();
const pours = await eda.pcb_PrimitivePour.getAll().catch(() => []);
const regions = await eda.pcb_PrimitiveRegion.getAll().catch(() => []);

const parts = comps.map(c => ({
  des: c.getState_Designator(),
  pid: c.getState_PrimitiveId(),
  x: +(c.getState_X()/MM).toFixed(4),
  y: +(c.getState_Y()/MM).toFixed(4),
  rot: c.getState_Rotation(),
  lay: c.getState_Layer(),
  uid: c.getState_UniqueId?.() || '',
  lcsc: c.getState_SupplierId?.() || '',
  fp: c.getState_FootprintName?.() || '',
}));
const lineArr = lines.map(l => [
  l.getState_PrimitiveId(),
  l.getState_Net() || '',
  l.getState_Layer(),
  +(l.getState_StartX()/MM).toFixed(4),
  +(l.getState_StartY()/MM).toFixed(4),
  +(l.getState_EndX()/MM).toFixed(4),
  +(l.getState_EndY()/MM).toFixed(4),
  l.getState_LineWidth(),
]);
const viaArr = vias.map(v => ({
  id: v.getState_PrimitiveId(),
  net: v.getState_Net() || '',
  x: +(v.getState_X()/MM).toFixed(4),
  y: +(v.getState_Y()/MM).toFixed(4),
  hole: v.getState_HoleDiameter(),
  dia: v.getState_Diameter(),
}));
const padArr = pads.map(p => ({
  id: p.getState_PrimitiveId(),
  num: String(p.getState_PadNumber() || ''),
  net: p.getState_Net() || '',
  lay: p.getState_Layer(),
  x: +(p.getState_X()/MM).toFixed(4),
  y: +(p.getState_Y()/MM).toFixed(4),
  rot: p.getState_Rotation(),
  pad: p.getState_Pad(),
}));

const dr = {
  savedBeforeClose,
  closedOk,
  reopenedTab: tab2 || PCB_ID_FALLBACK,
  state: drcList.length === 0 && (rats?.total ?? 0) === 0 ? 'passed' : 'failed',
  count: drcList.length,
  air: rats?.total ?? null,
  parts: comps.length,
  tracks: lines.length,
  vias: vias.length,
  pours: pours.length,
  regions: regions.length,
  violations: drcList,
  ratlines: rats?.items || [],
};

// Export PNG preview using zoomToBoardOutline + getCurrentRenderedAreaImage
let pngB64 = null;
let pngErr = null;
try {
  await eda.dmt_EditorControl.zoomToBoardOutline?.()
    .catch(async () => { await eda.dmt_EditorControl.zoomToAllPrimitives?.(); });
  await new Promise(r => setTimeout(r, 1200));
  const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage?.();
  if (typeof img === 'string') {
    pngB64 = img.includes(',') ? img.split(',')[1] : img;
  } else if (img && typeof img.arrayBuffer === 'function') {
    const ab = await img.arrayBuffer();
    const bytes = new Uint8Array(ab);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    pngB64 = btoa(bin);
  } else if (img && img.data) {
    pngB64 = String(img.data);
  } else {
    pngErr = 'getCurrentRenderedAreaImage returned ' + typeof img;
  }
} catch (e) {
  pngErr = String(e);
}

return { pcb: { parts, lines: lineArr, vias: viaArr, pads: padArr }, dr, pngB64, pngErr };
`.replace('PCB_ID_FALLBACK', `'${PCB_ID}'`);

console.log('1/4 Reopening PCB1 & capturing DRC/geometry/preview...');
const pcbRes = await invokeScript(reopenScript, { sessionId: sid, mutating: false, timeoutMs: 150_000 });
if (!pcbRes.ok) throw new Error('reopen failed: ' + JSON.stringify(pcbRes));
fs.writeFileSync(path.join(OUT_DIR, 'rearFinalPCB.json'), JSON.stringify(pcbRes.value.pcb, null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'rearFinalDR.json'), JSON.stringify(pcbRes.value.dr, null, 2), 'utf8');
if (pcbRes.value.pngB64) {
  const buf = Buffer.from(pcbRes.value.pngB64, 'base64');
  fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview.png'), buf);
  console.log('SAVED pcb-preview.png:', buf.length, 'bytes');
} else {
  console.warn('PNG EXPORT ISSUE:', pcbRes.value.pngErr);
}
console.log('REOPENED PCB1 DR:', {
  savedBeforeClose: pcbRes.value.dr.savedBeforeClose,
  closedOk: pcbRes.value.dr.closedOk,
  state: pcbRes.value.dr.state,
  count: pcbRes.value.dr.count,
  air: pcbRes.value.dr.air,
  parts: pcbRes.value.dr.parts,
  tracks: pcbRes.value.dr.tracks,
  vias: pcbRes.value.dr.vias,
  pours: pcbRes.value.dr.pours,
  regions: pcbRes.value.dr.regions,
});

// 2. Re-capture live 4-page schematic & ERC (confirm ZERO changes!)
console.log('2/4 Capturing live 4-page schematic & ERC...');
const schScript = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);
const schs = await eda.dmt_Schematic.getAllSchematicsInfo();
const s = schs[0];
const pages = [];
for (const pg of s.page) {
  const tab = await eda.dmt_EditorControl.openDocument(pg.uuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tab || pg.uuid, 15000);
  const comps = await eda.sch_PrimitiveComponent.getAll();
  const wires = await eda.sch_PrimitiveWire.getAll();
  pages.push({ name: pg.name, uuid: pg.uuid, comps: comps.length, wires: wires.length });
}
const drc = await eda.sch_Drc.check(true, false, true);
const net = await eda.sch_Netlist.getNetlist('Protel2');
// Re-focus PCB1 so user sees PCB1 active
await eda.dmt_EditorControl.openDocument('${PCB_ID}');
return { projUuid: proj.uuid, projName: proj.name, pages, drc, net };
`;
const schRes = await invokeScript(schScript, { sessionId: sid, mutating: false, timeoutMs: 90_000 });
if (!schRes.ok) throw new Error('rearSch failed: ' + JSON.stringify(schRes));
fs.writeFileSync(path.join(OUT_DIR, 'rearSch.json'), JSON.stringify(schRes.value, null, 2), 'utf8');
console.log('REAR SCH:', { pages: schRes.value.pages, drcLen: schRes.value.drc?.length, netBytes: schRes.value.net?.length });

// 3. Call workbench live/capture & v1/tools/audit
console.log('3/4 Running workbench live/capture & v1/tools/audit...');
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: sid,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-Rear-Display-hand-v3',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.1524, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
if (!capResp.ok || !capJson?.project) throw new Error('capture failed: ' + capResp.status);
fs.writeFileSync(path.join(OUT_DIR, 'capture.json'), JSON.stringify(capJson, null, 2), 'utf8');

const auditResp = await fetch('http://127.0.0.1:3102/api/v1/tools/audit', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ project: capJson.project }),
});
const auditJson = await auditResp.json();
fs.writeFileSync(path.join(OUT_DIR, 'audit.json'), JSON.stringify(auditJson, null, 2), 'utf8');
console.log('WORKBENCH AUDIT SUMMARY:', auditJson.summary);
console.log('WORKBENCH NON-INFO FINDINGS:', (auditJson.findings || [])
  .filter((f: any) => f.severity === 'warning' || f.severity === 'error')
  .map((f: any) => ({ id: f.id, code: f.code, sev: f.severity, title: f.title })));

// 4. Compute post-fix EXACT Dijkstra end-to-end USB report (usb-after-report.json)
console.log('4/4 Computing post-fix USB Dijkstra report...');
const pcb = pcbRes.value.pcb;
const capPcb = (capJson.project || capJson).pcb;
const byDes = Object.fromEntries(capPcb.footprints.map((f: any) => [f.designator, f]));
const padXY = (des: string, num: string): [number, number] => {
  const f = byDes[des];
  const p = f.pads.find((x: any) => String(x.number) === String(num));
  if (!p) throw new Error(`Missing pad ${des}-${num}`);
  return [+(f.x + p.x).toFixed(4), +(f.y + p.y).toFixed(4)];
};

function analyzePath(net: string, startPt: [number, number], endPt: [number, number]) {
  const segs = pcb.lines.filter((l: any[]) => l[1] === net).map((l: any[]) => ({
    id: l[0], lay: l[2], x1: l[3], y1: l[4], x2: l[5], y2: l[6], w: l[7],
    len: Math.hypot(l[5] - l[3], l[6] - l[4]),
  }));
  const vias = pcb.vias.filter((v: any) => v.net === net);
  const key = (lay: number, x: number, y: number) => `${lay}:${(Math.round(x * 20) / 20).toFixed(2)},${(Math.round(y * 20) / 20).toFixed(2)}`;
  const nodes = new Map<string, { lay: number; x: number; y: number; adj: Array<{ to: string; len: number; via: number; segId?: string }> }>();
  const ensure = (lay: number, x: number, y: number) => {
    const k = key(lay, x, y);
    if (!nodes.has(k)) nodes.set(k, { lay, x, y, adj: [] });
    return k;
  };
  const connectNearest = (pt: [number, number], layHint?: number) => {
    let bestK = '', bestD = 1e9;
    for (const [k, n] of nodes.entries()) {
      if (layHint !== undefined && n.lay !== layHint) continue;
      const d = Math.hypot(n.x - pt[0], n.y - pt[1]);
      if (d < bestD) { bestD = d; bestK = k; }
    }
    return { k: bestK, d: +bestD.toFixed(3) };
  };
  for (const s of segs) {
    const a = ensure(s.lay, s.x1, s.y1);
    const b = ensure(s.lay, s.x2, s.y2);
    nodes.get(a)!.adj.push({ to: b, len: s.len, via: 0, segId: s.id });
    nodes.get(b)!.adj.push({ to: a, len: s.len, via: 0, segId: s.id });
  }
  for (const v of vias) {
    const a = ensure(1, v.x, v.y);
    const b = ensure(2, v.x, v.y);
    nodes.get(a)!.adj.push({ to: b, len: 0, via: 1 });
    nodes.get(b)!.adj.push({ to: a, len: 0, via: 1 });
  }
  for (const s of segs) {
    const ptsOnSeg: Array<{ k: string; t: number }> = [];
    for (const [k, n] of nodes.entries()) {
      if (n.lay !== s.lay) continue;
      const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx * dx + dy * dy;
      if (l2 < 1e-6) continue;
      const t = ((n.x - s.x1) * dx + (n.y - s.y1) * dy) / l2;
      if (t >= -0.001 && t <= 1.001) {
        const d = Math.hypot(n.x - (s.x1 + t * dx), n.y - (s.y1 + t * dy));
        if (d <= 0.08) ptsOnSeg.push({ k, t });
      }
    }
    ptsOnSeg.sort((a, b) => a.t - b.t);
    for (let i = 1; i < ptsOnSeg.length; i++) {
      const ka = ptsOnSeg[i - 1].k, kb = ptsOnSeg[i].k;
      if (ka === kb) continue;
      const na = nodes.get(ka)!, nb = nodes.get(kb)!;
      const d = Math.hypot(nb.x - na.x, nb.y - na.y);
      na.adj.push({ to: kb, len: d, via: 0, segId: s.id });
      nb.adj.push({ to: ka, len: d, via: 0, segId: s.id });
    }
  }
  const sN = connectNearest(startPt, 1);
  const eN = connectNearest(endPt, 1);
  const dist = new Map<string, number>();
  const viaCnt = new Map<string, number>();
  dist.set(sN.k, 0); viaCnt.set(sN.k, 0);
  const visited = new Set<string>();
  while (true) {
    let best = '', bestD = 1e9;
    for (const [k, d] of dist.entries()) if (!visited.has(k) && d < bestD) { best = k; bestD = d; }
    if (!best || best === eN.k) break;
    visited.add(best);
    for (const e of nodes.get(best)!.adj) {
      const nd = bestD + e.len;
      if (nd < (dist.get(e.to) ?? 1e9)) {
        dist.set(e.to, nd);
        viaCnt.set(e.to, (viaCnt.get(best) ?? 0) + e.via);
      }
    }
  }
  const totalSegSum = +segs.reduce((a: number, s: any) => a + s.len, 0).toFixed(3);
  const pathLen = dist.has(eN.k) ? +dist.get(eN.k)!.toFixed(3) : null;
  const allTop = segs.every((s: any) => s.lay === 1);
  return {
    net, allTop, totalSegSumMm: totalSegSum, endToEndPathMm: pathLen,
    pathVias: viaCnt.get(eN.k) ?? null,
    totalNetVias: vias.length,
    snapErrMm: [sN.d, eN.d],
  };
}

// Check L2 GND reference continuity under USB nets (D+, D-, USB_DP, USB_DM)
const nonGndL2 = pcb.lines.filter((l: any[]) => l[2] === 2 && l[1] !== 'GND').map((l: any[]) => ({
  net: l[1], x1: l[3], y1: l[4], x2: l[5], y2: l[6], hw: ((l[7] || 6) * 0.0254) / 2,
}));
const distSegMm = (px: number, py: number, s: any) => {
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx*dx + dy*dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - s.x1)*dx + (py - s.y1)*dy) / l2));
  return Math.hypot(px - (s.x1 + t*dx), py - (s.y1 + t*dy));
};
function l2RefContinuity(net: string) {
  const segs = pcb.lines.filter((l: any[]) => l[1] === net && l[2] === 1);
  let total = 0, solid = 0;
  const crossings: Array<{ x: number; y: number; oppNet: string }> = [];
  for (const l of segs) {
    const len = Math.hypot(l[5] - l[3], l[6] - l[4]);
    const steps = Math.max(1, Math.ceil(len / 0.2));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = l[3] + t * (l[5] - l[3]), py = l[4] + t * (l[6] - l[4]);
      const hit = nonGndL2.find((o: any) => distSegMm(px, py, o) < 0.25 + o.hw);
      total++;
      if (!hit) solid++;
      else if (!crossings.some(c => c.oppNet === hit.net && Math.hypot(c.x - px, c.y - py) < 0.8)) {
        crossings.push({ x: +px.toFixed(2), y: +py.toFixed(2), oppNet: hit.net });
      }
    }
  }
  return { totalSamples: total, solidRefSamples: solid, solidRefPct: total ? +((solid / total) * 100).toFixed(1) : null, l2Crossings: crossings };
}

const segs = {
  // With D1 rotated 180°: D- goes A7/B7 -> D1-4 -> D1-3 -> R8-1; D+ goes A6/B6 -> D1-6 -> D1-1 -> R9-1
  dp_A6_to_D1_6: analyzePath('D+', padXY('J1', 'A6'), padXY('D1', '6')),
  dp_B6_to_D1_6: analyzePath('D+', padXY('J1', 'B6'), padXY('D1', '6')),
  dp_D1_6_to_D1_1: analyzePath('D+', padXY('D1', '6'), padXY('D1', '1')),
  dp_D1_1_to_R9_1: analyzePath('D+', padXY('D1', '1'), padXY('R9', '1')),
  dp_A6_to_R9_1: analyzePath('D+', padXY('J1', 'A6'), padXY('R9', '1')),
  dp_B6_to_R9_1: analyzePath('D+', padXY('J1', 'B6'), padXY('R9', '1')),
  dp_A6_to_B6_bridge: analyzePath('D+', padXY('J1', 'A6'), padXY('J1', 'B6')),
  dp_USB_DP: analyzePath('USB_DP', padXY('R9', '2'), padXY('U1', '14')),

  dm_A7_to_D1_4: analyzePath('D-', padXY('J1', 'A7'), padXY('D1', '4')),
  dm_B7_to_D1_4: analyzePath('D-', padXY('J1', 'B7'), padXY('D1', '4')),
  dm_D1_4_to_D1_3: analyzePath('D-', padXY('D1', '4'), padXY('D1', '3')),
  dm_D1_3_to_R8_1: analyzePath('D-', padXY('D1', '3'), padXY('R8', '1')),
  dm_A7_to_R8_1: analyzePath('D-', padXY('J1', 'A7'), padXY('R8', '1')),
  dm_B7_to_R8_1: analyzePath('D-', padXY('J1', 'B7'), padXY('R8', '1')),
  dm_A7_to_B7_bridge: analyzePath('D-', padXY('J1', 'A7'), padXY('J1', 'B7')),
  dm_USB_DM: analyzePath('USB_DM', padXY('R8', '2'), padXY('U1', '13')),

  uart_tx_to_j4: analyzePath('UART_TX', padXY('U1', '37'), padXY('J4', '2')),
  uart_tx_to_r25: analyzePath('UART_TX', padXY('U1', '37'), padXY('R25', '2')),
  uart_rx_to_j4: analyzePath('UART_RX', padXY('U1', '36'), padXY('J4', '3')),
};

const normDp = +(segs.dp_A6_to_R9_1.endToEndPathMm! + segs.dp_USB_DP.endToEndPathMm!).toFixed(3);
const flipDp = +(segs.dp_B6_to_R9_1.endToEndPathMm! + segs.dp_USB_DP.endToEndPathMm!).toFixed(3);
const normDm = +(segs.dm_A7_to_R8_1.endToEndPathMm! + segs.dm_USB_DM.endToEndPathMm!).toFixed(3);
const flipDm = +(segs.dm_B7_to_R8_1.endToEndPathMm! + segs.dm_USB_DM.endToEndPathMm!).toFixed(3);

const usbAfter = {
  summary: {
    d1Placement: { x: byDes['D1'].x, y: byDes['D1'].y, rotation: byDes['D1'].rotation },
    r8Placement: { x: byDes['R8'].x, y: byDes['R8'].y, rotation: byDes['R8'].rotation },
    r9Placement: { x: byDes['R9'].x, y: byDes['R9'].y, rotation: byDes['R9'].rotation },
    normal_A6_A7: {
      dpMm: normDp, dmMm: normDm, skewMm: +(normDp - normDm).toFixed(3),
      dpVias: (segs.dp_A6_to_R9_1.pathVias ?? 0) + (segs.dp_USB_DP.pathVias ?? 0),
      dmVias: (segs.dm_A7_to_R8_1.pathVias ?? 0) + (segs.dm_USB_DM.pathVias ?? 0),
    },
    flipped_B6_B7: {
      dpMm: flipDp, dmMm: flipDm, skewMm: +(flipDp - flipDm).toFixed(3),
      dpVias: (segs.dp_B6_to_R9_1.pathVias ?? 0) + (segs.dp_USB_DP.pathVias ?? 0),
      dmVias: (segs.dm_B7_to_R8_1.pathVias ?? 0) + (segs.dm_USB_DM.pathVias ?? 0),
    },
    bridgeStubsMm: {
      A6_to_B6: segs.dp_A6_to_B6_bridge.endToEndPathMm,
      A7_to_B7: segs.dm_A7_to_B7_bridge.endToEndPathMm,
    },
    allUsbTopZeroVia: ['D+','D-','USB_DP','USB_DM'].every(n =>
      pcb.lines.filter((l: any[]) => l[1] === n).every((l: any[]) => l[2] === 1) &&
      !pcb.vias.some((v: any) => v.net === n)
    ),
    l2GroundReference: {
      'D+': l2RefContinuity('D+'),
      'D-': l2RefContinuity('D-'),
      'USB_DP': l2RefContinuity('USB_DP'),
      'USB_DM': l2RefContinuity('USB_DM'),
    },
    stackupNote: 'JLCPCB 2-layer 1.6mm FR-4 (er≈4.4): tight 90Ω differential impedance is physically impractical at normal trace width/spacing (~1.5mm+ wide traces needed). Design relies on short total path (~15-17mm), zero layer transitions, symmetrical R8/R9 placement, and solid L2 GND reference under signal pair. Adequate for USB 2.0 Full-Speed (12 Mbps, ESP32-S3 native USB-Serial/JTAG). Validate normal/flipped enumeration & continuous flashing on physical sample.',
    uart_contention: {
      uart_tx: 'U1-37 (TX output) -> J4-2 & R25(1k)->U7-7(RXD input). Single driver, no conflict.',
      uart_rx: 'U1-36 (RX input) <- J4-3 & R24(1k)<-U7-6(CH340 TXD output). R24 limits short current <=3.3mA if external TTL drives J4-3 while CH340N is powered; do NOT transmit simultaneously from J4 and J7.',
    },
  },
  segments: segs,
};
fs.writeFileSync(path.join(OUT_DIR, 'usb-after-report.json'), JSON.stringify(usbAfter, null, 2), 'utf8');
console.log('USB AFTER SUMMARY:', JSON.stringify(usbAfter.summary, null, 2));

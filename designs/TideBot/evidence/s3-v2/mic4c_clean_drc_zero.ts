import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const grp = await eda.pcb_Document.beginCommandGroup('撤销跨线GND短线并改用底层/过孔连接+修复UART_TX断点');
if (!grp?.groupId) throw Error('no group');
let delGndLines = 0, uartBridged = 0, gndViasInPad = 0, gndBotStubs = 0;
try {
  // 1. Delete ALL 10 Top-layer GND straight stub lines added by mic4b (mic3 wrote ZERO GND lines!)
  const allLines = await eda.pcb_PrimitiveLine.getAll();
  for (const l of allLines) {
    if (l.getState_Net() === 'GND' && l.getState_Layer() === 1) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      delGndLines++;
    }
  }

  // 2. Reconnect the 4 tiny 17.7-mil UART_TX breaks left by shifting the 2 MH1 segments
  const ratsNow = await eda.pcb_Document.getRatlines();
  for (const rt of (ratsNow?.items || [])) {
    if (rt.net === 'UART_TX' && rt.length < 40) {
      if (await eda.pcb_PrimitiveLine.create('UART_TX', 1, rt.start.x, rt.start.y, rt.end.x, rt.end.y, 5, false)) {
        uartBridged++;
      }
    }
  }

  // 3. Recalculate ratlines & connect each remaining GND ratline via Bottom-layer GND plane (via-in-pad 10/18 mil where safe)
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 800));
}
const ratsMid = await eda.pcb_Document.getRatlines();
const gndRats = (ratsMid?.items || []).filter(r => r.net === 'GND');

// Connect isolated GND pads to Bottom GND plane using 10/18 mil vias (never crossing TOP signal lines!)
// First check which endpoint of each GND ratline is NOT yet connected to Bottom GND plane
const grp2 = await eda.pcb_Document.beginCommandGroup('GND 孤岛改用 10/18mil 过孔直连底层地平面');
if (!grp2?.groupId) throw Error('no group2');
try {
  const botLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 2);
  const existingVias = await eda.pcb_PrimitiveVia.getAll();
  const distSeg = (px, py, s) => {
    const x1=s.getState_StartX(), y1=s.getState_StartY(), x2=s.getState_EndX(), y2=s.getState_EndY();
    const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
    const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
    return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
  };
  const isClearBottom = (px, py) => {
    for (const s of botLines) if (s.getState_Net() !== 'GND' && distSeg(px, py, s) < 16) return false;
    for (const v of existingVias) if (Math.hypot(px - v.getState_X(), py - v.getState_Y()) < 22) return false;
    return true;
  };
  const usedPts = [];
  for (const rt of gndRats) {
    for (const pt of [rt.start, rt.end]) {
      if (usedPts.some(u => Math.hypot(u.x - pt.x, u.y - pt.y) < 10)) continue;
      usedPts.push(pt);
      // Only add a via if there isn't already a GND via within 22 mil of this pad
      const hasNearGndVia = existingVias.some(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X() - pt.x, v.getState_Y() - pt.y) < 22);
      if (hasNearGndVia) continue;
      if (isClearBottom(pt.x, pt.y)) {
        const v = await eda.pcb_PrimitiveVia.create('GND', pt.x, pt.y, 10, 18);
        if (v) { existingVias.push(v); gndViasInPad++; }
      }
    }
  }
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await eda.pcb_Document.commitCommandGroup(grp2.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp2.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 3000));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 800));
}
const ratsFinal = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const j2 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
const j2Pid = j2?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz').map(v => ({
  xMm: Number(((v.position?.x || 0) * 0.0254).toFixed(2)),
  yMm: Number(((v.position?.y || 0) * 0.0254).toFixed(2)),
  layers: v.layerIds,
  o1t: v.obj1Type, o2t: v.obj2Type,
  distMm: Number(((v.minDistance || 0) * 0.0254).toFixed(3)),
  clrMm: Number(((v.clearance || 0) * 0.0254).toFixed(3)),
}));
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  delGndLines, uartBridged, gndViasInPad, gndBotStubs,
  saved, totalLines, totalVias,
  ratlines: ratsFinal?.total ?? null,
  ratsItems: (ratsFinal?.items || []).slice(0, 20),
  drcCount: list.length,
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe: safe.slice(0, 20),
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
if (!r.ok) {
  console.error('MIC4C FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

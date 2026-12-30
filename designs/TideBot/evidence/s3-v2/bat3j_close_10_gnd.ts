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

const MM = 1 / 0.0254;
const allPads = await eda.pcb_PrimitivePad.getAll();
const nonGndL1 = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 1 && l.getState_Net() !== 'GND');
const nonGndL2 = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 2 && l.getState_Net() !== 'GND');
const allVias = await eda.pcb_PrimitiveVia.getAll();
const comps = await eda.pcb_PrimitiveComponent.getAll();
const u3 = comps.find(c => c.getState_Designator() === 'U3');
const u3cx = u3?.getState_X() ?? 0, u3cy = u3?.getState_Y() ?? 0;

const distSeg = (px, py, s) => {
  const x1=s.getState_StartX(), y1=s.getState_StartY(), x2=s.getState_EndX(), y2=s.getState_EndY();
  const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
  const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
  return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
};
const viaClear = (vx, vy, reqL2Pad = 17) => {
  const xMm = vx * 0.0254, yMm = vy * 0.0254;
  if (xMm < 1.2 || xMm > 52.8 || yMm < 1.2 || yMm > 58.8) return false;
  if (xMm < 9.2 && yMm > 21.3 && yMm < 40.7) return false;
  if (Math.hypot(xMm - 24.1, yMm - 4.85) < 1.5 || Math.hypot(xMm - 29.9, yMm - 4.85) < 1.5) return false;
  for (const p of allPads) {
    const g = p.getState_Pad();
    const pr = Math.hypot(Array.isArray(g) && g[1] ? g[1] : 20, Array.isArray(g) && g[2] ? g[2] : 20) / 2;
    if (Math.hypot(vx - p.getState_X(), vy - p.getState_Y()) < pr + reqL2Pad) return false;
  }
  for (const v of allVias) if (Math.hypot(vx - v.getState_X(), vy - v.getState_Y()) < 26) return false;
  for (const s of [...nonGndL1, ...nonGndL2]) if (distSeg(vx, vy, s) < 16.5 + (s.getState_LineWidth?.() || 6) / 2) return false;
  return true;
};
const segClear = (x1, y1, x2, y2, layerLines, lay) => {
  const len = Math.hypot(x2-x1, y2-y1);
  const steps = Math.max(4, Math.ceil(len / 4));
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const px = x1 + u*(x2-x1), py = y1 + u*(y2-y1);
    const xMm = px * 0.0254, yMm = py * 0.0254;
    if (xMm < 1.0 || xMm > 53.0 || yMm < 1.0 || yMm > 59.0) return false;
    if (xMm < 9.0 && yMm > 21.5 && yMm < 40.5) return false;
    for (const s of layerLines) if (distSeg(px, py, s) < 9.0 + (s.getState_LineWidth?.() || 6) / 2) return false;
    for (const p of allPads) {
      if (p.getState_Net() === 'GND') continue;
      if (p.getState_Layer() !== lay && p.getState_Layer() !== 12) continue;
      const g = p.getState_Pad();
      const pr = Math.max(Array.isArray(g) && g[1] ? g[1] : 20, Array.isArray(g) && g[2] ? g[2] : 20) / 2;
      if (Math.hypot(px - p.getState_X(), py - p.getState_Y()) < pr + 9.0) return false;
    }
    for (const v of allVias) {
      if (v.getState_Net() === 'GND') continue;
      if (Math.hypot(px - v.getState_X(), py - v.getState_Y()) < 19.0) return false;
    }
  }
  return true;
};

// Inspect BOTH endpoints of every GND ratline & add safe GND via on Layer 2 to EACH un-via'd SMD endpoint
const rats0 = await eda.pcb_Document.getRatlines();
const log = { addedVias: 0, addedSegs: 0, u3Bridges: 0, endpoints: [] };

const dropSafeViaForPoint = async (px, py, label) => {
  // Check if there's already a GND via within 0.35mm of (px,py)
  const hasViaNear = allVias.some(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X() - px, v.getState_Y() - py) < 0.35 * MM);
  if (hasViaNear) return 'has_via';
  const isU3 = Math.hypot(px - u3cx, py - u3cy) < 70;
  for (const distMm of [0.55, 0.85, 1.15, 1.5, 1.9, 2.4, 3.0]) {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const vx = px + Math.cos(a) * distMm * MM, vy = py + Math.sin(a) * distMm * MM;
      if (isU3 && ((vx - u3cx)*(px - u3cx) + (vy - u3cy)*(py - u3cy) < -5)) continue;
      if (!viaClear(vx, vy)) continue;
      if (!segClear(px, py, vx, vy, nonGndL1, 1)) continue;
      const mv = await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20);
      if (mv) {
        await eda.pcb_PrimitiveLine.create('GND', 1, px, py, vx, vy, 5, false);
        allVias.push(mv); log.addedVias++; log.addedSegs++;
        return 'via_added@' + (vx*0.0254).toFixed(2) + ',' + (vy*0.0254).toFixed(2);
      }
    }
  }
  return 'no_spot';
};

const grp = await eda.pcb_Document.beginCommandGroup('TideBot 双端补齐GND过孔并清零全部飞线');
try {
  // Explicitly bridge U3's outer-edge GND pairs (1-4 / 8-9) strictly on edge (never inside center!)
  const u3Pairs = [
    [36.76, 35.66, 36.76, 35.16],
    [34.81, 34.66, 34.81, 36.16],
  ];
  for (const [x1,y1,x2,y2] of u3Pairs) {
    if (segClear(x1*MM, y1*MM, x2*MM, y2*MM, nonGndL1, 1)) {
      await eda.pcb_PrimitiveLine.create('GND', 1, x1*MM, y1*MM, x2*MM, y2*MM, 5, false);
      log.u3Bridges++;
    }
  }

  // Unique endpoints from all GND ratlines
  const pts = [];
  const addPt = (p) => {
    if (!pts.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 3)) pts.push({ x: p.x, y: p.y });
  };
  for (const r of (rats0?.items || [])) {
    if (r.net !== 'GND') continue;
    addPt(r.start); addPt(r.end);
  }
  for (const pt of pts) {
    const res = await dropSafeViaForPoint(pt.x, pt.y);
    log.endpoints.push({ x: +(pt.x*0.0254).toFixed(2), y: +(pt.y*0.0254).toFixed(2), res });
  }

  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

// Rebuild pours OUTSIDE command group!
await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
await new Promise(r => setTimeout(r, 1200));
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
const saved = await eda.pcb_Document.save();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const j2Pid = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz');
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  log, saved, totalLines, totalVias,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe: safe.map(v => ({ xMm: +((v.position?.x||0)*0.0254).toFixed(2), yMm: +((v.position?.y||0)*0.0254).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type, d: +((v.minDistance||0)*0.0254).toFixed(3), c: +((v.clearance||0)*0.0254).toFixed(3) })),
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('BAT3J FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

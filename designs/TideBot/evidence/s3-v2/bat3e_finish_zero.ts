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
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 收口最后1条安全间距与15条GND飞线');
if (!grp?.groupId) throw Error('no group');
let log = { fixedLastSafe: false, addedGndVias: 0, addedGndSegs: 0, remGndPads: [] };
try {
  // 1. Fix the single remaining Safe Spacing track (9d49d4aa50b6db60 at 26.54,6.95)
  const allLines0 = await eda.pcb_PrimitiveLine.getAll();
  const sLine = allLines0.find(l => l.getState_PrimitiveId() === '9d49d4aa50b6db60');
  if (sLine) {
    // Shift track slightly left (-0.10mm) and width 5 mil (0.127mm) so clearance to J1 pad > 0.16mm!
    const sx = sLine.getState_StartX(), sy = sLine.getState_StartY();
    const ex = sLine.getState_EndX(), ey = sLine.getState_EndY();
    await eda.pcb_PrimitiveLine.modify('9d49d4aa50b6db60', {
      startX: sx, startY: sy,
      endX: Math.round(ex - 0.12 * MM), endY: ey,
      lineWidth: 5,
    });
    // Also keep any segment starting at old (ex, ey) continuous
    for (const l of allLines0) {
      if (l.getState_Net() === 'D-' && l.getState_Layer() === 1 && l.getState_PrimitiveId() !== '9d49d4aa50b6db60') {
        if (Math.hypot(l.getState_StartX() - ex, l.getState_StartY() - ey) < 2) {
          await eda.pcb_PrimitiveLine.modify(l.getState_PrimitiveId(), { startX: Math.round(ex - 0.12 * MM), startY: ey });
        } else if (Math.hypot(l.getState_EndX() - ex, l.getState_EndY() - ey) < 2) {
          await eda.pcb_PrimitiveLine.modify(l.getState_PrimitiveId(), { endX: Math.round(ex - 0.12 * MM), endY: ey });
        }
      }
    }
    log.fixedLastSafe = true;
  }

  // 2. For every GND ratline, try dropping a safe 12/20 mil GND via on its copper island (within 1.5mm)
  //    OR route a clean short GND trace on Layer 1 to its nearest GND neighbor / pour!
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 15; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 700));
}
let rats = await eda.pcb_Document.getRatlines();
const allPads = await eda.pcb_PrimitivePad.getAll();
const padById = {};
for (const p of allPads) padById[p.getState_PrimitiveId()] = p;
const nonGndL1 = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 1 && l.getState_Net() !== 'GND');
const nonGndL2 = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 2 && l.getState_Net() !== 'GND');
const allVias = await eda.pcb_PrimitiveVia.getAll();
const distSeg = (px, py, s) => {
  const x1=s.getState_StartX(), y1=s.getState_StartY(), x2=s.getState_EndX(), y2=s.getState_EndY();
  const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
  const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
  return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
};
const safeVia = (vx, vy, allowGndPadId) => {
  const xMm = vx * 0.0254, yMm = vy * 0.0254;
  if (xMm < 1.2 || xMm > 52.8 || yMm < 1.2 || yMm > 58.8) return false;
  if (xMm < 9.2 && yMm > 21.3 && yMm < 40.7) return false;
  if (Math.hypot(xMm - 24.1, yMm - 4.85) < 1.5 || Math.hypot(xMm - 29.9, yMm - 4.85) < 1.5) return false;
  for (const p of allPads) {
    if (p.getState_PrimitiveId() === allowGndPadId) continue;
    const g = p.getState_Pad();
    const pr = Math.hypot(Array.isArray(g) && g[1] ? g[1] : 20, Array.isArray(g) && g[2] ? g[2] : 20) / 2;
    const req = p.getState_Net() === 'GND' ? pr + 10 : pr + 17;
    if (Math.hypot(vx - p.getState_X(), vy - p.getState_Y()) < req) return false;
  }
  for (const v of allVias) if (Math.hypot(vx - v.getState_X(), vy - v.getState_Y()) < 28) return false;
  for (const s of [...nonGndL1, ...nonGndL2]) if (distSeg(vx, vy, s) < 17 + (s.getState_LineWidth?.() || 6) / 2) return false;
  return true;
};

// Also check ALL unique GND pads from ratlines and drop a safe GND via directly (or via short L1 spoke)
// NOTE: Also allow via-in-pad on U1's big thermal pad (if present)!
const grp2 = await eda.pcb_Document.beginCommandGroup('GND孤岛过孔直连底层地平面');
try {
  const ratPads = new Set();
  for (const r of (rats?.items || [])) {
    if (r.net !== 'GND') continue;
    if (padById[r.startId]) ratPads.add(r.startId);
    if (padById[r.endId]) ratPads.add(r.endId);
  }
  // Collect connected GND pads so we can bridge to them cleanly if needed
  const comps = await eda.pcb_PrimitiveComponent.getAll();
  const u3 = comps.find(c => c.getState_Designator() === 'U3');
  const u3cx = u3?.getState_X() ?? 0, u3cy = u3?.getState_Y() ?? 0;

  for (const pid of ratPads) {
    const p = padById[pid];
    if (!p || p.getState_Net() !== 'GND') continue;
    const px = p.getState_X(), py = p.getState_Y();
    let placed = false;
    // Direct pad-center check (ONLY safe on large pads or empty layer 2!)
    const g = p.getState_Pad();
    const minSide = Math.min(Array.isArray(g) && g[1] ? g[1] : 0, Array.isArray(g) && g[2] ? g[2] : 0);
    if (minSide >= 26 && safeVia(px, py, pid)) {
      const mv = await eda.pcb_PrimitiveVia.create('GND', px, py, 12, 20);
      if (mv) { allVias.push(mv); log.addedGndVias++; placed = true; }
    }
    if (!placed) {
      // Spiral search outward up to 2.2mm for a safe 12/20 mil GND via connected by short L1 trace
      const isU3 = Math.hypot(px - u3cx, py - u3cy) < 70;
      for (const distMm of [0.55, 0.85, 1.15, 1.5, 1.9, 2.3]) {
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * Math.PI * 2;
          const vx = px + Math.cos(a) * distMm * MM;
          const vy = py + Math.sin(a) * distMm * MM;
          // Keep U3 spokes strictly OUTWARD away from LGA-12 center!
          if (isU3 && ((vx - u3cx)*(px - u3cx) + (vy - u3cy)*(py - u3cy) < 0)) continue;
          if (!safeVia(vx, vy, pid)) continue;
          // Verify L1 spoke clear of non-GND lines & pads
          let okSeg = true;
          for (const s of nonGndL1) {
            for (const u of [0.25, 0.5, 0.75, 1.0]) {
              if (distSeg(px + u*(vx-px), py + u*(vy-py), s) < 9.5 + (s.getState_LineWidth?.() || 6) / 2) { okSeg = false; break; }
            }
            if (!okSeg) break;
          }
          if (!okSeg) continue;
          const mv = await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20);
          if (mv) {
            await eda.pcb_PrimitiveLine.create('GND', 1, px, py, vx, vy, 5.5, false);
            allVias.push(mv);
            log.addedGndVias++;
            log.addedGndSegs++;
            placed = true;
            break;
          }
        }
        if (placed) break;
      }
    }
    if (!placed) log.remGndPads.push({ x: +(px*0.0254).toFixed(2), y: +(py*0.0254).toFixed(2), minSide });
  }

  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await eda.pcb_Document.commitCommandGroup(grp2.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp2.groupId); throw e; }

await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 800));
}
rats = await eda.pcb_Document.getRatlines();
const saved = await eda.pcb_Document.save();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const comps2 = await eda.pcb_PrimitiveComponent.getAll();
const j2Pid = comps2.find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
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
  log, saved, totalLines, totalVias,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  drcCount: list.length, byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 240_000 });
if (!r.ok) { console.error('BAT3E FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

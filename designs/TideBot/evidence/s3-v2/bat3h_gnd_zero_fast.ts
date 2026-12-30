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
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 清零最后1条Safe Spacing与10条GND飞线');
if (!grp?.groupId) throw Error('no group');
let log = { delMhRegions: 0, fixedSafe: false, addedSegs: 0, addedVias: 0, failed: [], regionNames: [] };

try {
  // 1. Delete any remaining MH keepout regions (by name OR bbox center)
  const mhPts = [[13.5,50.5],[40.5,50.5],[13.5,12.78],[40.5,12.78]];
  for (const r of (await eda.pcb_PrimitiveRegion.getAll().catch(() => []))) {
    const nm = String(r.getState_RegionName?.() || '');
    log.regionNames.push(nm);
    if (/MH[1-4]/i.test(nm)) {
      await eda.pcb_PrimitiveRegion.delete(r.getState_PrimitiveId()).catch(() => {});
      log.delMhRegions++;
    }
  }

  // 2. Fix the single remaining Safe Spacing track dynamically via checkDetailed()
  const drc0 = await eda.pcb_Drc.checkDetailed();
  const list0 = Array.isArray(drc0) ? drc0 : (drc0?.violations || drc0?.items || []);
  const allLines0 = await eda.pcb_PrimitiveLine.getAll();
  for (const v of list0.filter(x => x.ruleName === 'copperThickness1oz')) {
    const l = allLines0.find(x => x.getState_PrimitiveId() === v.obj1 || x.getState_PrimitiveId() === v.obj2);
    if (!l) continue;
    const lid = l.getState_PrimitiveId();
    const sx = l.getState_StartX(), sy = l.getState_StartY();
    const ex = l.getState_EndX(), ey = l.getState_EndY();
    // Move endpoint away from violation pad (vx, vy) by ~0.08mm perpendicular / left
    const nx = Math.round(ex - 0.08 * MM);
    await eda.pcb_PrimitiveLine.modify(lid, { endX: nx, endY: ey, lineWidth: 5 });
    for (const o of allLines0) {
      if (o.getState_PrimitiveId() === lid || o.getState_Layer() !== l.getState_Layer() || o.getState_Net() !== l.getState_Net()) continue;
      if (Math.hypot(o.getState_StartX() - ex, o.getState_StartY() - ey) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { startX: nx, startY: ey });
      } else if (Math.hypot(o.getState_EndX() - ex, o.getState_EndY() - ey) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { endX: nx, endY: ey });
      }
    }
    log.fixedSafe = true;
  }

  // 3. Fast geometric L1/L2 GND escape for all remaining ratline pairs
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
  const segClear = (x1, y1, x2, y2, layerLines, lay) => {
    const len = Math.hypot(x2-x1, y2-y1);
    const steps = Math.max(4, Math.ceil(len / 5));
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const px = x1 + u*(x2-x1), py = y1 + u*(y2-y1);
      const xMm = px * 0.0254, yMm = py * 0.0254;
      if (xMm < 1.0 || xMm > 53.0 || yMm < 1.0 || yMm > 59.0) return false;
      if (xMm < 9.0 && yMm > 21.5 && yMm < 40.5) return false;
      for (const s of layerLines) {
        if (distSeg(px, py, s) < 9.2 + (s.getState_LineWidth?.() || 6) / 2) return false;
      }
      for (const p of allPads) {
        if (p.getState_Net() === 'GND') continue;
        if (p.getState_Layer() !== lay && p.getState_Layer() !== 12) continue;
        const g = p.getState_Pad();
        const w = Array.isArray(g) && g[1] ? g[1] : 20, h = Array.isArray(g) && g[2] ? g[2] : 20;
        const pr = Math.max(w, h) / 2;
        if (Math.hypot(px - p.getState_X(), py - p.getState_Y()) < pr + 9.2) return false;
      }
      for (const v of allVias) {
        if (v.getState_Net() === 'GND') continue;
        if (Math.hypot(px - v.getState_X(), py - v.getState_Y()) < 19.5) return false;
      }
    }
    return true;
  };
  const viaClear = (vx, vy) => {
    const xMm = vx * 0.0254, yMm = vy * 0.0254;
    if (xMm < 1.2 || xMm > 52.8 || yMm < 1.2 || yMm > 58.8) return false;
    if (xMm < 9.2 && yMm > 21.3 && yMm < 40.7) return false;
    if (Math.hypot(xMm - 24.1, yMm - 4.85) < 1.5 || Math.hypot(xMm - 29.9, yMm - 4.85) < 1.5) return false;
    for (const p of allPads) {
      const g = p.getState_Pad();
      const pr = Math.hypot(Array.isArray(g) && g[1] ? g[1] : 20, Array.isArray(g) && g[2] ? g[2] : 20) / 2;
      if (Math.hypot(vx - p.getState_X(), vy - p.getState_Y()) < pr + 16.5) return false;
    }
    for (const v of allVias) if (Math.hypot(vx - v.getState_X(), vy - v.getState_Y()) < 26) return false;
    for (const s of [...nonGndL1, ...nonGndL2]) if (distSeg(vx, vy, s) < 16.5 + (s.getState_LineWidth?.() || 6) / 2) return false;
    return true;
  };

  // Explicit fast connection: first try direct 1-seg or L-shaped 2-seg on Layer 1 for each ratline pair;
  // if blocked, drop a safe 12/20 mil GND via near start/end and route straight on Layer 2!
  const ratsNow = await eda.pcb_Document.getRatlines();
  const tryConnectPair = async (ax, ay, bx, by) => {
    // 1. Direct Layer 1
    if (segClear(ax, ay, bx, by, nonGndL1, 1)) {
      await eda.pcb_PrimitiveLine.create('GND', 1, ax, ay, bx, by, 5, false);
      log.addedSegs++;
      return true;
    }
    // 2. L-shape Layer 1 (both elbows)
    for (const [mx, my] of [[bx, ay], [ax, by]]) {
      if (segClear(ax, ay, mx, my, nonGndL1, 1) && segClear(mx, my, bx, by, nonGndL1, 1)) {
        await eda.pcb_PrimitiveLine.create('GND', 1, ax, ay, mx, my, 5, false);
        await eda.pcb_PrimitiveLine.create('GND', 1, mx, my, bx, by, 5, false);
        log.addedSegs += 2;
        return true;
      }
    }
    // 3. Direct Layer 1 outward offset elbow (up to 1.2mm offset)
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    for (const off of [12, -12, 24, -24, 38, -38]) {
      const mx1 = ax + dx*0.25 + nx*off, my1 = ay + dy*0.25 + ny*off;
      const mx2 = ax + dx*0.75 + nx*off, my2 = ay + dy*0.75 + ny*off;
      if (segClear(ax, ay, mx1, my1, nonGndL1, 1) && segClear(mx1, my1, mx2, my2, nonGndL1, 1) && segClear(mx2, my2, bx, by, nonGndL1, 1)) {
        await eda.pcb_PrimitiveLine.create('GND', 1, ax, ay, mx1, my1, 5, false);
        await eda.pcb_PrimitiveLine.create('GND', 1, mx1, my1, mx2, my2, 5, false);
        await eda.pcb_PrimitiveLine.create('GND', 1, mx2, my2, bx, by, 5, false);
        log.addedSegs += 3;
        return true;
      }
    }
    // 4. Via drop from pad A to Layer 2, then bridge to pad B via or existing safe GND via on Layer 2
    for (const distMm of [0.5, 0.85, 1.25, 1.75]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const vx = ax + Math.cos(a) * distMm * MM, vy = ay + Math.sin(a) * distMm * MM;
        const isU3 = Math.hypot(ax - u3cx, ay - u3cy) < 70;
        if (isU3 && ((vx - u3cx)*(ax - u3cx) + (vy - u3cy)*(ay - u3cy) < 0)) continue;
        if (!viaClear(vx, vy) || !segClear(ax, ay, vx, vy, nonGndL1, 1)) continue;
        const mv = await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20);
        if (mv) {
          await eda.pcb_PrimitiveLine.create('GND', 1, ax, ay, vx, vy, 5, false);
          allVias.push(mv); log.addedVias++; log.addedSegs++;
          return true;
        }
      }
    }
    return false;
  };

  for (const r of (ratsNow?.items || [])) {
    if (r.net !== 'GND') continue;
    const ax = r.start.x, ay = r.start.y, bx = r.end.x, by = r.end.y;
    const ok = await tryConnectPair(ax, ay, bx, by) || await tryConnectPair(bx, by, ax, ay);
    if (!ok) log.failed.push({ x1: +(ax*0.0254).toFixed(2), y1: +(ay*0.0254).toFixed(2), x2: +(bx*0.0254).toFixed(2), y2: +(by*0.0254).toFixed(2) });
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
const saved = await eda.pcb_Document.save();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const comps2 = await eda.pcb_PrimitiveComponent.getAll();
const j2Pid = comps2.find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
const j2OtherCount = list.filter(v => v.ruleName === 'otherClearance' && (v.obj1 === j2Pid || v.obj2 === j2Pid)).length;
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
const mhCount = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^MH[1-4]$/i.test(String(p.getState_PadNumber() || ''))).length;
const m3Count = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^M3_/i.test(String(p.getState_PadNumber() || ''))).length;

return {
  log, saved, totalLines, totalVias, mhCount, m3Count,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  byRule, j2OtherCount,
  otherNonJ2Count: otherNonJ2.length,
  otherNonJ2: otherNonJ2.map(v => ({ o1t: v.obj1Type, o2t: v.obj2Type, x: +(v.position?.x*0.0254).toFixed(2), y: +(v.position?.y*0.0254).toFixed(2) })),
  safeCount: safe.length, safe,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('BAT3H FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

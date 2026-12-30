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

// Build precise oriented/AABB pad boxes (in mil)
const padBoxes = allPads.map(p => {
  const g = p.getState_Pad();
  const w = Array.isArray(g) && g[1] ? g[1] : 20;
  const h = Array.isArray(g) && g[2] ? g[2] : 20;
  const rot = Math.round(p.getState_Rotation() || 0) % 180;
  const hw = (rot === 90 ? h : w) / 2;
  const hh = (rot === 90 ? w : h) / 2;
  const x = p.getState_X(), y = p.getState_Y();
  return {
    id: p.getState_PrimitiveId(),
    net: p.getState_Net() || '',
    lay: p.getState_Layer(),
    x, y, x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh,
  };
});
const distBox = (px, py, b) => Math.hypot(Math.max(0, b.x0 - px, px - b.x1), Math.max(0, b.y0 - py, py - b.y1));
const distSeg = (px, py, s) => {
  const x1=s.getState_StartX(), y1=s.getState_StartY(), x2=s.getState_EndX(), y2=s.getState_EndY();
  const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
  const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
  return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
};

// Track clearance on L1 for 4.5-mil GND escape trace: 6.2 mil + 2.25 mil = 8.45 mil (strictly > 6 mil DRC!)
const cellOkL1 = (px, py, startId) => {
  const xMm = px * 0.0254, yMm = py * 0.0254;
  if (xMm < 0.8 || xMm > 53.2 || yMm < 0.8 || yMm > 59.2) return false;
  if (xMm < 9.0 && yMm > 21.5 && yMm < 40.5) return false;
  for (const s of nonGndL1) if (distSeg(px, py, s) < 8.6 + (s.getState_LineWidth?.() || 6) / 2) return false;
  for (const b of padBoxes) {
    if (b.id === startId || b.net === 'GND') continue;
    if (b.lay !== 1 && b.lay !== 12) continue;
    if (distBox(px, py, b) < 8.6) return false;
  }
  for (const v of allVias) {
    if (v.getState_Net() === 'GND') continue;
    if (Math.hypot(px - v.getState_X(), py - v.getState_Y()) < 18.6) return false;
  }
  return true;
};

// Safe 12/20 mil GND via (outer r = 10 mil, clearance = 6.2 mil -> 16.2 mil)
const viaOk = (px, py) => {
  const xMm = px * 0.0254, yMm = py * 0.0254;
  if (xMm < 1.2 || xMm > 52.8 || yMm < 1.2 || yMm > 58.8) return false;
  if (xMm < 9.2 && yMm > 21.3 && yMm < 40.7) return false;
  if (Math.hypot(xMm - 24.1, yMm - 4.85) < 1.5 || Math.hypot(xMm - 29.9, yMm - 4.85) < 1.5) return false;
  for (const s of [...nonGndL1, ...nonGndL2]) if (distSeg(px, py, s) < 16.6 + (s.getState_LineWidth?.() || 6) / 2) return false;
  for (const b of padBoxes) {
    if (b.net === 'GND' && b.lay === 1 && Math.hypot(px - b.x, py - b.y) < 14) continue; // skip only direct far-away? no keep clear
    if (distBox(px, py, b) < 16.6) return false;
  }
  for (const v of allVias) {
    if (Math.hypot(px - v.getState_X(), py - v.getState_Y()) < 26) return false;
  }
  return true;
};

// Find all unique GND pads currently appearing in ratlines (excluding points that already sit near a GND via!)
const rats0 = await eda.pcb_Document.getRatlines();
const targets = [];
for (const r of (rats0?.items || [])) {
  if (r.net !== 'GND') continue;
  for (const pt of [r.start, r.end]) {
    if (allVias.some(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X() - pt.x, v.getState_Y() - pt.y) < 0.35 * MM)) continue;
    const pad = padBoxes.find(b => b.net === 'GND' && Math.hypot(b.x - pt.x, b.y - pt.y) < 6);
    if (!pad) continue;
    if (!targets.some(t => t.id === pad.id)) targets.push(pad);
  }
}

const STEP = 4; // 4 mil (~0.10mm) fine local BFS grid
const MAX_R = 40; // +/- 40 cells = +/- 4.0 mm
const DIRS = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
const log = { targetCount: targets.length, routed: [], failed: [] };

const grp = await eda.pcb_Document.beginCommandGroup('TideBot 局部BFS精确逃逸连接最后GND孤岛');
try {
  for (const tp of targets) {
    const isU3 = Math.hypot(tp.x - u3cx, tp.y - u3cy) < 70;
    const key = (ix, iy) => ix + ',' + iy;
    const q = [[0, 0]];
    const prev = new Map();
    prev.set(key(0, 0), null);
    let goal = null;
    while (q.length && !goal) {
      const [cx, cy] = q.shift();
      const px = tp.x + cx * STEP, py = tp.y + cy * STEP;
      // Check if this cell can host a safe 12/20 mil GND via (and is NOT right on top of the SMD pad center)
      if ((cx !== 0 || cy !== 0) && Math.hypot(cx, cy) >= 3 && viaOk(px, py)) {
        goal = [cx, cy];
        break;
      }
      // Or check if we reached an EXISTING GND via!
      if ((cx !== 0 || cy !== 0) && allVias.some(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X() - px, v.getState_Y() - py) < 5)) {
        goal = [cx, cy];
        break;
      }
      for (const [dx, dy] of DIRS) {
        const nx = cx + dx, ny = cy + dy;
        if (Math.abs(nx) > MAX_R || Math.abs(ny) > MAX_R) continue;
        const k = key(nx, ny);
        if (prev.has(k)) continue;
        const npx = tp.x + nx * STEP, npy = tp.y + ny * STEP;
        if (isU3 && Math.hypot(npx - u3cx, npy - u3cy) < 30 && Math.hypot(px - u3cx, py - u3cy) < Math.hypot(npx - u3cx, npy - u3cy) ? false : false) {}
        if (!cellOkL1(npx, npy, tp.id)) continue;
        prev.set(k, [cx, cy]);
        q.push([nx, ny]);
      }
    }
    if (!goal) {
      log.failed.push({ x: +(tp.x*0.0254).toFixed(2), y: +(tp.y*0.0254).toFixed(2), explored: prev.size });
      continue;
    }
    // Reconstruct path & compress collinear runs
    const pathPts = [];
    let cur = goal;
    while (cur) {
      pathPts.push([tp.x + cur[0]*STEP, tp.y + cur[1]*STEP]);
      cur = prev.get(key(cur[0], cur[1]));
    }
    pathPts.reverse();
    const gx = tp.x + goal[0]*STEP, gy = tp.y + goal[1]*STEP;
    const hitExisting = allVias.some(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X() - gx, v.getState_Y() - gy) < 5);
    // Write path segments (4.5 mil -> 5 mil safe width)
    let segs = 0;
    for (let i = 1; i < pathPts.length; i++) {
      await eda.pcb_PrimitiveLine.create('GND', 1, pathPts[i-1][0], pathPts[i-1][1], pathPts[i][0], pathPts[i][1], 4.5, false);
      segs++;
    }
    if (!hitExisting) {
      const mv = await eda.pcb_PrimitiveVia.create('GND', gx, gy, 12, 20);
      if (mv) allVias.push(mv);
    }
    log.routed.push({ from: [+(tp.x*0.0254).toFixed(2), +(tp.y*0.0254).toFixed(2)], to: [+(gx*0.0254).toFixed(2), +(gy*0.0254).toFixed(2)], segs, hitExisting });
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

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
const j2Pid = comps.find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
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
if (!r.ok) { console.error('BAT3K FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

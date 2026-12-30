import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const MM = 1 / 0.0254;
const log = { snapped: [], vbat: null, u1Thermal: 0, gndRouted: [], gndFailed: [] };

const distSeg = (px, py, s) => {
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx*dx + dy*dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - s.x1)*dx + (py - s.y1)*dy) / l2));
  return Math.hypot(px - (s.x1 + t*dx), py - (s.y1 + t*dy));
};
const distBox = (px, py, b) => Math.hypot(Math.max(0, b.x0 - px, px - b.x1), Math.max(0, b.y0 - py, py - b.y1));

// -------------------------------------------------------------------------
// PHASE 1: Fix 3 sub-mil rounding gaps using EXACT floating-point coords
// -------------------------------------------------------------------------
const grp1 = await eda.pcb_Document.beginCommandGroup('TideBot 消除亚mil舍入飞线并精确连通VBAT与GND');
if (!grp1?.groupId) throw Error('no group');
try {
  const allLines0 = await eda.pcb_PrimitiveLine.getAll();
  const lmap0 = Object.fromEntries(allLines0.map(l => [l.getState_PrimitiveId(), l]));

  // Exact snap helper: for any line whose endpoint matches the rounded spot within 1 mil, snap it to exact target float coords
  const snapExact = async (stubId, targetLineId, netName) => {
    const stub = lmap0[stubId];
    const tgt = lmap0[targetLineId];
    if (!stub || !tgt) return;
    // The endpoint of stub that is closest to tgt is already at tgt's exact coord (sx,sy) or (ex,ey)
    const tx = tgt.getState_StartX(), ty = tgt.getState_StartY();
    const tx2 = tgt.getState_EndX(), ty2 = tgt.getState_EndY();
    const pts = [
      { x: stub.getState_StartX(), y: stub.getState_StartY() },
      { x: stub.getState_EndX(), y: stub.getState_EndY() },
    ];
    // Find exact match between stub & tgt -> that's the TRUE unrounded coordinate (fx, fy)
    let fx = pts[1].x, fy = pts[1].y, rx = pts[0].x, ry = pts[0].y;
    const d1 = Math.min(Math.hypot(pts[0].x-tx, pts[0].y-ty), Math.hypot(pts[0].x-tx2, pts[0].y-ty2));
    const d2 = Math.min(Math.hypot(pts[1].x-tx, pts[1].y-ty), Math.hypot(pts[1].x-tx2, pts[1].y-ty2));
    if (d1 < d2) { fx = pts[0].x; fy = pts[0].y; rx = pts[1].x; ry = pts[1].y; }
    // Snap any OTHER same-net line touching the rounded coordinate (rx, ry) directly to exact (fx, fy)
    let n = 0;
    for (const o of allLines0) {
      if (o.getState_PrimitiveId() === stubId || o.getState_Net() !== netName) continue;
      if (Math.hypot(o.getState_StartX() - rx, o.getState_StartY() - ry) < 1.0) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { startX: fx, startY: fy });
        n++;
      } else if (Math.hypot(o.getState_EndX() - rx, o.getState_EndY() - ry) < 1.0) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { endX: fx, endY: fy });
        n++;
      }
    }
    // Place a direct zero-gap bridge (and keep stub clean on same layer as tgt? Actually delete stub since all lines now meet at exact (fx,fy)!)
    await eda.pcb_PrimitiveLine.delete(stubId);
    // If tgt was on Layer 1 and neighbors on Layer 2, drop a 12/20 mil via? Wait: check if a via already exists within 1 mil!
    const allV = await eda.pcb_PrimitiveVia.getAll();
    const hasVia = allV.some(v => v.getState_Net() === netName && Math.hypot(v.getState_X()-fx, v.getState_Y()-fy) < 2.0);
    if (!hasVia && tgt.getState_Layer() === 1) {
      await eda.pcb_PrimitiveVia.create(netName, fx, fy, 12, 20);
    }
    log.snapped.push({ netName, stubId, snappedLines: n, hasVia });
  };
  await snapExact('0162d6b525f63ff5', 'f836ccc8b6476865', 'VBUS');
  await snapExact('53d5aa4302cf988c', 'f82ef93be55eb00f', 'UART_TX');
  await snapExact('345caaeddbbfb65e', 'e70bcadda7342778', 'UART_TX');

  // -----------------------------------------------------------------------
  // PHASE 2: Build obstacle index (exact oriented AABB pads, tracks, vias)
  // -----------------------------------------------------------------------
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const padBoxes = allPads.map(p => {
    const g = p.getState_Pad();
    const w = Array.isArray(g) && g[1] ? g[1] : 20;
    const h = Array.isArray(g) && g[2] ? g[2] : 20;
    const rot = Math.round(p.getState_Rotation() || 0) % 180;
    const hw = (rot === 90 ? h : w) / 2;
    const hh = (rot === 90 ? w : h) / 2;
    const x = p.getState_X(), y = p.getState_Y();
    return { id: p.getState_PrimitiveId(), net: p.getState_Net() || '', lay: p.getState_Layer(), x, y, x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh };
  });
  const segsL1 = allLines.filter(l => l.getState_Layer() === 1).map(l => ({ net: l.getState_Net() || '', x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
  const segsL2 = allLines.filter(l => l.getState_Layer() === 2).map(l => ({ net: l.getState_Net() || '', x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
  const viaObjs = allVias.map(v => ({ net: v.getState_Net() || '', x: v.getState_X(), y: v.getState_Y(), r: (v.getState_Diameter() || 20) / 2 }));

  const compressPath = (pts) => {
    if (pts.length <= 2) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
      const cr = (b.x - a.x)*(c.y - b.y) - (b.y - a.y)*(c.x - b.x);
      if (Math.abs(cr) > 1e-3 || a.lay !== b.lay || b.lay !== c.lay) out.push(b);
    }
    out.push(pts[pts.length - 1]);
    return out;
  };

  // -----------------------------------------------------------------------
  // PHASE 3: Fast 2-layer local BFS for VBAT (28.4, 12.6) <-> (25.8, 10.2)
  // -----------------------------------------------------------------------
  {
    const sx = 1118.1102362204724, sy = 496.06299212598424; // exact via c026d7bf8179cdab
    const tx = 1015.748031496063,  ty = 401.5748031496063;  // exact end of 7e57ad728beec1d8
    const STEP = 4; // 4 mil ≈ 0.10 mm
    const CLR = 6.6 + 4.0; // 6.6 mil Safe Spacing + 4 mil half-width (8 mil trace)
    const xMin = 940, xMax = 1220, yMin = 350, yMax = 560;
    const cellOk = (px, py, lay) => {
      if (px < xMin || px > xMax || py < yMin || py > yMax) return false;
      const segs = lay === 1 ? segsL1 : segsL2;
      for (const s of segs) if (s.net !== 'VBAT' && s.net !== 'GND' && distSeg(px, py, s) < CLR + s.hw) return false;
      for (const b of padBoxes) {
        if (b.net === 'VBAT' || b.net === 'GND') continue;
        if (b.lay !== lay && b.lay !== 12) continue;
        if (distBox(px, py, b) < CLR) return false;
      }
      for (const v of viaObjs) {
        if (v.net === 'VBAT' || v.net === 'GND') continue;
        if (Math.hypot(px - v.x, py - v.y) < CLR + v.r) return false;
      }
      return true;
    };
    const viaOkV = (px, py) => {
      for (const s of [...segsL1, ...segsL2]) if (s.net !== 'VBAT' && s.net !== 'GND' && distSeg(px, py, s) < 16.8 + s.hw) return false;
      for (const b of padBoxes) if (b.net !== 'VBAT' && b.net !== 'GND' && distBox(px, py, b) < 16.8) return false;
      for (const v of viaObjs) if (v.net !== 'VBAT' && Math.hypot(px - v.x, py - v.y) < 26) return false;
      return true;
    };
    const ix0 = Math.round(sx / STEP), iy0 = Math.round(sy / STEP);
    const ixT = Math.round(tx / STEP), iyT = Math.round(ty / STEP);
    const key = (ix, iy, lay) => ix + ',' + iy + ',' + lay;
    const q = [{ ix: ix0, iy: iy0, lay: 2 }, { ix: ix0, iy: iy0, lay: 1 }];
    const prev = new Map();
    prev.set(key(ix0, iy0, 2), null);
    prev.set(key(ix0, iy0, 1), null);
    let goal = null;
    const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
    let iter = 0;
    while (q.length && !goal && iter++ < 40000) {
      const cur = q.shift();
      if (Math.hypot(cur.ix - ixT, cur.iy - iyT) <= 1.5 && cur.lay === 2) { goal = cur; break; }
      for (const [dx, dy] of dirs) {
        const nx = cur.ix + dx, ny = cur.iy + dy;
        const k = key(nx, ny, cur.lay);
        if (prev.has(k)) continue;
        if (!cellOk(nx * STEP, ny * STEP, cur.lay)) continue;
        prev.set(k, cur);
        q.push({ ix: nx, iy: ny, lay: cur.lay });
      }
      // Layer switch via
      const ol = cur.lay === 1 ? 2 : 1;
      const ok = key(cur.ix, cur.iy, ol);
      if (!prev.has(ok) && viaOkV(cur.ix * STEP, cur.iy * STEP)) {
        prev.set(ok, cur);
        q.push({ ix: cur.ix, iy: cur.iy, lay: ol });
      }
    }
    if (goal) {
      const raw = [];
      let c = goal;
      while (c) { raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay }); c = prev.get(key(c.ix, c.iy, c.lay)); }
      raw.reverse();
      // Replace endpoints with exact floating-point coordinates
      raw[0] = { x: sx, y: sy, lay: raw[0].lay };
      raw[raw.length - 1] = { x: tx, y: ty, lay: 2 };
      const path = compressPath(raw);
      let segCnt = 0, viaCnt = 0;
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        if (a.lay !== b.lay) {
          await eda.pcb_PrimitiveVia.create('VBAT', b.x, b.y, 12, 20);
          viaObjs.push({ net: 'VBAT', x: b.x, y: b.y, r: 10 });
          viaCnt++;
        } else {
          await eda.pcb_PrimitiveLine.create('VBAT', a.lay, a.x, a.y, b.x, b.y, 8, false);
          (a.lay === 1 ? segsL1 : segsL2).push({ net: 'VBAT', x1: a.x, y1: a.y, x2: b.x, y2: b.y, hw: 4 });
          segCnt++;
        }
      }
      log.vbat = { ok: true, segCnt, viaCnt, explored: prev.size };
    } else {
      log.vbat = { ok: false, explored: prev.size };
    }
  }

  // -----------------------------------------------------------------------
  // PHASE 4: Bridge U1 thermal GND pad (16.83,28.09) <-> (16.83,29.49)
  // -----------------------------------------------------------------------
  {
    const u1a = padBoxes.find(b => b.net === 'GND' && Math.hypot(b.x/MM - 16.83, b.y/MM - 28.09) < 0.3);
    const u1b = padBoxes.find(b => b.net === 'GND' && Math.hypot(b.x/MM - 16.83, b.y/MM - 29.49) < 0.3);
    if (u1a && u1b) {
      await eda.pcb_PrimitiveLine.create('GND', 1, u1a.x, u1a.y, u1b.x, u1b.y, 8, false);
      segsL1.push({ net: 'GND', x1: u1a.x, y1: u1a.y, x2: u1b.x, y2: u1b.y, hw: 4 });
      log.u1Thermal = 1;
    }
  }

  // -----------------------------------------------------------------------
  // PHASE 5: Fast 3-mil Layer 1 BFS for ALL remaining GND ratline pads!
  // -----------------------------------------------------------------------
  const ratsNow = await eda.pcb_Document.getRatlines();
  const gndPads = [];
  for (const r of (ratsNow?.items || [])) {
    if (r.net !== 'GND') continue;
    for (const pt of [r.start, r.end]) {
      const pad = padBoxes.find(b => b.net === 'GND' && b.lay === 1 && Math.hypot(b.x - pt.x, b.y - pt.y) < 5);
      if (!pad) continue;
      if (!gndPads.some(p => p.id === pad.id)) gndPads.push(pad);
    }
  }
  const cellOkGnd = (px, py, startId) => {
    const xMm = px / MM, yMm = py / MM;
    if (xMm < 0.9 || xMm > 53.1 || yMm < 0.9 || yMm > 59.1) return false;
    if (xMm < 9.0 && yMm > 21.5 && yMm < 40.5) return false;
    // 5 mil trace (hw=2.5) + 6.5 mil clearance = 9.0 mil
    for (const s of segsL1) if (s.net !== 'GND' && distSeg(px, py, s) < 9.1 + s.hw) return false;
    for (const b of padBoxes) {
      if (b.id === startId || b.net === 'GND') continue;
      if (b.lay !== 1 && b.lay !== 12) continue;
      if (distBox(px, py, b) < 9.1) return false;
    }
    for (const v of viaObjs) {
      if (v.net === 'GND') continue;
      if (Math.hypot(px - v.x, py - v.y) < 9.1 + v.r) return false;
    }
    return true;
  };
  const viaOkGnd = (px, py) => {
    const xMm = px / MM, yMm = py / MM;
    if (xMm < 1.2 || xMm > 52.8 || yMm < 1.2 || yMm > 58.8) return false;
    if (xMm < 9.2 && yMm > 21.3 && yMm < 40.7) return false;
    if (Math.hypot(xMm - 24.1, yMm - 4.85) < 1.5 || Math.hypot(xMm - 29.9, yMm - 4.85) < 1.5) return false;
    // 10 mil outer radius + 6.6 mil clearance = 16.6 mil
    for (const s of [...segsL1, ...segsL2]) if (s.net !== 'GND' && distSeg(px, py, s) < 16.8 + s.hw) return false;
    for (const b of padBoxes) if (b.net !== 'GND' && distBox(px, py, b) < 16.8) return false;
    for (const v of viaObjs) if (Math.hypot(px - v.x, py - v.y) < 26) return false;
    return true;
  };

  const STEP_G = 3; // 3 mil ≈ 0.076 mm
  const MAX_RG = 65; // ±4.9 mm
  const DIRS8 = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
  for (const tp of gndPads) {
    // Skip if already directly bridged to a GND via
    if (viaObjs.some(v => v.net === 'GND' && Math.hypot(v.x - tp.x, v.y - tp.y) < 8)) continue;
    const key = (ix, iy) => ix + ',' + iy;
    const q = [[0, 0]];
    const prev = new Map();
    prev.set(key(0, 0), null);
    let goal = null;
    let goalVia = false;
    while (q.length && !goal && prev.size < 18000) {
      const [cx, cy] = q.shift();
      const px = tp.x + cx * STEP_G, py = tp.y + cy * STEP_G;
      if (cx !== 0 || cy !== 0) {
        if (viaObjs.some(v => v.net === 'GND' && Math.hypot(v.x - px, v.y - py) < 4.5)) {
          goal = [cx, cy]; goalVia = true; break;
        }
        if (Math.hypot(cx * STEP_G, cy * STEP_G) >= 12 && viaOkGnd(px, py)) {
          goal = [cx, cy]; goalVia = false; break;
        }
      }
      for (const [dx, dy] of DIRS8) {
        const nx = cx + dx, ny = cy + dy;
        if (Math.abs(nx) > MAX_RG || Math.abs(ny) > MAX_RG) continue;
        const k = key(nx, ny);
        if (prev.has(k)) continue;
        if (!cellOkGnd(tp.x + nx * STEP_G, tp.y + ny * STEP_G, tp.id)) continue;
        prev.set(k, [cx, cy]);
        q.push([nx, ny]);
      }
    }
    if (!goal) {
      log.gndFailed.push({ id: tp.id, x: +(tp.x/MM).toFixed(2), y: +(tp.y/MM).toFixed(2), explored: prev.size });
      continue;
    }
    const raw = [];
    let c = goal;
    while (c) { raw.push({ x: tp.x + c[0] * STEP_G, y: tp.y + c[1] * STEP_G, lay: 1 }); c = prev.get(key(c[0], c[1])); }
    raw.reverse();
    raw[0] = { x: tp.x, y: tp.y, lay: 1 };
    const path = compressPath(raw);
    for (let i = 1; i < path.length; i++) {
      await eda.pcb_PrimitiveLine.create('GND', 1, path[i-1].x, path[i-1].y, path[i].x, path[i].y, 5, false);
      segsL1.push({ net: 'GND', x1: path[i-1].x, y1: path[i-1].y, x2: path[i].x, y2: path[i].y, hw: 2.5 });
    }
    const gx = path[path.length - 1].x, gy = path[path.length - 1].y;
    if (!goalVia) {
      const mv = await eda.pcb_PrimitiveVia.create('GND', gx, gy, 12, 20);
      if (mv) viaObjs.push({ net: 'GND', x: gx, y: gy, r: 10 });
    }
    log.gndRouted.push({ from: [+(tp.x/MM).toFixed(2), +(tp.y/MM).toFixed(2)], to: [+(gx/MM).toFixed(2), +(gy/MM).toFixed(2)], segs: path.length - 1, hitExisting: goalVia });
  }

  await eda.pcb_Document.commitCommandGroup(grp1.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp1.groupId);
  throw e;
}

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
const comps = await eda.pcb_PrimitiveComponent.getAll();
const j2Pid = comps.find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz');
const mhCount = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^MH[1-4]$/i.test(String(p.getState_PadNumber() || ''))).length;
const m3Count = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^M3_/i.test(String(p.getState_PadNumber() || ''))).length;

return {
  log, saved, mhCount, m3Count,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, lenMm: +(Math.hypot(r.end.x-r.start.x,r.end.y-r.start.y)/MM).toFixed(3), x1: +(r.start.x/MM).toFixed(2), y1: +(r.start.y/MM).toFixed(2), x2: +(r.end.x/MM).toFixed(2), y2: +(r.end.y/MM).toFixed(2) })),
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe: safe.slice(0, 20).map(v => ({ xMm: +((v.position?.x||0)/MM).toFixed(2), yMm: +((v.position?.y||0)/MM).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type, d: +((v.minDistance||0)/MM).toFixed(3), c: +((v.clearance||0)/MM).toFixed(3) })),
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
if (!r.ok) { console.error('BAT5 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

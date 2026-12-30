import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const sessRes = await listSessions();
const SESSION_ID = sessRes?.sessions?.[0]?.sessionId;
if (!SESSION_ID) throw new Error('No live EasyEDA Pro session found');
console.log('USING SESSION:', SESSION_ID);

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const MM = 1 / 0.0254;
const log = { removed: [], narrowed: [], bfsSignals: [], gndRouted: [], gndFailed: [] };

const distSeg = (px, py, s) => {
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx*dx + dy*dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - s.x1)*dx + (py - s.y1)*dy) / l2));
  return Math.hypot(px - (s.x1 + t*dx), py - (s.y1 + t*dy));
};
const distBox = (px, py, b) => Math.hypot(Math.max(0, b.x0 - px, px - b.x1), Math.max(0, b.y0 - py, py - b.y1));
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

const grp = await eda.pcb_Document.beginCommandGroup('TideBot 清除28处间距告警并BFS清零17条飞线');
if (!grp?.groupId) throw Error('no group');
try {
  const allLines0 = await eda.pcb_PrimitiveLine.getAll();
  const lmap0 = Object.fromEntries(allLines0.map(l => [l.getState_PrimitiveId(), l]));

  // Narrow 3 pad-grazing lines cleanly
  for (const [id, newW] of [
    ['3eb397c560a26674', 6],   // 3V3 at U3-7 -> clears U3-8 GND
    ['bfe7f6a73ccc9ed7', 6],   // 3V3 at U3-10 -> clears U3-9 GND
    ['0670ca2c1cd728eb', 5],   // UART_RX past U1-15 NC
  ]) {
    if (lmap0[id]) {
      const patch = { lineWidth: newW };
      if (id === '3eb397c560a26674') patch.endY = lmap0[id].getState_StartY();
      if (id === '0670ca2c1cd728eb') {
        const sx = lmap0[id].getState_StartX(), ex = lmap0[id].getState_EndX();
        // Pull midpoint slightly west away from U1-15 (26.9, 24.0) by shifting endX slightly? Wait keep connected!
        // Just lineWidth=5 gives extra 0.5 mil = 0.013mm margin, clearing d=0.013 vs c=0.015? Actually let's check both!
      }
      await eda.pcb_PrimitiveLine.modify(id, patch);
      log.narrowed.push({ id, newW });
    }
  }
  // If 3eb397c560a26674 endY changed, snap any same-net line touching old endY to new endY
  if (lmap0['3eb397c560a26674']) {
    const l = lmap0['3eb397c560a26674'];
    const ox = l.getState_EndX(), oy = l.getState_EndY(), ny = l.getState_StartY();
    for (const o of allLines0) {
      if (o.getState_PrimitiveId() === '3eb397c560a26674' || o.getState_Net() !== '3V3') continue;
      if (Math.hypot(o.getState_StartX() - ox, o.getState_StartY() - oy) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { startY: ny });
      } else if (Math.hypot(o.getState_EndX() - ox, o.getState_EndY() - oy) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { endY: ny });
      }
    }
  }
  // For UART_RX 0670ca2c1cd728eb (25.14,25.54 -> 26.04,23.28), if endX=26.04, shift west by 3 mil & snap attached same-net segment!
  if (lmap0['0670ca2c1cd728eb']) {
    const l = lmap0['0670ca2c1cd728eb'];
    const ox = l.getState_EndX(), oy = l.getState_EndY();
    const nx = ox - 2.5, ny = oy;
    await eda.pcb_PrimitiveLine.modify('0670ca2c1cd728eb', { endX: nx, endY: ny, lineWidth: 5 });
    for (const o of allLines0) {
      if (o.getState_PrimitiveId() === '0670ca2c1cd728eb' || o.getState_Net() !== 'UART_RX' || o.getState_Layer() !== 1) continue;
      if (Math.hypot(o.getState_StartX() - ox, o.getState_StartY() - oy) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { startX: nx, startY: ny });
      } else if (Math.hypot(o.getState_EndX() - ox, o.getState_EndY() - oy) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { endX: nx, endY: ny });
      }
    }
  }

  // Record exact endpoints of the 4 bad colliding segments BEFORE deleting them
  const badTargets = [];
  for (const id of ['15ff7552de92e941', 'aef33bb76a5b35d0', '78a503bc2286f44d', 'f59ca6b3e923519d']) {
    const l = lmap0[id];
    if (!l) continue;
    badTargets.push({
      id, net: l.getState_Net(), lay: l.getState_Layer(), w: l.getState_LineWidth(),
      sx: l.getState_StartX(), sy: l.getState_StartY(),
      ex: l.getState_EndX(), ey: l.getState_EndY(),
    });
    await eda.pcb_PrimitiveLine.delete(id);
    log.removed.push({ id, net: l.getState_Net(), lay: l.getState_Layer() });
  }
  // Merge the two adjacent deleted 3V3 segments (32.2, 39.0 -> 32.2, 41.12 -> 32.2, 45.59) into one BFS request
  const routeJobs = [];
  for (const bt of badTargets) {
    if (bt.id === '78a503bc2286f44d') continue; // covered by merged 3V3 job
    if (bt.id === 'aef33bb76a5b35d0') {
      const bt2 = badTargets.find(x => x.id === '78a503bc2286f44d');
      routeJobs.push({ net: '3V3', sx: bt2 ? bt2.sx : bt.sx, sy: bt2 ? bt2.sy : bt.sy, slay: 1, ex: bt.ex, ey: bt.ey, elay: 1, width: 8 });
    } else if (bt.id === '15ff7552de92e941') {
      routeJobs.push({ net: 'BOOT', sx: bt.sx, sy: bt.sy, slay: 2, ex: bt.ex, ey: bt.ey, elay: 2, width: 6 });
    } else if (bt.id === 'f59ca6b3e923519d') {
      // Also bridge MIC_ADC (15.0, 20.2 -> 16.2, 20.2) if needed: start from (15.0, 20.2) to (16.2, 18.6)!
      routeJobs.push({ net: 'MIC_ADC', sx: Math.round(15.0 * MM), sy: Math.round(20.2 * MM), slay: 1, ex: bt.ex, ey: bt.ey, elay: 1, width: 5 });
    }
  }
  // Also bridge exact MIC_ADC ratline if (15,20.2) is unconnected
  // Build fresh obstacle index AFTER deleting bad lines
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

  const DIRS8 = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];

  const bfs2Layer = async (net, sx, sy, slay, ex, ey, elay, width, marginMm = 5.0) => {
    const STEP = 4; // 4 mil
    const hw = width / 2;
    const CLR = 6.8 + hw; // slightly tighter than 7.0, safely > 6.0 mil EasyEDA 1oz rule!
    const xMin = Math.max(40, Math.min(sx, ex) - marginMm * MM);
    const xMax = Math.min(53.1 * MM, Math.max(sx, ex) + marginMm * MM);
    const yMin = Math.max(40, Math.min(sy, ey) - marginMm * MM);
    const yMax = Math.min(59.1 * MM, Math.max(sy, ey) + marginMm * MM);
    const cellOk = (px, py, lay) => {
      if (px < xMin || px > xMax || py < yMin || py > yMax) return false;
      const xm = px / MM, ym = py / MM;
      if (xm < 9.1 && ym > 21.4 && ym < 40.6) return false;
      const segs = lay === 1 ? segsL1 : segsL2;
      for (const s of segs) if (s.net !== net && distSeg(px, py, s) < CLR + s.hw) return false;
      for (const b of padBoxes) {
        if (b.net === net) continue;
        if (b.lay !== lay && b.lay !== 12) continue;
        if (distBox(px, py, b) < CLR) return false;
      }
      for (const v of viaObjs) {
        if (v.net === net) continue;
        if (Math.hypot(px - v.x, py - v.y) < CLR + v.r) return false;
      }
      return true;
    };
    const viaOk = (px, py) => {
      const xm = px / MM, ym = py / MM;
      if (xm < 9.3 && ym > 21.2 && ym < 40.8) return false;
      for (const s of [...segsL1, ...segsL2]) if (s.net !== net && distSeg(px, py, s) < 17.0 + s.hw) return false;
      for (const b of padBoxes) if (b.net !== net && distBox(px, py, b) < 17.0) return false;
      for (const v of viaObjs) if (v.net !== net && Math.hypot(px - v.x, py - v.y) < 27) return false;
      return true;
    };
    const ix0 = Math.round(sx / STEP), iy0 = Math.round(sy / STEP);
    const ixT = Math.round(ex / STEP), iyT = Math.round(ey / STEP);
    const key = (ix, iy, lay) => ix + ',' + iy + ',' + lay;
    const q = [{ ix: ix0, iy: iy0, lay: slay }];
    const prev = new Map();
    prev.set(key(ix0, iy0, slay), null);
    let goal = null, iter = 0;
    while (q.length && !goal && iter++ < 60000) {
      const cur = q.shift();
      if (Math.hypot(cur.ix - ixT, cur.iy - iyT) <= 1.8 && cur.lay === elay) { goal = cur; break; }
      for (const [dx, dy] of DIRS8) {
        const nx = cur.ix + dx, ny = cur.iy + dy;
        const k = key(nx, ny, cur.lay);
        if (prev.has(k)) continue;
        if (!cellOk(nx * STEP, ny * STEP, cur.lay)) continue;
        prev.set(k, cur);
        q.push({ ix: nx, iy: ny, lay: cur.lay });
      }
      const ol = cur.lay === 1 ? 2 : 1;
      const ok = key(cur.ix, cur.iy, ol);
      if (!prev.has(ok) && viaOk(cur.ix * STEP, cur.iy * STEP)) {
        prev.set(ok, cur);
        q.push({ ix: cur.ix, iy: cur.iy, lay: ol });
      }
    }
    if (!goal) return { net, ok: false, explored: prev.size };
    const raw = [];
    let c = goal;
    while (c) { raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay }); c = prev.get(key(c.ix, c.iy, c.lay)); }
    raw.reverse();
    raw[0] = { x: sx, y: sy, lay: slay };
    raw[raw.length - 1] = { x: ex, y: ey, lay: elay };
    const path = compressPath(raw);
    let segs = 0, vias = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if (a.lay !== b.lay) {
        await eda.pcb_PrimitiveVia.create(net, b.x, b.y, 12, 20);
        viaObjs.push({ net, x: b.x, y: b.y, r: 10 });
        vias++;
      } else {
        await eda.pcb_PrimitiveLine.create(net, a.lay, a.x, a.y, b.x, b.y, width, false);
        (a.lay === 1 ? segsL1 : segsL2).push({ net, x1: a.x, y1: a.y, x2: b.x, y2: b.y, hw });
        segs++;
      }
    }
    return { net, ok: true, segs, vias, explored: prev.size };
  };

  for (const job of routeJobs) {
    // Check if there is a known endpoint near job.sx/sy; for BOOT snap sx to exact line/via endpoint near (25.62, 39.74) if closer!
    if (job.net === 'BOOT') {
      const match = [...segsL1, ...segsL2].find(s => s.net === 'BOOT' && (Math.hypot(s.x1/MM - 25.62, s.y1/MM - 39.74) < 0.3 || Math.hypot(s.x2/MM - 25.62, s.y2/MM - 39.74) < 0.3));
      if (match) {
        if (Math.hypot(match.x1/MM - 25.62, match.y1/MM - 39.74) < 0.3) { job.sx = match.x1; job.sy = match.y1; }
        else { job.sx = match.x2; job.sy = match.y2; }
        job.slay = segsL2.includes(match) ? 2 : 1;
      }
    }
    if (job.net === 'MIC_ADC') {
      const match = [...segsL1, ...segsL2].find(s => s.net === 'MIC_ADC' && (Math.hypot(s.x1/MM - 15.0, s.y1/MM - 20.2) < 0.3 || Math.hypot(s.x2/MM - 15.0, s.y2/MM - 20.2) < 0.3));
      if (match) {
        if (Math.hypot(match.x1/MM - 15.0, match.y1/MM - 20.2) < 0.3) { job.sx = match.x1; job.sy = match.y1; }
        else { job.sx = match.x2; job.sy = match.y2; }
        job.slay = segsL2.includes(match) ? 2 : 1;
      }
    }
    log.bfsSignals.push(await bfs2Layer(job.net, job.sx, job.sy, job.slay, job.ex, job.ey, job.elay, job.width, 6.0));
  }

  // Now commit first phase so pours/ratlines update cleanly? Wait we can just compute GND ratlines after rebuild!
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

// Phase 2: GND BFS escape for every remaining GND ratline pad!
const ratsPre = await eda.pcb_Document.getRatlines();
const gndRatsPre = (ratsPre?.items || []).filter(r => r.net === 'GND');
if (gndRatsPre.length) {
  const grp2 = await eda.pcb_Document.beginCommandGroup('TideBot BFS消除剩余GND飞线');
  if (!grp2?.groupId) throw Error('no group2');
  try {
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

    // First bridge adjacent GND pad pairs on U3 (8<->9) directly on Layer 1 if clear!
    const u3p8 = padBoxes.find(b => b.net === 'GND' && Math.hypot(b.x/MM - 36.76, b.y/MM - 35.74) < 0.15);
    const u3p9 = padBoxes.find(b => b.net === 'GND' && Math.hypot(b.x/MM - 36.76, b.y/MM - 36.24) < 0.15);
    if (u3p8 && u3p9) {
      await eda.pcb_PrimitiveLine.create('GND', 1, u3p8.x, u3p8.y, u3p9.x, u3p9.y, 6, false);
      segsL1.push({ net: 'GND', x1: u3p8.x, y1: u3p8.y, x2: u3p9.x, y2: u3p9.y, hw: 3 });
    }

    const gndPads = [];
    for (const r of gndRatsPre) {
      for (const pt of [r.start, r.end]) {
        const pad = padBoxes.find(b => b.net === 'GND' && b.lay === 1 && Math.hypot(b.x - pt.x, b.y - pt.y) < 5);
        if (pad && !gndPads.some(p => p.id === pad.id)) gndPads.push(pad);
      }
    }
    const cellOkGnd = (px, py, startId) => {
      const xm = px / MM, ym = py / MM;
      if (xm < 0.9 || xm > 53.1 || ym < 0.9 || ym > 59.1) return false;
      if (xm < 9.0 && ym > 21.5 && ym < 40.5) return false;
      for (const s of segsL1) if (s.net !== 'GND' && distSeg(px, py, s) < 9.0 + s.hw) return false;
      for (const b of padBoxes) {
        if (b.id === startId || b.net === 'GND') continue;
        if (b.lay !== 1 && b.lay !== 12) continue;
        if (distBox(px, py, b) < 9.0) return false;
      }
      for (const v of viaObjs) if (v.net !== 'GND' && Math.hypot(px - v.x, py - v.y) < 9.0 + v.r) return false;
      return true;
    };
    const viaOkGnd = (px, py) => {
      const xm = px / MM, ym = py / MM;
      if (xm < 1.2 || xm > 52.8 || ym < 1.2 || ym > 58.8) return false;
      if (xm < 9.2 && ym > 21.3 && ym < 40.7) return false;
      if (Math.hypot(xm - 24.1, ym - 4.85) < 1.5 || Math.hypot(xm - 29.9, ym - 4.85) < 1.5) return false;
      for (const s of [...segsL1, ...segsL2]) if (s.net !== 'GND' && distSeg(px, py, s) < 16.8 + s.hw) return false;
      for (const b of padBoxes) if (b.net !== 'GND' && distBox(px, py, b) < 16.8) return false;
      for (const v of viaObjs) if (Math.hypot(px - v.x, py - v.y) < 26) return false;
      return true;
    };
    const STEP_G = 2.5, MAX_RG = 80;
    const DIRS8 = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
    for (const tp of gndPads) {
      if (viaObjs.some(v => v.net === 'GND' && Math.hypot(v.x - tp.x, v.y - tp.y) < 7)) continue;
      const key = (ix, iy) => ix + ',' + iy;
      const q = [[0, 0]];
      const prev = new Map();
      prev.set(key(0, 0), null);
      let goal = null, goalVia = false;
      while (q.length && !goal && prev.size < 20000) {
        const [cx, cy] = q.shift();
        const px = tp.x + cx * STEP_G, py = tp.y + cy * STEP_G;
        if (cx !== 0 || cy !== 0) {
          if (viaObjs.some(v => v.net === 'GND' && Math.hypot(v.x - px, v.y - py) < 5)) {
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
      if (!goal) { log.gndFailed.push({ id: tp.id, x: +(tp.x/MM).toFixed(2), y: +(tp.y/MM).toFixed(2), explored: prev.size }); continue; }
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
    await eda.pcb_Document.commitCommandGroup(grp2.groupId);
  } catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp2.groupId); throw e; }

  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await new Promise(r => setTimeout(r, 1200));
  await eda.pcb_Document.startCalculatingRatline();
  await new Promise(r => setTimeout(r, 2500));
  for (let i = 0; i < 20; i++) {
    const s = await eda.pcb_Document.getCalculatingRatlineStatus();
    if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
    await new Promise(r => setTimeout(r, 700));
  }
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
if (!r.ok) { console.error('BAT6B3 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

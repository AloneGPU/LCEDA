import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');

const sessRes = await listSessions();
const sid = sessRes?.sessions?.[0]?.sessionId;
if (!sid) throw new Error('No live EasyEDA Pro session found');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;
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

const grp = await eda.pcb_Document.beginCommandGroup('T2 精确BFS清零15处DRC(D-/VIN5/D1-GND)');
if (!grp?.groupId) throw Error('no group');
const log = {};
try {
  const allLines0 = await eda.pcb_PrimitiveLine.getAll();
  const allVias0 = await eda.pcb_PrimitiveVia.getAll();

  // 1. Delete our 4 VIN5 L2 detour segments + D- bend + temporary GND via (26.35,11.90) & stub
  for (const l of allLines0) {
    const net = l.getState_Net(), lay = l.getState_Layer();
    const x1 = l.getState_StartX()/MM, y1 = l.getState_StartY()/MM, x2 = l.getState_EndX()/MM, y2 = l.getState_EndY()/MM;
    // Our 4 VIN5 L2 lines around y=11.15 / x=30.3 / x=22.6
    if (net === 'VIN5' && lay === 2 && (Math.abs(y1 - 11.15) < 0.05 || Math.abs(y2 - 11.15) < 0.05)) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
    }
    // Our D- bend from B7 (26.25, 7.0 -> 25.45, 7.45 -> 25.45, 8.36)
    if (net === 'D-' && lay === 1 && Math.max(y1, y2) > 6.9 && Math.min(y1, y2) < 7.6 && Math.max(x1, x2) > 25.8 && Math.min(x1, x2) < 26.3) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
    }
    if (net === 'D-' && lay === 1 && Math.abs(x1 - 25.45) < 0.08 && Math.abs(x2 - 25.45) < 0.08 && Math.min(y1, y2) < 7.6 && Math.max(y1, y2) > 8.2) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
    }
    // Our GND stub from D1-2 (26.40,10.64) -> (26.35,11.90)
    if (net === 'GND' && lay === 1 && Math.abs(x2 - 26.35) < 0.1 && Math.abs(y2 - 11.90) < 0.1) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
    }
  }
  for (const v of allVias0) {
    if (v.getState_Net() === 'GND' && Math.hypot(v.getState_X()/MM - 26.35, v.getState_Y()/MM - 11.90) < 0.15) {
      await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
    }
  }

  // Re-build clean D- bend (B7 26.25,5.20 -> 26.25,7.00 -> 25.85,7.55 -> 25.45,8.36)
  // Wait: check if (26.25,5.20 -> 26.25,7.00) already exists!
  const remLines = await eda.pcb_PrimitiveLine.getAll();
  const hasB7Vert = remLines.some(l => l.getState_Net() === 'D-' && l.getState_Layer() === 1 && Math.abs(l.getState_StartX()/MM - 26.25) < 0.05 && Math.abs(l.getState_EndY()/MM - 7.0) < 0.1);
  if (!hasB7Vert) {
    await eda.pcb_PrimitiveLine.create('D-', 1, 26.2509 * MM, 5.20 * MM, 26.2509 * MM, 7.00 * MM, 6, false);
  }
  await eda.pcb_PrimitiveLine.create('D-', 1, 26.2509 * MM, 7.00 * MM, 25.88 * MM, 7.52 * MM, 6, false);
  await eda.pcb_PrimitiveLine.create('D-', 1, 25.88 * MM, 7.52 * MM, 25.45 * MM, 8.36 * MM, 6, false);
  log.dmFixed = true;

  // Build exact obstacle index for BFS!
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

  const bfs2L = async (net, sx, sy, slay, ex, ey, elay, width, xMinMm, xMaxMm, yMinMm, yMaxMm) => {
    const STEP = 4; // 4 mil
    const hw = width / 2;
    const CLR = 6.8 + hw;
    const xMin = xMinMm * MM, xMax = xMaxMm * MM, yMin = yMinMm * MM, yMax = yMaxMm * MM;
    const cellOk = (px, py, lay) => {
      if (px < xMin || px > xMax || py < yMin || py > yMax) return false;
      const segs = lay === 1 ? segsL1 : segsL2;
      for (const s of segs) if (s.net !== net && distSeg(px, py, s) < CLR + s.hw) return false;
      for (const b of padBoxes) {
        if (b.net === net) continue;
        if (b.lay !== lay && b.lay !== 12) continue;
        if (distBox(px, py, b) < CLR) return false;
      }
      for (const v of viaObjs) if (v.net !== net && Math.hypot(px - v.x, py - v.y) < CLR + v.r) return false;
      return true;
    };
    const viaOk = (px, py) => {
      for (const s of [...segsL1, ...segsL2]) if (s.net !== net && distSeg(px, py, s) < 17.5 + s.hw) return false;
      for (const b of padBoxes) if (b.net !== net && distBox(px, py, b) < 17.5) return false;
      for (const v of viaObjs) if (v.net !== net && Math.hypot(px - v.x, py - v.y) < 28) return false;
      return true;
    };
    const ix0 = Math.round(sx / STEP), iy0 = Math.round(sy / STEP);
    const ixT = Math.round(ex / STEP), iyT = Math.round(ey / STEP);
    const key = (ix, iy, lay) => ix + ',' + iy + ',' + lay;
    const q = [{ ix: ix0, iy: iy0, lay: slay }];
    const prev = new Map();
    prev.set(key(ix0, iy0, slay), null);
    let goal = null, iter = 0;
    while (q.length && !goal && iter++ < 80000) {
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
      if (!prev.has(ok) && viaOk(cur.ix * STEP, cur.iy * STEP)) { prev.set(ok, cur); q.push({ ix: cur.ix, iy: cur.iy, lay: ol }); }
    }
    if (!goal) return { ok: false, net, explored: prev.size };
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
    return { ok: true, net, segs, vias, explored: prev.size };
  };

  // Reconnect VIN5 L2 via (29.8, 9.2) <-> via (22.6, 8.4) cleanly via 2-layer BFS (never touching D+/D- or VBAT!)
  log.vin5 = await bfs2L('VIN5', 29.8 * MM, 9.2 * MM, 2, 22.6 * MM, 8.4 * MM, 2, 6, 18.0, 34.0, 6.0, 15.0);

  // Reconnect D1-2 (GND) (26.40, 10.64) to nearest safe GND via via L1 BFS!
  const d1p2 = padBoxes.find(b => b.net === 'GND' && Math.hypot(b.x/MM - 26.40, b.y/MM - 10.64) < 0.25);
  if (d1p2) {
    const key = (ix, iy) => ix + ',' + iy;
    const STEP_G = 2.5;
    const q = [[0, 0]];
    const prev = new Map();
    prev.set(key(0, 0), null);
    let goal = null, hitExisting = false;
    const cellOkG = (px, py) => {
      for (const s of segsL1) if (s.net !== 'GND' && distSeg(px, py, s) < 9.3 + s.hw) return false;
      for (const b of padBoxes) {
        if (b.id === d1p2.id || b.net === 'GND') continue;
        if (b.lay !== 1 && b.lay !== 12) continue;
        if (distBox(px, py, b) < 9.3) return false;
      }
      for (const v of viaObjs) if (v.net !== 'GND' && Math.hypot(px - v.x, py - v.y) < 9.3 + v.r) return false;
      return true;
    };
    const viaOkG = (px, py) => {
      for (const s of [...segsL1, ...segsL2]) if (s.net !== 'GND' && distSeg(px, py, s) < 17.5 + s.hw) return false;
      for (const b of padBoxes) if (b.net !== 'GND' && distBox(px, py, b) < 17.5) return false;
      for (const v of viaObjs) if (Math.hypot(px - v.x, py - v.y) < 28) return false;
      return true;
    };
    while (q.length && !goal && prev.size < 12000) {
      const [cx, cy] = q.shift();
      const px = d1p2.x + cx * STEP_G, py = d1p2.y + cy * STEP_G;
      if (cx !== 0 || cy !== 0) {
        if (viaObjs.some(v => v.net === 'GND' && Math.hypot(v.x - px, v.y - py) < 5)) { goal = [cx, cy]; hitExisting = true; break; }
        if (Math.hypot(cx * STEP_G, cy * STEP_G) >= 35 && viaOkG(px, py)) { goal = [cx, cy]; hitExisting = false; break; }
      }
      for (const [dx, dy] of DIRS8) {
        const nx = cx + dx, ny = cy + dy;
        if (Math.abs(nx) > 65 || Math.abs(ny) > 65) continue;
        const k = key(nx, ny);
        if (prev.has(k)) continue;
        if (!cellOkG(d1p2.x + nx * STEP_G, d1p2.y + ny * STEP_G)) continue;
        prev.set(k, [cx, cy]);
        q.push([nx, ny]);
      }
    }
    if (goal) {
      const raw = [];
      let c = goal;
      while (c) { raw.push({ x: d1p2.x + c[0] * STEP_G, y: d1p2.y + c[1] * STEP_G, lay: 1 }); c = prev.get(key(c[0], c[1])); }
      raw.reverse();
      raw[0] = { x: d1p2.x, y: d1p2.y, lay: 1 };
      const path = compressPath(raw);
      for (let i = 1; i < path.length; i++) {
        await eda.pcb_PrimitiveLine.create('GND', 1, path[i-1].x, path[i-1].y, path[i].x, path[i].y, 5, false);
      }
      const gx = path[path.length - 1].x, gy = path[path.length - 1].y;
      if (!hitExisting) await eda.pcb_PrimitiveVia.create('GND', gx, gy, 12, 20);
      log.d1Gnd = { ok: true, to: [+(gx/MM).toFixed(2), +(gy/MM).toFixed(2)], hitExisting, segs: path.length - 1 };
    } else log.d1Gnd = { ok: false };
  }

  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
await new Promise(r => setTimeout(r, 1200));
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2000));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
const drcRaw = await eda.pcb_Drc.checkDetailed();
const drcList = Array.isArray(drcRaw) ? drcRaw : (drcRaw?.violations || drcRaw?.items || []);
const saved = await eda.pcb_Document.save();
const usbVias = (await eda.pcb_PrimitiveVia.getAll()).filter(v => ['D+','D-','USB_DP','USB_DM'].includes(v.getState_Net()));
return {
  log, saved,
  usbViaCount: usbVias.length,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x/MM).toFixed(2), y1: +(r.start.y/MM).toFixed(2), x2: +(r.end.x/MM).toFixed(2), y2: +(r.end.y/MM).toFixed(2) })),
  drcCount: drcList.length,
  drc: drcList.slice(0, 20).map(v => ({ type: v.errorType, rule: v.ruleName, x: +((v.position?.x||0)/MM).toFixed(2), y: +((v.position?.y||0)/MM).toFixed(2), d: +((v.minDistance||0)/MM).toFixed(3), c: +((v.clearance||0)/MM).toFixed(3), o1t: v.obj1Type, o2t: v.obj2Type })),
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('T2 ZERO DRC FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 't2-zero-drc.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

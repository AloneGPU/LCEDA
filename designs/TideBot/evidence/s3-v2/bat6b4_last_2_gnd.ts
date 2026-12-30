import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const sessRes = await listSessions();
const SESSION_ID = sessRes?.sessions?.[0]?.sessionId;
if (!SESSION_ID) throw new Error('No live EasyEDA Pro session found');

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

const grp = await eda.pcb_Document.beginCommandGroup('TideBot 双层BFS收口最后2条GND飞线');
if (!grp?.groupId) throw Error('no group');
const routed = [];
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

  const ratsNow = await eda.pcb_Document.getRatlines();
  const targets = (ratsNow?.items || []).filter(r => r.net === 'GND');
  const DIRS8 = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];

  const connectGndPair = async (sx, sy, ex, ey) => {
    // Allow starting on Layer 1 or Layer 2 if a GND via sits at the endpoint!
    const sHasVia = viaObjs.some(v => v.net === 'GND' && Math.hypot(v.x - sx, v.y - sy) < 3);
    const eHasVia = viaObjs.some(v => v.net === 'GND' && Math.hypot(v.x - ex, v.y - ey) < 3);
    const STEP = 3; // 3 mil
    const CLR = 6.7 + 2.5; // 5 mil trace (hw=2.5) + 6.7 mil clearance > 6 mil 1oz rule
    const xMin = Math.max(40, Math.min(sx, ex) - 6.0 * MM);
    const xMax = Math.min(53.1 * MM, Math.max(sx, ex) + 6.0 * MM);
    const yMin = Math.max(40, Math.min(sy, ey) - 6.0 * MM);
    const yMax = Math.min(59.1 * MM, Math.max(sy, ey) + 6.0 * MM);
    const cellOk = (px, py, lay) => {
      if (px < xMin || px > xMax || py < yMin || py > yMax) return false;
      const xm = px / MM, ym = py / MM;
      if (xm < 9.0 && ym > 21.5 && ym < 40.5) return false;
      const segs = lay === 1 ? segsL1 : segsL2;
      for (const s of segs) if (s.net !== 'GND' && distSeg(px, py, s) < CLR + s.hw) return false;
      for (const b of padBoxes) {
        if (b.net === 'GND') continue;
        if (b.lay !== lay && b.lay !== 12) continue;
        if (distBox(px, py, b) < CLR) return false;
      }
      for (const v of viaObjs) if (v.net !== 'GND' && Math.hypot(px - v.x, py - v.y) < CLR + v.r) return false;
      return true;
    };
    const viaOk = (px, py) => {
      const xm = px / MM, ym = py / MM;
      if (xm < 9.2 && ym > 21.3 && ym < 40.7) return false;
      for (const s of [...segsL1, ...segsL2]) if (s.net !== 'GND' && distSeg(px, py, s) < 17.0 + s.hw) return false;
      for (const b of padBoxes) if (b.net !== 'GND' && distBox(px, py, b) < 17.0) return false;
      for (const v of viaObjs) if (v.net !== 'GND' && Math.hypot(px - v.x, py - v.y) < 27) return false;
      return true;
    };
    const ix0 = Math.round(sx / STEP), iy0 = Math.round(sy / STEP);
    const ixT = Math.round(ex / STEP), iyT = Math.round(ey / STEP);
    const key = (ix, iy, lay) => ix + ',' + iy + ',' + lay;
    const q = [{ ix: ix0, iy: iy0, lay: 1 }];
    const prev = new Map();
    prev.set(key(ix0, iy0, 1), null);
    if (sHasVia) { q.push({ ix: ix0, iy: iy0, lay: 2 }); prev.set(key(ix0, iy0, 2), null); }
    let goal = null, iter = 0;
    while (q.length && !goal && iter++ < 80000) {
      const cur = q.shift();
      const px = cur.ix * STEP, py = cur.iy * STEP;
      if (Math.hypot(cur.ix - ixT, cur.iy - iyT) <= 1.8 && (cur.lay === 1 || eHasVia)) { goal = cur; break; }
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
      if (!prev.has(ok) && viaOk(px, py)) { prev.set(ok, cur); q.push({ ix: cur.ix, iy: cur.iy, lay: ol }); }
    }
    if (!goal) return { ok: false, from: [+(sx/MM).toFixed(2), +(sy/MM).toFixed(2)], to: [+(ex/MM).toFixed(2), +(ey/MM).toFixed(2)], explored: prev.size };
    const raw = [];
    let c = goal;
    while (c) { raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay }); c = prev.get(key(c.ix, c.iy, c.lay)); }
    raw.reverse();
    raw[0] = { x: sx, y: sy, lay: raw[0].lay };
    raw[raw.length - 1] = { x: ex, y: ey, lay: raw[raw.length - 1].lay };
    const path = compressPath(raw);
    let segs = 0, vias = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if (a.lay !== b.lay) {
        await eda.pcb_PrimitiveVia.create('GND', b.x, b.y, 12, 20);
        viaObjs.push({ net: 'GND', x: b.x, y: b.y, r: 10 });
        vias++;
      } else {
        await eda.pcb_PrimitiveLine.create('GND', a.lay, a.x, a.y, b.x, b.y, 5, false);
        (a.lay === 1 ? segsL1 : segsL2).push({ net: 'GND', x1: a.x, y1: a.y, x2: b.x, y2: b.y, hw: 2.5 });
        segs++;
      }
    }
    return { ok: true, from: [+(sx/MM).toFixed(2), +(sy/MM).toFixed(2)], to: [+(ex/MM).toFixed(2), +(ey/MM).toFixed(2)], segs, vias, explored: prev.size };
  };

  for (const r of targets) {
    routed.push(await connectGndPair(r.start.x, r.start.y, r.end.x, r.end.y));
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
const j2Pid = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz');
const mhCount = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^MH[1-4]$/i.test(String(p.getState_PadNumber() || ''))).length;
const m3Count = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^M3_/i.test(String(p.getState_PadNumber() || ''))).length;
const lineCount = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1,2].includes(l.getState_Layer())).length;
const viaCount = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  routed, saved, mhCount, m3Count, lineCount, viaCount,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x/MM).toFixed(2), y1: +(r.start.y/MM).toFixed(2), x2: +(r.end.x/MM).toFixed(2), y2: +(r.end.y/MM).toFixed(2) })),
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('BAT6B4 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

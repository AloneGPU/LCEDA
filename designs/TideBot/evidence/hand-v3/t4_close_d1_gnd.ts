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
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);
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

const allPads = await eda.pcb_PrimitivePad.getAll();
const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const allVias = await eda.pcb_PrimitiveVia.getAll();

// Read current ratlines first
const ratsBefore = await eda.pcb_Document.getRatlines();
const ratItemsBefore = (ratsBefore?.items || []).map(r => ({
  net: r.net,
  x1: +(r.start.x/MM).toFixed(3), y1: +(r.start.y/MM).toFixed(3),
  x2: +(r.end.x/MM).toFixed(3), y2: +(r.end.y/MM).toFixed(3),
}));

// Check VBAT candidate dead stub 58cfc636313e4418
let vbatStubInfo = null;
const vbatStub = allLines.find(l => l.getState_PrimitiveId() === '58cfc636313e4418');
if (vbatStub) {
  const lay = vbatStub.getState_Layer();
  const s1 = { x: vbatStub.getState_StartX(), y: vbatStub.getState_StartY() };
  const s2 = { x: vbatStub.getState_EndX(), y: vbatStub.getState_EndY() };
  const countConn = (pt) => {
    let c = 0;
    for (const l of allLines) {
      if (l.getState_PrimitiveId() === '58cfc636313e4418') continue;
      if (l.getState_Net() !== 'VBAT' || l.getState_Layer() !== lay) continue;
      if (Math.hypot(l.getState_StartX() - pt.x, l.getState_StartY() - pt.y) < 3) c++;
      if (Math.hypot(l.getState_EndX() - pt.x, l.getState_EndY() - pt.y) < 3) c++;
    }
    for (const p of allPads) {
      if (p.getState_Net() !== 'VBAT') continue;
      if (p.getState_Layer() !== lay && p.getState_Layer() !== 12) continue;
      if (Math.hypot(p.getState_X() - pt.x, p.getState_Y() - pt.y) < 8) c++;
    }
    for (const v of allVias) {
      if (v.getState_Net() !== 'VBAT') continue;
      if (Math.hypot(v.getState_X() - pt.x, v.getState_Y() - pt.y) < 8) c++;
    }
    return c;
  };
  const d1 = countConn(s1), d2 = countConn(s2);
  vbatStubInfo = {
    id: '58cfc636313e4418',
    net: vbatStub.getState_Net(),
    lay,
    x1: +(s1.x/MM).toFixed(3), y1: +(s1.y/MM).toFixed(3),
    x2: +(s2.x/MM).toFixed(3), y2: +(s2.y/MM).toFixed(3),
    lenMm: +(Math.hypot(s2.x - s1.x, s2.y - s1.y)/MM).toFixed(3),
    degStart: d1, degEnd: d2,
    isDeadStub: (d1 === 0 || d2 === 0),
  };
}

// Identify D1-2 pad & GND via (26.68, 11.35)
const d1p2 = allPads.find(p => p.getState_Net() === 'GND' && Math.hypot(p.getState_X()/MM - 26.40, p.getState_Y()/MM - 10.65) < 0.25);
const d1Via = allVias.find(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X()/MM - 26.68, v.getState_Y()/MM - 11.35) < 0.25);
if (!d1p2) throw Error('D1-2 pad not found');

// Gather obstacles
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
const segsL1 = allLines.filter(l => l.getState_Layer() === 1 && l.getState_Net() !== 'GND').map(l => ({ net: l.getState_Net() || '', x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
const segsL2 = allLines.filter(l => l.getState_Layer() === 2 && l.getState_Net() !== 'GND').map(l => ({ net: l.getState_Net() || '', x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
const viaObjsOther = allVias.filter(v => v.getState_Net() !== 'GND').map(v => ({ net: v.getState_Net() || '', x: v.getState_X(), y: v.getState_Y(), r: (v.getState_Diameter() || 20) / 2 }));
const gndViasAll = allVias.filter(v => v.getState_Net() === 'GND').map(v => ({ id: v.getState_PrimitiveId(), x: v.getState_X(), y: v.getState_Y(), r: (v.getState_Diameter() || 20) / 2 }));
const usbSegsL1 = allLines.filter(l => l.getState_Layer() === 1 && ['D+','D-','USB_DP','USB_DM'].includes(l.getState_Net())).map(l => ({ x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY() }));

// Target GND points = all GND vias/pads EXCEPT D1-2 and d1Via (since ratlines.total === 1, all others are main GND!)
const islandIds = new Set([d1p2.getState_PrimitiveId()]);
if (d1Via) islandIds.add(d1Via.getState_PrimitiveId());
const targetGndPts = [];
for (const v of gndViasAll) {
  if (islandIds.has(v.id)) continue;
  if (Math.hypot(v.x/MM - 26.5, v.y/MM - 11.0) > 15) continue;
  targetGndPts.push({ x: v.x, y: v.y, lay: 12, kind: 'via', id: v.id });
}
for (const p of padBoxes) {
  if (p.net !== 'GND' || islandIds.has(p.id)) continue;
  if (Math.hypot(p.x/MM - 26.5, p.y/MM - 11.0) > 15) continue;
  targetGndPts.push({ x: p.x, y: p.y, lay: p.lay, kind: 'pad', id: p.id });
}

// Dijkstra (prefer L1 strongly so L2 GND reference under D+/D- is never cut!)
const makePQ = () => {
  const h = [];
  const push = (it) => { h.push(it); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p].c <= h[i].c) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
  const pop = () => { if (!h.length) return null; const t = h[0], l = h.pop(); if (h.length) { h[0] = l; let i = 0; while (true) { let a = i*2+1, b = a+1, m = i; if (a<h.length && h[a].c<h[m].c) m=a; if (b<h.length && h[b].c<h[m].c) m=b; if (m===i) break; [h[i],h[m]]=[h[m],h[i]]; i=m; } } return t; };
  return { push, pop, size: () => h.length };
};
const DIRS8 = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],[1,1,1.414],[-1,1,1.414],[1,-1,1.414],[-1,-1,1.414]];

const STEP = 3; // 3 mil (~0.0762 mm)
const traceW = 5; // 5 mil (~0.127 mm)
const hw = traceW / 2;
const CLR = 6.8 + hw; // 9.3 mil center-to-edge clearance (> 6 mil rule)
const xMin = 19.0 * MM, xMax = 35.0 * MM, yMin = 6.0 * MM, yMax = 18.0 * MM;

const cellOk = (px, py, lay) => {
  if (px < xMin || px > xMax || py < yMin || py > yMax) return false;
  const segs = lay === 1 ? segsL1 : segsL2;
  for (const s of segs) if (distSeg(px, py, s) < CLR + s.hw) return false;
  for (const b of padBoxes) {
    if (b.net === 'GND') continue;
    if (b.lay !== lay && b.lay !== 12) continue;
    if (distBox(px, py, b) < CLR) return false;
  }
  for (const v of viaObjsOther) if (Math.hypot(px - v.x, py - v.y) < CLR + v.r) return false;
  return true;
};
const viaOk = (px, py) => {
  if (px/MM < 1.2 || px/MM > 52.8 || py/MM < 1.2 || py/MM > 58.8) return false;
  for (const s of [...segsL1, ...segsL2]) if (distSeg(px, py, s) < 17.5 + s.hw) return false;
  for (const b of padBoxes) if (b.net !== 'GND' && distBox(px, py, b) < 17.5) return false;
  for (const v of viaObjsOther) if (Math.hypot(px - v.x, py - v.y) < 28) return false;
  for (const v of gndViasAll) if (Math.hypot(px - v.x, py - v.y) < 28) return false;
  return true;
};

const key = (ix, iy, lay, vb) => ix + ',' + iy + ',' + lay + ',' + vb;
const pq = makePQ();
const dist = new Map(), prev = new Map();

// Seed from D1-2 (L1) and d1Via (L1 & L2)
const seeds = [
  { x: d1p2.getState_X(), y: d1p2.getState_Y(), lay: 1, tag: 'd1p2' },
];
if (d1Via) {
  seeds.push({ x: d1Via.getState_X(), y: d1Via.getState_Y(), lay: 1, tag: 'd1Via' });
  seeds.push({ x: d1Via.getState_X(), y: d1Via.getState_Y(), lay: 2, tag: 'd1Via' });
}
const seedMeta = new Map();
for (const sd of seeds) {
  const ix = Math.round(sd.x / STEP), iy = Math.round(sd.y / STEP);
  const k = key(ix, iy, sd.lay, 0);
  if (!dist.has(k)) {
    dist.set(k, 0);
    prev.set(k, null);
    seedMeta.set(k, sd);
    pq.push({ ix, iy, lay: sd.lay, vb: 0, c: 0 });
  }
}

let goal = null, goalTarget = null, iter = 0;
while (pq.size() && !goal && iter++ < 150000) {
  const cur = pq.pop();
  const ck = key(cur.ix, cur.iy, cur.lay, cur.vb);
  if (cur.c > (dist.get(ck) ?? 1e12)) continue;
  const px = cur.ix * STEP, py = cur.iy * STEP;
  for (const t of targetGndPts) {
    if (t.lay !== 12 && t.lay !== cur.lay) continue;
    if (Math.hypot(px - t.x, py - t.y) <= STEP * 1.1) { goal = cur; goalTarget = t; break; }
  }
  if (goal) break;
  const lm = cur.lay === 2 ? 2.5 : 1.0;
  for (const [dx, dy, sc] of DIRS8) {
    const nx = cur.ix + dx, ny = cur.iy + dy;
    const npx = nx * STEP, npy = ny * STEP;
    // Extra penalty if L2 runs right under USB diff pair (though GND on L2 actually HELPS USB!)
    const nc = cur.c + sc * lm;
    const nk = key(nx, ny, cur.lay, cur.vb);
    if (nc >= (dist.get(nk) ?? 1e12)) continue;
    if (!cellOk(npx, npy, cur.lay)) continue;
    dist.set(nk, nc);
    prev.set(nk, cur);
    pq.push({ ix: nx, iy: ny, lay: cur.lay, vb: cur.vb, c: nc });
  }
  if (cur.vb < 1) {
    const ol = cur.lay === 1 ? 2 : 1;
    const nk = key(cur.ix, cur.iy, ol, cur.vb + 1);
    const nc = cur.c + 40;
    if (nc < (dist.get(nk) ?? 1e12) && viaOk(px, py)) {
      dist.set(nk, nc);
      prev.set(nk, cur);
      pq.push({ ix: cur.ix, iy: cur.iy, lay: ol, vb: cur.vb + 1, c: nc });
    }
  }
}

if (!goal) {
  return {
    ok: false,
    reason: 'BFS could not find path to main GND',
    explored: iter,
    ratItemsBefore,
    vbatStubInfo,
    targetCount: targetGndPts.length,
    nearestTargets: targetGndPts
      .map(t => ({ kind: t.kind, lay: t.lay, x: +(t.x/MM).toFixed(2), y: +(t.y/MM).toFixed(2), dMm: +(Math.hypot(t.x - d1p2.getState_X(), t.y - d1p2.getState_Y())/MM).toFixed(2) }))
      .sort((a,b)=>a.dMm-b.dMm).slice(0, 8),
  };
}

// Reconstruct path
const raw = [];
let c = goal;
let firstKey = null;
while (c) {
  firstKey = key(c.ix, c.iy, c.lay, c.vb);
  raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay });
  c = prev.get(firstKey);
}
raw.reverse();
const sd = seedMeta.get(firstKey);
raw[0] = { x: sd.x, y: sd.y, lay: raw[0].lay };
raw[raw.length - 1] = { x: goalTarget.x, y: goalTarget.y, lay: raw[raw.length - 1].lay };
const pathPts = compressPath(raw);

const grp = await eda.pcb_Document.beginCommandGroup('T4 收口: 连通D1-2 GND至主地并清理VBAT残桩');
if (!grp?.groupId) throw Error('no group');
const created = { lines: [], vias: [], deletedStub: false };
try {
  for (let i = 1; i < pathPts.length; i++) {
    const a = pathPts[i - 1], b = pathPts[i];
    if (a.lay !== b.lay) {
      const v = await eda.pcb_PrimitiveVia.create('GND', b.x, b.y, 12, 20);
      created.vias.push({ id: v?.getState_PrimitiveId?.() || null, x: +(b.x/MM).toFixed(3), y: +(b.y/MM).toFixed(3) });
    } else if (Math.hypot(b.x - a.x, b.y - a.y) >= 0.05) {
      const l = await eda.pcb_PrimitiveLine.create('GND', a.lay, a.x, a.y, b.x, b.y, traceW, false);
      created.lines.push({ id: l?.getState_PrimitiveId?.() || null, lay: a.lay, x1: +(a.x/MM).toFixed(3), y1: +(a.y/MM).toFixed(3), x2: +(b.x/MM).toFixed(3), y2: +(b.y/MM).toFixed(3) });
    }
  }
  if (vbatStubInfo?.isDeadStub) {
    await eda.pcb_PrimitiveLine.delete('58cfc636313e4418');
    created.deletedStub = true;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

// Rebuild pours OUTSIDE command group
await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
await new Promise(r => setTimeout(r, 1500));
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
const viasAfter = await eda.pcb_PrimitiveVia.getAll();
const linesAfter = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const usbVias = viasAfter.filter(v => ['D+','D-','USB_DP','USB_DM','UART_TX','SW'].includes(v.getState_Net()));

return {
  ok: true,
  saved,
  ratItemsBefore,
  vbatStubInfo,
  startTag: sd.tag,
  target: { kind: goalTarget.kind, lay: goalTarget.lay, x: +(goalTarget.x/MM).toFixed(3), y: +(goalTarget.y/MM).toFixed(3) },
  explored: iter,
  created,
  totalTracks: linesAfter.length,
  totalVias: viasAfter.length,
  zeroViaCheckCount: usbVias.length,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x/MM).toFixed(2), y1: +(r.start.y/MM).toFixed(2), x2: +(r.end.x/MM).toFixed(2), y2: +(r.end.y/MM).toFixed(2) })),
  drcCount: drcList.length,
  drc: drcList.slice(0, 20).map(v => ({ type: v.errorType, rule: v.ruleName, x: +((v.position?.x||0)/MM).toFixed(2), y: +((v.position?.y||0)/MM).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type })),
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('T4 CLOSE D1 GND FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 't4-close-d1-gnd.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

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

const grp = await eda.pcb_Document.beginCommandGroup('T4 第二轮: 修复b1微贴并压缩其余信号网过孔');
if (!grp?.groupId) throw Error('no group');
const report = { fixes: [], nets: [] };

try {
  // 1. Fix D1-2 GND via (b24cabef99452e2f): move (26.40,11.45) -> (26.68,11.35) & ensure L1 stub connects D1-2 (26.40,10.64)
  const vAll = await eda.pcb_PrimitiveVia.getAll();
  const lAll = await eda.pcb_PrimitiveLine.getAll();
  const d1Via = vAll.find(v => v.getState_PrimitiveId() === 'b24cabef99452e2f');
  if (d1Via) {
    await eda.pcb_PrimitiveVia.delete('b24cabef99452e2f');
  }
  const d1Stub = lAll.find(l => l.getState_Net() === 'GND' && l.getState_Layer() === 1 && Math.abs(l.getState_StartX()/MM - 26.4) < 0.1 && Math.abs(l.getState_StartY()/MM - 10.65) < 0.1);
  const nvx = 26.68 * MM, nvy = 11.35 * MM;
  await eda.pcb_PrimitiveVia.create('GND', nvx, nvy, 12, 20);
  if (d1Stub) {
    await eda.pcb_PrimitiveLine.modify(d1Stub.getState_PrimitiveId(), { endX: nvx, endY: nvy, lineWidth: 6 });
  } else {
    const d1p2 = (await eda.pcb_PrimitivePad.getAll()).find(p => p.getState_Net() === 'GND' && Math.abs(p.getState_X()/MM - 26.4) < 0.2 && Math.abs(p.getState_Y()/MM - 10.64) < 0.2);
    if (d1p2) await eda.pcb_PrimitiveLine.create('GND', 1, d1p2.getState_X(), d1p2.getState_Y(), nvx, nvy, 6, false);
  }
  report.fixes.push('moved_d1_gnd_via_to_26.68_11.35');

  // 2. Fix LCD_CS via (e25ac093b7b73a24): move (21.34,38.81) -> (21.34,38.20) & snap attached LCD_CS lines
  const lcsVia = vAll.find(v => v.getState_PrimitiveId() === 'e25ac093b7b73a24');
  if (lcsVia) {
    const ox = lcsVia.getState_X(), oy = lcsVia.getState_Y();
    const nx = ox, ny = 38.20 * MM;
    await eda.pcb_PrimitiveVia.modify('e25ac093b7b73a24', { x: nx, y: ny });
    for (const l of lAll) {
      if (l.getState_Net() !== 'LCD_CS') continue;
      if (Math.hypot(l.getState_StartX() - ox, l.getState_StartY() - oy) < 2) {
        await eda.pcb_PrimitiveLine.modify(l.getState_PrimitiveId(), { startX: nx, startY: ny });
      } else if (Math.hypot(l.getState_EndX() - ox, l.getState_EndY() - oy) < 2) {
        await eda.pcb_PrimitiveLine.modify(l.getState_PrimitiveId(), { endX: nx, endY: ny });
      }
    }
    report.fixes.push('moved_lcd_cs_via_to_21.34_38.20');
  }

  // 3. Round 2 via-budgeted Dijkstra (<= 2 vias, allowing tight 6.4 mil clearance & 0-mil start pad exit!)
  const makePQ = () => {
    const h = [];
    const push = (it) => { h.push(it); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p].c <= h[i].c) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
    const pop = () => { if (!h.length) return null; const t = h[0], l = h.pop(); if (h.length) { h[0] = l; let i = 0; while (true) { let a = i*2+1, b = a+1, m = i; if (a<h.length && h[a].c<h[m].c) m=a; if (b<h.length && h[b].c<h[m].c) m=b; if (m===i) break; [h[i],h[m]]=[h[m],h[i]]; i=m; } } return t; };
    return { push, pop, size: () => h.length };
  };
  const DIRS8 = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],[1,1,1.414],[-1,1,1.414],[1,-1,1.414],[-1,-1,1.414]];

  // Order easiest/highest-value first: TOUCH (2 pads!), I2C_SCL, FB_3V3, MIC_ADC, MIC_INV, BOOT, EN
  const ORDER = ['TOUCH', 'I2C_SCL', 'FB_3V3', 'MIC_ADC', 'MIC_INV', 'BOOT', 'EN'];
  for (const net of ORDER) {
    const allPads = await eda.pcb_PrimitivePad.getAll();
    const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
    const allVias = await eda.pcb_PrimitiveVia.getAll();
    const oldLines = allLines.filter(l => l.getState_Net() === net);
    const oldVias = allVias.filter(v => v.getState_Net() === net);
    const netPads = allPads.filter(p => p.getState_Net() === net);
    if (oldVias.length <= 2) { report.nets.push({ net, skipped: true, oldVias: oldVias.length }); continue; }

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
    const segsL1 = allLines.filter(l => l.getState_Layer() === 1 && l.getState_Net() !== net).map(l => ({ x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
    const segsL2 = allLines.filter(l => l.getState_Layer() === 2 && l.getState_Net() !== net).map(l => ({ x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
    const viaObjs = allVias.filter(v => v.getState_Net() !== net).map(v => ({ x: v.getState_X(), y: v.getState_Y(), r: (v.getState_Diameter() || 20) / 2 }));

    const traceW = net === 'FB_3V3' ? 6 : 5;
    const hw = traceW / 2;
    const CLR = 6.5 + hw; // > 6.0 mil EasyEDA 1oz rule
    const STEP = (net === 'FB_3V3' || net === 'MIC_INV' || net === 'MIC_ADC') ? 4 : 8;
    const xs = netPads.map(p => p.getState_X() / MM);
    const ys = netPads.map(p => p.getState_Y() / MM);
    const margin = 10.0;
    const xMin = Math.max(0.9, Math.min(...xs) - margin) * MM;
    const xMax = Math.min(53.1, Math.max(...xs) + margin) * MM;
    const yMin = Math.max(0.9, Math.min(...ys) - margin) * MM;
    const yMax = Math.min(59.1, Math.max(...ys) + margin) * MM;

    const myVias = [];
    const cellOk = (px, py, lay, allowIds) => {
      if (px < xMin || px > xMax || py < yMin || py > yMax) return false;
      const xm = px / MM, ym = py / MM;
      if (xm < 9.1 && ym > 21.4 && ym < 40.6) return false;
      const segs = lay === 1 ? segsL1 : segsL2;
      for (const s of segs) if (distSeg(px, py, s) < CLR + s.hw) return false;
      for (const b of padBoxes) {
        if (b.net === net || allowIds.has(b.id)) continue;
        if (b.lay !== lay && b.lay !== 12) continue;
        if (distBox(px, py, b) < CLR) return false;
      }
      for (const v of viaObjs) if (Math.hypot(px - v.x, py - v.y) < CLR + v.r) return false;
      return true;
    };
    const viaOk = (px, py) => {
      const xm = px / MM, ym = py / MM;
      if (xm < 1.2 || xm > 52.8 || ym < 1.2 || ym > 58.8) return false;
      if (xm < 9.3 && ym > 21.2 && ym < 40.8) return false;
      for (const s of [...segsL1, ...segsL2]) if (distSeg(px, py, s) < 17.0 + s.hw) return false;
      for (const b of padBoxes) if (b.net !== net && distBox(px, py, b) < 17.0) return false;
      for (const v of viaObjs) if (Math.hypot(px - v.x, py - v.y) < 27) return false;
      for (const v of myVias) if (Math.hypot(px - v.x, py - v.y) < 27) return false;
      return true;
    };

    const connected = [netPads[0]];
    const remaining = netPads.slice(1);
    const plannedLines = [];
    const plannedVias = [];
    const treePts = [{ x: netPads[0].getState_X(), y: netPads[0].getState_Y(), lay: netPads[0].getState_Layer() }];
    let okAll = true, totalNewVias = 0;

    while (remaining.length) {
      let bestI = 0, bestD = 1e12;
      for (let i = 0; i < remaining.length; i++) {
        for (const cp of connected) {
          const d = Math.hypot(remaining[i].getState_X() - cp.getState_X(), remaining[i].getState_Y() - cp.getState_Y());
          if (d < bestD) { bestD = d; bestI = i; }
        }
      }
      const tp = remaining.splice(bestI, 1)[0];
      const tX = tp.getState_X(), tY = tp.getState_Y(), tLay = tp.getState_Layer();
      const allowIds = new Set([tp.getState_PrimitiveId(), ...connected.map(c => c.getState_PrimitiveId())]);
      const remBudget = Math.max(0, 2 - totalNewVias);
      const ix0 = Math.round(tX / STEP), iy0 = Math.round(tY / STEP);
      const pq = makePQ();
      const dist = new Map(), prev = new Map();
      const key = (ix, iy, lay, vb) => ix + ',' + iy + ',' + lay + ',' + vb;
      for (const sl of (tLay === 12 ? [1, 2] : [tLay])) {
        const k = key(ix0, iy0, sl, 0); dist.set(k, 0); prev.set(k, null);
        pq.push({ ix: ix0, iy: iy0, lay: sl, vb: 0, c: 0 });
      }
      let goal = null, goalExact = null, iter = 0;
      while (pq.size() && !goal && iter++ < 110000) {
        const cur = pq.pop();
        const ck = key(cur.ix, cur.iy, cur.lay, cur.vb);
        if (cur.c > (dist.get(ck) ?? 1e12)) continue;
        const px = cur.ix * STEP, py = cur.iy * STEP;
        for (const g of treePts) {
          if (g.lay !== 12 && g.lay !== cur.lay) continue;
          if (Math.hypot(px - g.x, py - g.y) <= STEP * 0.9) { goal = cur; goalExact = g; break; }
        }
        if (goal) break;
        const lm = cur.lay === 2 ? 1.15 : 1.0;
        for (const [dx, dy, sc] of DIRS8) {
          const nx = cur.ix + dx, ny = cur.iy + dy;
          const nc = cur.c + sc * lm;
          const nk = key(nx, ny, cur.lay, cur.vb);
          if (nc >= (dist.get(nk) ?? 1e12)) continue;
          if (!cellOk(nx * STEP, ny * STEP, cur.lay, allowIds)) continue;
          dist.set(nk, nc); prev.set(nk, cur);
          pq.push({ ix: nx, iy: ny, lay: cur.lay, vb: cur.vb, c: nc });
        }
        if (cur.vb < remBudget) {
          const ol = cur.lay === 1 ? 2 : 1;
          const nk = key(cur.ix, cur.iy, ol, cur.vb + 1);
          const nc = cur.c + 35;
          if (nc < (dist.get(nk) ?? 1e12) && viaOk(px, py)) {
            dist.set(nk, nc); prev.set(nk, cur);
            pq.push({ ix: cur.ix, iy: cur.iy, lay: ol, vb: cur.vb + 1, c: nc });
          }
        }
      }
      if (!goal) { okAll = false; report.nets.push({ net, ok: false, failedPad: tp.getState_PadNumber(), oldVias: oldVias.length, explored: iter }); break; }
      const raw = [];
      let c = goal;
      while (c) { raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay }); c = prev.get(key(c.ix, c.iy, c.lay, c.vb)); }
      raw.reverse();
      raw[0] = { x: tX, y: tY, lay: raw[0].lay };
      raw[raw.length - 1] = { x: goalExact.x, y: goalExact.y, lay: raw[raw.length - 1].lay };
      const path = compressPath(raw);
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        if (a.lay !== b.lay) { plannedVias.push({ x: b.x, y: b.y }); myVias.push({ x: b.x, y: b.y }); totalNewVias++; }
        else {
          plannedLines.push({ lay: a.lay, x1: a.x, y1: a.y, x2: b.x, y2: b.y, w: traceW });
          const len = Math.hypot(b.x - a.x, b.y - a.y), st = Math.max(1, Math.floor(len / (STEP * 2)));
          for (let k = 0; k <= st; k++) treePts.push({ x: a.x + (k/st)*(b.x-a.x), y: a.y + (k/st)*(b.y-a.y), lay: a.lay });
        }
      }
      connected.push(tp);
      treePts.push({ x: tX, y: tY, lay: tLay });
    }

    if (okAll && plannedVias.length <= 2) {
      for (const l of oldLines) await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      for (const v of oldVias) await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
      for (const pl of plannedLines) if (Math.hypot(pl.x2-pl.x1, pl.y2-pl.y1) >= 0.05) await eda.pcb_PrimitiveLine.create(net, pl.lay, pl.x1, pl.y1, pl.x2, pl.y2, pl.w, false);
      for (const pv of plannedVias) await eda.pcb_PrimitiveVia.create(net, pv.x, pv.y, 12, 20);
      report.nets.push({ net, ok: true, oldVias: oldVias.length, newVias: plannedVias.length, segs: plannedLines.length });
    }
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
const viasAfter = await eda.pcb_PrimitiveVia.getAll();
const over2 = {};
for (const v of viasAfter) {
  const n = v.getState_Net();
  if (['GND','3V3','VIN5','VBUS','VBAT'].includes(n)) continue;
  over2[n] = (over2[n] || 0) + 1;
}
return {
  report, saved,
  ratlines: rats?.total ?? null,
  drcCount: drcList.length,
  drc: drcList.slice(0, 15).map(v => ({ type: v.errorType, rule: v.ruleName, x: +((v.position?.x||0)/MM).toFixed(2), y: +((v.position?.y||0)/MM).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type })),
  remainingOver2: Object.entries(over2).filter(([, c]) => c > 2).sort((a,b)=>b[1]-a[1]),
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 180_000 });
if (!r.ok) { console.error('T4 ROUND 2 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 't4-r2.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

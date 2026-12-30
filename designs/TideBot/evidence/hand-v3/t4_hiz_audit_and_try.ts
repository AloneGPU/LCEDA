import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');

const beforePCB = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'before/livePCB.json'), 'utf8'));
const beforeViaCount: Record<string, number> = {};
for (const v of beforePCB.vias) {
  beforeViaCount[v.net] = (beforeViaCount[v.net] || 0) + 1;
}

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
const segSegDist = (a, b) => {
  // Exact 2D segment-to-segment distance
  const cross = (ux, uy, vx, vy) => ux*vy - uy*vx;
  const dx1 = a.x2 - a.x1, dy1 = a.y2 - a.y1;
  const dx2 = b.x2 - b.x1, dy2 = b.y2 - b.y1;
  const denom = cross(dx1, dy1, dx2, dy2);
  if (Math.abs(denom) > 1e-9) {
    const t = cross(b.x1 - a.x1, b.y1 - a.y1, dx2, dy2) / denom;
    const u = cross(b.x1 - a.x1, b.y1 - a.y1, dx1, dy1) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(
    distSeg(a.x1, a.y1, b),
    distSeg(a.x2, a.y2, b),
    distSeg(b.x1, b.y1, a),
    distSeg(b.x2, b.y2, a),
  );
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
const makePQ = () => {
  const h = [];
  const push = (it) => { h.push(it); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p].c <= h[i].c) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
  const pop = () => { if (!h.length) return null; const t = h[0], l = h.pop(); if (h.length) { h[0] = l; let i = 0; while (true) { let a = i*2+1, b = a+1, m = i; if (a<h.length && h[a].c<h[m].c) m=a; if (b<h.length && h[b].c<h[m].c) m=b; if (m===i) break; [h[i],h[m]]=[h[m],h[i]]; i=m; } } return t; };
  return { push, pop, size: () => h.length };
};
const DIRS8 = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],[1,1,1.414],[-1,1,1.414],[1,-1,1.414],[-1,-1,1.414]];

const runCheck = async () => {
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await new Promise(r => setTimeout(r, 1200));
  await eda.pcb_Document.startCalculatingRatline();
  await new Promise(r => setTimeout(r, 1800));
  for (let i = 0; i < 20; i++) {
    const s = await eda.pcb_Document.getCalculatingRatlineStatus();
    if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
    await new Promise(r => setTimeout(r, 600));
  }
  const rats = await eda.pcb_Document.getRatlines();
  const drcRaw = await eda.pcb_Drc.checkDetailed();
  const drcList = Array.isArray(drcRaw) ? drcRaw : (drcRaw?.violations || drcRaw?.items || []);
  return { ratlines: rats?.total ?? -1, drcCount: drcList.length };
};

// One bounded attempt per hi-Z net ONLY (FB_3V3, MIC_ADC, MIC_INV)
const TARGETS = ['FB_3V3', 'MIC_ADC', 'MIC_INV'];
const attempts = [];

for (const net of TARGETS) {
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const oldLines = allLines.filter(l => l.getState_Net() === net);
  const oldVias = allVias.filter(v => v.getState_Net() === net);
  const netPads = allPads.filter(p => p.getState_Net() === net);
  if (oldVias.length <= 2) {
    attempts.push({ net, skipped: true, reason: 'already <= 2 vias', oldVias: oldVias.length });
    continue;
  }

  // Backup exact old geometry for guaranteed rollback
  const backupLines = oldLines.map(l => ({
    id: l.getState_PrimitiveId(),
    lay: l.getState_Layer(),
    x1: l.getState_StartX(), y1: l.getState_StartY(),
    x2: l.getState_EndX(), y2: l.getState_EndY(),
    w: l.getState_LineWidth(),
  }));
  const backupVias = oldVias.map(v => ({
    id: v.getState_PrimitiveId(),
    x: v.getState_X(), y: v.getState_Y(),
    hole: v.getState_HoleDiameter(), dia: v.getState_Diameter(),
  }));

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
  const segsL1 = allLines.filter(l => l.getState_Layer() === 1 && l.getState_Net() !== net).map(l => ({ net: l.getState_Net() || '', x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
  const segsL2 = allLines.filter(l => l.getState_Layer() === 2 && l.getState_Net() !== net).map(l => ({ net: l.getState_Net() || '', x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), hw: (l.getState_LineWidth() || 6) / 2 }));
  const viaObjs = allVias.filter(v => v.getState_Net() !== net).map(v => ({ x: v.getState_X(), y: v.getState_Y(), r: (v.getState_Diameter() || 20) / 2 }));

  const traceW = net === 'FB_3V3' ? 6 : 5;
  const hw = traceW / 2;
  const CLR = 6.5 + hw;
  const STEP = 3; // 3 mil fine grid
  const xs = netPads.map(p => p.getState_X() / MM);
  const ys = netPads.map(p => p.getState_Y() / MM);
  const margin = 12.0;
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
    for (const s of [...segsL1, ...segsL2]) if (distSeg(px, py, s) < 17.5 + s.hw) return false;
    for (const b of padBoxes) if (b.net !== net && distBox(px, py, b) < 17.5) return false;
    for (const v of viaObjs) if (Math.hypot(px - v.x, py - v.y) < 28) return false;
    for (const v of myVias) if (Math.hypot(px - v.x, py - v.y) < 28) return false;
    return true;
  };

  // Try starting from each pad as MST root (since 3-4 pads, tiny cost!)
  let bestPlan = null;
  for (let rootIdx = 0; rootIdx < netPads.length; rootIdx++) {
    myVias.length = 0;
    const connected = [netPads[rootIdx]];
    const remaining = netPads.filter((_, i) => i !== rootIdx);
    const plannedLines = [];
    const plannedVias = [];
    const treePts = [{ x: netPads[rootIdx].getState_X(), y: netPads[rootIdx].getState_Y(), lay: netPads[rootIdx].getState_Layer() }];
    let okAll = true, totalNewVias = 0, failInfo = null;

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
      while (pq.size() && !goal && iter++ < 120000) {
        const cur = pq.pop();
        const ck = key(cur.ix, cur.iy, cur.lay, cur.vb);
        if (cur.c > (dist.get(ck) ?? 1e12)) continue;
        const px = cur.ix * STEP, py = cur.iy * STEP;
        for (const g of treePts) {
          if (g.lay !== 12 && g.lay !== cur.lay) continue;
          if (Math.hypot(px - g.x, py - g.y) <= STEP * 1.1) { goal = cur; goalExact = g; break; }
        }
        if (goal) break;
        const lm = cur.lay === 2 ? 1.5 : 1.0;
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
          const nc = cur.c + 45;
          if (nc < (dist.get(nk) ?? 1e12) && viaOk(px, py)) {
            dist.set(nk, nc); prev.set(nk, cur);
            pq.push({ ix: cur.ix, iy: cur.iy, lay: ol, vb: cur.vb + 1, c: nc });
          }
        }
      }
      if (!goal) { okAll = false; failInfo = { pad: tp.getState_PadNumber(), explored: iter }; break; }
      const raw = [];
      let c = goal;
      while (c) { raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay }); c = prev.get(key(c.ix, c.iy, c.lay, c.vb)); }
      raw.reverse();
      raw[0] = { x: tX, y: tY, lay: raw[0].lay };
      raw[raw.length - 1] = { x: goalExact.x, y: goalExact.y, lay: raw[raw.length - 1].lay };
      const pathPts = compressPath(raw);
      for (let i = 1; i < pathPts.length; i++) {
        const a = pathPts[i - 1], b = pathPts[i];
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
      bestPlan = { rootIdx, plannedLines, plannedVias };
      break;
    }
    if (rootIdx === netPads.length - 1) {
      attempts.push({ net, attempted: true, accepted: false, reason: 'no <=2-via path found on 3mil grid', oldVias: oldVias.length, failInfo });
    }
  }

  if (bestPlan) {
    const grp = await eda.pcb_Document.beginCommandGroup('T4 高阻网有界尝试: ' + net);
    const createdLineIds = [];
    const createdViaIds = [];
    try {
      for (const l of backupLines) await eda.pcb_PrimitiveLine.delete(l.id);
      for (const v of backupVias) await eda.pcb_PrimitiveVia.delete(v.id);
      for (const pl of bestPlan.plannedLines) {
        if (Math.hypot(pl.x2 - pl.x1, pl.y2 - pl.y1) >= 0.05) {
          const cl = await eda.pcb_PrimitiveLine.create(net, pl.lay, pl.x1, pl.y1, pl.x2, pl.y2, pl.w, false);
          if (cl) createdLineIds.push(cl.getState_PrimitiveId());
        }
      }
      for (const pv of bestPlan.plannedVias) {
        const cv = await eda.pcb_PrimitiveVia.create(net, pv.x, pv.y, 12, 20);
        if (cv) createdViaIds.push(cv.getState_PrimitiveId());
      }
      await eda.pcb_Document.commitCommandGroup(grp.groupId);
    } catch (e) {
      await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
      attempts.push({ net, attempted: true, accepted: false, reason: 'exception: ' + String(e), oldVias: oldVias.length });
      continue;
    }

    const chk = await runCheck();
    if (chk.drcCount === 0 && chk.ratlines === 0) {
      attempts.push({ net, attempted: true, accepted: true, oldVias: oldVias.length, newVias: bestPlan.plannedVias.length, segs: bestPlan.plannedLines.length, chk });
    } else {
      // Restore exact original lines & vias!
      const rGrp = await eda.pcb_Document.beginCommandGroup('T4 回滚高阻网: ' + net);
      try {
        for (const id of createdLineIds) await eda.pcb_PrimitiveLine.delete(id);
        for (const id of createdViaIds) await eda.pcb_PrimitiveVia.delete(id);
        for (const bl of backupLines) await eda.pcb_PrimitiveLine.create(net, bl.lay, bl.x1, bl.y1, bl.x2, bl.y2, bl.w, false);
        for (const bv of backupVias) await eda.pcb_PrimitiveVia.create(net, bv.x, bv.y, bv.hole, bv.dia);
        await eda.pcb_Document.commitCommandGroup(rGrp.groupId);
      } catch (e) {
        await eda.pcb_Document.rollbackCommandGroup(rGrp.groupId);
        throw e;
      }
      const rChk = await runCheck();
      attempts.push({ net, attempted: true, accepted: false, reason: 'rolled back due to non-zero DRC/ratlines', oldVias: oldVias.length, trialChk: chk, rollbackChk: rChk });
    }
  }
}

const saved = await eda.pcb_Document.save();

// Now run REAL quantitative Hi-Z audit on current live PCB1!
const fPads = await eda.pcb_PrimitivePad.getAll();
const fLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const fVias = await eda.pcb_PrimitiveVia.getAll();
const fComps = await eda.pcb_PrimitiveComponent.getAll();

const afterViaCount = {};
for (const v of fVias) {
  const n = v.getState_Net() || '';
  afterViaCount[n] = (afterViaCount[n] || 0) + 1;
}

const padBoxesF = fPads.map(p => {
  const g = p.getState_Pad();
  const w = Array.isArray(g) && g[1] ? g[1] : 20;
  const h = Array.isArray(g) && g[2] ? g[2] : 20;
  const rot = Math.round(p.getState_Rotation() || 0) % 180;
  const hw = (rot === 90 ? h : w) / 2;
  const hh = (rot === 90 ? w : h) / 2;
  const x = p.getState_X(), y = p.getState_Y();
  return { id: p.getState_PrimitiveId(), net: p.getState_Net() || '', lay: p.getState_Layer(), x, y, x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh, num: String(p.getState_PadNumber() || '') };
});

const auditNet = (net, aggressorNets) => {
  const lines = fLines.filter(l => l.getState_Net() === net);
  const vias = fVias.filter(v => v.getState_Net() === net);
  const pads = padBoxesF.filter(p => p.net === net);
  let totalLenMm = 0, l1LenMm = 0, l2LenMm = 0;
  let sampleTotal = 0, sampleWithSolidOppGnd = 0;
  const aggOtherSegs = fLines.filter(l => l.getState_Net() !== net && l.getState_Net() !== 'GND').map(l => ({
    net: l.getState_Net() || '', lay: l.getState_Layer(),
    x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(),
    hw: (l.getState_LineWidth() || 6) / 2,
  }));
  const segObjs = lines.map(l => ({
    lay: l.getState_Layer(),
    x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(),
    hw: (l.getState_LineWidth() || 6) / 2,
  }));
  for (const s of segObjs) {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) / MM;
    totalLenMm += len;
    if (s.lay === 1) l1LenMm += len; else l2LenMm += len;
    const steps = Math.max(1, Math.ceil(len / 0.25));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = s.x1 + t * (s.x2 - s.x1), py = s.y1 + t * (s.y2 - s.y1);
      const opp = s.lay === 1 ? 2 : 1;
      const blocked = aggOtherSegs.some(o => o.lay === opp && distSeg(px, py, o) < 0.30 * MM + o.hw);
      sampleTotal++;
      if (!blocked) sampleWithSolidOppGnd++;
    }
  }
  const aggDist = {};
  for (const an of aggressorNets) {
    const aSegs = fLines.filter(l => l.getState_Net() === an).map(l => ({
      lay: l.getState_Layer(),
      x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(),
      hw: (l.getState_LineWidth() || 6) / 2,
    }));
    let minSame = 1e9, minAny = 1e9;
    for (const s of segObjs) {
      for (const a of aSegs) {
        const edgeMm = Math.max(0, (segSegDist(s, a) - s.hw - a.hw) / MM);
        if (edgeMm < minAny) minAny = edgeMm;
        if (s.lay === a.lay && edgeMm < minSame) minSame = edgeMm;
      }
    }
    aggDist[an] = {
      sameLayerMinEdgeMm: minSame < 1e8 ? +minSame.toFixed(3) : null,
      anyLayerMinEdgeMm: minAny < 1e8 ? +minAny.toFixed(3) : null,
    };
  }
  // Min distance from net segments to RF antenna keepout (x<9, y in [21.4..40.6])
  let minRfMm = 1e9;
  for (const s of segObjs) {
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const xm = (s.x1 + t * (s.x2 - s.x1)) / MM, ym = (s.y1 + t * (s.y2 - s.y1)) / MM;
      const dx = Math.max(0, xm - 9.0);
      const dy = ym < 21.4 ? 21.4 - ym : (ym > 40.6 ? ym - 40.6 : 0);
      minRfMm = Math.min(minRfMm, Math.hypot(dx, dy));
    }
  }
  // Hand-solder clearance: min edge-to-edge distance from each net pad to nearest foreign pad on same layer
  let minForeignPadMm = 1e9;
  for (const p of pads) {
    for (const o of padBoxesF) {
      if (o.net === net) continue;
      if (o.lay !== p.lay && o.lay !== 12 && p.lay !== 12) continue;
      // box-to-box distance
      const dx = Math.max(0, o.x0 - p.x1, p.x0 - o.x1);
      const dy = Math.max(0, o.y0 - p.y1, p.y0 - o.y1);
      minForeignPadMm = Math.min(minForeignPadMm, Math.hypot(dx, dy) / MM);
    }
  }
  return {
    net,
    vias: vias.length,
    segs: lines.length,
    totalLenMm: +totalLenMm.toFixed(3),
    l1LenMm: +l1LenMm.toFixed(3),
    l2LenMm: +l2LenMm.toFixed(3),
    solidOppRefPct: sampleTotal ? +((sampleWithSolidOppGnd / sampleTotal) * 100).toFixed(1) : null,
    aggressorDistances: aggDist,
    minRfKeepoutMm: minRfMm < 1e8 ? +minRfMm.toFixed(3) : null,
    minForeignPadClearanceMm: minForeignPadMm < 1e8 ? +minForeignPadMm.toFixed(3) : null,
    pads: pads.map(p => ({ lay: p.lay, x: +(p.x/MM).toFixed(2), y: +(p.y/MM).toFixed(2) })),
  };
};

const hizAudit = {
  FB_3V3: auditNet('FB_3V3', ['SW', 'SPI_SCK', 'SPI_MOSI', '3V3']),
  MIC_INV: auditNet('MIC_INV', ['SW', 'SPI_SCK', 'SPI_MOSI', 'I2C_SCL', 'LCD_CS']),
  MIC_ADC: auditNet('MIC_ADC', ['SW', 'SPI_SCK', 'SPI_MOSI', 'I2C_SCL', 'LCD_CS']),
};

return { saved, attempts, afterViaCount, hizAudit, totalTracks: fLines.length, totalVias: fVias.length };
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 240_000 });
if (!r.ok) { console.error('T4 HIZ AUDIT FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }

const watchNets = ['D+','D-','USB_DP','USB_DM','UART_TX','SW','SPI_MOSI','LCD_CS','FB_3V3','MIC_INV','MIC_ADC','EN','BOOT','I2C_SCL','TOUCH'];
const viaTable = watchNets.map(n => ({
  net: n,
  before: beforeViaCount[n] || 0,
  after: r.value.afterViaCount[n] || 0,
  delta: (r.value.afterViaCount[n] || 0) - (beforeViaCount[n] || 0),
}));

const out = {
  timestamp: new Date().toISOString(),
  saved: r.value.saved,
  totalTracks: r.value.totalTracks,
  totalVias: r.value.totalVias,
  attempts: r.value.attempts,
  viaComparison: viaTable,
  remainingNonPowerOver2: Object.entries(r.value.afterViaCount)
    .filter(([n, c]) => !['GND','3V3','VIN5','VBUS','VBAT','VSYS'].includes(n) && (c as number) > 2)
    .sort((a, b) => (b[1] as number) - (a[1] as number)),
  hizAudit: r.value.hizAudit,
};
fs.writeFileSync(path.join(OUT_DIR, 't4-via-hi-z-audit.json'), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));

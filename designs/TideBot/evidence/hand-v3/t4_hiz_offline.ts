import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');
const beforePCB = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'before/livePCB.json'), 'utf8'));
const midPCB = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'mid-pcb-snapshot.json'), 'utf8'));

const MM = 1 / 0.0254;
const distSeg = (px: number, py: number, s: any) => {
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx*dx + dy*dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - s.x1)*dx + (py - s.y1)*dy) / l2));
  return Math.hypot(px - (s.x1 + t*dx), py - (s.y1 + t*dy));
};
const segSegDist = (a: any, b: any) => {
  const cross = (ux: number, uy: number, vx: number, vy: number) => ux*vy - uy*vx;
  const dx1 = a.x2 - a.x1, dy1 = a.y2 - a.y1;
  const dx2 = b.x2 - b.x1, dy2 = b.y2 - b.y1;
  const denom = cross(dx1, dy1, dx2, dy2);
  if (Math.abs(denom) > 1e-9) {
    const t = cross(b.x1 - a.x1, b.y1 - a.y1, dx2, dy2) / denom;
    const u = cross(b.x1 - a.x1, b.y1 - a.y1, dx1, dy1) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(distSeg(a.x1, a.y1, b), distSeg(a.x2, a.y2, b), distSeg(b.x1, b.y1, a), distSeg(b.x2, b.y2, a));
};
const distBox = (px: number, py: number, b: any) => Math.hypot(Math.max(0, b.x0 - px, px - b.x1), Math.max(0, b.y0 - py, py - b.y1));
const compressPath = (pts: any[]) => {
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
  const h: any[] = [];
  const push = (it: any) => { h.push(it); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p].c <= h[i].c) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
  const pop = () => { if (!h.length) return null; const t = h[0], l = h.pop(); if (h.length) { h[0] = l; let i = 0; while (true) { let a = i*2+1, b = a+1, m = i; if (a<h.length && h[a].c<h[m].c) m=a; if (b<h.length && h[b].c<h[m].c) m=b; if (m===i) break; [h[i],h[m]]=[h[m],h[i]]; i=m; } } return t; };
  return { push, pop, size: () => h.length };
};
const DIRS8: [number, number, number][] = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],[1,1,1.414],[-1,1,1.414],[1,-1,1.414],[-1,-1,1.414]];

// Convert midPCB coordinates to mils (matching EasyEDA internal units)
const allPads = midPCB.pads.map((p: any) => ({ ...p, xm: p.x * MM, ym: p.y * MM }));
const allLines = midPCB.lines.map((l: any[]) => ({ id: l[0], net: l[1], lay: l[2], x1: l[3]*MM, y1: l[4]*MM, x2: l[5]*MM, y2: l[6]*MM, w: l[7] || 6 }));
const allVias = midPCB.vias.map((v: any) => ({ ...v, xm: v.x * MM, ym: v.y * MM }));

const padBoxes = allPads.map((p: any) => {
  const g = p.pad;
  const w = Array.isArray(g) && typeof g[1] === 'number' && Number.isFinite(g[1]) ? g[1] : 20;
  const h = Array.isArray(g) && typeof g[2] === 'number' && Number.isFinite(g[2]) ? g[2] : 20;
  const rot = Math.round(p.rot || 0) % 180;
  const hw = (rot === 90 ? h : w) / 2;
  const hh = (rot === 90 ? w : h) / 2;
  return { id: p.id, net: p.net || '', lay: p.lay, x: p.xm, y: p.ym, x0: p.xm - hw, x1: p.xm + hw, y0: p.ym - hh, y1: p.ym + hh, num: p.num };
});

// Try offline <=2-via routing for FB_3V3, MIC_ADC, MIC_INV
const plans: any[] = [];
const attempts: any[] = [];
for (const net of ['FB_3V3', 'MIC_ADC', 'MIC_INV']) {
  const netPads = padBoxes.filter((p: any) => p.net === net);
  const oldLines = allLines.filter((l: any) => l.net === net);
  const oldVias = allVias.filter((v: any) => v.net === net);
  const segsL1 = allLines.filter((l: any) => l.lay === 1 && l.net !== net).map((l: any) => ({ x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, hw: l.w / 2 }));
  const segsL2 = allLines.filter((l: any) => l.lay === 2 && l.net !== net).map((l: any) => ({ x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, hw: l.w / 2 }));
  const viaObjs = allVias.filter((v: any) => v.net !== net).map((v: any) => ({ x: v.xm, y: v.ym, r: (v.dia || 20) / 2 }));

  const traceW = net === 'FB_3V3' ? 6 : 5;
  const hw = traceW / 2;
  const CLR = 6.5 + hw;
  const STEP = 4; // 4 mil
  const xs = netPads.map((p: any) => p.x / MM);
  const ys = netPads.map((p: any) => p.y / MM);
  const margin = 12.0;
  const xMin = Math.max(0.9, Math.min(...xs) - margin) * MM;
  const xMax = Math.min(53.1, Math.max(...xs) + margin) * MM;
  const yMin = Math.max(0.9, Math.min(...ys) - margin) * MM;
  const yMax = Math.min(59.1, Math.max(...ys) + margin) * MM;

  const myVias: any[] = [];
  const cellOk = (px: number, py: number, lay: number, allowIds: Set<string>) => {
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
  const viaOk = (px: number, py: number) => {
    const xm = px / MM, ym = py / MM;
    if (xm < 1.2 || xm > 52.8 || ym < 1.2 || ym > 58.8) return false;
    if (xm < 9.3 && ym > 21.2 && ym < 40.8) return false;
    for (const s of [...segsL1, ...segsL2]) if (distSeg(px, py, s) < 17.5 + s.hw) return false;
    for (const b of padBoxes) if (b.net !== net && distBox(px, py, b) < 17.5) return false;
    for (const v of viaObjs) if (Math.hypot(px - v.x, py - v.y) < 28) return false;
    for (const v of myVias) if (Math.hypot(px - v.x, py - v.y) < 28) return false;
    return true;
  };

  let found: any = null;
  let maxIterSeen = 0;
  let lastFail: any = null;
  for (let rootIdx = 0; rootIdx < netPads.length; rootIdx++) {
    myVias.length = 0;
    const connected = [netPads[rootIdx]];
    const remaining = netPads.filter((_: any, i: number) => i !== rootIdx);
    const plannedLines: any[] = [];
    const plannedVias: any[] = [];
    const treePts = [{ x: netPads[rootIdx].x, y: netPads[rootIdx].y, lay: netPads[rootIdx].lay }];
    let okAll = true, totalNewVias = 0;

    while (remaining.length) {
      let bestI = 0, bestD = 1e12;
      for (let i = 0; i < remaining.length; i++) {
        for (const cp of connected) {
          const d = Math.hypot(remaining[i].x - cp.x, remaining[i].y - cp.y);
          if (d < bestD) { bestD = d; bestI = i; }
        }
      }
      const tp = remaining.splice(bestI, 1)[0];
      const allowIds = new Set<string>([tp.id, ...connected.map((c: any) => c.id)]);
      const remBudget = Math.max(0, 2 - totalNewVias);
      const ix0 = Math.round(tp.x / STEP), iy0 = Math.round(tp.y / STEP);
      const pq = makePQ();
      const dist = new Map<string, number>(), prev = new Map<string, any>();
      const key = (ix: number, iy: number, lay: number, vb: number) => `${ix},${iy},${lay},${vb}`;
      for (const sl of (tp.lay === 12 ? [1, 2] : [tp.lay])) {
        const k = key(ix0, iy0, sl, 0); dist.set(k, 0); prev.set(k, null);
        pq.push({ ix: ix0, iy: iy0, lay: sl, vb: 0, c: 0 });
      }
      let goal: any = null, goalExact: any = null, iter = 0;
      while (pq.size() && !goal && iter++ < 60000) {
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
      maxIterSeen = Math.max(maxIterSeen, iter);
      if (!goal) { okAll = false; lastFail = { rootIdx, pad: tp.num, explored: iter }; break; }
      const raw: any[] = [];
      let c = goal;
      while (c) { raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay }); c = prev.get(key(c.ix, c.iy, c.lay, c.vb)); }
      raw.reverse();
      raw[0] = { x: tp.x, y: tp.y, lay: raw[0].lay };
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
      treePts.push({ x: tp.x, y: tp.y, lay: tp.lay });
    }
    if (okAll && plannedVias.length <= 2) {
      found = { net, rootIdx, oldVias: oldVias.length, newVias: plannedVias.length, plannedLines, plannedVias, oldLineIds: oldLines.map((l: any) => l.id), oldViaIds: oldVias.map((v: any) => v.id) };
      break;
    }
  }
  if (found) {
    plans.push(found);
    attempts.push({ net, foundPlan: true, oldVias: oldVias.length, newVias: found.newVias, segs: found.plannedLines.length });
  } else {
    attempts.push({ net, foundPlan: false, oldVias: oldVias.length, maxIterSeen, lastFail, note: 'No <=2-via route found without disturbing neighbor signals / L2 GND plane' });
  }
}

// Compute quantitative Hi-Z audit directly from live snapshot
const auditNet = (net: string, aggressorNets: string[]) => {
  const lines = allLines.filter((l: any) => l.net === net);
  const vias = allVias.filter((v: any) => v.net === net);
  const pads = padBoxes.filter((p: any) => p.net === net);
  let totalLenMm = 0, l1LenMm = 0, l2LenMm = 0;
  let sampleTotal = 0, sampleSolid = 0;
  const aggOtherSegs = allLines.filter((l: any) => l.net !== net && l.net !== 'GND').map((l: any) => ({
    lay: l.lay, x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, hw: l.w / 2,
  }));
  const segObjs = lines.map((l: any) => ({ lay: l.lay, x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, hw: l.w / 2 }));
  for (const s of segObjs) {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) / MM;
    totalLenMm += len;
    if (s.lay === 1) l1LenMm += len; else l2LenMm += len;
    const steps = Math.max(1, Math.ceil(len / 0.25));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = s.x1 + t * (s.x2 - s.x1), py = s.y1 + t * (s.y2 - s.y1);
      const opp = s.lay === 1 ? 2 : 1;
      const blocked = aggOtherSegs.some((o: any) => o.lay === opp && distSeg(px, py, o) < 0.30 * MM + o.hw);
      sampleTotal++;
      if (!blocked) sampleSolid++;
    }
  }
  const aggDist: Record<string, any> = {};
  for (const an of aggressorNets) {
    const aSegs = allLines.filter((l: any) => l.net === an).map((l: any) => ({ lay: l.lay, x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, hw: l.w / 2 }));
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
  let minForeignPadMm = 1e9;
  for (const p of pads) {
    for (const o of padBoxes) {
      if (o.net === net) continue;
      if (o.lay !== p.lay && o.lay !== 12 && p.lay !== 12) continue;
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
    solidOppRefPct: sampleTotal ? +((sampleSolid / sampleTotal) * 100).toFixed(1) : null,
    aggressorDistances: aggDist,
    minRfKeepoutMm: minRfMm < 1e8 ? +minRfMm.toFixed(3) : null,
    minForeignPadClearanceMm: minForeignPadMm < 1e8 ? +minForeignPadMm.toFixed(3) : null,
  };
};

const beforeViaCount: Record<string, number> = {};
for (const v of beforePCB.vias) beforeViaCount[v.net] = (beforeViaCount[v.net] || 0) + 1;
const afterViaCount: Record<string, number> = {};
for (const v of midPCB.vias) afterViaCount[v.net] = (afterViaCount[v.net] || 0) + 1;

const watchNets = ['D+','D-','USB_DP','USB_DM','UART_TX','SW','SPI_MOSI','LCD_CS','FB_3V3','MIC_INV','MIC_ADC','EN','BOOT','I2C_SCL','TOUCH'];
const viaComparison = watchNets.map(n => ({
  net: n,
  before: beforeViaCount[n] || 0,
  after: afterViaCount[n] || 0,
  delta: (afterViaCount[n] || 0) - (beforeViaCount[n] || 0),
}));

const out = {
  timestamp: new Date().toISOString(),
  totalTracks: midPCB.lines.length,
  totalVias: midPCB.vias.length,
  attempts,
  viaComparison,
  remainingNonPowerOver2: Object.entries(afterViaCount)
    .filter(([n, c]) => !['GND','3V3','VIN5','VBUS','VBAT','VSYS'].includes(n) && c > 2)
    .sort((a, b) => b[1] - a[1]),
  hizAudit: {
    FB_3V3: auditNet('FB_3V3', ['SW', 'SPI_SCK', 'SPI_MOSI', '3V3']),
    MIC_INV: auditNet('MIC_INV', ['SW', 'SPI_SCK', 'SPI_MOSI', 'I2C_SCL', 'LCD_CS']),
    MIC_ADC: auditNet('MIC_ADC', ['SW', 'SPI_SCK', 'SPI_MOSI', 'I2C_SCL', 'LCD_CS']),
  },
};

fs.writeFileSync(path.join(OUT_DIR, 't4-hiz-plans.json'), JSON.stringify(plans, null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 't4-via-hi-z-audit.json'), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));

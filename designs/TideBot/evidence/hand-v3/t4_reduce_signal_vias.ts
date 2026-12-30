import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');

const sessRes = await listSessions();
const sid = sessRes?.sessions?.[0]?.sessionId;
if (!sid) throw new Error('No live EasyEDA Pro session found');
console.log('SESSION:', sid);

// Closes last 2 T2 items (duplicate VIN5 via + D1-2 GND via) AND reduces via counts on ALL 9 PCB-VIA-LIMIT-01 nets
// via pure obstacle-aware 2-layer via-budgeted BFS (strictly <= 2 vias per net, >= 5 mil track, >= 12/20 mil via, >= 6.6 mil clearance).
const TARGET_NETS = ['FB_3V3', 'MIC_INV', 'MIC_ADC', 'SPI_MOSI', 'TOUCH', 'LCD_CS', 'I2C_SCL', 'BOOT', 'EN'];
const BATCH = process.argv[2] === 'b2' ? ['I2C_SCL', 'BOOT', 'EN'] : ['FB_3V3', 'MIC_INV', 'MIC_ADC', 'SPI_MOSI', 'TOUCH', 'LCD_CS'];
console.log('RUNNING BATCH:', BATCH);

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

const grp = await eda.pcb_Document.beginCommandGroup('T4 信号过孔压缩(<=2孔/网): ${BATCH.join(',')}');
if (!grp?.groupId) throw Error('no group');
const report = { t2Fix: [], nets: [] };

try {
  // 0. Close last 2 T2 items (idempotent)
  const v0 = await eda.pcb_PrimitiveVia.getAll();
  if (v0.some(v => v.getState_PrimitiveId() === '2cdc0fa50f7a41b2')) {
    await eda.pcb_PrimitiveVia.delete('2cdc0fa50f7a41b2');
    report.t2Fix.push('deleted_dup_vin5_via_2cdc0fa50f7a41b2');
  }
  const hasD1GndVia = v0.some(v => v.getState_Net() === 'GND' && Math.hypot(v.getState_X()/MM - 26.4, v.getState_Y()/MM - 11.45) < 0.25);
  if (!hasD1GndVia && '${BATCH[0]}' === 'FB_3V3') {
    await eda.pcb_PrimitiveVia.create('GND', 26.40 * MM, 11.45 * MM, 12, 20);
    report.t2Fix.push('added_d1_gnd_via_26.40_11.45');
  }

  // Min-heap priority queue for fast via-budgeted 0-1/Dijkstra routing
  const makePQ = () => {
    const h = [];
    const push = (item) => {
      h.push(item);
      let i = h.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (h[p].c <= h[i].c) break;
        [h[p], h[i]] = [h[i], h[p]]; i = p;
      }
    };
    const pop = () => {
      if (!h.length) return null;
      const top = h[0], last = h.pop();
      if (h.length) {
        h[0] = last;
        let i = 0;
        while (true) {
          let l = i * 2 + 1, r = l + 1, m = i;
          if (l < h.length && h[l].c < h[m].c) m = l;
          if (r < h.length && h[r].c < h[m].c) m = r;
          if (m === i) break;
          [h[i], h[m]] = [h[m], h[i]]; i = m;
        }
      }
      return top;
    };
    return { push, pop, size: () => h.length };
  };

  const BATCH = ${JSON.stringify(BATCH)};
  const DIRS8 = [[1,0,1],[ -1,0,1],[0,1,1],[0,-1,1],[1,1,1.414],[-1,1,1.414],[1,-1,1.414],[-1,-1,1.414]];

  // Rebuild geometry index fresh each net, route ONLY if we strictly hit <= 2 vias & full connectivity!
  for (const net of BATCH) {
    const allPads = await eda.pcb_PrimitivePad.getAll();
    const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
    const allVias = await eda.pcb_PrimitiveVia.getAll();

    const oldLines = allLines.filter(l => l.getState_Net() === net);
    const oldVias = allVias.filter(v => v.getState_Net() === net);
    const netPads = allPads.filter(p => p.getState_Net() === net);
    if (oldVias.length <= 2) {
      report.nets.push({ net, skipped: true, oldVias: oldVias.length });
      continue;
    }

    // Obstacle index EXCLUDING current net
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
    const viaObjs = allVias.filter(v => v.getState_Net() !== net).map(v => ({ net: v.getState_Net() || '', x: v.getState_X(), y: v.getState_Y(), r: (v.getState_Diameter() || 20) / 2 }));

    const traceW = net === 'FB_3V3' ? 6 : 5;
    const hw = traceW / 2;
    const CLR = 6.6 + hw; // safely > 6.0 mil 1oz EasyEDA rule
    const STEP = net === 'FB_3V3' || net === 'MIC_INV' || net === 'MIC_ADC' ? 5 : 8; // 5 mil fine local, 8 mil board-scale
    const xs = netPads.map(p => p.getState_X() / MM);
    const ys = netPads.map(p => p.getState_Y() / MM);
    const margin = net === 'EN' || net === 'BOOT' || net === 'I2C_SCL' ? 6.0 : 5.0;
    const xMin = Math.max(0.9, Math.min(...xs) - margin) * MM;
    const xMax = Math.min(53.1, Math.max(...xs) + margin) * MM;
    const yMin = Math.max(0.9, Math.min(...ys) - margin) * MM;
    const yMax = Math.min(59.1, Math.max(...ys) + margin) * MM;

    // Include our own newly planned segments/vias so multi-pad Steiner tree shares copper & vias!
    const mySegsL1 = [];
    const mySegsL2 = [];
    const myVias = [];

    const cellOk = (px, py, lay, allowPadIds) => {
      if (px < xMin || px > xMax || py < yMin || py > yMax) return false;
      const xm = px / MM, ym = py / MM;
      if (xm < 9.1 && ym > 21.4 && ym < 40.6) return false;
      const segs = lay === 1 ? segsL1 : segsL2;
      for (const s of segs) if (distSeg(px, py, s) < CLR + s.hw) return false;
      for (const b of padBoxes) {
        if (b.net === net || allowPadIds.has(b.id)) continue;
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

    // Route sequentially from largest connected cluster (starts with pad 0) using Prim-like order
    const connected = [netPads[0]];
    const remaining = netPads.slice(1);
    const plannedLines = [];
    const plannedVias = [];
    let okAll = true;
    let totalNewVias = 0;

    // Order pads tightly nearest-neighbor
    const treePts = [{ x: netPads[0].getState_X(), y: netPads[0].getState_Y(), lay: netPads[0].getState_Layer() }];
    while (remaining.length) {
      // Pick remaining pad closest to any connected pad
      let bestI = 0, bestD = 1e12;
      for (let i = 0; i < remaining.length; i++) {
        const rp = remaining[i];
        for (const cp of connected) {
          const d = Math.hypot(rp.getState_X() - cp.getState_X(), rp.getState_Y() - cp.getState_Y());
          if (d < bestD) { bestD = d; bestI = i; }
        }
      }
      const targetPad = remaining.splice(bestI, 1)[0];
      const tX = targetPad.getState_X(), tY = targetPad.getState_Y(), tLay = targetPad.getState_Layer();
      const tId = targetPad.getState_PrimitiveId();
      const allowIds = new Set([tId, ...connected.map(c => c.getState_PrimitiveId())]);
      const remBudget = Math.max(0, 2 - totalNewVias);

      const ix0 = Math.round(tX / STEP), iy0 = Math.round(tY / STEP);
      const pq = makePQ();
      const dist = new Map();
      const prev = new Map();
      const key = (ix, iy, lay, vb) => ix + ',' + iy + ',' + lay + ',' + vb;

      // Start from targetPad (L1 or L2 if TH!)
      const startLays = tLay === 12 ? [1, 2] : [tLay];
      for (const sl of startLays) {
        const k = key(ix0, iy0, sl, 0);
        dist.set(k, 0); prev.set(k, null);
        pq.push({ ix: ix0, iy: iy0, lay: sl, vb: 0, c: 0 });
      }

      // Target set = ANY connected pad OR existing planned line point!
      const goalNodes = [];
      for (const tp of treePts) {
        goalNodes.push({ x: tp.x, y: tp.y, lay: tp.lay });
      }
      let goal = null;
      let goalExact = null;
      let iter = 0;
      const VIA_COST = 40; // heavily prefer 0 vias, allow up to remBudget vias!
      const L2_PENALTY = 1.15; // lightly prefer Layer 1 to preserve L2 GND plane!
      while (pq.size() && !goal && iter++ < 90000) {
        const cur = pq.pop();
        const ck = key(cur.ix, cur.iy, cur.lay, cur.vb);
        if (cur.c > (dist.get(ck) ?? 1e12)) continue;
        const px = cur.ix * STEP, py = cur.iy * STEP;
        // Check hit goal
        for (const g of goalNodes) {
          if (g.lay !== 12 && g.lay !== cur.lay) continue;
          if (Math.hypot(px - g.x, py - g.y) <= STEP * 1.15) {
            goal = cur; goalExact = g; break;
          }
        }
        if (goal) break;
        const layerMul = cur.lay === 2 ? L2_PENALTY : 1.0;
        for (const [dx, dy, stepC] of DIRS8) {
          const nx = cur.ix + dx, ny = cur.iy + dy;
          const nc = cur.c + stepC * layerMul;
          const nk = key(nx, ny, cur.lay, cur.vb);
          if (nc >= (dist.get(nk) ?? 1e12)) continue;
          if (!cellOk(nx * STEP, ny * STEP, cur.lay, allowIds)) continue;
          dist.set(nk, nc); prev.set(nk, cur);
          pq.push({ ix: nx, iy: ny, lay: cur.lay, vb: cur.vb, c: nc });
        }
        if (cur.vb < remBudget) {
          const ol = cur.lay === 1 ? 2 : 1;
          const nk = key(cur.ix, cur.iy, ol, cur.vb + 1);
          const nc = cur.c + VIA_COST;
          if (nc < (dist.get(nk) ?? 1e12) && viaOk(px, py)) {
            dist.set(nk, nc); prev.set(nk, cur);
            pq.push({ ix: cur.ix, iy: cur.iy, lay: ol, vb: cur.vb + 1, c: nc });
          }
        }
      }
      if (!goal) { okAll = false; report.nets.push({ net, ok: false, failedPad: targetPad.getState_PadNumber(), oldVias: oldVias.length, explored: iter }); break; }

      const raw = [];
      let c = goal;
      while (c) { raw.push({ x: c.ix * STEP, y: c.iy * STEP, lay: c.lay }); c = prev.get(key(c.ix, c.iy, c.lay, c.vb)); }
      raw.reverse();
      raw[0] = { x: tX, y: tY, lay: raw[0].lay };
      raw[raw.length - 1] = { x: goalExact.x, y: goalExact.y, lay: raw[raw.length - 1].lay };
      const path = compressPath(raw);
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        if (a.lay !== b.lay) {
          plannedVias.push({ x: b.x, y: b.y });
          myVias.push({ x: b.x, y: b.y });
          totalNewVias++;
        } else {
          plannedLines.push({ lay: a.lay, x1: a.x, y1: a.y, x2: b.x, y2: b.y, w: traceW });
          // Sample points along planned line so next pad can T-branch cleanly!
          const segLen = Math.hypot(b.x - a.x, b.y - a.y);
          const steps = Math.max(1, Math.floor(segLen / (STEP * 2)));
          for (let k = 0; k <= steps; k++) {
            treePts.push({ x: a.x + (k / steps) * (b.x - a.x), y: a.y + (k / steps) * (b.y - a.y), lay: a.lay });
          }
        }
      }
      connected.push(targetPad);
      treePts.push({ x: tX, y: tY, lay: tLay });
    }

    if (okAll && plannedVias.length <= 2) {
      // Commit swap: delete old lines & vias for this net, write new <= 2 via route!
      for (const l of oldLines) await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      for (const v of oldVias) await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
      for (const pl of plannedLines) {
        if (Math.hypot(pl.x2 - pl.x1, pl.y2 - pl.y1) < 0.05) continue;
        await eda.pcb_PrimitiveLine.create(net, pl.lay, pl.x1, pl.y1, pl.x2, pl.y2, pl.w, false);
      }
      for (const pv of plannedVias) {
        await eda.pcb_PrimitiveVia.create(net, pv.x, pv.y, 12, 20);
      }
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
const remainingOver2 = Object.entries(over2).filter(([, c]) => c > 2);
return {
  report, saved,
  ratlines: rats?.total ?? null,
  drcCount: drcList.length,
  drc: drcList.slice(0, 15).map(v => ({ type: v.errorType, rule: v.ruleName, x: +((v.position?.x||0)/MM).toFixed(2), y: +((v.position?.y||0)/MM).toFixed(2) })),
  remainingOver2,
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 180_000 });
if (!r.ok) { console.error('T4 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
const suffix = process.argv[2] === 'b2' ? 'b2' : 'b1';
fs.writeFileSync(path.join(OUT_DIR, `t4-${suffix}.json`), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

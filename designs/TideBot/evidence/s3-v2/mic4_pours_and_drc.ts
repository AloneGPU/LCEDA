import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

// Rounded inset polygon helper (mm -> mil)
const MM = 1 / 0.0254;
function roundedRectCoordsMil(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number, rMm: number, segs = 8): number[] {
  const x0 = x0Mm * MM, y0 = y0Mm * MM, x1 = x1Mm * MM, y1 = y1Mm * MM, r = rMm * MM;
  const pts: number[] = [];
  const corners: Array<[number, number, number]> = [
    [x1 - r, y0 + r, -Math.PI / 2],
    [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, Math.PI / 2],
    [x0 + r, y0 + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= segs; i++) {
      const a = a0 + (i / segs) * (Math.PI / 2);
      pts.push(Math.round(cx + r * Math.cos(a)), Math.round(cy + r * Math.sin(a)));
    }
  }
  pts.push(pts[0], pts[1]);
  return pts;
}
function circleCoordsMil(cxMm: number, cyMm: number, rMm: number, segs = 16): number[] {
  const pts: number[] = [];
  const cx = cxMm * MM, cy = cyMm * MM, r = rMm * MM;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(Math.round(cx + r * Math.cos(a)), Math.round(cy + r * Math.sin(a)));
  }
  return pts;
}

const pourPts = roundedRectCoordsMil(0.35, 0.35, 49.65, 55.65, 2.65, 8);
const holeDefs = [
  { name: 'HOLE_M3_BL', x: 4.0, y: 4.0, r: 2.9 },
  { name: 'HOLE_M3_BR', x: 46.0, y: 4.0, r: 2.9 },
  { name: 'HOLE_M3_TL', x: 4.0, y: 52.0, r: 2.9 },
  { name: 'HOLE_M3_TR', x: 46.0, y: 52.0, r: 2.9 },
  { name: 'HOLE_MH1', x: 11.49, y: 47.51, r: 3.0 },
  { name: 'HOLE_MH2', x: 38.49, y: 47.51, r: 3.0 },
  { name: 'HOLE_MH3', x: 11.49, y: 9.79, r: 3.0 },
  { name: 'HOLE_MH4', x: 38.49, y: 9.79, r: 3.0 },
].map((h) => ({ ...h, pts: circleCoordsMil(h.x, h.y, h.r, 16) }));

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const MM = 1 / 0.0254;
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 添加禁铜区、双面GND铺铜与缝合过孔');
if (!grp?.groupId) throw Error('no group');
let stats = { regions: 0, pours: 0, gndViasPad: 0, gndViasGrid: 0, silkText: 0, silkErr: null };
try {
  // 1. Clean old managed regions/pours
  for (const r of (await eda.pcb_PrimitiveRegion.getAll().catch(() => []))) {
    const nm = String(r.getState_RegionName?.() || '');
    if (/^(ANT_KEEPOUT|HOLE_M3|HOLE_MH)/i.test(nm)) {
      await eda.pcb_PrimitiveRegion.delete(r.getState_PrimitiveId());
    }
  }
  for (const p of (await eda.pcb_PrimitivePour.getAll().catch(() => []))) {
    const lb = String(p.getState_Label?.() || '');
    if (/^AI_POUR/i.test(lb)) {
      await eda.pcb_PrimitivePour.delete(p.getState_PrimitiveId());
    }
  }

  // 2. Dual-layer left antenna keepout: x=[0..7.4], y=[19.8..38.2] mm, rules [6,7] (NO_FILLS / NO_POURS)
  const antPts = [0, Math.round(19.8*MM), 'L', Math.round(7.4*MM), Math.round(19.8*MM), Math.round(7.4*MM), Math.round(38.2*MM), 0, Math.round(38.2*MM), 0, Math.round(19.8*MM)];
  const antPoly = eda.pcb_MathPolygon.createComplexPolygon([antPts]);
  for (const lid of [1, 2]) {
    if (await eda.pcb_PrimitiveRegion.create(lid, antPoly, [6, 7], 'ANT_KEEPOUT_L' + lid, 10, false)) stats.regions++;
  }

  // 3. 8x mounting hole dual-layer anti-short keepout circles
  const holes = ${JSON.stringify(holeDefs)};
  for (const h of holes) {
    const hPoly = eda.pcb_MathPolygon.createComplexPolygon([[h.pts[0], h.pts[1], 'L', ...h.pts.slice(2)]]);
    for (const lid of [1, 2]) {
      if (await eda.pcb_PrimitiveRegion.create(lid, hPoly, [6, 7], h.name + '_L' + lid, 10, false)) stats.regions++;
    }
  }

  // 4. Smart GND stitching vias (12 mil drill / 20 mil outer) before rebuilding pours!
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
  const allVias = await eda.pcb_PrimitiveVia.getAll();

  const padInfo = allPads.map(p => {
    const g = p.getState_Pad();
    const w = Array.isArray(g) && Number.isFinite(g[1]) ? g[1] : 40;
    const h = Array.isArray(g) && Number.isFinite(g[2]) ? g[2] : w;
    return {
      x: p.getState_X(), y: p.getState_Y(),
      r: Math.hypot(w, h) / 2,
      net: p.getState_Net() || '',
      layer: p.getState_Layer(),
    };
  });
  const viaPts = allVias.map(v => ({ x: v.getState_X(), y: v.getState_Y(), net: v.getState_Net() || '' }));
  const segPts = allLines.map(l => ({
    x1: l.getState_StartX(), y1: l.getState_StartY(),
    x2: l.getState_EndX(), y2: l.getState_EndY(),
    w: Number(l.getState_LineWidth?.() || 6),
    net: l.getState_Net() || '',
  }));
  const distSeg = (px, py, s) => {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx*dx + dy*dy || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - s.x1)*dx + (py - s.y1)*dy) / l2));
    return Math.hypot(px - (s.x1 + t*dx), py - (s.y1 + t*dy));
  };
  const isSafeGndVia = (vx, vy) => {
    const xMm = vx * 0.0254, yMm = vy * 0.0254;
    if (xMm < 1.3 || xMm > 48.7 || yMm < 1.3 || yMm > 54.7) return false;
    // Antenna keepout + margin
    if (xMm < 7.8 && yMm > 19.3 && yMm < 38.7) return false;
    // All 8 mounting holes + margin
    for (const h of holes) if (Math.hypot(xMm - h.x, yMm - h.y) < h.r + 0.5) return false;
    // Existing pads (keep 10 mil outer + 8 mil clearance = 18 mil from pad edge!)
    for (const p of padInfo) {
      if (Math.hypot(vx - p.x, vy - p.y) < p.r + 18) return false;
    }
    // Existing vias (min center distance 32 mil)
    for (const v of viaPts) {
      if (Math.hypot(vx - v.x, vy - v.y) < 32) return false;
    }
    // Existing tracks (10 mil via radius + half width + 8 mil clearance)
    for (const s of segPts) {
      if (distSeg(vx, vy, s) < 18 + s.w / 2) return false;
    }
    return true;
  };

  // 4a. Targeted GND via near each GND SMD pad (especially U1 thermal pad, C2..C4, U2..U5, D1, SW1/SW2)
  const gndPads = padInfo.filter(p => p.net === 'GND' && p.layer === 1);
  for (const gp of gndPads) {
    // Check 8 radial directions at 0.8mm..1.4mm
    let placed = false;
    for (const distMm of [0.95, 1.35, 1.8]) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        const vx = gp.x + Math.cos(a) * distMm * MM;
        const vy = gp.y + Math.sin(a) * distMm * MM;
        if (isSafeGndVia(vx, vy)) {
          const mv = await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20);
          if (mv) {
            viaPts.push({ x: vx, y: vy, net: 'GND' });
            stats.gndViasPad++;
            placed = true;
            break;
          }
        }
      }
      if (placed) break;
    }
  }

  // 4b. Open-area 5.0mm GND stitching grid (cap 40)
  for (let sx = 2.5; sx <= 47.5 && stats.gndViasGrid < 40; sx += 5.0) {
    for (let sy = 2.5; sy <= 53.5 && stats.gndViasGrid < 40; sy += 5.0) {
      const vx = sx * MM, vy = sy * MM;
      if (!isSafeGndVia(vx, vy)) continue;
      const mv = await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20);
      if (mv) { viaPts.push({ x: vx, y: vy, net: 'GND' }); stats.gndViasGrid++; }
    }
  }

  // 5. Top & Bottom solid GND copper pours matching R=3.0mm rounded outline (inset 0.35mm)
  const pPts = ${JSON.stringify(pourPts)};
  const pourPoly = eda.pcb_MathPolygon.createPolygon([pPts[0], pPts[1], 'L', ...pPts.slice(2)]);
  for (const lid of [1, 2]) {
    let pr = await eda.pcb_PrimitivePour.create('GND', lid, pourPoly, 'solid', false, 'AI_POUR_GND_L' + lid, 5, 10, false);
    if (!pr) pr = await eda.pcb_PrimitivePour.create('GND', lid, pourPoly, 'solid', false, 'AI_POUR_GND_L' + lid);
    if (pr) stats.pours++;
  }

  // 6. Rebuild all copper pour regions
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});

  // 7. Silkscreen hygiene (mirror=false on all designators + optional J2/J5 pin labels)
  try {
    const lbls = ['GND', 'VCC', 'SCL', 'SDA', 'RES', 'DC', 'CS', 'BLK'];
    for (let i = 0; i < 8; i++) {
      const t = await eda.pcb_PrimitiveString.create(3, Math.round((16.1 + i * 2.54) * MM), Math.round(45.5 * MM), lbls[i], undefined, 24, 4, 0, 0, false, false, false, false);
      if (t) stats.silkText++;
    }
    const jm = await eda.pcb_PrimitiveString.create(3, Math.round(6.6 * MM), Math.round(12.2 * MM), 'MIC+', undefined, 24, 4, 0, 0, false, false, false, false);
    if (jm) stats.silkText++;
  } catch (e) {
    stats.silkErr = String(e?.message || e);
  }

  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 3000));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 800));
}
const rats = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const j2 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
const j2Pid = j2?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz').map(v => ({
  xMm: Number(((v.position?.x || 0) * 0.0254).toFixed(2)),
  yMm: Number(((v.position?.y || 0) * 0.0254).toFixed(2)),
  layers: v.layerIds,
  o1t: v.obj1Type, o2t: v.obj2Type,
  distMm: Number(((v.minDistance || 0) * 0.0254).toFixed(3)),
  clrMm: Number(((v.clearance || 0) * 0.0254).toFixed(3)),
}));
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  stats, saved,
  totalLines, totalVias,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).slice(0, 30),
  drcCount: list.length,
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  otherNonJ2,
  safeCount: safe.length,
  safe: safe.slice(0, 40),
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 240_000 });
if (!r.ok) {
  console.error('MIC4 FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

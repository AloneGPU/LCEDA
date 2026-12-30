import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const MM = 1 / 0.0254;

const plan = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'bat3p-plan.json'), 'utf8'));

function roundedRectCoordsMil(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number, rMm: number, segs = 8): number[] {
  const x0 = x0Mm * MM, y0 = y0Mm * MM, x1 = x1Mm * MM, y1 = y1Mm * MM, r = rMm * MM;
  const pts: number[] = [];
  const corners: Array<[number, number, number]> = [
    [x1 - r, y0 + r, -Math.PI / 2], [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, Math.PI / 2], [x0 + r, y0 + r, Math.PI],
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
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(Math.round((cxMm + rMm * Math.cos(a)) * MM), Math.round((cyMm + rMm * Math.sin(a)) * MM));
  }
  return pts;
}

const pourPts = roundedRectCoordsMil(0.35, 0.35, 53.65, 59.65, 2.65, 8);
const cornerHoles = [
  { name: 'HOLE_M3_BL', x: 4.0, y: 4.0, r: 2.9 },
  { name: 'HOLE_M3_BR', x: 50.0, y: 4.0, r: 2.9 },
  { name: 'HOLE_M3_TL', x: 4.0, y: 56.0, r: 2.9 },
  { name: 'HOLE_M3_TR', x: 50.0, y: 56.0, r: 2.9 },
].map((h) => ({ ...h, pts: circleCoordsMil(h.x, h.y, h.r, 16) }));

// 1. Rollback any stale open command group + clear old copper + write saved bat3p-plan.json tracks & vias
const r1 = await invokeScript(`
await eda.pcb_Document.rollbackCommandGroup('apigroup-d5189daa2e8f9f1c-1798556531595-49').catch(() => {});
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const grp = await eda.pcb_Document.beginCommandGroup('TideBot 应用已验证无钻孔LCD信号布线');
if (!grp?.groupId) throw Error('no group');
let segs = 0, vs = 0;
try {
  for (const l of (await eda.pcb_PrimitiveLine.getAll())) if ([1,2].includes(l.getState_Layer())) await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
  for (const v of (await eda.pcb_PrimitiveVia.getAll())) await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
  for (const p of (await eda.pcb_PrimitivePour.getAll().catch(() => []))) await eda.pcb_PrimitivePour.delete(p.getState_PrimitiveId());
  for (const r of (await eda.pcb_PrimitiveRegion.getAll().catch(() => []))) await eda.pcb_PrimitiveRegion.delete(r.getState_PrimitiveId());

  const tracks = ${JSON.stringify(plan.tracks)};
  const vias = ${JSON.stringify(plan.vias)};
  const x0 = ${JSON.stringify(plan.x0Mil)};
  const y0 = ${JSON.stringify(plan.y0Mil)};
  const x = p => x0 + p.x / 0.0254;
  const y = p => y0 + p.y / 0.0254;
  for (const t of tracks) {
    if (!['TOP','BOTTOM'].includes(t.layer)) continue;
    for (let i = 1; i < t.points.length; i++) {
      const a = t.points[i - 1], b = t.points[i];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.005) continue;
      await eda.pcb_PrimitiveLine.create(t.net, t.layer === 'TOP' ? 1 : 2, x(a), y(a), x(b), y(b), Math.max(5, Math.round(t.widthMm / 0.0254)), false);
      segs++;
    }
  }
  for (const v of vias) {
    await eda.pcb_PrimitiveVia.create(v.net, x(v), y(v), Math.max(12, Math.round(v.drillMm / 0.0254)), Math.max(20, Math.round(v.outerMm / 0.0254)));
    vs++;
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }
return { segs, vs, saved: await eda.pcb_Document.save() };
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 240_000 });
if (!r1.ok) { console.error('STEP1 FAILED:', r1); process.exit(1); }
console.log('TRACKS WRITTEN:', r1.value);

// 2. Add 10 keepouts (2 ant + 8 corner M3) + stitching vias + 2 solid GND pours + silkscreen cleanup + DRC!
const r2 = await invokeScript(`
const MM = ${MM};
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 添加禁铜区+双面GND铺铜+缝合过孔+丝印');
if (!grp?.groupId) throw Error('no group');
let stats = { regions: 0, pours: 0, gndViasPad: 0, gndViasGrid: 0 };
try {
  const antPts = [0, Math.round(21.8*MM), 'L', Math.round(8.8*MM), Math.round(21.8*MM), Math.round(8.8*MM), Math.round(40.2*MM), 0, Math.round(40.2*MM), 0, Math.round(21.8*MM)];
  const antPoly = eda.pcb_MathPolygon.createComplexPolygon([antPts]);
  for (const lid of [1, 2]) if (await eda.pcb_PrimitiveRegion.create(lid, antPoly, [6, 7], 'ANT_KEEPOUT_L' + lid, 10, false)) stats.regions++;
  const holes = ${JSON.stringify(cornerHoles)};
  for (const h of holes) {
    const hPoly = eda.pcb_MathPolygon.createComplexPolygon([[h.pts[0], h.pts[1], 'L', ...h.pts.slice(2)]]);
    for (const lid of [1, 2]) if (await eda.pcb_PrimitiveRegion.create(lid, hPoly, [6, 7], h.name + '_L' + lid, 10, false)) stats.regions++;
  }
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const allLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1,2].includes(l.getState_Layer()));
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const padInfo = allPads.map(p => {
    const g = p.getState_Pad();
    const w = Array.isArray(g)&&g[1]?g[1]:30, h = Array.isArray(g)&&g[2]?g[2]:w;
    return { x: p.getState_X(), y: p.getState_Y(), r: Math.hypot(w,h)/2, net: p.getState_Net()||'', layer: p.getState_Layer() };
  });
  const viaPts = allVias.map(v => ({ x: v.getState_X(), y: v.getState_Y() }));
  const segPts = allLines.map(l => ({ x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), w: Number(l.getState_LineWidth?.()||6) }));
  const distSeg = (px, py, s) => {
    const dx=s.x2-s.x1, dy=s.y2-s.y1, l2=dx*dx+dy*dy||1e-9;
    const t=Math.max(0,Math.min(1,((px-s.x1)*dx+(py-s.y1)*dy)/l2));
    return Math.hypot(px-(s.x1+t*dx), py-(s.y1+t*dy));
  };
  const isSafe = (vx, vy) => {
    const xm = vx*0.0254, ym = vy*0.0254;
    if (xm<1.3||xm>52.7||ym<1.3||ym>58.7) return false;
    if (xm<9.2&&ym>21.3&&ym<40.7) return false;
    for (const h of holes) if (Math.hypot(xm-h.x, ym-h.y) < h.r + 0.5) return false;
    if (Math.hypot(xm-24.1, ym-4.85) < 1.5 || Math.hypot(xm-29.9, ym-4.85) < 1.5) return false;
    for (const p of padInfo) if (Math.hypot(vx-p.x, vy-p.y) < p.r + 18) return false;
    for (const v of viaPts) if (Math.hypot(vx-v.x, vy-v.y) < 32) return false;
    for (const s of segPts) if (distSeg(vx, vy, s) < 18 + s.w/2) return false;
    return true;
  };
  for (const gp of padInfo.filter(p => p.net==='GND' && p.layer===1)) {
    let ok = false;
    for (const dm of [0.95, 1.35, 1.85]) {
      for (let k=0; k<12; k++) {
        const a=(k/12)*Math.PI*2, vx=gp.x+Math.cos(a)*dm*MM, vy=gp.y+Math.sin(a)*dm*MM;
        if (isSafe(vx, vy)) {
          if (await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20)) { viaPts.push({x:vx,y:vy}); stats.gndViasPad++; ok=true; break; }
        }
      }
      if (ok) break;
    }
  }
  for (let sx=2.5; sx<=51.5 && stats.gndViasGrid<48; sx+=5.0) {
    for (let sy=2.5; sy<=57.5 && stats.gndViasGrid<48; sy+=5.0) {
      const vx=sx*MM, vy=sy*MM;
      if (!isSafe(vx, vy)) continue;
      if (await eda.pcb_PrimitiveVia.create('GND', vx, vy, 12, 20)) { viaPts.push({x:vx,y:vy}); stats.gndViasGrid++; }
    }
  }
  const pPts = ${JSON.stringify(pourPts)};
  const pourPoly = eda.pcb_MathPolygon.createPolygon([pPts[0], pPts[1], 'L', ...pPts.slice(2)]);
  for (const lid of [1, 2]) {
    const pr = await eda.pcb_PrimitivePour.create('GND', lid, pourPoly, 'solid', false, 'AI_POUR_GND_L'+lid, 5, 10, false);
    if (pr) stats.pours++;
  }
  for (const a of (await eda.pcb_PrimitiveAttribute?.getAll?.() ?? [])) {
    if (a.getState_Key?.() !== 'Designator') continue;
    const val = String(a.getState_Value?.() || '');
    const ax = a.getState_X?.()*0.0254, ay = a.getState_Y?.()*0.0254;
    if (val === 'U1') await eda.pcb_PrimitiveAttribute.modify(a.getState_PrimitiveId(), { x: Math.round(18*MM), y: Math.round(31*MM), mirror: false, rotation: 0 }).catch(()=>{});
    else if (ax < 1.8 || ax > 52.2 || ay < 1.8 || ay > 58.2) await eda.pcb_PrimitiveAttribute.modify(a.getState_PrimitiveId(), { x: Math.round(Math.max(2.2,Math.min(51.8,ax))*MM), y: Math.round(Math.max(2.2,Math.min(57.8,ay))*MM), mirror: false }).catch(()=>{});
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(()=>{});
await new Promise(r => setTimeout(r, 1200));
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i=0; i<20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running===true || s.status==='running' || s.isCalculating===true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
const saved = await eda.pcb_Document.save();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k]||0)+1; }
const j2Pid = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator()==='J2')?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName==='otherClearance' && v.obj1!==j2Pid && v.obj2!==j2Pid);
const safe = list.filter(v => v.ruleName==='copperThickness1oz');
const mhCount = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^MH[1-4]$/i.test(String(p.getState_PadNumber()||''))).length;
const m3Count = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^M3_/i.test(String(p.getState_PadNumber()||''))).length;
return {
  stats, saved, mhCount, m3Count,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items||[]).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe: safe.slice(0,20).map(v => ({ xMm: +((v.position?.x||0)*0.0254).toFixed(2), yMm: +((v.position?.y||0)*0.0254).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type, d: +((v.minDistance||0)*0.0254).toFixed(3), c: +((v.clearance||0)*0.0254).toFixed(3) })),
};
`, { sessionId: SESSION_ID, mutating: true, timeoutMs: 240_000 });
if (!r2.ok) { console.error('STEP2 FAILED:', r2); process.exit(2); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r2.value, null, 2), 'utf8');
console.log('BAT3Q RESULT:', JSON.stringify(r2.value, null, 2));

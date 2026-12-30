import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const MM = 1 / 0.0254;
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 清理虚拟槽线/重复过孔/J1间距并清零全部GND飞线');
if (!grp?.groupId) throw Error('no group');
let log = { delVirtual: 0, delDupVia: 0, fixedTracks: 0, gndSpokes: 0, gndVias: 0 };
try {
  // 1. Delete ALL phantom tracks/vias from virtual blocker nets (__J1_SLOT__, __ANT_KEEPOUT__)
  for (const l of (await eda.pcb_PrimitiveLine.getAll())) {
    if (/^__/.test(String(l.getState_Net() || ''))) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      log.delVirtual++;
    }
  }
  for (const v of (await eda.pcb_PrimitiveVia.getAll())) {
    if (/^__/.test(String(v.getState_Net() || ''))) {
      await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
      log.delVirtual++;
    }
  }

  // 2. Fix duplicate VBUS via (bc4531edee491b96 at 28.4,9.3 & 2b05909d39d6910b at 28.6,9.0)
  const vias = await eda.pcb_PrimitiveVia.getAll();
  const dupVia = vias.find(v => v.getState_PrimitiveId() === '2b05909d39d6910b');
  const keepVia = vias.find(v => v.getState_PrimitiveId() === 'bc4531edee491b96');
  if (dupVia && keepVia) {
    const dx = dupVia.getState_X(), dy = dupVia.getState_Y();
    const kx = keepVia.getState_X(), ky = keepVia.getState_Y();
    await eda.pcb_PrimitiveVia.delete(dupVia.getState_PrimitiveId());
    log.delDupVia++;
    // Bridge both layers from deleted via spot to kept via center
    await eda.pcb_PrimitiveLine.create('VBUS', 1, dx, dy, kx, ky, 10, false);
    await eda.pcb_PrimitiveLine.create('VBUS', 2, dx, dy, kx, ky, 10, false);
  }

  // 3. Fix the 4 remaining J1 Safe Spacing track touches cleanly
  const lines = await eda.pcb_PrimitiveLine.getAll();
  const modLine = async (id, patch) => {
    const l = lines.find(x => x.getState_PrimitiveId() === id);
    if (!l) return;
    await eda.pcb_PrimitiveLine.modify(id, patch);
    log.fixedTracks++;
  };
  // Neck down local VBUS 0.5mm segment to 0.28mm (11 mil)
  await modLine('fc1a2d19cd4c4236', { lineWidth: 11 });
  // Slight 0.08mm shift on D- and D+ tracks away from adjacent J1 pad
  await modLine('9d49d4aa50b6db60', { endX: Math.round(26.58 * MM), endY: Math.round(7.24 * MM) });
  await modLine('9ed3f816ea1da492', { startX: Math.round(27.08 * MM), startY: Math.round(7.24 * MM) });
  await modLine('83317caa206e99b6', { endX: Math.round(27.52 * MM), endY: Math.round(5.16 * MM) });

  // Also nudge any other D-/D+ lines sharing those endpoints (check exact connectivity!)
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

// 4. Compute ratlines & connect every disconnected GND pad via outward-only spoke + pour/safe-via!
const runRatline = async () => {
  await eda.pcb_Document.startCalculatingRatline();
  await new Promise(r => setTimeout(r, 2500));
  for (let i = 0; i < 20; i++) {
    const s = await eda.pcb_Document.getCalculatingRatlineStatus();
    if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
    await new Promise(r => setTimeout(r, 800));
  }
  return await eda.pcb_Document.getRatlines();
};

let rats = await runRatline();
const comps = await eda.pcb_PrimitiveComponent.getAll();
const u3 = comps.find(c => c.getState_Designator() === 'U3');
const u3cx = u3?.getState_X() ?? 0, u3cy = u3?.getState_Y() ?? 0;

if ((rats?.total || 0) > 0) {
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const nonGndLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 1 && l.getState_Net() !== 'GND');
  const botLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 2 && l.getState_Net() !== 'GND');
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const padById = {};
  for (const p of allPads) padById[p.getState_PrimitiveId()] = p;
  const distSeg = (px, py, s) => {
    const x1=s.getState_StartX(), y1=s.getState_StartY(), x2=s.getState_EndX(), y2=s.getState_EndY();
    const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
    const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
    return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
  };
  const viaClear = (vx, vy) => {
    const xMm = vx * 0.0254, yMm = vy * 0.0254;
    if (xMm < 1.3 || xMm > 52.7 || yMm < 1.3 || yMm > 58.7) return false;
    if (xMm < 9.2 && yMm > 21.3 && yMm < 40.7) return false;
    if (Math.hypot(xMm - 24.1, yMm - 4.85) < 1.5 || Math.hypot(xMm - 29.9, yMm - 4.85) < 1.5) return false;
    for (const p of allPads) {
      if (p.getState_Net() === 'GND' && Math.hypot(vx - p.getState_X(), vy - p.getState_Y()) < 26) return false;
      if (p.getState_Net() !== 'GND' && Math.hypot(vx - p.getState_X(), vy - p.getState_Y()) < 30) return false;
    }
    for (const v of allVias) if (Math.hypot(vx - v.getState_X(), vy - v.getState_Y()) < 30) return false;
    for (const s of [...nonGndLines, ...botLines]) if (distSeg(vx, vy, s) < 18 + (s.getState_LineWidth?.() || 6) / 2) return false;
    return true;
  };
  const segClear = (x1, y1, x2, y2, ignoreId) => {
    for (const s of nonGndLines) {
      for (const u of [0.25, 0.5, 0.75, 1.0]) {
        const px = x1 + u*(x2-x1), py = y1 + u*(y2-y1);
        if (distSeg(px, py, s) < 9.5 + (s.getState_LineWidth?.() || 6) / 2) return false;
      }
    }
    for (const p of allPads) {
      if (p.getState_PrimitiveId() === ignoreId || p.getState_Net() === 'GND') continue;
      if (p.getState_Layer() !== 1 && p.getState_Layer() !== 12) continue;
      const dx = x2 - x1, dy = y2 - y1, l2 = dx*dx + dy*dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((p.getState_X()-x1)*dx + (p.getState_Y()-y1)*dy)/l2));
      const g = p.getState_Pad();
      const pr = Math.max(Array.isArray(g) && g[1] ? g[1] : 20, Array.isArray(g) && g[2] ? g[2] : 20) / 2;
      if (Math.hypot(p.getState_X() - (x1+t*dx), p.getState_Y() - (y1+t*dy)) < pr + 9.5) return false;
    }
    return true;
  };

  // Collect all unique GND pad IDs appearing in ratlines
  const gndRatIds = new Set();
  for (const r of (rats?.items || [])) {
    if (r.net !== 'GND') continue;
    if (padById[r.startId]) gndRatIds.add(r.startId);
    if (padById[r.endId]) gndRatIds.add(r.endId);
  }

  const grp2 = await eda.pcb_Document.beginCommandGroup('GND孤岛焊盘严格向外接铺铜/过孔');
  try {
    for (const pid of gndRatIds) {
      const p = padById[pid];
      if (!p || p.getState_Layer() !== 1) continue;
      const sx = p.getState_X(), sy = p.getState_Y();
      // For U3 LGA-12 pads, strictly move OUTWARD away from (u3cx, u3cy)
      const isU3 = Math.hypot(sx - u3cx, sy - u3cy) < 70;
      const dirs = isU3
        ? (Math.abs(sy - u3cy) >= Math.abs(sx - u3cx) ? [[0, sy >= u3cy ? 1 : -1]] : [[sx >= u3cx ? 1 : -1, 0]])
        : [[1,0],[-1,0],[0,1],[0,-1],[0.707,0.707],[-0.707,0.707],[0.707,-0.707],[-0.707,-0.707]];
      let done = false;
      for (const lenMil of [22, 34, 48, 64]) {
        for (const [ux, uy] of dirs) {
          const ex = sx + ux * lenMil, ey = sy + uy * lenMil;
          if (!segClear(sx, sy, ex, ey, pid)) continue;
          if (await eda.pcb_PrimitiveLine.create('GND', 1, sx, sy, ex, ey, 5.5, false)) {
            log.gndSpokes++;
            if (viaClear(ex, ey)) {
              const mv = await eda.pcb_PrimitiveVia.create('GND', ex, ey, 12, 20);
              if (mv) { allVias.push(mv); log.gndVias++; }
            }
            done = true;
            break;
          }
        }
        if (done) break;
      }
    }
    await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
    await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
    await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
    await eda.pcb_Document.commitCommandGroup(grp2.groupId);
  } catch (e) {
    await eda.pcb_Document.rollbackCommandGroup(grp2.groupId);
    throw e;
  }
  rats = await runRatline();
}

const saved = await eda.pcb_Document.save();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const j2 = comps.find(c => c.getState_Designator() === 'J2');
const j2Pid = j2?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz').map(v => ({
  xMm: +((v.position?.x || 0) * 0.0254).toFixed(2),
  yMm: +((v.position?.y || 0) * 0.0254).toFixed(2),
  o1t: v.obj1Type, o2t: v.obj2Type,
  d: +((v.minDistance || 0) * 0.0254).toFixed(3),
  c: +((v.clearance || 0) * 0.0254).toFixed(3),
}));
const totalLines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer())).length;
const totalVias = (await eda.pcb_PrimitiveVia.getAll()).length;

return {
  log, saved, totalLines, totalVias,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  drcCount: list.length, byRule,
  otherNonJ2Count: otherNonJ2.length,
  otherNonJ2: otherNonJ2.map(v => ({ o1t: v.obj1Type, o2t: v.obj2Type, x: +(v.position?.x*0.0254).toFixed(2), y: +(v.position?.y*0.0254).toFixed(2) })),
  safeCount: safe.length,
  safe,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 240_000 });
if (!r.ok) {
  console.error('BAT3D FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

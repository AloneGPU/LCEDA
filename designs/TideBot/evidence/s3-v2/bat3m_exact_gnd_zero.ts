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
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 精确收敛剩余8条GND飞线至0');
let log = { createdSegs: 0, createdVias: 0, fixes: [] };
try {
  const mkLine = async (net, lay, x1, y1, x2, y2, w = 5) => {
    const r = await eda.pcb_PrimitiveLine.create(net, lay, Math.round(x1*MM), Math.round(y1*MM), Math.round(x2*MM), Math.round(y2*MM), w, false);
    if (r) log.createdSegs++;
    return !!r;
  };
  const mkVia = async (net, x, y, d = 12, o = 20) => {
    const r = await eda.pcb_PrimitiveVia.create(net, Math.round(x*MM), Math.round(y*MM), d, o);
    if (r) log.createdVias++;
    return !!r;
  };

  // First check no non-GND L1/L2 track runs right through U3 center (35.79, 35.41)
  const lines = await eda.pcb_PrimitiveLine.getAll();
  const distSeg = (px, py, s) => {
    const x1=s.getState_StartX()/MM, y1=s.getState_StartY()/MM, x2=s.getState_EndX()/MM, y2=s.getState_EndY()/MM;
    const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
    const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
    return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
  };
  const l1NearU3 = lines.filter(l => l.getState_Layer()===1 && l.getState_Net()!=='GND' && distSeg(35.79,35.41,l)<0.65).length;
  const l2NearU3 = lines.filter(l => l.getState_Layer()===2 && l.getState_Net()!=='GND' && distSeg(35.79,35.41,l)<0.65).length;
  log.fixes.push({ u3CenterCheck: { l1NearU3, l2NearU3 } });

  // 1. U3 LGA-12: route all 4 GND pins (1,4,8,9) to center (35.79, 35.41) + safe 12/20 mil GND via (if clear!)
  //    (SC7A20HTR has NO center exposed pad; pad edge to center is ~0.78mm vs 0.254mm via radius -> plenty of clearance!)
  if (l1NearU3 === 0) {
    await mkLine('GND', 1, 34.81, 36.16, 35.79, 35.41, 5);
    await mkLine('GND', 1, 34.81, 34.66, 35.79, 35.41, 5);
    await mkLine('GND', 1, 36.76, 35.16, 35.79, 35.41, 5);
    await mkLine('GND', 1, 36.76, 35.66, 35.79, 35.41, 5);
    if (l2NearU3 === 0) await mkVia('GND', 35.79, 35.41, 12, 20);
  }

  // 2. C22-2 (42.89, 24.99) -> bridge straight to existing GND via at (44.69, 24.99) on Layer 1? No 3V3 at x=44.00!
  //    Instead drop a safe GND via slightly south-west of C22-2 at (43.45, 24.99) or check L1/L2 around C22
  const l1NearC22 = lines.filter(l => l.getState_Layer()===1 && l.getState_Net()!=='GND' && distSeg(42.89,23.85,l)<0.35).length;
  const l2NearC22 = lines.filter(l => l.getState_Layer()===2 && l.getState_Net()!=='GND' && distSeg(42.89,23.85,l)<0.45).length;
  log.fixes.push({ c22Check: { l1NearC22, l2NearC22 } });
  // Route straight south (42.89, 24.99 -> 42.89, 23.85) + wait check nearby pads first!
  const pads = await eda.pcb_PrimitivePad.getAll();
  const minPadDist = (x, y, lay) => {
    let best = 99;
    for (const p of pads) {
      if (p.getState_Net() === 'GND') continue;
      if (lay !== 12 && p.getState_Layer() !== lay && p.getState_Layer() !== 12) continue;
      const g = p.getState_Pad();
      const hw = (Array.isArray(g)&&g[1]?g[1]:20)*0.0254/2, hh = (Array.isArray(g)&&g[2]?g[2]:20)*0.0254/2;
      const d = Math.hypot(Math.max(0, Math.abs(x-p.getState_X()*0.0254)-hw), Math.max(0, Math.abs(y-p.getState_Y()*0.0254)-hh));
      if (d < best) best = d;
    }
    return best;
  };
  const findViaSpotNear = async (bx, by, ox, oy, rMax = 2.0) => {
    const vias = [...(await eda.pcb_PrimitiveVia.getAll())];
    for (let r = 0.0; r <= rMax; r += 0.2) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const x = ox + Math.cos(a)*r, y = oy + Math.sin(a)*r;
        if (minPadDist(x, y, 12) < 0.45) continue;
        if (lines.some(l => l.getState_Net() !== 'GND' && distSeg(x, y, l) < 0.43 + (l.getState_LineWidth()||6)*0.0254/2)) continue;
        if (vias.some(v => Math.hypot(x - v.getState_X()*0.0254, y - v.getState_Y()*0.0254) < 0.65)) continue;
        return [x, y];
      }
    }
    return null;
  };

  // For C22 (42.89, 24.99), D1 (24.41, 9.44), U6 (19.00, 10.45), C8 (36.49, 40.41)
  const specials = [
    { name: 'C22', sx: 42.89, sy: 24.99, tryTargets: [[42.89, 26.2], [43.4, 24.99], [42.89, 23.6]] },
    { name: 'D1',  sx: 24.41, sy: 9.44,  tryTargets: [[24.41, 8.2],  [24.41, 10.1]] },
    { name: 'U6',  sx: 19.00, sy: 10.45, tryTargets: [[19.00, 9.2],  [19.00, 11.4], [19.00, 8.7]] },
    { name: 'C8',  sx: 36.49, sy: 40.41, tryTargets: [[37.8, 40.41], [36.49, 41.8], [37.4, 41.4]] },
  ];
  for (const sp of specials) {
    let done = false;
    for (const [tx, ty] of sp.tryTargets) {
      // Check straight line clear on L1
      let lineOk = true;
      for (const u of [0.3, 0.5, 0.7, 1.0]) {
        const px = sp.sx + u*(tx - sp.sx), py = sp.sy + u*(ty - sp.sy);
        if (minPadDist(px, py, 1) < 0.22) { lineOk = false; break; }
        if (lines.some(l => l.getState_Layer()===1 && l.getState_Net()!=='GND' && distSeg(px,py,l) < 0.22 + (l.getState_LineWidth()||6)*0.0254/2)) { lineOk = false; break; }
      }
      if (!lineOk) continue;
      await mkLine('GND', 1, sp.sx, sp.sy, tx, ty, 5);
      // Try dropping a GND via at (tx, ty) or very close
      const vp = await findViaSpotNear(sp.sx, sp.sy, tx, ty, 0.6);
      if (vp) {
        if (Math.hypot(vp[0]-tx, vp[1]-ty) > 0.05) await mkLine('GND', 1, tx, ty, vp[0], vp[1], 5);
        await mkVia('GND', vp[0], vp[1], 12, 20);
        log.fixes.push({ name: sp.name, via: vp.map(n=>+n.toFixed(2)) });
      } else {
        log.fixes.push({ name: sp.name, spokeOnly: [tx, ty] });
      }
      done = true;
      break;
    }
    if (!done) log.fixes.push({ name: sp.name, status: 'blocked' });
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
const comps2 = await eda.pcb_PrimitiveComponent.getAll();
const j2Pid = comps2.find(c => c.getState_Designator() === 'J2')?.getState_PrimitiveId();
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2Pid && v.obj2 !== j2Pid);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz');

return {
  log, saved,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe: safe.map(v => ({ xMm: +((v.position?.x||0)*0.0254).toFixed(2), yMm: +((v.position?.y||0)*0.0254).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type, d: +((v.minDistance||0)*0.0254).toFixed(3), c: +((v.clearance||0)*0.0254).toFixed(3) })),
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('BAT3M FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

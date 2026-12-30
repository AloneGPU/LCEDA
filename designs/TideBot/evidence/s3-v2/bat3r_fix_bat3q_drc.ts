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
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 修复7515629f5d83419a与D-并收口VBUS/UART_TX/VBAT飞线');
const log = {};
try {
  const mkLine = async (net, lay, x1, y1, x2, y2, w = 5) =>
    !!(await eda.pcb_PrimitiveLine.create(net, lay, Math.round(x1*MM), Math.round(y1*MM), Math.round(x2*MM), Math.round(y2*MM), w, false));

  // 1. Fix 9 Safe Spacing items: detour VBUS L2 line 7515629f5d83419a (28.4,9.3->28.4,14.02) EAST past VBAT via (28.4,12.6)
  //    AND close 0.1mm VBUS gap (28.4,9.2->28.4,9.3)
  await eda.pcb_PrimitiveLine.delete('7515629f5d83419a').catch(() => {});
  await mkLine('VBUS', 2, 28.4, 9.2, 28.4, 9.3, 12);
  await mkLine('VBUS', 2, 28.4, 9.3, 29.3, 10.2, 12);
  await mkLine('VBUS', 2, 29.3, 10.2, 29.3, 13.1, 12);
  await mkLine('VBUS', 2, 29.3, 13.1, 28.4, 14.02, 12);
  log.fixedVbus = true;

  // 2. Fix 10th Safe Spacing item: D- f7c0e7653b21483b at (26.53, 7.0)
  const lines = await eda.pcb_PrimitiveLine.getAll();
  const dMinus = lines.find(l => l.getState_PrimitiveId() === 'f7c0e7653b21483b');
  if (dMinus) {
    const ex = dMinus.getState_EndX(), ey = dMinus.getState_EndY();
    const nx = Math.round(ex - 0.08 * MM);
    await eda.pcb_PrimitiveLine.modify('f7c0e7653b21483b', { endX: nx, endY: ey, lineWidth: 5 });
    for (const o of lines) {
      if (o.getState_PrimitiveId() === 'f7c0e7653b21483b' || o.getState_Layer() !== 1 || o.getState_Net() !== 'D-') continue;
      if (Math.hypot(o.getState_StartX() - ex, o.getState_StartY() - ey) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { startX: nx, startY: ey });
      } else if (Math.hypot(o.getState_EndX() - ex, o.getState_EndY() - ey) < 2) {
        await eda.pcb_PrimitiveLine.modify(o.getState_PrimitiveId(), { endX: nx, endY: ey });
      }
    }
    log.fixedDMinus = true;
  }

  // 3. Check & bridge UART_TX (13.4,52.8 -> 11.4,51.6) & VBAT (28.4,12.6 -> 25.8,10.2) only if clear on L2!
  const distSeg = (px, py, s) => {
    const x1=s.getState_StartX()/MM, y1=s.getState_StartY()/MM, x2=s.getState_EndX()/MM, y2=s.getState_EndY()/MM;
    const dx=x2-x1, dy=y2-y1, l2=dx*dx+dy*dy||1e-9;
    const t=Math.max(0,Math.min(1,((px-x1)*dx+(py-y1)*dy)/l2));
    return Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
  };
  const allL2 = (await eda.pcb_PrimitiveLine.getAll()).filter(l => l.getState_Layer() === 2);
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const clearL2 = (x1, y1, x2, y2, net) => {
    const steps = Math.max(4, Math.ceil(Math.hypot(x2-x1,y2-y1)/0.15));
    for (let i=1; i<steps; i++) {
      const px = x1 + (i/steps)*(x2-x1), py = y1 + (i/steps)*(y2-y1);
      for (const s of allL2) if (s.getState_Net() !== net && distSeg(px,py,s) < 0.25 + (s.getState_LineWidth()||6)/MM/2) return false;
      for (const v of allVias) if (v.getState_Net() !== net && Math.hypot(px-v.getState_X()/MM, py-v.getState_Y()/MM) < 0.45) return false;
    }
    return true;
  };
  if (clearL2(13.4, 52.8, 11.4, 51.6, 'UART_TX')) { await mkLine('UART_TX', 2, 13.4, 52.8, 11.4, 51.6, 5); log.uartTx = 'direct_L2'; }
  else if (clearL2(13.4, 52.8, 13.4, 51.6, 'UART_TX') && clearL2(13.4, 51.6, 11.4, 51.6, 'UART_TX')) { await mkLine('UART_TX', 2, 13.4, 52.8, 13.4, 51.6, 5); await mkLine('UART_TX', 2, 13.4, 51.6, 11.4, 51.6, 5); log.uartTx = 'L_L2'; }
  else log.uartTx = 'blocked_L2';

  if (clearL2(28.4, 12.6, 25.8, 10.2, 'VBAT')) { await mkLine('VBAT', 2, 28.4, 12.6, 25.8, 10.2, 8); log.vbat = 'direct_L2'; }
  else if (clearL2(28.4, 12.6, 25.8, 12.6, 'VBAT') && clearL2(25.8, 12.6, 25.8, 10.2, 'VBAT')) { await mkLine('VBAT', 2, 28.4, 12.6, 25.8, 12.6, 8); await mkLine('VBAT', 2, 25.8, 12.6, 25.8, 10.2, 8); log.vbat = 'L_L2'; }
  else log.vbat = 'blocked_L2';

  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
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
  log, saved, mhCount, m3Count,
  ratlines: rats?.total ?? null,
  nonGndRats: (rats?.items||[]).filter(r => r.net !== 'GND').map(r => ({ net: r.net, x1: +(r.start.x/MM).toFixed(2), y1: +(r.start.y/MM).toFixed(2), x2: +(r.end.x/MM).toFixed(2), y2: +(r.end.y/MM).toFixed(2) })),
  gndRats: (rats?.items||[]).filter(r => r.net === 'GND').length,
  byRule,
  otherNonJ2Count: otherNonJ2.length,
  safeCount: safe.length,
  safe: safe.slice(0,20).map(v => ({ xMm: +((v.position?.x||0)/MM).toFixed(2), yMm: +((v.position?.y||0)/MM).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type, d: +((v.minDistance||0)/MM).toFixed(3), c: +((v.clearance||0)/MM).toFixed(3) })),
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('BAT3R FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

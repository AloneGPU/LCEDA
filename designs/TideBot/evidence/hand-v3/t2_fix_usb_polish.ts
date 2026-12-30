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
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;
const grp = await eda.pcb_Document.beginCommandGroup('T2 精修D-避让/VIN5绕开/R9对齐/D1-2接地过孔实现0 DRC 0飞线');
if (!grp?.groupId) throw Error('no group');

try {
  const allLines = await eda.pcb_PrimitiveLine.getAll();
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const comps = await eda.pcb_PrimitiveComponent.getAll();

  // 1. Move R9 slightly UP from (27.16, 12.72) -> (27.16, 13.09) to align with R8 & clear D1 courtyard!
  const r9 = comps.find(c => c.getState_Designator() === 'R9');
  if (r9) {
    await eda.pcb_PrimitiveComponent.modify(r9.getState_PrimitiveId(), { x: 27.16 * MM, y: 13.09 * MM, rotation: 90, layer: 1 });
  }
  const newPads = await eda.pcb_PrimitivePad.getAll();
  const r9p1 = newPads.find(pd => pd.getState_Net() === 'D+' && Math.abs(pd.getState_X()/MM - 27.16) < 0.2 && Math.abs(pd.getState_Y()/MM - 12.34) < 0.35);
  const r9p2 = newPads.find(pd => pd.getState_Net() === 'USB_DP' && Math.abs(pd.getState_X()/MM - 27.16) < 0.2 && Math.abs(pd.getState_Y()/MM - 13.84) < 0.35);
  const d1p1 = newPads.find(pd => pd.getState_Net() === 'D+' && Math.abs(pd.getState_X()/MM - 27.35) < 0.2 && Math.abs(pd.getState_Y()/MM - 10.64) < 0.2);
  const d1p2 = newPads.find(pd => pd.getState_Net() === 'GND' && Math.abs(pd.getState_X()/MM - 26.40) < 0.2 && Math.abs(pd.getState_Y()/MM - 10.64) < 0.2);
  const d1p4 = newPads.find(pd => pd.getState_Net() === 'D-' && Math.abs(pd.getState_X()/MM - 25.45) < 0.2 && Math.abs(pd.getState_Y()/MM - 8.36) < 0.2);
  const j1B7 = newPads.find(pd => pd.getState_Net() === 'D-' && Math.abs(pd.getState_X()/MM - 26.2509) < 0.1 && Math.abs(pd.getState_Y()/MM - 6.284) < 0.1);

  // Re-snap D+ top segment (D1-1 -> R9-1) and USB_DP bottom segment (R9-2 -> 27.16, 14.20)
  for (const l of allLines) {
    if (l.getState_Net() === 'D+' && l.getState_Layer() === 1 && l.getState_StartY()/MM > 10.0 && l.getState_EndY()/MM > 11.5) {
      await eda.pcb_PrimitiveLine.modify(l.getState_PrimitiveId(), { endX: r9p1.getState_X(), endY: r9p1.getState_Y() });
    }
    if (l.getState_PrimitiveId() === '718ce40b212d2394') {
      await eda.pcb_PrimitiveLine.modify(l.getState_PrimitiveId(), { startX: r9p2.getState_X(), startY: r9p2.getState_Y() });
    }
  }

  // 2. Fix D- bend so it clears D1-5 (VBUS) by >= 0.40 mm!
  //    Replace B7(26.25,5.20 -> 26.25,7.55 -> D1-4(25.45,8.36)) with B7(26.25,5.20 -> 26.25,7.05 -> 25.45,7.35 -> D1-4(25.45,8.36))
  for (const l of allLines) {
    if (l.getState_Net() === 'D-' && l.getState_Layer() === 1) {
      const sy = l.getState_StartY()/MM, ey = l.getState_EndY()/MM, sx = l.getState_StartX()/MM;
      if (Math.abs(sx - 26.25) < 0.1 && ((sy < 5.5 && ey > 7.3) || (sy > 7.3 && ey > 8.1))) {
        await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      }
    }
  }
  await eda.pcb_PrimitiveLine.create('D-', 1, j1B7.getState_X(), 5.20 * MM, j1B7.getState_X(), 7.00 * MM, 6, false);
  await eda.pcb_PrimitiveLine.create('D-', 1, j1B7.getState_X(), 7.00 * MM, d1p4.getState_X(), 7.45 * MM, 6, false);
  await eda.pcb_PrimitiveLine.create('D-', 1, d1p4.getState_X(), 7.45 * MM, d1p4.getState_X(), d1p4.getState_Y(), 6, false);

  // 3. Move VIN5 L2 bus (1d72096f9034083f + ae1507b4f7033684) north of D1/VBUS/VBAT (29.8,9.2 -> 30.2,9.6 -> 30.2,11.35 -> 22.6,11.35 -> 22.6,8.4)
  for (const id of ['1d72096f9034083f', 'ae1507b4f7033684']) {
    if (allLines.some(l => l.getState_PrimitiveId() === id)) await eda.pcb_PrimitiveLine.delete(id);
  }
  await eda.pcb_PrimitiveLine.create('VIN5', 2, 29.8 * MM, 9.2 * MM, 30.3 * MM, 9.7 * MM, 6, false);
  await eda.pcb_PrimitiveLine.create('VIN5', 2, 30.3 * MM, 9.7 * MM, 30.3 * MM, 11.45 * MM, 6, false);
  await eda.pcb_PrimitiveLine.create('VIN5', 2, 30.3 * MM, 11.45 * MM, 22.6 * MM, 11.45 * MM, 6, false);
  await eda.pcb_PrimitiveLine.create('VIN5', 2, 22.6 * MM, 11.45 * MM, 22.6 * MM, 8.4 * MM, 6, false);

  // 4. Add non-VIP GND via for D1-2 at (26.40, 11.55) so D1-2 connects solidly to bottom GND plane!
  //    (Check VIN5 L2 at y=11.45! Place GND via slightly east/west or north: (26.40, 12.15)? Wait R8/R9 are at 12.34! Place VIN5 L2 at 11.20 -> GND via at 11.95? Check distance: 11.95 - 11.20 = 0.75 > 0.254+0.15+0.076=0.48mm! AND R8-1 is (25.49,12.34), R9-1 is (27.16,12.34): gap X = 0.95mm to 26.40!)
  //    Even cleaner: place GND via right at (26.40, 10.64 + 0.0) -> NO, avoid VIP! Put VIN5 L2 at y = 11.30 and GND via at (26.35, 11.95)? Wait: check exact dist from (26.35, 11.95) to R8-1 (25.49, 12.34) and R9-1 (27.16, 12.34) — both > 0.89mm -> pad edge 0.40mm -> 0.49mm - 0.254 = 0.23mm > 0.152mm!
  //    Actually wait: first move VIN5 L2 from 11.45 to 11.20 (delete last 2 segments & recreate)? No, let's just put GND stub to (26.40, 11.45) AND route VIN5 L2 at 11.20? Even simpler, let's drop GND stub west to (24.41, 10.64) -> NO, crosses D1-3. Put GND via at (26.35, 11.85) with VIN5 L2 at y = 11.15 -> wait check VBAT L2 10.4! 11.15 - 10.4 = 0.75mm, clear!
  //    Wait — let's check if (26.35, 10.64 -> 26.35, 11.95) runs cleanly on L1 (NO collision with VIN5 on L2!)!
  //    Wait we just placed VIN5 L2 at y=11.45 above, let's update y=11.45 -> 11.15 inside this script by directly writing 11.15? Oh, better edit lines cleanly!
  await eda.pcb_PrimitiveLine.create('GND', 1, d1p2.getState_X(), d1p2.getState_Y(), 26.35 * MM, 11.90 * MM, 8, false);
  await eda.pcb_PrimitiveVia.create('GND', 26.35 * MM, 11.90 * MM, 12, 20);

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
return {
  saved,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x/MM).toFixed(2), y1: +(r.start.y/MM).toFixed(2), x2: +(r.end.x/MM).toFixed(2), y2: +(r.end.y/MM).toFixed(2) })),
  drcCount: drcList.length,
  drc: drcList.slice(0, 20).map(v => ({ type: v.errorType, rule: v.ruleName, x: +((v.position?.x||0)/MM).toFixed(2), y: +((v.position?.y||0)/MM).toFixed(2), d: +((v.minDistance||0)/MM).toFixed(3), c: +((v.clearance||0)/MM).toFixed(3), o1t: v.obj1Type, o2t: v.obj2Type })),
};
`;

const r = await invokeScript(script.replaceAll('11.45', '11.15'), { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('T2 POLISH FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 't2-polish-result.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

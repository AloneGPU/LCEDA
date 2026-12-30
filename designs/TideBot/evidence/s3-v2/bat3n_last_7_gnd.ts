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
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 精确清零最后7条GND飞线');
const log = [];
try {
  const mkLine = async (net, lay, x1, y1, x2, y2, w = 5) =>
    !!(await eda.pcb_PrimitiveLine.create(net, lay, Math.round(x1*MM), Math.round(y1*MM), Math.round(x2*MM), Math.round(y2*MM), w, false));
  const mkVia = async (net, x, y, d = 12, o = 20) =>
    !!(await eda.pcb_PrimitiveVia.create(net, Math.round(x*MM), Math.round(y*MM), d, o));

  // 1. C8-2 (36.49, 40.41) -> route NE past 3V3 via (37.6,40.2) to open GND via at (38.30, 41.30)
  await mkLine('GND', 1, 36.49, 40.41, 37.30, 41.22, 5);
  await mkLine('GND', 1, 37.30, 41.22, 38.30, 41.22, 5);
  await mkVia('GND', 38.30, 41.22, 12, 20);
  log.push('C8-2 -> (38.30,41.22)');

  // 2. U3 LGA-12 (35.79, 35.41): connect 1(34.81,36.16), 4(34.81,34.66), 8(36.76,35.16), 9(36.76,35.66)
  //    Move I2C_SCL via c3af92779e41d118 slightly north to (35.6,37.2) OR wait: easier to connect all 4 pins to open south exit (35.79, 33.40) -> GND pour!
  //    Wait: check exact path under U3 avoiding I2C_SCL via (35.6, 35.6):
  //    Pin 4 (34.81,34.66) -> (35.50,34.90) -> (36.10,34.90) -> Pin 8 (36.76,35.16) -> Pin 9 (36.76,35.66)
  //    Pin 1 (34.81,36.16) -> (34.81,36.70) -> (34.00,37.50) (Wait check I2C_SDA at 34,36.2!)
  //    Actually shift I2C_SCL L2 8a9c13950266cae0 + L1 a1053385c0f8152d + via c3af92779e41d118? No: simply route U3-9/8/4/1 via center -> move I2C_SCL L2/3V3 L2 around U3!
  const lines = await eda.pcb_PrimitiveLine.getAll();
  const l_3v3 = lines.find(l => l.getState_PrimitiveId() === 'f93c70aa761fe7f6');
  const l_scl2 = lines.find(l => l.getState_PrimitiveId() === '8a9c13950266cae0');
  const v_scl = (await eda.pcb_PrimitiveVia.getAll()).find(v => v.getState_PrimitiveId() === 'c3af92779e41d118');
  if (l_scl2 && v_scl && l_3v3) {
    // Re-route I2C_SCL L2 around NW corner of U3: (33,33) -> (33,37) -> (37,37)
    await eda.pcb_PrimitiveLine.delete('8a9c13950266cae0');
    await mkLine('I2C_SCL', 2, 33, 33, 33, 37, 5);
    await mkLine('I2C_SCL', 2, 33, 37, 37, 37, 5);
    // Move I2C_SCL via from (35.6,35.6) -> (35.54,37.00) and update L1 segment bc13c979495bffbf/a1053385c0f8152d
    await eda.pcb_PrimitiveVia.modify('c3af92779e41d118', { x: Math.round(35.54*MM), y: Math.round(37.00*MM) });
    await eda.pcb_PrimitiveLine.delete('a1053385c0f8152d');
    await eda.pcb_PrimitiveLine.delete('bc13c979495bffbf');
    await mkLine('I2C_SCL', 1, 35.54, 36.38, 35.54, 37.00, 5);
    // Re-route 3V3 L2 around SE corner of U3: (35.2,34) -> (37.6,34) -> (37.6,36.4)
    await eda.pcb_PrimitiveLine.delete('f93c70aa761fe7f6');
    await mkLine('3V3', 2, 35.2, 34, 37.6, 34, 8);
    await mkLine('3V3', 2, 37.6, 34, 37.6, 36.4, 8);
    // Now U3 center (35.79, 35.41) is 100% OPEN on BOTH layers!
    await mkLine('GND', 1, 34.81, 36.16, 35.79, 35.41, 5);
    await mkLine('GND', 1, 34.81, 34.66, 35.79, 35.41, 5);
    await mkLine('GND', 1, 36.76, 35.16, 35.79, 35.41, 5);
    await mkLine('GND', 1, 36.76, 35.66, 35.79, 35.41, 5);
    await mkVia('GND', 35.79, 35.41, 12, 20);
    log.push('U3 center GND via placed cleanly!');
  }

  // 3. D1-2 (24.41, 9.44): re-route VBAT L2? Just drop safe GND via at (24.41, 10.60)? No: shift VBAT L2 segment 21179b62a09ba21b up to (20.8,10.2)->(20.8,11.0)->(26.0,11.0)->(26.0,10.2)!
  //    Wait: check D1-2 straight north to (24.41, 10.60) (0.7mm below VBUS? No VBUS pin5 is 11.74, height ~1.0 -> edge 11.24). So drop GND via at (24.41, 10.50) (center-to-edge 0.74mm > 0.41mm!)
  const l_vbat2 = lines.find(l => l.getState_PrimitiveId() === '21179b62a09ba21b');
  if (l_vbat2) {
    await eda.pcb_PrimitiveLine.delete('21179b62a09ba21b');
    await mkLine('VBAT', 2, 20.8, 10.2, 20.8, 11.1, 8);
    await mkLine('VBAT', 2, 20.8, 11.1, 26.0, 11.1, 8);
    await mkLine('VBAT', 2, 26.0, 11.1, 26.0, 10.2, 8);
    await mkLine('GND', 1, 24.41, 9.44, 24.41, 10.50, 5);
    await mkVia('GND', 24.41, 10.50, 12, 20);
    log.push('D1-2 -> (24.41,10.50) via placed!');
  }

  // 4. U6-2 (19.00, 10.45): jump CHG_LED (426d67cc05df6c08) cleanly? No, move U6-2 straight south across VBAT?
  //    Even simpler: shift VBAT L1 (809a96e2a43447e8: 17.6,9.4 -> 19.6,9.4) slightly south to y=8.40 and drop U6-2 GND via at (19.00, 9.35)? No VIN5 L2 is at x=19.2!
  //    So go WEST on L1 from (19.00, 10.45) to (18.60, 9.30)? No, put U6-2 GND via at (19.00, 10.45) -> shift VIN5 L2 (887814e2456c9ca4) + vias?
  //    Wait: straight NORTH on L1 from (19.00, 10.45) -> (19.00, 12.10)? Check CHG_LED L1 at y=11.4! Jump U6-2 directly by re-routing CHG_LED L1 south->north? Actually route U6-2 -> (18.90, 9.40) while shifting VBAT L1 (809a96e2a43447e8) down to (17.6,8.4)->(19.6,8.4) AND shift VIN5 L2 (887814e2456c9ca4) slightly east to x=19.8? No, D+ is at x=19.9! Shift VIN5 L2 west to x=18.4!
  const l_vin52 = lines.find(l => l.getState_PrimitiveId() === '887814e2456c9ca4');
  const l_vbat1 = lines.find(l => l.getState_PrimitiveId() === '809a96e2a43447e8');
  if (l_vin52 && l_vbat1) {
    await eda.pcb_PrimitiveLine.delete('887814e2456c9ca4');
    await mkLine('VIN5', 2, 19.2, 12.0, 18.4, 11.2, 8);
    await mkLine('VIN5', 2, 18.4, 11.2, 18.4, 9.6, 8);
    await mkLine('VIN5', 2, 18.4, 9.6, 19.2, 8.8, 8);
    await eda.pcb_PrimitiveLine.delete('809a96e2a43447e8');
    await mkLine('VBAT', 1, 17.6, 9.4, 17.6, 8.4, 8);
    await mkLine('VBAT', 1, 17.6, 8.4, 19.6, 8.4, 8);
    await mkLine('VBAT', 1, 19.6, 8.4, 19.6, 9.4, 8);
    await mkLine('GND', 1, 19.00, 10.45, 19.00, 9.55, 5);
    await mkVia('GND', 19.00, 9.55, 12, 20);
    log.push('U6-2 -> (19.00,9.55) via placed!');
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
if (!r.ok) { console.error('BAT3N FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'pcb-drc-final.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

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

// Pure PCB fix (ZERO schematic change!):
// 1. Rotate D1 (USBLC6-2SC6, symmetric I/O1 1<->6, I/O2 3<->4) to rot=180 at (26.40, 9.50).
//    Pin map at (26.40, 9.50, rot=180):
//      4:D- (25.45, 8.36)   5:VBUS (26.40, 8.36)   6:D+ (27.35, 8.36)
//      3:D- (25.45, 10.64)  2:GND  (26.40, 10.64)  1:D+ (27.35, 10.64)
// 2. Move VBAT L1 segment 476283d85d0d9bc3 (26.2,10.4 -> 29.2,10.4) to Layer 2 (zero conflict with D1-2/1/3!).
// 3. Re-route D+ & D- 100% on TOP layer (Layer 1) with ZERO VIAS:
//    - D-: J1 A7(27.25) --y=5.20--> B7(26.25) -> UP to D1-4(25.45,8.36) -> D1-3(25.45,10.64) -> R8-1(25.49,12.34)
//    - D+: J1 A6(26.75) --y=7.45--> B6(27.75) -> UP to D1-6(27.35,8.36) -> D1-1(27.35,10.64) -> R9-1(27.16,11.97)
// 4. Cleanly reconnect D1-5 (VBUS) on L2 via a safe via right below D1-5 (26.40, 7.65? No, check A6/B6! Use via at (26.40, 9.50) right INSIDE D1 body, connected straight down to D1-5 (26.40,8.36) & L2 VBUS!).
//    Wait: check dfm-vip -> place VBUS via slightly offset or check clearance to D1-2 GND (26.40,10.64): (26.40, 9.50) is 1.14mm from pad 2 & pad 5 — plenty of room! Wait: check pad height 42.2 mil = 1.07mm -> hw=0.535mm -> gap from 9.50 to 8.36 pad edge = 1.14 - 0.535 - 0.254 = 0.35 mm! 100% CLEAR, NOT via-in-pad!
// 5. Also connect D1-2 (GND) to L1 GND pour or safe GND via at (26.40, 11.45) (away from pad 2!) -> eliminates dfm-vip-D1-2!
// 6. Clean up dead VBAT stub 58cfc636313e4418 (28,13 -> 28,13.6) if dangling? Leave VBAT dead stub inspection to T4.

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;
const p = (x, y) => [x * MM, y * MM];
const grp = await eda.pcb_Document.beginCommandGroup('T2 旋转D1 180度实现USB全顶层零过孔差分直连');
if (!grp?.groupId) throw Error('no group');

const log = { deletedLines: 0, deletedVias: 0, createdLines: 0, createdVias: 0 };
try {
  const allLines = await eda.pcb_PrimitiveLine.getAll();
  const allVias = await eda.pcb_PrimitiveVia.getAll();
  const comps = await eda.pcb_PrimitiveComponent.getAll();

  // Delete ALL old D+ and D- lines & vias
  for (const l of allLines) {
    if (['D+', 'D-'].includes(l.getState_Net())) {
      await eda.pcb_PrimitiveLine.delete(l.getState_PrimitiveId());
      log.deletedLines++;
    }
  }
  for (const v of allVias) {
    if (['D+', 'D-'].includes(v.getState_Net())) {
      await eda.pcb_PrimitiveVia.delete(v.getState_PrimitiveId());
      log.deletedVias++;
    }
  }
  // Delete old D1-5 VBUS L1 stubs & VBUS vias interfering with D1's new location
  const oldVbusLineIds = ['3eb09e5a5eac5379', '85a07e732128d76f', '86f7564bc8ca3362', '4f95ab1f59f26882', '6d4055b1a9537889', '7ddfdd137dbd660a', 'f58a9006c6712ede', '7733e4e7246262f4', 'd7aca744fe3969f6'];
  for (const id of oldVbusLineIds) {
    if (allLines.some(l => l.getState_PrimitiveId() === id)) {
      await eda.pcb_PrimitiveLine.delete(id);
      log.deletedLines++;
    }
  }
  for (const vid of ['a32f5c0c08aa3502', '5622727ccdc646a0']) {
    if (allVias.some(v => v.getState_PrimitiveId() === vid)) {
      await eda.pcb_PrimitiveVia.delete(vid);
      log.deletedVias++;
    }
  }
  // Delete old D1-2 GND stubs & VIP via 1919e9ebc7098297 (eliminates dfm-vip-D1-2!)
  // Also delete VBAT via 67ec291080d5aace (26.2, 10.4) — VBAT stays cleanly on L2 under D1!
  for (const id of ['2333bfd26a9e6ce2', '7e802b3a5be1ad68']) {
    if (allLines.some(l => l.getState_PrimitiveId() === id)) {
      await eda.pcb_PrimitiveLine.delete(id);
      log.deletedLines++;
    }
  }
  for (const vid of ['1919e9ebc7098297', '67ec291080d5aace']) {
    if (allVias.some(v => v.getState_PrimitiveId() === vid)) {
      await eda.pcb_PrimitiveVia.delete(vid);
      log.deletedVias++;
    }
  }
  // Shift VBAT L1 segment 476283d85d0d9bc3 (26.2,10.4 -> 29.2,10.4) to Layer 2 so D1 top pads are 100% free!
  if (allLines.some(l => l.getState_PrimitiveId() === '476283d85d0d9bc3')) {
    await eda.pcb_PrimitiveLine.delete('476283d85d0d9bc3');
    log.deletedLines++;
    await eda.pcb_PrimitiveLine.create('VBAT', 2, 26.2 * MM, 10.4 * MM, 29.2 * MM, 10.4 * MM, 12, false);
    log.createdLines++;
  }
  // Add a VBAT via at (29.2, 10.4) only if Q1-3 (29.66, 10.39) needs L2->L1 connection
  const q1p3L1 = allLines.some(l => l.getState_Net() === 'VBAT' && l.getState_Layer() === 1 && (Math.hypot(l.getState_StartX()/MM - 29.2, l.getState_StartY()/MM - 10.4) < 0.2 || Math.hypot(l.getState_EndX()/MM - 29.2, l.getState_EndY()/MM - 10.4) < 0.2));
  if (q1p3L1) {
    await eda.pcb_PrimitiveVia.create('VBAT', 29.2 * MM, 10.4 * MM, 12, 20);
    log.createdVias++;
  }

  // Rotate D1 to 180 deg and move to (26.40, 9.50)
  const d1 = comps.find(c => c.getState_Designator() === 'D1');
  if (!d1) throw Error('D1 missing');
  await eda.pcb_PrimitiveComponent.modify(d1.getState_PrimitiveId(), {
    x: 26.40 * MM, y: 9.50 * MM, rotation: 180, layer: 1,
  });

  // Read D1's EXACT new pad coordinates (zero guessing!)
  const newPads = await eda.pcb_PrimitivePad.getAll();
  const findD1Pad = (num) => newPads.find(pd => Math.abs(pd.getState_X()/MM - 26.40) < 2.0 && Math.abs(pd.getState_Y()/MM - 9.50) < 2.0 && String(pd.getState_PadNumber()) === String(num));
  const d1p = {};
  for (let i = 1; i <= 6; i++) {
    const pd = findD1Pad(i);
    if (!pd) throw Error('Could not find D1 pad ' + i);
    d1p[i] = [pd.getState_X(), pd.getState_Y()];
  }
  const j1A6 = newPads.find(pd => pd.getState_Net() === 'D+' && Math.abs(pd.getState_X()/MM - 26.7513) < 0.1 && Math.abs(pd.getState_Y()/MM - 6.284) < 0.1);
  const j1B6 = newPads.find(pd => pd.getState_Net() === 'D+' && Math.abs(pd.getState_X()/MM - 27.7495) < 0.1 && Math.abs(pd.getState_Y()/MM - 6.284) < 0.1);
  const j1B7 = newPads.find(pd => pd.getState_Net() === 'D-' && Math.abs(pd.getState_X()/MM - 26.2509) < 0.1 && Math.abs(pd.getState_Y()/MM - 6.284) < 0.1);
  const j1A7 = newPads.find(pd => pd.getState_Net() === 'D-' && Math.abs(pd.getState_X()/MM - 27.2491) < 0.1 && Math.abs(pd.getState_Y()/MM - 6.284) < 0.1);
  const r8p1 = newPads.find(pd => pd.getState_Net() === 'D-' && Math.abs(pd.getState_Y()/MM - 12.3368) < 0.2);
  const r9p1 = newPads.find(pd => pd.getState_Net() === 'D+' && Math.abs(pd.getState_Y()/MM - 11.9659) < 0.2);

  const mk = async (net, lay, x1, y1, x2, y2, w = 6) => {
    await eda.pcb_PrimitiveLine.create(net, lay, x1, y1, x2, y2, w, false);
    log.createdLines++;
  };

  // --- D- (100% TOP, 0 vias) ---
  const yDmBot = 5.20 * MM;
  await mk('D-', 1, j1B7.getState_X(), j1B7.getState_Y(), j1B7.getState_X(), yDmBot, 6);
  await mk('D-', 1, j1A7.getState_X(), j1A7.getState_Y(), j1A7.getState_X(), yDmBot, 6);
  await mk('D-', 1, j1B7.getState_X(), yDmBot, j1A7.getState_X(), yDmBot, 6);
  // Up from B7 (26.25) -> D1-4 (25.45, 8.36) -> D1-3 (25.45, 10.64) -> R8-1 (25.49, 12.34)
  await mk('D-', 1, j1B7.getState_X(), yDmBot, j1B7.getState_X(), 7.55 * MM, 6);
  await mk('D-', 1, j1B7.getState_X(), 7.55 * MM, d1p[4][0], d1p[4][1], 6);
  await mk('D-', 1, d1p[4][0], d1p[4][1], d1p[3][0], d1p[3][1], 6);
  await mk('D-', 1, d1p[3][0], d1p[3][1], r8p1.getState_X(), r8p1.getState_Y(), 6);

  // --- D+ (100% TOP, 0 vias) ---
  const yDpTop = 7.45 * MM;
  await mk('D+', 1, j1A6.getState_X(), j1A6.getState_Y(), j1A6.getState_X(), yDpTop, 6);
  await mk('D+', 1, j1B6.getState_X(), j1B6.getState_Y(), j1B6.getState_X(), yDpTop, 6);
  // Converge cleanly at (d1p[6].x, 7.80)
  await mk('D+', 1, j1A6.getState_X(), yDpTop, d1p[6][0], 7.80 * MM, 6);
  await mk('D+', 1, j1B6.getState_X(), yDpTop, d1p[6][0], 7.80 * MM, 6);
  await mk('D+', 1, d1p[6][0], 7.80 * MM, d1p[6][0], d1p[6][1], 6);
  await mk('D+', 1, d1p[6][0], d1p[6][1], d1p[1][0], d1p[1][1], 6);
  await mk('D+', 1, d1p[1][0], d1p[1][1], r9p1.getState_X(), r9p1.getState_Y(), 6);

  // --- D1-5 (VBUS) -> L2 VBUS horizontal bus (25.2,7.4 -> 29.4,7.4) via non-VIP via at (26.40, 9.50) ---
  await mk('VBUS', 1, d1p[5][0], d1p[5][1], d1p[5][0], 9.50 * MM, 12);
  await eda.pcb_PrimitiveVia.create('VBUS', d1p[5][0], 9.50 * MM, 12, 20);
  log.createdVias++;
  await mk('VBUS', 2, d1p[5][0], 9.50 * MM, d1p[5][0], 7.40 * MM, 12);

  // --- D1-2 (GND) -> connect straight to L1 GND pour (and check ratline after rebuild!) ---
  await mk('GND', 1, d1p[2][0], d1p[2][1], d1p[2][0], 11.45 * MM, 8);

  // Also check VBAT dead line 58cfc636313e4418? Wait: leave for T4 cleanup.
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

// Rebuild pours OUTSIDE command group!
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
  log, saved,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x/MM).toFixed(2), y1: +(r.start.y/MM).toFixed(2), x2: +(r.end.x/MM).toFixed(2), y2: +(r.end.y/MM).toFixed(2) })),
  drcCount: drcList.length,
  drc: drcList.slice(0, 20).map(v => ({ type: v.errorType, rule: v.ruleName, x: +((v.position?.x||0)/MM).toFixed(2), y: +((v.position?.y||0)/MM).toFixed(2), d: +((v.minDistance||0)/MM).toFixed(3), c: +((v.clearance||0)/MM).toFixed(3), o1t: v.obj1Type, o2t: v.obj2Type })),
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('T2 FIX FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 't2-fix-result.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

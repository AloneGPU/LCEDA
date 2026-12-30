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
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;

const grp = await eda.pcb_Document.beginCommandGroup('T2 精修: 清除3条死端残桩并在USB_DP加45度微蛇形调平');
if (!grp?.groupId) throw Error('no group');
const deleted = [];
const created = [];
try {
  // 1. Delete 3 verified DFM-DEAD-01 stubs
  for (const id of ['df6141783eb3ed40', 'ea5133ccfbe79d34', '66ec8bdf76a2df4a']) {
    await eda.pcb_PrimitiveLine.delete(id);
    deleted.push(id);
  }

  // 2. Replace USB_DP straight L1 segment f4de7dd96e9ade69 with 9-segment 45-degree chamfered micro-meander (+1.168mm)
  await eda.pcb_PrimitiveLine.delete('f4de7dd96e9ade69');
  deleted.push('f4de7dd96e9ade69');

  const pts = [
    [27.42, 14.46],
    [27.42, 15.20],
    [27.57, 15.35],
    [28.03, 15.35],
    [28.18, 15.50],
    [28.18, 15.70],
    [28.03, 15.85],
    [27.57, 15.85],
    [27.42, 16.00],
    [27.42, 20.04],
  ];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i - 1], [x2, y2] = pts[i];
    const l = await eda.pcb_PrimitiveLine.create('USB_DP', 1, x1 * MM, y1 * MM, x2 * MM, y2 * MM, 7, false);
    created.push({ id: l?.getState_PrimitiveId?.() || null, x1, y1, x2, y2, lenMm: +Math.hypot(x2 - x1, y2 - y1).toFixed(3) });
  }

  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

// Rebuild pours OUTSIDE command group
await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
await new Promise(r => setTimeout(r, 1500));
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
const linesAfter = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const viasAfter = await eda.pcb_PrimitiveVia.getAll();
const usbVias = viasAfter.filter(v => ['D+','D-','USB_DP','USB_DM','UART_TX','SW'].includes(v.getState_Net()));
const dpLen = linesAfter.filter(l => l.getState_Net() === 'USB_DP').reduce((s, l) => s + Math.hypot(l.getState_EndX()-l.getState_StartX(), l.getState_EndY()-l.getState_StartY())/MM, 0);
const dmLen = linesAfter.filter(l => l.getState_Net() === 'USB_DM').reduce((s, l) => s + Math.hypot(l.getState_EndX()-l.getState_StartX(), l.getState_EndY()-l.getState_StartY())/MM, 0);
return {
  saved,
  deleted,
  createdCount: created.length,
  created,
  totalTracks: linesAfter.length,
  totalVias: viasAfter.length,
  zeroViaCheckCount: usbVias.length,
  usbDpLenMm: +dpLen.toFixed(3),
  usbDmLenMm: +dmLen.toFixed(3),
  usbPostResistorSkewMm: +(dpLen - dmLen).toFixed(3),
  ratlines: rats?.total ?? null,
  drcCount: drcList.length,
  drc: drcList.slice(0, 20).map(v => ({ type: v.errorType, rule: v.ruleName, x: +((v.position?.x||0)/MM).toFixed(2), y: +((v.position?.y||0)/MM).toFixed(2), o1t: v.obj1Type, o2t: v.obj2Type })),
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('POLISH FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 't2-polish-skew-stubs.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

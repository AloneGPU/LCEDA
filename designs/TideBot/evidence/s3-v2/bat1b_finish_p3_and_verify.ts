import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const SCH_P1 = 'a7436190ab6ceadb';
const SCH_P2 = '7c9aa9e8017da5ee';
const SCH_P3 = '69aa70f87fdf9157';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');

const C = eda.sch_PrimitiveComponent;
const W = eda.sch_PrimitiveWire;
const D = eda.sch_Document;
const R = eda.sch_PrimitiveRectangle;
const T = eda.sch_PrimitiveText;

const openPage = async (id) => {
  const t = await eda.dmt_EditorControl.openDocument(id);
  await eda.dmt_EditorControl.waitForDocumentReady(t || id, 15000);
};
const snap5 = (v) => Math.round(v / 5) * 5;
const stubWire = async (pin, net, len = 20) => {
  const x = snap5(pin.x);
  const y = snap5(pin.y);
  const r = ((Math.round(pin.rot) % 360) + 360) % 360;
  const dx = r === 0 ? len : r === 180 ? -len : 0;
  const dy = r === 90 ? len : r === 270 ? -len : 0;
  const w = await W.create([x, y, x + dx, y + dy], net);
  if (!w) throw Error('Wire failed: ' + net + ' at pin ' + pin.num);
};

// 1. Inspect Q1/D2/U6/LED1/J6 pins on Page 01 & U7/J7 pins on Page 02
await openPage('${SCH_P1}');
const p1Comps = await C.getAll();
const pinDump = {};
for (const des of ['Q1', 'D2', 'U6', 'LED1', 'J6']) {
  const c = p1Comps.find(x => x.getState_Designator() === des);
  if (c) {
    const pins = await C.getAllPinsByPrimitiveId(c.getState_PrimitiveId());
    pinDump[des] = pins.map(p => ({ num: p.getState_PinNumber(), name: p.getState_PinName() }));
  }
}

await openPage('${SCH_P2}');
const p2Comps = await C.getAll();
for (const des of ['U7', 'J7']) {
  const c = p2Comps.find(x => x.getState_Designator() === des);
  if (c) {
    const pins = await C.getAllPinsByPrimitiveId(c.getState_PrimitiveId());
    pinDump[des] = pins.map(p => ({ num: p.getState_PinNumber(), name: p.getState_PinName() }));
  }
}
const p2Rects = (await R?.getAll?.() ?? []).map(r => ({
  id: r.getState_PrimitiveId?.(),
  x: r.getState_TopLeftX?.(), y: r.getState_TopLeftY?.(),
  w: r.getState_Width?.(), h: r.getState_Height?.(),
}));

// 2. Tidy Page 03 03D mic preamp into dedicated bottom frame (x=60, y=195, w=1040, h=175)
await openPage('${SCH_P3}');
const oldTitles = (await T?.getAll?.() ?? []).filter(t => /03D/.test(String(t.getState_Content?.() || '')));
for (const ot of oldTitles) await T.delete(ot.getState_PrimitiveId()).catch(() => {});

const p3Wires = await W.getAll();
let delP3 = 0;
for (const w of p3Wires) {
  const line = w.getState_Line();
  let isMic = true;
  for (let i = 0; i < line.length; i += 2) {
    if (!(line[i] < 640 && line[i + 1] < 260)) { isMic = false; break; }
  }
  if (isMic) {
    await W.delete(w.getState_PrimitiveId());
    delP3++;
  }
}

let rectOk = false;
if (R?.create) {
  try { rectOk = !!(await R.create(60, 195, 1040, 175, 0, '#1A5276', 1)); }
  catch { try { rectOk = !!(await R.create(60, 195, 1040, 175)); } catch {} }
}
let textOk = false;
if (T?.create) {
  try { textOk = !!(await T.create(80, 178, '03D / MIC PREAMP (LMV321 · Gain 45.5x -> IO6)', undefined, '#1A5276', undefined, 10, true, false, false, 0)); } catch {}
}

const NEW_03D = {
  J5:  { x: 145, y: 120, rot: 0 },
  R14: { x: 295, y: 130, rot: 0 },
  C16: { x: 435, y: 130, rot: 0 },
  R15: { x: 575, y: 130, rot: 0 },
  U5:  { x: 750, y: 115, rot: 0 },
  R16: { x: 940, y: 130, rot: 0 },
  R17: { x: 295, y: 60,  rot: 0 },
  R18: { x: 435, y: 60,  rot: 0 },
  C17: { x: 575, y: 60,  rot: 0 },
  C15: { x: 750, y: 50,  rot: 0 },
  C18: { x: 940, y: 60,  rot: 0 },
};
const p3Comps = await C.getAll();
for (const [des, pos] of Object.entries(NEW_03D)) {
  const c = p3Comps.find(x => x.getState_Designator() === des);
  if (!c) throw Error('Missing on P3: ' + des);
  await C.modify(c.getState_PrimitiveId(), { x: pos.x, y: pos.y, rotation: pos.rot, mirror: false });
}
const p3Map = {
  J5:  { '1': 'MIC_RAW',  '2': 'GND' },
  R14: { '1': '3V3',      '2': 'MIC_RAW' },
  C16: { '1': 'MIC_RAW',  '2': 'MIC_AC' },
  R15: { '1': 'MIC_AC',   '2': 'MIC_INV' },
  R16: { '1': 'MIC_INV',  '2': 'MIC_ADC' },
  C18: { '1': 'MIC_INV',  '2': 'MIC_ADC' },
  R17: { '1': '3V3',      '2': 'MIC_VREF' },
  R18: { '1': 'MIC_VREF', '2': 'GND' },
  C17: { '1': 'MIC_VREF', '2': 'GND' },
  C15: { '1': '3V3',      '2': 'GND' },
  U5:  { '1': 'MIC_VREF', '2': 'GND', '3': 'MIC_INV', '4': 'MIC_ADC', '5': '3V3' },
};
let p3Wired = 0;
const p3Comps2 = await C.getAll();
for (const [des, mp] of Object.entries(p3Map)) {
  const c = p3Comps2.find(x => x.getState_Designator() === des);
  const pins = await C.getAllPinsByPrimitiveId(c.getState_PrimitiveId());
  for (const pn of pins) {
    const num = String(pn.getState_PinNumber());
    const net = mp[num];
    if (!net) throw Error('Unmapped pin ' + des + '-' + num);
    await stubWire({ num, x: pn.getState_X(), y: pn.getState_Y(), rot: pn.getState_Rotation() }, net, 20);
    p3Wired++;
  }
}
const p3Saved = await D.save();

// 3. ERC + export netlist + BOM
const drc = await eda.sch_Drc.check(true, false, true);
const netlist = await eda.sch_Netlist.getNetlist('Protel2').catch(() => null);
const bomFile = await eda.sch_ManufactureData.getBomFile('robot-BOM.csv', 'csv').catch(() => null);
const bomCsv = bomFile ? await bomFile.text() : null;

await openPage('${PCB_ID}');
return { pinDump, p2Rects, delP3, rectOk, textOk, p3Wired, p3Saved, drc, netlist, bomCsv };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('BAT1B FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
const v = r.value;
if (v.netlist) fs.writeFileSync(path.resolve('designs/TideBot/robot.net'), v.netlist, 'utf8');
if (v.bomCsv) fs.writeFileSync(path.resolve('designs/TideBot/robot-BOM.csv'), v.bomCsv, 'utf8');

function parseProtel2(txt: string) {
  const nets: Record<string, string[]> = {};
  const lines = txt.split(/\r?\n/);
  let inNet = false, curNet = '';
  for (const raw of lines) {
    const l = raw.trim();
    if (l === '(') { inNet = true; curNet = ''; continue; }
    if (l === ')') { inNet = false; curNet = ''; continue; }
    if (inNet) {
      if (!curNet) { curNet = l; nets[curNet] = []; }
      else if (l) nets[curNet].push(l.split(/\s+/)[0]);
    }
  }
  return nets;
}
const nets = v.netlist ? parseProtel2(v.netlist) : {};
const partMatches = (v.netlist || '').match(/\[\r?\n([^\r\n]+)/g) || [];
const checkNets = ['VIN5','VSYS','VBAT','BAT_ADC','CHG_PROG','CHG_LED','CHG_LED_A','CH340_DP','CH340_DM','CH340_TXD','CH340_RXD','UART_TX','UART_RX','VBUS','3V3','MIC_ADC'];
const netReport: Record<string, string[]> = {};
for (const n of checkNets) netReport[n] = nets[n] || [];

const summary = {
  pinDump: v.pinDump,
  p2Rects: v.p2Rects,
  delP3: v.delP3,
  rectOk: v.rectOk,
  textOk: v.textOk,
  p3Wired: v.p3Wired,
  p3Saved: v.p3Saved,
  drc: v.drc,
  totalParts: partMatches.length,
  totalNets: Object.keys(nets).length,
  netReport,
};
fs.writeFileSync(path.join(OUT_DIR, 'bat1-sch-result.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));

import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const SCH_P3 = '69aa70f87fdf9157';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${SCH_P3}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${SCH_P3}', 15000);

const C = eda.sch_PrimitiveComponent;
const W = eda.sch_PrimitiveWire;
const D = eda.sch_Document;

// 1. Delete ONLY wires connected to the 11 newly placed mic preamp parts (bbox x < 620 && y < 255)
const allWires = await W.getAll();
const delW = [];
for (const w of allWires) {
  const line = w.getState_Line(); // flat array [x1,y1,x2,y2,...]
  let isMic = true;
  for (let i = 0; i < line.length; i += 2) {
    if (!(line[i] < 640 && line[i + 1] < 260)) { isMic = false; break; }
  }
  if (isMic) delW.push(w.getState_PrimitiveId());
}
for (const wid of delW) await W.delete(wid);

// 2. Reposition all 11 mic preamp parts with generous spacing (>=110 mil X, >=60 mil Y, all multiples of 5!)
const NEW_POS = {
  // Row 1 (y=215): Feedback & bias
  J5:  { x: 140, y: 155, rot: 0 },
  R14: { x: 255, y: 215, rot: 0 },
  R16: { x: 400, y: 215, rot: 0 },
  C18: { x: 545, y: 215, rot: 0 },
  // Row 2 (y=155): AC coupling + Op-Amp U5
  C16: { x: 255, y: 155, rot: 0 },
  R15: { x: 370, y: 155, rot: 0 },
  U5:  { x: 515, y: 155, rot: 0 },
  // Row 3 (y=85): VREF divider & decoupling (wide 125-mil X gaps!)
  R17: { x: 140, y: 85,  rot: 0 },
  R18: { x: 270, y: 85,  rot: 0 },
  C17: { x: 400, y: 85,  rot: 0 },
  C15: { x: 530, y: 85,  rot: 0 },
};

const comps = await C.getAll();
for (const [des, pos] of Object.entries(NEW_POS)) {
  const c = comps.find(x => x.getState_Designator() === des);
  if (!c) throw Error('Missing ' + des);
  await C.modify(c.getState_PrimitiveId(), { x: pos.x, y: pos.y, rotation: pos.rot, mirror: false });
}

// 3. Redraw crisp 20-mil stub wires on exact 5-mil grid (ZERO accidental cross-part merges!)
const netMaps = {
  J5:  { '1': 'MIC_RAW', '2': 'GND' },
  R14: { '1': '3V3', '2': 'MIC_RAW' },
  C16: { '1': 'MIC_RAW', '2': 'MIC_AC' },
  R15: { '1': 'MIC_AC', '2': 'MIC_INV' },
  R16: { '1': 'MIC_INV', '2': 'MIC_ADC' },
  C18: { '1': 'MIC_INV', '2': 'MIC_ADC' },
  R17: { '1': '3V3', '2': 'MIC_VREF' },
  R18: { '1': 'MIC_VREF', '2': 'GND' },
  C17: { '1': 'MIC_VREF', '2': 'GND' },
  C15: { '1': '3V3', '2': 'GND' },
  U5:  { '1': 'MIC_VREF', '2': 'GND', '3': 'MIC_INV', '4': 'MIC_ADC', '5': '3V3' },
};

let wired = 0;
for (const [des, mp] of Object.entries(netMaps)) {
  const c = (await C.getAll()).find(x => x.getState_Designator() === des);
  const pins = await C.getAllPinsByPrimitiveId(c.getState_PrimitiveId());
  for (const pn of pins) {
    const num = pn.getState_PinNumber();
    const net = mp[num];
    if (!net) throw Error('Unmapped pin ' + des + '-' + num);
    const x = Math.round(pn.getState_X());
    const y = Math.round(pn.getState_Y());
    const r = pn.getState_Rotation();
    const len = 20;
    const dx = r === 0 ? len : r === 180 ? -len : 0;
    const dy = r === 90 ? len : r === 270 ? -len : 0;
    const w = await W.create([x, y, x + dx, y + dy], net);
    if (!w) throw Error('Wire failed ' + des + '-' + num);
    wired++;
  }
}

const saved = await D.save();
const drc = await eda.sch_Drc.check(true, false, true);

// Export fresh Protel2 netlist & BOM
const netlist = await eda.sch_Netlist.getNetlist('Protel2').catch(() => null);
const bomFile = await eda.sch_ManufactureData.getBomFile('robot-BOM.csv', 'csv').catch(() => null);
const bomCsv = bomFile ? await bomFile.text() : null;

await eda.dmt_EditorControl.openDocument('${PCB_ID}');
return { deletedWires: delW.length, wired, saved, drc, netlist, bomCsv };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('MIC1B FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
const v = r.value;
if (v?.netlist) fs.writeFileSync(path.resolve('designs/TideBot/robot.net'), v.netlist, 'utf8');
if (v?.bomCsv) fs.writeFileSync(path.resolve('designs/TideBot/robot-BOM.csv'), v.bomCsv, 'utf8');
const summary = { ...v };
delete summary.netlist;
delete summary.bomCsv;
fs.writeFileSync(path.join(OUT_DIR, 'mic1b-drc.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));

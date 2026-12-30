import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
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
const openPage = async (id) => {
  const t = await eda.dmt_EditorControl.openDocument(id);
  await eda.dmt_EditorControl.waitForDocumentReady(t || id, 15000);
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== id) throw Error('Failed to open ' + id);
};

// --- 1. Page 02: U1-6 (IO6 / ADC1_CH5) -> MIC_ADC ---
await openPage('${SCH_P2}');
const u1 = (await C.getAll()).find(c => c.getState_Designator() === 'U1');
if (!u1) throw Error('U1 missing on Page 02');
const u1Pins = await C.getAllPinsByPrimitiveId(u1.getState_PrimitiveId());
const io6 = u1Pins.find(p => p.getState_PinNumber() === '6');
if (!io6) throw Error('U1-6 missing');
await eda.sch_PrimitivePin.modify(io6, { noConnected: false });
const x6 = io6.getState_X(), y6 = io6.getState_Y();
const w6 = await W.create([x6, y6, x6 - 60, y6], 'MIC_ADC');
if (!w6) throw Error('MIC_ADC wire failed on Page 02');
const p2Saved = await D.save();

// --- 2. Page 03: Fetch LCSC parts & place 11 easy-solder mic preamp parts ---
await openPage('${SCH_P3}');
const lcscIds = ['C492401', 'C7972', 'C4190', 'C15849', 'C25803', 'C14858', 'C14663'];
const fetched = await eda.lib_Device.getByLcscIds(lcscIds, undefined, true);
const byLcsc = {};
for (const d of (Array.isArray(fetched) ? fetched : [])) {
  const sid = String(d.supplierId || d.otherProperty?.['Supplier Part'] || '');
  if (sid) byLcsc[sid] = d;
}
// Match by index fallback if EasyEDA doesn't populate supplierId directly
const nameMap = {
  C492401: /PZ254V-11-02P/i,
  C7972: /LMV321/i,
  C4190: /0603WAF2201/i,
  C15849: /CL10A105/i,
  C25803: /0603WAF1003/i,
  C14858: /CL10C101/i,
  C14663: /CC0603KRX7R9BB104/i,
};
for (const id of lcscIds) {
  if (!byLcsc[id]) {
    const hit = (Array.isArray(fetched) ? fetched : []).find(d => nameMap[id].test(String(d.name || '')));
    if (hit) byLcsc[id] = hit;
  }
}
const missing = lcscIds.filter(id => !byLcsc[id]);
if (missing.length) return { ok: false, stage: 'fetch_lcsc', missing, names: (fetched || []).map(x => x.name) };

const placedExisting = (await C.getAll()).map(c => c.getState_Designator()).filter(Boolean);
const parts = [
  { des: 'J5',  lcsc: 'C492401', x: 150, y: 175, rot: 0 },
  { des: 'U5',  lcsc: 'C7972',   x: 415, y: 165, rot: 0 },
  { des: 'R14', lcsc: 'C4190',   x: 230, y: 210, rot: 0 },
  { des: 'C16', lcsc: 'C15849',  x: 240, y: 160, rot: 0 },
  { des: 'R15', lcsc: 'C4190',   x: 315, y: 160, rot: 0 },
  { des: 'R16', lcsc: 'C25803',  x: 415, y: 225, rot: 0 },
  { des: 'C18', lcsc: 'C14858',  x: 505, y: 225, rot: 0 },
  { des: 'R17', lcsc: 'C25803',  x: 240, y: 105, rot: 0 },
  { des: 'R18', lcsc: 'C25803',  x: 330, y: 105, rot: 0 },
  { des: 'C17', lcsc: 'C14663',  x: 420, y: 105, rot: 0 },
  { des: 'C15', lcsc: 'C14663',  x: 510, y: 105, rot: 0 },
];

const placed = {};
for (const p of parts) {
  if (placedExisting.includes(p.des)) throw Error('Duplicate designator already on Page 03: ' + p.des);
  const dev = byLcsc[p.lcsc];
  const comp = await C.create({ libraryUuid: dev.libraryUuid, uuid: dev.uuid }, p.x, p.y, undefined, p.rot, false, true, true);
  if (!comp) throw Error('Create failed: ' + p.des);
  const pid = comp.getState_PrimitiveId();
  await C.modify(pid, { designator: p.des });
  const pins = await C.getAllPinsByPrimitiveId(pid);
  placed[p.des] = {
    pid,
    pins: pins.map(pn => ({
      num: pn.getState_PinNumber(),
      name: String(pn.getState_PinName() || ''),
      x: pn.getState_X(),
      y: pn.getState_Y(),
      rot: pn.getState_Rotation(),
    })),
  };
}

// Helper: stub wire away from pin by rotation
const stubWire = async (pin, net, len = 32) => {
  const dx = pin.rot === 0 ? len : pin.rot === 180 ? -len : 0;
  const dy = pin.rot === 90 ? len : pin.rot === 270 ? -len : 0;
  const w = await W.create([pin.x, pin.y, pin.x + dx, pin.y + dy], net);
  if (!w) throw Error('Wire failed: ' + net + ' at ' + pin.num);
  return { num: pin.num, name: pin.name, net };
};

// Map U5 (LMV321 SOT-23-5) dynamically by pin name (NEVER guess pin order!)
const wireLog = [];
const u5Map = {};
for (const pn of placed.U5.pins) {
  const n = pn.name.toUpperCase().replace(/\\s+/g, '');
  let net = null;
  if (/^(\\+IN|IN\\+|NON|POS)/.test(n) || n === '+') net = 'MIC_VREF';
  else if (/^(-IN|IN-|INV|NEG)/.test(n) || n === '-') net = 'MIC_INV';
  else if (/^(V\\+|VCC|VDD|VS\\+)$/.test(n)) net = '3V3';
  else if (/^(V-|GND|VSS|VS-)$/.test(n)) net = 'GND';
  else if (/^OUT/.test(n)) net = 'MIC_ADC';
  if (!net) {
    // Save Page 03 without dangling guessing and return pins so we can inspect immediately
    await D.save();
    return { ok: false, stage: 'u5_unmapped_pin', u5Pins: placed.U5.pins, otherPins: placed };
  }
  u5Map[pn.num] = net;
  wireLog.push({ des: 'U5', ...(await stubWire(pn, net, 35)) });
}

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
};
for (const [des, mp] of Object.entries(netMaps)) {
  for (const pn of placed[des].pins) {
    const net = mp[pn.num];
    if (!net) throw Error('Unmapped pin on ' + des + '-' + pn.num);
    wireLog.push({ des, ...(await stubWire(pn, net, 28)) });
  }
}

// Add descriptive section title on Page 03
await eda.sch_PrimitiveText?.create?.(135, 250, '03D / 外接咪头前置放大 (LMV321 · Gain 45.5x -> IO6)', undefined, '#1A5276', undefined, 10, true, false, false, 0).catch(() => null);

const p3Saved = await D.save();
const drc = await eda.sch_Drc.check(true, false, true);

// Export Protel2 netlist & BOM
const netlist = await eda.sch_Netlist.getNetlist('Protel2').catch(() => null);
const bomFile = await eda.sch_ManufactureData.getBomFile('robot-BOM.csv', 'csv').catch(() => null);
const bomCsv = bomFile ? await bomFile.text() : null;

await eda.dmt_EditorControl.openDocument('${PCB_ID}');
return {
  ok: true,
  p2Saved,
  p3Saved,
  io6Pos: { x6, y6 },
  u5Pins: placed.U5.pins,
  u5Map,
  wiredCount: wireLog.length,
  drc,
  hasNetlist: !!netlist,
  netlist,
  bomCsv,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('MIC1 FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
const v = r.value;
if (v?.netlist) fs.writeFileSync(path.resolve('designs/TideBot/robot.net'), v.netlist, 'utf8');
if (v?.bomCsv) fs.writeFileSync(path.resolve('designs/TideBot/robot-BOM.csv'), v.bomCsv, 'utf8');
const summary = { ...v };
delete summary.netlist;
delete summary.bomCsv;
fs.writeFileSync(path.join(OUT_DIR, 'mic1-sch-result.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));

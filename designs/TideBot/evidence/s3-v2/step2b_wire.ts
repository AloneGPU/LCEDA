import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const OUT = path.resolve('designs/TideBot/evidence/s3-v2/step2b-wire.json');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') {
  throw new Error('SAFETY ABORT: wrong project');
}
const C = eda.sch_PrimitiveComponent, W = eda.sch_PrimitiveWire, D = eda.sch_Document;
const pid = (o) => o.getState_PrimitiveId();
const openPage = async (id) => {
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== id) {
    await eda.dmt_EditorControl.openDocument(id);
    await new Promise((r) => setTimeout(r, 400));
  }
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== id) {
    throw new Error('Failed to open page ' + id);
  }
};
const wirePins = async (des, netMap, ncSet = [], stubLen = 50) => {
  const comp = (await C.getAll()).find((c) => c.getState_Designator() === des);
  if (!comp) throw new Error('Missing component ' + des);
  const pins = await C.getAllPinsByPrimitiveId(pid(comp));
  const done = [];
  for (const p of pins) {
    const num = p.getState_PinNumber();
    const x = p.getState_X(), y = p.getState_Y(), r = p.getState_Rotation();
    if (ncSet.includes(num)) {
      const ok = await eda.sch_PrimitivePin.modify(p, { noConnected: true });
      if (!ok) throw new Error('NC failed: ' + des + '-' + num);
      done.push([des + '-' + num, 'NC']);
      continue;
    }
    const net = netMap[num];
    if (!net) throw new Error('Unmapped pin: ' + des + '-' + num);
    const dx = r === 0 ? stubLen : r === 180 ? -stubLen : 0;
    const dy = r === 90 ? stubLen : r === 270 ? -stubLen : 0;
    const w = await W.create([x, y, x + dx, y + dy], net);
    if (!w) throw new Error('Wire failed: ' + des + '-' + num + ' -> ' + net);
    done.push([des + '-' + num, net]);
  }
  return done;
};

// ---------------- Page 01 ----------------
await openPage('a7436190ab6ceadb');
const p1Res = [
  ...(await wirePins('D1', { '1': 'D+', '2': 'GND', '3': 'D-', '4': 'D-', '5': 'VBUS', '6': 'D+' }, [], 45)),
  ...(await wirePins('U2', { '1': 'VIN5', '2': 'GND', '3': 'SW', '4': 'VIN5', '5': 'FB_3V3' }, [], 50)),
  ...(await wirePins('L1', { '1': 'SW', '2': '3V3' }, [], 45)),
  ...(await wirePins('R12', { '1': '3V3', '2': 'FB_3V3' }, [], 45)),
  ...(await wirePins('R13', { '1': 'FB_3V3', '2': 'GND' }, [], 45)),
];
// Update descriptive label on Page 01
await eda.sch_PrimitiveText.modify('b39f8220171a2254', {
  content: 'SY8089AAAC 5V->3.33V (R12=100k, R13=22k) | L1 2.2uH | D1 USBLC6-2SC6 ESD',
}).catch(() => {});
const p1Save = await D.save();

// ---------------- Page 03 ----------------
await openPage('69aa70f87fdf9157');
const p3Res = [
  ...(await wirePins(
    'U3',
    {
      '1': 'GND',      // SDO/SA0 -> GND => I2C addr 0x18
      '2': 'I2C_SDA',  // SDx
      '3': '3V3',      // VDDIO
      '4': 'GND',      // Datasheet mandates Pin 4 -> GND in ALL modes!
      '7': '3V3',      // VDD
      '8': 'GND',      // GNDIO
      '9': 'GND',      // GND
      '10': '3V3',     // CS -> 3V3 (I2C mode)
      '12': 'I2C_SCL', // SCx
    },
    ['5', '6', '11'], // INT1, INT2, NC
    60
  )),
  ...(await wirePins(
    'J2',
    {
      '1': 'GND',      // GND
      '2': '3V3',      // VCC
      '3': 'SPI_SCK',  // SCL (SPI clock)
      '4': 'SPI_MOSI', // SDA (SPI data)
      '5': 'LCD_RST',  // RES
      '6': 'LCD_DC',   // DC
      '7': 'LCD_CS',   // CS
      '8': 'LCD_BLK',  // BLK -> U1-12 (GPIO8)
    },
    [],
    70
  )),
];
const p3Save = await D.save();

// Run strict native schematic ERC
const drc = await eda.sch_Drc.check(true, false, true);
const netlist = await eda.sch_Netlist.getNetlist('Protel2');
return {
  p1Wired: p1Res.length,
  p1Save,
  p3Wired: p3Res.length,
  p3Save,
  drc,
  netlist,
  p1Res,
  p3Res,
};
`;

const res = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!res.ok) {
  console.error('STEP 2B FAILED:', JSON.stringify(res, null, 2));
  process.exit(1);
}
fs.writeFileSync(OUT, JSON.stringify({
  p1Wired: res.value.p1Wired,
  p1Save: res.value.p1Save,
  p3Wired: res.value.p3Wired,
  p3Save: res.value.p3Save,
  drc: res.value.drc,
  p1Res: res.value.p1Res,
  p3Res: res.value.p3Res,
}, null, 2), 'utf8');
fs.writeFileSync(path.resolve('designs/TideBot/evidence/s3-v2/audit.json'), JSON.stringify({ ok: true, value: { drc: res.value.drc, net: res.value.netlist } }, null, 2), 'utf8');
fs.writeFileSync(path.resolve('designs/TideBot/robot.net'), String(res.value.netlist || '').replace(/\r/g, ''), 'utf8');

console.log('STEP 2B OK!');
console.log('P1 wired:', res.value.p1Wired, 'saved:', res.value.p1Save);
console.log('P3 wired:', res.value.p3Wired, 'saved:', res.value.p3Save);
console.log('STRICT ERC DRC:', JSON.stringify(res.value.drc));
console.log('NETLIST LEN:', String(res.value.netlist || '').length);

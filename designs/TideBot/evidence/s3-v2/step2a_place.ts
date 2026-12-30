import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const OUT = path.resolve('designs/TideBot/evidence/s3-v2/step2a-pins.json');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') {
  throw new Error('SAFETY ABORT: wrong project ' + JSON.stringify(proj));
}
const C = eda.sch_PrimitiveComponent, W = eda.sch_PrimitiveWire, D = eda.sch_Document;
const pid = (o) => o.getState_PrimitiveId();
const openPage = async (id) => {
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== id) {
    await eda.dmt_EditorControl.openDocument(id);
    await new Promise((r) => setTimeout(r, 400));
  }
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== id) {
    throw new Error('Failed to switch to page ' + id);
  }
};
const readPins = async (comp) => {
  const pins = await C.getAllPinsByPrimitiveId(pid(comp));
  return (pins || []).map((p) => ({
    num: p.getState_PinNumber(),
    name: p.getState_PinName(),
    x: p.getState_X(),
    y: p.getState_Y(),
    rot: p.getState_Rotation(),
    nc: typeof p.getState_NoConnected === 'function' ? p.getState_NoConnected() : false,
  }));
};
const removeCompsAndWires = async (designators) => {
  const comps = await C.getAll();
  const targets = comps.filter((c) => designators.includes(c.getState_Designator()));
  const endKeys = new Set();
  for (const t of targets) {
    for (const p of await readPins(t)) endKeys.add(p.x + ',' + p.y);
  }
  const wires = (await W.getAll()).filter((w) => {
    const l = w.getState_Line();
    return endKeys.has(l[0] + ',' + l[1]) || endKeys.has(l[l.length - 2] + ',' + l[l.length - 1]);
  });
  for (const w of wires) await W.delete(pid(w));
  for (const t of targets) await C.delete(pid(t));
  return { deletedComps: targets.map((t) => t.getState_Designator()), deletedWires: wires.length };
};

const LIB = '0819f05c4eef4c71ace90d822a990e87';
const DEV = {
  SY8089: '8cfd65b3cdf844cdadfefd57318dcba1',
  USBLC6: '1e5e214711544da8ba71fb2137ae703f',
  SC7A20H: '4f0fa9fd5627444bbc2ec53e02f4b9fc',
  R100K: '40ff282b3d594c33b798d1707d8406cb',
  R22K: 'dae1a5d4e3554561babbb6745e7d62d9',
  L2U2: '9323e47d05fd4e18b363f349a15f74da',
};

const place = async (des, uuid, x, y, rot = 0) => {
  const c = await C.create({ uuid, libraryUuid: LIB }, x, y, '', rot, false, true, true);
  if (!c) throw new Error('create failed: ' + des);
  await C.modify(pid(c), { designator: des });
  return { des, x, y, pins: await readPins(c) };
};

// ---------------- Page 01: USB ESD + SY8089 + L1(2.2uH) + R12/R13 ----------------
await openPage('a7436190ab6ceadb');
const p1Del = await removeCompsAndWires(['U2', 'C1', 'L1']);
const p1Placed = [
  await place('D1', DEV.USBLC6, 400, 490),
  await place('U2', DEV.SY8089, 720, 540),
  await place('L1', DEV.L2U2, 970, 540),
  await place('R12', DEV.R100K, 760, 640),
  await place('R13', DEV.R22K, 970, 640),
];
const p1Texts = [];
for (const t of (await eda.sch_PrimitiveText.getAll()) || []) {
  const ct = typeof t.getState_Content === 'function' ? t.getState_Content() : '';
  if (/3\.9uH|L1|01B/.test(ct)) p1Texts.push({ id: pid(t), content: ct });
}
const p1Save = await D.save();

// ---------------- Page 02: Wire U1-12 (IO8) -> LCD_BLK ----------------
await openPage('7c9aa9e8017da5ee');
const u1 = (await C.getAll()).find((c) => c.getState_Designator() === 'U1');
if (!u1 || u1.getState_SupplierId() !== 'C2913202') throw new Error('U1 mismatch');
const u1PinsRaw = await C.getAllPinsByPrimitiveId(pid(u1));
const io8 = u1PinsRaw.find((p) => p.getState_PinNumber() === '12');
if (!io8) throw new Error('U1-12 not found');
const io8x = io8.getState_X(), io8y = io8.getState_Y(), io8r = io8.getState_Rotation();
const existingWiresP2 = await W.getAll();
const alreadyWired = existingWiresP2.some((w) => {
  const l = w.getState_Line();
  return (l[0] === io8x && l[1] === io8y) || (l[l.length - 2] === io8x && l[l.length - 1] === io8y);
});
let p2Wired = null;
if (!alreadyWired) {
  await eda.sch_PrimitivePin.modify(io8, { noConnected: false });
  const stubEndX = io8x + (io8r === 0 ? 80 : io8r === 180 ? -80 : 0);
  const stubEndY = io8y - (io8r === 270 ? 85 : 0);
  const w = await W.create([io8x, io8y, stubEndX, stubEndY], 'LCD_BLK');
  if (!w) throw new Error('Failed to wire U1-12 LCD_BLK');
  p2Wired = [io8x, io8y, stubEndX, stubEndY];
}
const p2Save = await D.save();

// ---------------- Page 03: Replace U3 (SC7A20HTR) & strip old J2 wires ----------------
await openPage('69aa70f87fdf9157');
const p3DelU3 = await removeCompsAndWires(['U3']);
const j2 = (await C.getAll()).find((c) => c.getState_Designator() === 'J2');
if (!j2) throw new Error('J2 not found');
const j2Pins = await readPins(j2);
const j2EndKeys = new Set(j2Pins.map((p) => p.x + ',' + p.y));
const j2Wires = (await W.getAll()).filter((w) => {
  const l = w.getState_Line();
  return j2EndKeys.has(l[0] + ',' + l[1]) || j2EndKeys.has(l[l.length - 2] + ',' + l[l.length - 1]);
});
for (const w of j2Wires) await W.delete(pid(w));
const newU3 = await place('U3', DEV.SC7A20H, 310, 500);
const p3Save = await D.save();

return {
  p1: { deleted: p1Del, placed: p1Placed, texts: p1Texts, saved: p1Save },
  p2: { io8: { x: io8x, y: io8y, rot: io8r }, alreadyWired, wired: p2Wired, saved: p2Save },
  p3: { deletedU3: p3DelU3, deletedJ2Wires: j2Wires.length, u3: newU3, j2Pins, saved: p3Save },
};
`;

const res = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!res.ok) {
  console.error('STEP 2A FAILED:', JSON.stringify(res, null, 2));
  process.exit(1);
}
fs.writeFileSync(OUT, JSON.stringify(res.value, null, 2), 'utf8');
console.log('STEP 2A OK! Summary written to', OUT);
console.log('P1 placed:', res.value.p1.placed.map((c: { des: string; pins: unknown[] }) => `${c.des}(${c.pins.length}p)`));
console.log('P1 texts:', res.value.p1.texts);
console.log('P2 io8:', res.value.p2);
console.log('P3 u3 pins:', res.value.p3.u3.pins);
console.log('P3 j2 pins:', res.value.p3.j2Pins);

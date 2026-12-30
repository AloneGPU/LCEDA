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
const SYS_LIB = '0819f05c4eef4c71ace90d822a990e87';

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
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== id) {
    throw Error('Failed to open ' + id);
  }
};

const drawFrame = async (x, y, w, h, title) => {
  let rectOk = false;
  if (R?.create) {
    try {
      const r = await R.create(x, y, w, h, 0, '#1A5276', 1);
      rectOk = !!r;
    } catch {
      try {
        const r = await R.create(x, y, w, h);
        rectOk = !!r;
      } catch {}
    }
  }
  let textOk = false;
  if (T?.create) {
    try {
      const t = await T.create(x + 20, y - 17, title, undefined, '#1A5276', undefined, 10, true, false, false, 0);
      textOk = !!t;
    } catch {}
  }
  return { rectOk, textOk };
};

const snap5 = (v) => Math.round(v / 5) * 5;

const stubWire = async (pin, net, len = 20) => {
  const x = snap5(pin.x);
  const y = snap5(pin.y);
  const r = ((Math.round(pin.rot) % 360) + 360) % 360;
  const dx = r === 0 ? len : r === 180 ? -len : 0;
  const dy = r === 90 ? len : r === 270 ? -len : 0;
  if (dx === 0 && dy === 0) throw Error('Unexpected pin rotation ' + r + ' for ' + net);
  const w = await W.create([x, y, x + dx, y + dy], net);
  if (!w) throw Error('Wire failed: ' + net + ' at pin ' + pin.num);
  return { num: pin.num, name: pin.name, net };
};

const placeDev = async (des, uuid, lib, x, y, rot = 0) => {
  const existing = (await C.getAll()).find(c => c.getState_Designator() === des);
  if (existing) throw Error('Duplicate designator already on page: ' + des);
  const comp = await C.create({ libraryUuid: lib, uuid }, x, y, undefined, rot, false, true, true);
  if (!comp) throw Error('Create failed: ' + des + ' (' + uuid + ')');
  const pid = comp.getState_PrimitiveId();
  await C.modify(pid, { designator: des });
  const pins = await C.getAllPinsByPrimitiveId(pid);
  return {
    des,
    pid,
    pins: pins.map(pn => ({
      num: String(pn.getState_PinNumber() || ''),
      name: String(pn.getState_PinName() || ''),
      x: pn.getState_X(),
      y: pn.getState_Y(),
      rot: pn.getState_Rotation(),
      pid: pn.getState_PrimitiveId(),
    })),
  };
};

// Fetch C131337 (J6 PH2.0-2P) & C14663 (100nF 0603) explicitly from EasyEDA library
const extraFetched = await eda.lib_Device.getByLcscIds(['C131337', 'C14663'], undefined, true);
const extraList = Array.isArray(extraFetched) ? extraFetched : [];
const findDev = (rx, fallbackUuid) => {
  const hit = extraList.find(d => rx.test(String(d.name || '')));
  if (hit) return { uuid: hit.uuid, lib: hit.libraryUuid || '${SYS_LIB}', name: hit.name };
  if (fallbackUuid) return { uuid: fallbackUuid, lib: '${SYS_LIB}', name: 'fallback' };
  return null;
};

const J6_DEV = findDev(/B2B-PH-K/i, 'b5207ff55eaf4225b6e0c3e9f7accd93');
const C100N_DEV = findDev(/CC0603.*104|CL10B104|0603.*104/i, null);
if (!J6_DEV || !C100N_DEV) {
  return { ok: false, stage: 'fetch_extra', extraNames: extraList.map(d => ({ name: d.name, uuid: d.uuid, lib: d.libraryUuid })) };
}

const DEVS = {
  U6:  { uuid: '3678ab745f184a8683467dca58a55b74', lib: '${SYS_LIB}' }, // TP4054-42-SOT25R C32574
  Q1:  { uuid: 'be56508f80684877b262e15e4d50e175', lib: '${SYS_LIB}' }, // AO3401A_C15127 C15127
  D2:  { uuid: 'a926913d8d4b4b0cae2a53a172310499', lib: '${SYS_LIB}' }, // B5819W SL C8598
  J6:  J6_DEV,                                                           // B2B-PH-K-S(LF)(SN) C131337
  LED1:{ uuid: '044668f4d8a64015bfbf32f95a0f5c4c', lib: '${SYS_LIB}' }, // KT-0603R C2286
  U7:  { uuid: '325695eb60964188af26323ab2a1a9ff', lib: '${SYS_LIB}' }, // CH340N C2977777
  J7:  { uuid: 'a8ab073886ea4fd18b9f67493056e243', lib: '${SYS_LIB}' }, // PZ254V-11-04P C492403
  R1K: { uuid: '18db11499a04403ba8c98e2f7a687fbc', lib: '${SYS_LIB}' }, // 0603WAF1001T5E C21190
  R4K7:{ uuid: '0f0661658cdd4f45888ea39caf7e9650', lib: '${SYS_LIB}' }, // 0603WAF4701T5E C23162
  R2K2:{ uuid: '98df714a70bd4b05a6b4009c95d1c8aa', lib: '${SYS_LIB}' }, // 0603WAF2201T5E C4190
  R100K:{ uuid: '40ff282b3d594c33b798d1707d8406cb', lib: '${SYS_LIB}' },// 0603WAF1003T5E C25803
  C10U:{ uuid: 'f0c7df795bfa440791f22a6df319d993', lib: '${SYS_LIB}' }, // CL21A106KAYNNNE C2980800
  C100N: C100N_DEV,                                                      // 100nF 0603 C14663
};

const result = { ok: true, c100nName: C100N_DEV.name, j6Name: J6_DEV.name, p1: {}, p2: {}, p3: {} };

// =========================================================================
// PAGE 01: Re-net U2/C2 VIN5 -> VSYS + Add 01C (TP4054) & 01D (Power Path + BAT_ADC)
// =========================================================================
await openPage('${SCH_P1}');

// Delete ONLY the 3 old VIN5 wires on U2 & C2 (keep F1-2 wire 5a0c7e20737884c2 as VIN5!)
const oldVin5Ids = ['170ba7a31f0798fd', '0faedb3ad7b6c689', '26dbc7c860622ff7'];
const p1Wires = await W.getAll();
const delP1 = [];
for (const wid of oldVin5Ids) {
  if (p1Wires.some(w => w.getState_PrimitiveId() === wid)) {
    await W.delete(wid);
    delP1.push(wid);
  }
}

// Re-wire U2-1 (EN), U2-4 (IN), C2-1 as VSYS
const p1Comps = await C.getAll();
const u2 = p1Comps.find(c => c.getState_Designator() === 'U2');
const c2 = p1Comps.find(c => c.getState_Designator() === 'C2');
const u2Pins = await C.getAllPinsByPrimitiveId(u2.getState_PrimitiveId());
const c2Pins = await C.getAllPinsByPrimitiveId(c2.getState_PrimitiveId());
const p1Rewired = [];
for (const pn of u2Pins) {
  const num = String(pn.getState_PinNumber());
  if (num === '1' || num === '4') {
    p1Rewired.push({ des: 'U2', ...(await stubWire({ num, name: pn.getState_PinName(), x: pn.getState_X(), y: pn.getState_Y(), rot: pn.getState_Rotation() }, 'VSYS', 30)) });
  }
}
for (const pn of c2Pins) {
  const num = String(pn.getState_PinNumber());
  if (num === '1') {
    p1Rewired.push({ des: 'C2', ...(await stubWire({ num, name: pn.getState_PinName(), x: pn.getState_X(), y: pn.getState_Y(), rot: pn.getState_Rotation() }, 'VSYS', 25)) });
  }
}

// Update 01B descriptive note
if (T?.modify) {
  await T.modify('b39f8220171a2254', { content: 'SY8089AAAC VSYS(USB/BAT)->3.33V (R12=100k, R13=22k) | L1 2.2uH | D1 USBLC6-2SC6 ESD' }).catch(() => {});
}

// Draw 01C & 01D bottom frames
const f01c = await drawFrame(60, 195, 535, 175, '01C / LI-ION CHARGER · TP4054 (~210mA)');
const f01d = await drawFrame(610, 195, 490, 175, '01D / POWER PATH (AO3401A) + BAT ADC');

// Place 01C parts (y=120 and y=60, generous >=100 mil spacing)
const p1Placed = {
  J6:   await placeDev('J6',   DEVS.J6.uuid,   DEVS.J6.lib,   125, 120, 0),
  C19:  await placeDev('C19',  DEVS.C10U.uuid, DEVS.C10U.lib, 240, 120, 0),
  U6:   await placeDev('U6',   DEVS.U6.uuid,   DEVS.U6.lib,   375, 115, 0),
  C20:  await placeDev('C20',  DEVS.C10U.uuid, DEVS.C10U.lib, 515, 120, 0),
  R20:  await placeDev('R20',  DEVS.R4K7.uuid, DEVS.R4K7.lib, 240, 55,  0),
  R21:  await placeDev('R21',  DEVS.R2K2.uuid, DEVS.R2K2.lib, 380, 55,  0),
  LED1: await placeDev('LED1', DEVS.LED1.uuid, DEVS.LED1.lib, 515, 55,  0),
  // Place 01D parts
  D2:   await placeDev('D2',   DEVS.D2.uuid,   DEVS.D2.lib,   690, 125, 0),
  Q1:   await placeDev('Q1',   DEVS.Q1.uuid,   DEVS.Q1.lib,   840, 120, 0),
  R19:  await placeDev('R19',  DEVS.R100K.uuid,DEVS.R100K.lib,995, 125, 0),
  R22:  await placeDev('R22',  DEVS.R100K.uuid,DEVS.R100K.lib,695, 55,  0),
  R23:  await placeDev('R23',  DEVS.R100K.uuid,DEVS.R100K.lib,845, 55,  0),
  C21:  await placeDev('C21',  DEVS.C100N.uuid,DEVS.C100N.lib,995, 55,  0),
};

// Dynamic pin inspection & strict mapping for U6, Q1, D2, LED1, J6
const pinSummary = {
  U6: p1Placed.U6.pins.map(({ num, name }) => ({ num, name })),
  Q1: p1Placed.Q1.pins.map(({ num, name }) => ({ num, name })),
  D2: p1Placed.D2.pins.map(({ num, name }) => ({ num, name })),
  LED1: p1Placed.LED1.pins.map(({ num, name }) => ({ num, name })),
  J6: p1Placed.J6.pins.map(({ num, name }) => ({ num, name })),
};

const p1Wired = [];
// U6: TP4054-42-SOT25R
for (const pn of p1Placed.U6.pins) {
  const n = pn.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let net = null;
  if (n.includes('CHRG') || n.includes('CHG')) net = 'CHG_LED';
  else if (n === 'GND' || n === 'VSS') net = 'GND';
  else if (n === 'BAT' || n === 'VBAT') net = 'VBAT';
  else if (n === 'VCC' || n === 'VIN' || n === 'VDD') net = 'VIN5';
  else if (n === 'PROG') net = 'CHG_PROG';
  if (!net) { await D.save(); return { ok: false, stage: 'unmapped_U6', pinSummary }; }
  p1Wired.push({ des: 'U6', ...(await stubWire(pn, net, 20)) });
}
// Q1: AO3401A P-MOSFET — CRITICAL: G->VIN5, S->VSYS, D->VBAT
for (const pn of p1Placed.Q1.pins) {
  const n = pn.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let net = null;
  if (n === 'G' || n === 'GATE') net = 'VIN5';
  else if (n === 'S' || n === 'SOURCE') net = 'VSYS';
  else if (n === 'D' || n === 'DRAIN') net = 'VBAT';
  if (!net) {
    // Abort rather than guessing P-MOSFET orientation!
    await D.save();
    return { ok: false, stage: 'unmapped_Q1', pinSummary };
  }
  p1Wired.push({ des: 'Q1', ...(await stubWire(pn, net, 20)) });
}
// D2: B5819W SL Schottky — A->VIN5, K->VSYS
for (const pn of p1Placed.D2.pins) {
  const n = pn.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let net = null;
  if (n === 'A' || n === 'ANODE' || pn.num === '2') net = 'VIN5';
  else if (n === 'K' || n === 'C' || n === 'CATHODE' || pn.num === '1') net = 'VSYS';
  if (!net) { await D.save(); return { ok: false, stage: 'unmapped_D2', pinSummary }; }
  p1Wired.push({ des: 'D2', ...(await stubWire(pn, net, 20)) });
}
// LED1: KT-0603R — A->CHG_LED_A, K->CHG_LED
for (const pn of p1Placed.LED1.pins) {
  const n = pn.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let net = null;
  if (n === 'A' || n === 'ANODE' || n === 'P' || (pn.num === '2' && !n.includes('K') && !n.includes('C'))) net = 'CHG_LED_A';
  else if (n === 'K' || n === 'C' || n === 'CATHODE' || n === 'N' || (pn.num === '1' && !n.includes('A'))) net = 'CHG_LED';
  if (!net) { await D.save(); return { ok: false, stage: 'unmapped_LED1', pinSummary }; }
  p1Wired.push({ des: 'LED1', ...(await stubWire(pn, net, 20)) });
}
// Remaining 2-pin parts on Page 01
const p1Map = {
  J6:  { '1': 'VBAT',      '2': 'GND' },
  C19: { '1': 'VIN5',      '2': 'GND' },
  C20: { '1': 'VBAT',      '2': 'GND' },
  R20: { '1': 'CHG_PROG',  '2': 'GND' },
  R21: { '1': 'VIN5',      '2': 'CHG_LED_A' },
  R19: { '1': 'VIN5',      '2': 'GND' },
  R22: { '1': 'VBAT',      '2': 'BAT_ADC' },
  R23: { '1': 'BAT_ADC',   '2': 'GND' },
  C21: { '1': 'BAT_ADC',   '2': 'GND' },
};
for (const [des, mp] of Object.entries(p1Map)) {
  for (const pn of p1Placed[des].pins) {
    const net = mp[pn.num];
    if (!net) { await D.save(); return { ok: false, stage: 'unmapped_' + des, pins: p1Placed[des].pins }; }
    p1Wired.push({ des, ...(await stubWire(pn, net, 20)) });
  }
}
const p1Saved = await D.save();
result.p1 = { deletedOldVin5: delP1, rewiredCount: p1Rewired.length, wiredCount: p1Wired.length, f01c, f01d, pinSummary, saved: p1Saved };

// =========================================================================
// PAGE 02: U1-7 (IO7) -> BAT_ADC + Add 02D (CH340N 3.3V + J7 4P header)
// =========================================================================
await openPage('${SCH_P2}');
const u1 = (await C.getAll()).find(c => c.getState_Designator() === 'U1');
const u1Pins = await C.getAllPinsByPrimitiveId(u1.getState_PrimitiveId());
const io7 = u1Pins.find(p => String(p.getState_PinNumber()) === '7');
if (!io7) throw Error('U1-7 missing');
await eda.sch_PrimitivePin.modify(io7, { noConnected: false });
const x7 = snap5(io7.getState_X()), y7 = snap5(io7.getState_Y());
const w7 = await W.create([x7, y7, x7 - 60, y7], 'BAT_ADC');
if (!w7) throw Error('BAT_ADC wire failed on U1-7');

const f02d = await drawFrame(60, 200, 1040, 180, '02D / CH340N UART DEBUG BRIDGE (3.3V · 4P HEADER)');

const p2Placed = {
  U7:  await placeDev('U7',  DEVS.U7.uuid,    DEVS.U7.lib,    280, 105, 0),
  C22: await placeDev('C22', DEVS.C100N.uuid, DEVS.C100N.lib, 490, 105, 0),
  R24: await placeDev('R24', DEVS.R1K.uuid,   DEVS.R1K.lib,   640, 125, 0),
  R25: await placeDev('R25', DEVS.R1K.uuid,   DEVS.R1K.lib,   640, 75,  0),
  J7:  await placeDev('J7',  DEVS.J7.uuid,    DEVS.J7.lib,    890, 105, 0),
};

const u7Summary = p2Placed.U7.pins.map(({ num, name }) => ({ num, name }));
const j7Summary = p2Placed.J7.pins.map(({ num, name }) => ({ num, name }));
const p2Wired = [];

for (const pn of p2Placed.U7.pins) {
  const n = pn.name.toUpperCase().replace(/[^A-Z0-9#+\\-]/g, '');
  if (n.includes('RTS')) {
    await eda.sch_PrimitivePin.modify(pn.pid, { noConnected: true }).catch(async () => {
      await eda.sch_PrimitivePin.modify(pn, { noConnected: true }).catch(() => {});
    });
    p2Wired.push({ des: 'U7', num: pn.num, name: pn.name, net: 'NC' });
    continue;
  }
  let net = null;
  if (n === 'UD+' || n === 'DP' || n === 'D+') net = 'CH340_DP';
  else if (n === 'UD-' || n === 'DM' || n === 'D-') net = 'CH340_DM';
  else if (n === 'GND' || n === 'VSS') net = 'GND';
  else if (n === 'VCC' || n === 'VDD' || n === 'V3') net = '3V3';
  else if (n === 'TXD' || n === 'TX') net = 'CH340_TXD';
  else if (n === 'RXD' || n === 'RX') net = 'CH340_RXD';
  if (!net) { await D.save(); return { ok: false, stage: 'unmapped_U7', u7Summary }; }
  p2Wired.push({ des: 'U7', ...(await stubWire(pn, net, 20)) });
}

const p2Map = {
  C22: { '1': '3V3',       '2': 'GND' },
  R24: { '1': 'CH340_TXD', '2': 'UART_RX' },
  R25: { '1': 'CH340_RXD', '2': 'UART_TX' },
  J7:  { '1': 'GND',       '2': 'CH340_DM', '3': 'CH340_DP', '4': 'VBUS' },
};
for (const [des, mp] of Object.entries(p2Map)) {
  for (const pn of p2Placed[des].pins) {
    const net = mp[pn.num];
    if (!net) { await D.save(); return { ok: false, stage: 'unmapped_' + des, pins: p2Placed[des].pins }; }
    p2Wired.push({ des, ...(await stubWire(pn, net, 20)) });
  }
}
const p2Saved = await D.save();
result.p2 = { io7Pos: { x7, y7 }, f02d, u7Summary, j7Summary, wiredCount: p2Wired.length, saved: p2Saved };

// =========================================================================
// PAGE 03: Tidy 03D mic preamp into dedicated bottom frame (zero overlap!)
// =========================================================================
await openPage('${SCH_P3}');
if (T?.delete) await T.delete('26e18fe4c357dcc9').catch(() => {});

// Delete ONLY wires connected to the 11 03D parts (bbox x < 640 && y < 260)
const p3Wires = await W.getAll();
const delP3 = [];
for (const w of p3Wires) {
  const line = w.getState_Line();
  let isMic = true;
  for (let i = 0; i < line.length; i += 2) {
    if (!(line[i] < 640 && line[i + 1] < 260)) { isMic = false; break; }
  }
  if (isMic) {
    await W.delete(w.getState_PrimitiveId());
    delP3.push(w.getState_PrimitiveId());
  }
}

const f03d = await drawFrame(60, 195, 1040, 175, '03D / MIC PREAMP (LMV321 · Gain 45.5x -> IO6)');
const NEW_03D = {
  // Row 1 (y=125): Signal chain J5 -> R14/C16 -> R15 -> U5 -> R16/C18
  J5:  { x: 145, y: 120, rot: 0 },
  R14: { x: 295, y: 130, rot: 0 },
  C16: { x: 435, y: 130, rot: 0 },
  R15: { x: 575, y: 130, rot: 0 },
  U5:  { x: 750, y: 115, rot: 0 },
  R16: { x: 940, y: 130, rot: 0 },
  // Row 2 (y=60): Bias / VREF divider & decoupling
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
    await stubWire({ num, name: pn.getState_PinName(), x: pn.getState_X(), y: pn.getState_Y(), rot: pn.getState_Rotation() }, net, 20);
    p3Wired++;
  }
}
const p3Saved = await D.save();
result.p3 = { deletedOldWires: delP3.length, f03d, wiredCount: p3Wired, saved: p3Saved };

// =========================================================================
// DRC & EXPORT NETLIST + BOM
// =========================================================================
const drc = await eda.sch_Drc.check(true, false, true);
const netlist = await eda.sch_Netlist.getNetlist('Protel2').catch(() => null);
const bomFile = await eda.sch_ManufactureData.getBomFile('robot-BOM.csv', 'csv').catch(() => null);
const bomCsv = bomFile ? await bomFile.text() : null;

await eda.dmt_EditorControl.openDocument('${PCB_ID}');
return { ...result, drc, netlist, bomCsv };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 180_000 });
if (!r.ok) {
  console.error('BAT1 FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
const v = r.value;
if (!v?.ok) {
  console.error('BAT1 ABORTED EARLY:', JSON.stringify(v, null, 2));
  process.exit(2);
}
if (v.netlist) fs.writeFileSync(path.resolve('designs/TideBot/robot.net'), v.netlist, 'utf8');
if (v.bomCsv) fs.writeFileSync(path.resolve('designs/TideBot/robot-BOM.csv'), v.bomCsv, 'utf8');

// Parse Protel2 netlist and verify part count + critical nets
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
  return { nets };
}
const parsed = v.netlist ? parseProtel2(v.netlist) : { nets: {} };

// Also count parts via regex over component blocks `[ \n <DES> \n`
const partMatches = (v.netlist || '').match(/\[\r?\n([^\r\n]+)/g) || [];
const desList = partMatches.map((m: string) => m.replace(/^\[\r?\n/, '').trim());

const checkNets = ['VIN5','VSYS','VBAT','BAT_ADC','CHG_PROG','CHG_LED','CHG_LED_A','CH340_DP','CH340_DM','CH340_TXD','CH340_RXD','UART_TX','UART_RX','VBUS','3V3','MIC_ADC'];
const netReport: Record<string, string[]> = {};
for (const n of checkNets) netReport[n] = parsed.nets[n] || [];

const summary = {
  ok: true,
  c100nName: v.c100nName,
  j6Name: v.j6Name,
  p1: v.p1,
  p2: v.p2,
  p3: v.p3,
  drc: v.drc,
  totalParts: desList.length,
  totalNets: Object.keys(parsed.nets).length,
  netReport,
};
fs.writeFileSync(path.join(OUT_DIR, 'bat1-sch-result.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));

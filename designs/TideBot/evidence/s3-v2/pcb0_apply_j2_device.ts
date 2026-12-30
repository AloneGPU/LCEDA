import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PERS_LIB = '511284459eea43799a7167b93da981ce';
const NEW_FP_UUID = '54ef98daecda443ea9b94b7f10735dc3';
const NEW_DEV_UUID = '47796ff8dfd44c5292c5574a89f898b7';
const NEW_SYM_UUID = 'd142f506ce7948abaa4e30301487ca7e';
const SCH_P3 = '69aa70f87fdf9157';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');

// 1. Open new personal-lib symbol & populate exact 8-pin geometry matching Header-Female-2.54_1x8
const symTab = await eda.lib_Symbol.openInEditor('${NEW_SYM_UUID}', '${PERS_LIB}');
await new Promise(r => setTimeout(r, 1200));
const symDoc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (symDoc?.uuid !== '${NEW_SYM_UUID}') {
  return { ok: false, stage: 'sym_not_open', symDoc };
}

// Clear any existing primitives in NEW_SYM_UUID
const oldPins = await eda.sch_PrimitivePin?.getAll?.().catch(() => []) || [];
for (const p of oldPins) await eda.sch_PrimitivePin.delete(p.getState_PrimitiveId()).catch(() => {});
const oldRects = await eda.sch_PrimitiveRectangle?.getAll?.().catch(() => []) || [];
for (const r of oldRects) await eda.sch_PrimitiveRectangle.delete(r.getState_PrimitiveId()).catch(() => {});

// Exact pin coords relative to J2 origin (760, 600) in SCH:
//   Pin 1..8 at x = -20, y = +35, +25, +15, +5, -5, -15, -25, -35 (note: EasyEDA SCH API flips Y internally!)
// Let's probe pin create signature & Y convention cleanly
const rect = await eda.sch_PrimitiveRectangle?.create?.(-10, 42, 20, 84).catch(e => String(e));
const pinResults = [];
for (let i = 0; i < 8; i++) {
  const num = String(i + 1);
  const py = 35 - i * 10; // pin 1 at +35 (top), pin 8 at -35 (bottom)
  // sch_PrimitivePin.create(x, y, pinNumber, pinName, rotation, pinLength, pinType)
  const p = await eda.sch_PrimitivePin.create(-20, py, num, num, 0, 10, 'Undefined').catch(e => ({ err: String(e?.message || e) }));
  pinResults.push({ num, y: py, ok: !!(p && typeof p === 'object' && !p.err), actualY: p?.getState_Y?.(), actualX: p?.getState_X?.(), err: p?.err });
}
const symSaved = await eda.sch_Document.save();
const symPinCheck = (await eda.sch_PrimitivePin.getAll()).map(p => ({ num: p.getState_PinNumber(), x: p.getState_X(), y: p.getState_Y() }));

// Also verify NEW_DEV has LCSC BOM metadata (Supplier Part C28187, etc.)
const DESC = '1.54in IPS ST7789 240x240 8P (PCB 32.00x43.72mm, Panel 32x33.72mm, AA 27.72x27.72mm, Body 31.52x38.72mm, 4-Phi3.50mm NPTH [pitch 27.00x37.72mm photo-calibrated], Header H=11.30mm)';
const devMod = await eda.lib_Device.modify(
  '${NEW_DEV_UUID}',
  '${PERS_LIB}',
  '2.54-1*8P_LCD154_ST7789',
  undefined,
  {
    symbolType: 2,
    footprintUuid: '${NEW_FP_UUID}',
    footprint: { uuid: '${NEW_FP_UUID}', libraryUuid: '${PERS_LIB}' },
  },
  DESC,
  {
    designator: 'J?',
    addIntoBom: true,
    addIntoPcb: true,
    manufacturer: 'XUNPU',
    manufacturerPart: '2.54-1*8P母环保',
    supplier: 'LCSC',
    supplierPart: 'C28187',
  }
).catch(e => String(e?.message || e));

// Open PCB1 tab so we leave session clean
await eda.dmt_EditorControl.openDocument('${PCB_ID}');
return {
  ok: true,
  rectOk: typeof rect === 'object',
  pinResults,
  symSaved,
  symPinCheck,
  devMod,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb0-sym-result.json'), JSON.stringify(r, null, 2), 'utf8');
console.log(JSON.stringify(r.value ?? r, null, 2));

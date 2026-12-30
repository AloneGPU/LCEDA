import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PERS_LIB = '511284459eea43799a7167b93da981ce';
const SYS_LIB = '0819f05c4eef4c71ace90d822a990e87';
const NEW_FP_UUID = '54ef98daecda443ea9b94b7f10735dc3';
const NEW_DEV_UUID = '47796ff8dfd44c5292c5574a89f898b7';
const NEW_FP_NAME = 'LCD-1.54-IPS-ST7789_32x43.72_8P';
const NEW_DEV_NAME = '2.54-1*8P_LCD154_ST7789';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');

// 1. Open new footprint in editor & confirm documentType === 4
const tab = await eda.lib_Footprint.openInEditor('${NEW_FP_UUID}', '${PERS_LIB}');
await new Promise(r => setTimeout(r, 1500));
const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (active?.documentType !== 4 || active?.uuid !== '${NEW_FP_UUID}') {
  return { ok: false, stage: 'not_in_fp_editor', active };
}

// Clear any existing pads/polylines in this brand-new footprint (safe: NOT original HDR-TH_8P!)
const oldPads = await eda.pcb_PrimitivePad.getAll().catch(() => []);
for (const p of oldPads) await eda.pcb_PrimitivePad.delete(p.getState_PrimitiveId()).catch(() => {});
const oldPolys = await eda.pcb_PrimitivePolyline.getAll().catch(() => []);
for (const p of oldPolys) await eda.pcb_PrimitivePolyline.delete(p.getState_PrimitiveId()).catch(() => {});

// Helper: create 8 TH header pads (Pin 1..8 left->right: -350..+350 mil, y=0)
// Check exact pcb_PrimitivePad.create positional signature:
// (layer, padNumber, x, y, rotation, pad, net, hole, padOffsetX, padOffsetY, padRelativeRotation, metallization, padType, solderMask, pasteMask)
const createdPads = [];
const padErrors = [];
for (let i = 0; i < 8; i++) {
  const num = String(i + 1);
  const px = -350 + i * 100;
  const shape = i === 0 ? ['RECT', 62, 66.929, 0] : ['ELLIPSE', 66.929, 66.929];
  const hole = ['ROUND', 43.308];
  try {
    const p = await eda.pcb_PrimitivePad.create(12, num, px, 0, i === 0 ? 90 : 0, shape, '', hole, 0, 0, 0, true);
    createdPads.push({ num, ok: !!p, id: p?.getState_PrimitiveId?.() });
  } catch (e) {
    padErrors.push({ num, err: String(e?.message || e) });
  }
}

// 4x Phi3.50mm (137.8 mil) NPTH mounting holes (pitch 27.00 x 37.72 mm, photo-calibrated!)
const mountHoles = [
  { num: 'MH1', x: -531.5, y: -19.7 },
  { num: 'MH2', x: 531.5, y: -19.7 },
  { num: 'MH3', x: -531.5, y: -1504.7 },
  { num: 'MH4', x: 531.5, y: -1504.7 },
];
const createdHoles = [];
for (const h of mountHoles) {
  try {
    // metallization = false for NPTH!
    const p = await eda.pcb_PrimitivePad.create(12, h.num, h.x, h.y, 0, ['ELLIPSE', 137.8, 137.8], '', ['ROUND', 137.8], 0, 0, 0, false);
    createdHoles.push({ num: h.num, ok: !!p, plated: p?.getState_Metallization?.() });
  } catch (e) {
    padErrors.push({ num: h.num, err: String(e?.message || e) });
  }
}

// Helper: draw POLY using verified [x0, y0, 'L', x1, y1, ...] format
const drawPoly = async (layerId, width, pts) => {
  const poly = eda.pcb_MathPolygon.createPolygon(pts);
  if (!poly) throw Error('createPolygon failed layer=' + layerId);
  return await eda.pcb_PrimitivePolyline.create('', layerId, poly, width, false);
};
const rectPath = (x0, y0, x1, y1) => [x0, y0, 'L', x1, y0, x1, y1, x0, y1, x0, y0];
const circlePath = (cx, cy, r, segs = 16) => {
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(Number((cx + r * Math.cos(a)).toFixed(1)), Number((cy + r * Math.sin(a)).toFixed(1)));
  }
  return [pts[0], pts[1], 'L', ...pts.slice(2)];
};
const cornerL = (x, y, dx, dy) => [x, y + dy, 'L', x, y, x + dx, y];

let polyOk = 0;
const polyTasks = [
  // Layer 48: Component Shape (PCB 32.00 x 43.72 mm)
  [48, 4, rectPath(-629.9, -1622.8, 629.9, 98.4)],
  // Layer 3: Top Silkscreen (PCB outline + Pin1 bar + 1x8 header frame)
  [3, 6, rectPath(-629.9, -1622.8, 629.9, 98.4)],
  [3, 6, rectPath(-409.5, -47.2, 409.5, 47.2)],
  [3, 10, [-300, 45, 'L', -300, -45]],
  // Layer 9: Top Assembly (Panel 32.00x33.72 + Body 31.52x38.72)
  [9, 4, rectPath(-629.9, -1445.7, 629.9, -118.1)],
  [9, 4, rectPath(-620.5, -1622.8, 620.5, -98.4)],
  // Layer 13: Document (AA 27.72 x 27.72 mm)
  [13, 4, rectPath(-545.7, -1327.6, 545.7, -236.2)],
  // Layer 3: Top Silkscreen (AA corner L marks)
  [3, 6, cornerL(-545.7, -236.2, 80, -80)],
  [3, 6, cornerL(545.7, -236.2, -80, -80)],
  [3, 6, cornerL(-545.7, -1327.6, 80, 80)],
  [3, 6, cornerL(545.7, -1327.6, -80, 80)],
  // Layer 3: Top Silkscreen (4x mounting hole r=2.6mm clearance circles)
  ...mountHoles.map(h => [3, 6, circlePath(h.x, h.y, 102.4, 16)]),
];
for (const [l, w, pts] of polyTasks) {
  if (await drawPoly(l, w, pts)) polyOk++;
}

// Add pin label silkscreen text right below the 8 pads (inside module silkscreen)
const labels = ['GND', 'VCC', 'SCL', 'SDA', 'RES', 'DC', 'CS', 'BLK'];
let textOk = 0;
let textErr = null;
if (eda.pcb_PrimitiveString?.create) {
  for (let i = 0; i < 8; i++) {
    const px = -350 + i * 100;
    const t = await eda.pcb_PrimitiveString.create(3, px, -88, labels[i], undefined, 24, 4, 0, 0, false, false, false, false).catch(e => { textErr = String(e?.message || e); return null; });
    if (t) textOk++;
  }
  const titleT = await eda.pcb_PrimitiveString.create(3, -240, -780, '1.54" IPS 240x240', undefined, 48, 6, 0, 0, false, false, false, false).catch(() => null);
  if (titleT) textOk++;
}

const saved = await eda.pcb_Document.save();
const finalPads = (await eda.pcb_PrimitivePad.getAll()).map(p => ({
  num: p.getState_PadNumber(),
  x: Number(p.getState_X().toFixed(1)),
  y: Number(p.getState_Y().toFixed(1)),
  hole: p.getState_Hole(),
  plated: typeof p.getState_Metallization === 'function' ? p.getState_Metallization() : null,
}));
const finalPolys = (await eda.pcb_PrimitivePolyline.getAll()).length;

// Inspect created device & try binding association
const devBefore = await eda.lib_Device.get('${NEW_DEV_UUID}', '${PERS_LIB}').catch(e => String(e));
const DESC = '1.54in IPS ST7789 240x240 8P (PCB 32.00x43.72mm, Panel 32x33.72mm, AA 27.72x27.72mm, Body 31.52x38.72mm, 4-Phi3.50mm NPTH [pitch 27.00x37.72mm photo-calibrated], Header H=11.30mm)';
const assocTries = [];
const symCopy = await eda.lib_Symbol?.copy?.('89c0f4320e8cb12f', '${SYS_LIB}', '${PERS_LIB}', [], 'Header-Female-2.54_1x8_LCD154').catch(e => ({ err: String(e?.message || e) }));
const symUuidPers = (typeof symCopy === 'string' ? symCopy : symCopy?.uuid) || null;
for (const assoc of [
  {
    symbolType: 2,
    symbolUuid: '89c0f4320e8cb12f',
    symbol: { type: 2, uuid: '89c0f4320e8cb12f', libraryUuid: '${SYS_LIB}' },
    footprintUuid: '${NEW_FP_UUID}',
    footprint: { uuid: '${NEW_FP_UUID}', libraryUuid: '${PERS_LIB}' },
    images: [''],
  },
  ...(symUuidPers ? [{
    symbolType: 2,
    symbolUuid: symUuidPers,
    symbol: { type: 2, uuid: symUuidPers, libraryUuid: '${PERS_LIB}' },
    footprintUuid: '${NEW_FP_UUID}',
    footprint: { uuid: '${NEW_FP_UUID}', libraryUuid: '${PERS_LIB}' },
    images: [''],
  }] : []),
  {
    symbolType: 2,
    footprintUuid: '${NEW_FP_UUID}',
    footprint: { uuid: '${NEW_FP_UUID}', libraryUuid: '${PERS_LIB}' },
  },
]) {
  try {
    const r = await eda.lib_Device.modify('${NEW_DEV_UUID}', '${PERS_LIB}', '${NEW_DEV_NAME}', undefined, assoc, DESC, { designator: 'J?', addIntoBom: true, addIntoPcb: true });
    assocTries.push({ ok: true, assoc, r });
    if (r) break;
  } catch (e) {
    assocTries.push({ ok: false, assoc, err: String(e?.message || e) });
  }
}
const devAfter = await eda.lib_Device.get('${NEW_DEV_UUID}', '${PERS_LIB}').catch(e => String(e));

// Switch back to PCB1 tab
await eda.dmt_EditorControl.openDocument('d5189daa2e8f9f1c');

return {
  ok: true,
  createdPads: createdPads.length,
  createdHoles,
  padErrors,
  polyOk,
  polyTotal: polyTasks.length,
  textOk,
  textErr,
  symCopy,
  saved,
  finalPadCount: finalPads.length,
  finalPads,
  finalPolys,
  devBefore: devBefore && typeof devBefore === 'object' ? { uuid: devBefore.uuid, name: devBefore.name, association: devBefore.association } : devBefore,
  assocTries,
  devAfter: devAfter && typeof devAfter === 'object' ? { uuid: devAfter.uuid, name: devAfter.name, association: devAfter.association } : devAfter,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb0-native-fp-result.json'), JSON.stringify(r, null, 2), 'utf8');
console.log(JSON.stringify(r.value ?? r, null, 2));

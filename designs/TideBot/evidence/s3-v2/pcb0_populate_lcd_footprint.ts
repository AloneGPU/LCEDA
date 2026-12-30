import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PERS_LIB = '511284459eea43799a7167b93da981ce';
const SYS_LIB = '0819f05c4eef4c71ace90d822a990e87';
const SRC_FP_UUID = '382f2e3f457a8df0'; // HDR-TH_8P-P2.54-V-F (READ ONLY!)
const NEW_FP_UUID = '54ef98daecda443ea9b94b7f10735dc3'; // LCD-1.54-IPS-ST7789_32x43.72_8P
const NEW_FP_NAME = 'LCD-1.54-IPS-ST7789_32x43.72_8P';
const NEW_DEV_NAME = '2.54-1*8P_LCD154_ST7789';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');

// Read original source (read-only) and newly created blank footprint source
const origSrc = await eda.lib_Footprint.getDocumentSource('${SRC_FP_UUID}', '${PROJ_UUID}');
const blankSrc = await eda.lib_Footprint.getDocumentSource('${NEW_FP_UUID}', '${PERS_LIB}');

const parseLines = (s) => (s || '').split(/\\r?\\n/).filter(l => l.trim()).map(l => {
  const sep = l.indexOf('||');
  return {
    head: JSON.parse(l.slice(0, sep)),
    body: JSON.parse(l.slice(sep + 2).replace(/\\|$/, '')),
  };
});

const origRows = parseLines(origSrc);
const blankRows = parseLines(blankSrc);

// Keep new footprint's DOCHEAD & META identity (uuid/client/version/source) so EasyEDA accepts updateDocumentSource!
const blankHead = blankRows.find(r => r.head.type === 'DOCHEAD');
const blankMeta = blankRows.find(r => r.head.type === 'META');
const DESC = '1.54in IPS ST7789 240x240 8P (PCB 32.00x43.72mm, Panel 32x33.72mm, AA 27.72x27.72mm, Body 31.52x38.72mm, 4-Phi3.50mm NPTH [pitch 27.00x37.72mm photo-calibrated], Header H=11.30mm)';

let maxTicket = 100;
let maxE = 0;
for (const r of origRows) {
  if (Number(r.head.ticket) > maxTicket) maxTicket = Number(r.head.ticket);
  const m = String(r.head.id || '').match(/^e(\\d+)$/);
  if (m && Number(m[1]) > maxE) maxE = Number(m[1]);
}
const nextTicket = () => ++maxTicket;
const nextE = () => 'e' + (++maxE);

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

// Start building final rows using blank's DOCHEAD/META (fallback to orig with replaced uuid)
const out = [];
for (const r of origRows) {
  if (r.head.type === 'DOCHEAD') {
    const cloned = JSON.parse(JSON.stringify(r));
    cloned.body.uuid = '${NEW_FP_UUID}';
    if (blankHead?.body?.client) cloned.body.client = blankHead.body.client;
    if (blankHead?.body?.version) cloned.body.version = blankHead.body.version;
    cloned.head.ticket = nextTicket();
    out.push(cloned);
    continue;
  }
  if (r.head.type === 'META') {
    const cloned = JSON.parse(JSON.stringify(blankMeta || r));
    cloned.body.title = '${NEW_FP_NAME}';
    cloned.body.description = DESC;
    cloned.body.tags = ['LCD', 'ST7789', '1.54', 'HDR-TH'];
    cloned.head.ticket = nextTicket();
    out.push(cloned);
    continue;
  }
  if (r.head.type === 'ATTR' && r.body.key === 'Footprint') {
    const cloned = JSON.parse(JSON.stringify(r));
    cloned.body.value = '${NEW_FP_NAME}';
    out.push(cloned);
    continue;
  }
  if (r.head.type === 'POLY' && r.body.layerId === 48) continue;
  out.push(JSON.parse(JSON.stringify(r)));
}

// New geometry POLYs (mil)
const newPolys = [
  // Layer 48: Component shape (module PCB 32.00 x 43.72 mm)
  { layerId: 48, width: 4, path: rectPath(-629.9, -1622.8, 629.9, 98.4) },
  // Layer 3: Top Silkscreen (module PCB outline)
  { layerId: 3, width: 6, path: rectPath(-629.9, -1622.8, 629.9, 98.4) },
  // Layer 9: Top Assembly (Panel 32.00 x 33.72 mm)
  { layerId: 9, width: 4, path: rectPath(-629.9, -1445.7, 629.9, -118.1) },
  // Layer 9: Top Assembly (Body 31.52 x 38.72 mm)
  { layerId: 9, width: 4, path: rectPath(-620.5, -1622.8, 620.5, -98.4) },
  // Layer 13: Document (Active Area 27.72 x 27.72 mm)
  { layerId: 13, width: 4, path: rectPath(-545.7, -1327.6, 545.7, -236.2) },
  // Layer 3: Top Silkscreen (AA corner L marks, 80 mil)
  { layerId: 3, width: 6, path: cornerL(-545.7, -236.2, 80, -80) },
  { layerId: 3, width: 6, path: cornerL(545.7, -236.2, -80, -80) },
  { layerId: 3, width: 6, path: cornerL(-545.7, -1327.6, 80, 80) },
  { layerId: 3, width: 6, path: cornerL(545.7, -1327.6, -80, 80) },
];

// 4x Phi3.50mm (137.8 mil) NPTH mounting holes (pitch 27.00 x 37.72 mm, photo-calibrated!)
const mountHoles = [
  { num: 'MH1', x: -531.5, y: -19.7 },
  { num: 'MH2', x: 531.5, y: -19.7 },
  { num: 'MH3', x: -531.5, y: -1504.7 },
  { num: 'MH4', x: 531.5, y: -1504.7 },
];
for (const h of mountHoles) {
  newPolys.push({ layerId: 3, width: 6, path: circlePath(h.x, h.y, 102.4, 16) });
}

const polyRows = newPolys.map(p => ({
  head: { type: 'POLY', ticket: nextTicket(), id: nextE() },
  body: { groupId: 0, netName: '', layerId: p.layerId, width: p.width, path: p.path, locked: false, zIndex: maxE, polyType: 'NORMAL' },
}));
const padRows = mountHoles.map(h => ({
  head: { type: 'PAD', ticket: nextTicket(), id: nextE() },
  body: {
    groupId: 0, netName: '', layerId: 12, num: h.num, centerX: h.x, centerY: h.y, padAngle: 0,
    hole: { holeType: 'ROUND', width: 137.8, height: 137.8 },
    defaultPad: { padType: 'ELLIPSE', width: 137.8, height: 137.8 },
    specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: false, padType: 'NORMAL',
    topSolderExpansion: null, bottomSolderExpansion: null, topPasteExpansion: null, bottomPasteExpansion: null,
    locked: false, zIndex: maxE, connectMode: null, spokeSpace: null, spokeWidth: null, spokeAngle: null, padLen: 0,
  },
}));

const finalRows = [];
let insPoly = false, insPad = false;
for (let i = 0; i < out.length; i++) {
  const row = out[i];
  const nextType = out[i + 1]?.head?.type;
  finalRows.push(row);
  if (row.head.type === 'POLY' && nextType !== 'POLY' && !insPoly) {
    finalRows.push(...polyRows);
    insPoly = true;
  }
  if (row.head.type === 'PAD' && nextType !== 'PAD' && !insPad) {
    finalRows.push(...padRows);
    insPad = true;
  }
}
for (const r of finalRows) {
  if (r.head.type === 'ELE_PLACEHOLDER') r.body.max = maxE + 1;
}

const updatedSrc = finalRows.map(r => JSON.stringify(r.head) + '||' + JSON.stringify(r.body) + '|').join('\\n');
const updateRes = await eda.lib_Footprint.updateDocumentSource('${NEW_FP_UUID}', '${PERS_LIB}', updatedSrc);

// Verify written source
const vSrc = await eda.lib_Footprint.getDocumentSource('${NEW_FP_UUID}', '${PERS_LIB}');
const vRows = parseLines(vSrc);
const vPads = vRows.filter(r => r.head.type === 'PAD').map(r => ({ num: r.body.num, x: r.body.centerX, y: r.body.centerY, plated: r.body.plated, holeW: r.body.hole?.width }));
const vPolys = vRows.filter(r => r.head.type === 'POLY').length;

// Create a brand-new Device in personal lib bound to NEW_FP_UUID + original 1x8P symbol (89c0f4320e8cb12f)
let createdDev = null;
let devErr = null;
try {
  createdDev = await eda.lib_Device.create(
    '${PERS_LIB}',
    '${NEW_DEV_NAME}',
    [],
    {
      symbolType: 2,
      symbolUuid: '89c0f4320e8cb12f',
      symbolLibraryUuid: '${SYS_LIB}',
      footprintUuid: '${NEW_FP_UUID}',
      footprintLibraryUuid: '${PERS_LIB}',
    },
    DESC,
    {
      designator: 'J?',
      addIntoBom: true,
      addIntoPcb: true,
      manufacturer: 'Generic',
      manufacturerPart: '2.54-1*8P_LCD154_ST7789',
      supplier: 'LCSC',
      supplierPart: 'C28187',
    }
  );
} catch (e) {
  devErr = String(e?.message || e);
}

let devInfo = null;
if (createdDev) {
  const duuid = typeof createdDev === 'string' ? createdDev : createdDev.uuid;
  devInfo = await eda.lib_Device.get(duuid, '${PERS_LIB}').catch(e => String(e));
}

return {
  blankHead: blankHead?.body,
  blankPreview: (blankSrc || '').slice(0, 600),
  updateRes,
  vPadCount: vPads.length,
  vPads,
  vPolys,
  createdDev,
  devErr,
  devInfo: devInfo && typeof devInfo === 'object' ? { uuid: devInfo.uuid, name: devInfo.name, association: devInfo.association, property: devInfo.property } : devInfo,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb0-populate-result.json'), JSON.stringify(r, null, 2), 'utf8');
console.log(JSON.stringify(r.value ?? r, null, 2));

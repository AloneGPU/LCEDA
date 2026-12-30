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

// Open new footprint in editor so EasyEDA initializes its live document
const fpTab = await eda.lib_Footprint.openInEditor('${NEW_FP_UUID}', '${PERS_LIB}');
await new Promise(r => setTimeout(r, 1200));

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
const blankHead = blankRows.find(r => r.head.type === 'DOCHEAD');
const blankMeta = blankRows.find(r => r.head.type === 'META');
const DESC = '1.54in IPS ST7789 240x240 8P (PCB 32.00x43.72mm, Panel 32x33.72mm, AA 27.72x27.72mm, Body 31.52x38.72mm, 4-Phi3.50mm NPTH [pitch 27.00x37.72mm photo-calibrated], Header H=11.30mm)';

let maxTicket = 200;
let maxE = 0;
for (const r of [...origRows, ...blankRows]) {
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

// Build final rows preserving blank's DOCHEAD/LAYER/CANVAS identity + orig's 8 TH pads & Pin1 mark & solder layer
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

const newPolys = [
  { layerId: 48, width: 4, path: rectPath(-629.9, -1622.8, 629.9, 98.4) },   // Component shape 32.00x43.72
  { layerId: 3,  width: 6, path: rectPath(-629.9, -1622.8, 629.9, 98.4) },   // Top Silkscreen PCB outline
  { layerId: 9,  width: 4, path: rectPath(-629.9, -1445.7, 629.9, -118.1) }, // Top Assembly Panel 32x33.72
  { layerId: 9,  width: 4, path: rectPath(-620.5, -1622.8, 620.5, -98.4) },  // Top Assembly Body 31.52x38.72
  { layerId: 13, width: 4, path: rectPath(-545.7, -1327.6, 545.7, -236.2) }, // Document AA 27.72x27.72
  { layerId: 3,  width: 6, path: cornerL(-545.7, -236.2, 80, -80) },
  { layerId: 3,  width: 6, path: cornerL(545.7, -236.2, -80, -80) },
  { layerId: 3,  width: 6, path: cornerL(-545.7, -1327.6, 80, 80) },
  { layerId: 3,  width: 6, path: cornerL(545.7, -1327.6, -80, 80) },
];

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
const saveRes = await eda.pcb_Document.save().catch(e => String(e));
await new Promise(r => setTimeout(r, 800));

// Verify written source & live editor pads
const vSrc = await eda.lib_Footprint.getDocumentSource('${NEW_FP_UUID}', '${PERS_LIB}');
const vRows = parseLines(vSrc);
const vPads = vRows.filter(r => r.head.type === 'PAD').map(r => ({ num: r.body.num, x: r.body.centerX, y: r.body.centerY, plated: r.body.plated, holeW: r.body.hole?.width }));
const vPolys = vRows.filter(r => r.head.type === 'POLY').length;
const livePadCount = (await eda.pcb_PrimitivePad.getAll().catch(() => [])).length;

// Close footprint tab & re-open PCB1
await eda.dmt_EditorControl.openDocument('d5189daa2e8f9f1c');

// Test lib_Device.create with detailed error introspection
const devTries = [];
let createdDev = null;
const assocCandidates = [
  { label: 'nested', assoc: { symbolType: 2, symbol: { uuid: '89c0f4320e8cb12f', libraryUuid: '${SYS_LIB}' }, footprint: { uuid: '${NEW_FP_UUID}', libraryUuid: '${PERS_LIB}' } } },
  { label: 'minimal', assoc: { symbolType: 2 } },
];
for (const cand of assocCandidates) {
  try {
    const res = await eda.lib_Device.create(
      '${PERS_LIB}',
      '${NEW_DEV_NAME}',
      [],
      cand.assoc,
      DESC,
      { designator: 'J?', addIntoBom: true, addIntoPcb: true }
    );
    devTries.push({ label: cand.label, ok: true, res });
    if (res) { createdDev = res; break; }
  } catch (e) {
    devTries.push({
      label: cand.label,
      ok: false,
      props: e && typeof e === 'object' ? Object.getOwnPropertyNames(e).reduce((a, k) => { a[k] = e[k]; return a; }, {}) : String(e),
    });
  }
}

return {
  blankRowsCount: blankRows.length,
  blankTypes: [...new Set(blankRows.map(r => r.head.type))],
  updateRes,
  saveRes,
  vPadCount: vPads.length,
  vPads,
  vPolys,
  livePadCount,
  createdDev,
  devTries,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb0-populate-v2.json'), JSON.stringify(r, null, 2), 'utf8');
console.log(JSON.stringify(r.value ?? r, null, 2));

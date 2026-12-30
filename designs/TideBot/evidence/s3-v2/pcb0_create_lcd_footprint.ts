import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PERS_LIB = '511284459eea43799a7167b93da981ce';
const SYS_LIB = '0819f05c4eef4c71ace90d822a990e87';
const SRC_FP_UUID = '382f2e3f457a8df0'; // HDR-TH_8P-P2.54-V-F (DO NOT MODIFY IN PLACE!)
const SRC_DEV_UUID = 'a063b1aea452222e'; // 2.54-1*8P母环保
const NEW_FP_NAME = 'LCD-1.54-IPS-ST7789_32x43.72_8P';
const NEW_DEV_NAME = '2.54-1*8P_LCD154_ST7789';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const step1a = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);

// 1. Copy original 1x8P footprint to a brand-new footprint (NEVER overwrite HDR-TH_8P-P2.54-V-F)
let targetLib = '';
let newFp = null;
const copyErrors = [];
for (const srcLib of ['${PERS_LIB}', '${PROJ_UUID}']) {
  for (const dstLib of ['project', '${PROJ_UUID}', '${PERS_LIB}']) {
    try {
      const res = await eda.lib_Footprint.copy('${SRC_FP_UUID}', srcLib, dstLib, '', '${NEW_FP_NAME}');
      if (res && (typeof res === 'string' || res.uuid)) {
        newFp = res;
        targetLib = dstLib;
        break;
      }
      copyErrors.push({ srcLib, dstLib, res });
    } catch (e) {
      copyErrors.push({ srcLib, dstLib, err: String(e?.message || e) });
    }
  }
  if (newFp) break;
}

if (!newFp) {
  return { ok: false, stage: 'fp_copy', copyErrors };
}
const newFpUuid = typeof newFp === 'string' ? newFp : newFp.uuid;
const actualFpLib = (typeof newFp === 'object' && newFp.libraryUuid) ? newFp.libraryUuid : (targetLib === 'project' ? '${PROJ_UUID}' : targetLib);

// 2. Read raw .efoo source of the NEW copy
const rawSrc = await eda.lib_Footprint.getDocumentSource(newFpUuid, actualFpLib)
  .catch(() => eda.lib_Footprint.getDocumentSource(newFpUuid, targetLib));
if (typeof rawSrc !== 'string' || !rawSrc.includes('HDR-TH_8P-P2.54-V-F')) {
  return { ok: false, stage: 'fp_read_src', newFpUuid, actualFpLib, targetLib, preview: String(rawSrc).slice(0, 400) };
}

// Parse JSON lines (format: {head}||{body}|)
const lines = rawSrc.split(/\\r?\\n/).filter(l => l.trim().length > 0);
const parsed = lines.map(l => {
  const sep = l.indexOf('||');
  const head = JSON.parse(l.slice(0, sep));
  const bodyStr = l.slice(sep + 2).replace(/\\|$/, '');
  const body = JSON.parse(bodyStr);
  return { head, body };
});

// Track max ticket & max e<N> id
let maxTicket = 0;
let maxE = 0;
for (const row of parsed) {
  if (Number(row.head.ticket) > maxTicket) maxTicket = Number(row.head.ticket);
  const m = String(row.head.id || '').match(/^e(\\d+)$/);
  if (m && Number(m[1]) > maxE) maxE = Number(m[1]);
}
const nextTicket = () => ++maxTicket;
const nextE = () => 'e' + (++maxE);

// Helper to build closed rectangle or circle POLY path ([x0,y0,'L',x1,y1,...])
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

const DESC = '1.54in IPS ST7789 240x240 8P (PCB 32.00x43.72mm, Panel 32x33.72mm, AA 27.72x27.72mm, Body 31.52x38.72mm, 4-Phi3.50mm NPTH [pitch 27.00x37.72mm photo-calibrated], Header H=11.30mm)';

// Update META & ATTR Footprint, remove old small silk/shape outlines except pin1 mark & solder layer
const kept = [];
for (const row of parsed) {
  if (row.head.type === 'META') {
    row.body.title = '${NEW_FP_NAME}';
    row.body.description = DESC;
    row.body.tags = ['LCD', 'ST7789', '1.54', 'HDR-TH'];
  } else if (row.head.type === 'ATTR' && row.body.key === 'Footprint') {
    row.body.value = '${NEW_FP_NAME}';
  } else if (row.head.type === 'POLY' && row.body.layerId === 48) {
    // Replace old 2.4x20.72mm component shape with 32.00x43.72mm module outline
    continue;
  }
  kept.push(row);
}

// New POLY additions (mil, 0.0254mm/mil)
// Module PCB 32.00x43.72mm: x=[-629.9, 629.9], y=[-1622.8, 98.4]
const newPolys = [
  // Layer 48 (Component Shape): full module PCB
  { layerId: 48, width: 4, path: rectPath(-629.9, -1622.8, 629.9, 98.4) },
  // Layer 3 (Top Silkscreen): module PCB outline
  { layerId: 3, width: 6, path: rectPath(-629.9, -1622.8, 629.9, 98.4) },
  // Layer 9 (Top Assembly): Panel 32.00x33.72mm
  { layerId: 9, width: 4, path: rectPath(-629.9, -1445.7, 629.9, -118.1) },
  // Layer 9 (Top Assembly): Body 31.52x38.72mm
  { layerId: 9, width: 4, path: rectPath(-620.5, -1622.8, 620.5, -98.4) },
  // Layer 13 (Document): Active Area 27.72x27.72mm
  { layerId: 13, width: 4, path: rectPath(-545.7, -1327.6, 545.7, -236.2) },
  // Layer 3 (Top Silkscreen): AA 27.72x27.72mm corner L marks (80 mil legs)
  { layerId: 3, width: 6, path: cornerL(-545.7, -236.2, 80, -80) },
  { layerId: 3, width: 6, path: cornerL(545.7, -236.2, -80, -80) },
  { layerId: 3, width: 6, path: cornerL(-545.7, -1327.6, 80, 80) },
  { layerId: 3, width: 6, path: cornerL(545.7, -1327.6, -80, 80) },
];

// 4x Phi3.50mm (137.8 mil) NPTH mounting holes + r=2.6mm (102.4 mil) silkscreen clearance circles
const mountHoles = [
  { num: 'MH1', x: -531.5, y: -19.7 },
  { num: 'MH2', x: 531.5, y: -19.7 },
  { num: 'MH3', x: -531.5, y: -1504.7 },
  { num: 'MH4', x: 531.5, y: -1504.7 },
];
for (const h of mountHoles) {
  newPolys.push({ layerId: 3, width: 6, path: circlePath(h.x, h.y, 102.4, 16) });
}

const polyRows = newPolys.map(p => {
  const id = nextE();
  return {
    head: { type: 'POLY', ticket: nextTicket(), id },
    body: { groupId: 0, netName: '', layerId: p.layerId, width: p.width, path: p.path, locked: false, zIndex: maxE, polyType: 'NORMAL' },
  };
});

const padRows = mountHoles.map(h => {
  const id = nextE();
  return {
    head: { type: 'PAD', ticket: nextTicket(), id },
    body: {
      groupId: 0,
      netName: '',
      layerId: 12,
      num: h.num,
      centerX: h.x,
      centerY: h.y,
      padAngle: 0,
      hole: { holeType: 'ROUND', width: 137.8, height: 137.8 },
      defaultPad: { padType: 'ELLIPSE', width: 137.8, height: 137.8 },
      specialPad: [],
      padOffsetX: 0,
      padOffsetY: 0,
      relativeAngle: 0,
      plated: false,
      padType: 'NORMAL',
      topSolderExpansion: null,
      bottomSolderExpansion: null,
      topPasteExpansion: null,
      bottomPasteExpansion: null,
      locked: false,
      zIndex: maxE,
      connectMode: null,
      spokeSpace: null,
      spokeWidth: null,
      spokeAngle: null,
      padLen: 0,
    },
  };
});

// Insert polyRows right after existing POLY block, and padRows right after existing PAD block
const out = [];
let insertedPolys = false, insertedPads = false;
for (let i = 0; i < kept.length; i++) {
  const row = kept[i];
  const nextType = kept[i + 1]?.head?.type;
  out.push(row);
  if (row.head.type === 'POLY' && nextType !== 'POLY' && !insertedPolys) {
    out.push(...polyRows);
    insertedPolys = true;
  }
  if (row.head.type === 'PAD' && nextType !== 'PAD' && !insertedPads) {
    out.push(...padRows);
    insertedPads = true;
  }
}

// Update ELE_PLACEHOLDER max values
for (const row of out) {
  if (row.head.type === 'ELE_PLACEHOLDER') {
    row.body.max = maxE + 1;
  }
}

const updatedSrc = out.map(r => JSON.stringify(r.head) + '||' + JSON.stringify(r.body) + '|').join('\\n');

// Write back footprint source
let updateRes = null;
try {
  updateRes = await eda.lib_Footprint.updateDocumentSource(newFpUuid, actualFpLib, updatedSrc);
} catch (e) {
  try {
    updateRes = await eda.lib_Footprint.updateDocumentSource(newFpUuid, targetLib, updatedSrc);
  } catch (e2) {
    return { ok: false, stage: 'fp_update_src', err1: String(e?.message || e), err2: String(e2?.message || e2), newFpUuid, actualFpLib };
  }
}

// Also update metadata description
await eda.lib_Footprint.modify(newFpUuid, actualFpLib, '${NEW_FP_NAME}', ['HDR-TH'], DESC).catch(() => null);

// Re-read to verify
const verifySrc = await eda.lib_Footprint.getDocumentSource(newFpUuid, actualFpLib).catch(() => '');
const verifyPads = (verifySrc || '').split(/\\r?\\n/).filter(l => l.includes('"type":"PAD"')).length;
const verifyPolys = (verifySrc || '').split(/\\r?\\n/).filter(l => l.includes('"type":"POLY"')).length;
const hasMH1 = (verifySrc || '').includes('"num":"MH1"');

// 3. Copy Device & bind to new footprint
let newDev = null;
let devLib = '';
const devErrors = [];
for (const srcLib of ['${SYS_LIB}', '${PROJ_UUID}', '${PERS_LIB}']) {
  for (const dstLib of [actualFpLib, '${PERS_LIB}', 'project']) {
    try {
      const res = await eda.lib_Device.copy('${SRC_DEV_UUID}', srcLib, dstLib, '', '${NEW_DEV_NAME}');
      if (res && (typeof res === 'string' || res.uuid)) {
        newDev = res;
        devLib = dstLib;
        break;
      }
      devErrors.push({ srcLib, dstLib, res });
    } catch (e) {
      devErrors.push({ srcLib, dstLib, err: String(e?.message || e) });
    }
  }
  if (newDev) break;
}

const newDevUuid = newDev ? (typeof newDev === 'string' ? newDev : newDev.uuid) : null;
const actualDevLib = (newDev && typeof newDev === 'object' && newDev.libraryUuid) ? newDev.libraryUuid : devLib;
let devModRes = null;
let devGetAfter = null;
if (newDevUuid) {
  try {
    devModRes = await eda.lib_Device.modify(
      newDevUuid,
      actualDevLib,
      '${NEW_DEV_NAME}',
      undefined,
      {
        footprintUuid: newFpUuid,
        footprintLibraryUuid: actualFpLib,
        symbolUuid: '89c0f4320e8cb12f',
        symbolLibraryUuid: '${SYS_LIB}',
      },
      DESC
    );
  } catch (e) {
    devModRes = { err: String(e?.message || e) };
  }
  devGetAfter = await eda.lib_Device.get(newDevUuid, actualDevLib).catch(e => String(e));
}

return {
  ok: true,
  newFp,
  newFpUuid,
  actualFpLib,
  targetLib,
  updateRes,
  verifyPads,
  verifyPolys,
  hasMH1,
  newDev,
  newDevUuid,
  actualDevLib,
  devModRes,
  devGetAfter: devGetAfter && typeof devGetAfter === 'object' ? { uuid: devGetAfter.uuid, name: devGetAfter.name, association: devGetAfter.association, libraryUuid: devGetAfter.libraryUuid } : devGetAfter,
  devErrors: newDev ? [] : devErrors,
  copyErrors,
};
`;

const r = await invokeScript(step1a, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
fs.writeFileSync(path.join(OUT_DIR, 'pcb0-fp-create-result.json'), JSON.stringify(r, null, 2), 'utf8');
console.log(JSON.stringify(r.value ?? r, null, 2));

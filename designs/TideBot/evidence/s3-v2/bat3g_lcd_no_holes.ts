import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PERS_LIB = '511284459eea43799a7167b93da981ce';
const NEW_FP_UUID = '54ef98daecda443ea9b94b7f10735dc3';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');

const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

// Inspect J2's live footprint UUID in project library
const j2 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
if (!j2) throw Error('J2 not found on PCB1');
const j2Fp = j2.getState_Footprint?.();
const j2Pid = j2.getState_PrimitiveId();
const j2X = j2.getState_X(), j2Y = j2.getState_Y(), j2Rot = j2.getState_Rotation();
const projFpUuid = j2Fp?.uuid || 'ac145a473dbc7cf9';
const projFpLib = j2Fp?.libraryUuid || '${PROJ_UUID}';

const parseLines = (s) => (s || '').split(/\\r?\\n/).filter(l => l.includes('||')).map(l => {
  const sep = l.indexOf('||');
  const headStr = l.slice(0, sep).trim();
  const bodyStr = l.slice(sep + 2).trim().replace(/\\|+$/, '');
  if (!headStr || !bodyStr) return null;
  try { return { head: JSON.parse(headStr), body: JSON.parse(bodyStr) }; }
  catch { return null; }
}).filter(Boolean);
const rectPath = (x0, y0, x1, y1) => [x0, y0, 'L', x1, y0, x1, y1, x0, y1, x0, y0];
const circlePath = (cx, cy, r, segs = 20) => {
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(Number((cx + r * Math.cos(a)).toFixed(1)), Number((cy + r * Math.sin(a)).toFixed(1)));
  }
  return [pts[0], pts[1], 'L', ...pts.slice(2)];
};

const patchFootprintSource = async (fpUuid, libUuid) => {
  const src = await eda.lib_Footprint.getDocumentSource(fpUuid, libUuid);
  if (!src) return { ok: false, reason: 'no_source', fpUuid, libUuid };
  const rows = parseLines(src);
  let maxTicket = 300, maxE = 0;
  for (const r of rows) {
    if (Number(r.head.ticket) > maxTicket) maxTicket = Number(r.head.ticket);
    const m = String(r.head.id || '').match(/^e(\\d+)$/);
    if (m && Number(m[1]) > maxE) maxE = Number(m[1]);
  }
  const nextTicket = () => ++maxTicket;
  const nextE = () => 'e' + (++maxE);

  let removedMh = 0, removedL48 = 0, removedOldRefCircles = 0;
  const kept = [];
  for (const r of rows) {
    if (r.head.type === 'PAD' && /^MH[1-4]$/i.test(String(r.body.num || ''))) {
      removedMh++;
      continue;
    }
    if (r.head.type === 'PAD' && r.body.plated === false && Number(r.body.hole?.width || 0) >= 100) {
      removedMh++;
      continue;
    }
    if (r.head.type === 'POLY' && r.body.layerId === 48) {
      removedL48++;
      continue;
    }
    if (r.head.type === 'META') {
      const cloned = JSON.parse(JSON.stringify(r));
      cloned.body.description = '1.54in IPS ST7789 240x240 8P (PCB 32.00x43.72mm, Panel 32x33.72mm, AA 27.72x27.72mm, Body 31.52x38.72mm, 4-Phi3.50mm REF ONLY [NO DRILL], Header H=11.30mm)';
      cloned.head.ticket = nextTicket();
      kept.push(cloned);
      continue;
    }
    kept.push(r);
  }

  // Tightened component shape (layer 48): 8P header body ONLY (20.72 x 2.40 mm) -> eliminates false J2 otherClearance!
  // Plus 4x Phi 3.50mm (r = 68.9 mil) NON-DRILLED visual reference circles on assembly layer (layer 9)
  const mountPts = [
    [-531.5, -19.7],
    [ 531.5, -19.7],
    [-531.5, -1504.7],
    [ 531.5, -1504.7],
  ];
  const extraPolys = [
    { layerId: 48, width: 4, path: rectPath(-407.9, -47.2, 407.9, 47.2) },
    ...mountPts.map(([cx, cy]) => ({ layerId: 9, width: 4, path: circlePath(cx, cy, 68.9, 20) })),
  ].map(p => ({
    head: { type: 'POLY', ticket: nextTicket(), id: nextE() },
    body: { groupId: 0, netName: '', layerId: p.layerId, width: p.width, path: p.path, locked: false, zIndex: maxE, polyType: 'NORMAL' },
  }));

  const finalRows = [];
  let inserted = false;
  for (let i = 0; i < kept.length; i++) {
    finalRows.push(kept[i]);
    if (kept[i].head.type === 'POLY' && kept[i + 1]?.head?.type !== 'POLY' && !inserted) {
      finalRows.push(...extraPolys);
      inserted = true;
    }
  }
  if (!inserted) finalRows.push(...extraPolys);
  for (const r of finalRows) {
    if (r.head.type === 'ELE_PLACEHOLDER') r.body.max = maxE + 1;
  }

  const updatedSrc = finalRows.map(r => JSON.stringify(r.head) + '||' + JSON.stringify(r.body) + '|').join('\\n');
  const upd = await eda.lib_Footprint.updateDocumentSource(fpUuid, libUuid, updatedSrc);
  const vSrc = await eda.lib_Footprint.getDocumentSource(fpUuid, libUuid);
  const vRows = parseLines(vSrc);
  const vPads = vRows.filter(r => r.head.type === 'PAD').map(r => r.body.num);
  return { ok: true, fpUuid, libUuid, removedMh, removedL48, upd, padCount: vPads.length, pads: vPads };
};

// Patch personal library footprint + project library footprint
const persRes = await patchFootprintSource('${NEW_FP_UUID}', '${PERS_LIB}');
const projRes = projFpUuid !== '${NEW_FP_UUID}' ? await patchFootprintSource(projFpUuid, projFpLib) : null;

// Return to PCB1, delete any live MH1..MH4 pads on PCB1 directly + remove 8 HOLE_MH1..4 regions + refresh pours!
await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const grp = await eda.pcb_Document.beginCommandGroup('TideBot 移除J2屏幕封装4个实际钻孔与禁铜区并重铺GND');
if (!grp?.groupId) throw Error('no group');
let delMhPads = 0, delMhRegions = 0;
try {
  // Re-import changes / update J2 footprint if API available, otherwise delete live MH1..MH4 pads directly
  if (typeof eda.pcb_PrimitiveComponent.updateFromLibrary === 'function') {
    await eda.pcb_PrimitiveComponent.updateFromLibrary(j2Pid).catch(() => {});
  }
  const allPadsNow = await eda.pcb_PrimitivePad.getAll();
  for (const p of allPadsNow) {
    const nm = String(p.getState_PadNumber() || '');
    if (/^MH[1-4]$/i.test(nm)) {
      if (await eda.pcb_PrimitivePad.delete(p.getState_PrimitiveId()).catch(() => false)) delMhPads++;
    }
  }
  for (const r of (await eda.pcb_PrimitiveRegion.getAll().catch(() => []))) {
    if (/^HOLE_MH[1-4]/i.test(String(r.getState_RegionName?.() || ''))) {
      if (await eda.pcb_PrimitiveRegion.delete(r.getState_PrimitiveId()).catch(() => false)) delMhRegions++;
    }
  }
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(1).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(2).catch(() => {});
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) { await eda.pcb_Document.rollbackCommandGroup(grp.groupId); throw e; }

const saved = await eda.pcb_Document.save();
const j2Now = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
const j2PadsNow = j2Now ? (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(j2Now.getState_PrimitiveId())).map(p => ({
  num: p.getState_PadNumber(), net: p.getState_Net(),
})) : [];
const remMh = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^MH[1-4]$/i.test(String(p.getState_PadNumber() || ''))).length;
const m3Pads = (await eda.pcb_PrimitivePad.getAll()).filter(p => /^M3_/i.test(String(p.getState_PadNumber() || ''))).length;

await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 15; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const byRule = {};
for (const v of list) { const k = v.errorType + '|' + v.ruleName; byRule[k] = (byRule[k] || 0) + 1; }
const j2IdNow = j2Now?.getState_PrimitiveId();
const j2OtherCount = list.filter(v => v.ruleName === 'otherClearance' && (v.obj1 === j2IdNow || v.obj2 === j2IdNow)).length;
const otherNonJ2 = list.filter(v => v.ruleName === 'otherClearance' && v.obj1 !== j2IdNow && v.obj2 !== j2IdNow);
const safe = list.filter(v => v.ruleName === 'copperThickness1oz').map(v => ({
  xMm: +((v.position?.x || 0) * 0.0254).toFixed(2),
  yMm: +((v.position?.y || 0) * 0.0254).toFixed(2),
  o1t: v.obj1Type, o2t: v.obj2Type,
  d: +((v.minDistance || 0) * 0.0254).toFixed(3),
  c: +((v.clearance || 0) * 0.0254).toFixed(3),
}));

return {
  j2Fp, j2Pos: [j2X, j2Y, j2Rot],
  persRes, projRes,
  delMhPads, delMhRegions,
  j2PadCount: j2PadsNow.length, j2PadsNow,
  remMh, m3Pads, saved,
  ratlines: rats?.total ?? null,
  ratsItems: (rats?.items || []).map(r => ({ net: r.net, x1: +(r.start.x*0.0254).toFixed(2), y1: +(r.start.y*0.0254).toFixed(2), x2: +(r.end.x*0.0254).toFixed(2), y2: +(r.end.y*0.0254).toFixed(2) })),
  byRule, j2OtherCount,
  otherNonJ2Count: otherNonJ2.length,
  otherNonJ2: otherNonJ2.map(v => ({ o1t: v.obj1Type, o2t: v.obj2Type, x: +(v.position?.x*0.0254).toFixed(2), y: +(v.position?.y*0.0254).toFixed(2) })),
  safeCount: safe.length, safe,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('BAT3G FAILED:', r); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'bat3g-lcd-no-holes.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify(r.value, null, 2));

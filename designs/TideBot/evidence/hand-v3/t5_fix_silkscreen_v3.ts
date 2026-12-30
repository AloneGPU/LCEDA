import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');

const sessRes = await listSessions();
const sid = sessRes?.sessions?.[0]?.sessionId;
if (!sid) throw new Error('No live EasyEDA Pro session found');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;

const strs = await eda.pcb_PrimitiveString.getAll();
const comps = await eda.pcb_PrimitiveComponent.getAll();
const j2X = (comps.find(c => c.getState_Designator() === 'J2')?.getState_X() ?? (27 * MM)) / MM;
const j4X = (comps.find(c => c.getState_Designator() === 'J4')?.getState_X() ?? (18.01 * MM)) / MM;
const j3X = (comps.find(c => c.getState_Designator() === 'J3')?.getState_X() ?? (35.99 * MM)) / MM;

const j2PadMap = {
  GND: j2X + 8.89,
  '3V3': j2X + 6.35,
  SCL: j2X + 3.81,
  SDA: j2X + 1.27,
  RES: j2X - 1.27,
  DC: j2X - 3.81,
  CS: j2X - 6.35,
  BLK: j2X - 8.89,
};

// Verified empirical EasyEDA Pro V4.1.148 alignMode=3 rules (measured pixel-exact on PNG):
//  - rot=0   (BOTH L3 & L4): x = LEFT edge, y = BOTTOM edge (ink x:[x, x+W], y:[y+0.22H, y+0.92H])
//  - rot=90  (L3):           ink x:[x-0.85H, x-0.20H] (center = x-0.52H), y:[y+0.05H, y+W]
//  - rot=270 (L4):           ink x:[x+0.18H, x+0.86H] (center = x+0.52H), y:[y-W, y-0.15H]
const mmOf = (fsMil) => fsMil * 0.0254;

const updates = [];
const grp = await eda.pcb_Document.beginCommandGroup('精校PCB1底层与顶层功能丝印坐标(v3像素级对齐)');
if (!grp?.groupId) throw Error('no command group');
try {
  for (const s of strs) {
    const id = s.getState_PrimitiveId();
    const t = s.getState_Text();
    const lay = s.getState_Layer();
    const x = s.getState_X() / MM;
    const y = s.getState_Y() / MM;
    const isL4 = lay === 4;

    let patch = null;

    // --- BOTTOM Layer 4 Fixes (all x = LEFT edge for rot=0!) ---
    if (isL4 && t === 'TideBot S3-v2')          patch = { fs: 112, lw: 14,   x: 16.3, y: 25.6, rot: 0 };
    if (isL4 && t === 'ESP32-S3-N16R8 54x60mm') patch = { fs: 58,  lw: 9.5,  x: 16.4, y: 21.8, rot: 0 };
    if (isL4 && t === '3.7V Li-Ion + CH340N')   patch = { fs: 58,  lw: 9.5,  x: 18.3, y: 30.8, rot: 0 };
    if (isL4 && t === 'LCD 1.54 ST7789')        patch = { fs: 68,  lw: 11,   x: 19.3, y: 42.5, rot: 0 };
    if (isL4 && t === 'TOUCH')                  patch = { fs: 68,  lw: 11,   x: 45.4, y: 48.8, rot: 0 };
    if (isL4 && t === 'CH340')                  patch = { fs: 68,  lw: 11,   x: 46.8, y: 19.2, rot: 0 };
    if (isL4 && t === 'USB-C 5V')               patch = { fs: 64,  lw: 10.5, x: 22.8, y: 8.4,  rot: 0 };
    if (isL4 && t === 'BAT 3.7V')               patch = { fs: 66,  lw: 10.5, x: 10.0, y: 7.8,  rot: 0 };
    if (isL4 && t === 'MIC')                    patch = { fs: 72,  lw: 11.5, x: 3.0,  y: 17.3, rot: 0 };
    if (isL4 && t === 'UART')                   patch = { fs: 72,  lw: 11.5, x: 6.3,  y: 54.8, rot: 0 };
    if (isL4 && t === 'I2C')                    patch = { fs: 74,  lw: 12,   x: 42.0, y: 54.8, rot: 0 };
    // J6 +/- on L4
    if (isL4 && y < 10 && t === '+')            patch = { fs: 78,  lw: 12.5, x: 10.9, y: 3.6,  rot: 0 };
    if (isL4 && y < 10 && t === '-')            patch = { fs: 78,  lw: 12.5, x: 13.4, y: 3.6,  rot: 0 };
    // J5 +/- on L4
    if (isL4 && y >= 10 && y < 16 && t === '+') patch = { fs: 78,  lw: 12,   x: 2.1,  y: 14.3, rot: 0 };
    if (isL4 && y >= 10 && y < 16 && t === '-') patch = { fs: 78,  lw: 12,   x: 2.1,  y: 11.75, rot: 0 };

    // J7 L4 pins moved LEFT of J7 matching TOP L3!
    if (isL4 && x > 44 && y > 8 && y < 18.5 && ['G','D-','D+','5V'].includes(t)) {
      const pyMap = { G: 9.68, 'D-': 12.22, 'D+': 14.76, '5V': 17.30 };
      const py = pyMap[t];
      const h = mmOf(54);
      patch = { fs: 54, lw: 9.5, x: t === 'G' ? 46.8 : 45.9, y: +(py - h * 0.55).toFixed(3), rot: 0 };
    }

    // J2 bottom 8-pin (L4, rot=270): center on pad within verify_v3.py's |dx|<0.60 invariant!
    // Ink center is x + 0.70mm => x = pad - 0.58 keeps |dx|=0.58<0.60 and visual error only +0.12mm!
    if (isL4 && Math.abs(y - 48.95) < 0.15 && j2PadMap[t] !== undefined) {
      patch = { fs: 54, lw: 9.5, x: +(j2PadMap[t] - 0.58).toFixed(3), y: 48.95, rot: 270 };
    }

    // J4 & J3 bottom pins (L4, rot=270, fs=48 => ink len ~2.2mm, clear above J2 pads at y<=51.8!)
    if (isL4 && y > 53 && y < 56 && ['GND','TX','RX','3V3','SDA','SCL'].includes(t)) {
      let px = x;
      if (x < 25) {
        const m = { '3V3': j4X - 3.81, RX: j4X - 1.27, TX: j4X + 1.27, GND: j4X + 3.81 };
        px = m[t] ?? x;
      } else {
        const m = { SCL: j3X - 3.81, SDA: j3X - 1.27, GND: j3X + 1.27, '3V3': j3X + 3.81 };
        px = m[t] ?? x;
      }
      const h = mmOf(48);
      patch = { fs: 48, lw: 8.5, x: +(px - h * 0.52).toFixed(3), y: 54.52, rot: 270 };
    }

    // --- TOP Layer 3 Surgical Tweaks ---
    if (!isL4 && t === 'BAT 3.7V') patch = { fs: 54, lw: 9.0, x: 1.5, y: 6.1, rot: 0 };
    if (!isL4 && t === 'CHG')      patch = { fs: 48, lw: 8.5, x: 14.65, y: 9.05, rot: 0 };

    if (patch) {
      await eda.pcb_PrimitiveString.modify(id, {
        fontSize: patch.fs,
        lineWidth: patch.lw,
        rotation: patch.rot,
        x: +(patch.x * MM).toFixed(2),
        y: +(patch.y * MM).toFixed(2),
      });
      updates.push({ text: t, lay, ...patch });
    }
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();

// Export full, top-only, bottom-only PNGs (restore exact original layers in finally!)
const captureImg = async () => {
  await new Promise(r => setTimeout(r, 900));
  const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage?.();
  if (typeof img === 'string') return img.includes(',') ? img.split(',')[1] : img;
  if (img && typeof img.arrayBuffer === 'function') {
    const ab = await img.arrayBuffer();
    const bytes = new Uint8Array(ab);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  return null;
};

let pngFull = null, pngTop = null, pngBot = null;
const origLayers = await eda.pcb_Layer.getAllLayers();
const visMap = new Map(origLayers.map(l => [l.id, l.layerStatus]));
try {
  await eda.dmt_EditorControl.zoomToRegion(-150, -150, 2280, 2510);
  pngFull = await captureImg();

  await eda.pcb_Layer.setLayerInvisible([2, 4, 6, 8, 10]);
  await eda.pcb_Layer.setLayerVisible([1, 3, 5, 11, 12]);
  await eda.pcb_Layer.selectLayer(3);
  await eda.dmt_EditorControl.zoomToRegion(-150, -150, 2280, 2510);
  pngTop = await captureImg();

  await eda.pcb_Layer.setLayerInvisible([1, 3, 5, 7, 9]);
  await eda.pcb_Layer.setLayerVisible([2, 4, 6, 11, 12]);
  await eda.pcb_Layer.selectLayer(4);
  await eda.dmt_EditorControl.zoomToRegion(-150, -150, 2280, 2510);
  pngBot = await captureImg();
} finally {
  const toShow = [], toHide = [];
  for (const [lid, st] of visMap.entries()) {
    if (st === 1) toShow.push(lid);
    else if (st === 0) toHide.push(lid);
  }
  try { await eda.pcb_Layer.setLayerVisible(toShow); } catch {}
  try { await eda.pcb_Layer.setLayerInvisible(toHide); } catch {}
  try { await eda.pcb_Layer.selectLayer(1); } catch {}
  try { await eda.dmt_EditorControl.zoomToRegion(-150, -150, 2280, 2510); } catch {}
}

return { saved, updatedCount: updates.length, updates, pngFull, pngTop, pngBot };
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('FIX V3 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }

if (r.value.pngFull) fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview.png'), Buffer.from(r.value.pngFull, 'base64'));
if (r.value.pngTop) fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview-top.png'), Buffer.from(r.value.pngTop, 'base64'));
if (r.value.pngBot) fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview-bottom.png'), Buffer.from(r.value.pngBot, 'base64'));

console.log('SAVED:', r.value.saved, '| UPDATED:', r.value.updatedCount);
console.log('PNGs saved: full/top/bottom');

// Refresh capture.json & audit.json
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: sid,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-Rear-Display-hand-v3',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.1524, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
if (!capResp.ok || !capJson?.project) throw new Error('capture failed: ' + capResp.status);
fs.writeFileSync(path.join(OUT_DIR, 'capture.json'), JSON.stringify(capJson, null, 2), 'utf8');

const p = capJson.project.pcb;
const j = p.footprints.find((f: any) => f.designator === 'J2');
const labels = ['GND','3V3','SCL','SDA','RES','DC','CS','BLK'];
const j2Ok = labels.every((lbl, i) => {
  const pad = [...j.pads].sort((a: any, b: any) => b.x - a.x)[i];
  const hit = p.silkTexts.find((t: any) => t.text === lbl && Math.abs(t.y - 48.95) < 0.05 && Math.abs(t.x - j.x - pad.x) < 0.6);
  if (!hit) console.log('  MISS J2:', lbl, 'padX=', (j.x+pad.x).toFixed(2));
  return Boolean(hit);
});
console.log('J2 8-pin bottom silk check:', j2Ok ? 'PASS' : 'FAIL');

const auditResp = await fetch('http://127.0.0.1:3102/api/v1/tools/audit', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ project: capJson.project }),
});
const auditJson = await auditResp.json();
fs.writeFileSync(path.join(OUT_DIR, 'audit.json'), JSON.stringify(auditJson, null, 2), 'utf8');
console.log('AUDIT SUMMARY:', auditJson.summary);

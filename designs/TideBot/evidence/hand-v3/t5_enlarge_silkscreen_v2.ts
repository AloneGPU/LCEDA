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
const j2Comp = comps.find(c => c.getState_Designator() === 'J2');
const j2X = j2Comp ? j2Comp.getState_X() / MM : 27;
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

// Pin X positions for J4 (UART) and J3 (I2C)
const j4Comp = comps.find(c => c.getState_Designator() === 'J4');
const j3Comp = comps.find(c => c.getState_Designator() === 'J3');
const j4X = j4Comp ? j4Comp.getState_X() / MM : 18.01;
const j3X = j3Comp ? j3Comp.getState_X() / MM : 35.99;

// Align mode constants in EasyEDA Pro:
// 1..9 grid; we observed existing strings use alignMode=3 (bottom-left).
// Keep alignMode=3 and set exact world anchor (x, y) per label + rotation (0, 90, 270).
// We use conservative approximate bbox for pad collision checking.
const pads = await eda.pcb_PrimitivePad.getAll();
const padBoxes = pads.map(p => {
  const g = p.getState_Pad();
  const w = Array.isArray(g) && typeof g[1] === 'number' && Number.isFinite(g[1]) ? g[1] : 20;
  const h = Array.isArray(g) && typeof g[2] === 'number' && Number.isFinite(g[2]) ? g[2] : 20;
  const rot = Math.round(p.getState_Rotation() || 0) % 180;
  const hw = ((rot === 90 ? h : w) / 2) / MM;
  const hh = ((rot === 90 ? w : h) / 2) / MM;
  const x = p.getState_X() / MM, y = p.getState_Y() / MM;
  return { lay: p.getState_Layer(), x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh };
});

const estLen = (text, fsMil) => Math.max(1, text.length) * (fsMil * 0.0254) * 0.62;
const estH = (fsMil) => fsMil * 0.0254;
const estBox = (x, y, text, fsMil, lay, rot) => {
  const L = estLen(text, fsMil), H = estH(fsMil);
  const mirror = lay === 4;
  if (rot === 0) {
    return mirror ? { x0: x - L, x1: x, y0: y, y1: y + H } : { x0: x, x1: x + L, y0: y, y1: y + H };
  }
  if (rot === 90) {
    // Local +X -> +Y, local +Y -> -X (unmirrored) or +X (mirrored)
    return mirror ? { x0: x, x1: x + H, y0: y, y1: y + L } : { x0: x - H, x1: x, y0: y, y1: y + L };
  }
  if (rot === 270) {
    // Local +X -> -Y, local +Y -> +X (unmirrored) or -X (mirrored)
    return mirror ? { x0: x - H, x1: x, y0: y - L, y1: y } : { x0: x, x1: x + H, y0: y - L, y1: y };
  }
  return { x0: x - L/2, x1: x + L/2, y0: y - H/2, y1: y + H/2 };
};

const hitsPad = (box, lay, margin = 0.15) => {
  const pLay = lay === 3 ? 1 : 2;
  for (const pb of padBoxes) {
    if (pb.lay !== pLay && pb.lay !== 12) continue;
    if (!(box.x1 + margin <= pb.x0 || box.x0 - margin >= pb.x1 || box.y1 + margin <= pb.y0 || box.y0 - margin >= pb.y1)) return true;
  }
  return false;
};

// Target spec lookup for all 61 strings
const getSpec = (s) => {
  const t = s.getState_Text();
  const lay = s.getState_Layer();
  const x = s.getState_X() / MM;
  const y = s.getState_Y() / MM;
  const isL4 = lay === 4;

  // 1. Bottom Main Branding & Specs (L4, mirror=true => x is RIGHT edge, extends to x - estLen)
  if (isL4 && t === 'TideBot S3-v2') return { fs: 112, lw: 14, x: 40.0, y: 25.6, rot: 0 };
  if (isL4 && t === 'ESP32-S3-N16R8 54x60mm') return { fs: 58, lw: 9.5, x: 38.2, y: 21.8, rot: 0 };
  if (isL4 && t === '3.7V Li-Ion + CH340N') return { fs: 58, lw: 9.5, x: 37.0, y: 30.8, rot: 0 };
  if (isL4 && t === 'LCD 1.54 ST7789') return { fs: 68, lw: 11, x: 35.8, y: 42.5, rot: 0 };

  // 2. Functional Block Headers
  // UART
  if (t === 'UART' && !isL4) return { fs: 72, lw: 11.5, x: 6.2, y: 54.8, rot: 0 };
  if (t === 'UART' && isL4)  return { fs: 66, lw: 11, x: 20.6, y: 57.0, rot: 0 };
  // I2C
  if (t === 'I2C' && !isL4)  return { fs: 74, lw: 12, x: 42.0, y: 54.8, rot: 0 };
  if (t === 'I2C' && isL4)   return { fs: 66, lw: 11, x: 38.0, y: 57.0, rot: 0 };
  // TOUCH
  if (t === 'TOUCH' && !isL4) return { fs: 68, lw: 11, x: 44.8, y: 48.8, rot: 0 };
  if (t === 'TOUCH' && isL4)  return { fs: 68, lw: 11, x: 51.8, y: 48.8, rot: 0 };
  // RST (above SW1)
  if (t === 'RST' && !isL4)   return { fs: 68, lw: 11, x: 47.0, y: 35.9, rot: 0 };
  // BOOT (vertical left of SW2 to avoid SW1/SW2 tight gap!)
  if (t === 'BOOT' && !isL4)  return { fs: 62, lw: 10.5, x: 46.25, y: 21.4, rot: 90 };
  // MIC (above J5)
  if (t === 'MIC' && !isL4)   return { fs: 72, lw: 11.5, x: 2.0, y: 17.3, rot: 0 };
  if (t === 'MIC' && isL4)    return { fs: 72, lw: 11.5, x: 6.3, y: 17.3, rot: 0 };
  // BAT 3.7V
  if (t === 'BAT 3.7V' && !isL4) return { fs: 60, lw: 10, x: 1.8, y: 6.1, rot: 0 };
  if (t === 'BAT 3.7V' && isL4)  return { fs: 70, lw: 11, x: 18.2, y: 7.8, rot: 0 };
  // USB-C
  if (t === 'USB-C' && !isL4)    return { fs: 60, lw: 10, x: 32.4, y: 1.15, rot: 0 };
  if (t === 'USB-C 5V' && isL4)  return { fs: 68, lw: 11, x: 32.2, y: 8.6, rot: 0 };
  // CH340
  if (t === 'CH340' && !isL4)    return { fs: 64, lw: 10.5, x: 45.2, y: 6.35, rot: 0 };
  if (t === 'CH340' && isL4)     return { fs: 68, lw: 11, x: 52.1, y: 19.2, rot: 0 };
  // CHG (moved right next to LED1!)
  if (t === 'CHG' && !isL4)      return { fs: 54, lw: 9.5, x: 14.55, y: 8.75, rot: 0 };

  // 3. Polarity + / -
  if (y < 10 && t === '+' && !isL4) return { fs: 76, lw: 12, x: 10.6, y: 6.65, rot: 0 };
  if (y < 10 && t === '-' && !isL4) return { fs: 68, lw: 11, x: 13.9, y: 5.05, rot: 0 };
  if (y < 10 && t === '+' && isL4)  return { fs: 80, lw: 12.5, x: 12.6, y: 3.6, rot: 0 };
  if (y < 10 && t === '-' && isL4)  return { fs: 80, lw: 12.5, x: 15.1, y: 3.6, rot: 0 };
  if (y >= 10 && t === '+' && !isL4) return { fs: 78, lw: 12, x: 5.75, y: 14.3, rot: 0 };
  if (y >= 10 && t === '-' && !isL4) return { fs: 78, lw: 12, x: 5.75, y: 11.75, rot: 0 };
  if (y >= 10 && t === '+' && isL4)  return { fs: 78, lw: 12, x: 3.1, y: 14.3, rot: 0 };
  if (y >= 10 && t === '-' && isL4)  return { fs: 78, lw: 12, x: 3.1, y: 11.75, rot: 0 };

  // 4. J2 bottom 8-pin labels (CRITICAL INVARIANT: y = 48.95, |x - j2Pad| < 0.6!)
  // Rotate 270 so text extends downward toward y=45.6 (well clear of J2 pads at y=50.2..51.8 & LCD title at y=42.5..44.2!)
  if (isL4 && Math.abs(y - 48.95) < 0.15 && j2PadMap[t] !== undefined) {
    return { fs: 54, lw: 9.5, x: +(j2PadMap[t] + 0.50).toFixed(3), y: 48.95, rot: 270, lockJ2: true };
  }

  // 5. J7 pin labels (horizontal, vertical pitch 2.54 mm!)
  // J7 pads at x=49.61, y=[9.68, 12.22, 14.76, 17.30]
  if (x > 44 && y > 8 && y < 18.5 && ['G','D-','D+','5V'].includes(t)) {
    const pyMap = { G: 9.68, 'D-': 12.22, 'D+': 14.76, '5V': 17.30 };
    const py = pyMap[t];
    const hMm = estH(54);
    if (!isL4) {
      const lx = t === 'G' ? 46.8 : 46.0;
      return { fs: 54, lw: 9.5, x: lx, y: +(py - hMm * 0.45).toFixed(3), rot: 0 };
    } else {
      const rx = 52.6;
      return { fs: 54, lw: 9.5, x: rx, y: +(py - hMm * 0.45).toFixed(3), rot: 0 };
    }
  }

  // 6. J4 / J3 TOP pin labels (rotated 90° upward from y=52.25 inside 52.0..54.5 clear band!)
  if (!isL4 && y > 51 && y < 55 && ['G','TX','RX','3V','DA','CL'].includes(t)) {
    let px = x;
    if (x < 25) {
      const m = { '3V': j4X - 3.81, RX: j4X - 1.27, TX: j4X + 1.27, G: j4X + 3.81 };
      px = m[t] ?? x;
    } else {
      const m = { CL: j3X - 3.81, DA: j3X - 1.27, G: j3X + 1.27, '3V': j3X + 3.81 };
      px = m[t] ?? x;
    }
    const hMm = estH(52);
    // rot=90 unmirrored occupies [x-H, x] horizontally => shift right by H/2 to center on pin!
    return { fs: 52, lw: 9.0, x: +(px + hMm * 0.45).toFixed(3), y: 52.25, rot: 90 };
  }

  // 7. J4 / J3 BOTTOM pin labels (rotated 270° downward from y=54.45 inside 51.9..54.5 clear band!)
  if (isL4 && y > 55 && ['GND','TX','RX','3V3','SDA','SCL'].includes(t)) {
    let px = x;
    if (x < 25) {
      const m = { '3V3': j4X - 3.81, RX: j4X - 1.27, TX: j4X + 1.27, GND: j4X + 3.81 };
      px = m[t] ?? x;
    } else {
      const m = { SCL: j3X - 3.81, SDA: j3X - 1.27, GND: j3X + 1.27, '3V3': j3X + 3.81 };
      px = m[t] ?? x;
    }
    const hMm = estH(50);
    // rot=270 mirrored occupies [x-H, x] horizontally => shift right by H/2 to center on pin!
    return { fs: 50, lw: 9.0, x: +(px + hMm * 0.45).toFixed(3), y: 54.45, rot: 270 };
  }

  return { fs: Math.max(s.getState_FontSize() || 32, 54), lw: Math.max(s.getState_LineWidth() || 7, 9.5), x, y, rot: s.getState_Rotation?.() || 0 };
};

const changes = [];
const grp = await eda.pcb_Document.beginCommandGroup('大幅放大PCB1全部61处功能丝印并旋转排针文字');
if (!grp?.groupId) throw Error('no command group');
try {
  for (const s of strs) {
    const id = s.getState_PrimitiveId();
    const text = s.getState_Text();
    const lay = s.getState_Layer();
    const ox = s.getState_X() / MM, oy = s.getState_Y() / MM;
    const oldFs = s.getState_FontSize(), oldLw = s.getState_LineWidth(), oldRot = s.getState_Rotation?.() || 0;
    const sp = getSpec(s);

    const box = estBox(sp.x, sp.y, text, sp.fs, lay, sp.rot);
    const outOfBoard = box.x0 < 0.9 || box.x1 > 53.1 || box.y0 < 0.9 || box.y1 > 59.1;
    const padHit = hitsPad(box, lay, 0.14);

    await eda.pcb_PrimitiveString.modify(id, {
      fontSize: sp.fs,
      lineWidth: sp.lw,
      rotation: sp.rot,
      x: +(sp.x * MM).toFixed(2),
      y: +(sp.y * MM).toFixed(2),
    });

    changes.push({
      id, text, lay, oldFs, oldLw, oldRot,
      newFs: sp.fs, newLw: sp.lw, newRot: sp.rot,
      nx: +sp.x.toFixed(2), ny: +sp.y.toFixed(2),
      box: { x0: +box.x0.toFixed(2), x1: +box.x1.toFixed(2), y0: +box.y0.toFixed(2), y1: +box.y1.toFixed(2) },
      outOfBoard, padHit, lockJ2: Boolean(sp.lockJ2),
    });
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();

// Read back after save to verify persistence
const verifyStrs = (await eda.pcb_PrimitiveString.getAll()).map(s => ({
  id: s.getState_PrimitiveId(),
  text: s.getState_Text(),
  lay: s.getState_Layer(),
  x: +(s.getState_X() / MM).toFixed(2),
  y: +(s.getState_Y() / MM).toFixed(2),
  fs: s.getState_FontSize(),
  lw: s.getState_LineWidth(),
  rot: s.getState_Rotation?.(),
}));

const drcRaw = await eda.pcb_Drc.checkDetailed();
const drcList = Array.isArray(drcRaw) ? drcRaw : (drcRaw?.violations || drcRaw?.items || []);
const rats = await eda.pcb_Document.getRatlines();
const lines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const vias = await eda.pcb_PrimitiveVia.getAll();
const pours = await eda.pcb_PrimitivePour.getAll().catch(() => []);
const regions = await eda.pcb_PrimitiveRegion.getAll().catch(() => []);

// Export helper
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

// Export full board + TOP-only + BOTTOM-only previews (restoring original layer visibility in finally!)
let pngFull = null, pngTop = null, pngBot = null;
const origLayers = await eda.pcb_Layer.getAllLayers();
const visMap = new Map(origLayers.map(l => [l.id, l.layerStatus]));
try {
  await eda.dmt_EditorControl.zoomToRegion(-150, -150, 2280, 2510);
  pngFull = await captureImg();

  // TOP-only view (hide Bottom Copper=2, Bottom Silk=4, Bottom Mask=6, Bottom Paste=8, Bottom Assy=10)
  await eda.pcb_Layer.setLayerInvisible([2, 4, 6, 8, 10]);
  await eda.pcb_Layer.setLayerVisible([1, 3, 5, 11, 12]);
  await eda.pcb_Layer.selectLayer(3);
  await eda.dmt_EditorControl.zoomToRegion(-150, -150, 2280, 2510);
  pngTop = await captureImg();

  // BOTTOM-only view (hide Top Copper=1, Top Silk=3, Top Mask=5, Top Paste=7, Top Assy=9)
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

return {
  saved,
  modifiedCount: changes.length,
  padHits: changes.filter(c => c.padHit),
  outOfBoards: changes.filter(c => c.outOfBoard),
  changes,
  verifyStrs,
  dr: {
    state: drcList.length === 0 && (rats?.total ?? 0) === 0 ? 'passed' : 'failed',
    count: drcList.length,
    air: rats?.total ?? null,
    parts: comps.length,
    tracks: lines.length,
    vias: vias.length,
    pours: pours.length,
    regions: regions.length,
    violations: drcList,
    ratlines: rats?.items || [],
  },
  pngFull,
  pngTop,
  pngBot,
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('ENLARGE SILK V2 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }

if (r.value.pngFull) {
  const b = Buffer.from(r.value.pngFull, 'base64');
  fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview.png'), b);
  console.log('SAVED pcb-preview.png:', b.length, 'bytes');
}
if (r.value.pngTop) {
  const b = Buffer.from(r.value.pngTop, 'base64');
  fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview-top.png'), b);
  console.log('SAVED pcb-preview-top.png:', b.length, 'bytes');
}
if (r.value.pngBot) {
  const b = Buffer.from(r.value.pngBot, 'base64');
  fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview-bottom.png'), b);
  console.log('SAVED pcb-preview-bottom.png:', b.length, 'bytes');
}

fs.writeFileSync(path.join(OUT_DIR, 'rearFinalDR.json'), JSON.stringify(r.value.dr, null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 't5-silkscreen-enlarge-v2.json'), JSON.stringify({
  saved: r.value.saved,
  modifiedCount: r.value.modifiedCount,
  padHitCount: r.value.padHits.length,
  padHits: r.value.padHits,
  outOfBoardCount: r.value.outOfBoards.length,
  outOfBoards: r.value.outOfBoards,
  verifyStrs: r.value.verifyStrs,
  changes: r.value.changes,
}, null, 2), 'utf8');

console.log('MODIFIED:', r.value.modifiedCount, '| SAVED:', r.value.saved);
console.log('PAD HITS:', r.value.padHits.map((x: any) => `${x.text}(L${x.lay}@${x.nx},${x.ny},rot=${x.newRot})`));
console.log('OUT OF BOARD:', r.value.outOfBoards.map((x: any) => `${x.text}(L${x.lay}@${x.nx},${x.ny},box=${JSON.stringify(x.box)})`));
console.log('DR:', { state: r.value.dr.state, count: r.value.dr.count, air: r.value.dr.air, parts: r.value.dr.parts, tracks: r.value.dr.tracks, vias: r.value.dr.vias });

// Verify persisted fontSize / rotation spot-check
const byText = (t: string, lay: number) => r.value.verifyStrs.filter((s: any) => s.text === t && s.lay === lay);
console.log('PERSIST CHECK:', {
  title: byText('TideBot S3-v2', 4)[0],
  uartL3: byText('UART', 3)[0],
  usbL3: byText('USB-C', 3)[0],
  chgL3: byText('CHG', 3)[0],
  bootL3: byText('BOOT', 3)[0],
  j2Gnd: byText('GND', 4).find((s: any) => Math.abs(s.y - 48.95) < 0.1),
});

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

const auditResp = await fetch('http://127.0.0.1:3102/api/v1/tools/audit', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ project: capJson.project }),
});
const auditJson = await auditResp.json();
fs.writeFileSync(path.join(OUT_DIR, 'audit.json'), JSON.stringify(auditJson, null, 2), 'utf8');
console.log('AUDIT SUMMARY:', auditJson.summary);

// J2 8-pin bottom silk invariant check
const p = capJson.project.pcb;
const j = p.footprints.find((f: any) => f.designator === 'J2');
const labels = ['GND','3V3','SCL','SDA','RES','DC','CS','BLK'];
const j2Ok = labels.every((lbl, i) => {
  const pad = [...j.pads].sort((a: any, b: any) => b.x - a.x)[i];
  return p.silkTexts.some((t: any) => t.text === lbl && Math.abs(t.y - 48.95) < 0.05 && Math.abs(t.x - j.x - pad.x) < 0.6);
});
console.log('J2 8-pin bottom silk check:', j2Ok ? 'PASS' : 'FAIL');

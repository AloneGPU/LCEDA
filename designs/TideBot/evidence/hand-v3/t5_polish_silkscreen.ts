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
const pads = await eda.pcb_PrimitivePad.getAll();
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
const estW = (text, fsMil) => Math.max(1, text.length) * (fsMil * 0.0254) * 0.62;
const estH = (fsMil) => fsMil * 0.0254;
const hitsPad = (x, y, text, fsMil, lay) => {
  const w = estW(text, fsMil), h = estH(fsMil);
  const b = lay === 4 ? { x0: x - w, x1: x, y0: y, y1: y + h } : { x0: x, x1: x + w, y0: y, y1: y + h };
  if (b.x0 < 1.2 || b.x1 > 52.8 || b.y0 < 1.2 || b.y1 > 58.8) return true;
  const pLay = lay === 3 ? 1 : 2;
  return padBoxes.some(pb => (pb.lay === pLay || pb.lay === 12) && !(b.x1 + 0.18 <= pb.x0 || b.x0 - 0.18 >= pb.x1 || b.y1 + 0.18 <= pb.y0 || b.y0 - 0.18 >= pb.y1));
};

const grp = await eda.pcb_Document.beginCommandGroup('微调放大后的J2 8针、USB-C及J4/J3排针丝印');
if (!grp?.groupId) throw Error('no group');
const tweaks = [];
try {
  for (const s of strs) {
    const id = s.getState_PrimitiveId();
    const text = s.getState_Text();
    const lay = s.getState_Layer();
    const x = s.getState_X() / MM;
    const y = s.getState_Y() / MM;
    const fs = s.getState_FontSize();

    // 1. J2 bottom 8-pin labels: keep y=48.95, center offset strictly < 0.50mm from pad center!
    if (lay === 4 && Math.abs(y - 48.95) < 0.15 && j2PadMap[text] !== undefined) {
      const dx = text.length >= 3 ? 0.50 : 0.40;
      const nx = j2PadMap[text] + dx;
      await eda.pcb_PrimitiveString.modify(id, { x: +(nx * MM).toFixed(2), y: +(48.95 * MM).toFixed(2) });
      tweaks.push({ text, lay, action: 'j2_recenter', nx: +nx.toFixed(2), ny: 48.95, dxFromPad: +dx.toFixed(2) });
      continue;
    }

    // 2. USB-C (L3): move out of narrow J1/D1 gap to cleanest pad-free spot beside J1!
    if (lay === 3 && text === 'USB-C') {
      const candidates = [
        [18.8, 3.0], [18.5, 4.2], [18.5, 5.2], [18.5, 6.2], [18.5, 7.2],
        [32.2, 3.0], [32.2, 4.2], [32.2, 5.5], [32.2, 6.8], [32.2, 8.0],
        [25.2, 1.4], [21.0, 2.0], [31.5, 2.0],
      ];
      let picked = null;
      for (const [cx, cy] of candidates) {
        if (!hitsPad(cx, cy, text, fs, lay)) { picked = [cx, cy]; break; }
      }
      if (picked) {
        await eda.pcb_PrimitiveString.modify(id, { x: +(picked[0] * MM).toFixed(2), y: +(picked[1] * MM).toFixed(2) });
        tweaks.push({ text, lay, action: 'move_clear_of_j1_d1', nx: picked[0], ny: picked[1] });
      } else {
        // Fallback: slightly smaller 30/6.0 and clear
        for (const [cx, cy] of candidates) {
          if (!hitsPad(cx, cy, text, 30, lay)) { picked = [cx, cy]; break; }
        }
        if (picked) {
          await eda.pcb_PrimitiveString.modify(id, { x: +(picked[0] * MM).toFixed(2), y: +(picked[1] * MM).toFixed(2), fontSize: 30, lineWidth: 6.0 });
          tweaks.push({ text, lay, action: 'move_and_shrink_30', nx: picked[0], ny: picked[1] });
        }
      }
      continue;
    }

    // 3. J4 / J3 top short pin labels (y ~ 52.9-53.2): nudge down slightly to sit centered above J2 box
    if (lay === 3 && y > 52.5 && y < 53.6 && ['G','TX','RX','3V','DA','CL'].includes(text)) {
      const ny = 52.65;
      await eda.pcb_PrimitiveString.modify(id, { y: +(ny * MM).toFixed(2) });
      tweaks.push({ text, lay, action: 'j3j4_nudge_down', nx: +x.toFixed(2), ny });
    }
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();

// Zoom tightly around the 54x60mm PCB board (0..2126 mil x 0..2362 mil) for crisp Visual QA!
let zoomMethod = 'none';
let pngB64 = null;
try {
  if (typeof eda.dmt_EditorControl.zoomToRegion === 'function') {
    await eda.dmt_EditorControl.zoomToRegion(-150, -150, 2280, 2510);
    zoomMethod = 'zoomToRegion';
  } else if (typeof eda.pcb_Document.zoomToBoardOutline === 'function') {
    await eda.pcb_Document.zoomToBoardOutline();
    zoomMethod = 'pcb_Document.zoomToBoardOutline';
  } else if (typeof eda.dmt_EditorControl.zoomToBoardOutline === 'function') {
    await eda.dmt_EditorControl.zoomToBoardOutline();
    zoomMethod = 'dmt_EditorControl.zoomToBoardOutline';
  }
  await new Promise(r => setTimeout(r, 1200));
  const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage?.();
  if (typeof img === 'string') pngB64 = img.includes(',') ? img.split(',')[1] : img;
  else if (img && typeof img.arrayBuffer === 'function') {
    const ab = await img.arrayBuffer();
    const bytes = new Uint8Array(ab);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    pngB64 = btoa(bin);
  }
} catch (e) {
  zoomMethod = 'err:' + String(e);
}

return { saved, zoomMethod, tweakCount: tweaks.length, tweaks, pngB64 };
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 90_000 });
if (!r.ok) { console.error('POLISH SILK FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
if (r.value.pngB64) {
  const buf = Buffer.from(r.value.pngB64, 'base64');
  fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview.png'), buf);
  console.log('SAVED pcb-preview.png:', buf.length, 'bytes | zoomMethod:', r.value.zoomMethod);
}
console.log('TWEAKS:', JSON.stringify({ saved: r.value.saved, count: r.value.tweakCount, tweaks: r.value.tweaks }, null, 2));

// Refresh capture.json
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
if (capResp.ok && capJson?.project) {
  fs.writeFileSync(path.join(OUT_DIR, 'capture.json'), JSON.stringify(capJson, null, 2), 'utf8');
  const p = capJson.project.pcb;
  const j = p.footprints.find((f: any) => f.designator === 'J2');
  const labels = ['GND','3V3','SCL','SDA','RES','DC','CS','BLK'];
  const ok = labels.every((lbl, i) => {
    const pad = [...j.pads].sort((a: any, b: any) => b.x - a.x)[i];
    return p.silkTexts.some((t: any) => t.text === lbl && Math.abs(t.y - 48.95) < 0.05 && Math.abs(t.x - j.x - pad.x) < 0.6);
  });
  console.log('J2 8-pin bottom silk check:', ok ? 'PASS' : 'FAIL');
}

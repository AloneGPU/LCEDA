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

// Approximate bounding box for a string in mm (alignMode=3: bottom-left; L4 bottom mirrored extends toward -X)
const estW = (text, fsMil) => Math.max(1, text.length) * (fsMil * 0.0254) * 0.62;
const estH = (fsMil) => fsMil * 0.0254;
const strBox = (x, y, text, fsMil, lay) => {
  const w = estW(text, fsMil), h = estH(fsMil);
  if (lay === 4) return { x0: x - w, x1: x, y0: y, y1: y + h };
  return { x0: x, x1: x + w, y0: y, y1: y + h };
};
const boxOverlap = (a, b, pad) =>
  !(a.x1 + pad <= b.x0 || a.x0 - pad >= b.x1 || a.y1 + pad <= b.y0 || a.y0 - pad >= b.y1);

const hitsPadOrBoard = (x, y, text, fsMil, lay) => {
  const b = strBox(x, y, text, fsMil, lay);
  if (b.x0 < 1.2 || b.x1 > 52.8 || b.y0 < 1.2 || b.y1 > 58.8) return true;
  const pLay = lay === 3 ? 1 : 2;
  for (const pb of padBoxes) {
    if (pb.lay !== pLay && pb.lay !== 12) continue;
    if (boxOverlap(b, pb, 0.16)) return true;
  }
  return false;
};

// Categorize each existing functional silkscreen string to its target [fontSizeMil, lineWidthMil, overrideY?]
const getTargetSpec = (s) => {
  const t = s.getState_Text();
  const lay = s.getState_Layer();
  const y = s.getState_Y() / MM;
  const x = s.getState_X() / MM;

  // Big bottom title & specs
  if (t === 'TideBot S3-v2' && lay === 4) return { fs: 64, lw: 9.5, ox: 34.0, oy: 26.2 };
  if (t === 'ESP32-S3-N16R8 54x60mm' && lay === 4) return { fs: 36, lw: 6.5, ox: 34.8, oy: 22.8 };
  if (t === '3.7V Li-Ion + CH340N' && lay === 4) return { fs: 36, lw: 6.5, ox: 34.0, oy: 30.4 };
  if (t === 'LCD 1.54 ST7789' && lay === 4) return { fs: 42, lw: 7.5, oy: 46.3 };

  // Functional block headers
  if (t === 'BAT 3.7V') return lay === 3 ? { fs: 38, lw: 7.0 } : { fs: 44, lw: 7.5 };
  if (t === 'USB-C 5V' && lay === 4) return { fs: 42, lw: 7.5 };
  if (t === 'USB-C' && lay === 3) return { fs: 34, lw: 6.5 };
  if (t === 'UART' || t === 'I2C') return lay === 3 ? { fs: 42, lw: 7.5 } : { fs: 44, lw: 7.5 };
  if (t === 'MIC') return lay === 3 ? { fs: 40, lw: 7.5 } : { fs: 42, lw: 7.5 };
  if (t === 'CH340') return lay === 3 ? { fs: 36, lw: 7.0 } : { fs: 40, lw: 7.5 };
  if (t === 'TOUCH') return lay === 3 ? { fs: 38, lw: 7.0 } : { fs: 40, lw: 7.5 };
  if (t === 'RST' || t === 'BOOT') return { fs: 40, lw: 7.5 };
  if (t === 'CHG') return { fs: 34, lw: 6.5 };

  // Polarity + / -
  if (t === '+' || t === '-') {
    // J6 battery area (y < 10) vs J5 mic area (y > 10)
    if (y < 10) return lay === 3 ? { fs: 46, lw: 8.0 } : { fs: 48, lw: 8.0 };
    return { fs: 44, lw: 7.5 };
  }

  // J2 bottom 8-pin header labels (MUST stay at y=48.95 +- 0.03 and |x - (j2.x + pad.x)| < 0.6!)
  if (lay === 4 && Math.abs(y - 48.95) < 0.15 && ['GND','3V3','SCL','SDA','RES','DC','CS','BLK'].includes(t)) {
    return { fs: 28, lw: 6.0, lockJ2Pin: true };
  }

  // J4 / J3 bottom full pin names (y > 55)
  if (lay === 4 && y > 55 && ['GND','TX','RX','3V3','SDA','SCL'].includes(t)) {
    return { fs: 30, lw: 6.0 };
  }

  // J4 / J3 top short pin names (y > 50) & J7 pin labels
  if (['G','TX','RX','3V','DA','CL','D-','D+','5V'].includes(t)) {
    return { fs: 32, lw: 6.5 };
  }

  // Fallback: safely enlarge any remaining functional string to at least 32/6.5
  return { fs: Math.max(s.getState_FontSize() || 24, 32), lw: Math.max(s.getState_LineWidth() || 5, 6.5) };
};

// Re-anchor slightly when scaling up so text stays visually centered on its original center
const changes = [];
const grp = await eda.pcb_Document.beginCommandGroup('放大PCB1全部功能丝印字号与线宽');
if (!grp?.groupId) throw Error('no command group');
try {
  for (const s of strs) {
    const id = s.getState_PrimitiveId();
    const text = s.getState_Text();
    const lay = s.getState_Layer();
    const ox = s.getState_X() / MM;
    const oy = s.getState_Y() / MM;
    const oldFs = s.getState_FontSize();
    const oldLw = s.getState_LineWidth();
    const spec = getTargetSpec(s);

    let nx = spec.ox !== undefined ? spec.ox : ox;
    let ny = spec.oy !== undefined ? spec.oy : oy;

    // Preserve center X/Y gently on scale-up when not explicitly overridden
    if (spec.ox === undefined && spec.oy === undefined) {
      const oldW = estW(text, oldFs), newW = estW(text, spec.fs);
      const oldH = estH(oldFs), newH = estH(spec.fs);
      if (spec.lockJ2Pin) {
        // Keep exact y = 48.95; recenter around original center slightly, bounded to |dx| <= 0.30
        const dx = (newW - oldW) / 2;
        const clampedDx = Math.max(-0.30, Math.min(0.30, dx));
        nx = ox + (lay === 4 ? clampedDx : -clampedDx);
        ny = 48.95;
      } else {
        nx = ox + (lay === 4 ? (newW - oldW) / 2 : -(newW - oldW) / 2);
        ny = oy - (newH - oldH) / 2;
      }
    }

    // Clamp cleanly inside board frame [1.3..52.7, 1.3..58.7]
    const b0 = strBox(nx, ny, text, spec.fs, lay);
    if (b0.x0 < 1.3) nx += (1.3 - b0.x0);
    if (b0.x1 > 52.7) nx -= (b0.x1 - 52.7);
    if (!spec.lockJ2Pin) {
      if (b0.y0 < 1.3) ny += (1.3 - b0.y0);
      if (b0.y1 > 58.7) ny -= (b0.y1 - 58.7);
    }

    // Local pad-avoidance search if bumped into a same-layer pad
    if (!spec.lockJ2Pin && hitsPadOrBoard(nx, ny, text, spec.fs, lay)) {
      const baseX = nx, baseY = ny;
      let found = false;
      for (const dist of [0.3, 0.6, 0.9, 1.2, 1.6, 2.0]) {
        for (const [ux, uy] of [[0,1],[0,-1],[1,0],[-1,0],[0.7,0.7],[-0.7,0.7],[0.7,-0.7],[-0.7,-0.7]]) {
          const tx = baseX + ux * dist, ty = baseY + uy * dist;
          if (!hitsPadOrBoard(tx, ty, text, spec.fs, lay)) {
            nx = tx; ny = ty; found = true; break;
          }
        }
        if (found) break;
      }
    }

    const patch = {
      fontSize: spec.fs,
      lineWidth: spec.lw,
      x: +(nx * MM).toFixed(2),
      y: +(ny * MM).toFixed(2),
    };
    await eda.pcb_PrimitiveString.modify(id, patch);
    changes.push({
      id, text, lay,
      oldFs, oldLw,
      newFs: spec.fs, newLw: spec.lw,
      ox: +ox.toFixed(2), oy: +oy.toFixed(2),
      nx: +nx.toFixed(2), ny: +ny.toFixed(2),
      shifted: +(Math.hypot(nx - ox, ny - oy)).toFixed(2),
      lockJ2Pin: Boolean(spec.lockJ2Pin),
      padWarn: hitsPadOrBoard(nx, ny, text, spec.fs, lay),
    });
  }
  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();
const drcRaw = await eda.pcb_Drc.checkDetailed();
const drcList = Array.isArray(drcRaw) ? drcRaw : (drcRaw?.violations || drcRaw?.items || []);
const rats = await eda.pcb_Document.getRatlines();
const comps = await eda.pcb_PrimitiveComponent.getAll();
const lines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const vias = await eda.pcb_PrimitiveVia.getAll();
const pours = await eda.pcb_PrimitivePour.getAll().catch(() => []);
const regions = await eda.pcb_PrimitiveRegion.getAll().catch(() => []);

// Export fresh preview PNG
let pngB64 = null;
try {
  await eda.dmt_EditorControl.zoomToBoardOutline?.()
    .catch(async () => { await eda.dmt_EditorControl.zoomToAllPrimitives?.(); });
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
} catch {}

return {
  saved,
  modifiedCount: changes.length,
  padWarnItems: changes.filter(c => c.padWarn),
  changes,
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
  pngB64,
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('ENLARGE SILK FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }

if (r.value.pngB64) {
  fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview.png'), Buffer.from(r.value.pngB64, 'base64'));
  console.log('SAVED pcb-preview.png:', Buffer.from(r.value.pngB64, 'base64').length, 'bytes');
}
fs.writeFileSync(path.join(OUT_DIR, 'rearFinalDR.json'), JSON.stringify(r.value.dr, null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 't5-silkscreen-enlarge.json'), JSON.stringify({
  saved: r.value.saved,
  modifiedCount: r.value.modifiedCount,
  padWarnCount: r.value.padWarnItems.length,
  padWarnItems: r.value.padWarnItems,
  changes: r.value.changes,
}, null, 2), 'utf8');

console.log('MODIFIED:', r.value.modifiedCount, '| SAVED:', r.value.saved);
console.log('DR:', { state: r.value.dr.state, count: r.value.dr.count, air: r.value.dr.air, tracks: r.value.dr.tracks, vias: r.value.dr.vias });
console.log('PAD WARN ITEMS:', r.value.padWarnItems.map(x => `${x.text}(L${x.lay}@${x.nx},${x.ny})`));

// Refresh workbench capture.json & audit.json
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

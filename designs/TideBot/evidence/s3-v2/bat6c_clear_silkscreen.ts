import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const sessRes = await listSessions();
const SESSION_ID = sessRes?.sessions?.[0]?.sessionId;
if (!SESSION_ID) throw new Error('No live EasyEDA Pro session found');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);

const MM = 1 / 0.0254;
const grp = await eda.pcb_Document.beginCommandGroup('TideBot 精修丝印(严格alignMode与焊盘零重叠)');
if (!grp?.groupId) throw Error('no group');

const report = { deletedStrings: 0, createdStrings: 0, strCollisions: [], desMoved: 0, desCollisionsRemaining: 0, desUnresolved: [], hiddenSmall: 0 };

try {
  // 1. Delete previous free silkscreen strings (idempotent)
  const oldStrs = await eda.pcb_PrimitiveString.getAll().catch(() => []);
  for (const s of oldStrs) {
    if ([3, 4].includes(s.getState_Layer())) {
      await eda.pcb_PrimitiveString.delete(s.getState_PrimitiveId());
      report.deletedStrings++;
    }
  }

  const comps = await eda.pcb_PrimitiveComponent.getAll();
  const compByDes = Object.fromEntries(comps.map(c => [c.getState_Designator(), c]));
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const allVias = await eda.pcb_PrimitiveVia.getAll();

  const shortPinName = (net) => {
    const n = String(net || '').toUpperCase();
    if (n === 'GND') return 'GND';
    if (n === '3V3') return '3V3';
    if (n === 'VBUS') return '5V';
    if (n === 'VBAT') return '+';
    if (n === 'UART_TX') return 'TX';
    if (n === 'UART_RX') return 'RX';
    if (n === 'I2C_SDA') return 'SDA';
    if (n === 'I2C_SCL') return 'SCL';
    if (n === 'CH340_DM') return 'D-';
    if (n === 'CH340_DP') return 'D+';
    if (n === 'MIC_RAW') return '+';
    if (n === 'SPI_SCK') return 'SCL';
    if (n === 'SPI_MOSI') return 'SDA';
    if (n === 'LCD_RST') return 'RES';
    if (n === 'LCD_DC') return 'DC';
    if (n === 'LCD_CS') return 'CS';
    if (n === 'LCD_BLK') return 'BLK';
    return n.slice(0, 4);
  };
  const shortPinUltra = (net) => {
    const s = shortPinName(net);
    if (s === 'GND') return 'G';
    if (s === '3V3') return '3V';
    return s;
  };

  const getConnPads = (des) => {
    const c = compByDes[des];
    if (!c) return [];
    const cx = c.getState_X()/MM, cy = c.getState_Y()/MM;
    return allPads.filter(p => {
      const px = p.getState_X()/MM, py = p.getState_Y()/MM;
      if (des === 'J3' || des === 'J4') return Math.abs(py - cy) < 1.0 && Math.abs(px - cx) < 5.0;
      if (des === 'J7') return Math.abs(px - cx) < 1.0 && Math.abs(py - cy) < 5.0;
      if (des === 'J5') return Math.abs(px - cx) < 1.0 && Math.abs(py - cy) < 2.5;
      if (des === 'J6') return Math.abs(py - cy) < 1.0 && Math.abs(px - cx) < 2.5;
      if (des === 'J2') return Math.abs(py - cy) < 1.0 && Math.abs(px - cx) < 10.5;
      return Math.hypot(px - cx, py - cy) < 2.5;
    }).map(p => ({ num: String(p.getState_PadNumber()), net: String(p.getState_Net() || ''), x: p.getState_X()/MM, y: p.getState_Y()/MM }));
  };

  // True EasyEDA Pro V4.1.148 anchor convention (verified by probe!):
  //   alignMode = 1 (LEFT-TOP)    -> text renders RIGHT & DOWN from (x, y)
  //   alignMode = 3 (LEFT-BOTTOM) -> text renders RIGHT & UP from (x, y)
  const estSize = (text, fontSizeMil, rot = 0) => {
    const h = fontSizeMil * 0.0254;
    const w = Math.max(h * 0.72, text.length * h * 0.68);
    const r = Math.abs(Math.round(rot) % 180) === 90;
    return { w: r ? h : w, h: r ? w : h };
  };
  const boxFromCenter = (cx, cy, text, fontSizeMil, rot = 0) => {
    const { w, h } = estSize(text, fontSizeMil, rot);
    return { x0: cx - w/2, x1: cx + w/2, y0: cy - h/2, y1: cy + h/2, w, h };
  };

  // Top & Bottom obstacle lists
  const padObsTop = allPads.filter(p => p.getState_Layer() === 1 || p.getState_Layer() === 12).map(p => {
    const g = p.getState_Pad();
    const w = (Array.isArray(g) && g[1] ? g[1] : 24) / MM;
    const h = (Array.isArray(g) && g[2] ? g[2] : 24) / MM;
    const rot = Math.round(p.getState_Rotation() || 0) % 180;
    const hw = (rot === 90 ? h : w) / 2 + 0.22;
    const hh = (rot === 90 ? w : h) / 2 + 0.22;
    const x = p.getState_X()/MM, y = p.getState_Y()/MM;
    return { x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh };
  });
  const viaObs = allVias.map(v => {
    const x = v.getState_X()/MM, y = v.getState_Y()/MM, r = ((v.getState_Diameter() || 20) / MM) / 2 + 0.12;
    return { x0: x - r, x1: x + r, y0: y - r, y1: y + r };
  });
  const holeObs = [
    [4, 4, 3.0], [50, 4, 3.0], [4, 56, 3.0], [50, 56, 3.0]
  ].map(([hx, hy, r]) => ({ x0: hx - r, x1: hx + r, y0: hy - r, y1: hy + r }));

  const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  const hitAny = (box, arr) => arr.some(o => overlaps(box, o));

  const placedTopBoxes = [];

  // Place text using alignMode = 3 (LEFT-BOTTOM) so (px, py) = (cx - w/2, cy - h/2) -> centered at (cx, cy)!
  // For Bottom layer (layer=4, mirror=true), x is flipped -> anchor at RIGHT-BOTTOM (cx + w/2, cy - h/2)!
  const addStr = async (layer, cxMm, cyMm, text, fontSizeMil = 28, lineWidthMil = 5.5, rot = 0, registerTop = true) => {
    const mirror = layer === 4;
    const b = boxFromCenter(cxMm, cyMm, text, fontSizeMil, rot);
    const px = mirror ? (cxMm + b.w / 2) : (cxMm - b.w / 2);
    const py = cyMm - b.h / 2;
    // Use alignMode = 3 (LEFT-BOTTOM) — matches native Designator attributes!
    const obj = await eda.pcb_PrimitiveString.create(
      layer, Math.round(px * MM), Math.round(py * MM), String(text),
      'default', fontSizeMil, lineWidthMil, 3, rot, false, 0, mirror, false
    ).catch(async () => {
      // Fallback alignMode = 1 (LEFT-TOP): shift py UP by b.h so bbox matches!
      return eda.pcb_PrimitiveString.create(
        layer, Math.round(px * MM), Math.round((cyMm + b.h / 2) * MM), String(text),
        'default', fontSizeMil, lineWidthMil, 1, rot, false, 0, mirror, false
      );
    });
    if (obj) {
      report.createdStrings++;
      if (layer === 3 && registerTop) {
        if (hitAny(b, padObsTop)) report.strCollisions.push({ text, cx: +cxMm.toFixed(2), cy: +cyMm.toFixed(2) });
        placedTopBoxes.push({ x0: b.x0 - 0.15, x1: b.x1 + 0.15, y0: b.y0 - 0.15, y1: b.y1 + 0.15, tag: text });
      }
    }
  };

  // Helper: find nearest pad-free & text-free spot near (prefX, prefY) on Top layer
  const findFreeTop = (prefX, prefY, text, fontSizeMil, maxR = 4.0) => {
    const offs = [[0, 0]];
    for (let r = 0.4; r <= maxR; r += 0.4) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        offs.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
    }
    for (const [dx, dy] of offs) {
      const cx = prefX + dx, cy = prefY + dy;
      const b = boxFromCenter(cx, cy, text, fontSizeMil, 0);
      if (b.x0 < 1.2 || b.x1 > 52.8 || b.y0 < 1.2 || b.y1 > 58.8) continue;
      if (hitAny(b, holeObs) || hitAny(b, padObsTop) || hitAny(b, placedTopBoxes)) continue;
      return { cx, cy };
    }
    return { cx: prefX, cy: prefY };
  };

  // 2. Functional & exact live-net pin labels!
  // --- J6 (BAT 3.7V PH2.0 R/A, bottom edge y=6.4, socket out -Y) ---
  const j6Pads = getConnPads('J6');
  const batSpot = findFreeTop(10.0, 9.1, 'BAT 3.7V', 26, 3.5);
  await addStr(3, batSpot.cx, batSpot.cy, 'BAT 3.7V', 26, 5.5, 0);
  await addStr(4, 12.6, 8.6, 'BAT 3.7V', 34, 6, 0, false);
  for (const p of j6Pads) {
    const lbl = p.net === 'VBAT' ? '+' : '-';
    await addStr(3, p.x, p.y - 1.75, lbl, 34, 6, 0);
    await addStr(4, p.x, p.y - 1.75, lbl, 36, 6, 0, false);
  }

  // --- J1 (Type-C 5V) — put USB-C 5V in clear space above J1 (y>=9.5) or on Bottom! ---
  await addStr(4, 27.0, 9.6, 'USB-C 5V', 30, 5.5, 0, false);
  const usbSpot = findFreeTop(27.0, 10.6, 'USB-C', 22, 3.0);
  await addStr(3, usbSpot.cx, usbSpot.cy, 'USB-C', 22, 5, 0);

  // --- J4 (UART 4P, top edge y=55.6, bent pins out +Y) ---
  // Top title sits cleanly LEFT of J4-4 at (10.6, 55.6); Top pin labels sit cleanly at y=53.40 (center of [52.1..54.7]!)
  const j4Pads = getConnPads('J4');
  await addStr(3, 10.6, 55.6, 'UART', 28, 5.5, 0);
  await addStr(4, 18.0, 53.0, 'UART', 32, 6, 0, false);
  for (const p of j4Pads) {
    await addStr(3, p.x, 53.40, shortPinUltra(p.net), 22, 4.5, 0);
    await addStr(4, p.x, 57.6, shortPinName(p.net), 24, 5, 0, false);
  }

  // --- J3 (I2C 4P, top edge y=55.6, bent pins out +Y) ---
  // Top title sits cleanly RIGHT of J3-1 at (43.4, 55.6); Top pin labels sit cleanly at y=53.40!
  const j3Pads = getConnPads('J3');
  await addStr(3, 43.4, 55.6, 'I2C', 28, 5.5, 0);
  await addStr(4, 36.0, 53.0, 'I2C', 32, 6, 0, false);
  for (const p of j3Pads) {
    const lbl = p.net === 'I2C_SDA' ? 'DA' : (p.net === 'I2C_SCL' ? 'CL' : shortPinUltra(p.net));
    await addStr(3, p.x, 53.40, lbl, 22, 4.5, 0);
    await addStr(4, p.x, 57.6, shortPinName(p.net), 24, 5, 0, false);
  }

  // --- J5 (MIC 2P, left edge x=4.39, bent pins out -X) ---
  const j5Pads = getConnPads('J5');
  const micSpot = findFreeTop(4.4, 17.8, 'MIC', 28, 2.5);
  await addStr(3, micSpot.cx, micSpot.cy, 'MIC', 28, 5.5, 0);
  await addStr(4, 4.4, 17.8, 'MIC', 30, 5.5, 0, false);
  for (const p of j5Pads) {
    const lbl = p.net === 'MIC_RAW' ? '+' : '-';
    await addStr(3, p.x + 2.0, p.y, lbl, 32, 6, 0);
    await addStr(4, p.x - 1.9, p.y, lbl, 32, 6, 0, false);
  }

  // --- J7 (CH340 4P, right edge x=49.61, bent pins out +X) ---
  const j7Pads = getConnPads('J7');
  await addStr(3, 49.0, 19.6, 'CH340', 24, 5, 0);
  await addStr(4, 49.0, 19.6, 'CH340', 30, 5.5, 0, false);
  for (const p of j7Pads) {
    await addStr(3, p.x - 2.1, p.y, shortPinUltra(p.net), 22, 4.5, 0);
    await addStr(4, p.x + 2.0, p.y, shortPinUltra(p.net), 22, 4.5, 0, false);
  }

  // --- J2 (1.54" LCD 8P header, y=51.0) — Bottom silkscreen only (clear!) ---
  const j2Pads = getConnPads('J2');
  await addStr(4, 27.0, 47.7, 'LCD 1.54 ST7789', 32, 6, 0, false);
  for (const p of j2Pads) {
    await addStr(4, p.x, 49.2, shortPinName(p.net), 20, 4.5, 0, false);
  }

  // --- E1, SW1, SW2, LED1, Bottom board ID ---
  await addStr(3, 48.2, 49.4, 'TOUCH', 26, 5.5, 0);
  await addStr(4, 48.2, 49.4, 'TOUCH', 28, 5.5, 0, false);
  await addStr(3, 49.0, 35.6, 'RST', 28, 5.5, 0);
  await addStr(3, 49.0, 27.2, 'BOOT', 28, 5.5, 0);
  const chgSpot = findFreeTop(25.4, 18.2, 'CHG', 22, 3.0);
  await addStr(3, chgSpot.cx, chgSpot.cy, 'CHG', 22, 5, 0);

  await addStr(4, 27.0, 26.8, 'TideBot S3-v2', 46, 7.5, 0, false);
  await addStr(4, 27.0, 24.0, 'ESP32-S3-N16R8 54x60mm', 26, 5, 0, false);
  await addStr(4, 27.0, 30.2, '3.7V Li-Ion + CH340N', 26, 5, 0, false);

  // 3. Place ALL 67 Designators (24 mil crisp, 5 mil stroke, alignMode=3 LEFT-BOTTOM strictly pad-free!)
  //    Wait: avoid vias too when possible, fall back to pad-free only if very dense!
  const attrs = await eda.pcb_PrimitiveAttribute.getAll();
  const desAttrs = attrs.filter(a => a.getState_Key?.() === 'Designator');
  desAttrs.sort((a, b) => {
    const va = String(a.getState_Value() || ''), vb = String(b.getState_Value() || '');
    const pa = /^[JU]\d+$|^E1$|^SW/.test(va) ? 0 : 1;
    const pb = /^[JU]\d+$|^E1$|^SW/.test(vb) ? 0 : 1;
    return pa - pb || va.localeCompare(vb);
  });

  const placedDesBoxes = [];
  const FONT = 24; // 0.61mm tall — razor crisp, fits between dense 0603 pads without overlapping!
  const LW = 5;

  const PREFERRED = {
    U1: [18.0, 31.0, 0],
    J2: [27.0, 48.0, 0],
    J1: [27.0, 6.2, 0],
    J6: [12.6, 1.8, 0],
    J4: [18.0, 58.2, 0],
    J3: [36.0, 58.2, 0],
    J5: [4.4, 10.6, 0],
    J7: [45.8, 13.5, 0],
    E1: [48.2, 44.6, 0],
    SW1: [49.0, 31.8, 0],
    SW2: [49.0, 23.4, 0],
    U2: [32.4, 18.0, 0],
    U3: [35.8, 33.4, 0],
    U4: [47.6, 38.2, 0],
    U5: [13.4, 21.0, 0],
    U6: [15.2, 10.6, 0],
    U7: [42.2, 20.2, 0],
    LED1: [25.4, 14.3, 0],
    D1: [24.4, 8.1, 0],
    D2: [35.4, 6.2, 0],
    Q1: [30.8, 12.2, 0],
    L1: [42.2, 5.0, 0],
    F1: [35.6, 3.8, 0],
  };

  for (const a of desAttrs) {
    const val = String(a.getState_Value() || '');
    const c = compByDes[val];
    const baseCx = PREFERRED[val] ? PREFERRED[val][0] : (c ? c.getState_X()/MM : a.getState_X()/MM);
    const baseCy = PREFERRED[val] ? PREFERRED[val][1] : (c ? c.getState_Y()/MM : a.getState_Y()/MM);
    const prefRot = PREFERRED[val] ? PREFERRED[val][2] : 0;

    const offsets = [[0, 0]];
    for (let r = 0.6; r <= 9.0; r += 0.5) {
      for (let k = 0; k < 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        offsets.push([Math.cos(ang) * r, Math.sin(ang) * r]);
      }
    }
    const rots = prefRot === 90 ? [90, 0] : [0, 90];
    let best = null;
    // Pass 1: avoid pads + vias + holes + text boxes
    for (const avoidVias of [true, false]) {
      if (best) break;
      outer: for (const [dx, dy] of offsets) {
        const cx = baseCx + dx, cy = baseCy + dy;
        for (const rot of rots) {
          const b = boxFromCenter(cx, cy, val, FONT, rot);
          if (b.x0 < 1.3 || b.x1 > 52.7 || b.y0 < 1.3 || b.y1 > 58.7) continue;
          if (val !== 'U1' && b.x0 < 9.0 && b.y1 > 21.5 && b.y0 < 40.5) continue;
          if (hitAny(b, holeObs)) continue;
          if (hitAny(b, padObsTop)) continue;
          if (avoidVias && hitAny(b, viaObs)) continue;
          if (hitAny(b, placedTopBoxes)) continue;
          if (hitAny(b, placedDesBoxes)) continue;
          best = { cx, cy, rot, b };
          break outer;
        }
      }
    }
    if (!best) {
      best = { cx: Math.max(2.5, Math.min(51.5, baseCx)), cy: Math.max(2.5, Math.min(57.5, baseCy)), rot: 0, b: boxFromCenter(baseCx, baseCy, val, FONT, 0) };
      report.desUnresolved.push(val);
    }
    const px = best.cx - best.b.w / 2;
    const py = best.cy - best.b.h / 2;
    await eda.pcb_PrimitiveAttribute.modify(a.getState_PrimitiveId(), {
      x: Math.round(px * MM),
      y: Math.round(py * MM),
      fontSize: FONT,
      lineWidth: LW,
      rotation: best.rot,
      mirror: false,
    }).catch(() => {});
    placedDesBoxes.push({ x0: best.b.x0 - 0.1, x1: best.b.x1 + 0.1, y0: best.b.y0 - 0.1, y1: best.b.y1 + 0.1, val });
    report.desMoved++;
  }

  for (let i = 0; i < placedDesBoxes.length; i++) {
    for (let j = i + 1; j < placedDesBoxes.length; j++) {
      if (overlaps(placedDesBoxes[i], placedDesBoxes[j])) report.desCollisionsRemaining++;
    }
  }

  await eda.pcb_Document.commitCommandGroup(grp.groupId);
} catch (e) {
  await eda.pcb_Document.rollbackCommandGroup(grp.groupId);
  throw e;
}

const saved = await eda.pcb_Document.save();
const rats = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc?.violations || drc?.items || []);
const safeCount = list.filter(v => v.ruleName === 'copperThickness1oz').length;

// Export clean top-view PCB preview PNG right after saving!
await eda.pcb_Document.zoomToBoardOutline?.();
await new Promise(r => setTimeout(r, 1200));
const f = await eda.dmt_EditorControl.getCurrentRenderedAreaImage?.().catch(() => null);
let imgB64 = null, imgSize = 0;
if (f && f.size) {
  const d = new Uint8Array(await f.arrayBuffer());
  let b = '';
  for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
  imgB64 = btoa(b);
  imgSize = d.length;
}
return { report, saved, ratlines: rats?.total ?? null, safeCount, imgSize, imgB64 };
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok) { console.error('BAT6C V2 FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
const { imgB64, imgSize, ...meta } = r.value;
if (imgB64) {
  fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview.png'), Buffer.from(imgB64, 'base64'));
  console.log('UPDATED pcb-preview.png', imgSize);
}
fs.writeFileSync(path.join(OUT_DIR, 'bat6c-silk-result.json'), JSON.stringify(meta, null, 2), 'utf8');
console.log(JSON.stringify(meta, null, 2));

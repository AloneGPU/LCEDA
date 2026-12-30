import {traceSchematic} from './schematicEvidence';
import { LIVE_PAD_GEOMETRY_JS } from './livePadGeometry';
/**
 * Live project capture: real EasyEDA Pro editor → our `EdaProject` model.
 *
 * Why a netlist: component primitives give geometry and values, but the
 * authoritative pin↔net mapping lives in the netlist. The documented
 * `sch_ManufactureData.getNetlistFile(name, 'Protel2')` API returns it as text,
 * which we parse locally. This avoids guessing pin connectivity from graphics.
 *
 * Units:
 * - Schematic primitives use 10 mil units (kept as-is; only relative layout matters).
 * - PCB primitives use mil; we convert to mm (mil × 0.0254) for all audit rules.
 */
import type {
  EdaProject,
  PcbArc,
  PcbCustomPad,
  PcbFootprint,
  PcbPad,
  PcbRegion,
  PcbTrack,
  PcbVia,
  PcbZone,
  PinElectricalType,
  SchematicComponent,
  SchematicPin,
  SchematicWire,
  BoardSelfReviewMetrics,
  OfficialRuleProfile,
} from '../types/eda';

const MIL_TO_MM = 0.0254;

export interface RawLiveComponent {
  id?: string;
  schematicUuid?: string;
  pageId?: string;
  pageName?: string;
  designator: string;
  value?: string;
  name?: string;
  lcscPart?: string;
  manufacturer?: string;
  mpn?: string;
  addIntoBom?: boolean;
  addIntoPcb?: boolean;
  footprint?: string;
  x?: number;
  y?: number;
  rotation?: number;
  mirror?: boolean;
  pinBounds?: { minX: number; maxX: number; minY: number; maxY: number };
  visibleLabels?: string[];
  pins?: Array<{ number?: string; name?: string; type?: string; net?: string; x?: number; y?: number; rotation?: number }>;
}

export interface RawPad {
  throughHole?: boolean;
  spanX?: number;
  spanY?: number;
  number?: string;
  net?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  shape?: string;
  layer?: number;
  /** Component designator from the live pin-ownership lookup (when available). */
  ref?: string;
}

export interface RawLiveCapture {
  schematicCheck?: import('../types/eda').CaptureArtifacts['schematicCheck'];
  officialRatlines?: number;
  ok: boolean;
  editorVersion?: string | null;
  projectUuid?: string;
  projectName?: string;
  projectPath?: string;
  timingsMs?: Record<string, number>;
  netlistFormat?: string;
  netlist?: string | null;
  schematic?: {
    components?: RawLiveComponent[];
    wires?: Array<{ id?: string; pageId?: string; pageName?: string; net?: string; points?: Array<{ x: number; y: number }> }>;
    boxes?: Array<{ id?: string; pageId?: string; pageName?: string; x: number; yTop: number; width: number; height: number; fill?: string }>;
    netFlags?: Array<{ id?: string; pageId?: string; pageName?: string; flagType?: 'netflag' | 'netport' | 'netlabel' | 'sheet'; kind: 'Ground' | 'Power' | 'Other'; net: string; x: number; y: number; rotation: number }>;
    texts?: Array<{ id?: string; pageId?: string; pageName?: string; text: string; x: number; y: number }>;
    pages?: import('../types/eda').SchematicPageSummary[];
    captureCoverage?: import('../types/eda').SchematicCaptureCoverage;
    pageName?: string;
  };
  pcb?: {
    /** UUID of the PCB document ALL primitives below were read from. */
    documentUuid?: string;
    /**
     * True only when the audited document was re-confirmed by re-reading the
     * component count before lines/pads/vias/pours were collected. False means
     * those geometry arrays were deliberately left empty.
     */
    sameDocumentConfirmed?: boolean;
    components?: Array<{
      id?: string;
      designator: string;
      package?: string;
      x?: number;
      y?: number;
      rotation?: number;
      layer?: string;
      width?: number;
      height?: number;
      pads?: Array<{ number?: string; net?: string; x?: number; y?: number; width?: number; height?: number; shape?: string }>;
    }>;
    lines?: Array<{ id?: string; net?: string; layer?: string; width?: number; points?: Array<{ x: number; y: number }> }>;
    arcs?: Array<{
      id?: string;
      net?: string;
      layer?: string;
      width?: number;
      startX: number;
      startY: number;
      endX: number;
      endY: number;
      angle: number;
    }>;
    vias?: Array<{ id?: string; net?: string; x?: number; y?: number; drill?: number; outer?: number; viaType?: number }>;
    pads?: RawPad[];
    pours?: Array<{
      net?: string;
      layer?: string;
      name?: string;
      priority?: number;
      fillMethod?: string;
      primitiveId?: string;
      hasGeometry?: boolean;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      polygon?: Array<{ x: number; y: number }>;
      fillCount?: number;
    }>;
    pourSummary?: { borders: number; filled: number };
    regions?: Array<{
      primitiveId?: string;
      name?: string;
      layer?: string;
      layerId?: number;
      ruleType?: number[];
      shapeType?: 'circle' | 'rect' | 'polygon' | 'unsupported';
      centerX?: number;
      centerY?: number;
      radius?: number;
      rawShapeTag?: string;
      hasGeometry?: boolean;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      polygon?: Array<{ x: number; y: number }>;
    }>;
    silkTexts?: Array<{ text?: string; x?: number; y?: number; height?: number; rotation?: number; layer?: string }>;
    board?: {
      widthMil?: number;
      heightMil?: number;
      originXMil?: number;
      originYMil?: number;
      layers?: number;
      outlinePoints?: Array<{ x: number; y: number }>;
    };
  };
  /** Official schematic export (SVG markup) — rendered verbatim as 还原视图. */
  schSvg?: string | null;
  /** Fallback PNG snapshot when the multi-page export only yields a zip. */
  schImage?: string | null;
  schViewBox?: string | null;
  /** Base64 data URL of the real PCB canvas snapshot. */
  pcbImage?: string | null;
  schPageName?: string;
  pcbDocumentName?: string;
  /** Result of the editor's own `pcb_Drc.checkDetailed()`. */
  drc?: {
    document: string;
    state: string;
    total: number;
    violations: Array<{
      errorType?: string;
      ruleName?: string;
      layerIds?: number[];
      position?: { x?: number; y?: number };
      obj1Type?: string;
      globalIndex?: string;
    }>;
  } | null;
  warnings?: string[];
  errors?: string[];
  rules?: OfficialRuleProfile | null;
  capturedAt?: string;
}

/* ------------------------------------------------------------------------- *
 * Capture script (runs inside the editor via `invoke`)
 * ------------------------------------------------------------------------- */

export function buildLiveCaptureScript(expectedDocument?: string): string {
  const expectedLiteral = JSON.stringify(expectedDocument || '');
  return String.raw`
${LIVE_PAD_GEOMETRY_JS}
const EXPECTED_PCB_UUID = ${expectedLiteral};
const tStart = Date.now();
const timingsMs = {};
const mark = async (label, fn) => {
  const s = Date.now();
  const res = await fn();
  timingsMs[label] = (timingsMs[label] || 0) + (Date.now() - s);
  return res;
};
const warnings = [];
const errors = [];
const num = (v, fb = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const pick = (o, fn, prop, fb) => {
  try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
  return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
};
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const str = (v, fb = '') => {
  if (v === undefined || v === null) return fb;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object') {
    const keys = ['name', 'title', 'text', 'value', 'label', 'displayName', 'designator'];
    for (let i = 0; i < keys.length; i++) {
      const t = v[keys[i]];
      if (typeof t === 'string' && t) return t;
    }
    return v.uuid ? String(v.uuid) : fb;
  }
  return fb;
};
const safe = async (fn, fb) => { try { return await fn(); } catch (e) { warnings.push(String(e && e.message ? e.message : e)); return fb; } };

// Parse EasyEDA Pro ComplexPolygon.polygon into native shape (CIRCLE / R / polygon) + bbox
const parseComplexPoly = (shape) => {
  const poly = shape && Array.isArray(shape.polygon) ? shape.polygon : (Array.isArray(shape) ? shape : null);
  if (!poly || !poly.length) return null;
  const tag = typeof poly[0] === 'string' ? poly[0].toUpperCase() : '';
  if (tag === 'CIRCLE' && poly.length >= 4) {
    // EasyEDA Pro native format: ['CIRCLE', centerX_mil, centerY_mil, radius_mil]
    const cx = num(poly[1], NaN), cy = num(poly[2], NaN), r = num(poly[3], NaN);
    if (![cx, cy, r].every(Number.isFinite) || !(r > 0)) return { shapeType: 'unsupported', rawShapeTag: 'CIRCLE' };
    return {
      shapeType: 'circle',
      centerX: cx,
      centerY: cy,
      radius: r,
      x: cx - r,
      y: cy - r,
      width: 2 * r,
      height: 2 * r,
      rawShapeTag: 'CIRCLE',
    };
  }
  if (tag === 'R' && poly.length >= 5) {
    const rx = num(poly[1], NaN), ry = num(poly[2], NaN), rw = num(poly[3], NaN), rh = num(poly[4], NaN);
    if (![rx, ry, rw, rh].every(Number.isFinite) || !(rw > 0) || !(rh > 0)) return { shapeType: 'unsupported', rawShapeTag: 'R' };
    // EasyEDA Pro 'R' stores top-left (rx, ry) with bottom edge at ry - rh
    const yMin = ry - rh;
    const pts = [
      { x: rx, y: yMin },
      { x: rx + rw, y: yMin },
      { x: rx + rw, y: ry },
      { x: rx, y: ry },
    ];
    return { shapeType: 'rect', x: rx, y: yMin, width: rw, height: rh, polygon: pts, rawShapeTag: 'R' };
  }
  const pts = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const pushPt = (px, py) => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    pts.push({ x: px, y: py });
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  };
  let i = 0;
  while (i < poly.length) {
    const tok = poly[i];
    if (typeof tok === 'string') {
      const up = tok.toUpperCase();
      if (up === 'ARC' && i + 3 < poly.length) {
        // ['ARC', angle, endX, endY]
        pushPt(num(poly[i + 2], NaN), num(poly[i + 3], NaN));
        i += 4;
      } else {
        i += 1;
      }
      continue;
    }
    if (i + 1 < poly.length && typeof poly[i + 1] !== 'string') {
      pushPt(num(tok, NaN), num(poly[i + 1], NaN));
      i += 2;
    } else {
      i += 1;
    }
  }
  if (pts.length >= 3 && maxX > minX && maxY > minY) {
    return { shapeType: 'polygon', x: minX, y: minY, width: maxX - minX, height: maxY - minY, polygon: pts, rawShapeTag: tag || 'POLYGON' };
  }
  return { shapeType: 'unsupported', rawShapeTag: tag || 'UNKNOWN' };
};

const info = await mark('projectInfo', () => safe(() => eda.dmt_Project.getCurrentProjectInfo(), null));
const board = arr(info && info.data ? info.data : info)[0] || null;
const projectUuid = info && info.uuid ? String(info.uuid) : undefined;
const projectName = (info && (info.friendlyName || info.name)) || (board && (board.name || board.title)) || 'LCEDA Live Project';

const actDoc = async (uuid, waitMs = 8000) => {
  if (!uuid) return null;
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(uuid);
    try { await eda.dmt_EditorControl.waitForDocumentReady(tabId || uuid, waitMs); } catch (e) {}
    return tabId || uuid;
  } catch (e) {
    warnings.push('openDocument failed: ' + uuid + ' ' + (e && e.message ? e.message : e));
    return null;
  }
};
const readWithRetry = async (fn) => {
  let list = arr(await safe(fn, []));
  if (list.length) return list;
  await new Promise((r) => setTimeout(r, 200));
  return arr(await safe(fn, []));
};

// Remember active tab to restore after read-only capture
let restoreUuid = null;
const curDocInfo = await safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo(), null);
if (curDocInfo && curDocInfo.uuid) restoreUuid = String(curDocInfo.uuid);

const schInfos = await mark('allSchematics', () => safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), [])).then(arr);
const pcbInfos = await mark('allPcbs', () => safe(() => eda.dmt_Pcb.getAllPcbsInfo(), [])).then(arr);
const schPageList = [];
for (const si of schInfos) {
  for (const pg of arr(si && si.page)) {
    if (pg && pg.uuid) schPageList.push({ schematic: str(si.name), page: str(pg.name), uuid: String(pg.uuid) });
  }
}
if (!schPageList.length && schInfos[0] && schInfos[0].uuid) {
  schPageList.push({ schematic: str(schInfos[0].name), page: 'P1', uuid: String(schInfos[0].uuid) });
}

// ---------- PHASE 1: PCB CAPTURE FIRST (single activation, ~5s on 343-comp 4-layer board) ----------
const pcbUuidOf = (p) => String((p && p.uuid) || '');
const preferredPcb =
  (EXPECTED_PCB_UUID ? pcbInfos.find((p) => pcbUuidOf(p) === EXPECTED_PCB_UUID) : null) ||
  pcbInfos.find((p) => pcbUuidOf(p) && pcbUuidOf(p) === String(restoreUuid || '')) ||
  pcbInfos[0] ||
  null;

let pcbRaw = [];
let pcbDocumentName = '';
let pcbTabId = null;
let auditedPcbUuid = '';

if (preferredPcb && pcbUuidOf(preferredPcb)) {
  const targetUuid = pcbUuidOf(preferredPcb);
  if (curDocInfo && String(curDocInfo.uuid) === targetUuid) {
    pcbTabId = targetUuid;
  } else {
    pcbTabId = await mark('openPcb', () => actDoc(targetUuid, 10000));
  }
  if (pcbTabId) {
    pcbDocumentName = str(preferredPcb.name) || '';
    auditedPcbUuid = targetUuid;
    pcbRaw = await mark('pcb_Comp.getAll', () => readWithRetry(() => eda.pcb_PrimitiveComponent.getAll()));
  }
}
if (!pcbRaw.length && !EXPECTED_PCB_UUID && pcbInfos.length) {
  for (const target of pcbInfos) {
    if (!pcbUuidOf(target) || target === preferredPcb) continue;
    const opened = await actDoc(pcbUuidOf(target), 10000);
    if (!opened) continue;
    pcbRaw = await readWithRetry(() => eda.pcb_PrimitiveComponent.getAll());
    if (pcbRaw.length) { pcbDocumentName = str(target.name) || pcbDocumentName; pcbTabId = opened; auditedPcbUuid = pcbUuidOf(target); break; }
  }
}
if (pcbInfos.length > 1) {
  warnings.push('Project contains ' + pcbInfos.length + ' PCB documents; audited "' + (pcbDocumentName || 'first') + '" only');
}
if (!pcbRaw.length) warnings.push('PCB read returned 0 footprints: no PCB document could be activated');

const activeAfterPcb = await safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo(), null);
const sameDocConfirmed = Boolean(auditedPcbUuid && pcbRaw.length > 0 && activeAfterPcb && String(activeAfterPcb.uuid) === auditedPcbUuid);
if (pcbRaw.length && !sameDocConfirmed) {
  warnings.push('PCB 几何未全部纳入本次采集：无法确认当前文档仍是已审计的 PCB「' + (pcbDocumentName || auditedPcbUuid) + '」');
}

const pcbComponents = pcbRaw.map((c) => ({
  id: str(pick(c, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
  designator: str(pick(c, 'getState_Designator', 'designator', '')),
  package: str(pick(c, 'getState_Footprint', 'footprint', '')) || undefined,
  x: num(pick(c, 'getState_X', 'x', NaN)),
  y: num(pick(c, 'getState_Y', 'y', NaN)),
  rotation: num(pick(c, 'getState_Rotation', 'rotation', 0), 0),
  layer: str(pick(c, 'getState_Layer', 'layer', 1)) || '1',
  width: num(pick(c, 'getState_Width', 'width', NaN)),
  height: num(pick(c, 'getState_Height', 'height', NaN)),
  pads: arr(pick(c, 'getState_Pads', 'pads', [])).map((p) => ({
    number: String(pick(p, 'getState_Number', 'number', '') || ''),
    net: pick(p, 'getState_Net', 'net', undefined) || undefined,
    x: num(pick(p, 'getState_X', 'x', NaN)),
    y: num(pick(p, 'getState_Y', 'y', NaN)),
    width: num(pick(p, 'getState_Width', 'width', NaN)),
    height: num(pick(p, 'getState_Height', 'height', NaN)),
    shape: String(pick(p, 'getState_Shape', 'shape', 'rect') || 'rect')
  }))
})).filter((c) => c.designator);

const lineClass = (() => {
  for (const n of ['pcb_PrimitiveLine', 'pcb_PrimitiveTrack', 'pcb_PrimitiveWire']) {
    try { if (eda[n]) return eda[n]; } catch (e) {}
  }
  return null;
})();
const pcbLines = [];
if (lineClass && sameDocConfirmed) {
  const rawLines = await mark('pcb_Line.getAll', () => safe(() => lineClass.getAll(), [])).then(arr);
  for (const t of rawLines) {
    const sx = num(pick(t, 'getState_StartX', 'startX', NaN)), sy = num(pick(t, 'getState_StartY', 'startY', NaN));
    const ex = num(pick(t, 'getState_EndX', 'endX', NaN)), ey = num(pick(t, 'getState_EndY', 'endY', NaN));
    const line = pick(t, 'getState_Line', 'line', null);
    const pts = [];
    if (Array.isArray(line)) {
      for (let i = 0; i + 1 < line.length; i += 2) {
        const x = num(line[i]), y = num(line[i + 1]);
        if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
      }
    } else if ([sx, sy, ex, ey].every(Number.isFinite)) {
      pts.push({ x: sx, y: sy }, { x: ex, y: ey });
    }
    if (pts.length >= 2 && [1,2,15,16].includes(Number(pick(t,'getState_Layer','layer',NaN)))) {
      pcbLines.push({
        id: str(pick(t, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
        net: str(pick(t, 'getState_Net', 'net', '')),
        layer: str(pick(t, 'getState_Layer', 'layer', 1)),
        width: num(pick(t, 'getState_LineWidth', 'lineWidth', pick(t, 'getState_Width', 'width', 0)), 0),
        points: pts
      });
    }
  }
}

// Native PCB arcs (A02)
const pcbArcs = [];
if (sameDocConfirmed && eda.pcb_PrimitiveArc && typeof eda.pcb_PrimitiveArc.getAll === 'function') {
  const rawArcs = await mark('pcb_Arc.getAll', () => safe(() => eda.pcb_PrimitiveArc.getAll(), [])).then(arr);
  for (const a of rawArcs) {
    const layNum = Number(pick(a, 'getState_Layer', 'layer', NaN));
    if (![1, 2, 15, 16].includes(layNum)) continue;
    const sx = num(pick(a, 'getState_StartX', 'startX', NaN));
    const sy = num(pick(a, 'getState_StartY', 'startY', NaN));
    const ex = num(pick(a, 'getState_EndX', 'endX', NaN));
    const ey = num(pick(a, 'getState_EndY', 'endY', NaN));
    const ang = num(pick(a, 'getState_ArcAngle', 'arcAngle', 0), 0);
    if (![sx, sy, ex, ey].every(Number.isFinite)) continue;
    pcbArcs.push({
      id: str(pick(a, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
      net: str(pick(a, 'getState_Net', 'net', '')),
      layer: String(layNum),
      width: num(pick(a, 'getState_LineWidth', 'lineWidth', 0), 0),
      startX: sx,
      startY: sy,
      endX: ex,
      endY: ey,
      angle: ang,
    });
  }
}

// Pads + bounded parallel pin ownership (32 concurrent chunks -> ~40ms instead of 343 sequential IPC)
const padRaw = sameDocConfirmed ? await mark('pcb_Pad.getAll', () => readWithRetry(() => eda.pcb_PrimitivePad.getAll())) : [];
const pcbPinOwners = [];
if (sameDocConfirmed && eda.pcb_PrimitiveComponent && typeof eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId === 'function') {
  await mark('pcb_PinOwners_batched', async () => {
    const BATCH = 32;
    for (let b = 0; b < pcbRaw.length; b += BATCH) {
      const slice = pcbRaw.slice(b, b + BATCH);
      const batchRes = await Promise.all(slice.map(async (c) => {
        const ref = str(pick(c, 'getState_Designator', 'designator', ''));
        if (!ref) return [];
        let pid = null;
        try { pid = c.globalIndex || (c.getState_PrimitiveId && c.getState_PrimitiveId()); } catch (e) {}
        if (!pid) return [];
        const pins = arr(await safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []));
        return pins.map((pin) => ({
          ref,
          number: str(pick(pin, 'getState_PadNumber', 'padNumber', '')),
          x: num(pick(pin, 'getState_X', 'x', NaN)),
          y: num(pick(pin, 'getState_Y', 'y', NaN)),
        }));
      }));
      for (const rows of batchRes) for (const r of rows) pcbPinOwners.push(r);
    }
  });
}
const pcbPads = padRaw.map((p) => {
  const shape = pick(p, 'getState_Pad', 'pad', null);
  const arrShape = Array.isArray(shape) ? shape : null;
  const layer = num(pick(p, 'getState_Layer', 'layer', 1), 1);
  const size = padGeometry(arrShape, pick(p, 'getState_Hole', 'hole', null), layer, num(pick(p, 'getState_Rotation', 'rotation', 0), 0),
    num(pick(p,'getState_X','x',NaN)), num(pick(p,'getState_Y','y',NaN)));
  return {
    number: str(pick(p, 'getState_PadNumber', 'padNumber', '')),
    net: str(pick(p, 'getState_Net', 'net', '')) || undefined,
    x: num(pick(p, 'getState_X', 'x', NaN)),
    y: num(pick(p, 'getState_Y', 'y', NaN)),
    ...size,
    shape: arrShape ? String(arrShape[0] || 'RECT') : 'RECT',
    layer
  };
}).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
// Fast spatial owner lookup by padNumber
const ownersByNum = new Map();
for (const ow of pcbPinOwners) {
  if (!Number.isFinite(ow.x) || !Number.isFinite(ow.y)) continue;
  let bucket = ownersByNum.get(ow.number);
  if (!bucket) { bucket = []; ownersByNum.set(ow.number, bucket); }
  bucket.push(ow);
}
for (const pad of pcbPads) {
  const bucket = ownersByNum.get(pad.number);
  if (!bucket) continue;
  let bestRef = '';
  let bestDist = 5;
  for (const owner of bucket) {
    const d = Math.hypot(owner.x - pad.x, owner.y - pad.y);
    if (d < bestDist) { bestDist = d; bestRef = owner.ref; }
  }
  if (bestRef) pad.ref = bestRef;
}

const pcbVias = (sameDocConfirmed ? await mark('pcb_Via.getAll', () => safe(() => eda.pcb_PrimitiveVia.getAll(), [])).then(arr) : []).map((v) => ({
  id: str(pick(v, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
  net: str(pick(v, 'getState_Net', 'net', '')),
  x: num(pick(v, 'getState_X', 'x', NaN)),
  y: num(pick(v, 'getState_Y', 'y', NaN)),
  drill: num(pick(v, 'getState_HoleDiameter', 'holeDiameter', NaN)),
  outer: num(pick(v, 'getState_Diameter', 'diameter', NaN)),
  viaType: num(pick(v, 'getState_ViaType', 'viaType', NaN)),
})).filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y));

// Pours + filled counts with REAL ComplexPolygon geometry (A03)
const pourRaw = sameDocConfirmed ? await mark('pcb_Pour.getAll', () => safe(() => eda.pcb_PrimitivePour.getAll(), [])).then(arr) : [];
const pouredRaw = sameDocConfirmed ? await mark('pcb_Poured.getAll', () => safe(() => eda.pcb_PrimitivePoured.getAll(), [])).then(arr) : [];
const fillCountByPourId = new Map();
for (const pf of pouredRaw) {
  const pid = str(pick(pf, 'getState_PourPrimitiveId', 'pourPrimitiveId', ''));
  if (!pid) continue;
  const fills = arr(pick(pf, 'getState_PourFills', 'pourFills', []));
  fillCountByPourId.set(pid, (fillCountByPourId.get(pid) || 0) + Math.max(1, fills.length));
}
const pcbPours = [];
for (const p of pourRaw) {
  const shape = pick(p, 'getState_ComplexPolygon', 'complexPolygon', null);
  const parsedPoly = parseComplexPoly(shape);
  let x = parsedPoly ? parsedPoly.x : NaN;
  let y = parsedPoly ? parsedPoly.y : NaN;
  let w = parsedPoly ? parsedPoly.width : NaN;
  let h = parsedPoly ? parsedPoly.height : NaN;
  if (!(w > 0 && h > 0 && Number.isFinite(x) && Number.isFinite(y))) {
    const box = pick(p, 'getState_BoundingBox', 'boundingBox', null);
    if (box && typeof box === 'object') {
      x = num(box.x !== undefined ? box.x : box.minX, NaN);
      y = num(box.y !== undefined ? box.y : box.minY, NaN);
      w = num(box.width !== undefined ? box.width : (box.maxX - box.minX), NaN);
      h = num(box.height !== undefined ? box.height : (box.maxY - box.minY), NaN);
    }
  }
  const pid = str(pick(p, 'getState_PrimitiveId', 'primitiveId', '')) || undefined;
  pcbPours.push({
    net: str(pick(p, 'getState_Net', 'net', '')) || '',
    layer: str(pick(p, 'getState_Layer', 'layer', '')) || '',
    name: str(pick(p, 'getState_PourName', 'pourName', '')) || undefined,
    priority: num(pick(p, 'getState_PourPriority', 'pourPriority', NaN), NaN),
    fillMethod: str(pick(p, 'getState_PourFillMethod', 'pourFillMethod', '')) || undefined,
    primitiveId: pid,
    hasGeometry: Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0,
    x: Number.isFinite(x) ? x : undefined,
    y: Number.isFinite(y) ? y : undefined,
    width: w > 0 ? w : undefined,
    height: h > 0 ? h : undefined,
    polygon: parsedPoly ? parsedPoly.polygon : undefined,
    fillCount: pid ? (fillCountByPourId.get(pid) || 0) : undefined,
  });
}
const poursWithoutGeometry = pcbPours.filter((p) => !p.hasGeometry).length;
if (poursWithoutGeometry) warnings.push(poursWithoutGeometry + ' 个铺铜边框的几何无法序列化（已标 geometryEstimated）');
const pourSummary = { borders: pcbPours.length, filled: pouredRaw.length };

// Prohibited / keepout regions with REAL ComplexPolygon & CIRCLE geometry (A03 / B04)
const pcbRegions = [];
const regionRaw = sameDocConfirmed && eda.pcb_PrimitiveRegion && typeof eda.pcb_PrimitiveRegion.getAll === 'function'
  ? await mark('pcb_Region.getAll', () => safe(() => eda.pcb_PrimitiveRegion.getAll(), [])).then(arr)
  : [];
for (const r of regionRaw) {
  const shape = pick(r, 'getState_ComplexPolygon', 'complexPolygon', null);
  const parsedPoly = parseComplexPoly(shape);
  const isCircle = parsedPoly && parsedPoly.shapeType === 'circle';
  let x = parsedPoly && Number.isFinite(parsedPoly.x) ? parsedPoly.x : NaN;
  let y = parsedPoly && Number.isFinite(parsedPoly.y) ? parsedPoly.y : NaN;
  let w = parsedPoly && Number.isFinite(parsedPoly.width) ? parsedPoly.width : NaN;
  let h = parsedPoly && Number.isFinite(parsedPoly.height) ? parsedPoly.height : NaN;
  if (!(w > 0 && h > 0 && Number.isFinite(x) && Number.isFinite(y))) {
    const box = pick(r, 'getState_BoundingBox', 'boundingBox', null);
    if (box && typeof box === 'object') {
      x = num(box.x !== undefined ? box.x : box.minX, NaN);
      y = num(box.y !== undefined ? box.y : box.minY, NaN);
      w = num(box.width !== undefined ? box.width : (box.maxX - box.minX), NaN);
      h = num(box.height !== undefined ? box.height : (box.maxY - box.minY), NaN);
    }
  }
  const rt = pick(r, 'getState_RuleType', 'ruleType', []);
  const rawLayerVal = pick(r, 'getState_Layer', 'layer', '');
  const layerNum = num(rawLayerVal, NaN);
  pcbRegions.push({
    primitiveId: str(pick(r, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
    name: str(pick(r, 'getState_RegionName', 'regionName', '')) || undefined,
    layer: str(rawLayerVal) || '',
    layerId: Number.isFinite(layerNum) ? layerNum : undefined,
    ruleType: Array.isArray(rt) ? rt.map((v) => Number(v)).filter(Number.isFinite) : [],
    shapeType: parsedPoly ? parsedPoly.shapeType : 'unsupported',
    centerX: isCircle ? parsedPoly.centerX : undefined,
    centerY: isCircle ? parsedPoly.centerY : undefined,
    radius: isCircle ? parsedPoly.radius : undefined,
    rawShapeTag: parsedPoly ? parsedPoly.rawShapeTag : undefined,
    hasGeometry: Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0,
    x: Number.isFinite(x) ? x : undefined,
    y: Number.isFinite(y) ? y : undefined,
    width: w > 0 ? w : undefined,
    height: h > 0 ? h : undefined,
    polygon: parsedPoly && parsedPoly.polygon ? parsedPoly.polygon : undefined,
  });
}

// ---------- Official design rules (the ones the DRC engine actually enforces) ----------
// Every heuristic threshold in the audit used to be invented (0.35 mm power
// track, 0.2 mm clearance) and contradicted the editor's own rule set, so a
// board that passed DRC got flagged. Read the real config instead.
const ruleProfile = { source: 'none' };
try {
  const cfgFull = await eda.pcb_Drc.getCurrentRuleConfiguration();
  const cfg = cfgFull && cfgFull.config ? cfgFull.config : cfgFull;
  ruleProfile.configName = str(cfgFull && cfgFull.name) || '';
  const ruleMm = (node, value) => {
    const unit = String(node?.unit || '').trim().toLowerCase();
    if (unit !== 'mm' && unit !== 'mil') throw Error('规则缺少可识别的长度单位');
    const n = num(value, NaN);
    return unit === 'mil' ? Number((n * 0.0254).toFixed(8)) : n;
  };
  const oneOz = (node) => {
    if (!node) return null;
    const selected = Object.values(node).find(item => item?.isSetDefault === true);
    if (selected) return selected;
    if (node.copperThickness1oz) return node.copperThickness1oz;
    const k = Object.keys(node)[0];
    return k ? node[k] : null;
  };
  // Track width
  const trackNode = oneOz(cfg && cfg.Physics ? cfg.Physics.Track : null);
  const trackForm = trackNode && trackNode.form && trackNode.form.data ? trackNode.form.data['1'] : null;
  if (trackForm) {
    ruleProfile.minTrackWidthMm = ruleMm(trackNode, trackForm.minValue);
    ruleProfile.defaultTrackWidthMm = ruleMm(trackNode, trackForm.defaultValue);
    ruleProfile.maxTrackWidthMm = ruleMm(trackNode, trackForm.maxValue);
  }
  // Clearance matrix: rows/columns are primitive kinds, convert using the spacing group unit.
  const spacingNode = oneOz(cfg && cfg.Spacing ? cfg.Spacing['Safe Spacing'] : null);
  const table = spacingNode && spacingNode.tables ? spacingNode.tables['1'] : null;
  if (table && Array.isArray(table.content) && Array.isArray(spacingNode.row)) {
    const rows = spacingNode.row;
    const cols = spacingNode.column || rows;
    const flat = [];
    for (let i = 0; i < table.content.length; i++) {
      for (let j = 0; j < (table.content[i] || []).length; j++) {
        const v = ruleMm(spacingNode, table.content[i][j]);
        if (!Number.isFinite(v) || v <= 0) continue;
        // The matrix is stored lower-triangular: row i only carries columns
        // 0..i. Mirror each cell so "Track vs everything else" is complete.
        flat.push({ a: String(rows[i] || ''), b: String(cols[j] || ''), mm: v });
        if (String(rows[i] || '') !== String(cols[j] || '')) {
          flat.push({ a: String(cols[j] || ''), b: String(rows[i] || ''), mm: v });
        }
      }
    }
    ruleProfile.clearanceMatrix = flat.slice(0, 220);
    const trackRow = flat.filter((e) => e.a === 'Track');
    if (trackRow.length) {
      const self = trackRow.find((e) => e.b === 'Track');
      const other = trackRow.filter((e) => e.b !== 'Track').map((e) => e.mm);
      ruleProfile.minClearanceMm = self ? self.mm : Math.min.apply(null, trackRow.map((e) => e.mm));
      if (other.length) ruleProfile.minClearanceOtherMm = Math.min.apply(null, other);
    }
    if (!Number.isFinite(ruleProfile.minClearanceMm) && flat.length) {
      ruleProfile.minClearanceMm = Math.min.apply(null, flat.map((e) => e.mm));
    }
  }
  // Via geometry
  const viaNode = oneOz(cfg && cfg.Physics ? cfg.Physics['Via Size'] : null);
  const viaForm = viaNode && viaNode.form ? viaNode.form : null;
  if (viaForm) {
    ruleProfile.viaOuterMinMm = ruleMm(viaNode, viaForm.viaOuterdiameterMin);
    ruleProfile.viaOuterDefaultMm = ruleMm(viaNode, viaForm.viaOuterdiameterDefault);
    ruleProfile.viaInnerMinMm = ruleMm(viaNode, viaForm.viaInnerdiameterMin);
    ruleProfile.viaInnerDefaultMm = ruleMm(viaNode, viaForm.viaInnerdiameterDefault);
  }
  ruleProfile.normalizedUnit = 'mm';
  ruleProfile.source = 'official';
} catch (e) {
  for (const key of Object.keys(ruleProfile)) if (key !== 'source') delete ruleProfile[key];
  warnings.push('官方设计规则读取失败，审查将回退到保守默认值: ' + (e && e.message ? e.message : e));
}

// Stackup (layer count, copper thickness, dielectric) — used by impedance hints.
const activeCopperLayers = await safe(() => eda.pcb_Layer.getTheNumberOfCopperLayers(), null);
try {
  const st = await eda.pcb_Layer.getStackup();
  const layers = st && Array.isArray(st.layers) ? st.layers : [];
  if (layers.length) {
    let total = 0;
    ruleProfile.stackup = {
      copperLayers: layers.filter((l) => String(l.kind) === 'copper').length,
      layers: layers.map((l) => ({
        layerId: num(l.layerId, NaN),
        name: str(l.layerName),
        type: str(l.layerType),
        kind: str(l.kind),
        material: l.material === null || l.material === undefined ? undefined : str(l.material),
        // Stackup thickness comes back in mil, same as primitive coordinates.
        thicknessMm: num(l.thickness, 0) * 0.0254,
        permittivity: num(l.permittivity, 0),
      })),
    };
    for (const l of layers) {
      const th = num(l.thickness, 0);
      if (Number.isFinite(th) && th > 0) total += th;
    }
    ruleProfile.stackup.totalThicknessMm = Number((total * 0.0254).toFixed(3));
    if (activeCopperLayers && ruleProfile.stackup.copperLayers !== activeCopperLayers) {
      warnings.push('编辑器铜层数 ' + activeCopperLayers + ' 与物理叠层铜层数 ' + ruleProfile.stackup.copperLayers + ' 不一致，阻抗和投板前需核实物理叠层');
    }
  }
} catch (e) {}


const silkClass = (function () {
  for (const n of ['pcb_PrimitiveString', 'pcb_PrimitiveText']) {
    try { if (eda[n]) return eda[n]; } catch (e) {}
  }
  return null;
})();
if (!silkClass) warnings.push('Silkscreen text class (pcb_PrimitiveString) unavailable');
const silkTexts = arr(await safe(() => (silkClass ? silkClass.getAll() : []), [])).map((t) => ({
  text: str(pick(t, 'getState_Text', 'text', '')),
  x: num(pick(t, 'getState_X', 'x', NaN)),
  y: num(pick(t, 'getState_Y', 'y', NaN)),
  height: num(pick(t, 'getState_Height', 'height', pick(t, 'getState_FontSize', 'fontSize', 0)), 0),
  rotation: num(pick(t, 'getState_Rotation', 'rotation', NaN), NaN),
  layer: String(pick(t, 'getState_Layer', 'layer', ''))
})).filter((t) => t.text && Number.isFinite(t.x) && Number.isFinite(t.y));

// ---------- Board outline (layer 11) ----------
// Outline primitives expose plain properties (layer / polygon), not getState_*
// accessors. A rectangle arrives as polygon.polygon = ['R', x, y, w, h, ...]
// where y is the TOP edge and Y grows downwards. Absolute primitive
// coordinates are later normalised against this origin so that edge checks
// compare like with like.
let boardMinX = Infinity, boardMinY = Infinity, boardMaxX = -Infinity, boardMaxY = -Infinity;
const addOutlinePoint = (x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (x < boardMinX) boardMinX = x;
  if (x > boardMaxX) boardMaxX = x;
  if (y < boardMinY) boardMinY = y;
  if (y > boardMaxY) boardMaxY = y;
};
const outlineRaw = arr(await safe(() => eda.pcb_PrimitivePolyline.getAll(), []))
  .filter((p) => String(pick(p, 'getState_LayerId', 'layerId', pick(p, 'getState_Layer', 'layer', ''))) === '11');
let outlinePoints = [];
const lineVertices = [];
for (const p of outlineRaw) {
  const poly = pick(p, 'getState_Polygon', 'polygon', null);
  const inner = poly && poly.polygon ? poly.polygon : poly;
  const line = pick(p, 'getState_Line', 'line', null);
  if (Array.isArray(line)) {
    for (let i = 0; i + 1 < line.length; i += 2) {
      const lx = num(line[i], NaN), ly = num(line[i + 1], NaN);
      addOutlinePoint(lx, ly);
      if (Number.isFinite(lx) && Number.isFinite(ly)) lineVertices.push({ x: lx, y: ly });
    }
  }
  if (Array.isArray(inner)) {
    if (inner[0] === 'R' && inner.length >= 5) {
      const rx = num(inner[1], NaN), ry = num(inner[2], NaN);
      const rw = num(inner[3], NaN), rh = num(inner[4], NaN);
      const rot = num(inner[5], 0);
      if (Math.abs(rot) > 0.01) warnings.push('Board outline is rotated; bounding box may be conservative');
      try { outlinePoints = rectOutline(inner); } catch { warnings.push('矩形板框轮廓未确认，仅提供尺寸'); }
      addOutlinePoint(rx, ry);
      addOutlinePoint(rx + rw, ry - rh);
    } else {
      const polyPts = [];
      let idx = 0;
      while (idx < inner.length) {
        const tok = inner[idx];
        if (typeof tok === 'string') { idx += 1; continue; }
        if (idx + 1 < inner.length && typeof inner[idx + 1] !== 'string') {
          const px = num(tok, NaN), py = num(inner[idx + 1], NaN);
          addOutlinePoint(px, py);
          if (Number.isFinite(px) && Number.isFinite(py)) polyPts.push({ x: px, y: py });
          idx += 2;
        } else {
          idx += 1;
        }
      }
      if (polyPts.length >= 3 && polyPts.length > outlinePoints.length) {
        outlinePoints = polyPts;
      }
    }
  }
}
if (!outlinePoints.length && lineVertices.length >= 6) {
  const deduped = [];
  for (const pt of lineVertices) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.5) deduped.push(pt);
  }
  if (deduped.length >= 3) outlinePoints = deduped;
}
if (outlineRaw.length && !(boardMaxX > boardMinX)) {
  warnings.push('Board outline primitive found but its coordinates were not readable');
}
if (!(boardMaxX > boardMinX)) {
  // No usable outline: derive a padded box from footprints so relative
  // geometry still works, and say so explicitly.
  for (const c of pcbComponents) addOutlinePoint(c.x, c.y);
  if (boardMaxX > boardMinX) {
    boardMinX -= 100; boardMinY -= 100; boardMaxX += 100; boardMaxY += 100;
    warnings.push('Board outline not found; board size estimated from footprint bounding box');
  }
}
const widthMil = boardMaxX > boardMinX ? boardMaxX - boardMinX : 0;
const heightMil = boardMaxY > boardMinY ? boardMaxY - boardMinY : 0;
const originXMil = Number.isFinite(boardMinX) ? boardMinX : 0;
const originYMil = Number.isFinite(boardMinY) ? boardMinY : 0;

/* ------------------------------------------------------------------------- *
 * Official artifacts — faithful restore
 * The editor can render its own document, so we no longer re-draw everything
 * by hand: the exported schematic SVG and a real PCB canvas snapshot are the
 * ground truth the user sees in EDA Pro.
 * ------------------------------------------------------------------------- */
// Blob/File -> data URL, chunked so a 400 KB PNG does not blow the argument
// limit of String.fromCharCode.apply.
const blobToDataUrl = async (blob) => {
  if (!blob) return null;
  try {
    if (typeof blob.arrayBuffer !== 'function') return null;
    const buf = new Uint8Array(await blob.arrayBuffer());
    if (!buf.length) return null;
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < buf.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
    }
    const mime = blob.type || 'image/png';
    return 'data:' + mime + ';base64,' + btoa(bin);
  } catch (e) {
    warnings.push('render image encode failed: ' + (e && e.message ? e.message : e));
    return null;
  }
};

// --- PCB: fit the whole board, then snapshot exactly what the editor draws.
let pcbImage = null;
try { await eda.dmt_EditorControl.zoomToAllPrimitives(); } catch (e) {}
pcbImage = await safe(async () => {
  const blob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTabId || undefined);
  return await blobToDataUrl(blob);
}, null);
if (!pcbImage) warnings.push('PCB canvas snapshot unavailable (getCurrentRenderedAreaImage)');

// --- Official DRC: the editor's own rule engine, same result the user sees in
// the DRC panel. Reported verbatim so we never invent violations.
let drc = null;
let officialRatlines;
let schematicCheck;
try {
  const detail = await eda.pcb_Drc.checkDetailed();
  const rawViolations = Array.isArray(detail) ? detail : detail?.violations ?? detail?.items;
  const activePcb = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (sameDocConfirmed && auditedPcbUuid && activePcb?.uuid === auditedPcbUuid && Array.isArray(rawViolations) &&
      (detail.totalCount == null || (Number.isSafeInteger(detail.totalCount) && detail.totalCount >= 0))) {
    const normalized = [];
    for (const v of rawViolations) {
      const pos = v && v.position ? v.position : null;
      normalized.push({
        errorType: str(v && v.errorType),
        ruleName: str(v && v.ruleName),
        layerIds: arr(v && v.layerIds).map((n) => num(n, NaN)).filter((n) => Number.isFinite(n)),
        position: pos ? { x: num(pos.x, NaN), y: num(pos.y, NaN) } : undefined,
        obj1Type: str(v && v.obj1Type) || undefined,
        globalIndex: str(v && v.globalIndex) || undefined
      });
    }
    drc = {
      document: pcbDocumentName || '',
      state: str(detail.state) || 'measured',
      total: Math.max(detail.totalCount ?? 0, normalized.length),
      violations: normalized
    };
  } else {
    warnings.push('官方 DRC 未返回结果（checkDetailed）');
  }
} catch (e) {
  warnings.push('官方 DRC 不可用：' + (e && e.message ? e.message : e));
}

if (sameDocConfirmed && auditedPcbUuid) {
  const rats = await safe(() => eda.pcb_Document.getRatlines(), null);
  const active = await safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo(), null);
  if (active?.uuid === auditedPcbUuid && Number.isSafeInteger(rats?.total) && rats.total >= 0) officialRatlines = rats.total;
  else warnings.push('客户端未返回匹配的飞线结果');
}

// --- PHASE 2: Schematic Netlist + ERC + Fast Multi-Page Component Sweep ---
const schComponents = [];
const schWires = [];
const schBoxes = [];
const schFlags = [];
const schCaptureMeta = { texts: [], pages: [], captureCoverage: undefined };
const seenDesignators = {};
let netlist = null;
let schSvg = null;
let schImage = null;
let schViewBox = null;
let schPageName = '';

const schPreferred =
  schPageList.find((p) => String(p.uuid) === String(restoreUuid || '')) ||
  schPageList[0] ||
  null;

if (schPreferred && schPreferred.uuid) {
  const openedSch = await mark('openSchPreferred', () => actDoc(String(schPreferred.uuid), 8000));
  if (openedSch) {
    schPageName = schPreferred.page || schPreferred.schematic || '';
    // Netlist gives ALL components + ALL pins across ALL 21 pages in ~100ms!
    netlist = await mark('getNetlistFile', () => safe(async () => {
      const f = await eda.sch_ManufactureData.getNetlistFile('NET', 'Protel2');
      return f ? await f.text() : null;
    }, null));
    if (!netlist) warnings.push('Netlist unavailable: open a schematic page and retry for pin-level connectivity');

    // Full-schematic ERC (~700ms across all pages)
    const pairs = await safe(() => eda.dmt_Board.getAllBoardsInfo(), []);
    const pair = arr(pairs).find(b => sameDocConfirmed && b?.uuid && auditedPcbUuid && b.pcb?.uuid === auditedPcbUuid &&
      arr(b.schematic?.page || b.schematic?.pages).some(page => page.uuid === schPreferred.uuid));
    if (pair) {
      const list = await mark('sch_Drc.check', () => safe(() => eda.sch_Drc.check(true, false, true), null));
      const active = await safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo(), null);
      if (active?.uuid === schPreferred.uuid && Array.isArray(list) &&
          list.every(v => ['fatalError','error','warn'].includes(v?.type) && typeof v.rule === 'string')) {
        schematicCheck = {
          pageId: schPreferred.uuid, boardId: pair.uuid, pcbId: auditedPcbUuid, ranAt: new Date().toISOString(),
          errors: list.filter(v => v.type !== 'warn').length, warnings: list.filter(v => v.type === 'warn').length,
          violations: list.map(v => ({ level: v.type, rule: v.rule, net: str(v.net) || undefined,
            primitives: arr(v.primitives).map(p => str(p?.name)).filter(Boolean) })),
        };
      } else warnings.push('原理图检查结果未确认');
    } else warnings.push('无法确认原理图与 PCB 属于同一板卡');

    // Preview image: use fast canvas snapshot for multi-page projects (avoids multi-page getSvgFile/getPngFile hang)
    if (schPageList.length <= 1) {
      const svgFile = await mark('sch_getSvg', () => safe(() => eda.sch_ManufactureData.getSvgFile('capture'), null));
      if (svgFile && String(svgFile.type || '').indexOf('svg') >= 0 && typeof svgFile.text === 'function') {
        const text = await safe(() => svgFile.text(), null);
        if (text && text.length > 200 && text.indexOf('<svg') >= 0) {
          schSvg = text;
          const m = /viewBox="([^"]+)"/.exec(text);
          if (m) schViewBox = m[1];
        }
      }
    }
    if (!schSvg) {
      schImage = await mark('sch_RenderedImg', () => safe(async () => {
        const blob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(openedSch || undefined);
        return await blobToDataUrl(blob);
      }, null));
    }
    if (!schSvg && !schImage) warnings.push('原理图官方导出不可用，还原视图将回退到拓扑重绘');

    // B01: Complete multi-page schematic capture (ALL pages: wires, components, boxes, netFlags, texts, buses)
    // Separate single-page preview (above) from complete per-page audit data (below).
    const sweepStart = Date.now();
    const schTexts = [];
    const schPagesSummary = [];
    const failedPages = [];
    const missingCategories = [];
    const schUuidMain = (board && board.schematic && board.schematic.uuid) ? String(board.schematic.uuid) : (schInfos[0] && schInfos[0].uuid ? String(schInfos[0].uuid) : undefined);

    if (!eda.sch_PrimitiveJunction || typeof eda.sch_PrimitiveJunction.getAll !== 'function') {
      missingCategories.push({ category: 'junctions', reason: 'EasyEDA Pro API does not expose sch_PrimitiveJunction.getAll() in this version' });
    }
    if (!eda.sch_PrimitiveNoConnect || typeof eda.sch_PrimitiveNoConnect.getAll !== 'function') {
      missingCategories.push({ category: 'noConnects', reason: 'EasyEDA Pro API does not expose sch_PrimitiveNoConnect.getAll() in this version' });
    }
    if (!eda.sch_PrimitiveRectangle || typeof eda.sch_PrimitiveRectangle.getAll !== 'function') {
      missingCategories.push({ category: 'boxes', reason: 'sch_PrimitiveRectangle.getAll() unavailable' });
    }
    if (!eda.sch_PrimitiveBus || typeof eda.sch_PrimitiveBus.getAll !== 'function') {
      missingCategories.push({ category: 'buses', reason: 'sch_PrimitiveBus.getAll() unavailable' });
    }

    const pageOrder = [schPreferred, ...schPageList.filter((p) => p.uuid !== schPreferred.uuid)];
    for (let pi = 0; pi < pageOrder.length; pi++) {
      const pageRef = pageOrder[pi];
      const pgStart = Date.now();
      if (pi > 0 && pageRef.uuid) {
        const op = await actDoc(pageRef.uuid, 8000);
        if (!op) {
          failedPages.push({ uuid: String(pageRef.uuid), name: pageRef.page || '', reason: 'openDocument failed' });
          schPagesSummary.push({
            index: pi + 1, uuid: String(pageRef.uuid), name: pageRef.page || '', schematicName: pageRef.schematic || '',
            captured: false, verifiedUuid: false, error: 'openDocument failed', durationMs: Date.now() - pgStart,
            wireCount: 0, componentCount: 0, boxCount: 0, netFlagCount: 0, textCount: 0, busCount: 0,
          });
          continue;
        }
      }
      const curPg = await safe(() => eda.dmt_SelectControl.getCurrentDocumentInfo(), null);
      const verifiedUuid = Boolean(curPg && String(curPg.uuid) === String(pageRef.uuid));
      if (!verifiedUuid) {
        const reason = 'active page UUID mismatch: expected ' + pageRef.uuid + ', got ' + (curPg && curPg.uuid);
        failedPages.push({ uuid: String(pageRef.uuid), name: pageRef.page || '', reason });
        warnings.push('原理图页 ' + (pageRef.page || pageRef.uuid) + ' 校验失败: ' + reason);
        schPagesSummary.push({
          index: pi + 1, uuid: String(pageRef.uuid), name: pageRef.page || '', schematicName: pageRef.schematic || '',
          captured: false, verifiedUuid: false, error: reason, durationMs: Date.now() - pgStart,
          wireCount: 0, componentCount: 0, boxCount: 0, netFlagCount: 0, textCount: 0, busCount: 0,
        });
        continue;
      }

      const pgUuid = String(pageRef.uuid);
      const pgName = pageRef.page || '';
      let pgComps = 0, pgFlags = 0, pgWires = 0, pgBoxes = 0, pgTexts = 0, pgBuses = 0;

      const schRaw = await readWithRetry(() => eda.sch_PrimitiveComponent.getAll());
      for (const c of schRaw) {
        const ctype = str(pick(c, 'getState_ComponentType', 'componentType', '')).toLowerCase();
        const designator = str(pick(c, 'getState_Designator', 'designator', ''));
        const pid = str(pick(c, 'getState_PrimitiveId', 'primitiveId', '')) || undefined;
        if (ctype === 'netflag' || ctype === 'netport' || ctype === 'sheet' || !designator || designator.startsWith('#')) {
          const net = str(pick(c, 'getState_Net', 'net', pick(c, 'getState_Name', 'name', ''))).trim();
          const fx = num(pick(c, 'getState_X', 'x', NaN));
          const fy = num(pick(c, 'getState_Y', 'y', NaN));
          const frot = ((num(pick(c, 'getState_Rotation', 'rotation', 0), 0) % 360) + 360) % 360;
          if (Number.isFinite(fx) && Number.isFinite(fy) && net) {
            const kind = /^(GND|AGND|DGND|PGND|VSS)$/i.test(net)
              ? 'Ground'
              : /^(\+?3V3|3\.3V|\+?5V|\+?12V|\+?24V|VCC|VDD|VBUS|VIN|VOUT)/i.test(net)
              ? 'Power'
              : 'Other';
            schFlags.push({
              id: pid,
              pageId: pgUuid,
              pageName: pgName,
              flagType: ctype === 'netport' ? 'netport' : ctype === 'sheet' ? 'sheet' : 'netflag',
              kind, net, x: fx, y: fy, rotation: frot,
            });
            pgFlags++;
          }
          continue;
        }
        // Keep multi-unit symbols distinct by primitiveId while tracking unique designator
        const compKey = pid || (pgUuid + ':' + designator);
        if (seenDesignators[compKey]) continue;
        seenDesignators[compKey] = true;
        const lcsc = pick(c, 'getState_SupplierId', 'supplierId', null) || pick(c, 'getState_LcscPart', 'lcscPart', null);
        const addBom = pick(c, 'getState_AddIntoBom', 'addIntoBom', undefined);
        const addPcb = pick(c, 'getState_AddIntoPcb', 'addIntoPcb', undefined);
        const mir = pick(c, 'getState_Mirror', 'mirror', undefined);
        schComponents.push({
          id: pid,
          schematicUuid: schUuidMain,
          pageId: pgUuid,
          pageName: pgName,
          designator,
          value: str(pick(c, 'getState_Value', 'value', '')),
          name: str(pick(c, 'getState_Name', 'name', designator), designator),
          lcscPart: lcsc ? str(lcsc) : undefined,
          manufacturer: str(pick(c, 'getState_Manufacturer', 'manufacturer', '')) || undefined,
          mpn: str(pick(c, 'getState_ManufacturerId', 'manufacturerId', '')) || undefined,
          addIntoBom: typeof addBom === 'boolean' ? addBom : undefined,
          addIntoPcb: typeof addPcb === 'boolean' ? addPcb : undefined,
          footprint: str(pick(c, 'getState_FootprintName', 'footprintName', pick(c, 'getState_Footprint', 'footprint', ''))) || undefined,
          x: num(pick(c, 'getState_X', 'x', NaN)),
          y: num(pick(c, 'getState_Y', 'y', NaN)),
          rotation: ((num(pick(c, 'getState_Rotation', 'rotation', 0), 0) % 360) + 360) % 360,
          mirror: typeof mir === 'boolean' ? mir : undefined,
          pins: []
        });
        pgComps++;
      }

      // Capture ALL wires on EVERY page (B01: never drop pages > 1!)
      const schWireRaw = arr(await safe(() => eda.sch_PrimitiveWire.getAll(), []));
      for (const w of schWireRaw) {
        const line = pick(w, 'getState_Line', 'line', null);
        const pts = [];
        if (Array.isArray(line)) {
          for (let k = 0; k + 1 < line.length; k += 2) {
            const x = num(line[k]), y = num(line[k + 1]);
            if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
          }
        } else {
          const sx = num(pick(w, 'getState_StartX', 'startX', NaN)), sy = num(pick(w, 'getState_StartY', 'startY', NaN));
          const ex = num(pick(w, 'getState_EndX', 'endX', NaN)), ey = num(pick(w, 'getState_EndY', 'endY', NaN));
          if ([sx, sy, ex, ey].every(Number.isFinite)) pts.push({ x: sx, y: sy }, { x: ex, y: ey });
        }
        if (pts.length >= 2) {
          schWires.push({
            id: str(pick(w, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
            pageId: pgUuid,
            pageName: pgName,
            net: str(pick(w, 'getState_Net', 'net', '')),
            points: pts,
          });
          pgWires++;
        }
      }

      // Capture module boxes / rectangles on EVERY page
      if (eda.sch_PrimitiveRectangle && typeof eda.sch_PrimitiveRectangle.getAll === 'function') {
        const rectRaw = arr(await safe(() => eda.sch_PrimitiveRectangle.getAll(), []));
        for (const r of rectRaw) {
          const rx = num(pick(r, 'getState_TopLeftX', 'topLeftX', pick(r, 'getState_X', 'x', NaN)));
          const ry = num(pick(r, 'getState_TopLeftY', 'topLeftY', pick(r, 'getState_Y', 'y', NaN)));
          const rw = num(pick(r, 'getState_Width', 'width', NaN));
          const rh = num(pick(r, 'getState_Height', 'height', NaN));
          if ([rx, ry, rw, rh].every(Number.isFinite) && rw > 0 && rh > 0) {
            schBoxes.push({
              id: str(pick(r, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
              pageId: pgUuid,
              pageName: pgName,
              x: rx,
              yTop: ry,
              width: rw,
              height: rh,
            });
            pgBoxes++;
          }
        }
      }

      // Capture texts & buses on EVERY page
      if (eda.sch_PrimitiveText && typeof eda.sch_PrimitiveText.getAll === 'function') {
        const txtRaw = arr(await safe(() => eda.sch_PrimitiveText.getAll(), []));
        for (const t of txtRaw) {
          const content = str(pick(t, 'getState_Content', 'content', pick(t, 'getState_Text', 'text', ''))).trim();
          const tx = num(pick(t, 'getState_X', 'x', NaN));
          const ty = num(pick(t, 'getState_Y', 'y', NaN));
          if (content && Number.isFinite(tx) && Number.isFinite(ty)) {
            schTexts.push({
              id: str(pick(t, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
              pageId: pgUuid,
              pageName: pgName,
              text: content,
              x: tx,
              y: ty,
            });
            pgTexts++;
          }
        }
      }
      if (eda.sch_PrimitiveBus && typeof eda.sch_PrimitiveBus.getAll === 'function') {
        const busRaw = arr(await safe(() => eda.sch_PrimitiveBus.getAll(), []));
        pgBuses = busRaw.length;
      }

      schPagesSummary.push({
        index: pi + 1,
        uuid: pgUuid,
        name: pgName,
        schematicName: pageRef.schematic || '',
        captured: true,
        verifiedUuid: true,
        durationMs: Date.now() - pgStart,
        wireCount: pgWires,
        componentCount: pgComps,
        boxCount: pgBoxes,
        netFlagCount: pgFlags,
        textCount: pgTexts,
        busCount: pgBuses,
      });
    }
    timingsMs.schSweepAllPages = Date.now() - sweepStart;
    if (failedPages.length) {
      warnings.push('部分原理图页采集失败 (' + failedPages.length + '/' + pageOrder.length + '): ' + failedPages.map(p => p.name || p.uuid).join(', '));
    }
    schCaptureMeta.texts = schTexts;
    schCaptureMeta.pages = schPagesSummary;
    schCaptureMeta.captureCoverage = {
      schematicUuid: schUuidMain,
      totalPages: pageOrder.length,
      capturedPages: schPagesSummary.filter(p => p.captured).length,
      failedPages,
      partialCapture: failedPages.length > 0,
      rawUnits: '10mil',
      missingCategories,
    };
  }
}

// Put the editor back on the tab the user was working on.
if (restoreUuid) { try { await mark('restoreTab', () => actDoc(restoreUuid, 6000)); } catch (e) {} }
timingsMs.totalScriptMs = Date.now() - tStart;

return {
  ok: true,
  editorVersion: await safe(() => eda.sys_Environment.getEditorCurrentVersion(), null),
  projectUuid,
  projectName,
  pcbDocumentName: pcbDocumentName || undefined,
  timingsMs,
  netlistFormat: 'Protel2',
  netlist,
  schSvg,
  schImage,
  schViewBox,
  schPageName: schPageName || undefined,
  pcbImage,
  drc,
  officialRatlines,
  schematicCheck,
  schematic: {
    components: schComponents,
    wires: schWires,
    boxes: schBoxes,
    netFlags: schFlags,
    texts: schCaptureMeta.texts,
    pages: schCaptureMeta.pages,
    captureCoverage: schCaptureMeta.captureCoverage,
    pageName: board && board.schematic && arr(board.schematic.page)[0] ? arr(board.schematic.page)[0].name : undefined,
  },
  pcb: {
    documentUuid: auditedPcbUuid || undefined,
    sameDocumentConfirmed: sameDocConfirmed,
    components: pcbComponents,
    lines: pcbLines,
    arcs: pcbArcs,
    vias: pcbVias,
    pads: pcbPads,
    pours: pcbPours,
    pourSummary,
    regions: pcbRegions,
    silkTexts,
    board: {
      widthMil,
      heightMil,
      originXMil,
      originYMil,
      layers: activeCopperLayers ?? undefined,
      outlinePoints: outlinePoints.length >= 3 ? outlinePoints : undefined,
    }
  },
  warnings,
  errors,
  rules: ruleProfile,
  capturedAt: new Date().toISOString()
};
`;
}

export const LCEDA_CAPTURE_SCRIPT = buildLiveCaptureScript();

/* ------------------------------------------------------------------------- *
 * Protel2 netlist parser
 * ------------------------------------------------------------------------- */

function partCode(input?:string) {
  const v=input?.trim();
  return v && /^C\d+$/i.test(v)?v.toUpperCase():undefined;
}

export interface NetlistComponentMeta {
  supplierConflict?: string;
  designator: string;
  footprint?: string;
  value?: string;
  lcscPart?: string;
}

export interface ParsedNetlist {
  components: NetlistComponentMeta[];
  nets: Array<{ name: string; pins: Array<{ designator: string; pin: string }> }>;
  /** Lookup key `${designator}-${pin}` → net name. */
  pinNet: Map<string, string>;
  /** Lookup designator → net name → pin numbers. */
  componentPins: Map<string, Array<{ pin: string; net: string }>>;
  warnings: string[];
}

const LCSC_RE = /^C\d{3,}$/i;
const FOOTPRINT_HINT_RE = /^(?:\d{4}|R\d{4}|C\d{4}|L\d{4}|SOT|SOIC|SSOP|TSSOP|MSOP|QFN|DFN|LQFP|TQFP|BGA|DIP|SIP|TO-?\d|SOD|DO-?\d|LED|USB|HDR|PINHD|CONN|XTAL|HC-49|SMD)/i;

/**
 * Parses a Protel2 netlist.
 * Component blocks: `[` designator / footprint / comment `]`
 * Net blocks:       `(` netName / `R1-1 U2-5 ...` `)`
 */
export function parseProtelNetlist(text: string): ParsedNetlist {
  const warnings: string[] = [];
  const components: NetlistComponentMeta[] = [];
  const nets: ParsedNetlist['nets'] = [];
  const pinNet = new Map<string, string>();
  const componentPins = new Map<string, Array<{ pin: string; net: string }>>();

  if (!text || !text.trim()) {
    return { components, nets, pinNet, componentPins, warnings: ['Empty netlist text'] };
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim());

  type Mode = 'idle' | 'component' | 'net';
  let mode: Mode = 'idle';
  let raw: string[] = [];

  /**
   * JLCEDA's "Protel2" export is NOT the classic three-line-per-part format.
   * Each component block is a flat list of key/value pairs where the value is
   * the next non-empty line:
   *   [ DESIGNATOR / U1 / FOOTPRINT / LQFP-48 / PARTTYPE / STM32F103C8T6 ... ]
   * Optional fields (Channel ID, Unique ID, ...) are frequently blank, so the
   * pairing shifts and index-based parsing misreads every field. Locate each
   * field by its key name instead.
   */
  // Keys are tried in priority order: a block may carry both "LCSC Part Name"
  // and "Supplier Part", and only the latter holds the bare C-number.
  const fieldOf = (block: string[], keys: string[]): string | undefined => {
    const wanted = keys.map((k) => k.toLowerCase());
    for (const key of wanted) {
      for (let i = 0; i < block.length; i++) {
        if (!block[i] || block[i].toLowerCase() !== key) continue;
        for (let j = i + 1; j < block.length; j++) {
          if (!block[j]) continue;
          // A missing value must not swallow the following key.
          if (wanted.includes(block[j].toLowerCase())) return undefined;
          return block[j];
        }
      }
    }
    return undefined;
  };

  const flushComponent = () => {
    const block = raw;
    raw = [];
    const designator = fieldOf(block, ['DESIGNATOR', 'DESIGNATOR NAME', 'REFDES', 'REFERENCE']);
    if (!designator) {
      if (block.some(Boolean)) warnings.push('Component block without DESIGNATOR was skipped');
      return;
    }
    const footprint = fieldOf(block, ['FOOTPRINT', 'PACKAGE']);
    // A blank Supplier Part is a missing value. Never consume the next field as a code.
    const exact = (key:string) => {
      const i=block.findIndex(v=>v.toUpperCase()===key);
      return i<0?undefined:cleanField(block[i+1]);
    };
    const lcsc = ['SUPPLIER PART','LCSC PART','LCSC PART NAME'].map(key=>partCode(exact(key))).find(Boolean);
    const designValue=exact('VALUE');
    const value = (/^[CRL]\d/i.test(designator) && designValue) || fieldOf(block, ['PARTTYPE', 'PART TYPE', 'VALUE', 'COMMENT', 'DEVICE']);
    const supplier=exact('SUPPLIER FOOTPRINT');
    const pkg=footprint?.match(/^[CRL](\d{4})$/i)?.[1];
    const supplierConflict=pkg && supplier && /^\d{4}$/.test(supplier) && pkg!==supplier
      ? [designator,'设计',designValue,footprint,'与供应商信息',exact('LCSC PART NAME'),supplier,'封装不一致，请核对'].filter(Boolean).join(' ')
      : undefined;
    components.push({ designator, footprint, value, lcscPart: lcsc, supplierConflict });
  };

  const flushNet = () => {
    const entries = raw.filter(Boolean);
    raw = [];
    if (!entries.length) return;
    const name = entries[0];
    const pins: Array<{ designator: string; pin: string }> = [];
    for (const line of entries.slice(1)) {
      // Format: "designator-pin footprint-pin pinType". Only the first token is
      // a real pin reference; the remaining tokens describe the pad and would
      // otherwise be mistaken for extra components.
      const token = line.split(/\s+/)[0];
      if (!token) continue;
      // Designators may contain dashes (e.g. HDR-M_2.54_1x20P-1), so split on the last one.
      const cut = token.lastIndexOf('-');
      if (cut <= 0 || cut >= token.length - 1) continue;
      const designator = token.slice(0, cut).trim();
      const pin = token.slice(cut + 1).trim();
      if (!designator || !pin) continue;
      pins.push({ designator, pin });
      pinNet.set(`${designator}-${pin}`, name);
      const list = componentPins.get(designator) ?? [];
      list.push({ pin, net: name });
      componentPins.set(designator, list);
    }
    if (!pins.length) {
      warnings.push(`Net "${name}" has no pin references`);
      return;
    }
    nets.push({ name, pins });
  };

  for (const line of lines) {
    if (!line) {
      // Blank lines are meaningful inside component blocks: they mark empty values.
      if (mode === 'component' || mode === 'net') raw.push('');
      continue;
    }
    if (line === '[') {
      if (mode === 'component') flushComponent();
      if (mode === 'net') flushNet();
      mode = 'component';
      raw = [];
      continue;
    }
    if (line === ']') {
      if (mode === 'component') flushComponent();
      mode = 'idle';
      raw = [];
      continue;
    }
    if (line === '(') {
      if (mode === 'component') flushComponent();
      if (mode === 'net') flushNet();
      mode = 'net';
      raw = [];
      continue;
    }
    if (line === ')') {
      if (mode === 'net') flushNet();
      mode = 'idle';
      raw = [];
      continue;
    }
    if (mode === 'component' || mode === 'net') raw.push(line);
  }
  if (mode === 'component') flushComponent();
  if (mode === 'net') flushNet();

  if (!components.length) warnings.push('Netlist parsed 0 components: unexpected block layout');
  if (!nets.length) warnings.push('Netlist parsed 0 nets: only the component section was present');

  return { components, nets, pinNet, componentPins, warnings };
}

/* ------------------------------------------------------------------------- *
 * Capture → EdaProject mapping
 * ------------------------------------------------------------------------- */

const POWER_PIN_RE = /^(VDD|VCC|VBUS|VIN|VBAT|VSYS|3V3|5V|1V8|AVDD|DVDD|V\+|VCCIO|VDDA|VDDIO)/i;
const GROUND_PIN_RE = /^(GND|VSS|AGND|DGND|PGND|EP|EPAD|THERMAL)/i;
const OUTPUT_PIN_RE = /^(OUT|TX|TXD|TXD0|MISO|MOSI|SCK|SW|LX|BST|DOUT)/i;
const INPUT_PIN_RE = /^(IN|RX|RXD|RXD0|EN|NRST|RESET|BOOT|CS|NSS|INT|ALERT|FB|ADJ|VREF)/i;

function inferPinType(name: string, explicit?: string, categoryHint?: string): PinElectricalType {
  const declared = (explicit || '').toUpperCase();
  if (declared.includes('POWER') || declared === 'VCC' || declared === 'PWR' || declared === 'POWERIN') {
    if (declared.includes('OUT')) return 'POWER_OUT';
    // A generic "Power" pin on a connector/regulator output feeds the board.
    if (categoryHint === 'CONNECTOR' && !/^V(IN|BUS_IN)/i.test(name)) return 'POWER_OUT';
    return 'POWER_IN';
  }
  if (declared.includes('GND')) return 'GND';
  if (declared === 'OUTPUT' || declared === 'OUT') return 'OUTPUT';
  if (declared === 'INPUT' || declared === 'IN') return 'INPUT';
  if (declared.includes('BIDIR') || declared === 'IO') return 'IO';
  if (declared === 'NC' || declared === 'NOTCONNECTED') return 'NC';

  const n = name.toUpperCase();
  // A bus name does not specify driver direction or imply push-pull.
  if (/^(?:SCL|SDA)\d*$/.test(n)) return 'IO';
  if (/^VIN[+-]$/.test(n)) return 'ANALOG';
  if (GROUND_PIN_RE.test(n)) return 'GND';
  if (POWER_PIN_RE.test(n)) return 'POWER_IN';
  if (OUTPUT_PIN_RE.test(n)) return 'OUTPUT';
  if (INPUT_PIN_RE.test(n)) return 'INPUT';
  return 'IO';
}

/**
 * LCEDA leaves unresolved attribute placeholders such as "={Manufacturer Part}"
 * in the Value field when the part was placed before its properties were filled
 * in. Such a token must never reach the BOM or a finding message.
 */
function cleanField(v: string | undefined | null): string | undefined {
  if (v === undefined || v === null) return undefined;
  const t = String(v).trim();
  if (!t) return undefined;
  if (/^=\s*\{[^}]*\}$/.test(t)) return undefined;
  return t;
}

export function inferComponentCategory(valueName: string, footprint = ''): SchematicComponent['category'] {
  const s = `${valueName} ${footprint}`.toUpperCase();
  if (/(ESP32|STM32|RP2040|ATMEGA|CH32|GD32|NRF52|SAMD|MCU|单片机)/.test(s)) return 'MCU';
  if (/(TPS|AMS1117|LM2596|MP1584|SY8|RT\d|LDO|BUCK|BOOST|DC-?DC|XL4015|MT3608|TP4056|CH224)/.test(s)) return 'POWER';
  if (/(SHT|BME|BMP|AHT|DS18B20|MPU6050|SGP30|SENSOR)/.test(s)) return 'SENSOR';
  if (/(USB|TYPE-?C|HDR|HEADER|CONN|JST|PH\d|XH\d|KH|TERMINAL|排针|排母|座)/.test(s)) return 'CONNECTOR';
  if (/(CH340|CP210|FT232|MAX323|CAN|RS485|SN65|TJA|ISO)/.test(s)) return 'INTERFACE';
  if (/(XTAL|CRYSTAL|HC-49|OSC|晶振)/.test(s)) return 'CRYSTAL';
  return 'PASSIVE';
}

function designatorPrefix(designator: string): string {
  return (designator.match(/^[A-Za-z]+/)?.[0] ?? '').toUpperCase();
}

/**
 * Guesses footprint courtyard size when the capture has no library geometry.
 * Conservative values keep clearance checks from firing spuriously.
 */
function estimateFootprintSize(packageName: string, padCount: number): { width: number; height: number } {
  const p = (packageName || '').toUpperCase();
  if (/0402/.test(p)) return { width: 1.6, height: 1.0 };
  if (/0603/.test(p)) return { width: 2.4, height: 1.4 };
  if (/0805/.test(p)) return { width: 3.2, height: 1.8 };
  if (/1206/.test(p)) return { width: 4.5, height: 2.2 };
  if (/SOT-23|SOT23/.test(p)) return { width: 3.0, height: 3.0 };
  if (/SOT-223/.test(p)) return { width: 6.5, height: 7.0 };
  if (/SOIC-8|SOP-8/.test(p)) return { width: 5.0, height: 6.0 };
  if (/SOIC-16|SOP-16/.test(p)) return { width: 10.0, height: 6.0 };
  if (/LQFP-48|TQFP-48/.test(p)) return { width: 9.0, height: 9.0 };
  if (/LQFP-64/.test(p)) return { width: 12.0, height: 12.0 };
  if (/QFN-32/.test(p)) return { width: 5.0, height: 5.0 };
  if (/ESP32-?S3-?WROOM|ESP32-?WROOM|WROOM-?1|WROVER/.test(p)) return { width: 18.0, height: 25.5 };
  if (/TF110|TF-?01|MICROSD|SIM-SMD/.test(p)) return { width: 15.0, height: 15.5 };
  if (/KF2EDG|3\.81|P3\.81|5\.08|P5\.08|TERMINAL/.test(p)) {
    const pitch = /5\.08/.test(p) ? 5.08 : 3.81;
    const cols = Math.max(2, padCount || 2);
    return { width: Number((cols * pitch + 2.4).toFixed(1)), height: 8.5 };
  }
  if (/SMA[_-]|SMB[_-]|SMC[_-]/.test(p)) return { width: 5.2, height: 3.0 };
  if (/USB-?C|TYPE-?C/.test(p)) return { width: 9.0, height: 7.5 };
  if (padCount >= 40) return { width: 14.0, height: 14.0 };
  if (padCount >= 16) return { width: 8.0, height: 8.0 };
  return { width: 2.5, height: 2.5 };
}

function layerFromId(layer: unknown): PcbTrack['layer'] {
  const v = String(layer ?? '').toUpperCase();
  if (v === '1' || v === 'TOP' || v === 'TOP_LAYER') return 'TOP';
  if (v === '2' || v === 'BOTTOM' || v === 'BOT_LAYER' || v === 'BOTTOM_LAYER') return 'BOTTOM';
  if (v === '15' || v === 'INNER1') return 'INNER1';
  return 'INNER2';
}

export interface LiveCaptureOptions {
  /** Override board rules; defaults are JLCPCB 2-layer standard process. */
  rules?: { minTraceMm?: number; minSpaceMm?: number; minDrillMm?: number; layers?: 2 | 4 };
  projectId?: string;
  projectName?: string;
}

export interface LiveCaptureResult {
  project: EdaProject;
  diagnostics: {
    pinSource: 'netlist' | 'primitive' | 'none';
    components: number;
    nets: number;
    footprints: number;
    tracks: number;
    arcs: number;
    pads: number;
    zones: number;
    regions: number;
    timingsMs?: Record<string, number>;
    warnings: string[];
    coverage: {
      componentsWithNetlist: number;
      tracksWithNet: number;
      boardFromOutline: boolean;
    };
  };
}

/**
 * Converts a raw capture into the `EdaProject` consumed by the deterministic
 * ERC/DRC/SI/DFM engine. Every degraded step is reported in `diagnostics.warnings`
 * instead of silently inventing data.
 */
export function buildProjectFromCapture(
  raw: RawLiveCapture,
  opts: LiveCaptureOptions = {}
): LiveCaptureResult {
  const warnings: string[] = [...(raw.warnings ?? [])];
  const parsed = raw.netlist ? parseProtelNetlist(raw.netlist) : null;
  if (parsed?.warnings?.length) warnings.push(...parsed.warnings);

  const metaByDesignator = new Map<string, NetlistComponentMeta>();
  for (const meta of parsed?.components ?? []) metaByDesignator.set(meta.designator, meta);

  const rawComponents = raw.schematic?.components ?? [];
  let componentsWithNetlist = 0;

  const schematicComponents: SchematicComponent[] = rawComponents.map((rc, idx) => {
    const meta = metaByDesignator.get(rc.designator);
    const netlistPins = parsed?.componentPins.get(rc.designator) ?? [];
    if (netlistPins.length) componentsWithNetlist += 1;

    const value = cleanField(rc.value) || cleanField(meta?.value) || cleanField(rc.name) || rc.designator;
    const footprint = cleanField(rc.footprint) || cleanField(meta?.footprint) || '';
    const category = inferComponentCategory(value, footprint);
    const primitivePins = rc.pins ?? [];
    const pinNumbers = new Set<string>([
      ...netlistPins.map((p) => p.pin),
      ...primitivePins.map((p) => p.number).filter(Boolean) as string[],
    ]);

    const pins: SchematicPin[] = Array.from(pinNumbers).map((num) => {
      const prim = primitivePins.find((p) => p.number === num);
      const netFromNetlist = netlistPins.find((p) => p.pin === num)?.net;
      const name = prim?.name || `P${num}`;
      return {
        number: num,
        name,
        type: inferPinType(name, prim?.type, category),
        net: netFromNetlist ?? prim?.net ?? undefined,
        ...(Number.isFinite(prim?.x as number) ? { x: prim?.x } : {}),
        ...(Number.isFinite(prim?.y as number) ? { y: prim?.y } : {}),
        ...(Number.isFinite(prim?.rotation as number) ? { rotation: prim?.rotation } : {}),
      };
    });

    // If no pin numbers at all, keep declared pins (names only) so rules still see them.
    if (!pins.length) {
      for (const p of primitivePins) {
        pins.push({
          number: p.number || String(pins.length + 1),
          name: p.name || 'PIN',
          type: inferPinType(p.name || '', p.type, category),
          net: p.net,
        });
      }
    }

    return {
      id: rc.id || `live-sch-${rc.designator || idx}`,
      ...(rc.id ? { sourceId: rc.id } : {}),
      ...(rc.schematicUuid ? { schematicUuid: rc.schematicUuid } : {}),
      ...(rc.pageId ? { pageId: rc.pageId } : {}),
      ...(rc.pageName ? { pageName: rc.pageName } : {}),
      designator: rc.designator,
      name: cleanField(rc.name) || value,
      value,
      lcscPart: partCode(rc.lcscPart) || meta?.lcscPart,
      ...(rc.manufacturer ? { manufacturer: rc.manufacturer } : {}),
      ...(rc.mpn ? { mpn: rc.mpn } : {}),
      ...(typeof rc.addIntoBom === 'boolean' ? { addIntoBom: rc.addIntoBom } : {}),
      ...(typeof rc.addIntoPcb === 'boolean' ? { addIntoPcb: rc.addIntoPcb } : {}),
      supplierConflict: meta?.supplierConflict,
      footprint: footprint || 'UNKNOWN',
      category,
      x: Number.isFinite(rc.x as number) ? (rc.x as number) : 60 + (idx % 4) * 165,
      y: Number.isFinite(rc.y as number) ? (rc.y as number) : 60 + Math.floor(idx / 4) * 130,
      width: rc.pinBounds ? Math.max(40, rc.pinBounds.maxX - rc.pinBounds.minX) : 120,
      height: rc.pinBounds ? Math.max(40, rc.pinBounds.maxY - rc.pinBounds.minY) : 100,
      ...(Number.isFinite(rc.rotation as number) ? { rotation: rc.rotation } : {}),
      ...(typeof rc.mirror === 'boolean' ? { mirror: rc.mirror } : {}),
      rawUnits: '10mil',
      ...(rc.pinBounds ? { pinBounds: rc.pinBounds } : {}),
      visibleLabels: rc.visibleLabels?.filter(label=>!!cleanField(label)),
      pins,
    };
  });

  // Fall back to netlist-only components (e.g. multi-page designs where only one page is loaded).
  for (const meta of parsed?.components ?? []) {
    if (schematicComponents.some((c) => c.designator === meta.designator)) continue;
    const netlistPins = parsed?.componentPins.get(meta.designator) ?? [];
    schematicComponents.push({
      id: `live-sch-nl-${meta.designator}`,
      designator: meta.designator,
      name: cleanField(meta.value) || meta.designator,
      value: cleanField(meta.value) || meta.designator,
      lcscPart: meta.lcscPart,
      supplierConflict: meta.supplierConflict,
      footprint: meta.footprint || 'UNKNOWN',
      category: inferComponentCategory(`${meta.value ?? ''} ${meta.footprint ?? ''}`),
      x: 60,
      y: 60,
      width: 120,
      height: 100,
      pins: netlistPins.map((p) => ({
        number: p.pin,
        name: `P${p.pin}`,
        type: inferPinType(`P${p.pin}`),
        net: p.net,
      })),
    });
    warnings.push(`Component ${meta.designator} exists only in the netlist (symbol not captured)`);
  }

  const schematicWires: SchematicWire[] = (raw.schematic?.wires ?? [])
    .filter((w) => (w.points?.length ?? 0) >= 2)
    .map((w, i) => ({
      id: w.id || `live-wire-${i}`,
      ...(w.id ? { sourceId: w.id } : {}),
      ...(w.pageId ? { pageId: w.pageId } : {}),
      ...(w.pageName ? { pageName: w.pageName } : {}),
      rawUnits: '10mil',
      net: w.net || '',
      points: w.points as Array<{ x: number; y: number }>,
    }));

  const evidence=traceSchematic(schematicWires,schematicComponents);
  for(const wire of schematicWires){
    if(!wire.net)wire.net=evidence.trace(wire.points[0], wire.pageId).net;
  }

  const widthMm = raw.pcb?.board?.widthMil ? raw.pcb.board.widthMil * MIL_TO_MM : 80;
  const heightMm = raw.pcb?.board?.heightMil ? raw.pcb.board.heightMil * MIL_TO_MM : 60;

  // Primitive coordinates are absolute, while `board` only carries a size. Shift
  // everything onto a board-local origin so edge/collision checks compare
  // positions against 0..widthMm instead of the global drawing space.
  const originXMil = Number(raw.pcb?.board?.originXMil ?? 0) || 0;
  const originYMil = Number(raw.pcb?.board?.originYMil ?? 0) || 0;
  const posX = (v: number) => (Number.isFinite(v) ? (v - originXMil) * MIL_TO_MM : v);
  const posY = (v: number) => (Number.isFinite(v) ? (v - originYMil) * MIL_TO_MM : v);

  let tracksWithNet = 0;
  const tracks: PcbTrack[] = (raw.pcb?.lines ?? [])
    .filter((l) => (l.points?.length ?? 0) >= 2)
    .map((l, i) => {
      if (l.net) tracksWithNet += 1;
      return {
        id: l.id || `live-trk-${i}`,
        ...(l.id ? { sourceId: l.id } : {}),
        net: l.net || `UNKNOWN_${i}`,
        layer: layerFromId(l.layer),
        widthMm: l.width ? l.width * MIL_TO_MM : 0.2,
        points: (l.points as Array<{ x: number; y: number }>).map((p) => ({
          x: posX(p.x),
          y: posY(p.y),
        })),
      };
    });

  // Native PCB arcs (A02): preserve exact geometry without chord discretization
  const arcs: PcbArc[] = (raw.pcb?.arcs ?? [])
    .filter((a) => [a.startX, a.startY, a.endX, a.endY].every(Number.isFinite))
    .map((a, i) => {
      const startX = posX(a.startX);
      const startY = posY(a.startY);
      const endX = posX(a.endX);
      const endY = posY(a.endY);
      const sweepAngleDeg = Number.isFinite(a.angle) ? a.angle : 0;
      const chord = Math.hypot(endX - startX, endY - startY);
      const rad = (Math.abs(sweepAngleDeg) * Math.PI) / 180;
      let radiusMm: number | undefined;
      let arcLengthMm = chord;
      let centerX: number | undefined;
      let centerY: number | undefined;
      if (rad > 1e-6 && chord > 1e-6) {
        const s = Math.sin(rad / 2);
        if (s > 1e-9) {
          radiusMm = chord / (2 * s);
          arcLengthMm = radiusMm * rad;
          const h = radiusMm * Math.cos(rad / 2);
          const mx = (startX + endX) / 2;
          const my = (startY + endY) / 2;
          const ux = (endX - startX) / chord;
          const uy = (endY - startY) / chord;
          const sign = sweepAngleDeg >= 0 ? 1 : -1;
          centerX = Number((mx - sign * uy * h).toFixed(4));
          centerY = Number((my + sign * ux * h).toFixed(4));
        }
      }
      return {
        id: a.id || `live-arc-${i}`,
        ...(a.id ? { sourceId: a.id } : {}),
        net: a.net || `UNKNOWN_ARC_${i}`,
        layer: layerFromId(a.layer),
        widthMm: a.width ? a.width * MIL_TO_MM : 0.2,
        startX: Number(startX.toFixed(4)),
        startY: Number(startY.toFixed(4)),
        endX: Number(endX.toFixed(4)),
        endY: Number(endY.toFixed(4)),
        sweepAngleDeg: Number(sweepAngleDeg.toFixed(4)),
        ...(centerX !== undefined ? { centerX, centerY } : {}),
        ...(radiusMm !== undefined ? { radiusMm: Number(radiusMm.toFixed(4)) } : {}),
        arcLengthMm: Number(arcLengthMm.toFixed(4)),
      };
    });

  const footprints: PcbFootprint[] = (raw.pcb?.components ?? []).map((c, i) => {
    const schComp = schematicComponents.find((s) => s.designator === c.designator);
    const embeddedPads = (c.pads ?? [])
      .filter((p) => Number.isFinite(p.x as number) && Number.isFinite(p.y as number))
      .map<PcbPad>((p) => ({
        number: p.number || '1',
        net: p.net,
        x: posX(p.x as number),
        y: posY(p.y as number),
        width: (p.width || 0) * MIL_TO_MM,
        height: (p.height || 0) * MIL_TO_MM,
        shape: (p.shape === 'circle' || p.shape === 'oval' ? p.shape : 'rect') as PcbPad['shape'],
      }));

    const estimated = estimateFootprintSize(c.package || schComp?.footprint || '', embeddedPads.length);
    const w = Number.isFinite(c.width as number) && (c.width as number) > 0 ? (c.width as number) * MIL_TO_MM : estimated.width;
    const h = Number.isFinite(c.height as number) && (c.height as number) > 0 ? (c.height as number) * MIL_TO_MM : estimated.height;

    return {
      id: c.id || `live-fp-${c.designator || i}`,
      ...(c.id ? { sourceId: c.id } : {}),
      designator: c.designator,
      name: schComp?.value || c.package || c.designator,
      package: c.package || schComp?.footprint || 'UNKNOWN',
      x: posX(c.x as number),
      y: posY(c.y as number),
      rotation: c.rotation ?? 0,
      layer: layerFromId(c.layer) === 'BOTTOM' ? 'BOTTOM' : 'TOP',
      width: w,
      height: h,
      pads: embeddedPads,
    };
  });

  // Pads are captured as standalone primitives with absolute coordinates and no
  // parent link, so bind each one to the footprint whose courtyard contains it
  // (nearest centre wins). A pad that matches nothing is still kept on the
  // closest footprint so the geometry is never silently dropped.
  const rawPads = raw.pcb?.pads ?? [];
  let padsUnbound = 0;
  // Collect bare standalone SMD pads (e.g. NFC COB oval pads) that do not belong
  // to any placed component footprint, instead of silently discarding them.
  const customPads: PcbCustomPad[] = [];
  const pushCustomPad = (rp: RawPad, px: number, py: number) => {
    const shapeUpper = String(rp.shape || 'OVAL').toUpperCase();
    const mappedShape: PcbCustomPad['shape'] =
      shapeUpper.startsWith('ELLIPSE') || shapeUpper.startsWith('CIRC')
        ? 'ELLIPSE'
        : shapeUpper.startsWith('RECT')
        ? 'RECT'
        : 'OVAL';
    customPads.push({
      id: `live-cpad-${customPads.length}`,
      padNumber: rp.number || String(customPads.length + 1),
      net: rp.net || `PAD_${customPads.length + 1}`,
      x: Number(px.toFixed(4)),
      y: Number(py.toFixed(4)),
      widthMm: Number(((rp.width || 0) * MIL_TO_MM).toFixed(4)),
      heightMm: Number(((rp.height || 0) * MIL_TO_MM).toFixed(4)),
      rotation: rp.rotation ?? 0,
      shape: mappedShape,
      layer: layerFromId(rp.layer) === 'BOTTOM' ? 'BOTTOM' : 'TOP',
    });
  };
  const assignments: Array<{ fp: PcbFootprint; owned: boolean; score: number; pad: PcbPad }> = [];
  for (const rp of rawPads) {
    if (!Number.isFinite(rp.x as number) || !Number.isFinite(rp.y as number)) continue;
    const px = posX(rp.x as number);
    const py = posY(rp.y as number);
    let best: PcbFootprint | null = null;
    let bestScore = Infinity;
    // Prefer the live component-pin ownership when the capture provided it:
    // large THT headers extend well beyond their estimated courtyard box.
    if (rp.ref) {
      const owned = footprints.find((fp) => fp.designator === rp.ref);
      if (owned) {
        best = owned;
        bestScore = 0;
      }
    }
    if (!best) {
      for (const fp of footprints) {
        const hx = fp.width / 2;
        const hy = fp.height / 2;
        const dx = Math.abs(px - fp.x);
        const dy = Math.abs(py - fp.y);
        const inside = dx <= hx && dy <= hy;
        const score = Math.hypot(dx / Math.max(hx, 0.4), dy / Math.max(hy, 0.4)) + (inside ? 0 : 100);
        if (score < bestScore) {
          bestScore = score;
          best = fp;
        }
      }
    }
    if (!best) {
      padsUnbound += 1;
      pushCustomPad(rp, px, py);
      continue;
    }
    // A pad further than ~3 courtyards away belongs to nothing on this board.
    // Ownership-bound pads are exempt from this geometric guess.
    if (!rp.ref && bestScore > 104) {
      padsUnbound += 1;
      pushCustomPad(rp, px, py);
      continue;
    }
    assignments.push({
      fp: best,
      owned: rp.ref === best.designator,
      score: bestScore,
      pad: {
        number: rp.number || '',
        net: rp.net,
        x: Number((px - best.x).toFixed(4)),
        y: Number((py - best.y).toFixed(4)),
        width: (rp.spanX ?? rp.width ?? 0) * MIL_TO_MM,
        height: (rp.spanY ?? rp.height ?? 0) * MIL_TO_MM,
        throughHole: rp.throughHole,
        layer: rp.layer === 1 ? 'TOP' : rp.layer === 2 ? 'BOTTOM' : undefined,
        shape: /^(CIRC|ELLIPSE)/i.test(rp.shape || '') ? 'circle'
          : /^OVAL/i.test(rp.shape || '') ? 'oval' : 'rect',
      },
    });
  }

  // Physical shield tabs may share a pin number. Only accept repeats with confirmed ownership.
  assignments.sort((a, b) => Number(b.owned) - Number(a.owned) || a.score - b.score);
  for (const { fp, pad, owned } of assignments) {
    if (pad.number && fp.pads.some(p => p.number === pad.number &&
        (!owned || Math.hypot(p.x - pad.x, p.y - pad.y) < 0.001))) continue;
    if (!pad.number) pad.number = String(fp.pads.length + 1);
    fp.pads.push(pad);
  }
  if (rawPads.length && padsUnbound) {
    warnings.push(`${padsUnbound} 个独立焊盘未归属到封装（已保留为 customPads）`);
  }

  // NOTE: the courtyard box is deliberately NOT widened to enclose the pads.
  // Enclosing real pads inflated 0603/0805 courtyards by 3-5x and produced ~90
  // bogus PCB-COLLIDE findings. Pads are rendered from their own coordinates,
  // so they stay visible even when they poke outside the guessed box.

  // B05: Preserve original EasyEDA Pro primitiveId on every via (never overwrite with array index!)
  const vias: PcbVia[] = (raw.pcb?.vias ?? [])
    .filter((v) => Number.isFinite(v.x as number) && Number.isFinite(v.y as number))
    .map((v, i) => ({
      id: v.id || `live-via-${i}`,
      ...(v.id ? { sourceId: v.id } : {}),
      net: v.net || 'UNKNOWN',
      x: posX(v.x as number),
      y: posY(v.y as number),
      drillMm: v.drill ? v.drill * MIL_TO_MM : 0.3,
      outerMm: v.outer ? v.outer * MIL_TO_MM : 0.6,
      ...(Number.isFinite(v.viaType as number) ? { viaType: v.viaType } : {}),
    }));

  const zones: PcbZone[] = (raw.pcb?.pours ?? []).map((z, i) => {
    const polyMm = Array.isArray(z.polygon) && z.polygon.length >= 3
      ? z.polygon.map((pt) => ({ x: Number(posX(pt.x).toFixed(4)), y: Number(posY(pt.y).toFixed(4)) }))
      : undefined;
    const hasGeo =
      Boolean(polyMm) ||
      (Number.isFinite(z.x as number) && Number.isFinite(z.y as number) && Number.isFinite(z.width as number) && (z.width as number) > 0 && Number.isFinite(z.height) && (z.height as number) > 0);
    let zx = hasGeo && Number.isFinite(z.x as number) ? posX(z.x as number) : 0;
    let zy = hasGeo && Number.isFinite(z.y as number) ? posY(z.y as number) : 0;
    let zw = hasGeo && Number.isFinite(z.width as number) ? (z.width as number) * MIL_TO_MM : widthMm;
    let zh = hasGeo && Number.isFinite(z.height as number) ? (z.height as number) * MIL_TO_MM : heightMm;
    if (polyMm) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const pt of polyMm) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
      if (maxX > minX && maxY > minY) {
        zx = minX; zy = minY; zw = maxX - minX; zh = maxY - minY;
      }
    }
    return {
      id: z.primitiveId || `live-zone-${i}`,
      ...(z.primitiveId ? { sourceId: z.primitiveId } : {}),
      net: z.net || 'UNKNOWN',
      layer: layerFromId(z.layer),
      ...(z.name ? { name: z.name } : {}),
      ...(Number.isFinite(z.priority as number) ? { priority: z.priority } : {}),
      x: Number(zx.toFixed(4)),
      y: Number(zy.toFixed(4)),
      width: Number(zw.toFixed(4)),
      height: Number(zh.toFixed(4)),
      ...(polyMm ? { polygon: polyMm } : {}),
      ...(z.fillCount !== undefined ? { fillCount: z.fillCount } : {}),
      geometryEstimated: !hasGeo,
    };
  });

  // B04: Preserve native CIRCLE, rect, and polygon keepout regions without zero-size fallback
  const regions: PcbRegion[] = (raw.pcb?.regions ?? []).map((r, i) => {
    const isCircle =
      r.shapeType === 'circle' &&
      Number.isFinite(r.centerX as number) &&
      Number.isFinite(r.centerY as number) &&
      Number.isFinite(r.radius as number) &&
      (r.radius as number) > 0;
    const polyMm = Array.isArray(r.polygon) && r.polygon.length >= 3
      ? r.polygon.map((pt) => ({ x: Number(posX(pt.x).toFixed(4)), y: Number(posY(pt.y).toFixed(4)) }))
      : undefined;
    const hasGeo =
      isCircle ||
      Boolean(polyMm) ||
      (Number.isFinite(r.x as number) && Number.isFinite(r.y as number) && Number.isFinite(r.width as number) && (r.width as number) > 0 && Number.isFinite(r.height) && (r.height as number) > 0);
    let rx = hasGeo && Number.isFinite(r.x as number) ? posX(r.x as number) : 0;
    let ry = hasGeo && Number.isFinite(r.y as number) ? posY(r.y as number) : 0;
    let rw = hasGeo && Number.isFinite(r.width as number) ? (r.width as number) * MIL_TO_MM : 0;
    let rh = hasGeo && Number.isFinite(r.height as number) ? (r.height as number) * MIL_TO_MM : 0;
    let centerX: number | undefined;
    let centerY: number | undefined;
    let radiusMm: number | undefined;
    let areaMm2: number | undefined;

    if (isCircle) {
      centerX = Number(posX(r.centerX as number).toFixed(4));
      centerY = Number(posY(r.centerY as number).toFixed(4));
      radiusMm = Number(((r.radius as number) * MIL_TO_MM).toFixed(4));
      rx = Number((centerX - radiusMm).toFixed(4));
      ry = Number((centerY - radiusMm).toFixed(4));
      rw = Number((2 * radiusMm).toFixed(4));
      rh = Number((2 * radiusMm).toFixed(4));
      areaMm2 = Number((Math.PI * radiusMm * radiusMm).toFixed(4));
    } else if (polyMm) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      let area2 = 0;
      for (let pi = 0; pi < polyMm.length; pi++) {
        const pt = polyMm[pi];
        const nxt = polyMm[(pi + 1) % polyMm.length];
        area2 += pt.x * nxt.y - nxt.x * pt.y;
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
      if (maxX > minX && maxY > minY) {
        rx = minX; ry = minY; rw = maxX - minX; rh = maxY - minY;
      }
      areaMm2 = Number((Math.abs(area2) * 0.5).toFixed(4));
    }
    const rawLay = String(r.layer ?? '').trim().toUpperCase();
    const lay: PcbRegion['layer'] = rawLay === '12' || rawLay === 'ALL' || rawLay === 'MULTI' ? 'ALL' : layerFromId(r.layer);
    const layerIds = Number.isFinite(r.layerId as number) ? [r.layerId as number] : (rawLay === '12' ? [12] : undefined);
    const shapeType: PcbRegion['shapeType'] = isCircle
      ? 'circle'
      : r.shapeType === 'rect' || r.shapeType === 'polygon'
      ? r.shapeType
      : polyMm
      ? 'polygon'
      : 'unsupported';
    return {
      id: r.primitiveId || `live-region-${i}`,
      ...(r.primitiveId ? { sourceId: r.primitiveId } : {}),
      ...(r.name ? { name: r.name } : {}),
      layer: lay,
      ...(layerIds ? { layerIds } : {}),
      ruleTypes: Array.isArray(r.ruleType) ? r.ruleType : [],
      shapeType,
      ...(centerX !== undefined ? { centerX, centerY, radiusMm } : {}),
      ...(areaMm2 !== undefined ? { areaMm2 } : {}),
      ...(r.rawShapeTag ? { rawShapeTag: r.rawShapeTag } : {}),
      x: Number(rx.toFixed(4)),
      y: Number(ry.toFixed(4)),
      width: Number(rw.toFixed(4)),
      height: Number(rh.toFixed(4)),
      ...(polyMm ? { polygon: polyMm } : {}),
      geometryEstimated: !hasGeo,
    };
  });

  // Silkscreen text boxes are approximate: the capture only exposes position and
  // font height, so width is estimated from character count (flagged as estimated).
  const silkTexts = (raw.pcb?.silkTexts ?? [])
    .filter((s) => ['3','4','TOP','BOTTOM'].includes(String(s.layer).toUpperCase()) && s.text && s.height && s.height > 0 && Number.isFinite(s.x as number) && Number.isFinite(s.y as number))
    .map((s, i) => {
      const h = s.height! * MIL_TO_MM;
      const rotation = Number.isFinite(s.rotation) ? ((s.rotation! % 360) + 360) % 360 : undefined;
      const rad = (rotation ?? 0) * Math.PI / 180;
      const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
      const w = Math.max(h * 0.6, (s.text as string).length * h * 0.62);
      return {
        id: `live-silk-${i}`,
        text: (s.text as string).trim(),
        x: posX(s.x as number),
        y: posY(s.y as number),
        width: w*cos + h*sin,
        height: h*cos + w*sin,
        rotation,
        layer: (['4','BOTTOM'].includes(String(s.layer).toUpperCase()) ? 'BOTTOM' : 'TOP') as 'TOP' | 'BOTTOM',
        estimated: true,
      };
    });

  const pinSource: LiveCaptureResult['diagnostics']['pinSource'] = parsed    ? 'netlist'
    : rawComponents.some((c) => (c.pins?.length ?? 0) > 0)
    ? 'primitive'
    : 'none';

  if (pinSource === 'none' && rawComponents.length > 0) {
    warnings.push('未获得任何引脚/网络数据：请打开原理图图页后重新捕获，否则 ERC 只能做几何与器件级检查。');
  }
  if (rawComponents.length === 0 && (parsed?.components.length ?? 0) === 0) {
    warnings.push('未捕获到原理图器件：确认已打开工程且原理图图页可读。');
  }

  const capturedOutlineRaw = raw.pcb?.board?.outlinePoints;
  const capturedOutline =
    Array.isArray(capturedOutlineRaw) && capturedOutlineRaw.length >= 3
      ? capturedOutlineRaw
          .map((pt) => ({
            x: Number(posX(pt.x).toFixed(3)),
            y: Number(posY(pt.y).toFixed(3)),
          }))
          .filter((pt, idx, arrPts) => {
            if (idx === 0) return true;
            const prev = arrPts[idx - 1];
            return Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.05;
          })
      : undefined;

  const project: EdaProject = {
    id: opts.projectId ?? `live-${Date.now()}`,
    name: opts.projectName ?? raw.projectName ?? 'LCEDA Live Project',
    description: `从嘉立创EDA专业版实时捕获：${schematicComponents.length} 器件 / ${parsed?.nets.length ?? 0} 网络 / ${footprints.length} 封装 / ${tracks.length} 走线段。`,
    sourceFormat: 'epro',
    board: {
      widthMm: Math.max(20, Number(widthMm.toFixed(2))),
      heightMm: Math.max(20, Number(heightMm.toFixed(2))),
      layers: ((raw.pcb?.board?.layers === 4 || raw.rules?.stackup?.copperLayers === 4) ? 4 : (raw.pcb?.board?.layers === 2 || raw.rules?.stackup?.copperLayers === 2) ? 2 : opts.rules?.layers ?? 2) as 2 | 4,
      // Explicit overrides win, then the numbers the editor's DRC enforces.
      minTraceMm: opts.rules?.minTraceMm ?? raw.rules?.minTraceMm ?? raw.rules?.minTrackWidthMm ?? 0.127,
      minSpaceMm: opts.rules?.minSpaceMm ?? raw.rules?.minSpaceMm ?? raw.rules?.minClearanceMm ?? 0.127,
      minDrillMm: opts.rules?.minDrillMm ?? raw.rules?.minDrillMm ?? raw.rules?.viaInnerMinMm ?? 0.3,
      ...(capturedOutline && capturedOutline.length >= 3 ? { outline: capturedOutline } : {}),
    },
    schematic: {
      components: schematicComponents,
      wires: schematicWires,
      ...(raw.schematic?.boxes?.length ? { boxes: raw.schematic.boxes.map((b, i) => ({ ...b, id: b.id || `live-box-${i}`, ...(b.id ? { sourceId: b.id } : {}) })) } : {}),
      ...(raw.schematic?.netFlags?.length ? { netFlags: raw.schematic.netFlags.map((f, i) => ({ ...f, id: f.id || `live-flag-${i}`, ...(f.id ? { sourceId: f.id } : {}) })) } : {}),
      ...(raw.schematic?.texts?.length ? { texts: raw.schematic.texts.map((t, i) => ({ ...t, id: t.id || `live-txt-${i}`, ...(t.id ? { sourceId: t.id } : {}) })) } : {}),
      ...(raw.schematic?.pages?.length ? { pages: raw.schematic.pages } : {}),
      ...(raw.schematic?.captureCoverage ? { captureCoverage: raw.schematic.captureCoverage } : {}),
    },
    pcb: {
      footprints,
      tracks,
      ...(arcs.length ? { arcs } : {}),
      vias,
      zones,
      ...(regions.length ? { regions } : {}),
      ...(customPads.length ? { customPads } : {}),
      silkTexts,
    },
    datasheets: [],
    capture: {
      projectUuid: raw.projectUuid,
      timingsMs: raw.timingsMs,
      schSvg: raw.schSvg ?? null,
      schImage: raw.schImage ?? null,
      schViewBox: raw.schViewBox ?? null,
      pcbImage: raw.pcbImage ?? null,
      schPageName: raw.schPageName,
      pcbDocumentName: raw.pcbDocumentName,
      pcbDocumentId: raw.pcb?.sameDocumentConfirmed ? raw.pcb.documentUuid : undefined,
      officialRatlines: raw.pcb?.sameDocumentConfirmed && Number.isSafeInteger(raw.officialRatlines) && raw.officialRatlines! >= 0
        ? raw.officialRatlines : undefined,
      schematicCheck: raw.pcb?.sameDocumentConfirmed && raw.schematicCheck?.pcbId === raw.pcb.documentUuid
        ? raw.schematicCheck : undefined,
      officialDrc: raw.pcb?.sameDocumentConfirmed && raw.drc && Number.isSafeInteger(raw.drc.total) && raw.drc.total >= 0
        ? {
            document: raw.drc.document,
            state: raw.drc.state,
            total: raw.drc.total,
            ranAt: new Date().toISOString(),
            violations: (raw.drc.violations ?? []).map((v) => ({
              errorType: v.errorType || 'Unknown',
              ruleName: v.ruleName,
              layerIds: v.layerIds,
              // Normalised to board-local mm so markers line up with the render.
              x: Number.isFinite(v.position?.x as number) ? posX(Number(v.position?.x)) : undefined,
              y: Number.isFinite(v.position?.y as number) ? posY(Number(v.position?.y)) : undefined,
              objType: v.obj1Type,
              globalIndex: v.globalIndex,
            })),
          }
        : null,
      rules: raw.rules && raw.rules.source === 'official' ? raw.rules : null,
    },
  };

  return {
    project,
    diagnostics: {
      pinSource,
      components: schematicComponents.length,
      nets: parsed?.nets.length ?? 0,
      footprints: footprints.length,
      tracks: tracks.length,
      arcs: arcs.length,
      pads: footprints.reduce((n, f) => n + f.pads.length, 0),
      zones: zones.length,
      regions: regions.length,
      timingsMs: raw.timingsMs,
      warnings: Array.from(new Set(warnings)),
      coverage: {
        componentsWithNetlist,
        tracksWithNet,
        boardFromOutline: Boolean(raw.pcb?.board?.widthMil),
      },
    },
  };
}

/** Quality gate used before running a review: does the capture support ERC? */
export function assessCaptureReadiness(result: LiveCaptureResult): {
  ready: boolean;
  blockers: string[];
  level: 'full' | 'partial' | 'geometry_only';
} {
  const blockers: string[] = [];
  const { diagnostics, project } = result;
  if (project.schematic.components.length === 0) blockers.push('无原理图器件');
  if (diagnostics.pinSource === 'none') blockers.push('无引脚/网络数据（ERC 不可用）');
  if (project.pcb.footprints.length === 0) blockers.push('无 PCB 封装（协同/DRC 受限）');
  if (diagnostics.coverage.tracksWithNet === 0 && project.pcb.tracks.length > 0) {
    blockers.push('走线缺少网络名（间距/差分检查受限）');
  }
  const level: 'full' | 'partial' | 'geometry_only' =
    diagnostics.pinSource === 'netlist' && project.pcb.footprints.length > 0
      ? 'full'
      : project.schematic.components.length > 0
      ? 'partial'
      : 'geometry_only';
  return { ready: blockers.length === 0, blockers, level };
}

export type { BoardSelfReviewMetrics };

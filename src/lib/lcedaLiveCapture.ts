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
  PcbCustomPad,
  PcbFootprint,
  PcbPad,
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
  designator: string;
  value?: string;
  name?: string;
  lcscPart?: string;
  footprint?: string;
  x?: number;
  y?: number;
  rotation?: number;
  pins?: Array<{ number?: string; name?: string; type?: string; net?: string }>;
}

export interface RawPad {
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
  ok: boolean;
  editorVersion?: string | null;
  projectName?: string;
  projectPath?: string;
  netlistFormat?: string;
  netlist?: string | null;
  schematic?: {
    components?: RawLiveComponent[];
    wires?: Array<{ net?: string; points?: Array<{ x: number; y: number }> }>;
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
    lines?: Array<{ net?: string; layer?: string; width?: number; points?: Array<{ x: number; y: number }> }>;
    vias?: Array<{ net?: string; x?: number; y?: number; drill?: number; outer?: number }>;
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
    }>;
    pourSummary?: { borders: number; filled: number };
    silkTexts?: Array<{ text?: string; x?: number; y?: number; height?: number; layer?: string }>;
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

export const LCEDA_CAPTURE_SCRIPT = String.raw`
const warnings = [];
const errors = [];
const num = (v, fb = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const pick = (o, fn, prop, fb) => {
  try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
  return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
};
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
// LCEDA returns C#-side proxy objects. String(proxy) yields "[object Object]",
// so unwrap the human-readable field instead of trusting String().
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

const info = await safe(() => eda.dmt_Project.getCurrentProjectInfo(), null);
const board = arr(info && info.data ? info.data : info)[0] || null;
const projectName = (info && (info.friendlyName || info.name)) || (board && (board.name || board.title)) || 'LCEDA Live Project';

// ---------- Document discovery ----------
// dmt_* and *_Primitive APIs are scoped to the ACTIVE document, and most of
// them return Promises. Enumerate the project documents, activate each one and
// await readiness before reading primitives; a fresh session that is sitting on
// a PCB tab would otherwise report "0 schematic components".
const actDoc = async (uuid) => {
  if (!uuid) return null;
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(uuid);
    try { await eda.dmt_EditorControl.waitForDocumentReady(tabId || uuid, 20000); } catch (e) {}
    return tabId || uuid;
  } catch (e) {
    warnings.push('openDocument failed: ' + uuid + ' ' + (e && e.message ? e.message : e));
    return null;
  }
};
// Switching tabs can race with the editor's document loader: the first read
// after activation occasionally returns an empty primitive list, which used to
// surface as a blank schematic pane. Give the document a second chance.
const readWithRetry = async (fn) => {
  let list = arr(await safe(fn, []));
  if (list.length) return list;
  await new Promise((r) => setTimeout(r, 350));
  list = arr(await safe(fn, []));
  return list;
};

// Remember the user's tab so the view can be restored after collection.
let restoreUuid = null;
try {
  const curPcb = await eda.dmt_Pcb.getCurrentPcbInfo();
  if (curPcb && curPcb.uuid && arr(await safe(() => eda.pcb_PrimitiveComponent.getAll(), [])).length) {
    restoreUuid = String(curPcb.uuid);
  }
} catch (e) {}
if (!restoreUuid) {
  try {
    const curPage = await eda.dmt_Schematic.getCurrentSchematicPageInfo();
    if (curPage && curPage.uuid) restoreUuid = String(curPage.uuid);
  } catch (e) {}
}

const schInfos = arr(await safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), []));
const pcbInfos = arr(await safe(() => eda.dmt_Pcb.getAllPcbsInfo(), []));
const schPageList = [];
for (const si of schInfos) {
  for (const pg of arr(si && si.page)) {
    if (pg && pg.uuid) schPageList.push({ schematic: str(si.name), page: str(pg.name), uuid: String(pg.uuid) });
  }
}
if (!schPageList.length && schInfos[0] && schInfos[0].uuid) {
  schPageList.push({ schematic: str(schInfos[0].name), page: 'P1', uuid: String(schInfos[0].uuid) });
}

// ---------- Schematic components (every page) ----------
const schComponents = [];
const schWires = [];
const seenDesignators = {};
let pinlessCount = 0;
const pageRefs = schPageList.length ? schPageList : [{ schematic: '', page: '', uuid: null }];
for (const pageRef of pageRefs) {
  if (pageRef.uuid) {
    const opened = await actDoc(pageRef.uuid);
    if (!opened) continue;
  }
  const schRaw = await readWithRetry(() => eda.sch_PrimitiveComponent.getAll());
  for (const c of schRaw) {
    const designator = str(pick(c, 'getState_Designator', 'designator', ''));
    if (!designator || seenDesignators[designator]) continue;
    seenDesignators[designator] = true;
    const lcsc = pick(c, 'getState_SupplierId', 'supplierId', null) || pick(c, 'getState_LcscPart', 'lcscPart', null);
    const comp = {
      designator,
      value: str(pick(c, 'getState_Value', 'value', '')),
      name: str(pick(c, 'getState_Name', 'name', designator), designator),
      lcscPart: lcsc ? str(lcsc) : undefined,
      footprint: str(pick(c, 'getState_Footprint', 'footprint', '')) || undefined,
      page: pageRef.page || undefined,
      x: num(pick(c, 'getState_X', 'x', NaN)),
      y: num(pick(c, 'getState_Y', 'y', NaN)),
      rotation: num(pick(c, 'getState_Rotation', 'rotation', 0), 0),
      pins: []
    };

    const pid = pick(c, 'getState_PrimitiveId', 'primitiveId', null) || pick(c, 'getState_Uuid', 'uuid', null);
    let pins = null;
    if (pid && eda.sch_PrimitivePin && typeof eda.sch_PrimitivePin.getAll === 'function') {
      pins = await safe(() => eda.sch_PrimitivePin.getAll(pid), null);
    }
    if (!pins && typeof c.getState_Pins === 'function') pins = await safe(() => c.getState_Pins(), null);
    if (!pins && Array.isArray(c.pins)) pins = c.pins;

    for (const p of arr(pins)) {
      comp.pins.push({
        number: str(pick(p, 'getState_Number', 'number', '')),
        name: str(pick(p, 'getState_Name', 'name', '')),
        type: str(pick(p, 'getState_Type', 'type', '')),
        net: str(pick(p, 'getState_Net', 'net', '')) || undefined
      });
    }
    if (!comp.pins.length) pinlessCount += 1;
    schComponents.push(comp);
  }

  const schWireRaw = await readWithRetry(() => eda.sch_PrimitiveWire.getAll());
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
      schWires.push({ net: str(pick(w, 'getState_Net', 'net', '')), points: pts });
    }
  }
}
if (!schComponents.length) {
  warnings.push('Schematic read returned 0 components: project has ' + schInfos.length + ' schematic(s) / ' + schPageList.length + ' page(s)');
}
if (pinlessCount) {
  warnings.push(pinlessCount + ' symbols expose no pin primitives; pin/net mapping comes from the Protel2 netlist instead');
}

// ---------- Netlist (authoritative pin <-> net map) ----------
let netlist = null;
netlist = await safe(async () => {
  const f = await eda.sch_ManufactureData.getNetlistFile('NET', 'Protel2');
  return f ? await f.text() : null;
}, null);
if (!netlist) warnings.push('Netlist unavailable: open a schematic page and retry for pin-level connectivity');

// ---------- PCB ----------
// After the schematic sweep the ACTIVE document is a schematic page, and every
// pcb_* primitive read against it either throws or returns nothing. Always
// re-activate one explicit PCB tab: the one the user was on when the capture
// started, falling back to the first PCB document in the project.
const pcbUuidOf = (p) => String((p && p.uuid) || '');
const preferredPcb =
  pcbInfos.find((p) => pcbUuidOf(p) && pcbUuidOf(p) === String(restoreUuid || '')) ||
  pcbInfos[0] ||
  null;
let pcbRaw = [];
let pcbDocumentName = '';
let pcbTabId = null;
/**
 * The PCB document every primitive in this capture came from. Downstream reads
 * (pads / vias / pours) must be proven to happen on THIS document — an earlier
 * capture reported 69 footprints (PCB2) together with 2 GND pours that only
 * exist on PCB1, and a repeat run of the same request reported 0 pours.
 * Mixing two boards silently is worse than reporting nothing.
 */
let auditedPcbUuid = '';
if (preferredPcb && pcbUuidOf(preferredPcb)) {
  const opened = await actDoc(pcbUuidOf(preferredPcb));
  if (opened) {
    pcbTabId = opened;
    pcbDocumentName = str(preferredPcb.name) || '';
    auditedPcbUuid = pcbUuidOf(preferredPcb);
    pcbRaw = await readWithRetry(() => eda.pcb_PrimitiveComponent.getAll());
  }
}
if (!pcbRaw.length && pcbInfos.length) {
  for (const target of pcbInfos) {
    if (!pcbUuidOf(target) || target === preferredPcb) continue;
    const opened = await actDoc(pcbUuidOf(target));
    if (!opened) continue;
    pcbRaw = await readWithRetry(() => eda.pcb_PrimitiveComponent.getAll());
    if (pcbRaw.length) { pcbDocumentName = str(target.name) || pcbDocumentName; pcbTabId = opened; auditedPcbUuid = pcbUuidOf(target); break; }
  }
}
if (pcbInfos.length > 1) {
  warnings.push('Project contains ' + pcbInfos.length + ' PCB documents; audited "' + (pcbDocumentName || 'first') + '" only');
}
if (!pcbRaw.length) warnings.push('PCB read returned 0 footprints: no PCB document could be activated');

// ---------- Same-document assertion before any further PCB reads ----------
// Lines / pads / vias / pours are all read AFTER the components. Between those
// reads the active tab can drift (another tab focused, an auto-restore, a race
// with the GUI) and the next read silently returns the NEIGHBOURING board's
// geometry: one real capture reported 69 footprints of PCB2 together with the 2
// GND pours that only exist on PCB1, and a repeat of the same request reported
// 0 pours. Mixing two boards is worse than reporting nothing.
// Proof of identity is cheap: re-activate the audited document and compare the
// component count against what this capture already recorded.
let sameDocConfirmed = false;
if (auditedPcbUuid) {
  try {
    const reopened = await actDoc(auditedPcbUuid);
    if (reopened) {
      const recheck = arr(await safe(() => eda.pcb_PrimitiveComponent.getAll(), []));
      sameDocConfirmed = recheck.length === pcbRaw.length && recheck.length > 0;
    }
  } catch (e) {}
}
if (pcbRaw.length && !sameDocConfirmed) {
  warnings.push(
    'PCB 几何未全部纳入本次采集：无法确认当前文档仍是已审计的 PCB「' +
      (pcbDocumentName || auditedPcbUuid || '未知') +
      '」（重读器件数对不上），走线/焊盘/过孔/铺铜一律不取，避免邻板数据挂到本板'
  );
}

const pcbComponents = pcbRaw.map((c) => ({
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
if (lineClass) {
  const raw = sameDocConfirmed ? arr(await safe(() => lineClass.getAll(), [])) : [];
  for (const t of raw) {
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
    if (pts.length >= 2) {
      pcbLines.push({
        net: str(pick(t, 'getState_Net', 'net', '')),
        layer: str(pick(t, 'getState_Layer', 'layer', 1)),
        width: num(pick(t, 'getState_LineWidth', 'lineWidth', pick(t, 'getState_Width', 'width', 0)), 0),
        points: pts
      });
    }
  }
} else {
  warnings.push('No PCB track primitive class found');
}

// Pads live in their own primitive class (PCB_PrimitivePad) and are NOT part of
// the component state, so component.getState_Pads() always came back empty.
// getState_Pad() returns ['RECT', width, height, rotation] in mil.
const padRaw = sameDocConfirmed ? await readWithRetry(() => eda.pcb_PrimitivePad.getAll()) : [];
const pcbPinOwners = [];
if (sameDocConfirmed) {
  for (const c of pcbRaw) {
    const ref = str(pick(c, 'getState_Designator', 'designator', ''));
    if (!ref) continue;
    let pid = null;
    try { pid = c.globalIndex || (c.getState_PrimitiveId && c.getState_PrimitiveId()); } catch (e) {}
    if (!pid || !eda.pcb_PrimitiveComponent || typeof eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId !== 'function') continue;
    const pins = arr(await safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []));
    for (const pin of pins) {
      pcbPinOwners.push({
        ref,
        number: str(pick(pin, 'getState_PadNumber', 'padNumber', '')),
        x: num(pick(pin, 'getState_X', 'x', NaN)),
        y: num(pick(pin, 'getState_Y', 'y', NaN)),
      });
    }
  }
}
const pcbPads = padRaw.map((p) => {
  const shape = pick(p, 'getState_Pad', 'pad', null);
  const arrShape = Array.isArray(shape) ? shape : null;
  return {
    number: str(pick(p, 'getState_PadNumber', 'padNumber', '')),
    net: str(pick(p, 'getState_Net', 'net', '')) || undefined,
    x: num(pick(p, 'getState_X', 'x', NaN)),
    y: num(pick(p, 'getState_Y', 'y', NaN)),
    width: arrShape ? num(arrShape[1], NaN) : NaN,
    height: arrShape ? num(arrShape[2], NaN) : NaN,
    rotation: arrShape ? num(arrShape[3], 0) : 0,
    shape: arrShape ? String(arrShape[0] || 'RECT') : 'RECT',
    layer: num(pick(p, 'getState_Layer', 'layer', 1), 1)
  };
}).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
// Bind each pad to its component pin by pad number + nearest coordinate. Header
// footprints (e.g. 1x5 2.54mm) are often much taller than their estimated
// courtyard, and the old geometry-only binding dropped their outermost pads.
for (const pad of pcbPads) {
  let bestRef = '';
  let bestDist = 5; // mil
  for (const owner of pcbPinOwners) {
    if (owner.number !== pad.number) continue;
    if (!Number.isFinite(owner.x) || !Number.isFinite(owner.y)) continue;
    const d = Math.hypot(owner.x - pad.x, owner.y - pad.y);
    if (d < bestDist) { bestDist = d; bestRef = owner.ref; }
  }
  if (bestRef) pad.ref = bestRef;
}
if (padRaw.length && !pcbPads.length) warnings.push('Pads present but coordinates were not readable');

const pcbVias = (sameDocConfirmed ? arr(await safe(() => eda.pcb_PrimitiveVia.getAll(), [])) : []).map((v) => ({
  net: str(pick(v, 'getState_Net', 'net', '')),
  x: num(pick(v, 'getState_X', 'x', NaN)),
  y: num(pick(v, 'getState_Y', 'y', NaN)),
  drill: num(pick(v, 'getState_HoleDiameter', 'holeDiameter', NaN)),
  outer: num(pick(v, 'getState_Diameter', 'diameter', NaN))
})).filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y));

// sameDocConfirmed was decided once, before the lines/pads/vias reads.
const pcbPours = [];
// Copper pours are real even when getState_Polygon() / getState_BoundingBox()
// come back unreadable: that only means the geometry proxy cannot be
// serialised. Losing the whole pour because of it made the audit report
// "no GND pour" on a board that has a top and a bottom GND pour.
const pourRaw = sameDocConfirmed ? arr(await safe(() => eda.pcb_PrimitivePour.getAll(), [])) : [];
for (const p of pourRaw) {
  const box = pick(p, 'getState_BoundingBox', 'boundingBox', null);
  let x = NaN, y = NaN, w = NaN, h = NaN;
  if (box && typeof box === 'object') {
    x = num(box.x !== undefined ? box.x : box.minX, NaN);
    y = num(box.y !== undefined ? box.y : box.minY, NaN);
    w = num(box.width !== undefined ? box.width : (box.maxX - box.minX), NaN);
    h = num(box.height !== undefined ? box.height : (box.maxY - box.minY), NaN);
  }
  const net = str(pick(p, 'getState_Net', 'net', '')) || '';
  const layer = str(pick(p, 'getState_Layer', 'layer', '')) || '';
  pcbPours.push({
    net,
    layer,
    name: str(pick(p, 'getState_PourName', 'pourName', '')) || undefined,
    priority: num(pick(p, 'getState_PourPriority', 'pourPriority', NaN), NaN),
    fillMethod: str(pick(p, 'getState_PourFillMethod', 'pourFillMethod', '')) || undefined,
    primitiveId: str(pick(p, 'getState_PrimitiveId', 'primitiveId', '')) || undefined,
    hasGeometry: Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0,
    x: Number.isFinite(x) ? x : undefined,
    y: Number.isFinite(y) ? y : undefined,
    width: w > 0 ? w : undefined,
    height: h > 0 ? h : undefined,
  });
}
const pouredRaw = arr(await safe(() => eda.pcb_PrimitivePoured.getAll(), []));
const poursWithoutGeometry = pcbPours.filter((p) => !p.hasGeometry).length;
if (poursWithoutGeometry) {
  warnings.push(poursWithoutGeometry + ' 个铺铜边框的几何无法序列化（不影响网络判定）');
}
const pourSummary = { borders: pcbPours.length, filled: pouredRaw.length };

// ---------- Official design rules (the ones the DRC engine actually enforces) ----------
// Every heuristic threshold in the audit used to be invented (0.35 mm power
// track, 0.2 mm clearance) and contradicted the editor's own rule set, so a
// board that passed DRC got flagged. Read the real config instead.
const ruleProfile = { source: 'none' };
try {
  const cfgFull = await eda.pcb_Drc.getCurrentRuleConfiguration();
  const cfg = cfgFull && cfgFull.config ? cfgFull.config : cfgFull;
  ruleProfile.configName = str(cfgFull && cfgFull.name) || '';
  const oneOz = (node) => {
    if (!node) return null;
    if (node.copperThickness1oz) return node.copperThickness1oz;
    const k = Object.keys(node)[0];
    return k ? node[k] : null;
  };
  // Track width
  const trackNode = oneOz(cfg && cfg.Physics ? cfg.Physics.Track : null);
  const trackForm = trackNode && trackNode.form && trackNode.form.data ? trackNode.form.data['1'] : null;
  if (trackForm) {
    ruleProfile.minTrackWidthMm = num(trackForm.minValue, NaN);
    ruleProfile.defaultTrackWidthMm = num(trackForm.defaultValue, NaN);
    ruleProfile.maxTrackWidthMm = num(trackForm.maxValue, NaN);
  }
  // Clearance matrix: rows/columns are primitive kinds, cells are millimetres.
  const spacingNode = oneOz(cfg && cfg.Spacing ? cfg.Spacing['Safe Spacing'] : null);
  const table = spacingNode && spacingNode.tables ? spacingNode.tables['1'] : null;
  if (table && Array.isArray(table.content) && Array.isArray(spacingNode.row)) {
    const rows = spacingNode.row;
    const cols = spacingNode.column || rows;
    const flat = [];
    for (let i = 0; i < table.content.length; i++) {
      for (let j = 0; j < (table.content[i] || []).length; j++) {
        const v = num(table.content[i][j], NaN);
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
    ruleProfile.viaOuterMinMm = num(viaForm.viaOuterdiameterMin, NaN);
    ruleProfile.viaOuterDefaultMm = num(viaForm.viaOuterdiameterDefault, NaN);
    ruleProfile.viaInnerMinMm = num(viaForm.viaInnerdiameterMin, NaN);
    ruleProfile.viaInnerDefaultMm = num(viaForm.viaInnerdiameterDefault, NaN);
  }
  ruleProfile.source = 'official';
} catch (e) {
  warnings.push('官方设计规则读取失败，审查将回退到保守默认值: ' + (e && e.message ? e.message : e));
}

// Stackup (layer count, copper thickness, dielectric) — used by impedance hints.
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
  layer: String(pick(t, 'getState_Layer', 'layer', 1))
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
try {
  const detail = await eda.pcb_Drc.checkDetailed();
  if (detail) {
    const rawViolations = Array.isArray(detail.violations) ? detail.violations : arr(detail.violations);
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
      state: str(detail.state) || (normalized.length ? 'failed' : 'passed'),
      total: num(detail.totalCount, normalized.length),
      violations: normalized
    };
  } else {
    warnings.push('官方 DRC 未返回结果（checkDetailed）');
  }
} catch (e) {
  warnings.push('官方 DRC 不可用：' + (e && e.message ? e.message : e));
}

// --- Schematic: official SVG export of the page the user actually works on.
// Multi-page projects export a zip, in which case the SVG falls back to a PNG
// snapshot of the schematic canvas.
let schSvg = null;
let schImage = null;
let schViewBox = null;
let schPageName = '';
const schPreferred =
  schPageList.find((p) => String(p.uuid) === String(restoreUuid || '')) ||
  (schComponents.length ? schPageList.find((p) => p.page && schComponents.some((c) => c.page === p.page)) : null) ||
  schPageList[0] ||
  null;
if (schPreferred && schPreferred.uuid) {
  const openedSch = await actDoc(String(schPreferred.uuid));
  if (openedSch) {
    schPageName = schPreferred.page || schPreferred.schematic || '';
    const svgFile = await safe(() => eda.sch_ManufactureData.getSvgFile('capture'), null);
    if (svgFile && String(svgFile.type || '').indexOf('svg') >= 0 && typeof svgFile.text === 'function') {
      const text = await safe(() => svgFile.text(), null);
      if (text && text.length > 200 && text.indexOf('<svg') >= 0) {
        schSvg = text;
        const m = /viewBox="([^"]+)"/.exec(text);
        if (m) schViewBox = m[1];
      }
    }
    if (!schSvg) {
      // Zip exports (multi-page) or an API that is not available: snapshot.
      const pngFile = await safe(() => eda.sch_ManufactureData.getPngFile('capture', { width: 1800 }), null);
      if (pngFile && String(pngFile.type || '').indexOf('png') >= 0) {
        schImage = await blobToDataUrl(pngFile);
      }
    }
    if (!schSvg && !schImage) warnings.push('原理图官方导出不可用，还原视图将回退到拓扑重绘');
  }
}

// Put the editor back on the tab the user was working on.
if (restoreUuid) { try { await actDoc(restoreUuid); } catch (e) {} }

return {
  ok: true,
  editorVersion: await safe(() => eda.sys_Environment.getEditorCurrentVersion(), null),
  projectName,
  pcbDocumentName: pcbDocumentName || undefined,
  netlistFormat: 'Protel2',
  netlist,
  schSvg,
  schImage,
  schViewBox,
  schPageName: schPageName || undefined,
  pcbImage,
  drc,
  schematic: { components: schComponents, wires: schWires, pageName: board && board.schematic && arr(board.schematic.page)[0] ? arr(board.schematic.page)[0].name : undefined },
  pcb: {
    documentUuid: auditedPcbUuid || undefined,
    sameDocumentConfirmed: sameDocConfirmed,
    components: pcbComponents,
    lines: pcbLines,
    vias: pcbVias,
    pads: pcbPads,
    pours: pcbPours,
    pourSummary,
    silkTexts,
    board: {
      widthMil,
      heightMil,
      originXMil,
      originYMil,
      layers: 2,
      outlinePoints: outlinePoints.length >= 3 ? outlinePoints : undefined,
    }
  },
  warnings,
  errors,
  rules: ruleProfile,
  capturedAt: new Date().toISOString()
};
`;

/* ------------------------------------------------------------------------- *
 * Protel2 netlist parser
 * ------------------------------------------------------------------------- */

export interface NetlistComponentMeta {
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
    const lcsc = fieldOf(block, ['SUPPLIER PART', 'LCSC PART', 'LCSC PART NAME']);
    const value = fieldOf(block, ['PARTTYPE', 'PART TYPE', 'VALUE', 'COMMENT', 'DEVICE']);
    components.push({ designator, footprint, value, lcscPart: lcsc });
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
const OUTPUT_PIN_RE = /^(OUT|TX|TXD|TXD0|MISO|MOSI|SCK|SCL|SDA|SW|LX|BST|DOUT)/i;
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
  if (/ESP32-S3-WROOM/.test(p)) return { width: 18.0, height: 25.5 };
  if (/USB-?C|TYPE-?C/.test(p)) return { width: 9.0, height: 7.5 };
  if (padCount >= 40) return { width: 14.0, height: 14.0 };
  if (padCount >= 16) return { width: 8.0, height: 8.0 };
  return { width: 2.5, height: 2.5 };
}

function layerFromId(layer: unknown): PcbTrack['layer'] {
  const v = String(layer ?? '').toUpperCase();
  if (v === '1' || v === 'TOP' || v === 'TOP_LAYER') return 'TOP';
  if (v === '2' || v === 'BOTTOM' || v === 'BOT_LAYER' || v === 'BOTTOM_LAYER') return 'BOTTOM';
  if (v === '3' || v === 'INNER1') return 'INNER1';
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
    pads: number;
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
      id: `live-sch-${rc.designator || idx}`,
      designator: rc.designator,
      name: cleanField(rc.name) || value,
      value,
      lcscPart: rc.lcscPart || meta?.lcscPart,
      footprint: footprint || 'UNKNOWN',
      category,
      x: Number.isFinite(rc.x as number) ? (rc.x as number) : 60 + (idx % 4) * 165,
      y: Number.isFinite(rc.y as number) ? (rc.y as number) : 60 + Math.floor(idx / 4) * 130,
      width: 120,
      height: 100,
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
      id: `live-wire-${i}`,
      net: w.net || `NET_W${i}`,
      points: w.points as Array<{ x: number; y: number }>,
    }));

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
        id: `live-trk-${i}`,
        net: l.net || `UNKNOWN_${i}`,
        layer: layerFromId(l.layer),
        widthMm: l.width ? l.width * MIL_TO_MM : 0.2,
        points: (l.points as Array<{ x: number; y: number }>).map((p) => ({
          x: posX(p.x),
          y: posY(p.y),
        })),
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
      id: `live-fp-${c.designator || i}`,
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
  const assignments: Array<{ fp: PcbFootprint; score: number; pad: PcbPad }> = [];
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
      score: bestScore,
      pad: {
        number: rp.number || '',
        net: rp.net,
        x: Number((px - best.x).toFixed(4)),
        y: Number((py - best.y).toFixed(4)),
        width: (rp.width || 0) * MIL_TO_MM,
        height: (rp.height || 0) * MIL_TO_MM,
        shape: String(rp.shape || 'RECT').toUpperCase().startsWith('CIRC')
          ? 'circle'
          : String(rp.shape || '').toUpperCase().startsWith('OVAL')
          ? 'oval'
          : 'rect',
      },
    });
  }

  // Nearest-first, and one pad per pad number: without this a neighbouring
  // component's pad could hijack e.g. U1-14 and fabricate a net mismatch.
  assignments.sort((a, b) => a.score - b.score);
  for (const { fp, pad } of assignments) {
    if (pad.number && fp.pads.some((p) => p.number === pad.number)) continue;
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

  const vias: PcbVia[] = (raw.pcb?.vias ?? [])
    .filter((v) => Number.isFinite(v.x as number) && Number.isFinite(v.y as number))
    .map((v, i) => ({
      id: `live-via-${i}`,
      net: v.net || 'UNKNOWN',
      x: posX(v.x as number),
      y: posY(v.y as number),
      drillMm: v.drill ? v.drill * MIL_TO_MM : 0.3,
      outerMm: v.outer ? v.outer * MIL_TO_MM : 0.6,
    }));

  const zones: PcbZone[] = (raw.pcb?.pours ?? []).map((z, i) => {
    const hasGeo =
      Number.isFinite(z.x as number) && Number.isFinite(z.y as number) && Number.isFinite(z.width as number) && (z.width as number) > 0;
    return {
      id: z.primitiveId || `live-zone-${i}`,
      net: z.net || 'GND',
      layer: layerFromId(z.layer) === 'BOTTOM' ? 'BOTTOM' : 'TOP',
      // A pour whose outline cannot be serialised still exists; fall back to the
      // whole board so presence/net checks stay truthful, and mark it so the
      // geometry rules skip it instead of inventing overlaps.
      x: hasGeo ? posX(z.x as number) : 0,
      y: hasGeo ? posY(z.y as number) : 0,
      width: hasGeo ? (z.width as number) * MIL_TO_MM : widthMm,
      height: hasGeo ? (z.height as number) * MIL_TO_MM : heightMm,
      geometryEstimated: !hasGeo,
    };
  });

  // Silkscreen text boxes are approximate: the capture only exposes position and
  // font height, so width is estimated from character count (flagged as estimated).
  const silkTexts = (raw.pcb?.silkTexts ?? [])
    .filter((s) => s.text && Number.isFinite(s.x as number) && Number.isFinite(s.y as number))
    .map((s, i) => {
      const h = s.height && s.height > 0 ? (s.height as number) * MIL_TO_MM : 1.0;
      const w = Math.max(h * 0.6, (s.text as string).length * h * 0.62);
      return {
        id: `live-silk-${i}`,
        text: (s.text as string).trim(),
        x: posX(s.x as number),
        y: posY(s.y as number),
        width: w,
        height: h,
        layer: (layerFromId(s.layer) === 'BOTTOM' ? 'BOTTOM' : 'TOP') as 'TOP' | 'BOTTOM',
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
      layers: (opts.rules?.layers ?? (raw.rules?.stackup?.copperLayers === 4 ? 4 : raw.pcb?.board?.layers === 4 ? 4 : 2)) as 2 | 4,
      // Explicit overrides win, then the numbers the editor's DRC enforces.
      minTraceMm: opts.rules?.minTraceMm ?? raw.rules?.minTraceMm ?? raw.rules?.minTrackWidthMm ?? 0.127,
      minSpaceMm: opts.rules?.minSpaceMm ?? raw.rules?.minSpaceMm ?? raw.rules?.minClearanceMm ?? 0.127,
      minDrillMm: opts.rules?.minDrillMm ?? raw.rules?.minDrillMm ?? raw.rules?.viaInnerMinMm ?? 0.3,
      ...(capturedOutline && capturedOutline.length >= 3 ? { outline: capturedOutline } : {}),
    },
    schematic: { components: schematicComponents, wires: schematicWires },
    pcb: {
      footprints,
      tracks,
      vias,
      zones,
      ...(customPads.length ? { customPads } : {}),
      silkTexts,
    },
    datasheets: [],
    capture: {
      schSvg: raw.schSvg ?? null,
      schImage: raw.schImage ?? null,
      schViewBox: raw.schViewBox ?? null,
      pcbImage: raw.pcbImage ?? null,
      schPageName: raw.schPageName,
      pcbDocumentName: raw.pcbDocumentName,
      officialDrc: raw.drc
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
      pads: footprints.reduce((n, f) => n + f.pads.length, 0),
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

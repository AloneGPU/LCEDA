/**
 * Precise localization through official APIs only.
 *
 * "精准定位" must land on a real object inside the editor — not a redrawn
 * approximation. This module compiles a locate request into a script that runs
 * inside the live editor and uses:
 *
 *   dmt_EditorControl.openDocument / waitForDocumentReady   → make the doc live
 *   pcb_PrimitiveComponent.getAll / sch_PrimitiveComponent.getAll → resolve id
 *   pcb_Net.getAllPrimitivesByNet / highlightNet / selectNet      → net scope
 *   pcb_SelectControl.doSelectPrimitives(ids)                     → highlight
 *   pcb_Document.navigateToCoordinates(x, y)                      → pan/zoom
 *   pcb_Drc.getDrcResult                                          → native violation anchor
 *
 * Every request returns both the machine result and the exact official call
 * chain, so the UI can show the user "这句话就是官方 API" instead of a guess.
 */

export type LocateKind =
  | 'pcb-primitive'
  | 'pcb-net'
  | 'pcb-designator'
  | 'pcb-point'
  | 'sch-designator'
  | 'sch-net';

export interface LocateRequest {
  kind: LocateKind;
  /** Primitive ids (`getState_PrimitiveId`) — highest precision. */
  ids?: string[];
  /** Net names, matched case-insensitively. */
  nets?: string[];
  /** Component designators (R1, U2 …). */
  designators?: string[];
  /** Board coordinate in data units (mil). */
  point?: { x: number; y: number };
  /** Select the resolved primitives so they glow on canvas. Default true. */
  select?: boolean;
  /** Highlight the net(s). Default true for net kinds. */
  highlight?: boolean;
  /** Pan/zoom to the resolved anchor. Default true. */
  navigate?: boolean;
  /** Also attach the nearest native DRC violation as evidence. */
  attachDrc?: boolean;
}

export interface LocateOutcome {
  ok: boolean;
  kind: LocateKind;
  /** Primitive ids actually resolved inside the editor. */
  resolvedIds: string[];
  highlightedNets: string[];
  navigatedTo: { x: number; y: number } | null;
  /** Human-readable official call chain (also used as the "指导" text). */
  officialCalls: string[];
  notes: string[];
  error?: string;
}

const lit = (v: unknown) => JSON.stringify(v);

/** Builds the editor-side script for a locate request. */
export function buildLocateScript(req: LocateRequest, docUuid?: string): string {
  const wantPcb = req.kind.startsWith('pcb-');
  const wantSch = req.kind.startsWith('sch-');
  return `
const __out = {
  kind: ${lit(req.kind)},
  resolvedIds: [],
  highlightedNets: [],
  navigatedTo: null,
  notes: [],
  doc: null,
};
const __arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const __str = (v) => (v === null || v === undefined ? '' : String(v));
const __num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const __pick = (o, fn, prop, fb) => {
  try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
  return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
};
// The editor's primitive identity is exposed as globalIndex; primitiveId / uuid
// exist only on a subset of wrappers (components, pours). Try every shape —
// an empty result here silently degrades "precise locate" into "no locate".
const __pid = (o) =>
  __str(__pick(o, 'getState_PrimitiveId', 'primitiveId', '')) ||
  __str(__pick(o, 'getState_GlobalIndex', 'globalIndex', '')) ||
  __str(__pick(o, 'getState_Uuid', 'uuid', ''));
// Anchor point in board units: pads carry center, tracks carry pathString
// ([[x, y, cmd], …]), components carry x/y.
const __xyOf = (o) => {
  if (!o) return null;
  const c = __pick(o, 'getState_Center', 'center', null);
  if (c) {
    const x = __num(c.x !== undefined ? c.x : c.X);
    const y = __num(c.y !== undefined ? c.y : c.Y);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
  }
  const ps = __pick(o, 'getState_PathString', 'pathString', null);
  if (Array.isArray(ps) && ps.length && Array.isArray(ps[0]) && ps[0].length >= 2) {
    const x = __num(ps[0][0]);
    const y = __num(ps[0][1]);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
  }
  const x = __num(__pick(o, 'getState_StartX', 'startX', __num(__pick(o, 'getState_X', 'x', NaN))));
  const y = __num(__pick(o, 'getState_StartY', 'startY', __num(__pick(o, 'getState_Y', 'y', NaN))));
  if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
  return null;
};

try {
  const __info = await eda.dmt_Project.getCurrentProjectInfo();
  const __board = __arr(__info && __info.data ? __info.data : __info)[0];
  // An explicit uuid wins; otherwise derive it from the active board.
  const __doc = ${lit(docUuid || '')} || (${wantSch ? "__board && __board.schematic && __arr(__board.schematic.page)[0] && __arr(__board.schematic.page)[0].uuid" : "__board && __board.pcb && __board.pcb.uuid"});
  if (__doc) {
    try {
      const __tab = await eda.dmt_EditorControl.openDocument(__doc);
      await eda.dmt_EditorControl.waitForDocumentReady(__tab);
      __out.doc = __doc;
    } catch (e) { __out.notes.push('openDocument: ' + String(e && e.message ? e.message : e)); }
  }
} catch (e) { __out.notes.push('project: ' + String(e && e.message ? e.message : e)); }

${
  wantPcb
    ? `
// ---------- PCB: resolve designators / nets / ids to primitive ids ----------
const __ids = [];
const __push = (v) => { const s = __str(v); if (s && __ids.indexOf(s) < 0) __ids.push(s); };

const __wantedDes = ${lit((req.designators || []).map((d) => d.toUpperCase()))};
if (__wantedDes.length) {
  const __comps = __arr(await eda.pcb_PrimitiveComponent.getAll());
  for (const c of __comps) {
    const des = __str(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase();
    if (__wantedDes.indexOf(des) >= 0) {
      __push(__pid(c));
      if (__out.navigatedTo === null) {
        const __p = __xyOf(c);
        if (__p) __out.navigatedTo = __p;
      }
    }
  }
}

const __wantedNets = ${lit((req.nets || []).map((n) => n.toUpperCase()))};
if (__wantedNets.length) {
  for (const net of ${lit(req.nets || [])}) {
    let prims = [];
    try { prims = __arr(await eda.pcb_Net.getAllPrimitivesByNet(net)); }
    catch (e) { __out.notes.push('getAllPrimitivesByNet ' + net + ': ' + String(e && e.message ? e.message : e)); }
    for (const p of prims) __push(__pid(p));
    if (${lit(req.highlight !== false)}) {
      try {
        const okHl = await eda.pcb_Net.highlightNet(net);
        if (okHl !== false) __out.highlightedNets.push(net);
      } catch (e) { __out.notes.push('highlightNet ' + net + ': ' + String(e && e.message ? e.message : e)); }
    }
    if (__out.navigatedTo === null && prims.length) {
      for (const p of prims) {
        const __p = __xyOf(p);
        if (__p) { __out.navigatedTo = __p; break; }
      }
    }
  }
}

for (const id of ${lit(req.ids || [])}) __push(id);

if (${lit(req.attachDrc === true)}) {
  try {
    const drc = await eda.pcb_Drc.getDrcResult();
    __out.drc = __arr(drc).slice(0, 20).map((v) => ({
      rule: __str(v && v.ruleName), errorType: __str(v && v.errorType),
      obj1: __str(v && v.obj1), obj1Type: __str(v && v.obj1Type),
      obj2: __str(v && v.obj2), obj2Type: __str(v && v.obj2Type),
      position: v && v.position ? { x: __num(v.position.x), y: __num(v.position.y) } : null,
      layerIds: v && v.layerIds, minDistance: v && v.minDistance, clearance: v && v.clearance,
      explanation: __str(v && v.explanation),
    }));
  } catch (e) { __out.notes.push('getDrcResult: ' + String(e && e.message ? e.message : e)); }
}

if (${lit(req.select !== false)} && __ids.length) {
  try {
    await eda.pcb_SelectControl.clearSelected();
    const okSel = await eda.pcb_SelectControl.doSelectPrimitives(__ids);
    __out.selected = okSel !== false;
  } catch (e) { __out.notes.push('doSelectPrimitives: ' + String(e && e.message ? e.message : e)); }
}
__out.resolvedIds = __ids;

const __pt = ${lit(req.point || null)};
if (${lit(req.navigate !== false)}) {
  const px = __pt ? __pt.x : __out.navigatedTo ? __out.navigatedTo.x : NaN;
  const py = __pt ? __pt.y : __out.navigatedTo ? __out.navigatedTo.y : NaN;
  if (Number.isFinite(px) && Number.isFinite(py)) {
    try {
      const okNav = await eda.pcb_Document.navigateToCoordinates(px, py);
      __out.navigatedTo = { x: px, y: py };
      __out.navigated = okNav !== false;
    } catch (e) { __out.notes.push('navigateToCoordinates: ' + String(e && e.message ? e.message : e)); }
  } else if (!__ids.length) {
    try { await eda.pcb_Document.zoomToBoardOutline(); __out.notes.push('zoomToBoardOutline (no anchor)'); } catch (e) {}
  }
}
__out.ok = __ids.length > 0 || !!__out.navigatedTo;
`
    : `
// ---------- SCH: resolve designators / nets to primitive ids ----------
const __ids = [];
const __push = (v) => { const s = __str(v); if (s && __ids.indexOf(s) < 0) __ids.push(s); };
const __wantedDes = ${lit((req.designators || []).map((d) => d.toUpperCase()))};
if (__wantedDes.length) {
  const __comps = __arr(await eda.sch_PrimitiveComponent.getAll());
  for (const c of __comps) {
    const des = __str(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase();
    if (__wantedDes.indexOf(des) >= 0) __push(__pid(c));
  }
}
const __wantedNets = ${lit((req.nets || []).map((n) => n.toUpperCase()))};
if (__wantedNets.length) {
  const __wires = __arr(await eda.sch_PrimitiveWire.getAll());
  for (const w of __wires) {
    const net = __str(__pick(w, 'getState_Net', 'net', '')).toUpperCase();
    if (net && __wantedNets.indexOf(net) >= 0) __push(__pid(w));
  }
}
for (const id of ${lit(req.ids || [])}) __push(id);
if (${lit(req.select !== false)} && __ids.length) {
  try {
    await eda.sch_SelectControl.clearSelected();
    const okSel = await eda.sch_SelectControl.doSelectPrimitives(__ids);
    __out.selected = okSel !== false;
  } catch (e) { __out.notes.push('doSelectPrimitives: ' + String(e && e.message ? e.message : e)); }
}
__out.resolvedIds = __ids;
__out.ok = __ids.length > 0;
`
}

return __out;
`;
}

/** The official call chain, rendered for the UI / the repair guide. */
export function describeLocateRequest(req: LocateRequest): string[] {
  const calls: string[] = [];
  if (req.kind.startsWith('pcb-')) calls.push('eda.dmt_EditorControl.openDocument(<pcb uuid>)');
  if (req.kind === 'sch-designator' || req.kind === 'sch-net') calls.push('eda.dmt_EditorControl.openDocument(<schematic page uuid>)');
  if (req.designators?.length) calls.push(`eda.${req.kind.startsWith('pcb') ? 'pcb' : 'sch'}_PrimitiveComponent.getAll()`);
  if (req.nets?.length) {
    calls.push(req.kind.startsWith('pcb') ? 'eda.pcb_Net.getAllPrimitivesByNet(net)' : 'eda.sch_PrimitiveWire.getAll()');
    if (req.kind.startsWith('pcb') && req.highlight !== false) calls.push('eda.pcb_Net.highlightNet(net)');
  }
  if (req.select !== false) calls.push(`eda.${req.kind.startsWith('pcb') ? 'pcb' : 'sch'}_SelectControl.doSelectPrimitives(ids)`);
  if (req.kind.startsWith('pcb') && req.navigate !== false) calls.push('eda.pcb_Document.navigateToCoordinates(x, y)');
  if (req.attachDrc) calls.push('eda.pcb_Drc.getDrcResult()');
  return calls;
}

/** Maps one audit finding onto a locate request, using only data it really has. */
export function locateRequestForFinding(f: {
  domain: string;
  affectedDesignators: string[];
  affectedNets: string[];
  location?: { view: 'schematic' | 'pcb' | 'both'; x?: number; y?: number };
}): LocateRequest {
  const view = f.location?.view ?? 'pcb';
  const onSch = view === 'schematic';
  const hasPoint = Number.isFinite(f.location?.x) && Number.isFinite(f.location?.y);
  const des = f.affectedDesignators.filter(Boolean);
  const nets = f.affectedNets.filter(Boolean);

  // Components pinpoint better than nets; a net alone still resolves to real
  // primitives through getAllPrimitivesByNet, which is precise enough to pan to.
  if (des.length) {
    return {
      kind: onSch ? 'sch-designator' : 'pcb-designator',
      designators: des,
      nets,
      point: hasPoint ? { x: f.location!.x!, y: f.location!.y! } : undefined,
      attachDrc: !onSch,
    };
  }
  if (nets.length) {
    return {
      kind: onSch ? 'sch-net' : 'pcb-net',
      nets,
      point: hasPoint ? { x: f.location!.x!, y: f.location!.y! } : undefined,
      highlight: true,
      attachDrc: !onSch,
    };
  }
  return {
    kind: onSch ? 'sch-designator' : 'pcb-point',
    designators: [],
    select: false,
    point: hasPoint ? { x: f.location!.x!, y: f.location!.y! } : undefined,
    navigate: hasPoint,
    attachDrc: !onSch,
  };
}

export interface LocateResponse extends LocateOutcome {
  /** Generated script, for transparency / export. */
  script: string;
  officialCalls: string[];
}

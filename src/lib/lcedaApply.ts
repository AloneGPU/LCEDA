/**
 * Write-back channel: turn a reviewer decision into real editor edits.
 *
 * The audit panel used to be read-only — "apply patch" only mutated an
 * in-memory object, so removing a copper pour in this UI left the board in
 * 嘉立创EDA untouched. These operations compile into a script that runs inside
 * the live editor through the official CLI, then the caller re-captures so what
 * you see is what the editor now contains.
 */
import type { EdaProject } from '../types/eda';

export type LiveEditOp =
  | { kind: 'deletePours'; net?: string }
  | {
      kind: 'createPour';
      net: string;
      /** 1 = top copper, 2 = bottom copper (TPCB_LayersOfCopper). */
      layer: 1 | 2;
      /** Inset from the board outline, mm. Keeps the pour off the edge. */
      insetMm?: number;
      priority?: number;
    }
  | { kind: 'setTrackWidth'; net: string; toWidthMm: number; fromWidthMm?: number }
  | { kind: 'rebuildPours' };

export interface LiveEditResult {
  applied: Array<Record<string, unknown>>;
  failed: Array<{ op: string; error: string }>;
}

const MIL = 25.4 / 1000;

const numLit = (v: number | undefined, fallback: number) =>
  Number.isFinite(v as number) ? String(Number(v)) : String(fallback);

const strLit = (v: string) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

const opScript = (op: LiveEditOp): string => {
  switch (op.kind) {
    case 'deletePours':
      return `
// ---- deletePours ${op.net ? 'net=' + op.net : '(all)'} ----
try {
  const all = arr(await eda.pcb_PrimitivePour.getAll());
  const keep = ${op.net ? strLit(op.net) : 'null'};
  const targets = all.filter((p) => {
    if (!keep) return true;
    return str(p.getState_Net()).toUpperCase() === keep.toUpperCase();
  });
  if (targets.length) {
    const ids = targets.map((p) => str(p.getState_PrimitiveId())).filter(Boolean);
    await eda.pcb_PrimitivePour.delete(ids);
    try { await eda.pcb_PrimitivePour.rebuildAllCopperRegions(); } catch (e) {}
    ok('deletePours', { removed: ids.length, net: ${op.net ? strLit(op.net) : "'*'"} });
  } else {
    ok('deletePours', { removed: 0, net: ${op.net ? strLit(op.net) : "'*'"} });
  }
} catch (e) { bad('deletePours', e); }`;

    case 'createPour':
      return `
// ---- createPour net=${op.net} layer=${op.layer} ----
try {
  // Derive the outline from the board frame so the poured region always lines
  // up with the real board, whatever the drawing origin happens to be.
  //
  // The frame is NOT a pcb_PrimitiveLine: in 专业版 it is a Polyline on layer 11
  // whose source is ["R", x, yTop, w, h, rot, cornerRadius] (Y grows downwards,
  // so the rect spans yTop-h .. yTop). Reading pcb_PrimitiveLine for layer 11
  // returned 1116 tracks on layers 1/2 and zero frames, which is exactly why
  // createPour used to fail with "板框未找到". Both shapes are probed here.
  const __pick2 = (o, fn, prop, fb) => {
    try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
    return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
  };
  const __layerOf = (o) => str(__pick2(o, 'getState_LayerId', 'layerId', __pick2(o, 'getState_Layer', 'layer', '')));
  const __frame = async () => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, prims = 0;
    const add = (x, y) => {
      const nx = num(x, NaN), ny = num(y, NaN);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
      if (nx < minX) minX = nx; if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny; if (ny > maxY) maxY = ny;
    };
    const polys = eda.pcb_PrimitivePolyline ? arr(await eda.pcb_PrimitivePolyline.getAll()) : [];
    for (const p of polys) {
      if (__layerOf(p) !== '11') continue;
      prims += 1;
      const poly = __pick2(p, 'getState_Polygon', 'polygon', null);
      const inner = poly && poly.polygon ? poly.polygon : poly;
      const line = __pick2(p, 'getState_Line', 'line', null);
      if (Array.isArray(line)) for (let i = 0; i + 1 < line.length; i += 2) add(line[i], line[i + 1]);
      if (Array.isArray(inner)) {
        if (inner[0] === 'R' && inner.length >= 5) {
          const rx = num(inner[1], NaN), ryTop = num(inner[2], NaN), rw = num(inner[3], NaN), rh = num(inner[4], NaN);
          add(rx, ryTop); add(rx + rw, ryTop - rh);
        } else {
          // Walk coordinate pairs strictly by +2 so (y, nextX) is NEVER fed into add(x, y)!
          for (let i = 0; i + 1 < inner.length; ) {
            if (typeof inner[i] === 'number' && typeof inner[i + 1] === 'number') {
              add(inner[i], inner[i + 1]);
              i += 2;
            } else {
              i += 1;
            }
          }
        }
      }
    }
    if (!prims) {
      // Older builds keep the frame on line/layer 11 — keep that path alive.
      const lines = eda.pcb_PrimitiveLine ? arr(await eda.pcb_PrimitiveLine.getAll()) : [];
      for (const l of lines) {
        if (__layerOf(l) !== '11') continue;
        prims += 1;
        add(l.getState_StartX(), l.getState_StartY());
        add(l.getState_EndX(), l.getState_EndY());
      }
    }
    return { minX, minY, maxX, maxY, prims };
  };
  const box = await __frame();
  if (!box.prims || !Number.isFinite(box.minX) || !(box.maxX > box.minX) || !(box.maxY > box.minY)) {
    bad('createPour', '板框未找到（已探测 polyline/layer 11 与 line/layer 11，均为空），无法确定铺铜范围');
  } else {
    const inset = ${numLit(op.insetMm, 0.3)} / 0.0254;
    // 'R' 的 y 是上边缘，矩形向下延伸（yTop-h .. yTop）。实测确认：PCB2 板框源
    // ['R',1292.2,3895,3447.2,1814.8] 与板上走线 y 范围 2103…3878 只有按"上边缘"
    // 解释才包含在内；按"下边缘"会把整块板推到 y 3895…5709，走线就全在板外。
    const x = box.minX + inset, y = box.maxY - inset;
    const w = Math.max(1, box.maxX - box.minX - inset * 2);
    const h = Math.max(1, box.maxY - box.minY - inset * 2);
    const polygon = eda.pcb_MathPolygon.createPolygon(['R', x, y, w, h, 0, 0]);
    const pour = await eda.pcb_PrimitivePour.create(
      ${strLit(op.net)}, ${op.layer}, polygon, 'solid', false, 'GND_POUR_AI',
      ${numLit(op.priority, 5)}, 10, false
    );
    try { await eda.pcb_PrimitivePour.rebuildAllCopperRegions(); } catch (e) {}
    ok('createPour', {
      net: ${strLit(op.net)},
      layer: ${op.layer},
      framePrims: box.prims,
      frameRectMil: { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY },
      rectMil: { x: x, y: y, w: w, h: h },
      primitiveId: pour && pour.getState_PrimitiveId ? str(pour.getState_PrimitiveId()) : undefined,
    });
  }
} catch (e) { bad('createPour', e); }`;

    case 'setTrackWidth':
      return `
// ---- setTrackWidth net=${op.net} -> ${op.toWidthMm}mm ----
try {
  const targetMil = ${numLit(op.toWidthMm / MIL, 10)};
  const fromMm = ${op.fromWidthMm === undefined ? 'null' : numLit(op.fromWidthMm, 0)};
  const lines = arr(await eda.pcb_PrimitiveLine.getAll());
  let changed = 0;
  for (const l of lines) {
    if (str(l.getState_Net()).toUpperCase() !== ${strLit(op.net)}.toUpperCase()) continue;
    const wMil = num(l.getState_LineWidth(), NaN);
    if (!Number.isFinite(wMil)) continue;
    if (fromMm !== null && Math.abs(wMil * 0.0254 - fromMm) > 0.02) continue;
    await eda.pcb_PrimitiveLine.modify(l, { lineWidth: targetMil });
    changed += 1;
  }
  ok('setTrackWidth', { net: ${strLit(op.net)}, changed: changed });
} catch (e) { bad('setTrackWidth', e); }`;

    case 'rebuildPours':
      return `
// ---- rebuildPours ----
try {
  await eda.pcb_PrimitivePour.rebuildAllCopperRegions();
  ok('rebuildPours', {});
} catch (e) { bad('rebuildPours', e); }`;

    default:
      return '';
  }
};

export function buildLiveEditScript(ops: LiveEditOp[]): string {
  const body = ops.map(opScript).filter(Boolean).join('\n');
  return `
const out = { applied: [], failed: [] };
const arr = (v) => (Array.isArray(v) ? v : v && v !== null ? [v] : []);
const num = (v, fb) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const str = (v) => (v === null || v === undefined ? '' : String(v));
const ok = (m, d) => out.applied.push(Object.assign({ op: m }, d || {}));
const bad = (m, e) => out.failed.push({ op: m, error: String(e && e.message ? e.message : e) });
${body}
return out;
`;
}

/**
 * Same operations, but wrapped in one editor command group.
 *
 * Why: `buildLiveEditScript` issues one `modify` per primitive. If op 3 of 6
 * throws, ops 1–2 stay applied — the board is left half-modified and the user
 * cannot undo it in one keystroke. `beginCommandGroup` makes the whole set a
 * single history entry, and an explicit `rollbackCommandGroup` on any failure
 * restores the pre-change state inside the editor itself.
 *
 * Note: only one command group may be open at a time (EDA v4.1.93+). If opening
 * fails we do NOT silently continue — we abort, because running transactions
 * ungrouped is exactly the hazard this function exists to remove.
 */
export function buildTransactionalEditScript(ops: LiveEditOp[], label = 'LCEDA Copilot 变更'): string {
  const body = ops.map(opScript).filter(Boolean).join('\n');
  return `
const out = { applied: [], failed: [], transactional: true, groupId: null, committed: false, rolledBack: false };
const arr = (v) => (Array.isArray(v) ? v : v && v !== null ? [v] : []);
const num = (v, fb) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const str = (v) => (v === null || v === undefined ? '' : String(v));
const ok = (m, d) => out.applied.push(Object.assign({ op: m }, d || {}));
const bad = (m, e) => out.failed.push({ op: m, error: String(e && e.message ? e.message : e) });

let groupId = null;
try {
  const g = await eda.pcb_Document.beginCommandGroup(${strLit(label)});
  groupId = g && g.groupId ? String(g.groupId) : null;
  out.groupId = groupId;
} catch (e) {
  out.failed.push({ op: 'beginCommandGroup', error: String(e && e.message ? e.message : e) });
  out.aborted = true;
  return out;
}
if (!groupId) {
  out.failed.push({ op: 'beginCommandGroup', error: '未取得 groupId，拒绝在无事务保护下执行写操作' });
  out.aborted = true;
  return out;
}

${body}

if (out.failed.length === 0) {
  try {
    out.committed = await eda.pcb_Document.commitCommandGroup(groupId);
  } catch (e) {
    out.failed.push({ op: 'commitCommandGroup', error: String(e && e.message ? e.message : e) });
  }
  if (!out.committed) {
    try { out.rolledBack = await eda.pcb_Document.rollbackCommandGroup(groupId); } catch (e) {}
  }
} else {
  try { out.rolledBack = await eda.pcb_Document.rollbackCommandGroup(groupId); } catch (e) {}
}
return out;
`;
}

/** Suggested write-back for a "no GND pour" finding. */
export function pourRepairOps(project: EdaProject): LiveEditOp[] {
  const layers = project.board.layers === 4 ? ([1, 2] as const) : ([1, 2] as const);
  return Array.from(new Set(layers)).map((layer) => ({
    kind: 'createPour' as const,
    net: 'GND',
    layer,
    insetMm: 0.3,
    priority: 5,
  }));
}

export interface ApplyOutcome {
  ok: boolean;
  applied: Array<Record<string, unknown>>;
  failed: Array<{ op: string; error: string }>;
  /** Freshly captured project after the edit (server re-reads the editor). */
  project?: EdaProject;
  error?: string;
  /** True when the batch ran inside one editor command group. */
  transactional?: boolean;
  groupId?: string | null;
  committed?: boolean | null;
  rolledBack?: boolean;
}

export async function applyLiveEdits(
  ops: LiveEditOp[],
  opts: { bridgeUrl?: string; sessionId?: string; expectedDocument?: string; approved?:boolean; recap?: boolean } = {}
): Promise<ApplyOutcome> {
  const base = (opts.bridgeUrl || '').replace(/\/$/, '');
  const res = await fetch(`${base}/api/live/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ops, sessionId: opts.sessionId, expectedDocument:opts.expectedDocument, approved:opts.approved===true, recap: opts.recap !== false }),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    applied?: Array<Record<string, unknown>>;
    failed?: Array<{ op: string; error: string }>;
    project?: EdaProject;
    error?: string;
    transactional?: boolean;
    groupId?: string | null;
    committed?: boolean | null;
    rolledBack?: boolean;
  };
  return {
    ok: Boolean(json.ok),
    applied: json.applied ?? [],
    failed: json.failed ?? [],
    project: json.project,
    error: json.error,
    transactional: json.transactional,
    groupId: json.groupId,
    committed: json.committed,
    rolledBack: json.rolledBack,
  };
}

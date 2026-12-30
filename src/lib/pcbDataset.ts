import { isExcludedPcbSource } from './pcbSourcePolicy';
/**
 * M3 Traceable Real PCB Dataset Builder & Geometry Exporter.
 *
 * Strictly read-only on all original `.epro` archives, live capture snapshots, and `data/learned-patterns.json`.
 * Separates explicit / computed / inferred / unknown fields (never writes 0 for unknown).
 * Performs design-family deduplication and leakage-safe split assignment before any task or candidate generation.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { resolveProjectNetRoles } from './netRoleResolver';
import type { EdaProject, PcbFootprint, PcbPad, PcbTrack, PcbVia, PcbZone } from '../types/eda';

export const DATASET_PARSER_VERSION = 'pcb-dataset-v2.2.0-r16';
export const DATASET_RULE_VERSION = 'm1-m2-ml-v2.0.0';

export type FieldProvenance = 'explicit' | 'computed' | 'inferred' | 'unknown';
export type DatasetSplit = 'dev_regression' | 'train' | 'val' | 'test_holdout' | 'excluded';
export type SupportStatus = 'supported_2l' | 'supported_ml' | 'excluded';

export interface ProvenanceField<T> {
  value: T | null;
  provenance: FieldProvenance;
  note?: string;
}

export interface DatasetSourceEntry {
  sourcePath: string;
  sourceKind: 'epro' | 'live_snapshot';
  authorizationScope: 'local_user_owned' | 'public_oshw_reference' | 'readonly_51_baseline';
  forceSplit?: 'dev_regression';
  notes?: string;
}

export interface DatasetManifestRow {
  boardId: string;
  projectName: string;
  familyId: string;
  revision: string;
  sourceKind: 'epro' | 'live_snapshot' | 'library_untraced';
  sourceHash: string;
  fileName: string;
  authorizationScope: string;
  parserVersion: string;
  split: DatasetSplit;
  supportStatus: SupportStatus;
  excludeReason: string | null;
  layerCount: ProvenanceField<number>;
  boardWidthMm: ProvenanceField<number>;
  boardHeightMm: ProvenanceField<number>;
  minTraceMm: ProvenanceField<number>;
  minSpaceMm: ProvenanceField<number>;
  minDrillMm: ProvenanceField<number>;
  footprintCount: number;
  padCount: number;
  verifiedPadNetCount: number;
  netCount: number;
  trackCount: number;
  viaCount: number;
  zoneCount: number;
  keepoutCount: number;
  missingFields: string[];
  geometryRef: string | null;
}

export interface LocalRoutingTaskRow {
  taskId: string;
  boardId: string;
  familyId: string;
  split: DatasetSplit;
  taskKind: 'usb_diff_group' | 'crystal_group' | 'local_signal_cluster';
  targetNets: string[];
  targetRoleSummary: Record<string, string>;
  targetPadCount: number;
  targetOriginalTrackCount: number;
  targetOriginalViaCount: number;
  targetBboxMm: { minX: number; minY: number; maxX: number; maxY: number; spanMm: number };
  fixedGeometrySummary: {
    fixedTrackCount: number;
    fixedViaCount: number;
    totalFootprintCount: number;
    boardLayers: number;
    minSpaceMm: number;
    minTraceMm: number;
    minDrillMm: number;
  };
  startStateSummary: {
    removedTargetTrackCount: number;
    removedTargetViaCount: number;
    preservedSharedConnections: boolean;
  };
  ruleVersion: string;
  usableFeatureScope: string[];
}

export interface ExportedBoardGeometry {
  boardId: string;
  projectName: string;
  sourceKind: 'epro' | 'live_snapshot';
  sourceHash: string;
  parserVersion: string;
  provenance: {
    layers: ProvenanceField<number>;
    outline: ProvenanceField<boolean>;
    minTraceMm: ProvenanceField<number>;
    minSpaceMm: ProvenanceField<number>;
    minDrillMm: ProvenanceField<number>;
  };
  missingFields: string[];
  project: EdaProject;
  netlistSignature: string[];
}

export interface SameBoardAlignmentReport {
  eproBoardId: string;
  snapshotBoardId: string;
  eproDesignatorCount: number;
  snapshotDesignatorCount: number;
  sharedDesignators: number;
  designatorJaccard: number;
  eproTrackCount: number;
  snapshotTrackCount: number;
  eproViaCount: number;
  snapshotViaCount: number;
  sharedPadNetPairs: number;
  padNetAgreementRatio: number;
  mismatchedPadSamples: string[];
}

const MIL_TO_MM = 0.0254;
const r4 = (v: number) => Number(v.toFixed(4));

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseJsonLines(text: string): unknown[][] {
  const out: unknown[][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('[')) continue;
    try {
      const parsed = JSON.parse(line);
      if (Array.isArray(parsed) && parsed.length > 0) out.push(parsed);
    } catch {
      // skip malformed line
    }
  }
  return out;
}

/**
 * Splits an EasyEDA Pro `.epcb` JSONL stream into its embedded `FOOTPRINT` sections
 * (delimited by `["DOCTYPE","FOOTPRINT",...]` + `["HEAD",{uuid,...}]`) and the main `PCB` section.
 */
function splitEpcbSections(rows: unknown[][]): {
  embeddedFootprints: Map<string, unknown[][]>;
  mainPcbRows: unknown[][];
} {
  const sections: Array<{ doctype: string; rows: unknown[][] }> = [];
  let cur: { doctype: string; rows: unknown[][] } | null = null;
  for (const r of rows) {
    if (r[0] === 'DOCTYPE') {
      cur = { doctype: String(r[1] ?? '').toUpperCase(), rows: [r] };
      sections.push(cur);
    } else if (r[0] === 'HEAD' && (!cur || cur.rows.some((x) => x[0] === 'HEAD'))) {
      cur = { doctype: 'UNKNOWN', rows: [r] };
      sections.push(cur);
    } else {
      if (!cur) {
        cur = { doctype: 'UNKNOWN', rows: [] };
        sections.push(cur);
      }
      cur.rows.push(r);
    }
  }
  const embeddedFootprints = new Map<string, unknown[][]>();
  let mainPcbRows: unknown[][] = [];
  for (const sec of sections) {
    const head = sec.rows.find((x) => x[0] === 'HEAD');
    const headMeta = head && typeof head[1] === 'object' && head[1] !== null ? (head[1] as Record<string, unknown>) : null;
    const uuid = typeof headMeta?.uuid === 'string' ? headMeta.uuid.trim() : '';
    if (sec.doctype === 'FOOTPRINT' && uuid) {
      embeddedFootprints.set(uuid, sec.rows);
    } else if (sec.doctype === 'PCB') {
      if (sec.rows.length > mainPcbRows.length) mainPcbRows = sec.rows;
    }
  }
  if (mainPcbRows.length === 0) {
    // Fallback for legacy single-section PCB files without DOCTYPE headers
    const nonFp = sections.filter((s) => s.doctype !== 'FOOTPRINT');
    mainPcbRows = nonFp.length ? nonFp.flatMap((s) => s.rows) : rows;
  }
  return { embeddedFootprints, mainPcbRows };
}

/**
 * Tessellates an EasyEDA Pro copper `ARC` row:
 * `["ARC", id, 0, net, layerId, x1, y1, x2, y2, sweepAngleDeg, widthMil, 0]`
 * Preserves exact `(x1, y1)` and `(x2, y2)` endpoints with standard CCW sweep convention.
 */
function tessellateCopperArcMil(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  sweepDeg: number
): Array<{ x: number; y: number }> {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const chord = Math.hypot(dx, dy);
  const rad = (sweepDeg * Math.PI) / 180;
  if (chord < 1e-6 || Math.abs(rad) < 1e-5 || Math.abs(rad) >= 2 * Math.PI - 1e-5) {
    return [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ];
  }
  const halfSin = Math.sin(Math.abs(rad) / 2);
  if (halfSin < 1e-6) {
    return [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ];
  }
  const r = chord / (2 * halfSin);
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
  const dirSign = rad > 0 ? 1 : -1;
  const flip = Math.abs(rad) > Math.PI ? -1 : 1;
  const cx = mx + dirSign * flip * (-dy / chord) * h;
  const cy = my + dirSign * flip * (dx / chord) * h;
  const a1 = Math.atan2(y1 - cy, x1 - cx);
  // Adaptive sagitta-bounded tessellation (max chord error <= 0.4 mil ~ 0.01 mm), preserving exact endpoints
  const maxSagittaMil = 0.4;
  const cosHalf = r > maxSagittaMil ? Math.max(-1, 1 - maxSagittaMil / r) : -1;
  const maxStepRad = Math.min((30 * Math.PI) / 180, Math.max((5 * Math.PI) / 180, 2 * Math.acos(cosHalf)));
  const steps = Math.max(1, Math.min(24, Math.ceil(Math.abs(rad) / maxStepRad)));
  const pts: Array<{ x: number; y: number }> = [{ x: x1, y: y1 }];
  for (let i = 1; i < steps; i++) {
    const a = a1 + (rad * i) / steps;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  pts.push({ x: x2, y: y2 });
  return pts;
}

function parseOutlinePoly(geom: unknown[]): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  if (!Array.isArray(geom) || !geom.length) return pts;
  if (geom[0] === 'R' && geom.length >= 5) {
    const x = Number(geom[1]);
    const y = Number(geom[2]);
    const w = Number(geom[3]);
    const h = Number(geom[4]);
    if ([x, y, w, h].every(Number.isFinite) && Math.abs(w) > 0 && Math.abs(h) > 0) {
      return [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y - h },
        { x, y: y - h },
      ];
    }
  }
  const flat = Array.isArray(geom[0]) ? (geom[0] as unknown[]) : geom;
  let i = 0;
  while (i < flat.length) {
    if (flat[i] === 'ARC') {
      // EasyEDA Pro POLY ARC format: ["ARC", sweepAngleDeg, endX, endY]
      i += 2;
      continue;
    }
    if (typeof flat[i] === 'number' && typeof flat[i + 1] === 'number') {
      pts.push({ x: flat[i] as number, y: flat[i + 1] as number });
      i += 2;
    } else {
      i += 1;
    }
  }
  return pts;
}

type OutlinePoint = { x: number; y: number };

/** Assemble a single, unambiguous layer-11 perimeter in original mil coordinates.
 * Never approximate an open path or a panel with its bounding rectangle. */
function readBoardContour(rows: unknown[][]): OutlinePoint[] {
  const paths: OutlinePoint[][] = [];
  for (const r of rows) {
    if (Number(r[4]) !== 11) continue;
    if (r[0] === 'LINE' || r[0] === 'ARC') {
      paths.push(tessellateCopperArcMil(Number(r[5]), Number(r[6]), Number(r[7]), Number(r[8]),
        r[0] === 'ARC' ? Number(r[9]) : 0));
    } else if (r[0] === 'POLY' && Array.isArray(r[6])) {
      const g = r[6] as unknown[];
      if (g[0] === 'R') {
        const rect = parseOutlinePoly(g);
        if (!rect.length) return [];
        paths.push([...rect, rect[0]]);
        continue;
      }
      const pts: OutlinePoint[] = [];
      for (let i = 0; i < g.length;) {
        if (g[i] === 'L') { i++; continue; }
        const arc = g[i] === 'ARC';
        const sweep = arc ? Number(g[i + 1]) : 0;
        if (arc) i += 2;
        const x = Number(g[i++]), y = Number(g[i++]);
        if (![x, y, sweep].every(Number.isFinite)) return [];
        const prev = pts[pts.length - 1];
        if (arc && prev) pts.push(...tessellateCopperArcMil(prev.x, prev.y, x, y, sweep).slice(1));
        else pts.push({ x, y });
      }
      paths.push(pts);
    }
  }
  const points: OutlinePoint[] = [];
  const edges: number[][] = [];
  // Round-off at exported joins can reach fractions of a mil. Do not bridge
  // larger gaps. Repeated and partially overlapping edges share one link.
  const tolerance = 1;
  const vertex = (p: OutlinePoint) => {
    const idx = points.findIndex(q => Math.hypot(q.x - p.x, q.y - p.y) <= tolerance);
    return idx < 0 ? points.push(p) - 1 : idx;
  };
  if (paths.reduce((n, path) => n + path.length, 0) > 5000) return [];
  for (const path of paths) {
    if (path.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return [];
    const ids = path.map(vertex);
    for (let i = 1; i < ids.length; i++) if (ids[i] !== ids[i-1]) edges.push([ids[i-1], ids[i]]);
  }
  if (points.length < 3) return [];
  const adj = points.map(() => new Set<number>());
  for (const [u, v] of edges) {
    const a = points[u], b = points[v], dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    const split: { id: number; d: number }[] = [{id: u, d: 0}, {id: v, d: len}];
    for (const [id, p] of points.entries()) {
      if (id === u || id === v) continue;
      const d = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len;
      if (d > 0 && d < len && Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) <= tolerance * len)
        split.push({id, d});
    }
    split.sort((l, r) => l.d - r.d);
    for (let i = 1; i < split.length; i++) {
      const l = split[i-1].id, r = split[i].id;
      adj[l].add(r);
      adj[r].add(l);
    }
  }
  if (adj.some(neighbours => neighbours.size !== 2)) return [];
  const loop: OutlinePoint[] = [];
  let prev = -1, curr = 0;
  do {
    loop.push(points[curr]);
    const next = [...adj[curr]].find(id => id !== prev)!;
    prev = curr;
    curr = next;
  } while (curr !== 0 && loop.length < points.length);
  return curr === 0 && loop.length === points.length ? loop : [];
}

function buildNetlistSignature(project: EdaProject): string[] {
  const pairs = new Set<string>();
  for (const fp of project.pcb.footprints) {
    const des = fp.designator.trim().toUpperCase();
    for (const pad of fp.pads) {
      const net = (pad.net ?? '').trim().toUpperCase();
      if (!des || !net || /^NC(?:_|$)/i.test(net)) continue;
      pairs.add(`${des}.${pad.number}=${net}`);
    }
  }
  return [...pairs].sort();
}

function normalizeProjectStem(name: string): string {
  return name
    .replace(/\.(epro|eprj3|json)$/i, '')
    .replace(/^Pro(?:Prj|Doc)_/i, '')
    .replace(/_\d{4}-\d{2}-\d{2}$/i, '')
    .replace(/_?(?:copy|v\d+(?:\.\d+)*|rev\d+)$/i, '')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5]+/g, '')
    .toLowerCase();
}

/**
 * Parses an EasyEDA Pro `.epro` archive into complete, provenance-tagged board geometry.
 * Never fills unknown fields with 0; records every missing/unverified item in `missingFields`.
 */
export async function parseEproToGeometry(filePath: string): Promise<{
  geometry: ExportedBoardGeometry | null;
  manifestDraft: Omit<DatasetManifestRow, 'familyId' | 'split' | 'authorizationScope' | 'geometryRef'>;
}> {
  const buf = fs.readFileSync(filePath);
  const sourceHash = sha256Buffer(buf);
  const fileName = path.basename(filePath);
  const boardId = `epro_${sourceHash.slice(0, 12)}`;
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files);

  let projectName = fileName.replace(/\.(epro|eprj3)$/i, '').replace(/^Pro(?:Prj|Doc)_/i, '').replace(/_\d{4}-\d{2}-\d{2}$/, '');
  let revision = 'epro-archive';
  const projEntry = zip.file('project.json');
  if (projEntry) {
    try {
      const pj = JSON.parse(await projEntry.async('string')) as Record<string, unknown>;
      if (typeof pj.friendlyName === 'string' && pj.friendlyName.trim()) projectName = pj.friendlyName.trim();
      else if (typeof pj.name === 'string' && pj.name.trim()) projectName = pj.name.trim();
      if (typeof pj.updateTime === 'number') revision = `ts-${pj.updateTime}`;
    } catch {
      // keep filename fallback
    }
  }

  const epcbNames = names.filter((n) => /\.epcb$/i.test(n)).sort();
  if (epcbNames.length === 0) {
    return {
      geometry: null,
      manifestDraft: {
        boardId,
        projectName,
        revision,
        sourceKind: 'epro',
        sourceHash,
        fileName,
        parserVersion: DATASET_PARSER_VERSION,
        supportStatus: 'excluded',
        excludeReason: '压缩包内未包含 .epcb PCB 文件',
        layerCount: { value: null, provenance: 'unknown' },
        boardWidthMm: { value: null, provenance: 'unknown' },
        boardHeightMm: { value: null, provenance: 'unknown' },
        minTraceMm: { value: null, provenance: 'unknown' },
        minSpaceMm: { value: null, provenance: 'unknown' },
        minDrillMm: { value: null, provenance: 'unknown' },
        footprintCount: 0,
        padCount: 0,
        verifiedPadNetCount: 0,
        netCount: 0,
        trackCount: 0,
        viaCount: 0,
        zoneCount: 0,
        keepoutCount: 0,
        missingFields: ['pcb.epcb'],
      },
    };
  }

  // Pick the primary PCB with the highest LINE+ARC+COMPONENT count (deterministic tie-break by filename)
  let bestPcbFile = epcbNames[0];
  let bestRows: unknown[][] = [];
  let embeddedFootprintRows = new Map<string, unknown[][]>();
  let bestRichness = -1;
  let bestOutline: OutlinePoint[] = [];
  let skippedRichness = -1;
  for (const pf of epcbNames) {
    const allRows = parseJsonLines(await zip.file(pf)!.async('string'));
    const { embeddedFootprints, mainPcbRows } = splitEpcbSections(allRows);
    const richness = mainPcbRows.filter((r) => r[0] === 'LINE' || r[0] === 'ARC' || r[0] === 'COMPONENT').length;
    const outline = readBoardContour(mainPcbRows);
    if (!outline.length) skippedRichness = Math.max(skippedRichness, richness);
    if ((outline.length > 0 && !bestOutline.length) ||
        (Boolean(outline.length) === Boolean(bestOutline.length) && richness > bestRichness)) {
      bestOutline = outline;
      bestRichness = richness;
      bestPcbFile = pf;
      bestRows = mainPcbRows;
      embeddedFootprintRows = embeddedFootprints;
    }
  }

  const missingFields: string[] = [];
  // 1. Stackup layers (explicit LAYER_PHYS copper layers first, else inferred from copper lines/arcs)
  const physCopperLayers = new Set<number>();
  const lineCopperLayers = new Set<number>();
  for (const r of bestRows) {
    if (r[0] === 'LAYER_PHYS') {
      const lid = Number(r[1]);
      if (lid === 1 || lid === 2 || (lid >= 15 && lid <= 46)) physCopperLayers.add(lid);
    } else if (r[0] === 'LINE' || r[0] === 'ARC') {
      const lid = Number(r[4]);
      if (lid === 1 || lid === 2 || (lid >= 15 && lid <= 46)) lineCopperLayers.add(lid);
    }
  }
  const layerField: ProvenanceField<number> =
    physCopperLayers.size >= 2
      ? { value: physCopperLayers.size, provenance: 'explicit', note: `LAYER_PHYS 铜层: ${[...physCopperLayers].sort((a, b) => a - b).join(',')}` }
      : lineCopperLayers.size >= 1
        ? { value: Math.max(2, lineCopperLayers.size), provenance: 'inferred', note: '缺少 LAYER_PHYS，按出现铜层推断' }
        : { value: null, provenance: 'unknown', note: '无物理叠层与铜线信息' };
  if (layerField.value === null) missingFields.push('board.layers');

  // 2. Design rules (explicit RULE rows if parseable, else unknown — never fake defaults as explicit)
  let explicitMinTraceMil: number | null = null;
  let explicitMinSpaceMil: number | null = null;
  let explicitMinDrillMil: number | null = null;
  for (const r of bestRows) {
    if (r[0] === 'RULE' && r[3] === 1 && Array.isArray(r[4])) {
      const matrix = r[4][1];
      if (Array.isArray(matrix) && Array.isArray(matrix[0]) && typeof matrix[0][0] === 'number' && matrix[0][0] > 0) {
        if (explicitMinTraceMil === null) explicitMinTraceMil = matrix[0][0];
      }
      if (Array.isArray(matrix) && Array.isArray(matrix[1]) && typeof matrix[1][0] === 'number' && matrix[1][0] > 0) {
        if (explicitMinSpaceMil === null) explicitMinSpaceMil = matrix[1][0];
      }
    }
  }
  const viaDrillsMil: number[] = [];
  for (const r of bestRows) {
    if (r[0] === 'VIA') {
      const d = Number(r[7]);
      if (Number.isFinite(d) && d >= 4 && d <= 80) viaDrillsMil.push(d);
    }
  }
  if (viaDrillsMil.length > 0) explicitMinDrillMil = Math.min(...viaDrillsMil);

  const minTraceField: ProvenanceField<number> =
    explicitMinTraceMil !== null
      ? { value: r4(explicitMinTraceMil * MIL_TO_MM), provenance: 'explicit' }
      : { value: null, provenance: 'unknown', note: '未从 RULE 提取到显式最小线宽' };
  const minSpaceField: ProvenanceField<number> =
    explicitMinSpaceMil !== null
      ? { value: r4(explicitMinSpaceMil * MIL_TO_MM), provenance: 'explicit' }
      : { value: null, provenance: 'unknown', note: '未从 RULE 提取到显式最小间距' };
  const minDrillField: ProvenanceField<number> =
    explicitMinDrillMil !== null
      ? { value: r4(explicitMinDrillMil * MIL_TO_MM), provenance: 'computed', note: '由实板过孔最小钻孔推导' }
      : { value: null, provenance: 'unknown', note: '无有效过孔钻孔数据' };
  if (minTraceField.value === null) missingFields.push('board.minTraceMm');
  if (minSpaceField.value === null) missingFields.push('board.minSpaceMm');
  if (minDrillField.value === null) missingFields.push('board.minDrillMm');

  // The selected PCB and the outline must come from the same archive entry.
  const rawOutlinePts = bestOutline;
  let originXMil = 0;
  let originYMil = 0;
  let widthMm: number | null = null;
  let heightMm: number | null = null;
  let outlineMm: Array<{ x: number; y: number }> | undefined;
  if (rawOutlinePts.length >= 3) {
    originXMil = Math.min(...rawOutlinePts.map((p) => p.x));
    originYMil = Math.min(...rawOutlinePts.map((p) => p.y));
    const maxXMil = Math.max(...rawOutlinePts.map((p) => p.x));
    const maxYMil = Math.max(...rawOutlinePts.map((p) => p.y));
    widthMm = r4((maxXMil - originXMil) * MIL_TO_MM);
    heightMm = r4((maxYMil - originYMil) * MIL_TO_MM);
    outlineMm = rawOutlinePts.map((p) => ({
      x: r4((p.x - originXMil) * MIL_TO_MM),
      y: r4((p.y - originYMil) * MIL_TO_MM),
    }));
  } else {
    missingFields.push('board.outline');
  }

  // 4. Parse footprints & EFOO pads + PAD_NET bindings
  const attrsByComp = new Map<string, Record<string, string>>();
  const padNetByCompPad = new Map<string, string>();
  const rawComps: unknown[][] = [];
  for (const r of bestRows) {
    if (r[0] === 'ATTR' && typeof r[3] === 'string' && typeof r[7] === 'string') {
      const bag = attrsByComp.get(r[3]) ?? {};
      bag[r[7]] = String(r[8] ?? '');
      attrsByComp.set(r[3], bag);
    } else if (r[0] === 'PAD_NET' && typeof r[1] === 'string') {
      const key = `${r[1]}::${String(r[2])}`;
      if (typeof r[3] === 'string' && r[3].trim()) padNetByCompPad.set(key, r[3].trim());
    } else if (r[0] === 'COMPONENT') {
      rawComps.push(r);
    }
  }

  // Cache parsed .efoo AND embedded .epcb FOOTPRINT pad definitions (subtracting CANVAS origin offset!)
  type LocalPadDef = {
    number: string;
    xMil: number;
    yMil: number;
    rotDeg: number;
    wMil: number;
    hMil: number;
    layer: number;
    throughHole: boolean;
    shape: 'rect' | 'circle' | 'oval';
  };
  const parseFootprintPadRows = (frows: unknown[][]): LocalPadDef[] => {
    const canvasRow = frows.find((r) => r[0] === 'CANVAS');
    const oxMil = canvasRow && Number.isFinite(Number(canvasRow[1])) ? Number(canvasRow[1]) : 0;
    const oyMil = canvasRow && Number.isFinite(Number(canvasRow[2])) ? Number(canvasRow[2]) : 0;
    const defs: LocalPadDef[] = [];
    for (const fr of frows) {
      if (fr[0] !== 'PAD') continue;
      const layer = Number(fr[4]);
      const num = String(fr[5] ?? '');
      const pxRaw = Number(fr[6]);
      const pyRaw = Number(fr[7]);
      const padRotDeg = ((Number(fr[8] ?? 0) % 360) + 360) % 360;
      const hole = Array.isArray(fr[9]) ? fr[9] : [];
      const padGeom = Array.isArray(fr[10]) ? fr[10] : [];
      const holeDia = Number(hole[1] ?? 0);
      const throughHole = layer === 12 || (Number.isFinite(holeDia) && holeDia >= 2.0);
      const shapeRaw = String(padGeom[0] ?? 'RECT').toUpperCase();
      let wMil = Number(padGeom[1] ?? 0);
      let hMil = Number(padGeom[2] ?? wMil);
      if (shapeRaw === 'POLYGON' && Array.isArray(padGeom[1])) {
        const polyPts = parseOutlinePoly(padGeom[1] as unknown[]);
        if (polyPts.length >= 2) {
          wMil = Math.max(...polyPts.map((p) => p.x)) - Math.min(...polyPts.map((p) => p.x));
          hMil = Math.max(...polyPts.map((p) => p.y)) - Math.min(...polyPts.map((p) => p.y));
        }
      }
      if (!Number.isFinite(pxRaw) || !Number.isFinite(pyRaw) || !(wMil > 0) || !(hMil > 0)) continue;
      const shape = shapeRaw === 'ELLIPSE' || shapeRaw === 'ROUND' ? 'circle' : shapeRaw === 'OVAL' ? 'oval' : 'rect';
      defs.push({
        number: num,
        xMil: pxRaw - oxMil,
        yMil: pyRaw - oyMil,
        rotDeg: padRotDeg,
        wMil,
        hMil,
        layer,
        throughHole,
        shape,
      });
    }
    return defs;
  };
  const efooCache = new Map<string, LocalPadDef[]>();
  for (const [uuid, frows] of embeddedFootprintRows) {
    efooCache.set(uuid, parseFootprintPadRows(frows));
  }
  const loadEfooPads = async (hash: string): Promise<LocalPadDef[]> => {
    if (efooCache.has(hash)) return efooCache.get(hash)!;
    const entry = zip.file(`FOOTPRINT/${hash}.efoo`);
    if (!entry) {
      efooCache.set(hash, []);
      return [];
    }
    const frows = parseJsonLines(await entry.async('string'));
    const defs = parseFootprintPadRows(frows);
    efooCache.set(hash, defs);
    return defs;
  };

  const footprints: PcbFootprint[] = [];
  let totalPads = 0;
  let verifiedPadNets = 0;
  let missingEfooCount = 0;

  for (const rc of rawComps) {
    const cid = String(rc[1] ?? '');
    const compLayer = Number(rc[3]) === 2 ? 'BOTTOM' : 'TOP';
    const cxMil = Number(rc[4]);
    const cyMil = Number(rc[5]);
    const rotDeg = ((Number(rc[6] ?? 0) % 360) + 360) % 360;
    const meta = (typeof rc[7] === 'object' && rc[7] !== null ? rc[7] : {}) as Record<string, unknown>;
    const bag = attrsByComp.get(cid) ?? {};
    const designator = (bag.Designator || cid).trim();
    const fpHash = (bag.Footprint || '').trim();
    const localPads = fpHash ? await loadEfooPads(fpHash) : [];
    if (!localPads.length) missingEfooCount++;

    const rad = (rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Empirically verified against EasyEDA Pro BOTTOM-layer tracks:
    // BOTTOM placement mirrors local Y before applying stored CCW rotation (94.4% pad-to-track hit vs 0% for mirrorX).
    const mirrorY = compLayer === 'BOTTOM' ? -1 : 1;

    const pads: PcbPad[] = localPads.map((lp) => {
      const lx = lp.xMil;
      const ly = lp.yMil * mirrorY;
      const rx = lx * cos - ly * sin;
      const ry = lx * sin + ly * cos;
      const net = padNetByCompPad.get(`${cid}::${lp.number}`) ?? '';
      totalPads++;
      if (net) verifiedPadNets++;
      const worldPadRot = (((compLayer === 'BOTTOM' ? rotDeg - lp.rotDeg : rotDeg + lp.rotDeg) % 360) + 360) % 360;
      const mod90 = worldPadRot % 90;
      const isOrthogonal = mod90 < 0.5 || 90 - mod90 < 0.5;
      const swapWH = isOrthogonal && Math.abs(Math.sin((worldPadRot * Math.PI) / 180)) > 0.707;
      const padLayer: 'TOP' | 'BOTTOM' =
        lp.layer === 2 ? (compLayer === 'TOP' ? 'BOTTOM' : 'TOP') : compLayer;
      return {
        number: lp.number,
        net,
        x: r4(rx * MIL_TO_MM),
        y: r4(ry * MIL_TO_MM),
        width: r4((swapWH ? lp.hMil : lp.wMil) * MIL_TO_MM),
        height: r4((swapWH ? lp.wMil : lp.hMil) * MIL_TO_MM),
        ...(isOrthogonal ? {} : { rotation: r4(worldPadRot) }),
        shape: lp.shape,
        throughHole: lp.throughHole,
        layer: lp.throughHole ? undefined : padLayer,
      };
    });

    const spanX = pads.length
      ? Math.max(...pads.map((p) => Math.abs(p.x) + Math.max(p.width, p.height) / 2)) * 2
      : 2.0;
    const spanY = pads.length
      ? Math.max(...pads.map((p) => Math.abs(p.y) + Math.max(p.width, p.height) / 2)) * 2
      : 2.0;
    footprints.push({
      id: cid,
      designator,
      name: String(meta.Value ?? bag.Name ?? designator),
      package: fpHash || 'unknown',
      x: r4((cxMil - originXMil) * MIL_TO_MM),
      y: r4((cyMil - originYMil) * MIL_TO_MM),
      width: r4(Math.max(0.5, spanX)),
      height: r4(Math.max(0.5, spanY)),
      rotation: rotDeg,
      layer: compLayer,
      pads,
    });
  }
  if (missingEfooCount > 0) missingFields.push(`efoo_missing(${missingEfooCount}/${rawComps.length})`);

  // 5. Tracks, Vias, Zones, Keepouts
  const tracks: PcbTrack[] = [];
  const vias: PcbVia[] = [];
  const zones: PcbZone[] = [];
  let keepoutCount = 0;

  const mapLayer = (lid: number): PcbTrack['layer'] | null => {
    if (lid === 1) return 'TOP';
    if (lid === 2) return 'BOTTOM';
    if (lid === 15) return 'INNER1';
    if (lid === 16) return 'INNER2';
    if (lid === 17) return 'INNER3';
    if (lid === 18) return 'INNER4';
    if (lid === 19) return 'INNER5';
    if (lid === 20) return 'INNER6';
    return null;
  };

  for (const r of bestRows) {
    if (r[0] === 'LINE') {
      const lid = Number(r[4]);
      const layer = mapLayer(lid);
      if (!layer) continue;
      const x1 = Number(r[5]), y1 = Number(r[6]), x2 = Number(r[7]), y2 = Number(r[8]), wMil = Number(r[9]);
      if (![x1, y1, x2, y2, wMil].every(Number.isFinite) || wMil <= 0) continue;
      tracks.push({
        id: String(r[1] ?? `trk-${tracks.length}`),
        net: String(r[3] ?? '').trim(),
        layer,
        widthMm: r4(wMil * MIL_TO_MM),
        points: [
          { x: r4((x1 - originXMil) * MIL_TO_MM), y: r4((y1 - originYMil) * MIL_TO_MM) },
          { x: r4((x2 - originXMil) * MIL_TO_MM), y: r4((y2 - originYMil) * MIL_TO_MM) },
        ],
      });
    } else if (r[0] === 'ARC') {
      const lid = Number(r[4]);
      const layer = mapLayer(lid);
      if (!layer) continue;
      const x1 = Number(r[5]), y1 = Number(r[6]), x2 = Number(r[7]), y2 = Number(r[8]);
      const sweepDeg = Number(r[9]), wMil = Number(r[10]);
      if (![x1, y1, x2, y2, sweepDeg, wMil].every(Number.isFinite) || wMil <= 0) continue;
      const arcPts = tessellateCopperArcMil(x1, y1, x2, y2, sweepDeg).map((pt) => ({
        x: r4((pt.x - originXMil) * MIL_TO_MM),
        y: r4((pt.y - originYMil) * MIL_TO_MM),
      }));
      tracks.push({
        id: String(r[1] ?? `arc-${tracks.length}`),
        net: String(r[3] ?? '').trim(),
        layer,
        widthMm: r4(wMil * MIL_TO_MM),
        points: arcPts,
      });
    } else if (r[0] === 'VIA') {
      const vx = Number(r[5]), vy = Number(r[6]), dMil = Number(r[7]), oMil = Number(r[8]);
      if (![vx, vy, dMil, oMil].every(Number.isFinite) || dMil <= 0 || oMil <= dMil) continue;
      vias.push({
        id: String(r[1] ?? `via-${vias.length}`),
        net: String(r[3] ?? '').trim(),
        x: r4((vx - originXMil) * MIL_TO_MM),
        y: r4((vy - originYMil) * MIL_TO_MM),
        drillMm: r4(dMil * MIL_TO_MM),
        outerMm: r4(oMil * MIL_TO_MM),
      });
    } else if (r[0] === 'POUR') {
      const layer = mapLayer(Number(r[4]));
      const polys = Array.isArray(r[8]) ? (r[8] as unknown[]) : [];
      const first = Array.isArray(polys[0]) ? parseOutlinePoly(polys[0] as unknown[]) : [];
      if (layer && first.length >= 3) {
        const xs = first.map((p) => (p.x - originXMil) * MIL_TO_MM);
        const ys = first.map((p) => (p.y - originYMil) * MIL_TO_MM);
        zones.push({
          id: String(r[1] ?? `pour-${zones.length}`),
          net: String(r[3] ?? '').trim(),
          layer,
          x: r4(Math.min(...xs)),
          y: r4(Math.min(...ys)),
          width: r4(Math.max(...xs) - Math.min(...xs)),
          height: r4(Math.max(...ys) - Math.min(...ys)),
          geometryEstimated: false,
        });
      }
    } else if (r[0] === 'REGION') {
      keepoutCount++;
    }
  }

  const allNets = new Set<string>([
    ...tracks.map((t) => t.net).filter((n): n is string => Boolean(n)),
    ...footprints.flatMap((fp) => fp.pads.map((p) => p.net).filter((n): n is string => Boolean(n))),
  ]);

  let supportStatus: SupportStatus = 'supported_2l';
  let excludeReason: string | null = null;
  if (tracks.length === 0 || footprints.length === 0 || totalPads === 0) {
    supportStatus = 'excluded';
    excludeReason = `缺少有效几何（封装=${footprints.length}, 焊盘=${totalPads}, 线段=${tracks.length}）`;
  } else if (outlineMm === undefined) {
    supportStatus = 'excluded';
    excludeReason = '缺少可读板框（layer 11）';
  } else if (layerField.value === null) {
    supportStatus = 'excluded';
    excludeReason = '无法确认层数';
  } else if (layerField.value > 8) {
    supportStatus = 'excluded';
    excludeReason = `${layerField.value} 层超出当前 2L–8L 支持上限`;
  } else if (layerField.value > 2) {
    supportStatus = 'supported_ml';
  }

  const normLayers = (layerField.value === 8 ? 8 : layerField.value === 6 ? 6 : layerField.value === 4 ? 4 : 2) as 2 | 4 | 6 | 8;

  const project: EdaProject = {
    id: boardId,
    name: projectName,
    description: `Read-only M3 export from ${fileName} (${bestPcbFile})`,
    sourceFormat: 'epro',
    datasheets: [],
    board: {
      widthMm: widthMm ?? 0,
      heightMm: heightMm ?? 0,
      layers: normLayers,
      minTraceMm: minTraceField.value ?? 0.127,
      minSpaceMm: minSpaceField.value ?? 0.1524,
      minDrillMm: minDrillField.value ?? 0.3,
      ...(outlineMm ? { outline: outlineMm } : {}),
    },
    schematic: { components: [], wires: [], netFlags: [] },
    pcb: { footprints, tracks, vias, zones, silkTexts: [] },
  };

  return {
    geometry: {
      boardId,
      projectName,
      sourceKind: 'epro',
      sourceHash,
      parserVersion: DATASET_PARSER_VERSION,
      provenance: {
        layers: layerField,
        outline: {
          value: Boolean(outlineMm), provenance: outlineMm ? 'computed' : 'unknown',
          note: bestPcbFile + (skippedRichness > bestRichness ? '，较大图纸板框非单一闭环，改选独立闭环图纸' : '，第 11 层轮廓'),
        },
        minTraceMm: minTraceField,
        minSpaceMm: minSpaceField,
        minDrillMm: minDrillField,
      },
      missingFields,
      project,
      netlistSignature: buildNetlistSignature(project),
    },
    manifestDraft: {
      boardId,
      projectName,
      revision,
      sourceKind: 'epro',
      sourceHash,
      fileName,
      parserVersion: DATASET_PARSER_VERSION,
      supportStatus,
      excludeReason,
      layerCount: layerField,
      boardWidthMm: widthMm !== null ? { value: widthMm, provenance: 'computed' } : { value: null, provenance: 'unknown' },
      boardHeightMm: heightMm !== null ? { value: heightMm, provenance: 'computed' } : { value: null, provenance: 'unknown' },
      minTraceMm: minTraceField,
      minSpaceMm: minSpaceField,
      minDrillMm: minDrillField,
      footprintCount: footprints.length,
      padCount: totalPads,
      verifiedPadNetCount: verifiedPadNets,
      netCount: allNets.size,
      trackCount: tracks.length,
      viaCount: vias.length,
      zoneCount: zones.length,
      keepoutCount,
      missingFields,
    },
  };
}

/**
 * Loads an existing real live-capture JSON snapshot into the exact same ExportedBoardGeometry schema.
 */
export function parseSnapshotToGeometry(filePath: string): {
  geometry: ExportedBoardGeometry | null;
  manifestDraft: Omit<DatasetManifestRow, 'familyId' | 'split' | 'authorizationScope' | 'geometryRef'>;
} {
  const buf = fs.readFileSync(filePath);
  const sourceHash = sha256Buffer(buf);
  const fileName = path.basename(filePath);
  const boardId = `snap_${sourceHash.slice(0, 12)}`;
  const raw = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) as { project?: EdaProject } & Partial<EdaProject>;
  const project = (raw.project ?? raw) as EdaProject;

  const missingFields: string[] = [];
  const layersVal = Number.isFinite(project.board?.layers) && project.board.layers > 0 ? project.board.layers : null;
  const wVal = Number.isFinite(project.board?.widthMm) && project.board.widthMm > 0 ? r4(project.board.widthMm) : null;
  const hVal = Number.isFinite(project.board?.heightMm) && project.board.heightMm > 0 ? r4(project.board.heightMm) : null;
  const minTr = Number.isFinite(project.board?.minTraceMm) && project.board.minTraceMm > 0 ? r4(project.board.minTraceMm) : null;
  const minSp = Number.isFinite(project.board?.minSpaceMm) && project.board.minSpaceMm > 0 ? r4(project.board.minSpaceMm) : null;
  const minDr = Number.isFinite(project.board?.minDrillMm) && project.board.minDrillMm > 0 ? r4(project.board.minDrillMm) : null;
  if (!project.board?.outline?.length) missingFields.push('board.outline');
  if (layersVal === null) missingFields.push('board.layers');
  if (minTr === null) missingFields.push('board.minTraceMm');
  if (minSp === null) missingFields.push('board.minSpaceMm');
  if (minDr === null) missingFields.push('board.minDrillMm');

  const footprints = project.pcb?.footprints ?? [];
  const tracks = project.pcb?.tracks ?? [];
  const vias = project.pcb?.vias ?? [];
  const zones = project.pcb?.zones ?? [];
  const pads = footprints.flatMap((fp) => fp.pads ?? []);
  const verifiedPadNets = pads.filter((p) => Boolean(p.net?.trim())).length;
  const allNets = new Set<string>([
    ...tracks.map((t) => t.net).filter((n): n is string => Boolean(n)),
    ...pads.map((p) => p.net).filter((n): n is string => Boolean(n)),
  ]);

  let supportStatus: SupportStatus = 'supported_2l';
  let excludeReason: string | null = null;
  if (!footprints.length || !tracks.length || !pads.length) {
    supportStatus = 'excluded';
    excludeReason = '快照缺少有效封装/焊盘/走线';
  } else if (layersVal === null || layersVal > 8) {
    supportStatus = 'excluded';
    excludeReason = layersVal ? `${layersVal} 层超出 2L–8L 范围` : '层数未知';
  } else if (layersVal > 2) {
    supportStatus = 'supported_ml';
  }

  const revision = project.capture?.officialDrc?.ranAt ?? project.capture?.pcbDocumentId ?? 'snapshot';
  const cleanProject = structuredClone(project);
  delete cleanProject.capture;

  return {
    geometry: {
      boardId,
      projectName: project.name || fileName.replace(/\.json$/i, ''),
      sourceKind: 'live_snapshot',
      sourceHash,
      parserVersion: DATASET_PARSER_VERSION,
      provenance: {
        layers: { value: layersVal, provenance: layersVal !== null ? 'explicit' : 'unknown' },
        outline: { value: Boolean(project.board?.outline?.length), provenance: project.board?.outline?.length ? 'explicit' : 'unknown' },
        minTraceMm: { value: minTr, provenance: minTr !== null ? 'explicit' : 'unknown' },
        minSpaceMm: { value: minSp, provenance: minSp !== null ? 'explicit' : 'unknown' },
        minDrillMm: { value: minDr, provenance: minDr !== null ? 'explicit' : 'unknown' },
      },
      missingFields,
      project: cleanProject,
      netlistSignature: buildNetlistSignature(cleanProject),
    },
    manifestDraft: {
      boardId,
      projectName: project.name || fileName.replace(/\.json$/i, ''),
      revision,
      sourceKind: 'live_snapshot',
      sourceHash,
      fileName,
      parserVersion: DATASET_PARSER_VERSION,
      supportStatus,
      excludeReason,
      layerCount: { value: layersVal, provenance: layersVal !== null ? 'explicit' : 'unknown' },
      boardWidthMm: { value: wVal, provenance: wVal !== null ? 'explicit' : 'unknown' },
      boardHeightMm: { value: hVal, provenance: hVal !== null ? 'explicit' : 'unknown' },
      minTraceMm: { value: minTr, provenance: minTr !== null ? 'explicit' : 'unknown' },
      minSpaceMm: { value: minSp, provenance: minSp !== null ? 'explicit' : 'unknown' },
      minDrillMm: { value: minDr, provenance: minDr !== null ? 'explicit' : 'unknown' },
      footprintCount: footprints.length,
      padCount: pads.length,
      verifiedPadNetCount: verifiedPadNets,
      netCount: allNets.size,
      trackCount: tracks.length,
      viaCount: vias.length,
      zoneCount: zones.length,
      keepoutCount: 0,
      missingFields,
    },
  };
}

/**
 * Verifies same-board alignment between an `.epro` export and a real live-capture snapshot.
 */
export function compareEproWithSnapshot(epro: ExportedBoardGeometry, snap: ExportedBoardGeometry): SameBoardAlignmentReport {
  const eDes = new Set(epro.project.pcb.footprints.map((f) => f.designator.trim().toUpperCase()));
  const sDes = new Set(snap.project.pcb.footprints.map((f) => f.designator.trim().toUpperCase()));
  const sharedDes = [...eDes].filter((d) => sDes.has(d)).length;
  const unionDes = new Set([...eDes, ...sDes]).size;

  const eMap = new Map<string, string>();
  for (const fp of epro.project.pcb.footprints) {
    for (const p of fp.pads) {
      if (p.net) eMap.set(`${fp.designator.trim().toUpperCase()}.${p.number}`, p.net.trim().toUpperCase());
    }
  }
  const sMap = new Map<string, string>();
  for (const fp of snap.project.pcb.footprints) {
    for (const p of fp.pads) {
      if (p.net) sMap.set(`${fp.designator.trim().toUpperCase()}.${p.number}`, p.net.trim().toUpperCase());
    }
  }
  let sharedPadNetPairs = 0;
  let agreed = 0;
  const mismatched: string[] = [];
  for (const [key, eNet] of eMap) {
    const sNet = sMap.get(key);
    if (!sNet) continue;
    sharedPadNetPairs++;
    if (sNet === eNet) agreed++;
    else if (mismatched.length < 10) mismatched.push(`${key}(epro=${eNet},snap=${sNet})`);
  }

  return {
    eproBoardId: epro.boardId,
    snapshotBoardId: snap.boardId,
    eproDesignatorCount: eDes.size,
    snapshotDesignatorCount: sDes.size,
    sharedDesignators: sharedDes,
    designatorJaccard: unionDes ? Number((sharedDes / unionDes).toFixed(4)) : 0,
    eproTrackCount: epro.project.pcb.tracks.length,
    snapshotTrackCount: snap.project.pcb.tracks.length,
    eproViaCount: epro.project.pcb.vias.length,
    snapshotViaCount: snap.project.pcb.vias.length,
    sharedPadNetPairs,
    padNetAgreementRatio: sharedPadNetPairs ? Number((agreed / sharedPadNetPairs).toFixed(4)) : 0,
    mismatchedPadSamples: mismatched,
  };
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

/**
 * Groups near-duplicate / derivative / multi-revision boards into design families,
 * then assigns each family deterministically to a SINGLE split (zero family leakage).
 * 51 and any hand-tuned boards are pinned strictly to `dev_regression`.
 */
export function assignDesignFamiliesAndSplits(
  items: Array<{
    draft: Omit<DatasetManifestRow, 'familyId' | 'split' | 'authorizationScope' | 'geometryRef'>;
    geometry: ExportedBoardGeometry | null;
    sourceEntry: DatasetSourceEntry;
  }>
): {
  manifestRows: DatasetManifestRow[];
  familySplitMap: Record<string, DatasetSplit>;
} {
  // Union-Find clustering by normalized project stem OR netlist Jaccard >= 0.72
  const n = items.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const stems = items.map((it) => normalizeProjectStem(it.draft.projectName));
  const sigSets = items.map((it) => new Set(it.geometry?.netlistSignature ?? []));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (stems[i] && stems[i] === stems[j]) {
        unite(i, j);
        continue;
      }
      if (sigSets[i].size >= 10 && sigSets[j].size >= 10 && jaccard(sigSets[i], sigSets[j]) >= 0.72) {
        unite(i, j);
      }
    }
  }

  const familyGroups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    familyGroups.set(r, [...(familyGroups.get(r) ?? []), i]);
  }

  const familyIdByIndex = new Array<string>(n);
  const familyInfo: Array<{
    familyId: string;
    indices: number[];
    forceDev: boolean;
    hasSupported: boolean;
    isMultilayer: boolean;
  }> = [];

  for (const [, idxs] of familyGroups) {
    const canonicalName = idxs
      .map((i) => stems[i])
      .filter(Boolean)
      .sort()[0] || `family_${idxs[0]}`;
    const famHash = crypto.createHash('sha256').update(canonicalName).digest('hex').slice(0, 8);
    const familyId = `fam_${famHash}_${canonicalName.slice(0, 18)}`;
    const forceDev = idxs.some(
      (i) =>
        items[i].sourceEntry.forceSplit === 'dev_regression' ||
        items[i].sourceEntry.authorizationScope === 'readonly_51_baseline' ||
        /51单片机/.test(items[i].draft.projectName)
    );
    const hasSupported = idxs.some((i) => items[i].draft.supportStatus === 'supported_2l' || items[i].draft.supportStatus === 'supported_ml');
    const isMultilayer = idxs.some((i) => items[i].draft.supportStatus === 'supported_ml');
    for (const i of idxs) familyIdByIndex[i] = familyId;
    familyInfo.push({ familyId, indices: idxs, forceDev, hasSupported, isMultilayer });
  }

  // Deterministic split assignment at FAMILY level, stratified across 2L and ML so both appear in train/val/test_holdout!
  const familySplitMap: Record<string, DatasetSplit> = {};
  for (const f of familyInfo) {
    if (f.forceDev) {
      familySplitMap[f.familyId] = 'dev_regression';
    } else if (!f.hasSupported) {
      familySplitMap[f.familyId] = 'excluded';
    }
  }

  const partitionStratum = (stratum: typeof familyInfo) => {
    const sorted = [...stratum].sort((a, b) => a.familyId.localeCompare(b.familyId));
    const totalElig = sorted.length;
    const nTest = totalElig >= 3 ? Math.max(1, Math.round(totalElig * 0.2)) : 0;
    const nVal = totalElig >= 3 ? Math.max(1, Math.round(totalElig * 0.2)) : 0;
    const nTrain = Math.max(0, totalElig - nTest - nVal);
    for (let i = 0; i < totalElig; i++) {
      const fam = sorted[i];
      if (i < nTrain) familySplitMap[fam.familyId] = 'train';
      else if (i < nTrain + nVal) familySplitMap[fam.familyId] = 'val';
      else familySplitMap[fam.familyId] = 'test_holdout';
    }
  };
  partitionStratum(familyInfo.filter((f) => !f.forceDev && f.hasSupported && !f.isMultilayer));
  partitionStratum(familyInfo.filter((f) => !f.forceDev && f.hasSupported && f.isMultilayer));

  const manifestRows: DatasetManifestRow[] = items.map((it, i) => {
    const familyId = familyIdByIndex[i];
    const split: DatasetSplit = it.draft.supportStatus === 'excluded' ? 'excluded' : familySplitMap[familyId];
    return {
      ...it.draft,
      familyId,
      split,
      authorizationScope: it.sourceEntry.authorizationScope,
      geometryRef: it.geometry ? `boards/${it.draft.boardId}.geometry.json` : null,
    };
  });

  return { manifestRows, familySplitMap };
}

/**
 * Extracts reproducible local routing tasks (2-6 real nets per task) from a supported 2-layer board.
 * Keeps fixed geometry summary & preserves original copper outside target nets.
 */
export function extractLocalRoutingTasks(
  row: DatasetManifestRow,
  geometry: ExportedBoardGeometry
): LocalRoutingTaskRow[] {
  if (isExcludedPcbSource(row) || isExcludedPcbSource(geometry)) return [];
  if (row.supportStatus !== 'supported_2l' && row.supportStatus !== 'supported_ml') return [];
  const p = geometry.project;
  const netRoles = resolveProjectNetRoles(p);
  const tracksByNet = new Map<string, PcbTrack[]>();
  for (const t of p.pcb.tracks) {
    if (!t.net) continue;
    tracksByNet.set(t.net, [...(tracksByNet.get(t.net) ?? []), t]);
  }
  const viasByNet = new Map<string, PcbVia[]>();
  for (const v of p.pcb.vias) {
    if (!v.net) continue;
    viasByNet.set(v.net, [...(viasByNet.get(v.net) ?? []), v]);
  }
  const padsByNet = new Map<string, Array<{ x: number; y: number }>>();
  for (const fp of p.pcb.footprints) {
    for (const pad of fp.pads) {
      if (!pad.net || /^NC(?:_|$)/i.test(pad.net)) continue;
      padsByNet.set(pad.net, [...(padsByNet.get(pad.net) ?? []), { x: fp.x + pad.x, y: fp.y + pad.y }]);
    }
  }

  const tasks: LocalRoutingTaskRow[] = [];
  const usedTaskKeys = new Set<string>();

  const makeTask = (kind: LocalRoutingTaskRow['taskKind'], targetNetsRaw: string[], idx: number) => {
    const targetNets = [...new Set(targetNetsRaw)].filter((n) => (padsByNet.get(n)?.length ?? 0) >= 2 && (tracksByNet.get(n)?.length ?? 0) >= 1).sort();
    if (targetNets.length < 2) return;
    const key = targetNets.join('|');
    if (usedTaskKeys.has(key)) return;
    usedTaskKeys.add(key);

    const targetPads = targetNets.flatMap((n) => padsByNet.get(n) ?? []);
    const targetTrackCount = targetNets.reduce((s, n) => s + (tracksByNet.get(n)?.length ?? 0), 0);
    const targetViaCount = targetNets.reduce((s, n) => s + (viasByNet.get(n)?.length ?? 0), 0);
    const xs = targetPads.map((q) => q.x);
    const ys = targetPads.map((q) => q.y);
    const minX = r4(Math.min(...xs)), maxX = r4(Math.max(...xs));
    const minY = r4(Math.min(...ys)), maxY = r4(Math.max(...ys));
    const roleSummary: Record<string, string> = {};
    for (const n of targetNets) roleSummary[n] = netRoles.rolesByNet.get(n)?.role ?? 'SIGNAL';

    const usableFeatures = ['pad_span_mm', 'pad_count', 'target_net_count', 'local_obstacle_density', 'available_layers'];
    if (row.minSpaceMm.value !== null) usableFeatures.push('min_space_mm');
    if (row.minTraceMm.value !== null) usableFeatures.push('min_trace_mm');
    if (row.minDrillMm.value !== null) usableFeatures.push('min_drill_mm');

    tasks.push({
      taskId: `${row.boardId}_${kind}_${idx}`,
      boardId: row.boardId,
      familyId: row.familyId,
      split: row.split,
      taskKind: kind,
      targetNets,
      targetRoleSummary: roleSummary,
      targetPadCount: targetPads.length,
      targetOriginalTrackCount: targetTrackCount,
      targetOriginalViaCount: targetViaCount,
      targetBboxMm: { minX, minY, maxX, maxY, spanMm: r4(Math.hypot(maxX - minX, maxY - minY)) },
      fixedGeometrySummary: {
        fixedTrackCount: p.pcb.tracks.length - targetTrackCount,
        fixedViaCount: p.pcb.vias.length - targetViaCount,
        totalFootprintCount: p.pcb.footprints.length,
        boardLayers: p.board.layers,
        minSpaceMm: p.board.minSpaceMm,
        minTraceMm: p.board.minTraceMm,
        minDrillMm: p.board.minDrillMm,
      },
      startStateSummary: {
        removedTargetTrackCount: targetTrackCount,
        removedTargetViaCount: targetViaCount,
        preservedSharedConnections: true,
      },
      ruleVersion: DATASET_RULE_VERSION,
      usableFeatureScope: usableFeatures,
    });
  };

  // 1. Critical interface tasks: USB pairs & Crystal groups
  netRoles.usbPairs.forEach((u, i) => makeTask('usb_diff_group', [u.netP, u.netN], i + 1));
  netRoles.crystalGroups.forEach((g, i) => makeTask('crystal_group', g.nets, i + 1));

  // 2. Spatially clustered local signal tasks (3-4 nearby signal nets each, bounded pad count 2..6 per net)
  const signalNets = [...padsByNet.entries()]
    .filter(([net, pts]) => {
      const role = netRoles.rolesByNet.get(net)?.role ?? 'SIGNAL';
      return role === 'SIGNAL' && pts.length >= 2 && pts.length <= 6 && (tracksByNet.get(net)?.length ?? 0) >= 1;
    })
    .map(([net, pts]) => ({
      net,
      cx: pts.reduce((s, q) => s + q.x, 0) / pts.length,
      cy: pts.reduce((s, q) => s + q.y, 0) / pts.length,
    }))
    .sort((a, b) => a.cx - b.cx || a.cy - b.cy || a.net.localeCompare(b.net));

  const clustered = new Set<string>();
  let clusterIdx = 1;
  for (const seed of signalNets) {
    if (clustered.has(seed.net)) continue;
    const neighbors = signalNets
      .filter((o) => !clustered.has(o.net) && Math.hypot(o.cx - seed.cx, o.cy - seed.cy) <= 18.0)
      .sort((a, b) => Math.hypot(a.cx - seed.cx, a.cy - seed.cy) - Math.hypot(b.cx - seed.cx, b.cy - seed.cy))
      .slice(0, 4);
    if (neighbors.length >= 3) {
      const groupNets = neighbors.map((x) => x.net);
      for (const gn of groupNets) clustered.add(gn);
      makeTask('local_signal_cluster', groupNets, clusterIdx++);
      if (clusterIdx > 12) break; // cap per board to prevent one giant board from dominating
    }
  }

  return tasks;
}

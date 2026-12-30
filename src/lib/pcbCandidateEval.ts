import { refineLocalCopper } from './pcbLocalRefinement';
import { isExcludedPcbSource } from './pcbSourcePolicy';
/**
 * M4 Local Routing Candidate Generation, Hard Deterministic Gate,
 * Leakage-Free Pre-Decision Feature Extraction, Full Verification & Policy Evaluation.
 *
 * Strictly read-only on original board files and `data/learned-patterns.json`.
 * Never invokes EasyEDA Pro built-in auto-router. Never leaks post-verification labels into features.
 */
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { distToSegment, isPointInPolygon } from './autoLayoutEngine';
import { runCoDesignAudit } from './edaAnalyzer';
import { resolveProjectNetRoles } from './netRoleResolver';
import { checkPcbConnectivity } from './pcbConnectivity';
import { routePcb, type PcbRoutingStrategy, type RouteDiagnostics } from './pcbRouter';
import { usbPathAnalysis } from './usbPathReview';
import type { DatasetSplit, ExportedBoardGeometry, LocalRoutingTaskRow } from './pcbDataset';
import type { EdaProject, PcbTrack, PcbVia } from '../types/eda';

export const CANDIDATE_ENGINE_VERSION = 'pcb-cand-v2.8.0-r20';
export const VERIFIER_VERSION = 'local-audit-m1m2-ml-v2.1.0-r02';

export interface StrategySpec {
  id: string;
  label: string;
  strategy: PcbRoutingStrategy;
}

export const CANDIDATE_BUDGET = {
  gridStepMm: 0.2,
  maxRetryPasses: 2,
  maxPowerPasses: 1,
  maxRepairPasses: 1,
  maxSearchNodes: 25_000,
  adaptiveGridStep: true,
} as const;

/** Deterministic 6-strategy pool for Policy B / C (same pool, same seed, same budget). */
export const CANDIDATE_STRATEGIES: StrategySpec[] = [
  {
    id: 'S1_rules_default',
    label: 'M1-M2 默认规则顺序',
    strategy: {
      ...CANDIDATE_BUDGET,
      netOrder: 'default',
      viaCost: 13,
      bendPenalty: 0.3,
      layerBiasBottom: 0.15,
      strict45Style: false,
    },
  },
  {
    id: 'S2_short_first_strict45',
    label: '短网优先 + 严格45°防碎段',
    strategy: {
      ...CANDIDATE_BUDGET,
      netOrder: 'short_first',
      viaCost: 16,
      bendPenalty: 0.45,
      layerBiasBottom: 0.2,
      strict45Style: true,
    },
  },
  {
    id: 'S3_long_first_low_via',
    label: '长网优先 + 低过孔代价',
    strategy: {
      ...CANDIDATE_BUDGET,
      netOrder: 'long_first',
      viaCost: 7,
      bendPenalty: 0.25,
      layerBiasBottom: 0.05,
      strict45Style: false,
    },
  },
  {
    id: 'S4_reverse_bottom_bias',
    label: '逆序 + 底层优先',
    strategy: {
      ...CANDIDATE_BUDGET,
      netOrder: 'reverse',
      viaCost: 10,
      bendPenalty: 0.3,
      layerBiasBottom: -0.2,
      strict45Style: false,
    },
  },
  {
    id: 'S5_center_out_top_bias',
    label: '中心向外 + 顶层优先 + 高过孔惩罚',
    strategy: {
      ...CANDIDATE_BUDGET,
      netOrder: 'center_out',
      viaCost: 22,
      bendPenalty: 0.35,
      layerBiasBottom: 0.4,
      strict45Style: true,
    },
  },
  {
    id: 'S6_high_fanout_balanced',
    label: '高扇出优先 + 均衡层偏置',
    strategy: {
      ...CANDIDATE_BUDGET,
      netOrder: 'high_fanout_first',
      viaCost: 11,
      bendPenalty: 0.2,
      layerBiasBottom: 0.0,
      strict45Style: false,
    },
  },
];

/** Policy A ablation: frozen pre-M1 narrow name-only USB/crystal matching + default order. */
export const POLICY_A_LEGACY_STRATEGY: StrategySpec = {
  id: 'A0_legacy_preM1',
  label: '策略 A（M1 前冻结旧规则）',
  strategy: {
    ...CANDIDATE_BUDGET,
    netOrder: 'default',
    viaCost: 13,
    bendPenalty: 0.3,
    layerBiasBottom: 0.15,
    strict45Style: false,
    legacyPreM1Roles: true,
  },
};

/**
 * Strictly pre-decision features (computed BEFORE full connectivity/DRC verification).
 * Never includes boardId, filePath, candidate index, final openConnections, DRC findings, or human verdict.
 */
export const PRE_DECISION_FEATURE_SCHEMA = [
  { name: 'target_net_count', unit: 'count', missingPolicy: 'never_missing' },
  { name: 'target_pad_count', unit: 'count', missingPolicy: 'never_missing' },
  { name: 'target_bbox_span_mm', unit: 'mm', missingPolicy: 'never_missing' },
  { name: 'target_bbox_area_mm2', unit: 'mm2', missingPolicy: 'never_missing' },
  { name: 'fixed_track_density_per_cm2', unit: 'tracks/cm2', missingPolicy: 'never_missing' },
  { name: 'fixed_via_density_per_cm2', unit: 'vias/cm2', missingPolicy: 'never_missing' },
  { name: 'has_usb_net', unit: 'flag', missingPolicy: 'never_missing' },
  { name: 'has_crystal_net', unit: 'flag', missingPolicy: 'never_missing' },
  { name: 'min_space_mm', unit: 'mm', missingPolicy: 'board_rule_value' },
  { name: 'min_trace_mm', unit: 'mm', missingPolicy: 'board_rule_value' },
  { name: 'board_layers', unit: 'layers', missingPolicy: 'never_missing' },
  { name: 'cand_track_count', unit: 'count', missingPolicy: 'zero_if_empty' },
  { name: 'cand_segment_count', unit: 'count', missingPolicy: 'zero_if_empty' },
  { name: 'cand_total_length_mm', unit: 'mm', missingPolicy: 'zero_if_empty' },
  { name: 'cand_length_over_hpwl', unit: 'ratio', missingPolicy: 'zero_if_empty' },
  { name: 'cand_via_count', unit: 'count', missingPolicy: 'zero_if_empty' },
  { name: 'cand_top_length_ratio', unit: 'ratio', missingPolicy: 'zero_if_empty' },
  { name: 'cand_inner_length_ratio', unit: 'ratio', missingPolicy: 'zero_if_empty' },
  { name: 'cand_min_segment_mm', unit: 'mm', missingPolicy: 'zero_if_empty' },
  { name: 'cand_stub_segment_count', unit: 'count', missingPolicy: 'zero_if_empty' },
  { name: 'cand_right_angle_count', unit: 'count', missingPolicy: 'zero_if_empty' },
  { name: 'cand_acute_angle_count', unit: 'count', missingPolicy: 'zero_if_empty' },
  { name: 'cand_min_foreign_clearance_mm', unit: 'mm', missingPolicy: 'capped_5mm_if_none' },
  { name: 'cand_near_clearance_count', unit: 'count', missingPolicy: 'zero_if_empty' },
  { name: 'cand_nets_with_copper_ratio', unit: 'ratio', missingPolicy: 'zero_if_empty' },
  { name: 'cand_net_length_cv', unit: 'ratio', missingPolicy: 'zero_if_empty' },
  { name: 'cand_pad_endpoint_hit_ratio', unit: 'ratio', missingPolicy: 'zero_if_empty' },
] as const;

export type PreDecisionFeatureName = (typeof PRE_DECISION_FEATURE_SCHEMA)[number]['name'];
export type PreDecisionFeatureMap = Record<PreDecisionFeatureName, number> & {
  /** Pure pre-decision geometric count of vias exceeding 2 per non-power/ground target net. */
  cand_via_overlimit_excess?: number;
  /** Pure pre-decision geometric count of candidate segments crossing foreign 2-pin SMD passives. */
  cand_passive_cross_count?: number;
  /** Pure pre-decision geometric count of candidate diagonal segments > 3.0mm. */
  cand_long_diag_count?: number;
  /** Pure pre-decision geometric differential-pair length mismatch exceeding 1.2mm. */
  cand_diff_pair_skew_excess_mm?: number;
};

export interface HardGateResult {
  passed: boolean;
  untouchedNetsPreserved: boolean;
  outOfBoundsCount: number;
  foreignShortCount: number;
  foreignClearanceViolationCount: number;
  rejectReasons: string[];
}

export interface CandidateRecord {
  runId: string;
  taskId: string;
  boardId: string;
  familyId: string;
  split: DatasetSplit;
  candidateId: string;
  poolGroup: 'policy_bc' | 'policy_a_legacy';
  strategyId: string;
  duplicateOfCandidateId: string | null;
  geometryHash: string;
  seed: number;
  genTimeMs: number;
  status: 'generated' | 'router_error' | 'empty_output';
  errorMessage: string | null;
  hardGate: HardGateResult;
  preDecisionFeatures: PreDecisionFeatureMap;
  geometryDiffSummary: {
    addedTrackCount: number;
    addedViaCount: number;
    totalLengthMm: number;
    netsWithCopper: string[];
  };
  routeDiagnostics?: RouteDiagnostics | null;
}

export interface OutcomeRecord {
  runId: string;
  taskId: string;
  boardId: string;
  familyId: string;
  split: DatasetSplit;
  candidateId: string;
  poolGroup: 'policy_bc' | 'policy_a_legacy';
  strategyId: string;
  verifierVersion: string;
  verificationSource: 'offline_local_audit';
  officialDrcAvailable: false;
  complete: boolean;
  gatePassed: boolean;
  targetOpenConnections: number;
  newForeignOpens: number;
  hardErrorsDelta: number;
  warningsDelta: number;
  infoDelta: number;
  newIssueCodes: string[];
  usbMaxSkewMm: number | null;
  totalLengthMm: number;
  viaCount: number;
  verifyTimeMs: number;
  passed: boolean;
  failureReason: string | null;
  /** Deterministic quality tuple for within-task outcome comparison (lower is better). */
  qualityKey: [number, number, number, number, number, number];
  /** 1-based rank among valid (non-duplicate, policy_bc) candidates in this task; ties share rank. */
  outcomeRank: number | null;
}

const r4 = (v: number) => Number(v.toFixed(4));

function trackLengthMm(t: PcbTrack): number {
  let len = 0;
  for (let i = 1; i < t.points.length; i++) {
    len += Math.hypot(t.points[i].x - t.points[i - 1].x, t.points[i].y - t.points[i - 1].y);
  }
  return len;
}

function segmentsIntersect(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  d: { x: number; y: number }
): boolean {
  const orient = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const onSeg = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
    Math.abs(orient(p, q, r)) < 1e-8 &&
    r.x >= Math.min(p.x, q.x) - 1e-8 &&
    r.x <= Math.max(p.x, q.x) + 1e-8 &&
    r.y >= Math.min(p.y, q.y) - 1e-8 &&
    r.y <= Math.max(p.y, q.y) + 1e-8;
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return (o1 * o2 < 0 && o3 * o4 < 0) || onSeg(a, b, c) || onSeg(a, b, d) || onSeg(c, d, a) || onSeg(c, d, b);
}

function segmentDistance(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  d: { x: number; y: number }
): number {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    distToSegment(a, c, d),
    distToSegment(b, c, d),
    distToSegment(c, a, b),
    distToSegment(d, a, b)
  );
}

function canonicalGeometryHash(tracks: PcbTrack[], vias: PcbVia[]): string {
  const normTracks = tracks
    .map((t) => ({
      n: t.net,
      l: t.layer,
      w: Number(t.widthMm.toFixed(3)),
      p: t.points.map((pt) => [Number(pt.x.toFixed(2)), Number(pt.y.toFixed(2))]),
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const normVias = vias
    .map((v) => ({
      n: v.net,
      x: Number(v.x.toFixed(2)),
      y: Number(v.y.toFixed(2)),
      d: Number(v.drillMm.toFixed(3)),
      o: Number(v.outerMm.toFixed(3)),
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return crypto.createHash('sha256').update(JSON.stringify({ t: normTracks, v: normVias })).digest('hex').slice(0, 20);
}

/**
 * Pure geometry check against fixed copper, board outline, and target-net scope.
 * Never touches `runCoDesignAudit` or full connectivity — usable both as Hard Gate
 * and to compute pure geometric clearance features before full verification.
 */
function inspectCandidateGeometry(
  project: EdaProject,
  targetNetSet: Set<string>,
  fixedTracks: PcbTrack[],
  fixedVias: PcbVia[],
  candTracks: PcbTrack[],
  candVias: PcbVia[],
  task: LocalRoutingTaskRow,
  netRoles?: ReturnType<typeof resolveProjectNetRoles>
): { hardGate: HardGateResult; features: PreDecisionFeatureMap; totalLengthMm: number } {
  const outline =
    project.board.outline && project.board.outline.length >= 3
      ? project.board.outline
      : [
          { x: 0, y: 0 },
          { x: project.board.widthMm, y: 0 },
          { x: project.board.widthMm, y: project.board.heightMm },
          { x: 0, y: project.board.heightMm },
        ];
  const minSpace = Math.max(0.1, project.board.minSpaceMm || 0.1524);

  // 1. Scope check: zero foreign nets mutated
  const foreignMutated =
    candTracks.some((t) => !targetNetSet.has(t.net)) || candVias.some((v) => !targetNetSet.has(v.net));

  // 2. OOB & candidate segment/angle geometry stats (pure pre-decision geometry, zero verifier calls)
  // Exclude legal pad/via fanout lead-ins when counting interior stubs and interior 90° bends
  const leadPadsByNet = new Map<string, Array<{ x: number; y: number }>>();
  for (const fp of project.pcb.footprints) {
    for (const pad of fp.pads) {
      if (!pad.net || !targetNetSet.has(pad.net)) continue;
      const arr = leadPadsByNet.get(pad.net) ?? [];
      arr.push({ x: fp.x + pad.x, y: fp.y + pad.y });
      leadPadsByNet.set(pad.net, arr);
    }
  }
  for (const cp of project.pcb.customPads ?? []) {
    if (!cp.net || !targetNetSet.has(cp.net)) continue;
    const arr = leadPadsByNet.get(cp.net) ?? [];
    arr.push({ x: cp.x, y: cp.y });
    leadPadsByNet.set(cp.net, arr);
  }
  const leadViasByNet = new Map<string, Array<{ x: number; y: number }>>();
  for (const v of [...candVias, ...fixedVias]) {
    if (!v.net || !targetNetSet.has(v.net)) continue;
    const arr = leadViasByNet.get(v.net) ?? [];
    arr.push({ x: v.x, y: v.y });
    leadViasByNet.set(v.net, arr);
  }
  const isLeadPoint = (net: string, pt: { x: number; y: number }): boolean => {
    const lp = leadPadsByNet.get(net);
    if (lp && lp.some((c) => Math.hypot(c.x - pt.x, c.y - pt.y) <= 0.26)) return true;
    const lv = leadViasByNet.get(net);
    if (lv && lv.some((v) => Math.hypot(v.x - pt.x, v.y - pt.y) <= 0.36)) return true;
    return false;
  };
  const joinedOtherTrack = (
    net: string,
    selfTrack: PcbTrack,
    a: { x: number; y: number },
    b: { x: number; y: number }
  ): boolean => {
    for (const o of candTracks) {
      if (o === selfTrack || o.net !== net || o.layer !== selfTrack.layer || o.points.length < 2) continue;
      for (let j = 1; j < o.points.length; j++) {
        if (
          distToSegment(a, o.points[j - 1], o.points[j]) <= 0.06 ||
          distToSegment(b, o.points[j - 1], o.points[j]) <= 0.06
        ) {
          return true;
        }
      }
    }
    return false;
  };

  let outOfBoundsCount = 0;
  let segmentCount = 0;
  let totalLengthMm = 0;
  let topLengthMm = 0;
  let innerLengthMm = 0;
  let minSegMm = Infinity;
  let stubSegmentCount = 0;
  let rightAngleCount = 0;
  let acuteAngleCount = 0;
  let longDiagCount = 0;
  const lenByNet = new Map<string, number>();

  const bboxPad = 2.0;
  const candSegments: Array<{
    net: string;
    layer: string;
    widthMm: number;
    a: { x: number; y: number };
    b: { x: number; y: number };
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }> = [];

  for (const t of candTracks) {
    const tLen = trackLengthMm(t);
    totalLengthMm += tLen;
    if (t.layer === 'TOP') topLengthMm += tLen;
    else if (t.layer !== 'BOTTOM') innerLengthMm += tLen;
    lenByNet.set(t.net, (lenByNet.get(t.net) ?? 0) + tLen);

    for (let i = 0; i < t.points.length; i++) {
      const p = t.points[i];
      if (!isPointInPolygon(p, outline) && !outline.some((o, k) => distToSegment(p, o, outline[(k + 1) % outline.length]) <= 0.1)) {
        outOfBoundsCount++;
      }
      if (i >= 1) {
        const a = t.points[i - 1];
        const b = p;
        const sl = Math.hypot(b.x - a.x, b.y - a.y);
        if (sl > 1e-6) {
          segmentCount++;
          if (sl < minSegMm) minSegMm = sl;
          const roundoff = Number.EPSILON * Math.max(1, Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y)) * 2;
          if (sl + roundoff < 0.5 && !isLeadPoint(t.net, a) && !isLeadPoint(t.net, b) && !joinedOtherTrack(t.net, t, a, b)) {
            stubSegmentCount++;
          }
          if (sl > 3.0 && Math.abs(b.x - a.x) > 0.05 && Math.abs(b.y - a.y) > 0.05) {
            longDiagCount++;
          }
          candSegments.push({
            net: t.net,
            layer: t.layer,
            widthMm: t.widthMm,
            a,
            b,
            minX: Math.min(a.x, b.x) - t.widthMm / 2,
            maxX: Math.max(a.x, b.x) + t.widthMm / 2,
            minY: Math.min(a.y, b.y) - t.widthMm / 2,
            maxY: Math.max(a.y, b.y) + t.widthMm / 2,
          });
        }
      }
      if (i >= 2) {
        const p0 = t.points[i - 2];
        const p1 = t.points[i - 1];
        const p2 = t.points[i];
        const u1x = p1.x - p0.x;
        const u1y = p1.y - p0.y;
        const u2x = p2.x - p1.x;
        const u2y = p2.y - p1.y;
        const n1 = Math.hypot(u1x, u1y);
        const n2 = Math.hypot(u2x, u2y);
        if (n1 > 1e-6 && n2 > 1e-6) {
          const cos = Math.max(-1, Math.min(1, (u1x * u2x + u1y * u2y) / (n1 * n2)));
          // Turning angle: interior 5°..75° (acid-trap acute) <=> -0.9962 < cos < -0.2588; 90° bend <=> |cos| <= 0.175
          if (n1 >= 0.25 && n2 >= 0.25 && cos < -0.2588 && cos > -0.9962) {
            acuteAngleCount++;
          } else if (Math.abs(cos) <= 0.175 && !isLeadPoint(t.net, p0) && !isLeadPoint(t.net, p1) && !isLeadPoint(t.net, p2)) {
            rightAngleCount++;
          }
        }
      }
    }
  }

  for (const v of candVias) {
    if (!isPointInPolygon(v, outline) && !outline.some((o, k) => distToSegment(v, o, outline[(k + 1) % outline.length]) <= 0.1)) {
      outOfBoundsCount++;
    }
  }

  // 3. Spatial filter of fixed obstacles around target bbox for fast exact clearance check
  const bx0 = task.targetBboxMm.minX - bboxPad - 3;
  const bx1 = task.targetBboxMm.maxX + bboxPad + 3;
  const by0 = task.targetBboxMm.minY - bboxPad - 3;
  const by1 = task.targetBboxMm.maxY + bboxPad + 3;

  const nearFixedSegs: Array<{
    net: string;
    layer: string;
    widthMm: number;
    a: { x: number; y: number };
    b: { x: number; y: number };
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }> = [];

  for (const ft of fixedTracks) {
    for (let i = 1; i < ft.points.length; i++) {
      const a = ft.points[i - 1];
      const b = ft.points[i];
      const minX = Math.min(a.x, b.x) - ft.widthMm / 2;
      const maxX = Math.max(a.x, b.x) + ft.widthMm / 2;
      const minY = Math.min(a.y, b.y) - ft.widthMm / 2;
      const maxY = Math.max(a.y, b.y) + ft.widthMm / 2;
      if (maxX < bx0 || minX > bx1 || maxY < by0 || minY > by1) continue;
      nearFixedSegs.push({ net: ft.net, layer: ft.layer, widthMm: ft.widthMm, a, b, minX, maxX, minY, maxY });
    }
  }

  const nearFixedVias = fixedVias.filter((v) => v.x >= bx0 && v.x <= bx1 && v.y >= by0 && v.y <= by1);

  let foreignShortCount = 0;
  let foreignClearanceViolationCount = 0;
  let minForeignClearanceMm = 5.0;
  let nearClearanceCount = 0;
  const nearThreshold = minSpace * 1.5;

  // Check candidate segments vs fixed tracks, vs other candidate nets, and vs fixed vias
  for (let i = 0; i < candSegments.length; i++) {
    const cs = candSegments[i];
    // vs fixed tracks
    for (const fs of nearFixedSegs) {
      if (fs.layer !== cs.layer || fs.net === cs.net) continue;
      if (cs.maxX + minSpace < fs.minX || cs.minX - minSpace > fs.maxX || cs.maxY + minSpace < fs.minY || cs.minY - minSpace > fs.maxY) {
        continue;
      }
      const edgeGap = segmentDistance(cs.a, cs.b, fs.a, fs.b) - (cs.widthMm + fs.widthMm) / 2;
      if (edgeGap < minForeignClearanceMm) minForeignClearanceMm = edgeGap;
      if (edgeGap < -0.01) foreignShortCount++;
      else if (edgeGap < minSpace * 0.85) foreignClearanceViolationCount++;
      if (edgeGap < nearThreshold) nearClearanceCount++;
    }
    // vs other candidate segments of different target nets
    for (let j = i + 1; j < candSegments.length; j++) {
      const os = candSegments[j];
      if (os.layer !== cs.layer || os.net === cs.net) continue;
      if (cs.maxX + minSpace < os.minX || cs.minX - minSpace > os.maxX || cs.maxY + minSpace < os.minY || cs.minY - minSpace > os.maxY) {
        continue;
      }
      const edgeGap = segmentDistance(cs.a, cs.b, os.a, os.b) - (cs.widthMm + os.widthMm) / 2;
      if (edgeGap < minForeignClearanceMm) minForeignClearanceMm = edgeGap;
      if (edgeGap < -0.01) foreignShortCount++;
      else if (edgeGap < minSpace * 0.85) foreignClearanceViolationCount++;
      if (edgeGap < nearThreshold) nearClearanceCount++;
    }
    // vs fixed vias
    for (const fv of nearFixedVias) {
      if (fv.net === cs.net) continue;
      if (fv.x + fv.outerMm / 2 + minSpace < cs.minX || fv.x - fv.outerMm / 2 - minSpace > cs.maxX) continue;
      if (fv.y + fv.outerMm / 2 + minSpace < cs.minY || fv.y - fv.outerMm / 2 - minSpace > cs.maxY) continue;
      const edgeGap = distToSegment(fv, cs.a, cs.b) - (cs.widthMm + fv.outerMm) / 2;
      if (edgeGap < minForeignClearanceMm) minForeignClearanceMm = edgeGap;
      if (edgeGap < -0.01) foreignShortCount++;
      else if (edgeGap < minSpace * 0.85) foreignClearanceViolationCount++;
      if (edgeGap < nearThreshold) nearClearanceCount++;
    }
  }

  // Check candidate vias vs fixed vias & fixed tracks
  for (const cv of candVias) {
    for (const fv of nearFixedVias) {
      if (fv.net === cv.net) continue;
      const edgeGap = Math.hypot(cv.x - fv.x, cv.y - fv.y) - (cv.outerMm + fv.outerMm) / 2;
      if (edgeGap < minForeignClearanceMm) minForeignClearanceMm = edgeGap;
      if (edgeGap < -0.01) foreignShortCount++;
      else if (edgeGap < minSpace * 0.85) foreignClearanceViolationCount++;
      if (edgeGap < nearThreshold) nearClearanceCount++;
    }
    for (const fs of nearFixedSegs) {
      if (fs.net === cv.net) continue;
      const edgeGap = distToSegment(cv, fs.a, fs.b) - (cv.outerMm + fs.widthMm) / 2;
      if (edgeGap < minForeignClearanceMm) minForeignClearanceMm = edgeGap;
      if (edgeGap < -0.01) foreignShortCount++;
      else if (edgeGap < minSpace * 0.85) foreignClearanceViolationCount++;
      if (edgeGap < nearThreshold) nearClearanceCount++;
    }
  }

  // 4. Pure geometric HPWL & pad-endpoint proximity (NOT full connectivity graph!)
  let totalHpwl = 0;
  let targetPadsTotal = 0;
  let targetPadsTouched = 0;
  const candEndPointsByNet = new Map<string, Array<{ x: number; y: number }>>();
  for (const t of candTracks) {
    if (!t.points.length) continue;
    const arr = candEndPointsByNet.get(t.net) ?? [];
    arr.push(t.points[0], t.points[t.points.length - 1]);
    candEndPointsByNet.set(t.net, arr);
  }
  const padsByTargetNet = new Map<string, Array<{ x: number; y: number; r: number }>>();
  for (const fp of project.pcb.footprints) {
    for (const pad of fp.pads) {
      if (!pad.net || !targetNetSet.has(pad.net)) continue;
      const arr = padsByTargetNet.get(pad.net) ?? [];
      arr.push({ x: fp.x + pad.x, y: fp.y + pad.y, r: Math.max(pad.width, pad.height) / 2 + 0.15 });
      padsByTargetNet.set(pad.net, arr);
    }
  }
  for (const [net, pts] of padsByTargetNet) {
    if (pts.length >= 2) {
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      totalHpwl += (Math.max(...xs) - Math.min(...xs)) + (Math.max(...ys) - Math.min(...ys));
    }
    const ends = candEndPointsByNet.get(net) ?? [];
    for (const p of pts) {
      targetPadsTotal++;
      if (ends.some((e) => Math.hypot(e.x - p.x, e.y - p.y) <= p.r)) targetPadsTouched++;
    }
  }

  const netLens = task.targetNets.map((n) => lenByNet.get(n) ?? 0);
  const meanNetLen = netLens.length ? netLens.reduce((s, x) => s + x, 0) / netLens.length : 0;
  const stdNetLen =
    netLens.length && meanNetLen > 0
      ? Math.sqrt(netLens.reduce((s, x) => s + (x - meanNetLen) ** 2, 0) / netLens.length)
      : 0;

  const bboxW = Math.max(1, task.targetBboxMm.maxX - task.targetBboxMm.minX);
  const bboxH = Math.max(1, task.targetBboxMm.maxY - task.targetBboxMm.minY);
  const localAreaCm2 = Math.max(0.1, ((bboxW + 4) * (bboxH + 4)) / 100);
  const roles = Object.values(task.targetRoleSummary);

  const rejectReasons: string[] = [];
  if (foreignMutated) rejectReasons.push('越权修改非目标网络');
  if (outOfBoundsCount > 0) rejectReasons.push(`越出板框(${outOfBoundsCount})`);
  if (foreignShortCount > 0) rejectReasons.push(`疑似异网短路(${foreignShortCount})`);
  if (candTracks.length === 0) rejectReasons.push('未生成任何目标铜线');

  // Pure pre-decision geometric indicators (zero verifier calls, zero label leakage)
  const isPwrOrGndNet = (net: string) =>
    /^(GND|AGND|DGND|PGND|VSS|0V|VCC|VDD|VBUS|VIN|VBAT|3V3|5V|1V8|12V|\+\d)/i.test(net.trim()) ||
    /GND|VCC|VDD|PWR/i.test(net.trim());
  const viasByTargetNet = new Map<string, number>();
  for (const v of candVias) {
    if (!v.net || isPwrOrGndNet(v.net)) continue;
    viasByTargetNet.set(v.net, (viasByTargetNet.get(v.net) ?? 0) + 1);
  }
  let viaOverlimitExcess = 0;
  for (const [netName, cnt] of viasByTargetNet.entries()) {
    if (cnt > 2) {
      const padCnt = padsByTargetNet.get(netName)?.length ?? 2;
      viaOverlimitExcess += cnt - 2 + (cnt > padCnt ? 0.5 : 0);
    }
  }

  const twoPinZones: Array<{
    layer: 'TOP' | 'BOTTOM';
    a: { x: number; y: number };
    b: { x: number; y: number };
    midX: number;
    midY: number;
    halfSpan: number;
    ownNets: Set<string>;
  }> = [];
  for (const fp of project.pcb.footprints) {
    if (fp.pads.length !== 2) continue;
    if (fp.pads.some((p) => p.throughHole)) continue;
    const pa = { x: fp.x + fp.pads[0].x, y: fp.y + fp.pads[0].y };
    const pb = { x: fp.x + fp.pads[1].x, y: fp.y + fp.pads[1].y };
    const span = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    if (span < 0.4 || span > 4.5) continue;
    const ownNets = new Set(fp.pads.map((p) => p.net).filter((n): n is string => Boolean(n)));
    twoPinZones.push({ layer: fp.layer, a: pa, b: pb, midX: (pa.x + pb.x) / 2, midY: (pa.y + pb.y) / 2, halfSpan: span / 2 + 0.15, ownNets });
  }
  let passiveCrossCount = 0;
  for (const cs of candSegments) {
    for (const z of twoPinZones) {
      if (z.layer !== cs.layer || z.ownNets.has(cs.net)) continue;
      if (distToSegment(cs.a, z.a, z.b) <= 0.35 && distToSegment(cs.b, z.a, z.b) <= 0.35) {
        const mx = (cs.a.x + cs.b.x) / 2;
        const my = (cs.a.y + cs.b.y) / 2;
        if (Math.hypot(mx - z.midX, my - z.midY) <= z.halfSpan) {
          passiveCrossCount++;
          break;
        }
      }
    }
  }

  let diffPairSkewExcessMm = 0;
  const seenDiffKey = new Set<string>();
  const checkDiffPair = (np: string, nn: string) => {
    if (!targetNetSet.has(np) || !targetNetSet.has(nn) || np === nn) return;
    const pk = [np, nn].sort().join('::');
    if (seenDiffKey.has(pk)) return;
    seenDiffKey.add(pk);
    const lp = lenByNet.get(np) ?? 0;
    const ln = lenByNet.get(nn) ?? 0;
    if (lp > 0 && ln > 0) {
      const skew = Math.abs(lp - ln);
      if (skew > 1.2) diffPairSkewExcessMm += skew - 1.2;
    }
  };
  for (const up of netRoles?.usbPairs ?? []) checkDiffPair(up.netP, up.netN);
  const targetByUpper = new Map(task.targetNets.map((n) => [n.toUpperCase(), n]));
  for (const n of task.targetNets) {
    const u = n.toUpperCase();
    if (u.endsWith('_DP')) {
      const m = targetByUpper.get(u.slice(0, -3) + '_DM');
      if (m) checkDiffPair(n, m);
    } else if (u.endsWith('_D+')) {
      const m = targetByUpper.get(u.slice(0, -3) + '_D-');
      if (m) checkDiffPair(n, m);
    } else if (u.endsWith('_P')) {
      const m = targetByUpper.get(u.slice(0, -2) + '_N');
      if (m) checkDiffPair(n, m);
    }
  }

  const hardGate: HardGateResult = {
    passed: rejectReasons.length === 0,
    untouchedNetsPreserved: !foreignMutated,
    outOfBoundsCount,
    foreignShortCount,
    foreignClearanceViolationCount,
    rejectReasons,
  };

  const features: PreDecisionFeatureMap = {
    target_net_count: task.targetNets.length,
    target_pad_count: task.targetPadCount,
    target_bbox_span_mm: r4(task.targetBboxMm.spanMm),
    target_bbox_area_mm2: r4(bboxW * bboxH),
    fixed_track_density_per_cm2: r4(nearFixedSegs.length / localAreaCm2),
    fixed_via_density_per_cm2: r4(nearFixedVias.length / localAreaCm2),
    has_usb_net: roles.some((r) => r === 'USB_DP' || r === 'USB_DM') ? 1 : 0,
    has_crystal_net: roles.some((r) => r === 'CRYSTAL') ? 1 : 0,
    min_space_mm: r4(project.board.minSpaceMm || 0.1524),
    min_trace_mm: r4(project.board.minTraceMm || 0.127),
    board_layers: project.board.layers || 2,
    cand_track_count: candTracks.length,
    cand_segment_count: segmentCount,
    cand_total_length_mm: r4(totalLengthMm),
    cand_length_over_hpwl: totalHpwl > 0.05 ? r4(totalLengthMm / totalHpwl) : 0,
    cand_via_count: candVias.length,
    cand_top_length_ratio: totalLengthMm > 1e-4 ? r4(topLengthMm / totalLengthMm) : 0,
    cand_inner_length_ratio: totalLengthMm > 1e-4 ? r4(innerLengthMm / totalLengthMm) : 0,
    cand_min_segment_mm: Number.isFinite(minSegMm) ? r4(minSegMm) : 0,
    cand_stub_segment_count: stubSegmentCount,
    cand_right_angle_count: rightAngleCount,
    cand_acute_angle_count: acuteAngleCount,
    cand_min_foreign_clearance_mm: r4(Math.max(-1, Math.min(5, minForeignClearanceMm))),
    cand_near_clearance_count: nearClearanceCount,
    cand_nets_with_copper_ratio: task.targetNets.length ? r4(lenByNet.size / task.targetNets.length) : 0,
    cand_net_length_cv: meanNetLen > 1e-4 ? r4(stdNetLen / meanNetLen) : 0,
    cand_pad_endpoint_hit_ratio: targetPadsTotal ? r4(targetPadsTouched / targetPadsTotal) : 0,
    cand_via_overlimit_excess: viaOverlimitExcess,
    cand_passive_cross_count: passiveCrossCount,
    cand_long_diag_count: longDiagCount,
    cand_diff_pair_skew_excess_mm: r4(diffPairSkewExcessMm),
  };

  return { hardGate, features, totalLengthMm: r4(totalLengthMm) };
}

function compareQualityKey(a: OutcomeRecord['qualityKey'], b: OutcomeRecord['qualityKey']): number {
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > 1e-6) return a[i] - b[i];
  }
  return 0;
}

export interface BoardEvalContext {
  geometry: ExportedBoardGeometry;
  netRoles: ReturnType<typeof resolveProjectNetRoles>;
  useLocalAuditWindow: boolean;
  originalFindings: ReturnType<typeof runCoDesignAudit>;
  originalForeignOpenByNet: Map<string, number>;
}

/**
 * Extracts an exact spatial neighborhood around a local routing task for fast O(local) DRC/DFM diffing
 * on very large multilayer boards (>2500 tracks), while connectivity ALWAYS runs on the full board.
 */
function buildLocalAuditSlice(
  project: EdaProject,
  targetNetSet: Set<string>,
  bbox: LocalRoutingTaskRow['targetBboxMm'],
  padMm = 8.0
): EdaProject {
  const x0 = bbox.minX - padMm;
  const x1 = bbox.maxX + padMm;
  const y0 = bbox.minY - padMm;
  const y1 = bbox.maxY + padMm;
  const inBox = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  return {
    ...project,
    pcb: {
      ...project.pcb,
      footprints: project.pcb.footprints.filter(
        (fp) => inBox(fp.x, fp.y) || fp.pads.some((p) => Boolean(p.net && targetNetSet.has(p.net)) || inBox(fp.x + p.x, fp.y + p.y))
      ),
      tracks: project.pcb.tracks.filter(
        (t) => targetNetSet.has(t.net) || t.points.some((p) => inBox(p.x, p.y))
      ),
      vias: project.pcb.vias.filter((v) => targetNetSet.has(v.net) || inBox(v.x, v.y)),
    },
  };
}

export function prepareBoardEvalContext(geometry: ExportedBoardGeometry): BoardEvalContext {
  if (isExcludedPcbSource(geometry)) throw Error('已排除的工程不可用于布线评测');
  const netRoles = resolveProjectNetRoles(geometry.project);
  const useLocalAuditWindow = geometry.project.pcb.tracks.length > 2500;
  const originalFindings = useLocalAuditWindow ? [] : runCoDesignAudit(geometry.project, null);
  const origConn = checkPcbConnectivity(geometry.project.pcb);
  const originalForeignOpenByNet = new Map<string, number>();
  for (const g of origConn.gaps) {
    originalForeignOpenByNet.set(g.net, Math.max(0, g.islands.length - 1));
  }
  return { geometry, netRoles, useLocalAuditWindow, originalFindings, originalForeignOpenByNet };
}

type AuditFindingItem = ReturnType<typeof runCoDesignAudit>[number];

function findingBaseKey(f: AuditFindingItem): string {
  return `${f.code}::${(f.affectedNets ?? []).slice().sort().join(',')}`;
}

function findingLocatedKey(f: AuditFindingItem): string {
  const base = findingBaseKey(f);
  if (f.location && typeof f.location.x === 'number' && typeof f.location.y === 'number') {
    const rx = Math.round(f.location.x * 2) / 2;
    const ry = Math.round(f.location.y * 2) / 2;
    return `${base}@${rx},${ry}`;
  }
  const des = (f.affectedDesignators ?? []).slice().sort().join(',');
  return `${base}#${des}`;
}

/**
 * Location- and count-aware incremental finding diff:
 * Matches unchanged baseline findings by exact `(code, nets, 0.5mm-location)` first, then by `(code, nets)` count
 * so adding new findings of the same code on the same net at new positions is NEVER masked.
 */
function diffNewFindings(
  baseline: AuditFindingItem[],
  current: AuditFindingItem[],
  severity: 'error' | 'warning'
): AuditFindingItem[] {
  const baseLocCounts = new Map<string, number>();
  const baseNetCounts = new Map<string, number>();
  for (const f of baseline) {
    if (f.severity !== severity) continue;
    const lk = findingLocatedKey(f);
    const bk = findingBaseKey(f);
    baseLocCounts.set(lk, (baseLocCounts.get(lk) ?? 0) + 1);
    baseNetCounts.set(bk, (baseNetCounts.get(bk) ?? 0) + 1);
  }
  const remLoc = new Map(baseLocCounts);
  const remNet = new Map(baseNetCounts);
  const unmatched: AuditFindingItem[] = [];
  for (const f of current) {
    if (f.severity !== severity) continue;
    const lk = findingLocatedKey(f);
    const bk = findingBaseKey(f);
    const lc = remLoc.get(lk) ?? 0;
    if (lc > 0) {
      remLoc.set(lk, lc - 1);
      remNet.set(bk, Math.max(0, (remNet.get(bk) ?? 0) - 1));
    } else {
      unmatched.push(f);
    }
  }
  const added: AuditFindingItem[] = [];
  for (const f of unmatched) {
    const bk = findingBaseKey(f);
    const nc = remNet.get(bk) ?? 0;
    // Only allow fallback match for findings without spatial location; located findings at new coords are genuinely new
    const hasCoords = Boolean(f.location && typeof f.location.x === 'number' && typeof f.location.y === 'number');
    if (!hasCoords && nc > 0) {
      remNet.set(bk, nc - 1);
    } else {
      added.push(f);
    }
  }
  return added;
}

export interface CandidateVerifiedObservation {
  task: LocalRoutingTaskRow;
  candidateId: string;
  strategyId: string;
  poolGroup: 'policy_bc' | 'policy_a_legacy';
  status: CandidateRecord['status'];
  hardGatePassed: boolean;
  targetOpenConnections: number;
  newForeignOpens: number;
  baselineSlice: EdaProject;
  baselineFindings: AuditFindingItem[];
  candidateSlice: EdaProject;
  refinement?: { mode:string; tracks:PcbTrack[]; vias:PcbVia[] };
  candidateFindings: AuditFindingItem[];
  frozenNewErrors: AuditFindingItem[];
  frozenNewWarnings: AuditFindingItem[];
  frozenPassed: boolean;
}

/**
 * Generates deduplicated Policy-B/C candidates + Policy-A legacy ablation candidate for one real task,
 * then runs the full local verifier on every generated candidate.
 */
export interface CandidatePoolOptions {
  /** When false, slot 4/5 keep their base strategies instead of fine-grid lattices. Default true (R17 behavior). */
  enableFineGrid?: boolean
  /** When false, slot 6 keeps S6_high_fanout_balanced instead of localGridPhase shift. Default true (R17 behavior). */
  enableShift?: boolean
}

export function runTaskCandidateExperiment(
  runId: string,
  task: LocalRoutingTaskRow,
  ctx: BoardEvalContext,
  seed = 42,
  onCandidateVerified?: (obs: CandidateVerifiedObservation) => void,
  options: CandidatePoolOptions = {}
): { candidates: CandidateRecord[]; outcomes: OutcomeRecord[] } {
  const enableFineGrid = options.enableFineGrid ?? true
  const enableShift = options.enableShift ?? true
  const project = ctx.geometry.project;
  const targetNetSet = new Set(task.targetNets);

  // Strip ONLY target nets' tracks and vias on an isolated copy (fixed copper untouched).
  const fixedTracks = project.pcb.tracks.filter((t) => !targetNetSet.has(t.net));
  const fixedVias = project.pcb.vias.filter((v) => !targetNetSet.has(v.net));

  // Precompute baseline findings on the original board (or local spatial slice for >2500-track ML boards)
  const baselineSlice = ctx.useLocalAuditWindow
    ? buildLocalAuditSlice(project, targetNetSet, task.targetBboxMm)
    : project;
  const baselineFindings = ctx.useLocalAuditWindow
    ? runCoDesignAudit(baselineSlice, null)
    : ctx.originalFindings;

  const candidates: CandidateRecord[] = [];
  const outcomes: OutcomeRecord[] = [];
  const seenHashesBC = new Map<string, string>(); // geomHash -> first candidateId

  const generated: ReturnType<typeof routePcb>[] = [];
  const runSpec = (spec: StrategySpec, poolGroup: 'policy_bc' | 'policy_a_legacy') => {
    const candidateId = `${task.taskId}__${spec.id}`;
    const t0 = performance.now();
    let candTracks: PcbTrack[] = [];
    let candVias: PcbVia[] = [];
    let routeDiagnostics: RouteDiagnostics | null = null;
    let refinement: CandidateVerifiedObservation['refinement'];
    let status: CandidateRecord['status'] = 'generated';
    let errorMessage: string | null = null;

    try {
      const input = {
        board: project.board,
        footprints: project.pcb.footprints,
        customPads: project.pcb.customPads,
        obstacles: { tracks: fixedTracks, vias: fixedVias },
        onlyNets: task.targetNets,
        netRoles: spec.strategy.legacyPreM1Roles ? undefined : ctx.netRoles,
        strategy: spec.strategy,
      };
      const raw = routePcb(input);
      const refined = poolGroup === 'policy_bc' && candidates.length === 5 && task.taskKind === 'local_signal_cluster'
        ? refineLocalCopper(input, raw, CANDIDATE_STRATEGIES[3].strategy,
            generated)
        : undefined;
      generated.push(raw);
      if (refined) refinement = {mode:refined.mode,tracks:refined.tracks,vias:refined.vias};
      const routed = refined ?? raw;
      candTracks = routed.tracks.map((t, idx) => ({ ...t, id: `cand-${spec.id}-t-${idx}` }));
      candVias = routed.vias.map((v, idx) => ({ ...v, id: `cand-${spec.id}-v-${idx}` }));
      routeDiagnostics = routed.diagnostics ?? null;
      if (candTracks.length === 0) status = 'empty_output';
    } catch (err) {
      status = 'router_error';
      errorMessage = err instanceof Error ? err.message : String(err);
    }
    const genTimeMs = r4(performance.now() - t0);

    const geometryHash = canonicalGeometryHash(candTracks, candVias);
    let duplicateOfCandidateId: string | null = null;
    if (poolGroup === 'policy_bc') {
      const prev = seenHashesBC.get(geometryHash);
      if (prev) duplicateOfCandidateId = prev;
      else seenHashesBC.set(geometryHash, candidateId);
    }

    const { hardGate, features, totalLengthMm } = inspectCandidateGeometry(
      project,
      targetNetSet,
      fixedTracks,
      fixedVias,
      candTracks,
      candVias,
      task,
      ctx.netRoles
    );

    const candRec: CandidateRecord = {
      runId,
      taskId: task.taskId,
      boardId: task.boardId,
      familyId: task.familyId,
      split: task.split,
      candidateId,
      poolGroup,
      strategyId: spec.id,
      duplicateOfCandidateId,
      geometryHash,
      seed,
      genTimeMs,
      status,
      errorMessage,
      hardGate,
      preDecisionFeatures: features,
      geometryDiffSummary: {
        addedTrackCount: candTracks.length,
        addedViaCount: candVias.length,
        totalLengthMm,
        netsWithCopper: [...new Set(candTracks.map((t) => t.net))].sort(),
      },
      routeDiagnostics,
    };
    candidates.push(candRec);

    // If identical geometry was already verified in this task, reuse its exact outcome deterministically
    if (duplicateOfCandidateId) {
      const prevOut = outcomes.find((o) => o.candidateId === duplicateOfCandidateId);
      if (prevOut) {
        outcomes.push({
          ...prevOut,
          candidateId,
          poolGroup,
          strategyId: spec.id,
          verifyTimeMs: 0,
          outcomeRank: null,
        });
        return;
      }
    }

    // Run full local verifier (always verified cleanly on the merged board copy)
    const vt0 = performance.now();
    const mergedProject: EdaProject = {
      ...project,
      pcb: {
        ...project.pcb,
        tracks: [...fixedTracks, ...candTracks],
        vias: [...fixedVias, ...candVias],
      },
    };
    const conn = checkPcbConnectivity(mergedProject.pcb);
    let targetOpenConnections = 0;
    let newForeignOpens = 0;
    for (const g of conn.gaps) {
      const opens = Math.max(0, g.islands.length - 1);
      if (targetNetSet.has(g.net)) {
        targetOpenConnections += opens;
      } else {
        const origOpens = ctx.originalForeignOpenByNet.get(g.net) ?? 0;
        if (opens > origOpens) newForeignOpens += opens - origOpens;
      }
    }

    const auditTarget = ctx.useLocalAuditWindow
      ? buildLocalAuditSlice(mergedProject, targetNetSet, task.targetBboxMm)
      : mergedProject;
    const findings = runCoDesignAudit(auditTarget, null);
    const newErrors = diffNewFindings(baselineFindings, findings, 'error');
    const newWarns = diffNewFindings(baselineFindings, findings, 'warning');
    const newInfoDelta =
      findings.filter((f) => f.severity === 'info').length -
      baselineFindings.filter((f) => f.severity === 'info').length;

    let usbMaxSkewMm: number | null = null;
    if (task.taskKind === 'usb_diff_group' && task.targetNets.length === 2) {
      const [nA, nB] = task.targetNets;
      const roleA = ctx.netRoles.rolesByNet.get(nA)?.role;
      const netP = roleA === 'USB_DP' ? nA : nB;
      const netN = netP === nA ? nB : nA;
      const pTracks = mergedProject.pcb.tracks.filter((t) => t.net === netP);
      const nTracks = mergedProject.pcb.tracks.filter((t) => t.net === netN);
      const usbRev = usbPathAnalysis(mergedProject, pTracks, nTracks);
      if (usbRev.status === 'resolved' && usbRev.paths?.length) {
        usbMaxSkewMm = r4(Math.max(...usbRev.paths.map((p) => p.skew)));
      }
    }
    const verifyTimeMs = r4(performance.now() - vt0);

    const passed =
      status === 'generated' &&
      hardGate.passed &&
      targetOpenConnections === 0 &&
      newForeignOpens === 0 &&
      newErrors.length === 0 &&
      newWarns.length === 0;

    if (onCandidateVerified && poolGroup === 'policy_bc') {
      onCandidateVerified({
        task,
        candidateId,
        strategyId: spec.id,
        poolGroup,
        status,
        hardGatePassed: hardGate.passed,
        targetOpenConnections,
        newForeignOpens,
        baselineSlice,
        baselineFindings,
        candidateSlice: auditTarget,
        refinement,
        candidateFindings: findings,
        frozenNewErrors: newErrors,
        frozenNewWarnings: newWarns,
        frozenPassed: passed,
      });
    }

    const failParts: string[] = [];
    if (status !== 'generated') failParts.push(errorMessage || status);
    if (!hardGate.passed) failParts.push(...hardGate.rejectReasons);
    if (targetOpenConnections > 0) failParts.push(`目标未连通(${targetOpenConnections})`);
    if (newForeignOpens > 0) failParts.push(`新增异网断网(${newForeignOpens})`);
    if (newErrors.length > 0) failParts.push(`新增硬错误(${newErrors.map((e) => e.code).join(',')})`);
    if (newWarns.length > 0) failParts.push(`新增警告(${newWarns.map((w) => w.code).join(',')})`);

    const qualityKey: OutcomeRecord['qualityKey'] = [
      passed ? 0 : 1,
      hardGate.passed ? 0 : 1,
      targetOpenConnections + newForeignOpens * 10,
      newErrors.length * 10 + newWarns.length,
      candVias.length,
      r4(totalLengthMm),
    ];

    outcomes.push({
      runId,
      taskId: task.taskId,
      boardId: task.boardId,
      familyId: task.familyId,
      split: task.split,
      candidateId,
      poolGroup,
      strategyId: spec.id,
      verifierVersion: VERIFIER_VERSION,
      verificationSource: 'offline_local_audit',
      officialDrcAvailable: false,
      complete: status === 'generated',
      gatePassed: hardGate.passed,
      targetOpenConnections,
      newForeignOpens,
      hardErrorsDelta: newErrors.length,
      warningsDelta: newWarns.length,
      infoDelta: newInfoDelta,
      newIssueCodes: [...new Set([...newErrors, ...newWarns].map((f) => f.code))].sort(),
      usbMaxSkewMm,
      totalLengthMm,
      viaCount: candVias.length,
      verifyTimeMs,
      passed,
      failureReason: failParts.length ? failParts.join('；') : null,
      qualityKey,
      outcomeRank: null,
    });
  };

  for (const spec of CANDIDATE_STRATEGIES) {
    // Reserve the last slot for grid diversity when independent orderings
    // share one geometric defect. No verifier outcomes enter this decision.
    let chosen = spec;
    // If three different orderings all miss pads, spend slots four
    // and five on different lattices. Keep the six-slot budget, the
    // board's trace width and the physical clearance rule unchanged.
    if (enableFineGrid && (candidates.length === 3 || candidates.length === 4) &&
        candidates.slice(0, 3).every(c => c.status === 'generated' &&
          c.preDecisionFeatures.cand_pad_endpoint_hit_ratio < 1)) {
      const reverse = candidates.length === 3;
      const base = CANDIDATE_STRATEGIES[reverse ? 3 : 1];
      chosen = {
        ...spec, id: reverse ? 'S4_fine_reverse_quarter' : 'S5_fine_short_xy',
        strategy: { ...base.strategy, gridStepMm: reverse ? 0.065 : 0.07, localGridPhase: reverse ? 'quarter' : 'xy' },
      };
    }
    if (enableShift && candidates.length === 5 && task.taskKind === 'local_signal_cluster' &&
        candidates.every(c => c.status === 'generated')) {
      const f = candidates.map(c => c.preDecisionFeatures);
      const missed = f.every(x => x.cand_pad_endpoint_hit_ratio < 1);
      const acute = f.slice(0, 4).every(x => x.cand_acute_angle_count > 0);
      const excess = f.some(x => x.cand_pad_endpoint_hit_ratio < 1) && f.slice(0, 4).every(x => (x.cand_via_overlimit_excess ?? 0) > 0);
      // Prefer a low-via long-first path on two layers. On multilayer
      // layouts preserve one axis of existing escape channels.
      const covered = f.every(x => x.cand_pad_endpoint_hit_ratio === 1);
      const viaPressure = covered && f.every(x => (x.cand_via_overlimit_excess ?? 0) > 0);
      const duplicateDetour = covered && candidates.some(c => c.duplicateOfCandidateId) &&
        f.every(x => x.cand_length_over_hpwl > 1.1) && f.some(x => (x.cand_via_overlimit_excess ?? 0) > 0);
      const phase = acute || viaPressure ? 'quarter' : missed && (candidates[0].routeDiagnostics?.activeLayers.length ?? 0) > 2 ? 'x' :
        missed || excess || duplicateDetour ? 'xy' : null;
      // If short-first reaches the most pads but still misses some, sample
      // another lattice for that ordering within the same six-slot budget.
      const shortCoverage = f[1].cand_pad_endpoint_hit_ratio;
      if (missed && !acute && shortCoverage > f[0].cand_pad_endpoint_hit_ratio &&
          f.every(x => x.cand_pad_endpoint_hit_ratio <= shortCoverage)) {
        chosen = { ...spec, id: 'S6_short_quarter_090',
          strategy: { ...CANDIDATE_STRATEGIES[1].strategy, gridStepMm: 0.09, localGridPhase: 'quarter' } };
      } else if (phase) {
        const base = CANDIDATE_STRATEGIES[acute ? 3 : phase === 'x' ? 0 : duplicateDetour && !viaPressure ? 1 : 2];
        chosen = { ...spec, id: 'S6_shift_' + phase + '_' + base.id,
          strategy: { ...base.strategy, localGridPhase: phase } };
      }
    }
    runSpec(chosen, 'policy_bc');
  }
  runSpec(POLICY_A_LEGACY_STRATEGY, 'policy_a_legacy');

  // Assign deterministic 1-based outcomeRank across unique policy_bc candidates (ties share rank)
  const uniqueBcOutcomes = outcomes
    .filter((o) => {
      if (o.poolGroup !== 'policy_bc') return false;
      const c = candidates.find((x) => x.candidateId === o.candidateId);
      return Boolean(c && !c.duplicateOfCandidateId);
    })
    .sort((a, b) => compareQualityKey(a.qualityKey, b.qualityKey));

  let curRank = 0;
  for (let i = 0; i < uniqueBcOutcomes.length; i++) {
    if (i === 0 || compareQualityKey(uniqueBcOutcomes[i - 1].qualityKey, uniqueBcOutcomes[i].qualityKey) !== 0) {
      curRank = i + 1;
    }
    uniqueBcOutcomes[i].outcomeRank = curRank;
  }

  return { candidates, outcomes };
}

/** Deterministic pre-decision heuristic score for Policy B_geom (strictly zero label leakage). */
export function scoreCandidateByDeterministicRules(f: PreDecisionFeatureMap): number {
  // Avoid long parallel detours. Above 115% of the half-perimeter
  // budget, charge one stub per extra 5%, at most three stubs. A
  // missing pad must not earn a discount for the missing wire.
  const detour = f.cand_pad_endpoint_hit_ratio < 1 ? 90 :
    Math.min(90, Math.max(0, f.cand_length_over_hpwl - 1.15) * 600);
  const diffSkewExcess = f.cand_diff_pair_skew_excess_mm ?? 0;
  const diffSkewPenalty = diffSkewExcess > 0 ? 25 + diffSkewExcess * 10 : 0;
  return (
    f.cand_pad_endpoint_hit_ratio * 400 +
    f.cand_nets_with_copper_ratio * 120 -
    (f.cand_via_overlimit_excess ?? 0) * 40 -
    (f.cand_passive_cross_count ?? 0) * 40 -
    (f.cand_long_diag_count ?? 0) * 35 -
    diffSkewPenalty - detour -
    f.cand_stub_segment_count * 30 -
    f.cand_acute_angle_count * 30 -
    f.cand_right_angle_count * 30 -
    Math.min(20, f.cand_near_clearance_count) * 0.8 -
    f.cand_via_count * 1.5 -
    Math.min(10, f.cand_length_over_hpwl) * 3 +
    Math.min(1.0, Math.max(-0.5, f.cand_min_foreign_clearance_mm)) * 10
  );
}

export interface PolicyEvaluationSummary {
  policyName: string;
  splitScope: string;
  totalTasks: number;
  singleCandidateTasks: number;
  singleCandidateRatio: number;
  effectiveRankingTasks: number;
  effectivePassDiffTasks: number;
  /** Primary metric: family-equal-weight macro average of board-mean Top-1 pass rate. */
  familyMacroTop1PassRate: number;
  /** Unweighted micro Top-1 pass rate across all tasks. */
  microTop1PassRate: number;
  /** Family-equal-weight macro average of Top-1 best-rank hit rate (picking an outcomeRank===1 candidate). */
  familyMacroBestRankHitRate: number;
  microBestRankHitRate: number;
  meanTop1OpenConnections: number;
  meanTop1Vias: number;
  meanTop1LengthMm: number;
  hardGateRejectRate: number;
  verifyMedianMs: number;
  verifyP95Ms: number;
  perBoard: Array<{
    boardId: string;
    familyId: string;
    split: DatasetSplit;
    tasks: number;
    effectiveRankingTasks: number;
    effectivePassDiffTasks: number;
    top1PassRate: number;
    bestRankHitRate: number;
    meanOpenConnections: number;
    meanVias: number;
    meanLengthMm: number;
  }>;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return r4(sorted[idx]);
}

/**
 * Evaluates a candidate-ranking policy strictly following M4 §7:
 * - Denominator = all locked tasks in scope (including no-solution/gate-rejected tasks).
 * - Aggregates per-board mean first, then equal-weight macro mean across design families.
 */
export function evaluatePolicyOnOutcomes(
  policyName: string,
  splitScope: string,
  tasks: LocalRoutingTaskRow[],
  candidates: CandidateRecord[],
  outcomes: OutcomeRecord[],
  selector: (task: LocalRoutingTaskRow, pool: Array<{ cand: CandidateRecord; out: OutcomeRecord }>) => CandidateRecord | null
): PolicyEvaluationSummary {
  tasks = tasks.filter(t => !isExcludedPcbSource(t));
  const candByTask = new Map<string, CandidateRecord[]>();
  for (const c of candidates) {
    const arr = candByTask.get(c.taskId) ?? [];
    arr.push(c);
    candByTask.set(c.taskId, arr);
  }
  const outByCand = new Map<string, OutcomeRecord>();
  for (const o of outcomes) outByCand.set(o.candidateId, o);

  let singleCand = 0;
  let effectiveRankingTasks = 0;
  let effectivePassDiffTasks = 0;
  let totalTop1Passed = 0;
  let totalBestHit = 0;
  let totalOpens = 0;
  let totalVias = 0;
  let totalLen = 0;
  let totalBcCands = 0;
  let totalBcGateRejected = 0;
  const verifyTimes: number[] = [];

  type BoardAcc = {
    boardId: string;
    familyId: string;
    split: DatasetSplit;
    tasks: number;
    effRank: number;
    effPassDiff: number;
    passed: number;
    bestHit: number;
    opens: number;
    vias: number;
    len: number;
  };
  const boardAccs = new Map<string, BoardAcc>();

  for (const task of tasks) {
    const allCands = candByTask.get(task.taskId) ?? [];
    const uniqueBc = allCands.filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId);
    totalBcCands += uniqueBc.length;
    totalBcGateRejected += uniqueBc.filter((c) => !c.hardGate.passed).length;

    const gateValidPool = uniqueBc
      .filter((c) => c.hardGate.passed)
      .map((cand) => ({ cand, out: outByCand.get(cand.candidateId)! }))
      .filter((x) => Boolean(x.out));

    if (gateValidPool.length <= 1) singleCand++;
    const distinctRanks = new Set(gateValidPool.map((x) => x.out.outcomeRank));
    const hasPassDiff =
      gateValidPool.some((x) => x.out.passed) && gateValidPool.some((x) => !x.out.passed);
    if (gateValidPool.length >= 2 && distinctRanks.size >= 2) effectiveRankingTasks++;
    if (gateValidPool.length >= 2 && hasPassDiff) effectivePassDiffTasks++;

    const fullPool = allCands
      .map((cand) => ({ cand, out: outByCand.get(cand.candidateId)! }))
      .filter((x) => Boolean(x.out));
    const chosenCand = selector(task, fullPool);
    const chosenOut = chosenCand ? outByCand.get(chosenCand.candidateId) ?? null : null;

    const isPass = Boolean(chosenOut?.passed);
    const isBest = Boolean(chosenOut && chosenOut.outcomeRank === 1 && chosenOut.gatePassed);
    const opens = chosenOut ? chosenOut.targetOpenConnections + chosenOut.newForeignOpens : task.targetPadCount;
    const vias = chosenOut ? chosenOut.viaCount : 0;
    const len = chosenOut ? chosenOut.totalLengthMm : 0;
    if (chosenOut) verifyTimes.push(chosenOut.verifyTimeMs);

    if (isPass) totalTop1Passed++;
    if (isBest) totalBestHit++;
    totalOpens += opens;
    totalVias += vias;
    totalLen += len;

    const acc = boardAccs.get(task.boardId) ?? {
      boardId: task.boardId,
      familyId: task.familyId,
      split: task.split,
      tasks: 0,
      effRank: 0,
      effPassDiff: 0,
      passed: 0,
      bestHit: 0,
      opens: 0,
      vias: 0,
      len: 0,
    };
    acc.tasks++;
    if (gateValidPool.length >= 2 && distinctRanks.size >= 2) acc.effRank++;
    if (gateValidPool.length >= 2 && hasPassDiff) acc.effPassDiff++;
    if (isPass) acc.passed++;
    if (isBest) acc.bestHit++;
    acc.opens += opens;
    acc.vias += vias;
    acc.len += len;
    boardAccs.set(task.boardId, acc);
  }

  const perBoard = [...boardAccs.values()]
    .sort((a, b) => a.boardId.localeCompare(b.boardId))
    .map((b) => ({
      boardId: b.boardId,
      familyId: b.familyId,
      split: b.split,
      tasks: b.tasks,
      effectiveRankingTasks: b.effRank,
      effectivePassDiffTasks: b.effPassDiff,
      top1PassRate: b.tasks ? r4(b.passed / b.tasks) : 0,
      bestRankHitRate: b.tasks ? r4(b.bestHit / b.tasks) : 0,
      meanOpenConnections: b.tasks ? r4(b.opens / b.tasks) : 0,
      meanVias: b.tasks ? r4(b.vias / b.tasks) : 0,
      meanLengthMm: b.tasks ? r4(b.len / b.tasks) : 0,
    }));

  // Aggregate board-mean first -> equal-weight macro mean across families
  const byFamily = new Map<string, Array<{ passRate: number; bestRate: number }>>();
  for (const b of perBoard) {
    const arr = byFamily.get(b.familyId) ?? [];
    arr.push({ passRate: b.top1PassRate, bestRate: b.bestRankHitRate });
    byFamily.set(b.familyId, arr);
  }
  const famPassRates = [...byFamily.values()].map(
    (rows) => rows.reduce((s, r) => s + r.passRate, 0) / rows.length
  );
  const famBestRates = [...byFamily.values()].map(
    (rows) => rows.reduce((s, r) => s + r.bestRate, 0) / rows.length
  );

  const n = tasks.length;
  return {
    policyName,
    splitScope,
    totalTasks: n,
    singleCandidateTasks: singleCand,
    singleCandidateRatio: n ? r4(singleCand / n) : 0,
    effectiveRankingTasks,
    effectivePassDiffTasks,
    familyMacroTop1PassRate: famPassRates.length
      ? r4(famPassRates.reduce((s, x) => s + x, 0) / famPassRates.length)
      : 0,
    microTop1PassRate: n ? r4(totalTop1Passed / n) : 0,
    familyMacroBestRankHitRate: famBestRates.length
      ? r4(famBestRates.reduce((s, x) => s + x, 0) / famBestRates.length)
      : 0,
    microBestRankHitRate: n ? r4(totalBestHit / n) : 0,
    meanTop1OpenConnections: n ? r4(totalOpens / n) : 0,
    meanTop1Vias: n ? r4(totalVias / n) : 0,
    meanTop1LengthMm: n ? r4(totalLen / n) : 0,
    hardGateRejectRate: totalBcCands ? r4(totalBcGateRejected / totalBcCands) : 0,
    verifyMedianMs: percentile(verifyTimes, 50),
    verifyP95Ms: percentile(verifyTimes, 95),
    perBoard,
  };
}

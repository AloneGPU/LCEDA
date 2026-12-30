import type { EdaProject, PcbFootprint, PcbTrack, PcbVia } from '../types/eda';
import { resolveProjectNetRoles } from './netRoleResolver';
import { usbPathAnalysis, usbPaths, type UsbBranchMeasurement } from './usbPathReview';

type Pt = { x: number; y: number };
type Edge = [Pt, Pt];

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const edges = (pts: Pt[]): Edge[] => pts.slice(1).map((b, i) => [pts[i], b]);

function pointDist(p: Pt, [a, b]: Edge) {
  const x = b.x - a.x;
  const y = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1)));
  return Math.hypot(p.x - a.x - x * t, p.y - a.y - y * t);
}

function sep(e: Edge, f: Edge) {
  const cross = ([a, b]: Edge, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (cross(e, f[0]) * cross(e, f[1]) < 0 && cross(f, e[0]) * cross(f, e[1]) < 0) return 0;
  return Math.min(pointDist(e[0], f), pointDist(e[1], f), pointDist(f[0], e), pointDist(f[1], e));
}

function boxDist(e: Edge, c: Pt, w: number, h: number) {
  const x = c.x - w / 2;
  const y = c.y - h / 2;
  if (e.some((p) => p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h)) return 0;
  return Math.min(...edges([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y }]).map((f) => sep(e, f)));
}

export function crystalBounds(f: PcbFootprint) {
  const match = f.package?.match(/(?:^|_)L(\d+(?:\.\d+)?)-W(\d+(?:\.\d+)?)(?:-|_|$)/i);
  const rad = (f.rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const w = match ? +match[1] * c + +match[2] * s : f.width;
  const h = match ? +match[2] * c + +match[1] * s : f.height;
  const dx = Math.max(w / 2, ...f.pads.map((p) => Math.abs(p.x) + p.width / 2));
  const dy = Math.max(h / 2, ...f.pads.map((p) => Math.abs(p.y) + p.height / 2));
  return { left: f.x - dx, right: f.x + dx, bottom: f.y - dy, top: f.y + dy };
}

export type GuardCopperStatus =
  | 'on_top_gnd_trace'
  | 'within_bottom_zone_outline_only'
  | 'connected_verified_copper';

export interface CrystalGuardAuditEntry {
  designator: string;
  candidateCount: number;
  minNearestMm: number | null;
  maxNearestMm: number | null;
  perimeterCoveredRatio: number;
  maxLinearGapMm: number | null;
  topTraceVerifiedCount: number;
  bottomZoneOutlineOnlyCount: number;
  connectedVerifiedCopperCount: number;
  copperStatus: GuardCopperStatus;
  filledCopperVerified: false;
  previewOnly: true;
  note: string;
}

export interface UsbTuningResult {
  pairId: string;
  netP: string;
  netN: string;
  maxSkewLimitMm: number;
  before: UsbBranchMeasurement[];
  after?: UsbBranchMeasurement[];
  changes: string[];
  shortenedCount: number;
  meanderCount: number;
  minGeneratedSegmentMm: number | null;
  passedTarget: boolean;
  bottleneckReason?: string;
}

// Preview only. Do not infer a ground plane from an outline or certify electrical continuity.
function guardVias(p: EdaProject): { added: PcbVia[]; guardAudit: CrystalGuardAuditEntry[] } {
  const added: PcbVia[] = [];
  const guardAudit: CrystalGuardAuditEntry[] = [];
  const ref = p.pcb.vias.find((v) => v.net === 'GND' && v.drillMm >= p.board.minDrillMm && v.outerMm > v.drillMm);
  const outline = p.board.outline;
  if (!ref || !outline?.length || p.pcb.customPads?.length || p.board.layers !== 2) {
    return { added, guardAudit };
  }
  const perimeter = edges([...outline, outline[0]]);
  const clearance = p.board.minSpaceMm + ref.outerMm / 2;
  const resolution = resolveProjectNetRoles(p);
  const crystalRefs = new Set(resolution.crystalGroups.map((g) => g.designator));
  const crystalFootprints = p.pcb.footprints.filter((f) =>
    crystalRefs.size > 0 ? crystalRefs.has(f.designator) : /^(X|Y|XTAL)\d/i.test(f.designator)
  );
  const topGndTracks = p.pcb.tracks.filter((t) => t.net === 'GND' && t.layer === 'TOP');

  for (const f of crystalFootprints) {
    const { left, right, top, bottom } = crystalBounds(f);
    const localAdded: PcbVia[] = [];
    for (const line of topGndTracks) {
      for (const [a, b] of edges(line.points)) {
        const count = Math.max(1, Math.ceil(dist(a, b) / 1.9));
        for (let i = 0; i <= count; i++) {
          let x = a.x + ((b.x - a.x) * i) / count;
          const y = a.y + ((b.y - a.y) * i) / count;
          // Permit a small outward offset only while the drill centre stays on the ground trace.
          if (a.x === b.x && (x > right || x < left)) {
            x += Math.sign(x - f.x) * Math.min(line.widthMm / 4, Math.max(0, clearance + 0.05 - Math.max(left - x, x - right)));
          }
          const q = { x, y };
          const offset = Math.hypot(Math.max(0, left - x, x - right), Math.max(0, bottom - y, y - top));
          if (offset < clearance || offset > 2.54) continue;
          if (perimeter.filter(([u, v]) => (u.y > y) !== (v.y > y) && x < ((v.x - u.x) * (y - u.y)) / (v.y - u.y) + u.x).length % 2 !== 1) continue;
          if (perimeter.some((e) => pointDist(q, e) < clearance + 0.3)) continue;
          if ([...p.pcb.vias, ...added, ...localAdded].some((v) => dist(v, q) < Math.max(1.27, clearance + v.outerMm / 2))) continue;
          if (p.pcb.footprints.some((fp) => fp.pads.some((pad) => boxDist([q, q], { x: fp.x + pad.x, y: fp.y + pad.y }, pad.width, pad.height) < clearance))) continue;
          if (p.pcb.tracks.some((t) => t.net !== 'GND' && edges(t.points).some((e) => pointDist(q, e) < clearance + t.widthMm / 2))) continue;
          if (!p.pcb.zones?.some((z) => !z.geometryEstimated && z.layer === 'BOTTOM' && z.net === 'GND' && x > z.x + clearance && x < z.x + z.width - clearance && y > z.y + clearance && y < z.y + z.height - clearance)) continue;
          localAdded.push({
            id: 'draft-guard-' + f.designator + '-' + (added.length + localAdded.length),
            x,
            y,
            net: 'GND',
            drillMm: ref.drillMm,
            outerMm: ref.outerMm,
          });
        }
      }
    }

    const kept = localAdded.filter((q) => [...localAdded, ...p.pcb.vias].some((v) => v !== q && v.net === 'GND' && dist(v, q) <= 2.54));
    added.push(...kept);

    // M2.2 Continuous coverage & angular perimeter audit around crystal
    const allNearGndVias = [...kept, ...p.pcb.vias.filter((v) => v.net === 'GND' && Math.hypot(Math.max(0, left - v.x, v.x - right), Math.max(0, bottom - v.y, v.y - top)) <= 2.54)];
    const nearestDists = kept.map((v) =>
      Math.min(...allNearGndVias.filter((o) => o !== v).map((o) => dist(v, o)))
    );
    const sectors = new Set<number>();
    const sectorCount = 12;
    for (const v of allNearGndVias) {
      const ang = Math.atan2(v.y - f.y, v.x - f.x);
      const idx = Math.floor(((ang + Math.PI) / (2 * Math.PI)) * sectorCount) % sectorCount;
      sectors.add(idx);
    }
    const sortedByAng = [...allNearGndVias].sort((a, b) => Math.atan2(a.y - f.y, a.x - f.x) - Math.atan2(b.y - f.y, b.x - f.x));
    let maxLinearGapMm: number | null = null;
    if (sortedByAng.length >= 2) {
      maxLinearGapMm = 0;
      for (let i = 0; i < sortedByAng.length; i++) {
        const cur = sortedByAng[i];
        const nxt = sortedByAng[(i + 1) % sortedByAng.length];
        maxLinearGapMm = Math.max(maxLinearGapMm, dist(cur, nxt));
      }
      maxLinearGapMm = Number(maxLinearGapMm.toFixed(3));
    }

    guardAudit.push({
      designator: f.designator,
      candidateCount: kept.length,
      minNearestMm: nearestDists.length ? Number(Math.min(...nearestDists).toFixed(3)) : null,
      maxNearestMm: nearestDists.length ? Number(Math.max(...nearestDists).toFixed(3)) : null,
      perimeterCoveredRatio: Number((sectors.size / sectorCount).toFixed(3)),
      maxLinearGapMm,
      topTraceVerifiedCount: kept.length,
      bottomZoneOutlineOnlyCount: kept.length,
      connectedVerifiedCopperCount: 0,
      copperStatus: 'within_bottom_zone_outline_only',
      filledCopperVerified: false,
      previewOnly: true,
      note: '中心已核验落于顶层 GND 护线范围且位于底层 GND 铺铜外框内；底层实铜填充、孤岛与禁布区未核实，仅作预览，须在独立工程官方复读后方可确认实板连通。',
    });
  }

  return { added, guardAudit };
}

export function correctionDraft(p: EdaProject, mode: 'both' | 'guard' | 'usb' = 'both') {
  if (!Number.isFinite(p.board.minSpaceMm) || p.board.minSpaceMm <= 0) throw Error('缺少真实板级间距');
  if (!p.capture?.pcbDocumentId || !p.pcb.tracks.length) throw Error('需要带有铜线和 PCB 图页的真实快照');
  const guardResult = mode === 'usb' ? { added: [] as PcbVia[], guardAudit: [] as CrystalGuardAuditEntry[] } : guardVias(p);
  const draft = structuredClone(p);
  delete draft.capture;
  draft.id = 'preview-' + p.id;
  draft.pcb.vias.push(...guardResult.added);

  let usb: UsbTuningResult | undefined;
  if (mode !== 'guard') {
    const resolution = resolveProjectNetRoles(p);
    const pair = resolution.usbPairs[0];
    if (pair) {
      usb = tuneUsb(draft, pair.netP, pair.netN, pair.pairId, pair.thresholds.activeScreeningLimitMm, pair.status, pair.unresolvedReason);
    }
  }
  return { draft, added: guardResult.added, guardAudit: guardResult.guardAudit, usb };
}

// Minimum interior segment length strictly above DFM-STUB-01 (0.50 mm)
const MIN_INTERIOR_SEG_MM = 0.54;

function polylineValid(pts: Pt[], minSpace: number, width: number): { ok: boolean; minSeg: number } {
  const segs = edges(pts);
  let minSeg = Infinity;
  for (let i = 0; i < segs.length; i++) {
    const L = dist(segs[i][0], segs[i][1]);
    if (L < minSeg) minSeg = L;
    // Every segment must be >= MIN_INTERIOR_SEG_MM to prevent DFM-STUB-01 (<0.50 mm)
    if (L < MIN_INTERIOR_SEG_MM) return { ok: false, minSeg };
    if (i > 0) {
      const a = segs[i - 1];
      const b = segs[i];
      const v1x = a[1].x - a[0].x;
      const v1y = a[1].y - a[0].y;
      const v2x = b[1].x - b[0].x;
      const v2y = b[1].y - b[0].y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) return { ok: false, minSeg };
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      // Reject 90° and acute bends (require obtuse >= ~120°, i.e. dot > 0.35 for turning vector)
      if (dot <= 0.35) return { ok: false, minSeg };
    }
  }
  // Same-net self-proximity check for non-adjacent segments
  const selfGap = minSpace + width;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 2; j < segs.length; j++) {
      if (sep(segs[i], segs[j]) < selfGap - 1e-4) return { ok: false, minSeg };
    }
  }
  return { ok: true, minSeg };
}

// Single layer, stub-free chamfered detours. First try shortening longer detours, then meander shorter net.
function tuneUsb(
  p: EdaProject,
  netP: string,
  netN: string,
  pairId: string,
  maxSkewLimitMm: number,
  pairStatus: 'resolved' | 'ambiguous' | 'needs_review',
  pairUnresolvedReason?: string
): UsbTuningResult | undefined {
  const pos = p.pcb.tracks.filter((t) => t.net === netP);
  const neg = p.pcb.tracks.filter((t) => t.net === netN);
  const analysis = usbPathAnalysis(p, pos, neg);
  const before = analysis.paths;
  const outline = p.board.outline;
  if (!before || !outline?.length || p.pcb.customPads?.length || p.board.layers !== 2) return undefined;

  const cost = (rows: UsbBranchMeasurement[]) => Math.max(...rows.map((v) => v.skew));
  let best = cost(before);
  if (pairStatus !== 'resolved') {
    return {
      pairId,
      netP,
      netN,
      maxSkewLimitMm,
      before,
      after: before,
      changes: [],
      shortenedCount: 0,
      meanderCount: 0,
      minGeneratedSegmentMm: null,
      passedTarget: best <= maxSkewLimitMm,
      bottleneckReason: pairUnresolvedReason ?? 'USB 识别状态未决，禁止自动调线',
    };
  }
  if (best <= maxSkewLimitMm) {
    return {
      pairId,
      netP,
      netN,
      maxSkewLimitMm,
      before,
      after: before,
      changes: [],
      shortenedCount: 0,
      meanderCount: 0,
      minGeneratedSegmentMm: null,
      passedTarget: true,
    };
  }

  const boundary = edges([...outline, outline[0]]);
  const space = p.board.minSpaceMm;
  const measure = () => usbPaths(p, pos, neg);

  const makeClearChecker = (t: PcbTrack, spanRef: number) => {
    const a = t.points[0];
    const w = t.widthMm;
    const obstacles = p.pcb.tracks
      .filter((other) => other !== t && other.layer === t.layer)
      .flatMap((other) => edges(other.points).map((edge) => ({ edge, net: other.net, r: (other.widthMm + w) / 2 + space })))
      .filter((o) => pointDist(a, o.edge) < spanRef + 6 + o.r);
    const pads = p.pcb.footprints
      .flatMap((f) =>
        f.pads
          .filter((v) => v.throughHole || (v.layer ?? f.layer) === t.layer)
          .map((v) => ({ ...v, x: f.x + v.x, y: f.y + v.y }))
      )
      .filter((v) => dist(a, v) < spanRef + 6 + v.width + v.height);
    const margin = space + w / 2;
    return (e: Edge) => {
      if (boundary.some((f) => sep(e, f) < margin + 0.25)) return false;
      if (pads.some((v) => boxDist(e, v, v.width, v.height) < margin)) return false;
      if (p.pcb.vias.some((v) => pointDist(v, e) < margin + v.outerMm / 2)) return false;
      return !obstacles.some((o) => sep(e, o.edge) < o.r - 1e-5);
    };
  };

  const changes: string[] = [];
  let shortenedCount = 0;
  let meanderCount = 0;
  let minGeneratedSegmentMm: number | null = null;

  // Phase 1 (M2.1): Try shortening multi-point detours on the longer net first
  const negLonger = before.every((row) => row.negative >= row.positive);
  const longerTracks = negLonger ? neg : pos;
  for (const t of longerTracks) {
    if (best <= maxSkewLimitMm) break;
    if (t.points.length < 3) continue;
    const orig = t.points;
    const clear = makeClearChecker(t, dist(orig[0], orig[orig.length - 1]) + 4);
    const direct: Pt[] = [orig[0], orig[orig.length - 1]];
    if (clear([direct[0], direct[1]]) && dist(direct[0], direct[1]) >= MIN_INTERIOR_SEG_MM) {
      t.points = direct;
      const test = measure();
      if (test && cost(test) < best - 0.01) {
        best = cost(test);
        changes.push(t.id);
        shortenedCount++;
        const segLen = dist(direct[0], direct[1]);
        minGeneratedSegmentMm = minGeneratedSegmentMm === null ? segLen : Math.min(minGeneratedSegmentMm, segLen);
        continue;
      }
      t.points = orig;
    }
  }

  // Phase 2 (M2.1): Stub-free 45°-chamfered meander on straight segments (strictly enforcing >= 0.54 mm every segment)
  for (let round = 0; round < 6 && best > maxSkewLimitMm; round++) {
    let chosen: { track: PcbTrack; points: Pt[]; score: number; minSeg: number } | undefined;
    for (const t of [...pos, ...neg]) {
      if (t.points.length !== 2) continue;
      const [a, b] = t.points;
      const L = dist(a, b);
      const w = t.widthMm;
      // Need: lead (>=0.55) + 2*cham (>=0.84) + flat (>=0.55) + 2*cham (>=0.84) + lead (>=0.55) ≈ 3.33 mm minimum
      const cham = Math.max(0.42, w * 1.65); // 0.42 * sqrt(2) = 0.594 mm > 0.50 mm DFM-STUB-01!
      const lead = Math.max(MIN_INTERIOR_SEG_MM, w * 2.2);
      const minSpan = 4 * cham + MIN_INTERIOR_SEG_MM;
      if (L < 2 * lead + minSpan) continue;

      const ux = (b.x - a.x) / L;
      const uy = (b.y - a.y) / L;
      const point = (d: number, h: number) => ({ x: a.x + d * ux - h * uy, y: a.y + d * uy + h * ux });
      const clear = makeClearChecker(t, L);
      const orig = t.points;

      const spans = [minSpan, minSpan + 0.4, minSpan + 0.9, minSpan + 1.5].filter((s) => s <= L - 2 * lead + 1e-6);
      for (const sign of [-1, 1]) {
        for (let start = lead; start <= L - lead - minSpan + 1e-6; start += 0.1) {
          for (const span of spans) {
            const end = start + span;
            if (end > L - lead + 1e-6) continue;
            const left = point(start, 0);
            const right = point(end, 0);
            if (!clear([left, point(start + cham, sign * cham)]) || !clear([right, point(end - cham, sign * cham)])) continue;
            // Vertical leg length = depth - 2*cham must be >= MIN_INTERIOR_SEG_MM
            const minDepth = 2 * cham + MIN_INTERIOR_SEG_MM;
            const maxDepth = Math.min(4.8, best + 0.6);
            for (let depth = minDepth; depth <= maxDepth; depth += 0.05) {
              const h = depth * sign;
              const c = cham * sign;
              const path = [
                left,
                point(start + cham, c),
                point(start + cham, h - c),
                point(start + 2 * cham, h),
                point(end - 2 * cham, h),
                point(end - cham, h - c),
                point(end - cham, c),
                right,
              ];
              if (edges(path).some((e) => !clear(e))) break;
              const pts = [a, ...path, b];
              const geomCheck = polylineValid(pts, space, w);
              if (!geomCheck.ok) continue;
              t.points = pts;
              const test = measure();
              t.points = orig;
              if (!test) continue;
              const score = cost(test);
              if (score < (chosen?.score ?? best) - 0.005) {
                chosen = { track: t, points: pts, score, minSeg: geomCheck.minSeg };
              }
            }
          }
        }
      }
    }
    if (!chosen) break;
    chosen.track.points = chosen.points;
    changes.push(chosen.track.id);
    meanderCount++;
    best = chosen.score;
    minGeneratedSegmentMm =
      minGeneratedSegmentMm === null ? chosen.minSeg : Math.min(minGeneratedSegmentMm, chosen.minSeg);
  }

  const after = measure();
  const passedTarget = Boolean(after && cost(after) <= maxSkewLimitMm);
  return {
    pairId,
    netP,
    netN,
    maxSkewLimitMm,
    before,
    after,
    changes,
    shortenedCount,
    meanderCount,
    minGeneratedSegmentMm: minGeneratedSegmentMm !== null ? Number(minGeneratedSegmentMm.toFixed(3)) : null,
    passedTarget,
    ...(!passedTarget
      ? {
          bottleneckReason:
            changes.length === 0
              ? `在满足单段 ≥ ${MIN_INTERIOR_SEG_MM} mm、135° 钝角与间距 ${space} mm 约束下，当前单层局部空间无可用改线路径（原最大差 ${cost(before)} mm）`
              : `已尝试 ${changes.length} 处无碎段改线，但最大分支差仍为 ${after ? cost(after) : best} mm > ${maxSkewLimitMm} mm，保留原方案`,
        }
      : {}),
  };
}

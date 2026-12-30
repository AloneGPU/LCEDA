import { performance } from 'node:perf_hooks'
import { isPointInPolygon, distToSegment } from './autoLayoutEngine'
import { checkPcbConnectivity } from './pcbConnectivity'
import { forbidsCriticalVia } from './criticalLayerRules'
import { isPowerRailNet } from './topologyAnalyzer'
import { getEffectiveDesignPriors } from './learnedPriorsRuntime'
import { isResolvedCrystalNet, isResolvedUsbNet, type NetRoleResolution } from './netRoleResolver'
import type { EdaProject, PcbCopperLayer, PcbPad, PcbTrack, PcbVia } from '../types/eda'

type Point = PcbTrack['points'][number]
type Layer = number
interface Pad extends Point {
  net: string
  w: number
  h: number
  rotation: number
  shape: PcbPad['shape']
  layers: Layer[]
  ref: string
  pin?: string
  access?: Point
}
export type RouteExitReason =
  | 'no_source_anchors'
  | 'no_goal_anchors'
  | 'no_source_and_goal_anchors'
  | 'node_budget_exhausted'
  | 'corridor_blocked'

export interface RouteDiagnostics {
  activeLayers: PcbCopperLayer[]
  gridStepMm: number
  gridOriginX: number
  gridOriginY: number
  gridCols: number
  gridRows: number
  traceSpacingMm: number
  viaDrillMm: number
  viaOuterMm: number
  totalExpandedNodes: number
  routeTimeMs: number
  clearanceRetry?: { net: string; other: string; layer: PcbCopperLayer; gapMm: number; accepted: boolean }
  exitReasonCounts: Record<string, number>
}

export interface PcbRoutingStrategy {
  /** Optional deterministic net ordering for multi-net local candidate generation. */
  netOrder?: 'default' | 'reverse' | 'short_first' | 'long_first' | 'center_out' | 'high_fanout_first'
  /** Via transition cost in grid units (default 13). */
  viaCost?: number
  /** Bend penalty in grid units (default 0.3). */
  bendPenalty?: number
  /** Extra step cost on BOTTOM layer relative to TOP (default 0.15; negative favors BOTTOM). */
  layerBiasBottom?: number
  /** Enable strict 45° + min-segment-length penalty during multi-net local routing. */
  strict45Style?: boolean
  /** Cap retry passes for bounded local candidate search (default 6). */
  maxRetryPasses?: number
  /** Cap power retry passes (default 4). */
  maxPowerPasses?: number
  /** Cap island-repair passes (default 12; 0 skips slow pairwise repair). */
  maxRepairPasses?: number
  /** Cap A* node expansion budget per connection (default 140000). */
  maxSearchNodes?: number
  /** Explicit routing grid step in mm (default 0.1; e.g. 0.2 for fast local candidate search). */
  gridStepMm?: number
  /** Shift only the search lattice. All physical coordinates remain absolute. */
  localGridPhase?: "x" | "xy" | "quarter"
  /** Allow adaptive grid step (>0.1mm) only when board area exceeds 1M cells at 0.1mm. */
  adaptiveGridStep?: boolean
  /** Policy A ablation only: mimic pre-M1 narrow name-only USB/crystal matching. */
  legacyPreM1Roles?: boolean
  /** R03 Factor 1: Respect board minSpace/minTrace/minDrill and real signal inner layers (no plane guessing). Default true. */
  respectBoardRules?: boolean
  /** R03 Factor 2: Use fine-resolution local ROI window grid when onlyNets is specified. Default true. */
  localRoiGrid?: boolean
  /** R03 Factor 3: Use oriented/circular pad obstacles, full pad-body escape anchors, and cross-layer USB/crystal support. Default true. */
  padEscapeAndLayerFix?: boolean
  /** R03 Factor 4: Scale A* search node budget proportionally when localRoiGrid uses finer step (<0.2mm). Default false. */
  scaledFineGridBudget?: boolean
  /** R04: Enable DFM-clean routing (avoid 2-pin crossing, anchor endpoints, pad/via branching, clearance-verified stub/90°/long-diag polish). Default true for onlyNets. */
  cleanDfmGeometry?: boolean
  /** R11-A: Scope single-column SMD connector outward keepout strictly to connector's own layer when outward area has no other footprints. Default true. */
  r11LayerKeepout?: boolean
  /** R11-B: Guided weighted A* on fallback pass (same 25k budget), giant-pad anchor cap, and failed-first full rip-up within maxRetryPasses. Default true. */
  r11GuidedRipup?: boolean
  /** R11-C: Respect 4mil (<=0.11mm) board minTraceMm and 0.08mm fine local ROI grid without inflating signal trace width. Default true. */
  r11FineTraceGrid?: boolean
  /** R11-D: Support rotated fine-pitch IC outward escape chutes and exact clearance-verified diagonal steps. Default true. */
  r11RotatedEscape?: boolean
  /** R12-A: Continuous 20um off-grid legal via escape bridge for corridor-blocked pockets (strict DRC, zero relaxation). Default true. */
  r12OffGridVia?: boolean
  /** R12-B: Single-layer-first with high-penalty via fallback on blocked crystal/USB nets and crystal/USB retry rip-up. Default true. */
  r12CrystalUsbFallback?: boolean
  /** R13-A: Multi-source Steiner A* from all connected pads/vias, via chute/congestion feedback, unconditional goal-side pocket bridge, and DFM-verified diff-pair meander tuning. Default true. */
  r13SteinerAndDiffTune?: boolean
}
interface RoutingInput {
  board: EdaProject['board']
  footprints: EdaProject['pcb']['footprints']
  customPads?: EdaProject['pcb']['customPads']
  obstacles?: { tracks: PcbTrack[]; vias: PcbVia[] }
  onlyNet?: string
  onlyNets?: string[]
  netRoles?: NetRoleResolution
  /** Per-net trunk widths. Pad escapes are checked separately. */
  preferredWidthsMm?: ReadonlyMap<string, number>
  strategy?: PcbRoutingStrategy
}
const layerName = ['TOP', 'BOTTOM'] as const
const power = (net: string) => /^(VBUS|3V3|USB_5V|5V)(_|$)/i.test(net) || isPowerRailNet(net)
const ground = (net: string) => /^(GND|AGND|PGND|VSS)$/i.test(net)
const round = (n: number) => Number(n.toFixed(4))

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point) {
  const orient = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  const onSegment = (p: Point, q: Point, r: Point) => Math.abs(orient(p, q, r)) < 1e-8 &&
    r.x >= Math.min(p.x, q.x) - 1e-8 && r.x <= Math.max(p.x, q.x) + 1e-8 &&
    r.y >= Math.min(p.y, q.y) - 1e-8 && r.y <= Math.max(p.y, q.y) + 1e-8
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b)
  return (o1 * o2 < 0 && o3 * o4 < 0) || onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b)
}

function segmentDistance(a: Point, b: Point, c: Point, d: Point) {
  if (segmentsIntersect(a, b, c, d)) return 0
  return Math.min(distToSegment(a, c, d), distToSegment(b, c, d), distToSegment(c, a, b), distToSegment(d, a, b))
}

function segmentHitsRect(a: Point, b: Point, left: number, right: number, bottom: number, top: number) {
  const inside = (p: Point) => p.x >= left && p.x <= right && p.y >= bottom && p.y <= top
  if (inside(a) || inside(b)) return true
  const tl = { x: left, y: top }, tr = { x: right, y: top }, bl = { x: left, y: bottom }, br = { x: right, y: bottom }
  return segmentsIntersect(a, b, tl, tr) || segmentsIntersect(a, b, tr, br) ||
    segmentsIntersect(a, b, br, bl) || segmentsIntersect(a, b, bl, tl)
}

function padCopperDistance(px: number, py: number, pad: Pad): number {
  let dx = px - pad.x
  let dy = py - pad.y
  if (pad.rotation) {
    const rad = (-pad.rotation * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const rx = dx * cos - dy * sin
    const ry = dx * sin + dy * cos
    dx = rx
    dy = ry
  }
  const hw = pad.w / 2
  const hh = pad.h / 2
  if (pad.shape === 'circle' && Math.abs(hw - hh) < 1e-4) {
    return Math.max(0, Math.hypot(dx, dy) - hw)
  }
  if (pad.shape === 'oval' || pad.shape === 'circle') {
    const r = Math.min(hw, hh)
    if (hw >= hh) {
      const hs = Math.max(0, hw - r)
      const cx = Math.max(-hs, Math.min(hs, dx))
      return Math.max(0, Math.hypot(dx - cx, dy) - r)
    }
    const hs = Math.max(0, hh - r)
    const cy = Math.max(-hs, Math.min(hs, dy))
    return Math.max(0, Math.hypot(dx, dy - cy) - r)
  }
  return Math.hypot(Math.max(0, Math.abs(dx) - hw), Math.max(0, Math.abs(dy) - hh))
}

/** Route on absolute pad geometry, including any holes and pad rotations supplied by the editor. */
export function routePcb(input: RoutingInput) {
  const result = routeOnce(input)
  if (!input.onlyNets?.length) return result
  // Grid nodes alone cannot certify diagonal segments or post-processed
  // fanout. Check the final copper, including fixed inner-layer tracks.
  const check = (tracks: PcbTrack[]) => {
    const copper = tracks.concat(input.obstacles?.tracks ?? [])
    for (let i = 0; i < tracks.length; i++) {
      const a = tracks[i]
      for (let j = i + 1; j < copper.length; j++) {
        const b = copper[j]
        if (a.layer !== b.layer || a.net === b.net) continue
        const half = (a.widthMm + b.widthMm) / 2
        const min = half + input.board.minSpaceMm
        for (let x = 1; x < a.points.length; x++) {
          const p = a.points[x-1], q = a.points[x]
          const left = Math.min(p.x,q.x)-min, right = Math.max(p.x,q.x)+min
          const bottom = Math.min(p.y,q.y)-min, top = Math.max(p.y,q.y)+min
          for (let y = 1; y < b.points.length; y++) {
            const u = b.points[y-1], v = b.points[y]
            if (Math.max(u.x,v.x)<left || Math.min(u.x,v.x)>right ||
                Math.max(u.y,v.y)<bottom || Math.min(u.y,v.y)>top) continue
            const gapMm = segmentDistance(p,q,u,v) - half
            if (gapMm < input.board.minSpaceMm)
              return {net:a.net, other:b.net, layer:a.layer, gapMm}
          }
        }
      }
    }
  }
  const conflict = check(result.tracks)
  if (!conflict) return result
  const alt = routeOnce({...input, strategy: {
    ...input.strategy, localGridPhase: input.strategy?.localGridPhase === 'xy' ? 'x' : 'xy',
    netOrder: 'short_first', strict45Style: true, viaCost: 16, bendPenalty: 0.45, layerBiasBottom: 0.2,
  }})
  const accepted = alt.tracks.length > 0 && !check(alt.tracks) &&
    alt.connectivity.openConnections <= result.connectivity.openConnections
  const chosen = accepted ? alt : result
  const other = accepted ? result : alt
  chosen.diagnostics.totalExpandedNodes += other.diagnostics.totalExpandedNodes
  chosen.diagnostics.routeTimeMs += other.diagnostics.routeTimeMs
  chosen.diagnostics.clearanceRetry = {...conflict, accepted}
  return chosen
}

function routeOnce(input: RoutingInput) {
  const tRouteStart = performance.now()
  const { board, footprints, customPads = [], obstacles, netRoles, strategy } = input
  const onlyNetSet = input.onlyNets && input.onlyNets.length > 0 ? new Set(input.onlyNets) : null
  const useBoardRules = strategy?.respectBoardRules !== false
  const useLocalRoi = Boolean(onlyNetSet) && strategy?.localRoiGrid !== false
  const usePadEscapeFix = strategy?.padEscapeAndLayerFix !== false
  const useScaledBudget = strategy?.scaledFineGridBudget === true
  const useCleanDfm = Boolean(onlyNetSet) && strategy?.cleanDfmGeometry !== false
  const useR11LayerKeepout = strategy?.r11LayerKeepout !== false
  const useR11GuidedRipup = Boolean(onlyNetSet) && strategy?.r11GuidedRipup !== false
  const useR11FineTraceGrid = Boolean(onlyNetSet) && strategy?.r11FineTraceGrid !== false
  const useR11RotatedEscape = Boolean(onlyNetSet) && strategy?.r11RotatedEscape !== false
  const useR12OffGridVia = Boolean(onlyNetSet) && strategy?.r12OffGridVia !== false
  const useR12CrystalUsbFallback = Boolean(onlyNetSet) && strategy?.r12CrystalUsbFallback !== false
  const useR13SteinerAndDiffTune = Boolean(onlyNetSet) && strategy?.r13SteinerAndDiffTune !== false
  const usb = (net: string) =>
    strategy?.legacyPreM1Roles
      ? /^USB_(?:DP|DM|D_P|D_N)$/i.test(net)
      : isResolvedUsbNet(net, netRoles)
  const crystal = (net: string) =>
    strategy?.legacyPreM1Roles
      ? /^(?:OSC|XTAL)[_-]/i.test(net)
      : isResolvedCrystalNet(net, netRoles)

  // Determine active routing copper layers:
  // - 2L: ['TOP', 'BOTTOM']
  // - 4L/6L/8L (R03 F1): ONLY inner layers that actually carry signal tracks in obstacles (never guess solid planes!)
  const activeLayers: PcbCopperLayer[] = ['TOP', 'BOTTOM']
  if (board.layers >= 4) {
    const innerCounts = new Map<PcbCopperLayer, number>()
    for (const trk of obstacles?.tracks ?? []) {
      if (trk.layer !== 'TOP' && trk.layer !== 'BOTTOM') {
        innerCounts.set(trk.layer, (innerCounts.get(trk.layer) ?? 0) + 1)
      }
    }
    const sortedInners = [...innerCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([l]) => l)
    if (useBoardRules) {
      // Strictly real signal inner layers (all inner layers with observed tracks; never invent planes)
      if (sortedInners.length > 0) activeLayers.push(...sortedInners)
    } else {
      const legacyInners = sortedInners.slice(0, 2)
      if (legacyInners.length > 0) activeLayers.push(...legacyInners)
      else activeLayers.push('INNER1', 'INNER2')
    }
  }
  const numLayers = activeLayers.length
  const allLayerIndices = activeLayers.map((_, i) => i)
  const layerIndex = new Map<PcbCopperLayer, number>(activeLayers.map((name, i) => [name, i]))

  const allPads: Pad[] = footprints.flatMap(fp => fp.pads.map(p => ({
    x: round(fp.x + p.x), y: round(fp.y + p.y), net: p.net ?? '', w: p.width, h: p.height,
    rotation: p.rotation ?? 0, shape: p.shape ?? 'rect',
    layers: p.throughHole ? allLayerIndices : [(p.layer ?? fp.layer) === 'TOP' ? 0 : 1], ref: fp.designator, pin: p.number,
  })))
  for (const p of customPads) {
    allPads.push({
      x: round(p.x), y: round(p.y), net: p.net, w: p.widthMm, h: p.heightMm,
      rotation: p.rotation ?? 0, shape: p.shape === 'ELLIPSE' ? 'circle' : p.shape === 'OVAL' ? 'oval' : 'rect',
      layers: [p.layer === 'BOTTOM' ? 1 : 0], ref: p.id, pin: p.id,
    })
  }
  const nets = new Map<string, Pad[]>()
  for (const p of allPads) {
    if (![p.x, p.y, p.w, p.h].every(Number.isFinite) || p.w <= 0 || p.h <= 0) {
      throw new Error('PCB 路由需要有效的焊盘位置和尺寸')
    }
    if (!p.net || (input.onlyNet && input.onlyNet !== p.net) || (onlyNetSet && !onlyNetSet.has(p.net)) || /^NC(?:_|$)/i.test(p.net)) continue
    const existing = nets.get(p.net) ?? []
    existing.push(p)
    nets.set(p.net, existing)
  }
  const priors = getEffectiveDesignPriors()
  const spacing = useBoardRules
    ? Math.max(0.08, board.minSpaceMm > 0 ? board.minSpaceMm : 0.16)
    : Math.max(board.minSpaceMm, 0.16)
  const learnedSigMm = Math.min(0.22, Math.max(0.15, priors.signalWidthMm))
  const effectiveSigMm = useBoardRules && board.minTraceMm > 0 && board.minTraceMm < 0.14
    ? ((board.minTraceMm <= 0.095 || (useR11FineTraceGrid && board.minTraceMm <= 0.11))
        ? board.minTraceMm
        : round(Math.max(board.minTraceMm, Math.min(learnedSigMm, board.minTraceMm * 1.25))))
    : Math.max(board.minTraceMm, learnedSigMm)
  const effectiveUsbMm = useBoardRules && board.minSpaceMm > 0 && board.minSpaceMm <= 0.16
    ? round(Math.max(board.minTraceMm, Math.min(0.20, effectiveSigMm * 1.25)))
    : 0.25
  const learnedPwrMm = Math.min(0.65, Math.max(0.5, priors.powerWidthMm))
  const learnedRailMm = Math.min(0.45, Math.max(0.3, priors.powerWidthMm * 0.72))
  const learnedGndMm = Math.min(0.4, Math.max(0.26, priors.gndWidthMm))
  const widthFor = (net: string) =>
    Math.max(
      board.minTraceMm,
      input.preferredWidthsMm?.get(net) ?? 0,
      ground(net)
        ? learnedGndMm
        : /^(VBUS|USB_5V|5V)(_|$)/i.test(net)
          ? learnedPwrMm
          : power(net)
            ? learnedRailMm
            : usb(net)
              ? effectiveUsbMm
              : effectiveSigMm
    )
  const drill = useBoardRules && board.minDrillMm > 0 && board.minDrillMm < priors.viaDrillMm
    ? board.minDrillMm
    : Math.max(board.minDrillMm, priors.viaDrillMm)
  // Maintain >= 0.2032mm annular ring total (outer - drill >= 0.20mm) to stay strictly DFM-VIA-02 compliant while matching real 12/20mil (0.3048/0.508mm) board vias
  const viaDiameter = useBoardRules && board.minDrillMm > 0 && board.minDrillMm < priors.viaDrillMm
    ? round(Math.max(drill + 0.2032, Math.min(priors.viaOuterMm, drill + 0.2032)))
    : useBoardRules && board.minDrillMm > 0
      ? round(Math.max(drill + 0.2032, Math.min(priors.viaOuterMm, drill + 0.2032)))
      : Math.max(drill + 0.2, priors.viaOuterMm)

  // Compute board's observed native HDI via outer diameter (for trapped-pocket fallback ONLY when standard DFM via physically cannot fit)
  let observedMinViaOuter = viaDiameter
  if (useBoardRules && board.layers >= 6 && (obstacles?.vias?.length ?? 0) > 0) {
    let minObs = Infinity
    for (const ov of obstacles!.vias) {
      if (ov.outerMm >= drill + 0.095 && ov.outerMm < minObs) minObs = ov.outerMm
    }
    if (Number.isFinite(minObs) && minObs < viaDiameter - 0.02) observedMinViaOuter = round(minObs)
  }

  let gridOriginX = 0
  let gridOriginY = 0
  let gridWidthMm = board.widthMm
  let gridHeightMm = board.heightMm
  let step = strategy?.gridStepMm ?? 0.1
  if (useLocalRoi) {
    const targetPadsAll = [...nets.values()].flat()
    if (targetPadsAll.length > 0) {
      const roiPadMm = useR11GuidedRipup ? 14.0 : 10.0
      const minX = Math.max(0, Math.floor(Math.min(...targetPadsAll.map(p => p.x)) - roiPadMm))
      const maxX = Math.min(board.widthMm, Math.ceil(Math.max(...targetPadsAll.map(p => p.x)) + roiPadMm))
      const minY = Math.max(0, Math.floor(Math.min(...targetPadsAll.map(p => p.y)) - roiPadMm))
      const maxY = Math.min(board.heightMm, Math.ceil(Math.max(...targetPadsAll.map(p => p.y)) + roiPadMm))
      gridOriginX = minX
      gridOriginY = minY
      gridWidthMm = Math.max(2, maxX - minX)
      gridHeightMm = Math.max(2, maxY - minY)
      const desiredStep = (spacing <= 0.11 || (useR11FineTraceGrid && board.layers >= 4 && board.minTraceMm > 0 && board.minTraceMm <= 0.11)) ? 0.08 : 0.1
      step = Math.min(step, desiredStep)
      // Cap ROI cells cleanly to keep memory & time bounded
      const maxRoiCells = 300_000
      for (const candidateStep of [step, 0.1, 0.12, 0.15, 0.2]) {
        if (candidateStep < step) continue
        const c = Math.ceil(gridWidthMm / candidateStep) + 1
        const r = Math.ceil(gridHeightMm / candidateStep) + 1
        if (c * r <= maxRoiCells) {
          step = candidateStep
          break
        }
      }
    }
  }

  if (useLocalRoi && strategy?.localGridPhase) {
    const phase = strategy.localGridPhase
    const dx = step * (phase === 'quarter' ? 0.25 : 0.5)
    const dy = phase === 'x' ? 0 : dx
    gridOriginX -= dx
    gridOriginY -= dy
    gridWidthMm += dx
    gridHeightMm += dy
  }
  let cols = Math.ceil(gridWidthMm / step) + 1
  let rows = Math.ceil(gridHeightMm / step) + 1
  let cells = cols * rows
  if (strategy?.adaptiveGridStep && cells > 1_000_000) {
    for (const candidateStep of [0.15, 0.2, 0.25, 0.3]) {
      if (candidateStep <= step) continue
      const c = Math.ceil(gridWidthMm / candidateStep) + 1
      const r = Math.ceil(gridHeightMm / candidateStep) + 1
      if (c * r <= 1_000_000) {
        step = candidateStep
        cols = c
        rows = r
        cells = c * r
        break
      }
    }
  }
  if (!Number.isSafeInteger(cells) || cells <= 0 || cells > 1_000_000) throw new Error('PCB 路由尺寸超出本地计算范围')

  // Spatially filter obstacles & foreign pads to active ROI (+ 3mm) when localRoiGrid is active
  const roiMinX = gridOriginX - 3
  const roiMaxX = gridOriginX + gridWidthMm + 3
  const roiMinY = gridOriginY - 3
  const roiMaxY = gridOriginY + gridHeightMm + 3
  const inRoiPt = (p: Point) => p.x >= roiMinX && p.x <= roiMaxX && p.y >= roiMinY && p.y <= roiMaxY
  const pads: Pad[] = useLocalRoi
    ? allPads.filter(p => (onlyNetSet && onlyNetSet.has(p.net)) || inRoiPt(p))
    : allPads
  const roiObstacleTracks: PcbTrack[] = useLocalRoi
    ? (obstacles?.tracks ?? []).filter(t => {
        for (let i = 1; i < t.points.length; i++) {
          const a = t.points[i - 1], b = t.points[i]
          if (Math.max(a.x, b.x) >= roiMinX && Math.min(a.x, b.x) <= roiMaxX &&
              Math.max(a.y, b.y) >= roiMinY && Math.min(a.y, b.y) <= roiMaxY) return true
        }
        return false
      })
    : (obstacles?.tracks ?? [])
  const roiObstacleVias: PcbVia[] = useLocalRoi
    ? (obstacles?.vias ?? []).filter(v => inRoiPt(v))
    : (obstacles?.vias ?? [])

  const outline = board.outline && board.outline.length >= 3 ? board.outline : [
    { x: 0, y: 0 }, { x: board.widthMm, y: 0 }, { x: board.widthMm, y: board.heightMm }, { x: 0, y: board.heightMm },
  ]
  const base = new Uint8Array(cells)
  const point = (i: number): Point => ({ x: round(gridOriginX + (i % cols) * step), y: round(gridOriginY + Math.floor(i / cols) * step) })
  const isSimpleRect = outline.length === 4 &&
    outline.every((a, k) => {
      const b = outline[(k + 1) % 4]
      return Math.abs(a.x - b.x) < 1e-4 || Math.abs(a.y - b.y) < 1e-4
    })
  if (isSimpleRect) {
    const ox0 = Math.min(...outline.map(p => p.x)) + 0.5
    const ox1 = Math.max(...outline.map(p => p.x)) - 0.5
    const oy0 = Math.min(...outline.map(p => p.y)) + 0.5
    const oy1 = Math.max(...outline.map(p => p.y)) - 0.5
    for (let iy = 0; iy < rows; iy++) {
      const y = gridOriginY + iy * step
      const outY = y < oy0 || y > oy1
      const rowOff = iy * cols
      for (let ix = 0; ix < cols; ix++) {
        const x = gridOriginX + ix * step
        base[rowOff + ix] = outY || x < ox0 || x > ox1 ? 1 : 0
      }
    }
  } else {
    for (let i = 0; i < cells; i++) {
      const p = point(i)
      base[i] = Number(!isPointInPolygon(p, outline) ||
        outline.some((a, k) => distToSegment(p, a, outline[(k + 1) % outline.length]) < 0.5))
    }
  }

  // Group the crystal's pads by reference so the keep-out covers the whole
  // crystal body. (Live routing builds one synthetic footprint per pad, so
  // testing each footprint's own width/height would only block tiny pad areas.)
  const crystalGroups = new Map<string, { minX: number; maxX: number; minY: number; maxY: number; hasCrystal: boolean }>()
  for (const pad of pads) {
    if (!/^(Y\d|X\d|XTAL)/i.test(pad.ref)) continue
    const g = crystalGroups.get(pad.ref) ?? { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, hasCrystal: false }
    g.minX = Math.min(g.minX, pad.x - pad.w / 2)
    g.maxX = Math.max(g.maxX, pad.x + pad.w / 2)
    g.minY = Math.min(g.minY, pad.y - pad.h / 2)
    g.maxY = Math.max(g.maxY, pad.y + pad.h / 2)
    if (crystal(pad.net ?? '')) g.hasCrystal = true
    crystalGroups.set(pad.ref, g)
  }
  const crystalAreas = [...crystalGroups.values()]
    .filter(g => g.hasCrystal)
    .map(g => ({
      x: (g.minX + g.maxX) / 2,
      y: (g.minY + g.maxY) / 2,
      width: g.maxX - g.minX + 0.8,
      height: g.maxY - g.minY + 0.8,
    }))
  const tracks: PcbTrack[] = []
  const vias: PcbVia[] = []
  const failures: Array<{ net: string; from: string; to: string; sourceAnchors: number; goalAnchors: number; reason: RouteExitReason; expandedNodes: number; source: Point; target: Point }> = []
  const exitReasonCounts: Record<string, number> = {}
  let totalExpandedNodes = 0
  const sparseViaAttemptsByNet = new Map<string, number>()
  const hdiPocketAttemptsByNet = new Map<string, number>()
  const preconnectedPads = new Set<Pad>()
  const preconnectedSources = new Map<string, Pad[]>()
  const usbLinks = new Map<string, { top: Pad; bottom: Pad; points: Point[] }>()
  const targets = input.onlyNet
    ? footprints.map(fp => ({ ...fp, pads: fp.pads.filter(p => p.net === input.onlyNet) }))
    : onlyNetSet
      ? footprints.map(fp => ({ ...fp, pads: fp.pads.filter(p => Boolean(p.net && onlyNetSet.has(p.net))) }))
      : footprints
  const targetPads = input.onlyNet
    ? customPads.filter(p => p.net === input.onlyNet)
    : onlyNetSet
      ? customPads.filter(p => onlyNetSet.has(p.net))
      : customPads
  const gaps = () => checkPcbConnectivity({ footprints: targets, customPads: targetPads, tracks, vias, zones: [] })
  const fill = (x: number, y: number, rx: number, ry: number, mark: (i: number, p: Point) => void) => {
    const left = Math.max(0, Math.floor((x - rx - gridOriginX) / step)), right = Math.min(cols - 1, Math.ceil((x + rx - gridOriginX) / step))
    const bottom = Math.max(0, Math.floor((y - ry - gridOriginY) / step)), top = Math.min(rows - 1, Math.ceil((y + ry - gridOriginY) / step))
    for (let iy = bottom; iy <= top; iy++) {
      const py = gridOriginY + iy * step
      for (let ix = left; ix <= right; ix++) {
        mark(iy * cols + ix, { x: gridOriginX + ix * step, y: py })
      }
    }
  }
  const fillSegment = (a: Point, b: Point, extra: number, mark: (i: number, p: Point) => void) => {
    const dx = b.x - a.x, dy = b.y - a.y
    if (Math.abs(dx) >= Math.abs(dy)) {
      const left = Math.max(0, Math.floor((Math.min(a.x, b.x) - extra - gridOriginX) / step))
      const right = Math.min(cols - 1, Math.ceil((Math.max(a.x, b.x) + extra - gridOriginX) / step))
      const slope = dx ? dy / dx : 0
      const radius = extra * Math.hypot(1, slope) + step
      for (let ix = left; ix <= right; ix++) {
        const x = gridOriginX + ix * step, t = dx ? Math.max(0, Math.min(1, (x - a.x) / dx)) : 0
        const y = a.y + t * dy
        const bottom = Math.max(0, Math.floor((y - radius - gridOriginY) / step)), top = Math.min(rows - 1, Math.ceil((y + radius - gridOriginY) / step))
        for (let iy = bottom; iy <= top; iy++) mark(iy * cols + ix, { x, y: gridOriginY + iy * step })
      }
    } else {
      const bottom = Math.max(0, Math.floor((Math.min(a.y, b.y) - extra - gridOriginY) / step))
      const top = Math.min(rows - 1, Math.ceil((Math.max(a.y, b.y) + extra - gridOriginY) / step))
      const slope = dx / dy
      const radius = extra * Math.hypot(1, slope) + step
      for (let iy = bottom; iy <= top; iy++) {
        const y = gridOriginY + iy * step, t = Math.max(0, Math.min(1, (y - a.y) / dy))
        const x = a.x + t * dx
        const left = Math.max(0, Math.floor((x - radius - gridOriginX) / step)), right = Math.min(cols - 1, Math.ceil((x + radius - gridOriginX) / step))
        for (let ix = left; ix <= right; ix++) mark(iy * cols + ix, { x: gridOriginX + ix * step, y })
      }
    }
  }
  // Build per-component pad groups from ALL pads (never ROI-clipped!) so one side of a QFP inside ROI
  // is never misidentified as a board-edge single-column connector!
  const allByRef = new Map<string, Pad[]>()
  for (const pad of allPads) {
    const group = allByRef.get(pad.ref) ?? []
    group.push(pad)
    allByRef.set(pad.ref, group)
  }
  const byRef = new Map<string, Pad[]>()
  for (const pad of pads) {
    const group = byRef.get(pad.ref) ?? []
    group.push(pad)
    byRef.set(pad.ref, group)
  }
  const connectorLayerKeepouts: Array<{ layer: number; minY: number; maxY: number; outward: number; limit: number }> = []
  for (const [ref, group] of allByRef.entries()) {
    const smd = group.filter(pad => pad.layers.length === 1)
    if (smd.length < 12) continue
    const xs = smd.map(pad => pad.x)
    if (Math.max(...xs) - Math.min(...xs) > 1) continue
    const ys = smd.map(pad => pad.y)
    const minX = Math.min(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
    const outward = minX < board.widthMm / 2 ? -1 : 1
    const limit = minX + outward * 0.25
    if (useR11LayerKeepout) {
      // In local multi-net routing (onlyNetSet), real board outline + mounting holes + fixed copper already
      // govern all boundaries; artificial outward keepout walls falsely seal edge Type-C connectors (e.g. USB1)
      // whose signals legally route under the connector shell on TOP.
      if (!onlyNetSet) {
        const connLayer = smd[0].layers[0]
        const hasOtherPadsInZone = allPads.some(
          p => p.ref !== ref && p.layers.includes(connLayer) &&
            p.y >= minY - 1 && p.y <= maxY + 1 &&
            (outward < 0 ? p.x < limit : p.x > limit)
        )
        if (!hasOtherPadsInZone) {
          connectorLayerKeepouts.push({ layer: connLayer, minY, maxY, outward, limit })
        }
      }
    } else {
      for (let iy = 0; iy < rows; iy++) {
        const y = gridOriginY + iy * step
        if (y < minY - 1 || y > maxY + 1) continue
        for (let ix = 0; ix < cols; ix++) {
          const x = gridOriginX + ix * step
          if (outward < 0 ? x < limit : x > limit) base[iy * cols + ix] = 1
        }
      }
    }
  }
  // R11-D: Track rotated fine-pitch IC pin outward escape chutes (for 45°/135°/225°/315° QFNs like ESP32 U3)
  const rotatedPinChutes: Array<{ pad: Pad; ux: number; uy: number }> = []
  for (const group of byRef.values()) {
    if (group.length < 6 || !group.some(pad => group.some(other => other !== pad && Math.hypot(other.x - pad.x, other.y - pad.y) <= 0.65))) continue
    const cx = (Math.min(...group.map(p => p.x)) + Math.max(...group.map(p => p.x))) / 2
    const cy = (Math.min(...group.map(p => p.y)) + Math.max(...group.map(p => p.y))) / 2
    for (const pad of group) {
      if (!pad.net || /^NC(?:_|$)/i.test(pad.net) || (nets.get(pad.net)?.length ?? 0) < 2) continue
      const neck = useR11FineTraceGrid
        ? Math.max(board.minTraceMm, ground(pad.net) ? 0.26 : power(pad.net) ? 0.3 : effectiveSigMm)
        : Math.max(board.minTraceMm, ground(pad.net) ? 0.26 : power(pad.net) ? 0.3 : 0.127)
      const short = Math.min(pad.w, pad.h), long = Math.max(pad.w, pad.h)
      if (long < short * 1.8) continue
      const row = group.filter(p => Math.abs(p.y - pad.y) < 0.05).length
      const col = group.filter(p => Math.abs(p.x - pad.x) < 0.05).length
      let dx = 0, dy = 0
      if (row > col && row >= 2) dy = Math.sign(pad.y - cy)
      else if (col >= 2) dx = Math.sign(pad.x - cx)
      if (!dx && !dy) {
        // R11-D: Check rotated fine-pitch SMD pins (e.g. 45°/135°/225°/315° QFN pads)
        if (useR11RotatedEscape && pad.rotation && Math.abs(pad.rotation % 90) > 5) {
          const rad = (pad.rotation * Math.PI) / 180
          // Long axis direction in world coordinates
          const lx = pad.w >= pad.h ? Math.cos(rad) : -Math.sin(rad)
          const ly = pad.w >= pad.h ? Math.sin(rad) : Math.cos(rad)
          const dotOut = lx * (pad.x - cx) + ly * (pad.y - cy)
          const sign = dotOut >= 0 ? 1 : -1
          rotatedPinChutes.push({ pad, ux: lx * sign, uy: ly * sign })
        }
        continue
      }
      // In local routing with full pad-body anchor scanning (usePadEscapeFix), skip legacy single-point
      // local-escape stubs that lock fine-pitch connector/IC pads (e.g. USB1.6, U16.14) to one wrong side.
      if (useR12CrystalUsbFallback && usePadEscapeFix && onlyNetSet) continue
      const halfLength = (dx ? pad.w : pad.h) / 2
      let escaped = false
      for (let extra = 0.5; extra <= 2.0001 && !escaped; extra = round(extra + step)) {
        const target = { x: pad.x + dx * (halfLength + extra), y: pad.y + dy * (halfLength + extra) }
        const tangent = dx ? target.y : target.x
        const tangentOrigin = dx ? gridOriginY : gridOriginX
        const alternatives = [...new Set([
          round(tangentOrigin + Math.round((tangent - tangentOrigin) / step) * step),
          round(tangentOrigin + Math.ceil((tangent - tangentOrigin) / step) * step),
          round(tangentOrigin + Math.floor((tangent - tangentOrigin) / step) * step),
        ])]
        for (const alternative of alternatives) {
          const access = dx
            ? { x: round(gridOriginX + Math.round((target.x - gridOriginX) / step) * step), y: alternative }
            : { x: alternative, y: round(gridOriginY + Math.round((target.y - gridOriginY) / step) * step) }
          const ix = Math.round((access.x - gridOriginX) / step), iy = Math.round((access.y - gridOriginY) / step)
          if (ix < 0 || ix >= cols || iy < 0 || iy >= rows || base[iy * cols + ix]) continue
          const accessCollision = pads.some(other => other.access && other.net !== pad.net &&
            Math.hypot(access.x - other.access.x, access.y - other.access.y) <
              widthFor(pad.net) / 2 + widthFor(other.net) / 2 + spacing + step / 2 - 1e-6)
          if (accessCollision) continue
          const clearance = neck / 2 + spacing
          const padCollision = pads.some(other => other !== pad && (!useR11FineTraceGrid || other.net !== pad.net) && segmentHitsRect(pad, access,
            other.x - other.w / 2 - clearance, other.x + other.w / 2 + clearance,
            other.y - other.h / 2 - clearance, other.y + other.h / 2 + clearance))
          if (padCollision) continue
          const trackCollision = [...tracks, ...roiObstacleTracks].some(track => track.points.slice(1).some((b, i) =>
            segmentDistance(pad, access, track.points[i], b) < clearance + track.widthMm / 2 - 1e-6))
          if (trackCollision || roiObstacleVias.some(v => distToSegment(v, pad, access) < clearance + v.outerMm / 2)) continue
          pad.access = access
          tracks.push({ id: 'local-escape-' + tracks.length, net: pad.net, layer: layerName[pad.layers[0]], widthMm: neck, points: [{ x: pad.x, y: pad.y }, access] })
          escaped = true
          break
        }
      }
    }
  }
  const tiedConnectorNets = new Set<string>()
  for (const pad of pads.filter(p => p.access && p.net)) {
    const tieKey = `${pad.ref}:${pad.net}`
    if (tiedConnectorNets.has(tieKey)) continue
    const siblings = pads.filter(p => p.ref === pad.ref && p.net === pad.net && p.access)
    if (siblings.length !== 2) continue
    const lower = siblings[0].y < siblings[1].y ? siblings[0] : siblings[1]
    const upper = lower === siblings[0] ? siblings[1] : siblings[0]
    if (Math.abs(upper.x - lower.x) > 0.05 || upper.y - lower.y > 3.0) continue
    const outward = Math.sign(upper.access!.x - upper.x)
    if (!outward || Math.sign(lower.access!.x - lower.x) !== outward) continue
    tiedConnectorNets.add(tieKey)
    const width = widthFor(upper.net)
    for (const laneOffset of [0.35, 0.75, 1.15]) {
      const lane = round(upper.x - outward * (Math.max(upper.w, lower.w) / 2 + laneOffset))
      const points: Point[] = [{ x: upper.x, y: upper.y }, { x: lane, y: upper.y }, { x: lane, y: lower.y }, { x: lower.x, y: lower.y }]
      const segments = points.slice(1).map((b, i) => ({ a: points[i], b }))
      const outOfBoard = segments.some(({ a, b }) => {
        const mx = Math.round(((a.x + b.x) / 2 - gridOriginX) / step), my = Math.round(((a.y + b.y) / 2 - gridOriginY) / step)
        return mx < 0 || mx >= cols || my < 0 || my >= rows || base[my * cols + mx]
      })
      if (outOfBoard) continue
      const padCollision = segments.some(({ a, b }) => pads.some(other => other.net !== upper.net && segmentHitsRect(a, b,
        other.x - other.w / 2 - width / 2 - spacing, other.x + other.w / 2 + width / 2 + spacing,
        other.y - other.h / 2 - width / 2 - spacing, other.y + other.h / 2 + width / 2 + spacing)))
      const trackCollision = segments.some(({ a, b }) => tracks.some(track => track.net !== upper.net && track.points.slice(1).some((end, i) =>
        segmentDistance(a, b, track.points[i], end) < width / 2 + track.widthMm / 2 + spacing - 1e-6)))
      if (padCollision || trackCollision) continue
      tracks.push({ id: 'local-usb-tie-' + tracks.length, net: upper.net, layer: 'TOP', widthMm: width, points })
      preconnectedPads.add(upper)
      preconnectedSources.set(upper.net, points.slice(1, -1).map(p => ({ ...p, net: upper.net, w: 0.1, h: 0.1, rotation: 0, shape: 'circle' as const, layers: [0], ref: upper.ref + '-tie' })))
      break
    }
  }
  for (const [net, endpoints] of nets) {
    if (!usb(net)) continue
    const connectorRef = endpoints[0].ref
    for (const [ref, group] of byRef) {
      if (ref === connectorRef) continue
      const pair = group.filter(pad => pad.net === net && endpoints.includes(pad))
      if (pair.length !== 2) continue
      const top = pair[0].y < pair[1].y ? pair[0] : pair[1]
      const bottom = top === pair[0] ? pair[1] : pair[0]
      const points: Point[] = [{ x: top.x, y: top.y }, { x: bottom.x, y: bottom.y }]
      const width = widthFor(net)
      const clearance = width / 2 + spacing
      const collision = pads.some(other => other.net !== net && segmentHitsRect(top, bottom,
        other.x - other.w / 2 - clearance, other.x + other.w / 2 + clearance,
        other.y - other.h / 2 - clearance, other.y + other.h / 2 + clearance)) ||
        tracks.some(track => track.net !== net && track.points.slice(1).some((end, i) =>
          segmentDistance(top, bottom, track.points[i], end) < clearance + track.widthMm / 2 - 1e-6))
      if (collision) continue
      tracks.push({ id: 'local-usb-link-' + tracks.length, net, layer: 'TOP', widthMm: width, points })
      usbLinks.set(net, { top, bottom, points })
      break
    }
  }
  const critical = (net: string) => crystal(net) || usb(net) || /^(?:USB_CC\d|NRST|PA12)$/i.test(net)
  const prioritize = (net: string) => critical(net) ? 0 : ground(net) ? 3 : power(net) ? 2 : 1
  const physicalPin = (endpoints: Pad[]) => Math.min(...endpoints.filter(pad => (byRef.get(pad.ref)?.length ?? 0) >= 24 && Number(pad.pin) > 0)
    .map(pad => Number(pad.pin)), Infinity)
  const turnOrder = (endpoints: Pad[]) => {
    const icPad = endpoints.find(pad => pad.access && (byRef.get(pad.ref)?.length ?? 0) >= 24)
    if (!icPad || !icPad.access) return 0
    const others = endpoints.filter(pad => pad.ref !== icPad.ref)
    if (!others.length) return 0
    const tx = others.reduce((s, p) => s + p.x, 0) / others.length
    const ty = others.reduce((s, p) => s + p.y, 0) / others.length
    const dx = icPad.access.x - icPad.x, dy = icPad.access.y - icPad.y
    if (Math.abs(dx) >= Math.abs(dy)) return -Math.sign(ty - icPad.y) * icPad.y
    return -Math.sign(tx - icPad.x) * icPad.x
  }
  const entries = [...nets].filter(([, ps]) => ps.length > 1)
    .sort(([a, ap], [b, bp]) => prioritize(a) - prioritize(b) ||
      (usb(a) && usb(b) && (netRoles?.rolesByNet.get(a)?.role === 'USB_DP' || /(?:DP|\+)$/i.test(a)) && (netRoles?.rolesByNet.get(b)?.role === 'USB_DM' || /(?:DM|DN|-)$/i.test(b)) ? -1
        : usb(a) && usb(b) && (netRoles?.rolesByNet.get(b)?.role === 'USB_DP' || /(?:DP|\+)$/i.test(b)) && (netRoles?.rolesByNet.get(a)?.role === 'USB_DM' || /(?:DM|DN|-)$/i.test(a)) ? 1 : 0) ||
      turnOrder(ap) - turnOrder(bp) || physicalPin(ap) - physicalPin(bp) || ap.length - bp.length || a.localeCompare(b))
  if (strategy?.netOrder && strategy.netOrder !== 'default') {
    const netSpan = (ps: Pad[]) => {
      const xs = ps.map(p => p.x), ys = ps.map(p => p.y)
      return (Math.max(...xs) - Math.min(...xs)) + (Math.max(...ys) - Math.min(...ys))
    }
    const cxBoard = board.widthMm / 2, cyBoard = board.heightMm / 2
    const netCenterDist = (ps: Pad[]) => {
      const mx = ps.reduce((s, p) => s + p.x, 0) / ps.length
      const my = ps.reduce((s, p) => s + p.y, 0) / ps.length
      return Math.hypot(mx - cxBoard, my - cyBoard)
    }
    if (strategy.netOrder === 'reverse') {
      entries.reverse()
    } else if (strategy.netOrder === 'short_first') {
      entries.sort(([a, ap], [b, bp]) => netSpan(ap) - netSpan(bp) || a.localeCompare(b))
    } else if (strategy.netOrder === 'long_first') {
      entries.sort(([a, ap], [b, bp]) => netSpan(bp) - netSpan(ap) || a.localeCompare(b))
    } else if (strategy.netOrder === 'center_out') {
      entries.sort(([a, ap], [b, bp]) => netCenterDist(ap) - netCenterDist(bp) || a.localeCompare(b))
    } else if (strategy.netOrder === 'high_fanout_first') {
      entries.sort(([a, ap], [b, bp]) => bp.length - ap.length || netSpan(bp) - netSpan(ap) || a.localeCompare(b))
    }
  }
  // R04: Identify 2-pin SMD passives for DFM-CROSS-01 soft avoidance (matches edaAnalyzer.ts rule exactly)
  const twoPinCrossZones: Array<{
    a: Point
    b: Point
    midX: number
    midY: number
    halfSpan: number
    layer: Layer
    ownNets: Set<string>
  }> = []
  if (useCleanDfm) {
    for (const fp of footprints) {
      const twoPin = fp.pads.filter(pad => pad.net && pad.width > 0 && pad.height > 0)
      if (twoPin.length !== 2) continue
      if (Math.max(fp.width, fp.height) > 4.5) continue
      const a = { x: round(fp.x + twoPin[0].x), y: round(fp.y + twoPin[0].y) }
      const b = { x: round(fp.x + twoPin[1].x), y: round(fp.y + twoPin[1].y) }
      if (useLocalRoi && !inRoiPt(a) && !inRoiPt(b)) continue
      const span = Math.hypot(b.x - a.x, b.y - a.y)
      if (span < 0.3) continue
      const fpLayer: Layer = (twoPin[0].layer ?? fp.layer) === 'BOTTOM' ? 1 : 0
      twoPinCrossZones.push({
        a,
        b,
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
        halfSpan: span / 2,
        layer: fpLayer,
        ownNets: new Set([twoPin[0].net!, twoPin[1].net!]),
      })
    }
  }

  // R11-B + R13: Negotiated congestion history across rip-up passes (tracks + vias; strictly soft cost, never relaxes DRC)
  const congestionHistory = useR11GuidedRipup ? activeLayers.map(() => new Float32Array(cells)) : null
  const viaCongestionHistory = useR11GuidedRipup && useR13SteinerAndDiffTune ? new Float32Array(cells) : null
  const congestedSiblingNets = new Set<string>()
  // Pre-flatten ROI obstacle segments once per routePcb call + 2mm spatial hash for O(1) isTightDiagonalSafe (zero behavior change)
  type ObsSegItem = { net: string; layer: PcbCopperLayer; halfW: number; c: Point; d: Point; minX: number; maxX: number; minY: number; maxY: number }
  const roiObsSegsByLayer = new Map<PcbCopperLayer, ObsSegItem[]>()
  const roiObsSegsAll: ObsSegItem[] = []
  const DIAG_CELL = 2.0
  const diagKey = (bx: number, by: number) => (bx + 2048) * 4096 + (by + 2048)
  const diagPadBucketsByLayer: Array<Map<number, Pad[]>> = activeLayers.map(() => new Map())
  const diagObsViaBuckets = new Map<number, PcbVia[]>()
  const diagObsSegBucketsByLayer: Array<Map<number, ObsSegItem[]>> = activeLayers.map(() => new Map())
  const diagInflate = Math.max(0.8, spacing + step + 0.5)
  const insertBox = <T>(map: Map<number, T[]>, minX: number, maxX: number, minY: number, maxY: number, item: T) => {
    const x0 = Math.floor(minX / DIAG_CELL), x1 = Math.floor(maxX / DIAG_CELL)
    const y0 = Math.floor(minY / DIAG_CELL), y1 = Math.floor(maxY / DIAG_CELL)
    for (let bx = x0; bx <= x1; bx++) {
      for (let by = y0; by <= y1; by++) {
        const k = diagKey(bx, by)
        let arr = map.get(k)
        if (!arr) { arr = []; map.set(k, arr) }
        arr.push(item)
      }
    }
  }
  if (useR12OffGridVia || useCleanDfm || useR11RotatedEscape) {
    for (const ft of roiObstacleTracks) {
      let arr = roiObsSegsByLayer.get(ft.layer)
      if (!arr) { arr = []; roiObsSegsByLayer.set(ft.layer, arr) }
      const li = layerIndex.get(ft.layer)
      const halfW = ft.widthMm / 2
      for (let i = 1; i < ft.points.length; i++) {
        const c = ft.points[i - 1], d = ft.points[i]
        const seg: ObsSegItem = { net: ft.net, layer: ft.layer, halfW, c, d, minX: Math.min(c.x, d.x), maxX: Math.max(c.x, d.x), minY: Math.min(c.y, d.y), maxY: Math.max(c.y, d.y) }
        arr.push(seg)
        roiObsSegsAll.push(seg)
        if (useR11RotatedEscape && li !== undefined) {
          const pad = halfW + diagInflate
          insertBox(diagObsSegBucketsByLayer[li], seg.minX - pad, seg.maxX + pad, seg.minY - pad, seg.maxY + pad, seg)
        }
      }
    }
    if (useR11RotatedEscape) {
      for (const pad of pads) {
        const r = Math.hypot(pad.w, pad.h) / 2 + diagInflate
        for (const li of pad.layers) {
          if (li >= 0 && li < numLayers) {
            insertBox(diagPadBucketsByLayer[li], pad.x - r, pad.x + r, pad.y - r, pad.y + r, pad)
          }
        }
      }
      for (const v of roiObstacleVias) {
        const r = v.outerMm / 2 + diagInflate
        insertBox(diagObsViaBuckets, v.x - r, v.x + r, v.y - r, v.y + r, v)
      }
    }
  }

  // Cache fixed-obstacle rasterization (foreign pads + roiObstacleTracks + roiObstacleVias + connector keepouts)
  // per trace width so multi-pass rip-up / repair / PathFinder never re-rasterizes 2,000+ unchanging obstacles (bit-for-bit identical!).
  const foreignFixedPads = onlyNetSet ? pads.filter(p => !p.net || !onlyNetSet.has(p.net)) : []
  const dynamicTargetPads = onlyNetSet ? pads.filter(p => Boolean(p.net && onlyNetSet.has(p.net))) : pads
  const fixedGridCache = new Map<string, { blocked: Uint8Array[]; viaBlocked: Uint8Array }>()
  const getFixedObstacleGrid = (width: number) => {
    const key = width.toFixed(4)
    const hit = fixedGridCache.get(key)
    if (hit) return hit
    const fBlocked = activeLayers.map(() => base.slice())
    for (const k of connectorLayerKeepouts) {
      if (k.layer < 0 || k.layer >= numLayers) continue
      const layerBuf = fBlocked[k.layer]
      for (let iy = 0; iy < rows; iy++) {
        const y = gridOriginY + iy * step
        if (y < k.minY - 1 || y > k.maxY + 1) continue
        const rowOff = iy * cols
        for (let ix = 0; ix < cols; ix++) {
          const x = gridOriginX + ix * step
          if (k.outward < 0 ? x < k.limit : x > k.limit) layerBuf[rowOff + ix] = 1
        }
      }
    }
    const fViaBlocked = base.slice()
    const mTrack = width / 2 + spacing
    const mVia = viaDiameter / 2 + spacing
    if (onlyNetSet) {
      for (const pad of foreignFixedPads) {
        const m = Math.max(mTrack, mVia)
        const rx = usePadEscapeFix && pad.rotation ? Math.hypot(pad.w, pad.h) / 2 + m : pad.w / 2 + m
        const ry = usePadEscapeFix && pad.rotation ? Math.hypot(pad.w, pad.h) / 2 + m : pad.h / 2 + m
        fill(pad.x, pad.y, rx, ry, (id, p) => {
          const d = usePadEscapeFix
            ? padCopperDistance(p.x, p.y, pad)
            : Math.hypot(Math.max(0, Math.abs(p.x - pad.x) - pad.w / 2), Math.max(0, Math.abs(p.y - pad.y) - pad.h / 2))
          if (d < mVia) fViaBlocked[id] = 1
          if (d < mTrack) for (const l of pad.layers) fBlocked[l][id] = 1
        })
      }
      for (const track of roiObstacleTracks) {
        if (onlyNetSet.has(track.net)) continue
        const layer = layerIndex.get(track.layer)
        if (layer === undefined) continue
        const gap = mTrack + track.widthMm / 2
        const holeGap = mVia + track.widthMm / 2
        const extra = Math.max(holeGap, gap)
        for (let i = 1; i < track.points.length; i++) {
          const a = track.points[i - 1], b = track.points[i]
          fillSegment(a, b, extra, (id, p) => {
            const d = distToSegment(p, a, b)
            if (d < gap) fBlocked[layer][id] = 1
            if (d < holeGap) fViaBlocked[id] = 1
          })
        }
      }
      for (const via of roiObstacleVias) {
        if (onlyNetSet.has(via.net)) continue
        const gap = mTrack + via.outerMm / 2
        const holeGap = mVia + via.outerMm / 2
        fill(via.x, via.y, Math.max(gap, holeGap), Math.max(gap, holeGap), (id, p) => {
          const d = Math.hypot(p.x - via.x, p.y - via.y)
          if (d < gap) for (let li = 0; li < numLayers; li++) fBlocked[li][id] = 1
          if (d < holeGap) fViaBlocked[id] = 1
        })
      }
    }
    const entry = { blocked: fBlocked, viaBlocked: fViaBlocked }
    fixedGridCache.set(key, entry)
    return entry
  }

  interface PfContext {
    presentTrack: Float32Array[]
    presentVia: Float32Array
    historyTrack: Float32Array[]
    historyVia: Float32Array
    ignoreSiblingTracks: boolean
  }
  function routeNet(net: string, endpoints: Pad[], allowMidTraceBranch = false, tightPack = false, allowCritViaFallback = false, hardViaCap = 0, pfCtx?: PfContext, strictDiagLimit = false) {
    const width = widthFor(net)
    const fixedGrid = getFixedObstacleGrid(width)
    const blocked = fixedGrid.blocked.map(b => b.slice())
    const viaBlocked = fixedGrid.viaBlocked.slice()
    const crossPenalty = useCleanDfm && twoPinCrossZones.length > 0 ? new Uint8Array(cells) : null
    if (crossPenalty) {
      // Bit 0 (1): TOP passive zone, Bit 1 (2): BOTTOM passive zone (same-layer always penalized; opposite-layer penalized on bends)
      for (const z of twoPinCrossZones) {
        if (z.ownNets.has(net)) continue
        const bit = z.layer === 1 ? 2 : 1
        fillSegment(z.a, z.b, 0.39, (id, p) => {
          if (distToSegment(p, z.a, z.b) <= 0.39) crossPenalty[id] |= bit
        })
      }
    }
    const isCriticalNoViaNet = usb(net) || crystal(net)
    const allShareTop = endpoints.every(p => p.layers.includes(0))
    const allShareBottom = endpoints.every(p => p.layers.includes(1))
    // R03 F3: Only forbid vias on USB/crystal when all pads actually share a single outer layer;
    // when a board physically places USB test points or crystal pads on opposite sides, allow transitions with high penalty.
    const fixedNoVia = forbidsCriticalVia(net)
    const noVias = fixedNoVia || (usePadEscapeFix
      ? isCriticalNoViaNet && (allShareTop || allShareBottom)
      : isCriticalNoViaNet)
    const singleLayerIndex = noVias && usePadEscapeFix ? (allShareTop ? 0 : 1) : 0
    const margin = width / 2 + spacing
    const viaMargin = viaDiameter / 2 + spacing
    for (const pad of dynamicTargetPads) {
      const m = Math.max(margin, viaMargin)
      const rx = usePadEscapeFix && pad.rotation ? Math.hypot(pad.w, pad.h) / 2 + m : pad.w / 2 + m
      const ry = usePadEscapeFix && pad.rotation ? Math.hypot(pad.w, pad.h) / 2 + m : pad.h / 2 + m
      fill(pad.x, pad.y, rx, ry, (id, p) => {
        const d = usePadEscapeFix
          ? padCopperDistance(p.x, p.y, pad)
          : Math.hypot(Math.max(0, Math.abs(p.x - pad.x) - pad.w / 2), Math.max(0, Math.abs(p.y - pad.y) - pad.h / 2))
        if (d < viaMargin) viaBlocked[id] = 1
        if (pad.net !== net && d < margin) for (const l of pad.layers) blocked[l][id] = 1
      })
    }
    for (const fp of crystalAreas) {
      // Bottom layer under the crystal stays clear for every net (the wiki asks
      // for a crystal keep-out); GND/XTAL may still reach the top-layer pads.
      fill(fp.x, fp.y, fp.width / 2, fp.height / 2, (id, p) => {
        if (Math.abs(p.x - fp.x) < fp.width / 2 && Math.abs(p.y - fp.y) < fp.height / 2) {
          viaBlocked[id] = 1
          if (!usePadEscapeFix || !crystal(net) || allShareTop) blocked[1][id] = 1
          if (!crystal(net) && !ground(net)) blocked[0][id] = 1
        }
      })
    }
    const dynTrackList = onlyNetSet
      ? (pfCtx?.ignoreSiblingTracks ? [] : tracks)
      : (pfCtx?.ignoreSiblingTracks ? roiObstacleTracks : [...tracks, ...roiObstacleTracks])
    for (const track of dynTrackList) {
      if (track.net === net) continue
      const layer = layerIndex.get(track.layer)
      if (layer === undefined) continue
      const gap = margin + track.widthMm / 2
      const holeGap = viaMargin + track.widthMm / 2
      const extra = Math.max(holeGap, gap)
      for (let i = 1; i < track.points.length; i++) {
        const a = track.points[i - 1], b = track.points[i]
        fillSegment(a, b, extra, (id, p) => {
          const d = distToSegment(p, a, b)
          if (d < gap) blocked[layer][id] = 1
          if (d < holeGap) viaBlocked[id] = 1
        })
      }
    }
    const dynViaList = onlyNetSet
      ? (pfCtx?.ignoreSiblingTracks ? [] : vias)
      : (pfCtx?.ignoreSiblingTracks ? roiObstacleVias : [...vias, ...roiObstacleVias])
    for (const via of dynViaList) {
      const sameNet = via.net === net
      const gap = margin + via.outerMm / 2
      const holeGap = viaMargin + via.outerMm / 2
      fill(via.x, via.y, Math.max(gap, holeGap), Math.max(gap, holeGap), (id, p) => {
        const d = Math.hypot(p.x - via.x, p.y - via.y)
        if (!sameNet && d < gap) for (let li = 0; li < numLayers; li++) blocked[li][id] = 1
        // Even same-net vias must keep hole-to-hole spacing; otherwise the
        // editor DRC reports "Other Spacing (Hole)" for overlapping drills.
        if (d < holeGap) viaBlocked[id] = 1
      })
    }
    const routedNetSet = new Set(tracks.filter(t => !t.id.startsWith('local-escape-')).map(t => t.net))
    const chutePenalty = (useR11RotatedEscape && (rotatedPinChutes.length > 0 || onlyNetSet))
      ? activeLayers.map(() => new Uint8Array(cells))
      : null
    for (const pad of pads) {
      if (!pad.access || pad.net === net) continue
      const access = pad.access
      const guard = margin + widthFor(pad.net) / 2
      const viaGuard = viaMargin + widthFor(pad.net) / 2
      fill(access.x, access.y, Math.max(guard, viaGuard), Math.max(guard, viaGuard), (id, p) => {
        const d = Math.hypot(p.x - access.x, p.y - access.y)
        if (d < guard) blocked[pad.layers[0]][id] = 1
        if (d < viaGuard) viaBlocked[id] = 1
      })
      // Keep a short outward escape chute clear on the pad's own layer for unrouted
      // fine-pitch pins so early traces cannot build a wall right across the IC face.
      // In local multi-net routing (onlyNetSet), use soft chutePenalty instead of hard blocked
      // so adjacent 0.50mm-pitch pins (e.g. USB1 / U16) never falsely seal each other off.
      if (!routedNetSet.has(pad.net)) {
        const dx = access.x - pad.x, dy = access.y - pad.y
        const len = Math.hypot(dx, dy)
        if (len > 1e-4) {
          const ux = dx / len, uy = dy / len
          const chuteEnd = { x: access.x + ux * 1.4, y: access.y + uy * 1.4 }
          const viaEnd = { x: access.x + ux * 0.8, y: access.y + uy * 0.8 }
          if (chutePenalty && onlyNetSet) {
            fillSegment(access, chuteEnd, guard, (id, p) => {
              if (distToSegment(p, access, chuteEnd) < guard) chutePenalty[pad.layers[0]][id] = 1
            })
          } else {
            fillSegment(access, chuteEnd, guard, (id, p) => {
              if (distToSegment(p, access, chuteEnd) < guard) blocked[pad.layers[0]][id] = 1
            })
            fillSegment(access, viaEnd, viaGuard, (id, p) => {
              if (distToSegment(p, access, viaEnd) < viaGuard) viaBlocked[id] = 1
            })
          }
        }
      }
    }
    // R11-D: Soft penalty along short outward escape chutes for unrouted rotated fine-pitch IC pins (e.g. 45° QFN U3)
    // Using soft cost (NOT hard block!) steers early sibling traces clear without falsely sealing 0.40mm-pitch neighbors.
    if (chutePenalty && rotatedPinChutes.length > 0) {
      for (const ch of rotatedPinChutes) {
        if (ch.pad.net === net || routedNetSet.has(ch.pad.net)) continue
        const halfLong = Math.max(ch.pad.w, ch.pad.h) / 2
        const chuteStart = { x: ch.pad.x + ch.ux * halfLong, y: ch.pad.y + ch.uy * halfLong }
        const chuteEnd = { x: ch.pad.x + ch.ux * (halfLong + 1.15), y: ch.pad.y + ch.uy * (halfLong + 1.15) }
        const guard = margin + widthFor(ch.pad.net) / 2
        const pl = ch.pad.layers[0]
        fillSegment(chuteStart, chuteEnd, guard, (id, p) => {
          if (distToSegment(p, chuteStart, chuteEnd) < guard) chutePenalty[pl][id] = 1
        })
      }
    }

    // R11-D: O(1) spatial-hash exact clearance check for tight 45° diagonal steps whose orthogonal corners touch adjacent pads/tracks
    const dynTracksForDiag = useR11RotatedEscape && !pfCtx?.ignoreSiblingTracks ? tracks.filter(t => t.net !== net) : []
    const dynViasForDiag = useR11RotatedEscape && !pfCtx?.ignoreSiblingTracks ? vias.filter(v => v.net !== net) : []
    const isTightDiagonalSafe = (p1: Point, p2: Point, l: number): boolean => {
      const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2
      const minX = Math.min(p1.x, p2.x), maxX = Math.max(p1.x, p2.x)
      const minY = Math.min(p1.y, p2.y), maxY = Math.max(p1.y, p2.y)
      const layerNm = activeLayers[l]
      const bk = diagKey(Math.floor(mx / DIAG_CELL), Math.floor(my / DIAG_CELL))
      const bucketPads = diagPadBucketsByLayer[l]?.get(bk)
      if (bucketPads) {
        const q1x = p1.x * 0.75 + p2.x * 0.25, q1y = p1.y * 0.75 + p2.y * 0.25
        const q3x = p1.x * 0.25 + p2.x * 0.75, q3y = p1.y * 0.25 + p2.y * 0.75
        for (const fp of bucketPads) {
          if (fp.net === net) continue
          const r = Math.hypot(fp.w, fp.h) / 2 + margin + step
          if (fp.x + r < minX || fp.x - r > maxX || fp.y + r < minY || fp.y - r > maxY) continue
          if (padCopperDistance(mx, my, fp) < margin + 0.002) return false
          if (padCopperDistance(q1x, q1y, fp) < margin + 0.002 || padCopperDistance(q3x, q3y, fp) < margin + 0.002) return false
        }
      }
      const bucketVias = diagObsViaBuckets.get(bk)
      if (bucketVias) {
        for (const fv of bucketVias) {
          if (fv.net === net) continue
          const g = margin + fv.outerMm / 2
          if (fv.x + g < minX || fv.x - g > maxX || fv.y + g < minY || fv.y - g > maxY) continue
          if (distToSegment(fv, p1, p2) < g + 0.002) return false
        }
      }
      for (const fv of dynViasForDiag) {
        const g = margin + fv.outerMm / 2
        if (fv.x + g < minX || fv.x - g > maxX || fv.y + g < minY || fv.y - g > maxY) continue
        if (distToSegment(fv, p1, p2) < g + 0.002) return false
      }
      const bucketSegs = diagObsSegBucketsByLayer[l]?.get(bk)
      if (bucketSegs) {
        for (const s of bucketSegs) {
          if (s.net === net) continue
          const g = margin + s.halfW
          if (s.maxX + g < minX || s.minX - g > maxX || s.maxY + g < minY || s.minY - g > maxY) continue
          if (segmentDistance(p1, p2, s.c, s.d) < g + 0.0003) return false
        }
      }
      for (const ft of dynTracksForDiag) {
        if (ft.layer !== layerNm) continue
        const g = margin + ft.widthMm / 2
        for (let i = 1; i < ft.points.length; i++) {
          const a = ft.points[i - 1], b = ft.points[i]
          if (Math.max(a.x, b.x) + g < minX || Math.min(a.x, b.x) - g > maxX) continue
          if (Math.max(a.y, b.y) + g < minY || Math.min(a.y, b.y) - g > maxY) continue
          if (segmentDistance(p1, p2, a, b) < g + 0.0003) return false
        }
      }
      return true
    }

    const starts = (pad: Pad, ignoreAccess = false) => {
      const anchors: number[] = []
      const origin = (!ignoreAccess && pad.access) ? pad.access : pad
      if (!ignoreAccess && pad.access) {
        fill(origin.x, origin.y, 0, 0, (id, p) => {
          if (round(p.x) !== origin.x || round(p.y) !== origin.y) return
          for (const l of pad.layers) {
            if ((!noVias || l === singleLayerIndex) && !blocked[l][id]) anchors.push(l * cells + id)
          }
        })
        return anchors
      }
      if (!usePadEscapeFix) {
        fill(origin.x, origin.y, 0.24, 0.24, (id, p) => {
          if (Math.hypot(p.x - origin.x, p.y - origin.y) > 0.24) return
          for (const l of pad.layers) {
            if ((!noVias || l === singleLayerIndex) && !blocked[l][id]) anchors.push(l * cells + id)
          }
        })
        return anchors
      }
      // R03 F3: Scan entire physical rotated pad copper body (plus half-grid rounding margin)
      const padBound = Math.max(0.24, Math.hypot(pad.w, pad.h) / 2 + step)
      const bodyTol = Math.max(0.08, step * 0.75)
      fill(origin.x, origin.y, padBound, padBound, (id, p) => {
        if (padCopperDistance(p.x, p.y, pad) > bodyTol) return
        for (const l of pad.layers) {
          if ((!noVias || l === singleLayerIndex) && !blocked[l][id]) anchors.push(l * cells + id)
        }
      })
      if (useR11GuidedRipup && anchors.length > 64) {
        // Cap giant through-hole / power pad anchor floods while keeping center + evenly spaced perimeter anchors per layer
        const byL = new Map<number, number[]>()
        for (const node of anchors) {
          const l = Math.floor(node / cells)
          const arr = byL.get(l) ?? []
          arr.push(node)
          byL.set(l, arr)
        }
        const capped: number[] = []
        const perLayerCap = Math.max(12, Math.floor(64 / Math.max(1, byL.size)))
        for (const arr of byL.values()) {
          if (arr.length <= perLayerCap) {
            capped.push(...arr)
          } else {
            // Keep center-closest anchor + evenly strided samples across the pad body
            let bestIdx = 0, bestD = Infinity
            for (let i = 0; i < arr.length; i++) {
              const p = point(arr[i] % cells)
              const d = Math.hypot(p.x - origin.x, p.y - origin.y)
              if (d < bestD) { bestD = d; bestIdx = i }
            }
            const picked = new Set<number>([arr[bestIdx]])
            const stride = arr.length / (perLayerCap - 1)
            for (let k = 0; k < perLayerCap - 1; k++) {
              picked.add(arr[Math.min(arr.length - 1, Math.floor(k * stride))])
            }
            capped.push(...picked)
          }
        }
        return capped
      }
      return anchors
    }
    const distances = new Float32Array(cells * numLayers)
    const parent = new Int32Array(cells * numLayers)
    const settled = new Uint8Array(cells * numLayers)
    const nodeVias = new Uint8Array(cells * numLayers)
    const nodeRun = new Uint8Array(cells * numLayers)
    const routedEndpoints = endpoints.filter(pad => !preconnectedPads.has(pad))
    // An isolated through-hole header must not prevent a no-via clock
    // from reaching the surface-mount oscillator and its load capacitors.
    if (fixedNoVia && routedEndpoints.length > 2) {
      routedEndpoints.sort((a, b) => a.layers.length - b.layers.length)
    }
    const connected = new Set<Pad>([routedEndpoints[0], ...(preconnectedSources.get(net) ?? [])])
    for (const pad of endpoints) if (preconnectedPads.has(pad)) connected.add(pad)
    const remaining = new Set(endpoints.filter(pad => !connected.has(pad)))
    const impossible = new Set<Pad>()
    const refCounts = endpoints.reduce((map, pad) => map.set(pad.ref, (map.get(pad.ref) ?? 0) + 1), new Map<string, number>())
    const connectorRef = endpoints[0].ref
    const protectionRef = [...refCounts].find(([ref, count]) => ref !== connectorRef && count === 2)?.[0]
    const protectionPads = protectionRef ? endpoints.filter(pad => pad.ref === protectionRef) : []
    while (remaining.size > 0) {
      let a: Pad | undefined
      let b: Pad | undefined
      let min = Infinity
      for (const from of connected) for (const to of remaining) {
        const d = Math.abs(from.x - to.x) + Math.abs(from.y - to.y)
        if (d < min) { min = d; a = from; b = to }
      }
      if (!a || !b) break
      if (usb(net) && protectionRef && !useR12CrystalUsbFallback) {
        let next: Pad | undefined
        let forcedSource: Pad | undefined
        const connectorRemaining = [...remaining].filter(pad => pad.ref === connectorRef)
        const protectionConnected = protectionPads.filter(pad => connected.has(pad))
        const protectionRemaining = protectionPads.filter(pad => remaining.has(pad))
        if (connectorRemaining.length) next = connectorRemaining[0]
        else if (!protectionConnected.length && protectionRemaining.length) next = [...protectionRemaining].sort((p, q) => p.y - q.y)[0]
        else if (protectionRemaining.length) {
          next = protectionRemaining[0]
          forcedSource = protectionConnected[0]
        } else {
          next = [...remaining][0]
          forcedSource = protectionConnected.length ? [...protectionConnected].sort((p, q) => q.y - p.y)[0] : undefined
        }
        if (next && remaining.has(next)) {
          b = next
          a = forcedSource
          let bestDistance = Infinity
          if (!a) for (const from of connected) {
            const d = Math.abs(from.x - next.x) + Math.abs(from.y - next.y)
            if (d < bestDistance) { bestDistance = d; a = from }
          }
        }
      }
      if (!a || !b) break
      const goal = b
      remaining.delete(goal)
      // Keep clean single-source `a` in Pass 1 (zero regressions!). When compressing vias (hardViaCap > 0),
      // also seed from existing same-net via-branches in `connected` so sibling pads reuse an existing via instead of adding a 3rd via.
      const seedOriginByNode = new Map<number, Point>()
      const seedPadByNode = new Map<number, Pad>()
      const sourceAnchors = starts(a)
      const seenSrcAnchors = new Set(sourceAnchors)
      for (const nodeId of sourceAnchors) {
        seedOriginByNode.set(nodeId, a.access ?? a)
        seedPadByNode.set(nodeId, a)
      }
      // R13 Steiner via-reuse in Pass 1: when a net already placed a same-net via or already connected a pad on
      // another layer (e.g. BOTTOM test point TP1.1 while `a` is TOP IC pin), seed from those existing layer-bridge
      // points directly in Pass 1 so the net reuses its existing via instead of dropping redundant extra vias (<=2/net!).
      if (useR13SteinerAndDiffTune && connected.size > 1) {
        for (const sv of vias) {
          if (sv.net !== net) continue
          const vx = Math.round((sv.x - gridOriginX) / step)
          const vy = Math.round((sv.y - gridOriginY) / step)
          if (vx < 0 || vx >= cols || vy < 0 || vy >= rows) continue
          const vc = vy * cols + vx
          for (let l = 0; l < numLayers; l++) {
            if (blocked[l][vc]) continue
            const nid = l * cells + vc
            if (!seenSrcAnchors.has(nid)) {
              seenSrcAnchors.add(nid)
              seedOriginByNode.set(nid, { x: sv.x, y: sv.y })
              seedPadByNode.set(nid, a)
              sourceAnchors.push(nid)
            }
          }
        }
        const aLayerSet = new Set(a.layers)
        for (const cPad of connected) {
          if (cPad === a) continue
          if (cPad.ref.endsWith('-branch') && hardViaCap === 0) continue
          if (cPad.ref.endsWith('-link') || cPad.ref.endsWith('-tie')) continue
          if (hardViaCap === 0 && cPad.layers.every(l => aLayerSet.has(l))) continue
          const op = cPad.access ?? cPad
          const padAnchors = starts(cPad)
          const cap = Math.min(8, padAnchors.length)
          const stride = cap > 0 && padAnchors.length > cap ? padAnchors.length / cap : 1
          for (let k = 0; k < cap; k++) {
            if (sourceAnchors.length >= 96) break
            const nid = padAnchors[Math.min(padAnchors.length - 1, Math.floor(k * stride))]
            if (!seenSrcAnchors.has(nid)) {
              seenSrcAnchors.add(nid)
              seedOriginByNode.set(nid, op)
              seedPadByNode.set(nid, cPad)
              sourceAnchors.push(nid)
            }
          }
        }
      }
      const goalAnchors = starts(goal)
      const goals = new Set(goalAnchors)
      const heap: Array<[number, number]> = []
      function push(item: [number, number]) {
        let i = heap.length
        while (i > 0 && heap[(i - 1) >> 1][0] > item[0]) {
          heap[i] = heap[(i - 1) >> 1]
          i = (i - 1) >> 1
        }
        heap[i] = item
      }
      function pop() {
        const first = heap[0], last = heap.pop()!
        if (!heap.length) return first[1]
        let i = 0
        while (i * 2 + 1 < heap.length) {
          let child = i * 2 + 1
          if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++
          if (heap[child][0] >= last[0]) break
          heap[i] = heap[child]
          i = child
        }
        heap[i] = last
        return first[1]
      }
      const target = goal.access ?? goal
      const source = a.access ?? a
      const goalLayerSet = new Set(goal.layers)
      const existingNetVias = useCleanDfm ? vias.filter(v => v.net === net).length : 0
      const runSearch = (
        marginMm: number,
        maxExpansions: number,
        hWeight = 1.15,
        fallbackGuided = false,
        allowViaOverride = false,
        customSeeds?: number[],
        allowedLayers?: Set<number>
      ) => {
        const effNoVias = fixedNoVia || (noVias && !allowViaOverride && !(hardViaCap > 0 && allowCritViaFallback))
        const heuristic = (p: Point, layerIdx: number) => {
          const dx = Math.abs(p.x - target.x) / step
          const dy = Math.abs(p.y - target.y) / step
          const baseH = (Math.max(dx, dy) + 0.72 * Math.min(dx, dy)) * hWeight
          if (fallbackGuided && !goalLayerSet.has(layerIdx)) return baseH + (numLayers >= 4 ? 12 : 5)
          return baseH
        }
        const activeSeeds = customSeeds ?? sourceAnchors
        let boxMinX = Math.min(source.x, target.x)
        let boxMaxX = Math.max(source.x, target.x)
        let boxMinY = Math.min(source.y, target.y)
        let boxMaxY = Math.max(source.y, target.y)
        if (useR13SteinerAndDiffTune && activeSeeds.length > 0) {
          for (const sid of activeSeeds) {
            const sp = point(sid % cells)
            if (sp.x < boxMinX) boxMinX = sp.x
            if (sp.x > boxMaxX) boxMaxX = sp.x
            if (sp.y < boxMinY) boxMinY = sp.y
            if (sp.y > boxMaxY) boxMaxY = sp.y
          }
        }
        const minRouteX = Math.max(0, Math.floor((boxMinX - marginMm - gridOriginX) / step))
        const maxRouteX = Math.min(cols - 1, Math.ceil((boxMaxX + marginMm - gridOriginX) / step))
        const minRouteY = Math.max(0, Math.floor((boxMinY - marginMm - gridOriginY) / step))
        const maxRouteY = Math.min(rows - 1, Math.ceil((boxMaxY + marginMm - gridOriginY) / step))
        heap.length = 0
        distances.fill(Infinity)
        settled.fill(0)
        for (const id of activeSeeds) {
          if (allowedLayers && !allowedLayers.has(Math.floor(id / cells))) continue
          distances[id] = 0
          parent[id] = -1
          nodeVias[id] = 0
          nodeRun[id] = 0
          push([heuristic(point(id % cells), Math.floor(id / cells)), id])
        }
        let found = -1
        let expanded = 0
        while (heap.length > 0 && goals.size && expanded < maxExpansions) {
          const id = pop()
          if (settled[id]) continue
          settled[id] = 1
          expanded++
          if (goals.has(id)) { found = id; break }
          const cell = id % cells, l = Math.floor(id / cells)
          const x = cell % cols, y = Math.floor(cell / cols)
          const visit = (next: number, layer: Layer, cost: number) => {
            const nx = next % cols, ny = Math.floor(next / cols)
            if (nx < minRouteX || nx > maxRouteX || ny < minRouteY || ny > maxRouteY) return
            const node = layer * cells + next, d = distances[id] + cost
            if (!settled[node] && !blocked[layer][next] && d < distances[node]) {
              distances[node] = d
              parent[node] = id
              nodeVias[node] = layer !== l ? Math.min(255, nodeVias[id] + 1) : nodeVias[id]
              const prevNode = parent[id]
              nodeRun[node] = (layer === l && prevNode >= 0 && (node - id) === (id - prevNode))
                ? Math.min(255, nodeRun[id] + 1)
                : 1
              push([d + heuristic(point(next), layer), node])
            }
          }
          for (const [dx, dy] of directions) {
            if (x + dx < 0 || x + dx >= cols || y + dy < 0 || y + dy >= rows) continue
            const nextCell = cell + dx + dy * cols
            if (blocked[l][nextCell]) continue
            if (dx && dy && (blocked[l][cell + dx] || blocked[l][cell + dy * cols])) {
              if (!useR11RotatedEscape || !isTightDiagonalSafe(point(cell), point(nextCell), l)) continue
            }
            const prev = parent[id]
            const bend = prev >= 0 && prev % cells !== cell && cell - (prev % cells) !== dx + dy * cols
            // Penalize long diagonal runs (1.72 vs 1.0 orthogonal) so H/V trunks stay clean while short 45° corners remain preferred over 90° bends
            let penalty = bend ? (fallbackGuided ? Math.max(1.2, strategy?.bendPenalty ?? 0.3) : (strategy?.bendPenalty ?? 0.3)) : 0
            // Prefer 45° transitions and avoid short runs (<0.5mm) and long diagonals (>2.6mm).
            const rawStyleWeight = input.onlyNet || strategy?.strict45Style ? 12 : useCleanDfm ? 7 : 0
            const styleWeight = fallbackGuided ? 0 : (strictDiagLimit ? 14 : rawStyleWeight)
            if ((styleWeight > 0 || strictDiagLimit || (useCleanDfm && dx && dy && !bend)) && prev >= 0 && (bend || (dx && dy))) {
              const run = nodeRun[id]
              if (strictDiagLimit && !bend && dx && dy && run * step * Math.SQRT2 >= 2.45) continue
              if (bend && styleWeight > 0) {
                const px = (prev % cells) % cols, py = Math.floor((prev % cells) / cols)
                if ((x - px) * dx + (y - py) * dy <= 0) penalty += styleWeight
                if (run * step * (x === px || y === py ? 1 : Math.SQRT2) < 0.52) penalty += styleWeight
              } else if (!bend && dx && dy && run * step * Math.SQRT2 >= 2.40) {
                penalty += Math.max(22, styleWeight * 2.0)
              }
            }
            const cpMask = crossPenalty ? crossPenalty[nextCell] : 0
            const sameLayerCross = cpMask !== 0 && ((l === 0 && (cpMask & 1) !== 0) || (l === 1 && (cpMask & 2) !== 0))
            const crossExtra = cpMask !== 0 && (sameLayerCross || bend) ? (fallbackGuided ? 24 : 260) : 0
            const chuteExtra = chutePenalty && chutePenalty[l][nextCell] ? (fallbackGuided ? 6 : 14) : 0
            const congExtra = pfCtx
              ? (pfCtx.presentTrack[l][nextCell] + pfCtx.historyTrack[l][nextCell])
              : (congestionHistory ? congestionHistory[l][nextCell] : 0)
            const layerBias = (fallbackGuided || pfCtx || hardViaCap > 0) ? 0 : (strategy?.layerBiasBottom ?? 0.15)
            const layerExtra = l >= 2 ? (fallbackGuided || pfCtx || hardViaCap > 0 ? 0 : 0.08) : (layerBias >= 0 ? (l === 1 ? layerBias : 0) : (l === 1 ? 0 : -layerBias))
            // Wall-hugging tight channel packing on retry passes: tiny cost on open-center cells so traces pack cleanly along corridor walls
            let packExtra = 0
            if (tightPack) {
              const nx = nextCell % cols, ny = Math.floor(nextCell / cols)
              const adjWall =
                (nx > 0 && blocked[l][nextCell - 1]) ||
                (nx + 1 < cols && blocked[l][nextCell + 1]) ||
                (ny > 0 && blocked[l][nextCell - cols]) ||
                (ny + 1 < rows && blocked[l][nextCell + cols])
              if (!adjWall) packExtra = 0.22
            }
            visit(nextCell, l, (dx && dy ? 1.72 : 1) + penalty + layerExtra + crossExtra + chuteExtra + congExtra + packExtra)
          }
          if (!effNoVias && !viaBlocked[cell] && !(parent[id] >= 0 && parent[id] % cells === cell)) {
            const isSigNet = !power(net) && !ground(net)
            const usedVias = useCleanDfm && isSigNet ? existingNetVias + nodeVias[id] : 0
            const onWrongLayer = !goalLayerSet.has(l)
            const capHit = hardViaCap > 0
              ? usedVias >= hardViaCap
              : (useCleanDfm && isSigNet && !fallbackGuided && usedVias >= 2)
            if (capHit) {
              // Strictly enforce PCB-VIA-LIMIT-01 (<=2 vias/signal net) during Pass 1;
              // Pass 2 (fallbackGuided) allows mandatory layer transitions into goalLayerSet without +120 penalty.
            } else {
              const baseViaPenalty =
                (isCriticalNoViaNet && !fallbackGuided ? Math.max(32, (strategy?.viaCost ?? 13) * 2.5) : (strategy?.viaCost ?? 13)) +
                (pfCtx ? (pfCtx.presentVia[cell] + pfCtx.historyVia[cell]) : 0)
              for (let nl = 0; nl < numLayers; nl++) {
                if (nl === l) continue
                if (allowedLayers && !allowedLayers.has(nl)) continue
                const mandatoryToGoal = onWrongLayer && goalLayerSet.has(nl)
                const viaLimitExtra = useCleanDfm && isSigNet && usedVias >= 2 && !mandatoryToGoal ? 120 : 0
                visit(cell, nl, baseViaPenalty + viaLimitExtra)
              }
            }
          }
        }
        totalExpandedNodes += expanded
        return { found, expanded }
      }
      const baseMaxNodes = pfCtx
        ? (numLayers >= 4 ? Math.min(18_000, strategy?.maxSearchNodes ?? 18_000) : (strategy?.maxSearchNodes ?? 25_000))
        : hardViaCap > 0
          ? Math.min(18_000, strategy?.maxSearchNodes ?? 18_000)
          : (strategy?.maxSearchNodes ?? 140_000)
      const gridScale = (pfCtx || hardViaCap > 0) ? 1 : (useScaledBudget && useLocalRoi && step < 0.2 ? Math.min(2.5, 0.2 / step) : 1)
      const maxNodes = Math.round(baseMaxNodes * gridScale)
      const fastNodes = Math.min(45_000, Math.max(5_000, Math.floor(maxNodes * 0.52)))
      let searchRes = (pfCtx && numLayers >= 4)
        ? runSearch(32, maxNodes, 2.2, true)
        : runSearch(useR11GuidedRipup ? 12 : 10, fastNodes, 1.15, false)
      let end = searchRes.found
      let lastExpanded = searchRes.expanded
      let pass2Seeds: number[] | undefined
      if (end < 0 && sourceAnchors.length && goals.size && (pfCtx || maxNodes > fastNodes)) {
        // If a pad had a single-point access stub that trapped it, unlock full pad-body anchors on Pass 2,
        // and also seed from other already-connected real pads (e.g. a BOTTOM pad when source is TOP) and existing same-net vias!
        if (useR12CrystalUsbFallback && (a.access || goal.access)) {
          if (a.access) {
            const fullSrc = starts(a, true)
            if (fullSrc.length > sourceAnchors.length) pass2Seeds = fullSrc
          }
          if (goal.access) {
            for (const gId of starts(goal, true)) goals.add(gId)
          }
        }
        if (useR13SteinerAndDiffTune && connected.size > 1) {
          const baseSeeds = pass2Seeds ? [...pass2Seeds] : [...sourceAnchors]
          const seenSeed = new Set(baseSeeds)
          const coveredLayers = new Set(baseSeeds.map(id => Math.floor(id / cells)))
          const otherPads = [...connected].filter(
            cPad => cPad !== a && !cPad.ref.endsWith('-branch') && !cPad.ref.endsWith('-link') && !cPad.ref.endsWith('-tie')
          )
          // Prioritize already-connected pads on layers NOT yet covered by sourceAnchors (e.g., BOTTOM pad TP1.1 when source is TOP)
          otherPads.sort((u, v) => {
            const uNew = u.layers.some(l => !coveredLayers.has(l)) ? 0 : 1
            const vNew = v.layers.some(l => !coveredLayers.has(l)) ? 0 : 1
            return uNew - vNew
          })
          // Cap per-pad seed budget (<=10 strided anchors) so large TOP pads never starve BOTTOM/INNER connected pads!
          for (const cPad of otherPads) {
            const op = cPad.access ?? cPad
            const padAnchors = starts(cPad)
            if (!padAnchors.length) continue
            const perPadCap = 10
            const stepStride = padAnchors.length > perPadCap ? padAnchors.length / perPadCap : 1
            for (let k = 0; k < Math.min(perPadCap, padAnchors.length); k++) {
              const nid = padAnchors[Math.min(padAnchors.length - 1, Math.floor(k * stepStride))]
              if (!seenSeed.has(nid)) {
                seenSeed.add(nid)
                seedOriginByNode.set(nid, op)
                seedPadByNode.set(nid, cPad)
                baseSeeds.push(nid)
              }
            }
          }
          // Also seed from existing same-net vias on ALL unblocked layers so multi-pad nets reuse an existing via (<=2 vias total!)
          for (const sv of vias) {
            if (sv.net !== net) continue
            const vx = Math.round((sv.x - gridOriginX) / step)
            const vy = Math.round((sv.y - gridOriginY) / step)
            if (vx < 0 || vx >= cols || vy < 0 || vy >= rows) continue
            const vc = vy * cols + vx
            for (let l = 0; l < numLayers; l++) {
              if (blocked[l][vc]) continue
              const nid = l * cells + vc
              if (!seenSeed.has(nid)) {
                seenSeed.add(nid)
                seedOriginByNode.set(nid, { x: sv.x, y: sv.y })
                seedPadByNode.set(nid, a)
                baseSeeds.push(nid)
              }
            }
          }
          if (baseSeeds.length > (pass2Seeds ? pass2Seeds.length : sourceAnchors.length)) {
            pass2Seeds = baseSeeds
          }
        }
        // R13 same-layer Steiner shortcut: when MST picked a cross-layer nearest pad `a` (e.g., BOTTOM TP directly under TOP IC pin)
        // but another already-connected pad or existing same-net via IS on goal's layer, try connecting directly on goal's layer first (0 extra vias!).
        if (useR13SteinerAndDiffTune && pass2Seeds && !a.layers.some(l => goalLayerSet.has(l))) {
          const sameGoalLayerSeeds = pass2Seeds.filter(id => goalLayerSet.has(Math.floor(id / cells)))
          if (sameGoalLayerSeeds.length > 0) {
            const slRes = runSearch(36, Math.min(maxNodes, 12_000), 2.4, true, false, sameGoalLayerSeeds, goalLayerSet)
            if (slRes.found >= 0) {
              end = slRes.found
              lastExpanded = slRes.expanded
            }
          }
        }
        if (end < 0 && !(pfCtx && numLayers >= 4)) {
          searchRes = runSearch(useR11GuidedRipup ? 36 : 32, maxNodes, useR11GuidedRipup ? 3.8 : 1.15, useR11GuidedRipup, false, pass2Seeds)
          end = searchRes.found
          lastExpanded = searchRes.expanded
        }
      }
      // R13-C via-cap alternate-layer trunk: when compressing vias (hardViaCap > 0) and the net already has a via
      // on another layer (e.g. BOTTOM), try starting strictly from those other-layer seeds first so A* rides the
      // existing via trunk instead of staying on TOP and needing 2 more vias later!
      if (end < 0 && hardViaCap > 0 && existingNetVias > 0) {
        const altLayerSeeds = (pass2Seeds ?? sourceAnchors).filter(id => !goalLayerSet.has(Math.floor(id / cells)))
        if (altLayerSeeds.length > 0) {
          const altRes = runSearch(36, Math.min(maxNodes, 18_000), 1.8, true, true, altLayerSeeds)
          if (altRes.found >= 0) {
            end = altRes.found
            lastExpanded = altRes.expanded
          }
        }
      }
      // R13-ML: On 4L-8L boards where multi-layer A* exhausted maxNodes exploring all layers simultaneously,
      // try focused 2-layer / 3-layer searches: first other-layer already-connected seeds (e.g. BOTTOM pad or existing
      // same-net via on INNER layer when source+goal are on TOP), then outer layers (TOP+BOTTOM), then each inner layer.
      if (end < 0 && (hardViaCap === 0 || existingNetVias < hardViaCap) && useR13SteinerAndDiffTune && numLayers >= 4 && lastExpanded >= maxNodes) {
        const mlSeeds = pass2Seeds ?? sourceAnchors
        const mlBudget = pfCtx ? 14_000 : Math.min(maxNodes, 22_000)
        // 1. Dedicated other-layer connected-seed search (low hWeight=1.35 wraps smoothly around BGA/IC cores!)
        if (pass2Seeds && pass2Seeds.length > sourceAnchors.length) {
          const altLayers = new Set<number>()
          for (const sid of pass2Seeds) {
            const sl = Math.floor(sid / cells)
            if (!a.layers.includes(sl)) altLayers.add(sl)
          }
          for (const altL of altLayers) {
            if (end >= 0) break
            const altSeeds = pass2Seeds.filter(sid => Math.floor(sid / cells) === altL)
            if (!altSeeds.length) continue
            const altRes = runSearch(36, mlBudget, 1.35, true, false, altSeeds, new Set<number>([altL, ...goal.layers]))
            if (altRes.found >= 0) {
              end = altRes.found
              lastExpanded = altRes.expanded
            }
          }
        }
        const outerLayers = new Set<number>([0, 1])
        const hasOuterSrc = mlSeeds.some(id => outerLayers.has(Math.floor(id / cells)))
        const hasOuterDst = goalAnchors.some(id => outerLayers.has(Math.floor(id / cells)))
        if (end < 0 && hasOuterSrc && hasOuterDst) {
          const outerRes = runSearch(32, mlBudget, 1.8, true, false, mlSeeds, outerLayers)
          if (outerRes.found >= 0) {
            end = outerRes.found
            lastExpanded = outerRes.expanded
          }
        }
        if (end < 0 && !noVias) {
          const innerBudget = pfCtx ? 12_000 : Math.min(maxNodes, 18_000)
          for (let il = 2; il < numLayers && end < 0; il++) {
            const focusedLayers = new Set<number>([...a.layers, ...goal.layers, il])
            const innerRes = runSearch(32, innerBudget, 1.6, true, false, mlSeeds, focusedLayers)
            if (innerRes.found >= 0) {
              end = innerRes.found
              lastExpanded = innerRes.expanded
            }
          }
        }
      }
      // R13-SV: Sparse-Via 2-Stage Waypoint Fallback for cross-layer nets whose forward search hit maxNodes
      // because legal vias are sparse (e.g. dense 6L/8L HDI boards where the closest legal via is 6-10mm away!).
      let sparseViaBridge: { srcNodes: Array<{ pt: Point; layer: number }>; via: Point; dstLayer: number; dstPts: Point[]; srcOrigin: Point } | null = null
      if (
        end < 0 &&
        (hardViaCap === 0 || existingNetVias < hardViaCap) &&
        useR13SteinerAndDiffTune &&
        !noVias &&
        numLayers >= 2 &&
        lastExpanded >= maxNodes &&
        (sparseViaAttemptsByNet.get(net) ?? 0) < (pfCtx ? 4 : 2) &&
        sourceAnchors.length > 0 &&
        goals.size > 0 &&
        !a.layers.some(l => goalLayerSet.has(l))
      ) {
        sparseViaAttemptsByNet.set(net, (sparseViaAttemptsByNet.get(net) ?? 0) + 1)
        const srcL = a.layers[0]
        const dstL = goal.layers[0]
        // Fast O(cells/4) bounded top-K scan (zero 200k array sort!) within +/-16mm of source/target midpoint
        const midX = (source.x + target.x) / 2
        const midY = (source.y + target.y) / 2
        const svRad = Math.max(16, Math.hypot(source.x - target.x, source.y - target.y) + 8)
        const ix0 = Math.max(0, Math.floor((midX - svRad - gridOriginX) / step))
        const ix1 = Math.min(cols - 1, Math.ceil((midX + svRad - gridOriginX) / step))
        const iy0 = Math.max(0, Math.floor((midY - svRad - gridOriginY) / step))
        const iy1 = Math.min(rows - 1, Math.ceil((midY + svRad - gridOriginY) / step))
        const diverseVias: Array<{ cell: number; p: Point; score: number }> = []
        const stride = step <= 0.1 ? 2 : 1
        const topPool: Array<{ cell: number; p: Point; score: number }> = []
        for (let iy = iy0; iy <= iy1; iy += stride) {
          const rowOff = iy * cols
          const py = round(gridOriginY + iy * step)
          for (let ix = ix0; ix <= ix1; ix += stride) {
            const c = rowOff + ix
            if (viaBlocked[c] || blocked[dstL][c]) continue
            let hasSrcOrInner = !blocked[srcL][c]
            if (!hasSrcOrInner && numLayers >= 4) {
              for (let il = 2; il < numLayers; il++) {
                if (!blocked[il][c]) { hasSrcOrInner = true; break }
              }
            }
            if (!hasSrcOrInner) continue
            const px = round(gridOriginX + ix * step)
            const pfPen = pfCtx ? (pfCtx.presentVia[c] + pfCtx.historyVia[c]) * 0.25 : 0
            const d = Math.hypot(px - source.x, py - source.y) + Math.hypot(px - target.x, py - target.y) + pfPen
            if (topPool.length < 160 || d < topPool[topPool.length - 1].score) {
              topPool.push({ cell: c, p: { x: px, y: py }, score: d })
              topPool.sort((u, v) => u.score - v.score)
              if (topPool.length > 160) topPool.pop()
            }
          }
        }
        for (const vc of topPool) {
          if (diverseVias.length >= 12) break
          if (diverseVias.every(dv => Math.hypot(dv.p.x - vc.p.x, dv.p.y - vc.p.y) >= 0.65)) {
            diverseVias.push(vc)
          }
        }
        const savedGoals = new Set(goals)
        for (const vc of diverseVias) {
          const viaSrcNode = srcL * cells + vc.cell
          const viaDstNode = dstL * cells + vc.cell
          // Leg 2 first (usually shorter/tighter on BGA outer side), then Leg 1 (srcL or srcL + inner layers)!
          goals.clear()
          for (const g of savedGoals) goals.add(g)
          const leg2 = runSearch(32, 12_000, 2.8, true, false, [viaDstNode], new Set([dstL]))
          if (leg2.found < 0) continue
          const dstPts: Point[] = []
          for (let cur = leg2.found; cur >= 0; cur = parent[cur]) {
            dstPts.push(point(cur % cells))
          }
          dstPts.reverse()
          // Leg 1: single-layer srcL first, then focused (srcL + inner layer) if srcL is walled off
          goals.clear()
          if (!blocked[srcL][vc.cell]) goals.add(viaSrcNode)
          let leg1 = goals.size > 0
            ? runSearch(32, 10_000, 2.8, true, false, sourceAnchors, new Set([srcL]))
            : { found: -1, expanded: 0 }
          if (leg1.found < 0 && numLayers >= 4) {
            for (let il = 2; il < numLayers && leg1.found < 0; il++) {
              if (blocked[il][vc.cell]) continue
              goals.clear()
              goals.add(il * cells + vc.cell)
              if (!blocked[srcL][vc.cell]) goals.add(viaSrcNode)
              leg1 = runSearch(32, 10_000, 2.8, true, false, sourceAnchors, new Set([srcL, il]))
            }
          }
          if (leg1.found < 0) continue
          const srcNodes: Array<{ pt: Point; layer: number }> = []
          let sRoot = leg1.found
          for (let cur = leg1.found; cur >= 0; cur = parent[cur]) {
            srcNodes.push({ pt: point(cur % cells), layer: Math.floor(cur / cells) })
            sRoot = cur
          }
          srcNodes.reverse()
          sparseViaBridge = {
            srcNodes,
            via: vc.p,
            dstLayer: dstL,
            dstPts,
            srcOrigin: seedOriginByNode.get(sRoot) ?? source,
          }
          end = leg2.found
          lastExpanded = leg1.expanded + leg2.expanded
          break
        }
        if (!sparseViaBridge) {
          goals.clear()
          for (const g of savedGoals) goals.add(g)
        }
      }
      // R12-B: Single-layer-first with high-penalty via fallback ONLY when a critical crystal/USB net physically
      // already touches another layer via through-hole/bottom pads (e.g. OSC32_IN/OUT with through-hole H2) AND
      // single-layer search is physically walled off. Never drops vias on pure TOP-only SMD crystals (prevents SI-NO-VIA-01).
      const hasMultiLayerPad = endpoints.some(p => p.layers.length > 1 || !p.layers.includes(0))
      if (end < 0 && noVias && !fixedNoVia && hasMultiLayerPad && useR12CrystalUsbFallback && (allowCritViaFallback || entries.length <= 1) && lastExpanded < maxNodes) {
        // Enable anchors on ALL legal layers of source/goal (including through-hole pads and via branches on BOTTOM)
        const extraGoals = new Set(goals)
        if (!goal.access) {
          const gBound = Math.max(0.24, Math.hypot(goal.w, goal.h) / 2 + step)
          const gTol = Math.max(0.08, step * 0.75)
          fill(goal.x, goal.y, gBound, gBound, (id, p) => {
            if (padCopperDistance(p.x, p.y, goal) > gTol) return
            for (const l of goal.layers) if (!blocked[l][id]) extraGoals.add(l * cells + id)
          })
          for (const g of extraGoals) goals.add(g)
        }
        const extraSeeds = [...sourceAnchors]
        if (!a.access) {
          const sBound = Math.max(0.24, Math.hypot(a.w, a.h) / 2 + step)
          const sTol = Math.max(0.08, step * 0.75)
          const seedSet = new Set(extraSeeds)
          fill(a.x, a.y, sBound, sBound, (id, p) => {
            if (padCopperDistance(p.x, p.y, a) > sTol) return
            for (const l of a.layers) if (!blocked[l][id] && !seedSet.has(l * cells + id)) {
              seedSet.add(l * cells + id)
              extraSeeds.push(l * cells + id)
            }
          })
        }
        if (extraSeeds.length > 0 && goals.size > 0) {
          searchRes = runSearch(32, maxNodes, 1.8, false, true, extraSeeds.slice(0, 64))
          end = searchRes.found
          lastExpanded = searchRes.expanded
        }
      }

      // R12-A + R13: Continuous 20um off-grid legal via escape bridge for corridor-blocked pockets (strict DRC, zero relaxation).
      // Also runs fast 600-node goal-side reverse BFS when forward search exhausted maxNodes (catches trapped BGA balls like U6.A3!).
      let srcOffGridBridge: { fromPts: Point[]; fromLayer: number; via: Point; viaOuterMm: number; landLayer: number; srcOrigin: Point } | null = null
      let dstOffGridBridge: { via: Point; viaOuterMm: number; toLayer: number; toPts: Point[] } | null = null
      if (
        end < 0 &&
        (hardViaCap === 0 || existingNetVias < hardViaCap) &&
        useR12OffGridVia &&
        !noVias &&
        numLayers >= 2 &&
        sourceAnchors.length > 0 &&
        goals.size > 0 &&
        (!pfCtx?.ignoreSiblingTracks || lastExpanded <= 5000)
      ) {
        const viaClearTol = 0.0005
        const allViasNow = pfCtx?.ignoreSiblingTracks ? roiObstacleVias : [...roiObstacleVias, ...vias]
        const sibTracksNow = pfCtx?.ignoreSiblingTracks ? [] : tracks.filter(t => t.net !== net)
        const isOffGridViaLegal = (vx: number, vy: number): boolean => {
          const pt = { x: vx, y: vy }
          if (!isPointInPolygon(pt, outline) || outline.some((o, k) => distToSegment(pt, o, outline[(k + 1) % outline.length]) < 0.5)) {
            return false
          }
          for (const fp of crystalAreas) {
            if (Math.abs(vx - fp.x) < fp.width / 2 && Math.abs(vy - fp.y) < fp.height / 2) return false
          }
          for (const pad of pads) {
            const r = Math.hypot(pad.w, pad.h) / 2 + viaMargin + viaClearTol
            if (Math.abs(vx - pad.x) > r || Math.abs(vy - pad.y) > r) continue
            if (padCopperDistance(vx, vy, pad) < viaMargin + viaClearTol) return false
          }
          for (const v of allViasNow) {
            const g = viaMargin + v.outerMm / 2 + viaClearTol
            if (Math.abs(vx - v.x) > g || Math.abs(vy - v.y) > g) continue
            if (Math.hypot(vx - v.x, vy - v.y) < g) return false
          }
          for (const s of roiObsSegsAll) {
            if (s.net === net) continue
            const g = viaMargin + s.halfW + viaClearTol
            if (vx + g < s.minX || vx - g > s.maxX || vy + g < s.minY || vy - g > s.maxY) continue
            if (distToSegment(pt, s.c, s.d) < g) return false
          }
          for (const st of sibTracksNow) {
            const g = viaMargin + st.widthMm / 2 + viaClearTol
            for (let i = 1; i < st.points.length; i++) {
              const sa = st.points[i - 1], sb = st.points[i]
              if (vx + g < Math.min(sa.x, sb.x) || vx - g > Math.max(sa.x, sb.x)) continue
              if (vy + g < Math.min(sa.y, sb.y) || vy - g > Math.max(sa.y, sb.y)) continue
              if (distToSegment(pt, sa, sb) < g) return false
            }
          }
          return true
        }
        const isBridgeSegLegal = (p1: Point, p2: Point, l: number): boolean => {
          const minX = Math.min(p1.x, p2.x), maxX = Math.max(p1.x, p2.x)
          const minY = Math.min(p1.y, p2.y), maxY = Math.max(p1.y, p2.y)
          const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2
          const lName = activeLayers[l]
          for (const fp of pads) {
            if (fp.net === net || !fp.layers.includes(l)) continue
            const r = Math.hypot(fp.w, fp.h) / 2 + margin + viaClearTol
            if (fp.x + r < minX || fp.x - r > maxX || fp.y + r < minY || fp.y - r > maxY) continue
            if (padCopperDistance(p1.x, p1.y, fp) < margin + viaClearTol ||
                padCopperDistance(p2.x, p2.y, fp) < margin + viaClearTol ||
                padCopperDistance(mx, my, fp) < margin + viaClearTol) return false
          }
          for (const v of allViasNow) {
            if (v.net === net) continue
            const g = margin + v.outerMm / 2 + viaClearTol
            if (v.x + g < minX || v.x - g > maxX || v.y + g < minY || v.y - g > maxY) continue
            if (distToSegment(v, p1, p2) < g) return false
          }
          for (const s of roiObsSegsByLayer.get(lName) ?? []) {
            if (s.net === net) continue
            const g = margin + s.halfW + viaClearTol
            if (s.maxX + g < minX || s.minX - g > maxX || s.maxY + g < minY || s.minY - g > maxY) continue
            if (segmentDistance(p1, p2, s.c, s.d) < g) return false
          }
          for (const st of sibTracksNow) {
            if (st.layer !== lName) continue
            const g = margin + st.widthMm / 2 + viaClearTol
            for (let i = 1; i < st.points.length; i++) {
              const sa = st.points[i - 1], sb = st.points[i]
              if (Math.max(sa.x, sb.x) + g < minX || Math.min(sa.x, sb.x) - g > maxX) continue
              if (Math.max(sa.y, sb.y) + g < minY || Math.min(sa.y, sb.y) - g > maxY) continue
              if (segmentDistance(p1, p2, sa, sb) < g) return false
            }
          }
          return true
        }
        const offsets = step <= 0.085 ? [-0.04, -0.02, 0, 0.02, 0.04] : [-0.04, -0.02, 0, 0.02, 0.04, -0.06, 0.06]
        const probeOffGridFromPocket = (
          pocketNodes: number[],
          aimPt: Point,
          originPt: Point,
          maxFound = 8,
          probeViaOuterMm = viaDiameter
        ): Array<{ pocketNode: number; pocketLayer: number; via: Point; viaOuterMm: number; landNode: number; landLayer: number }> => {
          const probeViaMargin = probeViaOuterMm / 2 + spacing
          // Prioritize BOTH cells closest to aimPt AND cells closest to originPt; when inside PathFinder,
          // prefer cells with zero/lowest via congestion so sibling nets pick distinct off-grid via spots!
          const withD = pocketNodes.map(n => {
            const c = n % cells
            const p = point(c)
            const pfViaPen = pfCtx ? (pfCtx.presentVia[c] + pfCtx.historyVia[c]) : 0
            return { n, p, pfViaPen, dAim: Math.hypot(p.x - aimPt.x, p.y - aimPt.y), dOrig: Math.hypot(p.x - originPt.x, p.y - originPt.y) }
          })
          const pickedSet = new Set<number>()
          const ranked: typeof withD = []
          const isHdiFine = probeViaOuterMm < viaDiameter - 0.02
          const rankCap = isHdiFine ? 180 : 140
          // Prioritize minimum total 2-leg path length (dOrig + dAim) first so cross-layer vias land BETWEEN source and goal
          // instead of behind the source pad (prevents +10mm back-side detours on differential pairs & multi-pad nets!).
          for (const item of [...withD].sort((u, v) => (u.pfViaPen - v.pfViaPen) || ((u.dOrig + u.dAim) - (v.dOrig + v.dAim))).slice(0, rankCap)) {
            if (!pickedSet.has(item.n)) { pickedSet.add(item.n); ranked.push(item) }
          }
          for (const item of [...withD].sort((u, v) => (u.pfViaPen - v.pfViaPen) || (u.dAim - v.dAim)).slice(0, Math.floor(rankCap / 2))) {
            if (!pickedSet.has(item.n)) { pickedSet.add(item.n); ranked.push(item) }
          }
          for (const item of [...withD].sort((u, v) => (u.pfViaPen - v.pfViaPen) || (u.dOrig - v.dOrig)).slice(0, Math.floor(rankCap / 2))) {
            if (!pickedSet.has(item.n)) { pickedSet.add(item.n); ranked.push(item) }
          }
          // Pre-filter obstacle segments to this pocket's bounding box (+1.2mm) so 8-layer boards probe in <2ms!
          let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity
          for (const item of ranked) {
            if (item.p.x < pMinX) pMinX = item.p.x
            if (item.p.x > pMaxX) pMaxX = item.p.x
            if (item.p.y < pMinY) pMinY = item.p.y
            if (item.p.y > pMaxY) pMaxY = item.p.y
          }
          const padBox = probeViaMargin + 1.0
          const localObsSegs = roiObsSegsAll.filter(
            s => s.net !== net && s.maxX >= pMinX - padBox && s.minX <= pMaxX + padBox && s.maxY >= pMinY - padBox && s.minY <= pMaxY + padBox
          )
          const localPads = pads.filter(
            pd => pd.x >= pMinX - padBox - 2 && pd.x <= pMaxX + padBox + 2 && pd.y >= pMinY - padBox - 2 && pd.y <= pMaxY + padBox + 2
          )
          const localVias = allViasNow.filter(
            v => v.x >= pMinX - padBox - 1 && v.x <= pMaxX + padBox + 1 && v.y >= pMinY - padBox - 1 && v.y <= pMaxY + padBox + 1
          )
          const isLocalViaLegal = (vx: number, vy: number): boolean => {
            const pt = { x: vx, y: vy }
            if (!isPointInPolygon(pt, outline) || outline.some((o, k) => distToSegment(pt, o, outline[(k + 1) % outline.length]) < 0.5)) {
              return false
            }
            for (const fp of crystalAreas) {
              if (Math.abs(vx - fp.x) < fp.width / 2 && Math.abs(vy - fp.y) < fp.height / 2) return false
            }
            for (const pad of localPads) {
              const r = Math.hypot(pad.w, pad.h) / 2 + probeViaMargin + viaClearTol
              if (Math.abs(vx - pad.x) > r || Math.abs(vy - pad.y) > r) continue
              if (padCopperDistance(vx, vy, pad) < probeViaMargin + viaClearTol) return false
            }
            for (const v of localVias) {
              const g = probeViaMargin + v.outerMm / 2 + viaClearTol
              if (Math.abs(vx - v.x) > g || Math.abs(vy - v.y) > g) continue
              if (Math.hypot(vx - v.x, vy - v.y) < g) return false
            }
            for (const s of localObsSegs) {
              const g = probeViaMargin + s.halfW + viaClearTol
              if (vx + g < s.minX || vx - g > s.maxX || vy + g < s.minY || vy - g > s.maxY) continue
              if (distToSegment(pt, s.c, s.d) < g) return false
            }
            for (const st of sibTracksNow) {
              const g = probeViaMargin + st.widthMm / 2 + viaClearTol
              for (let i = 1; i < st.points.length; i++) {
                const sa = st.points[i - 1], sb = st.points[i]
                if (vx + g < Math.min(sa.x, sb.x) || vx - g > Math.max(sa.x, sb.x)) continue
                if (vy + g < Math.min(sa.y, sb.y) || vy - g > Math.max(sa.y, sb.y)) continue
                if (distToSegment(pt, sa, sb) < g) return false
              }
            }
            return true
          }
          const foundBridges: Array<{ pocketNode: number; pocketLayer: number; via: Point; viaOuterMm: number; landNode: number; landLayer: number }> = []
          const seenLand = new Set<number>()
          const activeOffsets = isHdiFine
            ? [-0.03, -0.02, -0.01, 0, 0.01, 0.02, 0.03]
            : offsets
          const probeDeadline = performance.now() + (isHdiFine ? 550 : 150)
          for (const item of ranked) {
            if (foundBridges.length >= maxFound || performance.now() > probeDeadline) break
            const c = item.n % cells, pl = Math.floor(item.n / cells)
            if (!viaBlocked[c]) continue
            const p = item.p
            let hitHere = false
            for (const ox of activeOffsets) {
              if (hitHere) break
              for (const oy of activeOffsets) {
                const vx = round(p.x + ox), vy = round(p.y + oy)
                if (!isLocalViaLegal(vx, vy)) continue
                const vPt = { x: vx, y: vy }
                if (!isBridgeSegLegal(p, vPt, pl)) continue
                const baseIx = Math.round((vx - gridOriginX) / step)
                const baseIy = Math.round((vy - gridOriginY) / step)
                let addedAnyLayer = false
                for (let nl = 0; nl < numLayers; nl++) {
                  if (nl === pl) continue
                  let landedOnNl = false
                  for (let dx = -1; dx <= 1 && !landedOnNl; dx++) {
                    for (let dy = -1; dy <= 1 && !landedOnNl; dy++) {
                      const nx = baseIx + dx, ny = baseIy + dy
                      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue
                      const lc = ny * cols + nx
                      const ln = nl * cells + lc
                      if (blocked[nl][lc] || seenLand.has(ln)) continue
                      if (!isBridgeSegLegal(vPt, point(lc), nl)) continue
                      seenLand.add(ln)
                      foundBridges.push({ pocketNode: item.n, pocketLayer: pl, via: vPt, viaOuterMm: probeViaOuterMm, landNode: ln, landLayer: nl })
                      landedOnNl = true
                      addedAnyLayer = true
                    }
                  }
                }
                if (addedAnyLayer) { hitHere = true; break }
              }
            }
          }
          return foundBridges
        }

        // 1. Source-side trapped pocket probe (when explored pocket is bounded)
        if (lastExpanded <= 8000 && lastExpanded < maxNodes) {
          const pocketNodes: number[] = []
          for (let n = 0; n < settled.length; n++) if (settled[n]) pocketNodes.push(n)
          const hdiNetCap = entries.length <= 5 ? 8 : 2
          let srcBridges = probeOffGridFromPocket(pocketNodes, target, source, 8, viaDiameter)
          if (srcBridges.length === 0 && !pfCtx?.ignoreSiblingTracks && observedMinViaOuter < viaDiameter - 0.02 && (hdiPocketAttemptsByNet.get(net) ?? 0) < hdiNetCap) {
            hdiPocketAttemptsByNet.set(net, (hdiPocketAttemptsByNet.get(net) ?? 0) + 1)
            srcBridges = probeOffGridFromPocket(pocketNodes, target, source, 6, observedMinViaOuter)
          }
          if (srcBridges.length > 0) {
            const bridgeByLand = new Map<number, { fromPts: Point[]; fromLayer: number; via: Point; viaOuterMm: number; landLayer: number; srcOrigin: Point }>()
            for (const br of srcBridges) {
              const chain: Point[] = []
              let sRoot = br.pocketNode
              for (let cur = br.pocketNode; cur >= 0; cur = parent[cur]) {
                chain.push(point(cur % cells))
                sRoot = cur
              }
              chain.reverse()
              bridgeByLand.set(br.landNode, {
                fromPts: chain,
                fromLayer: br.pocketLayer,
                via: br.via,
                viaOuterMm: br.viaOuterMm,
                landLayer: br.landLayer,
                srcOrigin: seedOriginByNode.get(sRoot) ?? source,
              })
            }
            const res2 = runSearch(32, Math.min(maxNodes, 18_000), 2.5, true, false, [...bridgeByLand.keys()])
            if (res2.found >= 0) {
              // Trace root seed of res2 to identify which off-grid bridge succeeded
              let root = res2.found
              while (parent[root] >= 0) root = parent[root]
              const chosen = bridgeByLand.get(root)
              if (chosen) {
                srcOffGridBridge = chosen
                end = res2.found
                lastExpanded = res2.expanded
              }
            }
          }
        }

        // 2. Symmetric goal-side trapped pocket probe (fast reverse BFS from goalAnchors; capped at 600 nodes if source hit maxNodes)
        if (end < 0) {
          const gLimit = lastExpanded >= maxNodes ? 600 : 1500
          const gParent = new Map<number, number>()
          const gQueue: number[] = []
          for (const gn of goalAnchors) {
            gParent.set(gn, -1)
            gQueue.push(gn)
          }
          let qh = 0
          while (qh < gQueue.length && gParent.size < gLimit) {
            const cur = gQueue[qh++]
            const c = cur % cells, l = Math.floor(cur / cells)
            const cx = c % cols, cy = Math.floor(c / cols)
            for (const [dx, dy] of directions) {
              if (cx + dx < 0 || cx + dx >= cols || cy + dy < 0 || cy + dy >= rows) continue
              const nc = c + dx + dy * cols
              const nn = l * cells + nc
              if (gParent.has(nn) || blocked[l][nc]) continue
              if (dx && dy && (blocked[l][c + dx] || blocked[l][c + dy * cols])) {
                if (!useR11RotatedEscape || !isTightDiagonalSafe(point(c), point(nc), l)) continue
              }
              gParent.set(nn, cur)
              gQueue.push(nn)
            }
          }
          if (gParent.size < gLimit) {
            const hdiNetCap = entries.length <= 5 ? 8 : 2
            let dstBridges = probeOffGridFromPocket([...gParent.keys()], source, target, 6, viaDiameter)
            if (dstBridges.length === 0 && !pfCtx?.ignoreSiblingTracks && observedMinViaOuter < viaDiameter - 0.02 && (hdiPocketAttemptsByNet.get(net) ?? 0) < hdiNetCap) {
              hdiPocketAttemptsByNet.set(net, (hdiPocketAttemptsByNet.get(net) ?? 0) + 1)
              // Hermetically sealed 6L+ HDI pocket where standard via physically cannot fit: retry strictly with board's observed native HDI via!
              dstBridges = probeOffGridFromPocket([...gParent.keys()], source, target, 6, observedMinViaOuter)
            }
            if (dstBridges.length > 0) {
              const dstBridgeMap = new Map<number, { via: Point; viaOuterMm: number; toLayer: number; toPts: Point[] }>()
              const dstLandLayers = new Set<number>()
              for (const br of dstBridges) {
                const chain: Point[] = []
                for (let cur: number | undefined = br.pocketNode; cur !== undefined && cur >= 0; cur = gParent.get(cur)) {
                  chain.push(point(cur % cells))
                }
                dstBridgeMap.set(br.landNode, { via: br.via, viaOuterMm: br.viaOuterMm, toLayer: br.pocketLayer, toPts: chain })
                dstLandLayers.add(br.landLayer)
                goals.add(br.landNode)
              }
              let res3 = { found: -1, expanded: 0 }
              // First try single-layer search on each landed layer if source already has connected seeds on that layer (0 extra vias, <1ms!)
              const allSrcSeeds = pass2Seeds ?? sourceAnchors
              for (const ll of dstLandLayers) {
                if (res3.found >= 0) break
                const sameLandSeeds = allSrcSeeds.filter(id => Math.floor(id / cells) === ll)
                if (sameLandSeeds.length > 0) {
                  res3 = runSearch(36, Math.max(maxNodes, 22_000), 1.35, true, false, sameLandSeeds, new Set<number>([ll]))
                }
              }
              if (res3.found < 0 && !(hardViaCap > 0 && existingNetVias + 1 >= hardViaCap)) {
                res3 = runSearch(32, Math.min(maxNodes, 14_000), 2.2, true, false)
              }
              if (res3.found < 0 && numLayers >= 4) {
                // Focused 2-layer rescue into landed inner/outer layers (prioritize highest-index signal inner layers)
                const orderedLand = [...dstLandLayers].sort((u, v) => v - u)
                for (const ll of orderedLand) {
                  if (res3.found >= 0) break
                  res3 = runSearch(32, Math.min(maxNodes, 12_000), 1.8, true, false, allSrcSeeds, new Set<number>([...a.layers, ll]))
                }
              }
              if (res3.found >= 0) {
                dstOffGridBridge = dstBridgeMap.get(res3.found) ?? null
                end = res3.found
                lastExpanded = res3.expanded
              }
            }
          }
        }
      }

      if (end < 0) {
        const reason: RouteExitReason =
          !sourceAnchors.length && !goalAnchors.length
            ? 'no_source_and_goal_anchors'
            : !sourceAnchors.length
              ? 'no_source_anchors'
              : !goalAnchors.length
                ? 'no_goal_anchors'
                : lastExpanded >= maxNodes
                  ? 'node_budget_exhausted'
                  : 'corridor_blocked'
        exitReasonCounts[reason] = (exitReasonCounts[reason] ?? 0) + 1
        failures.push({ net, from: a.ref + '.' + a.net, to: goal.ref + '.' + goal.net, sourceAnchors: sourceAnchors.length, goalAnchors: goalAnchors.length, reason, expandedNodes: lastExpanded, source, target })
        // Negotiated congestion feedback: keep exact R12 weights (12 / cap 60) in sequential retries so all R12 passing tasks stay 0-regression
        if (congestionHistory) {
          const congStep = 12
          const congCap = 60
          for (const sib of tracks) {
            if (sib.net === net || sib.id.startsWith('local-escape-')) continue
            const sl = layerIndex.get(sib.layer)
            if (sl === undefined) continue
            const sibBuf = congestionHistory[sl]
            const sibGap = margin + sib.widthMm / 2 + step * 1.5
            let hitSib = false
            for (let si = 1; si < sib.points.length; si++) {
              const sa = sib.points[si - 1], sb = sib.points[si]
              const nearSrc = distToSegment(source, sa, sb) <= 1.6
              const nearDst = distToSegment(target, sa, sb) <= 1.6
              fillSegment(sa, sb, sibGap, (cid, cp) => {
                if (distToSegment(cp, sa, sb) > sibGap) return
                const cx = cid % cols, cy = Math.floor(cid / cols)
                const baseOff = sl * cells
                const touchesFrontier =
                  nearSrc ||
                  nearDst ||
                  (cx > 0 && settled[baseOff + cid - 1]) ||
                  (cx + 1 < cols && settled[baseOff + cid + 1]) ||
                  (cy > 0 && settled[baseOff + cid - cols]) ||
                  (cy + 1 < rows && settled[baseOff + cid + cols])
                if (touchesFrontier) {
                  sibBuf[cid] = Math.min(congCap, sibBuf[cid] + congStep)
                  hitSib = true
                }
              })
            }
            if (hitSib) congestedSiblingNets.add(sib.net)
          }
        }
        impossible.add(goal)
        continue
      }
      const trackStart = tracks.length
      const nodes: number[] = []
      for (let cur = end; cur >= 0; cur = parent[cur]) nodes.push(cur)
      nodes.reverse()
      let layer: Layer = Math.floor(nodes[0] / cells)
      const firstPt = point(nodes[0] % cells)
      const lastPt = point(nodes[nodes.length - 1] % cells)
      const winSource = srcOffGridBridge ? srcOffGridBridge.srcOrigin : (seedOriginByNode.get(nodes[0]) ?? source)
      const winPad = srcOffGridBridge ? a : (seedPadByNode.get(nodes[0]) ?? a)
      // Always anchor routed tracks within <= 0.05mm of winning pad/via center so edaAnalyzer DFM-DEAD-01 (<=0.25mm) never fires
      const startAtCenter = srcOffGridBridge
        ? true
        : useCleanDfm
          ? Math.hypot(firstPt.x - winSource.x, firstPt.y - winSource.y) <= 0.05
          : usePadEscapeFix && !winPad.access && padCopperDistance(firstPt.x, firstPt.y, winPad) <= 0.005
      const endAtCenter = dstOffGridBridge
        ? true
        : useCleanDfm
          ? Math.hypot(lastPt.x - target.x, lastPt.y - target.y) <= 0.05
          : usePadEscapeFix && !goal.access && padCopperDistance(lastPt.x, lastPt.y, goal) <= 0.005
      let points: Point[] = []
      const flush = () => {
        const clean: Point[] = []
        for (const p of points) {
          const last = clean.at(-1)
          if (last && last.x === p.x && last.y === p.y) continue
          const before = clean.at(-2)
          if (before && last) {
            const dx = last.x - before.x, dy = last.y - before.y
            const ex = p.x - last.x, ey = p.y - last.y
            if (Math.abs(dx * ey - dy * ex) < 1e-7 && dx * ex + dy * ey > 0) clean.pop()
          }
          clean.push(p)
        }
        if (clean.length > 1) tracks.push({ id: 'local-track-' + tracks.length, net, layer: activeLayers[layer], widthMm: width, points: clean })
      }
      const addViaAndBlock = (vp: Point, customOuterMm = viaDiameter) => {
        if (!vias.some(v => v.net === net && Math.hypot(v.x - vp.x, v.y - vp.y) < 0.01)) {
          vias.push({ id: 'local-via-' + vias.length, net, x: vp.x, y: vp.y, drillMm: drill, outerMm: customOuterMm })
          const viaKeepout = (viaDiameter + customOuterMm) / 2 + spacing
          fill(vp.x, vp.y, viaKeepout, viaKeepout, (id, q) => {
            if (Math.hypot(q.x - vp.x, q.y - vp.y) < viaKeepout) viaBlocked[id] = 1
          })
        }
      }
      if (sparseViaBridge) {
        const sv = sparseViaBridge
        layer = sv.srcNodes[0].layer
        const s0 = sv.srcNodes[0].pt
        points = Math.hypot(s0.x - sv.srcOrigin.x, s0.y - sv.srcOrigin.y) <= 0.05
          ? []
          : [{ x: sv.srcOrigin.x, y: sv.srcOrigin.y }]
        for (const sn of sv.srcNodes) {
          if (sn.layer !== layer) {
            flush()
            addViaAndBlock(sn.pt)
            points = []
            layer = sn.layer
          }
          points.push(sn.pt)
        }
        flush()
        addViaAndBlock(sv.via)
        layer = sv.dstLayer
        const dEnd = sv.dstPts[sv.dstPts.length - 1]
        points = Math.hypot(dEnd.x - target.x, dEnd.y - target.y) <= 0.05
          ? [...sv.dstPts]
          : [...sv.dstPts, { x: target.x, y: target.y }]
        flush()
      } else {
      if (srcOffGridBridge) {
        layer = srcOffGridBridge.fromLayer
        const s0 = srcOffGridBridge.fromPts[0]
        points = Math.hypot(s0.x - winSource.x, s0.y - winSource.y) <= 0.05
          ? [...srcOffGridBridge.fromPts, srcOffGridBridge.via]
          : [{ x: winSource.x, y: winSource.y }, ...srcOffGridBridge.fromPts, srcOffGridBridge.via]
        flush()
        addViaAndBlock(srcOffGridBridge.via, srcOffGridBridge.viaOuterMm)
        layer = srcOffGridBridge.landLayer
        points = [srcOffGridBridge.via]
      } else {
        points = startAtCenter ? [] : [{ x: winSource.x, y: winSource.y }]
      }
      for (const node of nodes) {
        const p = point(node % cells), nextLayer = Math.floor(node / cells)
        if (nextLayer !== layer) {
          flush()
          addViaAndBlock(p)
          points = []
          layer = nextLayer
        }
        points.push(p)
      }
      if (dstOffGridBridge) {
        points.push(dstOffGridBridge.via)
        flush()
        addViaAndBlock(dstOffGridBridge.via, dstOffGridBridge.viaOuterMm)
        layer = dstOffGridBridge.toLayer
        const dEnd = dstOffGridBridge.toPts[dstOffGridBridge.toPts.length - 1]
        points = [dstOffGridBridge.via, ...dstOffGridBridge.toPts]
        if (Math.hypot(dEnd.x - target.x, dEnd.y - target.y) > 0.05) points.push({ x: target.x, y: target.y })
        flush()
      } else {
        if (!endAtCenter) points.push({ x: target.x, y: target.y })
        flush()
      }
      }
      connected.add(goal)
      for (const track of tracks.slice(trackStart)) for (const p of track.points) {
        // Anchor new branches at pads or vias instead of middle-of-trace tees (prevents DFM-TEE-01).
        const isViaPt = vias.some(v => v.net === net && Math.hypot(v.x - p.x, v.y - p.y) < 0.01)
        if ((input.onlyNet || (useCleanDfm && !allowMidTraceBranch)) && !isViaPt) continue
        connected.add({ ...p, net, w: 0.1, h: 0.1, rotation: 0, shape: 'circle', layers: isViaPt ? allLayerIndices : [layerIndex.get(track.layer) ?? 0], ref: goal.ref + '-branch' })
      }
      const usbLink = usbLinks.get(net)
      if (usbLink && goal === usbLink.top) {
        connected.add(usbLink.bottom)
        remaining.delete(usbLink.bottom)
        impossible.delete(usbLink.bottom)
        for (const p of usbLink.points) connected.add({ ...p, net, w: 0.1, h: 0.1, rotation: 0, shape: 'circle', layers: [0], ref: goal.ref + '-link' })
      }
      for (const pad of impossible) remaining.add(pad)
      impossible.clear()
    }
  }
  for (const [net, endpoints] of entries) routeNet(net, endpoints)
  let bestTracks = [...tracks]
  let bestVias = [...vias]
  let bestConnectivity = gaps()
  const connectivityScore = (value: typeof bestConnectivity) => value.openConnections + 100 * value.gaps
    .filter(g => usb(g.net) || crystal(g.net)).reduce((sum, g) => sum + g.islands.length - 1, 0)
  let bestScore = connectivityScore(bestConnectivity)
  const span = (endpoints: Pad[]) => {
    let min = Infinity
    for (let i = 0; i < endpoints.length; i++) for (let j = i + 1; j < endpoints.length; j++) {
      min = Math.min(min, Math.abs(endpoints[i].x - endpoints[j].x) + Math.abs(endpoints[i].y - endpoints[j].y))
    }
    return min
  }
  const maxRetryPasses = strategy?.maxRetryPasses ?? 6
  for (let pass = 0; pass < maxRetryPasses && bestConnectivity.openConnections > 0; pass++) {
    tracks.splice(0, tracks.length, ...bestTracks)
    vias.splice(0, vias.length, ...bestVias)
    const failed = new Set(bestConnectivity.gaps.map(g => g.net))
    const failedHasCrit = [...failed].some(n => usb(n) || crystal(n))
    const allowCritRipup = useR12CrystalUsbFallback && failedHasCrit
    const selectiveFirstPass = useR11GuidedRipup && pass === 0 && congestedSiblingNets.size > 0 && congestedSiblingNets.size + failed.size < entries.length
    const shouldRip = (n: string) => {
      if (!allowCritRipup && (usb(n) || crystal(n))) return false
      if (useR11GuidedRipup) {
        return selectiveFirstPass ? (failed.has(n) || congestedSiblingNets.has(n)) : true
      }
      return pass >= 3 ? true : failed.has(n)
    }
    for (let i = tracks.length - 1; i >= 0; i--) {
      const track = tracks[i]
      if (shouldRip(track.net) && !track.id.startsWith('local-escape-') && !track.id.startsWith('local-usb-tie-') && !track.id.startsWith('local-usb-link-')) tracks.splice(i, 1)
    }
    for (let i = vias.length - 1; i >= 0; i--) {
      const via = vias[i]
      if (shouldRip(via.net)) vias.splice(i, 1)
    }
    const retry = entries.filter(([net]) => shouldRip(net))
    if (useR11GuidedRipup) {
      // Failed-first rip-up & reroute: route previously blocked nets BEFORE sibling nets that may have walled them off
      const failedEntries = retry.filter(([n]) => failed.has(n))
      const okEntries = retry.filter(([n]) => !failed.has(n))
      if (pass % 2 === 1) {
        failedEntries.reverse()
        okEntries.reverse()
      }
      retry.splice(0, retry.length, ...failedEntries, ...okEntries)
    } else if (pass === 0 || pass === 3) retry.reverse()
    else retry.sort(([a, ap], [b, bp]) => (pass === 1 || pass === 4 ? span(bp) - span(ap) : span(ap) - span(bp)) || a.localeCompare(b))
    const allowCritViaThisPass = useR12CrystalUsbFallback && pass === maxRetryPasses - 1
    for (const [net, endpoints] of retry) routeNet(net, endpoints, false, useR11GuidedRipup, allowCritViaThisPass)
    const candidate = gaps()
    const candidateScore = connectivityScore(candidate)
    if (candidateScore < bestScore) {
      bestTracks = [...tracks]
      bestVias = [...vias]
      bestConnectivity = candidate
      bestScore = candidateScore
    }
  }
  const maxPowerPasses = strategy?.maxPowerPasses ?? 4
  const hasPowerEntries = entries.some(([net]) => power(net) || ground(net))
  for (let powerPass = 0; hasPowerEntries && powerPass < maxPowerPasses && bestConnectivity.openConnections > 0; powerPass++) {
    tracks.splice(0, tracks.length, ...bestTracks)
    vias.splice(0, vias.length, ...bestVias)
    for (let i = tracks.length - 1; i >= 0; i--) {
      const track = tracks[i]
      if ((power(track.net) || ground(track.net)) && !track.id.startsWith('local-escape-')) tracks.splice(i, 1)
    }
    for (let i = vias.length - 1; i >= 0; i--) if (power(vias[i].net) || ground(vias[i].net)) vias.splice(i, 1)
    const powerEntries = entries.filter(([net]) => power(net) || ground(net))
    if (powerPass % 2) powerEntries.reverse()
    for (const [net, original] of powerEntries) {
      const endpoints = [...original]
      if (powerPass === 1) endpoints.reverse()
      else if (powerPass === 2) endpoints.sort((a, b) => (a.access ?? a).x - (b.access ?? b).x || (a.access ?? a).y - (b.access ?? b).y)
      else if (powerPass === 3) endpoints.sort((a, b) => (a.access ?? a).y - (b.access ?? b).y || (a.access ?? a).x - (b.access ?? b).x)
      routeNet(net, endpoints)
    }
    const candidate = gaps()
    const candidateScore = connectivityScore(candidate)
    if (candidateScore < bestScore) {
      bestTracks = [...tracks]
      bestVias = [...vias]
      bestConnectivity = candidate
      bestScore = candidateScore
    }
  }
  tracks.splice(0, tracks.length, ...bestTracks)
  vias.splice(0, vias.length, ...bestVias)

  // R04: Prune orphan pre-generated `local-escape-*` stubs whose outer access point never connected to any routed track or via
  // (prevents dangling dead-end copper and DFM-DEAD-01 hard errors on partially routed tasks).
  if (useCleanDfm && tracks.length > 0) {
    for (let i = tracks.length - 1; i >= 0; i--) {
      const t = tracks[i]
      if (!t.id.startsWith('local-escape-') || t.points.length < 2) continue
      const outer = t.points[t.points.length - 1]
      const attachedToTrack = tracks.some(
        (o, j) =>
          j !== i &&
          o.net === t.net &&
          o.layer === t.layer &&
          o.points.slice(1).some((q, k) => distToSegment(outer, o.points[k], q) <= 0.06)
      )
      const attachedToVia = vias.some(v => v.net === t.net && Math.hypot(v.x - outer.x, v.y - outer.y) <= 0.35)
      if (!attachedToTrack && !attachedToVia) {
        tracks.splice(i, 1)
      }
    }
    bestConnectivity = gaps()
  }
  const contacts = new Map<string, Pad[]>()
  for (const pad of pads) {
    if (!pad.pin) continue
    const key = pad.ref + '.' + pad.pin
    contacts.set(key, [...(contacts.get(key) ?? []), pad])
  }
  const maxRepairPasses = strategy?.maxRepairPasses ?? 12
  const repairStartMs = performance.now()
  const repairBudgetMs = 2500
  for (let repair = 0; repair < maxRepairPasses && bestConnectivity.openConnections > 0 && performance.now() - repairStartMs < repairBudgetMs; repair++) {
    let improved = false
    for (const gap of bestConnectivity.gaps) {
      if (performance.now() - repairStartMs >= repairBudgetMs) break
      if (usb(gap.net) || crystal(gap.net)) continue
      const islands = gap.islands.map(refs => refs.flatMap(ref => contacts.get(ref) ?? []))
      const pairs: Array<{ a: Pad; b: Pad; distance: number }> = []
      for (let i = 0; i < islands.length; i++) for (let j = i + 1; j < islands.length; j++) {
        for (const a of islands[i]) for (const b of islands[j]) pairs.push({
          a, b, distance: Math.hypot((a.access ?? a).x - (b.access ?? b).x, (a.access ?? a).y - (b.access ?? b).y),
        })
      }
      pairs.sort((a, b) => a.distance - b.distance)
      for (const { a, b } of pairs.slice(0, 12)) {
        if (performance.now() - repairStartMs >= repairBudgetMs) break
        const trackCount = tracks.length, viaCount = vias.length
        routeNet(gap.net, [a, b])
        const candidate = gaps()
        const candidateScore = connectivityScore(candidate)
        if (candidateScore < bestScore) {
          bestTracks = [...tracks]
          bestVias = [...vias]
          bestConnectivity = candidate
          bestScore = candidateScore
          improved = true
          break
        }
        tracks.splice(trackCount)
        vias.splice(viaCount)
      }
      if (improved) break
    }
    if (!improved) break
  }
  tracks.splice(0, tracks.length, ...bestTracks)
  vias.splice(0, vias.length, ...bestVias)

  // R13-PF: True PathFinder Negotiated-Congestion Overuse Router (McMurchie & Ebeling 1995)
  // Triggered ONLY when sequential hard-blocking left openConnections > 0 on a multi-net cluster.
  // Fixed board obstacles (pads, fixed tracks/vias, outline, crystal keepouts) remain 100% HARD-BLOCKED (zero DRC relaxation!).
  // Target-net sibling sharing uses exponentially escalating present + historical congestion cost until
  // exact continuous sibling clearance verification passes with ZERO overlaps; strictly non-regressive!
  if (useR13SteinerAndDiffTune && onlyNetSet && entries.length >= 2 && bestConnectivity.openConnections > 0) {
    const pfHistoryTrack = activeLayers.map(() => new Float32Array(cells))
    const pfHistoryVia = new Float32Array(cells)
    const pfPresentTrack = activeLayers.map(() => new Float32Array(cells))
    const pfPresentVia = new Float32Array(cells)
    const pfPreservedTracks = bestTracks.filter(t => t.id.startsWith('local-escape-') || t.id.startsWith('local-usb-tie-') || t.id.startsWith('local-usb-link-'))
    const pfTracksByNet = new Map<string, PcbTrack[]>()
    const pfViasByNet = new Map<string, PcbVia[]>()
    // Seed initial sibling layout from bestTracks/bestVias
    for (const [net] of entries) {
      pfTracksByNet.set(net, bestTracks.filter(t => t.net === net && !t.id.startsWith('local-escape-') && !t.id.startsWith('local-usb-tie-') && !t.id.startsWith('local-usb-link-')))
      pfViasByNet.set(net, bestVias.filter(v => v.net === net))
    }

    const pfMarginOf = (net: string) => widthFor(net) / 2 + spacing
    const pfViaMargin = viaDiameter / 2 + spacing

    const stampPresentForNet = (net: string, presentTrackCost: number, presentViaCost: number) => {
      for (let li = 0; li < numLayers; li++) pfPresentTrack[li].fill(0)
      pfPresentVia.fill(0)
      const myMargin = pfMarginOf(net)
      for (const [otherNet, otherTracks] of pfTracksByNet.entries()) {
        if (otherNet === net) continue
        for (const tr of otherTracks) {
          const li = layerIndex.get(tr.layer)
          if (li === undefined) continue
          const gap = myMargin + tr.widthMm / 2 + 0.01
          const vGap = pfViaMargin + tr.widthMm / 2 + 0.01
          const buf = pfPresentTrack[li]
          for (let i = 1; i < tr.points.length; i++) {
            const p1 = tr.points[i - 1], p2 = tr.points[i]
            fillSegment(p1, p2, Math.max(gap, vGap), (cid, cp) => {
              const d = distToSegment(cp, p1, p2)
              if (d < gap) buf[cid] += presentTrackCost
              if (d < vGap) pfPresentVia[cid] += presentViaCost
            })
          }
        }
      }
      for (const [otherNet, otherVias] of pfViasByNet.entries()) {
        if (otherNet === net) continue
        for (const v of otherVias) {
          const gap = myMargin + v.outerMm / 2 + 0.01
          const vGap = pfViaMargin + v.outerMm / 2 + 0.01
          const rMax = Math.max(gap, vGap)
          fill(v.x, v.y, rMax, rMax, (cid, cp) => {
            const d = Math.hypot(cp.x - v.x, cp.y - v.y)
            // Tracks should strongly detour around an existing sibling via rather than running over it and dislodging it
            if (d < gap) for (let li = 0; li < numLayers; li++) pfPresentTrack[li][cid] += presentTrackCost * (3.2 - 1.2 * (d / gap))
            // Smooth radial decay inside vGap gives sibling vias an explicit gradient toward opposite edges of tight legal pockets
            if (d < vGap) pfPresentVia[cid] += presentViaCost * (1.8 - 0.9 * (d / vGap))
          })
        }
      }
    }

    const finePf = numLayers >= 4 || step < 0.095
    const pfHistTrackCap = finePf ? 180 : 600
    const pfHistViaCap = finePf ? 140 : 800
    const pfFindSiblingConflicts = (
      candTracks: PcbTrack[],
      candVias: PcbVia[],
      histTrackInc: number,
      histViaInc: number
    ): number => {
      let conflicts = 0
      const targetTracks = candTracks.filter(t => !t.id.startsWith('local-escape-'))
      // 1. Track-track same-layer conflicts between different target nets
      for (let i = 0; i < targetTracks.length; i++) {
        const a = targetTracks[i]
        const li = layerIndex.get(a.layer)
        if (li === undefined) continue
        const hBuf = pfHistoryTrack[li]
        for (let j = i + 1; j < targetTracks.length; j++) {
          const b = targetTracks[j]
          if (a.net === b.net || a.layer !== b.layer) continue
          const req = (a.widthMm + b.widthMm) / 2 + spacing
          for (let sa = 1; sa < a.points.length; sa++) {
            const a1 = a.points[sa - 1], a2 = a.points[sa]
            const aMinX = Math.min(a1.x, a2.x) - req, aMaxX = Math.max(a1.x, a2.x) + req
            const aMinY = Math.min(a1.y, a2.y) - req, aMaxY = Math.max(a1.y, a2.y) + req
            for (let sb = 1; sb < b.points.length; sb++) {
              const b1 = b.points[sb - 1], b2 = b.points[sb]
              if (Math.max(b1.x, b2.x) < aMinX || Math.min(b1.x, b2.x) > aMaxX) continue
              if (Math.max(b1.y, b2.y) < aMinY || Math.min(b1.y, b2.y) > aMaxY) continue
              if (segmentDistance(a1, a2, b1, b2) < req - 1e-4) {
                conflicts++
                // Stamp full overlapping track corridor (not just 1 midpoint!) so parallel overlaps separate in 1-2 iterations
                const stampR = req + step
                fillSegment(a1, a2, stampR, (cid, cp) => {
                  if (distToSegment(cp, b1, b2) <= req + step * 1.5) {
                    hBuf[cid] = Math.min(pfHistTrackCap, hBuf[cid] + histTrackInc)
                  }
                })
              }
            }
          }
        }
      }
      // 2. Via-via conflicts between different target nets
      for (let i = 0; i < candVias.length; i++) {
        const va = candVias[i]
        for (let j = i + 1; j < candVias.length; j++) {
          const vb = candVias[j]
          if (va.net === vb.net) continue
          const req = (va.outerMm + vb.outerMm) / 2 + spacing
          if (Math.hypot(va.x - vb.x, va.y - vb.y) < req - 1e-4) {
            conflicts++
            // Tight localized history bump at midpoint (not whole pocket!) so sibling vias separate to opposite corners
            const mx = (va.x + vb.x) / 2, my = (va.y + vb.y) / 2
            const sr = Math.max(step * 1.5, req * 0.42)
            fill(mx, my, sr, sr, (cid, cp) => {
              const d = Math.hypot(cp.x - mx, cp.y - my)
              if (d <= sr) pfHistoryVia[cid] = Math.min(pfHistViaCap, pfHistoryVia[cid] + histViaInc * (1.2 - 0.6 * (d / sr)))
            })
          }
        }
      }
      // 3. Via-track conflicts between different target nets (all layers)
      for (const v of candVias) {
        for (const tr of targetTracks) {
          if (tr.net === v.net) continue
          const li = layerIndex.get(tr.layer)
          const req = (v.outerMm + tr.widthMm) / 2 + spacing
          for (let s = 1; s < tr.points.length; s++) {
            const p1 = tr.points[s - 1], p2 = tr.points[s]
            if (distToSegment(v, p1, p2) < req - 1e-4) {
              conflicts++
              const sr = req + step
              fill(v.x, v.y, sr, sr, (cid, cp) => {
                const d = Math.hypot(cp.x - v.x, cp.y - v.y)
                if (d <= sr) {
                  // Bias tracks to bend around vias before kicking vias out of scarce legal pockets
                  pfHistoryVia[cid] = Math.min(pfHistViaCap, pfHistoryVia[cid] + histViaInc * 0.35)
                  if (li !== undefined) pfHistoryTrack[li][cid] = Math.min(pfHistTrackCap, pfHistoryTrack[li][cid] + histTrackInc * 2.2)
                }
              })
            }
          }
        }
      }
      return conflicts
    }

    const pfTightMultiLayer = numLayers >= 4 && bestConnectivity.openConnections >= 3
    const pfMaxIters = pfTightMultiLayer ? 3 : (finePf ? (entries.length <= 4 ? 10 : 5) : 8)
    const pfStartMs = performance.now()
    const pfBudgetMs = pfTightMultiLayer ? 2200 : (finePf ? 6000 : 6500)
    let pfLastOpenNets = new Set(bestConnectivity.gaps.map(g => g.net))
    let pfBestConflicts = Infinity
    for (let pfIter = 0; pfIter < pfMaxIters; pfIter++) {
      if (performance.now() - pfStartMs > pfBudgetMs) break
      // Gentle PathFinder escalation on fine grids (4L-8L or 0.08mm) prevents g-cost blowup that exhausts A* node budget
      const pTrackCost = finePf ? 2.2 * Math.pow(1.32, pfIter) : 18 * Math.pow(1.75, pfIter)
      const pViaCost = finePf ? 3.8 * Math.pow(1.32, pfIter) : 28 * Math.pow(1.75, pfIter)
      // Route previously open nets first on even iterations, reversed on odd iterations
      const openEntries = entries.filter(([n]) => pfLastOpenNets.has(n))
      const otherEntries = entries.filter(([n]) => !pfLastOpenNets.has(n))
      const pfOrder = pfIter % 2 === 0
        ? [...openEntries, ...otherEntries]
        : [...openEntries.reverse(), ...otherEntries.reverse()]
      for (const [net, endpoints] of pfOrder) {
        if (performance.now() - pfStartMs > pfBudgetMs + 600) break
        // Re-route `net` softly against ALL other target nets' current paths (fixed obstacles stay 100% hard-blocked!)
        stampPresentForNet(net, pTrackCost, pViaCost)
        tracks.splice(0, tracks.length, ...pfPreservedTracks)
        vias.splice(0, vias.length)
        routeNet(net, endpoints, false, true, false, 0, {
          presentTrack: pfPresentTrack,
          presentVia: pfPresentVia,
          historyTrack: pfHistoryTrack,
          historyVia: pfHistoryVia,
          ignoreSiblingTracks: true,
        })
        pfTracksByNet.set(net, tracks.filter(t => t.net === net && !t.id.startsWith('local-escape-') && !t.id.startsWith('local-usb-tie-') && !t.id.startsWith('local-usb-link-')))
        pfViasByNet.set(net, vias.filter(v => v.net === net))
      }
      // Reassemble full candidate geometry for this PathFinder iteration
      tracks.splice(0, tracks.length, ...pfPreservedTracks)
      vias.splice(0, vias.length)
      for (const [net] of entries) {
        tracks.push(...(pfTracksByNet.get(net) ?? []))
        vias.push(...(pfViasByNet.get(net) ?? []))
      }
      const conflicts = pfFindSiblingConflicts(
        tracks,
        vias,
        finePf ? 7.5 * (1 + 0.35 * pfIter) : 24 * (pfIter + 1),
        finePf ? 4.5 * (1 + 0.3 * pfIter) : 36 * (pfIter + 1)
      )
      if (conflicts === 0) {
        const pfConn = gaps()
        const pfScore = connectivityScore(pfConn)
        if (pfScore < bestScore) {
          bestTracks = [...tracks]
          bestVias = [...vias]
          bestConnectivity = pfConn
          bestScore = pfScore
          pfLastOpenNets = new Set(pfConn.gaps.map(g => g.net))
          if (bestConnectivity.openConnections === 0) break
        }
      } else if (finePf && !pfTightMultiLayer && conflicts <= 6 && conflicts < pfBestConflicts && performance.now() - pfStartMs < pfBudgetMs - 600) {
        pfBestConflicts = conflicts
        // New lowest-conflict state: immediately try hard-blocked legalization if soft state achieved 0 opens!
        if (gaps().openConnections === 0) {
          for (let li = 0; li < numLayers; li++) pfPresentTrack[li].fill(0)
          pfPresentVia.fill(0)
          const tryOrders: Array<typeof entries> = [pfOrder, [...pfOrder].reverse()]
          if (pfOrder.length >= 3) tryOrders.push([...pfOrder.slice(1), pfOrder[0]])
          for (const tryOrder of tryOrders) {
            tracks.splice(0, tracks.length, ...pfPreservedTracks)
            vias.splice(0, vias.length)
            for (const [net, endpoints] of tryOrder) {
              routeNet(net, endpoints, false, true, false, 0, {
                presentTrack: pfPresentTrack,
                presentVia: pfPresentVia,
                historyTrack: pfHistoryTrack,
                historyVia: pfHistoryVia,
                ignoreSiblingTracks: false,
              })
            }
            const tryConn = gaps()
            const tryScore = connectivityScore(tryConn)
            if (tryScore < bestScore) {
              bestTracks = [...tracks]
              bestVias = [...vias]
              bestConnectivity = tryConn
              bestScore = tryScore
              if (bestConnectivity.openConnections === 0) break
            }
          }
        }
        if (bestConnectivity.openConnections === 0) break
      }
    }
    // Final strict hard-blocked legalization pass guided by learned PathFinder history (resolves residual overlaps across diverse orders!)
    if (bestConnectivity.openConnections > 0) {
      for (let li = 0; li < numLayers; li++) pfPresentTrack[li].fill(0)
      pfPresentVia.fill(0)
      const legStartMs = performance.now()
      const legBudgetMs = pfTightMultiLayer ? 1500 : (numLayers >= 4 ? 3200 : 4500)
      const openFirst = [...entries.filter(([n]) => pfLastOpenNets.has(n)), ...entries.filter(([n]) => !pfLastOpenNets.has(n))]
      const legOrders: Array<typeof entries> = [
        openFirst,
        [...entries.filter(([n]) => !pfLastOpenNets.has(n)), ...entries.filter(([n]) => pfLastOpenNets.has(n))].reverse(),
      ]
      if (entries.length >= 3) {
        // Add cyclic rotations & span-ordered permutations (strictly general, zero net-name hardcoding)
        legOrders.push([...openFirst.slice(1), openFirst[0]])
        legOrders.push([...openFirst.slice(2), ...openFirst.slice(0, 2)])
        legOrders.push([...entries].sort(([, ap], [, bp]) => span(ap) - span(bp)))
        legOrders.push([...entries].sort(([, ap], [, bp]) => span(bp) - span(ap)))
      }
      for (const order of legOrders) {
        if (bestConnectivity.openConnections === 0 || performance.now() - legStartMs > legBudgetMs) break
        tracks.splice(0, tracks.length, ...pfPreservedTracks)
        vias.splice(0, vias.length)
        for (const [net, endpoints] of order) {
          if (performance.now() - legStartMs > legBudgetMs + 600) break
          routeNet(net, endpoints, false, true, false, 0, {
            presentTrack: pfPresentTrack,
            presentVia: pfPresentVia,
            historyTrack: pfHistoryTrack,
            historyVia: pfHistoryVia,
            ignoreSiblingTracks: false,
          })
        }
        const legConn = gaps()
        const legScore = connectivityScore(legConn)
        if (legScore < bestScore) {
          bestTracks = [...tracks]
          bestVias = [...vias]
          bestConnectivity = legConn
          bestScore = legScore
        }
      }
    }
    tracks.splice(0, tracks.length, ...bestTracks)
    vias.splice(0, vias.length, ...bestVias)
  }

  // R13-PINCH: Continuous 2-Lane Sub-Grid Pinch-Corridor Shove (strictly >= board.minSpaceMm, zero DRC relaxation!)
  // Triggered ONLY when a multi-net cluster still has exactly 1 open connection because two parallel traces
  // physically fit through a narrow bottleneck in continuous space (e.g. 0.662mm for two 4mil/6mil traces)
  // but cannot both land on discrete 0.08mm grid lines simultaneously.
  if (useR13SteinerAndDiffTune && onlyNetSet && entries.length >= 2 && bestConnectivity.openConnections === 1 && bestConnectivity.gaps.length === 1) {
    const openNet = bestConnectivity.gaps[0].net
    const openEps = entries.find(([n]) => n === openNet)?.[1]
    if (openEps && openEps.length >= 2) {
      const pinchSnapTracks = bestTracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) }))
      const pinchSnapVias = bestVias.map(v => ({ ...v }))
      const preservedPinch = pinchSnapTracks.filter(t => t.id.startsWith('local-escape-') || t.id.startsWith('local-usb-tie-') || t.id.startsWith('local-usb-link-'))
      // Softly route openNet with sibling repulsion (fixed copper 100% hard-blocked) to locate exact sub-grid pinch
      const spPresT = activeLayers.map(() => new Float32Array(cells))
      const spPresV = new Float32Array(cells)
      const spZeroT = activeLayers.map(() => new Float32Array(cells))
      const spZeroV = new Float32Array(cells)
      const openM = widthFor(openNet) / 2 + spacing
      const viaM = viaDiameter / 2 + spacing
      for (const st of pinchSnapTracks) {
        if (st.net === openNet || st.id.startsWith('local-escape-')) continue
        const li = layerIndex.get(st.layer)
        if (li === undefined) continue
        const g = openM + st.widthMm / 2 + 0.01
        const vg = viaM + st.widthMm / 2 + 0.01
        for (let s = 1; s < st.points.length; s++) {
          fillSegment(st.points[s - 1], st.points[s], Math.max(g, vg), (cid, cp) => {
            const d = distToSegment(cp, st.points[s - 1], st.points[s])
            if (d < g) spPresT[li][cid] = Math.max(spPresT[li][cid], 18)
            if (d < vg) spPresV[cid] = Math.max(spPresV[cid], 60)
          })
        }
      }
      for (const sv of pinchSnapVias) {
        if (sv.net === openNet) continue
        const g = openM + sv.outerMm / 2 + 0.01
        const vg = viaM + sv.outerMm / 2 + 0.01
        const rm = Math.max(g, vg)
        fill(sv.x, sv.y, rm, rm, (cid, cp) => {
          const d = Math.hypot(cp.x - sv.x, cp.y - sv.y)
          if (d < g) for (let li = 0; li < numLayers; li++) spPresT[li][cid] = Math.max(spPresT[li][cid], 40)
          if (d < vg) spPresV[cid] = Math.max(spPresV[cid], 80)
        })
      }
      tracks.splice(0, tracks.length, ...preservedPinch)
      vias.splice(0, vias.length)
      routeNet(openNet, openEps, false, true, false, 0, {
        presentTrack: spPresT,
        presentVia: spPresV,
        historyTrack: spZeroT,
        historyVia: spZeroV,
        ignoreSiblingTracks: true,
      })
      const soloOpenTracks = tracks.filter(t => t.net === openNet && !t.id.startsWith('local-escape-'))
      const soloOpenVias = vias.filter(v => v.net === openNet)
      // Find colliding parallel vertical/horizontal segment pair between soloOpenTracks and sibling pinchSnapTracks
      interface PinchHit { sibNet: string; layer: PcbCopperLayer; lIdx: number; isVert: boolean; crossMid: number; alongMid: number; wSib: number; wOpen: number }
      let pinchHit: PinchHit | null = null
      const collidingSibNets = new Set<string>()
      for (const ot of soloOpenTracks) {
        const li = layerIndex.get(ot.layer)
        if (li === undefined) continue
        for (const st of pinchSnapTracks) {
          if (st.net === openNet || st.layer !== ot.layer || st.id.startsWith('local-escape-')) continue
          const req = (ot.widthMm + st.widthMm) / 2 + spacing
          for (let i = 1; i < ot.points.length; i++) {
            const o1 = ot.points[i - 1], o2 = ot.points[i]
            const oV = Math.abs(o1.x - o2.x) < 0.02 && Math.abs(o1.y - o2.y) >= 0.35
            const oH = Math.abs(o1.y - o2.y) < 0.02 && Math.abs(o1.x - o2.x) >= 0.35
            for (let j = 1; j < st.points.length; j++) {
              const s1 = st.points[j - 1], s2 = st.points[j]
              if (segmentDistance(o1, o2, s1, s2) >= req - 1e-4) continue
              collidingSibNets.add(st.net)
              const sV = Math.abs(s1.x - s2.x) < 0.02 && Math.abs(s1.y - s2.y) >= 0.35
              const sH = Math.abs(s1.y - s2.y) < 0.02 && Math.abs(s1.x - s2.x) >= 0.35
              if (!pinchHit && oV && sV) {
                const yOv0 = Math.max(Math.min(o1.y, o2.y), Math.min(s1.y, s2.y))
                const yOv1 = Math.min(Math.max(o1.y, o2.y), Math.max(s1.y, s2.y))
                if (yOv1 >= yOv0) {
                  pinchHit = { sibNet: st.net, layer: ot.layer, lIdx: li, isVert: true, crossMid: (o1.x + s1.x) / 2, alongMid: (yOv0 + yOv1) / 2, wSib: st.widthMm, wOpen: ot.widthMm }
                }
              } else if (!pinchHit && oH && sH) {
                const xOv0 = Math.max(Math.min(o1.x, o2.x), Math.min(s1.x, s2.x))
                const xOv1 = Math.min(Math.max(o1.x, o2.x), Math.max(s1.x, s2.x))
                if (xOv1 >= xOv0) {
                  pinchHit = { sibNet: st.net, layer: ot.layer, lIdx: li, isVert: false, crossMid: (o1.y + s1.y) / 2, alongMid: (xOv0 + xOv1) / 2, wSib: st.widthMm, wOpen: ot.widthMm }
                }
              }
            }
          }
        }
      }
      // Also make sure soloOpenVias didn't collide with any sibling via
      const soloViaConflict = soloOpenVias.some(ov =>
        pinchSnapVias.some(sv => sv.net !== openNet && Math.hypot(ov.x - sv.x, ov.y - sv.y) < (ov.outerMm + sv.outerMm) / 2 + spacing)
      )
      const sibEps = pinchHit ? entries.find(([n]) => n === pinchHit!.sibNet)?.[1] : undefined
      if (pinchHit && sibEps && sibEps.length >= 2) {
        const { sibNet, layer: pLayer, lIdx: pLi, isVert, crossMid, alongMid, wSib, wOpen } = pinchHit
        const otherTracks = pinchSnapTracks.filter(t => (t.net !== openNet && t.net !== sibNet) || t.id.startsWith('local-escape-') || t.id.startsWith('local-usb-tie-') || t.id.startsWith('local-usb-link-'))
        const otherVias = pinchSnapVias.filter(v => v.net !== openNet && v.net !== sibNet)
        const allFixedPadsL = pads.filter(p => p.layers.includes(pLi) && p.net !== openNet && p.net !== sibNet)
        const allFixedViasL = [...roiObstacleVias.filter(v => v.net !== openNet && v.net !== sibNet), ...otherVias]
        const allFixedSegsL: Array<{ c: Point; d: Point; halfW: number }> = []
        for (const ft of [...roiObstacleTracks, ...otherTracks]) {
          if (ft.layer !== pLayer || ft.net === openNet || ft.net === sibNet) continue
          const hw = ft.widthMm / 2
          for (let i = 1; i < ft.points.length; i++) allFixedSegsL.push({ c: ft.points[i - 1], d: ft.points[i], halfW: hw })
        }
        const isPinchSegLegal = (p1: Point, p2: Point, hw: number, extraMargin = 0.00012): boolean => {
          const minX = Math.min(p1.x, p2.x), maxX = Math.max(p1.x, p2.x)
          const minY = Math.min(p1.y, p2.y), maxY = Math.max(p1.y, p2.y)
          const dx = p2.x - p1.x, dy = p2.y - p1.y, l2 = dx * dx + dy * dy
          const reqPad = hw + spacing + extraMargin
          for (const pad of allFixedPadsL) {
            const r = Math.hypot(pad.w, pad.h) / 2 + reqPad
            if (pad.x + r < minX || pad.x - r > maxX || pad.y + r < minY || pad.y - r > maxY) continue
            const t = l2 ? Math.max(0, Math.min(1, ((pad.x - p1.x) * dx + (pad.y - p1.y) * dy) / l2)) : 0
            if (padCopperDistance(p1.x + t * dx, p1.y + t * dy, pad) < reqPad) return false
            if (padCopperDistance(p1.x, p1.y, pad) < reqPad || padCopperDistance(p2.x, p2.y, pad) < reqPad) return false
          }
          for (const v of allFixedViasL) {
            const g = hw + v.outerMm / 2 + spacing + extraMargin
            if (v.x + g < minX || v.x - g > maxX || v.y + g < minY || v.y - g > maxY) continue
            if (distToSegment(v, p1, p2) < g) return false
          }
          for (const s of allFixedSegsL) {
            const g = hw + s.halfW + spacing + extraMargin
            if (Math.max(s.c.x, s.d.x) + g < minX || Math.min(s.c.x, s.d.x) - g > maxX) continue
            if (Math.max(s.c.y, s.d.y) + g < minY || Math.min(s.c.y, s.d.y) - g > maxY) continue
            if (segmentDistance(p1, p2, s.c, s.d) < g) return false
          }
          return true
        }
        const mkPt = (cross: number, along: number): Point => isVert ? { x: round(cross), y: round(along) } : { x: round(along), y: round(cross) }
        // Locate exact narrowest obstacle-pinched core along `alongMid +/- 0.8mm` and measure continuous legal span [cMin, cMax]
        const hwMax = Math.max(wSib, wOpen) / 2
        const reqPairSep = (wSib + wOpen) / 2 + spacing + 0.00025
        let bestCenterAlong = alongMid
        let narrowestSpan = Infinity
        for (let da = -0.6; da <= 0.601; da += 0.12) {
          const aC = alongMid + da
          let cMin = Infinity, cMax = -Infinity
          for (let dc = -0.42; dc <= 0.421; dc += 0.004) {
            const c = crossMid + dc
            if (isPinchSegLegal(mkPt(c, aC - 0.15), mkPt(c, aC + 0.15), hwMax)) {
              if (c < cMin) cMin = c
              if (c > cMax) cMax = c
            }
          }
          if (cMax > cMin && (cMax - cMin) < narrowestSpan) {
            narrowestSpan = cMax - cMin
            bestCenterAlong = aC
          }
        }
        // Refine continuous [cMin, cMax] over full 0.76mm bridge length [bestCenterAlong - 0.38, bestCenterAlong + 0.38]
        const aLo = round(bestCenterAlong - 0.38), aHi = round(bestCenterAlong + 0.38)
        let cMin = Infinity, cMax = -Infinity
        for (let dc = -0.45; dc <= 0.451; dc += 0.002) {
          const c = crossMid + dc
          if (isPinchSegLegal(mkPt(c, aLo), mkPt(c, aHi), hwMax)) {
            if (c < cMin) cMin = c
            if (c > cMax) cMax = c
          }
        }
        // Bisect both edges to 0.0001mm precision
        if (cMax > cMin) {
          let lo = cMin - 0.002, hi = cMin
          for (let b = 0; b < 10; b++) { const mid = (lo + hi) / 2; if (isPinchSegLegal(mkPt(mid, aLo), mkPt(mid, aHi), hwMax)) hi = mid; else lo = mid }
          cMin = hi
          lo = cMax; hi = cMax + 0.002
          for (let b = 0; b < 10; b++) { const mid = (lo + hi) / 2; if (isPinchSegLegal(mkPt(mid, aLo), mkPt(mid, aHi), hwMax)) lo = mid; else hi = mid }
          cMax = lo
        }
        if (cMax - cMin >= reqPairSep) {
          const slack = (cMax - cMin) - ((wSib + wOpen) / 2 + spacing)
          const laneA = round(cMin + Math.min(0.0003, slack * 0.25))
          const laneB = round(cMax - Math.min(0.0003, slack * 0.25))
          // Find grid-aligned portal anchors (gLoA, gLoB) below aLo and (gHiA, gHiB) above aHi with clean >=0.52mm lead-ins
          const snapGrid = (v: number, orig: number) => round(orig + Math.round((v - orig) / step) * step)
          const findPortals = (aEnd0: number, dir: -1 | 1): { aEndA: number; aEndB: number; gA: Point; gB: Point } | null => {
            const cOrig = isVert ? gridOriginX : gridOriginY
            const aOrig = isVert ? gridOriginY : gridOriginX
            const aInner = dir < 0 ? aHi : aLo
            const pAIn = mkPt(laneA, aInner)
            const pBIn = mkPt(laneB, aInner)
            const angOk = (u: Point, v: Point, w: Point) => {
              const ux = u.x - v.x, uy = u.y - v.y, vx = w.x - v.x, vy = w.y - v.y
              const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy)
              if (lu < 1e-6 || lv < 1e-6) return false
              const deg = (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)))) * 180) / Math.PI
              return deg > 102
            }
            const cBaseA = snapGrid(laneA, cOrig)
            const cBaseB = snapGrid(laneB, cOrig)
            const dSteps = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8, -8]
            for (const aExtraA of [0, 0.12, 0.20, 0.28, 0.36]) {
              const aEndA = round(aEnd0 + dir * aExtraA)
              const pA = mkPt(laneA, aEndA)
              if (aExtraA > 0 && !isPinchSegLegal(pAIn, pA, hwMax, 0.00012)) continue
              for (const extA of [0.56, 0.64, 0.48, 0.72, 0.40, 0.84]) {
                const aGA = snapGrid(aEndA + dir * extA, aOrig)
                for (const kA of dSteps) {
                  const cGA = round(cBaseA + kA * step)
                  const gA = mkPt(cGA, aGA)
                  if (Math.hypot(gA.x - pA.x, gA.y - pA.y) < 0.515) continue
                  if (!angOk(pAIn, pA, gA)) continue
                  if (!isPinchSegLegal(pA, gA, hwMax, 0.0002)) continue
                  // Stagger inner/outer bend positions (outer track bends ~0.12..0.24mm past inner track for parallel 45° fanout!)
                  for (const dStagger of [0, -0.14, -0.22, 0.14, 0.22, -0.30, 0.30]) {
                    const aEndB = round(aEndA + dir * dStagger)
                    const pB = mkPt(laneB, aEndB)
                    if (Math.abs(aEndB - aInner) < 0.515) continue
                    if (!isPinchSegLegal(pBIn, pB, hwMax, 0.00012)) continue
                    for (const dExtB of [0, -0.16, 0.16, -0.24, 0.24]) {
                      const extB = extA + dExtB
                      if (extB < 0.24 || extB > 1.05) continue
                      const aGB = snapGrid(aEndB + dir * extB, aOrig)
                      for (const kB of dSteps) {
                        const cGB = round(cBaseB + kB * step)
                        const gB = mkPt(cGB, aGB)
                        if (Math.hypot(gB.x - pB.x, gB.y - pB.y) < 0.515) continue
                        if (!angOk(pBIn, pB, gB)) continue
                        if (!isPinchSegLegal(pB, gB, hwMax, 0.0002)) continue
                        if (segmentDistance(pA, gA, pB, gB) < (wSib + wOpen) / 2 + spacing + 0.0002) continue
                        if (segmentDistance(pAIn, pA, pB, gB) < (wSib + wOpen) / 2 + spacing + 0.0002) continue
                        if (segmentDistance(pBIn, pB, pA, gA) < (wSib + wOpen) / 2 + spacing + 0.0002) continue
                        return { aEndA, aEndB, gA, gB }
                      }
                    }
                  }
                }
              }
            }
            return null
          }
          const pLo = findPortals(aLo, -1)
          const pHi = findPortals(aHi, 1)
          if (pLo && pHi) {
            const bridgePtsA: Point[] = [pLo.gA, mkPt(laneA, pLo.aEndA), mkPt(laneA, pHi.aEndA), pHi.gA]
            const bridgePtsB: Point[] = [pLo.gB, mkPt(laneB, pLo.aEndB), mkPt(laneB, pHi.aEndB), pHi.gB]
            const makePortalPad = (pt: Point, netName: string, tag: string): Pad => ({
              x: pt.x, y: pt.y, net: netName, w: 0.12, h: 0.12, rotation: 0, shape: 'circle', layers: [pLi], ref: tag,
            })
            const splitEpsTopologically = (
              netName: string,
              eps: Pad[],
              netTracks: PcbTrack[],
              netVias: PcbVia[],
              gLoPt: Point,
              gHiPt: Point
            ): [Pad[], Pad[]] => {
              // Remove segments overlapping the pinch core [aLo..aHi] around crossMid, then BFS connected pads from pLo vs pHi!
              const keptSegs: Array<{ a: Point; b: Point; layer: PcbCopperLayer }> = []
              for (const tr of netTracks) {
                for (let k = 1; k < tr.points.length; k++) {
                  const p1 = tr.points[k - 1], p2 = tr.points[k]
                  const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2
                  const cMid = isVert ? mx : my, aMid = isVert ? my : mx
                  if (tr.layer === pLayer && Math.abs(cMid - crossMid) < 0.45 && aMid >= aLo - 0.15 && aMid <= aHi + 0.15) continue
                  keptSegs.push({ a: p1, b: p2, layer: tr.layer })
                }
              }
              const reachFrom = (seedPt: Point): Set<Pad> => {
                const seenSeg = new Uint8Array(keptSegs.length)
                // A via is a single connected hub. Expand its centre once on
                // every layer (including the entry layer), per flood fill.
                const seenVias = new Set<PcbVia>()
                const frontier: Array<{ p: Point; layer: PcbCopperLayer }> = [{ p: seedPt, layer: pLayer }]
                const reachedPads = new Set<Pad>()
                while (frontier.length) {
                  const cur = frontier.pop()!
                  for (const ep of eps) {
                    if (reachedPads.has(ep)) continue
                    const epLayers = ep.layers.map(li => activeLayers[li])
                    if (epLayers.includes(cur.layer) && Math.hypot(ep.x - cur.p.x, ep.y - cur.p.y) <= Math.max(ep.w, ep.h) / 2 + 0.35) {
                      reachedPads.add(ep)
                      for (const l2 of epLayers) frontier.push({ p: { x: ep.x, y: ep.y }, layer: l2 })
                    }
                  }
                  for (const v of netVias) {
                    if (!seenVias.has(v) && Math.hypot(v.x - cur.p.x, v.y - cur.p.y) <= 0.35) {
                      seenVias.add(v)
                      for (const l2 of activeLayers) frontier.push({ p: v, layer: l2 })
                    }
                  }
                  for (let i = 0; i < keptSegs.length; i++) {
                    if (seenSeg[i] || keptSegs[i].layer !== cur.layer) continue
                    if (distToSegment(cur.p, keptSegs[i].a, keptSegs[i].b) <= 0.35) {
                      seenSeg[i] = 1
                      frontier.push({ p: keptSegs[i].a, layer: keptSegs[i].layer }, { p: keptSegs[i].b, layer: keptSegs[i].layer })
                    }
                  }
                }
                return reachedPads
              }
              const loSet = reachFrom(gLoPt)
              const hiSet = reachFrom(gHiPt)
              const loSide = eps.filter(ep => loSet.has(ep) && !hiSet.has(ep))
              const hiSide = eps.filter(ep => !loSide.includes(ep))
              if (loSide.length > 0 && hiSide.length > 0) return [loSide, hiSide]
              // Fallback: split by cross-axis side of the pinch if BFS couldn't separate
              const leftS = eps.filter(ep => (isVert ? ep.x : ep.y) <= crossMid)
              const rightS = eps.filter(ep => (isVert ? ep.x : ep.y) > crossMid)
              if (leftS.length > 0 && rightS.length > 0) return [leftS, rightS]
              return [eps.slice(0, 1), eps.slice(1)]
            }
            const sibOrigTracks = pinchSnapTracks.filter(t => t.net === sibNet)
            const sibOrigVias = pinchSnapVias.filter(v => v.net === sibNet)
            const assignments: Array<{ netA: string; epsA: Pad[]; trkA: PcbTrack[]; viaA: PcbVia[]; netB: string; epsB: Pad[]; trkB: PcbTrack[]; viaB: PcbVia[]; firstB: boolean }> = [
              { netA: sibNet, epsA: sibEps, trkA: sibOrigTracks, viaA: sibOrigVias, netB: openNet, epsB: openEps, trkB: soloOpenTracks, viaB: soloOpenVias, firstB: true },
              { netA: sibNet, epsA: sibEps, trkA: sibOrigTracks, viaA: sibOrigVias, netB: openNet, epsB: openEps, trkB: soloOpenTracks, viaB: soloOpenVias, firstB: false },
              { netA: openNet, epsA: openEps, trkA: soloOpenTracks, viaA: soloOpenVias, netB: sibNet, epsB: sibEps, trkB: sibOrigTracks, viaB: sibOrigVias, firstB: true },
              { netA: openNet, epsA: openEps, trkA: soloOpenTracks, viaA: soloOpenVias, netB: sibNet, epsB: sibEps, trkB: sibOrigTracks, viaB: sibOrigVias, firstB: false },
            ]
            const cleanPinchPf: PfContext = {
              presentTrack: spZeroT, presentVia: spZeroV, historyTrack: spZeroT, historyVia: spZeroV, ignoreSiblingTracks: false,
            }
            for (const asgn of assignments) {
              tracks.splice(0, tracks.length, ...otherTracks)
              vias.splice(0, vias.length, ...otherVias)
              tracks.push(
                { id: 'local-pinch-bridge-a-' + tracks.length, net: asgn.netA, layer: pLayer, widthMm: widthFor(asgn.netA), points: bridgePtsA.map(p => ({ ...p })) },
                { id: 'local-pinch-bridge-b-' + (tracks.length + 1), net: asgn.netB, layer: pLayer, widthMm: widthFor(asgn.netB), points: bridgePtsB.map(p => ({ ...p })) }
              )
              const [loA, hiA] = splitEpsTopologically(asgn.netA, asgn.epsA, asgn.trkA, asgn.viaA, pLo.gA, pHi.gA)
              const [loB, hiB] = splitEpsTopologically(asgn.netB, asgn.epsB, asgn.trkB, asgn.viaB, pLo.gB, pHi.gB)
              const routeHalves = (nName: string, loPads: Pad[], hiPads: Pad[], gLoPt: Point, gHiPt: Point) => {
                routeNet(nName, [...loPads, makePortalPad(gLoPt, nName, '__pinch_lo')], false, true, false, 0, cleanPinchPf)
                routeNet(nName, [makePortalPad(gHiPt, nName, '__pinch_hi'), ...hiPads], false, true, false, 0, cleanPinchPf)
              }
              if (asgn.firstB) {
                routeHalves(asgn.netB, loB, hiB, pLo.gB, pHi.gB)
                routeHalves(asgn.netA, loA, hiA, pLo.gA, pHi.gA)
              } else {
                routeHalves(asgn.netA, loA, hiA, pLo.gA, pHi.gA)
                routeHalves(asgn.netB, loB, hiB, pLo.gB, pHi.gB)
              }
              const pConn = gaps()
              if (pConn.openConnections === 0) {
                // Exact analytical clearance audit of all segments of netA & netB against ALL other nets and fixed copper
                const tPair = tracks.filter(t => t.net === asgn.netA || t.net === asgn.netB)
                let clrOk = true
                for (let i = 0; i < tPair.length && clrOk; i++) {
                  const ta = tPair[i]
                  for (let j = 0; j < tracks.length && clrOk; j++) {
                    const tb = tracks[j]
                    if (ta.net === tb.net || ta.layer !== tb.layer) continue
                    const req = (ta.widthMm + tb.widthMm) / 2 + spacing + 0.00005
                    for (let sa = 1; sa < ta.points.length && clrOk; sa++) {
                      for (let sb = 1; sb < tb.points.length && clrOk; sb++) {
                        if (segmentDistance(ta.points[sa - 1], ta.points[sa], tb.points[sb - 1], tb.points[sb]) < req) clrOk = false
                      }
                    }
                  }
                }
                if (clrOk) {
                  bestTracks = tracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) }))
                  bestVias = vias.map(v => ({ ...v }))
                  bestConnectivity = pConn
                  bestScore = connectivityScore(pConn)
                  break
                }
              }
            }
          }
        }
      }
      tracks.splice(0, tracks.length, ...bestTracks)
      vias.splice(0, vias.length, ...bestVias)
    }
  }

  // R13-C: Non-regressive per-net <=2-via compression when connectivity is already 0-open!
  // If any non-power signal net ended up with >2 vias (triggers PCB-VIA-LIMIT-01), try alternative MST start pads
  // strictly for that single net with hardViaCap=2 and keep ONLY if openConnections stays 0 AND its via count drops!
  if (useR13SteinerAndDiffTune && useCleanDfm && bestConnectivity.openConnections === 0) {
    for (const [net, origEndpoints] of entries) {
      if (power(net) || ground(net)) continue
      const curVias = vias.filter(v => v.net === net).length
      if (curVias <= 2 || origEndpoints.length < 2) continue
      let bestNetVias = curVias
      let bestSnapshotTracks = [...tracks]
      let bestSnapshotVias = [...vias]
      const orderings: Pad[][] = [origEndpoints]
      const thIdx = origEndpoints.findIndex(p => p.layers.length > 1)
      if (thIdx > 0) {
        orderings.push([origEndpoints[thIdx], ...origEndpoints.slice(0, thIdx), ...origEndpoints.slice(thIdx + 1)])
      } else if (origEndpoints.length >= 2) {
        const last = origEndpoints.length - 1
        orderings.push([origEndpoints[last], ...origEndpoints.slice(0, last)])
      }
      for (const altEndpoints of orderings) {
        if (bestNetVias <= 2) break
        tracks.splice(0, tracks.length, ...bestSnapshotTracks)
        vias.splice(0, vias.length, ...bestSnapshotVias)
        for (let i = tracks.length - 1; i >= 0; i--) {
          if (tracks[i].net === net && !tracks[i].id.startsWith('local-escape-') && !tracks[i].id.startsWith('local-usb-tie-') && !tracks[i].id.startsWith('local-usb-link-')) {
            tracks.splice(i, 1)
          }
        }
        for (let i = vias.length - 1; i >= 0; i--) {
          if (vias[i].net === net) vias.splice(i, 1)
        }
        routeNet(net, altEndpoints, false, true, true, 2)
        const candConn = gaps()
        const candVias = vias.filter(v => v.net === net).length
        if (candConn.openConnections === 0 && candVias < bestNetVias) {
          bestNetVias = candVias
          bestSnapshotTracks = [...tracks]
          bestSnapshotVias = [...vias]
          bestConnectivity = candConn
        }
      }
      tracks.splice(0, tracks.length, ...bestSnapshotTracks)
      vias.splice(0, vias.length, ...bestSnapshotVias)
    }
  }

  // R04: Prune orphan pre-generated `local-escape-*` stubs whose outer access point never connected to any routed track or via
  // (prevents dangling dead-end copper and DFM-DEAD-01 hard errors on partially routed tasks).
  if (useCleanDfm && tracks.length > 0) {
    for (let i = tracks.length - 1; i >= 0; i--) {
      const t = tracks[i]
      if (!t.id.startsWith('local-escape-') || t.points.length < 2) continue
      const outer = t.points[t.points.length - 1]
      const attachedToTrack = tracks.some(
        (o, j) =>
          j !== i &&
          o.net === t.net &&
          o.layer === t.layer &&
          o.points.slice(1).some((q, k) => distToSegment(outer, o.points[k], q) <= 0.06)
      )
      const attachedToVia = vias.some(v => v.net === t.net && Math.hypot(v.x - outer.x, v.y - outer.y) <= 0.35)
      if (!attachedToTrack && !attachedToVia) {
        tracks.splice(i, 1)
      }
    }
    bestConnectivity = gaps()
  }

  // R04: Clearance- and connectivity-verified post-routing polyline geometry cleaner.
  // Eliminates DFM-STUB-01 (<0.5mm interior segments), DFM-RIGHT-01 (90° corners), and DFM-DIAG-01 (>3mm diagonals)
  // WITHOUT ever weakening audit rules, relaxing clearance, or moving track endpoints.
  if (useCleanDfm && tracks.length > 0) {
    const segAngleDeg = (a: Point, b: Point, c: Point): number => {
      const ux = a.x - b.x, uy = a.y - b.y
      const vx = c.x - b.x, vy = c.y - b.y
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy)
      if (lu < 1e-6 || lv < 1e-6) return 180
      const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)))
      return (Math.acos(cos) * 180) / Math.PI
    }
    const isLeadPoint = (net: string, p: Point): boolean =>
      pads.some(c => c.net === net && Math.hypot(c.x - p.x, c.y - p.y) <= 0.25) ||
      vias.some(v => v.net === net && Math.hypot(v.x - p.x, v.y - p.y) <= 0.35) ||
      roiObstacleVias.some(v => v.net === net && Math.hypot(v.x - p.x, v.y - p.y) <= 0.35)
    const allViasFlat = [...roiObstacleVias, ...vias]
    const padsByLayer = activeLayers.map((_, li) =>
      pads
        .filter(pad => pad.layers.includes(li))
        .map(pad => ({ pad, rBase: Math.hypot(pad.w, pad.h) / 2 }))
    )
    const obsSegsByLayer = new Map<PcbCopperLayer, Array<{ net: string; halfW: number; c: Point; d: Point; minX: number; maxX: number; minY: number; maxY: number }>>()
    for (const ft of roiObstacleTracks) {
      let arr = obsSegsByLayer.get(ft.layer)
      if (!arr) { arr = []; obsSegsByLayer.set(ft.layer, arr) }
      const halfW = ft.widthMm / 2
      for (let i = 1; i < ft.points.length; i++) {
        const c = ft.points[i - 1], d = ft.points[i]
        arr.push({ net: ft.net, halfW, c, d, minX: Math.min(c.x, d.x), maxX: Math.max(c.x, d.x), minY: Math.min(c.y, d.y), maxY: Math.max(c.y, d.y) })
      }
    }
    const isSegmentSafe = (a: Point, b: Point, layer: PcbCopperLayer, net: string, widthMm: number, selfTrackIdx: number): boolean => {
      const lIdx = layerIndex.get(layer) ?? 0
      const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x)
      const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y)
      // Check board outline at endpoints & midpoint
      for (const p of [a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }]) {
        if (!isPointInPolygon(p, outline) && !outline.some((o, k) => distToSegment(p, o, outline[(k + 1) % outline.length]) <= 0.1)) {
          return false
        }
      }
      const padMargin = widthMm / 2 + spacing
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy
      for (const { pad, rBase } of padsByLayer[lIdx] ?? []) {
        if (pad.net === net) continue
        const r = rBase + padMargin
        if (pad.x + r < minX || pad.x - r > maxX || pad.y + r < minY || pad.y - r > maxY) continue
        const t = l2 ? Math.max(0, Math.min(1, ((pad.x - a.x) * dx + (pad.y - a.y) * dy) / l2)) : 0
        const closest = { x: a.x + t * dx, y: a.y + t * dy }
        if (padCopperDistance(closest.x, closest.y, pad) < padMargin + 0.002) return false
        if (padCopperDistance(a.x, a.y, pad) < padMargin + 0.002) return false
        if (padCopperDistance(b.x, b.y, pad) < padMargin + 0.002) return false
      }
      for (const v of allViasFlat) {
        if (v.net === net) continue
        const gap = padMargin + v.outerMm / 2
        if (v.x + gap < minX || v.x - gap > maxX || v.y + gap < minY || v.y - gap > maxY) continue
        if (distToSegment(v, a, b) < gap + 0.002) return false
      }
      for (const s of obsSegsByLayer.get(layer) ?? []) {
        if (s.net === net) continue
        const gap = padMargin + s.halfW
        if (s.maxX + gap < minX || s.minX - gap > maxX || s.maxY + gap < minY || s.minY - gap > maxY) continue
        if (segmentDistance(a, b, s.c, s.d) < gap + 0.0003) return false
      }
      for (let ti = 0; ti < tracks.length; ti++) {
        if (ti === selfTrackIdx) continue
        const ot = tracks[ti]
        if (ot.net === net || ot.layer !== layer) continue
        const gap = padMargin + ot.widthMm / 2
        for (let i = 1; i < ot.points.length; i++) {
          const c = ot.points[i - 1], d = ot.points[i]
          if (Math.max(c.x, d.x) + gap < minX || Math.min(c.x, d.x) - gap > maxX) continue
          if (Math.max(c.y, d.y) + gap < minY || Math.min(c.y, d.y) - gap > maxY) continue
          if (segmentDistance(a, b, c, d) < gap + 0.0003) return false
        }
      }
      // Avoid introducing DFM-CROSS-01
      for (const z of twoPinCrossZones) {
        if (z.ownNets.has(net)) continue
        if (distToSegment(a, z.a, z.b) <= 0.35 && distToSegment(b, z.a, z.b) <= 0.35) {
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
          if (Math.hypot(mx - z.midX, my - z.midY) <= z.halfSpan) return false
        }
      }
      return true
    }
    const isLongDiag = (a: Point, b: Point) => {
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      return len > 2.95 && Math.abs(b.x - a.x) > 0.05 && Math.abs(b.y - a.y) > 0.05
    }
    const dedupCollinear = (pts: Point[]): Point[] => {
      const out: Point[] = []
      for (const p of pts) {
        const last = out.at(-1)
        if (last && Math.hypot(p.x - last.x, p.y - last.y) < 1e-4) continue
        const before = out.at(-2)
        if (before && last) {
          const dx = last.x - before.x, dy = last.y - before.y
          const ex = p.x - last.x, ey = p.y - last.y
          const lu = Math.hypot(dx, dy), lv = Math.hypot(ex, ey)
          if (lu > 1e-6 && lv > 1e-6 && Math.abs(dx * ey - dy * ex) / (lu * lv) < 1e-5 && dx * ex + dy * ey > 0) {
            out.pop()
          }
        }
        out.push({ x: round(p.x), y: round(p.y) })
      }
      return out
    }
    const lineIntersect = (p1: Point, p2: Point, p3: Point, p4: Point): Point | null => {
      const d1x = p2.x - p1.x, d1y = p2.y - p1.y
      const d2x = p4.x - p3.x, d2y = p4.y - p3.y
      const denom = d1x * d2y - d1y * d2x
      if (Math.abs(denom) < 1e-6) return null
      const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / denom
      return { x: round(p1.x + t * d1x), y: round(p1.y + t * d1y) }
    }

    const runCleanDfmOnIndices = (indices: number[]) => {
      for (const ti of indices) {
      const trk = tracks[ti]
      if (!trk || trk.points.length < 3) continue
      const savedPts = trk.points.map(p => ({ ...p }))
      let pts = dedupCollinear(trk.points)

      // Pass 0: Greedy farthest-safe octilinear corridor simplification (runs ONLY when track actually has an interior stub)
      const hasInteriorStub = pts.length >= 4 && pts.some((p, k) =>
        k > 0 && Math.hypot(p.x - pts[k - 1].x, p.y - pts[k - 1].y) < 0.505 &&
        !isLeadPoint(trk.net, pts[k - 1]) && !isLeadPoint(trk.net, p)
      )
      if (hasInteriorStub) {
        for (let pass0 = 0; pass0 < 2; pass0++) {
          let simplified = false
          const nextPts: Point[] = [pts[0]]
          let idx = 0
          while (idx < pts.length - 1) {
            const a = pts[idx]
            const prevPt = nextPts.length >= 2 ? nextPts[nextPts.length - 2] : null
            let jumped = false
            const maxJ = Math.min(pts.length - 1, idx + 16)
            for (let j = maxJ; j >= idx + 2; j--) {
              const b = pts[j]
              const afterPt = j + 1 < pts.length ? pts[j + 1] : null
              const dx = b.x - a.x, dy = b.y - a.y
              const adx = Math.abs(dx), ady = Math.abs(dy)
              const dist = Math.hypot(dx, dy)
              // 0a. Direct H/V or <=2.92mm 45° shortcut
              const isOctiDirect = adx < 0.02 || ady < 0.02 || (Math.abs(adx - ady) < 0.04 && dist <= 2.92)
              if (isOctiDirect && (dist >= 0.505 || isLeadPoint(trk.net, a) || isLeadPoint(trk.net, b))) {
                const angA = prevPt ? segAngleDeg(prevPt, a, b) : 180
                const angB = afterPt ? segAngleDeg(a, b, afterPt) : 180
                if ((angA > 102 || isLeadPoint(trk.net, a)) && (angB > 102 || isLeadPoint(trk.net, b)) &&
                    isSegmentSafe(a, b, trk.layer, trk.net, trk.widthMm, ti)) {
                  nextPts.push(b)
                  idx = j
                  jumped = true
                  simplified = true
                  break
                }
              }
              // 0b. Clean 2-segment octilinear connector (H+45°, 45°+H, V+45°, 45°+V)
              if (adx > 0.02 && ady > 0.02) {
                const diag = Math.min(adx, ady)
                const sx = Math.sign(dx), sy = Math.sign(dy)
                if (diag * Math.SQRT2 <= 2.92 && diag * Math.SQRT2 >= 0.505) {
                  const mids: Point[] = adx >= ady
                    ? [
                        { x: round(b.x - sx * diag), y: a.y },
                        { x: round(a.x + sx * diag), y: b.y },
                      ]
                    : [
                        { x: a.x, y: round(b.y - sy * diag) },
                        { x: b.x, y: round(a.y + sy * diag) },
                      ]
                  for (const m of mids) {
                    const l1 = Math.hypot(m.x - a.x, m.y - a.y)
                    const l2 = Math.hypot(b.x - m.x, b.y - m.y)
                    if (l1 < 0.505 && !isLeadPoint(trk.net, a)) continue
                    if (l2 < 0.505 && !isLeadPoint(trk.net, b)) continue
                    if (isLongDiag(a, m) || isLongDiag(m, b)) continue
                    const angA = prevPt ? segAngleDeg(prevPt, a, m) : 180
                    const angM = segAngleDeg(a, m, b)
                    const angB = afterPt ? segAngleDeg(m, b, afterPt) : 180
                    if ((angA > 102 || isLeadPoint(trk.net, a)) && angM > 102 && (angB > 102 || isLeadPoint(trk.net, b)) &&
                        isSegmentSafe(a, m, trk.layer, trk.net, trk.widthMm, ti) &&
                        isSegmentSafe(m, b, trk.layer, trk.net, trk.widthMm, ti)) {
                      nextPts.push(m, b)
                      idx = j
                      jumped = true
                      simplified = true
                      break
                    }
                  }
                  if (jumped) break
                }
                // 0c. Clean 3-segment octilinear connector (H -> 45° -> V or V -> 45° -> H) for micro-staircases
                // whose 2-segment leg would be < 0.505mm (e.g. dx=1.04, dy=-2.88 -> H/45°/V with all legs >= 0.51mm!).
                if (!jumped && adx >= 0.85 && ady >= 0.85) {
                  for (const ds of [0.38, 0.45, 0.55, 0.75, 1.05, 1.40]) {
                    if (jumped) break
                    if (ds >= adx - 0.505 || ds >= ady - 0.505 || ds * Math.SQRT2 > 2.92 || ds * Math.SQRT2 < 0.51) continue
                    const triCandidates: Array<[Point, Point]> = [
                      [{ x: round(b.x - sx * ds), y: a.y }, { x: b.x, y: round(a.y + sy * ds) }],
                      [{ x: a.x, y: round(b.y - sy * ds) }, { x: round(a.x + sx * ds), y: b.y }],
                      [{ x: round(a.x + sx * 0.52), y: a.y }, { x: round(a.x + sx * (0.52 + ds)), y: round(a.y + sy * ds) }],
                    ]
                    for (const [m1, m2] of triCandidates) {
                      const l1 = Math.hypot(m1.x - a.x, m1.y - a.y)
                      const l2 = Math.hypot(m2.x - m1.x, m2.y - m1.y)
                      const l3 = Math.hypot(b.x - m2.x, b.y - m2.y)
                      if (l1 < 0.51 && !isLeadPoint(trk.net, a)) continue
                      if (l2 < 0.51 || (l3 < 0.51 && !isLeadPoint(trk.net, b))) continue
                      if (isLongDiag(a, m1) || isLongDiag(m1, m2) || isLongDiag(m2, b)) continue
                      const angA = prevPt ? segAngleDeg(prevPt, a, m1) : 180
                      const ang1 = segAngleDeg(a, m1, m2)
                      const ang2 = segAngleDeg(m1, m2, b)
                      const angB = afterPt ? segAngleDeg(m2, b, afterPt) : 180
                      if ((angA > 102 || isLeadPoint(trk.net, a)) && ang1 > 102 && ang2 > 102 && (angB > 102 || isLeadPoint(trk.net, b)) &&
                          isSegmentSafe(a, m1, trk.layer, trk.net, trk.widthMm, ti) &&
                          isSegmentSafe(m1, m2, trk.layer, trk.net, trk.widthMm, ti) &&
                          isSegmentSafe(m2, b, trk.layer, trk.net, trk.widthMm, ti)) {
                        nextPts.push(m1, m2, b)
                        idx = j
                        jumped = true
                        simplified = true
                        break
                      }
                    }
                  }
                  if (jumped) break
                }
              }
            }
            if (!jumped) {
              nextPts.push(pts[idx + 1])
              idx++
            }
          }
          pts = dedupCollinear(nextPts)
          if (!simplified) break
        }
      }

      for (let iter = 0; iter < 24; iter++) {
        let changed = false

        // Pass 1: Eliminate interior short stubs (< 0.505mm) via vertex shortcut, 2-vertex jog collapse, 45°-bevel expansion, or corner merge
        for (let k = 0; k < pts.length - 1; k++) {
          const a = pts[k], b = pts[k + 1]
          const len = Math.hypot(b.x - a.x, b.y - a.y)
          if (len >= 0.505) continue
          if (isLeadPoint(trk.net, a) || isLeadPoint(trk.net, b)) continue

          // 1a. Try removing vertex k (shortcut pts[k-1] -> pts[k+1])
          if (k > 0) {
            const prev = pts[k - 1]
            const newLen = Math.hypot(b.x - prev.x, b.y - prev.y)
            const angPrev = k >= 2 ? segAngleDeg(pts[k - 2], prev, b) : 180
            const angNext = k + 2 < pts.length ? segAngleDeg(prev, b, pts[k + 2]) : 180
            const okAngPrev = angPrev > 102 || isLeadPoint(trk.net, prev)
            const okAngNext = angNext > 102 || isLeadPoint(trk.net, b)
            if (newLen >= 0.505 && !isLongDiag(prev, b) && okAngPrev && okAngNext &&
                isSegmentSafe(prev, b, trk.layer, trk.net, trk.widthMm, ti)) {
              pts.splice(k, 1)
              pts = dedupCollinear(pts)
              changed = true
              break
            }
          }
          // 1b. Try removing vertex k+1 (shortcut pts[k] -> pts[k+2])
          if (k + 2 < pts.length) {
            const next = pts[k + 2]
            const newLen = Math.hypot(next.x - a.x, next.y - a.y)
            const angPrev = k >= 1 ? segAngleDeg(pts[k - 1], a, next) : 180
            const angNext = k + 3 < pts.length ? segAngleDeg(a, next, pts[k + 3]) : 180
            const okAngPrev = angPrev > 102 || isLeadPoint(trk.net, a)
            const okAngNext = angNext > 102 || isLeadPoint(trk.net, next)
            if (newLen >= 0.505 && !isLongDiag(a, next) && okAngPrev && okAngNext &&
                isSegmentSafe(a, next, trk.layer, trk.net, trk.widthMm, ti)) {
              pts.splice(k + 1, 1)
              pts = dedupCollinear(pts)
              changed = true
              break
            }
          }
          // 1b2. Multi-vertex staircase / micro-jog collapse: shortcut pts[k-1] -> pts[k+m] (m=2..4) when safe and non-long-diag
          if (k > 0) {
            const prev = pts[k - 1]
            let collapsed = false
            for (const m of [4, 3, 2]) {
              if (k + m >= pts.length) continue
              const next = pts[k + m]
              const directLen = Math.hypot(next.x - prev.x, next.y - prev.y)
              const angPrev = k >= 2 ? segAngleDeg(pts[k - 2], prev, next) : 180
              const angNext = k + m + 1 < pts.length ? segAngleDeg(prev, next, pts[k + m + 1]) : 180
              if (directLen >= 0.505 && !isLongDiag(prev, next) &&
                  (angPrev > 102 || isLeadPoint(trk.net, prev)) &&
                  (angNext > 102 || isLeadPoint(trk.net, next)) &&
                  isSegmentSafe(prev, next, trk.layer, trk.net, trk.widthMm, ti)) {
                pts.splice(k, m)
                pts = dedupCollinear(pts)
                changed = true
                collapsed = true
                break
              }
            }
            if (collapsed) break
            // 1b3. Forward multi-vertex micro-jog collapse: shortcut pts[k] -> pts[k+m] (m=3..4) symmetric to 1b2
            for (const m of [4, 3]) {
              if (k + m >= pts.length) continue
              const next = pts[k + m]
              const directLen = Math.hypot(next.x - a.x, next.y - a.y)
              const angPrev = k >= 1 ? segAngleDeg(pts[k - 1], a, next) : 180
              const angNext = k + m + 1 < pts.length ? segAngleDeg(a, next, pts[k + m + 1]) : 180
              if (directLen >= 0.505 && !isLongDiag(a, next) &&
                  (angPrev > 102 || isLeadPoint(trk.net, a)) &&
                  (angNext > 102 || isLeadPoint(trk.net, next)) &&
                  isSegmentSafe(a, next, trk.layer, trk.net, trk.widthMm, ti)) {
                pts.splice(k + 1, m - 1)
                pts = dedupCollinear(pts)
                changed = true
                collapsed = true
                break
              }
            }
            if (collapsed) break
            if (k + 2 < pts.length) {
              const next = pts[k + 2]
              const directLen = Math.hypot(next.x - prev.x, next.y - prev.y)
              const angPrev = k >= 2 ? segAngleDeg(pts[k - 2], prev, next) : 180
              const angNext = k + 3 < pts.length ? segAngleDeg(prev, next, pts[k + 3]) : 180
              if (directLen >= 0.505 && !isLongDiag(prev, next) &&
                  (angPrev >= 82 || isLeadPoint(trk.net, prev)) &&
                  (angNext >= 82 || isLeadPoint(trk.net, next)) &&
                  isSegmentSafe(prev, next, trk.layer, trk.net, trk.widthMm, ti)) {
                pts.splice(k, 2)
                pts = dedupCollinear(pts)
                changed = true
                break
              }
            }
            if (k + 3 < pts.length && Math.hypot(pts[k + 2].x - b.x, pts[k + 2].y - b.y) < 0.505) {
              const q2 = lineIntersect(prev, a, pts[k + 2], pts[k + 3])
              if (q2 && Math.hypot(q2.x - a.x, q2.y - a.y) < 1.8 && Math.hypot(q2.x - pts[k + 2].x, q2.y - pts[k + 2].y) < 1.8) {
                const ql1 = Math.hypot(q2.x - prev.x, q2.y - prev.y)
                const ql2 = Math.hypot(pts[k + 3].x - q2.x, pts[k + 3].y - q2.y)
                const qAng = segAngleDeg(prev, q2, pts[k + 3])
                if ((ql1 >= 0.505 || isLeadPoint(trk.net, prev)) &&
                    (ql2 >= 0.505 || isLeadPoint(trk.net, pts[k + 3])) &&
                    qAng >= 82 && !isLongDiag(prev, q2) && !isLongDiag(q2, pts[k + 3]) &&
                    isSegmentSafe(prev, q2, trk.layer, trk.net, trk.widthMm, ti) &&
                    isSegmentSafe(q2, pts[k + 3], trk.layer, trk.net, trk.widthMm, ti)) {
                  pts.splice(k, 3, q2)
                  pts = dedupCollinear(pts)
                  changed = true
                  break
                }
              }
            }
          }
          // 1c. Expand a short 45° bevel between two longer legs to >= 0.56mm (tries symmetric & asymmetric pulls!)
          if (k > 0 && k + 2 < pts.length) {
            const prev = pts[k - 1], next = pts[k + 2]
            const l1 = Math.hypot(a.x - prev.x, a.y - prev.y)
            const l2 = Math.hypot(next.x - b.x, next.y - b.y)
            const ang1 = segAngleDeg(prev, a, b)
            const ang2 = segAngleDeg(a, b, next)
            if (ang1 > 110 && ang1 < 168 && ang2 > 110 && ang2 < 168) {
              const targetBevel = 0.56
              const need = Math.max(0.04, (targetBevel - len) / Math.SQRT2)
              const maxPull1 = isLeadPoint(trk.net, prev) ? Math.max(0, l1 - 0.12) : Math.max(0, l1 - 0.51)
              const maxPull2 = isLeadPoint(trk.net, next) ? Math.max(0, l2 - 0.12) : Math.max(0, l2 - 0.51)
              const pullRatios: Array<[number, number]> = [
                [1.0, 1.0], [1.5, 0.5], [0.5, 1.5], [2.0, 0.0], [0.0, 2.0], [1.8, 1.8],
              ]
              let expanded = false
              for (const [r1, r2] of pullRatios) {
                const pull1 = Math.min(need * r1, maxPull1)
                const pull2 = Math.min(need * r2, maxPull2)
                if (pull1 + pull2 <= 0.02) continue
                const qa = { x: round(a.x - ((a.x - prev.x) / l1) * pull1), y: round(a.y - ((a.y - prev.y) / l1) * pull1) }
                const qb = { x: round(b.x + ((next.x - b.x) / l2) * pull2), y: round(b.y + ((next.y - b.y) / l2) * pull2) }
                const newBevelLen = Math.hypot(qb.x - qa.x, qb.y - qa.y)
                const newAng1 = segAngleDeg(prev, qa, qb)
                const newAng2 = segAngleDeg(qa, qb, next)
                if (newBevelLen >= 0.51 && !isLongDiag(qa, qb) && newAng1 > 102 && newAng2 > 102 &&
                    isSegmentSafe(qa, qb, trk.layer, trk.net, trk.widthMm, ti)) {
                  pts[k] = qa
                  pts[k + 1] = qb
                  pts = dedupCollinear(pts)
                  changed = true
                  expanded = true
                  break
                }
              }
              if (expanded) break
            }
            // 1d. Merge tiny segment into clean intersection corner of adjacent segments
            const q = lineIntersect(prev, a, b, next)
            if (q && Math.hypot(q.x - a.x, q.y - a.y) < 1.5 && Math.hypot(q.x - b.x, q.y - b.y) < 1.5) {
              const ql1 = Math.hypot(q.x - prev.x, q.y - prev.y)
              const ql2 = Math.hypot(next.x - q.x, next.y - q.y)
              const qAng = segAngleDeg(prev, q, next)
              const okQ1 = ql1 >= 0.505 || isLeadPoint(trk.net, prev)
              const okQ2 = ql2 >= 0.505 || isLeadPoint(trk.net, next)
              if (okQ1 && okQ2 && qAng > 102 && !isLongDiag(prev, q) && !isLongDiag(q, next) &&
                  isSegmentSafe(prev, q, trk.layer, trk.net, trk.widthMm, ti) &&
                  isSegmentSafe(q, next, trk.layer, trk.net, trk.widthMm, ti)) {
                pts.splice(k, 2, q)
                pts = dedupCollinear(pts)
                changed = true
                break
              }
            }
          }
          // 1e. Last-resort safe shortcut even if intermediate angle is ~90° (Pass 2 will chamfer it!)
          if (k > 0 && !changed) {
            const prev = pts[k - 1]
            const newLen = Math.hypot(b.x - prev.x, b.y - prev.y)
            const angPrev = k >= 2 ? segAngleDeg(pts[k - 2], prev, b) : 180
            const angNext = k + 2 < pts.length ? segAngleDeg(prev, b, pts[k + 2]) : 180
            if (newLen >= 0.505 && !isLongDiag(prev, b) && angPrev >= 82 && angNext >= 82 &&
                isSegmentSafe(prev, b, trk.layer, trk.net, trk.widthMm, ti)) {
              pts.splice(k, 1)
              pts = dedupCollinear(pts)
              changed = true
              break
            }
          }
          if (k + 2 < pts.length && !changed) {
            const next = pts[k + 2]
            const newLen = Math.hypot(next.x - a.x, next.y - a.y)
            const angPrev = k >= 1 ? segAngleDeg(pts[k - 1], a, next) : 180
            const angNext = k + 3 < pts.length ? segAngleDeg(a, next, pts[k + 3]) : 180
            if (newLen >= 0.505 && !isLongDiag(a, next) && angPrev >= 82 && angNext >= 82 &&
                isSegmentSafe(a, next, trk.layer, trk.net, trk.widthMm, ti)) {
              pts.splice(k + 1, 1)
              pts = dedupCollinear(pts)
              changed = true
              break
            }
          }
        }

        // Pass 2: Chamfer 90° AND acute (< 78°) interior corners into >= 0.51mm bevels (eliminates DFM-RIGHT-01 & DFM-ACUTE-01 without DFM-STUB-01)
        for (let k = 1; k < pts.length - 1; k++) {
          const prev = pts[k - 1], cur = pts[k], next = pts[k + 1]
          const deg = segAngleDeg(prev, cur, next)
          if (deg > 102 || deg < 5) continue
          const isAcute = deg < 78
          if (!isAcute && (isLeadPoint(trk.net, prev) || isLeadPoint(trk.net, cur) || isLeadPoint(trk.net, next))) continue
          if (isAcute && isLeadPoint(trk.net, cur)) continue
          const l1 = Math.hypot(cur.x - prev.x, cur.y - prev.y)
          const l2 = Math.hypot(next.x - cur.x, next.y - cur.y)
          const chamferPairs: Array<[number, number]> = [
            [0.44, 0.44], [0.52, 0.52], [0.38, 0.38], [0.34, 0.34],
            [0.65, 0.65], [0.85, 0.85], [1.05, 1.05],
            [0.56, 0.34], [0.34, 0.56], [0.68, 0.28], [0.28, 0.68],
            [0.18, 0.55], [0.55, 0.18], [0.16, 0.54], [0.54, 0.16],
          ]
          for (const [c1, c2] of chamferPairs) {
            if (l1 < c1 + 0.05 || l2 < c2 + 0.05) continue
            const rem1 = l1 - c1, rem2 = l2 - c2
            if (rem1 < 0.51 && !isLeadPoint(trk.net, prev)) continue
            if (rem2 < 0.51 && !isLeadPoint(trk.net, next)) continue
            const q1 = { x: round(cur.x - ((cur.x - prev.x) / l1) * c1), y: round(cur.y - ((cur.y - prev.y) / l1) * c1) }
            const q2 = { x: round(cur.x + ((next.x - cur.x) / l2) * c2), y: round(cur.y + ((next.y - cur.y) / l2) * c2) }
            const ang1 = segAngleDeg(prev, q1, q2)
            const ang2 = segAngleDeg(q1, q2, next)
            if (Math.hypot(q2.x - q1.x, q2.y - q1.y) >= 0.51 && !isLongDiag(q1, q2) &&
                ang1 > 102 && ang2 > 102 &&
                isSegmentSafe(q1, q2, trk.layer, trk.net, trk.widthMm, ti)) {
              pts.splice(k, 1, q1, q2)
              pts = dedupCollinear(pts)
              changed = true
              break
            }
          }
          // Outward corner shift when an inside obstacle blocks inward chamfering
          if (!changed) {
            const u1x = (cur.x - prev.x) / l1, u1y = (cur.y - prev.y) / l1
            const u2x = (cur.x - next.x) / l2, u2y = (cur.y - next.y) / l2
            for (const push of [0.42, 0.62]) {
              const p1 = { x: round(cur.x + u1x * push), y: round(cur.y + u1y * push) }
              const p2 = { x: round(cur.x + u2x * push), y: round(cur.y + u2y * push) }
              const angA = k >= 2 ? segAngleDeg(pts[k - 2], prev, p1) : 180
              const angB = k + 2 < pts.length ? segAngleDeg(p2, next, pts[k + 2]) : 180
              const diagLen = Math.hypot(p2.x - p1.x, p2.y - p1.y)
              if (diagLen >= 0.51 && !isLongDiag(p1, p2) &&
                  (angA > 102 || isLeadPoint(trk.net, prev)) &&
                  (angB > 102 || isLeadPoint(trk.net, next)) &&
                  segAngleDeg(prev, p1, p2) > 102 && segAngleDeg(p1, p2, next) > 102 &&
                  isSegmentSafe(prev, p1, trk.layer, trk.net, trk.widthMm, ti) &&
                  isSegmentSafe(p1, p2, trk.layer, trk.net, trk.widthMm, ti) &&
                  isSegmentSafe(p2, next, trk.layer, trk.net, trk.widthMm, ti)) {
                pts.splice(k, 1, p1, p2)
                pts = dedupCollinear(pts)
                changed = true
                break
              }
            }
          }
          if (changed) break
        }

        // Pass 3: Split long diagonals (> 2.95mm) into H/V trunk + short 45° corners or tight staircase (eliminates DFM-DIAG-01)
        for (let k = 0; k < pts.length - 1; k++) {
          const a = pts[k], b = pts[k + 1]
          if (!isLongDiag(a, b)) continue
          const dx = b.x - a.x, dy = b.y - a.y
          const adx = Math.abs(dx), ady = Math.abs(dy)
          const sx = Math.sign(dx), sy = Math.sign(dy)
          const diagLen = Math.hypot(dx, dy)
          // 3a. Zero-extra-vertex adjacent H/V slide-shorten: when a 45° diagonal sits between perpendicular
          // H and V segments (e.g. V -> 45° -> H), slide endpoints inward along the adjacent H/V legs by d
          // so the diagonal shrinks <= 2.85mm with minimal perpendicular shift (d/sqrt(2)) and zero new stubs!
          if (k > 0 && k + 2 < pts.length && Math.abs(adx - ady) < 0.05 && !isLeadPoint(trk.net, a) && !isLeadPoint(trk.net, b)) {
            const pPrev = pts[k - 1], pNext = pts[k + 2]
            const prevV = Math.abs(a.x - pPrev.x) < 0.02 && Math.abs(a.y - pPrev.y) > 0.2
            const prevH = Math.abs(a.y - pPrev.y) < 0.02 && Math.abs(a.x - pPrev.x) > 0.2
            const nextH = Math.abs(pNext.y - b.y) < 0.02 && Math.abs(pNext.x - b.x) > 0.2
            const nextV = Math.abs(pNext.x - b.x) < 0.02 && Math.abs(pNext.y - b.y) > 0.2
            const needSlide = (diagLen - 2.78) / Math.SQRT2
            if (needSlide > 0.04 && needSlide < Math.min(adx, ady) - 0.45 && ((prevV && nextH) || (prevH && nextV))) {
              let slid = false
              for (const d of [needSlide, needSlide + 0.16, needSlide + 0.32]) {
                const a2: Point = prevV ? { x: a.x, y: round(a.y + sy * d) } : { x: round(a.x + sx * d), y: a.y }
                const b2: Point = prevV ? { x: round(b.x - sx * d), y: b.y } : { x: b.x, y: round(b.y - sy * d) }
                const lPrev = Math.hypot(a2.x - pPrev.x, a2.y - pPrev.y)
                const lMid = Math.hypot(b2.x - a2.x, b2.y - a2.y)
                const lNext = Math.hypot(pNext.x - b2.x, pNext.y - b2.y)
                if ((lPrev >= 0.51 || isLeadPoint(trk.net, pPrev)) &&
                    lMid >= 0.51 && !isLongDiag(a2, b2) &&
                    (lNext >= 0.51 || isLeadPoint(trk.net, pNext)) &&
                    segAngleDeg(pPrev, a2, b2) > 102 && segAngleDeg(a2, b2, pNext) > 102 &&
                    isSegmentSafe(pPrev, a2, trk.layer, trk.net, trk.widthMm, ti) &&
                    isSegmentSafe(a2, b2, trk.layer, trk.net, trk.widthMm, ti) &&
                    isSegmentSafe(b2, pNext, trk.layer, trk.net, trk.widthMm, ti)) {
                  pts[k] = a2
                  pts[k + 1] = b2
                  pts = dedupCollinear(pts)
                  changed = true
                  slid = true
                  break
                }
              }
              if (slid) break
            }
          }
          // 3b. Adjacent-leg single-jog absorption: when a long 45° diagonal connects to an adjacent H or V leg
          // (prevV, nextV, prevH, or nextH), insert ONE H or V jog of j mm at frac t along the diagonal and absorb
          // the matching j mm shift directly into the adjacent H/V leg (all 135° corners, single-sided excursion!).
          if (Math.abs(adx - ady) < 0.05) {
            const pPrev = k > 0 ? pts[k - 1] : null
            const pNext = k + 2 < pts.length ? pts[k + 2] : null
            const prevV = Boolean(pPrev && !isLeadPoint(trk.net, a) && Math.abs(a.x - pPrev.x) < 0.02 && Math.abs(a.y - pPrev.y) > 0.2)
            const prevH = Boolean(pPrev && !isLeadPoint(trk.net, a) && Math.abs(a.y - pPrev.y) < 0.02 && Math.abs(a.x - pPrev.x) > 0.2)
            const nextV = Boolean(pNext && !isLeadPoint(trk.net, b) && Math.abs(pNext.x - b.x) < 0.02 && Math.abs(pNext.y - b.y) > 0.2)
            const nextH = Boolean(pNext && !isLeadPoint(trk.net, b) && Math.abs(pNext.y - b.y) < 0.02 && Math.abs(pNext.x - b.x) > 0.2)
            let absorbed = false
            const tryAbsorb = (newA: Point, m1: Point, m2: Point, newB: Point): boolean => {
              const segs: Array<[Point, Point]> = [[newA, m1], [m1, m2], [m2, newB]]
              if (pPrev && (newA.x !== a.x || newA.y !== a.y)) segs.unshift([pPrev, newA])
              if (pNext && (newB.x !== b.x || newB.y !== b.y)) segs.push([newB, pNext])
              for (const [u, v] of segs) {
                const l = Math.hypot(v.x - u.x, v.y - u.y)
                if (l < 0.51 && !isLeadPoint(trk.net, u) && !isLeadPoint(trk.net, v)) return false
                if (isLongDiag(u, v)) return false
                if (!isSegmentSafe(u, v, trk.layer, trk.net, trk.widthMm, ti)) return false
              }
              const full = [...(pPrev ? [pPrev] : []), newA, m1, m2, newB, ...(pNext ? [pNext] : [])]
              for (let idx = 1; idx < full.length - 1; idx++) {
                const ang = segAngleDeg(full[idx - 1], full[idx], full[idx + 1])
                if (ang <= 102 && !isLeadPoint(trk.net, full[idx])) return false
              }
              pts.splice(k, 2, newA, m1, m2, newB)
              pts = dedupCollinear(pts)
              changed = true
              return true
            }
            for (const jog of [0.56, 0.64, 0.52]) {
              if (absorbed) break
              for (const frac of [0.50, 0.58, 0.42, 0.66, 0.34, 0.74, 0.26]) {
                if (absorbed) break
                const d1 = adx * frac
                const d2 = adx - d1
                if (d1 * Math.SQRT2 < 0.51 || d2 * Math.SQRT2 < 0.51 || d1 * Math.SQRT2 > 2.90 || d2 * Math.SQRT2 > 2.90) continue
                if (nextV && pNext) {
                  // V-jog along diagonal absorbed into nextV leg (slides B to B' = (b.x, b.y + sy * jog))
                  const m1 = { x: round(a.x + sx * d1), y: round(a.y + sy * d1) }
                  const m2 = { x: m1.x, y: round(m1.y + sy * jog) }
                  const newB = { x: b.x, y: round(b.y + sy * jog) }
                  if (tryAbsorb(a, m1, m2, newB)) { absorbed = true; break }
                }
                if (prevV && pPrev) {
                  // V-jog absorbed into prevV leg (slides A to A' = (a.x, a.y - sy * jog))
                  const newA = { x: a.x, y: round(a.y - sy * jog) }
                  const m1 = { x: round(newA.x + sx * d1), y: round(newA.y + sy * d1) }
                  const m2 = { x: m1.x, y: round(m1.y + sy * jog) }
                  if (tryAbsorb(newA, m1, m2, b)) { absorbed = true; break }
                }
                if (nextH && pNext) {
                  // H-jog absorbed into nextH leg (slides B to B' = (b.x + sx * jog, b.y))
                  const m1 = { x: round(a.x + sx * d1), y: round(a.y + sy * d1) }
                  const m2 = { x: round(m1.x + sx * jog), y: m1.y }
                  const newB = { x: round(b.x + sx * jog), y: b.y }
                  if (tryAbsorb(a, m1, m2, newB)) { absorbed = true; break }
                }
                if (prevH && pPrev) {
                  // H-jog absorbed into prevH leg (slides A to A' = (a.x - sx * jog, a.y))
                  const newA = { x: round(a.x - sx * jog), y: a.y }
                  const m1 = { x: round(newA.x + sx * d1), y: round(newA.y + sy * d1) }
                  const m2 = { x: round(m1.x + sx * jog), y: m1.y }
                  if (tryAbsorb(newA, m1, m2, b)) { absorbed = true; break }
                }
              }
            }
            if (absorbed) break
          }
          const candidates: Point[][] = []
          for (const maxSpan of [1.8, 1.3, 0.9, 0.6]) {
            const ds = Math.min(adx, ady, maxSpan)
            if (ds < 0.4) continue
            // H -> 45° -> V and V -> 45° -> H
            candidates.push([{ x: round(b.x - sx * ds), y: a.y }, { x: b.x, y: round(a.y + sy * ds) }])
            candidates.push([{ x: a.x, y: round(b.y - sy * ds) }, { x: round(a.x + sx * ds), y: b.y }])
          }
          // One-sided 45°->H(0.52..0.60)->diag and 45°->V(0.52..0.60)->diag splits:
          // Stays strictly on ONE side of the original diagonal (0.00mm encroachment on an adjacent parallel 45° bus trace!)
          for (const jogMm of [0.52, 0.58]) {
            for (const frac of [0.42, 0.35, 0.50]) {
              const stepD = Math.min(adx, ady) * frac
              if (stepD * Math.SQRT2 >= 0.52 && stepD * Math.SQRT2 <= 2.90) {
                // Start-anchored 45° -> H -> diag (stays on +X/-Y side) & 45° -> V -> diag (stays on -X/+Y side)
                if (adx > stepD + jogMm + 0.35) {
                  const m1 = { x: round(a.x + sx * stepD), y: round(a.y + sy * stepD) }
                  const m2 = { x: round(m1.x + sx * jogMm), y: m1.y }
                  candidates.push([m1, m2])
                }
                if (ady > stepD + jogMm + 0.35) {
                  const m1 = { x: round(a.x + sx * stepD), y: round(a.y + sy * stepD) }
                  const m2 = { x: m1.x, y: round(m1.y + sy * jogMm) }
                  candidates.push([m1, m2])
                }
                // End-anchored diag -> H -> 45° & diag -> V -> 45°
                if (adx > stepD + jogMm + 0.35) {
                  const m2 = { x: round(b.x - sx * stepD), y: round(b.y - sy * stepD) }
                  const m1 = { x: round(m2.x - sx * jogMm), y: m2.y }
                  candidates.push([m1, m2])
                }
                if (ady > stepD + jogMm + 0.35) {
                  const m2 = { x: round(b.x - sx * stepD), y: round(b.y - sy * stepD) }
                  const m1 = { x: m2.x, y: round(m2.y - sy * jogMm) }
                  candidates.push([m1, m2])
                }
              }
            }
          }
          // Corridor-centered 2-bend H/V jog split (lean 12-candidate sweep)
          for (const tFrac of [0.45, 0.35]) {
            for (const xOff of [-0.16, 0.0, 0.16]) {
              const jogMm = 0.52
              const baseY = ady * tFrac
              const baseX = adx * tFrac
              if (baseX + xOff >= 0.40 && baseX + xOff + jogMm <= adx - 0.40) {
                const m1 = { x: round(a.x + sx * (baseX + xOff)), y: round(a.y + sy * baseY) }
                const m2 = { x: round(m1.x + sx * jogMm), y: m1.y }
                candidates.push([m1, m2])
              }
              if (baseY + xOff >= 0.40 && baseY + xOff + jogMm <= ady - 0.40) {
                const m1 = { x: round(a.x + sx * baseX), y: round(a.y + sy * (baseY + xOff)) }
                const m2 = { x: m1.x, y: round(m1.y + sy * jogMm) }
                candidates.push([m1, m2])
              }
            }
          }
          // Alternating H/V zig-zag along the diagonal (max perpendicular excursion = ONLY 0.37mm on ONE side,
          // 0.00mm on the other side, regardless of total diagonal length — solves 4mm..20mm narrow diagonal corridors
          // with strictly >=0.52mm legs, 135° corners, and <=2.4mm diagonals — zero collinear splitting!).
          for (const jogMm of [0.53, 0.60, 0.72]) {
            for (const hFirst of [true, false]) {
              // Each H+V pair consumes jogMm in X and jogMm in Y, returning perpendicular offset back to 0.00mm!
              const maxPairs = Math.floor((Math.min(adx, ady) - 0.85) / jogMm)
              const minPairs = Math.max(1, Math.ceil((diagLen / 2.35 - 1) / 2))
              for (const nPairs of [...new Set([minPairs, minPairs + 1])].filter(p => p >= 1 && p <= Math.min(8, maxPairs))) {
                const nDiagSegs = 2 * nPairs + 1
                const remX = adx - nPairs * jogMm
                const remY = ady - nPairs * jogMm
                if (remX <= 0.4 * nDiagSegs || remY <= 0.4 * nDiagSegs) continue
                const segX = remX / nDiagSegs
                const segY = remY / nDiagSegs
                if (Math.hypot(segX, segY) > 2.90 || Math.hypot(segX, segY) < 0.52) continue
                const mids: Point[] = []
                let cx = a.x, cy = a.y
                for (let s = 0; s < nDiagSegs; s++) {
                  cx = round(cx + sx * segX)
                  cy = round(cy + sy * segY)
                  if (s < nDiagSegs - 1) {
                    mids.push({ x: cx, y: cy })
                    const doH = (s % 2 === 0) ? hFirst : !hFirst
                    if (doH) cx = round(cx + sx * jogMm)
                    else cy = round(cy + sy * jogMm)
                    mids.push({ x: cx, y: cy })
                  }
                }
                if (mids.length > 0) candidates.push(mids)
              }
            }
          }
          // Tight diagonal-hugging staircase (stays within <=0.22..0.55mm of original already-safe diagonal a->b!)
          const nStepsList = [...new Set([Math.max(2, Math.ceil(diagLen / 2.2)), Math.max(2, Math.ceil(diagLen / 1.6))])]
          for (const nSteps of nStepsList) {
            for (const jogMm of [0.53, 0.60, 0.80]) {
              for (const horizFirst of [true, false]) {
                const totalJog = (nSteps - 1) * jogMm
                if (horizFirst && adx > totalJog + 0.45) {
                  const remX = adx - totalJog
                  const segX = remX / nSteps, segY = ady / nSteps
                  const mids: Point[] = []
                  let cx = a.x, cy = a.y
                  for (let s = 0; s < nSteps; s++) {
                    cx = round(cx + sx * segX)
                    cy = round(cy + sy * segY)
                    if (s < nSteps - 1) {
                      mids.push({ x: cx, y: cy })
                      cx = round(cx + sx * jogMm)
                      mids.push({ x: cx, y: cy })
                    }
                  }
                  if (mids.length > 0) candidates.push(mids)
                } else if (!horizFirst && ady > totalJog + 0.45) {
                  const remY = ady - totalJog
                  const segX = adx / nSteps, segY = remY / nSteps
                  const mids: Point[] = []
                  let cx = a.x, cy = a.y
                  for (let s = 0; s < nSteps; s++) {
                    cx = round(cx + sx * segX)
                    cy = round(cy + sy * segY)
                    if (s < nSteps - 1) {
                      mids.push({ x: cx, y: cy })
                      cy = round(cy + sy * jogMm)
                      mids.push({ x: cx, y: cy })
                    }
                  }
                  if (mids.length > 0) candidates.push(mids)
                }
              }
            }
          }
          let replaced = false
          for (const mids of candidates) {
            const chain = [a, ...mids, b]
            let ok = true
            for (let m = 0; m < chain.length - 1; m++) {
              const sl = Math.hypot(chain[m + 1].x - chain[m].x, chain[m + 1].y - chain[m].y)
              if (sl < 0.51 && !isLeadPoint(trk.net, chain[m]) && !isLeadPoint(trk.net, chain[m + 1])) { ok = false; break }
              if (isLongDiag(chain[m], chain[m + 1])) { ok = false; break }
              if (!isSegmentSafe(chain[m], chain[m + 1], trk.layer, trk.net, trk.widthMm, ti)) { ok = false; break }
            }
            for (let m = 1; m < chain.length - 1 && ok; m++) {
              const ang = segAngleDeg(chain[m - 1], chain[m], chain[m + 1])
              if (ang < 102) ok = false
            }
            if (ok) {
              pts.splice(k + 1, 0, ...mids)
              pts = dedupCollinear(pts)
              changed = true
              replaced = true
              break
            }
          }
          if (replaced) break
        }

        // Pass 4: Nudge non-lead vertices out of 2-pin passive DFM-CROSS-01 corridors (e.g. pad-approach corners over BOTTOM passives)
        if (!changed && twoPinCrossZones.length > 0 && pts.length >= 3) {
          for (let k = 0; k < pts.length - 1 && !changed; k++) {
            const pa = pts[k], pb = pts[k + 1]
            let hitZone: (typeof twoPinCrossZones)[number] | null = null
            for (const z of twoPinCrossZones) {
              if (z.ownNets.has(trk.net)) continue
              if (distToSegment(pa, z.a, z.b) <= 0.35 && distToSegment(pb, z.a, z.b) <= 0.35) {
                const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2
                if (Math.hypot(mx - z.midX, my - z.midY) <= z.halfSpan) {
                  hitZone = z
                  break
                }
              }
            }
            if (!hitZone) continue
            // First try removing an interior vertex inside the 0.35mm passive zone (e.g. a 0.15mm pad-approach knee directly under a 2-pin SMD)
            for (const remIdx of [k, k + 1]) {
              if (changed || remIdx <= 0 || remIdx >= pts.length - 1) continue
              const prevV = pts[remIdx - 1], nextV = pts[remIdx + 1]
              const directLen = Math.hypot(nextV.x - prevV.x, nextV.y - prevV.y)
              if (directLen < 0.51 && !isLeadPoint(trk.net, prevV) && !isLeadPoint(trk.net, nextV)) continue
              if (isLongDiag(prevV, nextV)) continue
              const angP = remIdx >= 2 ? segAngleDeg(pts[remIdx - 2], prevV, nextV) : 180
              const angN = remIdx + 2 < pts.length ? segAngleDeg(prevV, nextV, pts[remIdx + 2]) : 180
              if (angP <= 102 && !isLeadPoint(trk.net, prevV)) continue
              if (angN <= 102 && !isLeadPoint(trk.net, nextV)) continue
              if (isSegmentSafe(prevV, nextV, trk.layer, trk.net, trk.widthMm, ti)) {
                pts.splice(remIdx, 1)
                pts = dedupCollinear(pts)
                changed = true
                break
              }
            }
            if (changed) break
            // Try moving whichever endpoint (k or k+1) is an interior non-lead vertex outside the 0.36mm zone
            const tryIndices = [k, k + 1].filter(idx => idx > 0 && idx < pts.length - 1 && !isLeadPoint(trk.net, pts[idx]))
            for (const idx of tryIndices) {
              if (changed) break
              const origV = pts[idx]
              const prevV = pts[idx - 1], nextV = pts[idx + 1]
              const dxA = origV.x - prevV.x, dyA = origV.y - prevV.y
              const lenA = Math.hypot(dxA, dyA)
              const shifts: Point[] = []
              // Pull back along incoming segment (prevV -> origV) or push outward along cardinal/diagonal axes
              if (lenA > 0.35) {
                for (const back of [0.22, 0.36, 0.52]) {
                  if (lenA - back >= 0.51 || isLeadPoint(trk.net, prevV)) {
                    shifts.push({ x: round(origV.x - (dxA / lenA) * back), y: round(origV.y - (dyA / lenA) * back) })
                  }
                }
              }
              for (const d of [0.24, 0.36, 0.48]) {
                for (const [ox, oy] of [[0, d], [0, -d], [d, 0], [-d, 0], [d, d], [-d, d], [d, -d], [-d, -d]]) {
                  shifts.push({ x: round(origV.x + ox), y: round(origV.y + oy) })
                }
              }
              for (const candV of shifts) {
                if (distToSegment(candV, hitZone.a, hitZone.b) <= 0.37) continue
                const l1 = Math.hypot(candV.x - prevV.x, candV.y - prevV.y)
                const l2 = Math.hypot(nextV.x - candV.x, nextV.y - candV.y)
                if (l1 < 0.51 && !isLeadPoint(trk.net, prevV)) continue
                if (l2 < 0.51 && !isLeadPoint(trk.net, nextV)) continue
                if (isLongDiag(prevV, candV) || isLongDiag(candV, nextV)) continue
                const angMid = segAngleDeg(prevV, candV, nextV)
                const angP = idx >= 2 ? segAngleDeg(pts[idx - 2], prevV, candV) : 180
                const angN = idx + 2 < pts.length ? segAngleDeg(candV, nextV, pts[idx + 2]) : 180
                if (angMid <= 102) continue
                if (angP <= 102 && !isLeadPoint(trk.net, prevV)) continue
                if (angN <= 102 && !isLeadPoint(trk.net, nextV)) continue
                if (isSegmentSafe(prevV, candV, trk.layer, trk.net, trk.widthMm, ti) &&
                    isSegmentSafe(candV, nextV, trk.layer, trk.net, trk.widthMm, ti)) {
                  pts[idx] = candV
                  pts = dedupCollinear(pts)
                  changed = true
                  break
                }
              }
            }
          }
        }

        if (!changed) break
      }

      trk.points = pts
      // Strict rollback guard: never allow geometry cleanup to degrade connectivity
      const afterConn = gaps()
      if (afterConn.openConnections > bestConnectivity.openConnections) {
        trk.points = savedPts
      } else {
        bestConnectivity = afterConn
      }
      }
    }
    runCleanDfmOnIndices(tracks.map((_, i) => i))

    // R13-DFM: Non-regressive post-cleanup localized-penalty re-route when connectivity is 0-open
    // but a pinched corridor still left a >2.95mm diagonal (DFM-DIAG-01) or <0.50mm interior stub (DFM-STUB-01).
    // Stamps a localized layer penalty over the offending segment so A* detours cleanly (or drops an existing via earlier,
    // strictly bounded by hardViaCap=2), keeping ONLY if openConnections stays 0 AND total DFM issues strictly drop!
    if (useR13SteinerAndDiffTune && bestConnectivity.openConnections === 0) {
      const countDfmIssues = () => {
        let longDiags = 0, stubs = 0, rights = 0, acutes = 0
        for (const tr of tracks) {
          for (let k = 1; k < tr.points.length; k++) {
            const pa = tr.points[k - 1], pb = tr.points[k]
            const l = Math.hypot(pb.x - pa.x, pb.y - pa.y)
            if (isLongDiag(pa, pb)) longDiags++
            if (l < 0.502 && !isLeadPoint(tr.net, pa) && !isLeadPoint(tr.net, pb)) stubs++
          }
          for (let k = 1; k < tr.points.length - 1; k++) {
            const deg = segAngleDeg(tr.points[k - 1], tr.points[k], tr.points[k + 1])
            if (deg > 5 && deg < 75) acutes++
            else if (deg >= 80 && deg <= 100 && !isLeadPoint(tr.net, tr.points[k - 1]) && !isLeadPoint(tr.net, tr.points[k]) && !isLeadPoint(tr.net, tr.points[k + 1])) rights++
          }
        }
        let viaExcess = 0
        const vByNet = new Map<string, number>()
        for (const v of vias) if (!power(v.net) && !ground(v.net)) vByNet.set(v.net, (vByNet.get(v.net) ?? 0) + 1)
        for (const cnt of vByNet.values()) if (cnt > 2) viaExcess += cnt - 2
        return { longDiags, stubs, rights, acutes, viaExcess }
      }
      const dfmTotalOf = (s: ReturnType<typeof countDfmIssues>) => s.longDiags + s.stubs + s.rights + s.acutes + s.viaExcess
      const baseDiagStats = countDfmIssues()
      if (baseDiagStats.longDiags > 0 || baseDiagStats.stubs > 0) {
        const dfmRerouteStart = performance.now()
        const badSegsByNet = new Map<string, Array<{ layer: PcbCopperLayer; a: Point; b: Point; isDiag: boolean }>>()
        for (const tr of tracks) {
          for (let k = 1; k < tr.points.length; k++) {
            const pa = tr.points[k - 1], pb = tr.points[k]
            const l = Math.hypot(pb.x - pa.x, pb.y - pa.y)
            const isD = isLongDiag(pa, pb)
            const isS = l < 0.502 && !isLeadPoint(tr.net, pa) && !isLeadPoint(tr.net, pb)
            if (isD || isS) {
              const arr = badSegsByNet.get(tr.net) ?? []
              arr.push({ layer: tr.layer, a: pa, b: pb, isDiag: isD })
              badSegsByNet.set(tr.net, arr)
            }
          }
        }
        // Prioritize long-diagonal nets first, then stub nets (capped at 3 nets & 1500ms)
        const orderedBadNets = [...badSegsByNet.entries()]
          .sort((a, b) => (b[1].some(x => x.isDiag) ? 1 : 0) - (a[1].some(x => x.isDiag) ? 1 : 0))
          .slice(0, 3)
        let curStats = baseDiagStats
        const entryMap = new Map(entries)
        const zeroTrack = activeLayers.map(() => new Float32Array(cells))
        const zeroVia = new Float32Array(cells)
        for (const [badNet, segList] of orderedBadNets) {
          if (dfmTotalOf(curStats) === 0 || performance.now() - dfmRerouteStart > 1500) break
          const badEps = entryMap.get(badNet)
          if (!badEps) continue
          const primarySeg = segList.find(s => s.isDiag) ?? segList[0]
          // Find closest sibling target net within 0.90mm of the offending segment
          let pinSibling: string | null = null
          let pinDist = 0.90
          for (const ot of tracks) {
            if (ot.net === badNet || ot.layer !== primarySeg.layer || !entryMap.has(ot.net)) continue
            for (let k = 1; k < ot.points.length; k++) {
              const d = segmentDistance(primarySeg.a, primarySeg.b, ot.points[k - 1], ot.points[k])
              if (d < pinDist) { pinDist = d; pinSibling = ot.net }
            }
          }
          // Build localized layer penalty around offending segments so A* chooses a different corridor or earlier via
          const histTrack = activeLayers.map(() => new Float32Array(cells))
          for (const seg of segList) {
            const li = layerIndex.get(seg.layer)
            if (li === undefined) continue
            const buf = histTrack[li]
            const pA = seg.isDiag
              ? { x: seg.a.x + (seg.b.x - seg.a.x) * 0.15, y: seg.a.y + (seg.b.y - seg.a.y) * 0.15 }
              : seg.a
            const pB = seg.isDiag
              ? { x: seg.a.x + (seg.b.x - seg.a.x) * 0.85, y: seg.a.y + (seg.b.y - seg.a.y) * 0.85 }
              : seg.b
            fillSegment(pA, pB, seg.isDiag ? 0.35 : 0.28, (cid) => {
              buf[cid] = Math.max(buf[cid], seg.isDiag ? 95 : 45)
            })
          }
          const dfmPfCtx = {
            presentTrack: zeroTrack,
            presentVia: zeroVia,
            historyTrack: histTrack,
            historyVia: zeroVia,
            ignoreSiblingTracks: false,
          }
          const groupsToTry: Array<{ grp: string[]; usePenalty: boolean }> = [
            { grp: [badNet], usePenalty: true },
            { grp: [badNet], usePenalty: false },
          ]
          if (pinSibling) {
            groupsToTry.push(
              { grp: [badNet, pinSibling], usePenalty: true },
              { grp: [pinSibling, badNet], usePenalty: true }
            )
          }
          for (const { grp, usePenalty } of groupsToTry) {
            if (performance.now() - dfmRerouteStart > 1600) break
            const snapTracks = tracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) }))
            const snapVias = vias.map(v => ({ ...v }))
            const grpSet = new Set(grp)
            for (let i = tracks.length - 1; i >= 0; i--) {
              if (grpSet.has(tracks[i].net) && !tracks[i].id.startsWith('local-escape-') && !tracks[i].id.startsWith('local-usb-tie-') && !tracks[i].id.startsWith('local-usb-link-')) {
                tracks.splice(i, 1)
              }
            }
            for (let i = vias.length - 1; i >= 0; i--) {
              if (grpSet.has(vias[i].net)) vias.splice(i, 1)
            }
            const beforeNewIdx = tracks.length
            for (const gn of grp) {
              const eps = entryMap.get(gn)
              if (!eps) continue
              const viaCap = !power(gn) && !ground(gn) ? 2 : 0
              routeNet(gn, eps, false, true, false, viaCap, usePenalty ? dfmPfCtx : undefined, true)
            }
            const newIdxs: number[] = []
            for (let i = beforeNewIdx; i < tracks.length; i++) newIdxs.push(i)
            runCleanDfmOnIndices(newIdxs)
            // Also re-clean pinSibling if badNet moved out of its way!
            if (pinSibling && !grpSet.has(pinSibling)) {
              const sibIdxs = tracks.map((t, idx) => t.net === pinSibling ? idx : -1).filter(idx => idx >= 0)
              if (sibIdxs.length) runCleanDfmOnIndices(sibIdxs)
            }
            const candConn = gaps()
            const candStats = countDfmIssues()
            const usbLenBlowup = grp.some(n => usb(n)) && grp.some(n => {
              const oldL = snapTracks.filter(t => t.net === n).reduce((s, t) => s + t.points.slice(1).reduce((a, p, i) => a + Math.hypot(p.x - t.points[i].x, p.y - t.points[i].y), 0), 0)
              const newL = tracks.filter(t => t.net === n).reduce((s, t) => s + t.points.slice(1).reduce((a, p, i) => a + Math.hypot(p.x - t.points[i].x, p.y - t.points[i].y), 0), 0)
              return newL > oldL + 2.5
            })
            const improved =
              !usbLenBlowup &&
              candConn.openConnections === 0 &&
              candStats.viaExcess <= curStats.viaExcess &&
              candStats.longDiags <= curStats.longDiags &&
              dfmTotalOf(candStats) < dfmTotalOf(curStats)
            if (improved) {
              bestConnectivity = candConn
              curStats = candStats
              break
            } else {
              tracks.splice(0, tracks.length, ...snapTracks)
              vias.splice(0, vias.length, ...snapVias)
            }
          }
        }
      }
    }

    // R13-B: Clearance- & DFM-verified differential pair length-matching meander tuning
    // Eliminates SI-DIFF-03 (>0.5mm info / >1.5mm warn) & SI-DIFF-SKEW-01 (>1.2mm warn) on matched diff pairs
    // using strictly 135°-chamfered trapezoid/U-bumps (>=0.52mm segments, <=2.90mm diagonals, full DRC check + rollback).
    if (useR13SteinerAndDiffTune && bestConnectivity.openConnections === 0) {
      const diffPairsToTune: Array<[string, string]> = []
      const seenPairKey = new Set<string>()
      const addPair = (np: string, nn: string) => {
        if (!nets.has(np) || !nets.has(nn) || np === nn) return
        const pk = [np, nn].sort().join('::')
        if (seenPairKey.has(pk)) return
        seenPairKey.add(pk)
        diffPairsToTune.push([np, nn])
      }
      for (const up of netRoles?.usbPairs ?? []) addPair(up.netP, up.netN)
      const targetNetArr = [...nets.keys()]
      const byUpper = new Map(targetNetArr.map(n => [n.toUpperCase(), n]))
      for (const n of targetNetArr) {
        const u = n.toUpperCase()
        if (u.endsWith('_DP')) { const m = byUpper.get(u.slice(0, -3) + '_DM'); if (m) addPair(n, m) }
        else if (u.endsWith('_D+')) { const m = byUpper.get(u.slice(0, -3) + '_D-'); if (m) addPair(n, m) }
        else if (u.endsWith('_P')) { const m = byUpper.get(u.slice(0, -2) + '_N'); if (m) addPair(n, m) }
      }
      const netLen = (n: string) => tracks
        .filter(t => t.net === n)
        .reduce((s, t) => s + t.points.slice(1).reduce((a, p, i) => a + Math.hypot(p.x - t.points[i].x, p.y - t.points[i].y), 0), 0)
      const isMeanderChainSafe = (chain: Point[], trk: PcbTrack, ti: number, segIdx: number): boolean => {
        const selfGap = trk.widthMm + spacing
        for (let m = 0; m < chain.length - 1; m++) {
          const p1 = chain[m], p2 = chain[m + 1]
          const sl = Math.hypot(p2.x - p1.x, p2.y - p1.y)
          if (sl < 0.515 && !isLeadPoint(trk.net, p1) && !isLeadPoint(trk.net, p2)) return false
          if (isLongDiag(p1, p2)) return false
          if (!isSegmentSafe(p1, p2, trk.layer, trk.net, trk.widthMm, ti)) return false
          // Check against non-adjacent segments of the same track and other tracks of the same net on same layer
          for (let j = 0; j < trk.points.length - 1; j++) {
            if (j === segIdx) continue
            if (m === 0 && j === segIdx - 1) continue
            if (m === chain.length - 2 && j === segIdx + 1) continue
            if (segmentDistance(p1, p2, trk.points[j], trk.points[j + 1]) < selfGap) return false
          }
          for (let k = m + 2; k < chain.length - 1; k++) {
            if (segmentDistance(p1, p2, chain[k], chain[k + 1]) < selfGap) return false
          }
          for (let oi = 0; oi < tracks.length; oi++) {
            if (oi === ti) continue
            const ot = tracks[oi]
            if (ot.net !== trk.net || ot.layer !== trk.layer) continue
            const segA = chain[0], segB = chain[chain.length - 1]
            for (let j = 0; j < ot.points.length - 1; j++) {
              const op1 = ot.points[j], op2 = ot.points[j + 1]
              // Same-net tracks sharing the start/end pad vertex `segA`/`segB` legally touch at that pad!
              const shareA = m === 0 && (Math.hypot(op1.x - segA.x, op1.y - segA.y) < 0.05 || Math.hypot(op2.x - segA.x, op2.y - segA.y) < 0.05)
              const shareB = m === chain.length - 2 && (Math.hypot(op1.x - segB.x, op1.y - segB.y) < 0.05 || Math.hypot(op2.x - segB.x, op2.y - segB.y) < 0.05)
              if (shareA || shareB) continue
              if (segmentDistance(p1, p2, op1, op2) < selfGap) return false
            }
          }
        }
        // Check interior corner angles (strictly > 101° -> avoids DFM-RIGHT-01 80°-100° and DFM-ACUTE-01 <75°)
        const prevPt = segIdx > 0 ? trk.points[segIdx - 1] : null
        const nextPt = segIdx + 2 < trk.points.length ? trk.points[segIdx + 2] : null
        if (prevPt && segAngleDeg(prevPt, chain[0], chain[1]) <= 101 && !isLeadPoint(trk.net, chain[0])) return false
        if (nextPt && segAngleDeg(chain[chain.length - 2], chain[chain.length - 1], nextPt) <= 101 && !isLeadPoint(trk.net, chain[chain.length - 1])) return false
        for (let m = 1; m < chain.length - 1; m++) {
          if (segAngleDeg(chain[m - 1], chain[m], chain[m + 1]) <= 101) return false
        }
        return true
      }

      for (const [netP, netN] of diffPairsToTune) {
        // First: if a differential pair has severe length skew (> 3.0mm, e.g. one leg dropped its via on the wrong side
        // of a connector), try non-regressive single-net reroute of ONLY the longer net from alternate start pads
        // (e.g. BOTTOM/inner test-point pad first) with hardViaCap=2 so both legs share the same compact corridor!
        {
          const lenP0 = netLen(netP), lenN0 = netLen(netN)
          const skew0 = Math.abs(lenP0 - lenN0)
          if (lenP0 > 0 && lenN0 > 0 && skew0 > 3.0) {
            const longNet = lenP0 > lenN0 ? netP : netN
            const longEps = entries.find(([n]) => n === longNet)?.[1]
            if (longEps && longEps.length >= 2) {
              const curLongVias = vias.filter(v => v.net === longNet).length
              let bestSkew = skew0
              let bestSnapTracks = tracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) }))
              let bestSnapVias = vias.map(v => ({ ...v }))
              const altOrders: Pad[][] = []
              // Prefer starting from a non-TOP pad (e.g. BOTTOM TP) or furthest/reversed pad so the via drops on the direct side
              const nonTopIdx = longEps.findIndex(p => !p.layers.includes(0))
              if (nonTopIdx >= 0) {
                altOrders.push([longEps[nonTopIdx], ...longEps.slice(0, nonTopIdx), ...longEps.slice(nonTopIdx + 1)])
              }
              altOrders.push([...longEps].reverse())
              for (const altEps of altOrders) {
                tracks.splice(0, tracks.length, ...bestSnapTracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) })))
                vias.splice(0, vias.length, ...bestSnapVias.map(v => ({ ...v })))
                for (let i = tracks.length - 1; i >= 0; i--) {
                  if (tracks[i].net === longNet && !tracks[i].id.startsWith('local-escape-') && !tracks[i].id.startsWith('local-usb-tie-') && !tracks[i].id.startsWith('local-usb-link-')) {
                    tracks.splice(i, 1)
                  }
                }
                for (let i = vias.length - 1; i >= 0; i--) {
                  if (vias[i].net === longNet) vias.splice(i, 1)
                }
                const bIdx = tracks.length
                routeNet(longNet, altEps, false, true, true, 2)
                const nIdxs: number[] = []
                for (let i = bIdx; i < tracks.length; i++) nIdxs.push(i)
                runCleanDfmOnIndices(nIdxs)
                const cConn = gaps()
                const cVias = vias.filter(v => v.net === longNet).length
                const cSkew = Math.abs(netLen(netP) - netLen(netN))
                if (cConn.openConnections === 0 && cVias <= Math.max(2, curLongVias) && cSkew < bestSkew - 0.5) {
                  bestSkew = cSkew
                  bestSnapTracks = tracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) }))
                  bestSnapVias = vias.map(v => ({ ...v }))
                  bestConnectivity = cConn
                }
              }
              // If single-net reroute stayed blocked by shortNet cutting across longNet's direct via corridor,
              // run a bounded 2-net mini-PathFinder on [longNet, shortNet] with hardViaCap=2 while penalizing
              // longNet's detoured vias so both diff legs negotiate parallel direct corridors!
              if (bestSkew > 3.0) {
                const shortNet0 = longNet === netP ? netN : netP
                const shortEps = entries.find(([n]) => n === shortNet0)?.[1]
                if (shortEps && shortEps.length >= 2) {
                  const mpHistT = activeLayers.map(() => new Float32Array(cells))
                  const mpHistV = new Float32Array(cells)
                  const mpPresT = activeLayers.map(() => new Float32Array(cells))
                  const mpPresV = new Float32Array(cells)
                  const otherTracks = bestSnapTracks.filter(
                    t => (t.net !== longNet && t.net !== shortNet0) || t.id.startsWith('local-escape-') || t.id.startsWith('local-usb-tie-') || t.id.startsWith('local-usb-link-')
                  )
                  const otherVias = bestSnapVias.filter(v => v.net !== longNet && v.net !== shortNet0)
                  const pairList: Array<[string, Pad[]]> = [[longNet, longEps], [shortNet0, shortEps]]
                  const mpTracksByNet = new Map<string, PcbTrack[]>([[longNet, []], [shortNet0, []]])
                  const mpViasByNet = new Map<string, PcbVia[]>([[longNet, []], [shortNet0, []]])
                  const mpStart = performance.now()
                  const stampMateSoft = (pn: string, pTC: number, pVC: number) => {
                    for (let li = 0; li < numLayers; li++) mpPresT[li].fill(0)
                    mpPresV.fill(0)
                    const mate = pn === longNet ? shortNet0 : longNet
                    const myM = widthFor(pn) / 2 + spacing
                    const vM = viaDiameter / 2 + spacing
                    for (const tr of mpTracksByNet.get(mate) ?? []) {
                      const li = layerIndex.get(tr.layer)
                      if (li === undefined) continue
                      const g = myM + tr.widthMm / 2 + 0.01
                      const vg = vM + tr.widthMm / 2 + 0.01
                      for (let s = 1; s < tr.points.length; s++) {
                        fillSegment(tr.points[s - 1], tr.points[s], Math.max(g, vg), (cid, cp) => {
                          const d = distToSegment(cp, tr.points[s - 1], tr.points[s])
                          if (d < g) mpPresT[li][cid] += pTC
                          if (d < vg) mpPresV[cid] += pVC
                        })
                      }
                    }
                    for (const mv of mpViasByNet.get(mate) ?? []) {
                      const g = myM + mv.outerMm / 2 + 0.01
                      const vg = vM + mv.outerMm / 2 + 0.01
                      const rm = Math.max(g, vg)
                      fill(mv.x, mv.y, rm, rm, (cid, cp) => {
                        const d = Math.hypot(cp.x - mv.x, cp.y - mv.y)
                        if (d < g) for (let li = 0; li < numLayers; li++) mpPresT[li][cid] += pTC * 3.0
                        if (d < vg) mpPresV[cid] += pVC * 2.5
                      })
                    }
                  }
                  for (let mpIter = 0; mpIter < 4 && bestSkew > 1.2 && performance.now() - mpStart < 3200; mpIter++) {
                    const pTC = 4.0 * Math.pow(1.6, mpIter)
                    const pVC = 8.0 * Math.pow(1.6, mpIter)
                    const iterOrder = mpIter % 2 === 0 ? pairList : [...pairList].reverse()
                    for (const [pn, peps] of iterOrder) {
                      stampMateSoft(pn, pTC, pVC)
                      tracks.splice(0, tracks.length, ...otherTracks)
                      vias.splice(0, vias.length, ...otherVias)
                      routeNet(pn, peps, false, true, true, 2, {
                        presentTrack: mpPresT,
                        presentVia: mpPresV,
                        historyTrack: mpHistT,
                        historyVia: mpHistV,
                        ignoreSiblingTracks: true,
                      })
                      mpTracksByNet.set(pn, tracks.filter(t => t.net === pn && !t.id.startsWith('local-escape-') && !t.id.startsWith('local-usb-tie-') && !t.id.startsWith('local-usb-link-')))
                      mpViasByNet.set(pn, vias.filter(v => v.net === pn))
                    }
                    // Stamp conflicts between longNet and shortNet into mpHistT/mpHistV
                    const tA = mpTracksByNet.get(longNet) ?? []
                    const tB = mpTracksByNet.get(shortNet0) ?? []
                    const vA = mpViasByNet.get(longNet) ?? []
                    const vB = mpViasByNet.get(shortNet0) ?? []
                    for (const a of tA) {
                      const li = layerIndex.get(a.layer)
                      if (li === undefined) continue
                      for (const b of tB) {
                        if (b.layer !== a.layer) continue
                        const req = (a.widthMm + b.widthMm) / 2 + spacing
                        for (let sa = 1; sa < a.points.length; sa++) {
                          for (let sb = 1; sb < b.points.length; sb++) {
                            if (segmentDistance(a.points[sa - 1], a.points[sa], b.points[sb - 1], b.points[sb]) < req) {
                              fillSegment(a.points[sa - 1], a.points[sa], req + step, (cid, cp) => {
                                if (distToSegment(cp, b.points[sb - 1], b.points[sb]) <= req + step) {
                                  mpHistT[li][cid] = Math.min(180, mpHistT[li][cid] + 18)
                                }
                              })
                            }
                          }
                        }
                      }
                    }
                    for (const va of vA) for (const vb of vB) {
                      const req = (va.outerMm + vb.outerMm) / 2 + spacing
                      if (Math.hypot(va.x - vb.x, va.y - vb.y) < req) {
                        const mx = (va.x + vb.x) / 2, my = (va.y + vb.y) / 2
                        fill(mx, my, req * 0.6, req * 0.6, (cid) => { mpHistV[cid] = Math.min(180, mpHistV[cid] + 24) })
                      }
                    }
                    // Via-vs-track conflicts: bias tracks to detour cleanly around mate's via!
                    for (const [vList, tList] of [[vA, tB], [vB, tA]] as Array<[PcbVia[], PcbTrack[]]>) {
                      for (const v of vList) {
                        for (const tr of tList) {
                          const li = layerIndex.get(tr.layer)
                          if (li === undefined) continue
                          const req = (v.outerMm + tr.widthMm) / 2 + spacing
                          for (let s = 1; s < tr.points.length; s++) {
                            if (distToSegment(v, tr.points[s - 1], tr.points[s]) < req) {
                              const sr = req + step
                              fill(v.x, v.y, sr, sr, (cid, cp) => {
                                if (Math.hypot(cp.x - v.x, cp.y - v.y) <= sr) {
                                  mpHistT[li][cid] = Math.min(180, mpHistT[li][cid] + 35)
                                }
                              })
                            }
                          }
                        }
                      }
                    }
                    // Try strict hard-blocked legalization in both orders: keep soft mate-footprint repulsion
                    // ONLY for the first net so it leaves room for the mate's ideal vias/corridor, then clear
                    // mpPresT/mpPresV before routing the second net hard-blocked!
                    for (const legOrd of [[pairList[1], pairList[0]], pairList]) {
                      tracks.splice(0, tracks.length, ...otherTracks)
                      vias.splice(0, vias.length, ...otherVias)
                      const bIdx = tracks.length
                      for (let oi = 0; oi < legOrd.length; oi++) {
                        const [pn, peps] = legOrd[oi]
                        if (oi === 0) {
                          stampMateSoft(pn, 14, 28)
                        } else {
                          for (let li = 0; li < numLayers; li++) mpPresT[li].fill(0)
                          mpPresV.fill(0)
                        }
                        routeNet(pn, peps, false, true, true, 2, {
                          presentTrack: mpPresT,
                          presentVia: mpPresV,
                          historyTrack: mpHistT,
                          historyVia: mpHistV,
                          ignoreSiblingTracks: false,
                        })
                      }
                      const nIdxs: number[] = []
                      for (let i = bIdx; i < tracks.length; i++) nIdxs.push(i)
                      runCleanDfmOnIndices(nIdxs)
                      const cConn = gaps()
                      const v1 = vias.filter(v => v.net === longNet).length
                      const v2 = vias.filter(v => v.net === shortNet0).length
                      const cSkew = Math.abs(netLen(netP) - netLen(netN))
                      if (cConn.openConnections === 0 && v1 <= 2 && v2 <= 2 && cSkew < bestSkew - 0.5) {
                        bestSkew = cSkew
                        bestSnapTracks = tracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) }))
                        bestSnapVias = vias.map(v => ({ ...v }))
                        bestConnectivity = cConn
                        if (bestSkew <= 1.2) break
                      }
                    }
                  }
                  // Virtual Guide-Rail Paired-Corridor Reservation: if mini-PathFinder still left severe skew (> 3.0mm),
                  // route longNet solo to discover the direct corridor, then strongly reserve one lateral half (+0.32 / -0.32 / 0)
                  // of that corridor as a high-cost soft guide-rail while routing shortNet0 first (hardViaCap=2),
                  // followed by clean hard-blocked longNet second — lets both diff legs share a 2-lane channel cleanly!
                  if (bestSkew > 3.0) {
                    for (let li = 0; li < numLayers; li++) { mpHistT[li].fill(0); mpPresT[li].fill(0) }
                    mpHistV.fill(0); mpPresV.fill(0)
                    tracks.splice(0, tracks.length, ...otherTracks)
                    vias.splice(0, vias.length, ...otherVias)
                    routeNet(longNet, longEps, false, true, true, 2, {
                      presentTrack: mpPresT,
                      presentVia: mpPresV,
                      historyTrack: mpHistT,
                      historyVia: mpHistV,
                      ignoreSiblingTracks: true,
                    })
                    const soloLongT = tracks.filter(t => t.net === longNet && !t.id.startsWith('local-escape-') && !t.id.startsWith('local-usb-tie-') && !t.id.startsWith('local-usb-link-'))
                    const soloLongV = vias.filter(v => v.net === longNet)
                    if (soloLongT.length > 0) {
                      const shortOrigVias = bestSnapVias.filter(v => v.net === shortNet0)
                      const soloFilteredVias = soloLongV.filter(mv =>
                        shortEps.every(sp => Math.hypot(mv.x - sp.x, mv.y - sp.y) > 0.90) &&
                        shortOrigVias.every(sv => Math.hypot(mv.x - sv.x, mv.y - sv.y) > 0.68)
                      )
                      const longViasForRail = [
                        ...soloFilteredVias,
                        ...bestSnapVias.filter(mv =>
                          mv.net === longNet &&
                          shortEps.every(sp => Math.hypot(mv.x - sp.x, mv.y - sp.y) > 0.72) &&
                          shortOrigVias.every(sv => Math.hypot(mv.x - sv.x, mv.y - sv.y) > 0.68) &&
                          soloFilteredVias.every(sv => Math.hypot(mv.x - sv.x, mv.y - sv.y) > 1.2)
                        ),
                      ]
                      const trunkTracks = soloLongT.filter(tr =>
                        tr.points.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - tr.points[i].x, p.y - tr.points[i].y), 0) >= 4.0
                      )
                      const cleanPfCtx: PfContext = {
                        presentTrack: mpPresT,
                        presentVia: mpPresV,
                        historyTrack: mpHistT,
                        historyVia: mpHistV,
                        ignoreSiblingTracks: false,
                      }
                      for (let li = 0; li < numLayers; li++) { mpHistT[li].fill(0); mpPresT[li].fill(0) }
                      mpHistV.fill(0); mpPresV.fill(0)
                      for (const latOff of [-0.44, 0.44, -0.52, 0.52]) {
                        if (bestSkew <= 1.2) break
                        tracks.splice(0, tracks.length, ...otherTracks)
                        vias.splice(0, vias.length, ...otherVias)
                        for (const tr of trunkTracks) {
                          const trLi = layerIndex.get(tr.layer) ?? 0
                          const layerObs = obsSegsByLayer.get(tr.layer) ?? []
                          for (let s = 1; s < tr.points.length; s++) {
                            const p1 = tr.points[s - 1], p2 = tr.points[s]
                            const ddx = p2.x - p1.x, ddy = p2.y - p1.y
                            const sl = Math.hypot(ddx, ddy)
                            if (sl < 0.25) continue
                            const ux = -ddy / sl, uy = ddx / sl
                            const segHitsFixed = (a1: Point, a2: Point, extraClr = 0) =>
                              layerObs.some(os =>
                                os.net !== longNet && os.net !== shortNet0 &&
                                segmentDistance(a1, a2, os.c, os.d) < os.halfW + tr.widthMm / 2 + spacing + extraClr
                              ) ||
                              roiObstacleVias.some(ov =>
                                ov.net !== longNet && ov.net !== shortNet0 &&
                                distToSegment(ov, a1, a2) < ov.outerMm / 2 + tr.widthMm / 2 + spacing + extraClr
                              )
                            let q1: Point | null = null, q2: Point | null = null
                            for (const frac of [1.0, 0.82]) {
                              const off = latOff * frac
                              const c1 = { x: round(p1.x + ux * off), y: round(p1.y + uy * off) }
                              const c2 = { x: round(p2.x + ux * off), y: round(p2.y + uy * off) }
                              if (!segHitsFixed(c1, c2)) { q1 = c1; q2 = c2; break }
                            }
                            if (!q1 || !q2) {
                              // Only reserve the wall-hugging original segment if the opposite side has >= 1 full mate-lane width!
                              const oppOff = -Math.sign(latOff) * (tr.widthMm + spacing + 0.06)
                              const opp1 = { x: round(p1.x + ux * oppOff), y: round(p1.y + uy * oppOff) }
                              const opp2 = { x: round(p2.x + ux * oppOff), y: round(p2.y + uy * oppOff) }
                              if (!segHitsFixed(opp1, opp2, 0.01)) { q1 = p1; q2 = p2 }
                            }
                            if (!q1 || !q2) continue
                            if (shortEps.some(sp => sp.layers.includes(trLi) && distToSegment(sp, q1, q2) < 0.85)) continue
                            if (shortOrigVias.some(sv => distToSegment(sv, q1, q2) < 0.38)) continue
                            tracks.push({ id: 'local-rail-trk', net: '__rail_reserve__', layer: tr.layer, widthMm: Math.min(0.08, tr.widthMm), points: [q1, q2] })
                          }
                        }
                        for (const mv of longViasForRail) {
                          // Reserve extra 1-lane escape collar (+0.24mm) around mate's non-overlapping via so mate's trace can exit straight
                          vias.push({ id: 'local-rail-via', net: '__rail_reserve__', x: mv.x, y: mv.y, drillMm: mv.drillMm, outerMm: mv.outerMm + 0.24 })
                        }
                        const bIdx = tracks.length
                        routeNet(shortNet0, shortEps, false, false, true, 2, cleanPfCtx)
                        for (let ti = tracks.length - 1; ti >= 0; ti--) {
                          if (tracks[ti].net === '__rail_reserve__') tracks.splice(ti, 1)
                        }
                        for (let vi = vias.length - 1; vi >= 0; vi--) {
                          if (vias[vi].net === '__rail_reserve__') vias.splice(vi, 1)
                        }
                        routeNet(longNet, longEps, false, false, true, 2, cleanPfCtx)
                        const nIdxs: number[] = []
                        for (let i = Math.min(bIdx, tracks.length); i < tracks.length; i++) {
                          if (tracks[i].net === shortNet0 || tracks[i].net === longNet) nIdxs.push(i)
                        }
                        // Also include newly routed shortNet0 tracks shifted down after splice
                        for (let i = otherTracks.length; i < tracks.length; i++) {
                          if (!nIdxs.includes(i)) nIdxs.push(i)
                        }
                        runCleanDfmOnIndices(nIdxs)
                        const cConn = gaps()
                        const v1 = vias.filter(v => v.net === longNet).length
                        const v2 = vias.filter(v => v.net === shortNet0).length
                        const cSkew = Math.abs(netLen(netP) - netLen(netN))
                        if (cConn.openConnections === 0 && v1 <= 2 && v2 <= 2 && cSkew < bestSkew - 0.5) {
                          bestSkew = cSkew
                          bestSnapTracks = tracks.map(t => ({ ...t, points: t.points.map(p => ({ ...p })) }))
                          bestSnapVias = vias.map(v => ({ ...v }))
                          bestConnectivity = cConn
                        }
                      }
                    }
                  }
                }
              }
              tracks.splice(0, tracks.length, ...bestSnapTracks)
              vias.splice(0, vias.length, ...bestSnapVias)
            }
          }
        }
        for (let roundIdx = 0; roundIdx < 4; roundIdx++) {
          const lenP = netLen(netP), lenN = netLen(netN)
          if (lenP <= 0 || lenN <= 0) break
          const skew = Math.abs(lenP - lenN)
          if (skew <= 0.42) break
          const shortNet = lenP < lenN ? netP : netN
          const need = skew - 0.12
          let applied = false

          // Try inserting a clean 45°-chamfered expanding-trapezoid arch, U-bump, or trapezoid bump on any H/V straight segment of shortNet
          for (let ti = 0; ti < tracks.length && !applied; ti++) {
            const trk = tracks[ti]
            if (trk.net !== shortNet || trk.points.length < 2) continue
            for (let k = 0; k < trk.points.length - 1 && !applied; k++) {
              const a = trk.points[k], b = trk.points[k + 1]
              const dx = b.x - a.x, dy = b.y - a.y
              const segLen = Math.hypot(dx, dy)
              const isH = Math.abs(dy) < 0.01 && Math.abs(dx) >= 0.55
              const isV = Math.abs(dx) < 0.01 && Math.abs(dy) >= 0.55
              if (!isH && !isV) continue
              const ux = dx / segLen, uy = dy / segLen
              // Normal vector perpendicular to segment
              const nx0 = -uy, ny0 = ux
              const leadA = isLeadPoint(trk.net, a)
              const leadB = isLeadPoint(trk.net, b)

              // Strategy A0: Flat-top symmetric/shifted 3-segment trapezoid arch between lead points `a` and `b`!
              // Dodges adjacent 2-pin passives next to `a` or `b` (e.g. C170/C100) while keeping all interior segments
              // >= 0.52mm and all interior angles > 101° (zero DFM-STUB/RIGHT/ACUTE/DIAG/CROSS).
              if (leadA && leadB && segLen >= 0.75) {
                const wTop = 0.53
                const configs: Array<[number, number, number, number]> = []
                for (const h of [1.18, 1.02, 0.90, 0.78, 0.64]) {
                  const midA1 = (segLen - wTop) / 2
                  for (const a1 of [midA1, midA1 + 0.06, midA1 - 0.06, midA1 + 0.12, midA1 - 0.12]) {
                    const a2 = a1 + wTop
                    if (a1 >= 0.16 && a2 <= segLen - 0.16) {
                      configs.push([a1, h, a2, h])
                    }
                  }
                }
                for (const [a1, h1, a2, h2] of configs) {
                  if (applied) break
                  for (const side of [1, -1]) {
                    const pt = (along: number, perp: number): Point => ({
                      x: round(a.x + ux * along + nx0 * side * perp),
                      y: round(a.y + uy * along + ny0 * side * perp),
                    })
                    const p1 = pt(a1, h1)
                    const p2 = pt(a2, h2)
                    const chain = [a, p1, p2, b]
                    if (!isMeanderChainSafe(chain, trk, ti, k)) continue
                    const saved = trk.points.map(p => ({ ...p }))
                    trk.points = dedupCollinear([...trk.points.slice(0, k + 1), p1, p2, ...trk.points.slice(k + 1)])
                    const afterConn = gaps()
                    if (afterConn.openConnections > bestConnectivity.openConnections) {
                      trk.points = saved
                    } else {
                      bestConnectivity = afterConn
                      applied = true
                      break
                    }
                  }
                }
                if (applied) break
              }
              // Strategy A: Zero-Splay 4-segment Gable Arch directly between lead points `a` and `b`!
              // Zero lateral overhang (stays strictly inside [0, segLen]!), low height (0.76..0.95mm), all segments >=0.52mm,
              // all interior angles 112°-135° (zero DFM-STUB/RIGHT/ACUTE/DIAG). Matches tight pad-to-pad diff segments (e.g. D3->R72 = 1.02mm)!
              if (leadA && leadB && segLen >= 0.85) {
                const halfL = segLen / 2
                for (const [vLeg, roofH] of [[0.62, 0.26], [0.56, 0.26], [0.54, 0.22], [0.76, 0.28], [0.92, 0.30]]) {
                  if (applied) break
                  if (Math.hypot(halfL, roofH) < 0.515) continue
                  for (const side of [1, -1]) {
                    const pt = (along: number, perp: number): Point => ({
                      x: round(a.x + ux * along + nx0 * side * perp),
                      y: round(a.y + uy * along + ny0 * side * perp),
                    })
                    const p1 = pt(0, vLeg)
                    const p2 = pt(halfL, vLeg + roofH)
                    const p3 = pt(segLen, vLeg)
                    const chain = [a, p1, p2, p3, b]
                    if (!isMeanderChainSafe(chain, trk, ti, k)) continue
                    const saved = trk.points.map(p => ({ ...p }))
                    trk.points = dedupCollinear([...trk.points.slice(0, k + 1), p1, p2, p3, ...trk.points.slice(k + 1)])
                    const afterConn = gaps()
                    if (afterConn.openConnections > bestConnectivity.openConnections) {
                      trk.points = saved
                    } else {
                      bestConnectivity = afterConn
                      applied = true
                      break
                    }
                  }
                }
                if (applied) break
              }
              // Strategy A2: Compact 5-segment 135°-chamfered dome-arch when wider height/splay is available
              if (leadA && leadB && segLen >= 0.55) {
                const r = 0.40
                const wTopMin = 0.54
                const splay = Math.max(0, (2 * r + wTopMin - segLen) / 2)
                const wTop = segLen + 2 * splay - 2 * r
                const idealV = Math.max(0.54, Math.min(1.6, (need - 2 * r * Math.SQRT2 - 2 * splay + 2 * r) / 2))
                for (const vLeg of [idealV, Math.min(idealV, 0.95), Math.min(idealV, 0.68), 0.54]) {
                  if (applied) break
                  if (vLeg < 0.52) continue
                  for (const side of [1, -1]) {
                    const pt = (along: number, perp: number): Point => ({
                      x: round(a.x + ux * along + nx0 * side * perp),
                      y: round(a.y + uy * along + ny0 * side * perp),
                    })
                    const p1 = pt(-splay, vLeg)
                    const p2 = pt(-splay + r, vLeg + r)
                    const p3 = pt(-splay + r + wTop, vLeg + r)
                    const p4 = pt(segLen + splay, vLeg)
                    const chain = [a, p1, p2, p3, p4, b]
                    if (!isMeanderChainSafe(chain, trk, ti, k)) continue
                    const saved = trk.points.map(p => ({ ...p }))
                    trk.points = dedupCollinear([...trk.points.slice(0, k + 1), p1, p2, p3, p4, ...trk.points.slice(k + 1)])
                    const afterConn = gaps()
                    if (afterConn.openConnections > bestConnectivity.openConnections) {
                      trk.points = saved
                    } else {
                      bestConnectivity = afterConn
                      applied = true
                      break
                    }
                  }
                }
                if (applied) break
              }

              // Strategy B: Interior 45°-chamfered U-bump or trapezoid bump on longer straight trunks (>= 1.5mm)
              const leadAMm = leadA ? 0.25 : 0.54
              const leadBMm = leadB ? 0.25 : 0.54
              const avail = segLen - leadAMm - leadBMm
              if (avail < 1.35) continue

              const ramp = 0.42 // 0.42*sqrt(2) = 0.594mm >= 0.51mm
              const wTop = 0.56
              const uBase = 4 * ramp + wTop // 2.24mm
              const candidateGeoms: Array<{ base: number; makeMids: (startD: number, side: number) => Point[] }> = []

              if (avail >= uBase && need >= 1.3) {
                const idealV = Math.max(0.54, Math.min(2.4, (need - 4 * ramp * (Math.SQRT2 - 1)) / 2))
                for (const vLen of [idealV, Math.min(idealV, 1.4), Math.min(idealV, 0.9), 0.56]) {
                  if (vLen < 0.53) continue
                  candidateGeoms.push({
                    base: uBase,
                    makeMids: (startD, side) => {
                      const pt = (along: number, perp: number): Point => ({
                        x: round(a.x + ux * along + nx0 * side * perp),
                        y: round(a.y + uy * along + ny0 * side * perp),
                      })
                      const h = ramp + vLen + ramp
                      return [
                        pt(startD, 0),
                        pt(startD + ramp, ramp),
                        pt(startD + ramp, ramp + vLen),
                        pt(startD + 2 * ramp, h),
                        pt(startD + 2 * ramp + wTop, h),
                        pt(startD + 3 * ramp + wTop, ramp + vLen),
                        pt(startD + 3 * ramp + wTop, ramp),
                        pt(startD + uBase, 0),
                      ]
                    },
                  })
                }
              }
              const idealH = Math.max(0.42, Math.min(1.9, need / (2 * (Math.SQRT2 - 1))))
              for (const h of [idealH, Math.min(idealH, 1.2), Math.min(idealH, 0.75), 0.46]) {
                const tBase = 2 * h + wTop
                if (h < 0.40 || tBase > avail) continue
                candidateGeoms.push({
                  base: tBase,
                  makeMids: (startD, side) => {
                    const pt = (along: number, perp: number): Point => ({
                      x: round(a.x + ux * along + nx0 * side * perp),
                      y: round(a.y + uy * along + ny0 * side * perp),
                    })
                    return [
                      pt(startD, 0),
                      pt(startD + h, h),
                      pt(startD + h + wTop, h),
                      pt(startD + tBase, 0),
                    ]
                  },
                })
              }
              // Shallow-height trapezoid bumps for tight parallel corridors (0.20..0.36mm lateral clearance,
              // using 0.52mm axial ramp so diagonal leg >= 0.55mm and all corner angles >= 145° — zero stubs/angles!)
              for (const sh of [0.34, 0.28, 0.22]) {
                const sRamp = 0.52
                const sBase = 2 * sRamp + wTop
                if (sBase > avail) continue
                candidateGeoms.push({
                  base: sBase,
                  makeMids: (startD, side) => {
                    const pt = (along: number, perp: number): Point => ({
                      x: round(a.x + ux * along + nx0 * side * perp),
                      y: round(a.y + uy * along + ny0 * side * perp),
                    })
                    return [
                      pt(startD, 0),
                      pt(startD + sRamp, sh),
                      pt(startD + sRamp + wTop, sh),
                      pt(startD + sBase, 0),
                    ]
                  },
                })
              }

              for (const cg of candidateGeoms) {
                if (applied) break
                const slack = avail - cg.base
                const startOffsets = slack > 0.4
                  ? [leadAMm + slack * 0.5, leadAMm + 0.05, leadAMm + slack - 0.05]
                  : [leadAMm + slack * 0.5]
                for (const startD of startOffsets) {
                  if (applied) break
                  for (const side of [1, -1]) {
                    const mids = cg.makeMids(startD, side)
                    const chain = [a, ...mids, b]
                    if (!isMeanderChainSafe(chain, trk, ti, k)) continue
                    const saved = trk.points.map(p => ({ ...p }))
                    trk.points = dedupCollinear([...trk.points.slice(0, k + 1), ...mids, ...trk.points.slice(k + 1)])
                    const afterConn = gaps()
                    if (afterConn.openConnections > bestConnectivity.openConnections) {
                      trk.points = saved
                    } else {
                      bestConnectivity = afterConn
                      applied = true
                      break
                    }
                  }
                }
              }
            }
          }
          // Strategy C: Expand an existing 3- or 4-point lead-to-lead short track into a wider flat-top trapezoid arch
          // when straight-segment bumps had insufficient lateral space (strictly >=0.52mm legs, >102° angles, full DRC check)
          if (!applied) {
            for (let ti = 0; ti < tracks.length && !applied; ti++) {
              const trk = tracks[ti]
              if (trk.net !== shortNet || (trk.points.length !== 3 && trk.points.length !== 4)) continue
              const p0 = trk.points[0], pEnd = trk.points[trk.points.length - 1]
              if (!isLeadPoint(trk.net, p0) || !isLeadPoint(trk.net, pEnd)) continue
              const curTrkLen = trk.points.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - trk.points[i].x, p.y - trk.points[i].y), 0)
              const chordDx = pEnd.x - p0.x, chordDy = pEnd.y - p0.y
              const chordLen = Math.hypot(chordDx, chordDy)
              if (chordLen < 0.75 || chordLen > 3.5) continue
              const ux = chordDx / chordLen, uy = chordDy / chordLen
              const nx0 = -uy, ny0 = ux
              const wTop = 0.52
              const a1 = (chordLen - wTop) / 2
              const a2 = a1 + wTop
              if (a1 < 0.08) continue
              const saved = trk.points.map(p => ({ ...p }))
              const selfGap = trk.widthMm + spacing
              const testAndApplyChain = (chain: Point[]): boolean => {
                let newLen = 0
                for (let m = 0; m < chain.length - 1; m++) newLen += Math.hypot(chain[m + 1].x - chain[m].x, chain[m + 1].y - chain[m].y)
                if (newLen <= curTrkLen + 0.18 || newLen - curTrkLen > need + 0.55) return false
                for (let m = 1; m < chain.length - 1; m++) {
                  if (segAngleDeg(chain[m - 1], chain[m], chain[m + 1]) <= 102) return false
                }
                for (let m = 0; m < chain.length - 1; m++) {
                  const c1 = chain[m], c2 = chain[m + 1]
                  const sl = Math.hypot(c2.x - c1.x, c2.y - c1.y)
                  if (sl < 0.515 && !isLeadPoint(trk.net, c1) && !isLeadPoint(trk.net, c2)) return false
                  if (isLongDiag(c1, c2)) return false
                  if (!isSegmentSafe(c1, c2, trk.layer, trk.net, trk.widthMm, ti)) return false
                  for (let k2 = m + 2; k2 < chain.length - 1; k2++) {
                    if (segmentDistance(c1, c2, chain[k2], chain[k2 + 1]) < selfGap) return false
                  }
                  for (let oi = 0; oi < tracks.length; oi++) {
                    if (oi === ti) continue
                    const ot = tracks[oi]
                    if (ot.net !== trk.net || ot.layer !== trk.layer) continue
                    for (let j = 0; j < ot.points.length - 1; j++) {
                      const op1 = ot.points[j], op2 = ot.points[j + 1]
                      const shareA = m === 0 && (Math.hypot(op1.x - p0.x, op1.y - p0.y) < 0.05 || Math.hypot(op2.x - p0.x, op2.y - p0.y) < 0.05)
                      const shareB = m === chain.length - 2 && (Math.hypot(op1.x - pEnd.x, op1.y - pEnd.y) < 0.05 || Math.hypot(op2.x - pEnd.x, op2.y - pEnd.y) < 0.05)
                      if (shareA || shareB) continue
                      if (segmentDistance(c1, c2, op1, op2) < selfGap) return false
                    }
                  }
                }
                trk.points = dedupCollinear(chain)
                const afterConn = gaps()
                if (afterConn.openConnections > bestConnectivity.openConnections) {
                  trk.points = saved
                  return false
                }
                bestConnectivity = afterConn
                applied = true
                return true
              }
              for (const h of [1.15, 0.95, 0.80, 0.65, 0.52]) {
                if (applied) break
                for (const side of [1, -1]) {
                  const q1: Point = { x: round(p0.x + ux * a1 + nx0 * side * h), y: round(p0.y + uy * a1 + ny0 * side * h) }
                  const q2: Point = { x: round(p0.x + ux * a2 + nx0 * side * h), y: round(p0.y + uy * a2 + ny0 * side * h) }
                  if (testAndApplyChain([p0, q1, q2, pEnd])) break
                }
              }
              // 6-point 135°-chamfered dome-arch expansion (handles tight pad-to-pad U-loops with strictly >102° corners)
              if (!applied) {
                const r = 0.37
                const splay = Math.max(0, (2 * r + wTop - chordLen) / 2)
                for (const vLeg of [0.88, 0.76, 0.64, 0.54]) {
                  if (applied) break
                  for (const shift of [0, -0.14, 0.14]) {
                    if (applied) break
                    for (const side of [1, -1]) {
                      const pt = (along: number, perp: number): Point => ({
                        x: round(p0.x + ux * along + nx0 * side * perp),
                        y: round(p0.y + uy * along + ny0 * side * perp),
                      })
                      const chain = [
                        p0,
                        pt(-splay + shift, vLeg),
                        pt(-splay + shift + r, vLeg + r),
                        pt(-splay + shift + r + wTop, vLeg + r),
                        pt(chordLen + splay + shift, vLeg),
                        pEnd,
                      ]
                      if (testAndApplyChain(chain)) break
                    }
                  }
                }
              }
            }
          }
          if (!applied) break
        }
      }
    }
  }

  const diagnostics: RouteDiagnostics = {
    activeLayers,
    gridStepMm: step,
    gridOriginX,
    gridOriginY,
    gridCols: cols,
    gridRows: rows,
    traceSpacingMm: spacing,
    viaDrillMm: drill,
    viaOuterMm: viaDiameter,
    totalExpandedNodes,
    routeTimeMs: round(performance.now() - tRouteStart),
    exitReasonCounts,
  }
  return { tracks, vias, failures, connectivity: bestConnectivity, diagnostics }
}

const directions = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]]

import { isPointInPolygon, distToSegment } from './autoLayoutEngine'
import { checkPcbConnectivity } from './pcbConnectivity'
import { isPowerRailNet } from './topologyAnalyzer'
import type { EdaProject, PcbTrack, PcbVia } from '../types/eda'

type Point = PcbTrack['points'][number]
type Layer = 0 | 1
interface Pad extends Point {
  net: string
  w: number
  h: number
  layers: Layer[]
  ref: string
  pin?: string
  access?: Point
}
interface RoutingInput {
  board: EdaProject['board']
  footprints: EdaProject['pcb']['footprints']
  customPads?: EdaProject['pcb']['customPads']
  obstacles?: { tracks: PcbTrack[]; vias: PcbVia[] }
}
const layerName = ['TOP', 'BOTTOM'] as const
const power = (net: string) => /^(VBUS|3V3|USB_5V|5V)(_|$)/i.test(net) || isPowerRailNet(net)
const usb = (net: string) => /^USB_(DP|DM|DN|D[+-])$/i.test(net)
const crystal = (net: string) => /^(?:OSC_?(?:IN|OUT)|XTAL_(?:IN|OUT))$/i.test(net)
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

/** Route on absolute pad geometry, including any holes and pad rotations supplied by the editor. */
export function routePcb(input: RoutingInput) {
  const { board, footprints, customPads = [], obstacles } = input
  const pads: Pad[] = footprints.flatMap(fp => fp.pads.map(p => ({
    x: round(fp.x + p.x), y: round(fp.y + p.y), net: p.net ?? '', w: p.width, h: p.height,
    layers: p.throughHole ? [0, 1] : [(p.layer ?? fp.layer) === 'TOP' ? 0 : 1], ref: fp.designator, pin: p.number,
  })))
  for (const p of customPads) {
    pads.push({ x: round(p.x), y: round(p.y), net: p.net, w: p.widthMm, h: p.heightMm, layers: [p.layer === 'BOTTOM' ? 1 : 0], ref: p.id, pin: p.id })
  }
  const nets = new Map<string, Pad[]>()
  for (const p of pads) {
    if (![p.x, p.y, p.w, p.h].every(Number.isFinite) || p.w <= 0 || p.h <= 0) {
      throw new Error('PCB 路由需要有效的焊盘位置和尺寸')
    }
    if (!p.net || /^NC(?:_|$)/i.test(p.net)) continue
    const existing = nets.get(p.net) ?? []
    existing.push(p)
    nets.set(p.net, existing)
  }
  const spacing = Math.max(board.minSpaceMm, 0.16)
  const widthFor = (net: string) => Math.max(board.minTraceMm, ground(net) ? 0.26 : /^(VBUS|USB_5V|5V)(_|$)/i.test(net) ? 0.5 : power(net) ? 0.3 : usb(net) ? 0.25 : 0.15)
  const drill = Math.max(board.minDrillMm, 0.3)
  const viaDiameter = drill + 0.2
  const step = 0.1
  const cols = Math.ceil(board.widthMm / step) + 1
  const rows = Math.ceil(board.heightMm / step) + 1
  const cells = cols * rows
  if (!Number.isSafeInteger(cells) || cells <= 0 || cells > 500_000) throw new Error('PCB 路由尺寸超出本地计算范围')
  const outline = board.outline && board.outline.length >= 3 ? board.outline : [
    { x: 0, y: 0 }, { x: board.widthMm, y: 0 }, { x: board.widthMm, y: board.heightMm }, { x: 0, y: board.heightMm },
  ]
  const base = new Uint8Array(cells)
  const point = (i: number): Point => ({ x: round((i % cols) * step), y: round(Math.floor(i / cols) * step) })
  for (let i = 0; i < cells; i++) {
    const p = point(i)
    base[i] = Number(!isPointInPolygon(p, outline) ||
      outline.some((a, k) => distToSegment(p, a, outline[(k + 1) % outline.length]) < 0.5))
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
  const failures: Array<{ net: string; from: string; to: string; sourceAnchors: number; goalAnchors: number; source: Point; target: Point }> = []
  const preconnectedPads = new Set<Pad>()
  const preconnectedSources = new Map<string, Pad[]>()
  const usbLinks = new Map<string, { top: Pad; bottom: Pad; points: Point[] }>()
  const gaps = () => checkPcbConnectivity({ footprints, customPads, tracks, vias, zones: [] })
  const fill = (x: number, y: number, rx: number, ry: number, mark: (i: number, p: Point) => void) => {
    const left = Math.max(0, Math.floor((x - rx) / step)), right = Math.min(cols - 1, Math.ceil((x + rx) / step))
    const bottom = Math.max(0, Math.floor((y - ry) / step)), top = Math.min(rows - 1, Math.ceil((y + ry) / step))
    for (let iy = bottom; iy <= top; iy++) for (let ix = left; ix <= right; ix++) {
      mark(iy * cols + ix, { x: ix * step, y: iy * step })
    }
  }
  const fillSegment = (a: Point, b: Point, extra: number, mark: (i: number, p: Point) => void) => {
    const dx = b.x - a.x, dy = b.y - a.y
    if (Math.abs(dx) >= Math.abs(dy)) {
      const left = Math.max(0, Math.floor((Math.min(a.x, b.x) - extra) / step))
      const right = Math.min(cols - 1, Math.ceil((Math.max(a.x, b.x) + extra) / step))
      const slope = dx ? dy / dx : 0
      const radius = extra * Math.hypot(1, slope) + step
      for (let ix = left; ix <= right; ix++) {
        const x = ix * step, t = dx ? Math.max(0, Math.min(1, (x - a.x) / dx)) : 0
        const y = a.y + t * dy
        const bottom = Math.max(0, Math.floor((y - radius) / step)), top = Math.min(rows - 1, Math.ceil((y + radius) / step))
        for (let iy = bottom; iy <= top; iy++) mark(iy * cols + ix, { x, y: iy * step })
      }
    } else {
      const bottom = Math.max(0, Math.floor((Math.min(a.y, b.y) - extra) / step))
      const top = Math.min(rows - 1, Math.ceil((Math.max(a.y, b.y) + extra) / step))
      const slope = dx / dy
      const radius = extra * Math.hypot(1, slope) + step
      for (let iy = bottom; iy <= top; iy++) {
        const y = iy * step, t = Math.max(0, Math.min(1, (y - a.y) / dy))
        const x = a.x + t * dx
        const left = Math.max(0, Math.floor((x - radius) / step)), right = Math.min(cols - 1, Math.ceil((x + radius) / step))
        for (let ix = left; ix <= right; ix++) mark(iy * cols + ix, { x: ix * step, y })
      }
    }
  }
  const byRef = new Map<string, Pad[]>()
  for (const pad of pads) {
    const group = byRef.get(pad.ref) ?? []
    group.push(pad)
    byRef.set(pad.ref, group)
  }
  for (const group of byRef.values()) {
    const smd = group.filter(pad => pad.layers.length === 1)
    if (smd.length < 12) continue
    const xs = smd.map(pad => pad.x)
    if (Math.max(...xs) - Math.min(...xs) > 1) continue
    const ys = smd.map(pad => pad.y)
    const minX = Math.min(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
    const outward = minX < board.widthMm / 2 ? -1 : 1
    const limit = minX + outward * 0.25
    for (let iy = 0; iy < rows; iy++) {
      const y = iy * step
      if (y < minY - 1 || y > maxY + 1) continue
      for (let ix = 0; ix < cols; ix++) {
        const x = ix * step
        if (outward < 0 ? x < limit : x > limit) base[iy * cols + ix] = 1
      }
    }
  }
  for (const group of byRef.values()) {
    if (group.length < 6 || !group.some(pad => group.some(other => other !== pad && Math.hypot(other.x - pad.x, other.y - pad.y) <= 0.65))) continue
    const cx = (Math.min(...group.map(p => p.x)) + Math.max(...group.map(p => p.x))) / 2
    const cy = (Math.min(...group.map(p => p.y)) + Math.max(...group.map(p => p.y))) / 2
    for (const pad of group) {
      if (!pad.net || /^NC(?:_|$)/i.test(pad.net) || (nets.get(pad.net)?.length ?? 0) < 2) continue
      const neck = Math.max(board.minTraceMm, ground(pad.net) ? 0.26 : power(pad.net) ? 0.3 : 0.127)
      const short = Math.min(pad.w, pad.h), long = Math.max(pad.w, pad.h)
      if (long < short * 1.8) continue
      const row = group.filter(p => Math.abs(p.y - pad.y) < 0.05).length
      const col = group.filter(p => Math.abs(p.x - pad.x) < 0.05).length
      let dx = 0, dy = 0
      if (row > col && row >= 2) dy = Math.sign(pad.y - cy)
      else if (col >= 2) dx = Math.sign(pad.x - cx)
      if (!dx && !dy) continue
      const halfLength = (dx ? pad.w : pad.h) / 2
      let escaped = false
      for (let extra = 0.5; extra <= 2.0001 && !escaped; extra = round(extra + step)) {
        const target = { x: pad.x + dx * (halfLength + extra), y: pad.y + dy * (halfLength + extra) }
        const tangent = dx ? target.y : target.x
        const alternatives = [...new Set([
          round(Math.round(tangent / step) * step),
          round(Math.ceil(tangent / step) * step),
          round(Math.floor(tangent / step) * step),
        ])]
        for (const alternative of alternatives) {
          const access = dx
            ? { x: round(Math.round(target.x / step) * step), y: alternative }
            : { x: alternative, y: round(Math.round(target.y / step) * step) }
          const ix = Math.round(access.x / step), iy = Math.round(access.y / step)
          if (ix < 0 || ix >= cols || iy < 0 || iy >= rows || base[iy * cols + ix]) continue
          const accessCollision = pads.some(other => other.access && other.net !== pad.net &&
            Math.hypot(access.x - other.access.x, access.y - other.access.y) <
              widthFor(pad.net) / 2 + widthFor(other.net) / 2 + spacing + step / 2 - 1e-6)
          if (accessCollision) continue
          const clearance = neck / 2 + spacing
          const padCollision = pads.some(other => other !== pad && segmentHitsRect(pad, access,
            other.x - other.w / 2 - clearance, other.x + other.w / 2 + clearance,
            other.y - other.h / 2 - clearance, other.y + other.h / 2 + clearance))
          if (padCollision) continue
          const trackCollision = tracks.some(track => track.points.slice(1).some((b, i) =>
            segmentDistance(pad, access, track.points[i], b) < clearance + track.widthMm / 2 - 1e-6))
          if (trackCollision) continue
          pad.access = access
          tracks.push({ id: 'local-escape-' + tracks.length, net: pad.net, layer: layerName[pad.layers[0]], widthMm: neck, points: [{ x: pad.x, y: pad.y }, access] })
          escaped = true
          break
        }
      }
    }
  }
  for (const pad of pads.filter(p => p.net === 'USB_DP' && p.access)) {
    const siblings = pads.filter(p => p.ref === pad.ref && p.net === pad.net && p.access)
    if (siblings.length !== 2) continue
    const lower = siblings[0].y < siblings[1].y ? siblings[0] : siblings[1]
    const upper = lower === siblings[0] ? siblings[1] : siblings[0]
    if (pad !== upper) continue
    const outward = Math.sign(upper.access!.x - upper.x)
    if (!outward || Math.sign(lower.access!.x - lower.x) !== outward) continue
    const lane = round(upper.x - outward * (Math.max(upper.w, lower.w) / 2 + 0.35))
    const points: Point[] = [{ x: upper.x, y: upper.y }, { x: lane, y: upper.y }, { x: lane, y: lower.y }, { x: lower.x, y: lower.y }]
    const segments = points.slice(1).map((b, i) => ({ a: points[i], b }))
    const width = widthFor(upper.net)
    const padCollision = segments.some(({ a, b }) => pads.some(other => other.net !== upper.net && segmentHitsRect(a, b,
      other.x - other.w / 2 - width / 2 - spacing, other.x + other.w / 2 + width / 2 + spacing,
      other.y - other.h / 2 - width / 2 - spacing, other.y + other.h / 2 + width / 2 + spacing)))
    const trackCollision = segments.some(({ a, b }) => tracks.some(track => track.net !== upper.net && track.points.slice(1).some((end, i) =>
      segmentDistance(a, b, track.points[i], end) < width / 2 + track.widthMm / 2 + spacing - 1e-6)))
    if (padCollision || trackCollision) continue
    tracks.push({ id: 'local-usb-tie-' + tracks.length, net: upper.net, layer: 'TOP', widthMm: width, points })
    preconnectedPads.add(upper)
    preconnectedSources.set(upper.net, points.slice(1, -1).map(p => ({ ...p, net: upper.net, w: 0.1, h: 0.1, layers: [0], ref: upper.ref + '-tie' })))
    break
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
  const critical = (net: string) => crystal(net) || /^(?:USB_(?:CC\d|DP|DM)|NRST|PA12)$/i.test(net)
  const prioritize = (net: string) => critical(net) ? 0 : ground(net) ? 3 : power(net) ? 2 : 1
  const physicalPin = (endpoints: Pad[]) => Math.min(...endpoints.filter(pad => (byRef.get(pad.ref)?.length ?? 0) >= 24 && Number(pad.pin) > 0)
    .map(pad => Number(pad.pin)), Infinity)
  const entries = [...nets].filter(([, ps]) => ps.length > 1)
    .sort(([a, ap], [b, bp]) => prioritize(a) - prioritize(b) ||
      (a === 'USB_DP' && b === 'USB_DM' ? -1 : a === 'USB_DM' && b === 'USB_DP' ? 1 : 0) ||
      physicalPin(ap) - physicalPin(bp) || ap.length - bp.length || a.localeCompare(b))
  function routeNet(net: string, endpoints: Pad[]) {
    const width = widthFor(net)
    const blocked = [base.slice(), base.slice()]
    const viaBlocked = base.slice()
    const noVias = usb(net) || crystal(net)
    const margin = width / 2 + spacing
    const viaMargin = viaDiameter / 2 + spacing
    for (const pad of pads) {
      const m = Math.max(margin, viaMargin)
      fill(pad.x, pad.y, pad.w / 2 + m, pad.h / 2 + m, (id, p) => {
        const dx = Math.max(0, Math.abs(p.x - pad.x) - pad.w / 2)
        const dy = Math.max(0, Math.abs(p.y - pad.y) - pad.h / 2)
        const d = Math.hypot(dx, dy)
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
          blocked[1][id] = 1
          if (!crystal(net) && !ground(net)) blocked[0][id] = 1
        }
      })
    }
    for (const track of [...tracks, ...(obstacles?.tracks ?? [])]) {
      if (track.net === net) continue
      const layer = track.layer === 'BOTTOM' ? 1 : 0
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
    for (const via of [...vias, ...(obstacles?.vias ?? [])]) {
      const sameNet = via.net === net
      const gap = margin + via.outerMm / 2
      const holeGap = viaMargin + via.outerMm / 2
      fill(via.x, via.y, Math.max(gap, holeGap), Math.max(gap, holeGap), (id, p) => {
        const d = Math.hypot(p.x - via.x, p.y - via.y)
        if (!sameNet && d < gap) blocked[0][id] = blocked[1][id] = 1
        // Even same-net vias must keep hole-to-hole spacing; otherwise the
        // editor DRC reports "Other Spacing (Hole)" for overlapping drills.
        if (d < holeGap) viaBlocked[id] = 1
      })
    }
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
    }

    const starts = (pad: Pad) => {
      const anchors: number[] = []
      const origin = pad.access ?? pad
      fill(origin.x, origin.y, pad.access ? 0 : 0.24, pad.access ? 0 : 0.24, (id, p) => {
        if (!pad.access && Math.hypot(p.x - origin.x, p.y - origin.y) > 0.24) return
        if (pad.access && (round(p.x) !== origin.x || round(p.y) !== origin.y)) return
        for (const l of pad.layers) {
          if ((!noVias || l === 0) && !blocked[l][id]) anchors.push(l * cells + id)
        }
      })
      return anchors
    }
    const distances = new Float32Array(cells * 2)
    const parent = new Int32Array(cells * 2)
    const settled = new Uint8Array(cells * 2)
    const routedEndpoints = endpoints.filter(pad => !preconnectedPads.has(pad))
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
      if (usb(net) && protectionRef) {
        let next: Pad | undefined
        let forcedSource: Pad | undefined
        const connectorRemaining = [...remaining].filter(pad => pad.ref === connectorRef)
        const protectionConnected = protectionPads.filter(pad => connected.has(pad))
        const protectionRemaining = protectionPads.filter(pad => remaining.has(pad))
        if (connectorRemaining.length) next = connectorRemaining[0]
        else if (!protectionConnected.length) next = [...protectionPads].sort((p, q) => p.y - q.y)[0]
        else if (protectionRemaining.length) {
          next = protectionRemaining[0]
          forcedSource = protectionConnected[0]
        } else {
          next = [...remaining][0]
          forcedSource = [...protectionConnected].sort((p, q) => q.y - p.y)[0]
        }
        if (next) {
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
      const sourceAnchors = starts(a)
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
      const routeMargin = 8
      const minRouteX = Math.max(0, Math.floor((Math.min(source.x, target.x) - routeMargin) / step))
      const maxRouteX = Math.min(cols - 1, Math.ceil((Math.max(source.x, target.x) + routeMargin) / step))
      const minRouteY = Math.max(0, Math.floor((Math.min(source.y, target.y) - routeMargin) / step))
      const maxRouteY = Math.min(rows - 1, Math.ceil((Math.max(source.y, target.y) + routeMargin) / step))
      const heuristic = (p: Point) => Math.max(Math.abs(p.x - target.x), Math.abs(p.y - target.y)) / step
      distances.fill(Infinity)
      settled.fill(0)
      for (const id of sourceAnchors) {
        distances[id] = 0
        parent[id] = -1
        push([heuristic(point(id % cells)), id])
      }
      let end = -1
      while (heap.length > 0 && goals.size) {
        const id = pop()
        if (settled[id]) continue
        settled[id] = 1
        if (goals.has(id)) { end = id; break }
        const cell = id % cells, l = (id >= cells ? 1 : 0) as Layer
        const x = cell % cols, y = Math.floor(cell / cols)
        const visit = (next: number, layer: Layer, cost: number) => {
          const nx = next % cols, ny = Math.floor(next / cols)
          if (nx < minRouteX || nx > maxRouteX || ny < minRouteY || ny > maxRouteY) return
          const node = layer * cells + next, d = distances[id] + cost
          if (!settled[node] && !blocked[layer][next] && d < distances[node]) {
            distances[node] = d
            parent[node] = id
            push([d + heuristic(point(next)), node])
          }
        }
        for (const [dx, dy] of directions) {
          if (x + dx < 0 || x + dx >= cols || y + dy < 0 || y + dy >= rows) continue
          if (dx && dy && (blocked[l][cell + dx] || blocked[l][cell + dy * cols])) continue
          const prev = parent[id]
          const bend = prev >= 0 && prev % cells !== cell && cell - (prev % cells) !== dx + dy * cols
          visit(cell + dx + dy * cols, l, (dx && dy ? 1.414 : 1) + (bend ? 0.4 : 0) + (l ? 0.15 : 0))
        }
        if (!noVias && !viaBlocked[cell] && !(parent[id] >= 0 && parent[id] % cells === cell)) visit(cell, l ? 0 : 1, 13)
      }
      if (end < 0) {
        failures.push({ net, from: a.ref + '.' + a.net, to: goal.ref + '.' + goal.net, sourceAnchors: sourceAnchors.length, goalAnchors: goalAnchors.length, source, target })
        impossible.add(goal)
        continue
      }
      const trackStart = tracks.length
      const nodes: number[] = []
      for (let cur = end; cur >= 0; cur = parent[cur]) nodes.push(cur)
      nodes.reverse()
      let layer: Layer = nodes[0] >= cells ? 1 : 0
      let points: Point[] = [{ x: source.x, y: source.y }]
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
        if (clean.length > 1) tracks.push({ id: 'local-track-' + tracks.length, net, layer: layerName[layer], widthMm: width, points: clean })
      }
      for (const node of nodes) {
        const p = point(node % cells), nextLayer = node >= cells ? 1 : 0
        if (nextLayer !== layer) {
          flush()
          if (!vias.some(v => v.net === net && v.x === p.x && v.y === p.y)) {
            vias.push({ id: 'local-via-' + vias.length, net, ...p, drillMm: drill, outerMm: viaDiameter })
            // Subsequent segments of the same multi-pin net must not drop
            // another via on top of this one.
            const viaKeepout = viaDiameter + spacing
            fill(p.x, p.y, viaKeepout, viaKeepout, (id, q) => {
              if (Math.hypot(q.x - p.x, q.y - p.y) < viaKeepout) viaBlocked[id] = 1
            })
          }
          points = []
          layer = nextLayer
        }
        points.push(p)
      }
      points.push({ x: target.x, y: target.y })
      flush()
      connected.add(goal)
      for (const track of tracks.slice(trackStart)) for (const p of track.points) {
        connected.add({ ...p, net, w: 0.1, h: 0.1, layers: [track.layer === 'BOTTOM' ? 1 : 0], ref: goal.ref + '-branch' })
      }
      const usbLink = usbLinks.get(net)
      if (usbLink && goal === usbLink.top) {
        connected.add(usbLink.bottom)
        remaining.delete(usbLink.bottom)
        impossible.delete(usbLink.bottom)
        for (const p of usbLink.points) connected.add({ ...p, net, w: 0.1, h: 0.1, layers: [0], ref: goal.ref + '-link' })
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
  for (let pass = 0; pass < 6 && bestConnectivity.openConnections > 0; pass++) {
    tracks.splice(0, tracks.length, ...bestTracks)
    vias.splice(0, vias.length, ...bestVias)
    const failed = new Set(bestConnectivity.gaps.map(g => g.net))
    const fullRetry = pass >= 3
    for (let i = tracks.length - 1; i >= 0; i--) {
      const track = tracks[i]
      const retry = fullRetry ? !usb(track.net) && !crystal(track.net) : failed.has(track.net)
      if (retry && !track.id.startsWith('local-escape-') && !track.id.startsWith('local-usb-tie-') && !track.id.startsWith('local-usb-link-')) tracks.splice(i, 1)
    }
    for (let i = vias.length - 1; i >= 0; i--) {
      const via = vias[i]
      if (fullRetry ? !usb(via.net) && !crystal(via.net) : failed.has(via.net)) vias.splice(i, 1)
    }
    const retry = entries.filter(([net]) => fullRetry ? !usb(net) && !crystal(net) : failed.has(net))
    if (pass === 0 || pass === 3) retry.reverse()
    else retry.sort(([a, ap], [b, bp]) => (pass === 1 || pass === 4 ? span(bp) - span(ap) : span(ap) - span(bp)) || a.localeCompare(b))
    for (const [net, endpoints] of retry) routeNet(net, endpoints)
    const candidate = gaps()
    const candidateScore = connectivityScore(candidate)
    if (candidateScore < bestScore) {
      bestTracks = [...tracks]
      bestVias = [...vias]
      bestConnectivity = candidate
      bestScore = candidateScore
    }
  }
  for (let powerPass = 0; powerPass < 4 && bestConnectivity.openConnections > 0; powerPass++) {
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
  const contacts = new Map<string, Pad[]>()
  for (const pad of pads) {
    if (!pad.pin) continue
    const key = pad.ref + '.' + pad.pin
    contacts.set(key, [...(contacts.get(key) ?? []), pad])
  }
  for (let repair = 0; repair < 12 && bestConnectivity.openConnections > 0; repair++) {
    let improved = false
    for (const gap of bestConnectivity.gaps) {
      if (usb(gap.net) || crystal(gap.net)) continue
      const islands = gap.islands.map(refs => refs.flatMap(ref => contacts.get(ref) ?? []))
      const pairs: Array<{ a: Pad; b: Pad; distance: number }> = []
      for (let i = 0; i < islands.length; i++) for (let j = i + 1; j < islands.length; j++) {
        for (const a of islands[i]) for (const b of islands[j]) pairs.push({
          a, b, distance: Math.hypot((a.access ?? a).x - (b.access ?? b).x, (a.access ?? a).y - (b.access ?? b).y),
        })
      }
      pairs.sort((a, b) => a.distance - b.distance)
      for (const { a, b } of pairs.slice(0, 40)) {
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
  return { tracks, vias, failures, connectivity: bestConnectivity }
}

const directions = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]]

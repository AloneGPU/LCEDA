import type { EdaProject, PcbPad, PcbTrack } from '../types/eda'

interface Point { x: number; y: number }
interface Contact extends Point {
  net: string
  layers: readonly PcbTrack['layer'][]
  ref: string
  width: number
  height: number
  rotation: number
  shape: PcbPad['shape']
}

const ALL_COPPER_LAYERS: readonly PcbTrack['layer'][] = ['TOP', 'BOTTOM', 'INNER1', 'INNER2', 'INNER3', 'INNER4', 'INNER5', 'INNER6']
const ROUNDING_EPS_MM = 0.015
const MIN_CENTER_TOL_MM = 0.025

function pointToSegmentDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const orient = (u: Point, v: Point, w: Point) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x)
  return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0
}

function segmentToSegmentDist(a: Point, b: Point, c: Point, d: Point): number {
  if (segmentsCross(a, b, c, d)) return 0
  return Math.min(
    pointToSegmentDist(a, c, d),
    pointToSegmentDist(b, c, d),
    pointToSegmentDist(c, a, b),
    pointToSegmentDist(d, a, b),
  )
}

function toPadLocal(pt: Point, pad: Contact): Point {
  const dx = pt.x - pad.x
  const dy = pt.y - pad.y
  if (!pad.rotation) return { x: dx, y: dy }
  const rad = (-pad.rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return { x: dx * cos - dy * sin, y: dx * sin + dy * cos }
}

/** Distance from a point in pad-local coordinates to the pad's physical copper body (0 if inside). */
function pointToLocalPadDist(lp: Point, pad: Contact): number {
  const hw = Math.max(0, pad.width / 2)
  const hh = Math.max(0, pad.height / 2)
  if (pad.shape === 'circle' && Math.abs(hw - hh) < 1e-4) {
    return Math.max(0, Math.hypot(lp.x, lp.y) - hw)
  }
  if (pad.shape === 'oval' || pad.shape === 'circle') {
    const r = Math.min(hw, hh)
    if (hw >= hh) {
      const halfSpan = Math.max(0, hw - r)
      const cx = Math.max(-halfSpan, Math.min(halfSpan, lp.x))
      return Math.max(0, Math.hypot(lp.x - cx, lp.y) - r)
    }
    const halfSpan = Math.max(0, hh - r)
    const cy = Math.max(-halfSpan, Math.min(halfSpan, lp.y))
    return Math.max(0, Math.hypot(lp.x, lp.y - cy) - r)
  }
  const ex = Math.max(0, Math.abs(lp.x) - hw)
  const ey = Math.max(0, Math.abs(lp.y) - hh)
  return Math.hypot(ex, ey)
}

/** Distance from a segment (in world coords) to the pad's physical copper body (0 if intersecting). */
function segmentToPadCopperDist(a: Point, b: Point, pad: Contact): number {
  const la = toPadLocal(a, pad)
  const lb = toPadLocal(b, pad)
  const hw = Math.max(0, pad.width / 2)
  const hh = Math.max(0, pad.height / 2)

  if (pad.shape === 'circle' && Math.abs(hw - hh) < 1e-4) {
    return Math.max(0, pointToSegmentDist({ x: 0, y: 0 }, la, lb) - hw)
  }
  if (pad.shape === 'oval' || pad.shape === 'circle') {
    const r = Math.min(hw, hh)
    if (hw >= hh) {
      const hs = Math.max(0, hw - r)
      return Math.max(0, segmentToSegmentDist(la, lb, { x: -hs, y: 0 }, { x: hs, y: 0 }) - r)
    }
    const hs = Math.max(0, hh - r)
    return Math.max(0, segmentToSegmentDist(la, lb, { x: 0, y: -hs }, { x: 0, y: hs }) - r)
  }

  // Exact distance from segment to axis-aligned rectangle [-hw, hw] x [-hh, hh]
  const da = pointToLocalPadDist(la, pad)
  if (da === 0) return 0
  const db = pointToLocalPadDist(lb, pad)
  if (db === 0) return 0
  const corners: Point[] = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ]
  let best = Math.min(da, db)
  for (let i = 0; i < 4; i++) {
    const d = segmentToSegmentDist(la, lb, corners[i], corners[(i + 1) % 4])
    if (d < best) best = d
    if (best === 0) return 0
  }
  return best
}

/**
 * Physical copper connectivity over pads (oriented rect/oval/circle), trace widths, and via annular rings.
 * Plane / copper-pour connectivity still requires an editor readback.
 */
export function checkPcbConnectivity(pcb: EdaProject['pcb']) {
  const contacts: Contact[] = pcb.footprints.flatMap(fp => fp.pads.flatMap(pad => pad.net && !/^NC(?:_|$)/i.test(pad.net)
    ? [{
        net: pad.net,
        x: fp.x + pad.x,
        y: fp.y + pad.y,
        layers: pad.throughHole ? ALL_COPPER_LAYERS : [pad.layer ?? fp.layer],
        ref: fp.designator + '.' + pad.number,
        width: pad.width || 0,
        height: pad.height || 0,
        rotation: pad.rotation ?? 0,
        shape: pad.shape ?? 'rect',
      }]
    : []))
  for (const pad of pcb.customPads ?? []) {
    if (!pad.net || /^NC(?:_|$)/i.test(pad.net)) continue
    contacts.push({
      x: pad.x,
      y: pad.y,
      net: pad.net,
      layers: [pad.layer ?? 'TOP'],
      ref: pad.id,
      width: pad.widthMm || 0,
      height: pad.heightMm || 0,
      rotation: pad.rotation ?? 0,
      shape: pad.shape === 'ELLIPSE' ? 'circle' : pad.shape === 'OVAL' ? 'oval' : 'rect',
    })
  }
  const nets = new Map<string, Contact[]>()
  for (const contact of contacts) {
    const list = nets.get(contact.net) ?? []
    list.push(contact)
    nets.set(contact.net, list)
  }
  const gaps: Array<{ net: string; islands: string[][] }> = []
  let requiredConnections = 0
  let openConnections = 0
  for (const [net, pads] of nets) {
    if (pads.length < 2) continue
    requiredConnections += pads.length - 1
    const segments = pcb.tracks.filter(t => t.net === net).flatMap(t => {
      const halfW = (t.widthMm || 0) / 2
      return t.points.slice(1).map((b, i) => {
        const a = t.points[i]
        return {
          a,
          b,
          layer: t.layer,
          halfW,
          minX: Math.min(a.x, b.x),
          maxX: Math.max(a.x, b.x),
          minY: Math.min(a.y, b.y),
          maxY: Math.max(a.y, b.y),
        }
      })
    })
    const vias = pcb.vias.filter(v => v.net === net)
    const padRadius = pads.map(p => Math.hypot(p.width, p.height) / 2)
    const parent = Array.from({ length: pads.length + segments.length + vias.length }, (_, i) => i)
    const root = (i: number) => {
      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] }
      return i
    }
    const join = (a: number, b: number) => { parent[root(a)] = root(b) }

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]
      const { a, b, layer, halfW, minX, maxX, minY, maxY } = seg
      const node = pads.length + i
      const padTol = Math.max(MIN_CENTER_TOL_MM, halfW + ROUNDING_EPS_MM)
      for (let j = 0; j < pads.length; j++) {
        const p = pads[j]
        if (!p.layers.includes(layer)) continue
        const r = padRadius[j] + padTol
        if (p.x + r < minX || p.x - r > maxX || p.y + r < minY || p.y - r > maxY) continue
        if (segmentToPadCopperDist(a, b, p) <= padTol) join(node, j)
      }
      for (let j = 0; j < vias.length; j++) {
        const v = vias[j]
        const viaTol = Math.max(MIN_CENTER_TOL_MM, (v.outerMm || 0) / 2 + halfW + ROUNDING_EPS_MM)
        if (v.x + viaTol < minX || v.x - viaTol > maxX || v.y + viaTol < minY || v.y - viaTol > maxY) continue
        if (pointToSegmentDist(v, a, b) <= viaTol) join(node, pads.length + segments.length + j)
      }
      for (let j = 0; j < i; j++) {
        const other = segments[j]
        if (layer !== other.layer) continue
        // Physical round-cap copper overlap between two same-net segments on the same layer
        const segTol = Math.max(MIN_CENTER_TOL_MM, halfW + other.halfW + ROUNDING_EPS_MM)
        if (other.maxX + segTol < minX || other.minX - segTol > maxX || other.maxY + segTol < minY || other.minY - segTol > maxY) continue
        if (segmentToSegmentDist(a, b, other.a, other.b) <= segTol) join(node, pads.length + j)
      }
    }
    for (let j = 0; j < vias.length; j++) {
      const via = vias[j]
      const viaR = (via.outerMm || 0) / 2
      const tol = Math.max(MIN_CENTER_TOL_MM, viaR + ROUNDING_EPS_MM)
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i]
        const r = padRadius[i] + tol
        if (Math.abs(via.x - p.x) > r || Math.abs(via.y - p.y) > r) continue
        const lp = toPadLocal(via, p)
        if (pointToLocalPadDist(lp, p) <= tol) join(i, pads.length + segments.length + j)
      }
    }
    // Same-net pads on a shared copper layer whose physical copper bodies overlap (e.g. multi-pad slotted/castellated pins)
    for (let i = 0; i < pads.length; i++) {
      const pi = pads[i]
      for (let j = i + 1; j < pads.length; j++) {
        const pj = pads[j]
        if (!pi.layers.some(l => pj.layers.includes(l))) continue
        const maxR = padRadius[i] + padRadius[j] + ROUNDING_EPS_MM
        if (Math.abs(pi.x - pj.x) > maxR || Math.abs(pi.y - pj.y) > maxR) continue
        // Exact center-in-other-pad or copper overlap check (conservative: checks center of each in other + edge overlap along axis)
        const dCenterToJ = pointToLocalPadDist(toPadLocal(pi, pj), pj)
        const dCenterToI = pointToLocalPadDist(toPadLocal(pj, pi), pi)
        const minHalfI = Math.min(pi.width, pi.height) / 2
        const minHalfJ = Math.min(pj.width, pj.height) / 2
        if (dCenterToJ <= minHalfI + ROUNDING_EPS_MM || dCenterToI <= minHalfJ + ROUNDING_EPS_MM) {
          join(i, j)
        }
      }
    }
    const islands = new Map<number, string[]>()
    pads.forEach((p, i) => {
      const key = root(i)
      const refs = islands.get(key) ?? []
      refs.push(p.ref)
      islands.set(key, refs)
    })
    openConnections += islands.size - 1
    if (islands.size > 1) gaps.push({ net, islands: [...islands.values()] })
  }
  return { requiredConnections, openConnections, gaps }
}

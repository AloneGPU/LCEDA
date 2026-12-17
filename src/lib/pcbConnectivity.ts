import type { EdaProject, PcbTrack } from '../types/eda'

interface Point { x: number; y: number }
interface Contact extends Point {
  net: string
  layers: readonly PcbTrack['layer'][]
  ref: string
}

/** Conservative centre-line connectivity. Plane connectivity requires an editor readback. */
export function checkPcbConnectivity(pcb: EdaProject['pcb']) {
  const contacts: Contact[] = pcb.footprints.flatMap(fp => fp.pads.flatMap(pad => pad.net && !/^NC(?:_|$)/i.test(pad.net)
    ? [{ net: pad.net, x: fp.x + pad.x, y: fp.y + pad.y, layers: pad.throughHole ? ['TOP', 'BOTTOM'] as const : [pad.layer ?? fp.layer], ref: fp.designator + '.' + pad.number }]
    : []))
  for (const pad of pcb.customPads ?? []) {
    if (!pad.net || /^NC(?:_|$)/i.test(pad.net)) continue
    contacts.push({ x: pad.x, y: pad.y, net: pad.net, layers: [pad.layer ?? 'TOP'], ref: pad.id })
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
    const segments = pcb.tracks.filter(t => t.net === net).flatMap(t =>
      t.points.slice(1).map((b, i) => ({ a: t.points[i], b, layer: t.layer })))
    const vias = pcb.vias.filter(v => v.net === net)
    const parent = Array.from({ length: pads.length + segments.length + vias.length }, (_, i) => i)
    const root = (i: number) => {
      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] }
      return i
    }
    const join = (a: number, b: number) => { parent[root(a)] = root(b) }
    const dist = (p: Point, a: Point, b: Point) => {
      const dx = b.x - a.x, dy = b.y - a.y
      const length2 = dx * dx + dy * dy
      const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0
      return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
    }
    const tolerance = 0.025
    const crosses = (a: Point, b: Point, c: Point, d: Point) => {
      const orient = (u: Point, v: Point, w: Point) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x)
      return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0
    }
    for (let i = 0; i < segments.length; i++) {
      const { a, b, layer } = segments[i]
      const node = pads.length + i
      pads.forEach((p, j) => { if (p.layers.includes(layer) && dist(p, a, b) <= tolerance) join(node, j) })
      vias.forEach((p, j) => { if (dist(p, a, b) <= tolerance) join(node, pads.length + segments.length + j) })
      for (let j = 0; j < i; j++) {
        const other = segments[j]
        if (layer === other.layer && (crosses(a, b, other.a, other.b) ||
          Math.min(dist(a, other.a, other.b), dist(b, other.a, other.b),
            dist(other.a, a, b), dist(other.b, a, b)) <= tolerance)) join(node, pads.length + j)
      }
    }
    vias.forEach((via, j) => pads.forEach((pad, i) => {
      if (Math.hypot(pad.x - via.x, pad.y - via.y) <= tolerance) join(i, pads.length + segments.length + j)
    }))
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

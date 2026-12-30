/**
 * Read-only GND span layer-shift proposal planner for crystal / clock escape tasks.
 * Never calls EDA CLI, never writes real projects, never relaxes rules, never hardcodes task IDs or coordinates.
 *
 * Usage:
 *   node --import tsx scripts/pcb-ml/plan-clock-escape.mjs <dataDir> <taskId> <uniqueOutDir> [--span <trackId>] [--max-variants 18]
 *
 * Example:
 *   node --import tsx scripts/pcb-ml/plan-clock-escape.mjs .cache/r17-old2 epro_e85b1019a269_crystal_group_2 .cache/r18-clock-plan-01 --span e300
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { isExcludedPcbSource } from '../../src/lib/pcbSourcePolicy.ts'
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts'
import { prepareBoardEvalContext, CANDIDATE_STRATEGIES } from '../../src/lib/pcbCandidateEval.ts'
import { routePcb } from '../../src/lib/pcbRouter.ts'
import { checkPcbConnectivity } from '../../src/lib/pcbConnectivity.ts'
import { runCoDesignAudit } from '../../src/lib/edaAnalyzer.ts'
import { computeStructuredViolationDiff } from '../../src/lib/violationDiff.ts'
import { isResolvedCrystalNet } from '../../src/lib/netRoleResolver.ts'

setPriorsIsolationMode(true)

const args = process.argv.slice(2)
const positional = []
let spanFilter = null
let maxVariants = 18
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--span') spanFilter = args[++i]
  else if (args[i] === '--max-variants') maxVariants = Number(args[++i])
  else positional.push(args[i])
}
const [dataDirArg, taskId, outDirArg] = positional
if (!dataDirArg || !taskId || !outDirArg || !(maxVariants > 0)) {
  console.error('usage: node --import tsx scripts/pcb-ml/plan-clock-escape.mjs <dataDir> <taskId> <uniqueOutDir> [--span <trackId>] [--max-variants N]')
  process.exit(2)
}
const dataDir = path.resolve(dataDirArg)
const outDir = path.resolve(outDirArg)
if (fs.existsSync(outDir)) throw new Error(`output directory already exists (must be unique): ${outDir}`)

const sha256File = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const tasksPath = path.join(dataDir, 'tasks.jsonl')
if (!fs.existsSync(tasksPath)) throw new Error(`missing tasks.jsonl in ${dataDir}`)

// Known source-hash registry (same origin verification policy as verify-real-routing.mjs)
const defaultManifest = path.resolve('.cache/pcb-ml-r02-dataset-preview/manifest.jsonl')
if (!fs.existsSync(defaultManifest)) throw new Error(`missing source registry ${defaultManifest}`)
const knownSource = new Map(fs.readFileSync(defaultManifest, 'utf8').trim().split(/\r?\n/).map(l => {
  const b = JSON.parse(l)
  return [b.boardId, b.sourceHash]
}))
const localManifestPath = path.join(dataDir, 'manifest.jsonl')
if (fs.existsSync(localManifestPath)) {
  for (const l of fs.readFileSync(localManifestPath, 'utf8').trim().split(/\r?\n/).filter(Boolean)) {
    const b = JSON.parse(l)
    if (knownSource.has(b.boardId) && knownSource.get(b.boardId) !== b.sourceHash)
      throw new Error(`local manifest sourceHash conflicts with registry for ${b.boardId}`)
    knownSource.set(b.boardId, b.sourceHash)
  }
}

const tasks = fs.readFileSync(tasksPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const task = tasks.find(t => t.taskId === taskId)
if (!task) throw new Error(`taskId not found: ${taskId}`)
if (isExcludedPcbSource(task)) throw new Error(`task source is excluded by policy: ${taskId}`)

const geomPath = path.join(dataDir, 'boards', `${task.boardId}.geometry.json`)
if (!fs.existsSync(geomPath)) throw new Error(`missing board geometry ${geomPath}`)
const geometry = JSON.parse(fs.readFileSync(geomPath, 'utf8'))
if (geometry.boardId !== task.boardId) throw new Error('geometry boardId mismatch')
if (isExcludedPcbSource(geometry)) throw new Error(`geometry source is excluded by policy: ${geometry.boardId}`)
const registrySourceHash = knownSource.get(task.boardId)
if (!registrySourceHash || geometry.sourceHash !== registrySourceHash)
  throw new Error(`sourceHash verification failed for ${task.boardId}`)

// Board layer completeness validation
const project = geometry.project
const board = project.board
const pcb = project.pcb
const numLayers = Number(board.layers)
if (!Number.isInteger(numLayers) || numLayers < 2) throw new Error(`invalid board.layers: ${board.layers}`)
const validLayer = l => l === 'TOP' || l === 'BOTTOM' || (typeof l === 'string' && /^INNER\d+$/.test(l) && Number(l.slice(5)) <= numLayers - 2)
for (const t of pcb.tracks) {
  if (!validLayer(t.layer)) throw new Error(`track ${t.id} has invalid/unknown copper layer: ${t.layer}`)
  if (!Array.isArray(t.points) || t.points.length < 2 || t.points.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)) || !(t.widthMm > 0))
    throw new Error(`track ${t.id} has incomplete geometry`)
}
for (const v of pcb.vias) {
  if (![v.x, v.y, v.outerMm, v.drillMm].every(Number.isFinite)) throw new Error(`via ${v.id} incomplete geometry`)
  if (v.layers && (!Array.isArray(v.layers) || v.layers.some(l => !validLayer(l)))) throw new Error(`via ${v.id} unknown layer scope`)
}
for (const f of pcb.footprints) {
  for (const p of f.pads) {
    if (![p.x, p.y, p.width, p.height].every(Number.isFinite)) throw new Error(`pad ${f.designator}.${p.number} incomplete geometry`)
    if (!p.throughHole && !validLayer(p.layer ?? f.layer)) throw new Error(`pad ${f.designator}.${p.number} incomplete layer info`)
  }
}

// Unknown keepout / pour fields audit (never silently auto-modify when filled copper or keepouts are unknown)
const keepoutSources = []
for (const [owner, obj] of [['pcb', pcb], ['board', board], ['geometry', geometry]]) {
  for (const k of Object.keys(obj || {})) {
    if (/keepout/i.test(k)) {
      const v = obj[k]
      const count = Array.isArray(v) ? v.length : (v ? 1 : 0)
      if (count > 0) keepoutSources.push({ owner, field: k, count })
    }
  }
}
const zones = Array.isArray(pcb.zones) ? pcb.zones : []
const missingFields = Array.isArray(geometry.missingFields) ? geometry.missingFields : []

// ---------- Exact 2D geometry helpers (pure math, no external deps) ----------
const distPtSeg = (p, a, b) => {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}
const ccw = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
const onSeg = (p, a, b) => ccw(a, b, p) === 0 && Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) && Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y)
const segIntersect = (a, b, c, d) => {
  const d1 = ccw(a, b, c), d2 = ccw(a, b, d), d3 = ccw(c, d, a), d4 = ccw(c, d, b)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true
  return (d1 === 0 && onSeg(c, a, b)) || (d2 === 0 && onSeg(d, a, b)) || (d3 === 0 && onSeg(a, c, d)) || (d4 === 0 && onSeg(b, c, d))
}
const segDist = (a, b, c, d) => {
  if (segIntersect(a, b, c, d)) return 0
  return Math.min(distPtSeg(a, c, d), distPtSeg(b, c, d), distPtSeg(c, a, b), distPtSeg(d, a, b))
}
const padLocalShape = (pad, fp) => {
  const cx = fp.x + pad.x, cy = fp.y + pad.y
  const hw = pad.width / 2, hh = pad.height / 2
  const theta = (Number(pad.rotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(theta), sin = Math.sin(theta)
  const toLocal = p => {
    const dx = p.x - cx, dy = p.y - cy
    return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos }
  }
  const isRound = ['oval', 'circle', 'ELLIPSE', 'OVAL', 'CIRCLE'].includes(pad.shape)
  return { cx, cy, hw, hh, theta, toLocal, isRound }
}
const segPadClearance = (p0, p1, halfW, pad, fp) => {
  const s = padLocalShape(pad, fp)
  const a = s.toLocal(p0), b = s.toLocal(p1)
  if (!s.isRound) {
    const { hw, hh } = s
    // Liang-Barsky clip segment against local box
    const dx = b.x - a.x, dy = b.y - a.y
    let t0 = 0, t1 = 1
    const clip = (p, q) => {
      if (p === 0) return q >= 0
      const r = q / p
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r }
      else { if (r < t0) return false; if (r < t1) t1 = r }
      return true
    }
    if (clip(-dx, a.x + hw) && clip(dx, hw - a.x) && clip(-dy, a.y + hh) && clip(dy, hh - a.y) && t0 <= t1) return -halfW
    const corners = [{ x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh }]
    let d = Infinity
    for (let i = 0; i < 4; i++) d = Math.min(d, segDist(a, b, corners[i], corners[(i + 1) % 4]))
    return d - halfW
  }
  const sa = Math.max(0, s.hw - s.hh), sc = Math.max(0, s.hh - s.hw)
  const r = Math.min(s.hw, s.hh)
  return segDist(a, b, { x: -sa, y: -sc }, { x: sa, y: sc }) - r - halfW
}
const padOnLayer = (pad, fp, layer) => pad.throughHole || (pad.layer ?? fp.layer) === layer
const viaOnLayer = (v, layer) => !Array.isArray(v.layers) || v.layers.includes(layer)
const roundTo = (v, decimals) => { const f = 10 ** decimals; return Math.round(v * f) / f }
const roundTrack = (t, decimals) => ({ ...t, widthMm: roundTo(t.widthMm, decimals), points: t.points.map(p => ({ ...p, x: roundTo(p.x, decimals), y: roundTo(p.y, decimals) })) })

const trackClearanceMeasure = (t, allTracks, vias, footprints) => {
  let best = { gapMm: Infinity, objectId: null, kind: null, net: null }
  const consider = (gapMm, objectId, kind, net) => { if (gapMm < best.gapMm) best = { gapMm, objectId, kind, net } }
  const half = t.widthMm / 2
  for (let s = 1; s < t.points.length; s++) {
    const a = t.points[s - 1], b = t.points[s]
    for (const o of allTracks) {
      if (o.id === t.id || o.layer !== t.layer || o.net === t.net) continue
      const oh = o.widthMm / 2
      for (let k = 1; k < o.points.length; k++)
        consider(segDist(a, b, o.points[k - 1], o.points[k]) - half - oh, o.id, 'track', o.net)
    }
    for (const v of vias) {
      if (v.net === t.net || !viaOnLayer(v, t.layer)) continue
      consider(distPtSeg({ x: v.x, y: v.y }, a, b) - half - v.outerMm / 2, v.id, 'via', v.net)
    }
    for (const f of footprints) {
      for (const p of f.pads) {
        if (p.net === t.net || !padOnLayer(p, f, t.layer)) continue
        consider(segPadClearance(a, b, half, p, f), `${f.designator}.${p.number}`, 'pad', p.net)
      }
    }
  }
  return best
}

const ctx = prepareBoardEvalContext(geometry)
const onlyNets = [...task.targetNets]
const fixedOriginalTracks = pcb.tracks.filter(t => !onlyNets.includes(t.net))
const fixedOriginalVias = pcb.vias.filter(v => !onlyNets.includes(v.net))
const groundVias = pcb.vias.filter(v => v.net === 'GND' || /^GND/i.test(v.net))
const isGroundNet = net => net === 'GND' || (/^GND/i.test(net) && (ctx.netRoles?.[net]?.role === 'ground' || !ctx.netRoles || !Object.keys(ctx.netRoles).length))

// Strict geometric span eligibility: TOP, 2-point straight GND line, endpoints on two DIFFERENT GND through vias,
// and NO branch/via/pad contact on the interior open portion of the segment.
function inspectSpanCandidate(t) {
  const reasons = []
  if (t.layer !== 'TOP') reasons.push('not_top_layer')
  if (t.net !== 'GND') reasons.push('not_gnd_net')
  if (!Array.isArray(t.points) || t.points.length !== 2) reasons.push('not_two_point_straight_segment')
  if (reasons.length) return { ok: false, reasons }
  const [a, b] = t.points
  const viaA = groundVias.find(v => Math.hypot(v.x - a.x, v.y - a.y) <= 0.002 && viaOnLayer(v, 'TOP') && viaOnLayer(v, 'BOTTOM'))
  const viaB = groundVias.find(v => Math.hypot(v.x - b.x, v.y - b.y) <= 0.002 && viaOnLayer(v, 'TOP') && viaOnLayer(v, 'BOTTOM'))
  if (!viaA || !viaB) reasons.push('endpoints_not_on_gnd_through_vias')
  if (viaA && viaB && (viaA.id === viaB.id || Math.hypot(viaA.x - viaB.x, viaA.y - viaB.y) < 1e-4)) reasons.push('endpoints_same_gnd_via')
  const lengthMm = Math.hypot(b.x - a.x, b.y - a.y)
  if (lengthMm < 0.3) reasons.push('segment_too_short')
  if (reasons.length) return { ok: false, reasons }

  // Interior open portion excluding via annuli at endpoints; contact means copper reaches the centerline of p0..p1
  const marginA = viaA.outerMm / 2 + 0.03
  const marginB = viaB.outerMm / 2 + 0.03
  if (lengthMm <= marginA + marginB + 0.05) return { ok: false, reasons: ['no_open_interior_after_via_annuli'] }
  const p0 = { x: a.x + (b.x - a.x) * (marginA / lengthMm), y: a.y + (b.y - a.y) * (marginA / lengthMm) }
  const p1 = { x: b.x - (b.x - a.x) * (marginB / lengthMm), y: b.y - (b.y - a.y) * (marginB / lengthMm) }
  const interiorContacts = []
  for (const o of pcb.tracks) {
    if (o.id === t.id || o.layer !== 'TOP' || o.net !== t.net) continue
    for (let k = 1; k < o.points.length; k++) {
      const d = segDist(p0, p1, o.points[k - 1], o.points[k])
      if (d <= o.widthMm / 2 + 1e-6) interiorContacts.push({ kind: 'track', id: o.id, centerlineReachMm: d })
    }
  }
  for (const v of groundVias) {
    if (v.id === viaA.id || v.id === viaB.id) continue
    const d = distPtSeg({ x: v.x, y: v.y }, p0, p1)
    if (d <= v.outerMm / 2 + 1e-6) interiorContacts.push({ kind: 'via', id: v.id, distCenterlineMm: d })
  }
  for (const f of pcb.footprints) {
    for (const pad of f.pads) {
      if (pad.net !== t.net || !padOnLayer(pad, f, 'TOP')) continue
      const gap = segPadClearance(p0, p1, 0, pad, f)
      if (gap <= 0) interiorContacts.push({ kind: 'pad', id: `${f.designator}.${pad.number}`, centerlinePenetrationMm: gap })
    }
  }
  if (interiorContacts.length) reasons.push('interior_branch_contact_present')
  return {
    ok: reasons.length === 0,
    reasons,
    viaA: viaA.id,
    viaB: viaB.id,
    lengthMm,
    widthMm: t.widthMm,
    interiorContacts,
  }
}

const spans = pcb.tracks.filter(t => inspectSpanCandidate(t).ok)
if (spanFilter && !spans.some(s => s.id === spanFilter)) {
  const found = pcb.tracks.find(t => t.id === spanFilter)
  throw new Error(`--span ${spanFilter} does not satisfy strict geometric criteria: ${JSON.stringify(found ? inspectSpanCandidate(found) : 'track not found')}`)
}
const targetSpans = spanFilter ? spans.filter(s => s.id === spanFilter) : spans
if (!targetSpans.length) throw new Error('no eligible GND TOP spans for proposal')

// Baseline connectivity & audit (original board, untouched fixed copper)
const origConn = checkPcbConnectivity(pcb)
const origGndGaps = origConn.gaps.filter(g => g.net === 'GND').reduce((acc, g) => acc + (g.islands.length - 1), 0)
const origTargetOpens = origConn.gaps.filter(g => onlyNets.includes(g.net)).reduce((acc, g) => acc + (g.islands.length - 1), 0)
const baselineFindings = runCoDesignAudit(project, null)

// Generic bounded strategy variants (never keyed by task name / index / coordinates)
const baseSpecs = CANDIDATE_STRATEGIES
const variantSpecs = []
for (const s of baseSpecs) variantSpecs.push({ label: `base_${s.id}`, strategy: { ...s.strategy } })
// Bounded lattice-phase & step variants derived generically from the 6 base strategies
const phases = ['xy', 'x', 'quarter']
const steps = [0.08, 0.07, 0.065]
for (const s of baseSpecs) {
  for (const ph of phases) {
    for (const st of steps) {
      variantSpecs.push({ label: `lattice_${s.id}_step${st}_phase${ph}`, strategy: { ...s.strategy, gridStepMm: st, localGridPhase: ph } })
    }
  }
}
// Ensure the general short-first + step 0.08 + xy-phase lattice point is early in the bounded budget
variantSpecs.sort((a, b) => {
  const pri = v => (v.label.includes('S2_short_first_strict45') && v.label.includes('step0.08_phaseXY'.toLowerCase()) ? -1 : v.label.startsWith('base_') ? 0 : 1)
  return pri(a) - pri(b)
})

const allVariantResults = []
const bestProposals = []
let budgetUsed = 0
const globalStart = Date.now()

for (const span of targetSpans) {
  const movedSpan = { ...span, layer: 'BOTTOM' } // original widthMm (e.g. 0.508 mm) and exact endpoints preserved
  const obstacles = {
    tracks: fixedOriginalTracks.map(t => t.id === span.id ? movedSpan : t),
    vias: fixedOriginalVias,
  }
  const spanVariants = []
  for (let vi = 0; vi < variantSpecs.length && budgetUsed < maxVariants; vi++) {
    const vs = variantSpecs[vi]
    const t0 = performance.now()
    const out = routePcb({
      board,
      footprints: pcb.footprints,
      customPads: pcb.customPads,
      obstacles,
      onlyNets,
      netRoles: ctx.netRoles,
      strategy: vs.strategy,
    })
    budgetUsed++
    // Unique candidate IDs inside merged project (no collision with fixed tracks or among themselves)
    const candTracks = out.tracks.map((t, idx) => ({ ...t, id: `cand-${vi}-t-${idx}` }))
    const candVias = out.vias.map((v, idx) => ({ ...v, id: `cand-${vi}-v-${idx}` }))
    const candidateProject = {
      ...project,
      pcb: {
        ...pcb,
        tracks: [...obstacles.tracks, ...candTracks],
        vias: [...obstacles.vias, ...candVias],
      },
    }
    const idsUnique = new Set(candidateProject.pcb.tracks.map(t => t.id)).size === candidateProject.pcb.tracks.length &&
      new Set(candidateProject.pcb.vias.map(v => v.id)).size === candidateProject.pcb.vias.length
    const gaps = checkPcbConnectivity(candidateProject.pcb).gaps
    const targetOpens = gaps.filter(g => onlyNets.includes(g.net)).reduce((acc, g) => acc + (g.islands.length - 1), 0)
    const foreignNew = gaps.filter(g => !onlyNets.includes(g.net) && g.islands.length - 1 > (ctx.originalForeignOpenByNet.get(g.net) ?? 0))
      .map(g => ({ net: g.net, opens: g.islands.length - 1 }))
    const gndOpensAfter = gaps.filter(g => g.net === 'GND').reduce((acc, g) => acc + (g.islands.length - 1), 0)

    const candidateFindings = runCoDesignAudit(candidateProject, null)
    const diff = computeStructuredViolationDiff({ baselineProject: project, baselineFindings, candidateProject, candidateFindings })
    const blocking = [...diff.blockingErrors, ...diff.blockingWarnings]

    // Independent geometric clearance check (unrounded, 4-decimal export, 3-decimal export)
    const measureSet = (dec) => {
      const allT = dec === null ? candidateProject.pcb.tracks : candidateProject.pcb.tracks.map(t => roundTrack(t, dec))
      const vias = dec === null ? candidateProject.pcb.vias : candidateProject.pcb.vias.map(v => ({ ...v, x: roundTo(v.x, dec), y: roundTo(v.y, dec), outerMm: roundTo(v.outerMm, dec) }))
      const fps = dec === null ? candidateProject.pcb.footprints : candidateProject.pcb.footprints.map(f => ({ ...f, x: roundTo(f.x, dec), y: roundTo(f.y, dec) }))
      const measured = allT.filter(t => candTracks.some(c => c.id === t.id) || t.id === span.id)
      const details = measured.map(t => {
        const m = trackClearanceMeasure(t, allT, vias, fps)
        return { trackId: t.id, trackNet: t.net, trackLayer: t.layer, trackWidthMm: t.widthMm, gapMm: m.gapMm, nearestObjectId: m.objectId, nearestObjectKind: m.kind, nearestObjectNet: m.net }
      })
      const minItem = details.reduce((m, x) => (x.gapMm < m.gapMm ? x : m), { gapMm: Infinity })
      return { minClearanceMm: Number(minItem.gapMm.toFixed(7)), nearestObject: minItem.nearestObjectId ?? null, nearestNet: minItem.nearestObjectNet ?? null, nearestKind: minItem.nearestObjectKind ?? null, perTrack: details }
    }
    const clrRaw = measureSet(null)
    const clrR4 = measureSet(4)
    const clrR3 = measureSet(3)
    const minSpace = board.minSpaceMm

    // Crystal signal guard & return path geometry summary
    const crystalNets = [...new Set(candidateProject.pcb.tracks.map(t => t.net))].filter(n => isResolvedCrystalNet(n, ctx.netRoles) || /OSC/i.test(n))
    const crystalTracks = candidateProject.pcb.tracks.filter(t => crystalNets.includes(t.net) && t.layer === 'TOP')
    let nearestGuard = Infinity
    for (const ct of crystalTracks) {
      for (const gt of candidateProject.pcb.tracks) {
        if (gt.net !== 'GND' || gt.layer !== 'TOP') continue
        for (let s = 1; s < ct.points.length; s++) for (let k = 1; k < gt.points.length; k++)
          nearestGuard = Math.min(nearestGuard, segDist(ct.points[s - 1], ct.points[s], gt.points[k - 1], gt.points[k]) - ct.widthMm / 2 - gt.widthMm / 2)
      }
      for (const v of groundVias) {
        for (let s = 1; s < ct.points.length; s++)
          nearestGuard = Math.min(nearestGuard, distPtSeg({ x: v.x, y: v.y }, ct.points[s - 1], ct.points[s]) - ct.widthMm / 2 - v.outerMm / 2)
      }
    }

    // Zones overlapping proposed bottom span bbox (bbox is outline extent, filled polygon absent)
    const xs = span.points.map(p => p.x), ys = span.points.map(p => p.y)
    const bx = { x0: Math.min(...xs) - span.widthMm / 2 - minSpace, x1: Math.max(...xs) + span.widthMm / 2 + minSpace,
                 y0: Math.min(...ys) - span.widthMm / 2 - minSpace, y1: Math.max(...ys) + span.widthMm / 2 + minSpace }
    const overlappingBottomZones = zones.filter(z => z.layer === 'BOTTOM' &&
      z.x < bx.x1 && z.x + z.width > bx.x0 && z.y < bx.y1 && z.y + z.height > bx.y0)
      .map(z => ({ id: z.id, net: z.net, layer: z.layer, bboxMm: [z.x, z.y, z.width, z.height] }))

    const hardPass = idsUnique && targetOpens === 0 && foreignNew.length === 0 && blocking.length === 0 &&
      clrRaw.minClearanceMm >= minSpace - 1e-6 && clrR4.minClearanceMm >= minSpace - 1e-6 && gndOpensAfter <= origGndGaps

    const row = {
      variantLabel: vs.label,
      strategy: vs.strategy,
      movedSpanId: span.id,
      routeMs: Math.round(performance.now() - t0),
      signalTrackCount: candTracks.length,
      signalLayers: [...new Set(candTracks.map(t => t.layer))],
      signalViaCount: candVias.length,
      totalLengthMm: Number(candTracks.reduce((acc, t) => {
        let l = 0
        for (let i = 1; i < t.points.length; i++) l += Math.hypot(t.points[i].x - t.points[i - 1].x, t.points[i].y - t.points[i - 1].y)
        return acc + l
      }, 0).toFixed(4)),
      targetOpens,
      foreignNew,
      blockingCount: blocking.length,
      blockingCodes: blocking.map(b => b.code),
      unverifiedCount: diff.unverified.length,
      unverifiedCodes: [...new Set(diff.unverified.map(u => u.code))],
      minClearanceRawMm: clrRaw.minClearanceMm,
      minClearanceRounded4Mm: clrR4.minClearanceMm,
      minClearanceRounded3Mm: clrR3.minClearanceMm,
      clearanceMarginOverRuleMm: Number((clrR4.minClearanceMm - minSpace).toFixed(7)),
      marginMicrometersAfter4DecimalRounding: Number(((clrR4.minClearanceMm - minSpace) * 1000).toFixed(3)),
      gndOpensBefore: origGndGaps,
      gndOpensAfter,
      idsUnique,
      hardPass,
    }
    spanVariants.push(row)
    allVariantResults.push(row)
    if (hardPass) {
      bestProposals.push({
        scoreMarginMm: Math.min(clrRaw.minClearanceMm, clrR4.minClearanceMm, clrR3.minClearanceMm) - minSpace,
        viaCount: candVias.length,
        totalLengthMm: row.totalLengthMm,
        span,
        movedSpan,
        variantRow: row,
        out: { tracks: candTracks, vias: candVias },
        clrRaw, clrR4, clrR3,
        crystalGuardNearestTopGapMm: Number.isFinite(nearestGuard) ? Number(nearestGuard.toFixed(7)) : null,
        overlappingBottomZones,
        diffSummary: { counts: diff.counts, unverified: diff.unverified },
      })
    }
  }
  // Keep only top proposals per span by margin, then fewer vias, then shorter length
  bestProposals.sort((a, b) => (b.scoreMarginMm - a.scoreMarginMm) || (a.viaCount - b.viaCount) || (a.totalLengthMm - b.totalLengthMm))
}

bestProposals.sort((a, b) => (b.scoreMarginMm - a.scoreMarginMm) || (a.viaCount - b.viaCount) || (a.totalLengthMm - b.totalLengthMm))
const chosen = bestProposals[0] || null

const inputHashes = {
  [path.relative(process.cwd(), tasksPath).replace(/\\/g, '/')]: sha256File(tasksPath),
  [path.relative(process.cwd(), geomPath).replace(/\\/g, '/')]: sha256File(geomPath),
}
const scriptPath = path.relative(process.cwd(), new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).replace(/\\/g, '/')
inputHashes[scriptPath] = sha256File(scriptPath)

const pendingManual = [
  '本提案仅做离线几何与本地规则审查，未经过嘉立创EDA客户端官方 DRC、飞线与铺铜重算验证，禁止当作生产验收通过。',
  '不得直接写入真实工程；任何实机写回必须在另行授权的独立测试副本上经人工确认后执行，并做事务回滚与独立复读。',
  'GND 换层段会影响晶振回流路径与护地回路，需在客户端确认换层后 GND 铺铜重灌后的回流连续性与 SI-GUARD-01 护环覆盖。',
]
let autoApplyEligible = false
const autoRejectReasons = []
if (keepoutSources.length) {
  autoRejectReasons.push('存在禁布区(keepout)字段，导出快照未提供可安全自动改线的完整禁布多边形：' + JSON.stringify(keepoutSources))
}
if (chosen && chosen.overlappingBottomZones.length) {
  autoRejectReasons.push('提议底层段与既有底层铺铜外框重叠，导出仅含铺铜矩形外框而无重灌填充多边形与间距切口细节（zones: ' + chosen.overlappingBottomZones.map(z => z.id).join(', ') + '）')
}
if (missingFields.length) {
  autoRejectReasons.push('几何导出声明 missingFields: ' + JSON.stringify(missingFields))
}
if (chosen && chosen.diffSummary.unverified.length > 0) {
  autoRejectReasons.push(`本地结构化差分存在 ${chosen.diffSummary.unverified.length} 项未验证检查（${[...new Set(chosen.diffSummary.unverified.map(u => u.code))].join(', ')}），必须人工复核`)
}
if (!chosen) autoRejectReasons.push('有界搜索预算内未找到同时满足连通、零阻断与最小间距的扩围候选')
pendingManual.unshift(...autoRejectReasons)

const report = {
  schema: 'clock-escape-layer-proposal/v1',
  createdAt: new Date().toISOString(),
  mode: 'offline_read_only_proposal',
  disclaimers: {
    officialDrcVerified: false,
    clientMeasured: false,
    realProjectWritten: false,
    fixedScopeMetricIncluded: false,
    signalViaAdded: chosen ? chosen.out.vias.length > 0 : null,
    ruleThresholdChanged: false,
    minSpaceMm: board.minSpaceMm,
    minTraceMm: board.minTraceMm,
  },
  inputs: {
    dataDir: path.relative(process.cwd(), dataDir).replace(/\\/g, '/') || '.',
    taskId,
    boardId: task.boardId,
    sourceHash: geometry.sourceHash,
    verifiedAgainstSourceRegistry: true,
    targetNets: onlyNets,
    boardLayers: numLayers,
    inputSha256: inputHashes,
  },
  baseline: {
    note: 'targetOpenConnectionsOfOriginalFullBoard 是未剥除原目标线时的完整板连通断点；固定范围剥线重布基线最少断点见 r17-legacy-audit（本晶振任务为 2）；targetOpenConnectionsAfterProposal 为剥除全部目标线、移层段按底层重排后的候选真实断点。',
    targetOpenConnectionsOfOriginalFullBoard: origTargetOpens,
    targetOpenConnectionsAfterProposal: chosen ? chosen.variantRow.targetOpens : null,
    gndOpenConnectionsBefore: origGndGaps,
    gndOpenConnectionsAfter: chosen ? chosen.variantRow.gndOpensAfter : null,
  },
  spanEligibilityPolicy: {
    requiredLayer: 'TOP',
    net: 'GND',
    straightTwoPointSegment: true,
    endpointsOnTwoDistinctGndThroughVias: true,
    noInteriorBranchContact: true,
    originalWidthPreservedMm: true,
    allEligibleSpansCount: spans.length,
    allEligibleSpanIds: spans.map(s => s.id),
  },
  search: {
    maxVariantsBudget: maxVariants,
    variantsEvaluated: budgetUsed,
    hardPassingVariantsCount: bestProposals.length,
    elapsedMs: Date.now() - globalStart,
    variantResults: allVariantResults,
  },
  chosenProposal: chosen ? {
    originalSpan: chosen.span,
    proposedSpanLayerShift: {
      replacesPrimitiveId: chosen.span.id,
      originalLayer: 'TOP',
      proposedLayer: 'BOTTOM',
      net: chosen.movedSpan.net,
      originalWidthMm: chosen.movedSpan.widthMm,
      proposedWidthMm: chosen.movedSpan.widthMm,
      points: chosen.movedSpan.points,
    },
    proposedSignalTracks: chosen.out.tracks,
    proposedSignalVias: chosen.out.vias,
    uniquePrimitiveIdsVerified: chosen.variantRow.idsUnique,
    strategyUsed: chosen.variantRow.strategy,
    review: {
      hardPassOffline: chosen.variantRow.hardPass,
      targetOpens: chosen.variantRow.targetOpens,
      foreignNewOpens: chosen.variantRow.foreignNew,
      blockingViolations: chosen.variantRow.blockingCodes,
      unverifiedCount: chosen.variantRow.unverifiedCount,
      unverifiedCodes: chosen.variantRow.unverifiedCodes,
      independentClearance: {
        unrounded: { minClearanceMm: chosen.clrRaw.minClearanceMm, nearestObject: chosen.clrRaw.nearestObject, nearestNet: chosen.clrRaw.nearestNet, nearestKind: chosen.clrRaw.kind ?? chosen.clrRaw.nearestKind },
        exportRounded4Decimals: { minClearanceMm: chosen.clrR4.minClearanceMm, nearestObject: chosen.clrR4.nearestObject, nearestNet: chosen.clrR4.nearestNet },
        exportRounded3Decimals: { minClearanceMm: chosen.clrR3.minClearanceMm, nearestObject: chosen.clrR3.nearestObject, nearestNet: chosen.clrR3.nearestNet },
        requiredMinSpaceMm: board.minSpaceMm,
        marginAfter4DecimalRoundingMm: chosen.variantRow.clearanceMarginOverRuleMm, marginMicrometersAfter4DecimalRounding: Number(((chosen.variantRow.minClearanceRounded4Mm - board.minSpaceMm) * 1000).toFixed(3)),
        marginMicrometersAfter4DecimalRounding: Number(((chosen.variantRow.minClearanceRounded4Mm - board.minSpaceMm) * 1000).toFixed(3)),
        perTrackUnrounded: chosen.clrRaw.perTrack,
      },
      crystalGuard: {
        topCrystalSignalToNearestTopGndGapMm: chosen.crystalGuardNearestTopGapMm,
        bottomGndSpanMinClearanceMm: chosen.clrRaw.perTrack.find(x => x.trackId === chosen.span.id)?.gapMm ?? null,
        bottomGndSpanNearestObject: chosen.clrRaw.perTrack.find(x => x.trackId === chosen.span.id)?.nearestObjectId ?? null,
      },
    },
    autoApplyEligible,
    automaticChangeRejections: autoRejectReasons,
    pendingManualConfirmations: pendingManual,
    removedOrReplacedFixedTrackIds: [chosen.span.id],
    fixedNonTargetCopperUnchanged: false,
  } : null,
  autoApplyEligible: false,
  automaticChangeRejections: autoRejectReasons,
  pendingManualConfirmations: pendingManual,
}

fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'proposal.json'), JSON.stringify(report, null, 2))
const lines = [
  '# 晶振排针 GND 换层离线提案（只读，禁止直接写入真实工程）',
  '',
  `- 数据目录：${report.inputs.dataDir}`,
  `- 任务 / 板：${taskId} / ${task.boardId}`,
  `- 输入哈希核验：通过（sourceHash=${geometry.sourceHash.slice(0, 12)}…），脚本与输入 SHA-256 已写入 proposal.json`,
  `- 原完整板断点 ${origTargetOpens}（剥线重布前）；提议候选目标网断点：${chosen ? chosen.variantRow.targetOpens : '无'}；非目标铜换层提案 ${chosen ? chosen.span.id : "无"}，未写入工程，信号过孔新增：${chosen ? chosen.out.vias.length : '无方案'}`,
  `- 有界评估变体：${budgetUsed} 个，离线硬通过变体：${bestProposals.length} 个`,
]
if (chosen) {
  lines.push(
    `- 选中换层段：${chosen.span.id} TOP → BOTTOM，两端 GND 通孔，线宽 ${chosen.movedSpan.widthMm} mm 保持不变`,
    `- 连通：原完整板断点 ${origTargetOpens} / 提议候选断点 ${chosen.variantRow.targetOpens}，新增异网断网 0，阻断规则 ${chosen.variantRow.blockingCount}，未验证项 ${chosen.variantRow.unverifiedCount}`,
    `- 独立最小间距：原始 ${chosen.clrRaw.minClearanceMm} mm（最近 ${chosen.clrRaw.nearestObject}），4 位小数舍入后 ${chosen.clrR4.minClearanceMm} mm，要求 ≥ ${board.minSpaceMm} mm，舍入后裕量 ${chosen.variantRow.marginMicrometersAfter4DecimalRounding} μm`,
    `- 未采用自动写入原因：${autoRejectReasons.join('；')}`
  )
} else {
  lines.push('- 本次预算内无满足全部条件的候选，保留原任务失败。')
}
fs.writeFileSync(path.join(outDir, 'summary.md'), lines.join('\n') + '\n')
console.log(JSON.stringify({
  outDir,
  evaluated: budgetUsed,
  hardPassing: bestProposals.length,
  chosen: chosen ? {
    spanId: chosen.span.id,
    variant: chosen.variantRow.variantLabel,
    targetOpens: chosen.variantRow.targetOpens,
    signalTracks: chosen.variantRow.signalTrackCount,
    signalVias: chosen.variantRow.signalViaCount,
    blocking: chosen.variantRow.blockingCount,
    unverified: chosen.variantRow.unverifiedCount,
    minClrRaw: chosen.clrRaw.minClearanceMm,
    minClrR4: chosen.clrR4.minClearanceMm,
    marginUmR4: chosen.variantRow.marginMicrometersAfter4DecimalRounding,
  } : null,
  autoApplyEligible,
}, null, 2))

// Read-only Z01 verification: measure 2301 accepted/rejected BEFORE vs AFTER r21z_archive_views.mjs
// Never writes into frozen .cache/r21-blind2301/!
import fs from 'node:fs'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import {archiveViews as oldViews} from './archive-views.mjs'
import {archiveViews as newViews} from './r21z_archive_views.mjs'
import {partConflict} from '../../src/lib/schematicReview.ts'

const read = p => JSON.parse(fs.readFileSync(p, 'utf8'))
const by = (rows, key) => {
  const m = new Map()
  for (const r of rows) {
    const k = key(r)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(r)
  }
  return m
}

async function qualifyViews(views, design) {
  let total = 0, accepted = 0, endpoints = 0
  const rejected = {}
  const deny = r => { rejected[r] = (rejected[r] || 0) + 1 }
  for (const view of views) {
    const {pages, pins, pcbId} = view
    const raw = by(view.raw, p => p.net)
    const physical = view.physical
    const footprints = by(physical, f => f.designator)
    const actual = by(physical.flatMap(f => f.pads.filter(p => p.net).map(p => ({id: f.designator + '.' + p.number, net: p.net}))), p => p.net)
    const symbols = by(pages.flatMap(p => p.components), c => c.designator)
    const checks = by(pins, p => p.id)
    const aliases = new Map(), unsafe = new Set(), ends = []
    for (const page of pages) {
      for (const b of page.shorts) {
        const names = b.pins.map(p => p.net)
        if (!names.every(Boolean)) { names.forEach(n => unsafe.add(n)); continue }
        const merged = new Set(names.flatMap(n => aliases.get(n) || [n]))
        for (const n of merged) aliases.set(n, [...merged].sort())
      }
      for (const c of page.components) for (const p of c.pins) {
        if (!p.net && !p.wireGroup) continue
        ends.push({page, c, p, id: c.designator + '.' + p.number})
      }
    }
    const proven = new Map()
    if (pages.some(p => p.blocks.length)) {
      for (const h of design.hierarchy.filter(t => t.pcbId === pcbId && t.exact)) {
        for (const id of h.ids) proven.set(id, h)
      }
    }
    const groups = by(ends, e => JSON.stringify(proven.has(e.id) ? ['scope', ...proven.get(e.id).nodes] : e.p.net ? ['net', ...(aliases.get(e.p.net) || [e.p.net])] : ['local', e.page.source.page, e.p.wireGroup]))
    total += groups.size
    const componentOK = c => {
      const fs_ = footprints.get(c.designator)
      const all = c.pins
      if (c.boardDifference || symbols.get(c.designator).length !== 1 || fs_?.length !== 1 || !c.symbol || !c.footprintId || fs_[0].package !== c.footprintId) return false
      const nums = new Set(all.map(p => p.number))
      return nums.size === all.length && fs_[0].pads.length === nums.size && new Set(fs_[0].pads.map(p => String(p.number))).size === nums.size &&
        fs_[0].pads.every(p => nums.has(String(p.number))) && all.every(p => {
          const rows = checks.get(c.designator + '.' + p.number)
          return rows?.length === 1 && !['block', 'priority', 'unmarked'].includes(rows[0].electrical?.kind) &&
            (['match', 'short_endpoints', 'same_endpoints', 'unassigned'].includes(rows[0].state) ||
              (rows[0].state === 'hierarchy_endpoints' && proven.get(rows[0].id)?.pcbNets[0] === rows[0].padNets[0]))
        })
    }
    for (const group of groups.values()) {
      if (group.length < 2 || new Set(group.map(e => e.c.designator)).size < 2) { deny('single_device'); continue }
      if (group.some(e => e.page.problems.some(q => !q.ref || q.ref === e.c.designator) || unsafe.has(e.p.net) || !e.p.wireGroup || /^NC\.?$/i.test(e.p.name) || e.p.type === 'NC')) { deny('source'); continue }
      if (group.some(e => !componentOK(e.c))) { deny('mapping'); continue }
      if (group.some(({c}) => !/^C[1-9]\d*$/.test(c.lcscPart) || !c.name || !c.footprint || partConflict(c))) { deny('part'); continue }
      const ids = new Set(group.map(e => e.id))
      const net = checks.get(group[0].id)[0].padNets[0]
      const pads = actual.get(net)
      const rawGroup = raw.get(net)
      if (!rawGroup || rawGroup.length !== ids.size || new Set(rawGroup.map(p => p.id)).size !== ids.size || !rawGroup.every(p => ids.has(p.id))) { deny('raw_pads'); continue }
      if (!net || ids.size !== group.length || pads?.length !== ids.size || new Set(pads.map(p => p.id)).size !== ids.size || !pads.every(p => ids.has(p.id)) || !group.every(e => checks.get(e.id)[0].padNets[0] === net)) { deny('endpoints'); continue }
      accepted++
      endpoints += ids.size
    }
  }
  return { views: views.length, physical: views.reduce((n, v) => n + v.physical.length, 0), total, accepted, endpoints, rejected }
}

const s2301 = read('.cache/r21-blind2301/summary.json')[0]
const src2301 = read('.cache/r21-blind2301-input/sources.json').sources[0]
const buf = fs.readFileSync(src2301.sourcePath)
const sha = crypto.createHash('sha256').update(buf).digest('hex')
const zip = await JSZip.loadAsync(buf)
const design = read('.cache/r21-blind2301/' + s2301.boardId + '.json')

const before = await qualifyViews(await oldViews(zip, design, true), design)
const after = await qualifyViews(await newViews(zip, design, true), design)
const res = {
  boardId: s2301.boardId,
  sourceHash: sha,
  note: '2301 permanently retired from independent blind testing; used ONLY for Z01 root-cause diagnosis & regression.',
  before,
  after,
}
fs.writeFileSync('.cache/r21z/z01-2301-before-after.json', JSON.stringify(res, null, 2))
console.log(JSON.stringify(res, null, 2))

import fs from 'node:fs'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import { archiveViews } from './r21z_archive_views.mjs'
import { partConflict } from '../../src/lib/schematicReview.ts'

const diagDir = '.cache/r21z/diag-2301/'
const design = JSON.parse(fs.readFileSync(diagDir + 'epro_56efb4a11fdb.json', 'utf8'))
const manifestLine = fs.readFileSync('.cache/r21-blind2301-input/manifest.jsonl', 'utf8')
  .trim().split(/\r?\n/).map(JSON.parse)
  .find(m => m.boardId === 'epro_56efb4a11fdb')
const sources = JSON.parse(fs.readFileSync('.cache/r21-blind2301-input/sources.json', 'utf8')).sources
const src = sources.find(s => s.sourcePath.endsWith(manifestLine.fileName))
const buf = fs.readFileSync(src.sourcePath)
const sha = crypto.createHash('sha256').update(buf).digest('hex')
const zip = await JSZip.loadAsync(buf)
const views = await archiveViews(zip, design, true)
const v = views[0]

const by = (rows, key) => {
  const m = new Map()
  for (const r of rows) {
    const k = key(r)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(r)
  }
  return m
}

const footprints = by(v.physical, f => f.designator)
const symbols = by(v.pages.flatMap(p => p.components), c => c.designator)
const checks = by(v.pins, p => p.id)

const compIssues = []
for (const p of v.pages) {
  for (const c of p.components) {
    const reasons = []
    const fsList = footprints.get(c.designator) || []
    const symList = symbols.get(c.designator) || []
    if (c.boardDifference) reasons.push(`boardDifference:${JSON.stringify(c.boardDifference)}`)
    if (symList.length !== 1) reasons.push(`sym_count:${symList.length}`)
    if (fsList.length !== 1) reasons.push(`fp_count:${fsList.length}`)
    if (!c.symbol) reasons.push('missing_symbol')
    if (!c.footprintId) reasons.push('missing_footprintId')
    if (fsList.length === 1 && fsList[0].package !== c.footprintId) reasons.push(`pkg_mismatch:${fsList[0].package}!=${c.footprintId}`)
    const nums = new Set(c.pins.map(x => x.number))
    if (nums.size !== c.pins.length) reasons.push('dup_pin_nums')
    if (fsList.length === 1 && fsList[0].pads.length !== nums.size) reasons.push(`pad_cnt:${fsList[0].pads.length}!=${nums.size}`)
    if (fsList.length === 1) {
      const missingPads = fsList[0].pads.filter(pd => !nums.has(String(pd.number))).map(pd => String(pd.number))
      if (missingPads.length) reasons.push(`unmatched_pads:${missingPads.join(',')}`)
    }
    const badPins = []
    for (const pin of c.pins) {
      const rows = checks.get(`${c.designator}.${pin.number}`) || []
      if (rows.length !== 1) badPins.push({ pin: pin.number, issue: `checks_len:${rows.length}` })
      else {
        const r = rows[0]
        if (['block', 'priority', 'unmarked'].includes(r.electrical?.kind)) {
          badPins.push({ pin: pin.number, issue: `elec:${r.electrical.kind}`, detail: r.electrical })
        }
        if (!['match', 'short_endpoints', 'same_endpoints', 'unassigned'].includes(r.state)) {
          badPins.push({ pin: pin.number, issue: `state:${r.state}` })
        }
      }
    }
    if (badPins.length) reasons.push(`bad_pins:${badPins.length}`)

    const partReasons = []
    if (!/^C[1-9]\d*$/.test(c.lcscPart || '')) partReasons.push(`bad_lcsc:${c.lcscPart || 'EMPTY'}`)
    if (!c.name) partReasons.push('missing_name')
    if (!c.footprint) partReasons.push('missing_footprint')
    const conflict = partConflict(c)
    if (conflict) partReasons.push(`partConflict:${JSON.stringify(conflict)}`)

    if (reasons.length || partReasons.length) {
      compIssues.push({
        designator: c.designator,
        name: c.name,
        lcscPart: c.lcscPart || '',
        footprint: c.footprint || '',
        mappingReasons: reasons,
        badPins: badPins.slice(0, 10),
        partReasons,
      })
    }
  }
}

// Also compute exact network-level rejection breakdown using r21z_qualify_networks rules
const aliases = new Map(), unsafe = new Set(), ends = []
for (const page of v.pages) {
  for (const b of page.shorts) {
    const names = b.pins.map(p => p.net)
    if (!names.every(Boolean)) { names.forEach(n => unsafe.add(n)); continue }
    const merged = new Set(names.flatMap(n => aliases.get(n) || [n]))
    for (const n of merged) aliases.set(n, [...merged].sort())
  }
  for (const c of page.components) for (const p of c.pins) {
    if (!p.net && !p.wireGroup) continue
    ends.push({ page, c, p, id: `${c.designator}.${p.number}` })
  }
}
const groups = by(ends, e => JSON.stringify(e.p.net ? ['net', ...(aliases.get(e.p.net) || [e.p.net])] : ['local', e.page.source.page, e.p.wireGroup]))
const netRejects = { single_device: [], source: [], mapping: [], part: [], raw_pads: [], endpoints: [] }
const badMapSet = new Set(compIssues.filter(x => x.mappingReasons.length).map(x => x.designator))
const badPartSet = new Set(compIssues.filter(x => x.partReasons.length).map(x => x.designator))
const raw = by(v.raw, p => p.net)
const actual = by(v.physical.flatMap(f => f.pads.filter(p => p.net).map(p => ({ id: `${f.designator}.${p.number}`, net: p.net }))), p => p.net)
let accepted = 0, acceptedEp = 0
for (const group of groups.values()) {
  const gname = group[0].p.net || `local:${group[0].p.wireGroup}`
  const refs = [...new Set(group.map(e => e.c.designator))].sort()
  if (group.length < 2 || refs.length < 2) { netRejects.single_device.push({ net: gname, refs }); continue }
  if (group.some(e => e.page.problems.some(q => !q.ref || q.ref === e.c.designator) || unsafe.has(e.p.net) || !e.p.wireGroup || /^NC\.?$/i.test(e.p.name) || e.p.type === 'NC')) {
    netRejects.source.push({ net: gname, refs }); continue
  }
  const mapHit = refs.filter(r => badMapSet.has(r))
  if (mapHit.length) { netRejects.mapping.push({ net: gname, refs, badMapping: mapHit }); continue }
  const partHit = refs.filter(r => badPartSet.has(r))
  if (partHit.length) { netRejects.part.push({ net: gname, refs, badPart: partHit }); continue }
  const ids = new Set(group.map(e => e.id))
  const pnet = checks.get(group[0].id)[0].padNets[0]
  const rawG = raw.get(pnet)
  if (!rawG || rawG.length !== ids.size || !rawG.every(p => ids.has(p.id))) { netRejects.raw_pads.push({ net: gname, refs }); continue }
  const pads = actual.get(pnet)
  if (!pnet || pads?.length !== ids.size || !pads.every(p => ids.has(p.id))) { netRejects.endpoints.push({ net: gname, refs }); continue }
  accepted++; acceptedEp += ids.size
}

const out = {
  boardId: 'epro_56efb4a11fdb',
  retired: true,
  note: 'Permanently retired from blind testing; diagnosis and regression only.',
  sourceHash: sha,
  rawStats: {
    pages: v.pages.length,
    components: v.pages.reduce((s, p) => s + p.components.length, 0),
    physicalFootprints: v.physical.length,
    totalGroups: groups.size,
    acceptedNets: accepted,
    acceptedEndpoints: acceptedEp,
  },
  rejectionCounts: Object.fromEntries(Object.entries(netRejects).map(([k, arr]) => [k, arr.length])),
  mappingBadComponents: compIssues.filter(x => x.mappingReasons.length),
  partBadComponents: compIssues.filter(x => x.partReasons.length),
  partRejectedNets: netRejects.part,
  mappingRejectedNetsSample: netRejects.mapping.slice(0, 15),
}
fs.writeFileSync('.cache/r21z/2301-diagnosis-full.json', JSON.stringify(out, null, 2))
console.log('SAVED 2301-diagnosis-full.json')
console.log('REJECT_COUNTS:', JSON.stringify(out.rejectionCounts))
console.log('MAPPING_BAD_COMPS:', out.mappingBadComponents.map(x => `${x.designator}(${x.name}):${x.mappingReasons.join('|')}`))
console.log('PART_BAD_COMPS:', out.partBadComponents.map(x => `${x.designator}(${x.name},${x.lcscPart}):${x.partReasons.join('|')}`))
console.log('PART_REJECTED_NETS:', out.partRejectedNets)

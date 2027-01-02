import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import JSZip from 'jszip'
import {archiveViews as oldViews} from './archive-views.mjs'
import {archiveViews as newViews} from './r21z_archive_views.mjs'

const read = p => JSON.parse(fs.readFileSync(p, 'utf8'))

async function compareBoard(label, zipPath, designPath) {
  const buf = fs.readFileSync(zipPath)
  const sha = crypto.createHash('sha256').update(buf).digest('hex')
  const zip = await JSZip.loadAsync(buf)
  const design = read(designPath)
  if (!Array.isArray(design.hierarchy)) return null
  const vOld = await oldViews(zip, design, true)
  const vNew = await newViews(zip, design, true)
  const strip = views => views.map(v => ({
    pcbId: v.pcbId,
    physical: v.physical,
    raw: v.raw,
  }))
  const oldJson = JSON.stringify(strip(vOld))
  const newJson = JSON.stringify(strip(vNew))
  const diff = oldJson !== newJson
  return {
    label,
    designPath,
    sha256: sha,
    old_views: vOld.length,
    new_views: vNew.length,
    old_physical: vOld.reduce((n, v) => n + v.physical.length, 0),
    new_physical: vNew.reduce((n, v) => n + v.physical.length, 0),
    old_raw: vOld.reduce((n, v) => n + v.raw.length, 0),
    new_raw: vNew.reduce((n, v) => n + v.raw.length, 0),
    skipped_blank_pad_net: vNew.reduce((n, v) => n + (v.skippedBlankPadNet || 0), 0),
    identical: !diff,
  }
}

const out = { historical: [], b2301: null }

// Check ALL cached runs that contain scoped designs with hierarchy arrays
const sources = read('.cache/pcb-ml/local-sources.json').sources
const manifest = fs.readFileSync('.cache/takeover-clean-final/manifest.jsonl', 'utf8')
  .trim().split(/\r?\n/).map(JSON.parse)
const histDirs = [
  '.cache/r21-final-train/',
  '.cache/r21-final/',
  '.cache/r21-v2/',
  '.cache/r21-scoped/',
  '.cache/r21-hier/',
]
for (const d of fs.readdirSync('.cache')) {
  if (/^r21-blind\d+$/.test(d) && d !== 'r21-blind2301') histDirs.push('.cache/' + d + '/')
}
const picked = new Set()
for (const d of histDirs) {
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) continue
  const isBlind = /^.cache\/r21-blind\d+\/$/.test(d)
  const inDir = isBlind ? d.replace(/\/$/, '-input/') : null
  const bSources = isBlind && fs.existsSync(inDir + 'sources.json') ? read(inDir + 'sources.json').sources : sources
  const bManifest = isBlind && fs.existsSync(inDir + 'manifest.jsonl')
    ? fs.readFileSync(inDir + 'manifest.jsonl', 'utf8').trim().split(/\r?\n/).map(JSON.parse)
    : manifest
  for (const f of fs.readdirSync(d)) {
    if (!/^epro_[a-f0-9]{12}\.json$/.test(f)) continue
    const boardId = f.replace('.json', '')
    if (picked.has(boardId)) continue
    const m = bManifest.find(x => x.boardId === boardId)
    if (!m) continue
    const src = bSources.find(s => path.basename(s.sourcePath) === m.fileName && fs.existsSync(s.sourcePath))
    if (!src) continue
    const res = await compareBoard(boardId, src.sourcePath, d + f)
    if (!res) continue
    picked.add(boardId)
    out.historical.push(res)
    if (out.historical.length >= 12) break
  }
  if (out.historical.length >= 12) break
}

// Check 2301 BEFORE vs AFTER
const b2301In = '.cache/r21-blind2301-input/'
const b2301Run = '.cache/r21-blind2301/'
if (fs.existsSync(b2301In + 'sources.json') && fs.existsSync(b2301Run + 'summary.json')) {
  const s2301 = read(b2301Run + 'summary.json')[0]
  const src2301 = read(b2301In + 'sources.json').sources[0]
  out.b2301 = await compareBoard(s2301.boardId, src2301.sourcePath, b2301Run + s2301.boardId + '.json')
}

fs.mkdirSync('.cache/r21z', { recursive: true })
fs.writeFileSync('.cache/r21z/z01-fix-verify.json', JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))

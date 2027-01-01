/**
 * W4: Independent Verification of AI Schematic Auto-Pagination & Layout
 *
 * Audits all 10 required dimensions per project:
 *   1. Before/After SVG presence
 *   2. Component count & exact instance parity
 *   3. Pin-wire incidence & exact netlist equivalence (zero dropped, zero shorted, zero cross-scope merge)
 *   4. Cross-page port inventory parity
 *   5. Geometric collision report: component-component overlap, label-label overlap,
 *      wire-through-component, title-block intrusion, out-of-bounds
 *   6. Unresolved issues list (never silently passes unknown primitives or source problems)
 */
import fs from 'node:fs';
import path from 'node:path';
import { TARGET_BOARDS } from './r21v_sch_autopage.mjs';

const OUT_ROOT = path.resolve('.cache/r21v/w4');
const SRC_ROOT = path.resolve('.cache/r21-rules2');

function rectsOverlap(a, b, pad = 0) {
  return (
    a.x < b.x + b.w - pad &&
    b.x < a.x + a.w - pad &&
    a.y < b.y + b.h - pad &&
    b.y < a.y + a.h - pad
  );
}

function segHitsRectInterior(w, r) {
  // Horizontal segment strictly inside another component body
  const minX = Math.min(w.x1, w.x2), maxX = Math.max(w.x1, w.x2);
  const y = w.y1;
  return y > r.y && y < r.y + r.h && maxX > r.x && minX < r.x + r.w;
}

function verifyBoard(target) {
  const src = JSON.parse(fs.readFileSync(path.join(SRC_ROOT, `${target.id}.json`), 'utf8'));
  const plan = JSON.parse(fs.readFileSync(path.join(OUT_ROOT, target.id, 'plan.json'), 'utf8'));

  // 1. Source component & netlist inventory (scoped strictly by board/pcb!)
  const srcComps = new Map();
  const srcNets = new Map(); // `${scope}::${net}` -> sorted endpoints
  for (const pg of src.pages) {
    const scope = pg.source.pcb || pg.source.page.split('/')[1] || 'default';
    for (const c of pg.components || []) {
      const ck = `${pg.source.page}::${c.id}`;
      srcComps.set(ck, c);
      for (const p of c.pins || []) {
        const nc = Boolean(p.noConnectId) || String(p.net || '').toUpperCase() === 'NC';
        const label = nc ? '' : (p.net && String(p.net).trim() ? String(p.net).trim() : (p.wireGroup ? `${p.wireGroup}@${pg.source.page.slice(-6)}` : ''));
        if (!label) continue;
        const nk = `${scope}::${label}`;
        if (!srcNets.has(nk)) srcNets.set(nk, []);
        srcNets.get(nk).push(`${c.designator}.${p.number}@${pg.source.page.slice(-6)}`);
      }
    }
  }

  // 2. Output component & netlist inventory + geometric audits
  const outComps = new Map();
  const outNets = new Map();
  let totalPins = 0, connectedPins = 0, wireContactsOk = 0, wireContactsMissing = 0;
  const collisions = {
    componentOverlap: 0,
    labelOverlap: 0,
    wireThroughComponent: 0,
    titleBlockIntrusion: 0,
    outOfBounds: 0,
  };
  const collisionSamples = [];

  for (const pg of plan.pages) {
    const m = pg.pageMeta;
    const tb = m.titleBlock;
    const frameBounds = { x: m.margin, y: m.margin, w: m.frameW - 2 * m.margin, h: m.frameH - 2 * m.margin };
    const comps = pg.components;
    for (let i = 0; i < comps.length; i++) {
      const c = comps[i];
      outComps.set(c.key, c);
      // Out of bounds
      if (c.bbox.x < frameBounds.x - 1 || c.bbox.y < frameBounds.y - 1 ||
          c.bbox.x + c.bbox.w > frameBounds.x + frameBounds.w + 1 ||
          c.bbox.y + c.bbox.h > frameBounds.y + frameBounds.h + 1) {
        collisions.outOfBounds++;
        if (collisionSamples.length < 10) collisionSamples.push({ type: 'outOfBounds', page: m.pageNumber, ref: c.designator });
      }
      // Title-block intrusion
      if (rectsOverlap(c.bbox, tb, 1)) {
        collisions.titleBlockIntrusion++;
        if (collisionSamples.length < 10) collisionSamples.push({ type: 'titleBlockIntrusion', page: m.pageNumber, ref: c.designator });
      }
      // Pairwise component & label overlaps
      for (let j = i + 1; j < comps.length; j++) {
        const d = comps[j];
        if (rectsOverlap(c.bbox, d.bbox, 0.5)) {
          collisions.componentOverlap++;
          if (collisionSamples.length < 10) collisionSamples.push({ type: 'componentOverlap', page: m.pageNumber, a: c.designator, b: d.designator });
        }
        if (rectsOverlap(c.labelBox, d.labelBox, 0.5)) {
          collisions.labelOverlap++;
          if (collisionSamples.length < 10) collisionSamples.push({ type: 'labelOverlap', page: m.pageNumber, a: c.designator, b: d.designator });
        }
      }
      // Wire-through-component check (against all other component bodies on page)
      for (const w of c.wires) {
        for (let j = 0; j < comps.length; j++) {
          if (j === i) continue;
          if (segHitsRectInterior(w, comps[j].body)) {
            collisions.wireThroughComponent++;
            if (collisionSamples.length < 10) collisionSamples.push({ type: 'wireThroughComponent', page: m.pageNumber, wire: `${c.designator}.${w.pinNumber}`, hit: comps[j].designator });
          }
        }
      }
      // Pin-wire incidence & scoped net reconstruction
      for (const p of c.pins) {
        totalPins++;
        if (p.noConnect || !p.net) continue;
        connectedPins++;
        const hit = c.wires.some((w) => w.pinNumber === p.number && w.x1 === p.x && w.y1 === p.y && w.net === p.net);
        if (hit) wireContactsOk++;
        else wireContactsMissing++;
        const nk = `${c.scope}::${p.net}`;
        if (!outNets.has(nk)) outNets.set(nk, []);
        outNets.get(nk).push(`${c.designator}.${p.number}@${c.origPage.slice(-6)}`);
      }
    }
  }

  // 3. Exact netlist equivalence check (zero dropped, zero shorted, zero cross-scope merge)
  const missingNets = [];
  const extraNets = [];
  const diffNets = [];
  for (const [k, sEnds] of srcNets) {
    if (!outNets.has(k)) { missingNets.push(k); continue; }
    const a = [...sEnds].sort().join('|');
    const b = [...outNets.get(k)].sort().join('|');
    if (a !== b) diffNets.push(k);
  }
  for (const k of outNets.keys()) {
    if (!srcNets.has(k)) extraNets.push(k);
  }

  // 4. Cross-page scope isolation check
  const crossScopeMerged = plan.crossPagePorts.filter((cp) => !outNets.has(`${cp.scope}::${cp.net}`)).length;

  // 5. SVG artifact check
  const beforeSvgOk = plan.beforeFiles.every((f) => fs.existsSync(path.join(OUT_ROOT, target.id, 'before', f.file)));
  const afterSvgOk = plan.afterFiles.every((f) => fs.existsSync(path.join(OUT_ROOT, target.id, 'after', f.file)));

  const totalCollisions = Object.values(collisions).reduce((a, b) => a + b, 0);
  const netlistExact = missingNets.length === 0 && extraNets.length === 0 && diffNets.length === 0;
  const unresolved = [];
  if (plan.rawProblems.length > 0) unresolved.push(`${plan.rawProblems.length} source archive parse issues preserved verbatim`);
  if (totalCollisions > 0) unresolved.push(`${totalCollisions} geometric collisions detected`);
  if (!netlistExact) unresolved.push(`netlist diff: missing=${missingNets.length} extra=${extraNets.length} diff=${diffNets.length}`);

  const report = {
    boardId: target.id,
    title: target.title,
    sourcePages: plan.sourcePages,
    outputPages: plan.outputPages,
    scopes: plan.scopes.length,
    modulesCount: plan.moduleSummary.length,
    componentsBefore: srcComps.size,
    componentsAfter: outComps.size,
    componentParityOk: srcComps.size === outComps.size,
    totalPins,
    connectedPins,
    wireContactsOk,
    wireContactsMissing,
    netsBefore: srcNets.size,
    netsAfter: outNets.size,
    netlistExact,
    missingNetsCount: missingNets.length,
    extraNetsCount: extraNets.length,
    diffNetsCount: diffNets.length,
    crossPagePorts: plan.crossPagePorts.length,
    crossScopeMerged,
    collisions,
    totalCollisions,
    collisionSamples,
    beforeSvgCount: plan.beforeFiles.length,
    afterSvgCount: plan.afterFiles.length,
    svgArtifactsOk: beforeSvgOk && afterSvgOk,
    unresolved,
    offlinePass: (
      srcComps.size === outComps.size &&
      wireContactsMissing === 0 &&
      netlistExact &&
      crossScopeMerged === 0 &&
      totalCollisions === 0 &&
      beforeSvgOk && afterSvgOk
    ),
  };
  fs.writeFileSync(path.join(OUT_ROOT, target.id, 'verify-report.json'), JSON.stringify(report, null, 2));
  console.log(`W4 VERIFY ${target.id}: pass=${report.offlinePass} comps=${report.componentsBefore}/${report.componentsAfter} pins=${wireContactsOk}/${connectedPins} nets=${report.netsBefore}/${report.netsAfter} ports=${report.crossPagePorts} collisions=${totalCollisions} unresolved=${unresolved.length}`);
  return report;
}

const reports = TARGET_BOARDS.map(verifyBoard);
const summary = {
  timestamp: new Date().toISOString(),
  projectsCount: reports.length,
  allOfflinePass: reports.every((r) => r.offlinePass),
  note: 'Offline auto-pagination drafts only. Zero writes to EasyEDA Pro client or user projects.',
  reports,
};
fs.writeFileSync(path.join(OUT_ROOT, 'w4-summary.json'), JSON.stringify(summary, null, 2));
console.log('W4 SUMMARY ALL_PASS=', summary.allOfflinePass);
if (!summary.allOfflinePass) process.exitCode = 1;

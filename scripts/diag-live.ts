/**
 * End-to-end check of the CURRENT capture script (no server involved):
 * editor → raw capture → EdaProject, then prints geometry ranges so we can see
 * whether PCB coordinates land inside the 0..boardW / 0..boardH box.
 *
 *   npx tsx scripts/diag-live.ts
 */
import { invokeScript } from '../mcp/lceda-core.mjs';
import { LCEDA_CAPTURE_SCRIPT, buildProjectFromCapture, assessCaptureReadiness } from '../src/lib/lcedaLiveCapture';

function finiteRange(values: number[]): string {
  const f = values.filter((n) => Number.isFinite(n));
  if (!f.length) return 'none';
  return `${Math.min(...f).toFixed(2)} .. ${Math.max(...f).toFixed(2)}`;
}

const invoked: any = await invokeScript(LCEDA_CAPTURE_SCRIPT, { timeoutMs: 180_000 });
if (!invoked.ok) {
  console.error('invoke failed', JSON.stringify(invoked).slice(0, 2000));
  process.exit(1);
}
const raw = invoked.value as any;
const built = buildProjectFromCapture(raw);
const p = built.project;

console.log('--- raw ---');
console.log('sch.components', raw.schematic?.components?.length);
console.log('sch.wires', raw.schematic?.wires?.length);
console.log('netlist bytes', raw.netlist?.length ?? 0);
console.log('pcb.components', raw.pcb?.components?.length);
console.log('pcb.lines', raw.pcb?.lines?.length);
console.log('pcb.board', raw.pcb?.board);
console.log('warnings', raw.warnings);

console.log('\n--- built ---');
console.log('board', p.board);
console.log('sch', p.schematic.components.length, 'comp /', p.schematic.wires.length, 'wires');
console.log('pcb', p.pcb.footprints.length, 'fp /', p.pcb.tracks.length, 'trk /', p.pcb.vias.length, 'via /', p.pcb.zones.length, 'zone');

const fpX = p.pcb.footprints.map((f) => f.x);
const fpY = p.pcb.footprints.map((f) => f.y);
const padX: number[] = [];
const padY: number[] = [];
for (const f of p.pcb.footprints) {
  for (const d of f.pads) {
    padX.push(d.x);
    padY.push(d.y);
  }
}
const trkX: number[] = [];
const trkY: number[] = [];
for (const t of p.pcb.tracks) {
  for (const q of t.points) {
    trkX.push(q.x);
    trkY.push(q.y);
  }
}
const schX = p.schematic.components.map((c) => c.x);
const schY = p.schematic.components.map((c) => c.y);
const wireX: number[] = [];
const wireY: number[] = [];
for (const w of p.schematic.wires) {
  for (const q of w.points) {
    wireX.push(q.x);
    wireY.push(q.y);
  }
}

console.log('fp  x', finiteRange(fpX), '| y', finiteRange(fpY));
console.log('pad x', finiteRange(padX), '| y', finiteRange(padY));
console.log('trk x', finiteRange(trkX), '| y', finiteRange(trkY));
console.log('sch x', finiteRange(schX), '| y', finiteRange(schY));
console.log('wir x', finiteRange(wireX), '| y', finiteRange(wireY));
console.log('sample fp', p.pcb.footprints.slice(0, 3).map((f) => ({ d: f.designator, x: f.x, y: f.y, w: f.width, h: f.height, pads: f.pads.length })));
console.log('sample sch', p.schematic.components.slice(0, 2).map((c) => ({ d: c.designator, x: c.x, y: c.y, v: c.value, fp: c.footprint })));
console.log('\ndiagnostics', JSON.stringify({ ...built.diagnostics, warnings: built.diagnostics.warnings.slice(0, 12) }, null, 2));
console.log('readiness', assessCaptureReadiness(built));

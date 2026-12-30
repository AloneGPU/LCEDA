import type { CustomSkillProfile, EdaProject } from '../types/eda';
import { runCoDesignAudit } from './edaAnalyzer';
import { checkPcbConnectivity } from './pcbConnectivity';
import { distToSegment, isPointInPolygon } from './autoLayoutEngine';
import { routePcb } from './pcbRouter';

/** Retry disconnected nets in a newly generated draft, never on a captured board. */
export function refineDraftRouting(project: EdaProject, skill?: CustomSkillProfile | null): EdaProject {
  if (project.sourceFormat !== 'ai-generated' || project.capture || project.board.layers !== 2 ||
      project.pcb.customPads?.length || project.pcb.footprints.length > 80) return project;
  let current = project;
  const gaps = checkPcbConnectivity(project.pcb).gaps;
  const style = new Set(['DFM-STUB-01', 'DFM-DIAG-01', 'DFM-RIGHT-01', 'DFM-TEE-01']);
  const audit = (p: EdaProject) => runCoDesignAudit(p, skill);
  let previous = audit(project);
  const nets = new Set([...gaps.map(g => g.net), ...previous.filter(f => style.has(f.code)).flatMap(f => f.affectedNets ?? [])]);
  const retry = [...nets].map(net => ({net})).filter(g => !project.pcb.zones.some(z => z.net === g.net) &&
    !/^(GND|AGND|PGND|VSS|USB|OSC|XTAL|ANT|RF)/i.test(g.net)).slice(0, 4);
  const errors = (findings: typeof previous) => findings.filter(f => f.severity === 'error');
  for (const { net } of retry) {
    const obstacles = {
      tracks: current.pcb.tracks.filter(t => t.net !== net),
      vias: current.pcb.vias.filter(v => v.net !== net),
    };
    const minTraceMm = current.pcb.tracks.reduce((w, t) =>
      t.net === net ? Math.max(w, t.widthMm) : w, current.board.minTraceMm);
    try {
      const candidate = routePcb({
        board: { ...current.board, minTraceMm },
        footprints: current.pcb.footprints,
        obstacles, onlyNet: net,
      });
      if (candidate.connectivity.openConnections || !candidate.tracks.length) continue;
      const pcb = {
        ...current.pcb,
        tracks: [...obstacles.tracks, ...candidate.tracks.map(t => ({ ...t, id: 'retry-' + net + '-' + t.id }))],
        vias: [...obstacles.vias, ...candidate.vias.map(v => ({ ...v, id: 'retry-' + net + '-' + v.id }))],
      };
      // Check original pad identities, not the router's subset. Keep the old
      // geometry if this would trade one electrical fault for another.
      if (checkPcbConnectivity(pcb).gaps.some(g => g.net === net)) continue;
      const next = { ...current, pcb };
      const remaining = audit(next);
      const beforeErrors = errors(previous), afterErrors = errors(remaining);
      if (afterErrors.some(f => !beforeErrors.some(old => old.id === f.id && old.code === f.code && old.title === f.title))) continue;
      if (afterErrors.length >= beforeErrors.length &&
          (remaining.length >= previous.length || remaining.some(f => !previous.some(old =>
            old.code === f.code && old.affectedNets?.join() === f.affectedNets?.join())))) continue;
      current = next;
      previous = remaining;
    } catch {
      // Unsupported geometry or exhausted grid budget: report original gaps.
      continue;
    }
  }
  if (!previous.some(f => f.code === 'SI-GUARD-01')) return current;
  const next = supplementCrystalGround(current);
  const findings = audit(next);
  return findings.length < previous.length && findings.every(f => previous.some(old =>
    old.code === f.code && old.id === f.id && old.severity === f.severity)) ? next : current;
}

// Add ground stitching only to declared bottom ground zones of a new local
// board. Never infer a plane connection from geometry alone.
function supplementCrystalGround(project: EdaProject): EdaProject {
  const { board, pcb } = project;
  const outline = board.outline;
  if (!outline?.length || !pcb.zones.some(z => z.layer === 'BOTTOM' && z.net === 'GND')) return project;
  const vias = [...pcb.vias];
  const drill = Math.max(0.3, board.minDrillMm);
  const radius = drill / 2 + 0.15;
  const clearance = radius + Math.max(0.16, board.minSpaceMm);
  const distance = (a: {x:number;y:number}, b: {x:number;y:number}) => Math.hypot(a.x - b.x, a.y - b.y);
  for (const fp of pcb.footprints.filter(f => /^(Y|X|XTAL)\d/i.test(f.designator))) {
    const ring = (p: {x:number;y:number}) => Math.hypot(
      Math.max(0, Math.abs(p.x - fp.x) - fp.width / 2),
      Math.max(0, Math.abs(p.y - fp.y) - fp.height / 2));
    const ground = vias.filter(v => v.net === 'GND' && ring(v) <= 2.54);
    const nearest = (v: typeof ground[number]) => Math.min(...ground.filter(o => o !== v).map(o => distance(v, o)));
    for (let i = 0; i < 16; i++) {
      const isolated = ground.find(v => nearest(v) > 2.54);
      if (!isolated && ground.length >= 8) break;
      let best: {x:number;y:number} | undefined, bestScore = -Infinity;
      for (let offset = 0.5; offset <= 2.54; offset += 0.1) for (let j = 0; j < 360; j++) {
        const angle = j * Math.PI / 180;
        const p = { x: +(fp.x + (fp.width / 2 + offset) * Math.cos(angle)).toFixed(3),
          y: +(fp.y + (fp.height / 2 + offset) * Math.sin(angle)).toFixed(3) };
        if (ring(p) > 2.54 || ring(p) < clearance || (isolated && distance(p, isolated) > 2.54)) continue;
        if (!pcb.zones.some(z => z.layer === 'BOTTOM' && z.net === 'GND' &&
          p.x >= z.x + radius && p.x <= z.x + z.width - radius && p.y >= z.y + radius && p.y <= z.y + z.height - radius)) continue;
        if (!isPointInPolygon(p, outline) || outline.some((a,k) => distToSegment(p,a,outline[(k+1)%outline.length]) < radius+0.5)) continue;
        if (vias.some(v => distance(p,v) < Math.max(1.27, clearance + v.outerMm / 2))) continue;
        if (pcb.footprints.some(f => f.pads.some(pad =>
          Math.abs(f.x + pad.x - p.x) < pad.width / 2 + clearance &&
          Math.abs(f.y + pad.y - p.y) < pad.height / 2 + clearance))) continue;
        if (pcb.tracks.some(t => t.points.slice(1).some((q,k) => distToSegment(p,t.points[k],q) < clearance + t.widthMm/2))) continue;
        const score = Math.min(2.54, ...ground.map(g => distance(p,g)));
        if (score > bestScore) { bestScore = score; best = p; }
      }
      if (!best) break;
      const via = { ...best, id: 'stitch-' + fp.designator + '-' + i, net: 'GND', drillMm: drill, outerMm: radius*2 };
      vias.push(via);
      ground.push(via);
    }
  }
  return { ...project, pcb: { ...pcb, vias } };
}

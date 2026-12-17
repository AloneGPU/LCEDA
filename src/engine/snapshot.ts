/**
 * Project snapshots.
 *
 * A snapshot is the full captured project, hashed, on disk. It exists so that
 * "what did the AI change" and "what did the board look like before this run"
 * have answers after the editor has already moved on.
 *
 * Important honesty note: 嘉立创 EDA exposes no "restore this captured state"
 * API. A snapshot therefore cannot rewind the board by itself — rollback comes
 * from the editor command group (transactional apply) plus the `before` values
 * recorded per operation. Snapshots give forensics and diffing, not undo.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ENGINE_DIR, ensureDir, hashOf, writeJson } from './store';
import type { EdaProject } from '../types/eda';

export interface SnapshotSummary {
  footprints: number;
  tracks: number;
  vias: number;
  zones: number;
  components: number;
  nets: number;
}

export interface SnapshotMeta {
  id: string;
  projectId: string;
  version: string;
  hash: string;
  createdAt: string;
  createdBy: string;
  reason: string;
  summary: SnapshotSummary;
  bytes: number;
  file: string;
}

const snapDir = () => path.join(ENGINE_DIR, 'snapshots');
const projDir = (projectId: string) => path.join(snapDir(), safe(projectId));
const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');

export function summarize(project: EdaProject): SnapshotSummary {
  const nets = new Set<string>();
  for (const t of project.pcb?.tracks ?? []) if (t.net) nets.add(t.net.toUpperCase());
  for (const z of project.pcb?.zones ?? []) if (z.net) nets.add(z.net.toUpperCase());
  for (const f of project.pcb?.footprints ?? []) {
    for (const pad of f.pads ?? []) if (pad.net) nets.add(pad.net.toUpperCase());
  }
  return {
    footprints: project.pcb?.footprints?.length ?? 0,
    tracks: project.pcb?.tracks?.length ?? 0,
    vias: project.pcb?.vias?.length ?? 0,
    zones: project.pcb?.zones?.length ?? 0,
    components: project.schematic?.components?.length ?? 0,
    nets: nets.size,
  };
}

export function versionOf(project: EdaProject): string {
  return hashOf({ board: project.board, pcb: project.pcb, schematic: project.schematic });
}

export async function saveSnapshot(
  project: EdaProject,
  opts: { createdBy?: string; reason?: string; projectId?: string } = {}
): Promise<SnapshotMeta> {
  const projectId = opts.projectId ?? project.id;
  const dir = projDir(projectId);
  await ensureDir(dir);
  const id = `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const version = versionOf(project);
  const payload = JSON.stringify(project);
  const file = path.join(dir, `${id}.json`);
  await fs.writeFile(file, payload, 'utf8');

  const meta: SnapshotMeta = {
    id,
    projectId,
    version,
    hash: hashOf(JSON.parse(payload)),
    createdAt: new Date().toISOString(),
    createdBy: opts.createdBy ?? 'system',
    reason: opts.reason ?? '',
    summary: summarize(project),
    bytes: Buffer.byteLength(payload, 'utf8'),
    file,
  };

  const indexPath = path.join(dir, 'index.json');
  let index: SnapshotMeta[] = [];
  try {
    index = JSON.parse(await fs.readFile(indexPath, 'utf8')) as SnapshotMeta[];
  } catch {
    index = [];
  }
  index.push(meta);
  // Keep the index bounded: snapshots are huge, the last 100 is plenty.
  if (index.length > 100) index = index.slice(-100);
  await writeJson(path.relative(ENGINE_DIR, indexPath), index);
  return meta;
}

export async function listSnapshots(projectId: string, limit = 20): Promise<SnapshotMeta[]> {
  try {
    const raw = await fs.readFile(path.join(projDir(projectId), 'index.json'), 'utf8');
    const all = JSON.parse(raw) as SnapshotMeta[];
    return all.slice(-limit).reverse();
  } catch {
    return [];
  }
}

export async function loadSnapshot(
  projectId: string,
  id: string
): Promise<{ meta: SnapshotMeta; project: EdaProject; integrityOk: boolean } | null> {
  const all = await listSnapshots(projectId, 200);
  const meta = all.find((m) => m.id === id);
  if (!meta) return null;
  try {
    const project = JSON.parse(await fs.readFile(meta.file, 'utf8')) as EdaProject;
    return { meta, project, integrityOk: hashOf(project) === meta.hash };
  } catch {
    return null;
  }
}

export interface ProjectDiff {
  from: string;
  to: string;
  counts: Array<{ field: keyof SnapshotSummary; before: number; after: number; delta: number }>;
  addedDesignators: string[];
  removedDesignators: string[];
  netWidthChanges: Array<{ net: string; beforeMm: number; afterMm: number }>;
  changed: boolean;
  empty: boolean;
}

const designators = (p: EdaProject) =>
  new Set((p.pcb?.footprints ?? []).map((f) => (f.designator ?? '').toUpperCase()).filter(Boolean));

const minWidthByNet = (p: EdaProject) => {
  const map = new Map<string, number>();
  for (const t of p.pcb?.tracks ?? []) {
    if (!t.net || !Number.isFinite(t.widthMm)) continue;
    const k = t.net.toUpperCase();
    const cur = map.get(k);
    if (cur === undefined || t.widthMm < cur) map.set(k, t.widthMm);
  }
  return map;
};

export function diffProjects(before: EdaProject, after: EdaProject): ProjectDiff {
  const b = summarize(before);
  const a = summarize(after);
  const beforeDes = designators(before);
  const afterDes = designators(after);
  const added = [...afterDes].filter((d) => !beforeDes.has(d));
  const removed = [...beforeDes].filter((d) => !afterDes.has(d));

  const bw = minWidthByNet(before);
  const aw = minWidthByNet(after);
  const netWidthChanges: ProjectDiff['netWidthChanges'] = [];
  for (const [net, beforeMm] of bw) {
    const afterMm = aw.get(net);
    if (afterMm !== undefined && Math.abs(afterMm - beforeMm) > 1e-6) {
      netWidthChanges.push({ net, beforeMm, afterMm });
    }
  }

  const fields: Array<keyof SnapshotSummary> = ['footprints', 'tracks', 'vias', 'zones', 'components', 'nets'];
  const counts = fields.map((f) => ({ field: f, before: b[f], after: a[f], delta: a[f] - b[f] }));
  const changed =
    counts.some((c) => c.delta !== 0) || added.length > 0 || removed.length > 0 || netWidthChanges.length > 0;

  return {
    from: versionOf(before),
    to: versionOf(after),
    counts,
    addedDesignators: added,
    removedDesignators: removed,
    netWidthChanges,
    changed,
    empty: !changed,
  };
}

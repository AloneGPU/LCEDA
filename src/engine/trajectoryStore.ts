/**
 * Phase 5.1: Sanitized Verified-Run Trajectory Flywheel (`data/trajectories/verified-runs.jsonl`).
 *
 * Records ONLY verified engineering runs (e.g. clean ERC/DRC/0-overlap staged designs or
 * pre-tapeout passes) after recursively stripping all secrets/API keys/tokens so the
 * resulting JSONL corpus is safe for offline OpenAI Function-Calling SFT export.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkflowMode } from '../types/eda.ts';

export interface VerifiedTrajectoryStep {
  toolName: string;
  args: Record<string, unknown>;
  resultSummary: string;
  ok: boolean;
}

export interface VerifiedTrajectoryEntry {
  id: string;
  timestamp: string;
  source: 'staged_design' | 'pre_tapeout' | 'agent_run';
  workflowMode: WorkflowMode;
  prompt: string;
  boardSummary: {
    name?: string;
    widthMm?: number;
    heightMm?: number;
    layers?: number;
    components?: number;
    tracks?: number;
  };
  verification: {
    verified: boolean;
    evidence?: { documentId: string; revision: string; measuredAt: string; ratlines: number;
      ercReportId: string; drcReportId: string; signoffId: string };
    ercErrors: number;
    drcErrors: number;
    overlaps: number;
    layoutScore?: number;
    readinessLevel?: string;
  };
  steps: VerifiedTrajectoryStep[];
  finalReply?: string;
}

const SECRET_KEY_RX = /(?:api[-_]?key|authorization|bearer|token|secret|password|cookie|session[-_]?secret)/i;
const SECRET_VALUE_RX = /(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})/gi;

export function sanitizeForTrajectory<T>(input: T, depth = 0): T {
  if (depth > 8 || input === null || input === undefined) return input;
  if (typeof input === 'string') {
    return input.replace(SECRET_VALUE_RX, '[REDACTED]') as unknown as T;
  }
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeForTrajectory(item, depth + 1)) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_KEY_RX.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeForTrajectory(v, depth + 1);
      }
    }
    return out as T;
  }
  return input;
}

export function trajectoryFilePath(cwd = process.cwd()): string {
  return path.resolve(cwd, 'data', 'trajectories', 'verified-runs.jsonl');
}

/** Historic preview-only records remain on disk but never become supervised targets. */
export function hasReleaseEvidence(entry: Omit<VerifiedTrajectoryEntry, 'id' | 'timestamp'>): boolean {
  const v = entry?.verification;
  const e = v?.evidence;
  return entry?.source === 'pre_tapeout' && v?.verified === true && v.ercErrors === 0 &&
    v.drcErrors === 0 && v.overlaps === 0 && e?.ratlines === 0 &&
    [e.documentId, e.revision, e.ercReportId, e.drcReportId, e.signoffId].every(s => typeof s === 'string' && !!s.trim()) &&
    Number.isFinite(Date.parse(e.measuredAt)) && Array.isArray(entry.steps) && entry.steps.length > 0 &&
    entry.steps.every(step => step?.ok === true && !['schematic', 'placement'].includes(String(step.args?.stage)));
}

export async function recordVerifiedTrajectory(
  entry: Omit<VerifiedTrajectoryEntry, 'id' | 'timestamp'>,
  cwd = process.cwd()
): Promise<{ saved: boolean; filePath: string; id: string }> {
  const id = `traj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const filePath = trajectoryFilePath(cwd);
  if (!hasReleaseEvidence(entry)) {
    return { saved: false, filePath, id };
  }

  const sanitized = sanitizeForTrajectory<VerifiedTrajectoryEntry>({
    id,
    timestamp: new Date().toISOString(),
    ...entry,
  });

  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(sanitized)}\n`, 'utf8');
  return { saved: true, filePath, id };
}

export async function readVerifiedTrajectories(
  limit = 100,
  cwd = process.cwd()
): Promise<VerifiedTrajectoryEntry[]> {
  const filePath = trajectoryFilePath(cwd);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const slice = lines.slice(-Math.max(1, limit));
    const out: VerifiedTrajectoryEntry[] = [];
    for (const line of slice) {
      try {
        const entry = JSON.parse(line) as VerifiedTrajectoryEntry;
        if (hasReleaseEvidence(entry)) out.push(entry);
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

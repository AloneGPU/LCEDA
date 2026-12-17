/**
 * Durable FIFO async job queue for long-running EDA operations (CLI sync,
 * live capture, verified BOM/Gerber export, auto-convergence repairs).
 *
 * Uses concurrency=1 so editor-mutating EasyEDA Pro scripts never race on the
 * active document, while callers get an immediate `202 Accepted` job handle and
 * can poll progress / results without hitting HTTP request timeouts.
 */
import crypto from 'node:crypto';
import type { AgentTask, AgentTaskStatus, AgentTaskType } from '../domain/model.ts';
import { appendJsonl, readJson, writeJson } from './store.ts';

export type AsyncJobKind =
  | 'sync_project'
  | 'capture_live'
  | 'export_manufacture'
  | 'repair_apply'
  | 'custom_invoke';

export interface AsyncJobLogEntry {
  ts: string;
  step: string;
  detail?: string;
}

export interface AsyncJobRecord extends AgentTask {
  kind: AsyncJobKind;
  label: string;
  step: string;
  logs: AsyncJobLogEntry[];
  result?: unknown;
  startedAt?: string;
  finishedAt?: string;
}

export interface EnqueueJobContext {
  setProgress: (progressPct: number, step: string, detail?: string) => void;
  isCancelled: () => boolean;
}

export interface EnqueueJobInput {
  projectId: string;
  type: AgentTaskType;
  kind: AsyncJobKind;
  label: string;
  inputRef: string;
  runner: (ctx: EnqueueJobContext) => Promise<unknown>;
}

const JOBS_INDEX_FILE = 'jobs.json';
const JOBS_LOG_FILE = 'jobs.jsonl';
const MAX_STORED_JOBS = 100;

interface InternalQueueEntry {
  record: AsyncJobRecord;
  runner: EnqueueJobInput['runner'];
  cancelled: boolean;
}

const jobStore = new Map<string, AsyncJobRecord>();
const pendingQueue: InternalQueueEntry[] = [];
let loadedFromDisk = false;
let workerActive = false;
let persistChain: Promise<void> = Promise.resolve();

function schedulePersist(event?: { jobId: string; status: AgentTaskStatus; step: string }): void {
  persistChain = persistChain
    .then(async () => {
      const all = Array.from(jobStore.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_STORED_JOBS);
      await writeJson(JOBS_INDEX_FILE, { jobs: all });
      if (event) {
        await appendJsonl(JOBS_LOG_FILE, { ts: new Date().toISOString(), ...event });
      }
    })
    .catch(() => {
      /* best-effort durability */
    });
}

async function ensureLoaded(): Promise<void> {
  if (loadedFromDisk) return;
  loadedFromDisk = true;
  const saved = await readJson<{ jobs?: AsyncJobRecord[] }>(JOBS_INDEX_FILE);
  if (saved && Array.isArray(saved.jobs)) {
    for (const j of saved.jobs) {
      if (j && j.id && !jobStore.has(j.id)) {
        // Any job left 'running' or 'queued' from a previous server process is stale.
        const stale = j.status === 'running' || j.status === 'queued';
        jobStore.set(
          j.id,
          stale
            ? {
                ...j,
                status: 'failed',
                step: 'interrupted',
                error: '服务重启导致未完成任务中断',
                finishedAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              }
            : j
        );
      }
    }
  }
}

async function pumpQueue(): Promise<void> {
  if (workerActive) return;
  workerActive = true;
  try {
    while (pendingQueue.length > 0) {
      const item = pendingQueue.shift()!;
      const rec = item.record;
      if (item.cancelled || rec.status === 'cancelled') {
        continue;
      }

      const started = new Date().toISOString();
      rec.status = 'running';
      rec.progress = Math.max(5, rec.progress ?? 5);
      rec.step = 'running';
      rec.startedAt = started;
      rec.updatedAt = started;
      rec.logs.push({ ts: started, step: 'started', detail: rec.label });
      schedulePersist({ jobId: rec.id, status: rec.status, step: rec.step });

      const ctx: EnqueueJobContext = {
        setProgress: (progressPct: number, step: string, detail?: string) => {
          const ts = new Date().toISOString();
          rec.progress = Math.min(99, Math.max(0, Math.round(progressPct)));
          rec.step = step;
          rec.updatedAt = ts;
          rec.logs.push({ ts, step, ...(detail ? { detail } : {}) });
          if (rec.logs.length > 40) rec.logs = rec.logs.slice(-40);
          schedulePersist();
        },
        isCancelled: () => item.cancelled || rec.status === 'cancelled',
      };

      try {
        const result = await item.runner(ctx);
        const doneTs = new Date().toISOString();
        if (item.cancelled) {
          rec.status = 'cancelled';
          rec.step = 'cancelled';
          rec.finishedAt = doneTs;
          rec.updatedAt = doneTs;
        } else {
          rec.status = 'completed';
          rec.progress = 100;
          rec.step = 'completed';
          rec.result = result;
          rec.finishedAt = doneTs;
          rec.updatedAt = doneTs;
          rec.logs.push({ ts: doneTs, step: 'completed' });
        }
      } catch (err) {
        const failTs = new Date().toISOString();
        rec.status = 'failed';
        rec.step = 'failed';
        rec.error = err instanceof Error ? err.message : String(err);
        rec.finishedAt = failTs;
        rec.updatedAt = failTs;
        rec.logs.push({ ts: failTs, step: 'failed', detail: rec.error });
      }
      schedulePersist({ jobId: rec.id, status: rec.status, step: rec.step });
    }
  } finally {
    workerActive = false;
  }
}

export function enqueueJob(input: EnqueueJobInput): AsyncJobRecord {
  const now = new Date().toISOString();
  const id = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const record: AsyncJobRecord = {
    id,
    projectId: input.projectId || 'default',
    type: input.type,
    kind: input.kind,
    label: input.label,
    status: 'queued',
    inputRef: input.inputRef,
    progress: 0,
    step: 'queued',
    logs: [{ ts: now, step: 'queued', detail: input.label }],
    createdAt: now,
    updatedAt: now,
  };

  jobStore.set(id, record);
  pendingQueue.push({ record, runner: input.runner, cancelled: false });
  schedulePersist({ jobId: id, status: 'queued', step: 'queued' });
  void pumpQueue();
  return { ...record, logs: [...record.logs] };
}

export async function getJob(id: string): Promise<AsyncJobRecord | null> {
  await ensureLoaded();
  const rec = jobStore.get(id);
  return rec ? { ...rec, logs: [...rec.logs] } : null;
}

export async function listJobs(limit = 30): Promise<AsyncJobRecord[]> {
  await ensureLoaded();
  return Array.from(jobStore.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, Math.max(1, limit))
    .map((j) => ({ ...j, logs: [...j.logs] }));
}

export async function cancelJob(id: string): Promise<{ ok: boolean; job: AsyncJobRecord | null; reason?: string }> {
  await ensureLoaded();
  const rec = jobStore.get(id);
  if (!rec) return { ok: false, job: null, reason: 'Job not found' };
  if (rec.status !== 'queued') {
    return {
      ok: false,
      job: { ...rec, logs: [...rec.logs] },
      reason: `Cannot cancel job in status "${rec.status}"`,
    };
  }
  const idx = pendingQueue.findIndex((item) => item.record.id === id);
  if (idx >= 0) {
    pendingQueue[idx].cancelled = true;
    pendingQueue.splice(idx, 1);
  }
  const ts = new Date().toISOString();
  rec.status = 'cancelled';
  rec.step = 'cancelled';
  rec.finishedAt = ts;
  rec.updatedAt = ts;
  rec.logs.push({ ts, step: 'cancelled' });
  schedulePersist({ jobId: id, status: 'cancelled', step: 'cancelled' });
  return { ok: true, job: { ...rec, logs: [...rec.logs] } };
}

export async function waitForJob(id: string, timeoutMs = 15_000): Promise<AsyncJobRecord | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rec = await getJob(id);
    if (!rec) return null;
    if (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'cancelled') {
      await persistChain;
      return rec;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  return await getJob(id);
}

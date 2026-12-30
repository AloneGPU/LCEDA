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

export interface AsyncJobHandoff {
  fromAgent: string;
  toAgent: string;
  scope: string;
  at: string;
  summary?: string;
}

export interface AsyncJobRecord extends AgentTask {
  kind: AsyncJobKind;
  label: string;
  step: string;
  /** Backplane R17.1–R17.2: logical resource key for per-resource mutual exclusion (e.g. `project:<id>:doc:<docId>`). */
  resourceKey?: string;
  /** Agent/worker identifier that claimed this job. */
  claimedBy?: string;
  claimedAt?: string;
  /** Advisory lease expiration timestamp (ISO); refreshed on progress ticks. */
  leaseUntil?: string;
  /** Structured runId shared across main-agent, sub-agent, and independent review calls. */
  runId?: string;
  /** Explicit handoff trail between main/sub/review agents. */
  handoffs?: AsyncJobHandoff[];
  /** Independent review verdict metadata (never fabricated). */
  independentReview?: {
    required: boolean;
    status: 'pending' | 'passed' | 'blocked' | 'unavailable';
    reviewer?: string;
    reason?: string;
    checkedAt?: string;
  };
  /** True when the job was recovered/interrupted cleanly after process restart. */
  recoveredFromRestart?: boolean;
  logs: AsyncJobLogEntry[];
  result?: unknown;
  startedAt?: string;
  finishedAt?: string;
}

export interface EnqueueJobContext {
  setProgress: (progressPct: number, step: string, detail?: string) => void;
  isCancelled: () => boolean;
  recordHandoff: (fromAgent: string, toAgent: string, scope: string, summary?: string) => void;
  setIndependentReview: (review: NonNullable<AsyncJobRecord['independentReview']>) => void;
  renewLease: (ttlMs?: number) => void;
}

export interface EnqueueJobInput {
  projectId: string;
  type: AgentTaskType;
  kind: AsyncJobKind;
  label: string;
  inputRef: string;
  resourceKey?: string;
  claimedBy?: string;
  runId?: string;
  leaseTtlMs?: number;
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
/** Active per-resource mutex locks (`resourceKey -> jobId`) ensuring two tasks never write the same board/doc concurrently. */
const activeResourceLocks = new Map<string, string>();
const DEFAULT_LEASE_TTL_MS = 120_000;
let loading: Promise<void> | undefined;
let workerActive = false;
let persistChain: Promise<void> = Promise.resolve();

function schedulePersist(event?: { jobId: string; status: AgentTaskStatus; step: string }): void {
  persistChain = persistChain
    .then(async () => {
      await ensureLoaded();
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

function ensureLoaded() {
  return loading ??= loadHistory();
}

async function loadHistory(): Promise<void> {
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
                recoveredFromRestart: true,
                finishedAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                logs: [
                  ...(Array.isArray(j.logs) ? j.logs : []),
                  {
                    ts: new Date().toISOString(),
                    step: 'restart_recovery',
                    detail: `已释放原认领者 ${j.claimedBy ?? 'unknown'} 与资源锁 ${j.resourceKey ?? j.projectId}`,
                  },
                ],
              }
            : j
        );
      }
    }
  }
}

async function pumpQueue(): Promise<void> {
  await ensureLoaded();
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
      const resourceKey = rec.resourceKey || `project:${rec.projectId}`;
      const existingHolder = activeResourceLocks.get(resourceKey);
      if (existingHolder && existingHolder !== rec.id) {
        rec.status = 'failed';
        rec.step = 'resource_lock_conflict';
        rec.error = `资源锁冲突: ${resourceKey} 正由任务 ${existingHolder} 持有`;
        rec.finishedAt = started;
        rec.updatedAt = started;
        rec.logs.push({ ts: started, step: 'resource_lock_conflict', detail: rec.error });
        schedulePersist({ jobId: rec.id, status: rec.status, step: rec.step });
        continue;
      }
      activeResourceLocks.set(resourceKey, rec.id);
      rec.status = 'running';
      rec.progress = Math.max(5, rec.progress ?? 5);
      rec.step = 'running';
      rec.startedAt = started;
      rec.claimedBy = rec.claimedBy || `worker:${process.pid}`;
      rec.claimedAt = started;
      rec.leaseUntil = new Date(Date.now() + DEFAULT_LEASE_TTL_MS).toISOString();
      rec.updatedAt = started;
      rec.logs.push({ ts: started, step: 'claimed', detail: `${rec.claimedBy} lock=${resourceKey}` });
      schedulePersist({ jobId: rec.id, status: rec.status, step: rec.step });

      const ctx: EnqueueJobContext = {
        setProgress: (progressPct: number, step: string, detail?: string) => {
          const ts = new Date().toISOString();
          rec.progress = Math.min(99, Math.max(0, Math.round(progressPct)));
          rec.step = step;
          rec.leaseUntil = new Date(Date.now() + DEFAULT_LEASE_TTL_MS).toISOString();
          rec.updatedAt = ts;
          rec.logs.push({ ts, step, ...(detail ? { detail } : {}) });
          if (rec.logs.length > 40) rec.logs = rec.logs.slice(-40);
          schedulePersist();
        },
        isCancelled: () => item.cancelled || rec.status === 'cancelled',
        recordHandoff: (fromAgent: string, toAgent: string, scope: string, summary?: string) => {
          const ts = new Date().toISOString();
          rec.handoffs = [...(rec.handoffs ?? []), { fromAgent, toAgent, scope, at: ts, ...(summary ? { summary } : {}) }];
          rec.updatedAt = ts;
          rec.logs.push({ ts, step: 'handoff', detail: `${fromAgent} -> ${toAgent} (${scope})` });
          schedulePersist();
        },
        setIndependentReview: (review: NonNullable<AsyncJobRecord['independentReview']>) => {
          const ts = new Date().toISOString();
          rec.independentReview = { ...review, checkedAt: review.checkedAt ?? ts };
          rec.updatedAt = ts;
          rec.logs.push({ ts, step: 'independent_review', detail: `${review.status}${review.reason ? `: ${review.reason}` : ''}` });
          schedulePersist();
        },
        renewLease: (ttlMs = DEFAULT_LEASE_TTL_MS) => {
          rec.leaseUntil = new Date(Date.now() + ttlMs).toISOString();
          rec.updatedAt = new Date().toISOString();
        },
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
      } finally {
        if (activeResourceLocks.get(resourceKey) === rec.id) {
          activeResourceLocks.delete(resourceKey);
        }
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
    resourceKey: input.resourceKey || `project:${input.projectId || 'default'}`,
    claimedBy: input.claimedBy,
    runId: input.runId,
    handoffs: [],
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

/** Exposes active per-resource locks for diagnostics and serialization verification (R17.1). */
export function getActiveResourceLocks(): Record<string, string> {
  return Object.fromEntries(activeResourceLocks.entries());
}

/** Test/recovery helper: reloads durable job index from disk as on server restart (marks stale running/queued jobs interrupted). */
export async function simulateRestartRecovery(): Promise<{ recoveredCount: number; recoveredIds: string[] }> {
  await persistChain;
  jobStore.clear();
  pendingQueue.length = 0;
  activeResourceLocks.clear();
  loading = undefined;
  await ensureLoaded();
  const recovered = Array.from(jobStore.values()).filter((j) => j.recoveredFromRestart);
  return { recoveredCount: recovered.length, recoveredIds: recovered.map((j) => j.id) };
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

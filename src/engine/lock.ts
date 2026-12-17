/**
 * Project-level single-writer lock.
 *
 * File-backed on purpose. During development two server instances (3100/3101)
 * were running at the same time against the same board; an in-process mutex
 * would have looked correct while both wrote to the editor. A lock file with
 * an owner token and a lease makes that conflict visible instead of silent.
 *
 * This is an *advisory* lock: it protects cooperating processes (our own
 * servers, MCP, CLI wrappers). It cannot stop a human editing in the GUI, which
 * is why `ExecutionEngine` also re-captures and verifies after every write.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ENGINE_DIR, ensureDir } from './store';

export interface LockRecord {
  projectId: string;
  token: string;
  holder: string;
  pid: number;
  acquiredAt: string;
  expiresAt: string;
  note?: string;
}

export interface AcquireResult {
  ok: boolean;
  token?: string;
  conflict?: LockRecord;
  error?: string;
}

export const DEFAULT_TTL_MS = 3 * 60 * 1000;

const lockDir = () => path.join(ENGINE_DIR, 'locks');
const safe = (projectId: string) => projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
const lockFile = (projectId: string) => path.join(lockDir(), `${safe(projectId)}.json`);

const token = () => `lk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

async function readLock(projectId: string): Promise<LockRecord | null> {
  try {
    return JSON.parse(await fs.readFile(lockFile(projectId), 'utf8')) as LockRecord;
  } catch {
    return null;
  }
}

const expired = (rec: LockRecord) => Date.parse(rec.expiresAt) <= Date.now();

export async function acquire(
  projectId: string,
  holder = process.argv[1] ?? 'engine',
  ttlMs = DEFAULT_TTL_MS,
  note?: string
): Promise<AcquireResult> {
  await ensureDir(lockDir());
  const rec: LockRecord = {
    projectId,
    token: token(),
    holder,
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    note,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      // 'wx' fails if the path exists — this is the actual mutex.
      const fh = await fs.open(lockFile(projectId), 'wx');
      try {
        await fh.writeFile(JSON.stringify(rec, null, 2), 'utf8');
      } finally {
        await fh.close();
      }
      return { ok: true, token: rec.token };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        return { ok: false, error: `无法创建锁文件: ${String(err)}` };
      }
      const existing = await readLock(projectId);
      if (!existing) {
        // File vanished between open and read: retry once.
        continue;
      }
      if (!expired(existing)) {
        return { ok: false, conflict: existing, error: `${existing.holder}(pid ${existing.pid}) 持有工程锁` };
      }
      // Lease expired (crashed holder). Steal it, but only once.
      await fs.unlink(lockFile(projectId)).catch(() => undefined);
    }
  }
  return { ok: false, error: '获取工程锁失败（重试后仍冲突）' };
}

export async function renew(projectId: string, tok: string, ttlMs = DEFAULT_TTL_MS): Promise<boolean> {
  const rec = await readLock(projectId);
  if (!rec || rec.token !== tok) return false;
  rec.expiresAt = new Date(Date.now() + ttlMs).toISOString();
  await fs.writeFile(lockFile(projectId), JSON.stringify(rec, null, 2), 'utf8');
  return true;
}

/** Release only if we still own it — never free someone else's lock. */
export async function release(projectId: string, tok: string): Promise<boolean> {
  const rec = await readLock(projectId);
  if (!rec || rec.token !== tok) return false;
  await fs.unlink(lockFile(projectId)).catch(() => undefined);
  return true;
}

export async function status(projectId: string): Promise<{ held: boolean; record?: LockRecord; expired?: boolean }> {
  const rec = await readLock(projectId);
  if (!rec) return { held: false };
  if (expired(rec)) return { held: false, record: rec, expired: true };
  return { held: true, record: rec };
}

export async function releaseAllOwned(): Promise<number> {
  let n = 0;
  try {
    const files = await fs.readdir(lockDir());
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const full = path.join(lockDir(), f);
      try {
        const rec = JSON.parse(await fs.readFile(full, 'utf8')) as LockRecord;
        if (rec.pid === process.pid) {
          await fs.unlink(full);
          n += 1;
        }
      } catch {
        /* ignore malformed */
      }
    }
  } catch {
    /* no lock dir yet */
  }
  return n;
}

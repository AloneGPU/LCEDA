/**
 * Tiny durable store for engine bookkeeping.
 *
 * Deliberately not SQLite: the project runs as a single local Node process and
 * adding a native dependency (better-sqlite3) for append-only JSON would raise
 * install risk more than it buys query power. The schema here is intentionally
 * append-only-friendly so it can be migrated to SQLite later without changing
 * call sites.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const ENGINE_DIR = path.resolve(process.cwd(), 'data', 'engine');

export async function ensureDir(dir = ENGINE_DIR): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export async function appendJsonl(file: string, record: unknown): Promise<void> {
  const full = path.join(ENGINE_DIR, file);
  await ensureDir(path.dirname(full));
  await fs.appendFile(full, `${JSON.stringify(record)}\n`, 'utf8');
}

export async function readJsonl<T>(file: string, limit = 200): Promise<T[]> {
  const full = path.join(ENGINE_DIR, file);
  try {
    const raw = await fs.readFile(full, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    const tail = lines.slice(-limit);
    return tail.map((l) => JSON.parse(l) as T);
  } catch {
    return [];
  }
}

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(ENGINE_DIR, file), 'utf8')) as T;
  } catch {
    return null;
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  const full = path.join(ENGINE_DIR, file);
  await ensureDir(path.dirname(full));
  const tmp = `${full}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  // Atomic replace: a crash mid-write must not leave a truncated index.
  await fs.rename(tmp, full);
}

/** Stable stringify so the same project always hashes to the same version. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function hashOf(value: unknown): string {
  return crypto.createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 16);
}

export async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(path.join(ENGINE_DIR, file));
    return true;
  } catch {
    return false;
  }
}

export async function remove(file: string): Promise<void> {
  try {
    await fs.unlink(path.join(ENGINE_DIR, file));
  } catch {
    /* already gone */
  }
}

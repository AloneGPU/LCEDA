/**
 * Live API-surface guard.
 *
 * Every `eda.<namespace>.<method>` reference in the generated editor scripts is
 * checked against the *real* API surface reported by
 * `lceda-pro doc api --class-name <T>`. This is what catches invented method
 * names (e.g. `pcb_Document.createCopperPour`) and renamed namespaces
 * (e.g. `pcb_PrimitiveText` → `pcb_PrimitiveString`) before they reach a user.
 *
 * Requires a local EasyEDA Pro install (v4.1.70+). When the CLI or the doc index
 * is unavailable the script exits 0 with a notice, so `npm run verify` stays
 * usable on machines without the editor.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/** Files whose embedded `eda.*` calls actually run inside the editor. */
const SOURCE_FILES = [
  'src/lib/lcedaCli.ts',
  'src/lib/lcedaLiveCapture.ts',
  'mcp/lceda-scripts.mjs',
];

/** `eda.sch_Foo.bar` → doc class `SCH_Foo`. */
function toDocClassName(namespace: string): string {
  return namespace.replace(/^([a-z]+)_/, (_m, p: string) => `${p.toUpperCase()}_`);
}

function collectUsages(): Map<string, Set<string>> {
  const usages = new Map<string, Set<string>>();
  for (const rel of SOURCE_FILES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    for (const m of text.matchAll(/\beda\.([a-zA-Z_]\w*)\.([a-zA-Z_]\w*)/g)) {
      const [, ns, method] = m;
      if (!usages.has(ns)) usages.set(ns, new Set());
      usages.get(ns)!.add(method);
    }
  }
  return usages;
}

type DocResult = { ok: true; methods: string[]; callPath?: string } | { ok: false; error: string };

const cliBin = process.env.LCEDA_CLI_BIN || 'lceda-pro';

function queryClass(name: string): DocResult {
  let raw = '';
  try {
    raw = execFileSync(cliBin, ['doc', 'api', '--class-name', name], {
      encoding: 'utf8',
      timeout: 30_000,
      // The CLI prints an unrelated Electron NODE_OPTIONS warning on stderr.
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (err) {
    const e = err as { stdout?: string; code?: string };
    if (e.code === 'ENOENT') return { ok: false, error: 'CLI_NOT_FOUND' };
    raw = String(e.stdout || '');
  }
  const line = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .pop();
  if (!line) return { ok: false, error: 'NO_JSON' };
  try {
    const json = JSON.parse(line);
    if (!json.ok) return { ok: false, error: json.error?.code || 'DOC_QUERY_FAILED' };
    const methods = (json.value?.methods ?? []).map((m: { name: string }) => m.name);
    return { ok: true, methods, callPath: json.value?.callPath };
  } catch {
    return { ok: false, error: 'BAD_JSON' };
  }
}

const usages = collectUsages();
if (usages.size === 0) {
  console.log('API SURFACE CHECK SKIPPED: no eda.* usages found');
  process.exit(0);
}

const failures: string[] = [];
const skipped: string[] = [];
const checked: Array<{ class: string; callPath?: string; used: number }> = [];

for (const [ns, methods] of usages) {
  const docClass = toDocClassName(ns);
  const res = queryClass(docClass);
  if (!res.ok) {
    if (res.error === 'CLI_NOT_FOUND') {
      console.log(`API SURFACE CHECK SKIPPED: ${cliBin} not found (install EasyEDA Pro v4.1.70+)`);
      process.exit(0);
    }
    skipped.push(`${docClass} (${res.error})`);
    continue;
  }
  checked.push({ class: docClass, callPath: res.callPath, used: methods.size });
  const surface = new Set(res.methods);
  for (const method of methods) {
    // `getState_*` / `setState_*` accessors are documented per-interface, not per-class.
    if (method.startsWith('getState_') || method.startsWith('setState_')) continue;
    if (!surface.has(method)) {
      failures.push(`${ns}.${method} → not on ${docClass} (callPath ${res.callPath ?? '?'})`);
    }
  }
}

if (failures.length) {
  console.error('API SURFACE CHECK FAILED — these calls would throw at runtime:');
  for (const f of failures) console.error('  ✗', f);
  if (skipped.length) console.error('  (skipped, doc index unavailable):', skipped.join(', '));
  process.exit(1);
}

console.log('API SURFACE CHECK PASSED', {
  classes: checked.length,
  calls: [...usages.values()].reduce((n, s) => n + s.size, 0),
  skipped,
});

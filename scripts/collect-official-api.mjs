/**
 * Collects the FULL official LCEDA Pro API surface into a machine-readable catalog.
 *
 * Sources (both official, no guessing):
 *   1. `lceda-pro doc api`                    -> every type / interface / enum / class name
 *   2. `lceda-pro doc api --class-name <C>`   -> methods of one class
 *   3. `lceda-pro doc api --class-name <C> --method-name <m>` -> params / returns / example
 *   4. `lceda-pro invoke` (reflection)        -> what the INSTALLED build actually exposes
 *
 * Output: src/lib/officialApiCatalog.generated.json
 *
 * Usage: node scripts/collect-official-api.mjs [--concurrency 6] [--methods-only]
 */
import { execFile } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT = resolve(ROOT, 'src/lib/officialApiCatalog.generated.json');
const TMP = resolve(ROOT, '.cache');

const args = process.argv.slice(2);
const CONCURRENCY = Number((args.find((a) => a.startsWith('--concurrency')) || '').split('=')[1] || 6);
const BIN = process.env.LCEDA_BIN || 'lceda-pro';

function runCli(argv, { timeout = 25000 } = {}) {
  return new Promise((res) => {
    execFile(BIN, argv, { timeout, maxBuffer: 24 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err && !stdout) return res({ ok: false, error: String(err && err.message) });
      const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] || '';
      try {
        return res(JSON.parse(last));
      } catch {
        return res({ ok: false, error: `NON_JSON: ${last.slice(0, 200)}` });
      }
    });
  });
}

/** `pcb_PrimitivePour` -> `PCB_PrimitivePour` (doc api uses upper-cased prefixes). */
function nsToDocClass(ns) {
  const i = ns.indexOf('_');
  if (i < 0) return ns;
  return ns.slice(0, i).toUpperCase() + ns.slice(i);
}

function pool(items, limit, worker) {
  const out = new Array(items.length);
  let cursor = 0;
  const runners = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await worker(items[i], i);
    }
  });
  return Promise.all(runners).then(() => out);
}

async function reflectNamespaces() {
  const script = resolve(TMP, 'reflect.js');
  if (!existsSync(script)) return null;
  // session id is discovered from `session list`
  const list = await runCli(['session', 'list']);
  const sessions = (list && list.value && (list.value.sessions || list.value)) || [];
  const arr = Array.isArray(sessions) ? sessions : [];
  const active =
    arr.find((s) => s && (s.active || s.isActive || s.selected)) ||
    arr.find((s) => s && s.sessionId) ||
    null;
  const sid = active && (active.sessionId || active.id);
  if (!sid) return null;
  const r = await runCli(
    ['invoke', '--session', sid, '--ext-uuid', 'eda', '--code-file', script, '--timeout', '60000'],
    { timeout: 90000 }
  );
  if (!r || !r.ok) return null;
  return { sessionId: sid, api: (r.value && r.value.api) || {} };
}

async function main() {
  if (!existsSync(TMP)) mkdirSync(TMP, { recursive: true });
  const t0 = Date.now();

  console.log('[1/4] doc api (all types) ...');
  const all = await runCli(['doc', 'api'], { timeout: 60000 });
  if (!all.ok) throw new Error('doc api failed: ' + JSON.stringify(all.error || all));
  const types = (all.value && all.value.types) || [];
  const topDescription = (all.value && all.value.description) || '';
  console.log(`      types: ${types.length}`);

  console.log('[2/4] runtime reflection ...');
  const reflected = await reflectNamespaces();
  const nsList = reflected ? Object.keys(reflected.api) : [];
  console.log(`      namespaces: ${nsList.length}${reflected ? '' : ' (reflection unavailable)'}`);

  console.log('[3/4] class docs ...');
  const classNames = nsList.length
    ? nsList.map(nsToDocClass)
    : types.map((t) => t.name).filter((n) => !/^I[A-Z]/.test(n) && !/^T[A-Z]/.test(n) && !/^E[A-Z]/.test(n));

  const classDocs = await pool(classNames, CONCURRENCY, async (cls) => {
    const r = await runCli(['doc', 'api', '--class-name', cls]);
    if (!r.ok) return { cls, ok: false, error: r.error && (r.error.message || r.error) };
    const v = r.value || {};
    return {
      cls,
      ok: true,
      title: v.title || '',
      remarks: v.remarks || '',
      visibility: v.visibility || '',
      methods: (v.methods || []).map((m) => m.name),
      methodComments: Object.fromEntries((v.methods || []).map((m) => [m.name, m.comment || ''])),
      methodVisibility: Object.fromEntries((v.methods || []).map((m) => [m.name, m.visibility || ''])),
    };
  });
  const okClasses = classDocs.filter((c) => c.ok);
  const methodTotal = okClasses.reduce((n, c) => n + c.methods.length, 0);
  console.log(`      classes ok: ${okClasses.length}/${classDocs.length}, methods: ${methodTotal}`);

  console.log(`[4/4] method signatures (${methodTotal}) ...`);
  const jobs = [];
  for (const c of okClasses) for (const m of c.methods) jobs.push({ cls: c.cls, method: m });
  let done = 0;
  const sigs = await pool(jobs, CONCURRENCY, async (job) => {
    const r = await runCli(['doc', 'api', '--class-name', job.cls, '--method-name', job.method]);
    done += 1;
    if (done % 100 === 0) console.log(`      ${done}/${jobs.length}`);
    if (!r.ok) return { cls: job.cls, method: job.method, ok: false, error: r.error && (r.error.message || r.error) };
    const v = r.value || {};
    return {
      cls: job.cls,
      method: job.method,
      ok: true,
      title: v.title || '',
      remarks: v.remarks || '',
      visibility: v.visibility || '',
      params: (v.params || []).map((p) => ({
        name: p.name,
        type: p.type,
        required: Boolean(p.required),
        description: p.description || '',
        tsType: p.inlineType && p.inlineType['x-tsType'],
        enumValues: p.inlineType && p.inlineType.enumValues,
      })),
      returns: v.returns || null,
      example: typeof v.example === 'string' ? v.example : '',
    };
  });

  const sigMap = {};
  for (const s of sigs) {
    if (!s.ok) continue;
    sigMap[s.cls] = sigMap[s.cls] || {};
    sigMap[s.cls][s.method] = {
      title: s.title,
      remarks: s.remarks,
      visibility: s.visibility,
      params: s.params,
      returns: s.returns,
      example: s.example,
    };
  }

  const runtime = {};
  for (const ns of nsList) {
    const a = reflected.api[ns];
    runtime[ns] = {
      kind: a.kind,
      members: (a.members || []).map((m) => {
        const [name, type] = m.split('|');
        return { name, type };
      }),
    };
  }

  const catalog = {
    generatedAt: new Date().toISOString(),
    bridgeVersion: reflected ? reflected.sessionId : null,
    source: {
      cli: `${BIN} doc api`,
      typesDescription: topDescription,
      runtimeReflection: Boolean(reflected),
    },
    stats: {
      typeCount: types.length,
      namespaceCount: nsList.length,
      classCount: okClasses.length,
      methodCount: methodTotal,
      signatureCount: sigs.filter((s) => s.ok).length,
    },
    types: types.map((t) => ({ name: t.name, comment: t.comment || '', visibility: t.visibility || '' })),
    runtime,
    classes: okClasses.map((c) => ({
      ns: nsList.length ? nsList[classNames.indexOf(c.cls)] || null : null,
      docClass: c.cls,
      title: c.title,
      remarks: c.remarks,
      visibility: c.visibility,
      methods: c.methods,
      methodComments: c.methodComments,
      methodVisibility: c.methodVisibility,
    })),
    signatures: sigMap,
    failedClasses: classDocs.filter((c) => !c.ok).map((c) => ({ cls: c.cls, error: c.error })),
    failedMethods: sigs.filter((s) => !s.ok).map((s) => ({ cls: s.cls, method: s.method, error: s.error })),
  };

  writeFileSync(OUT, JSON.stringify(catalog, null, 1), 'utf8');
  const kb = (Buffer.byteLength(JSON.stringify(catalog)) / 1024).toFixed(0);
  console.log(`\nOK -> ${OUT}  (${kb} KB, ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  console.log(JSON.stringify(catalog.stats));
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});

/**
 * Incrementally collects class-level docs (title + Chinese comments per method)
 * so the catalog can be searched in Chinese, not just by method name.
 *
 * Writes `.cache/classDocs.json` + `.cache/classFailures.json` and checkpoints
 * after every batch, so an interrupted run keeps its progress.
 *
 * Usage: node scripts/collect-class-docs.mjs [--concurrency=2] [--force]
 */
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CACHE = resolve(ROOT, '.cache');
const DOCS = resolve(CACHE, 'classDocs.json');
const FAILS = resolve(CACHE, 'classFailures.json');
const BIN = process.env.LCEDA_BIN || 'lceda-pro';

const args = process.argv.slice(2);
const CONCURRENCY = Number((args.find((a) => a.startsWith('--concurrency')) || '').split('=')[1] || 2);
const FORCE = args.includes('--force');

const readJson = (p, fb) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fb);

function runCli(argv, timeout = 30000) {
  return new Promise((res) => {
    execFile(BIN, argv, { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err && !stdout) return res({ ok: false, error: String(err.message) });
      const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] || '';
      try {
        res(JSON.parse(last));
      } catch {
        res({ ok: false, error: `NON_JSON: ${last.slice(0, 160)}` });
      }
    });
  });
}

const nsToDocClass = (ns) => {
  const i = ns.indexOf('_');
  return i < 0 ? ns : ns.slice(0, i).toUpperCase() + ns.slice(i);
};

async function main() {
  const reflect = JSON.parse(readFileSync(resolve(CACHE, 'reflect.json'), 'utf8'));
  const api = (reflect.value && reflect.value.api) || {};
  const allClasses = Object.keys(api).map(nsToDocClass);

  const docs = readJson(DOCS, {});
  const fails = readJson(FAILS, {});
  const todo = allClasses.filter((c) => FORCE || !docs[c]);
  console.log(`classes: ${allClasses.length}, cached: ${Object.keys(docs).length}, todo: ${todo.length}`);

  const save = () => {
    writeFileSync(DOCS, JSON.stringify(docs, null, 1), 'utf8');
    writeFileSync(FAILS, JSON.stringify(fails, null, 1), 'utf8');
  };

  let cursor = 0;
  let done = 0;
  const t0 = Date.now();

  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= todo.length) return;
      const cls = todo[i];
      const r = await runCli(['doc', 'api', '--class-name', cls]);
      done += 1;
      if (r.ok && r.value && Array.isArray(r.value.methods)) {
        const v = r.value;
        docs[cls] = {
          title: v.title || '',
          remarks: v.remarks || '',
          visibility: v.visibility || '',
          methods: v.methods.map((m) => m.name),
          methodComments: Object.fromEntries(v.methods.map((m) => [m.name, m.comment || ''])),
          methodVisibility: Object.fromEntries(v.methods.map((m) => [m.name, m.visibility || ''])),
        };
        delete fails[cls];
      } else {
        fails[cls] = (r.error && (r.error.message || r.error)) || 'unknown';
      }
      if (done % 10 === 0 || done === todo.length) {
        save();
        const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
        console.log(`  ${done}/${todo.length}  ok=${Object.keys(docs).length}  failed=${Object.keys(fails).length}  ${elapsed}s`);
      }
    }
  };

  await Promise.all(new Array(Math.min(CONCURRENCY, todo.length || 1)).fill(0).map(worker));
  save();
  console.log(`\nfinal: docs=${Object.keys(docs).length} failures=${Object.keys(fails).length}`);
  if (Object.keys(fails).length) {
    console.log(JSON.stringify(fails, null, 1).slice(0, 1500));
  }
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});

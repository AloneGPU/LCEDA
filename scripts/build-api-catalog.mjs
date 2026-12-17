/**
 * Builds `src/lib/officialApiCatalog.generated.json` from the cached official
 * snapshots, and merges any incrementally collected method signatures.
 *
 * Why not collect everything in one go: each `lceda-pro doc api --method-name`
 * call cold-starts an Electron process (~7 s). Doing 758 of them in parallel
 * only makes the desktop client thrash. So the catalog ships with:
 *   - the COMPLETE type list (714)
 *   - the COMPLETE runtime surface (119 namespaces / 893 members) via reflection
 *   - class-level docs (titles + method lists + Chinese comments)
 *   - method signatures resolved ON DEMAND and cached in `.cache/signatures.json`
 *
 * Usage: node scripts/build-api-catalog.mjs [--classes] [--classes=PREFIX]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CACHE = resolve(ROOT, '.cache');
const OUT = resolve(ROOT, 'src/lib/officialApiCatalog.generated.json');

const readJson = (p, fb) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fb);
const readLastJsonLine = (p) => {
  if (!existsSync(p)) return null;
  const lines = readFileSync(p, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* keep scanning upwards */
    }
  }
  return null;
};

const allTypes = readLastJsonLine(resolve(CACHE, 'api_all.json'));
const reflect = readLastJsonLine(resolve(CACHE, 'reflect.json'));
const classDocs = readJson(resolve(CACHE, 'classDocs.json'), {});
const signatures = readJson(resolve(CACHE, 'signatures.json'), {});
const failures = readJson(resolve(CACHE, 'classFailures.json'), {});

if (!allTypes || !allTypes.ok) {
  console.error('missing .cache/api_all.json — run: lceda-pro doc api > .cache/api_all.json');
  process.exit(1);
}

const types = (allTypes.value.types || []).map((t) => ({
  name: t.name,
  comment: t.comment || '',
  visibility: t.visibility || '',
}));

const runtimeApi = (reflect && reflect.ok && reflect.value && reflect.value.api) || {};

function nsToDocClass(ns) {
  const i = ns.indexOf('_');
  if (i < 0) return ns;
  return ns.slice(0, i).toUpperCase() + ns.slice(i);
}

function normalizeMembers(val) {
  const raw = Array.isArray(val && val.members) ? val.members : [];
  return raw.map((m) => {
    if (typeof m === 'string') {
      const i = m.lastIndexOf('|');
      return i < 0 ? { name: m, type: 'unknown' } : { name: m.slice(0, i), type: m.slice(i + 1) };
    }
    return { name: String(m && m.name), type: String((m && m.type) || 'unknown') };
  });
}

const classes = [];
for (const [ns, val] of Object.entries(runtimeApi)) {
  if (!val || val.kind !== 'object') continue;
  const members = normalizeMembers(val);
  const runtimeMethods = members.filter((m) => m.type === 'function').map((m) => m.name);
  // Some `eda.*` entries are plain values (e.g. `extensionUuid`), not namespaces.
  // A namespace must expose at least one function.
  if (!runtimeMethods.length) continue;
  const docClass = nsToDocClass(ns);
  const doc = classDocs[docClass] || {};
  // Documented method order wins; append reflection-only members (version drift).
  const documented = Array.isArray(doc.methods) && doc.methods.length ? doc.methods : [];
  const methods = documented.length
    ? [...documented, ...runtimeMethods.filter((m) => !documented.includes(m))]
    : runtimeMethods;
  classes.push({
    ns,
    docClass,
    title: doc.title || '',
    remarks: doc.remarks || '',
    visibility: doc.visibility || '',
    methods,
    methodComments: doc.methodComments || {},
    methodVisibility: doc.methodVisibility || {},
  });
}

// Documented classes that have no runtime namespace still belong in the catalog.
for (const [docClass, doc] of Object.entries(classDocs)) {
  if (classes.some((c) => c.docClass === docClass)) continue;
  classes.push({
    ns: null,
    docClass,
    title: doc.title || '',
    remarks: doc.remarks || '',
    visibility: doc.visibility || '',
    methods: doc.methods || [],
    methodComments: doc.methodComments || {},
    methodVisibility: doc.methodVisibility || {},
  });
}

const methodCount = classes.reduce((n, c) => n + c.methods.length, 0);
const signatureCount = Object.values(signatures).reduce(
  (n, m) => n + Object.keys(m || {}).length,
  0
);

const catalog = {
  generatedAt: new Date().toISOString(),
  source: {
    cli: 'lceda-pro doc api (+ runtime reflection)',
    typesDescription: allTypes.value.description || '',
    runtimeReflection: Object.keys(runtimeApi).length > 0,
  },
  stats: {
    typeCount: types.length,
    namespaceCount: Object.keys(runtimeApi).length,
    classCount: classes.length,
    methodCount,
    signatureCount,
    documentedClasses: Object.keys(classDocs).length,
  },
  types,
  runtime: Object.fromEntries(
    Object.entries(runtimeApi).map(([ns, v]) => [
      ns,
      { kind: v.kind, members: v.members || [] },
    ])
  ),
  classes: classes.sort((a, b) => a.docClass.localeCompare(b.docClass)),
  signatures,
  failedClasses: Object.entries(failures).map(([cls, error]) => ({ cls, error: String(error) })),
  failedMethods: [],
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(catalog), 'utf8');
const kb = (Buffer.byteLength(JSON.stringify(catalog)) / 1024).toFixed(0);
console.log(`wrote ${OUT} (${kb} KB)`);
console.log(JSON.stringify(catalog.stats, null, 1));

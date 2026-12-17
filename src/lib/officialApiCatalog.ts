/**
 * Official API catalog: the complete, machine-readable surface of the installed
 * 嘉立创EDA 专业版 build.
 *
 * The JSON is produced by `scripts/collect-official-api.mjs`, which reads only
 * official sources:
 *   - `lceda-pro doc api`                                → every type / enum / class
 *   - `lceda-pro doc api --class-name <C> --method-name` → params / returns / example
 *   - `lceda-pro invoke` (runtime reflection)            → what the build really exposes
 *
 * Everything below is pure logic so it runs in Node (server) and in the browser
 * bundle alike; loading the JSON itself is the server's job.
 */

export interface ApiParam {
  name: string;
  type: string;
  required: boolean;
  description: string;
  /** Normalised TS type when the doc inlined a union / enum. */
  tsType?: string;
  enumValues?: unknown;
}

export interface ApiMethodDoc {
  title: string;
  remarks: string;
  visibility: string;
  params: ApiParam[];
  returns: { type?: string; description?: string } | null;
  example: string;
}

export interface ApiClassDoc {
  /** Runtime namespace, e.g. `pcb_PrimitivePour` (null when only documented). */
  ns: string | null;
  /** Documented class name, e.g. `PCB_PrimitivePour`. */
  docClass: string;
  title: string;
  remarks: string;
  visibility: string;
  methods: string[];
  methodComments: Record<string, string>;
  methodVisibility: Record<string, string>;
}

export interface ApiCatalog {
  generatedAt: string;
  source: { cli: string; typesDescription: string; runtimeReflection: boolean };
  stats: {
    typeCount: number;
    namespaceCount: number;
    classCount: number;
    methodCount: number;
    signatureCount: number;
  };
  types: Array<{ name: string; comment: string; visibility: string }>;
  runtime: Record<string, { kind: string; members: Array<{ name: string; type: string }> }>;
  classes: ApiClassDoc[];
  signatures: Record<string, Record<string, ApiMethodDoc>>;
  failedClasses: Array<{ cls: string; error: string }>;
  failedMethods: Array<{ cls: string; method: string; error: string }>;
}

export interface ApiSearchHit {
  docClass: string;
  ns: string | null;
  title: string;
  method: string;
  methodTitle: string;
  comment: string;
  visibility: string;
  /** Higher = better match. */
  score: number;
  requiredParams: string[];
  returnsType: string | null;
  /** True when the method is a write (mutates the design). */
  mutates: boolean;
  /** Whether the hit came from the method name or only from its class name. */
  matchedOn?: 'method' | 'class';
}

const MUTATING_HINTS =
  /(^|_)(create|add|modify|delete|remove|update|set|write|move|save|import|export|apply|reset|clear|rebuild|switch|open|close|start|stop|cancel|paste|insert|duplicate|copy|place|assign|rename|setState|toggle|push|pull|enable|disable|lock|unlock)/i;

/** Heuristic: does this method change persistent design data? */
export function isMutatingMethod(cls: string, method: string): boolean {
  if (/(^|_)(get|query|read|list|check|wait|is|has|find|search|getState|zoom|toast|show|format|calc|compute|verify|validate|select)/i.test(method)) {
    return false;
  }
  if (MUTATING_HINTS.test(method)) return true;
  if (/^getState_/i.test(method)) return false;
  if (/(^|_)(Drc|Erc)$/i.test(cls)) return false;
  return false;
}

/** `PCB_PrimitivePour` → `pcb_PrimitivePour`; unknown prefixes return null. */
export function docClassToNs(docClass: string): string | null {
  const i = docClass.indexOf('_');
  if (i < 1) return docClass.toLowerCase() === docClass ? null : null;
  const prefix = docClass.slice(0, i);
  const known = ['PCB', 'SCH', 'DMT', 'LIB', 'SYS', 'PNL'];
  if (!known.includes(prefix)) return null;
  return prefix.toLowerCase() + docClass.slice(i);
}

/** `pcb_PrimitivePour` → `PCB_PrimitivePour`. */
export function nsToDocClass(ns: string): string {
  const i = ns.indexOf('_');
  if (i < 0) return ns;
  return ns.slice(0, i).toUpperCase() + ns.slice(i);
}

export function catalogIndex(catalog: ApiCatalog) {
  const byClass = new Map<string, ApiClassDoc>();
  for (const c of catalog.classes) byClass.set(c.docClass, c);
  const nsToClass = new Map<string, string>();
  for (const c of catalog.classes) if (c.ns) nsToClass.set(c.ns, c.docClass);
  const runtimeNs = new Set(Object.keys(catalog.runtime || {}));
  return { byClass, nsToClass, runtimeNs };
}

function scoreText(hay: string, needle: string): number {
  if (!hay) return 0;
  const h = hay.toLowerCase();
  const n = needle.toLowerCase();
  if (h === n) return 100;
  if (h.startsWith(n)) return 70;
  if (h.includes(n)) return 45;
  return 0;
}

/**
 * Full-text search across classes, methods, Chinese titles and comments.
 * Returns the best hits ordered by score, never throws on unknown input.
 */
/**
 * Users search in shop-floor Chinese ("铺铜", "走线"), the official API uses
 * formal terms ("覆铜", "直线"). Expand every query through this map so both
 * vocabularies hit the same methods.
 */
const SYNONYMS: Record<string, string[]> = {
  铺铜: ['覆铜', '铜皮', 'zone', 'pour', 'fill'],
  敷铜: ['覆铜', '铺铜', 'pour'],
  铜皮: ['覆铜', '铺铜', 'pour'],
  覆铜: ['铺铜', 'pour'],
  走线: ['直线', '布线', 'track', 'line'],
  布线: ['走线', '直线', 'track'],
  连线: ['直线', '导线', 'wire'],
  导线: ['直线', '连线', 'wire'],
  过孔: ['via', '通孔'],
  焊盘: ['pad'],
  丝印: ['字符', 'silkscreen', 'string'],
  阻焊: ['solder', 'mask'],
  规则: ['rule', 'drc', 'constraint'],
  间距: ['clearance', 'spacing', '间隙'],
  线宽: ['width', 'lineWidth'],
  器件: ['元件', 'component', 'footprint'],
  元件: ['器件', 'component'],
  网络: ['net', '信号'],
  层: ['layer', '叠层'],
  叠层: ['stackup', 'layer'],
  板框: ['outline', 'board', '外形'],
  外形: ['outline', '板框'],
  定位: ['locate', 'navigate', 'zoom', 'select'],
  选中: ['select', 'selection'],
  高亮: ['highlight'],
};

/** All query variants (original + synonyms) used for matching. */
function queryVariants(query: string): string[] {
  const q = query.trim();
  if (!q) return [];
  const out = [q];
  const lower = q.toLowerCase();
  for (const [key, alts] of Object.entries(SYNONYMS)) {
    if (lower.includes(key) || key.includes(lower)) {
      out.push(...alts);
    }
  }
  return [...new Set(out)];
}

export function searchCatalog(
  catalog: ApiCatalog,
  query: string,
  opts: { limit?: number; onlyMutating?: boolean; onlyRequiredFree?: boolean; cls?: string } = {}
): ApiSearchHit[] {
  const q = (query || '').trim();
  const variants = queryVariants(query);
  const limit = opts.limit ?? 40;
  const hits: ApiSearchHit[] = [];

  const classes = opts.cls
    ? catalog.classes.filter((c) => c.docClass.toLowerCase() === opts.cls!.toLowerCase() || c.ns === opts.cls)
    : catalog.classes;

  for (const c of classes) {
    // Score against every variant, keep the best — a match on a synonym counts
    // slightly less than a literal match so exact queries still rank first.
    const scoreOf = (text: string, weight: number): number => {
      let best = 0;
      variants.forEach((v, i) => {
        const s = scoreText(text, v) * weight * (i === 0 ? 1 : 0.9);
        if (s > best) best = s;
      });
      return best;
    };
    const clsScore = q ? scoreOf(c.docClass, 1) + scoreOf(c.title, 0.6) : 0;
    for (const m of c.methods) {
      const sig = catalog.signatures?.[c.docClass]?.[m];
      const mTitle = sig?.title || c.methodComments?.[m] || '';
      // A method-name hit outranks a class-name hit: "modify" should surface
      // pcb_PrimitiveLine.modify above every method of a class called *Modify*.
      const methodScore = q ? scoreOf(m, 2) + scoreOf(mTitle, 1.4) : 1;
      const score = q ? methodScore + clsScore : 1;
      if (q && score <= 0) continue;
      const mutates = isMutatingMethod(c.docClass, m);
      if (opts.onlyMutating && !mutates) continue;
      const required = (sig?.params || []).filter((p) => p.required).map((p) => p.name);
      if (opts.onlyRequiredFree && required.length > 0) continue;
      hits.push({
        docClass: c.docClass,
        ns: c.ns,
        title: c.title,
        method: m,
        methodTitle: mTitle,
        comment: sig?.remarks?.slice(0, 240) || '',
        visibility: sig?.visibility || c.methodVisibility?.[m] || '',
        score,
        requiredParams: required,
        returnsType: sig?.returns?.type || null,
        mutates,
        matchedOn: methodScore > 0 ? 'method' : 'class',
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function getMethodDoc(catalog: ApiCatalog, docClass: string, method: string): ApiMethodDoc | null {
  const byExact = catalog.signatures?.[docClass]?.[method];
  if (byExact) return byExact;
  const key = Object.keys(catalog.signatures || {}).find((k) => k.toLowerCase() === docClass.toLowerCase());
  return key ? catalog.signatures[key]?.[method] ?? null : null;
}

export function getClassDoc(catalog: ApiCatalog, docClass: string): ApiClassDoc | null {
  const byExact = catalog.classes.find((c) => c.docClass === docClass);
  if (byExact) return byExact;
  return catalog.classes.find((c) => c.docClass.toLowerCase() === docClass.toLowerCase()) ?? null;
}

/* ------------------------------------------------------------------ *
 * Argument validation — catches wrong shapes BEFORE they reach the editor
 * (a malformed invoke kills the whole script, so pre-flight matters).
 * ------------------------------------------------------------------ */

export interface ArgIssue {
  param: string;
  severity: 'error' | 'warning';
  message: string;
}

const TYPE_CHECKS: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
  object: (v) => typeof v === 'object' && v !== null,
  array: (v) => Array.isArray(v),
  function: (v) => typeof v === 'function',
  any: () => true,
  unknown: () => true,
  void: () => true,
};

export function validateArgs(doc: ApiMethodDoc | null, args: Record<string, unknown>): ArgIssue[] {
  if (!doc) return [];
  const issues: ArgIssue[] = [];
  const seen = new Set<string>();

  for (const p of doc.params) {
    const provided = Object.prototype.hasOwnProperty.call(args, p.name);
    const v = args[p.name];
    seen.add(p.name);
    if (p.required && !provided) {
      issues.push({ param: p.name, severity: 'error', message: `缺少必填参数（类型 ${p.tsType || p.type}）` });
      continue;
    }
    if (!provided) continue;
    const base = (p.tsType || p.type || '').split('|')[0].trim().replace(/\[\]$/, '');
    const checker = TYPE_CHECKS[base];
    if (checker && !checker(v)) {
      issues.push({ param: p.name, severity: 'error', message: `类型不匹配：期望 ${p.tsType || p.type}，实际 ${Array.isArray(v) ? 'array' : typeof v}` });
    }
  }

  for (const k of Object.keys(args)) {
    if (!seen.has(k) && !/^__/.test(k)) {
      issues.push({ param: k, severity: 'warning', message: '不是该方法的文档参数（可能被内核忽略或直接拒绝）' });
    }
  }
  return issues;
}

/* ------------------------------------------------------------------ *
 * Code generation — one invoke script per call, reusing the editor-side prelude
 * ------------------------------------------------------------------ */

const PRELUDE = `
const __out = [];
const __err = [];
const __arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
`;

function jsLiteral(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NaN';
  if (typeof v === 'boolean' || v === null) return String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  try {
    return JSON.stringify(v, (_k, val) => (typeof val === 'function' ? undefined : val));
  } catch {
    return 'undefined';
  }
}

/** Renders the positional call for a documented method (params are positional, in doc order). */
export function renderCall(cls: string, method: string, doc: ApiMethodDoc | null, args: Record<string, unknown>): string {
  const ns = docClassToNs(cls) || cls;
  if (!doc || !doc.params.length) {
    const positional = Object.keys(args).length
      ? Object.keys(args).map((k) => jsLiteral(args[k]))
      : [];
    return `eda.${ns}.${method}(${positional.join(', ')})`;
  }
  const ordered = doc.params
    .filter((p) => Object.prototype.hasOwnProperty.call(args, p.name) || p.required)
    .map((p) => jsLiteral(args[p.name]));
  // Trim trailing undefined so optional tails stay clean.
  while (ordered.length && ordered[ordered.length - 1] === 'undefined') ordered.pop();
  return `eda.${ns}.${method}(${ordered.join(', ')})`;
}

export interface GeneratedCall {
  cls: string;
  method: string;
  ns: string;
  script: string;
  expression: string;
  issues: ArgIssue[];
  mutates: boolean;
}

/**
 * Builds a self-contained script that calls exactly one official method and
 * reports shape/serialisability of the result instead of dropping it.
 */
export function buildCallScript(cls: string, method: string, doc: ApiMethodDoc | null, args: Record<string, unknown>): GeneratedCall {
  const ns = docClassToNs(cls) || cls;
  const issues = validateArgs(doc, args);
  const expression = renderCall(cls, method, doc, args);
  const script = `${PRELUDE}
const __describe = (v) => {
  if (v === null || v === undefined) return { kind: String(v) };
  if (typeof v !== 'object') return { kind: typeof v, value: v };
  if (Array.isArray(v)) return { kind: 'array', length: v.length, sample: v.slice(0, 5).map(__one) };
  return { kind: 'object', json: __safeJson(v) };
};
const __safeJson = (v) => { try { return JSON.parse(JSON.stringify(v)); } catch (e) { return null; } };
const __one = (v) => {
  if (v === null || v === undefined) return String(v);
  if (typeof v !== 'object') return v;
  const o = {};
  let keys = [];
  try { keys = Object.keys(v); } catch (e) {}
  for (const k of keys) {
    try { const x = v[k]; if (typeof x === 'function') continue; if (typeof x === 'object') { const j = __safeJson(x); o[k] = j === null ? '[object]' : j; } else o[k] = x; } catch (e) {}
  }
  return o;
};
try {
  const __r = await ${expression};
  return {
    ok: true,
    cls: ${JSON.stringify(cls)},
    ns: ${JSON.stringify(ns)},
    method: ${JSON.stringify(method)},
    result: __describe(__r),
    resultJson: __safeJson(__r),
  };
} catch (e) {
  return {
    ok: false,
    cls: ${JSON.stringify(cls)},
    ns: ${JSON.stringify(ns)},
    method: ${JSON.stringify(method)},
    error: String(e && e.message ? e.message : e),
  };
}
`;
  return {
    cls,
    method,
    ns,
    script,
    expression,
    issues,
    mutates: isMutatingMethod(cls, method),
  };
}

/** Human-readable signature, e.g. `create(net: string, layer: TPCB_LayersOfCopper, …)`. */
export function formatSignature(doc: ApiMethodDoc | null, method: string): string {
  if (!doc) return `${method}(…)`;
  const parts = doc.params.map((p) => `${p.name}${p.required ? '' : '?'}: ${p.tsType || p.type}`);
  const ret = doc.returns?.type ? `: ${doc.returns.type}` : '';
  return `${method}(${parts.join(', ')})${ret}`;
}

/**
 * Official LCEDA Pro / EasyEDA Pro CLI Adapter & Verified `eda.*` Script Library
 *
 * Authority: https://prodocs.lceda.cn/cn/api/guide/cli.html
 *            https://prodocs.lceda.cn/docs/cli-for-ai.md  (AI-facing guide)
 *
 * Real CLI shape (v4.1.70+):
 *   lceda-pro doctor
 *   lceda-pro open [--path <project>] [--headless <bool>]
 *   lceda-pro session list | close --session <id> [--destroy] | abort --session <id>
 *   lceda-pro mode query | switch --target half_offline|offline
 *   lceda-pro functions --session <id>
 *   lceda-pro doc api [--search <kw>] [--class-name <C>] [--method-name <m>]
 *   lceda-pro doc external --session <id> [--class-name <group>]
 *   lceda-pro doc format [--class-name <T>] [--search <kw>]
 *   lceda-pro format validate --file <path> [--lenient] [--no-schema] [--max-problems <n>]
 *   lceda-pro invoke --session <id> --code "<js>" | --code-file <path> [--args '<json>'] [--fn <n>] [--timeout <ms>]
 *   lceda-pro --mcp stdio | --mcp http --port <p> --host <h> --token <t>
 *
 * This module is intentionally dependency-free so it can run in the browser bundle,
 * in Node (tsx), and be mirrored by the zero-dependency MCP kernel (`mcp/lceda-core.mjs`).
 */

export type LcedaBinary = 'lceda-pro' | 'easyeda-pro';
export type CliRunMode = 'offline' | 'half_offline' | 'online';

/** Windows `--code` payloads must stay well below the OS command-line limit (~32 KB). */
export const CLI_CODE_SAFE_BYTES = 7000;

export interface CliCommandSpec {
  binary?: LcedaBinary;
  /** Top-level command: doctor | open | session | mode | invoke | doc | format | functions | stop | activate */
  command: string;
  /** Positional arguments appended after the command (e.g. ['list']). */
  args?: string[];
  /** Go-style flags, rendered as `--flag value` / bare `--flag`. */
  flags?: Record<string, string | number | boolean | null | undefined>;
  /** Optional session id; when provided it is injected as `--session` if not already set. */
  sessionId?: string;
}

export interface BuiltCliCommand {
  argv: string[];
  /** Human readable command line for logs / UI. */
  display: string;
  /** Argument cost in bytes, used to decide between `--code` and `--code-file`. */
  payloadBytes: number;
}

const FLAG_ORDER = [
  'path',
  'headless',
  'session',
  'destroy',
  'target',
  'code',
  'code-file',
  'fn',
  'args',
  'ext-uuid',
  'timeout',
  'search',
  'class-name',
  'method-name',
  'file',
  'lenient',
  'no-schema',
  'max-problems',
  'port',
  'host',
  'token',
  'cors',
];

function orderFlagKeys(keys: string[]): string[] {
  return [...keys].sort((a, b) => {
    const ia = FLAG_ORDER.indexOf(a);
    const ib = FLAG_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

/**
 * Renders a shell-safe command line (for display / copy-paste) from an argv vector.
 * Uses double quotes only when the token contains whitespace or quotes.
 */
export function formatArgvForShell(argv: string[]): string {
  return argv
    .map((token) => {
      if (token === '') return '""';
      if (!/[\s"'$`\\|<>]/.test(token)) return token;
      return `"${token.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    })
    .join(' ');
}

/** Builds an argv vector + display string from a declarative command spec. */
export function buildCliCommand(spec: CliCommandSpec): BuiltCliCommand {
  const binary = spec.binary ?? 'lceda-pro';
  const argv: string[] = [spec.command, ...(spec.args ?? [])];
  const flags: Record<string, string | number | boolean | null | undefined> = { ...(spec.flags ?? {}) };

  if (spec.sessionId && flags.session === undefined) {
    flags.session = spec.sessionId;
  }

  for (const key of orderFlagKeys(Object.keys(flags))) {
    const value = flags[key];
    if (value === undefined || value === null || value === false) continue;
    argv.push(`--${key}`);
    if (value !== true) argv.push(String(value));
  }

  return {
    argv,
    display: `${binary} ${formatArgvForShell(argv)}`,
    payloadBytes: BufferByteLength(argv),
  };
}

/** UTF-8 byte length without depending on Node's Buffer (browser-safe). */
function BufferByteLength(parts: string[]): number {
  const joined = parts.join('\u0000');
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(joined).length;
  }
  return joined.length;
}

export function estimateUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return text.length;
}

/** True when the snippet should be passed via `--code-file` instead of `--code`. */
export function shouldUseCodeFile(script: string, threshold = CLI_CODE_SAFE_BYTES): boolean {
  return estimateUtf8Bytes(script) > threshold;
}

/** Official command helpers — every one returns a declarative spec. */
export const LcedaCommands = {
  doctor: (binary?: LcedaBinary): CliCommandSpec => ({ binary, command: 'doctor' }),
  activate: (binary?: LcedaBinary): CliCommandSpec => ({ binary, command: 'activate' }),
  stop: (binary?: LcedaBinary): CliCommandSpec => ({ binary, command: 'stop' }),
  open: (opts: { path?: string; headless?: boolean; binary?: LcedaBinary } = {}): CliCommandSpec => ({
    binary: opts.binary,
    command: 'open',
    flags: { path: opts.path, headless: opts.headless },
  }),
  sessionList: (binary?: LcedaBinary): CliCommandSpec => ({ binary, command: 'session', args: ['list'] }),
  sessionClose: (sessionId: string, destroy = true, binary?: LcedaBinary): CliCommandSpec => ({
    binary,
    command: 'session',
    args: ['close'],
    flags: { session: sessionId, destroy },
  }),
  sessionAbort: (sessionId: string, binary?: LcedaBinary): CliCommandSpec => ({
    binary,
    command: 'session',
    args: ['abort'],
    flags: { session: sessionId },
  }),
  modeQuery: (binary?: LcedaBinary): CliCommandSpec => ({ binary, command: 'mode', args: ['query'] }),
  modeSwitch: (target: Exclude<CliRunMode, 'online'>, binary?: LcedaBinary): CliCommandSpec => ({
    binary,
    command: 'mode',
    args: ['switch'],
    flags: { target },
  }),
  functions: (sessionId: string, binary?: LcedaBinary): CliCommandSpec => ({
    binary,
    command: 'functions',
    sessionId,
  }),
  docApi: (
    opts: { search?: string; className?: string; methodName?: string; binary?: LcedaBinary } = {}
  ): CliCommandSpec => ({
    binary: opts.binary,
    command: 'doc',
    args: ['api'],
    flags: { search: opts.search, 'class-name': opts.className, 'method-name': opts.methodName },
  }),
  docExternal: (
    opts: { sessionId: string; className?: string; binary?: LcedaBinary }
  ): CliCommandSpec => ({
    binary: opts.binary,
    command: 'doc',
    args: ['external'],
    flags: { 'class-name': opts.className },
    sessionId: opts.sessionId,
  }),
  docFormat: (opts: { className?: string; search?: string; binary?: LcedaBinary } = {}): CliCommandSpec => ({
    binary: opts.binary,
    command: 'doc',
    args: ['format'],
    flags: { 'class-name': opts.className, search: opts.search },
  }),
  formatValidate: (
    opts: { file: string; lenient?: boolean; noSchema?: boolean; maxProblems?: number; binary?: LcedaBinary }
  ): CliCommandSpec => ({
    binary: opts.binary,
    command: 'format',
    args: ['validate'],
    flags: {
      file: opts.file,
      lenient: opts.lenient,
      'no-schema': opts.noSchema,
      'max-problems': opts.maxProblems,
    },
  }),
  invoke: (
    opts: {
      sessionId?: string;
      code?: string;
      codeFile?: string;
      fn?: string;
      args?: Record<string, unknown>;
      extUuid?: string;
      timeoutMs?: number;
      binary?: LcedaBinary;
    }
  ): CliCommandSpec => ({
    binary: opts.binary,
    command: 'invoke',
    flags: {
      code: opts.codeFile ? undefined : opts.code,
      'code-file': opts.codeFile,
      fn: opts.fn,
      args: opts.args ? JSON.stringify(opts.args) : undefined,
      'ext-uuid': opts.extUuid ?? (opts.codeFile || opts.code ? 'eda' : undefined),
      timeout: opts.timeoutMs,
    },
    sessionId: opts.sessionId,
  }),
  mcp: (opts: { mode: 'stdio' } | { mode: 'http'; port: number; host?: string; token: string; cors?: string; binary?: LcedaBinary }): CliCommandSpec => {
    if (opts.mode === 'stdio') return { command: '--mcp', args: ['stdio'] };
    return {
      binary: opts.binary,
      command: '--mcp',
      args: ['http'],
      flags: { port: opts.port, host: opts.host ?? '127.0.0.1', token: opts.token, cors: opts.cors },
    };
  },
};

/**
 * Backwards-compatible helper: renders an `invoke` display command for a JS body.
 * A session id is required by the real CLI; when unknown we render `$S` so the
 * command stays copy-pasteable.
 */
export function formatInvokeCommand(jsBody: string, sessionId?: string): string {
  const { display } = buildCliCommand(
    LcedaCommands.invoke({ sessionId: sessionId || '$S', code: jsBody })
  );
  return display;
}

export type CliMode = 'invoke';

export interface ParsedCliCommand {
  mode: CliMode;
  binary: LcedaBinary;
  subcommand: string;
  args: string[];
  script?: string;
  sessionId?: string;
}

/**
 * Parses a display command back into an argv vector (used by the local bridge,
 * the UI "run command" box, and the MCP `lceda_cli` tool).
 * Supports the modern syntax and the legacy `easyeda-pro exec "<js>"` form.
 */
export function parseCliCommandToArgs(cmd: string): ParsedCliCommand {
  const trimmed = cmd.trim();
  const binary: LcedaBinary = /^easyeda-pro\b/.test(trimmed) ? 'easyeda-pro' : 'lceda-pro';
  const tokens = tokenizeShellLike(trimmed.replace(/^[^\s]+\s*/, ''));
  const first = tokens[0] ?? 'doctor';

  if (first === 'exec') {
    const script = tokens.slice(1).join(' ');
    return { mode: 'invoke', binary, subcommand: 'invoke', args: buildLegacyInvokeArgs(script), script };
  }

  if (first === 'invoke') {
    const codeIdx = tokens.indexOf('--code');
    const codeFileIdx = tokens.indexOf('--code-file');
    const script =
      codeIdx >= 0 ? tokens[codeIdx + 1] : codeFileIdx >= 0 ? undefined : tokens[tokens.length - 1];
    const sessionIdx = tokens.indexOf('--session');
    const sessionId = sessionIdx >= 0 ? tokens[sessionIdx + 1] : undefined;

    if (codeIdx === -1 && codeFileIdx === -1 && tokens.length > 1) {
      // Legacy shape: `invoke --ext-uuid eda "<js>"` (positional payload).
      const last = tokens[tokens.length - 1];
      const legacyScript = last.startsWith('--') ? undefined : last;
      return {
        mode: 'invoke',
        binary,
        subcommand: 'invoke',
        args: buildLegacyInvokeArgs(legacyScript ?? '', sessionId),
        script: legacyScript,
        sessionId,
      };
    }
    return { mode: 'invoke', binary, subcommand: 'invoke', args: tokens, script, sessionId };
  }

  if (first === 'session' || first === 'mode' || first === 'doc' || first === 'format') {
    return { mode: 'invoke', binary, subcommand: first, args: tokens };
  }

  return { mode: 'invoke', binary, subcommand: first, args: tokens };
}

function buildLegacyInvokeArgs(script: string, sessionId?: string): string[] {
  if (shouldUseCodeFile(script)) {
    // Caller (bridge/executor) is responsible for staging the payload.
    const args = ['invoke', '--ext-uuid', 'eda', '--code-file', '-'];
    if (sessionId) args.push('--session', sessionId);
    return args;
  }
  const args = ['invoke', '--ext-uuid', 'eda', '--code', script];
  if (sessionId) args.push('--session', sessionId);
  return args;
}

/** Minimal POSIX-ish tokenizer that understands single/double quotes and backslash escapes. */
export function tokenizeShellLike(input: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[i + 1];
        i += 1;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        out.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1];
      i += 1;
      hasToken = true;
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) out.push(current);
  return out;
}

/* ------------------------------------------------------------------------- *
 * Verified `eda.*` script library (documented APIs only)
 * ------------------------------------------------------------------------- */

/**
 * Small runtime prelude injected into every generated script.
 * - `pick` / `call` tolerate missing APIs (docs may lag the installed client).
 * - `resolveClass` finds the first existing class among candidates and reports it,
 *   because e.g. PCB track primitives are not consistently named across versions.
 */
const PRELUDE = String.raw`
const __num = (v, fb = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const __pick = (o, fn, prop, fb) => {
  try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
  return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
};
const __safe = async (fn, fb) => { try { return await fn(); } catch (e) { return fb; } };
const __arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const __b64 = (blob) => new Promise((res) => {
  try {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result || '').split(',')[1] || '');
    fr.onerror = () => res('');
    fr.readAsDataURL(blob);
  } catch (e) { res(''); }
});
const __cls = (names) => {
  for (const n of names) {
    try { if (eda && eda[n]) return { name: n, api: eda[n] }; } catch (e) {}
  }
  return { name: null, api: null };
};
`;

function script(body: string): string {
  return `${PRELUDE}\n${body.trim()}\n`;
}

export interface ScriptResultHint {
  /** What the script promises to return, for tool descriptions / docs. */
  returns: string;
  /** True when the script mutates the design. */
  mutates: boolean;
}

const LCSC_SAFE_SEARCH_JS = `
const detectRole = (it) => {
  const des = String(it.designator || '').toUpperCase();
  const txt = (String(it.name || '') + ' ' + String(it.value || '') + ' ' + String(it.footprint || '')).toUpperCase();
  if (/^LED|^LD|^DS/.test(des) || (/^D\\d/.test(des) && /LED|发光|红|绿|蓝/.test(txt)) || /LED0805|LED0603|LED1206/.test(txt)) return 'LED';
  if (/^R\\d/.test(des)) return 'RES';
  if (/^C\\d/.test(des)) return 'CAP';
  if (/^D\\d/.test(des)) return 'DIODE';
  if (/NFC|NT3H|ST25|FM11|MIFARE|RFID/.test(txt)) return 'NFC_IC';
  if (/^U\\d|^IC\\d/.test(des)) return 'IC';
  return 'GENERIC';
};
const isCompatibleHit = (hit, role) => {
  if (!hit) return false;
  const fp = String(hit.footprintName || (hit.footprint && hit.footprint.name) || (hit.otherProperty && hit.otherProperty.Footprint) || '').toUpperCase();
  const nm = String(hit.name || '').toUpperCase();
  if (!fp) return true; // getByLcscIds returns exact verified LCSC objects (sometimes omitting footprintName)
  const badIc = /QFN|WQFN|LQFP|TQFP|QFP|BGA|LGA|SOIC|SOP-|SSOP|TSSOP|MSOP|DIP-|CONN|HDR|HEADER|USB|PIN/.test(fp);
  if (role === 'LED') {
    if (badIc || /LED-TH|TH_|DRIVER/.test(fp + ' ' + nm)) return false;
    return /LED|0805|0603|1206|0402/.test(fp) || /LED/.test(nm);
  }
  if (role === 'RES') {
    if (badIc || /LED|CAP|IND|DIODE/.test(fp)) return false;
    return /^R\\d{4}|RES|0402|0603|0805|1206/.test(fp);
  }
  if (role === 'CAP') {
    if (badIc || /LED|RES|IND|DIODE/.test(fp)) return false;
    return /^C\\d{4}|CAP|0402|0603|0805|1206/.test(fp);
  }
  if (role === 'DIODE') {
    if (/QFN|LQFP|QFP|BGA|CONN|HDR/.test(fp)) return false;
    return true;
  }
  if (role === 'NFC_IC') {
    if (/CONN|HDR|LED|R0805|C0805|R0603|C0603/.test(fp)) return false;
    return /SO-|SOIC|TSSOP|XQFN|DFN|UFDFPN|SOP|QFN/.test(fp) || /ST25|NT3H|FM11/.test(nm);
  }
  return true;
};
const lcscCache = new Map();
const prefetchLcscIds = async (ids) => {
  const uniq = [...new Set((ids || []).map((x) => String(x || '').trim().toUpperCase()).filter((x) => /^C\\d{4,}$/.test(x)))];
  if (!uniq.length || !eda.lib_Device || typeof eda.lib_Device.getByLcscIds !== 'function') return;
  const rows = __arr(await __safe(() => eda.lib_Device.getByLcscIds(uniq, undefined, true), []));
  for (const row of rows) {
    if (!row || !row.uuid || !row.libraryUuid) continue;
    const sid = String(row.supplierId || (row.otherProperty && (row.otherProperty['Supplier Part'] || row.otherProperty.LCSC)) || '').trim().toUpperCase();
    if (sid) lcscCache.set(sid, row);
  }
  // When getByLcscIds omits supplierId, map single-request fallbacks lazily inside searchDevice
};
const resolveStandardPassiveLcsc = (role, val, fp) => {
  const v = String(val || '').toUpperCase().replace(/\\s+/g, '');
  const f = String(fp || '').toUpperCase();
  const is0805 = /0805/.test(f);
  if (role === 'RES') {
    if (/5\\.1K|5K1/.test(v)) return is0805 ? 'C17713' : 'C25879';
    if (/10K/.test(v)) return is0805 ? 'C17414' : 'C25804';
    if (/^1K|1\\.0K|1KΩ/.test(v)) return 'C17513';
    if (/220/.test(v)) return 'C17557';
    if (/330/.test(v)) return 'C23138';
  }
  if (role === 'CAP') {
    if (/100N|0\\.1U/.test(v)) return is0805 ? 'C49678' : 'C14663';
    if (/10U/.test(v)) return 'C15849';
    if (/16P/.test(v)) return 'C1644';
    if (/22P/.test(v)) return 'C1653';
    if (/27P/.test(v)) return 'C17526';
  }
  return '';
};
const searchDevice = async (it) => {
  const role = detectRole(it);
  const candidates = [];
  const lcsc = it.lcscPart ? String(it.lcscPart).trim().toUpperCase() : '';
  if (/^C\\d{4,}$/.test(lcsc)) candidates.push({ key: lcsc, exactSupplier: lcsc });
  const mappedStd = !lcsc ? resolveStandardPassiveLcsc(role, it.value || it.name, it.footprint) : '';
  if (mappedStd) candidates.push({ key: mappedStd, exactSupplier: mappedStd });
  if (role === 'NFC_IC') {
    if (it.name) candidates.push({ key: String(it.name).trim() });
    candidates.push(
      { key: 'C5221719', exactSupplier: 'C5221719' },
      { key: 'C3304276', exactSupplier: 'C3304276' },
      { key: 'C2654859', exactSupplier: 'C2654859' },
      { key: 'C710403', exactSupplier: 'C710403' }
    );
  } else if (role === 'LED') {
    candidates.push({ key: /0603/.test(String(it.footprint || '')) ? 'C2286' : 'C84256', exactSupplier: /0603/.test(String(it.footprint || '')) ? 'C2286' : 'C84256' });
  } else if (role === 'RES') {
    if (it.value && it.footprint) candidates.push({ key: (String(it.footprint) + ' ' + String(it.value)).trim() });
    candidates.push({ key: 'C17557', exactSupplier: 'C17557' });
  } else if (role === 'CAP') {
    if (it.value && it.footprint) candidates.push({ key: (String(it.footprint) + ' ' + String(it.value)).trim() });
    candidates.push({ key: 'C49678', exactSupplier: 'C49678' });
  } else if (role === 'DIODE') {
    if (it.name) candidates.push({ key: String(it.name).trim() });
    candidates.push({ key: '1N4148' }, { key: 'SS14' }, { key: 'BAT54S' });
  } else {
    if (it.name) candidates.push({ key: String(it.name).trim() });
    if (it.value && it.footprint) candidates.push({ key: (String(it.footprint) + ' ' + String(it.value)).trim() });
  }
  for (const c of candidates) {
    if (!c.key) continue;
    if (c.exactSupplier) {
      // Official fast-path from easyeda-enhanced-schematic-skill: exact LCSC lookup via getByLcscIds!
      const cached = lcscCache.get(c.exactSupplier);
      if (cached && isCompatibleHit(cached, role)) return { hit: cached, key: c.key, role };
      if (eda.lib_Device && typeof eda.lib_Device.getByLcscIds === 'function') {
        const direct = __arr(await __safe(() => eda.lib_Device.getByLcscIds([c.exactSupplier], undefined, true), []));
        const exactDirect = direct.find((h) => {
          const sid = String(h && (h.supplierId || (h.otherProperty && (h.otherProperty['Supplier Part'] || h.otherProperty.LCSC))) || '').trim().toUpperCase();
          return h && h.uuid && h.libraryUuid && sid === c.exactSupplier && isCompatibleHit(h, role);
        });
        if (exactDirect) {
          lcscCache.set(c.exactSupplier, exactDirect);
          return { hit: exactDirect, key: c.key, role };
        }
      }
      const hits = __arr(await __safe(() => eda.lib_Device.search(c.key, undefined, undefined, undefined, 10, 1), []));
      const exact = hits.find((h) => String(h.supplierId || '').toUpperCase() === c.exactSupplier && isCompatibleHit(h, role));
      if (exact) return { hit: exact, key: c.key, role };
      continue;
    }
    const hits = __arr(await __safe(() => eda.lib_Device.search(c.key, undefined, undefined, undefined, 10, 1), []));
    const valid = hits.find((h) => isCompatibleHit(h, role));
    if (valid) return { hit: valid, key: c.key, role };
  }
  return null;
};
const setDesignatorOfficial = async (comp, pid, des) => {
  if (!des) return;
  try {
    if (comp && typeof comp.toAsync === 'function') {
      const ac = comp.toAsync();
      if (ac && typeof ac.setState_Designator === 'function') {
        ac.setState_Designator(String(des));
        await ac.done();
        return;
      }
    }
  } catch (e) {}
  if (pid && eda.sch_PrimitiveComponent && typeof eda.sch_PrimitiveComponent.modify === 'function') {
    await __safe(() => eda.sch_PrimitiveComponent.modify(pid, { designator: String(des) }), null);
  }
};
const fanoutPinOfficial = async (rp, net, compX, compY, pinIdx = 0, pinCount = 2) => {
  const px = __num(__pick(rp, 'getState_X', 'x', NaN));
  const py = __num(__pick(rp, 'getState_Y', 'y', NaN));
  if (!Number.isFinite(px) || !Number.isFinite(py)) return { wired: 0, flag: 0, port: 0 };
  // Official EasyEDA pin rotation convention (easyeda-enhanced-schematic-skill v1.2.0):
  // 0=right, 180=left, 270=up, 90=down
  const rawRot = __pick(rp, 'getState_Rotation', 'rotation', null);
  const rot = rawRot !== null && rawRot !== undefined && Number.isFinite(Number(rawRot)) ? ((Number(rawRot) % 360) + 360) % 360 : null;
  let fx = px, fy = py, flagRot = 0;
  const stub = pinCount >= 16 ? (pinIdx % 2 === 0 ? 20 : 50) : 20;
  if (rot === 0) { fx = px + stub; flagRot = 0; }
  else if (rot === 180) { fx = px - stub; flagRot = 180; }
  else if (rot === 90) { fy = py + stub; flagRot = 90; }
  else if (rot === 270) { fy = py - stub; flagRot = 270; }
  else {
    const dx = px - compX, dy = py - compY;
    if (Math.abs(dx) >= Math.abs(dy)) { fx = px + (dx >= 0 ? stub : -stub); flagRot = dx >= 0 ? 0 : 180; }
    else { fy = py + (dy >= 0 ? stub : -stub); flagRot = dy >= 0 ? 90 : 270; }
  }
  let flag = 0, port = 0;
  if (/^(GND|AGND|DGND|PGND|VSS)$/i.test(net)) {
    const f = await __safe(() => eda.sch_PrimitiveComponent.createNetFlag('Ground', net, fx, fy, 0, false), null);
    if (f) flag = 1;
  } else if (/^(VCC|VDD|3V3|5V|VBUS|VBUS_5V|5V_IN|V_RF|VCC_RF|VOUT|VIN)$/i.test(net)) {
    const f = await __safe(() => eda.sch_PrimitiveComponent.createNetFlag('Power', net, fx, fy, 0, false), null);
    if (f) flag = 1;
  }
  const w = await __safe(() => eda.sch_PrimitiveWire.create([px, py, fx, fy], net), null);
  if (w && !flag && eda.sch_PrimitiveAttribute?.createNetLabel) {
    const label = await __safe(() => eda.sch_PrimitiveAttribute.createNetLabel(fx, fy, net), null);
    if (label) port = 1;
  }
  return { wired: w ? 1 : 0, flag, port };
};
const normalizePinTok = (s) => {
  const u = String(s || '').trim().toUpperCase();
  if (/^(DP|DP1|DP2|D\\+|UD\\+|USB_DP|USB_D\\+)$/.test(u)) return '__USB_DP__';
  if (/^(DN|DN1|DN2|D-|DM|UD-|USB_DM|USB_DN|USB_D-)$/.test(u)) return '__USB_DM__';
  if (/^(GND|VSS|GND1|GND2|VSS1|VSS2|VSS_1|VSS_2|AVSS|DGND|PGND)$/.test(u)) return '__GND__';
  if (/^(VBUS|VBUS1|VBUS2)$/.test(u)) return '__VBUS__';
  if (/^(VCC|VDD|VDD1|VDD2|AVDD|VDDA)$/.test(u)) return u.replace(/\\d+$/, '');
  return u;
};
const matchExpectedPin = (rpNum, rpName, pIdx, realPinCount, expectedPins, designator) => {
  if (!Array.isArray(expectedPins) || expectedPins.length === 0) return null;
  const desigU = String(designator || '').trim().toUpperCase();
  const numU = String(rpNum || '').trim().toUpperCase();
  const nameU = String(rpName || '').trim().toUpperCase();
  // 4-pin tactile switches (1/A & 2/B internally shorted, 3/C & 4/D internally shorted):
  // bind net 0 to pin 1(A) and net 1 to pin 3(C) across the switch contact, leave 2 & 4 unconnected.
  if (/^SW/.test(desigU) && realPinCount === 4 && expectedPins.length === 2) {
    if (numU === '1' || nameU === 'A') return expectedPins[0];
    if (numU === '3' || nameU === 'C') return expectedPins[1];
    return null;
  }
  // Crystal pin-count mismatch guard (e.g. 2-pin symbol for 4-pin spec or vice-versa)
  if (/^(Y|XTAL)/.test(desigU)) {
    const sigPins = expectedPins.filter((ep) => normalizePinTok(ep.net || ep.name) !== '__GND__');
    if (realPinCount === 2 && expectedPins.length >= 3 && sigPins.length >= 2) {
      if (pIdx === 0 || numU === '1') return sigPins[0];
      if (pIdx === 1 || numU === '2' || numU === '3') return sigPins[1];
    }
    if (realPinCount === 4 && expectedPins.length === 2) {
      if (numU === '1' || nameU === 'X1') return expectedPins[0];
      if (numU === '3' || nameU === 'X2') return expectedPins[1];
      return { number: numU, name: 'GND', net: 'GND' };
    }
  }
  const hasGndExpected = expectedPins.some((ep) => normalizePinTok(ep.net || ep.name) === '__GND__');
  const isShell = /^(EH|SHIELD|SHELL|MOUNT|MP|CASE|TAB_GND)$/.test(nameU) ||
    (realPinCount >= 12 && /^(13|14|S1|S2|S3|S4|SH1|SH2|SH3|SH4)$/.test(numU));
  if (isShell) {
    const expShell = expectedPins.find((ep) => /^(EH|SHIELD|SHELL|MOUNT|MP|CASE)$/.test(String(ep.name || '').trim().toUpperCase()) || String(ep.number || '').trim().toUpperCase() === numU);
    if (expShell) return expShell;
    return hasGndExpected ? { number: numU, name: 'SHELL', net: 'GND' } : null;
  }
  // Explicit pin numbers disambiguate repeated names on headers, passives and USB-C.
  const exactNumber = expectedPins.find((ep) => String(ep.number || '').trim().toUpperCase() === numU);
  if (exactNumber) return exactNumber;
  const mergedUsbNumber = /^([AB]\\d+)([AB]\\d+)$/.exec(numU);
  if (mergedUsbNumber) {
    const matches = expectedPins.filter((ep) => mergedUsbNumber.slice(1).includes(String(ep.number).toUpperCase()));
    if (matches.length && matches.every((ep) => ep.net === matches[0].net)) return matches[0];
  }
  const canonName = normalizePinTok(nameU);
  // Split ONLY on '-', '/', ',', whitespace (NEVER on '_' so OSC_IN vs OSC32_IN stay atomic)
  const realAliases = nameU ? nameU.split(/[-/\\s,]+/).filter(Boolean) : [];
  if (nameU && !/^\\d+$/.test(nameU)) {
    const exactName = expectedPins.find((ep) => {
      const en = String(ep.name || '').trim().toUpperCase();
      return en && (en === nameU || normalizePinTok(en) === canonName);
    });
    if (exactName) return exactName;
    const segHit = expectedPins.find((ep) => {
      const en = String(ep.name || '').trim().toUpperCase();
      if (!en || /^\\d+$/.test(en)) return false;
      const expAliases = en.split(/[-/\\s,]+/).filter(Boolean);
      return realAliases.some((ra) => {
        const cra = normalizePinTok(ra);
        return expAliases.some((ea) => {
          if (ra === ea) return true;
          const cea = normalizePinTok(ea);
          return cra.indexOf('__') === 0 && cra === cea;
        });
      });
    });
    if (segHit) return segHit;
  }
  const numHit = expectedPins.find((ep) => String(ep.number || '').trim().toUpperCase() === numU);
  if (numHit) {
    const en = String(numHit.name || '').trim().toUpperCase();
    if (canonName === '__GND__' && en && !/^(\\d+|GND|VSS|AVSS)$/.test(en) && normalizePinTok(en) !== '__GND__') {
      return null;
    }
    return numHit;
  }
  if (realPinCount <= 2 && expectedPins[pIdx]) return expectedPins[pIdx];
  return null;
};
`;

const REAL_PAD_ROUTING_JS = `
// 0. Create any standalone bare SMD pads (e.g. NFC COB 5x2.2mm oval pads without physical IC!)
const allCustomPads = spec.pcbCustomPads || spec.customPads || [];
let customPadsCreated = 0;
let lastCustomLabel = null;
for (const cp of allCustomPads) {
  const layerId = cp.layer === 'BOTTOM' ? 2 : 1;
  const wMil = Math.max(12, Math.round((Number(cp.widthMm) || 2.2) * MM * 100) / 100);
  const hMil = Math.max(12, Math.round((Number(cp.heightMm) || 5.0) * MM * 100) / 100);
  const shp = String(cp.shape || 'OVAL').toUpperCase();
  const shapeTuple = shp === 'RECT' ? ['RECT', wMil, hMil, 0] : shp === 'ELLIPSE' ? ['ELLIPSE', wMil, hMil] : ['OVAL', wMil, hMil];
  const created = await __safe(
    () => eda.pcb_PrimitivePad.create(layerId, String(cp.padNumber || 'P1'), toX(cp.x), toY(cp.y), Number(cp.rotation) || 0, shapeTuple, String(cp.net || ''), null),
    null
  );
  if (created) customPadsCreated += 1;
  if (cp.label) lastCustomLabel = { text: String(cp.label), x: Number(cp.x), y: Number(cp.y) + Number(cp.heightMm || 5) / 2 + 1.2 };
}
if (lastCustomLabel && eda.pcb_PrimitiveString && typeof eda.pcb_PrimitiveString.create === 'function') {
  const avgX = allCustomPads.reduce((s, p) => s + Number(p.x || 0), 0) / (allCustomPads.length || 1);
  await __safe(() => eda.pcb_PrimitiveString.create(3, toX(avgX), toY(lastCustomLabel.y), lastCustomLabel.text, undefined, 32, 6, 0, 0, false, false, 0, false), null);
}

// 1. Draw NFC spiral coil traces & pre-routed NFC feed/LED traces (exact smooth geometry)
const allTracks = spec.pcbTracks || spec.tracks || [];
const allVias = spec.pcbVias || spec.vias || [];
const coilNetSet = new Set();
const preRoutedNetSet = new Set();
for (const trk of allTracks) {
  const tid = String(trk.id || '');
  const isCoil = tid.indexOf('nfc-') === 0;
  if (!isCoil) continue;
  const tpts = Array.isArray(trk.points) ? trk.points : [];
  if (tpts.length < 2) continue;
  const layerId = trk.layer === 'BOTTOM' ? 2 : 1;
  const wMil = Math.max(8, Math.round((Number(trk.widthMm) || 0.35) * MM * 10) / 10);
  const net = String(trk.net || '');
  if (net) {
    coilNetSet.add(net.toUpperCase());
    if (tid.indexOf('nfc-led-') === 0) preRoutedNetSet.add(net.toUpperCase());
  }
  for (let i = 0; i + 1 < tpts.length; i++) {
    const a = tpts[i], b = tpts[i + 1];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.02) continue;
    const seg = await __safe(() => eda.pcb_PrimitiveLine.create(net, layerId, toX(a.x), toY(a.y), toX(b.x), toY(b.y), wMil, false), null);
    if (seg) trackSegsDrawn += 1;
  }
}

// 2. Use actual pad geometry for footprint spacing. Leave general-board routing to the designer.
const realPads = eda.pcb_PrimitivePad ? __arr(await __safe(() => eda.pcb_PrimitivePad.getAll(), [])) : [];
const isNfcCoilBoard = allCustomPads.length > 0 || coilNetSet.size > 0;

if (!isNfcCoilBoard && eda.pcb_PrimitiveComponent && typeof eda.pcb_PrimitiveComponent.getAll === 'function' && typeof eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId === 'function') {
  const placedComps = __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAll(), []));
  const edgeLockedPids = new Set();
  const inspectConnPads = async (pid, cx, cy) => {
    const pads = __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let sigSumX = 0, sigSumY = 0, sigCnt = 0;
    let hasUsbPad = false;
    for (const rp of pads) {
      const rx = __num(__pick(rp, 'getState_X', 'x', NaN));
      const ry = __num(__pick(rp, 'getState_Y', 'y', NaN));
      const pn = String(__pick(rp, 'getState_PadNumber', 'padNumber', '')).trim().toUpperCase();
      const nt = String(__pick(rp, 'getState_Net', 'net', '')).trim().toUpperCase();
      if (pn === 'A4B9' || pn === 'A1B12' || nt === 'CC1' || nt === 'CC2' || nt === 'VBUS_5V') hasUsbPad = true;
      if (Number.isFinite(rx) && Number.isFinite(ry)) {
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
        if (ry < minY) minY = ry;
        if (ry > maxY) maxY = ry;
        if (/^[AB]\\d/.test(pn) || /^(VBUS|VBUS_5V|CC1|CC2|USB_DP|USB_DM|DP|DM)$/.test(nt)) {
          sigSumX += rx; sigSumY += ry; sigCnt += 1;
        }
      }
    }
    const dx = sigCnt > 0 ? (sigSumX / sigCnt - cx) : 0;
    const dy = sigCnt > 0 ? (sigSumY / sigCnt - cy) : 0;
    return { pads, minX, maxX, minY, maxY, dx, dy, sigCnt, hasUsbPad };
  };
  for (const pc of placedComps) {
    const pid = __pick(pc, 'getState_PrimitiveId', 'primitiveId', null);
    if (!pid) continue;
    let cx = __num(__pick(pc, 'getState_X', 'x', NaN));
    let cy = __num(__pick(pc, 'getState_Y', 'y', NaN));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    const des = String(__pick(pc, 'getState_Designator', 'designator', '')).trim().toUpperCase();
    const nm = String(__pick(pc, 'getState_Name', 'name', '')).trim().toUpperCase();
    let info = await inspectConnPads(pid, cx, cy);
    const isUsb = /(USB|TYPE-?C)/.test(des + ' ' + nm) || (info.hasUsbPad && info.sigCnt >= 4);
    if (!isUsb || info.sigCnt < 2) continue;
    const dLeft = cx - OX;
    const dRight = (OX + W * MM) - cx;
    const dBottom = cy - OY;
    const dTop = (OY + H * MM) - cy;
    const targetEdge = dLeft <= Math.min(dRight, dBottom, dTop) + 200 ? 'left' :
      dRight <= Math.min(dBottom, dTop) ? 'right' : (dTop <= dBottom ? 'top' : 'bottom');
    const checkDir = (d) => {
      if (targetEdge === 'left') return d.dx > 15 && Math.abs(d.dx) >= Math.abs(d.dy);
      if (targetEdge === 'right') return d.dx < -15 && Math.abs(d.dx) >= Math.abs(d.dy);
      if (targetEdge === 'top') return d.dy < -15 && Math.abs(d.dy) >= Math.abs(d.dx);
      return d.dy > 15 && Math.abs(d.dy) >= Math.abs(d.dx);
    };
    if (!checkDir(info)) {
      for (const r of [270, 90, 180, 0]) {
        await __safe(() => eda.pcb_PrimitiveComponent.modify(pid, { rotation: r }), null);
        await new Promise((res) => setTimeout(res, 60));
        info = await inspectConnPads(pid, cx, cy);
        if (checkDir(info)) break;
      }
    }
    if (Number.isFinite(info.minX) && Number.isFinite(info.maxX)) {
      let shiftX = 0, shiftY = 0;
      if (targetEdge === 'left') shiftX = (OX + 45) - info.minX;
      else if (targetEdge === 'right') shiftX = (OX + W * MM - 45) - info.maxX;
      else if (targetEdge === 'top') shiftY = (OY + H * MM - 45) - info.maxY;
      else shiftY = (OY + 45) - info.minY;
      if (Math.abs(shiftX) > 5 || Math.abs(shiftY) > 5) {
        cx = Math.round((cx + shiftX) * 100) / 100;
        cy = Math.round((cy + shiftY) * 100) / 100;
        await __safe(() => eda.pcb_PrimitiveComponent.modify(pid, { x: cx, y: cy }), null);
        await new Promise((res) => setTimeout(res, 60));
      }
    }
    edgeLockedPids.add(pid);
  }

  const compBoxes = [];
  for (const pc of placedComps) {
    const pid = __pick(pc, 'getState_PrimitiveId', 'primitiveId', null);
    if (!pid) continue;
    const cx = __num(__pick(pc, 'getState_X', 'x', NaN));
    const cy = __num(__pick(pc, 'getState_Y', 'y', NaN));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    const pads = __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []));
    let minX = cx - 40, maxX = cx + 40, minY = cy - 40, maxY = cy + 40;
    for (const rp of pads) {
      const rx = __num(__pick(rp, 'getState_X', 'x', NaN));
      const ry = __num(__pick(rp, 'getState_Y', 'y', NaN));
      if (Number.isFinite(rx) && Number.isFinite(ry)) {
        if (rx - 65 < minX) minX = rx - 65;
        if (rx + 65 > maxX) maxX = rx + 65;
        if (ry - 65 < minY) minY = ry - 65;
        if (ry + 65 > maxY) maxY = ry + 65;
      }
    }
    compBoxes.push({ pid, locked: edgeLockedPids.has(pid), x: cx, y: cy, offL: cx - minX, offR: maxX - cx, offD: cy - minY, offU: maxY - cy, moved: false });
  }
  const bMinX = OX + 40, bMaxX = OX + W * MM - 40, bMinY = OY + 40, bMaxY = OY + H * MM - 40;
  for (let pass = 0; pass < 40; pass++) {
    let anyPush = false;
    for (let i = 0; i < compBoxes.length; i++) {
      for (let j = i + 1; j < compBoxes.length; j++) {
        const a = compBoxes[i], b = compBoxes[j];
        if (a.locked && b.locked) continue;
        const al = a.x - a.offL, ar = a.x + a.offR, ab = a.y - a.offD, at = a.y + a.offU;
        const bl = b.x - b.offL, br = b.x + b.offR, bb = b.y - b.offD, bt = b.y + b.offU;
        const ox = Math.min(ar, br) - Math.max(al, bl);
        const oy = Math.min(at, bt) - Math.max(ab, bb);
        if (ox > 0 && oy > 0) {
          anyPush = true;
          if (a.locked || b.locked) {
            const mover = a.locked ? b : a;
            const anchor = a.locked ? a : b;
            if (ox <= oy) {
              const dir = mover.x <= anchor.x ? -1 : 1;
              mover.x = Math.max(bMinX + mover.offL, Math.min(bMaxX - mover.offR, mover.x + dir * (ox + 35)));
            } else {
              const dir = mover.y <= anchor.y ? -1 : 1;
              mover.y = Math.max(bMinY + mover.offD, Math.min(bMaxY - mover.offU, mover.y + dir * (oy + 35)));
            }
            mover.moved = true;
          } else if (ox <= oy) {
            const push = ox / 2 + 25;
            const dir = a.x <= b.x ? -1 : 1;
            a.x = Math.max(bMinX + a.offL, Math.min(bMaxX - a.offR, a.x + dir * push));
            b.x = Math.max(bMinX + b.offL, Math.min(bMaxX - b.offR, b.x - dir * push));
            a.moved = true;
            b.moved = true;
          } else {
            const push = oy / 2 + 25;
            const dir = a.y <= b.y ? -1 : 1;
            a.y = Math.max(bMinY + a.offD, Math.min(bMaxY - a.offU, a.y + dir * push));
            b.y = Math.max(bMinY + b.offD, Math.min(bMaxY - b.offU, b.y - dir * push));
            a.moved = true;
            b.moved = true;
          }
        }
      }
    }
    if (!anyPush) break;
  }
  let anyComponentMoved = false;
  for (const cb of compBoxes) {
    if (cb.moved) {
      anyComponentMoved = true;
      await __safe(() => eda.pcb_PrimitiveComponent.modify(cb.pid, { x: Math.round(cb.x * 100) / 100, y: Math.round(cb.y * 100) / 100 }), null);
    }
  }
  if (anyComponentMoved) {
    await new Promise((r) => setTimeout(r, 200));
  }
}

// IMPORTANT: On non-NFC general boards, NEVER draw mismatched synthetic autoLayoutEngine tracks onto real LCSC footprints!
if (isNfcCoilBoard) {
  for (const trk of allTracks) {
    const isCoil = String(trk.id || '').indexOf('nfc-') === 0;
    if (isCoil) continue;
    const tpts = Array.isArray(trk.points) ? trk.points : [];
    if (tpts.length < 2) continue;
    const layerId = trk.layer === 'BOTTOM' ? 2 : 1;
    const wMil = Math.max(6, Math.round((Number(trk.widthMm) || 0.25) * MM * 10) / 10);
    const net = String(trk.net || '');
    for (let i = 0; i + 1 < tpts.length; i++) {
      const a = tpts[i], b = tpts[i + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.02) continue;
      const seg = await __safe(() => eda.pcb_PrimitiveLine.create(net, layerId, toX(a.x), toY(a.y), toX(b.x), toY(b.y), wMil, false), null);
      if (seg) trackSegsDrawn += 1;
    }
  }
  for (const v of allVias) {
    if (String(v.id || '').startsWith('nfc-')) continue;
    const drillMil = Math.max(10, Math.round((Number(v.drillMm) || 0.3) * MM * 10) / 10);
    const outerMil = Math.max(drillMil + 8, Math.round((Number(v.outerMm) || 0.6) * MM * 10) / 10);
    const via = await __safe(() => eda.pcb_PrimitiveVia.create(String(v.net || ''), toX(v.x), toY(v.y), drillMil, outerMil), null);
    if (via) viasDrawn += 1;
  }
}

for (const v of allVias) {
  if (!String(v.id || '').startsWith('nfc-')) continue;
  const drillMil = Math.max(10, Math.round((Number(v.drillMm) || 0.3) * MM * 10) / 10);
  const outerMil = Math.max(drillMil + 8, Math.round((Number(v.outerMm) || 0.6) * MM * 10) / 10);
  const via = await __safe(() => eda.pcb_PrimitiveVia.create(String(v.net || ''), toX(v.x), toY(v.y), drillMil, outerMil), null);
  if (via) viasDrawn += 1;
}
`;

const PCB_POURS_JS = `
const zonesSpec = Array.isArray(spec.pcbZones) ? spec.pcbZones : (Array.isArray(spec.zones) ? spec.zones : []);
if (zonesSpec.length && eda.pcb_PrimitivePour && typeof eda.pcb_PrimitivePour.create === 'function') {
  const existingPours = await __safe(() => eda.pcb_PrimitivePour.getAll(), []);
  for (const ep of (Array.isArray(existingPours) ? existingPours : [])) {
    const lbl = String(__pick(ep, 'getState_Label', 'label', '') || '');
    const pid = __pick(ep, 'getState_PrimitiveId', 'primitiveId', null);
    if (pid && lbl.indexOf('AI_POUR') >= 0) {
      await __safe(() => eda.pcb_PrimitivePour.delete(pid), null);
    }
  }
  const touchedLayers = new Set();
  for (const z of zonesSpec) {
    const net = String(z.net || 'GND');
    const layerId = String(z.layer || '').toUpperCase() === 'BOTTOM' ? 2 : 1;
    const rx = toX(Number(z.x) || 0);
    const ryTop = toY(Number(z.y) || 0);
    const wMil = Math.max(40, (Number(z.width) || W) * MM);
    const hMil = Math.max(40, (Number(z.height) || H) * MM);
    let poly = null;
    if (eda.pcb_MathPolygon && typeof eda.pcb_MathPolygon.createPolygon === 'function') {
      poly = await __safe(() => eda.pcb_MathPolygon.createPolygon(['R', rx, ryTop, wMil, hMil, 0, 0]), null);
    }
    if (!poly && eda.pcb_MathPolygon && typeof eda.pcb_MathPolygon.createComplexPolygon === 'function') {
      poly = await __safe(() => eda.pcb_MathPolygon.createComplexPolygon([['R', rx, ryTop, wMil, hMil, 0, 0]]), null);
    }
    if (!poly) continue;
    let res = await __safe(() => eda.pcb_PrimitivePour.create(net, layerId, poly, 'solid', false, 'AI_POUR_' + net, 5, 10, false), null);
    if (!res) {
      res = await __safe(() => eda.pcb_PrimitivePour.create(net, layerId, poly, 'solid', false, 'AI_POUR_' + net), null);
    }
    if (res) {
      zonesDrawn += 1;
      touchedLayers.add(layerId);
    }
  }
  for (const lid of touchedLayers) {
    await __safe(() => eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(lid), null);
  }
  if (zonesDrawn > 0) {
    await __safe(() => eda.pcb_PrimitivePour.rebuildAllCopperRegions(), null);
  }
}
`;

const PCB_DRC_CHECK_JS = `
const drcRes = await __safe(() => eda.pcb_Drc.check(true, false, true), null);
if (Array.isArray(drcRes)) {
  for (const cat of drcRes) officialDrcCount += Number(cat && cat.count) || 0;
}
const rawDetailed = await __safe(() => (eda.pcb_Drc && typeof eda.pcb_Drc.checkDetailed === 'function' ? eda.pcb_Drc.checkDetailed() : null), null);
const detailedList = Array.isArray(rawDetailed)
  ? rawDetailed
  : (rawDetailed && Array.isArray(rawDetailed.violations) ? rawDetailed.violations : []);
for (const v of detailedList.slice(0, 25)) {
  drcViolations.push({
    category: String((v && (v.category || v.type || v.ruleName)) || 'DRC'),
    message: String((v && (v.message || v.description || v.error || v.name)) || JSON.stringify(v)).slice(0, 180),
    layer: v && v.layer != null ? String(v.layer) : undefined,
  });
}
`;

export const LcedaScripts = {
  /** Environment / readiness probe that never mutates the design. */
  probeEnvironment(): string {
    return script(`
const env = eda.sys_Environment;
const out = {
  isClient: await __safe(() => env.isClient(), null),
  halfOffline: await __safe(() => env.isHalfOfflineMode(), null),
  editorVersion: await __safe(() => env.getEditorCurrentVersion(), null),
};
let projects = [];
try {
  const info = await eda.dmt_Project.getCurrentProjectInfo();
  projects = __arr(info && info.data ? info.data : info).map((b) => ({
    uuid: b.uuid, name: b.name,
    schematic: b.schematic ? { name: b.schematic.name, pages: __arr(b.schematic.page).map((p) => p.name) } : null,
    pcb: b.pcb ? { name: b.pcb.name, uuid: b.pcb.uuid } : null,
  }));
} catch (e) { projects = []; }
return { ...out, projects };
`);
  },

  /** Triggers native ERC + PCB DRC and returns verbose violation details. */
  runDrcErc(): string {
    return script(`
const erc = await __safe(async () => {
  await eda.sch_Document.save();
  await __safe(() => eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 }), null);
  const verbose = await eda.sch_Drc.check(true, false, true);
  return __arr(verbose).map((v) => ({
    rule: v && v.rule, type: v && v.type,
    primitives: __arr(v && v.primitives).map((p) => (p && (p.name || p.designator)) || String(p)),
  }));
}, { error: 'sch_Drc unavailable' });
const drcPassed = await __safe(() => eda.pcb_Drc.check(true, false, false), null);
const drc = drcPassed ? [] : await __safe(async () => __arr(await eda.pcb_Drc.checkDetailed()).map((v) => ({
  rule: v && v.rule, type: v && v.type,
  primitives: __arr(v && v.primitives).map((p) => (p && (p.name || p.designator)) || String(p)),
})), []);
return {
  erc: { count: __arr(erc).length, violations: __arr(erc) },
  drc: { passed: Boolean(drcPassed), count: __arr(drc).length, violations: __arr(drc) },
};
`);
  },

  /** Opens a schematic page or the PCB so document-level APIs become available. */
  openDocument(kind: 'schematic' | 'pcb'): string {
    return script(`
const info = await eda.dmt_Project.getCurrentProjectInfo();
const board = __arr(info && info.data ? info.data : info)[0];
if (!board) throw new Error('No active board in this project');
const target = ${kind === 'pcb' ? 'board.pcb && board.pcb.uuid' : '(board.schematic && __arr(board.schematic.page)[0] || {}).uuid'};
if (!target) throw new Error('Target document not found: ${kind}');
const tabId = await eda.dmt_EditorControl.openDocument(target);
await __safe(() => eda.dmt_EditorControl.waitForDocumentReady(tabId), null);
return { opened: '${kind}', tabId, target };
`);
  },

  /** Updates a schematic component value / LCSC part number through the Source API. */
  updateComponentValue(designator: string, newValue: string, newLcscPart?: string): string {
    return script(`
const info = await eda.dmt_Project.getCurrentProjectInfo();
const b = __arr(info && info.data ? info.data : info)[0] || {};
const ctx = { projectId: b.uuid, schematicName: b.schematic && b.schematic.name, pageName: b.schematic && __arr(b.schematic.page)[0] && __arr(b.schematic.page)[0].name };
const all = await eda.sch_PrimitiveComponent.getAll();
const target = __arr(all).find((c) => String(__pick(c, 'getState_Designator', 'designator', '')) === ${JSON.stringify(
      designator
    )});
if (!target) return { ok: false, error: 'Component not found: ' + ${JSON.stringify(designator)} };
const pid = __pick(target, 'getState_PrimitiveId', 'primitiveId', null) || __pick(target, 'getState_Uuid', 'uuid', null);
const res = await eda.sch_SourcePrimitiveComponent.update({
  ...ctx,
  primitiveId: pid,
  value: ${JSON.stringify(newValue)},
  ${newLcscPart ? `supplierId: ${JSON.stringify(newLcscPart)},` : ''}
});
await __safe(() => eda.sch_SourceDocument.waitForPersistReady({ projectId: ctx.projectId, timeoutMs: 60000 }), null);
return { ok: !!(res && res.ok !== false), designator: ${JSON.stringify(designator)}, value: ${JSON.stringify(
      newValue
    )}, source: res };
`);
  },

  /** Moves a PCB footprint to absolute board coordinates (mm→mil handled by caller). */
  moveFootprint(designator: string, x: number, y: number): string {
    return script(`
const all = await eda.pcb_PrimitiveComponent.getAll();
const fp = __arr(all).find((c) => String(__pick(c, 'getState_Designator', 'designator', '')) === ${JSON.stringify(
      designator
    )});
if (!fp) return { ok: false, error: 'Footprint not found: ' + ${JSON.stringify(designator)} };
const pid = __pick(fp, 'getState_PrimitiveId', 'primitiveId', null) || __pick(fp, 'getState_Uuid', 'uuid', null);
const res = await eda.pcb_PrimitiveComponent.modify(pid, { x: ${Number(x.toFixed(3))}, y: ${Number(y.toFixed(3))} });
return { ok: true, moved: ${JSON.stringify(designator)}, x: ${Number(x.toFixed(3))}, y: ${Number(
      y.toFixed(3)
    )}, res };
`);
  },

  /** Widens every track of a net. Probes several class names because PCB track API naming varies. */
  widenNetTracks(net: string, widthMm: number): string {
    return script(`
const net = ${JSON.stringify(net)};
const width = ${Number(widthMm.toFixed(3))};
const candidates = __cls(['pcb_PrimitiveLine', 'pcb_PrimitiveTrack', 'pcb_PrimitiveWire']);
if (!candidates.api || !candidates.api.getAll) return { ok: false, error: 'No PCB track primitive class available' };
const all = __arr(await candidates.api.getAll());
const matched = all.filter((t) => String(__pick(t, 'getState_Net', 'net', '')) === net);
let updated = 0;
for (const t of matched) {
  const pid = __pick(t, 'getState_PrimitiveId', 'primitiveId', null) || __pick(t, 'getState_Uuid', 'uuid', null);
  const res = await __safe(() => candidates.api.modify(pid, { lineWidth: width }), null);
  if (res !== null) updated += 1;
}
return { ok: updated > 0, trackClass: candidates.name, net, matched: matched.length, updated, widthMm: width };
`);
  },

  /** Resizes vias of a net (drill / outer diameter). */
  updateViasByNet(net: string, drillMm: number, outerMm: number): string {
    return script(`
const vias = __arr(await __safe(() => eda.pcb_PrimitiveVia.getAll(), []));
const matched = vias.filter((v) => String(__pick(v, 'getState_Net', 'net', '')) === ${JSON.stringify(net)});
let updated = 0;
for (const v of matched) {
  const pid = __pick(v, 'getState_PrimitiveId', 'primitiveId', null) || __pick(v, 'getState_Uuid', 'uuid', null);
  const res = await __safe(() => eda.pcb_PrimitiveVia.modify(pid, { holeDiameter: ${Number(
    drillMm
  )}, diameter: ${Number(outerMm)} }), null);
  if (res !== null) updated += 1;
}
return { ok: updated > 0, net: ${JSON.stringify(net)}, matched: matched.length, updated, drillMm: ${Number(
      drillMm
    )}, outerMm: ${Number(outerMm)} };
`);
  },

  /** Design → Import Changes (schematic → PCB), then re-runs both checks. */
  importChangesAndRunDrc(): string {
    return script(`
const imported = await __safe(() => eda.pcb_Document.importChanges(undefined, true), null);
await __safe(() => eda.pcb_Document.save(), null);
const drcPassed = await __safe(() => eda.pcb_Drc.check(true, false, false), null);
const erc = await __safe(async () => __arr(await eda.sch_Drc.check(true, false, true)).length, null);
return { ok: true, imported: imported !== null, drcPassed: Boolean(drcPassed), ercViolationCount: erc };
`);
  },

  /**
   * Places real schematic components inside the active EasyEDA Pro schematic tab
   * by resolving each LCSC C-number / part name via `eda.lib_Device.search` and
   * placing the returned `ILIB_DeviceSearchItem` with `eda.sch_PrimitiveComponent.create`.
   */
  createComponentsBatch(
    items: Array<{
      designator: string;
      name?: string;
      deviceName?: string;
      value: string;
      lcscPart?: string;
      x: number;
      y: number;
      rotation?: number;
      mirror?: boolean;
      libraryUuid?: string;
    }>
  ): string {
    const payload = JSON.stringify(items);
    return script(`
const curDoc = await __safe(() => (eda.dmt_SelectControl && eda.dmt_SelectControl.getCurrentDocumentInfo ? eda.dmt_SelectControl.getCurrentDocumentInfo() : null), null);
const docType = curDoc && (curDoc.documentType ?? curDoc.type);
if (docType !== undefined && docType !== 1 && String(docType).toUpperCase() !== 'SCHEMATIC' && String(docType).toUpperCase() !== 'SCH') {
  return { ok: false, error: '当前激活标签不是原理图页面（documentType=' + String(docType) + '），请先在嘉立创 EDA 中打开或新建一张原理图后再点击放置器件。' };
}
const items = ${payload};
const created = [];
for (const it of items) {
  const key = (it.lcscPart && /^C\\d{4,}$/i.test(String(it.lcscPart).trim()))
    ? String(it.lcscPart).trim().toUpperCase()
    : String(it.name || it.deviceName || it.value || '').trim();
  if (!key) {
    created.push({ designator: it.designator, ok: false, error: '缺少检索型号或立创编号' });
    continue;
  }
  const hits = __arr(await __safe(() => eda.lib_Device.search(key, it.libraryUuid || undefined, undefined, undefined, 10, 1), []));
  const hit = (it.lcscPart ? hits.find((h) => String(h.supplierId || '').toUpperCase() === String(it.lcscPart).trim().toUpperCase()) : null) || hits[0];
  if (!hit) {
    created.push({ designator: it.designator, key, ok: false, error: '立创器件库未搜到: ' + key });
    continue;
  }
  try {
    const comp = await eda.sch_PrimitiveComponent.create(
      hit,
      Number(it.x) || 100,
      Number(it.y) || 100,
      undefined,
      Number(it.rotation) || 0,
      Boolean(it.mirror),
      true,
      true
    );
    const pid = comp ? __pick(comp, 'getState_PrimitiveId', 'primitiveId', null) : null;
    if (pid && it.designator && typeof eda.sch_PrimitiveComponent.modify === 'function') {
      await __safe(() => eda.sch_PrimitiveComponent.modify(pid, { designator: String(it.designator) }), null);
    }
    created.push({ designator: it.designator, key, matchedName: hit.name, supplierId: hit.supplierId, ok: Boolean(comp), primitiveId: pid });
  } catch (e) {
    created.push({ designator: it.designator, key, ok: false, error: String(e && e.message ? e.message : e) });
  }
}
await __safe(() => eda.sch_Document.save(), null);
const createdCount = created.filter((c) => c.ok).length;
return { ok: createdCount > 0, createdCount, total: items.length, created };
`);
  },

  /**
   * End-to-end real Schematic drawing in EasyEDA Pro:
   * 1. Searches LCSC library with multi-key fallback (lcscPart -> partName -> package+value)
   * 2. Places each component with clean non-overlapping spacing & sets designator
   * 3. Reads REAL placed pin coordinates via `getAllPinsByPrimitiveId`
   * 4. Draws exact unrounded orthogonal wire stubs + NetFlags (GND/Power) + NetLabels
   *    so the schematic is electrically connected and ready for `PCB_Document.importChanges`.
   */
  drawSchematicComplete(payload: {
    components: Array<{
      designator: string;
      name: string;
      value: string;
      footprint?: string;
      lcscPart?: string;
      x: number;
      y: number;
      pins: Array<{ number: string; name: string; type?: string; net?: string }>;
    }>;
  }): string {
    const json = JSON.stringify(payload.components);
    return script(`
const curDoc = await __safe(() => (eda.dmt_SelectControl && eda.dmt_SelectControl.getCurrentDocumentInfo ? eda.dmt_SelectControl.getCurrentDocumentInfo() : null), null);
const docType = curDoc && (curDoc.documentType ?? curDoc.type);
const dtStr = String(docType ?? '').toUpperCase();
if (docType !== undefined && docType !== 1 && dtStr !== 'SCHEMATIC' && dtStr !== 'SCH' && dtStr !== '1') {
  return { ok: false, error: '当前激活标签不是原理图页面（documentType=' + String(docType) + '）。请先在嘉立创 EDA 中打开或新建一张原理图标签页，再点击「写入原理图到 EDA」。' };
}

const items = ${json};
${LCSC_SAFE_SEARCH_JS}

const placed = [];
let wiredPins = 0;
let netFlags = 0;
let netLabels = 0;

for (let i = 0; i < items.length; i++) {
  const it = items[i];
  const found = await searchDevice(it);
  if (!found || !found.hit) {
    placed.push({ designator: it.designator, ok: false, error: '立创库未匹配到器件: ' + (it.lcscPart || it.name || it.value) });
    continue;
  }
  // Spread schematic coordinates comfortably on EasyEDA Pro 10-mil grid (Cartesian Y-up)
  const sx = Math.round((Number(it.x) || (100 + (i % 4) * 260)) * 1.45 / 10) * 10;
  const sy = Math.round((600 - (Number(it.y) || (80 + Math.floor(i / 4) * 180)) * 1.35) / 10) * 10;
  try {
    const devRef = found.hit.libraryUuid && found.hit.uuid ? { libraryUuid: found.hit.libraryUuid, uuid: found.hit.uuid } : found.hit;
    const comp = await eda.sch_PrimitiveComponent.create(devRef, sx, sy, '', 0, false, true, true);
    const pid = comp ? __pick(comp, 'getState_PrimitiveId', 'primitiveId', null) : null;
    await setDesignatorOfficial(comp, pid, it.designator);

    const realPins = pid && eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId
      ? __arr(await __safe(() => eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []))
      : [];
    const expectedPins = Array.isArray(it.pins) ? it.pins : [];
    const compX = comp ? __num(__pick(comp, 'getState_X', 'x', sx), sx) : sx;
    const compY = comp ? __num(__pick(comp, 'getState_Y', 'y', sy), sy) : sy;

    for (let pIdx = 0; pIdx < realPins.length; pIdx++) {
      const rp = realPins[pIdx];
      const pNum = String(__pick(rp, 'getState_PinNumber', 'pinNumber', __pick(rp, 'getState_Number', 'number', pIdx + 1))).trim();
      const pName = String(__pick(rp, 'getState_PinName', 'pinName', __pick(rp, 'getState_Name', 'name', ''))).trim();
      const matched = matchExpectedPin(pNum, pName, pIdx, realPins.length, expectedPins, it.designator);
      const net = matched && matched.net ? String(matched.net).trim() : '';
      if (!net || net.toUpperCase() === 'NC') continue;

      const fo = await fanoutPinOfficial(rp, net, compX, compY, pIdx, realPins.length);
      wiredPins += fo.wired;
      netFlags += fo.flag;
      netLabels += fo.port;
    }

    placed.push({
      designator: it.designator,
      matchedName: found.hit.name,
      supplierId: found.hit.supplierId,
      pinCount: realPins.length,
      ok: Boolean(comp),
      primitiveId: pid,
    });
  } catch (e) {
    placed.push({ designator: it.designator, ok: false, error: String(e && e.message ? e.message : e) });
  }
}

await __safe(() => eda.sch_Document.save(), null);
await __safe(() => eda.dmt_EditorControl.zoomToAllPrimitives(), null);
const placedCount = placed.filter((c) => c.ok).length;
return { ok: placedCount > 0, placedCount, total: items.length, wiredPins, netFlags, netLabels, placed };
`);
  },

  /**
   * End-to-end real PCB drawing in EasyEDA Pro:
   * 1. Optionally syncs schematic -> PCB via `pcb_Document.importChanges(undefined, true)`
   * 2. Draws the exact custom Board Outline polygon (heart / rounded / circle / rect) on Layer 11
   * 3. Moves imported footprints (or places from LCSC library if blank PCB) to auto-placed coordinates
   * 4. Draws ALL copper traces & 13.56MHz NFC spiral coil (`pcb_PrimitiveLine.create`)
   * 5. Places ALL vias (`pcb_PrimitiveVia.create`) and optional GND pour
   */
  drawPcbComplete(payload: {
    boardWidthMm: number;
    boardHeightMm: number;
    outline: Array<{ x: number; y: number }>;
    footprints: Array<{
      designator: string;
      name?: string;
      package?: string;
      lcscPart?: string;
      x: number;
      y: number;
      rotation?: number;
    }>;
    tracks: Array<{
      id?: string;
      net: string;
      layer: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2';
      widthMm: number;
      points: Array<{ x: number; y: number }>;
    }>;
    vias: Array<{ id?: string; net: string; x: number; y: number; drillMm: number; outerMm: number }>;
    customPads?: Array<{
      padNumber: string;
      net: string;
      x: number;
      y: number;
      widthMm: number;
      heightMm: number;
      rotation?: number;
      shape: 'OVAL' | 'RECT' | 'ELLIPSE';
      layer?: 'TOP' | 'BOTTOM';
      label?: string;
    }>;
    zones?: Array<{ net: string; layer: 'TOP' | 'BOTTOM'; x: number; y: number; width: number; height: number }>;
    syncFromSch?: boolean;
  }): string {
    const json = JSON.stringify(payload);
    return script(`
const curDoc = await __safe(() => (eda.dmt_SelectControl && eda.dmt_SelectControl.getCurrentDocumentInfo ? eda.dmt_SelectControl.getCurrentDocumentInfo() : null), null);
const docType = curDoc && (curDoc.documentType ?? curDoc.type);
const dtStr = String(docType ?? '').toUpperCase();
if (docType !== undefined && docType !== 3 && dtStr !== 'PCB' && dtStr !== '3') {
  return { ok: false, error: '当前激活标签不是 PCB 页面（documentType=' + String(docType) + '）。请先在嘉立创 EDA 中打开或切换到 PCB 标签页，再点击「写入 PCB 到 EDA」。' };
}

const spec = ${json};
const MM = 1 / 0.0254;
const OX = 1000;
const OY = 1000;
const W = Number(spec.boardWidthMm) || 60;
const H = Number(spec.boardHeightMm) || 50;
const toX = (mm) => Math.round((OX + Number(mm) * MM) * 100) / 100;
const toY = (mm) => Math.round((OY + (H - Number(mm)) * MM) * 100) / 100;

let importedFromSch = false;
if (spec.syncFromSch && eda.pcb_Document && typeof eda.pcb_Document.importChanges === 'function') {
  importedFromSch = Boolean(await __safe(() => eda.pcb_Document.importChanges(undefined, true), false));
}

// 1. Draw custom Board Outline on Layer 11 (BOARD_OUTLINE)
let outlineDrawn = false;
const pts = Array.isArray(spec.outline) ? spec.outline : [];
if (pts.length >= 3) {
  const src = [toX(pts[0].x), toY(pts[0].y), 'L'];
  for (let i = 1; i < pts.length; i++) {
    src.push(toX(pts[i].x), toY(pts[i].y));
  }
  src.push(toX(pts[0].x), toY(pts[0].y));
  const poly = await __safe(() => eda.pcb_MathPolygon.createPolygon(src), null);
  if (poly && eda.pcb_PrimitivePolyline && typeof eda.pcb_PrimitivePolyline.create === 'function') {
    const pl = await __safe(() => eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false), null);
    outlineDrawn = Boolean(pl);
  }
  if (!outlineDrawn && eda.pcb_PrimitiveLine && typeof eda.pcb_PrimitiveLine.create === 'function') {
    let segs = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const l = await __safe(() => eda.pcb_PrimitiveLine.create('', 11, toX(a.x), toY(a.y), toX(b.x), toY(b.y), 10, false), null);
      if (l) segs += 1;
    }
    outlineDrawn = segs >= 3;
  }
}

// 2. Position existing footprints (from schematic sync) OR place directly from validated LCSC library
${LCSC_SAFE_SEARCH_JS}
const existingFps = __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAll(), []));
const fpByDes = new Map();
for (const efp of existingFps) {
  const des = String(__pick(efp, 'getState_Designator', 'designator', '')).trim().toUpperCase();
  if (des) fpByDes.set(des, efp);
}

let footprintsPlaced = 0;
for (const fp of (spec.footprints || [])) {
  if (/^(L_ANT|ANT|COIL)/i.test(String(fp.designator || '')) && /COIL_FEED/i.test(String(fp.package || ''))) continue;
  const desKey = String(fp.designator || '').trim().toUpperCase();
  const px = toX(fp.x);
  const py = toY(fp.y);
  const rot = Number(fp.rotation) || 0;
  const ex = fpByDes.get(desKey);
  if (ex) {
    const pid = __pick(ex, 'getState_PrimitiveId', 'primitiveId', null);
    if (pid) {
      await __safe(() => eda.pcb_PrimitiveComponent.modify(pid, { x: px, y: py, rotation: rot }), null);
      footprintsPlaced += 1;
    }
  } else {
    const found = await searchDevice({ designator: fp.designator, name: fp.name, value: fp.name, footprint: fp.package, lcscPart: fp.lcscPart });
    if (found && found.hit && eda.pcb_PrimitiveComponent && typeof eda.pcb_PrimitiveComponent.create === 'function') {
      const created = await __safe(() => eda.pcb_PrimitiveComponent.create(found.hit, 1, px, py, rot, false), null);
      const pid = created ? __pick(created, 'getState_PrimitiveId', 'primitiveId', null) : null;
      if (pid && fp.designator) {
        await __safe(() => eda.pcb_PrimitiveComponent.modify(pid, { designator: String(fp.designator) }), null);
      }
      if (created) footprintsPlaced += 1;
    }
  }
}

// 3. Emit explicit NFC geometry only.
let trackSegsDrawn = 0;
let viasDrawn = 0;
let zonesDrawn = 0;
let officialDrcCount = 0;
const drcViolations = [];
${REAL_PAD_ROUTING_JS}
${PCB_POURS_JS}

await __safe(() => eda.pcb_Document.save(), null);
await __safe(() => eda.dmt_EditorControl.zoomToAllPrimitives(), null);
${PCB_DRC_CHECK_JS}
return {
  ok: outlineDrawn || footprintsPlaced > 0 || trackSegsDrawn > 0 || zonesDrawn > 0,
  pcbUuid: curDoc && curDoc.uuid,
  importedFromSch,
  outlineDrawn,
  footprintsPlaced,
  trackSegsDrawn,
  needsLocalRouting: !isNfcCoilBoard,
  viasDrawn,
  zonesDrawn,
  officialDrcCount,
  drcViolations,
};
`);
  },

  /**
   * True ONE-CLICK full synchronization into 嘉立创EDA专业版:
   * Non-destructively creates a brand-new Board (new Schematic + new PCB) inside the
   * currently open project, automatically opens the Schematic tab -> places LCSC devices
   * & wires all pins with NetFlags/NetLabels, then automatically opens the PCB tab ->
   * imports changes silently -> draws custom Heart/Polygon Board Outline on Layer 11 ->
   * places footprints -> draws NFC spiral coil, copper tracks & vias -> saves & zooms to fit!
   */
  syncFullDesignToNewBoard(payload: {
    boardLabel: string;
    boardWidthMm: number;
    boardHeightMm: number;
    outline: Array<{ x: number; y: number }>;
    schematicComponents: Array<{
      designator: string;
      name: string;
      value: string;
      footprint?: string;
      lcscPart?: string;
      x: number;
      y: number;
      pins: Array<{ number: string; name: string; type?: string; net?: string }>;
    }>;
    pcbFootprints: Array<{
      designator: string;
      name?: string;
      package?: string;
      lcscPart?: string;
      x: number;
      y: number;
      rotation?: number;
    }>;
    pcbTracks: Array<{
      id?: string;
      net: string;
      layer: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2';
      widthMm: number;
      points: Array<{ x: number; y: number }>;
    }>;
    pcbVias: Array<{ id?: string; net: string; x: number; y: number; drillMm: number; outerMm: number }>;
    pcbCustomPads?: Array<{
      padNumber: string;
      net: string;
      x: number;
      y: number;
      widthMm: number;
      heightMm: number;
      rotation?: number;
      shape: 'OVAL' | 'RECT' | 'ELLIPSE';
      layer?: 'TOP' | 'BOTTOM';
      label?: string;
    }>;
    pcbZones?: Array<{ net: string; layer: 'TOP' | 'BOTTOM'; x: number; y: number; width: number; height: number }>;
    /** Board previously created by this tool for the same project: redraw IN PLACE instead of creating another board. */
    target?: { schUuid?: string; pcbUuid?: string; boardName?: string };
  }): string {
    const json = JSON.stringify(payload);
    return script(`
const spec = ${json};
const log = [];
const safeName = String(spec.boardLabel || 'AI_Board').replace(/[\\\\/:*?"<>|\\s]+/g, '_').slice(0, 28) + '_' + String(Date.now()).slice(-4);

// 0. Ensure a project is open in EasyEDA Pro
const curProj = await __safe(() => eda.dmt_Project.getCurrentProjectInfo(), null);
if (!curProj) {
  return { ok: false, error: '嘉立创 EDA 中当前未打开任何工程。请先在客户端新建或打开一个工程，再点击「一键同步写入嘉立创EDA」。' };
}

// 1. Smart board targeting: if the open project's Board1 Schematic is EMPTY (blank test project),
// draw directly into Board1 (Schematic1 + PCB1) so the user immediately sees both tabs populated!
// Otherwise create a fresh Board (non-destructive so existing designs are never touched).
let schUuid = null;
let schPageUuid = null;
let pcbUuid = null;
let boardName = null;
let reusedBlankBoard = false;

const allSchs = __arr(await __safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), []));
const allPcbs = __arr(await __safe(() => eda.dmt_Pcb.getAllPcbsInfo(), []));
let replaceExisting = false;

// 1a. In-place update: the board this tool created earlier for the SAME design is reused and fully redrawn
// (old AI primitives cleared first) -> every modification updates ONE schematic + ONE PCB, never piles up new boards.
if (spec.target && spec.target.schUuid && spec.target.pcbUuid) {
  const ts = allSchs.find((s) => s && s.uuid === spec.target.schUuid);
  const tp = allPcbs.find((b) => b && b.uuid === spec.target.pcbUuid);
  const tPage = ts && __arr(ts.page)[0];
  const tPageUuid = tPage && (tPage.uuid || tPage.documentUuid);
  if (ts && tp && tPageUuid) {
    schUuid = ts.uuid;
    schPageUuid = tPageUuid;
    pcbUuid = tp.uuid;
    boardName = spec.target.boardName || ts.parentBoardName || 'Board';
    reusedBlankBoard = true;
    replaceExisting = true;
  }
}

if (!schUuid && allSchs.length > 0 && allPcbs.length > 0) {
  const s0 = allSchs[0];
  const p0 = __arr(s0 && s0.page)[0];
  const candPageUuid = p0 && (p0.uuid || p0.documentUuid);
  const candPcb = allPcbs.find((b) => b && b.parentBoardName && b.parentBoardName === s0.parentBoardName) || allPcbs[0];
  if (candPageUuid && candPcb && candPcb.uuid) {
    const tab = await __safe(() => eda.dmt_EditorControl.openDocument(candPageUuid), null);
    await __safe(() => eda.dmt_EditorControl.waitForDocumentReady(tab || candPageUuid, 10000), null);
    const curComps = __arr(await __safe(() => eda.sch_PrimitiveComponent.getAll(), [])).filter((c) => {
      try { return c && c.getState_Designator && c.getState_Designator() != null; } catch (e) { return false; }
    });
    if (curComps.length === 0) {
      schUuid = s0.uuid;
      schPageUuid = candPageUuid;
      pcbUuid = candPcb.uuid;
      boardName = s0.parentBoardName || 'Board1';
      reusedBlankBoard = true;
    }
  }
}

if (!schUuid || !pcbUuid) {
  schUuid = await __safe(() => eda.dmt_Schematic.createSchematic(), null);
  if (!schUuid) {
    return { ok: false, error: '创建新原理图失败（dmt_Schematic.createSchematic 返回空），请确认当前工程可写。' };
  }
  await __safe(() => eda.dmt_Project.waitForReady(), null);
  const schInfo = await __safe(() => eda.dmt_Schematic.getSchematicInfo(schUuid), null);
  const existingPages = __arr(schInfo && (schInfo.page || schInfo.pages));
  if (existingPages.length > 0) {
    schPageUuid = existingPages[0].uuid || existingPages[0].documentUuid || null;
  }
  if (!schPageUuid) {
    schPageUuid = await __safe(() => eda.dmt_Schematic.createSchematicPage(schUuid), null);
    await __safe(() => eda.dmt_Project.waitForReady(), null);
  }
  if (!schPageUuid) {
    const allPages = __arr(await __safe(() => eda.dmt_Schematic.getAllSchematicPagesInfo(), []));
    const foundPage = allPages.find((p) => p && (p.parentSchematicUuid === schUuid || p.parentUuid === schUuid)) || allPages[allPages.length - 1];
    schPageUuid = foundPage ? (foundPage.uuid || foundPage.documentUuid || null) : null;
  }
  pcbUuid = await __safe(() => eda.dmt_Pcb.createPcb(), null);
  await __safe(() => eda.dmt_Project.waitForReady(), null);
  if (schUuid && pcbUuid && eda.dmt_Board && typeof eda.dmt_Board.createBoard === 'function') {
    boardName = await __safe(() => eda.dmt_Board.createBoard(schUuid, pcbUuid), null);
    await __safe(() => eda.dmt_Project.waitForReady(), null);
    if (boardName && typeof eda.dmt_Board.modifyBoardName === 'function') {
      const renamed = await __safe(() => eda.dmt_Board.modifyBoardName(boardName, safeName), false);
      if (renamed) boardName = safeName;
    }
  }
}
log.push({ step: 'targetBoard', reusedBlankBoard, replaceExisting, boardName, schUuid, schPageUuid, pcbUuid });

${LCSC_SAFE_SEARCH_JS}

// 2. Open Schematic page & draw all real components + wires + NetFlags/NetLabels
let schPlaced = 0;
let wiredPins = 0;
let netFlags = 0;
let netLabels = 0;
const schResults = [];

if (schPageUuid) {
  const schTab = await __safe(() => eda.dmt_EditorControl.openDocument(schPageUuid), null);
  await __safe(() => eda.dmt_EditorControl.waitForDocumentReady(schTab || schPageUuid, 15000), null);

  if (replaceExisting) {
    // Clear the previous AI drawing on this schematic page before redrawing (in-place update)
    for (const clsName of ['sch_PrimitiveWire', 'sch_PrimitiveRectangle', 'sch_PrimitiveText', 'sch_PrimitiveComponent']) {
      const cls = eda[clsName];
      if (!cls || typeof cls.getAll !== 'function' || typeof cls.delete !== 'function') continue;
      const olds = __arr(await __safe(() => cls.getAll(), []));
      const oldIds = olds.map((o) => __pick(o, 'getState_PrimitiveId', 'primitiveId', null)).filter(Boolean);
      if (oldIds.length) await __safe(() => cls.delete(oldIds), null);
    }
  }

  const items = Array.isArray(spec.schematicComponents) ? spec.schematicComponents : [];
  await prefetchLcscIds(['C84256', 'C2286', 'C17557', 'C17513', 'C17414', 'C25804', 'C25879', 'C17713', 'C23138', 'C14663', 'C49678', 'C15849', 'C1644', 'C1653', 'C17526', 'C5221719', 'C3304276', 'C2654859', ...items.map((x) => x.lcscPart)]);
  let minBoxX = Infinity, maxBoxX = -Infinity, minBoxY = Infinity, maxBoxY = -Infinity;
  const stagedSch = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (/^(L_ANT|ANT|COIL)/i.test(String(it.designator || '')) && /PCB|COIL|线圈/i.test(String(it.name || '') + String(it.footprint || ''))) {
      continue;
    }
    const found = await searchDevice(it);
    if (!found || !found.hit) {
      schResults.push({ designator: it.designator, ok: false, error: '未匹配立创库: ' + (it.lcscPart || it.name || it.value) });
      continue;
    }
    try {
      const devRef = found.hit.libraryUuid && found.hit.uuid ? { libraryUuid: found.hit.libraryUuid, uuid: found.hit.uuid } : found.hit;
      const comp = await eda.sch_PrimitiveComponent.create(devRef, 200, 1500, '', 0, false, true, true);
      const pid = comp ? __pick(comp, 'getState_PrimitiveId', 'primitiveId', null) : null;
      await setDesignatorOfficial(comp, pid, it.designator);
      if (comp) schPlaced += 1;

      const realPins = pid && eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId
        ? __arr(await __safe(() => eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []))
        : [];
      const compX = comp ? __num(__pick(comp, 'getState_X', 'x', 200), 200) : 200;
      const compY = comp ? __num(__pick(comp, 'getState_Y', 'y', 1500), 1500) : 1500;
      let minPx = compX - 50, maxPx = compX + 50, minPy = compY - 40, maxPy = compY + 40;
      for (const rp of realPins) {
        const px = __num(__pick(rp, 'getState_X', 'x', NaN));
        const py = __num(__pick(rp, 'getState_Y', 'y', NaN));
        if (Number.isFinite(px) && Number.isFinite(py)) {
          if (px < minPx) minPx = px;
          if (px > maxPx) maxPx = px;
          if (py < minPy) minPy = py;
          if (py > maxPy) maxPy = py;
        }
      }
      stagedSch.push({
        it,
        found,
        comp,
        pid,
        pinCount: realPins.length,
        offL: Math.max(40, compX - minPx),
        offR: Math.max(40, maxPx - compX),
        offD: Math.max(30, compY - minPy),
        offU: Math.max(30, maxPy - compY),
        symW: Math.max(140, maxPx - minPx) + 120,
        symH: Math.max(100, maxPy - minPy) + 100,
      });
    } catch (e) {
      schResults.push({ designator: it.designator, ok: false, error: String(e && e.message ? e.message : e) });
    }
  }

  const modBuckets = [
    { key: 'power', title: '电源与供电 (Power / USB)', items: [] },
    { key: 'mcu', title: '主控 MCU 与时钟复位 (MCU / Clock / Reset)', items: [] },
    { key: 'comm', title: '接口与通信调试 (Interfaces / USB-UART / SWD)', items: [] },
    { key: 'misc', title: '去耦滤波与外设指示 (Decoupling / Peripherals)', items: [] },
  ];
  for (const sc of stagedSch) {
    const dU = String((sc.it && sc.it.designator) || '').trim().toUpperCase();
    const nU = (String((sc.it && sc.it.name) || '') + ' ' + String((sc.it && sc.it.value) || '') + ' ' + String((sc.found && sc.found.hit && sc.found.hit.name) || '')).toUpperCase();
    const netsStr = (Array.isArray(sc.it && sc.it.pins) ? sc.it.pins.map((p) => String(p.net || '').toUpperCase()).join(' ') : '');
    if (/^(F|FB)\\d*$/.test(dU) || /(TYPE-?C|AMS1117|LM1117|ME6211|HT7333|RT9013|LDO|REGULATOR|VBUS|5V_IN)/.test(nU)) {
      modBuckets[0].items.push(sc);
    } else if (/^(Y|SW)\\d*$/.test(dU) || /(STM32|ESP32|RP2040|NRF52|ATMEGA|GD32|CH32|CRYSTAL|XTAL|OSC|TACT|RESET|BOOT)/.test(nU) || /NRST|OSC_IN|OSC_OUT|BOOT0/.test(netsStr)) {
      modBuckets[1].items.push(sc);
    } else if (/^U\\d+$/.test(dU) && !/(CH340|CP210|FT232|MAX485|CAN|RS485|LDO|1117)/.test(nU) && sc.pinCount >= 16) {
      modBuckets[1].items.push(sc);
    } else if (/^J\\d+$/.test(dU) || /(CH340|CP210|FT232|UART|SWD|STLINK|HEADER|USB|PINHDR|CONN)/.test(nU)) {
      if (/(VBUS|USB_DP|USB_DM)/.test(netsStr) && /(TYPE-?C|USB)/.test(nU)) {
        modBuckets[0].items.push(sc);
      } else {
        modBuckets[2].items.push(sc);
      }
    } else {
      modBuckets[3].items.push(sc);
    }
  }
  const activeMods = modBuckets.filter((m) => m.items.length > 0);
  const gapX = 200;
  const gapY = 170;
  const padX = 110;
  const padTop = 140;
  const padBot = 90;
  for (const mod of activeMods) {
    const maxRowW = Math.min(1900, Math.max(960, Math.ceil(Math.sqrt(mod.items.length)) * 360));
    let cx = 0;
    let cy = 0;
    let rH = 0;
    let maxW = 420;
    mod.placements = [];
    for (const sc of mod.items) {
      if (cx > 0 && cx + sc.symW > maxRowW) {
        cx = 0;
        cy += rH + gapY;
        rH = 0;
      }
      mod.placements.push({ sc, offX: cx + sc.offL + 50, offY: cy + sc.offU + 40 });
      cx += sc.symW + gapX;
      if (cx > maxW) maxW = cx;
      if (sc.symH > rH) rH = sc.symH;
    }
    mod.contentW = Math.max(400, maxW - gapX + 100);
    mod.contentH = Math.max(240, cy + rH + 80);
    mod.boxW = mod.contentW + padX * 2;
    mod.boxH = mod.contentH + padTop + padBot;
  }
  const modCols = activeMods.length <= 1 ? 1 : 2;
  const colWidths = [0, 0];
  const rowHeights = [0, 0, 0, 0];
  activeMods.forEach((mod, idx) => {
    const col = idx % modCols;
    const row = Math.floor(idx / modCols);
    if (mod.boxW > colWidths[col]) colWidths[col] = mod.boxW;
    if (mod.boxH > rowHeights[row]) rowHeights[row] = mod.boxH;
  });
  const modGapX = 260;
  const modGapY = 240;
  const originX = 120;
  const originTopY = 1800;

  for (let mIdx = 0; mIdx < activeMods.length; mIdx++) {
    const mod = activeMods[mIdx];
    const col = mIdx % modCols;
    const row = Math.floor(mIdx / modCols);
    let modLeftX = originX;
    for (let c = 0; c < col; c++) modLeftX += colWidths[c] + modGapX;
    let modTopY = originTopY;
    for (let r = 0; r < row; r++) modTopY -= (rowHeights[r] + modGapY);

    if (eda.sch_PrimitiveRectangle && typeof eda.sch_PrimitiveRectangle.create === 'function') {
      await __safe(() => eda.sch_PrimitiveRectangle.create(modLeftX, modTopY, mod.boxW, mod.boxH, 10, 0, '#0066CC', 'none', 2, null, null), null);
    }
    if (eda.sch_PrimitiveText && typeof eda.sch_PrimitiveText.create === 'function') {
      await __safe(() => eda.sch_PrimitiveText.create(modLeftX + mod.boxW / 2, modTopY - 24, mod.title, 0, '#0066CC', null, 15, true, false, false, 4), null);
    }

    if (modLeftX < minBoxX) minBoxX = modLeftX;
    if (modLeftX + mod.boxW > maxBoxX) maxBoxX = modLeftX + mod.boxW;
    if (modTopY - mod.boxH < minBoxY) minBoxY = modTopY - mod.boxH;
    if (modTopY > maxBoxY) maxBoxY = modTopY;

    for (const pl of mod.placements) {
      const sc = pl.sc;
      const targetX = Math.round((modLeftX + padX + pl.offX) / 10) * 10;
      const targetY = Math.round((modTopY - padTop - pl.offY) / 10) * 10;
      if (sc.pid && eda.sch_PrimitiveComponent && typeof eda.sch_PrimitiveComponent.modify === 'function') {
        await __safe(() => eda.sch_PrimitiveComponent.modify(sc.pid, { x: targetX, y: targetY }), null);
      }

      const finalPins = sc.pid && eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId
        ? __arr(await __safe(() => eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(sc.pid), []))
        : [];
      const expectedPins = Array.isArray(sc.it.pins) ? sc.it.pins : [];
      const compX = targetX;
      const compY = targetY;

      for (let pIdx = 0; pIdx < finalPins.length; pIdx++) {
        const rp = finalPins[pIdx];
        const pNum = String(__pick(rp, 'getState_PinNumber', 'pinNumber', __pick(rp, 'getState_Number', 'number', pIdx + 1))).trim();
        const pName = String(__pick(rp, 'getState_PinName', 'pinName', __pick(rp, 'getState_Name', 'name', ''))).trim();
        const matched = matchExpectedPin(pNum, pName, pIdx, finalPins.length, expectedPins, sc.it.designator);
        const net = matched && matched.net ? String(matched.net).trim() : '';
        if (!net || net.toUpperCase() === 'NC') continue;

        const fo = await fanoutPinOfficial(rp, net, compX, compY, pIdx, finalPins.length);
        wiredPins += fo.wired;
        netFlags += fo.flag;
        netLabels += fo.port;
      }
      schResults.push({ designator: sc.it.designator, matched: sc.found.hit.name, supplierId: sc.found.hit.supplierId, ok: Boolean(sc.comp) });
    }
  }
  if (schPlaced > 0 && Number.isFinite(minBoxX)) {
    const bx = minBoxX - 90;
    const bw = Math.max(420, (maxBoxX - minBoxX) + 180);
    const bh = Math.max(280, (maxBoxY - minBoxY) + 210);
    const bTopY = maxBoxY + 120;
    if (activeMods.length > 1 && eda.sch_PrimitiveRectangle && typeof eda.sch_PrimitiveRectangle.create === 'function') {
      await __safe(() => eda.sch_PrimitiveRectangle.create(bx, bTopY, bw, bh, 12, 0, '#64748B', 'none', 1, null, null), null);
    }
    if (eda.sch_PrimitiveText && typeof eda.sch_PrimitiveText.create === 'function') {
      await __safe(() => eda.sch_PrimitiveText.create(bx + bw / 2, bTopY - 20, String(spec.boardLabel || 'AI Circuit'), 0, '#0F172A', null, 18, true, false, false, 4), null);
    }
  }
  await __safe(() => eda.sch_Document.save(), null);
  if (eda.sch_Document.waitForAllDocsConsistent) {
    await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 30000 });
  }
  await __safe(() => eda.dmt_EditorControl.zoomToAllPrimitives(), null);
}

// 3. Open PCB page -> importChanges from new Schematic -> draw Heart/Polygon outline + footprints + coil/tracks + vias
let importedFromSch = false;
let outlineDrawn = false;
let footprintsPlaced = 0;
let trackSegsDrawn = 0;
let viasDrawn = 0;

if (pcbUuid) {
  const pcbTab = await __safe(() => eda.dmt_EditorControl.openDocument(pcbUuid), null);
  await __safe(() => eda.dmt_EditorControl.waitForDocumentReady(pcbTab || pcbUuid, 15000), null);

  if (reusedBlankBoard) {
    // Preserve existing track and via geometry during in-place sync.
    for (const clsName of ['pcb_PrimitivePolyline', 'pcb_PrimitivePad', 'pcb_PrimitiveString', 'pcb_PrimitiveComponent', 'pcb_PrimitivePour']) {
      const cls = eda[clsName];
      if (!cls || typeof cls.getAll !== 'function' || typeof cls.delete !== 'function') continue;
      const olds = __arr(await __safe(() => cls.getAll(), []));
      const oldIds = olds.map((o) => __pick(o, 'getState_PrimitiveId', 'primitiveId', null)).filter(Boolean);
      if (oldIds.length) await __safe(() => cls.delete(oldIds), null);
    }
  }

  if (eda.pcb_Document && typeof eda.pcb_Document.importChanges === 'function') {
    importedFromSch = Boolean(await __safe(() => eda.pcb_Document.importChanges(schUuid, true), false));
  }

  const MM = 1 / 0.0254;
  const OX = 1000;
  const OY = 1000;
  const W = Number(spec.boardWidthMm) || 60;
  const H = Number(spec.boardHeightMm) || 50;
  const toX = (mm) => Math.round((OX + Number(mm) * MM) * 100) / 100;
  const toY = (mm) => Math.round((OY + (H - Number(mm)) * MM) * 100) / 100;

  // Draw Board Outline on Layer 11 (BOARD_OUTLINE)
  const pts = Array.isArray(spec.outline) ? spec.outline : [];
  if (pts.length >= 3) {
    const src = [toX(pts[0].x), toY(pts[0].y), 'L'];
    for (let i = 1; i < pts.length; i++) src.push(toX(pts[i].x), toY(pts[i].y));
    src.push(toX(pts[0].x), toY(pts[0].y));
    const poly = await __safe(() => eda.pcb_MathPolygon.createPolygon(src), null);
    if (poly && eda.pcb_PrimitivePolyline && typeof eda.pcb_PrimitivePolyline.create === 'function') {
      const pl = await __safe(() => eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false), null);
      outlineDrawn = Boolean(pl);
    }
    if (!outlineDrawn && eda.pcb_PrimitiveLine && typeof eda.pcb_PrimitiveLine.create === 'function') {
      let segs = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const l = await __safe(() => eda.pcb_PrimitiveLine.create('', 11, toX(a.x), toY(a.y), toX(b.x), toY(b.y), 10, false), null);
        if (l) segs += 1;
      }
      outlineDrawn = segs >= 3;
    }
  }

  // Move imported footprints (or place from library if missing)
  const existingFps = __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAll(), []));
  const fpByDes = new Map();
  for (const efp of existingFps) {
    const des = String(__pick(efp, 'getState_Designator', 'designator', '')).trim().toUpperCase();
    if (des) fpByDes.set(des, efp);
  }
  for (const fp of (spec.pcbFootprints || [])) {
    if (/^(L_ANT|ANT|COIL)/i.test(String(fp.designator || '')) && /COIL_FEED/i.test(String(fp.package || ''))) continue;
    const desKey = String(fp.designator || '').trim().toUpperCase();
    const px = toX(fp.x), py = toY(fp.y), rot = Number(fp.rotation) || 0;
    const ex = fpByDes.get(desKey);
    if (ex) {
      const pid = __pick(ex, 'getState_PrimitiveId', 'primitiveId', null);
      if (pid) {
        await __safe(() => eda.pcb_PrimitiveComponent.modify(pid, { x: px, y: py, rotation: rot }), null);
        footprintsPlaced += 1;
      }
    } else {
      const found = await searchDevice({ designator: fp.designator, name: fp.name, value: fp.name, footprint: fp.package, lcscPart: fp.lcscPart });
      if (found && found.hit && eda.pcb_PrimitiveComponent && typeof eda.pcb_PrimitiveComponent.create === 'function') {
        const created = await __safe(() => eda.pcb_PrimitiveComponent.create(found.hit, 1, px, py, rot, false), null);
        const pid = created ? __pick(created, 'getState_PrimitiveId', 'primitiveId', null) : null;
        if (pid && fp.designator) {
          await __safe(() => eda.pcb_PrimitiveComponent.modify(pid, { designator: String(fp.designator) }), null);
        }
        if (created) footprintsPlaced += 1;
      }
    }
  }

  // Emit explicit NFC geometry only.
  let zonesDrawn = 0;
  let officialDrcCount = 0;
  const drcViolations = [];
${REAL_PAD_ROUTING_JS}
${PCB_POURS_JS}

  await __safe(() => eda.pcb_Document.save(), null);
  await __safe(() => eda.dmt_EditorControl.zoomToAllPrimitives(), null);
${PCB_DRC_CHECK_JS}
  log.push({ step: 'officialDrc', officialDrcCount, violationCount: drcViolations.length, zonesDrawn });
  return {
    ok: schPlaced > 0 || outlineDrawn || footprintsPlaced > 0 || trackSegsDrawn > 0 || zonesDrawn > 0,
    boardName: boardName || safeName,
    schUuid,
    schPageUuid,
    pcbUuid,
    schPlaced,
    wiredPins,
    netFlags,
    netLabels,
    importedFromSch,
    outlineDrawn,
    footprintsPlaced,
    trackSegsDrawn,
    needsLocalRouting: !isNfcCoilBoard,
    viasDrawn,
    zonesDrawn,
    officialDrcCount,
    drcViolations,
    schResults,
    log,
  };
}

return {
  ok: schPlaced > 0 || outlineDrawn || footprintsPlaced > 0 || trackSegsDrawn > 0,
  boardName: boardName || safeName,
  schUuid,
  schPageUuid,
  pcbUuid,
  schPlaced,
  wiredPins,
  netFlags,
  netLabels,
  importedFromSch,
  outlineDrawn,
  footprintsPlaced,
  trackSegsDrawn,
  viasDrawn,
  zonesDrawn: 0,
  officialDrcCount: 0,
  drcViolations: [],
  schResults,
  log,
};
`);
  },

  /** Adds net flags (power / ground) by net name. */
  addNetFlags(flags: Array<{ type: 'Power' | 'Ground'; net: string; x: number; y: number }>): string {
    return script(`
const info = await eda.dmt_Project.getCurrentProjectInfo();
const b = __arr(info && info.data ? info.data : info)[0];
const ctx = { projectId: b.uuid, schematicName: b.schematic.name, pageName: __arr(b.schematic.page)[0].name };
const out = [];
for (const f of ${JSON.stringify(flags)}) {
  const res = await __safe(() => eda.sch_SourcePrimitiveComponent.addNetFlag({ ...ctx, ...f, rotation: 0, mirror: false }), null);
  out.push({ net: f.net, ok: !!(res && res.ok !== false), primitiveId: res && res.value ? res.value.primitiveId : null });
}
return { ok: out.every((o) => o.ok), flags: out };
`);
  },

  /** Adds orthogonal wires. Endpoints MUST come from SCH_SourcePin.getGeometry. */
  addWires(lines: Array<{ line: number[]; net?: string }>): string {
    return script(`
const info = await eda.dmt_Project.getCurrentProjectInfo();
const b = __arr(info && info.data ? info.data : info)[0];
const ctx = { projectId: b.uuid, schematicName: b.schematic.name, pageName: __arr(b.schematic.page)[0].name };
const out = [];
for (const w of ${JSON.stringify(lines)}) {
  const res = await __safe(() => eda.sch_SourcePrimitiveWire.add({ ...ctx, line: w.line, ...(w.net ? { net: w.net } : {}) }), null);
  out.push({ ok: !!(res && res.ok !== false), net: w.net || null, error: res && res.error ? res.error : null });
}
return { ok: out.every((o) => o.ok), wired: out.length, results: out };
`);
  },

  /** Reads pin connection points for the given designators (never guess coordinates). */
  readPinGeometry(designators: string[]): string {
    return script(`
const info = await eda.dmt_Project.getCurrentProjectInfo();
const b = __arr(info && info.data ? info.data : info)[0];
const ctx = { projectId: b.uuid, schematicName: b.schematic.name, pageName: __arr(b.schematic.page)[0].name };
const wanted = ${JSON.stringify(designators)};
const all = __arr(await eda.sch_PrimitiveComponent.getAll());
const out = [];
for (const d of wanted) {
  const c = all.find((x) => String(__pick(x, 'getState_Designator', 'designator', '')) === d);
  if (!c) { out.push({ designator: d, ok: false, error: 'not found' }); continue; }
  const pid = __pick(c, 'getState_PrimitiveId', 'primitiveId', null) || __pick(c, 'getState_Uuid', 'uuid', null);
  const geo = await __safe(() => eda.sch_SourcePin.getGeometry({ ...ctx, primitiveId: pid }), null);
  out.push({ designator: d, ok: !!(geo && geo.ok !== false), pins: geo && geo.value ? geo.value : geo });
}
return { ok: true, components: out };
`);
  },

  /** Saves + waits for both persistence and canvas consistency barriers. */
  saveAndSettle(): string {
    return script(`
const info = await eda.dmt_Project.getCurrentProjectInfo();
const b = __arr(info && info.data ? info.data : info)[0] || {};
const persisted = await __safe(() => eda.sch_SourceDocument.waitForPersistReady({ projectId: b.uuid, timeoutMs: 120000 }), null);
await __safe(() => eda.sch_Document.save(), null);
await __safe(() => eda.pcb_Document.save(), null);
const consistent = await __safe(() => eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 }), null);
return { persisted: persisted !== null, consistent: consistent !== null, projectId: b.uuid || null };
`);
  },

  /** Exports netlist / BOM / Gerber / PnP / PNG into a directory using SYS_FileSystem. */
  exportArtifacts(opts: {
    outputDir: string;
    netlistName?: string;
    bomName?: string;
    gerberName?: string;
    pnpName?: string;
    pngName?: string;
    width?: number;
  }): string {
    const dir = opts.outputDir.endsWith('/') ? opts.outputDir : `${opts.outputDir}/`;
    return script(`
const dir = ${JSON.stringify(dir)};
const saved = [];
const save = async (file) => {
  if (!file) return { ok: false, error: 'no file' };
  const ok = await __safe(() => eda.sys_FileSystem.saveFileToFileSystem(dir, file), false);
  saved.push({ name: file.name || null, ok: Boolean(ok), size: file.size || null });
  return { ok: Boolean(ok), name: file.name || null };
};
await save(await __safe(() => eda.sch_ManufactureData.getBomFile(${JSON.stringify(
      opts.bomName ?? 'BOM'
    )}, 'csv'), null));
await save(await __safe(() => eda.pcb_ManufactureData.getGerberFile(${JSON.stringify(
      opts.gerberName ?? 'Gerber'
    )}), null));
await save(await __safe(() => eda.pcb_ManufactureData.getPickAndPlaceFile(${JSON.stringify(
      opts.pnpName ?? 'PnP'
    )}, 'csv'), null));
await save(await __safe(() => eda.sch_ManufactureData.getPngFile(${JSON.stringify(
      opts.pngName ?? 'Schematic'
    )}, { width: ${opts.width ?? 1400} }), null));
return { ok: saved.every((s) => s.ok), dir, saved };
`);
  },

  /** Netlist text in Protel2 format — the ground truth for pin↔net mapping. */
  readNetlist(name = 'NET', format: 'Protel2' | 'Allegro' | 'PADS' = 'Protel2'): string {
    return script(`
const f = await eda.sch_ManufactureData.getNetlistFile(${JSON.stringify(name)}, ${JSON.stringify(format)});
if (!f) return { ok: false, error: 'Netlist not available (open a schematic page first)' };
const text = await f.text();
return { ok: true, format: ${JSON.stringify(format)}, bytes: text.length, text };
`);
  },

  /**
   * Adds a GND copper pour on a copper layer.
   *
   * `PCB_Document.createCopperPour` does **not** exist in the public API surface
   * (verified against `lceda-pro doc api`), so this drives the documented pair:
   * `PCB_MathPolygon.createComplexPolygon` → `PCB_PrimitivePour.create`.
   *
   * The polygon is the union bbox of the board-outline primitives (EPCB_LayerId
   * .BOARD_OUTLINE = 11) inset by `clearanceMm`. Note the documented coordinate
   * convention: polygon sources are SVG (Y down) while PCB primitive coordinates
   * are Cartesian (Y up), so Y is negated here — do not mix the two.
   */
  addGndPour(layer: 1 | 2 = 1, clearanceMm = 0.3): string {
    return script(`
const layerId = ${layer === 2 ? 2 : 1};
const inset = ${Math.max(0, clearanceMm)};
const outlineLayerId = 11;
const lineCls = __cls(['pcb_PrimitiveLine', 'pcb_PrimitivePolyline', 'pcb_PrimitiveTrack']);
if (!lineCls) return { ok: false, error: { code: 'NO_PCB_PRIMITIVES', message: 'PCB primitive classes unavailable — activate a PCB document first.' } };
const raw = __arr(await __safe(() => lineCls.getAll(), []));
const pts = [];
for (const p of raw) {
  if (__num(__pick(p, 'getState_Layer', 'layer', -1)) !== outlineLayerId) continue;
  const line = __pick(p, 'getState_Line', 'line', null);
  if (Array.isArray(line)) {
    for (let i = 0; i + 1 < line.length; i += 2) {
      const x = __num(line[i]), y = __num(line[i + 1]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
    }
  } else {
    const sx = __num(__pick(p, 'getState_StartX', 'startX', NaN)), sy = __num(__pick(p, 'getState_StartY', 'startY', NaN));
    const ex = __num(__pick(p, 'getState_EndX', 'endX', NaN)), ey = __num(__pick(p, 'getState_EndY', 'endY', NaN));
    if ([sx, sy, ex, ey].every(Number.isFinite)) { pts.push([sx, sy], [ex, ey]); }
  }
}
if (!pts.length) return { ok: false, error: { code: 'NO_BOARD_OUTLINE', message: 'No layer-11 (BOARD_OUTLINE) primitives found. Draw the board outline before pouring.' } };
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
for (const q of pts) { if (q[0] < minX) minX = q[0]; if (q[0] > maxX) maxX = q[0]; if (q[1] < minY) minY = q[1]; if (q[1] > maxY) maxY = q[1]; }
const w = maxX - minX - inset * 2, h = maxY - minY - inset * 2;
if (!(w > 0 && h > 0)) return { ok: false, error: { code: 'INVALID_OUTLINE', message: 'Board outline is too small for the requested clearance.' } };

// SVG space: y_svg = -y_cart. Cart bbox [minY, maxY] → SVG [ -maxY, -minY ].
const rect = ['R', minX + inset, -maxY + inset, w, h, 0];
const complex = await __safe(() => eda.pcb_MathPolygon.createComplexPolygon([rect]), null);
if (!complex) return { ok: false, error: { code: 'POLYGON_INVALID', message: 'createComplexPolygon rejected the rectangle source.', rect } };
const pour = await __safe(() => eda.pcb_PrimitivePour.create('GND', layerId, complex, 'solid', false, 'GND'), null);
if (!pour) return { ok: false, error: { code: 'POUR_CREATE_FAILED', message: 'PCB_PrimitivePour.create failed (layer/net rejected?).' } };
await __safe(() => eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(layerId), null);
return { ok: true, layer: layerId, net: 'GND', fillMethod: 'solid', rect, bounds: { minX, minY, maxX, maxY }, sizeMm: { w, h }, pour };
`);
  },
};

export const LEDA_SCRIPT_HINTS: Record<keyof typeof LcedaScripts, ScriptResultHint> = {
  probeEnvironment: { returns: '{ isClient, halfOffline, editorVersion, projects[] }', mutates: false },
  runDrcErc: { returns: '{ erc:{count,violations[]}, drc:{passed,count,violations[]} }', mutates: false },
  openDocument: { returns: '{ opened, tabId, target }', mutates: false },
  updateComponentValue: { returns: '{ ok, designator, value, source }', mutates: true },
  moveFootprint: { returns: '{ ok, moved, x, y }', mutates: true },
  widenNetTracks: { returns: '{ ok, trackClass, net, matched, updated, widthMm }', mutates: true },
  updateViasByNet: { returns: '{ ok, net, matched, updated, drillMm, outerMm }', mutates: true },
  importChangesAndRunDrc: { returns: '{ ok, imported, drcPassed, ercViolationCount }', mutates: true },
  createComponentsBatch: { returns: '{ ok, createdCount, created[] }', mutates: true },
  drawSchematicComplete: { returns: '{ ok, placedCount, wiredPins, netFlags, netLabels, placed[] }', mutates: true },
  drawPcbComplete: { returns: '{ ok, importedFromSch, outlineDrawn, footprintsPlaced, trackSegsDrawn, viasDrawn }', mutates: true },
  syncFullDesignToNewBoard: { returns: '{ ok, boardName, schPlaced, wiredPins, outlineDrawn, footprintsPlaced, trackSegsDrawn, viasDrawn }', mutates: true },
  addNetFlags: { returns: '{ ok, flags[] }', mutates: true },
  addWires: { returns: '{ ok, wired, results[] }', mutates: true },
  readPinGeometry: { returns: '{ ok, components[] }', mutates: false },
  saveAndSettle: { returns: '{ persisted, consistent, projectId }', mutates: false },
  exportArtifacts: { returns: '{ ok, dir, saved[] }', mutates: false },
  readNetlist: { returns: '{ ok, format, bytes, text }', mutates: false },
  addGndPour: { returns: '{ ok, result }', mutates: true },
};

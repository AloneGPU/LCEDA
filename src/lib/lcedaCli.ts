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

import { getEffectiveDesignPriors } from './learnedPriorsRuntime';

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

const DOCUMENT_TRANSACTION_JS = `
const canTransact = doc => doc && ['beginCommandGroup','commitCommandGroup','rollbackCommandGroup'].every(name => typeof doc[name] === 'function');
const withGroup = async (doc, uuid, run) => {
  if (!canTransact(doc)) throw Error('客户端未提供该文档的事务接口，仅能预览并人工交接');
  const check = async () => {
    const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if (!uuid || active?.uuid !== uuid) throw Error('目标图页未就绪或发生切换');
  };
  await check();
  const group = await doc.beginCommandGroup('LCEDA 工作台提交');
  if (!group?.groupId) throw Error('未取得命令组，已取消写入');
  let result;
  try {
    result = await run();
    if (result?.ok === false) throw Error(result.error || '图页写入未完成');
    await check();
    if (await doc.commitCommandGroup(group.groupId) !== true) throw Error('未确认提交');
  } catch (e) {
    if (await doc.rollbackCommandGroup(group.groupId) !== true) throw Error('回滚未确认，请核实图页');
    throw e;
  }
  await check();
  if (await doc.save() === false) throw Error('已提交，保存失败，请检查图页');
  return result;
};
`;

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
const searchDevice = async (it) => {
  const role = detectRole(it);
  const lcsc = String(it.lcscPart || '').trim().toUpperCase();
  if (!/^C[1-9][0-9]*$/.test(lcsc)) return null;
  const candidates = [{key:lcsc,exactSupplier:lcsc}];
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
  if (/^(VCC|VDD|VDD1|VDD2|AVDD|VDDA|\\+3V3|3V3|3\\.3V|\\+5V|5V)$/.test(u)) return u.replace(/^\\+/, '').replace(/\\d+$/, '');
  if (/^(TXD|UART_TX|TX)$/.test(u)) return '__TXD__';
  if (/^(RXD|UART_RX|RX)$/.test(u)) return '__RXD__';
  if (/^(RTS#?|nRTS)$/.test(u)) return '__RTS__';
  if (/^(DTR#?|nDTR)$/.test(u)) return '__DTR__';
  if (/^(V3|V3V3)$/.test(u)) return '__V3__';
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
  await __safe(() => eda.pcb_PrimitiveString.create(3, toX(avgX), toY(lastCustomLabel.y), lastCustomLabel.text, undefined, 32, 6, 0, 0, false, false, false, false), null);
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
  // Plan A (做法 A): Before rebuilding Top copper pour, auto-place Top-layer NO_FILLS/NO_POURS ([6, 7])
  // keepout regions beneath every crystal (Y*/X*/XTAL*) so copper does not add parasitic capacitance under OSC pins,
  // while keeping Bottom GND plane continuous (with routing already kept clear beneath crystal bodies).
  if (touchedLayers.has(1) && eda.pcb_PrimitiveRegion && typeof eda.pcb_PrimitiveRegion.create === 'function') {
    const oldRegs = await __safe(() => eda.pcb_PrimitiveRegion.getAll(), []);
    const oldXtalIds = (Array.isArray(oldRegs) ? oldRegs : [])
      .filter((r) => /^XTAL_/i.test(String(__pick(r, 'getState_RegionName', 'regionName', ''))))
      .map((r) => String(__pick(r, 'getState_PrimitiveId', 'primitiveId', '')))
      .filter(Boolean);
    if (oldXtalIds.length) {
      await __safe(() => eda.pcb_PrimitiveRegion.delete(oldXtalIds), null);
    }
    const allComps = await __safe(() => eda.pcb_PrimitiveComponent.getAll(), []);
    const padMarginMil = 0.35 * MM;
    for (const c of (Array.isArray(allComps) ? allComps : [])) {
      const ref = String(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase();
      if (!/^(Y|X|XTAL)\d/i.test(ref)) continue;
      const cid = c.globalIndex || __pick(c, 'getState_PrimitiveId', 'primitiveId', null);
      if (!cid) continue;
      const pins = await __safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(cid), []);
      if (!Array.isArray(pins) || !pins.length) continue;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pins) {
        const px = __num(__pick(p, 'getState_X', 'x', NaN));
        const py = __num(__pick(p, 'getState_Y', 'y', NaN));
        const g = __pick(p, 'getState_Pad', 'pad', null);
        const pw = Array.isArray(g) ? Math.max(__num(g[1], 40), __num(g[2], 40)) : 45;
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        minX = Math.min(minX, px - pw / 2);
        maxX = Math.max(maxX, px + pw / 2);
        minY = Math.min(minY, py - pw / 2);
        maxY = Math.max(maxY, py + pw / 2);
      }
      if (!Number.isFinite(minX) || !(maxX > minX && maxY > minY)) continue;
      const rx = Number((minX - padMarginMil).toFixed(3));
      const ryTop = Number((maxY + padMarginMil).toFixed(3));
      const rw = Number((maxX - minX + padMarginMil * 2).toFixed(3));
      const rh = Number((maxY - minY + padMarginMil * 2).toFixed(3));
      const rPoly = await __safe(() => eda.pcb_MathPolygon.createComplexPolygon([['R', rx, ryTop, rw, rh, 0, 0]]), null);
      if (rPoly) {
        await __safe(() => eda.pcb_PrimitiveRegion.create(1, rPoly, [6, 7], 'XTAL_' + ref + '_NO_POUR_TOP', 10, false), null);
      }
    }
    // RF / ESP32 PCB antenna dual-layer NO_POURS ([6, 7]) keepout (from official ESP32 .epro pattern)
    const rfKeepouts = Array.isArray(spec.keepoutZones) ? spec.keepoutZones : [];
    for (let kIdx = 0; kIdx < rfKeepouts.length; kIdx++) {
      const kz = rfKeepouts[kIdx];
      if (!kz || !(Number(kz.width) > 0 && Number(kz.height) > 0)) continue;
      const kx = toX(Number(kz.x) || 0), kyTop = toY(Number(kz.y) || 0);
      const kw = Number(kz.width) * MM, kh = Number(kz.height) * MM;
      const kPoly = await __safe(() => eda.pcb_MathPolygon.createComplexPolygon([['R', kx, kyTop, kw, kh, 0, 0]]), null);
      if (!kPoly) continue;
      await __safe(() => eda.pcb_PrimitiveRegion.create(1, kPoly, [6, 7], 'RF_KEEPOUT_TOP_' + kIdx, 10, false), null);
      await __safe(() => eda.pcb_PrimitiveRegion.create(2, kPoly, [6, 7], 'RF_KEEPOUT_BOT_' + kIdx, 10, false), null);
    }
  }
  // Golden .epro pattern (天空星 85% / 地阔星 61% GND vias): place open-area 12/20mil GND stitching via grid before final pour rebuild
  if (touchedLayers.has(1) && touchedLayers.has(2) && eda.pcb_PrimitiveVia && typeof eda.pcb_PrimitiveVia.create === 'function') {
    const existingPads = __arr(await __safe(() => eda.pcb_PrimitivePad.getAll(), []));
    const existingLines = __arr(await __safe(() => eda.pcb_PrimitiveLine.getAll(), [])).filter((l) => [1, 2].includes(Number(__pick(l, 'getState_Layer', 'layer', -1))));
    const existingVias = __arr(await __safe(() => eda.pcb_PrimitiveVia.getAll(), []));
    const padPts = existingPads.map((p) => ({ x: __num(__pick(p, 'getState_X', 'x', NaN)), y: __num(__pick(p, 'getState_Y', 'y', NaN)), r: 42 })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    const viaPts = existingVias.map((v) => ({ x: __num(__pick(v, 'getState_X', 'x', NaN)), y: __num(__pick(v, 'getState_Y', 'y', NaN)) })).filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y));
    const segPts = existingLines.map((l) => ({
      x1: __num(__pick(l, 'getState_StartX', 'startX', NaN)), y1: __num(__pick(l, 'getState_StartY', 'startY', NaN)),
      x2: __num(__pick(l, 'getState_EndX', 'endX', NaN)), y2: __num(__pick(l, 'getState_EndY', 'endY', NaN)),
    })).filter((s) => Number.isFinite(s.x1) && Number.isFinite(s.x2));
    const distSegMil = (px, py, s) => {
      const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((px - s.x1) * dx + (py - s.y1) * dy) / l2));
      return Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
    };
    const pitchMm = Number(spec.learnedStitchPitchMm) > 2 ? Number(spec.learnedStitchPitchMm) : 4.5, edgeMm = 2.0, maxStitch = 36;
    const stitchDrillMil = Number(spec.learnedViaDrillMil) >= 8 ? Number(spec.learnedViaDrillMil) : 12;
    const stitchOuterMil = Number(spec.learnedViaOuterMil) >= stitchDrillMil + 4 ? Number(spec.learnedViaOuterMil) : 20;
    let stitched = 0;
    for (let sx = edgeMm; sx <= W - edgeMm && stitched < maxStitch; sx += pitchMm) {
      for (let sy = edgeMm; sy <= H - edgeMm && stitched < maxStitch; sy += pitchMm) {
        const vx = toX(sx), vy = toY(sy);
        if (padPts.some((p) => Math.hypot(vx - p.x, vy - p.y) < p.r + 22)) continue;
        if (viaPts.some((v) => Math.hypot(vx - v.x, vy - v.y) < 36)) continue;
        if (segPts.some((s) => distSegMil(vx, vy, s) < 24)) continue;
        const mv = await __safe(() => eda.pcb_PrimitiveVia.create('GND', vx, vy, stitchDrillMil, stitchOuterMil), null);
        if (mv) { viaPts.push({ x: vx, y: vy }); stitched += 1; }
      }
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

const SCH_CHECK_JS = `
const erc = await eda.sch_Drc.check(true, false, true);
if (!Array.isArray(erc) || erc.some(v => v?.type !== 'warn' || typeof v.rule !== 'string'))
  throw Error('原理图检查有错误或未取得有效检查结果');
const ercWarnings = erc.map(v => v.rule);
`;

const VERIFY_PLACEMENT_JS = `
const verifyPlacement = async (pid, ref, x, y, angle) => {
  const c = await eda.pcb_PrimitiveComponent.get(pid);
  const value = (prop) => __pick(c, 'getState_' + prop, prop[0].toLowerCase() + prop.slice(1), undefined);
  const close = (actual, expected) => Number.isFinite(actual) && Math.abs(actual - expected) < 0.01;
  if (!c || String(value('Designator')).trim().toUpperCase() !== ref ||
      !close(value('X'), x) || !close(value('Y'), y) || !close((value('Rotation') - angle) % 360, 0))
    throw Error('封装回读与目标不一致: ' + ref);
};
`;

const PCB_DRC_CHECK_JS = `
const drcRes = await __safe(() => eda.pcb_Drc.check(true, false, true), null);
if (Array.isArray(drcRes)) {
  for (const cat of drcRes) officialDrcCount += Number.isSafeInteger(cat?.count) && cat.count >= 0 ? cat.count : NaN;
} else officialDrcCount = null;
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
${DOCUMENT_TRANSACTION_JS}
const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (active?.documentType !== 3) throw Error('请先打开目标 PCB');
return await withGroup(eda.pcb_Document, active.uuid, async () => {
  if (await eda.pcb_Document.importChanges(undefined, true) !== true) throw Error('导入变更未确认');
  const drcPassed = await eda.pcb_Drc.check(true, false, false);
  const erc = await eda.sch_Drc.check(true, false, true);
  if (typeof drcPassed !== 'boolean' || !Array.isArray(erc)) throw Error('未取得有效检查结果');
  return {ok:true, imported:true, drcPassed, ercViolationCount: erc.length};
});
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
   * Two-Phase Adaptive Bento-Grid Topology Schematic Engine in EasyEDA Pro:
   *  - Phase 1 (Place & Measure): Prefetches verified LCSC parts, places each component,
   *    cleans verbose >=10-char MPN labels into crisp short engineering values, auto-orients
   *    2-pin decoupling/pull-up/pull-down/LED passives vertically (power/signal TOP, GND BOT),
   *    and measures EVERY real symbol's exact pin bounding box via `getAllPinsByPrimitiveId`.
   *  - Phase 2 (Adaptive Bento-Grid + Subcircuit Synthesis): Recognizes textbook subcircuits
   *    (decap banks with shared top/bot rails, vertical R+LED chains) and dynamically sizes
   *    every blue transparent rounded frame (`fill: 'none'`) + outer dark banner to fit real
   *    symbol heights (even 440-unit ESP32-S3-WROOM-1 / 160-unit microSD) with ZERO overflows.
   *  - Phase 3 (Pin-Column-Safe Fanout): 100% upright (`rot=0`) GND flags, contiguous-only GND
   *    busing, sandwiched-pin horizontal bypasses, non-crossing middle power stubs, and
   *    split-segment non-overlapping signal stubs.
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
    title?: string;
  }): string {
    const json = JSON.stringify(payload.components);
    const sheetTitle = JSON.stringify(payload.title || 'AI Co-Design Schematic (Bento-Grid Topology)');
    return script(`
const curDoc = await __safe(() => (eda.dmt_SelectControl && eda.dmt_SelectControl.getCurrentDocumentInfo ? eda.dmt_SelectControl.getCurrentDocumentInfo() : null), null);
const docType = curDoc && (curDoc.documentType ?? curDoc.type);
const dtStr = String(docType ?? '').toUpperCase();
if (docType !== undefined && docType !== 1 && dtStr !== 'SCHEMATIC' && dtStr !== 'SCH' && dtStr !== '1') {
  return { ok: false, error: '当前激活标签不是原理图页面（documentType=' + String(docType) + '）。请先在嘉立创 EDA 中打开或新建一张原理图标签页，再点击「写入原理图到 EDA」。' };
}

${DOCUMENT_TRANSACTION_JS}
return await withGroup(eda.sch_Document, curDoc?.uuid, async () => {
const items = ${json};
const sheetTitle = ${sheetTitle};
${LCSC_SAFE_SEARCH_JS}

await prefetchLcscIds(items.map((it) => it && it.lcscPart).filter(Boolean));

const snap5 = (v) => Math.round(v / 5) * 5;
const snap10 = (v) => Math.round(v / 10) * 10;
const isGndNet = (n) => /^(GND|AGND|DGND|PGND|VSS|GND_ISO)$/i.test(String(n || '').trim());
const isPwrNet = (n) => /^(\\+?3V3|3\\.3V|\\+?5V|\\+?12V|\\+?24V|\\+?1V8|VCC|VDD|VDDA|AVDD|DVDD|VBUS|VBUS_5V|VIN5|VOUT|VIN|VBAT|VSYS)$/i.test(String(n || '').trim());
const shortCleanVal = (it) => {
  const raw = String((it && (it.value || it.name)) || '').trim();
  if (!raw) return '';
  if (raw.length <= 12 && !/^[0-9A-Z]{10,}$/.test(raw)) return raw;
  const m = raw.match(/(\\d+(?:\\.\\d+)?\\s*(?:[pnuµmkMG]?F|[kKmMrRΩ]|uH|nH|mH|MHz|kHz|V))/i);
  return m ? m[1].replace(/\\s+/g, '') : raw.slice(0, 12);
};

const placed = [];
const unmatchedPins = [];
const unconnectedComponents = [];
let wiredPins = 0;
let netFlags = 0;
let netLabels = 0;
let bentoBoxesDrawn = 0;
let subcircuitsWired = 0;
let mpnsCleaned = 0;

const wire = async (pts, net = '') => {
  const clean = pts.map((v) => snap5(v));
  if (clean.length < 4) return null;
  if (clean.length === 4 && clean[0] === clean[2] && clean[1] === clean[3]) return null;
  const w = await __safe(() => eda.sch_PrimitiveWire.create(clean, net || ''), null);
  if (w) wiredPins += 1;
  return w;
};
const pwrFlag = async (net, x, y) => {
  const f = await __safe(() => eda.sch_PrimitiveComponent.createNetFlag('Power', net, snap5(x), snap5(y), 0, false), null);
  if (f) netFlags += 1;
  return f;
};
const gndFlag = async (x, y, net = 'GND') => {
  const f = await __safe(() => eda.sch_PrimitiveComponent.createNetFlag('Ground', net, snap5(x), snap5(y), 0, false), null);
  if (f) netFlags += 1;
  return f;
};
const splitStubPin = async (p, clearLen = 16, labelLen = 48) => {
  if (!p.net || p.net.toUpperCase() === 'NC') return;
  let dx = 1, dy = 0;
  if (p.rot === 0) { dx = 1; dy = 0; }
  else if (p.rot === 180) { dx = -1; dy = 0; }
  else if (p.rot === 90) { dx = 0; dy = 1; }
  else if (p.rot === 270) { dx = 0; dy = -1; }
  const mx = p.x + dx * clearLen;
  const my = p.y + dy * clearLen;
  const fx = p.x + dx * (clearLen + labelLen);
  const fy = p.y + dy * (clearLen + labelLen);
  await wire([p.x, p.y, mx, my], '');
  const lw = await wire([mx, my, fx, fy], p.net);
  if (lw) netLabels += 1;
};

const classifyMod = (it) => {
  const txt = (String(it.designator || '') + ' ' + String(it.name || '') + ' ' + String(it.value || '') + ' ' + (Array.isArray(it.pins) ? it.pins.map((p) => p.net || '').join(' ') : '')).toUpperCase();
  if (/ESP32|STM32|RP2040|GD32|CH32|NRF52|ATMEGA|MCU/.test(txt)) return 'MCU';
  if (/TYPE-?C|USB|CH340|CP210|FT232|CC1|CC2|VBUS/.test(txt)) return 'USB';
  if (/AMS1117|LDO|TPS54|BUCK|BOOST|ME6211|SS34|VIN5|PWR|\\+5V.*\\+3V3/.test(txt)) return 'POWER';
  if (/AIN\\d|CUR\\d|ADC|4-20|0-10|SENSOR|SHT|BMP|NTC/.test(txt)) return 'ANALOG';
  if (/RS485|RS_A|RS_B|SP3485|SM712|CAN|SD_|TF110|I2C|OW_DATA|SPI|UART|NFC|RFID/.test(txt)) return 'COMM';
  if (/XTAL|CRYSTAL|OSC|SW\\d|KEY|BOOT|RESET|NRST|LED/.test(txt)) return 'CTRL';
  return 'SUPPORT';
};
const MOD_ORDER = [
  { key: 'POWER', title: '1. Power & LDO 电源模块' },
  { key: 'USB', title: '2. USB-C & UART 接口' },
  { key: 'CTRL', title: '3. Clock / Reset / LED 控制与指示' },
  { key: 'MCU', title: '4. Core MCU 核心主控' },
  { key: 'ANALOG', title: '5. Analog / Sensor 采集前端' },
  { key: 'COMM', title: '6. Bus / Storage 通信与存储' },
  { key: 'SUPPORT', title: '7. Decoupling & Support 辅助电路' },
];

// =========================================================================
// PHASE 1: Place all verified LCSC components, orient 2-pin passives, measure real pin bboxes
// =========================================================================
const nodes = [];
const readMatchedPins = async (pid, cx, cy, expectedPins, designator) => {
  const raw = pid && eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId
    ? __arr(await __safe(() => eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []))
    : [];
  const matchedExpSet = new Set();
  const pins = raw.map((rp, pIdx) => {
    const num = String(__pick(rp, 'getState_PinNumber', 'pinNumber', __pick(rp, 'getState_Number', 'number', pIdx + 1))).trim();
    const name = String(__pick(rp, 'getState_PinName', 'pinName', __pick(rp, 'getState_Name', 'name', ''))).trim();
    const x = Math.round(__num(__pick(rp, 'getState_X', 'x', cx), cx));
    const y = Math.round(__num(__pick(rp, 'getState_Y', 'y', cy), cy));
    const rawRot = __pick(rp, 'getState_Rotation', 'rotation', null);
    let rot = rawRot !== null && rawRot !== undefined && Number.isFinite(Number(rawRot)) ? ((Number(rawRot) % 360) + 360) % 360 : 0;
    if (rawRot === null || rawRot === undefined) {
      const dx = x - cx, dy = y - cy;
      rot = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 0 : 180) : (dy >= 0 ? 90 : 270);
    }
    const matched = matchExpectedPin(num, name, pIdx, raw.length, expectedPins, designator);
    const net = matched && matched.net ? String(matched.net).trim() : '';
    if (matched && net && net.toUpperCase() !== 'NC') {
      matchedExpSet.add(String(matched.number || '') + ':' + String(matched.name || '') + ':' + net);
    }
    return { num, name, x, y, dx: x - cx, dy: y - cy, rot, net: net.toUpperCase() === 'NC' ? '' : net };
  });
  return { pins, matchedExpSet };
};

for (let i = 0; i < items.length; i++) {
  const it = items[i];
  const found = await searchDevice(it);
  if (!found || !found.hit) {
    placed.push({ designator: it.designator, ok: false, error: '立创库未匹配到器件: ' + (it.lcscPart || it.name || it.value) });
    continue;
  }
  const stageX = 200 + (i % 10) * 200;
  const stageY = 2200 - Math.floor(i / 10) * 200;
  try {
    const devRef = found.hit.libraryUuid && found.hit.uuid ? { libraryUuid: found.hit.libraryUuid, uuid: found.hit.uuid } : found.hit;
    const comp = await eda.sch_PrimitiveComponent.create(devRef, stageX, stageY, '', 0, false, true, true);
    const pid = comp ? __pick(comp, 'getState_PrimitiveId', 'primitiveId', null) : null;
    await setDesignatorOfficial(comp, pid, it.designator);
    const expectedPins = Array.isArray(it.pins) ? it.pins : [];
    const expectedWired = expectedPins.filter((ep) => ep && ep.net && String(ep.net).trim() && String(ep.net).trim().toUpperCase() !== 'NC');
    const role = detectRole(it);
    let rot = 0;
    let measured = await readMatchedPins(pid, stageX, stageY, expectedPins, it.designator);

    // Auto-orient 2-pin decoupling caps, pull-up/pull-down resistors, and LEDs VERTICALLY (Power/Signal TOP, GND BOT)
    const isTwoPinPassive = measured.pins.length === 2 && (role === 'CAP' || role === 'RES' || role === 'LED');
    let isVerticalPassive = false;
    if (isTwoPinPassive && pid && eda.sch_PrimitiveComponent.modify) {
      const n0 = measured.pins[0].net || '';
      const n1 = measured.pins[1].net || '';
      const hasGnd = isGndNet(n0) || isGndNet(n1);
      const hasPwr = isPwrNet(n0) || isPwrNet(n1);
      if (hasGnd || hasPwr || role === 'LED') {
        rot = 90;
        await __safe(() => eda.sch_PrimitiveComponent.modify(pid, { x: stageX, y: stageY, rotation: rot }), null);
        measured = await readMatchedPins(pid, stageX, stageY, expectedPins, it.designator);
        const topP = measured.pins[0].y >= measured.pins[1].y ? measured.pins[0] : measured.pins[1];
        const botP = measured.pins[0].y >= measured.pins[1].y ? measured.pins[1] : measured.pins[0];
        const topShouldBePwr = hasPwr && !isPwrNet(topP.net) && isPwrNet(botP.net);
        const botShouldBeGnd = !hasPwr && hasGnd && isGndNet(topP.net) && !isGndNet(botP.net);
        if (topShouldBePwr || botShouldBeGnd) {
          rot = 270;
          await __safe(() => eda.sch_PrimitiveComponent.modify(pid, { x: stageX, y: stageY, rotation: rot }), null);
          measured = await readMatchedPins(pid, stageX, stageY, expectedPins, it.designator);
        }
        isVerticalPassive = true;
      }
    }

    // Measure exact bounding box including stub/label clearance on each side
    let minDx = -25, maxDx = 25, minDy = -25, maxDy = 25;
    let hasLeftSig = false, hasRightSig = false, hasLeftGnd = false, hasRightGnd = false;
    for (const p of measured.pins) {
      if (p.dx < minDx) minDx = p.dx;
      if (p.dx > maxDx) maxDx = p.dx;
      if (p.dy < minDy) minDy = p.dy;
      if (p.dy > maxDy) maxDy = p.dy;
      if (p.net) {
        if (p.rot === 180) { if (isGndNet(p.net)) hasLeftGnd = true; else hasLeftSig = true; }
        if (p.rot === 0) { if (isGndNet(p.net)) hasRightGnd = true; else hasRightSig = true; }
      }
    }
    const padLeft = isVerticalPassive ? 38 : (hasLeftSig ? 82 : (hasLeftGnd ? 35 : 22));
    const padRight = isVerticalPassive ? 48 : (hasRightSig ? 82 : (hasRightGnd ? 35 : 22));
    const padTop = isVerticalPassive ? 42 : 36;
    const padBot = isVerticalPassive ? 42 : 42;
    const boxLeft = minDx - padLeft;
    const boxRight = maxDx + padRight;
    const boxTop = maxDy + padTop;
    const boxBot = minDy - padBot;

    const compUnmatched = expectedWired.filter((ep) => !measured.matchedExpSet.has(String(ep.number || '') + ':' + String(ep.name || '') + ':' + String(ep.net || '').trim()));
    for (const u of compUnmatched) {
      unmatchedPins.push({ designator: it.designator, pin: String(u.number || u.name || '?'), net: String(u.net || '') });
    }
    nodes.push({
      idx: i, it, pid, comp, found, role, rot, isVerticalPassive,
      modKey: classifyMod(it),
      pins: measured.pins,
      expectedWiredCount: expectedWired.length,
      unmatchedCount: compUnmatched.length,
      boxLeft, boxRight, boxTop, boxBot,
      cellW: Math.max(80, Math.ceil((boxRight - boxLeft) / 10) * 10),
      cellH: Math.max(95, Math.ceil((boxTop - boxBot) / 10) * 10),
      placedX: stageX, placedY: stageY,
      handledBySubcircuit: false,
      wiredCount: 0,
    });
  } catch (e) {
    placed.push({ designator: it.designator, ok: false, error: String(e && e.message ? e.message : e) });
  }
}

// Batch-clean verbose >=10-char MPN labels into crisp engineering values
const nodeByPid = {};
for (const n of nodes) if (n.pid) nodeByPid[n.pid] = n;
if (eda.sch_PrimitiveAttribute && eda.sch_PrimitiveAttribute.getAll && eda.sch_PrimitiveAttribute.modify) {
  const allAttrs = __arr(await __safe(() => eda.sch_PrimitiveAttribute.getAll(), []));
  for (const a of allAttrs) {
    const parentId = __pick(a, 'getState_ParentPrimitiveId', 'parentPrimitiveId', null);
    const nd = parentId && nodeByPid[parentId];
    if (!nd) continue;
    const key = String(__pick(a, 'getState_Key', 'key', '')).toLowerCase();
    const val = String(__pick(a, 'getState_Value', 'value', ''));
    const aid = __pick(a, 'getState_PrimitiveId', 'primitiveId', null);
    if (!aid) continue;
    const isIc = /^U\\d|^IC\\d/i.test(String(nd.it.designator || ''));
    const cleanV = shortCleanVal(nd.it);
    if (key === 'name' && !isIc && cleanV && val.length >= 8 && val !== cleanV) {
      await __safe(() => eda.sch_PrimitiveAttribute.modify(aid, { value: cleanV, valueVisible: true, keyVisible: false }), null);
      mpnsCleaned += 1;
    } else if ((key === 'value' || key === 'manufacturer part') && val.length >= 10) {
      await __safe(() => eda.sch_PrimitiveAttribute.modify(aid, { valueVisible: false, keyVisible: false }), null);
      mpnsCleaned += 1;
    }
  }
}

// =========================================================================
// PHASE 2: Subcircuit Detection + Adaptive Bento-Grid Packing (Zero Overflows!)
// =========================================================================
const moveNode = async (nd, x, y, rot = nd.rot) => {
  const sx = snap5(x), sy = snap5(y);
  await __safe(() => eda.sch_PrimitiveComponent.modify(nd.pid, { x: sx, y: sy, rotation: rot }), null);
  nd.placedX = sx;
  nd.placedY = sy;
  nd.rot = rot;
  const res = await readMatchedPins(nd.pid, sx, sy, Array.isArray(nd.it.pins) ? nd.it.pins : [], nd.it.designator);
  nd.pins = res.pins;
  return nd.pins;
};

const groups = new Map();
for (const nd of nodes) {
  if (!groups.has(nd.modKey)) groups.set(nd.modKey, []);
  groups.get(nd.modKey).push(nd);
}
const activeMods = MOD_ORDER.filter((m) => (groups.get(m.key) || []).length > 0);
const useBento = nodes.length >= 6;

// Build layout blocks inside each module: Decap Banks, Vertical R+LED Chains, and Individual Nodes
const buildModuleBlocks = (modNodes) => {
  const used = new Set();
  const blocks = [];

  // 1) Detect Vertical R + LED series chains
  for (const led of modNodes) {
    if (used.has(led.idx) || led.role !== 'LED' || !led.isVerticalPassive) continue;
    const midPin = led.pins.find((p) => p.net && !isGndNet(p.net) && !isPwrNet(p.net));
    const gndPin = led.pins.find((p) => isGndNet(p.net));
    if (!midPin || !gndPin) continue;
    const res = modNodes.find((r) => !used.has(r.idx) && r.role === 'RES' && r.isVerticalPassive && r.pins.some((p) => p.net === midPin.net));
    if (!res) continue;
    used.add(led.idx);
    used.add(res.idx);
    blocks.push({ kind: 'LED_CHAIN', res, led, midNet: midPin.net, w: 115, h: 215 });
  }

  // 2) Detect Decoupling Cap Banks (2+ vertical caps sharing same power rail + GND)
  const capsByRail = new Map();
  for (const c of modNodes) {
    if (used.has(c.idx) || c.role !== 'CAP' || !c.isVerticalPassive) continue;
    const pwrP = c.pins.find((p) => isPwrNet(p.net));
    const gndP = c.pins.find((p) => isGndNet(p.net));
    if (!pwrP || !gndP) continue;
    if (!capsByRail.has(pwrP.net)) capsByRail.set(pwrP.net, []);
    capsByRail.get(pwrP.net).push(c);
  }
  for (const [rail, caps] of capsByRail.entries()) {
    if (caps.length < 2) continue;
    for (let start = 0; start < caps.length; start += 6) {
      const chunk = caps.slice(start, start + 6);
      if (chunk.length < 2) continue;
      for (const c of chunk) used.add(c.idx);
      blocks.push({ kind: 'DECAP_BANK', rail, caps: chunk, w: chunk.length * 80 + 40, h: 165 });
    }
  }

  // 3) Remaining nodes (sorted: ICs/connectors first, passives after)
  const rest = modNodes.filter((n) => !used.has(n.idx)).sort((a, b) => b.pins.length - a.pins.length);
  for (const nd of rest) {
    blocks.push({ kind: 'SINGLE', nd, w: nd.cellW, h: nd.cellH });
  }
  return blocks;
};

const modLayouts = [];
for (const mod of activeMods) {
  const modNodes = groups.get(mod.key) || [];
  const blocks = buildModuleBlocks(modNodes);
  // Pack blocks into clean variable-height rows targeting ~480..620 box width
  const targetW = mod.key === 'MCU' ? Math.max(500, ...blocks.map((b) => b.w)) : Math.max(460, Math.min(640, blocks.reduce((s, b) => s + b.w, 0) / Math.max(1, Math.ceil(blocks.length / 3))));
  const rows = [];
  let curRow = [], curW = 0, curH = 0;
  for (const blk of blocks) {
    if (curRow.length > 0 && curW + blk.w + 20 > targetW) {
      rows.push({ items: curRow, rowW: curW, rowH: curH });
      curRow = [];
      curW = 0;
      curH = 0;
    }
    curRow.push(blk);
    curW += (curRow.length > 1 ? 20 : 0) + blk.w;
    curH = Math.max(curH, blk.h);
  }
  if (curRow.length) rows.push({ items: curRow, rowW: curW, rowH: curH });

  const padX = 25, padTop = 25, padTitleBot = 45, rowGap = 20;
  const bw = snap10(Math.max(280, Math.max(...rows.map((r) => r.rowW)) + padX * 2));
  const bh = snap10(Math.max(180, rows.reduce((s, r) => s + r.rowH, 0) + Math.max(0, rows.length - 1) * rowGap + padTop + padTitleBot));
  modLayouts.push({ mod, rows, bw, bh, padX, padTop, rowGap });
}

// Arrange Bento boxes into a balanced 2- or 3-column grid
const colsPerRow = modLayouts.length <= 4 ? 2 : 3;
const colWidths = [];
const gridRowHeights = [];
for (let mIdx = 0; mIdx < modLayouts.length; mIdx++) {
  const r = Math.floor(mIdx / colsPerRow);
  const c = mIdx % colsPerRow;
  colWidths[c] = Math.max(colWidths[c] || 0, modLayouts[mIdx].bw);
  gridRowHeights[r] = Math.max(gridRowHeights[r] || 0, modLayouts[mIdx].bh);
}
const boxGap = 20;
const colX = [25];
for (let c = 1; c < colsPerRow; c++) colX[c] = snap10(colX[c - 1] + colWidths[c - 1] + boxGap);
const totalW = snap10(colX[colsPerRow - 1] + (colWidths[colsPerRow - 1] || 320) + 25);
const totalH = snap10(gridRowHeights.reduce((s, h) => s + h, 0) + Math.max(0, gridRowHeights.length - 1) * boxGap + 70);
const rowTopY = [totalH - 40];
for (let r = 1; r < gridRowHeights.length; r++) rowTopY[r] = snap10(rowTopY[r - 1] - gridRowHeights[r - 1] - boxGap);

// Outer professional sheet border + banner cleanly above top row
if (useBento && eda.sch_PrimitiveRectangle && eda.sch_PrimitiveRectangle.create) {
  await __safe(() => eda.sch_PrimitiveRectangle.create(5, totalH, totalW, totalH, 0, 0, '#0F172A', 'none', 1.8, null, null), null);
  if (eda.sch_PrimitiveText && eda.sch_PrimitiveText.create) {
    await __safe(() => eda.sch_PrimitiveText.create(snap5(5 + totalW / 2), totalH - 18, sheetTitle, 0, '#0F172A', null, 16, true, false, false, 4), null);
  }
}

// =========================================================================
// PHASE 3: Place & Wire Every Bento Box (Subcircuits + Pin-Column-Safe Fanout)
// =========================================================================
const wireSingleNode = async (nd) => {
  const bySide = { L: [], R: [], T: [], B: [] };
  for (const p of nd.pins) {
    if (!p.net) continue;
    if (p.rot === 180) bySide.L.push(p);
    else if (p.rot === 0) bySide.R.push(p);
    else if (p.rot === 90) bySide.T.push(p);
    else bySide.B.push(p);
  }

  // Handle vertical 2-pin passives cleanly (TOP pin up, BOT pin down)
  if (nd.isVerticalPassive && nd.pins.length === 2) {
    const sorted = [...nd.pins].sort((a, b) => b.y - a.y);
    const topP = sorted[0], botP = sorted[1];
    if (topP.net) {
      if (isPwrNet(topP.net)) {
        await wire([topP.x, topP.y, topP.x, topP.y + 15], '');
        await pwrFlag(topP.net, topP.x, topP.y + 15);
      } else if (isGndNet(topP.net)) {
        await wire([topP.x, topP.y, topP.x + 20, topP.y, topP.x + 20, botP.y - 15], '');
        await gndFlag(topP.x + 20, botP.y - 15, topP.net);
      } else {
        await wire([topP.x, topP.y, topP.x, topP.y + 15], '');
        const lw = await wire([topP.x, topP.y + 15, topP.x + 40, topP.y + 15], topP.net);
        if (lw) netLabels += 1;
      }
      nd.wiredCount += 1;
    }
    if (botP.net) {
      if (isGndNet(botP.net)) {
        await wire([botP.x, botP.y, botP.x, botP.y - 15], '');
        await gndFlag(botP.x, botP.y - 15, botP.net);
      } else if (isPwrNet(botP.net)) {
        await wire([botP.x, botP.y, botP.x + 20, botP.y, botP.x + 20, botP.y + 15], '');
        await pwrFlag(botP.net, botP.x + 20, botP.y + 15);
      } else {
        await wire([botP.x, botP.y, botP.x, botP.y - 15], '');
        const lw = await wire([botP.x, botP.y - 15, botP.x + 40, botP.y - 15], botP.net);
        if (lw) netLabels += 1;
      }
      nd.wiredCount += 1;
    }
    return;
  }

  // Handle LEFT and RIGHT pin columns with pin-column-safe contiguous GND busing & non-crossing power!
  for (const sideKey of ['L', 'R']) {
    const dir = sideKey === 'L' ? -1 : 1;
    // Sort top-to-bottom (descending Y)
    const sidePins = bySide[sideKey].sort((a, b) => b.y - a.y);
    if (!sidePins.length) continue;
    const minY = sidePins[sidePins.length - 1].y;
    const hasNonGndBelow = (idx) => sidePins.slice(idx + 1).some((q) => !isGndNet(q.net));
    const hasAnyAbove = (idx) => idx > 0;

    let idx = 0;
    while (idx < sidePins.length) {
      const p = sidePins[idx];
      if (isGndNet(p.net)) {
        // Collect CONTIGUOUS run of GND pins (no non-GND pins between them!)
        let end = idx;
        while (end + 1 < sidePins.length && isGndNet(sidePins[end + 1].net)) end += 1;
        const run = sidePins.slice(idx, end + 1);
        const clearAllBelow = !hasNonGndBelow(end);
        const gx = clearAllBelow ? p.x + dir * 20 : p.x + dir * 74;
        for (const gp of run) {
          await wire([gp.x, gp.y, gx, gp.y], '');
          nd.wiredCount += 1;
        }
        const runTopY = run[0].y;
        const runBotY = run[run.length - 1].y;
        const gndY = clearAllBelow ? runBotY - 15 : minY - 15;
        await wire([gx, runTopY, gx, gndY], '');
        await gndFlag(gx, gndY, run[0].net);
        idx = end + 1;
        continue;
      }
      if (isPwrNet(p.net)) {
        if (!hasAnyAbove(idx)) {
          // Topmost pin on this side: clean upward Power flag!
          await wire([p.x, p.y, p.x + dir * 20, p.y, p.x + dir * 20, p.y + 15], '');
          await pwrFlag(p.net, p.x + dir * 20, p.y + 15);
        } else {
          // Sandwiched power pin: clean horizontal split-stub (ZERO vertical crossing upper pins!)
          await splitStubPin(p, 14, 40);
        }
        nd.wiredCount += 1;
        idx += 1;
        continue;
      }
      await splitStubPin(p, 16, 48);
      nd.wiredCount += 1;
      idx += 1;
    }
  }

  // Handle TOP and BOTTOM pins cleanly
  for (const p of bySide.T) {
    if (isPwrNet(p.net)) {
      await wire([p.x, p.y, p.x, p.y + 15], '');
      await pwrFlag(p.net, p.x, p.y + 15);
    } else if (isGndNet(p.net)) {
      await wire([p.x, p.y, p.x, p.y + 15, p.x + 30, p.y + 15, p.x + 30, p.y - 15], '');
      await gndFlag(p.x + 30, p.y - 15, p.net);
    } else {
      await splitStubPin(p, 15, 40);
    }
    nd.wiredCount += 1;
  }
  for (const p of bySide.B) {
    if (isGndNet(p.net)) {
      await wire([p.x, p.y, p.x, p.y - 15], '');
      await gndFlag(p.x, p.y - 15, p.net);
    } else if (isPwrNet(p.net)) {
      await wire([p.x, p.y, p.x, p.y - 15, p.x + 25, p.y - 15, p.x + 25, p.y + 5], '');
      await pwrFlag(p.net, p.x + 25, p.y + 5);
    } else {
      await splitStubPin(p, 15, 40);
    }
    nd.wiredCount += 1;
  }
};

for (let mIdx = 0; mIdx < modLayouts.length; mIdx++) {
  const ml = modLayouts[mIdx];
  const r = Math.floor(mIdx / colsPerRow);
  const c = mIdx % colsPerRow;
  const bx = colX[c];
  const bw = colWidths[c];
  const byTop = rowTopY[r];
  const bh = gridRowHeights[r];
  const byBot = byTop - bh;

  if (useBento) {
    if (eda.sch_PrimitiveRectangle && typeof eda.sch_PrimitiveRectangle.create === 'function') {
      const rect = await __safe(() => eda.sch_PrimitiveRectangle.create(bx, byTop, bw, bh, 4, 0, '#2563EB', 'none', 1.2, null, null), null);
      if (rect) bentoBoxesDrawn += 1;
    }
    if (eda.sch_PrimitiveText && typeof eda.sch_PrimitiveText.create === 'function') {
      await __safe(() => eda.sch_PrimitiveText.create(snap5(bx + bw / 2), byBot + 12, ml.mod.title, 0, '#1D4ED8', null, 12, true, false, false, 4), null);
    }
  }

  let cursorY = byTop - ml.padTop;
  for (const row of ml.rows) {
    let cursorX = bx + ml.padX;
    for (const blk of row.items) {
      if (blk.kind === 'DECAP_BANK') {
        const capY = snap5(cursorY - row.rowH / 2);
        const placedCaps = [];
        for (let k = 0; k < blk.caps.length; k++) {
          const cap = blk.caps[k];
          const cx = snap5(cursorX + 40 + k * 80);
          const pins = await moveNode(cap, cx, capY, cap.rot);
          const sorted = [...pins].sort((a, b) => b.y - a.y);
          placedCaps.push({ cap, top: sorted[0], bot: sorted[sorted.length - 1] });
          cap.wiredCount += 2;
        }
        const topRailY = snap5(Math.max(...placedCaps.map((p) => p.top.y)) + 15);
        const botRailY = snap5(Math.min(...placedCaps.map((p) => p.bot.y)) - 15);
        const xFirst = placedCaps[0].top.x, xLast = placedCaps[placedCaps.length - 1].top.x;
        const xMid = snap5((xFirst + xLast) / 2);
        await wire([xFirst, topRailY, xLast, topRailY], '');
        for (const pc of placedCaps) await wire([pc.top.x, pc.top.y, pc.top.x, topRailY], '');
        await wire([xMid, topRailY, xMid, topRailY + 20], '');
        await pwrFlag(blk.rail, xMid, topRailY + 20);
        await wire([xFirst, botRailY, xLast, botRailY], '');
        for (const pc of placedCaps) await wire([pc.bot.x, pc.bot.y, pc.bot.x, botRailY], '');
        await gndFlag(xMid, botRailY, 'GND');
        subcircuitsWired += 1;
      } else if (blk.kind === 'LED_CHAIN') {
        const cx = snap5(cursorX + 45);
        const rY = snap5(cursorY - 50);
        const lY = snap5(cursorY - 135);
        const rPins = await moveNode(blk.res, cx, rY, blk.res.rot);
        const lPins = await moveNode(blk.led, cx, lY, blk.led.rot);
        const rSorted = [...rPins].sort((a, b) => b.y - a.y);
        const lSorted = [...lPins].sort((a, b) => b.y - a.y);
        // Ensure R bottom pin is midNet and LED top pin is midNet
        let rTop = rSorted[0], rBot = rSorted[1];
        if (rTop.net === blk.midNet && rBot.net !== blk.midNet) {
          const rot2 = blk.res.rot === 90 ? 270 : 90;
          const rp2 = await moveNode(blk.res, cx, rY, rot2);
          const s2 = [...rp2].sort((a, b) => b.y - a.y);
          rTop = s2[0]; rBot = s2[1];
        }
        let lTop = lSorted[0], lBot = lSorted[1];
        if (lBot.net === blk.midNet && lTop.net !== blk.midNet) {
          const rot2 = blk.led.rot === 90 ? 270 : 90;
          const lp2 = await moveNode(blk.led, cx, lY, rot2);
          const s2 = [...lp2].sort((a, b) => b.y - a.y);
          lTop = s2[0]; lBot = s2[1];
        }
        if (isPwrNet(rTop.net)) {
          await wire([rTop.x, rTop.y, rTop.x, rTop.y + 15], '');
          await pwrFlag(rTop.net, rTop.x, rTop.y + 15);
        } else if (rTop.net) {
          await wire([rTop.x, rTop.y, rTop.x, rTop.y + 15], '');
          const lw = await wire([rTop.x, rTop.y + 15, rTop.x + 40, rTop.y + 15], rTop.net);
          if (lw) netLabels += 1;
        }
        await wire([rBot.x, rBot.y, lTop.x, lTop.y], blk.midNet);
        await wire([lBot.x, lBot.y, lBot.x, lBot.y - 15], '');
        await gndFlag(lBot.x, lBot.y - 15, lBot.net || 'GND');
        blk.res.wiredCount += 2;
        blk.led.wiredCount += 2;
        subcircuitsWired += 1;
      } else {
        const nd = blk.nd;
        const px = snap5(cursorX - nd.boxLeft);
        const py = snap5(cursorY - nd.boxTop);
        await moveNode(nd, px, py, nd.rot);
        await wireSingleNode(nd);
      }
      cursorX += blk.w + 20;
    }
    cursorY -= row.rowH + ml.rowGap;
  }
}

for (const nd of nodes) {
  if (nd.expectedWiredCount > 0 && nd.wiredCount === 0) {
    unconnectedComponents.push({ designator: nd.it.designator, value: nd.it.value, expectedPins: nd.expectedWiredCount, realPins: nd.pins.length });
  }
  placed.push({
    designator: nd.it.designator,
    matchedName: nd.found.hit.name,
    supplierId: nd.found.hit.supplierId,
    pinCount: nd.pins.length,
    wiredCount: nd.wiredCount,
    unmatchedCount: nd.unmatchedCount,
    ok: Boolean(nd.comp),
    primitiveId: nd.pid,
  });
}

await __safe(() => eda.dmt_EditorControl.zoomToAllPrimitives(), null);
const placedCount = placed.filter((c) => c.ok).length;
const warnings = [];
if (unconnectedComponents.length > 0) {
  warnings.push('严重警告：' + unconnectedComponents.map((c) => c.designator + '(' + c.value + ')').join(', ') + ' 有 0 根引脚连线成功，请检查库器件引脚编号！');
}
if (unmatchedPins.length > 0) {
  warnings.push('共有 ' + unmatchedPins.length + ' 根预期引脚未匹配到真实符号引脚，请复核 unmatchedPins。');
}
${SCH_CHECK_JS}
return {
  ercWarnings,
  ok: placedCount > 0 && placedCount === items.length && !unmatchedPins.length && !unconnectedComponents.length,
  placedCount,
  total: items.length,
  bentoBoxesDrawn,
  subcircuitsWired,
  mpnsCleaned,
  wiredPins,
  netFlags,
  netLabels,
  unconnectedComponents,
  unmatchedPins: unmatchedPins.slice(0, 40),
  warnings,
  placed,
};
});
`);
  },

  /**
   * Exports a high-resolution PNG snapshot of the active (or first) EasyEDA Pro schematic page
   * together with instant ERC + primitive counts so any host agent can run a Visual QA loop
   * instead of stopping blindly at `erc: true`.
   */
  exportSchematicPreview(widthPx = 2400): string {
    const w = Math.max(800, Math.min(4000, Math.round(Number(widthPx) || 2400)));
    return script(`
const info = await __safe(() => eda.dmt_Schematic.getCurrentSchematicPageInfo(), null);
let pageName = (info && info.name) || 'P1';
if (!info) {
  const schs = __arr(await __safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), []));
  const firstPage = schs[0] && __arr(schs[0].page)[0];
  if (firstPage && firstPage.uuid) {
    const tab = await __safe(() => eda.dmt_EditorControl.openDocument(firstPage.uuid), null);
    await __safe(() => eda.dmt_EditorControl.waitForDocumentReady(tab || firstPage.uuid, 15000), null);
    pageName = firstPage.name || pageName;
  }
}
await __safe(() => eda.dmt_EditorControl.zoomToAllPrimitives(), null);
const comps = __arr(await __safe(() => eda.sch_PrimitiveComponent.getAll(), []));
const wires = __arr(await __safe(() => eda.sch_PrimitiveWire.getAll(), []));
const rects = __arr(await __safe(() => eda.sch_PrimitiveRectangle.getAll(), []));
const ercDetails = await __safe(() => eda.sch_Drc.check(true, false, true), null);
const ercIssueCount = Array.isArray(ercDetails) ? ercDetails.length : null;
const ercPassed = ercIssueCount === null ? null : ercIssueCount === 0;
let pngBase64 = null;
let byteLength = 0;
if (eda.sch_ManufactureData && typeof eda.sch_ManufactureData.getPngFile === 'function') {
  const f = await __safe(() => eda.sch_ManufactureData.getPngFile('sch_preview.png', {width:${w}}), null);
  if (f && typeof f.arrayBuffer === 'function') {
    const buf = new Uint8Array(await f.arrayBuffer());
    byteLength = buf.length;
    let bin = '';
    for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
    pngBase64 = btoa(bin);
  }
}
return {
  ok: Boolean(pngBase64),
  pageName,
  widthPx: ${w},
  byteLength,
  componentCount: comps.length,
  wireCount: wires.length,
  boxCount: rects.length,
  ercPassed,
  ercIssueCount,
  pngBase64,
};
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
      layer: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2' | 'INNER3' | 'INNER4' | 'INNER5' | 'INNER6';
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
    zones?: Array<{ net: string; layer: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2' | 'INNER3' | 'INNER4' | 'INNER5' | 'INNER6'; x: number; y: number; width: number; height: number }>;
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

${DOCUMENT_TRANSACTION_JS}
return await withGroup(eda.pcb_Document, curDoc?.uuid, async () => {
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

if (spec.syncFromSch && !importedFromSch) throw Error('未确认原理图变更导入');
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

${VERIFY_PLACEMENT_JS}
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
      await eda.pcb_PrimitiveComponent.modify(pid, { x: px, y: py, rotation: rot });
      await verifyPlacement(pid, desKey, px, py, rot);
      footprintsPlaced += 1;
    }
  } else {
    const found = await searchDevice({ designator: fp.designator, name: fp.name, value: fp.name, footprint: fp.package, lcscPart: fp.lcscPart });
    if (found && found.hit && eda.pcb_PrimitiveComponent && typeof eda.pcb_PrimitiveComponent.create === 'function') {
      const created = await __safe(() => eda.pcb_PrimitiveComponent.create(found.hit, 1, px, py, rot, false), null);
      const pid = created ? __pick(created, 'getState_PrimitiveId', 'primitiveId', null) : null;
      if (!pid || !desKey) throw Error('封装创建未确认: ' + desKey);
      await eda.pcb_PrimitiveComponent.modify(pid, { designator: String(fp.designator) });
      await verifyPlacement(pid, desKey, px, py, rot);
      footprintsPlaced += 1;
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
if (!outlineDrawn || footprintsPlaced < (spec.footprints || []).filter(f => !/COIL_FEED/i.test(f.package || '')).length) throw Error("板框或封装不完整");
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
  routingHandoffNote: !isNfcCoilBoard && trackSegsDrawn === 0
    ? '常规板卡铜走线由后续 routeSyncedPcb 按真实焊盘坐标自动计算并写回（drawPcbComplete 仅落板框/封装/NFC线圈）。'
    : undefined,
  viasDrawn,
  zonesDrawn,
  officialDrcCount,
  drcViolations,
};
});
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
      layer: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2' | 'INNER3' | 'INNER4' | 'INNER5' | 'INNER6';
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
    pcbZones?: Array<{ net: string; layer: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2' | 'INNER3' | 'INNER4' | 'INNER5' | 'INNER6'; x: number; y: number; width: number; height: number }>;
    /** Legacy callers specifying a target are rejected before writing. */
    target?: { schUuid?: string; pcbUuid?: string; boardName?: string };
  }): string {
    const priors = getEffectiveDesignPriors();
    const json = JSON.stringify({
      ...payload,
      learnedViaDrillMil: priors.viaDrillMil,
      learnedViaOuterMil: priors.viaOuterMil,
      learnedStitchPitchMm: priors.stitchingPitchMm,
    });
    return script(`
const spec = ${json};
const log = [];
const safeName = String(spec.boardLabel || 'AI_Board').replace(/[\\\\/:*?"<>|\\s]+/g, '_').slice(0, 28) + '_' + String(Date.now()).slice(-4);

// 0. Ensure a project is open in EasyEDA Pro
const curProj = await __safe(() => eda.dmt_Project.getCurrentProjectInfo(), null);
if (!curProj) {
  return { ok: false, error: '嘉立创 EDA 中当前未打开任何工程。请先在客户端新建或打开一个工程，再点击「一键同步写入嘉立创EDA」。' };
}

${DOCUMENT_TRANSACTION_JS}
if (spec.target) return {ok:false,error:'禁止复用旧图页'};
if (!canTransact(eda.sch_Document) || !canTransact(eda.pcb_Document))
  return {ok:false,error:'客户端缺少原理图或 PCB 事务接口，未新建板卡。请使用网表和 BOM 人工交接。'};
if (!curProj.uuid || !canTransact(eda.dmt_Project)) throw Error('缺少工程级事务，未创建图页或板卡');
const group = await eda.dmt_Project.beginCommandGroup('工作台整板同步');
if (!group?.groupId) throw Error('未获得工程级命令组');
try {
const syncBoard = async () => {
let schUuid = null, schPageUuid = null, pcbUuid = null, boardName = null;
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
    const foundPage = allPages.find((p) => p && (p.parentSchematicUuid === schUuid || p.parentUuid === schUuid));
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
if (!schUuid || !schPageUuid || !pcbUuid || !boardName) throw Error('无法确认新建板卡和两张图页，请核对项目');
log.push({ step: 'targetBoard', boardName, schUuid, schPageUuid, pcbUuid });

${LCSC_SAFE_SEARCH_JS}

// 2. Open Schematic page & draw all real components + wires + NetFlags/NetLabels
let schPlaced = 0;
let wiredPins = 0;
let netFlags = 0;
let netLabels = 0;
const schResults = [];
let schematicWarnings;

if (schPageUuid) {
  const schTab = await __safe(() => eda.dmt_EditorControl.openDocument(schPageUuid), null);
  await __safe(() => eda.dmt_EditorControl.waitForDocumentReady(schTab || schPageUuid, 15000), null);

  await withGroup(eda.sch_Document, schPageUuid, async () => {
  const items = Array.isArray(spec.schematicComponents) ? spec.schematicComponents : [];
  await prefetchLcscIds(items.map(x => x.lcscPart).filter(Boolean));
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

  // === Textbook A4 Bento-Grid Topology Schematic Engine (Distilled from 立创·地阔星 / 梁山派·天空星) ===
  const snap5 = (v) => Math.round(v / 5) * 5;
  const snap10 = (v) => Math.round(v / 10) * 10;
  const isPwrNet = (n) => /^(GND|AGND|DGND|PGND|VSS|VCC|VDD|3V3|5V|VBUS|VBUS_5V|5V_IN|3V3_VDDA|V_RF|VCC_RF|VOUT|VIN)$/i.test(String(n || '').trim());
  const isGndNet = (n) => /^(GND|AGND|DGND|PGND|VSS)$/i.test(String(n || '').trim());
  const isPosPwrNet = (n) => isPwrNet(n) && !isGndNet(n);
  const getPinsArr = (sc) => (Array.isArray(sc.it && sc.it.pins) ? sc.it.pins : []);
  const getNetsArr = (sc) => getPinsArr(sc).map((p) => String((p && p.net) || '').trim().toUpperCase()).filter((n) => n && n !== 'NC');

  // Hide overly long verbose manufacturer strings on small LEDs/switches without altering BOM/LCSC metadata!
  const hideMpnPids = new Set(stagedSch.filter((sc) => /^(D|LED|SW)\\d*$/i.test(String((sc.it && sc.it.designator) || ''))).map((sc) => sc.pid).filter(Boolean));
  if (hideMpnPids.size && eda.sch_PrimitiveAttribute && typeof eda.sch_PrimitiveAttribute.getAll === 'function' && typeof eda.sch_PrimitiveAttribute.modify === 'function') {
    const allAttrs = __arr(await __safe(() => eda.sch_PrimitiveAttribute.getAll(), []));
    for (const a of allAttrs) {
      const parentId = __pick(a, 'getState_ParentPrimitiveId', 'parentPrimitiveId', null);
      if (!parentId || !hideMpnPids.has(parentId)) continue;
      const k = String(__pick(a, 'getState_Key', 'key', '')).toLowerCase();
      const v = String(__pick(a, 'getState_Value', 'value', ''));
      if ((k === 'name' || k === 'value') && v.length >= 8) {
        const aid = __pick(a, 'getState_PrimitiveId', 'primitiveId', null);
        if (aid) await __safe(() => eda.sch_PrimitiveAttribute.modify(aid, { valueVisible: false, keyVisible: false }), null);
      }
    }
  }

  const drawWire = async (pts, net = '') => {
    const clean = pts.map((v) => snap5(v));
    if (clean.length < 4) return null;
    if (clean.length === 4 && clean[0] === clean[2] && clean[1] === clean[3]) return null;
    const w = await __safe(() => eda.sch_PrimitiveWire.create(clean, net || ''), null);
    if (w) wiredPins += 1;
    return w;
  };
  const placePwrFlag = async (net, x, y, rot = 0) => {
    const f = await __safe(() => eda.sch_PrimitiveComponent.createNetFlag('Power', net, snap5(x), snap5(y), rot, false), null);
    if (f) netFlags += 1;
    return f;
  };
  const placeGndFlag = async (x, y, rot = 0, net = 'GND') => {
    const f = await __safe(() => eda.sch_PrimitiveComponent.createNetFlag('Ground', net, snap5(x), snap5(y), rot, false), null);
    if (f) netFlags += 1;
    return f;
  };
  const readResolvedPins = async (sc) => {
    const finalPins = sc.pid && eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId
      ? __arr(await __safe(() => eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(sc.pid), []))
      : [];
    const expectedPins = getPinsArr(sc);
    return finalPins.map((rp, pIdx) => {
      const pNum = String(__pick(rp, 'getState_PinNumber', 'pinNumber', __pick(rp, 'getState_Number', 'number', pIdx + 1))).trim();
      const pName = String(__pick(rp, 'getState_PinName', 'pinName', __pick(rp, 'getState_Name', 'name', ''))).trim();
      const matched = matchExpectedPin(pNum, pName, pIdx, finalPins.length, expectedPins, sc.it.designator);
      const net = matched && matched.net ? String(matched.net).trim() : '';
      const x = __num(__pick(rp, 'getState_X', 'x', NaN));
      const y = __num(__pick(rp, 'getState_Y', 'y', NaN));
      const rawRot = __pick(rp, 'getState_Rotation', 'rotation', 0);
      const rot = Number.isFinite(Number(rawRot)) ? ((Number(rawRot) % 360) + 360) % 360 : 0;
      return { rp, num: pNum, name: pName, net, x, y, rot, ref: sc.it.designator, pinCount: finalPins.length };
    }).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  };
  const moveComp = async (sc, x, y, rotation = 0) => {
    if (sc.pid && eda.sch_PrimitiveComponent && typeof eda.sch_PrimitiveComponent.modify === 'function') {
      await __safe(() => eda.sch_PrimitiveComponent.modify(sc.pid, { x: snap5(x), y: snap5(y), rotation }), null);
    }
    return await readResolvedPins(sc);
  };
  // Self-verifying vertical orientation: guarantees Power/Signal on TOP (+y) and GND/Cathode on BOTTOM (-y)!
  const placeVertical = async (sc, x, y, topNetPred) => {
    let pins = await moveComp(sc, x, y, 90);
    if (pins.length === 2) {
      const top = pins[0].y >= pins[1].y ? pins[0] : pins[1];
      const bot = pins[0].y >= pins[1].y ? pins[1] : pins[0];
      if (!topNetPred(top.net) && topNetPred(bot.net)) pins = await moveComp(sc, x, y, 270);
    }
    const sorted = [...pins].sort((a, b) => b.y - a.y);
    return { top: sorted[0], bot: sorted[sorted.length - 1], pins };
  };
  // Self-verifying horizontal orientation: guarantees Input on LEFT (-x) and Output on RIGHT (+x)!
  const placeHorizontal = async (sc, x, y, leftNetPred) => {
    let pins = await moveComp(sc, x, y, 0);
    if (pins.length === 2) {
      const left = pins[0].x <= pins[1].x ? pins[0] : pins[1];
      const right = pins[0].x <= pins[1].x ? pins[1] : pins[0];
      if (!leftNetPred(left.net) && leftNetPred(right.net)) pins = await moveComp(sc, x, y, 180);
    }
    const sorted = [...pins].sort((a, b) => a.x - b.x);
    return { left: sorted[0], right: sorted[sorted.length - 1], pins };
  };
  // Split-segment outward stub: blank clearance lead + labeled outer wire -> ZERO pin-number overlap!
  const splitStubPin = async (p, clearLen = 20, labelLen = 50) => {
    if (!p.net || p.net.toUpperCase() === 'NC') return;
    let dx = 1, dy = 0;
    if (p.rot === 0) { dx = 1; dy = 0; }
    else if (p.rot === 180) { dx = -1; dy = 0; }
    else if (p.rot === 90) { dx = 0; dy = 1; }
    else if (p.rot === 270) { dx = 0; dy = -1; }
    const mx = p.x + dx * clearLen, my = p.y + dy * clearLen;
    const fx = p.x + dx * (clearLen + labelLen), fy = p.y + dy * (clearLen + labelLen);
    await drawWire([p.x, p.y, mx, my], '');
    await drawWire([mx, my, fx, fy], p.net);
  };
  const drawBentoBox = async (x1, yBot, x2, yTop, title) => {
    const w = x2 - x1, h = yTop - yBot;
    if (eda.sch_PrimitiveRectangle && typeof eda.sch_PrimitiveRectangle.create === 'function') {
      await __safe(() => eda.sch_PrimitiveRectangle.create(x1, yTop, w, h, 4, 0, '#2563EB', 'none', 1.2, null, null), null);
    }
    if (title && eda.sch_PrimitiveText && typeof eda.sch_PrimitiveText.create === 'function') {
      await __safe(() => eda.sch_PrimitiveText.create(x1 + w / 2, yBot + 10, title, 0, '#1D4ED8', null, 11, true, false, false, 4), null);
    }
    minBoxX = Math.min(minBoxX, x1); maxBoxX = Math.max(maxBoxX, x2);
    minBoxY = Math.min(minBoxY, yBot); maxBoxY = Math.max(maxBoxY, yTop);
  };

  // Classify components into 10 Atomic Bento Sub-Circuits (ZERO "Supporting Components" graveyard!)
  const buckets = { usb: [], ldo: [], led: [], reset: [], boot: [], decap: [], swd: [], mcu: [], headers: [], clock: [], aux: [] };
  const assigned = new Map();
  let ldo3v3SmallCaps = 0;

  for (const sc of stagedSch) {
    const dU = String((sc.it && sc.it.designator) || '').trim().toUpperCase();
    const nU = (String((sc.it && sc.it.name) || '') + ' ' + String((sc.it && sc.it.value) || '') + ' ' + String((sc.found && sc.found.hit && sc.found.hit.name) || '')).toUpperCase();
    const netsStr = getNetsArr(sc).join(' ');
    if (/(TYPE-?C|USB-?C|USBLC6|TPD2E|ESD)/.test(nU) || (/^J\\d+$/.test(dU) && /(VBUS|USB_DP|USB_DM|USB_CC)/.test(netsStr))) assigned.set(sc, 'usb');
    else if (/(AMS1117|LM1117|ME6211|HT7333|RT9013|TPS54|BUCK|LDO|REGULATOR)/.test(nU)) assigned.set(sc, 'ldo');
    else if (/^(Y|X|XTAL)\\d*$/.test(dU) || /(CRYSTAL|XTAL|OSC)/.test(nU)) assigned.set(sc, 'clock');
    else if (/^(D|LED)\\d*$/.test(dU) && !/(DIODE|SCHOTTKY|TVS|SS34|1N58)/.test(nU)) assigned.set(sc, 'led');
    else if (/^SW\\d*$/.test(dU) || /(TACT|RESET|KEY)/.test(nU)) assigned.set(sc, 'reset');
    else if (/^J\\d+$/.test(dU) && /BOOT/.test(netsStr)) assigned.set(sc, 'boot');
    else if (/^J\\d+$/.test(dU) && /(SWDIO|SWCLK|SWD|JTAG)/.test(netsStr)) assigned.set(sc, 'swd');
    else if (/^FB\\d*$/.test(dU)) assigned.set(sc, 'decap');
    else if (/^U\\d+$/.test(dU) && !/(CH340|CP210|FT232|MAX485|CAN|RS485|LDO|1117|USBLC)/.test(nU) && sc.pinCount >= 16) assigned.set(sc, 'mcu');
    else if (/^(H|J)\\d+$/.test(dU) && sc.pinCount >= 6) assigned.set(sc, 'headers');
    else if (/(CH340|CP210|FT232|UART|RS485|CAN|SENSOR)/.test(nU)) assigned.set(sc, 'aux');
  }
  // Pass 2: Pull EVERY passive (R/C/L/D) into the exact atomic sub-circuit it serves by netlist affinity!
  for (const sc of stagedSch) {
    if (assigned.has(sc)) continue;
    const dU = String((sc.it && sc.it.designator) || '').trim().toUpperCase();
    const nU = (String((sc.it && sc.it.name) || '') + ' ' + String((sc.it && sc.it.value) || '')).toUpperCase();
    const nets = getNetsArr(sc);
    const netsStr = nets.join(' ');
    if (/OSC|XTAL/.test(netsStr)) assigned.set(sc, 'clock');
    else if (/NRST|RESET/.test(netsStr)) assigned.set(sc, 'reset');
    else if (/BOOT|PB2/.test(netsStr)) assigned.set(sc, 'boot');
    else if (/LED|PWR_LED|USR_LED/.test(netsStr) || [...assigned.entries()].some(([o, b]) => b === 'led' && getNetsArr(o).some((n) => !isPwrNet(n) && nets.includes(n)))) assigned.set(sc, 'led');
    else if (/USB_CC|USB_DP|USB_DM|PA12|PA11/.test(netsStr)) assigned.set(sc, 'usb');
    else if (/VDDA/.test(netsStr)) assigned.set(sc, 'decap');
    else if (/^C\\d+$/.test(dU) && (nets.includes('VBUS_5V') || nets.includes('VBUS') || nets.includes('5V') || nets.includes('5V_IN'))) assigned.set(sc, 'ldo');
    else if (/^C\\d+$/.test(dU) && nets.some((n) => isPosPwrNet(n)) && nets.some((n) => isGndNet(n))) {
      if (buckets.ldo.length > 0 || [...assigned.values()].includes('ldo')) {
        if (/10U|22U|4\\.7U|47U/.test(nU) || ldo3v3SmallCaps < 1) {
          if (!/10U|22U|4\\.7U|47U/.test(nU)) ldo3v3SmallCaps++;
          assigned.set(sc, 'ldo');
        } else assigned.set(sc, 'decap');
      } else assigned.set(sc, 'decap');
    } else {
      let matched = null;
      for (const net of nets) {
        if (isPwrNet(net)) continue;
        for (const [other, blk] of assigned.entries()) {
          if (getNetsArr(other).includes(net)) { matched = blk; break; }
        }
        if (matched) break;
      }
      assigned.set(sc, matched || 'aux');
    }
  }
  for (const [sc, blk] of assigned.entries()) {
    buckets[blk].push(sc);
    schResults.push({ designator: sc.it.designator, matched: sc.found.hit.name, supplierId: sc.found.hit.supplierId, ok: Boolean(sc.comp) });
  }

  // Generic compact vertical-shunt renderer for any non-standard or auxiliary Bento box
  const renderGenericCompactBox = async (items, x1, yBot, x2, yTop, title) => {
    await drawBentoBox(x1, yBot, x2, yTop, title);
    const shunts = items.filter((sc) => sc.pinCount === 2 && getNetsArr(sc).some((n) => isGndNet(n)));
    const others = items.filter((sc) => !shunts.includes(sc));
    let cx = x1 + 65, cy = yTop - 65;
    for (const sc of others) {
      const pins = sc.pinCount === 2
        ? (await placeHorizontal(sc, cx, cy, (n) => isPosPwrNet(n))).pins
        : await moveComp(sc, cx, cy, 0);
      for (const p of pins) {
        if (!p.net) continue;
        if (isGndNet(p.net)) { await drawWire([p.x, p.y, p.x, p.y - 15], ''); await placeGndFlag(p.x, p.y - 15, 0); }
        else if (isPosPwrNet(p.net) && pins.length <= 6) { await drawWire([p.x, p.y, p.x, p.y + 15], ''); await placePwrFlag(p.net, p.x, p.y + 15, 0); }
        else await splitStubPin(p, 15, 40);
      }
      cx += Math.max(95, Math.min(180, sc.offL + sc.offR + 65));
      if (cx > x2 - 65) { cx = x1 + 65; cy -= 95; }
    }
    if (shunts.length) {
      const sy = Math.max(yBot + 55, Math.min(cy - 10, yBot + 70));
      const placed = [];
      let sx = x1 + 45;
      for (const sc of shunts) {
        const res = await placeVertical(sc, sx, sy, (n) => !isGndNet(n));
        placed.push(res);
        if (res.top && res.top.net) {
          if (isPosPwrNet(res.top.net)) { await drawWire([res.top.x, res.top.y, res.top.x, res.top.y + 15], ''); await placePwrFlag(res.top.net, res.top.x, res.top.y + 15, 0); }
          else { await drawWire([res.top.x, res.top.y, res.top.x, res.top.y + 10], ''); await drawWire([res.top.x, res.top.y + 10, res.top.x + 35, res.top.y + 10], res.top.net); }
        }
        sx += 50;
      }
      const gndY = sy - 30;
      for (const p of placed) if (p.bot) await drawWire([p.bot.x, p.bot.y, p.bot.x, gndY], '');
      if (placed.length >= 2) await drawWire([placed[0].bot.x, gndY, placed[placed.length - 1].bot.x, gndY], '');
      await placeGndFlag(snap10((placed[0].bot.x + placed[placed.length - 1].bot.x) / 2), gndY, 0);
    }
  };

  // === DYNAMIC A4 BENTO-GRID EXECUTION (X: [20..1280], Y: [40..885], 10-unit gutters!) ===
  const hasFullMcuBoard = buckets.mcu.length > 0 || buckets.ldo.length > 0 || buckets.clock.length > 0;
  if (!hasFullMcuBoard) {
    // Compact single/dual-row Bento layout for simple boards (e.g., NFC cards, LED boards, sensor breakouts)
    const activeEntries = Object.entries(buckets).filter(([, arr]) => arr.length > 0);
    const cols = Math.min(3, Math.max(1, activeEntries.length));
    const colW = Math.max(280, Math.min(420, Math.floor(1240 / cols)));
    const rowH = 240;
    for (let idx = 0; idx < activeEntries.length; idx++) {
      const [k, arr] = activeEntries[idx];
      const col = idx % cols, row = Math.floor(idx / cols);
      const x1 = 20 + col * (colW + 10);
      const yTop = 860 - row * (rowH + 10);
      await renderGenericCompactBox(arr, x1, yTop - rowH, x1 + colW, yTop, k.toUpperCase());
    }
  } else {
    // ROW 1 (TOP): Y = [655..875] -> USB/ESD | LDO | LED | Reset | Boot
    if (buckets.usb.length) {
      await drawBentoBox(20, 655, 400, 875, 'Type-C 供电与 ESD 保护');
      const usbConn = buckets.usb.find((sc) => /^J\\d+$/i.test(sc.it.designator));
      const esdIc = buckets.usb.find((sc) => /^U\\d+$/i.test(sc.it.designator));
      const ccRes = buckets.usb.filter((sc) => /^R\\d+$/i.test(sc.it.designator) && getNetsArr(sc).some((n) => /CC/.test(n)));
      const otherUsb = buckets.usb.filter((sc) => sc !== usbConn && sc !== esdIc && !ccRes.includes(sc));
      if (usbConn) {
        const probe0 = await moveComp(usbConn, 85, 775, 0);
        const leftCnt = probe0.filter((p) => p.x < 85).length;
        const jPins = leftCnt > probe0.length / 2 ? await moveComp(usbConn, 85, 775, 180) : probe0;
        const lGnd = jPins.filter((p) => p.x < 85 && isGndNet(p.net)).sort((a, b) => a.y - b.y);
        if (lGnd.length >= 2) {
          const gx = lGnd[0].x - 15;
          for (const p of lGnd) await drawWire([p.x, p.y, gx, p.y], '');
          await drawWire([gx, lGnd[0].y, gx, lGnd[lGnd.length - 1].y], '');
          await drawWire([gx, lGnd[0].y, gx, lGnd[0].y - 10], '');
          await placeGndFlag(gx, lGnd[0].y - 10, 0);
        }
        for (const p of jPins.filter((p) => p.x > 85)) {
          if (!p.net) continue;
          if (isGndNet(p.net)) { await drawWire([p.x, p.y, p.x + 40, p.y], ''); await placeGndFlag(p.x + 40, p.y, 90); }
          else await splitStubPin(p, 15, 45);
        }
      }
      if (esdIc) {
        const u2Pins = await moveComp(esdIc, 285, 825, 0);
        for (const p of u2Pins) {
          if (!p.net) continue;
          if (isGndNet(p.net)) { await drawWire([p.x, p.y, p.x - 20, p.y], ''); await placeGndFlag(p.x - 20, p.y, 270); }
          else if (isPosPwrNet(p.net)) { await drawWire([p.x, p.y, p.x + 25, p.y], p.net); }
          else { const dir = p.x < 285 ? -1 : 1; await drawWire([p.x, p.y, p.x + dir * 25, p.y], p.net); }
        }
      }
      if (ccRes.length) {
        const placedCc = [];
        for (let i = 0; i < ccRes.length; i++) {
          const r = await placeVertical(ccRes[i], 215 + i * 55, 725, (n) => !isGndNet(n));
          placedCc.push(r);
          if (r.top && r.top.net) { await drawWire([r.top.x, r.top.y, r.top.x, r.top.y + 10], ''); await drawWire([r.top.x, r.top.y + 10, r.top.x + 35, r.top.y + 10], r.top.net); }
        }
        const ccGndY = 695;
        for (const r of placedCc) if (r.bot) await drawWire([r.bot.x, r.bot.y, r.bot.x, ccGndY], '');
        if (placedCc.length >= 2) await drawWire([placedCc[0].bot.x, ccGndY, placedCc[placedCc.length - 1].bot.x, ccGndY], '');
        await placeGndFlag(snap10((placedCc[0].bot.x + placedCc[placedCc.length - 1].bot.x) / 2), ccGndY, 0);
      }
      for (let i = 0; i < otherUsb.length; i++) {
        const sc = otherUsb[i];
        const r = await placeVertical(sc, 350 - i * 40, 725, (n) => isPosPwrNet(n));
        if (r.top && r.top.net) { await drawWire([r.top.x, r.top.y, r.top.x, r.top.y + 15], ''); if (isPosPwrNet(r.top.net)) await placePwrFlag(r.top.net, r.top.x, r.top.y + 15, 0); }
        if (r.bot && r.bot.net) { await drawWire([r.bot.x, r.bot.y, r.bot.x, 695], ''); await drawWire([r.bot.x, 695, r.bot.x + 35, 695], r.bot.net); }
      }
    }

    if (buckets.ldo.length) {
      await drawBentoBox(410, 655, 715, 875, 'LDO 稳压电源电路');
      const reg = buckets.ldo.find((sc) => /^U\\d+$/i.test(sc.it.designator));
      const inCaps = buckets.ldo.filter((sc) => sc !== reg && getNetsArr(sc).some((n) => /VBUS|5V|VIN/.test(n)));
      const outCaps = buckets.ldo.filter((sc) => sc !== reg && !inCaps.includes(sc));
      const pIn = [], pOut = [];
      for (let i = 0; i < inCaps.length; i++) pIn.push(await placeVertical(inCaps[i], 435 + i * 40, 745, (n) => !isGndNet(n)));
      const regPins = reg ? await moveComp(reg, 550, 775, 0) : [];
      for (let i = 0; i < outCaps.length; i++) pOut.push(await placeVertical(outCaps[i], 625 + i * 40, 745, (n) => !isGndNet(n)));
      const vinPin = regPins.find((p) => /VIN|IN|VBUS|5V/i.test(p.name + ' ' + p.net));
      const voutR = regPins.filter((p) => /VOUT|OUT|3V3/i.test(p.name + ' ' + p.net)).sort((a, b) => b.x - a.x)[0];
      const voutL = regPins.filter((p) => /VOUT|OUT|3V3/i.test(p.name + ' ' + p.net) && p !== voutR)[0];
      const gndPin = regPins.find((p) => isGndNet(p.net) || /GND/i.test(p.name));
      const inNet = (vinPin && vinPin.net) || (pIn[0] && pIn[0].top && pIn[0].top.net) || 'VBUS_5V';
      const outNet = (voutR && voutR.net) || (pOut[0] && pOut[0].top && pOut[0].top.net) || '3V3';
      if (vinPin && pIn.length) {
        await drawWire([pIn[0].top.x, pIn[0].top.y, pIn[0].top.x, vinPin.y, vinPin.x, vinPin.y], '');
        for (const c of pIn) await drawWire([c.top.x, c.top.y, c.top.x, vinPin.y], '');
        await drawWire([pIn[0].top.x, vinPin.y, pIn[0].top.x, vinPin.y + 25], '');
        await placePwrFlag(inNet, pIn[0].top.x, vinPin.y + 25, 0);
      }
      if (voutR && pOut.length) {
        const lastOut = pOut[pOut.length - 1];
        await drawWire([voutR.x, voutR.y, lastOut.top.x, voutR.y], '');
        for (const c of pOut) await drawWire([c.top.x, c.top.y, c.top.x, voutR.y], '');
        await drawWire([lastOut.top.x, voutR.y, lastOut.top.x, voutR.y + 20], '');
        await placePwrFlag(outNet, lastOut.top.x, voutR.y + 20, 0);
      }
      if (voutL) await drawWire([voutL.x, voutL.y, voutL.x - 30, voutL.y], outNet);
      if (gndPin) {
        await drawWire([gndPin.x, gndPin.y, gndPin.x - 25, gndPin.y, gndPin.x - 25, gndPin.y + 15], '');
        await placeGndFlag(gndPin.x - 25, gndPin.y + 15, 270);
      }
      const allLdoCaps = [...pIn, ...pOut].filter((c) => c.bot);
      if (allLdoCaps.length) {
        const gy = 705;
        for (const c of allLdoCaps) await drawWire([c.bot.x, c.bot.y, c.bot.x, gy], '');
        await drawWire([allLdoCaps[0].bot.x, gy, allLdoCaps[allLdoCaps.length - 1].bot.x, gy], '');
        await placeGndFlag(550, gy, 0);
      }
    }

    if (buckets.led.length) {
      await drawBentoBox(725, 655, 905, 875, 'LED 状态指示');
      const leds = buckets.led.filter((sc) => /^(D|LED)/i.test(sc.it.designator));
      const resList = buckets.led.filter((sc) => !leds.includes(sc));
      for (let i = 0; i < leds.length; i++) {
        const led = leds[i];
        const ledNets = getNetsArr(led);
        const pairR = resList.find((r) => getNetsArr(r).some((n) => !isPwrNet(n) && ledNets.includes(n)));
        const sharedNet = pairR ? getNetsArr(pairR).find((n) => !isPwrNet(n) && ledNets.includes(n)) : '';
        const bx = 765 + i * 80;
        if (pairR) {
          const rP = await placeVertical(pairR, bx, 825, (n) => isPosPwrNet(n));
          const dP = await placeVertical(led, bx, 735, (n) => n.toUpperCase() === sharedNet);
          if (rP.top && rP.top.net) { await drawWire([rP.top.x, rP.top.y, rP.top.x, rP.top.y + 10], ''); await placePwrFlag(rP.top.net, rP.top.x, rP.top.y + 10, 0); }
          await drawWire([rP.bot.x, rP.bot.y, dP.top.x, dP.top.y], sharedNet || '');
          if (dP.bot && isGndNet(dP.bot.net)) { await drawWire([dP.bot.x, dP.bot.y, dP.bot.x, 700], ''); await placeGndFlag(dP.bot.x, 700, 0); }
          else if (dP.bot && dP.bot.net) { await drawWire([dP.bot.x, dP.bot.y, dP.bot.x, 700], ''); await drawWire([dP.bot.x, 700, dP.bot.x + 40, 700], dP.bot.net); }
        }
      }
    }

    if (buckets.reset.length) {
      await drawBentoBox(915, 655, 1075, 875, '复位电路 (Reset)');
      const rRst = buckets.reset.find((sc) => /^R\\d+$/i.test(sc.it.designator));
      const cRst = buckets.reset.find((sc) => /^C\\d+$/i.test(sc.it.designator));
      const swRst = buckets.reset.find((sc) => /^SW\\d+$/i.test(sc.it.designator));
      const nrstBusY = 780, rstGndY = 710;
      const rP = rRst ? await placeVertical(rRst, 1005, 820, (n) => isPosPwrNet(n)) : null;
      const cP = cRst ? await placeVertical(cRst, 1005, 745, (n) => !isGndNet(n)) : null;
      const swPins = swRst ? await moveComp(swRst, 960, 750, 0) : [];
      const rstNet = (rP && rP.bot && rP.bot.net) || (cP && cP.top && cP.top.net) || 'NRST';
      if (rP && rP.top) { await drawWire([rP.top.x, rP.top.y, rP.top.x, rP.top.y + 10], ''); await placePwrFlag(rP.top.net || '3V3', rP.top.x, rP.top.y + 10, 0); await drawWire([rP.bot.x, rP.bot.y, rP.bot.x, nrstBusY], ''); }
      if (cP && cP.top) { await drawWire([cP.top.x, cP.top.y, cP.top.x, nrstBusY], ''); await drawWire([cP.bot.x, cP.bot.y, cP.bot.x, rstGndY], ''); }
      for (const p of swPins) {
        if (!p.net) continue;
        if (isGndNet(p.net)) await drawWire([p.x, p.y, p.x, rstGndY, 1005, rstGndY], '');
        else await drawWire([p.x, p.y, p.x, nrstBusY, 1005, nrstBusY], '');
      }
      await drawWire([1005, nrstBusY, 1065, nrstBusY], rstNet);
      await placeGndFlag(975, rstGndY, 0);
    }

    if (buckets.boot.length) {
      await drawBentoBox(1085, 655, 1280, 875, 'BOOT 启动配置');
      const jBoot = buckets.boot.find((sc) => /^J\\d+$/i.test(sc.it.designator));
      const rBoot = buckets.boot.filter((sc) => /^R\\d+$/i.test(sc.it.designator));
      const rSeries = rBoot.find((sc) => !getNetsArr(sc).some((n) => isGndNet(n)));
      const rPd = rBoot.filter((sc) => sc !== rSeries);
      if (jBoot) {
        const jPins = await moveComp(jBoot, 1250, 810, 0);
        const p1 = jPins.find((p) => isPosPwrNet(p.net));
        const p3 = jPins.find((p) => isGndNet(p.net));
        const p2 = jPins.find((p) => p !== p1 && p !== p3);
        if (p1) { await drawWire([p1.x, p1.y, p1.x - 15, p1.y, p1.x - 15, p1.y + 15], ''); await placePwrFlag(p1.net, p1.x - 15, p1.y + 15, 0); }
        if (p3) { await drawWire([p3.x, p3.y, p3.x - 15, p3.y, p3.x - 15, p3.y - 15], ''); await placeGndFlag(p3.x - 15, p3.y - 15, 0); }
        if (p2 && rSeries) {
          const rP = await placeHorizontal(rSeries, 1145, p2.y, (n) => n !== p2.net);
          await drawWire([p2.x, p2.y, p2.x - 15, p2.y], '');
          await drawWire([p2.x - 15, p2.y, rP.right.x, rP.right.y], p2.net);
          await drawWire([rP.left.x, rP.left.y, 1095, rP.left.y], rP.left.net || 'BOOT0');
        }
      }
      for (let i = 0; i < rPd.length; i++) {
        const rP = await placeVertical(rPd[i], 1175 + i * 45, 740, (n) => !isGndNet(n));
        if (rP.top && rP.top.net) { await drawWire([rP.top.x, rP.top.y, rP.top.x, rP.top.y + 10], ''); await drawWire([rP.top.x, rP.top.y + 10, rP.top.x - 50, rP.top.y + 10], rP.top.net); }
        if (rP.bot) { await drawWire([rP.bot.x, rP.bot.y, rP.bot.x, 705], ''); await placeGndFlag(rP.bot.x, 705, 0); }
      }
    }

    // ROW 2 (MIDDLE): Y = [220..645] -> Decap/VDDA + SWD | MCU | Headers
    if (buckets.decap.length) {
      await drawBentoBox(20, 420, 400, 645, '主控电源去耦与滤波');
      const fb = buckets.decap.find((sc) => /^FB\\d*$/i.test(sc.it.designator));
      const vddaCaps = buckets.decap.filter((sc) => sc !== fb && getNetsArr(sc).some((n) => /VDDA/.test(n)));
      const mainCaps = buckets.decap.filter((sc) => sc !== fb && !vddaCaps.includes(sc));
      const decTopY = 545, decBotY = 485;
      const pMain = [], pVdda = [];
      for (let i = 0; i < mainCaps.length; i++) pMain.push(await placeVertical(mainCaps[i], 45 + i * 50, 520, (n) => !isGndNet(n)));
      const fbP = fb ? await placeHorizontal(fb, 45 + Math.max(1, mainCaps.length) * 50 + 10, decTopY, (n) => !/VDDA/i.test(n)) : null;
      const vStartX = fbP ? fbP.right.x + 45 : 45 + mainCaps.length * 50 + 15;
      for (let i = 0; i < vddaCaps.length; i++) pVdda.push(await placeVertical(vddaCaps[i], vStartX + i * 45, 520, (n) => !isGndNet(n)));
      if (pMain.length) {
        const rightEnd = fbP ? fbP.left.x : pMain[pMain.length - 1].top.x;
        await drawWire([pMain[0].top.x, decTopY, rightEnd, decTopY], '');
        for (const c of pMain) await drawWire([c.top.x, c.top.y, c.top.x, decTopY], '');
        const midX = snap10((pMain[0].top.x + pMain[pMain.length - 1].top.x) / 2);
        await drawWire([midX, decTopY, midX, decTopY + 25], '');
        await placePwrFlag((pMain[0].top && pMain[0].top.net) || '3V3', midX, decTopY + 25, 0);
      }
      if (fbP && pVdda.length) {
        await drawWire([fbP.right.x, decTopY, pVdda[pVdda.length - 1].top.x, decTopY], '');
        for (const c of pVdda) await drawWire([c.top.x, c.top.y, c.top.x, decTopY], '');
        const midV = snap10((pVdda[0].top.x + pVdda[pVdda.length - 1].top.x) / 2);
        await drawWire([midV, decTopY, midV, decTopY + 25], '');
        await placePwrFlag((pVdda[0].top && pVdda[0].top.net) || '3V3_VDDA', midV, decTopY + 25, 0);
      }
      const allDec = [...pMain, ...pVdda].filter((c) => c.bot);
      if (allDec.length) {
        for (const c of allDec) await drawWire([c.bot.x, c.bot.y, c.bot.x, decBotY], '');
        await drawWire([allDec[0].bot.x, decBotY, allDec[allDec.length - 1].bot.x, decBotY], '');
        await placeGndFlag(snap10((allDec[0].bot.x + allDec[allDec.length - 1].bot.x) / 2), decBotY, 0);
      }
    }

    if (buckets.swd.length) {
      await drawBentoBox(20, 220, 400, 410, 'SWD 调试下载接口');
      const jSwd = buckets.swd[0];
      const jPins = await moveComp(jSwd, 235, 320, 0);
      for (const p of jPins) {
        if (!p.net) continue;
        if (isPosPwrNet(p.net)) { await drawWire([p.x, p.y, p.x - 35, p.y, p.x - 35, p.y + 15], ''); await placePwrFlag(p.net, p.x - 35, p.y + 15, 0); }
        else if (isGndNet(p.net)) { await drawWire([p.x, p.y, p.x - 35, p.y, p.x - 35, p.y - 15], ''); await placeGndFlag(p.x - 35, p.y - 15, 0); }
        else await splitStubPin(p, 20, 55);
      }
    }

    if (buckets.mcu.length) {
      await drawBentoBox(410, 220, 915, 645, '主控芯片 (MCU Core)');
      const u1Pins = await moveComp(buckets.mcu[0], 660, 435, 0);
      for (const p of u1Pins) await splitStubPin(p, 25, 55);
    }

    if (buckets.headers.length) {
      await drawBentoBox(925, 220, 1280, 645, '全引脚拓展排针');
      for (let i = 0; i < buckets.headers.length; i++) {
        const hPins = await moveComp(buckets.headers[i], i === 0 ? 1055 : 1150, 435, i === 0 ? 0 : 180);
        for (const p of hPins) await splitStubPin(p, 20, 55);
      }
    }

    // ROW 3 (BOTTOM): Y = [40..210] -> Pierce Crystals | Title Block (or Auxiliary)
    if (buckets.clock.length) {
      await drawBentoBox(20, 40, 570, 210, '晶振时钟电路 (Pierce Oscillators)');
      const xtals = buckets.clock.filter((sc) => /^(Y|X|XTAL)/i.test(sc.it.designator));
      const xCaps = buckets.clock.filter((sc) => !xtals.includes(sc));
      const xtalGndY = 85;
      for (let i = 0; i < xtals.length; i++) {
        const ySc = xtals[i];
        const yNets = getNetsArr(ySc).filter((n) => !isGndNet(n));
        const cx = 155 + i * 275;
        const yP = await placeHorizontal(ySc, cx, 165, (n) => n.toUpperCase() === (yNets[0] || ''));
        const cLeft = xCaps.find((c) => getNetsArr(c).includes((yP.left && yP.left.net || '').toUpperCase()));
        const cRight = xCaps.find((c) => c !== cLeft && getNetsArr(c).includes((yP.right && yP.right.net || '').toUpperCase()));
        const clP = cLeft ? await placeVertical(cLeft, cx - 40, 120, (n) => !isGndNet(n)) : null;
        const crP = cRight ? await placeVertical(cRight, cx + 40, 120, (n) => !isGndNet(n)) : null;
        if (yP.left && clP) {
          await drawWire([cx - 110, yP.left.y, clP.top.x, yP.left.y], yP.left.net);
          await drawWire([clP.top.x, yP.left.y, yP.left.x, yP.left.y], '');
          await drawWire([clP.top.x, clP.top.y, clP.top.x, yP.left.y], '');
        }
        if (yP.right && crP) {
          await drawWire([yP.right.x, yP.right.y, crP.top.x, yP.right.y], '');
          await drawWire([crP.top.x, yP.right.y, cx + 110, yP.right.y], yP.right.net);
          await drawWire([crP.top.x, crP.top.y, crP.top.x, yP.right.y], '');
        }
        if (clP && crP) {
          await drawWire([clP.bot.x, clP.bot.y, clP.bot.x, xtalGndY, crP.bot.x, xtalGndY, crP.bot.x, crP.bot.y], '');
          await placeGndFlag(cx, xtalGndY, 0);
        }
      }
    }

    if (buckets.aux.length) {
      await renderGenericCompactBox(buckets.aux, 580, 40, 1280, 210, '扩展外设模块 (Auxiliary)');
    } else {
      await drawBentoBox(580, 40, 1280, 210, '');
      if (eda.sch_PrimitiveText && typeof eda.sch_PrimitiveText.create === 'function') {
        await __safe(() => eda.sch_PrimitiveText.create(600, 175, String(spec.boardLabel || 'AI Hardware Design'), 0, '#0F172A', null, 15, true, false, false, 0), null);
        await __safe(() => eda.sch_PrimitiveText.create(600, 130, '排版规范: A4 十宫格 Bento-Grid 拓扑引擎 (立创·地阔星 / 梁山派·天空星标准)', 0, '#334155', null, 11, false, false, false, 0), null);
        await __safe(() => eda.sch_PrimitiveText.create(600, 95, '工艺门禁: 去耦电容就近立式共地 · 皮尔斯晶振拓扑 · 晶振顶层禁铺铜 + GND 屏蔽孔', 0, '#475569', null, 10, false, false, false, 0), null);
      }
    }
  }
  if (schPlaced > 0 && Number.isFinite(minBoxX)) {
    const bx = minBoxX - 10;
    const bw = Math.max(420, (maxBoxX - minBoxX) + 20);
    const bh = Math.max(280, (maxBoxY - minBoxY) + 20);
    const bTopY = maxBoxY + 10;
    if (eda.sch_PrimitiveRectangle && typeof eda.sch_PrimitiveRectangle.create === 'function') {
      await __safe(() => eda.sch_PrimitiveRectangle.create(bx, bTopY, bw, bh, 0, 0, '#475569', 'none', 1.8, null, null), null);
    }
  }
  if (!schPlaced || schPlaced !== items.length || schResults.some(c => !c.ok)) throw Error('原理图器件未完整匹配');
  ${SCH_CHECK_JS}
  schematicWarnings = ercWarnings;
  });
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

  return await withGroup(eda.pcb_Document, pcbUuid, async () => {
  if (eda.pcb_Document && typeof eda.pcb_Document.importChanges === 'function') {
    importedFromSch = await eda.pcb_Document.importChanges(schUuid, true) === true;
  }
  if (!importedFromSch) throw Error('未能从对应原理图导入 PCB 变更');
  ${VERIFY_PLACEMENT_JS}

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
        await eda.pcb_PrimitiveComponent.modify(pid, { x: px, y: py, rotation: rot });
      await verifyPlacement(pid, desKey, px, py, rot);
        footprintsPlaced += 1;
      }
    } else throw Error('已导入的 PCB 中找不到封装: ' + desKey);
  }

  // Emit explicit NFC geometry only.
  let zonesDrawn = 0;
  let officialDrcCount = 0;
  const drcViolations = [];
${REAL_PAD_ROUTING_JS}
${PCB_POURS_JS}

  if (!outlineDrawn || footprintsPlaced < (spec.pcbFootprints || []).filter(f => !/COIL_FEED/i.test(f.package || '')).length)
    throw Error('板框或封装未完整写入');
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
    ercWarnings: schematicWarnings,
    log,
  };
  });
}

throw Error('未找到新建 PCB');
};
const result = await syncBoard();
if (!result?.ok || (await eda.dmt_Project.getCurrentProjectInfo())?.uuid !== curProj.uuid)
  throw Error('整板提交未确认或当前工程已切换');
if (await eda.dmt_Project.commitCommandGroup(group.groupId) !== true) throw Error('工程提交未确认');
return result;
} catch (error) {
  if (await eda.dmt_Project.rollbackCommandGroup(group.groupId) !== true)
    throw Error('工程回滚未确认，请检查客户端');
  throw error;
}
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
let xtalRegions = 0;
if (layerId === 1 && eda.pcb_PrimitiveRegion && typeof eda.pcb_PrimitiveRegion.create === 'function') {
  const oldRegs = await __safe(() => eda.pcb_PrimitiveRegion.getAll(), []);
  const oldIds = (Array.isArray(oldRegs) ? oldRegs : [])
    .filter((r) => /^XTAL_/i.test(String(__pick(r, 'getState_RegionName', 'regionName', ''))))
    .map((r) => String(__pick(r, 'getState_PrimitiveId', 'primitiveId', '')))
    .filter(Boolean);
  if (oldIds.length) await __safe(() => eda.pcb_PrimitiveRegion.delete(oldIds), null);
  const allComps = await __safe(() => eda.pcb_PrimitiveComponent.getAll(), []);
  const padMarginMil = 0.35 / 0.0254;
  for (const c of (Array.isArray(allComps) ? allComps : [])) {
    const ref = String(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase();
    if (!/^(Y|X|XTAL)\d/i.test(ref)) continue;
    const cid = c.globalIndex || __pick(c, 'getState_PrimitiveId', 'primitiveId', null);
    if (!cid) continue;
    const pins = await __safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(cid), []);
    if (!Array.isArray(pins) || !pins.length) continue;
    let cx1 = Infinity, cx2 = -Infinity, cy1 = Infinity, cy2 = -Infinity;
    for (const p of pins) {
      const px = __num(__pick(p, 'getState_X', 'x', NaN));
      const py = __num(__pick(p, 'getState_Y', 'y', NaN));
      const g = __pick(p, 'getState_Pad', 'pad', null);
      const pw = Array.isArray(g) ? Math.max(__num(g[1], 40), __num(g[2], 40)) : 45;
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      cx1 = Math.min(cx1, px - pw / 2); cx2 = Math.max(cx2, px + pw / 2);
      cy1 = Math.min(cy1, py - pw / 2); cy2 = Math.max(cy2, py + pw / 2);
    }
    if (!Number.isFinite(cx1) || !(cx2 > cx1 && cy2 > cy1)) continue;
    const rPoly = await __safe(() => eda.pcb_MathPolygon.createComplexPolygon([['R', Number((cx1 - padMarginMil).toFixed(3)), Number((cy2 + padMarginMil).toFixed(3)), Number((cx2 - cx1 + padMarginMil * 2).toFixed(3)), Number((cy2 - cy1 + padMarginMil * 2).toFixed(3)), 0, 0]]), null);
    if (rPoly && await __safe(() => eda.pcb_PrimitiveRegion.create(1, rPoly, [6, 7], 'XTAL_' + ref + '_NO_POUR_TOP', 10, false), null)) {
      xtalRegions += 1;
    }
  }
}
await __safe(() => eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(layerId), null);
return { ok: true, layer: layerId, net: 'GND', fillMethod: 'solid', rect, bounds: { minX, minY, maxX, maxY }, sizeMm: { w, h }, xtalRegions, pour };
`);
  },

  /**
   * Configures 4-layer board inner reference planes (Inner1 = L15 GND, Inner2 = L16 Power/GND)
   * following JLCEDA recommended stackup: Top(Sig) - Inner1(Solid GND) - Inner2(PWR/GND) - Bottom(Sig).
   */
  addFourLayerInnerPlanes(inner1Net = 'GND', inner2Net = '3V3', clearanceMm = 0.35): string {
    return script(`
const inset = ${Math.max(0.2, clearanceMm)};
const outlineLayerId = 11;
const lineCls = __cls(['pcb_PrimitiveLine', 'pcb_PrimitivePolyline', 'pcb_PrimitiveTrack']);
if (!lineCls) return { ok: false, error: 'PCB primitive classes unavailable' };
const raw = __arr(await __safe(() => lineCls.getAll(), []));
const pts = [];
for (const p of raw) {
  if (__num(__pick(p, 'getState_Layer', 'layer', -1)) !== outlineLayerId) continue;
  const sx = __num(__pick(p, 'getState_StartX', 'startX', NaN)), sy = __num(__pick(p, 'getState_StartY', 'startY', NaN));
  const ex = __num(__pick(p, 'getState_EndX', 'endX', NaN)), ey = __num(__pick(p, 'getState_EndY', 'endY', NaN));
  if ([sx, sy, ex, ey].every(Number.isFinite)) { pts.push([sx, sy], [ex, ey]); }
}
if (!pts.length) return { ok: false, error: 'No layer-11 board outline found' };
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
for (const q of pts) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); }
const w = maxX - minX - inset * 2, h = maxY - minY - inset * 2;
const rect = ['R', minX + inset, -maxY + inset, w, h, 0];
const complex = await __safe(() => eda.pcb_MathPolygon.createComplexPolygon([rect]), null);
if (!complex) return { ok: false, error: 'createComplexPolygon failed for inner planes' };
const created = [];
for (const cfg of [{ layer: 15, net: ${JSON.stringify(inner1Net)} }, { layer: 16, net: ${JSON.stringify(inner2Net)} }]) {
  const pour = await __safe(() => eda.pcb_PrimitivePour.create(cfg.net, cfg.layer, complex, 'solid', false, cfg.net), null);
  if (pour) {
    created.push(cfg);
    await __safe(() => eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(cfg.layer), null);
  }
}
await __safe(() => eda.pcb_PrimitivePour.rebuildAllCopperRegions(), null);
return { ok: created.length > 0, created, bounds: { minX, minY, maxX, maxY } };
`);
  },

  /**
   * Adds pad/via teardrops (matching 立创·天空星 763 teardrops / 地阔星 161 teardrops) using
   * native EasyEDA Pro teardrop API when available, gracefully reporting capability otherwise.
   */
  addTeardrops(): string {
    return script(`
const doc = eda.pcb_Document;
if (doc && typeof doc.addTeardrops === 'function') {
  const res = await __safe(() => doc.addTeardrops(), null);
  // Mandatory JLCEDA exam & DFM rule: rebuild all copper pours immediately after adding teardrops to prevent DRC clashes!
  const rebuiltPours = await __safe(() => eda.pcb_PrimitivePour.rebuildAllCopperRegions(), null);
  return { ok: true, mode: 'native_addTeardrops', result: res, rebuiltPours: rebuiltPours !== null };
}
const tdCls = eda.pcb_PrimitiveTeardrop || null;
if (tdCls && typeof tdCls.create === 'function') {
  const existing = __arr(await __safe(() => tdCls.getAll(), []));
  return { ok: true, mode: 'primitive_teardrop_ready', existingCount: existing.length, note: '添加泪滴后务必执行 rebuildAllCopperRegions 重建铺铜防 DRC 报错。' };
}
return { ok: true, mode: 'manual_menu_recommended', note: '当前客户端版本未暴露脚本化泪滴批处理接口，请在嘉立创EDA菜单「工具 → 泪滴」生成，完成后务必按 Shift+B 重建铺铜！' };
`);
  },

  /**
   * Native EasyEDA Pro Differential Pair Constraint manager (eda.pcb_Drc.createDifferentialPair /
   * getAllDifferentialPairs / deleteDifferentialPair) — writes rules directly into official DRC table.
   */
  manageDifferentialPair(
    action: 'list' | 'create' | 'delete',
    params?: { name?: string; positiveNet?: string; negativeNet?: string }
  ): string {
    const pJson = JSON.stringify({ action, ...(params ?? {}) });
    return script(`
const req = ${pJson};
if (!eda.pcb_Drc) return { ok: false, error: 'pcb_Drc API unavailable — open a PCB tab first.' };
if (req.action === 'list') {
  if (typeof eda.pcb_Drc.getAllDifferentialPairs !== 'function') return { ok: false, error: 'getAllDifferentialPairs unsupported in this EDA version' };
  const rows = __arr(await __safe(() => eda.pcb_Drc.getAllDifferentialPairs(), []));
  return { ok: true, action: 'list', count: rows.length, pairs: rows };
}
if (req.action === 'create') {
  if (!req.name || !req.positiveNet || !req.negativeNet) return { ok: false, error: 'name, positiveNet, negativeNet are required' };
  if (typeof eda.pcb_Drc.createDifferentialPair !== 'function') return { ok: false, error: 'createDifferentialPair unsupported in this EDA version' };
  const created = await __safe(() => eda.pcb_Drc.createDifferentialPair(String(req.name), String(req.positiveNet), String(req.negativeNet)), false);
  return { ok: Boolean(created), action: 'create', name: req.name, positiveNet: req.positiveNet, negativeNet: req.negativeNet };
}
if (req.action === 'delete') {
  if (!req.name) return { ok: false, error: 'name is required' };
  if (typeof eda.pcb_Drc.deleteDifferentialPair !== 'function') return { ok: false, error: 'deleteDifferentialPair unsupported in this EDA version' };
  const deleted = await __safe(() => eda.pcb_Drc.deleteDifferentialPair(String(req.name)), false);
  return { ok: Boolean(deleted), action: 'delete', name: req.name };
}
return { ok: false, error: 'Unsupported action: ' + String(req.action) };
`);
  },

  /**
   * Native EasyEDA Pro Equal-Length Net Group manager (eda.pcb_Drc.createEqualLengthNetGroup /
   * getAllEqualLengthNetGroups / deleteEqualLengthNetGroup).
   */
  manageEqualLengthGroup(
    action: 'list' | 'create' | 'delete',
    params?: { name?: string; nets?: string[]; color?: { r: number; g: number; b: number; alpha: number } }
  ): string {
    const pJson = JSON.stringify({ action, ...(params ?? {}) });
    return script(`
const req = ${pJson};
if (!eda.pcb_Drc) return { ok: false, error: 'pcb_Drc API unavailable — open a PCB tab first.' };
if (req.action === 'list') {
  if (typeof eda.pcb_Drc.getAllEqualLengthNetGroups !== 'function') return { ok: false, error: 'getAllEqualLengthNetGroups unsupported in this EDA version' };
  const rows = __arr(await __safe(() => eda.pcb_Drc.getAllEqualLengthNetGroups(), []));
  return { ok: true, action: 'list', count: rows.length, groups: rows };
}
if (req.action === 'create') {
  if (!req.name || !Array.isArray(req.nets) || req.nets.length < 2) return { ok: false, error: 'name and >=2 nets are required' };
  if (typeof eda.pcb_Drc.createEqualLengthNetGroup !== 'function') return { ok: false, error: 'createEqualLengthNetGroup unsupported in this EDA version' };
  const color = req.color || { r: 255, g: 128, b: 0, alpha: 1 };
  const created = await __safe(() => eda.pcb_Drc.createEqualLengthNetGroup(String(req.name), req.nets.map(String), color), false);
  return { ok: Boolean(created), action: 'create', name: req.name, nets: req.nets };
}
if (req.action === 'delete') {
  if (!req.name) return { ok: false, error: 'name is required' };
  if (typeof eda.pcb_Drc.deleteEqualLengthNetGroup !== 'function') return { ok: false, error: 'deleteEqualLengthNetGroup unsupported in this EDA version' };
  const deleted = await __safe(() => eda.pcb_Drc.deleteEqualLengthNetGroup(String(req.name)), false);
  return { ok: Boolean(deleted), action: 'delete', name: req.name };
}
return { ok: false, error: 'Unsupported action: ' + String(req.action) };
`);
  },

  /**
   * Auto-arranges colliding Top/Bottom silkscreen strings off SMD pads & vias inside one undoable
   * command group while preserving upright boolean mirror=false readability.
   */
  autoArrangeSilkscreen(opts?: { clearanceMil?: number; maxMoves?: number }): string {
    const clearanceMil = Math.max(8, Number(opts?.clearanceMil ?? 18));
    const maxMoves = Math.max(1, Math.min(200, Number(opts?.maxMoves ?? 80)));
    return script(`
if (!eda.pcb_PrimitiveString || typeof eda.pcb_PrimitiveString.getAll !== 'function' || typeof eda.pcb_PrimitiveString.modify !== 'function') {
  return { ok: false, error: 'pcb_PrimitiveString modify unavailable — open a PCB tab first.' };
}
const clearance = ${clearanceMil};
const maxMoves = ${maxMoves};
const strings = __arr(await __safe(() => eda.pcb_PrimitiveString.getAll(), [])).filter((s) => [3, 4].includes(__num(__pick(s, 'getState_Layer', 'layer', 0))));
const pads = __arr(await __safe(() => eda.pcb_PrimitivePad.getAll(), [])).map((p) => ({
  x: __num(__pick(p, 'getState_X', 'x', NaN)),
  y: __num(__pick(p, 'getState_Y', 'y', NaN)),
  r: Math.max(20, __num(__pick(p, 'getState_Width', 'width', 35), 35) / 2),
  layer: __num(__pick(p, 'getState_Layer', 'layer', 12), 12),
})).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
const vias = __arr(await __safe(() => eda.pcb_PrimitiveVia.getAll(), [])).map((v) => ({
  x: __num(__pick(v, 'getState_X', 'x', NaN)),
  y: __num(__pick(v, 'getState_Y', 'y', NaN)),
  r: Math.max(12, __num(__pick(v, 'getState_Diameter', 'diameter', 20), 20) / 2),
})).filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y));

const hitsObstacle = (x, y, silkLayer) => {
  for (const p of pads) {
    const sameSide = p.layer === 12 || (silkLayer === 3 && p.layer === 1) || (silkLayer === 4 && p.layer === 2);
    if (sameSide && Math.hypot(x - p.x, y - p.y) < p.r + clearance) return true;
  }
  for (const v of vias) {
    if (Math.hypot(x - v.x, y - v.y) < v.r + clearance * 0.7) return true;
  }
  return false;
};

const offsets = [
  [0, 35], [0, -35], [35, 0], [-35, 0],
  [30, 30], [-30, 30], [30, -30], [-30, -30],
  [0, 55], [0, -55], [55, 0], [-55, 0],
];
const grp = eda.pcb_Document && eda.pcb_Document.beginCommandGroup ? await __safe(() => eda.pcb_Document.beginCommandGroup('Auto-Arrange Silkscreen Off Pads'), null) : null;
if (!grp?.groupId) throw Error('未取得命令组');
const moved = [];
try {
  for (const s of strings) {
    if (moved.length >= maxMoves) break;
    const pid = __pick(s, 'getState_PrimitiveId', 'primitiveId', null);
    const layer = __num(__pick(s, 'getState_Layer', 'layer', 3), 3);
    const sx = __num(__pick(s, 'getState_X', 'x', NaN));
    const sy = __num(__pick(s, 'getState_Y', 'y', NaN));
    const text = String(__pick(s, 'getState_Text', 'text', ''));
    if (!pid || !Number.isFinite(sx) || !Number.isFinite(sy)) continue;
    if (!hitsObstacle(sx, sy, layer)) continue;
    for (const [dx, dy] of offsets) {
      const nx = Number((sx + dx).toFixed(2)), ny = Number((sy + dy).toFixed(2));
      if (!hitsObstacle(nx, ny, layer)) {
        const ok = await __safe(() => eda.pcb_PrimitiveString.modify(pid, { x: nx, y: ny, mirror: false }), null);
        if (!ok) throw Error("丝印修改失败");
        moved.push({ text, layer, from: [sx, sy], to: [nx, ny] });
        break;
      }
    }
  }
  if (await eda.pcb_Document.commitCommandGroup(grp.groupId) !== true) throw Error('提交未确认');
} catch (e) {
  if (await eda.pcb_Document.rollbackCommandGroup(grp.groupId) !== true) throw Error('回滚未确认');
  throw e;
}
return { ok: true, scanned: strings.length, movedCount: moved.length, moved: moved.slice(0, 25) };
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
  drawSchematicComplete: { returns: '{ ok, placedCount, bentoBoxesDrawn, subcircuitsWired, mpnsCleaned, wiredPins, netFlags, netLabels, placed[] }', mutates: true },
  exportSchematicPreview: { returns: '{ ok, pageName, widthPx, byteLength, componentCount, wireCount, boxCount, ercPassed, ercIssueCount, pngBase64 }', mutates: false },
  drawPcbComplete: { returns: '{ ok, importedFromSch, outlineDrawn, footprintsPlaced, trackSegsDrawn, viasDrawn }', mutates: true },
  syncFullDesignToNewBoard: { returns: '{ ok, boardName, schPlaced, wiredPins, outlineDrawn, footprintsPlaced, trackSegsDrawn, viasDrawn }', mutates: true },
  addNetFlags: { returns: '{ ok, flags[] }', mutates: true },
  addWires: { returns: '{ ok, wired, results[] }', mutates: true },
  readPinGeometry: { returns: '{ ok, components[] }', mutates: false },
  saveAndSettle: { returns: '{ persisted, consistent, projectId }', mutates: false },
  exportArtifacts: { returns: '{ ok, dir, saved[] }', mutates: false },
  readNetlist: { returns: '{ ok, format, bytes, text }', mutates: false },
  addGndPour: { returns: '{ ok, result }', mutates: true },
  addFourLayerInnerPlanes: { returns: '{ ok, created[], bounds }', mutates: true },
  addTeardrops: { returns: '{ ok, mode, result }', mutates: true },
  manageDifferentialPair: { returns: '{ ok, action, pairs? }', mutates: true },
  manageEqualLengthGroup: { returns: '{ ok, action, groups? }', mutates: true },
  autoArrangeSilkscreen: { returns: '{ ok, scanned, movedCount, moved[] }', mutates: true },
};

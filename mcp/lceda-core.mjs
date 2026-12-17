#!/usr/bin/env node
/**
 * Zero-dependency runtime kernel for the official LCEDA Pro / EasyEDA Pro CLI.
 *
 * Mirrored by `src/lib/lcedaCli.ts` (command syntax) — the parity test
 * `scripts/verify-cli.ts` asserts both produce the same argv for the same spec.
 *
 * Design rules:
 * - `invoke` always uses `--code` or `--code-file` (never a positional payload).
 * - Payloads over the safe threshold are staged to a temp file automatically,
 *   because Windows rejects an over-long `--code` before the CLI even starts.
 * - Every command returns the CLI JSON envelope untouched, plus `display`.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const execFileAsync = promisify(execFile);

export const CODE_SAFE_BYTES = 7000;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MAX_TIMEOUT_MS = 86_400_000;

const FLAG_ORDER = [
  'path', 'headless', 'session', 'destroy', 'target', 'code', 'code-file', 'fn', 'args',
  'ext-uuid', 'timeout', 'search', 'class-name', 'method-name', 'file', 'lenient',
  'no-schema', 'max-problems', 'port', 'host', 'token', 'cors',
];

function orderFlagKeys(keys) {
  return [...keys].sort((a, b) => {
    const ia = FLAG_ORDER.indexOf(a);
    const ib = FLAG_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

export function formatArgvForShell(argv) {
  return argv
    .map((t) => {
      if (t === '') return '""';
      if (!/[\s"'$`\\|<>]/.test(t)) return t;
      return `"${t.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    })
    .join(' ');
}

export function estimateUtf8Bytes(text) {
  return Buffer.byteLength(String(text), 'utf8');
}

export function shouldUseCodeFile(script, threshold = CODE_SAFE_BYTES) {
  return estimateUtf8Bytes(script) > threshold;
}

/** Mirrors `buildCliCommand` in src/lib/lcedaCli.ts. */
export function buildCliCommand(spec) {
  const argv = [spec.command, ...(spec.args || [])];
  const flags = { ...(spec.flags || {}) };
  if (spec.sessionId && flags.session === undefined) flags.session = spec.sessionId;
  for (const key of orderFlagKeys(Object.keys(flags))) {
    const value = flags[key];
    if (value === undefined || value === null || value === false) continue;
    argv.push(`--${key}`);
    if (value !== true) argv.push(String(value));
  }
  return { argv, display: `${spec.binary || 'lceda-pro'} ${formatArgvForShell(argv)}` };
}

export const Commands = {
  doctor: () => ({ command: 'doctor' }),
  open: ({ projectPath, headless } = {}) => ({ command: 'open', flags: { path: projectPath, headless } }),
  sessionList: () => ({ command: 'session', args: ['list'] }),
  sessionClose: (sessionId, destroy = true) => ({ command: 'session', args: ['close'], flags: { session: sessionId, destroy } }),
  sessionAbort: (sessionId) => ({ command: 'session', args: ['abort'], flags: { session: sessionId } }),
  modeQuery: () => ({ command: 'mode', args: ['query'] }),
  modeSwitch: (target) => ({ command: 'mode', args: ['switch'], flags: { target } }),
  functions: (sessionId) => ({ command: 'functions', sessionId }),
  docApi: ({ search, className, methodName } = {}) => ({
    command: 'doc', args: ['api'], flags: { search, 'class-name': className, 'method-name': methodName },
  }),
  docFormat: ({ className, search } = {}) => ({ command: 'doc', args: ['format'], flags: { 'class-name': className, search } }),
  formatValidate: ({ file, lenient, noSchema, maxProblems } = {}) => ({
    command: 'format', args: ['validate'], flags: { file, lenient, 'no-schema': noSchema, 'max-problems': maxProblems },
  }),
  invoke: ({ sessionId, code, codeFile, fn, args, extUuid, timeoutMs } = {}) => ({
    command: 'invoke',
    flags: {
      code: codeFile ? undefined : code,
      'code-file': codeFile,
      fn,
      args: args ? JSON.stringify(args) : undefined,
      'ext-uuid': extUuid,
      timeout: timeoutMs,
    },
    sessionId,
  }),
};

/* ------------------------------ binary ------------------------------------ */

export function candidateBinaries() {
  if (process.env.LCEDA_CLI_BIN) return [process.env.LCEDA_CLI_BIN];
  const win = process.platform === 'win32';
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'D:\\Program Files'].filter(Boolean);
  const dirs = ['lceda-pro', 'easyeda-pro', 'JLCEDA Pro', 'EasyEDA Pro', 'LCEDA Pro', '嘉立创EDA专业版', '嘉立创EDA(专业版)'];
  const bins = ['lceda-pro.exe', 'easyeda-pro.exe'];
  const list = [];
  if (win) {
    for (const pf of programFiles) for (const d of dirs) for (const b of bins) list.push(path.join(pf, d, b));
    for (const d of dirs) for (const b of bins) list.push(path.join(localAppData, 'Programs', d, b));
    list.push(...bins);
  } else if (process.platform === 'darwin') {
    list.push(
      '/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro',
      '/Applications/LCEDA Pro.app/Contents/MacOS/lceda-pro',
      '/Applications/EasyEDA Pro.app/Contents/MacOS/easyeda-pro',
      '/Applications/EasyEDA Pro.app/Contents/MacOS/EasyEDA Pro',
      '/usr/local/bin/lceda-pro',
      '/usr/local/bin/easyeda-pro',
      '/opt/homebrew/bin/lceda-pro',
      '/opt/homebrew/bin/easyeda-pro',
      'lceda-pro',
      'easyeda-pro'
    );
  } else {
    const home = os.homedir();
    list.push(
      '/opt/lceda-pro/lceda-pro',
      '/opt/easyeda-pro/easyeda-pro',
      '/opt/JLCEDA Pro/lceda-pro',
      '/opt/EasyEDA Pro/easyeda-pro',
      '/usr/bin/lceda-pro',
      '/usr/bin/easyeda-pro',
      '/usr/local/bin/lceda-pro',
      '/usr/local/bin/easyeda-pro',
      path.join(home, '.local/bin/lceda-pro'),
      path.join(home, '.local/bin/easyeda-pro'),
      'lceda-pro',
      'easyeda-pro'
    );
  }
  return [...new Set(list)];
}

function versionAtLeast(version, minTuple) {
  const nums = String(version || '').match(/\d+/g);
  if (!nums || !nums.length) return false;
  const cur = [Number(nums[0] || 0), Number(nums[1] || 0), Number(nums[2] || 0)];
  for (let i = 0; i < 3; i++) {
    if (cur[i] > minTuple[i]) return true;
    if (cur[i] < minTuple[i]) return false;
  }
  return true;
}

export function computeSourceApiGates(version) {
  const v = version ? String(version).trim() : null;
  return {
    version: v || null,
    cliSupported: v ? versionAtLeast(v, [4, 1, 70]) : false,
    waitForReady: v ? versionAtLeast(v, [4, 1, 79]) : false,
    schSourceWrite: v ? versionAtLeast(v, [4, 1, 83]) : false,
    schPinGeometry: v ? versionAtLeast(v, [4, 1, 91]) : false,
    persistBarrier: v ? versionAtLeast(v, [4, 1, 106]) : false,
    consistentBarrier: v ? versionAtLeast(v, [4, 1, 118]) : false,
  };
}

let cachedBinary = null;

export function resolveCliBinary() {
  if (cachedBinary) return cachedBinary;
  for (const candidate of candidateBinaries()) {
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) return (cachedBinary = candidate);
    } else {
      return (cachedBinary = candidate);
    }
  }
  return (cachedBinary = 'lceda-pro');
}

export function resetCliBinaryCache() {
  cachedBinary = null;
}

/* ------------------------------ runner ----------------------------------- */

function normalizeErrorCode(message, killed = false, signal = null) {
  if (killed || signal === 'SIGTERM' || /ETIMEDOUT|timed out/i.test(message)) return 'REQUEST_TIMEOUT';
  if (/ENOENT|not found|not recognized/i.test(message)) return 'UNSUPPORTED';
  if (/ENAMETOOLONG|command line too long/i.test(message)) return 'ENAMETOOLONG';
  if (/NEED_SESSION|session is required|no editor|not connected|bridge/i.test(message)) return 'NOT_CONNECTED';
  return 'EXEC_FAILED';
}

export function hintForError(code) {
  switch (code) {
    case 'NEED_SESSION':
      return '当前没有可用的编辑器会话：请在嘉立创EDA专业版中打开工程（或用 open 创建会话）后重试。';
    case 'UNSUPPORTED':
      return '未找到 lceda-pro / easyeda-pro。请安装嘉立创EDA专业版 v4.1.70+，或设置 LCEDA_CLI_BIN。';
    case 'ENAMETOOLONG':
      return '脚本过长，请使用 --code-file（内核会自动落盘）。';
    case 'REQUEST_TIMEOUT':
      return 'invoke 超时只停止等待，编辑器内代码可能仍在运行；提高 --timeout 或拆分批量操作。';
    default:
      return undefined;
  }
}

function parseEnvelope(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && 'ok' in parsed) return parsed;
  } catch {
    return null;
  }
  return null;
}

export async function runCli(argv, opts = {}) {
  if (process.env.LCEDA_DISABLE_CLI === '1') return { ok: false, error: { code: 'CLI_DISABLED', message: 'Offline instance' } };
  const timeout = Math.min(Math.max(opts.timeoutMs || DEFAULT_TIMEOUT_MS, 1000), MAX_TIMEOUT_MS);
  const bin = opts.binary || resolveCliBinary();
  const display = opts.display || `${bin} ${formatArgvForShell(argv)}`;
  const attempt = (target) =>
    execFileAsync(target, argv, { timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });

  try {
    const { stdout, stderr } = await attempt(bin);
    const envelope = parseEnvelope(stdout);
    if (envelope) return { ...envelope, stdout: String(stdout).trim(), stderr, argv, display, cliBin: bin };
    return {
      ok: false,
      error: { code: 'BAD_ENVELOPE', message: 'CLI produced no JSON envelope' },
      stdout: String(stdout).trim(),
      stderr,
      argv,
      display,
      cliBin: bin,
      hint: 'CLI 版本可能低于 v4.1.70，或输出被 shell 截断（PowerShell 无法捕获 stdout，请用 bash）。',
    };
  } catch (err) {
    const message = err?.message || String(err);
    const code = normalizeErrorCode(message, Boolean(err?.killed), err?.signal);
    if (code === 'UNSUPPORTED' && !process.env.LCEDA_CLI_BIN) {
      const alt = String(bin).toLowerCase().includes('lceda') ? 'easyeda-pro' : 'lceda-pro';
      try {
        const { stdout, stderr } = await attempt(alt);
        const envelope = parseEnvelope(stdout);
        if (envelope) {
          cachedBinary = alt;
          return { ...envelope, stdout: String(stdout).trim(), stderr, argv, display: `${alt} ${formatArgvForShell(argv)}`, cliBin: alt };
        }
      } catch {
        /* keep original error */
      }
    }
    const stdoutText = err?.stdout ? String(err.stdout) : '';
    const stderrText = err?.stderr ? String(err.stderr) : '';
    const envelope = parseEnvelope(stdoutText);
    if (envelope) {
      const envCode = envelope.error?.code || code;
      return {
        ...envelope,
        ok: false,
        stdout: stdoutText.trim(),
        stderr: stderrText,
        argv,
        display,
        cliBin: bin,
        hint: hintForError(envCode),
      };
    }

    cachedBinary = null;
    return {
      ok: false,
      error: { code, message: stderrText ? `${message}\n${stderrText.trim().split('\n').slice(-1)[0]}` : message },
      stdout: stdoutText || undefined,
      stderr: stderrText || undefined,
      argv,
      display,
      cliBin: bin,
      hint: hintForError(code),
    };
  }
}

export function runSpec(spec, timeoutMs) {
  const built = buildCliCommand(spec);
  return runCli(built.argv, { timeoutMs, display: built.display });
}

/* ------------------------------ staging ---------------------------------- */

const tempDir = path.join(os.tmpdir(), 'lceda-copilot');

export function stageScript(script, label = 'invoke') {
  fs.mkdirSync(tempDir, { recursive: true });
  const hash = crypto.createHash('sha1').update(script).digest('hex').slice(0, 12);
  const file = path.join(tempDir, `${label}-${hash}.js`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, script, 'utf8');
  return file;
}

function cleanup(file) {
  if (process.env.LCEDA_KEEP_STAGED === '1') return;
  try {
    fs.unlinkSync(file);
  } catch {
    /* best effort */
  }
}

/* ------------------------------ sessions --------------------------------- */

let activeSessionId = process.env.LCEDA_SESSION_ID || '';

export function setActiveSession(id) {
  activeSessionId = String(id || '');
}

export function getActiveSession() {
  return activeSessionId;
}

export async function listSessions() {
  const res = await runSpec(Commands.sessionList(), 20_000);
  if (!res.ok) return { ok: false, sessions: [], error: res.error?.message, display: res.display };
  const raw = res.value;
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.sessions) ? raw.sessions : [];
  const sessions = arr
    .map((s) => ({
      sessionId: String(s.sessionId || ''),
      status: s.status ? String(s.status) : undefined,
      origin: s.origin ? String(s.origin) : undefined,
      headless: typeof s.headless === 'boolean' ? s.headless : undefined,
      projectPath: s.path || null,
      title: s.title ? String(s.title) : undefined,
    }))
    .filter((s) => s.sessionId);
  return { ok: true, sessions, display: res.display };
}

export async function discoverSession(force = false) {
  if (activeSessionId && !force) return activeSessionId;
  const { sessions } = await listSessions();
  const alive = sessions.filter((s) => !s.status || s.status === 'alive');
  const preferred = alive.find((s) => s.origin === 'user') || alive[0];
  activeSessionId = preferred ? preferred.sessionId : '';
  return activeSessionId || null;
}

export async function openProject({ projectPath, headless } = {}) {
  const res = await runSpec(Commands.open({ projectPath, headless }), 120_000);
  if (res.ok && res.value?.sessionId) activeSessionId = res.value.sessionId;
  return res;
}

export async function closeSession(sessionId, destroy = true) {
  const res = await runSpec(Commands.sessionClose(sessionId, destroy), 30_000);
  if (res.ok && activeSessionId === sessionId) activeSessionId = '';
  return res;
}

/* ------------------------------- invoke ---------------------------------- */

export async function invokeScript(scriptBody, opts = {}) {
  if (/startAutoRouting/i.test(scriptBody)) return { ok: false, error: { code: 'ROUTING_DISABLED', message: '禁止调用原生自动布线' } };
  let sessionId = opts.sessionId || (opts.skipSessionDiscovery ? '' : (await discoverSession()) || '');
  const timeoutMs = Math.min(Math.max(opts.timeoutMs || 120_000, 1000), MAX_TIMEOUT_MS);
  const staged = shouldUseCodeFile(scriptBody) ? stageScript(scriptBody, 'script') : null;

  // `lceda-pro invoke` needs an explicit session. Without one it burns the whole
  // timeout budget before answering NEED_SESSION, so fail fast with a real hint.
  if (!sessionId && !opts.sessionId && !opts.skipSessionDiscovery) {
    const probe = await listSessions();
    const alive = probe.ok ? probe.sessions.filter((s) => !s.status || s.status === 'alive') : [];
    if (!probe.ok || alive.length === 0) {
      const message = probe.ok
        ? '未发现运行中的编辑器会话：请先在嘉立创EDA专业版中打开工程，或调用 lceda_session(open) 创建会话。'
        : `无法读取编辑器会话列表（${probe.error || '未知错误'}）：请确认已安装嘉立创EDA专业版 v4.1.70+ 且 doctor 可用。`;
      return {
        ok: false,
        error: { code: 'NOT_CONNECTED', message },
        argv: [],
        display: 'invoke (skipped: no live editor session)',
        hint: message,
      };
    }
    if (alive[0].sessionId) sessionId = alive[0].sessionId;
  }

  const build = (sid) =>
    Commands.invoke({
      sessionId: sid || undefined,
      code: staged ? undefined : scriptBody,
      codeFile: staged || undefined,
      fn: opts.fn,
      args: opts.args,
      extUuid: 'eda',
      timeoutMs,
    });

  try {
    let res = await runSpec(build(sessionId), timeoutMs + 15_000);
    const staleSession = !res.ok && /session|not found|no such/i.test(`${res.error?.code || ''} ${res.error?.message || ''}`);
    if (staleSession && !opts.sessionId) {
      const fresh = await discoverSession(true);
      if (fresh && fresh !== sessionId) {
        sessionId = fresh;
        res = await runSpec(build(sessionId), timeoutMs + 15_000);
      }
    }
    if (!res.ok && res.error?.code === 'ENAMETOOLONG' && !staged) {
      const file = stageScript(scriptBody, 'script');
      const retry = await runSpec(Commands.invoke({ sessionId: sessionId || undefined, codeFile: file, fn: opts.fn, args: opts.args, extUuid: 'eda', timeoutMs }), timeoutMs + 15_000);
      cleanup(file);
      return retry;
    }
    if (res.ok && res.value && typeof res.value === 'object' && res.value.ok === false) {
      return { ...res, ok: false, error: { code: 'BUSINESS_ERROR', message: String(res.value.error ? JSON.stringify(res.value.error) : 'invoke 返回 value.ok=false') } };
    }
    return res;
  } finally {
    if (staged) cleanup(staged);
  }
}

/* ----------------------------- capabilities ------------------------------ */

export async function getCapabilities() {
  const bin = resolveCliBinary();
  const doctor = await runSpec(Commands.doctor(), 20_000);
  const sessionsRes = await listSessions();
  let mode = null;
  if (doctor.ok || sessionsRes.sessions.length) {
    const modeRes = await runSpec(Commands.modeQuery(), 15_000);
    if (modeRes.ok) mode = modeRes.value?.mode || null;
  }
  const bridgeVersion = doctor.value?.bridgeVersion || null;
  const binName = path.basename(String(bin)).toLowerCase();
  const distribution = binName.includes('easyeda-pro') ? 'easyeda-pro' : 'lceda-pro';
  return {
    ok: doctor.ok || sessionsRes.sessions.length > 0,
    binary: path.basename(String(bin)),
    binaryPath: path.isAbsolute(bin) ? bin : null,
    distribution,
    edition: distribution === 'easyeda-pro' ? 'international' : 'mainland',
    doctor: doctor.value ?? (doctor.error || null),
    doctorOk: doctor.ok,
    bridgeVersion,
    sourceApiGates: computeSourceApiGates(bridgeVersion),
    sessions: sessionsRes.sessions,
    activeSessionId: activeSessionId || null,
    mode,
    codeFileThreshold: CODE_SAFE_BYTES,
    platform: process.platform,
    hint: doctor.ok ? undefined : doctor.hint || doctor.error?.message,
  };
}

/** Allowlisted raw command runner used by the `lceda_cli` tool. */
export const ALLOWED_SUBCOMMANDS = ['doctor', 'activate', 'stop', 'open', 'session', 'mode', 'functions', 'doc', 'format'];

export async function runAllowlisted(args, timeoutMs) {
  const argv = (args || []).map(String);
  if (!argv.length) return { ok: false, error: { code: 'INVALID_ARGS', message: 'args must contain at least one command' } };
  const head = argv[0];
  if (!ALLOWED_SUBCOMMANDS.includes(head)) {
    return { ok: false, error: { code: 'FORBIDDEN_COMMAND', message: `Subcommand not allowed: ${head}` } };
  }
  if (head === 'session' && argv[1] === 'abort') {
    return { ok: false, error: { code: 'FORBIDDEN_COMMAND', message: 'session abort discards unsaved edits; run it manually.' } };
  }
  return runCli(argv, { timeoutMs: timeoutMs || 120_000 });
}

/** Mirrors `parseCliCommandToArgs` for display strings typed by humans/agents. */
export function parseDisplayCommand(display) {
  const tokens = tokenize(String(display || '').trim().replace(/^[^\s]+/, ''));
  if (!tokens.length) return ['doctor'];
  if (tokens[0] === 'exec') {
    return ['invoke', '--ext-uuid', 'eda', '--code', tokens.slice(1).join(' ')];
  }
  if (tokens[0] === 'invoke' && !tokens.includes('--code') && !tokens.includes('--code-file')) {
    const payload = tokens[tokens.length - 1];
    if (!payload.startsWith('--')) {
      const sessionIdx = tokens.indexOf('--session');
      const args = ['invoke', '--ext-uuid', 'eda', '--code', payload];
      if (sessionIdx >= 0) args.push('--session', tokens[sessionIdx + 1]);
      return args;
    }
  }
  return tokens;
}

export function tokenize(input) {
  const out = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        cur += input[++i];
      } else cur += ch;
      has = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has) {
        out.push(cur);
        cur = '';
        has = false;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      cur += input[++i];
      has = true;
      continue;
    }
    cur += ch;
    has = true;
  }
  if (has) out.push(cur);
  return out;
}

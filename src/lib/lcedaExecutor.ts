/**
 * Node-side executor for the official LCEDA Pro / EasyEDA Pro CLI.
 *
 * Responsibilities:
 * - Locate the `lceda-pro` / `easyeda-pro` binary (env override + common install paths).
 * - Enforce the documented JSON envelope contract (`ok`, `value`, `error.code`, `logs`, `durationMs`).
 * - Stage large `invoke` payloads to a temp `.js` file and use `--code-file`
 *   (Windows rejects `--code` above roughly 32 KB without a JSON envelope).
 * - Discover alive editor sessions so callers never have to guess a session id.
 * - Serialize mutating invocations with an in-process mutex.
 *
 * All editor mutations flow through `invokeScript`, which is intentionally the
 * only place that talks to the editor, so dry-run / verification / lock behaviour
 * stays consistent across the HTTP API, the sub-agent, and the MCP server.
 */
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  buildCliCommand,
  LcedaCommands,
  shouldUseCodeFile,
  type BuiltCliCommand,
  type CliCommandSpec,
  type LcedaBinary,
} from './lcedaCli.ts';

const execFileAsync = promisify(execFile);

export const CLI_SUBCOMMAND_ALLOWLIST = [
  'doctor',
  'activate',
  'stop',
  'open',
  'session',
  'mode',
  'functions',
  'doc',
  'format',
] as const;

export interface CliEnvelope<T = unknown> {
  ok: boolean;
  value?: T;
  error?: { code?: string; message?: string };
  logs?: unknown[];
  durationMs?: number;
  /** Raw stdout, kept for evidence / debugging. */
  stdout?: string;
  stderr?: string;
  /** Non-zero when the process itself failed (timeout, ENAMETOOLONG, missing binary). */
  exitCode?: number;
  /** Human readable hint produced by the adapter, not by the CLI. */
  hint?: string;
}

export interface InvokeOptions {
  sessionId?: string;
  timeoutMs?: number;
  args?: Record<string, unknown>;
  fn?: string;
  /** When false the script runs even if another mutation is in flight (read-only probe). */
  mutating?: boolean;
  /** Skip automatic session discovery (caller already validated a session). */
  skipSessionDiscovery?: boolean;
}

export interface SessionInfo {
  sessionId: string;
  status?: string;
  origin?: 'cli' | 'user' | string;
  headless?: boolean;
  path?: string | null;
  title?: string;
}

export interface SourceApiGates {
  version: string | null;
  cliSupported: boolean;      // >= 4.1.70
  waitForReady: boolean;      // >= 4.1.79
  schSourceWrite: boolean;    // >= 4.1.83
  schPinGeometry: boolean;    // >= 4.1.91
  persistBarrier: boolean;    // >= 4.1.106
  consistentBarrier: boolean; // >= 4.1.118
}

export interface CliDetectionReport {
  ok: boolean;
  skill: 'easyeda-cli' | 'fallback';
  detectedAt: string;
  os: string;
  arch: string;
  ambiguous: boolean;
  distribution: 'lceda-pro' | 'easyeda-pro' | '';
  edition: 'mainland' | 'international' | 'unknown' | '';
  product: string;
  command: string;
  installDir: string;
  executable: string;
  version: string;
  buildId: string;
  onPath: boolean;
  selectedReason: string;
  warnings: string[];
  sourceApiGates: SourceApiGates;
  doctor?: {
    ok: boolean;
    connected: boolean;
    endpoint: string;
    bridgeVersion: string;
    raw?: string;
  } | null;
  detectorScriptUsed: string;
}

export interface CliCapabilities {
  binary: string;
  binaryPath: string | null;
  available: boolean;
  connected: boolean;
  bridgeVersion?: string | null;
  versionMatch?: boolean | null;
  endpoint?: string | null;
  mode?: string | null;
  activeSessionId?: string | null;
  sessions: SessionInfo[];
  codeFileThreshold: number;
  distribution?: 'lceda-pro' | 'easyeda-pro' | '';
  edition?: 'mainland' | 'international' | 'unknown' | '';
  product?: string;
  clientVersion?: string | null;
  buildId?: string | null;
  onPath?: boolean;
  ambiguous?: boolean;
  warnings?: string[];
  sourceApiGates?: SourceApiGates;
  hint?: string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 86_400_000;

function candidateBinaries(): string[] {
  if (process.env.LCEDA_CLI_BIN) return [process.env.LCEDA_CLI_BIN];
  const win = process.platform === 'win32';
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'D:\\Program Files'].filter(
    Boolean
  ) as string[];
  const winDirs = [
    'lceda-pro',
    'easyeda-pro',
    'JLCEDA Pro',
    'EasyEDA Pro',
    'LCEDA Pro',
    '嘉立创EDA专业版',
    '嘉立创EDA(专业版)',
  ];
  const winBins = ['lceda-pro.exe', 'easyeda-pro.exe'];

  const list: string[] = [];
  if (win) {
    for (const pf of programFiles) {
      for (const d of winDirs) {
        for (const b of winBins) list.push(path.join(pf, d, b));
      }
    }
    for (const d of winDirs) {
      for (const b of winBins) list.push(path.join(localAppData, 'Programs', d, b));
    }
    for (const b of winBins) list.push(b);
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
  return Array.from(new Set(list));
}

function parseSemverTuple(version?: string | null): [number, number, number] | null {
  if (!version) return null;
  const nums = String(version).match(/\d+/g);
  if (!nums || nums.length === 0) return null;
  return [Number(nums[0] || 0), Number(nums[1] || 0), Number(nums[2] || 0)];
}

function versionAtLeast(version: string | null | undefined, minTuple: [number, number, number]): boolean {
  const cur = parseSemverTuple(version);
  if (!cur) return false;
  for (let i = 0; i < 3; i++) {
    if (cur[i] > minTuple[i]) return true;
    if (cur[i] < minTuple[i]) return false;
  }
  return true;
}

/** Source API version gates documented by official `easyeda/easyeda-cli-skill`. */
export function computeSourceApiGates(version?: string | null): SourceApiGates {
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

let cachedDetection: { at: number; report: CliDetectionReport } | null = null;

let cachedBinary: { bin: string; isPath: boolean } | null = null;

/** Resolves the CLI binary once and caches it (invalidated on failure). */
export function resolveCliBinary(): { bin: string; isPath: boolean } {
  if (cachedBinary) return cachedBinary;
  for (const candidate of candidateBinaries()) {
    const isPath = path.isAbsolute(candidate);
    if (isPath) {
      if (fs.existsSync(candidate)) {
        cachedBinary = { bin: candidate, isPath };
        return cachedBinary;
      }
    } else {
      cachedBinary = { bin: candidate, isPath };
      return cachedBinary;
    }
  }
  cachedBinary = { bin: 'lceda-pro', isPath: false };
  return cachedBinary;
}

export function resetCliBinaryCache(): void {
  cachedBinary = null;
  cachedDetection = null;
}

function buildFallbackDetection(resolved: { bin: string; isPath: boolean }): CliDetectionReport {
  const base = path.basename(resolved.bin).toLowerCase();
  const dist: 'lceda-pro' | 'easyeda-pro' | '' = base.includes('easyeda-pro')
    ? 'easyeda-pro'
    : base.includes('lceda-pro')
    ? 'lceda-pro'
    : '';
  return {
    ok: resolved.isPath,
    skill: 'fallback',
    detectedAt: new Date().toISOString(),
    os: process.platform,
    arch: process.arch,
    ambiguous: false,
    distribution: dist,
    edition: dist === 'lceda-pro' ? 'mainland' : dist === 'easyeda-pro' ? 'international' : 'unknown',
    product: dist === 'lceda-pro' ? 'JLCEDA Pro' : dist === 'easyeda-pro' ? 'EasyEDA Pro' : 'JLCEDA Pro / EasyEDA Pro',
    command: dist || 'lceda-pro',
    installDir: resolved.isPath ? path.dirname(resolved.bin).replace(/\\/g, '/') : '',
    executable: resolved.isPath ? resolved.bin.replace(/\\/g, '/') : '',
    version: '',
    buildId: '',
    onPath: !resolved.isPath,
    selectedReason: resolved.isPath ? 'fallback candidate path' : 'command name on PATH',
    warnings: [],
    sourceApiGates: computeSourceApiGates(null),
    doctor: null,
    detectorScriptUsed: 'fallback',
  };
}

/**
 * Runs the official read-only cross-platform `easyeda/easyeda-cli-skill` detector
 * (`scripts/detect-easyeda-cli.ps1` on Windows or `scripts/detect-easyeda-cli.sh` on POSIX).
 * Also refreshes `cachedBinary` when an exact executable is confirmed and `LCEDA_CLI_BIN` is unset.
 */
export async function detectCliInstallation(opts: {
  doctor?: boolean;
  noProbe?: boolean;
  timeoutSec?: number;
  refresh?: boolean;
} = {}): Promise<CliDetectionReport> {
  if (process.env.LCEDA_DISABLE_CLI === '1') return buildFallbackDetection({ bin: 'disabled', isPath: false });
  const cacheable = !opts.doctor && !opts.noProbe && !opts.refresh;
  if (cacheable && cachedDetection && Date.now() - cachedDetection.at < 60_000) {
    return cachedDetection.report;
  }

  const win = process.platform === 'win32';
  const psScript = path.resolve(process.cwd(), 'scripts', 'detect-easyeda-cli.ps1');
  const shScript = path.resolve(process.cwd(), 'scripts', 'detect-easyeda-cli.sh');
  const timeoutSec = Math.min(Math.max(Number(opts.timeoutSec ?? 15) || 15, 3), 60);

  let rawOut = '';
  let scriptUsed = 'fallback';
  try {
    if (win && fs.existsSync(psScript)) {
      scriptUsed = 'scripts/detect-easyeda-cli.ps1';
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-TimeoutSec', String(timeoutSec)];
      if (opts.noProbe) args.push('-NoProbe');
      if (opts.doctor) args.push('-Doctor');
      const { stdout } = await execFileAsync('powershell.exe', args, {
        timeout: (timeoutSec + 8) * 1000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
      });
      rawOut = stdout || '';
    } else if (!win && fs.existsSync(shScript)) {
      scriptUsed = 'scripts/detect-easyeda-cli.sh';
      const args = [shScript, '--json', '--timeout', String(timeoutSec)];
      if (opts.noProbe) args.push('--no-probe');
      if (opts.doctor) args.push('--doctor');
      const { stdout } = await execFileAsync('bash', args, {
        timeout: (timeoutSec + 8) * 1000,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8',
      });
      rawOut = stdout || '';
    }
  } catch (err) {
    const e = err as { stdout?: string };
    if (e && typeof e.stdout === 'string' && e.stdout.includes('{')) {
      rawOut = e.stdout;
    }
  }

  const start = rawOut.indexOf('{');
  const end = rawOut.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(rawOut.slice(start, end + 1)) as Record<string, unknown>;
      const ver = parsed.version ? String(parsed.version) : '';
      const exe = parsed.executable ? String(parsed.executable) : '';
      if (parsed.ok && exe && !process.env.LCEDA_CLI_BIN) {
        const nativeExe = win ? exe.replace(/\//g, '\\') : exe;
        if (fs.existsSync(nativeExe)) {
          cachedBinary = { bin: nativeExe, isPath: true };
        }
      }
      const report: CliDetectionReport = {
        ok: Boolean(parsed.ok),
        skill: 'easyeda-cli',
        detectedAt: String(parsed.detectedAt || new Date().toISOString()),
        os: String(parsed.os || process.platform),
        arch: String(parsed.arch || process.arch),
        ambiguous: Boolean(parsed.ambiguous),
        distribution: (parsed.distribution === 'lceda-pro' || parsed.distribution === 'easyeda-pro'
          ? parsed.distribution
          : '') as 'lceda-pro' | 'easyeda-pro' | '',
        edition: (['mainland', 'international', 'unknown'].includes(String(parsed.edition))
          ? String(parsed.edition)
          : '') as 'mainland' | 'international' | 'unknown' | '',
        product: String(parsed.product || ''),
        command: String(parsed.command || ''),
        installDir: String(parsed.installDir || ''),
        executable: exe,
        version: ver,
        buildId: String(parsed.buildId || ''),
        onPath: Boolean(parsed.onPath),
        selectedReason: String(parsed.selectedReason || ''),
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(String) : [],
        sourceApiGates: computeSourceApiGates(ver || null),
        doctor: (parsed.doctor as CliDetectionReport['doctor']) ?? null,
        detectorScriptUsed: scriptUsed,
      };
      if (cacheable) {
        cachedDetection = { at: Date.now(), report };
      }
      return report;
    } catch {
      // Fall through to pure-Node candidate resolution
    }
  }

  return buildFallbackDetection(resolveCliBinary());
}

function normalizeErrorCode(message: string, killed = false, signal?: string | null): string {
  if (killed || signal === 'SIGTERM' || /ETIMEDOUT|timed out/i.test(message)) return 'REQUEST_TIMEOUT';
  if (/ENOENT|not found|not recognized/i.test(message)) return 'UNSUPPORTED';
  if (/ENAMETOOLONG|command line too long/i.test(message)) return 'ENAMETOOLONG';
  if (/NEED_SESSION|session is required|no editor|not connected|bridge/i.test(message)) return 'NOT_CONNECTED';
  return 'EXEC_FAILED';
}

function hintForError(code?: string): string | undefined {
  switch (code) {
    case 'NEED_SESSION':
      return '当前没有可用的编辑器会话：请在嘉立创EDA专业版中打开工程（或用 open 创建会话）后重试。';
    case 'UNSUPPORTED':
      return '未找到 lceda-pro / easyeda-pro。请安装嘉立创EDA专业版 v4.1.70+，或设置 LCEDA_CLI_BIN 指向可执行文件。';
    case 'ENAMETOOLONG':
      return '脚本过长，请改用 --code-file（执行器在超过约 7KB 时会自动落盘）。';
    case 'REQUEST_TIMEOUT':
      return 'invoke 超时只会停止等待，编辑器内的代码可能仍在运行；请提高 --timeout 并拆分批量操作。';
    default:
      return undefined;
  }
}

function parseEnvelope(stdout: string): CliEnvelope | null {
  const text = stdout.trim();
  if (!text) return null;
  // The CLI prints exactly one JSON object; tolerate stray prefix/suffix logs.
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && 'ok' in parsed) return parsed as CliEnvelope;
  } catch {
    return null;
  }
  return null;
}

export interface RunResult extends CliEnvelope {
  argv: string[];
  display: string;
}

/** Runs one CLI argv vector and normalizes the result. */
export async function runCliArgv(
  argv: string[],
  opts: { timeoutMs?: number; display?: string } = {}
): Promise<RunResult> {
  if (process.env.LCEDA_DISABLE_CLI === '1') {
    return { ok: false, argv: [], display: 'offline', error: { code: 'CLI_DISABLED', message: '当前实例已关闭客户端连接' } };
  }
  const timeout = Math.min(Math.max(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1000), MAX_TIMEOUT_MS);
  const resolved = resolveCliBinary();
  const attempt = async (bin: string): Promise<{ stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, argv, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      let graceTimer: NodeJS.Timeout | null = null;
      const MAX_BYTES = 48 * 1024 * 1024;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (graceTimer) clearTimeout(graceTimer);
        try { child.stdout?.destroy(); } catch {}
        try { child.stderr?.destroy(); } catch {}
        if (err) {
          (err as NodeJS.ErrnoException & { stdout?: string; stderr?: string }).stdout = stdout;
          (err as NodeJS.ErrnoException & { stdout?: string; stderr?: string }).stderr = stderr;
          reject(err);
        } else {
          resolve({ stdout, stderr });
        }
      };

      const hardTimer = setTimeout(() => {
        try { child.kill(); } catch {}
        if (parseEnvelope(stdout)) {
          finish();
          return;
        }
        const e = Object.assign(new Error(`Command timed out after ${timeout}ms`), {
          killed: true,
          signal: 'SIGTERM',
        });
        finish(e);
      }, timeout);

      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdout += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        if (stdout.length > MAX_BYTES) {
          try { child.kill(); } catch {}
          finish(new Error('CLI stdout exceeded 48MB maxBuffer'));
          return;
        }
        // Official EasyEDA Pro CLI (v4.1.140 on Windows) frequently keeps its
        // Electron/IPC handle open after printing the complete JSON envelope to
        // stdout, causing execFile/spawn close to stall until the full timeout.
        // As soon as a complete, valid JSON envelope is received, wait 80ms for
        // natural exit and then resolve cleanly.
        const trimmed = stdout.trimEnd();
        if (!graceTimer && trimmed.endsWith('}') && parseEnvelope(trimmed)) {
          graceTimer = setTimeout(() => {
            try { child.kill(); } catch {}
            finish();
          }, 80);
        }
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      });

      child.on('error', (err) => finish(err));

      child.on('close', (code, signal) => {
        if (settled) return;
        if (code === 0 || parseEnvelope(stdout) !== null) {
          finish();
        } else {
          const e = Object.assign(new Error(`CLI exited with code ${code ?? 'null'}`), {
            code: code ?? undefined,
            killed: Boolean(signal),
            signal: signal ?? undefined,
          });
          finish(e);
        }
      });
    });

  const display = opts.display ?? `${resolved.bin} ${argv.join(' ')}`;

  try {
    const { stdout, stderr } = await attempt(resolved.bin);
    const envelope = parseEnvelope(stdout);
    if (envelope) {
      return { ...envelope, stdout: stdout.trim(), stderr, argv, display };
    }
    return {
      ok: false,
      error: { code: 'BAD_ENVELOPE', message: 'CLI produced no JSON envelope' },
      stdout: stdout.trim(),
      stderr,
      argv,
      display,
      hint: 'CLI 版本可能过低（需 v4.1.70+），或输出被 shell 截断。请用 bash 执行并检查 lceda-pro doctor。',
    };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      killed?: boolean;
      signal?: string;
    };
    const message = e.message || String(err);
    const code = normalizeErrorCode(message, Boolean(e.killed), e.signal);

    // Binary name mismatch between CN (lceda-pro) and intl (easyeda-pro) builds.
    if (code === 'UNSUPPORTED' && !process.env.LCEDA_CLI_BIN) {
      const alt = resolved.bin.toLowerCase().includes('lceda') ? 'easyeda-pro' : 'lceda-pro';
      try {
        const { stdout, stderr } = await attempt(alt);
        const envelope = parseEnvelope(stdout);
        if (envelope) {
          cachedBinary = { bin: alt, isPath: !path.isAbsolute(alt) };
          return { ...envelope, stdout: stdout.trim(), stderr, argv, display: `${alt} ${argv.join(' ')}` };
        }
      } catch {
        /* fall through to the original error */
      }
    }

    // The CLI exits non-zero even for well-formed JSON errors (e.g. NEED_SESSION).
    // Prefer the documented envelope over the generic spawn error.
    const stdoutText = e.stdout ? String(e.stdout) : '';
    const stderrText = e.stderr ? String(e.stderr) : '';
    const envelope = parseEnvelope(stdoutText);
    if (envelope) {
      if (envelope.ok === true) {
        return {
          ...envelope,
          ok: true,
          stdout: stdoutText.trim(),
          stderr: stderrText,
          argv,
          display,
        };
      }
      const envCode = envelope.error?.code ?? code;
      return {
        ...envelope,
        ok: false,
        stdout: stdoutText.trim(),
        stderr: stderrText,
        argv,
        display,
        exitCode: typeof e.code === 'number' ? e.code : undefined,
        hint: hintForError(envCode),
      };
    }

    cachedBinary = null;
    return {
      ok: false,
      error: {
        code,
        message: stderrText ? `${message}\n${stderrText.trim().split('\n').slice(-1)[0]}` : message,
      },
      exitCode: typeof e.code === 'number' ? e.code : undefined,
      stdout: stdoutText || undefined,
      stderr: stderrText || undefined,
      argv,
      display,
      hint: hintForError(code),
    };
  }
}

export async function runCliSpec(spec: CliCommandSpec, timeoutMs?: number): Promise<RunResult> {
  const built: BuiltCliCommand = buildCliCommand(spec);
  return runCliArgv(built.argv, { timeoutMs, display: built.display });
}

/* ------------------------------- staging ---------------------------------- */

const tempDir = path.join(os.tmpdir(), 'lceda-copilot');

/** Writes a script to a temp `.js` file for `--code-file` usage. */
export function stageScript(script: string, label = 'invoke'): string {
  fs.mkdirSync(tempDir, { recursive: true });
  const hash = crypto.createHash('sha1').update(script).digest('hex').slice(0, 12);
  const file = path.join(tempDir, `${label}-${hash}.js`);
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== script) {
    fs.writeFileSync(file, script, 'utf8');
  }
  return file;
}

function cleanupStaged(file: string): void {
  if (process.env.LCEDA_KEEP_STAGED === '1') return;
  try {
    fs.unlinkSync(file);
  } catch {
    /* best effort */
  }
}

/* ------------------------------ sessions ---------------------------------- */

export async function listSessions(): Promise<{ ok: boolean; sessions: SessionInfo[]; error?: string }> {
  const res = await runCliSpec(LcedaCommands.sessionList(), 20_000);
  if (!res.ok) return { ok: false, sessions: [], error: res.error?.message };
  const raw = res.value as unknown;
  const arr = Array.isArray(raw) ? raw : Array.isArray((raw as { sessions?: unknown[] })?.sessions) ? (raw as { sessions: unknown[] }).sessions : [];
  const sessions = (arr as Array<Record<string, unknown>>).map((s) => ({
    sessionId: String(s.sessionId ?? ''),
    status: s.status ? String(s.status) : undefined,
    origin: s.origin ? String(s.origin) : undefined,
    headless: typeof s.headless === 'boolean' ? s.headless : undefined,
    path: (s.path as string | null) ?? null,
    title: s.title ? String(s.title) : undefined,
  }));
  return { ok: true, sessions: sessions.filter((s) => s.sessionId) };
}

let cachedSessionId = process.env.LCEDA_SESSION_ID || '';

export function setActiveSession(sessionId: string): void {
  cachedSessionId = sessionId;
}

export function getActiveSession(): string {
  return cachedSessionId;
}

/** Picks an alive session, preferring a user-opened (visible) editor window. */
export async function discoverSession(force = false): Promise<string | null> {
  if (cachedSessionId && !force) return cachedSessionId;
  const { sessions } = await listSessions();
  const alive = sessions.filter((s) => !s.status || s.status === 'alive');
  const preferred = alive.find((s) => s.origin === 'user') ?? alive[0];
  cachedSessionId = preferred?.sessionId ?? '';
  return cachedSessionId || null;
}

export async function openProject(opts: { path?: string; headless?: boolean } = {}): Promise<CliEnvelope & { sessionId?: string }> {
  const res = await runCliSpec(LcedaCommands.open({ path: opts.path, headless: opts.headless }), 120_000);
  const value = res.value as { sessionId?: string } | undefined;
  if (res.ok && value?.sessionId) cachedSessionId = value.sessionId;
  return { ...res, sessionId: value?.sessionId };
}

/* ------------------------------ invoke ----------------------------------- */

import { AsyncLocalStorage } from 'node:async_hooks';
const previewScope = new AsyncLocalStorage<boolean>();
export const inEditorPreview = <T>(run: () => T) => previewScope.run(true, run);

let mutationChain: Promise<unknown> = Promise.resolve();

function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = mutationChain.then(fn, fn);
  mutationChain = next.catch(() => undefined);
  return next;
}

/**
 * Executes a script inside the active (or given) editor session.
 *
 * - Automatically stages large payloads and switches to `--code-file`.
 * - Retries once after re-discovering the session when the CLI reports a stale id.
 * - Returns the parsed envelope; callers must inspect `value` for business success.
 */
export async function invokeScript(scriptBody: string, opts: InvokeOptions = {}): Promise<RunResult> {
  if (previewScope.getStore() && opts.mutating !== false) {
    return { ok: false, argv: [], display: 'preview', error: { code: 'PREVIEW_ONLY', message: '预演不允许修改编辑器' } };
  }
  if (/startAutoRouting/i.test(scriptBody) || /startAutoRouting/i.test(opts.fn ?? '')) {
    return { ok: false, argv: [], display: 'blocked', error: { code: 'ROUTING_DISABLED', message: '禁止调用原生自动布线' } };
  }
  const run = async (): Promise<RunResult> => {
    let sessionId = opts.sessionId || (opts.skipSessionDiscovery ? '' : (await discoverSession()) ?? '');
    const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 120_000, 1000), MAX_TIMEOUT_MS);
    const useFile = shouldUseCodeFile(scriptBody);
    const staged = useFile ? stageScript(scriptBody, 'script') : null;

    // `lceda-pro invoke` requires an explicit session; a session-less call only
    // wastes the whole timeout budget before returning NEED_SESSION. Fail fast
    // with an actionable hint when discovery already proved there is none.
    if (!sessionId && !opts.sessionId && !opts.skipSessionDiscovery) {
      const probe = await listSessions();
      if (!probe.ok || probe.sessions.filter((s) => !s.status || s.status === 'alive').length === 0) {
        const message = probe.ok
          ? '未发现运行中的编辑器会话：请先在嘉立创EDA专业版中打开工程，或调用 open 创建会话。'
          : `无法读取编辑器会话列表（${probe.error ?? '未知错误'}）：请确认已安装嘉立创EDA专业版 v4.1.70+ 且 doctor 可用。`;
        return {
          ok: false,
          error: { code: 'NOT_CONNECTED', message },
          argv: [],
          display: 'invoke (skipped: no live editor session)',
          hint: message,
        };
      }
      const fresh = probe.sessions.find((s) => !s.status || s.status === 'alive');
      if (fresh?.sessionId) sessionId = fresh.sessionId;
    }

    const build = (sid?: string) =>
      LcedaCommands.invoke({
        sessionId: sid || undefined,
        code: staged ? undefined : scriptBody,
        codeFile: staged ?? undefined,
        fn: opts.fn,
        args: opts.args,
        extUuid: 'eda',
        timeoutMs,
      });

    try {
      let res = await runCliSpec(build(sessionId), timeoutMs + 15_000);

      const staleSession =
        !res.ok &&
        /session|render is gone|closed|not found|no such|create a new session/i.test(
          `${res.error?.code ?? ''} ${res.error?.message ?? ''}`
        );
      if (staleSession && opts.mutating === false && !opts.sessionId) {
        if (sessionId && sessionId === cachedSessionId) cachedSessionId = '';
        const fresh = await discoverSession(true);
        if (fresh && fresh !== sessionId) {
          sessionId = fresh;
          res = await runCliSpec(build(sessionId), timeoutMs + 15_000);
        }
      }

      if (!res.ok && res.error?.code === 'ENAMETOOLONG' && !staged) {
        const file = stageScript(scriptBody, 'script');
        const retry = await runCliSpec(
          LcedaCommands.invoke({ sessionId: sessionId || undefined, codeFile: file, fn: opts.fn, args: opts.args, extUuid: 'eda', timeoutMs }),
          timeoutMs + 15_000
        );
        cleanupStaged(file);
        return retry;
      }

      if (res.ok && res.value && typeof res.value === 'object') {
        const value = res.value as Record<string, unknown>;
        // Business-level failure often surfaces as `value.ok === false`.
        if (value.ok === false) {
          return {
            ...res,
            ok: false,
            error: {
              code: 'BUSINESS_ERROR',
              message: String(value.error ? JSON.stringify(value.error) : 'invoke 返回 value.ok=false'),
            },
            argv: res.argv,
            display: res.display,
          };
        }
      }
      return res;
    } finally {
      if (staged) cleanupStaged(staged);
    }
  };

  if (opts.mutating === false) return run();
  return withMutationLock(run);
}

/** Convenience: invoke + optional read-back verification hook. */
export async function invokeWithVerify(
  scriptBody: string,
  verify?: (value: unknown) => Promise<string[]> | string[],
  opts: InvokeOptions = {}
): Promise<CliEnvelope & { verifyIssues?: string[] }> {
  const res = await invokeScript(scriptBody, opts);
  if (!res.ok || !verify) return res;
  try {
    const issues = await verify(res.value);
    return { ...res, verifyIssues: issues };
  } catch (err) {
    return { ...res, verifyIssues: [`verification failed: ${(err as Error).message}`] };
  }
}

/* --------------------------- read-only queries ---------------------------- */

export async function getCapabilities(): Promise<CliCapabilities> {
  const detection = await detectCliInstallation({ doctor: false }).catch(() =>
    buildFallbackDetection(resolveCliBinary())
  );
  const resolved = resolveCliBinary();
  const doctor = await runCliSpec(LcedaCommands.doctor(), 20_000);
  const value = (doctor.value ?? {}) as Record<string, unknown>;
  const sessionsRes = await listSessions();
  let mode: string | null = null;
  if (doctor.ok || sessionsRes.sessions.length > 0) {
    const modeRes = await runCliSpec(LcedaCommands.modeQuery(), 15_000);
    if (modeRes.ok) mode = String((modeRes.value as { mode?: string })?.mode ?? '');
  }
  const binaryPath = resolved.isPath ? resolved.bin : detection.executable || null;
  return {
    binary: path.basename(resolved.bin),
    binaryPath,
    available: detection.ok || doctor.ok || sessionsRes.sessions.length > 0,
    connected: Boolean(value.connected),
    bridgeVersion: (value.bridgeVersion as string | null) ?? null,
    versionMatch: (value.versionMatch as boolean | null) ?? null,
    endpoint: (value.endpoint as string | null) ?? null,
    mode,
    activeSessionId: cachedSessionId || null,
    sessions: sessionsRes.sessions,
    codeFileThreshold: 7000,
    distribution: detection.distribution,
    edition: detection.edition,
    product: detection.product,
    clientVersion: detection.version || null,
    buildId: detection.buildId || null,
    onPath: detection.onPath,
    ambiguous: detection.ambiguous,
    warnings: detection.warnings,
    sourceApiGates: detection.sourceApiGates,
    hint: doctor.ok ? undefined : doctor.error?.message,
  };
}

export interface DocApiResult {
  ok: boolean;
  kind: 'list' | 'class' | 'method' | 'search' | 'format';
  data: unknown;
  error?: string;
}

/** Progressive-disclosure API lookup: list classes → list methods → method signature.
 *  Enforces official rule: `--search` is mutually exclusive with `--class-name` / `--method-name`.
 */
export async function queryDocApi(opts: {
  className?: string;
  methodName?: string;
  search?: string;
}): Promise<DocApiResult> {
  const normalized = opts.className
    ? { className: opts.className, methodName: opts.methodName }
    : { search: opts.search };
  const spec = LcedaCommands.docApi(normalized);
  const res = await runCliSpec(spec, 25_000);
  const kind: DocApiResult['kind'] = normalized.search
    ? 'search'
    : normalized.className && normalized.methodName
    ? 'method'
    : normalized.className
    ? 'class'
    : 'list';
  return { ok: res.ok, kind, data: res.value ?? res.error, error: res.ok ? undefined : res.error?.message };
}

export async function queryDocFormat(opts: { className?: string; search?: string }): Promise<DocApiResult> {
  const normalized = opts.className ? { className: opts.className } : { search: opts.search };
  const res = await runCliSpec(LcedaCommands.docFormat(normalized), 25_000);
  return {
    ok: res.ok,
    kind: 'format',
    data: res.value ?? res.error,
    error: res.ok ? undefined : res.error?.message,
  };
}

export interface FormatValidateResult {
  ok: boolean;
  passed: boolean;
  summary?: unknown;
  problems: unknown[];
  error?: string;
}

/** `format validate` is one of two commands where `ok:true` may still mean "invalid file". */
export async function validateDesignFile(filePath: string): Promise<FormatValidateResult> {
  const res = await runCliSpec(
    LcedaCommands.formatValidate({ file: filePath, maxProblems: 200 }),
    60_000
  );
  if (!res.ok) return { ok: false, passed: false, problems: [], error: res.error?.message };
  const value = (res.value ?? {}) as Record<string, unknown>;
  return {
    ok: value.ok !== false,
    passed: value.ok !== false,
    summary: value.summary,
    problems: Array.isArray(value.problems) ? (value.problems as unknown[]) : [],
  };
}

export async function closeSession(sessionId: string, destroy = true): Promise<CliEnvelope> {
  const res = await runCliSpec(LcedaCommands.sessionClose(sessionId, destroy), 30_000);
  if (res.ok && cachedSessionId === sessionId) cachedSessionId = '';
  return res;
}

export async function switchMode(target: 'offline' | 'half_offline'): Promise<CliEnvelope> {
  return runCliSpec(LcedaCommands.modeSwitch(target), 20_000);
}

export async function exportCapabilities(): Promise<string> {
  const caps = await getCapabilities();
  return JSON.stringify(caps, null, 2);
}

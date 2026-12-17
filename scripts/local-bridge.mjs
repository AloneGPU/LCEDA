#!/usr/bin/env node
/**
 * Local HTTP Bridge for LCEDA Pro / EasyEDA Pro.
 *
 * The browser cannot spawn processes, so this bridge exposes the official CLI
 * (`lceda-pro doctor|open|session|doc|format|invoke`) over HTTP for the web
 * workbench. All argument construction, code-file staging and envelope parsing
 * is delegated to `mcp/lceda-core.mjs` so the CLI syntax stays in one place.
 *
 * Endpoints
 *   GET  /health        → capability probe (doctor + sessions + mode)
 *   GET  /sessions      → session list
 *   POST /exec          → { args: string[] } legacy compatible argv runner
 *   POST /invoke        → script preview only (dryRun: true)
 *   POST /command       → { args: string[] } allowlisted raw CLI
 *
 * Run locally: node scripts/local-bridge.mjs
 */
import http from 'node:http';
import {
  Commands,
  getCapabilities,
  getActiveSession,
  listSessions,
  openProject,
  runAllowlisted,
  runSpec,
  setActiveSession,
  buildCliCommand,
  CODE_SAFE_BYTES,
} from '../mcp/lceda-core.mjs';

const PORT = Number(process.env.LCEDA_BRIDGE_PORT || process.env.PORT || 49731);
const HOST = process.env.LCEDA_BRIDGE_HOST || '127.0.0.1';

let snapshotVersion = 1;
let writeBusy = false;

/** Normalizes the legacy `["exec", script]` / `["invoke", "--ext-uuid","eda", script]` shapes. */
function normalizeArgs(args) {
  if (!Array.isArray(args) || args.length === 0) return { kind: 'cli', argv: ['doctor'] };

  if (args[0] === 'exec') {
    return { kind: 'script', script: args.slice(1).join(' ') };
  }

  if (args[0] === 'invoke') {
    const hasCodeFlag = args.includes('--code') || args.includes('--code-file');
    if (!hasCodeFlag) {
      const positional = args[args.length - 1];
      if (typeof positional === 'string' && !positional.startsWith('--')) {
        return { kind: 'script', script: positional };
      }
    }
  }

  return { kind: 'cli', argv: args.map(String) };
}

function json(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Access-Control-Request-Private-Network');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const route = url.pathname;

  if (req.method === 'GET' && (route === '/health' || route === '/capabilities')) {
    const caps = await getCapabilities();
    return json(res, 200, {
      connected: caps.sessions.length > 0,
      ...caps,
      activeSessionId: getActiveSession() || caps.activeSessionId,
      safeCmdLimitChars: CODE_SAFE_BYTES,
      snapshotVersion,
      writeLocked: writeBusy,
    });
  }

  if (req.method === 'GET' && route === '/sessions') {
    const sessions = await listSessions();
    return json(res, 200, { ok: sessions.ok, sessions: sessions.sessions, activeSessionId: getActiveSession() || null });
  }

  if (req.method === 'POST' && (route === '/exec' || route === '/invoke' || route === '/command')) {
    const body = await readBody(req);
    if (body === null) return json(res, 400, { ok: false, errorCode: 'INVALID_JSON', error: 'Request body is not valid JSON.' });

    if (body.sessionId) setActiveSession(String(body.sessionId));

    if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== snapshotVersion) {
      return json(res, 409, {
        ok: false,
        errorCode: 'STATE_CONFLICT',
        error: `Expected snapshotVersion ${body.expectedVersion}, current is ${snapshotVersion}`,
        snapshotVersion,
      });
    }

    if (route === '/invoke' && !body.script) {
      return json(res, 400, { ok: false, errorCode: 'INVALID_ARGS', error: 'script is required' });
    }

    const prepared =
      route === '/invoke'
        ? { kind: 'script', script: String(body.script) }
        : normalizeArgs(body.args);

    if (prepared.kind === 'script') {
      if (body.dryRun !== true) return json(res, 403, { ok: false, error: '通用脚本仅供预览' });
      const built = buildCliCommand(Commands.invoke({ sessionId: body.sessionId || '$S', code: prepared.script, extUuid: 'eda' }));
      return json(res, 200, {
        ok: true,
        dryRun: true,
        snapshotVersion,
        payloadBytes: Buffer.byteLength(prepared.script, 'utf8'),
        command: built.display,
      });
    }

    if (writeBusy) {
      return json(res, 409, { ok: false, errorCode: 'STATE_CONFLICT', error: 'Another CLI write is in progress.' });
    }

    writeBusy = true;
    try {
      const out = await runAllowlisted(prepared.argv, body.timeoutMs);
      if (out.ok) snapshotVersion += 1;
      return json(res, out.ok ? 200 : 500, {
        ...out,
        snapshotVersion,
        stdout: out.stdout ?? (out.value !== undefined ? JSON.stringify(out.value) : undefined),
      });
    } catch (err) {
      return json(res, 500, { ok: false, errorCode: 'EXEC_FAILED', error: err instanceof Error ? err.message : String(err) });
    } finally {
      writeBusy = false;
    }
  }

  if (req.method === 'POST' && route === '/open') {
    const body = (await readBody(req)) || {};
    const out = await openProject({ projectPath: body.projectPath || body.path, headless: body.headless });
    return json(res, out.ok ? 200 : 500, { ...out, activeSessionId: getActiveSession() || null });
  }

  return json(res, 404, { ok: false, error: 'Not found', routes: ['/health', '/sessions', '/exec', '/invoke', '/command', '/open'] });
});

server.listen(PORT, HOST, () => {
  console.log(`[LCEDA Bridge] http://${HOST}:${PORT}  (routes: /health /sessions /exec /invoke /command /open)`);
  console.log('[LCEDA Bridge] Set LCEDA_CLI_BIN to override the lceda-pro / easyeda-pro path.');
});

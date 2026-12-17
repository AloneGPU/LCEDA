/**
 * Phase C: External Host-Agent Stdio MCP End-to-End Verification.
 *
 * Spawns `node mcp/lceda-mcp-server.mjs` over stdio JSON-RPC 2.0 against the
 * live server on port 3102 and validates initialize, 31-tool discovery, 50
 * deterministic audit rules, and
 * full co-design + LCSC + Wiki + staged design + async job tool invocations.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const SERVER_URL = process.env.LCEDA_SERVER_URL || 'http://127.0.0.1:3102';

interface JsonRpcResponse {
  id: number | string;
  result?: unknown;
  error?: { code?: number; message?: string };
}

function createMcpClient() {
  const child = spawn(process.execPath, ['mcp/lceda-mcp-server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, LCEDA_SERVER_URL: SERVER_URL },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (v: JsonRpcResponse) => void; reject: (e: Error) => void }>();

  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(trimmed) as JsonRpcResponse;
    } catch {
      return;
    }
    if (msg.id !== undefined && pending.has(Number(msg.id))) {
      const p = pending.get(Number(msg.id))!;
      pending.delete(Number(msg.id));
      p.resolve(msg);
    }
  });

  const stderrLogs: string[] = [];
  child.stderr.on('data', (d) => stderrLogs.push(String(d)));

  const request = (method: string, params: Record<string, unknown> = {}, timeoutMs = 25_000): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          if (res.error) reject(new Error(res.error.message || `MCP error on ${method}`));
          else resolve(res.result);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  };

  const notify = (method: string, params: Record<string, unknown> = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  };

  const callTool = async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const res = (await request('tools/call', { name, arguments: args })) as {
      content?: Array<{ type: string; text: string }>;
    };
    const txt = res.content?.[0]?.text || '{}';
    return JSON.parse(txt) as Record<string, unknown>;
  };

  const close = () => {
    rl.close();
    child.kill();
  };

  return { request, notify, callTool, close, stderrLogs };
}

async function main() {
  const client = createMcpClient();
  try {
    // 1. Initialize
    const init = (await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'verify-mcp-e2e', version: '1.0.0' },
    })) as { serverInfo?: { name?: string } };
    assert.equal(init.serverInfo?.name, 'lceda-codesign-agent');
    client.notify('notifications/initialized');

    // 2. List tools (31)
    const listRes = (await client.request('tools/list')) as { tools?: Array<{ name: string }> };
    const toolNames = (listRes.tools || []).map((t) => t.name);
    assert.equal(toolNames.length, 31, `Expected 31 MCP tools, got ${toolNames.length}`);
    assert.ok(!toolNames.includes('lceda_autoroute'));
    for (const required of [
      'lceda_search_lcsc',
      'lceda_staged_design',
      'lceda_draw_and_sync',
      'lceda_job_submit',
      'lceda_job_status',
      'lceda_wiki_guidance',
      'lceda_audit_codesign',
    ]) {
      assert.ok(toolNames.includes(required), `Missing required MCP tool: ${required}`);
    }

    // 3. Probe capabilities & backend health
    const caps = await client.callTool('lceda_capabilities');
    assert.equal((caps.backend as { alive?: boolean })?.alive, true, `Backend ${SERVER_URL} must be alive`);

    // 4. List rules (50)
    const rulesOut = await client.callTool('lceda_list_rules');
    const ruleCodes = new Set(((rulesOut.rules as Array<{ code: string }>) || []).map((r) => r.code));
    assert.equal(ruleCodes.size, 50, 'Expected 50 deterministic rules');
    assert.ok(ruleCodes.has('PWR-TRK-CONSIST-01') && ruleCodes.has('DFM-SKILL-01'));

    // 5. Search LCSC
    const lcscOut = await client.callTool('lceda_search_lcsc', { query: 'C84256' });
    const hits = (lcscOut.results as Array<{ lcscPart?: string; package?: string }>) || [];
    assert.ok(hits.some((h) => h.lcscPart === 'C84256' && h.package === 'LED0805'));

    // 6. Wiki Guidance
    const wikiOut = await client.callTool('lceda_wiki_guidance', { query: 'DC-DC 热环路 盘中孔' });
    assert.ok(((wikiOut.cards as unknown[]) || []).length >= 1, 'Wiki guidance should return matching cards');

    // 7. Staged Design (placement -> routing) + Audit Co-Design
    const seedComps = [
      {
        id: 'm-u1',
        designator: 'U1',
        name: 'AMS1117-3.3',
        value: 'AMS1117-3.3',
        footprint: 'SOT-223',
        category: 'POWER',
        x: 0,
        y: 0,
        width: 120,
        height: 80,
        pins: [
          { number: '1', name: 'GND', type: 'GND', net: 'GND' },
          { number: '2', name: 'VOUT', type: 'POWER_OUT', net: '3V3' },
          { number: '3', name: 'VIN', type: 'POWER_IN', net: 'VBUS' },
        ],
      },
      {
        id: 'm-c1',
        designator: 'C1',
        name: '100nF',
        value: '100nF',
        footprint: '0805',
        category: 'PASSIVE',
        x: 0,
        y: 0,
        width: 60,
        height: 40,
        pins: [
          { number: '1', name: '1', type: 'INPUT', net: '3V3' },
          { number: '2', name: '2', type: 'GND', net: 'GND' },
        ],
      },
    ];
    const p1 = await client.callTool('lceda_staged_design', {
      stage: 'placement',
      boardWidthMm: 45,
      boardHeightMm: 35,
      components: seedComps,
    });
    assert.equal(p1.ok, true);
    assert.equal(p1.stage, 'placement');
    const p1Fps = (p1.drawing as { pcbFootprints?: unknown[] })?.pcbFootprints ?? [];
    assert.equal(p1Fps.length, 2);

    const p2 = await client.callTool('lceda_staged_design', {
      stage: 'routing',
      boardWidthMm: 45,
      boardHeightMm: 35,
      components: seedComps,
      preserveFootprints: p1Fps,
      includeGndPour: true,
    });
    assert.equal(p2.ok, true);
    assert.equal(p2.stage, 'routing');
    assert.ok((((p2.drawing as { pcbTracks?: unknown[] })?.pcbTracks) ?? []).length > 0);

    const auditOut = await client.callTool('lceda_audit_codesign', { project: p2.updatedProject });
    assert.equal(auditOut.ok, true);
    assert.ok(Array.isArray(auditOut.findings));

    // 8. Async job list & Phase B engine capability status
    const jobsOut = await client.callTool('lceda_job_status', { limit: 5 });
    assert.equal(jobsOut.ok, true);
    assert.ok(Array.isArray(jobsOut.jobs));

    const engOut = await client.callTool('lceda_engine_status');
    const capMap = ((engOut.capabilities as { capabilities?: Record<string, { status?: string }> })?.capabilities) || {};
    for (const k of ['export.gerber', 'export.bom', 'pcb.write.pour_delete', 'component.modify']) {
      assert.equal(capMap[k]?.status, 'supported', `Expected capability ${k}=supported`);
    }

    console.log('MCP STDIO E2E PASSED:', {
      server: init.serverInfo?.name,
      toolCount: toolNames.length,
      rules: ruleCodes.size,
      stagedTracks: (((p2.drawing as { pcbTracks?: unknown[] })?.pcbTracks) ?? []).length,
      auditFindings: (auditOut.findings as unknown[]).length,
    });
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error('MCP E2E FAILED:', err);
  process.exit(1);
});

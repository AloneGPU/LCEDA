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

function createMcpClient(extraEnv: Record<string, string> = {}, extraArgs: string[] = []) {
  const child = spawn(process.execPath, ['mcp/lceda-mcp-server.mjs', ...extraArgs], {
    cwd: process.cwd(),
    env: { ...process.env, LCEDA_SERVER_URL: SERVER_URL, ...extraEnv },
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

    // 2. List tools (35)
    const listRes = (await client.request('tools/list')) as { tools?: Array<{ name: string }> };
    const toolNames = (listRes.tools || []).map((t) => t.name);
    assert.equal(toolNames.length, 35, `Expected 35 MCP tools, got ${toolNames.length}`);
    assert.ok(!toolNames.includes('lceda_autoroute'));
    for (const required of [
      'lceda_search_lcsc',
      'lceda_staged_design',
      'lceda_draw_and_sync',
      'lceda_export_schematic_preview',
      'lceda_job_submit',
      'lceda_job_status',
      'lceda_wiki_guidance',
      'lceda_audit_codesign',
      'lceda_learn_epro',
      'lceda_get_learned_patterns',
      'lceda_manage_pcb_constraints',
    ]) {
      assert.ok(toolNames.includes(required), `Missing required MCP tool: ${required}`);
    }

    // 3. Probe capabilities & backend health
    const caps = await client.callTool('lceda_capabilities');
    assert.equal(caps.mcpProfile, 'full', 'Default profile should be full');
    assert.equal(caps.exposedTools, 35);
    assert.equal((caps.backend as { alive?: boolean })?.alive, true, `Backend ${SERVER_URL} must be alive`);

    // 4. List rules (62)
    const rulesOut = await client.callTool('lceda_list_rules');
    const ruleCodes = new Set(((rulesOut.rules as Array<{ code: string }>) || []).map((r) => r.code));
    assert.equal(ruleCodes.size, 62, 'Expected 62 deterministic rules');
    assert.ok(
      ruleCodes.has('PWR-TRK-CONSIST-01') &&
        ruleCodes.has('DFM-SKILL-01') &&
        ruleCodes.has('MFG-GATE-01') &&
        ruleCodes.has('SI-DIFF-SKEW-01') &&
        ruleCodes.has('SI-4L-STACK-01') &&
        ruleCodes.has('PCB-VIA-LIMIT-01') &&
        ruleCodes.has('SI-NO-VIA-01') &&
        ruleCodes.has('DFM-TRK-PAD-01') &&
        ruleCodes.has('DFM-SILK-SPEC-01') &&
        ruleCodes.has('SCH-LAYOUT-OVERFLOW-01') &&
        ruleCodes.has('SCH-MPN-CLUTTER-01') &&
        ruleCodes.has('SCH-GND-ORIENT-01') &&
        ruleCodes.has('SCH-PIN-WIRE-SHORT-01') &&
        ruleCodes.has('SCH-TOPOLOGY-STUB-01')
    );

    // 5. Search LCSC
    const lcscOut = await client.callTool('lceda_search_lcsc', { query: 'C84256' });
    const hits = (lcscOut.results as Array<{ lcscPart?: string; package?: string }>) || [];
    assert.ok(hits.some((h) => h.lcscPart === 'C84256' && h.package === 'LED0805'));

    // 6. Wiki Guidance & Self-Learning Pattern Library
    const wikiOut = await client.callTool('lceda_wiki_guidance', { query: 'DC-DC 热环路 盘中孔' });
    assert.ok(((wikiOut.cards as unknown[]) || []).length >= 1, 'Wiki guidance should return matching cards');

    const learnedOut = await client.callTool('lceda_get_learned_patterns');
    assert.equal(learnedOut.ok, true, 'lceda_get_learned_patterns should succeed');
    assert.ok(Array.isArray(learnedOut.records) && learnedOut.records.length >= 1, 'Seeded .epro library should be readable via MCP');

    // 6b. Impedance width solver, IPC-2221 trace width & dry-run native diff-pair/silkscreen constraints
    const impOut = await client.callTool('lceda_calc_circuit', {
      mode: 'solve_width_for_impedance',
      impedanceType: 'diff_microstrip',
      targetOhm: 90,
      heightMil: 4.5,
      spacingMil: 6,
    });
    assert.equal(impOut.ok, true);
    assert.ok(Number(impOut.widthMil) > 2 && Number(impOut.widthMil) < 20, 'USB 90 Ohm width should solve cleanly');

    const ipcOut = await client.callTool('lceda_calc_circuit', { mode: 'ipc2221_trace_width', currentA: 2.0, layer: 'external' });
    assert.equal(ipcOut.ok, true);
    assert.ok(Number(ipcOut.minWidthMm) > 0.5, '2A external trace width should exceed 0.5mm');

    const diffDry = await client.callTool('lceda_manage_pcb_constraints', {
      kind: 'diff_pair',
      action: 'create',
      name: 'USB_FS',
      positiveNet: 'USB_DP',
      negativeNet: 'USB_DM',
      dryRun: true,
    });
    assert.equal(diffDry.ok, true);
    assert.ok(String(diffDry.script || '').includes('createDifferentialPair'), 'Dry-run diff_pair script should call official createDifferentialPair');

    const silkDry = await client.callTool('lceda_manage_pcb_constraints', { kind: 'auto_silkscreen', dryRun: true });
    assert.equal(silkDry.ok, true);
    assert.ok(String(silkDry.script || '').includes('pcb_PrimitiveString.modify'), 'Dry-run auto_silkscreen should call pcb_PrimitiveString.modify');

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

    // 9. Verify LCEDA_MCP_PROFILE=core (17 high-level tools, zero raw-CLI overlap)
    const coreClient = createMcpClient({ LCEDA_MCP_PROFILE: 'core' });
    let coreToolCount = 0;
    try {
      await coreClient.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'verify-mcp-e2e-core', version: '1.0.0' },
      });
      coreClient.notify('notifications/initialized');
      const coreList = (await coreClient.request('tools/list')) as { tools?: Array<{ name: string }> };
      const coreNames = (coreList.tools || []).map((t) => t.name);
      coreToolCount = coreNames.length;
      assert.equal(coreNames.length, 17, `Expected 17 core MCP tools, got ${coreNames.length}`);
      for (const excluded of ['lceda_cli', 'lceda_session', 'lceda_doc_api', 'lceda_invoke', 'lceda_format_validate']) {
        assert.ok(!coreNames.includes(excluded), `Core profile must exclude low-level CLI wrapper: ${excluded}`);
      }
      for (const included of [
        'lceda_audit_codesign',
        'lceda_staged_design',
        'lceda_export_schematic_preview',
        'lceda_calc_circuit',
        'lceda_manage_pcb_constraints',
        'lceda_learn_epro',
        'lceda_wiki_guidance',
      ]) {
        assert.ok(coreNames.includes(included), `Core profile missing high-level tool: ${included}`);
      }
      const coreCaps = await coreClient.callTool('lceda_capabilities');
      assert.equal(coreCaps.mcpProfile, 'core');
      assert.equal(coreCaps.exposedTools, 17);
      assert.equal(coreCaps.totalTools, 35);
      let blockedMsg = '';
      try {
        await coreClient.callTool('lceda_cli', { args: ['doctor'] });
      } catch (err) {
        blockedMsg = err instanceof Error ? err.message : String(err);
      }
      assert.ok(blockedMsg.includes('LCEDA_MCP_PROFILE=core'), `Expected core profile block message, got: ${blockedMsg}`);
    } finally {
      coreClient.close();
    }

    console.log('MCP STDIO E2E PASSED:', {
      server: init.serverInfo?.name,
      toolCount: toolNames.length,
      coreToolCount,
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

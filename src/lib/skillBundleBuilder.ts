import JSZip from 'jszip';
import type { CustomSkillProfile, EdaProject } from '../types/eda';

export interface GeneratedSkillFiles {
  skillMd: string;
  hardwareContextJson: string;
  mcpServerJs: string;
  mcpConfigJson: string;
  cliCheatsheetMd: string;
  localBridgeJs: string;
  subagentApiDoc: string;
}

export function buildAgentSkillFiles(
  bridgePort = 49731,
  customSkill?: CustomSkillProfile | null,
  project?: EdaProject | null
): GeneratedSkillFiles {
  const baseSkillMd = `---
name: lceda-codesign-agent
description: >
  Unified AI Agent Skill combining Datasheet Reader, Schematic-PCB Co-Design,
  ERC/DRC/DFM Review, and Official EasyEDA Pro CLI (prodocs.lceda.cn/cn/api/guide/cli.html).
  Use whenever designing circuits, reviewing schematics/PCBs, verifying pinouts against
  datasheets, or automating EasyEDA Pro / 嘉立创EDA专业版 via CLI or MCP.
---

# LCEDA Pro Co-Design & Review Agent Skill

You are an autonomous hardware co-design & review engineer driving **EasyEDA Pro (嘉立创EDA专业版)** via the official CLI (\`easyeda-pro\`) and extension API (\`eda.*\`).

## 1. Core Workflow (4-Stage Hardware Loop)

1. **Datasheet First (\`datasheet_reader_skill\`)**
   - Extract pin numbers, names, electrical direction, Absolute Maximum Ratings, Vref, and layout keepout rules before placing or reviewing components.
   - Verify feedback divider math ($V_{out} = V_{ref}(1 + R_{top}/R_{bot})$) against downstream MCU VDD max ratings.
2. **Official CLI Introspection (\`easyeda-pro\`)**
   - Never guess \`eda.*\` API method signatures. Query live docs first:
     \`\`\`bash
     easyeda-pro status
     easyeda-pro doc api sch_PrimitiveComponent
     easyeda-pro doc format
     \`\`\`
3. **Schematic <-> PCB Co-Design Audit (\`eda-ai-review\`)**
   - **ERC**: Floating EN/NRST pins, missing I2C pull-ups, USB DP/DM polarity swaps, power rail shorts.
   - **PCB Signal Integrity**: Buck hot-loop distance (< 6mm), RF antenna keepout vs GND pour collision, decoupling cap proximity (< 5-10mm).
   - **JLCPCB DFM**: Min trace/space >= 0.127mm (5mil standard / 0.09mm 3.5mil limit), via drill >= 0.3mm, outer >= 0.5mm.
4. **Atomic Patch + Read-Back Verification (\`easyeda-agent\`)**
   - Execute changes via \`easyeda-pro exec "<js>"\`, inspect the JSON \`ok\` field, and always read back netlist / DRC results after patching.
`;

  const enabledRules = customSkill?.customRules.filter((r) => r.enabled) ?? [];
  const skillMd = customSkill
    ? `${customSkill.compiledSkillMd}

---

## 补充工艺与启用的专属核验规则 (${enabledRules.length} 条)
- **目标领域**: ${customSkill.targetDomain}
- **板层/铜厚**: ${customSkill.fabConstraints.boardLayers} 层板 · ${customSkill.fabConstraints.copperOz} oz
- **最小线宽/线距/钻孔**: ${customSkill.fabConstraints.minTraceMm}mm / ${customSkill.fabConstraints.minSpaceMm}mm / ${customSkill.fabConstraints.minDrillMm}mm
- **首选贴片封装与阻抗**: ${customSkill.fabConstraints.preferredPackage} · ${customSkill.fabConstraints.impedanceRules}
- **绑定核心芯片手册**: ${customSkill.boundPartNumbers.join(', ') || '未指定'}

### 专属核验清单
${enabledRules.map((r, i) => `${i + 1}. [${r.severity.toUpperCase()}][${r.category}] **${r.title}**: ${r.ruleText}`).join('\n')}

### 上下文挂载文件
请同时读取 \`references/hardware-context.json\` 中固化的 BOM、引脚约束和参考网表拓扑。
`
    : baseSkillMd;

  const hardwareContextJson = JSON.stringify(
    {
      schemaVersion: '1.0',
      generatedAt: new Date().toISOString(),
      customSkill: customSkill
        ? {
            id: customSkill.id,
            name: customSkill.name,
            targetDomain: customSkill.targetDomain,
            hardwareBrief: customSkill.hardwareBrief,
            fabConstraints: customSkill.fabConstraints,
            boundPartNumbers: customSkill.boundPartNumbers,
            referenceTopologySummary: customSkill.referenceTopologySummary,
            activeRules: enabledRules,
          }
        : null,
      activeProjectContext: project
        ? {
            name: project.name,
            board: project.board,
            bomSummary: project.schematic.components.map((c) => ({
              designator: c.designator,
              value: c.value,
              lcscPart: c.lcscPart,
              footprint: c.footprint,
              pins: c.pins.map((p) => `${p.number}:${p.name}->${p.net || 'NC'}`),
            })),
            datasheets: project.datasheets.map((d) => ({
              partNumber: d.partNumber,
              lcscPart: d.lcscPart,
              package: d.package,
              vrefVolts: d.vrefVolts,
              absMaxRatings: d.absMaxRatings,
              pinRules: d.pinRules,
              pcbLayoutGuidelines: d.pcbLayoutGuidelines,
            })),
          }
        : null,
    },
    null,
    2
  );

  const mcpServerJs = `#!/usr/bin/env node
/**
 * LCEDA Pro Co-Design MCP Server (stdio)
 * Bridges AI Coding Agents directly to EasyEDA Pro CLI with capability probing,
 * document-readiness guard, dry-run preview, and versioned snapshot coordination.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import readline from 'node:readline';

const execFileAsync = promisify(execFile);
const CLI_BIN = process.env.LCEDA_CLI_BIN || 'easyeda-pro';
const SPICE_BIN = process.env.SPICE_BIN || '';
const SAFE_CMD_LIMIT = process.platform === 'win32' ? 7000 : 32000;
let snapshotVersion = 1;

async function runCli(args) {
  const joinedLen = args.join(' ').length;
  if (joinedLen > SAFE_CMD_LIMIT) {
    return {
      ok: false,
      errorCode: 'LIMIT_EXCEEDED',
      error: \`Command length (\${joinedLen} chars) exceeds safe limit (\${SAFE_CMD_LIMIT}). Split into smaller chunks.\`,
    };
  }
  try {
    const { stdout, stderr } = await execFileAsync(CLI_BIN, args, { timeout: 20000 });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim(), snapshotVersion };
  } catch (err) {
    const msg = err.message || '';
    const errorCode = /not found|ENOENT/i.test(msg)
      ? 'UNSUPPORTED'
      : /open|document|not ready/i.test(msg)
      ? 'NOT_READY'
      : 'EXEC_FAILED';
    return { ok: false, errorCode, error: msg, stderr: err.stderr?.toString() || '' };
  }
}

const TOOLS = [
  {
    name: 'lceda_capabilities',
    description: 'Probe EasyEDA Pro CLI availability, platform command length limit, open document readiness, and current snapshotVersion.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_status',
    description: 'Check active EasyEDA Pro desktop client windows and current project status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lceda_doc_api',
    description: 'Query official EasyEDA Pro Extension API docs (e.g., sch_PrimitiveComponent, pcb_PrimitiveTrack, pcb_Drc).',
    inputSchema: {
      type: 'object',
      properties: { keyword: { type: 'string', description: 'API namespace or keyword' } },
      required: ['keyword'],
    },
  },
  {
    name: 'lceda_exec',
    description: 'Execute JavaScript against running EasyEDA Pro editor. Defaults to dry_run=true for write safety; pass dry_run=false and expectedVersion to commit.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'JS snippet using eda.* APIs' },
        dry_run: { type: 'boolean', description: 'Preview impact without executing on editor (default true)' },
        expectedVersion: { type: 'number', description: 'Optimistic snapshotVersion lock for write safety' },
      },
      required: ['script'],
    },
  },
  {
    name: 'lceda_run_drc_erc',
    description: 'Trigger Schematic ERC & PCB DRC inside active EasyEDA Pro session and return violations.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'simulate_netlist',
    description: 'Optional external SPICE simulation bridge (requires SPICE_BIN=ngspice configured on host). Returns structured UNSUPPORTED if unconfigured.',
    inputSchema: {
      type: 'object',
      properties: {
        netlistSpice: { type: 'string', description: 'SPICE deck text' },
        analysisType: { type: 'string', description: 'op | tran | ac' },
      },
      required: ['netlistSpice'],
    },
  },
];

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }

  const reply = (result, error) => {
    const payload = error
      ? { jsonrpc: '2.0', id: req.id, error }
      : { jsonrpc: '2.0', id: req.id, result };
    process.stdout.write(JSON.stringify(payload) + '\\n');
  };

  if (req.method === 'initialize') {
    return reply({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'lceda-codesign-agent', version: '1.2.0' },
    });
  }
  if (req.method === 'tools/list') {
    return reply({ tools: TOOLS });
  }
  if (req.method === 'tools/call') {
    const { name, arguments: args = {} } = req.params || {};
    let out;
    if (name === 'lceda_capabilities') {
      const st = await runCli(['status']);
      out = {
        ok: st.ok,
        platform: process.platform,
        safeCmdLimitChars: SAFE_CMD_LIMIT,
        snapshotVersion,
        spiceBridgeConfigured: Boolean(SPICE_BIN),
        editorReady: st.ok,
        statusDetail: st.stdout || st.error,
      };
    } else if (name === 'lceda_status') {
      out = await runCli(['status']);
    } else if (name === 'lceda_doc_api') {
      out = await runCli(['doc', 'api', String(args.keyword || '')]);
    } else if (name === 'lceda_exec') {
      const script = String(args.script || '');
      const dryRun = args.dry_run !== false;
      if (dryRun) {
        out = {
          ok: true,
          dryRun: true,
          snapshotVersion,
          scriptLength: script.length,
          withinLimit: script.length <= SAFE_CMD_LIMIT,
          preview: script,
          message: 'Dry-run preview only. Pass dry_run=false and expectedVersion to execute write.',
        };
      } else if (args.expectedVersion !== undefined && Number(args.expectedVersion) !== snapshotVersion) {
        out = {
          ok: false,
          errorCode: 'STATE_CONFLICT',
          error: \`Snapshot version mismatch: expected \${args.expectedVersion}, current is \${snapshotVersion}\`,
        };
      } else {
        out = await runCli(['exec', script]);
        if (out.ok) {
          snapshotVersion += 1;
          out.snapshotVersion = snapshotVersion;
        }
      }
    } else if (name === 'lceda_run_drc_erc') {
      out = await runCli(['exec', 'return { erc: await eda.sch_Drc?.check?.(), drc: await eda.pcb_Drc?.check?.() }']);
    } else if (name === 'simulate_netlist') {
      if (!SPICE_BIN) {
        out = {
          ok: false,
          errorCode: 'UNSUPPORTED',
          error: 'No external SPICE binary configured (set SPICE_BIN=ngspice). EasyEDA Pro does not include built-in simulation.',
        };
      } else {
        out = {
          ok: false,
          errorCode: 'UNSUPPORTED',
          error: 'SPICE runner configured; pipe netlist deck to ' + SPICE_BIN + ' in batch mode.',
        };
      }
    } else {
      return reply(null, { code: -32601, message: 'Unknown tool: ' + name });
    }
    return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
  }
});
`;

  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        'lceda-codesign-agent': {
          command: 'node',
          args: ['./mcp-server.mjs'],
          env: {
            LCEDA_CLI_BIN: 'easyeda-pro',
          },
        },
      },
    },
    null,
    2
  );

  const cliCheatsheetMd = `# 嘉立创EDA专业版官方 CLI 速查手册 (prodocs.lceda.cn/cn/api/guide/cli.html)

## 1. 检查运行状态与会话
\`\`\`bash
easyeda-pro status
\`\`\`

## 2. 查询官方扩展 API 与文件格式规范
\`\`\`bash
easyeda-pro doc api
easyeda-pro doc api sch_PrimitiveComponent
easyeda-pro doc api pcb_PrimitiveTrack
easyeda-pro doc format
\`\`\`

## 3. 在运行中的编辑器内执行 JS 脚本 (返回标准 JSON)
\`\`\`bash
# 获取当前编辑器版本与工程信息
easyeda-pro exec "return eda.sys_Environment.getEditorCurrentVersion()"

# 导出当前原理图器件与网络表摘要
easyeda-pro exec "const comps = await eda.sch_PrimitiveComponent.getAll(); return comps.map(c => ({ d: c.designator, v: c.value, fp: c.footprint }))"

# 执行 PCB DRC 并读取违例数量
easyeda-pro exec "return await eda.pcb_Drc.check()"
\`\`\`
`;

  const localBridgeJs = `#!/usr/bin/env node
/**
 * Local HTTP Bridge & State Coordinator for LCEDA Co-Design Web Workbench
 * Run locally: node local-bridge.mjs
 * Exposes http://127.0.0.1:${bridgePort} with Private Network Access headers,
 * capability probing, CLI auto-discovery, and snapshot versioning.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT || ${bridgePort});
const SAFE_CMD_LIMIT = process.platform === 'win32' ? 7000 : 32000;
let snapshotVersion = 1;
let writeBusy = false;

function resolveCliBin() {
  if (process.env.LCEDA_CLI_BIN) return process.env.LCEDA_CLI_BIN;
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\\\Program Files\\\\EasyEDA Pro\\\\easyeda-pro.exe',
          'D:\\\\Program Files\\\\EasyEDA Pro\\\\easyeda-pro.exe',
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'EasyEDA Pro', 'easyeda-pro.exe'),
        ]
      : process.platform === 'darwin'
      ? ['/Applications/EasyEDA Pro.app/Contents/MacOS/EasyEDA Pro']
      : ['/usr/bin/easyeda-pro', '/opt/easyeda-pro/easyeda-pro'];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return 'easyeda-pro';
}

const CLI_BIN = resolveCliBin();

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Access-Control-Request-Private-Network');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if ((req.url === '/health' || req.url === '/capabilities') && req.method === 'GET') {
    try {
      const { stdout } = await execFileAsync(CLI_BIN, ['status'], { timeout: 8000 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          connected: true,
          cliBin: CLI_BIN,
          platform: process.platform,
          safeCmdLimitChars: SAFE_CMD_LIMIT,
          snapshotVersion,
          writeLocked: writeBusy,
          status: stdout.trim(),
        })
      );
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          connected: false,
          cliBin: CLI_BIN,
          platform: process.platform,
          safeCmdLimitChars: SAFE_CMD_LIMIT,
          snapshotVersion,
          errorCode: 'NOT_READY',
          error: e.message,
          hint: '请确认已在桌面端打开嘉立创EDA专业版工程并开启 CLI，若未加入 PATH 请设置环境变量 LCEDA_CLI_BIN=你的easyeda-pro可执行文件路径',
        })
      );
    }
  }

  if (req.url === '/exec' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      if (writeBusy) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, errorCode: 'STATE_CONFLICT', error: 'Bridge write lock busy.' }));
      }
      try {
        const { args = [], dryRun = false, expectedVersion } = JSON.parse(body || '{}');
        if (expectedVersion !== undefined && Number(expectedVersion) !== snapshotVersion) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          return res.end(
            JSON.stringify({
              ok: false,
              errorCode: 'STATE_CONFLICT',
              error: \`Expected snapshotVersion \${expectedVersion}, current is \${snapshotVersion}\`,
              snapshotVersion,
            })
          );
        }
        const joinedLen = args.join(' ').length;
        if (joinedLen > SAFE_CMD_LIMIT) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(
            JSON.stringify({
              ok: false,
              errorCode: 'LIMIT_EXCEEDED',
              error: \`CLI command (\${joinedLen} chars) exceeds limit (\${SAFE_CMD_LIMIT}).\`,
            })
          );
        }
        if (dryRun) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, dryRun: true, snapshotVersion, args }));
        }
        writeBusy = true;
        const { stdout, stderr } = await execFileAsync(CLI_BIN, args, { timeout: 20000 });
        snapshotVersion += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, snapshotVersion, stdout, stderr }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, errorCode: 'NOT_READY', error: e.message }));
      } finally {
        writeBusy = false;
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(\`[LCEDA Bridge] Listening at http://127.0.0.1:\${PORT} (CLI: \${CLI_BIN})\`);
});
`;

  const subagentApiDoc = `# 子 Agent (Sub-Agent) 与专属 Skill 调用指南

本系统支持两种生产集成架构，并支持透传用户定制的 \`customSkill\` 规则包：
1. **外接大模型独立运行**：服务端内置 Gemini Function-Calling 编排循环（/api/agent/run）。
2. **作为子 Agent / 工具服务由其他主 Agent 调用**（Claude Code、Cursor、Dify、LangGraph、OpenClaw 等）：

## 方式 A：HTTP Sub-Agent 接口（远程或跨框架主 Agent 编排）
- **能力清单探测**：\`GET /api/v1/agent-card\`
- **编译专属硬件 Skill**：\`POST /api/skills/compile\`
- **子 Agent 任务委托**（可附带 \`customSkill\`）：\`POST /api/v1/subagent/invoke\`
\`\`\`bash
curl -X POST http://localhost:3000/api/v1/subagent/invoke \\
  -H "Content-Type: application/json" \\
  -d '{
    "task": "基于已附带工程与专属 Skill 执行 ERC/DRC 协同审查并生成修复脚本",
    "project": { "...": "EdaProject JSON" },
    "customSkill": { "...": "CustomSkillProfile JSON (可选)" }
  }'
\`\`\`
- **纯确定性规则引擎接口**（零大模型耗时）：\`POST /api/v1/tools/audit\`
- **多模态 Datasheet 解析接口**：\`POST /api/datasheet/parse\`

## 方式 B：本地 MCP Server（stdio 协议直接挂载至主 Agent）
使用本压缩包内的 \`mcp.json\` 与 \`mcp-server.mjs\`，配合已定制导出的 \`SKILL.md\` 和 \`references/hardware-context.json\`，主 Agent 可精准理解目标板卡约束并直驱 \`easyeda-pro\` CLI。
`;

  return {
    skillMd,
    hardwareContextJson,
    mcpServerJs,
    mcpConfigJson,
    cliCheatsheetMd,
    localBridgeJs,
    subagentApiDoc,
  };
}

export async function downloadAgentSkillZip(
  bridgePort = 49731,
  customSkill?: CustomSkillProfile | null,
  project?: EdaProject | null
): Promise<Blob> {
  const files = buildAgentSkillFiles(bridgePort, customSkill, project);
  const zip = new JSZip();
  zip.file('SKILL.md', files.skillMd);
  zip.file('references/hardware-context.json', files.hardwareContextJson);
  zip.file('mcp-server.mjs', files.mcpServerJs);
  zip.file('mcp.json', files.mcpConfigJson);
  zip.file('local-bridge.mjs', files.localBridgeJs);
  zip.file('SUBAGENT_API.md', files.subagentApiDoc);
  zip.file('references/lceda-pro-cli-cheatsheet.md', files.cliCheatsheetMd);
  return zip.generateAsync({ type: 'blob' });
}


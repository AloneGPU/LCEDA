// Shared offline CLI / stdio MCP entry. Does not contact LCEDA or LCSC.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { planFromExport } from '../server/procurement.mjs';

const tool = {
  name: 'lceda_plan_restock',
  description: '离线核算同一批 BOM 与 PnP。按用户确认的 byRef 合并料号再扣库存。缺映射时先解决 unresolved。只核数量，不确认兼容性，不上传或下单。经用户同意后仅用 quoteItems 向商城询价。',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false,
    required: ['exportFolder', 'boards', 'inventory'],
    properties: {
      exportFolder: { type: 'string', description: 'data/exports 的直接子目录名，含 BOM_Verified.csv 和 PnP_Verified' },
      boards: { type: 'integer', minimum: 1 },
      spares: { type: 'integer', minimum: 0, default: 0 },
      inventory: { type: 'object', description: '按大写 C 码列出当前可用库存，未列出的按零，空对象表示无库存',
        additionalProperties: { type: 'integer', minimum: 0 } },
      byRef: { type: 'object', description: '经确认的位号到标准 C 码映射，例如 LED6 对应 C99771',
        additionalProperties: { type: 'string', pattern: '^C[1-9][0-9]*$' } },
      exclude: { type: 'array', uniqueItems: true, items: { type: 'string' }, description: '明确排除的位号，例如单独备料的安装件' },
    },
  },
};

async function serve() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  for await (const line of input) {
    if (!line.trim()) continue;
    let request;
    try { request = JSON.parse(line); }
    catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      send({ id: null, error: { code: -32600, message: 'Invalid request' } }); continue;
    }
    const { id, method, params } = request;
    if (id === undefined) continue;
    const reply = result => send({ id, result });
    if (method === 'initialize') {
      const supported = ['2024-11-05', '2025-03-26', '2025-06-18'];
      reply({ protocolVersion: supported.includes(params?.protocolVersion) ? params.protocolVersion : supported.at(-1),
        capabilities: { tools: {} }, serverInfo: { name: 'lceda-procurement', version: '1.0.0' } });
    } else if (method === 'ping') reply({});
    else if (method === 'tools/list') reply({ tools: [tool] });
    else if (method === 'tools/call' && params?.name === tool.name) {
      try {
        const plan = await planFromExport(params.arguments);
        reply({ content: [{ type: 'text', text: JSON.stringify(plan) }] });
      } catch (error) {
        reply({ isError: true, content: [{ type: 'text', text: error.message }] });
      }
    } else send({ id, error: { code: method === 'tools/call' ? -32602 : -32601, message: 'Unknown tool or method' } });
  }
}

async function config() {
  const base = new URL('../', import.meta.url);
  const result = JSON.parse(await readFile(new URL('mcp.json', base), 'utf8'));
  const servers = result.mcpServers;
  for (const key of ['lceda-codesign-agent', 'lceda-procurement']) {
    const local = servers[key];
    local.args[0] = fileURLToPath(new URL(local.args[0], base));
  }
  if (process.env.LCEDA_SERVER_URL) servers['lceda-codesign-agent'].env.LCEDA_SERVER_URL = process.env.LCEDA_SERVER_URL;
  servers['lcsc-agent'] = { type: 'http', url: 'https://agent.szlcsc.com/mcp', timeout: 60000 };
  return result;
}

const mode = process.argv[2];
if (mode === '--stdio') await serve();
else {
  try {
    if (!mode) throw new Error('用法: node scripts/collect-procurement.mjs <plan.json> | --stdio | --config');
    const output = mode === '--config' ? await config()
      : await planFromExport(JSON.parse((await readFile(mode, 'utf8')).replace(/^\uFEFF/, '')));
    console.log(JSON.stringify(output, null, 2));
    if (output.status === 'needs_mapping') process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

# 作为子 Agent 接入（方案 A：MCP + 确定性 HTTP，零密钥）

> 适用对象：Cursor / Claude Code / Codex / Dify / LangGraph / 自建主 Agent。
> 本机零模型密钥即可使用；推理由外部主 Agent 的模型负责。
> 设计原则：外部模型负责「听懂需求、决定调哪个工具」，本服务负责「读得准、算得准、写得安全」。

## 0. 前置检查

1. 服务已启动并监听 3102：

   ```powershell
   Invoke-WebRequest -Uri http://127.0.0.1:3102/api/health -UseBasicParsing
   # => 200 {"ok":true,"service":"lceda-codesign-agent","version":"3.0.0","rules":50}
   ```

   启动命令（在 `E:\LCEDA-main\LCEDA-main`）：

   ```powershell
   $env:PORT='3102'; npx tsx server.ts
   ```

2. 能力自检（可随时重跑）：

   ```powershell
   cd E:\LCEDA-main\LCEDA-main
   npm run verify:mcp
   # => MCP STDIO E2E PASSED { toolCount: 31, rules: 50, stagedTracks: 5, auditFindings: 3 }
   ```

## 1. 可直接粘贴的 MCP 配置

已在本仓库生成绝对路径版本：[`mcp.client.json`](../mcp.client.json)。把它合并进主 Agent 的 MCP 配置即可（Cursor / Claude Desktop 等使用 `mcpServers` JSON）：

```json
{
  "mcpServers": {
    "lceda-codesign-agent": {
      "command": "node",
      "args": ["E:\\LCEDA-main\\LCEDA-main\\mcp\\lceda-mcp-server.mjs"],
      "env": {
        "LCEDA_CLI_BIN": "",
        "LCEDA_SERVER_URL": "http://127.0.0.1:3102"
      }
    }
  }
}
```

说明：仓库根目录已有相对路径版 [`mcp.json`](../mcp.json)；若客户端启动时工作目录不固定，请用 `mcp.client.json` 的绝对路径版。

Claude Code 可以用 CLI 挂载（等价写法）：

```bash
claude mcp add --transport stdio lceda-codesign-agent -- node "E:/LCEDA-main/LCEDA-main/mcp/lceda-mcp-server.mjs"
# 并确保其环境变量 LCEDA_SERVER_URL=http://127.0.0.1:3102
```

其他使用 TOML/图形化界面的客户端，按同一组字段填：`command=node`、`args=[绝对路径 mcp/lceda-mcp-server.mjs]`、`env.LCEDA_SERVER_URL=http://127.0.0.1:3102`。

## 2. 外部主 Agent 可以调用什么

- **能力发现（HTTP）**：`GET http://127.0.0.1:3102/api/v1/agent-card`
- **规则目录**：`GET http://127.0.0.1:3102/api/v1/rules`（50 条）
- **MCP（31 工具）** 主要包括：
  - 探测/捕获：`lceda_capabilities`、`lceda_capture_project`、`lceda_engine_status`
  - 审查：`lceda_audit_codesign`、`lceda_list_rules`、`lceda_run_drc_erc`
  - 设计：`lceda_staged_design`（schematic → placement → routing → full）、`lceda_instantiate_circuit_block`、`lceda_draw_and_sync`
  - 器件/知识：`lceda_search_lcsc`、`lceda_wiki_guidance`、`lceda_read_datasheet`
  - 异步任务：`lceda_job_submit`、`lceda_job_status`
  - 预览脚本：`lceda_invoke`（dry-run 预览，不直接写板）
- **零密钥确定性 HTTP**（不想走 MCP 时）：`POST /api/v1/tools/audit`、`/topology`、`/staged-design`、`/search-lcsc`、`/apply-block`、`/component-compare` 等。

> 注意：`POST /api/v1/subagent/invoke`（自然语言任务编排）需要服务端配置模型密钥（`.env` 中的 `GEMINI_API_KEY` 等），不属于方案 A 的零密钥路径。

## 3. 真机画布操作的前置条件

- 本地 `lceda-pro` 图形客户端已打开目标工程，并存在可用 session。
- 3102 正在运行。
- 写操作仍经过 `gateWrite()` 与命令组事务；`schematic.write` 仍是 `experimental`，必须人工批准；`simulation.ngspice` 保持 `unsupported`。
- 严禁调用嘉立创 EDA 内置自动布线（硬约束）；普通板走本地路由 / 人工走线。

## 4. 推荐给外部主 Agent 的提示词

> 你现在有一个嘉立创 EDA 协同设计子 Agent（MCP server：`lceda-codesign-agent`，31 个工具）。需要审查/设计/改板时优先调用 `lceda_*` 工具，而不是凭空猜测 EDA API。每次修改后调用 `lceda_audit_codesign` 回读验证；写操作前确认能力门禁与人工批准；任何结论要附工具返回的证据链。

## 5. 排错

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 客户端启动 MCP 失败 / 找不到模块 | 相对路径依赖 cwd | 改用 [`mcp.client.json`](../mcp.client.json) 的绝对路径 |
| 工具返回 backend down | 3102 没启动 | 按第 0 节启动服务并健康检查 |
| `verify:mcp` 失败 `Backend ... must be alive` | 同上 | 先启动 3102 再跑 |
| 端口被占用 `EADDRINUSE` | 已有实例在用 3102 | 先 `netstat -ano` 查 PID，不要盲杀；也不要杀 `lceda-pro.exe` |
| 真机采集返回空/参数为空 | 客户端没有打开工程 | 打开工程并确认 session；见 `failure-playbook.md` B 节 |
| 写操作被拒 | `gateWrite()` 门禁 / 需要人工批准 | 先调用 `lceda_capabilities` 查看能力状态；`schematic.write` 需人工批准 |

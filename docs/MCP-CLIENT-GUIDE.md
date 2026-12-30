# 作为子 Agent 接入（方案 A：MCP + 确定性 HTTP，零密钥）

> 适用对象：Cursor / Claude Code / Codex / Dify / LangGraph / 自建主 Agent。
> 本机零模型密钥即可使用；推理由外部主 Agent 的模型负责。
> 设计原则：外部模型负责「听懂需求、决定调哪个工具」，本服务负责「读得准、算得准、写得安全」。

## 0. 前置检查

需从 BOM 核算缺口或接入立创商城时，请使用[备料与询价指南](LCSC-PROCUREMENT.md)。设计服务、离线核算和需要 OAuth 的商城服务各自独立。

1. 服务已启动并监听 3102：

   ```powershell
   Invoke-WebRequest -Uri http://127.0.0.1:3102/api/health -UseBasicParsing
   # => 200 {"ok":true,"service":"lceda-codesign-agent","version":"3.0.0","rules":62}
   ```

   启动命令（在 `E:\LCEDA-main\LCEDA-main`）：

   ```powershell
   $env:PORT='3102'; npx tsx server.ts
   ```

2. 能力自检（可随时重跑）：

   ```powershell
   cd E:\LCEDA-main\LCEDA-main
   npm run verify:mcp
   # => MCP STDIO E2E PASSED { toolCount: 35, coreToolCount: 17, rules: 62, stagedTracks: 5, auditFindings: 3 }
   ```

## 1. 可直接粘贴的 MCP 配置（支持 `core` / `full` 双档）

- **`LCEDA_MCP_PROFILE=core`（17 个高阶工程与自进化工具，推荐与嘉立创官方 CLI/MCP 并行使用）**：剔除与官方 CLI/MCP 重叠的底层透传包装（`lceda_cli` / `lceda_session` / `lceda_doc_api` / `lceda_invoke` 等），节省约 50% 工具上下文 Token，专注 62 条审查（含 5 条原理图视觉/几何确定性审计）、自适应 Bento 拓扑原理图、高清原理图视觉自检（`lceda_export_schematic_preview`）、A\* 路由、阻抗/IPC-2221 计算、差分/丝印约束与 `.epro/.eprj3` 自进化学习。
- **`LCEDA_MCP_PROFILE=full`（默认，35 工具单入口开箱即用）**：当宿主只挂载本 MCP Server、未单独接入官方 MCP 时使用。亦可通过 CLI 参数 `--profile=core` / `--profile=full` 覆盖环境变量。

支持 `mcpServers` JSON 的宿主可合并下面的配置。其他宿主请按对应的配置格式填写。相对路径版见根目录 [`mcp.json`](../mcp.json)。

```json
{
  "mcpServers": {
    "lceda-codesign-agent": {
      "command": "node",
      "args": ["E:\\LCEDA-main\\LCEDA-main\\mcp\\lceda-mcp-server.mjs"],
      "env": {
        "LCEDA_CLI_BIN": "",
        "LCEDA_SERVER_URL": "http://127.0.0.1:3102",
        "LCEDA_MCP_PROFILE": "core"
      }
    }
  }
}
```

说明：仓库根目录已提供相对路径版 [`mcp.json`](../mcp.json)；若客户端启动时工作目录不固定，请直接复制上方绝对路径片段。

Claude Code 可以用 CLI 挂载（等价写法）：

```bash
claude mcp add --transport stdio lceda-codesign-agent -- node "E:/LCEDA-main/LCEDA-main/mcp/lceda-mcp-server.mjs"
# 并确保其环境变量 LCEDA_SERVER_URL=http://127.0.0.1:3102
```

其他使用 TOML/图形化界面的客户端，按同一组字段填：`command=node`、`args=[绝对路径 mcp/lceda-mcp-server.mjs]`、`env.LCEDA_SERVER_URL=http://127.0.0.1:3102`。

## 2. 外部主 Agent 可以调用什么

- **能力发现（HTTP）**：`GET http://127.0.0.1:3102/api/v1/agent-card`
- **规则目录**：`GET http://127.0.0.1:3102/api/v1/rules`（62 条）
- **MCP（`core` 17 工具 / `full` 35 工具）** 主要包括：
  - 探测/捕获：`lceda_capabilities`、`lceda_capture_project`、`lceda_engine_status`
  - 审查与视觉质检：`lceda_audit_codesign`、`lceda_list_rules`（62 条，含 5 条原理图视觉/几何规则与嘉立创初级认证 100 分制评分卡）、`lceda_run_drc_erc`、**`lceda_export_schematic_preview`**（一键导出高清原理图 PNG 与视觉质检清单）
  - 设计与约束：`lceda_staged_design`（schematic → placement → routing → full）、`lceda_instantiate_circuit_block`、`lceda_draw_and_sync`、`lceda_manage_pcb_constraints`（原生差分对/等长组/丝印避让/泪滴/四层内电层）
  - 器件/计算/知识：`lceda_search_lcsc`、`lceda_calc_circuit`（含微带/带状线差分阻抗反算与 IPC-2221 载流线宽）、`lceda_wiki_guidance`、`lceda_read_datasheet`
  - **自进化学习**：`lceda_learn_epro`（支持 `.epro` 压缩包与 `.eprj3` 散列目录持续蒸馏原理图/PCB/子电路模板/料号规则）、`lceda_get_learned_patterns`（读取进化先验与黄金料号库）
  - 异步任务：`lceda_job_submit`、`lceda_job_status`
  - 预览脚本：`lceda_invoke`（dry-run 预览，不直接写板）
- **零密钥确定性 HTTP**（不想走 MCP 时）：`POST /api/v1/tools/audit`、`/topology`、`/staged-design`、`/search-lcsc`、`/apply-block`、`/component-compare`、**`POST /api/v1/learn/epro`**、**`GET /api/v1/learn/library`**、**`GET /api/v1/extensions`**（预留不定时更新导入槽位）。

> 注意：`POST /api/v1/subagent/invoke`（自然语言任务编排）需要服务端配置模型密钥（`.env` 中的 `GEMINI_API_KEY` 等），不属于方案 A 的零密钥路径。

## 3. 真机画布操作的前置条件

- 本地 `lceda-pro` 图形客户端已打开目标工程，并存在可用 session。
- 3102 正在运行。
- 写操作仍经过 `gateWrite()` 与命令组事务；`schematic.write` 仍是 `experimental`，必须人工批准；`simulation.ngspice` 保持 `unsupported`。
- 严禁调用嘉立创 EDA 内置自动布线（硬约束）；普通板走本地路由 / 人工走线。

## 4. 推荐给外部主 Agent 的提示词

> 你现在有一个嘉立创 EDA 协同设计子 Agent（MCP server：`lceda-codesign-agent`，支持 `core` 17 高阶工具与 `full` 35 全量工具）。需要审查/设计/改板时优先调用 `lceda_*` 工具，而不是凭空猜测 EDA API；画完原理图后必须调用 `lceda_audit_codesign` + `lceda_export_schematic_preview` 完成视觉与几何自检；收到新的优秀 `.epro`/`.eprj3` 工程时可调用 `lceda_learn_epro` 持续学习进化规则。每次修改后调用 `lceda_audit_codesign` 回读验证；写操作前确认能力门禁与人工批准；任何结论要附工具返回的证据链。

## 5. 排错

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 客户端启动 MCP 失败 / 找不到模块 | 相对路径依赖 cwd | 复制第 1 节的绝对路径 JSON 配置 |
| 工具返回 backend down | 3102 没启动 | 按第 0 节启动服务并健康检查 |
| `verify:mcp` 失败 `Backend ... must be alive` | 同上 | 先启动 3102 再跑 |
| 端口被占用 `EADDRINUSE` | 已有实例在用 3102 | 先 `netstat -ano` 查 PID，不要盲杀；也不要杀 `lceda-pro.exe` |
| 真机采集返回空/参数为空 | 客户端没有打开工程 | 打开工程并确认 session；见 `failure-playbook.md` B 节 |
| 写操作被拒 | `gateWrite()` 门禁 / 需要人工批准 | 先调用 `lceda_capabilities` 查看能力状态；`schematic.write` 需人工批准 |

# LCEDA Co-Design Agent

> 架在嘉立创 EDA 专业版（JLCEDA Pro）官方 `lceda-pro` CLI 之上的**硬件工程编译层、协同审查引擎与 `.epro / .eprj3` 自进化子 Agent**。
>
> **不重写官方驱动，只做上层工程智能**：100% 复用官方 CLI 落盘，解决大模型直接操作底层 EDA API 时原理图散乱、坐标重叠、走线短路、选型幻觉与无 DRC 闭环的核心痛点。

---

## 核心能力

| 模块 | 能力摘要 |
| :--- | :--- |
| **确定性画板引擎** | A4 Bento-Grid 分区原理图排版 + 防碰撞 PCB 布局 + 本地 **A\* 45° 避障自动布线**（硬约束禁用官方内置自动布线） |
| **62 条在线规则协同审查 + 考试评分卡** | 覆盖 ERC、Datasheet、原理图↔PCB 协同、高速 SI（4 层叠层 / 差分对 / USB·UART 禁换层）、DFM（单网 ≤2 过孔 / 线宽不超焊盘 / 丝印规范）与原生 DRC，内置嘉立创初级认证 100 分制评分卡与命令组可回滚修复 |
| **工程计算与原生约束** | 微带/带状线/差分阻抗二分反算（50/90/100Ω）、IPC-2221 载流线宽、晶振负载电容，以及原生差分对、等长组、丝印自动避让、泪滴与四层内电层脚本 |
| **`.epro / .eprj3` 自进化学习** | 支持上传或本地导入真实嘉立创工程（打包 `.epro` 与解包 `.eprj3` 目录），自动蒸馏布局/布线/过孔/禁铜/丝印先验、可复用子电路模板与实测黄金 LCSC 料号库 |
| **多形态接入** | **Web 工作台**（5 大主视图：协同工作台 / 深度审查 / 工程学习 / 芯片手册 / Skill 与接入）、**零密钥确定性 HTTP API**、**双档 stdio MCP Server** 与可导出 **Skill ZIP** |

---

## 系统分层

```text
外部主 Agent (Cursor / Claude / Antigravity / DeepSeek)     浏览器工作台 (React 19 + Vite 8)
                    │  stdio MCP (core 16 / full 34)                     │  HTTP /api/*
                    └───────────────────────┬────────────────────────────┘
                                            ▼
          Node 工程引擎 (Express + TypeScript · server.ts / server/routes/ / src/engine/)
          ├─ 画板与计算：Bento 原理图 · A* 路由 · 阻抗/IPC-2221 · 差分/等长/丝印约束
          ├─ 审查与自进化：在线 62 条规则，离线镜像 57 条 · 100分制认证评分卡 · JLCEDA Wiki 知识库 · .epro/.eprj3 学习引擎
          └─ 唯一安全出口：lcedaExecutor (串行锁 + 文件锁 + beginCommandGroup 事务回滚)
                                            │
                                            ▼
                   嘉立创官方 lceda-pro CLI  ⇄  嘉立创 EDA 专业版客户端
```

---

## 快速开始

### 前置条件

- **Node.js ≥ 20**
- **嘉立创 EDA 专业版（≥ 4.1.93）** 已安装并打开，`lceda-pro doctor` 返回 `connected: true`

### 安装与启动

```bash
npm install
PORT=3102 npm run dev        # 启动服务与 Web 工作台：http://127.0.0.1:3102
```

> Windows PowerShell：`set PORT=3102` 或 `$env:PORT='3102'; npm run dev`。请勿用 `&` 后台化，避免子进程 stdio 断开。

### 常用命令

```bash
npm run lint                 # TypeScript 类型检查
npm run verify:all           # 核心 + CLI + 53 规则引擎 + 60 项官方 API + 基准板回归
npm run verify:mcp           # stdio MCP 双档（full 34 + core 16）端到端测试
npm run learn:epro -- <路径> # 导入 .epro 文件或 .eprj3 目录并进化知识库
npm run build                # Vite 生产构建
```

---

## 作为子 Agent 接入（MCP 双档配置）

本地备料与商城询价见[立创商城接入与核算](docs/LCSC-PROCUREMENT.md)。本地工具可核对 BOM、贴装表与到货库存，生成逐料号补购清单。点击 Web 工作台顶部「立创商城」可登录并查询价格和库存。

`mcp/lceda-mcp-server.mjs` 零外部依赖，通过 `LCEDA_MCP_PROFILE`（或 `--profile=core|full`）提供两档模式：

- **`core`** 提供 17 个高阶工具，适合与官方 CLI/MCP 并行使用。
- **`full`** 默认提供 35 个设计工具，包含异步制造导出。独立的备料和商城服务另计。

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

> 详细接入、零密钥确定性 HTTP 路由与排错见 [`docs/MCP-CLIENT-GUIDE.md`](docs/MCP-CLIENT-GUIDE.md)。

---

## 目录速览

```text
LCEDA-main/
├── server.ts                    # Express 主服务入口（AI 协同、CLI 桥接、工程计算与约束路由）
├── server/routes/               # 模块化路由（learning.ts 自学习 · jobsAndExport.ts 异步任务与导出）
├── mcp/                         # 零依赖 stdio MCP Server（core 17 / full 35 工具）
├── src/
│   ├── engine/                  # 执行引擎、文件锁、快照、规则注册表、修复闭环、M1-M4 状态机
│   ├── lib/                     # 53 条审查、A* 路由、Bento 原理图、阻抗/IPC-2221、.epro/.eprj3 学习器、官方 API 目录
│   ├── hooks/                   # 前端状态与本地会话记忆（useChatMemory.ts）
│   └── components/              # 5 标签页工作台（双视图画布、深度审查、工程学习、芯片手册、Skill 与接入）
├── references/                  # JLCEDA Wiki 规范与自动进化的 lceda-learned-patterns.md
├── data/                        # learned-patterns.json（持久化进化先验与黄金料号库）
├── scripts/                     # 全套回归校验、MCP E2E、基准板与学习脚本
├── SKILL.md                     # Agent Skill 规范入口
└── docs/                        # MCP 接入指南与历史详细说明书归档
```

---

## 三条工程铁律

1. **严禁调用嘉立创内置自动布线**：所有走线必须经本地 A\* 45° 引擎计算并经 DRC 复核，或交由人工布线。
2. **禁止强杀 `lceda-pro.exe`**：所有写回均经 `lcedaExecutor` 串行锁与 `beginCommandGroup` 事务保护，失败自动回滚。
3. **证据优先、不猜几何**：坐标、网络、叠层与规则均从真实工程采集或确定性算法计算得出；未知 API 如实标注，不编造签名。

---

## 延伸文档

- Agent Skill 规范：[`SKILL.md`](SKILL.md)
- 外部主 Agent（MCP / 零密钥 HTTP）接入指南：[`docs/MCP-CLIENT-GUIDE.md`](docs/MCP-CLIENT-GUIDE.md)
- 历史完整技术与实测档案：[`docs/ARCHIVE-readme-2026-12-16.md`](docs/ARCHIVE-readme-2026-12-16.md)

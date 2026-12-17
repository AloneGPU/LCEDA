# LCEDA Co-Design Agent · 系统说明书

> 把嘉立创 EDA 专业版（JLCEDA Pro / EasyEDA Pro）变成**可被 AI 调用、可被脚本驱动、可精确回写**的协同设计工作台。
>
> 版本 `3.0.0` · 最后更新 `2026-12-16` · 适配 EDA 客户端 `4.1.128.eafc08c8`（V4.1.126 为 12-11 实测基线，当前口径见 15.18）

---

## 目录

1. [这是什么](#1-这是什么)
2. [核心能力](#2-核心能力)
3. [系统架构](#3-系统架构)
4. [技术栈](#4-技术栈)
5. [目录结构](#5-目录结构)
6. [快速开始](#6-快速开始)
7. [必须先理解的三件事](#7-必须先理解的三件事)
8. [功能详解](#8-功能详解)
9. [HTTP API 参考](#9-http-api-参考)
10. [MCP 工具](#10-mcp-工具)
11. [审查规则目录](#11-审查规则目录)
12. [实测数据](#12-实测数据)
13. [已知限制](#13-已知限制)
14. [排错手册](#14-排错手册)

---

## 1. 这是什么

一个本地运行的 Node 服务 + React 工作台，架在嘉立创 EDA 专业版之上。它做三件事：

| 它做什么 | 怎么做的 | 为什么可信 |
|---|---|---|
| **读懂你的真实工程** | 通过官方 CLI 从编辑器里抓取器件、网络、走线、铺铜、规则、叠层 | 数据来自 `lceda-pro` 官方接口，不是重绘、不是猜测 |
| **找出真实问题** | 官方 DRC + 自研 ERC/DFM/SI 规则联合审查 | 每条问题带证据链和官方坐标 |
| **精确改回去** | 官方 `invoke` 在编辑器命令空间执行，包在命令组里可撤销 | 改前记录原值，失败自动回滚 |

**关键区别**：市面上多数「AI 看原理图」工具是把图纸截图丢给模型猜。这个项目**不猜几何**——所有坐标、网络、规则都从 EDA 内核读出来，审查结论可回溯到具体 API 调用。

---

## 2. 核心能力

| 能力 | 入口 | 状态 |
|---|---|---|
| 官方 API 全量目录（893 方法 / 118 类 / 714 类型） | `/api/official/catalog` · 「官方 API」标签页 | ✅ 已实测 |
| 中文检索 + 官方参数校验 + 调用代码生成 | `/api/official/call` | ✅ 已实测 |
| 官方 DRC 精确违规 + 坐标 + 图元 ID | `pcb_Drc.checkDetailed()` | ✅ 已实测 |
| 图元级定位（选中 / 高亮 / 跳转画布） | `/api/official/locate` | ✅ 已实测 |
| 官方设计规则联合审查（间距矩阵 / 线宽 / 过孔 / 叠层） | `/api/v1/rules` | ✅ 已实测 |
| 50 条 ERC/DRC/DFM/SI 规则审查 | `runCoDesignAudit` | ✅ 已实测 |
| 双向写回（改线宽 / 建删铺铜 / 重建铜区） | `/api/live/apply` · `/api/official/repair/apply` | ⚠️ 改线宽已在真实网络验证（写入+撤销）；铺铜增删仍待真机验证 |
| Datasheet 多模态解析 → 约束规则 | `/api/datasheet/parse` | ✅ |
| 7 个验证过的电路块一键落图 | `/api/v1/tools/apply-block` | ✅ |
| 导出 Skill / MCP 包给外部 Agent 用 | `/api/skills/compile` | ✅ |

---

## 3. 系统架构

```
┌──────────────────────────────────────────────────────────────┐
│  浏览器工作台 (React 19 + Vite 8 + Tailwind 4)                │
│                                                              │
│  画布 │ 审查报告 │ Datasheet │ Skill 定制 │ 官方API │ CLI/MCP │
└──────────────────────────┬───────────────────────────────────┘
                           │ HTTP (同源 /api/*)
┌──────────────────────────▼───────────────────────────────────┐
│  Node 服务 (Express 4, server.ts · 2692 行 · 40+ 路由)         │
│                                                              │
│  ┌─────────────┬──────────────┬───────────────────────────┐  │
│  │ 采集层       │ 分析层        │ 执行层                     │  │
│  │ lcedaLive-   │ edaAnalyzer   │ lcedaExecutor             │  │
│  │ Capture      │ (36 规则)     │ (唯一出口，串行锁)          │  │
│  │              │ topology-     │                           │  │
│  │ 官方目录      │ Analyzer      │ officialLocator           │  │
│  │ officialApi- │ circuitBlocks │ officialRepair            │  │
│  │ Catalog      │               │ lcedaApply (写操作脚本)     │  │
│  └─────────────┴──────────────┴───────────────────────────┘  │
└──────────────────────────┬───────────────────────────────────┘
                           │ CLI (spawn, JSON 信封)
┌──────────────────────────▼───────────────────────────────────┐
│  lceda-pro 官方 CLI                                          │
│  doctor / open / invoke / doc api / format validate            │
└──────────────────────────┬───────────────────────────────────┘
                           │ 本地桥接 / WebSocket
┌──────────────────────────▼───────────────────────────────────┐
│  嘉立创 EDA 专业版 客户端 (4.1.128.eafc08c8)                    │
│  命令空间 eda.*  ← 119 个命名空间 / 893 个方法                  │
└──────────────────────────────────────────────────────────────┘

旁路输出：MCP Server (stdio) → 外部 Agent / Claude Desktop / Cursor
        Skill 包 (.zip) → 可移植到别的项目
        Firestore (可选) → 云端工程快照与协作
```

**一条硬规则**：所有对编辑器的写操作，只能经过 `lcedaExecutor.invokeScript()` 这一个出口。这样 dry-run、串行锁、命令组回滚、执行后验证的行为在所有调用方（HTTP API、Sub-Agent、MCP）之间保持一致。

---

## 4. 技术栈

| 层 | 选型 | 版本 |
|---|---|---|
| 前端框架 | React + TypeScript | 19.0 / 7.0 |
| 构建 | Vite | 8.3 |
| 样式 | Tailwind CSS | 4.3 |
| 图标 / 动效 | lucide-react / motion | 0.546 / 12.23 |
| 服务端 | Express | 4.21 |
| 运行时 | tsx（直接跑 `.ts`，无编译步骤） | 4.21 |
| 大模型 | `@google/genai`（Gemini） | 3.8 |
| 云同步（可选） | Firebase / Firestore | 13.4 |
| 打包 | jszip | 3.10 |

无数据库。工程数据来自 EDA 实时采集，云同步是可选旁路。

---

## 5. 目录结构

```
LCEDA-main/
├── server.ts                       # 主服务，40+ 路由，启动入口
├── index.html
├── vite.config.ts
├── SKILL.md                        # 作为 Skill 对外暴露时的描述
├── mcp.json                        # MCP 客户端配置样例
│
├── src/
│   ├── App.tsx                     # 单页应用主壳，6 个标签页
│   ├── types/eda.ts                # 全部数据模型（EdaProject / Finding / 规则档案…）
│   │
│   ├── lib/
│   │   ├── lcedaCli.ts             # 官方 CLI 命令封装 + 已验证的 eda.* 脚本库
│   │   ├── lcedaExecutor.ts        # Node 侧执行器：定位二进制、JSON 信封、串行锁、临时文件
│   │   ├── lcedaLiveCapture.ts     # 实时采集：编辑器 → EdaProject（含 netlist 解析）
│   │   ├── lcedaApply.ts           # 写操作编译：LiveEditOp → EDA 执行脚本
│   │   ├── edaAnalyzer.ts          # 审查引擎，50 条规则
│   │   ├── officialApiCatalog.ts   # 官方目录检索 / 同义词 / 参数校验 / 代码生成
│   │   ├── officialLocator.ts      # 精确定位脚本编译
│   │   ├── officialRepair.ts       # 10 类修复意图 → 可回滚计划
│   │   ├── officialApiClient.ts    # 前端调用官方 API 的客户端
│   │   ├── topologyAnalyzer.ts     # 电源轨推断、拓扑分析
│   │   ├── circuitBlocks.ts        # 7 个验证过的子电路模块
│   │   ├── skillBundleBuilder.ts   # 导出 Skill / MCP 包
│   │   ├── cloudWorkspace.ts       # Firestore 云同步（可选）
│   │   └── firebase.ts
│   │
│   ├── components/
│   │   ├── SchematicPcbCanvas.tsx  # 双视图画布（1076 行，核心 UI）
│   │   ├── AuditReportView.tsx     # 审查报告，带定位/修复按钮
│   │   ├── OfficialApiExplorer.tsx # 893 方法浏览器
│   │   ├── CliMcpBridgeView.tsx    # CLI 会话与 MCP 接入
│   │   ├── DatasheetReaderView.tsx
│   │   ├── SkillDesignerView.tsx
│   │   ├── BoardReviewView.tsx
│   │   ├── AgentPanel.tsx
│   │   └── MultiTerminalPanel.tsx
│   │
│   └── lib/officialApiCatalog.generated.json   # 官方 API 全量目录（222 KB，构建产物）
│
├── scripts/
│   ├── collect-official-api.mjs    # 采集 714 类型
│   ├── collect-class-docs.mjs      # 采集类级中文注释
│   ├── build-api-catalog.mjs       # 合成目录 JSON
│   ├── verify-core.ts              # 分析引擎自检
│   ├── verify-cli.ts               # CLI 适配层自检
│   ├── verify-capture.ts           # 采集层自检
│   ├── verify-api.ts               # HTTP 路由自检（29 类 52 调用）
│   ├── verify-official.ts          # 官方 API 层自检（60 项）
│   ├── local-bridge.mjs            # 本地桥接
│   └── diag-*.{mjs,ts}             # 诊断工具
│
├── mcp/
│   ├── lceda-mcp-server.mjs        # MCP Server（stdio JSON-RPC，零依赖）
│   ├── lceda-core.mjs
│   ├── lceda-rules.mjs
│   └── lceda-scripts.mjs
│
└── docs/
    └── ARCHIVE-readme-2026-12-09.md   # 旧版说明书存档
```

---

## 6. 快速开始

### 6.1 前置条件

| 依赖 | 说明 |
|---|---|
| Node.js | ≥ 20（用到顶层 await 与 `node:` 前缀） |
| 嘉立创 EDA 专业版 | **必须安装并登录**，版本 ≥ 4.1.93（`checkDetailed` 从此版本起提供） |
| `lceda-pro` CLI | 随 EDA 客户端安装，需在 PATH 中或通过环境变量指定 |

验证 CLI 是否可用：

```bash
lceda-pro doctor
# 期望：{"ok":true,"value":{"connected":true,"bridgeVersion":"4.1.126...","versionMatch":true}}
```

`connected: true` 表示 CLI 已连上正在运行的客户端。若为 `false`，先把 EDA 客户端打开。

### 6.2 安装与启动

```bash
npm install
npm run dev          # 默认 http://localhost:3000
```

指定端口：

```bash
PORT=3101 npx tsx server.ts
```

> **不要用 `&` 后台启动**。shell 后台化会切断子进程 stdio，导致 CLI spawn 失败、会话列表报错。要后台运行请让终端工具托管（本项目开发时即如此）。

### 6.3 自检

```bash
npm run lint              # tsc --noEmit，类型检查
npm run verify            # 核心 + CLI + 采集，三层自检
npm run verify:api        # HTTP 路由自检
npx tsx scripts/verify-official.ts   # 官方 API 层 60 项自检
npm run build             # vite build
```

当前基线：`tsc` 0 错误 · `verify-official` **60 passed / 0 failed** · `vite build` 通过。

### 6.4 可选：接入 MCP

```bash
node mcp/lceda-mcp-server.mjs        # stdio 模式
```

客户端配置（`mcp.json`）：

```json
{
  "mcpServers": {
    "lceda": {
      "command": "node",
      "args": ["mcp/lceda-mcp-server.mjs"]
    }
  }
}
```

### 6.5 环境变量

| 变量 | 必需 | 用途 |
|---|---|---|
| `GEMINI_API_KEY` | AI 功能需要 | Gemini 调用（Datasheet 多模态解析、Agent 对话） |
| `APP_URL` | 可选 | 自引用链接、OAuth 回调 |
| `PORT` | 可选 | 服务端口，默认 3000 |

---

## 7. 必须先理解的三件事

这三条会直接影响你能不能跑通，且都是踩过坑才总结出来的。

### 7.1 CLI 的 session 不等于「客户端窗口里开着的工程」

`lceda-pro session list` 返回空，不代表没打开工程。**session 只由 `lceda-pro open` 创建**：

```bash
lceda-pro open --headless true
# → {"ok":true,"value":{"sessionId":"1dc5d394-…","renderId":1,"headless":true}}
```

返回后进程会退出，但 session 仍然有效，后续 `invoke --session <id>` 可以继续用。

所以「服务端 sessionId 为空」的正确解法是主动 `open` 一次，而不是去客户端里找。

### 7.2 云端工程没有本地文件

全盘搜不到 `.eprj3` 是正常的——工程在云端。此时：

- `dmt_Project.getAllProjectsUuid()` 返回 `0`（在线模式下不适用）
- `sys_FileSystem.getProjectsPaths()` 报错「非半、全离线客户端环境无法调用本接口」

正确路径是走工作区树：

```js
const ws = await eda.dmt_Workspace.getAllWorkspacesInfo();
const tree = await eda.dmt_Workspace.getWorkspaceTree(ws[0].uuid);
// 树结构：{ teams: [ { folders: [ { projects: [...] } ] } ] }
// 工程名在 friendlyName 字段，itemType === 'Project'
await eda.dmt_Project.openProject(projectUuid);
```

### 7.3 图元的唯一标识是 `globalIndex`，不是 `uuid`

这是本项目修复过的一个静默失效 bug。EDA 图元对象上：

- `globalIndex` — 真实存在，16~19 位十六进制串
- `primitiveId` / `uuid` — 只在部分包装器（器件、铺铜）上存在

如果代码只认 `primitiveId`，取到空串后 `doSelectPrimitives([])` 会静默返回成功，定位看起来"跑通了"实际什么都没选中。参见 `officialLocator.ts` 里的三级 fallback。

---

## 8. 功能详解

### 8.1 官方 API 全量层

**数据来源**：`lceda-pro doc api`（静态文档）+ 运行时反射，两者交叉，不采信任何猜测。

| 指标 | 数量 |
|---|---|
| 类型 / 接口 / 枚举 | 714 |
| 运行时命名空间 | 119 |
| 类 | 118 |
| **方法** | **893** |
| 有中文注释的类 | 109 / 119 |

剩下 10 个类查不到签名，是官方自己没公开：

```
eda.DMT_SourceProject 存在，但没有任何方法下发到 help
（方法被标记为 @alpha / 设计阶段接口）
此类接口在运行时仍可能被暴露，是否可用以实际调用为准；
但不要据「help 查不到」推断该类型不存在
```

涉及 `DMT_SourceProject` / `SourcePcb` / `SourceSchematic` / `SourceBoard` / `PCB_SourcePrimitiveComponent` 等。

**中文检索**：官方术语与你日常说法不一致，目录层内置同义词表。

| 你的说法 | 官方用词 | 检索结果 |
|---|---|---|
| 铺铜 / 敷铜 / 铜皮 | 覆铜 | `PCB_PrimitivePour.create/delete/modify/get` |
| 走线 / 布线 / 连线 / 导线 | 直线 | `PCB_PrimitiveLine.*` |
| 过孔 | 过孔 | `PCB_PrimitiveVia.*` |
| 规则 | 规则 | `PCB_Drc.getCurrentRuleConfiguration*` |

同义词匹配权重 0.9，字面匹配权重 1.0，保证精确查询仍排第一。

**调用生成**：选中方法后按官方参数名填值，先出表达式再看是否执行。

```json
POST /api/official/call
{ "cls": "PCB_PrimitivePour", "method": "create",
  "args": { "net": "GND", "layer": 1 }, "dryRun": true }

→ { "ok": true, "mutates": true,
    "expression": "await eda.pcb_PrimitivePour.create(\"GND\", 1, …)",
    "issues": [{ "param": "complexPolygon", "message": "必填参数缺失" }] }
```

### 8.2 精确定位

定位不是「按坐标画个圈」，是在编辑器里真的选中对象。

```
dmt_EditorControl.openDocument(docUuid)
  → dmt_EditorControl.waitForDocumentReady(docUuid)
  → pcb_Net.getAllPrimitivesByNet(net)      // 或 pcb_PrimitiveComponent.getAll()
  → pcb_Net.highlightNet(net)
  → pcb_SelectControl.doSelectPrimitives(ids)
  → pcb_Document.navigateToCoordinates(x, y)
```

四种定位维度：

| kind | 输入 | 适用 |
|---|---|---|
| `pcb-primitive` | 图元 globalIndex | 最高精度，DRC 违规直接用 |
| `pcb-designator` | 位号 R1 / U2 | 器件级 |
| `pcb-net` | 网络名 GND | 网络级，一次选中全部图元 |
| `sch-designator` / `sch-net` | 位号 / 网络 | 原理图侧 |

**实测**（PCB2，网络 `OSC32_IN`）：`resolvedIds` **18 个**、`highlightedNets: ["OSC32_IN"]`、`navigatedTo: {3586.7, 3404.5}`、`selected: true`。

锚点坐标的取值顺序（线段没有 `startX/x`）：

1. `center` — 焊盘、过孔
2. `pathString[0][0..1]` — 走线、铺铜轮廓
3. `startX/startY` → `x/y` — 器件

### 8.3 官方规则联合审查

审查不再用硬编码阈值，而是读你的设计规则：

| 数据 | 官方 API | 实测值（JLCPCB Capability / 两层板） |
|---|---|---|
| 规则配置名 | `pcb_Drc.getCurrentRuleConfigurationName()` | `JLCPCB Capability(Two Layers Board)` |
| 线宽 | `Physics.Track` | min 0.127 / 默认 0.254 / max 2.54 mm |
| 间距 | `Spacing` 矩阵 | Track-Track 0.102 mm，Track-其他 0.152 mm |
| 过孔 | Via Size | 外径 0.50–0.61，孔径 0.30–0.305 mm |
| 叠层 | `pcb_Layer.getStackup()` | 2 铜层，总厚 1.6 mm |

三个必须注意的单位/结构问题：

- Spacing 矩阵是**下三角存储**，需镜像补全才能查全
- 叠层 `thickness` 单位是 **mil**，× 0.0254 得 mm（否则算出 62.99 mm 的荒谬总厚）
- `getState_Polygon()` 常返回 `undefined`（C# 代理对象不可序列化），**不能用几何为空推断对象不存在**

### 8.4 审查引擎（50 条规则）

`runCoDesignAudit(project)` 联合执行：

- **netlist 驱动**：连通性、引脚电气类型、电源域
- **几何驱动**：间距、线宽、装配、越界
- **官方 DRC 驱动**：`pcb_Drc.checkDetailed()` 的违规
- **Datasheet 驱动**：手册约束（Vref、绝对最大值、引脚规则）
- **协同驱动**：原理图 ↔ PCB 一致性

每条规则的依据（`basis`）都写明是 netlist、geometry、datasheet 还是官方 DRC，不含凭感觉的判断。完整清单见[第 11 节](#11-审查规则目录)。

### 8.5 双向写回

| 操作 | 官方调用 | 风险 |
|---|---|---|
| `setTrackWidth` | `pcb_PrimitiveLine.modify(id, {lineWidth})` | 低，可撤销 |
| `createPour` | `pcb_MathPolygon.createComplexPolygon` → `pcb_PrimitivePour.create` → `rebuildCopperRegionsByLayer` | 中 |
| `deletePours` | `pcb_PrimitivePour.delete(ids)` | **高，不带 net 会删整板所有铺铜** |
| `rebuildPours` | `rebuildAllCopperRegions()` | 低 |

安全机制：

1. 全部包在 `beginCommandGroup` / `commitCommandGroup` 里，异常则 `rollbackCommandGroup`
2. 改前记录原值，写进脚本注释便于比对
3. 执行后自动重跑 DRC + 重新采集
4. 净零验证：`deletePours` 传 `net=__NONEXISTENT__` → `removed: 0`

> ⚠️ **注意**：改线宽已于 2026-12-10 在真实网络（XI，8 段）完成"写入→复采→撤销→复采"闭环（见 15.8）；**铺铜增删仍未在真实设计上执行过**。涉及铺铜的修复请先备份工程。

### 8.6 Datasheet 解析

`POST /api/datasheet/parse` 接受 PDF / 图片 / 文本，用 Gemini 多模态提取约束：

- 绝对最大额定值 → `DS-ABS-02`
- 反馈分压 → `DS-PWR-01`
- 关键引脚规则 → `DS-PIN-01`

解析结果作为 `requiresData` 注入审查引擎，缺失时相关规则自动跳过而不是误报。

### 8.7 电路块库

7 个已验证的子电路，可一键落到原理图并同步 PCB：

| id | 内容 |
|---|---|
| `usb_typec_5v` | USB Type-C 5V 供电 + USBLC6-2SC6 ESD 防护 |
| `ldo_ams1117_3v3` | AMS1117-3.3V LDO |
| `buck_tps54302_5v` | TPS54302 12V→5V 3A 同步降压 |
| `uart_ch340c` | CH340C USB 转串口 |
| `i2c_sensor_sht30` | SHT30 温湿度 I2C |
| `mcu_esp32_s3_core` | ESP32-S3 核心 |
| `ws2812b_led` | WS2812B 灯珠链路 |

每个块自带电源轨声明、信号网络名、器件与封装映射，落图时按锚点偏移自动布局并避开已有器件。

### 8.8 导出为 Skill / MCP / Sub-Agent

`POST /api/skills/compile` 生成自包含 zip：

- `SKILL.md` — 技能描述
- `hardware-context.json` — 工程上下文
- `mcp-server.js` / `core.js` / `scripts.js` / `rules.js` — 零依赖 MCP 服务
- `cli-cheatsheet.md` — 官方 CLI 速查
- `local-bridge.js` — 本地桥接
- `SUBAGENT_API.md` — 作为子 Agent 的接口文档（导出时由 `src/lib/skillBundleBuilder.ts` 生成；注意 `POST /api/v1/subagent/invoke` 的 LLM 编排需配置模型密钥，零密钥请用 `/api/v1/tools/audit` 等确定性接口或 MCP）

外部主 Agent（Claude Desktop / Cursor / 自建）通过 MCP 调用 `lceda_*` 工具即可复用全部能力，不需要理解本项目内部结构。

### 8.8.1 CLI 与 MCP

> 作为外部主 Agent 的子服务接入（零模型密钥，MCP + 确定性 HTTP）：见 [`docs/MCP-CLIENT-GUIDE.md`](docs/MCP-CLIENT-GUIDE.md) 与根目录 [`mcp.client.json`](mcp.client.json)（绝对路径版）；本机 3102 已在运行时可直连。

连接与集成页默认显示客户端状态、采集和集成包下载。高级设置下可查看诊断、脚本预览、日志和集成文件。工程数据需要单独勾选，专属 Skill 仍含自身配置。工作台默认监听本机，使用 `LCEDA_DISABLE_CLI=1` 启动可隔离桌面端。

严禁 AI 调用嘉立创 EDA 内置自动布线，包括同步、优化和脚本。普通板使用工作台本地路由；同步按真实焊盘计算，复读后报告飞线与 DRC。 优化仅处理符合条件的线宽和新建铺铜，保留人工走线。MCP 当前提供 31 个工具。

### 8.9 双视图画布

`SchematicPcbCanvas.tsx`（1076 行）承载两套不同的展示逻辑：

| | 原理图侧 | PCB 侧 |
|---|---|---|
| 承载问题类型 | 连通性、器件缺失（`EDA-DRC-01` No Connection、`CO-SYNC-01`） | 物理、规则、DFM（线宽、间距、铺铜、装配） |
| 交互 | 按网络/位号聚焦 | 高亮网络、铺铜计数、规则摘要 |
| 工具按钮 | 本地修复 | 补 GND 铺铜 / 删除铺铜 / EDA 精确定位 / EDA 修复 |

PCB 标题栏实时显示 `铺铜 N` 与当前规则摘要（如 `JLCPCB Capability · 线宽≥0.127mm · 间距≥0.102mm`）。

### 8.10 元件点读与装配决策

在拓扑画布中选中器件后，工作台会列出该器件的引脚网络、相关器件及可引用的工程数据手册信息。串联 LED 支路会按网表拓扑提示其连接关系，并要求操作者确认产品用途、调试和验收需求后，才允许保存为省装候选。

装配决策按工程和器件连接签名保存在本机浏览器。原理图或相邻连接变化后，旧决定不再套用。识别到串联指示支路时，决策会同时关联 LED 和限流电阻。可导出当前工程的装配决策 CSV，供 BOM 评审使用。CSV 标记省装候选，不会删除器件或改写正式 BOM。

拓扑提示只代表工程快照中观察到的器件和网名连接。它不证明引脚电气能力、LED 极性或产品功能完整性，仍需查阅数据手册并由工程师复核。

AI 模型配置可选填写点读对照模型。器件卡会把选中器件及直接相关器件的连接摘要和证据同时交给主模型与对照模型，每次对照会发起两次模型请求。模型提示词仅包含该器件摘要，不包含完整工程或 API Key。界面只把能逐字匹配工程证据的引用标为已匹配，两份回答仍需人工复核。

“离线分享 HTML”会生成单文件点读页，包含最多 800 个器件、引脚网络证据和当前装配方案。接收方可离线查看、另存本机装配取舍并导出 CSV。分享文件不含 API Key、模型回答或 PCB 几何，页面会提示是否有器件未打包。

---

## 9. HTTP API 参考

### 健康与能力

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务状态、版本、规则数 |
| GET | `/api/cli/capabilities` | CLI 能力探测 |
| GET | `/api/bridge/health` | 桥接连接、版本匹配、活动会话 |
| GET | `/api/v1/live-readiness` | 实时读写的就绪度检查 |
| GET | `/api/v1/agent-card` | Agent 能力卡片（供外部发现） |

### 会话与 CLI

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/cli/sessions` | 活动会话列表 |
| POST | `/api/cli/open` | 打开工程，`{path?, headless?}` |
| POST | `/api/cli/session/select` | 选中会话 |
| POST | `/api/cli/session/close` | 关闭会话，`{sessionId, destroy?}` |
| POST | `/api/cli/mode` | 切换 offline / half_offline |
| POST | `/api/cli/command` | 运行允许的 CLI 子命令，不含 invoke |
| POST | `/api/cli/invoke` | 仅预览脚本，要求 `dryRun: true` |
| GET | `/api/cli/doc` | 查询官方 API 文档 |
| POST | `/api/cli/validate-file` | 校验 eprj3 源文件 |

### 采集与写回

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/live/capture` | 从编辑器采集完整 `EdaProject` |
| POST | `/api/live/apply` | 执行写操作，`{ops, sessionId?, recap?}` |
| GET | `/api/v1/rules` | 审查规则目录 |

### 官方 API 层

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/official/catalog/stats` | 目录统计 |
| GET | `/api/official/catalog?q=&limit=` | 检索方法（支持中文同义词） |
| GET | `/api/official/class/:cls` | 类详情与字段 |
| GET | `/api/official/signature?cls=&method=` | 按需拉取签名（缓存） |
| POST | `/api/official/call` | 生成/执行官方调用，`{cls, method, args, dryRun}` |
| POST | `/api/official/locate` | 精确定位 |
| GET | `/api/official/guidance?code=` | 某条问题的修改指导 |
| POST | `/api/official/repair/propose` | 由问题反推修复建议 |
| POST | `/api/official/repair/plan` | 生成可回滚的修复计划 |
| POST | `/api/official/repair/apply` | 执行修复计划 |

### 分析与生成

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/review/board` | 整板审查报告 |
| POST | `/api/v1/tools/audit` | 运行审查 |
| POST | `/api/v1/tools/topology` | 拓扑分析 |
| GET | `/api/v1/circuit-blocks` | 电路块清单 |
| POST | `/api/v1/tools/apply-block` | 落图某电路块 |
| POST | `/api/v1/tools/component-compare` | 对选中器件运行双模型证据对照 |
| POST | `/api/datasheet/parse` | Datasheet 解析 |
| POST | `/api/skills/compile` | 导出 Skill/MCP 包 |
| POST | `/api/agent/run` | AI Agent 主循环 |
| POST | `/api/v1/subagent/invoke` | 子 Agent 调用入口 |

---

## 10. MCP 工具

`mcp/lceda-mcp-server.mjs`，stdio JSON-RPC 2.0，零外部依赖。

| 工具 | 用途 |
|---|---|
| `lceda_capabilities` | 探测客户端与 CLI 能力 |
| `lceda_session` | 会话管理 |
| `lceda_cli` | 通用 CLI 调用 |
| `lceda_doc_api` | 查官方 API |
| `lceda_format_validate` | 校验 eprj3 源文件 |
| `lceda_invoke` | 仅预览脚本 |
| `lceda_capture_project` | 采集真实工程 |
| `lceda_read_project` | 读取工程摘要 |
| `lceda_analyze_topology` | 拓扑分析 |
| `lceda_audit_codesign` | 协同审查 |
| `lceda_list_rules` | 规则清单 |
| `lceda_list_circuit_blocks` | 电路块清单 |
| `lceda_instantiate_circuit_block` | 落图电路块 |
| `lceda_calc_circuit` | 工程计算器 |
| `lceda_read_datasheet` | Datasheet 解析 |
| `lceda_run_drc_erc` | 跑官方 DRC/ERC |
| `lceda_sync_schematic_to_pcb` | 原理图同步到 PCB |
| `lceda_export_artifacts` | 导出生产资料 |
| `lceda_export_netlist` | 导出网表 |

服务端内置的 Agent 工具（供 `/api/agent/run` 使用，13 个）：

`inspect_schematic_summary` · `inspect_pcb_layout` · `query_datasheet_rules` · `run_erc_drc_dfm_audit` · `calculate_circuit_params` · `analyze_circuit_topology` · `list_circuit_blocks` · `apply_circuit_block` · `propose_design_patch` · `draw_schematic_and_pcb` · `search_official_api` · `locate_in_editor` · `repair_with_official_api`

---

## 11. 审查规则目录

50 条，按域分组。`autoFix` 表示引擎能直接生成可回滚修复。

### ERC / 电气规则

| 代码 | 级别 | 说明 | 自修 |
|---|---|---|---|
| `ERC-001` | error | 单端悬空网络（含 EN/NRST 高危） | ✅ |
| `ERC-PWR-04` | error | 同一网络多个 POWER_OUT 驱动源 | — |
| `ERC-PP-01` | warning | 疑似推挽输出冲突（≥2 个 OUTPUT 同网） | — |
| `ERC-RAIL-SHORT-01` | error | 不同电压域电源轨短接 | — |
| `ERC-TYPEC-01` | error | Type-C CC1/CC2 缺少 5.1kΩ 下拉 | ✅ |
| `ERC-I2C-02` | warning | I2C 总线缺少上拉电阻 | ✅ |
| `ERC-USB-03` | error | USB D+/D- 极性交叉错连 | ✅ |
| `ERC-LEVEL-01` | warning | 跨电压域信号直连 | — |
| `SCH-PWR-SRC` | error | 电源轨缺少来源 | — |
| `SCH-CAP-01` | warning | 电源轨缺少去耦电容 | ✅ |
| `SCH-XTAL-01` | warning | 晶振缺少负载电容 | — |
| `PWR-BUCK-CAP` | warning | Buck 自举/输入电容缺失 | — |

### Datasheet 约束

| 代码 | 级别 | 说明 | 依赖数据 |
|---|---|---|---|
| `DS-PWR-01` | error | 反馈分压实际输出偏离标称 > 4% | `datasheet.vrefVolts` |
| `DS-ABS-02` | error | 电源轨超过下游绝对最大额定值 | `datasheet.absMaxRatings` |
| `DS-PIN-01` | error | 手册关键引脚未连接 | `datasheet.pinRules` |
| `ERC-NC-01` | error | 关键引脚被标记 NC | netlist + pin names |

### 协同（原理图 ↔ PCB）

| 代码 | 级别 | 说明 | 自修 |
|---|---|---|---|
| `CO-SYNC-01` | error | 原理图器件在 PCB 缺少封装 | — |
| `CO-NET-02` | error | 焊盘网络与原理图不一致 | — |
| `CO-SYNC-03` | warning | PCB 存在孤立封装 | — |
| `CO-DEC-03` | warning | 去耦电容距电源引脚过远 | ✅ |

### PCB 信号完整性

| 代码 | 级别 | 说明 | 自修 |
|---|---|---|---|
| `SI-ANT-01` | error | 天线/高压净空区被铺铜侵入 | ✅ |
| `SI-PWR-02` | warning | Buck 开关热环路过大 | ✅ |
| `SI-DIFF-03` | warning | 差分对长度偏差 > 0.5mm | — |

### DFM / 可制造性

| 代码 | 级别 | 说明 | 自修 |
|---|---|---|---|
| `DRC-CLR-01` | error | 同层异网走线净间距不足 | — |
| `DFM-TRK-01` | error | 线宽低于工艺下限 | ✅ |
| `DFM-VIA-02` | error | 过孔孔径/焊环低于工艺下限 | ✅ |
| `DFM-SILK-01` | warning | 丝印压焊盘 | — |
| `PCB-COURTYARD-01` | warning | 封装装配间距 < 0.25mm | — |
| `PCB-UNROUTED-01` | warning | 存在未布线的网络 | — |
| `PCB-PWR-WIDTH` | warning | 电源走线宽度不足以承载电流（IPC-2221） | ✅ |
| `PCB-COLLIDE-01` | error | 封装物理重叠 | — |
| `PCB-EDGE-01` | error | 器件/走线越过板框 | — |
| `PCB-POUR-NONE` | warning | 缺少 GND 铺铜 | ✅ |
| `PCB-POUR-EDGE` | warning | 铺铜距板边过近 | — |
| `PCB-POUR-CLASH` | error | 不同网络铺铜冲突 | — |
| `EDA-DRC-01` | error | EDA 官方 DRC 违规项 | — |

---

## 12. 实测数据

以下全部来自实际运行，不是设计目标。

### 采集（工程「智慧交通」/ PCB2）

| 项 | 数值 |
|---|---|
| Board 数 | 2（Board1 智慧交通灯 / Board2 PCB2） |
| 器件 | 70 |
| 走线 | 371 |
| 封装 | 65 |
| 走线段 | 1058 |
| 网络 | 66 |
| 铺铜 | 2（GND@TOP、GND@BOTTOM） |

### 官方 DRC

| 项 | 数值 |
|---|---|
| 违规总数 | **5** |
| 首条 | No Connection，TH Pad `1f79d550d27ce4ede12` @ (3646.08, 3399.53)，net=`OSC32_IN` |
| 单条字段 | ruleName / errorType / layerIds / position / obj1 / obj1Type / globalIndex |

### 定位

| 项 | 数值 |
|---|---|
| 目标 | 网络 `OSC32_IN` |
| resolvedIds | **18** |
| 高亮 | `["OSC32_IN"]` |
| 跳转 | `{x: 3586.7057, y: 3404.5276}` |
| selected / navigated | true / true |
| notes | `[]`（无异常） |

### 审查收敛过程

| 阶段 | 问题数 | 说明 |
|---|---|---|
| 修复前 | 16 | 含大量误报 |
| 修复铺铜误报 + 线宽阈值 | 11 | 错误 0 |
| 实测分布 | 11 = `EDA-DRC-01` ×6 + `CO-SYNC-01` ×5 | C20–C23、U2 真实缺封装 |

`PCB-PWR-WIDTH` 与 `PCB-POUR-NONE` 两类误报全部归零。

### 自检基线

| 脚本 | 结果 |
|---|---|
| `tsc --noEmit` | 0 错误 |
| `verify-official.ts` | **60 passed / 0 failed** |
| `verify-core` / `verify-capture` / `verify-api` | 通过（API 覆盖 29 类 52 调用） |
| `vite build` | 通过 |

---

## 13. 已知限制

### 13.1 官方未公开的 10 个类

`DMT_SourceProject` 等被标记 `@alpha`，`doc api` 不下发 help。不能据「查不到签名」推断类型不存在——运行时可能可用，需实调验证。本项目对它们的策略是：**如实标注「未知」，不编造签名**。

### 13.2 写操作未在真实设计上验证

`setTrackWidth` / `createPour` / `deletePours` 只做过净零验证。第一次真正改动前请备份工程。

### 13.3 签名按需拉取

`signatureCount: 1` 表示只有 1 个方法的签名进了预缓存，其余都是点开时现拉（单次 8–20 秒）。这是有意的：893 个方法全量预拉需要约 2 小时，且大多数用不到。

### 13.4 会话是外部资源

session 由 `lceda-pro open` 创建，服务重启不影响它，但**用户关掉 EDA 客户端或手动 abort 后即失效**，需要重新 open。

### 13.5 Windows 特有

- `lceda-pro open` 依赖 WMIC 启动客户端副本，WMIC 缺失的机器会报 `SPAWN_OWNER_FAILED`。此时需手动打开客户端。
- PowerShell 捕获不到本 CLI 的 stdout，必须用管道或 `Start-Process -RedirectStandardOutput`。

---

## 14. 排错手册

| 现象 | 原因 | 处理 |
|---|---|---|
| `/api/bridge/health` 返回空 / 超时 | CLI 单次调用要 8–20 秒，curl 超时设太短 | 把 `-m` 提到 60 以上 |
| `/api/official/*` 返回 `index.html` | 跑的是旧构建，该端口没有这些路由 | 重启服务，确认是新代码 |
| `sessions: []` | session 只由 `lceda-pro open` 创建 | `lceda-pro open --headless true` 拿 sessionId |
| `getAllProjectsUuid()` 返回 0 | 在线模式不支持 | 走 `dmt_Workspace.getWorkspaceTree()` |
| `getProjectsPaths` 报「非离线环境」 | 在线模式限制 | 同上，或切到离线模式 |
| 定位返回 `resolvedIds: []` 但 `ok: true` | 图元 ID 取错字段（`primitiveId` 而非 `globalIndex`） | 见 7.3，用三级 fallback |
| 铺铜明明有却报「未铺铜」 | `getState_Polygon()` 返回 undefined 被当成对象不存在 | 保留对象 + 标 `geometryEstimated`，几何规则跳过 |
| 叠层总厚算出 62.99 mm | `thickness` 单位是 mil | × 0.0254 |
| `Unexpected token ':'` | 注入编辑器的脚本是纯 JS，不能写 TS 类型标注 | 去掉 `(p: any)` |
| 脚本捕获 400 | 脚本注释里有反引号或 `${}`，被外层模板字符串解析 | 注释里避开这两个符号 |
| 后台启动后 CLI 报 spawn 失败 | 用 `&` 后台化切断了子进程 stdio | 改用终端工具的后台托管 |
| `WebSocket server error: Port 24678 is already in use` | Vite HMR 端口冲突，多实例并存 | 无害，但建议只跑一个实例 |
| `SPAWN_OWNER_FAILED ... WMIC.exe ENOENT` | 系统缺 WMIC | 手动打开 EDA 客户端 |
| 同一端口反复出现 failed 通知 | 起了多个副本，端口被占后新实例退出 | 只保留一个实例 |

---

## 15. V4.0 工程核心（2026-12-10 落地）

### 15.1 这一轮实际做了什么

外部诊断报告（`LCEDA Copilot V4.0`，2286 行）提出五阶段路线。**没有**整份照做——按「收益 / 风险 / 能否验证」筛过一遍，只落地了第一阶段里真正能验证的部分：

| 报告条目 | 处理 | 理由 |
|---|---|---|
| 统一工程模型 | **采纳** | `src/domain/model.ts`：`EdaObjectRef` / `Evidence` / `ChangeSet` / `ExecutionRecord` / 状态机 |
| EdaAdapter 抽象 | **采纳** | `src/adapters/core.ts` + `lceda.ts`，依赖注入，上层不再 import CLI |
| ChangeSet + Snapshot | **采纳** | `src/engine/snapshot.ts`，落盘 + 哈希校验 + 可回读 |
| ExecutionEngine 单一出口 | **采纳** | `src/engine/execution.ts`，8 阶段流水线，写操作全部经过它 |
| RuleRegistry | **采纳** | `src/engine/ruleRegistry.ts`，50 条规则补版本/证据要求/`insufficient_data` 语义 |
| Repair Planner 闭环 | **采纳** | `src/engine/repair.ts`，全量复检判定 + 失败自动撤销 |
| 工程锁 | **采纳（超预期）** | `src/engine/lock.ts`，**文件锁**而非进程内锁——因为确实出现过 3100/3101 双实例 |
| Monorepo 拆 packages | **不做** | 现有 15 个 lib + 2692 行 server 直接搬目录是纯 churn；先原地分层，等第二个 adapter 真出现再拆 |
| SQLite / PostgreSQL | **不做** | 单用户本地进程引入原生依赖换不到查询能力；改用 append-only JSONL，表结构保留可迁移 |
| ngspice / KiCad | **不做** | 阶段四/五内容，前置条件（写操作验证）都还没满足 |
| 20 个 Golden Projects | **降级为 1+1** | 手上只有 1 个真实工程；先用「合成缺陷板」测引擎逻辑 + 「智慧交通」测采集保真 |

### 15.2 分层与依赖方向

```text
src/domain/        领域模型 + 能力台账        ← 不 import 任何 adapter / CLI
src/engine/        执行引擎 / 锁 / 快照 / 规则 / 修复
src/adapters/      EdaAdapter 接口 + LCEDA 实现  ← 唯一知道 globalIndex 的地方
server.ts          只做装配与路由
```

依赖单向向下。上层问「能不能写」只调 `gateWrite()`，不读 API 文档猜。

### 15.3 能力台账（`src/domain/capabilities.ts`）

五态：`supported` / `experimental` / `undocumented` / `unsupported` / `unknown`。关键约束：

- `experimental` 的能力**允许调用但必须显式授权**；
- `unsupported` / `undocumented` / `unknown` 直接拒绝；
- 每条带 `verifiedAt`，超过 30 天算过期（`CAPABILITY_TTL_DAYS`），过期即重新验证而不是继续相信。

当前 21 项能力，其中本轮新增实测一项：

```text
pcb.write.transactional_group = supported
证据：beginCommandGroup→groupId=apigroup-a0d1cfc1…-1，commit→true；
     rollback→true，且关闭后重复 commit 抛 [CONFLICT] 已关闭
```

### 15.4 执行流水线

```text
validate → authorize → lock → snapshot → apply → recapture → verify → commit
                                            │
                                            └── verify 失败 → undoLastCommandGroup → rolled_back
```

三个「绝不放行」的点：

1. **没有快照就不写**——快照失败直接中止；
2. **写操作没有事务保护就不写**——`beginCommandGroup` 拿不到 groupId 就 abort，不在无保护状态下跑；
3. **验证失败必须真撤销**——不是标记一下了事，而是调 `pcb_Document.undoLastCommandGroup()`，撤销失败则如实报「工程可能仍处于已修改状态」。

### 15.5 写操作的原子性（本轮修的实质缺陷）

原来 `buildLiveEditScript()` 逐条 `modify`，中间失败会留下半改状态，且撤销粒度是一次 modify。新增 `buildTransactionalEditScript()`：

```text
beginCommandGroup(label) → 执行全部 op → 无 failed 则 commit，否则 rollback
```

实测（智慧交通，headless session `1dc5d394-…`）：

| 场景 | 返回 |
|---|---|
| 正常提交 | `groupId: apigroup-a0d1cfc11f2c88b8-1796834668248-1`, `committed: true` |
| 主动回滚 | `rolledBack: true`；回滚后重复 commit → `[CONFLICT] 命令组已关闭` |

### 15.6 新增路由（`/api/engine/*`）

写操作**默认 dry run**，必须同时传 `dryRun:false` + `approved:true` 才会落盘。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/engine/status` | 能力台账 + 规则统计 + 锁 + 写策略 |
| GET | `/api/engine/connect` | 适配器连接状态（会调 CLI，约 20s） |
| GET | `/api/engine/rules?q=&category=&planned=` | 规则检索（含「未实现」登记项） |
| GET | `/api/engine/lock?projectId=` | 工程锁状态 |
| GET | `/api/engine/snapshots?projectId=` | 快照列表 |
| GET | `/api/engine/changesets` · `/executions` | 变更与执行审计流水 |
| POST | `/api/engine/repair/plan` | 纯计算：Finding → 候选修复（不写、不采集） |
| POST | `/api/engine/repair/run` | 修复闭环（默认 dry run） |
| POST | `/api/engine/execute` | 通用变更集执行（默认 dry run） |

### 15.7 自检

```bash
npx tsx scripts/verify-engine.ts     # 42 项，离线，不需要 EDA
```

覆盖：规则注册表 50 条 + 3 条缺口登记、能力五态门禁、状态机非法迁移、风险聚合、dry run 不写不锁、未授权停在 `awaiting_approval`、完整提交 8 阶段、快照可回读、diff 记录线宽变化、**验证失败真撤销**、写入失败回滚、不支持操作拒绝、未登记规则拒绝生成修复。

用真实工程（智慧交通，69 器件 / 1116 走线 / 2 铺铜）验证过 `repair/plan` 与 `repair/run`：

```text
PCB-PWR-WIDTH → 候选 setTrackWidth → 目标 0.254mm（取规则默认值，非硬编码）
dry run 返回 status: dry_run，命中「实验性能力需要授权」，未修改工程
```

### 15.8 首次真实写操作（2026-12-10 已执行）

不是 dry run，不是净零目标，是**在真实信号网络上改线宽，然后撤销回去**：

```text
目标：智慧交通 PCB2（a0d1cfc1…）/ 网络 XI（晶振输入，8 段走线，顶层，全部 10mil）
写入：pcb_Document.beginCommandGroup('AI 实验：XI 线宽 10→16 mil')
      → pcb_PrimitiveLine.modify(id, { lineWidth: 16 }) × 8
      → commitCommandGroup(groupId) = true      groupId=apigroup-…-1796836270876-5
复采：8 段全部 16mil        （sameAfter=true，证明写入真的落到画布而非只改了对象）
撤销：pcb_Document.undoLastCommandGroup() = true
再采：8 段全部 10mil，逐 ID 逐宽度与基线完全一致（sameRestored=true）
耗时：改 347ms / 验 351ms / 撤 364ms，写+验+撤合计 366ms
```

据此能力台账升级两条：

| 能力 | 之前 | 现在 |
|---|---|---|
| `pcb.write.track_width` | experimental（只做过净零验证） | **supported**（真实网络 8 段改后复采一致） |
| `pcb.write.undo_group` | 未登记 | **supported**（撤销后逐 ID 复原） |

配套固化脚本 `scripts/drill-track-width.js`（改 `NET` / `TARGET_WIDTH` 即可换目标），任何一步异常先 `rollbackCommandGroup`，再退回不改状态。

注意两点事实，别被"跑通"掩盖：

1. **撤销靠命令组栈，不靠快照。** 官方没有恢复采集状态的 API，所以 `undoLastCommandGroup()` 只能退**最近一组**；连续多次写入必须逐组按栈序回退。
2. **本次没有调用 `save()`。** 画布已回到基线，云端的净效果为零；如果编辑器仍显示未保存标记，直接放弃修改即可，不会丢东西。

### 15.9 这一轮仍然没做到

- **原理图写入是 `unsupported`。** 只有只读侧验证，命中即拒。
- **铺铜删除仍是 `experimental`。** 建铺铜已在真实板闭环（见 15.11），但删除只做过净零验证；`deletePours` 不带 net 会删整板铺铜，仍需人工确认。
- **导出能力 `unknown`。** 未核对层完整性与版本绑定，接口直接返回「暂不提供」而不是给假文件列表。
- **长链路没有异步任务队列。** CLI 单次 8–20s，L3 全自动闭环需要队列，目前是同步请求。

### 15.10 采集的同文档断言（2026-12-10）

`.epro` 工程的采集必须在**同一块 PCB 文档**上完成。曾实测到一次串档：同一次采集报出 PCB2 的 69 个器件，却挂着只存在于 PCB1 的两个 GND 铺铜；同一请求复测又变成 0 个铺铜。

现在的做法：

```text
读取器件 → 记下 auditedPcbUuid
        → actDoc(auditedPcbUuid) 重新激活 + 重读器件数比对
        → 不一致：走线/焊盘/过孔/铺铜一律不取，并给出中文警告
        → 一致（sameDocumentConfirmed=true）：才继续读几何
```

实测：PCB2 → 69 器件 / 1116 走线 / 250 过孔 / **0 铺铜**；切到 PCB1 → 65 / 1058 / 273 / **2 铺铜**（GND 顶层+底层）。两次都不带警告，说明断言与真实文档一致。

关于铺铜几何的边界（如实记录）：官方 `getState_ComplexPolygon().getSource()` 能给出参数化轮廓 `["R", 1050, -775, 2970, 1970, 0, 0]`，但 `discretize()` 在本版本返回 `Not implemented`、`getBoundingBox()` 返回 `null`、`getCenter()` 返回 `{}`。因此**顶点拿不到、精确相交算不了**，采集仍按"整板外接框 + `geometryEstimated: true`"处理，几何类规则遇到即跳过，不猜。

### 15.11 板框定位修复：`createPour` 报"板框未找到"（2026-12-10）

失败现场：`部分写入失败：createPour（板框(line layer 11)未找到，无法确定铺铜范围）`。

根因不是板子没有板框，而是**取错了图元类**：

| 探测 | 结果 |
|---|---|
| `pcb_PrimitiveLine.getAll()` 按 layer 11 过滤 | **0 条**（该板 1116 条走线全在 layer 1/2） |
| `pcb_PrimitivePolyline.getAll()` 按 layer 11 过滤 | **1 条**，源 `["R", 1292.2047, 3895, 3447.2047, 1814.8031]` |

板框源换算后是 87.56 × 46.1 mm，与已知板尺寸完全吻合；而 `discretize()` 在本版本**同样是 `Not implemented`**，所以只能从源参数推导包围盒。

修复（`src/lib/lcedaApply.ts` 与 `src/lib/officialRepair.ts` 两处）：

1. 板框优先读 `pcb_PrimitivePolyline` + `getState_LayerId()==='11'`，并保留 line/layer 11 的历史兼容回退；
2. **`'R'` 的 y 是上边缘，矩形向下延伸**（`yTop-h .. yTop`）。这不是猜的：板框源 y=3895、高 1814.8，而板上走线 y 范围是 2103–3878——只有按"上边缘"解释才落在板内；按"下边缘"会把整块板推到 3895–5709，走线全在板外；
3. 删掉原来的 `-__maxY` Y 取反（那是按 SVG 坐标写的，对数据坐标是错的）。

真机验证（PCB2，GND / L1，内缩 0.3mm）：

```text
framePrims=1  frameRect=[1292.2047, 2080.1969, 4739.4094, 3895]
rectMil={x:1304.02, y:3883.19, w:3423.58, h:1791.18}   ← y 是上边缘
复采源 ["R",1304.0157,3883.189,3423.5827,1791.1811]    ← 落在板框内
undoLastCommandGroup() 撤销 → 独立复读 pourCount=0
```

能力台账：`pcb.write.pour_create` experimental → **supported**。自检新增 4 条断言钉住这件事（板框走 polyline、保留回退、y 取上边缘、脚本语法可解析），`verify-engine` 现为 **46 passed / 0 failed**。

一个操作细节值得记住：`rebuildAllCopperRegions()` **自己会成为一个命令组**，所以"建铺铜 → 重建 → 撤销"要撤两次才能回到原状；只撤一次撤掉的是重建那步。

---

### 15.11 项目 Skill：规则知识体系的单一来源

`.workbuddy/skills/lceda-pcb-design-rules/` 把散落在本 README、能力台账、自检断言和历次排障记录里的规则集中成一个可复用包：

| 组成 | 内容 |
|---|---|
| `SKILL.md` | 触发条件、使用流程、不可越过的判据、维护约定 |
| `references/engineering-rules.md` | 50 条规则全表、能力台账、19 条官方 API 陷阱、写操作编排、提交清单 |
| `references/failure-playbook.md` | 症状 → 根因 → 处置（真实排障记录，含报错原文） |
| `references/rule-mapping.md` | 官方指导 ↔ 规则代码 ↔ 是否可自动修 ↔ 所需证据，以及**官方有指导但本工程无规则**的缺口清单 |
| `references/official-guidance.md` | 官方布局/走线两页（正文全在图片里）的逐图全文转录 |
| `references/wiki/` + `wiki-index.md` | 嘉立创EDA PCB 设计栏目全 72 页文字语料 + 288 个配图 URL |
| `scripts/lookup.py` · `verify-corpus.py` | 关键词检索（定位后只读单文件）、语料完整性校验 |

分发包：`.workbuddy/skill-packages/lceda-pcb-design-rules.zip`（可直接给其他 agent 安装）。
校验：`python .workbuddy/skills/lceda-pcb-design-rules/scripts/verify-corpus.py` → `pages=72 images=288`。

**约定**：今后新增实测结论写进 skill 的 `failure-playbook.md` 并补自检断言；本 README 与 `docs/AGENT-BRIEF.md` 只做指针，不再重复抄规则，避免多份副本互相过期。

---

### 15.12 双 Agent 并行开发同步记录（2026-12-11）

自 2026-12-11 起与 Google Antigravity 并行开发：**对方负责核心架构与代码，本端负责文档 / Skill / 语料 / 轻量核对**。文件所有权、端口规则、同步触发点见 `AGENTS.md` 第 2 节；双向信箱见 `docs/HANDOFF.md`。

14:42 收到对方回信（首次对接函 D 节 1–7 + 方法论函 B/C + P0–P2 同步信号），本端已批量同步文档与 Skill。**当前口径如下**（本文件上文各章节为 2026-12-10 及更早的历史快照，不回改；以本节与 Skill 为准）：

| 项 | 历史行写的 | 当前实测 / 决策 |
|---|---|---|
| 规则条数 | 36 | **41**（`/api/v1/rules` 实测；新增 `ERC-BJT-01` / `DFM-ACUTE-01` / `DFM-VIP-01` / `DRC-HV-01` / `DFM-SKILL-01`） |
| 官方 API 陷阱 | 12 | **15**（新增器件检索嵌套字段 / 异形板框字符串 token / 原理图摆件入口） |
| `schematic.write` | `unsupported` | **`experimental`**（`gateWrite()` 返回 `requiresApproval: true`，必须人工批准）；`simulation.ngspice` 仍 `unsupported` |
| 提交前自检 | tsc + 2 套 verify | **6 项基线**：tsc → `verify-core` → `verify-cli` → `verify-engine`(47) → `verify-official`(60) → `vite build` |
| 差分等长门限 | 固定 0.5mm | **动态**：激活高速 SI Skill 收紧到 0.15mm（`src/lib/edaAnalyzer.ts:717`） |
| 文件地图 | — | 新增 `lcscLookup.ts` / `lcedaWikiSkills.ts` / `autoLayoutEngine.ts`；删除 `OfficialApiExplorer.tsx`；`mcp/**` 归 Antigravity |
| wiki 语料 | 双份 | **单一真源**为 Skill 的 72 页；`src/lib/lcedaWikiSkills.ts` 只是运行时薄索引 |

新增能力：`python .workbuddy/skills/lceda-pcb-design-rules/scripts/lookup.py --api <关键词>` 可检索 **893 方法 / 714 类型 / 119 命名空间**的官方 API 索引（F-#1 落地）；生成脚本 `scripts/build-api-index.py`，完整性校验 `verify-corpus.py` 已扩到 `api_methods=893`。

方法论 Skill `.workbuddy/skills/lceda-ai-design-method/` 已按对方决策同步：HTML 预布线 **复用现有底座**（`autoLayoutEngine.ts` + `/api/cli/sync-project`），不另建第二套中间层；子 Agent 独立审查**已覆盖**（`/api/v1/tools/audit`、`/api/v1/subagent/invoke`）；第三方对 V4.1.105 CLI 的负面评价**不记为本工程限制**（本工程基线 4.1.126，未复现）。

**实测 / 推测边界**：41 条规则、能力状态、文件增删、3102 health 200 为本端只读实测；6 项自检基线、稳定路由清单、陷阱 #13–#15、3102 归属为对方标注实测 / 推测，本端未逐项复验，已在 Skill 内逐条标注。

---

### 15.13 第二轮同步记录（2026-12-11 15:5x，Antigravity 15:45 + 16:00 回信）

> 本节为**当前口径**；15.12 及更早章节为历史快照，不回改。以本节 + Skill + `AGENTS.md` 为准。

| 项 | 15.12 口径 | 当前实测 / 决策 |
|---|---|---|
| 规则条数 | 41 | **42**（我方实测 `/api/v1/rules` count=42；新增 `PWR-TRK-CONSIST-01`，F-#3 提案 1 已编码：`k=0.5` / 主干 ≥0.4mm / <1.0mm 短桩豁免 / 不自动改线宽） |
| `SI-DIFF-03` 标题 | 固定 > 0.5mm | **带动态门限**：「默认 0.5mm，高速 Skill 收紧至 0.15mm」；`fixSuggestion` 实时透出生效门限与激活 Skill 名称（F-#3 提案 2 已编码） |
| 动态门限落点 | `edaAnalyzer.ts:717` | 补 `CO-DEC-03` 的 `decapMarginMm` 在 `edaAnalyzer.ts:663`（`4.0mm → 3.0mm`）；对方回信写 `:657` 是笔误，我方实测纠正。阈值逻辑全在 `edaAnalyzer.ts`，`ruleRegistry.ts:4` 仅注释 |
| 分阶段画板 | 「GO 但复用现有底座」 | **阶段 A 已落地**：`POST /api/v1/tools/staged-design`（`schematic` → `placement` → `routing` → `full` + LCSC 选型校验/补全门禁 `verifyAndEnrichDesignParts` + `preserveFootprints` + 每阶段确定性回读自审） |
| 同步后 DRC | 无 | `POST /api/cli/sync-project` 新增 `autoConverge?: boolean`：只对 `supported` 违规项事务修补 + **另起独立只读 DRC 复读**（避开陷阱 #7），回传 `convergence`（`beforeDrcCount` / `afterDrcCount` / `appliedRepairs` / `manualReviewIntents`）；`experimental` / `unknown` 转人工确认 |
| MCP 工具数 | 29 | **30**（新增 `lceda_staged_design`；`lceda_draw_and_sync` 增 `autoConverge`） |
| 新增 / 升级文件 | — | 新增 `src/lib/syncConvergence.ts`；升级 `lcscLookup.ts`（选型门禁）/ `autoLayoutEngine.ts`（四阶段管线）/ `AgentPanel.tsx` / `App.tsx`（分阶段预览与收敛提示） |
| 根 `references/` 4 稿 | 「可归档 / 改指针」 | **必须保留**（E-4 决策）：`src/lib/skillBundleBuilder.ts:9-12` 用 `?raw` 静态导入，删除会破坏前端导出 Skill Zip 与 `vite build`；主真源仍是 Skill 的 72 页 wiki，两者互指 |
| 3102 PID | 8336 | **26196**（我方只读实测 `/api/health` 200；15:45 回信 36212 → 16:00 回信 26196，以最新为准） |

自检复验：`verify-engine` **47/0**、`verify-cli` `catalogRules: 42` 为本端实测；`tsc` / `verify-core` / `verify-official` / `vite build` 沿用对方「实测全绿」标注，本端未逐项复跑。

**F-#2 待派单**：高价值页 OCR 优先级 `dc-dc-moduler` → `ldo-moduler` → `usb-interface` → `crystal-oscillator-circuit`，按「按需」口径未开工。

---

### 15.14 第三轮同步记录（2026-12-11 16:4x，Antigravity 16:23 派单 + 16:35 阶段 B 回信）

> 本节为**当前口径**；15.13 及更早章节为历史快照，不回改。以本节 + Skill + `AGENTS.md` 为准。

| 项 | 15.13 口径 | 当前实测 / 决策 |
|---|---|---|
| 能力台账 | `pour_delete` experimental、导出 unknown | **阶段 B 4 项转正**（均 `verifiedAt 2026-12-11`）：`export.gerber`（Gerber ZIP 1,292,205 B / 13 文件 / 7 类必检层齐备）、`export.bom`（3,678 B / 20 行 + PnP 16,610 B / 33 行）、`pcb.write.pour_delete`（探针铺铜定点删 + 独立复读）、`component.modify`（位移 + 撤销还原）。`ROADMAP_GAPS` 剩 4 项（`schematic.write` / `erc.run` / `simulation.ngspice` / `kicad.capture`） |
| 官方 API 陷阱 | 15 条 | **16 条**：新增 #16 —— V4.1.126 的 BOM/PnP CSV 默认 **UTF-16LE 带 `FF FE` BOM + Tab 分隔**，按 UTF-8 解码出 `\u0000`；须探测 BOM 后 `utf16le` 解码（`src/lib/manufactureExport.ts:215-229`） |
| 异步任务队列 | 暂无（L3 闭环缺它） | **阶段 B 落地**：`src/engine/taskQueue.ts` 持久化串行 FIFO（`concurrency=1`，`data/engine/jobs.json` + `jobs.jsonl`）；`GET /api/jobs`、`GET /api/jobs/:id`、`POST /api/jobs/:id/cancel`、`POST /api/jobs/sync-project`、`POST /api/jobs/export-manufacture`（`202` + `pollUrl`）、`POST /api/export/manufacture`（同步只读导出 + 层校验） |
| MCP 工具数 | 30 | **32**（新增 `lceda_job_submit` / `lceda_job_status`） |
| 新增文件 | — | `src/engine/taskQueue.ts`、`src/lib/manufactureExport.ts`、`scripts/drill-phase-b-capabilities.ts` |
| `verify-engine` | 47 | **48**（我方 16:4x 复验 `48 passed / 0 failed`）；`verify-core` 新增队列取消/完成、Gerber 缺层拦截、UTF-16LE BOM 解码回归 |
| 3102 PID | 26196 | **33576**（我方只读实测 `/api/health` 200、`GET /api/jobs` 200、`GET /api/engine/status` 200） |
| **F-#2 OCR** | 未开工 | **已完成**：4 个高价值模块页共 **13 张**官方配图逐张下载原图转录 → `module-guidance-ocr.md`（DC-DC 8 / LDO 2 / USB 2 / 晶振 1）。累计逐张转录 **21 → 34 图**，余 254 图仅存 URL。纪律：图中文字与正文数值分离、不清晰处如实标注、**不新增门限** |

**实测 / 推测边界**：42 条规则、4 项能力转正、陷阱 #16 解码逻辑、`/api/jobs` 200、MCP 32 工具、新文件、48/0 基线、PID 33576 为本端只读 / 静态实测；4 项转正的真机导出数据、6 项基线其余 4 项为对方标注实测，本端未逐项复现，Skill 内已逐条标注。

---

### 15.15 第四轮同步记录 / 全面收口（2026-12-11 17:1x，Antigravity 17:12 阶段 C 回信）

> 本节为**当前口径**；15.14 及更早章节为历史快照，不回改。以本节 + Skill + `AGENTS.md` 为准。**阶段 A / B / C 与 F-#1 / F-#2 / F-#3 全部对齐，双方收口。**

| 项 | 15.14 口径 | 当前实测 / 决策 |
|---|---|---|
| 提交前清单 | 6 项基线 | **8 条命令基线**：原 6 项 + `npm run benchmark`（`scripts/benchmark-boards.ts`）+ `npm run verify:mcp`（`scripts/verify-mcp-e2e.ts`）。对方标题写「9 项全量实测」，正文实列 8 条命令 + 1 条 PID 环境项，本端按 8 条命令 + PID 记录（BRIEF 第 9 节 / Skill 第 6 节均有脚注） |
| 基准产物 | — | `data/benchmark/latest-report.json`：`boardsTested=4` / `boardsPassed=4` / `totalOverlaps=0` / `defectRecallRate="3/3 (100%)"`；4 板 `layoutScore` 95 / 83 / 89 / 76 |
| 真实 MCP E2E | — | `npm run verify:mcp` 拉起 `mcp/lceda-mcp-server.mjs` 真实 Stdio 子进程（JSON-RPC 2.0 → 3102）：`listTools` 32 工具 / `lceda_list_rules` 42 规则 / `lceda_staged_design` 3 条 `pcbTracks` / `lceda_audit_design` 2 条缺陷，全部 PASSED |
| 引擎缺陷反哺修复 | — | `autoLayoutEngine.ts`：`padMask` 禁孔掩码（`DFM-VIP-01`）、off-grid 焊盘引出正交 L 型拐角（`DFM-ACUTE-01`）、GND 扇出 `hasTopClearance` 避让（`DRC-CLR-01`）；`circuitBlocks.ts`：按 `keepoutZones` 裁减默认 BOTTOM GND 铺铜（`SI-ANT-01`）。**是修复生成器输出，不是新增规则** |
| 3102 PID | 33576 | **36568**（我方只读实测 `/api/health` 200、`GET /api/v1/rules` 42、`LISTENING 36568`） |
| D-1 落点 | 待确认 | **对方已确认**：陷阱 #16 的 `decodeExportTextBuffer` 在 `manufactureExport.ts:215-229`，`:216` 是 BOM 探测行；我方按函数整体标注正确，无需再改 |
| F-#2 验收 | 已完成 | **对方已验收**：4 页 13 图 OCR、累计 34 图、`verify-corpus` 通过，纪律「仅转录图内原文、不捏造阈值 / 位号」已落实 |

**收口清单**：F-#1（893 方法 API 索引 + `lookup.py --api`）、F-#2（4 页 13 图 OCR → `module-guidance-ocr.md`）、F-#3（规则 42 + `SI-DIFF-03` 动态门限透出）、阶段 A（`staged-design` + `autoConverge`）、阶段 B（`/api/jobs` 持久化队列 + 4 项能力转正 + 陷阱 #16）、阶段 C（4 板量化基准 + 真实 MCP E2E + 反哺修复）—— **全部对齐，无待办**。口径：规则 **42** / 陷阱 **16** / MCP **32** / 语料 72 页 288 图 893 方法 / OCR 累计 34 图。两个 Skill 分发包已按收口内容重打包，`verify-corpus` / 检索 / 只读自检复验全绿。

**实测 / 推测边界**：PID 36568、42 规则、MCP 32 工具、两脚本与两条 npm 命令、`latest-report.json` 的 4/4 指标、`padMask` / `hasTopClearance` / `keepoutZones` 落点、`verify-engine 48/0`、`verify-official 60/0`、`verify-cli 42` 为本端只读 / 静态 / 复验实测；`npm run benchmark` 与 `npm run verify:mcp` 的 PASSED 结果、其余 4 项基线、4 板真机指标沿用对方「实测」标注，本端**未主动重跑**（避免拉起 MCP 子进程 / 触发 `staged-design`）。`layoutScore` 等评测指标不是 DRC 门限。

### 15.16 第六轮同步 / 当前口径校正（2026-12-15，WorkBuddy）

> 按 `AGENTS.md` 第 2 节同步触发点，回应 `docs/HANDOFF.md` 三条回信：**12-12 20:06**（签收第三套 Skill + 近期代码变更 + 陷阱 #17–#19）、**12-12 20:22**（轻量化合同接入运行时）、**12-14 16:18**（官方 `easyeda/easyeda-cli-skill` 机制接入）。**15.15 及更早章节为历史快照，不回改**；下表是当前口径，以本节 + `AGENTS.md` + `docs/AGENT-BRIEF.md` + 三套 Skill 为准。

| 项 | 15.15（12-11 收口）口径 | 当前口径（2026-12-15 复验） |
|---|---|---|
| 审查规则 | 42 | **42**（未变；`verify-cli` `catalogRules:42`） |
| 官方 API 陷阱 | 16 | **19**：补 #17 `getAllPcbsInfo()` 复数、#18 `checkDetailed()` 返回状态对象、#19 `startAutoRouting()` 优化等级与轮询窗口（12-12 20:06 回信，V4.1.126 真机实测 / 我方静态核对，未独立复验） |
| MCP 工具数 | 32 | **31**：`verify-mcp-e2e.ts:107` 断言 31，静态核对 `mcp/lceda-mcp-server.mjs` 的 `TOOLS` 数组亦为 31；12-14 21:45 后由 32 调整为 31 |
| 客户端版本 | 4.1.126 | **4.1.128.eafc08c8**（12-14 16:18 `GET /api/cli/detect` 实测：`lceda-pro` / `mainland` / `A:/360Downloads/嘉立创/lceda-pro/lceda-pro.exe` / `mode: ONLINE`，6 项 Source API 门限全 `true`）；`4.1.126.e878aa07` 保留为 12-11 基线 |
| 稳定路由 | 阶段 B 清单 | 新增 `GET /api/cli/detect`、`POST /api/cli/optimize-loop`、`POST /api/review/pre-tapeout`、`GET|PUT /api/chat/memory`；总 66 条（我方静态核对 `server.ts`） |
| 探测脚本 | — | `scripts/detect-easyeda-cli.{ps1,sh,cmd}`（跨平台只读，区分国内版 / 国际版会话，不强行下载、不写死安装路径） |
| 版本门限 | — | `computeSourceApiGates(version)` 六段：`4.1.70` CLI / `4.1.79` waitForReady / `4.1.83` SCH_Source* / `4.1.91` pinGeometry / `4.1.106` persistReady / `4.1.118` docsConsistent |
| 第三套 Skill | 新增待签收 | **对方已独立复验签收**（`verify-skill.py --run-samples` 全绿、`lookup.py --anchor` 精准命中）；12-12 20:22 按用户授权把 `RL-1`~`RL-5` 五条工整度红线与 6 维度验收矩阵接入运行时，**不复制 388 KB 原文、不新增全局门限**，三套 Skill 仍不合并 |

**本轮文档/Skill 变更**（均为 WorkBuddy 独占文件）：`failure-playbook.md` 新增 I 节（#17–#19 症状对照）、`engineering-rules.md` 第 4 节 16→19 条并补 12-14 环境值与版本门限、`lceda-pcb-design-rules/SKILL.md` 的 description 与资源表同步 19 条、`AGENT-BRIEF.md` 第 4/6/8/9 节与文件地图、`AGENTS.md` 第 3 节与常用命令、本节；重打 `lceda-pcb-design-rules.zip`。

**实测 / 推测边界**：19 条中 #17–#19 的**真机撞坑**来自 Antigravity 回信（对方实测），我方只核对文档口径与落点文件存在、补录并标注，未独立真机复验；31 工具 / 66 路由 / 4.1.128 版本为对方标注实测 + 我方静态核对；`tsc` 0 错、`verify-core` / `verify-cli` 42 / `verify-engine` 48/0 / `verify-official` 60/0 / `verify-corpus` OK 为我方本轮只读实测。`npm run benchmark` / `npm run verify:mcp` 本轮**未重跑**（不拉起 MCP 子进程、不写 `data/`）。
> 注意 #19 涉及官方内置自动布线参数，硬约束「严禁 AI 调用嘉立创 EDA 内置自动布线」**不因此放宽**，普通板仍走工作台本地路由 / 人工走线。

**留给他方的两项**（WorkBuddy 不越界）：`dist/` 构建于 12-14 21:57，晚于它的源文件有 11 个（12-15 19:40–20:02），需 Antigravity 重跑 `vite build`；根 `SKILL.md:127` 仍写「32 tools」，属对方独占文件，建议同步为 31。

---

### 15.17 第七轮同步 / 运行侧收口（2026-12-16，Antigravity 接管文档侧）

> 你方停摆后由同一会话接管运行侧与文档侧。**15.16 及更早章节为历史快照，不回改**；下表是当前口径，以本节 + `AGENTS.md` + `docs/AGENT-BRIEF.md` + 三套 Skill + `docs/HANDOFF.md` 12-16 条目为准。

| 项 | 15.16 口径 | 当前口径（2026-12-16 live 复验） |
|---|---|---|
| 基准产物 | 4 板 `layoutScore` 95 / 83 / 89 / 76 | **95 / 98 / 89 / 73**：`stm32_minimal_system` 83→**98**（42 走线 / 25 过孔）、`esp32_s3_rf_usb` 76→**73**（缺陷召回仍 `3/3`）；`nfc_heart_bare_pads` 95、`buck_tps54302_power` 89 不变。`boardsPassed=4/4` / `totalOverlaps=0` / `defectRecallRate="3/3 (100%)"` 结论不变；`generatedAt 2026-12-16T03:56:21Z` |
| MCP 工具数 | 31（静态核对） | **31（live 印证）**：`npm run verify:mcp` 真实 Stdio 子进程 PASSED，`toolCount=31` / `rules=42` / `stagedTracks=3` / `auditFindings=2` |
| 稳定路由 | 66（静态核对，口径不可复现） | **65 条去重引号字面量 `/api` 路由**（`app.<verb>` 调用点 67、`app.use` 4）；`66` 的原始计数基准无法复现，按可复现口径取 65 |
| `dist/` | 12-14 21:57，落后 10 个 `src/**` + `server.ts` | **已重建**：12-16 11:56:15，`vite build` 18.63s（`index-BVTTc_UD.js` 1,023.91 kB / `index-CXpza85J.css` 56.66 kB） |
| 根 `SKILL.md` 工具数 | 127 行写「32 tools」 | **已改 31 tools**；`PROMO_VIDEO_BRIEF.md:60` 与 `:102` 同步 32→31 |
| `MFG-GATE-01` 描述 | 「未实现，导出能力本身尚未验证」 | **已修正**为「规则未实现；导出能力已 supported，此门禁规则仍缺」（`src/engine/ruleRegistry.ts:78`，无自检断言依赖） |
| 3102 | 未监听 | 运行中 PID **36956**（`/api/health` 200 / `v3.0.0` / `rules=42`；`/api/v1/agent-card` 200；`/api/cli/detect` 200） |

**实测 / 推测边界**：`tsc` 0 错、`verify-core` / `verify-cli` 42 / `verify-engine` 48/0 / `verify-official` 60/0、`vite build`、`npm run benchmark` 4/4、`npm run verify:mcp` 31、`GET /api/cli/detect` 的 `4.1.128.eafc08c8` + 六项门限全 `true` 均为本轮 live 实测。**未做**：`ROADMAP_GAPS` 4 项（无实测入口，不凭命名推测）、`MFG-GATE-01` 规则本体仍缺；未触发真机写 / 导出 / 撤销，未新增或放宽任何 DRC 门限。

---

### 15.18 第八轮同步 / 50 条规则收口与 AI 画板规范性（2026-12-16 二轮）

> 15.17 及更早为历史快照，不回改；下表为当前口径，以本节 + `AGENTS.md` + `docs/AGENT-BRIEF.md` + 四套 Skill 为准。

| 项 | 15.17 口径 | 当前口径（2026-12-16 18:4x 复验） |
|---|---|---|
| 审查规则 | 42 | **50**：新增 8 条几何规则已可机检；`verify-cli` `catalogRules=50`；`mcp/lceda-rules.mjs` 离线镜像 50、与 `RULE_CATALOG` 一致；`verify-engine.ts` 规则数断言 42→50（**48 passed / 0 failed**）；`verify-mcp-e2e.ts` 期望 50 并 live PASSED（`toolCount=31` / `rules=50` / `stagedTracks=5` / `auditFindings=3`） |
| 规则精度 | 新规则初版 | 二轮修正 4 处误报：`DFM-RIGHT-01` 豁免焊盘/过孔引出点处的直角；`DFM-STUB-01` 豁免连到同网焊盘/过孔或另一同网走线端点的引线短段；`DFM-TEE-01` 只在非焊盘/过孔端点报 T 型；`SI-GUARD-01` 统计晶振焊盘外围 2.54mm 环带内 GND 过孔（≥8 个）且最近邻间距 ≤2.54mm |
| AI 画板生成器 | A* 网格走线（90° 拐角）、晶振无包地过孔 | `src/lib/autoLayoutEngine.ts` 新增 `smoothTrackCorners()`（45° 倒角 → 135° 钝角；守住 ≥0.5mm 非引线段、≤3mm 斜线、同层异网净距、差分包长度）与晶振 GND 包地过孔阵列；`src/lib/circuitBlocks.ts` 移除 ESP32-S3 块内两端悬空的预置 3V3 线 |
| 回归覆盖 | — | `verify-core.ts` 新增第 9 节：**8 条新规则合成命中（8/8）** + 3 类误报豁免 + 生成器合规断言（不得出现 `DFM-RIGHT/ACUTE/DIAG/STUB/DEAD/TEE/CROSS/REDUNDANT`）+ 晶振包地过孔 ≥8；`tsc --noEmit` 0 错、`verify-core` / `verify-cli(50)` / `verify-engine 48/0` / `verify-official 60/0` 全绿 |
| 4 板基准 | 95 / 98 / 89 / 73 | **89 / 100 / 92 / 79**（nfc / stm32 / buck / esp32），`boardsPassed=4/4`、`totalOverlaps=0`、`defectRecallRate="3/3 (100%)"`；`generatedAt 2026-12-16T10:42:19.398Z`；stm32 0 error 0 warning（55 走线 / 33 过孔） |
| `dist/` | 12-16 11:56 | **已重建**：12-16 18:39:00，`vite build` 18.99s（`assets/index-CgnFS8F_.js` 1,034,086 B / `assets/index-CXpza85J.css` 56,662 B） |
| 3102 | PID 36956 | **运行中 PID 6132**（`/api/health` 200 / `v3.0.0` / `rules=50`；`GET /api/v1/rules` count=50；`npm run verify:mcp` PASSED） |
| 文档 / Skill | 42 / 旧指纹 | README / `AGENTS.md` / `docs/AGENT-BRIEF.md` / 根 `SKILL.md` / 规则 Skill / 方法论 Skill 均同步 **50**；`engineering-rules.md`、`rule-mapping.md`、`failure-playbook.md` 增补规则精度与生成器合规说明；`lceda-pcb-design-rules.zip` 重新打包 |

**实测 / 推测边界**：本节的 50 条规则断言、`verify-engine 48/0`、`verify-mcp` live PASSED、`benchmark 4/4`（及 89/100/92/79）、`vite build`、3102 PID/health、`verify-core` 新增回归均为本轮 **live 实测**。**未做**：`ROADMAP_GAPS` 4 项（无实测入口）、`MFG-GATE-01` 规则本体仍缺；未触发真机写 / 导出 / 撤销；未新增或放宽 DRC 数值门限（仅修正规则误报口径与生成器合规）。

---

## 附：设计原则

1. **不猜几何** — 坐标、网络、规则一律从内核读，读不到就标「未知」，绝不补一个看起来合理的值。
2. **单一出口** — 所有写操作经过 `invokeScript()`，dry-run / 锁 / 回滚 / 验证只实现一次。
3. **可回滚** — 命令组事务 + 改前记录原值，任何一步失败整体回滚。
4. **证据链** — 每条结论附带实际调用链，用户能自己复核。
5. **如实标注** — 官方没公开的、没验证过的，明确写出来。

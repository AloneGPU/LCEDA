# LCEDA Co-Design Agent

> 参赛话题：**`#嘉立创EDA AI生态热身赛`**
>
> 架在嘉立创 EDA 专业版（JLCEDA Pro）官方 `lceda-pro` CLI 之上的**硬件工程编译层、协同审查引擎与 `.epro / .eprj3` 自进化子 Agent**。
>
> **不重写官方驱动，只做上层工程智能**：100% 复用官方 CLI 落盘，解决大模型直接操作底层 EDA API 时原理图散乱、坐标重叠、走线短路、选型幻觉与无 DRC 闭环的核心痛点。

---

## 核心能力

| 模块 | 能力摘要 |
| :--- | :--- |
| **确定性画板引擎** | A4 Bento-Grid 分区原理图排版 + 防碰撞 PCB 布局 + 本地 **A\* 45° 避障自动布线**（硬约束禁用官方内置自动布线） |
| **67 条规则协同审查 + 考试评分卡** | 覆盖 ERC、Datasheet、原理图↔PCB 协同、高速 SI（4 层叠层 / 差分对 / USB·UART 禁换层）、DFM（单网 ≤2 过孔 / 线宽不超焊盘 / 丝印规范）与原生 DRC，内置嘉立创初级认证 100 分制评分卡与命令组可回滚修复 |
| **工程计算与原生约束** | 微带/带状线/差分阻抗二分反算（50/90/100Ω）、IPC-2221 载流线宽、晶振负载电容，以及原生差分对、等长组、丝印自动避让、泪滴与四层内电层脚本 |
| **`.epro / .eprj3` 自进化学习** | 支持上传或本地导入真实嘉立创工程（打包 `.epro` 与解包 `.eprj3` 目录），自动蒸馏布局/布线/过孔/禁铜/丝印先验、可复用子电路模板与实测黄金 LCSC 料号库 |
| **立创商城备料与物料仓管** | 支持 BOM 核对、贴装表匹配与扫码登录询价/库存核算，提供 PC 端与移动端扫码联动的本地物料仓库 |
| **3D 外壳参数化建模** | 支持基于用途与板框/接口尺寸协同生成 3D 外壳建模方案并与主 Agent 同步装配展示 |
| **R21 离线原理图引脚推荐** | 基于真实开源 `.epro/.epro2` 工程的防泄漏多引脚分组推荐、两阶段契约预分配、2-hop 拓扑追踪与严格独立盲测门禁（未达放行线前保持 `T3` 与默认模型冻结） |
| **多形态接入** | **Web 工作台**、**零密钥确定性 HTTP API**、**双档 stdio MCP Server（`core 17` / `full 39`）** 与可导出 **Skill ZIP** |

---

## 项目任务进度总览

> 最后更新：`2027-01-01`｜默认模型与 `T3` 保持冻结（未通过独立盲测门禁前不自动部署/不自动接线）。

### 主线工程阶段进度

| 阶段 | 任务模块 | 状态 | 关键产出 / 实测验证 |
| :--- | :--- | :--- | :--- |
| **阶段 1** | 确定性画板引擎 | ✅ 已完成 | A4 Bento-Grid 原理图排版、A\* 45° 避障布线（禁官方内置自动布线）、阻抗/IPC-2221 计算、893 项官方 API 目录、`lcedaExecutor` 串行锁与 `beginCommandGroup` 事务回滚（`verify-core` / `verify-official` 全绿） |
| **阶段 2** | 协同审查与自进化 | ✅ 已完成 | `67` 条规则注册表（2 条规划缺口显式登记）、100 分制评分卡、`.epro/.eprj3` 模式蒸馏、Web 工作台、双档 stdio MCP（`core 17` / `full 39`）（`verify-cli` / `verify-engine` `48/48` 全绿） |
| **阶段 3** | 生态与工程拓展 | ✅ 已完成 | 立创商城扫码登录与 BOM/库存核算、PC/移动端扫码物料仓管联动、3D 外壳参数化建模与装配同步 |
| **阶段 4** | R21 离线原理图引脚推荐 | ⏳ 持续迭代（门禁冻结） | 已完成 `T0 → T2j → T2n → T2s → T2t → T2u` 多轮真实工程闭环迭代与独立单次盲测（详见下表） |
| **阶段 5** | 下一步与收尾计划 | 🔜 待办 | ① 扩充真实 MCU（`LQFP/BGA`）训练家族与器件级联合防拆分；② 同步在线测试 `verify-mcp-e2e.ts` 旧断言（`35→39` 工具 / `62→67` 规则）；③ 按 [演示视频提纲](docs/DEMO-VIDEO-CHECKLIST.md) 录制提交视频 |

### R21 离线原理图推荐里程碑进度

| 轮次 | 核心目标 | 执行状态 | 门禁 / 验收结果 | 关键实测指标 |
| :--- | :--- | :--- | :--- | :--- |
| `T0` | 数据与模型盘点 | ✅ 已完成 | 归档 | 15 个真实工程 9/3/3 划分，确认旧样本泛化不足 |
| `T2j` | 先分组后分配与去冲突 | ✅ 已完成 | 候选队列 `PASS` | 多脚完整 `0/6→4/6`，两批独立盲测 `8/85`（`conf=0, split=0`） |
| `T2n` | 跨家族去重与防回归 | ✅ 已完成 | `FAIL`（冻结） | `split5` `5→1`，新盲测 `36/180`（vs `T2m=47/180`） |
| `T2s` | 规则恢复与解析隔离 | ✅ 已完成 | `FAIL`（冻结） | `6,834=1,210`（`sp=5`），`906=155`，退役 `364=65/364`（`prec=65.66%`） |
| `T2t` | USB 2-hop 与 906 预分配 | ✅ 已完成 | `FAIL`（冻结） | `1421 USB4=4/4`、`906=153/855 (32/32)`、`6,834` 拆分 `17→1`、退役 `526=151/526` |
| **`T2u`** | **SBU 排他、防抢占与联合消融（最新）** | ✅ 已完成（[报告](docs/R21-T2U-REPORT.md)） | **`FAIL`（冻结 `T3`）** | `6,834` 拆分 **`1→0`**（`1,207`, `full=108`）、`906=158/855` 新高、退役 `526=173/526`（`full=22`）、`lost13=1/0/12`；全新 `1701–1725` 单次盲测 `97/673`（`sp=2, cf=0, risk=0`）未追平 `m=138 / s=104` |

> 完整逐项工单与交接台账见 [`docs/EXECUTION-PLAN.md`](docs/EXECUTION-PLAN.md) 与 [`docs/R21-T2S-ANTIGRAVITY.md`](docs/R21-T2S-ANTIGRAVITY.md)。

---

## 目标验收表

| 目标项 | 验收指标 | 复现命令 / 证据路径 | 当前状态 | 现有边界与限制 |
| :--- | :--- | :--- | :--- | :--- |
| 确定性原理图/PCB 与 A\* 45° 避障布线 | Bento 排版、拓扑/规则校验与避障走线/过孔生成通过 | `npx tsx scripts/verify-core.ts` | ✅ 已通过（实测 `generalTracks: 19, generalVias: 16`） | 硬约束禁用官方内置自动布线；复杂多层板仍需人工复核与 DRC |
| 67 条规则引擎、缺数跳过与事务回滚 | 注册表 67 条已实现、2 条规划缺口显式登记、无残留锁、异常回滚通过 | `npx tsx scripts/verify-engine.ts` | ✅ 已通过（实测 `48 passed / 0 failed`） | 几何类规则缺失原生数据时按 `skip` 跳过，不做猜测 |
| CLI 适配器与规则一致性 | TS↔MJS 规则目录一致（67 条），超 `7000 B` 自动切 `--code-file` | `npx tsx scripts/verify-cli.ts` | ✅ 已通过（实测 `parityCases: 4, generatedScripts: 25, catalogRules: 67`） | 实机写入依赖本机打开的嘉立创 EDA 专业版（≥ 4.1.93） |
| 官方 API 目录与边界/异常校验 | `officialApiCatalog.generated.json`（893 方法）与 60 项事务/定位/规则检验 | `npx tsx scripts/verify-official.ts` | ✅ 已通过（实测 `60 passed, 0 failed`） | 未知 API 签名如实标注，不编造 |
| 基准板回归与缺陷召回 | 原理图缺陷召回 `3/3`、全部修复计划生成通过 | `npm run benchmark` | ✅ 已通过（实测 `passed: true, schDefectRecall=3/3`） | 仅验证离线基准集，不代表替代实板投产测试 |
| 双档 stdio MCP 与零密钥 HTTP API | `core 17` / `full 39` 工具零外部依赖暴露 | `mcp/lceda-mcp-server.mjs` · `docs/MCP-CLIENT-GUIDE.md` | ⚠️ 核心可用，E2E 断言待同步 | `npm run verify:mcp` 需先启动 `:3102` 服务，且旧断言仍写 `35` 工具 / `62` 规则（源码已扩至 `39` / `67`） |
| 立创商城备料与 PC/移动端物料仓管 | BOM/库存核算与二维码入出库联动 | `docs/LCSC-PROCUREMENT.md` | ✅ 已实现 | 实时单价与库存需用户自行扫码登录立创商城，无内置账号凭据 |
| 3D 外壳参数化建模 | 支持按用途与结构尺寸协同生成外壳方案 | Web 工作台「3D 建模」入口 | ✅ 已实现 | 复杂卡扣/公差与干涉仍需结合 Fusion 360 等 CAD 实模复核 |
| R21 离线原理图引脚推荐与防泄漏盲测 | 固定回归、跨任务防拆分、独立单次封存盲测门禁 | `docs/R21-T2U-REPORT.md` | ⏳ 迭代中（T2u 门禁未通过，默认模型与 `T3` 冻结） | T2u：历史 `6,834` 拆分 **`1→0`**、`906=158/855`、退役 `526=173/526`（`full=22`）；新单次盲测 `1701–1725`（`673` 任务 / `15` 工程）`97/673`（`sp=2, cf=0, risk=0`），未追平 `m=138 / s=104`，不部署、不自动接线 |
| 全仓库 TypeScript 类型检查 | `npm run lint`（`tsc --noEmit`） | `npm run lint` | ⚠️ 主工程外遗留告警 | 历史子目录 `designs/TideBot/evidence/s3-v2/step5_audit_export_enclosure.ts` 存在 TS2339 告警，未改动历史取证脚本 |

---

## 系统分层

```text
外部主 Agent (Cursor / Claude / Antigravity / DeepSeek)     浏览器工作台 (React 19 + Vite 8)
                    │  stdio MCP (core 17 / full 39)                     │  HTTP /api/*
                    └───────────────────────┬────────────────────────────┘
                                            ▼
          Node 工程引擎 (Express + TypeScript · server.ts / server/routes/ / src/engine/)
          ├─ 画板与计算：Bento 原理图 · A* 路由 · 阻抗/IPC-2221 · 差分/等长/丝印约束
          ├─ 审查与自进化：67 条规则目录 · 100分制认证评分卡 · JLCEDA Wiki 知识库 · .epro/.eprj3 学习引擎
          ├─ 商城与仓管：BOM/库存核算 · 立创商城登录询价 · PC/移动端扫码仓管联动
          └─ 唯一安全出口：lcedaExecutor (串行锁 + 文件锁 + beginCommandGroup 事务回滚)
                                            │
                                            ▼
                   嘉立创官方 lceda-pro CLI  ⇄  嘉立创 EDA 专业版客户端
```

---

## 安装与启动

### 前置条件

- **Node.js ≥ 20**（离线测试案例**无需**打开嘉立创 EDA 专业版，也无需 API Key）
- 仅实机画板/写回/采集功能需要：**嘉立创 EDA 专业版（≥ 4.1.93）** 已安装并打开，`lceda-pro doctor` 返回 `connected: true`
- 离线 R21 原理图推荐脚本额外需要 **Python 3.10+**（本机实测 `Python 3.14.7`）

### 安装依赖

```bash
npm install
```

### 启动 Web 工作台（可选，实机协同用）

```bash
# Linux / macOS
PORT=3102 npm run dev

# Windows PowerShell
$env:PORT='3102'; npm run dev
```

启动后访问：`http://127.0.0.1:3102`（请勿用 `&` 后台化，避免子进程 stdio 断开）。

---

## 可运行测试案例（4 个离线零依赖案例 + 基准板回归）

以下案例均可直接在本仓库根目录离线运行，无需启动嘉立创 EDA 客户端，也不依赖外部密钥或网络：

### 案例 1：核心画板与 A\* 45° 避障布线回归（`verify-core.ts`）

- **覆盖场景**：Bento-Grid 原理图生成、核心电路拓扑与规则检查、A\* 避障自动走线与过孔生成。
- **运行命令**：
  ```bash
  npx tsx scripts/verify-core.ts
  ```
- **预期结果（本机实测通过）**：退出码 `0`，尾部输出命中 `SCH-CAP-01`、`SCH-PWR-SRC`、`ERC-LEVEL-01`、`MFG-GATE-01` 且包含：
  ```text
  generalTracks: 19,
  generalVias: 16
  ```

### 案例 2：CLI 适配器、长脚本阈值切换与规则一致性（`verify-cli.ts`）

- **覆盖场景**：CLI 桥接参数 parity 校验、25 类生成脚本语法/契约、脚本超 `7000 B` 自动落盘切 `--code-file`，以及 TS↔MJS 规则目录一致性。
- **运行命令**：
  ```bash
  npx tsx scripts/verify-cli.ts
  ```
- **预期结果（本机实测通过）**：退出码 `0`，输出：
  ```text
  CLI ADAPTER VERIFICATION PASSED {
    parityCases: 4,
    generatedScripts: 25,
    catalogRules: 67,
    codeFileThreshold: 7000
  }
  ```

### 案例 3：67 条规则注册表、缺失数据跳过与异常回滚引擎（`verify-engine.ts`）

- **覆盖场景**：67 条已实现规则与 2 条规划缺口登记、未知规则码拒绝自动修复、几何数据缺失时按 `skip` 跳过而非猜测、模拟采集失败/写失败/撤销失败时的事务回滚与锁释放。
- **运行命令**：
  ```bash
  npx tsx scripts/verify-engine.ts
  ```
- **预期结果（本机实测通过）**：退出码 `0`，尾部输出：
  ```text
  === 48 passed / 0 failed ===
  ```

### 案例 4：893 项官方 API 目录与 60 项事务/定位检验（`verify-official.ts`）

- **覆盖场景**：官方 API 生成目录完整性、原生线宽读取与改前原值记录、定位高亮与异常边界防护。
- **运行命令**：
  ```bash
  npx tsx scripts/verify-official.ts
  ```
- **预期结果（本机实测通过）**：退出码 `0`，尾部输出：
  ```text
  ✅ official-api verify: 60 passed, 0 failed
  ```

### 附加复现命令

```bash
npm run benchmark            # 离线基准板回归（实测 passed: true, schDefectRecall=3/3）
npm run learn:epro -- <路径> # 导入 .epro 文件或 .eprj3 目录并进化知识库
```

> 说明：`npm run verify:mcp` 为在线 E2E 测试，需先另开终端运行 `PORT=3102 npm run dev`；当前该脚本中硬编码断言仍为旧值 `35` 工具 / `62` 规则（源码已扩至 `39` / `67`），已在上方「目标验收表」中如实登记。

---

## 作为子 Agent 接入（MCP 双档配置）

本地备料与商城询价见[立创商城接入与核算](docs/LCSC-PROCUREMENT.md)。本地工具可核对 BOM、贴装表与到货库存，生成逐料号补购清单。点击 Web 工作台顶部「立创商城」可登录并查询价格和库存。

`mcp/lceda-mcp-server.mjs` 零外部依赖，通过 `LCEDA_MCP_PROFILE`（或 `--profile=core|full`）提供两档模式：

- **`core`** 提供 **17 个**高阶工具，适合与官方 CLI/MCP 并行使用。
- **`full`** 默认提供 **39 个**工具（含设计、审查、学习、制造导出、备料及建模相关接口）。

```json
{
  "mcpServers": {
    "lceda-codesign-agent": {
      "command": "node",
      "args": ["<项目根目录>/mcp/lceda-mcp-server.mjs"],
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
├── mcp/                         # 零依赖 stdio MCP Server（core 17 / full 39 工具）
├── src/
│   ├── engine/                  # 执行引擎、文件锁、快照、规则注册表、修复闭环、M1-M4 状态机
│   ├── lib/                     # 67 条审查目录、A* 路由、Bento 原理图、阻抗/IPC-2221、.epro/.eprj3 学习器、官方 API 目录
│   ├── hooks/                   # 前端状态与本地会话记忆（useChatMemory.ts）
│   └── components/              # Web 工作台（协同画布、深度审查、工程学习、芯片手册、Skill 与接入、商城与仓管、3D 建模）
├── references/                  # JLCEDA Wiki 规范与自动进化的 lceda-learned-patterns.md
├── data/                        # learned-patterns.json（持久化进化先验与黄金料号库）
├── scripts/                     # 全套回归校验、MCP E2E、基准板、学习脚本与 schematic/ R21 离线管线
├── SKILL.md                     # Agent Skill 规范入口
└── docs/                        # MCP 接入指南、视频提纲、R21 验收报告与历史归档
```

---

## 三条工程铁律

1. **严禁调用嘉立创内置自动布线**：所有走线必须经本地 A\* 45° 引擎计算并经 DRC 复核，或交由人工布线。
2. **禁止强杀 `lceda-pro.exe`**：所有写回均经 `lcedaExecutor` 串行锁与 `beginCommandGroup` 事务保护，失败自动回滚。
3. **证据优先、不猜几何**：坐标、网络、叠层与规则均从真实工程采集或确定性算法计算得出；未知 API 如实标注，不编造签名。

---

## 持续开发记录与参赛提交说明

- **公开仓库**：`https://github.com/AloneGPU/LCEDA`（保留自项目启动起的真实连续 Commit 记录，仅同步审查后的源码与文档，不含第三方私有工程原件、模型权重、本地缓存或任何密钥凭据）。
- **演示视频提纲（备用，拍摄暂缓）**：[`docs/DEMO-VIDEO-CHECKLIST.md`](docs/DEMO-VIDEO-CHECKLIST.md)
- **统一参赛话题**：`#嘉立创EDA AI生态热身赛`

---

## 延伸文档

- Agent Skill 规范：[`SKILL.md`](SKILL.md)
- 外部主 Agent（MCP / 零密钥 HTTP）接入指南：[`docs/MCP-CLIENT-GUIDE.md`](docs/MCP-CLIENT-GUIDE.md)
- R21 T2u 离线原理图推荐验收报告：[`docs/R21-T2U-REPORT.md`](docs/R21-T2U-REPORT.md)
- R21 T2t 历史报告：[`docs/R21-T2T-REPORT.md`](docs/R21-T2T-REPORT.md)
- 历史完整技术与实测档案：[`docs/ARCHIVE-readme-2026-12-16.md`](docs/ARCHIVE-readme-2026-12-16.md)

# 设计流程卡与提示词模板

来源：小智学长两篇实践文章中的两张信息图（正文在图片里，已下载原图逐条转录）与实测案例。
性质：**第三方实践做法，非嘉立创官方规范，非本工程 DRC 门限**。

---

## 1. 原理图设计经验（8 阶段，逐条转录）

| 阶段 | 主要工作 |
|---|---|
| 1. 需求分析 | 确定功能、供电、接口、工作条件 |
| 2. 硬件选型 | 查阅原厂手册，优先选择成熟国产方案，默认使用 0603 阻容，默认使用好焊接的元器件封装 |
| 3. 电路设计 | 确定模块、器件参数、逐引脚连接关系 |
| 4. 版面规划 | 确定分页、模块边框、器件朝向、信号流向和文字位置 |
| 5. 原理图绘制 | 按模块摆放器件，绘制主路径和各支路 |
| 6. 原生验证 | 导出原理图、网表，执行电气规则检查 |
| 7. 视觉优化 | 检查连线合理性、文字重叠、模块边框和整体可读性 |
| 8. 独立审核 | 子 Agent 审查电路正确性和图纸质量，修复后复查 |

**可自动核查项（本工程）**：阶段 2–3 的逐引脚连接关系可用 `ERC-*`、`DS-PIN-01`、`SCH-CAP-01`、`SCH-XTAL-01` 等 netlist 类规则审（规则目录现为 **50 条**，2026-12-16 与代码对齐，含 8 条几何红线）；阶段 6 对应 `EDA-DRC-01`；阶段 7 只有 `DFM-SILK-01`（丝印压焊盘）可查，文字重叠 / 可读性无规则；阶段 8 的「子 Agent 独立审查」**已由 Antigravity 覆盖**（2026-12-11 回信确认）：`POST /api/v1/tools/audit`、`POST /api/v1/subagent/invoke`、MCP `lceda_audit_codesign` / `lceda_draw_and_sync`，本方法论不再另造审查链路；审查结论仍须标注证据，口径见 `lceda-pcb-design-rules/references/rule-mapping.md` 第 2 节。

**本工程能力（2026-12-11 同步）**：`schematic.write` 已由 `unsupported` 升为 **`experimental`**（`gateWrite()` 返回 `requiresApproval: true`，必须人工批准）。阶段 1–5 的批量摆件在批准后可走 `lib_Device.getByLcscIds`/`search` → `sch_PrimitiveComponent.create` → `toAsync().setState_Designator()` → `sch_PrimitiveWire.create`；**仍不可跳过审批自动改原理图**，且 `simulation.ngspice` 维持 `unsupported`。

---

## 2. PCB 设计经验（8 阶段，逐条转录）

| 阶段 | 执行策略 |
|---|---|
| 1. 确认约束 | 确定板框、叠层、实际封装及工艺要求 |
| 2. 模块预布局 | 按原理图功能分组，紧凑、对齐摆放 |
| 3. 整板预布局 | 整合各模块，检查器件间距及走线通道 |
| 4. 制定布线策略 | 确定线宽、层分配、过孔及布线优先级 |
| 5. HTML 预布线 | 先走模块内部关键线，再走模块间关键线，必要时微调布局 |
| 6. 写入 EDA | 复用已经验证的布局和走线数据，检查原生 2D、3D 图 |
| 7. 完成布线 | 补齐剩余网络，完成铺铜和丝印优化 |
| 8. 工程验收 | DRC、网络连通性及视觉检查 |

> 「HTML 预布线」是作者工作流：先在 HTML / 文本里规划并验证关键走线，再把已验证的布局与走线数据写入 EDA，避免直接在编辑器里反复试错消耗 token。
>
> **本工程决策演进**：
> - 2026-12-11 14:42 对接结论（B-#1 = **GO 但复用底座**）：不另起第二套 HTML 中间层，在 `DesignDrawingAction` + `src/lib/autoLayoutEngine.ts` + `SchematicPcbCanvas.tsx` + `POST /api/cli/sync-project` 底座上接分阶段确认。
> - **2026-12-11 16:00 阶段 A 已落地（Antigravity 实测）**：`POST /api/v1/tools/staged-design` 提供 `schematic` → `placement` → `routing` → `full` 四阶段管线，内置 LCSC 选型校验/补全门禁（`verifyAndEnrichDesignParts`）、`placement → routing` 沿用审定后的 `preserveFootprints` 坐标、每阶段确定性回读自审；`POST /api/cli/sync-project` 新增 `autoConverge`，对 `supported` 违规项走事务修补 + 独立只读 DRC 复读，回传 `convergence`。
> - 引用本阶段时应说「**已由 `staged-design` 四阶段管线 + `autoConverge` 收敛闭环承接，复用现有底座**」，不要再说「本工程未实现」或「后续再接」。

**可自动核查项（本工程）**：阶段 1 板框可采（`pcb_PrimitivePolyline` / layer 11）；阶段 3 器件间距对应 `PCB-COLLIDE-01`、`PCB-COURTYARD-01`；阶段 4 线宽对应 `DFM-TRK-01`、`PCB-PWR-WIDTH`，段间线宽一致性对应 **`PWR-TRK-CONSIST-01`**（规则 42），过孔孔径 / 焊环对应 `DFM-VIA-02`；阶段 7 铺铜对应 `PCB-POUR-NONE`（`pour_create` 已 supported）；阶段 8 对应 `EDA-DRC-01`、`PCB-UNROUTED-01`。
**算不了的**：`PCB-POUR-EDGE` / `PCB-POUR-CLASH` 依赖铺铜精确顶点（官方 `discretize()` = `Not implemented`），遇 `geometryEstimated` 一律跳过，不猜。

---

## 3. 提示词模板

### 3.1 三段式（FOC 案例；作者自述 3 轮 / 约 2 小时 / STM32G431 四层板，本工程未复现）

1. **需求 + 先梳理后询问**
```
使用 kicad-design 技能，帮我设计一个 FOC 电机控制板卡，主控使用 STM32G 系列，具体设计需求你不清晰的可以先梳理后询问我。
```
2. **按模型给出的选项逐项确认规格**
```
24V 标称、18–30V 直流输入、5A 相电流、单路三相电机、预留霍尔，支持 CAN、UART 调试和 SWD 烧录
```
3. **启动独立审查并优化**
```
好，启动子 agent 审查下原理图设计和 pcb 布局布线是否合理，进行优化
```

### 3.2 用 skill 的入门模板（5 键键盘案例）
```
使用 easyeda-design 技能，设计一个 USB 键盘 PCB 工程，主控使用 STM32F103，预设一排 5 个机械键盘轴，Typec 口接电脑供电使用，具体设计需求你不清晰的可以先梳理后逐一询问我，先做计划。
```

### 3.3 不用 skill 的逐步优化提示词（自然语言路线）

| 观察到的现象 | 提示词 |
|---|---|
| 元器件摆放混乱 | 让 AI 按模块摆放器件，绘制主路径和各支路 |
| 模块没划分 | 让 AI 确定分页、模块边框、器件朝向、信号流向和文字位置 |
| 方案可行性不确定 | 让子 Agent 审查电路正确性和图纸质量，修复后复查 |
| PCB 同类问题 | 板框设计、固定孔大小、预摆放、预布线逐步调优 |

**通用句式**：`具体设计需求你不清晰的可以先梳理后逐一询问我，先做计划` —— 把「先问再做计划」写进第一句，避免模型自行补全规格。

---

## 4. FOC 案例提炼的可执行设计做法（**实践做法，非门限**）

案例：STM32G431 单路三相电机 FOC 控制板，4 层，M3 安装孔，霍尔接口，CAN / UART 调试 / SWD。

| 案例做法 | 具体数值 | 可关联的工程规则 / 官方依据 | 性质 |
|---|---|---|---|
| 高低压分区；H 桥 / 逆变桥靠近电机端子；供电口在上方；左侧功率、右侧主控 | — | `wiki/` 模块化设计页、`SI-PWR-02` | 布局原则，无几何门限 |
| 主电流路径全程等宽，避免「宽主线 + MOSFET 焊盘处细颈」 | 三相主线在背面，每相 **2.6 mm** | `PCB-PWR-WIDTH`、`DFM-TRK-01` 判载流；**`PWR-TRK-CONSIST-01` 现可判段间不一致** | 案例值；>1A 仍按 IPC-2221 与当前规则配置计算 |
| 顶层转底层换层时按电流分担过孔 | 每相 **8 个过孔** | `DFM-VIA-02` 只管孔径 / 焊环 | 过孔数量本工程**无规则**，不得据此生成 finding |
| 四层板分层隔离大电流与小信号 | L1 元件 + 信号 / L2 大面积铺地（就近回流） / L3 部分铜给三相桥供电 / L4 电机输出 | `wiki/return-current-path.md`、`wiki/laminated-structure.md`、`wiki/power-supply-refrence-plane.md` | 叠层策略 |
| 丝印清晰、模块分区、器件对齐 | — | `DFM-SILK-01`（仅丝印压焊盘） | 部分可查，其余人工核查 |

**判据**：以上任何数值都不得当作 DRC 门限。冲突顺序恒为 `pcb_Drc.getCurrentRuleConfiguration()` > 工程规则注册表 > 官方推荐值 > 第三方案例值。

---

## 5. 落地到本工程（LCEDA Co-Design Agent）

| 本工程链路 | 承接的阶段 | 现状 |
|---|---|---|
| 采集 `/api/live/capture` | 阶段 1 确认约束（板框 / 器件 / 网络） | supported，需同文档断言 |
| 定位 `/api/official/locate` | 阶段 2–3 模块预布局核查 | supported |
| 修复 `/api/engine/repair/*` | 阶段 4、7、8 的规则判定 | 规则目录已对齐为 **50 条**（2026-12-16 实测 `/api/v1/rules`，含 8 条几何红线），多条只报告不改 |
| 写回 `/api/live/apply` | 阶段 4 线宽、阶段 7 建铺铜 | `track_width` / `pour_create` supported，必须包命令组事务并过 `gateWrite()` |
| **分阶段画板 `/api/v1/tools/staged-design`** | 阶段 2–6（预布局 / 预布线 / 写入 EDA） | **阶段 A 已落地**：四阶段管线 + LCSC 选型门禁 + `preserveFootprints` + 每阶段回读自审（B-#1 决策的最终形态） |
| **同步后收敛 `/api/cli/sync-project`（`autoConverge`）** | 阶段 8 工程验收 | **阶段 A 已落地**：只对 `supported` 违规项事务修补 + 独立只读 DRC 复读；`experimental`/`unknown` 转人工确认 |
| **独立审查** | 阶段 8 | 已覆盖：`/api/v1/tools/audit`、`/api/v1/subagent/invoke`、MCP `lceda_audit_codesign`（B-#3 决策） |
| **原理图摆件** | 阶段 1–5 | `schematic.write` = `experimental`，需人工批准；`simulation.ngspice` 仍 `unsupported` |

| **制造导出（阶段 B 新增）** | 阶段 8 工程验收交付 | `POST /api/export/manufacture` 同步只读导出 BOM/Gerber/PnP + Gerber 层校验；`export.gerber` / `export.bom` 已升 `supported`（`verifiedAt 2026-12-11`）。长链路走 `POST /api/jobs/export-manufacture`（`202` + `pollUrl`）异步队列 |
| **异步长任务（阶段 B 新增）** | 阶段 2–8 全链路 | `POST /api/jobs/sync-project` / `/api/jobs/export-manufacture` → `src/engine/taskQueue.ts` 串行 FIFO（落盘、可取消）→ `GET /api/jobs/:id`；解决 CLI 单次 8–20s 限制 |
| **量化基准 + 真实 MCP E2E（阶段 C 新增）** | 阶段 8 工程验收 | `npm run benchmark` → `data/benchmark/latest-report.json`（4 板：心形 NFC 裸焊盘 / STM32 最小系统 / TPS54302 Buck / ESP32-S3 RF，`boardsPassed=4/4`、`totalOverlaps=0`、缺陷召回 `3/3 (100%)`；2026-12-16 二轮分数 89 / 100 / 92 / 79）；`npm run verify:mcp` 拉起真实 Stdio 子进程验证 **31 工具 / 50 规则**。**这些是评测指标，不是 DRC 门限**；基准召回还反哺修复了 `DFM-VIP-01` / `DFM-ACUTE-01` / `DRC-CLR-01` / `SI-ANT-01` / `DFM-RIGHT-01` / `DFM-STUB-01` / `DFM-TEE-01` / `SI-GUARD-01` 的自动布局器生成缺陷 |

**不承接**：全无人值守的自动布局布线、**第二套 HTML 预布线中间层**（决策不变，阶段 A 复用现有底座）、铺铜精确几何（官方 `discretize()` 未实现）、`MFG-GATE-01`（交付校验纳入审查规则，导出能力虽已 supported 但该规则仍无）。这些阶段只给人工操作指引；`experimental` 能力未经审批不生成 finding、不自动改板。

> **旧表述已作废**：「导出 `unknown` / 接口返回暂不提供」「暂无异步任务队列 / L3 闭环缺它」—— 阶段 B 已把导出转正并落地持久化队列。

**第三方评价的处置（B-#2 = NO-GO）**：文章 B 对「立创EDA 专业版 V4.1.105 CLI 效果差点意思」是作者实测、**本工程未复现**；本工程基线为 V4.1.126，不把该评价记为本工程限制，仅保留 `source-digest.md` 的客观标注。

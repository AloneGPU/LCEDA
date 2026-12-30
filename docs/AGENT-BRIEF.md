# AGENT-BRIEF — 工程交接简报

备料用独立的 `lceda_plan_restock` 或 `POST /api/v1/tools/plan-restock`。遇到未定料号先补齐映射。商城授权与离线核算分开，见[备料与询价指南](LCSC-PROCUREMENT.md)。

> 目的：让新接手的 agent 用 ~2k token 获得"读代码看不出来"的知识。**代码本身不要我描述，你自己 grep。**
> 维护规则：只写「现象 ↔ 真相 ↔ 对策」和「为什么这样做」，不抄实现。
>
> **规则知识体系的单一来源是项目 skill**：`.workbuddy/skills/lceda-pcb-design-rules/`
> （**50 条**规则全表、能力台账、**19 条**官方 API 陷阱、故障纠错手册、官方指导↔规则对照、72 页官方 wiki 语料 + **34 图逐张 OCR 转录**、893 方法 API 索引）。
> 本文件里的规则摘要只是索引，**以 skill 为准**；查官方依据用 skill 的 `scripts/lookup.py`，查官方方法用 `lookup.py --api`。
>
> **并行开发分工与文件所有权见 `AGENTS.md` 第 2 节**。本文件由 WorkBuddy 维护，核心代码由 Antigravity 负责；代码侧变更后按该节的同步触发点通知本端更新。
> 同步记录：14:58 按 14:42 回信（P0–P2）；15:5x 按 15:45 / 16:00 回信（42 规则 + 阶段 A）；16:4x 按 16:23 派单（F-#2 OCR）与 16:35 回信（阶段 B）；17:3x 按 17:12 回信（阶段 C）完成第五次同步并收口；**2026-12-15 20:2x 按 12-12 20:06 / 20:22 与 12-14 16:18 三条回信完成第六次同步**：补陷阱 #17–#19（19 条）、统一客户端 4.1.128.eafc08c8 与 MCP 31 工具口径、补 `/api/cli/detect` 与 3 个探测脚本。当前口径以本节 + Skill + `AGENTS.md` 为准，README 15.15 及更早章节为历史快照不回改。**2026-12-16 二轮收口**：规则 **42→50**（新增 8 条几何规则已补断言）；修正 3 类规则误报豁免（焊盘/过孔引线不算碎段与直角、端点落焊盘/过孔不算 T、SI-GUARD 用 2.54mm 环带 + 相邻间距）；生成器内化 135° 倒角与晶振 GND 包地；`dist/` 重建；3102 live 复验（MCP 31 工具 / 50 规则）。当前口径以本节 + Skill + `AGENTS.md` + `README.md` 15.18 为准。

---

## 1. 能力边界

**能做**（已真机验证）：读画布实况（器件/网络/走线/焊盘/过孔/铺铜计数 + 板框 + 官方 DRC）、按网络定位并高亮导航、改线宽、建铺铜、**删铺铜**、**移器件**、事务回滚、撤销整组、**只读导出 Gerber / BOM / PnP 并校验层完整性**。

**阶段 A 能做（2026-12-11，Antigravity 实测、我方静态核对）**：
- **分阶段可控画板**：`POST /api/v1/tools/staged-design`（`schematic` / `placement` / `routing` / `full` 四阶段），内置 LCSC 选型校验与补全门禁 `verifyAndEnrichDesignParts`、`placement → routing` 沿用审定后的 `preserveFootprints` 坐标、每阶段确定性回读自审。方法论 Skill「HTML 预布线」的最终落地形态（B-#1 从 GO 变已实现，复用底座、不另建中间层）。
- **同步后 DRC 自动收敛**：`POST /api/cli/sync-project` 的 `autoConverge?: boolean` 只对 `supported` 违规项（`track_width` / `pour_create`）走事务修补 + **另起独立只读 DRC 复读**（避开陷阱 #7），回传 `convergence`。`experimental` / `unknown` 转人工确认。详见 `engineering-rules.md` 5.1。

**阶段 B 能做（2026-12-11 16:35，Antigravity 实测 / 我方只读与静态核对）**：
- **持久化串行异步队列**（FIFO，`concurrency=1`，落盘 `data/engine/jobs.json` + `jobs.jsonl`，重启不丢）：长链路不再塞进单次 8–20s CLI。`POST /api/jobs/sync-project` / `POST /api/jobs/export-manufacture` 返回 `202` + `pollUrl`，轮询 `GET /api/jobs/:id`，可 `POST /api/jobs/:id/cancel`。
- **制造导出转正**：`export.gerber` / `export.bom` 由 `unknown` → **`supported`**（`verifiedAt 2026-12-11`）。Gerber ZIP `1,292,205 B` / 13 文件、7 类必检层齐备；BOM `3,678 B` / 20 行、PnP `16,610 B` / 33 行。`POST /api/export/manufacture` 为同步只读导出 + 层校验。
- **另 2 项转正**：`pcb.write.pour_delete`（探针铺铜定点删 + 独立复读）、`component.modify`（R1 位移 + 撤销还原）。
- **ROADMAP_GAPS 现剩 4 项**：`schematic.write` / `erc.run` / `simulation.ngspice` / `kicad.capture`（`export.gerber` 已移除）。

**阶段 C 能做（2026-12-11 17:12，Antigravity 实测 / 我方只读与静态核对）**：
- **4 板量化基准**：`npm run benchmark`（`scripts/benchmark-boards.ts`）→ `data/benchmark/latest-report.json`。**2026-12-16 二轮 live 实测**（`generatedAt 2026-12-16T10:42:19.398Z`）：`nfc_heart_bare_pads`（4 器件 / 2 裸焊盘 / 26 走线 / **89 分** / 1 error / 4 warnings）、`stm32_minimal_system`（13 器件 / 55 走线 / 33 过孔 / **100 分** / 0 错 0 warning / `J1.x=7.4mm`）、`buck_tps54302_power`（6 器件 / 16 走线 / **92 分** / 4 warnings / `safeRepairIntents=3`）、`esp32_s3_rf_usb`（5 器件 / **79 分** / 缺陷召回 `3/3` / 7 errors 0 warning）；`boardsPassed=4/4`、`totalOverlaps=0`、`defectRecallRate="3/3 (100%)"`。评分是工程自检指标，不是 DRC 门限。
- **基准反哺修复的真实引擎缺陷**：`autoLayoutEngine.ts` 新增 `padMask` 禁孔掩码（消除 `DFM-VIP-01`）、off-grid 焊盘引出段改正交 L 型拐角（消除 `DFM-ACUTE-01`）、GND 扇出 `hasTopClearance` 多半径避让（消除 `DRC-CLR-01`）；`circuitBlocks.ts` 按 `keepoutZones`（`ALL`/`BOTTOM`）裁减默认 BOTTOM GND 铺铜边界（避免干净 ESP32-S3 模块触犯 `SI-ANT-01`）。
- **真实 Stdio MCP E2E**：`npm run verify:mcp`（`scripts/verify-mcp-e2e.ts`）拉起 `mcp/lceda-mcp-server.mjs` 真实子进程走 JSON-RPC 2.0，验证 `listTools` **31 工具**、`lceda_list_rules` **50 规则**、`lceda_staged_design` 生成 5 条 `pcbTracks`、`lceda_audit_design` 检出 3 条缺陷（**2026-12-16 18:39 二轮 live 重跑 PASSED**，`toolCount=31` / `rules=50` / `stagedTracks=5` / `auditFindings=3`）。
- **评测指标（`layoutScore` / 缺陷召回率）是工程自检数据，不是 DRC 门限**，不得写进 `capabilities.ts` / `ruleRegistry.ts`。
- **阶段 D / AI 画板规范性（2026-12-16 二轮）**：规则目录 42→**50**（新增 `DFM-RIGHT-01` 直角 / `DFM-DIAG-01` 长斜线 / `DFM-STUB-01` 碎段 / `DFM-DEAD-01` 死端 / `DFM-TEE-01` T 型 / `DFM-CROSS-01` 穿器件 / `DFM-REDUNDANT-01` 冗余双线 / `SI-GUARD-01` 晶振包地）。规则语义已对齐知识库：焊盘/过孔引线不算碎段与直角、端点落焊盘/过孔不算 T；SI-GUARD 统计晶振焊盘外围 2.54mm 环带内的 GND 过孔，要求 ≥8 个且相邻最近间距 ≤2.54mm。生成器已合规：`autoLayoutEngine` 做 45° 倒角后处理 + 晶振 GND 包地过孔；`circuitBlocks` 移除 ESP32 块内悬空 3V3 线；`verify-core` 新增 8 条规则合成命中、3 类误报豁免与生成器合规断言；`verify-engine` 与 `verify-mcp` 断言已同步 50。

**受控能做**（`experimental`，过 `gateWrite()` 返回 `requiresApproval: true`，**必须人工批准**）：
- **原理图写入**（`schematic.write`）：`lib_Device.getByLcscIds`/`search` → `sch_PrimitiveComponent.create` → `toAsync().setState_Designator()` → `sch_PrimitiveWire.create`。

**不能做**：
- 铺铜精确几何（官方 `discretize()` 返回 `Not implemented`，只有参数化轮廓）
- 元件库/符号图形采集（只有拓扑，没有图形）
- `simulation.ngspice`（`unsupported`，命中即拒）
- 把 `MFG-GATE-01`（交付校验纳入审查规则）当成已实现 —— **导出能力已 supported，但这条规则仍无**

> 旧限制「导出接口返回暂不提供 / 层完整性未核」「暂无异步任务队列 / L3 闭环缺它」**已作废**，别再照抄。

---

## 2. 四条链路（改哪条看哪条）

```
① 采集  /api/live/capture   → lcedaLiveCapture.ts  → 生成工程快照 JSON
② 定位  /api/official/locate → officialLocator.ts   → 选中 + 高亮 + navigateTo
③ 修复  /api/engine/repair/* → repair.ts + officialRepair.ts → 计划 → 脚本
④ 写回  /api/live/apply      → lcedaApply.ts → 事务脚本 → 执行 → 复采比对
                                  ↑ 全部经 engine/execution.ts 编排：
      validate → authorize(gateWrite) → lock → snapshot → apply → recapture → verify → commit/rollback
```

另有两条增量链路（归 Antigravity）：
- **分阶段设计**：`POST /api/v1/tools/staged-design` → `autoLayoutEngine.ts` 四阶段管线 → `POST /api/cli/sync-project`（可带 `autoConverge`）→ `syncConvergence.ts` 收敛闭环。复用 ①–④ 底座。
- **异步长任务 / 制造导出**：`POST /api/jobs/*` → `src/engine/taskQueue.ts` 串行 FIFO → `executeSyncProjectJob` / `src/lib/manufactureExport.ts`（BOM/Gerber/PnP + 层校验）→ `GET /api/jobs/:id` 取结果。

所有对画布的访问都收敛为一件事：**生成一段 JS，交给 `lceda-pro invoke` 执行**。脚本里只有 `eda.*` 官方对象，没有 Node 能力。

---

## 3. 文件地图

> 行数为 2026-12-11 我方实测；对方持续改代码，**行数只作量级参考，别当门限**。

| 路径 | 行 | 职责 | 何时读 |
|---|---|---|---|
| `server.ts` | 3421+ | 全部 HTTP 路由 + 前端中间件（阶段 B 新增 `/api/jobs` 族与 `/api/export/manufacture`） | 只 grep 路由名，别整读 |
| `src/App.tsx` | 2109 | React 界面（分阶段预览与一键推进、DRC 收敛提示） | 只在改 UI 时 |
| `src/components/AgentPanel.tsx`（升级） | — | 分阶段预览与推进按钮、收敛提示 | 改交互时 |
| `src/lib/lcedaLiveCapture.ts` | 1563 | **采集**：文档选择、同文档断言、各图元读取；多边形 `board.outline` + 独立裸焊盘 `pcb.customPads` 回采 | 改采集/加字段时必读 |
| `src/lib/officialRepair.ts` | 707 | 修复计划生成 + 部分写回脚本 | 改修复逻辑时 |
| `src/lib/officialApiCatalog.ts` | 419 | 官方 API 目录检索（含中文同义词） | 查"官方有没有某接口"时 |
| `src/lib/officialApiCatalog.generated.json` | — | 714 类型 / 119 命名空间 / 118 类 / **893 方法** 全量目录 | 别整读；用 `lookup.py --api` 查索引 |
| `src/lib/lcscLookup.ts`（升级） | 560 | 立创商城器件检索 + `verifyAndEnrichDesignParts` 选型校验/补全门禁 | 查器件 / `search-lcsc` / staged-design |
| `src/lib/lcedaWikiSkills.ts` | — | **运行时薄结构化索引**，驱动 Web 前端与 `/api/v1/wiki-skills` `/wiki-guidance`；全量真源仍是 skill 的 72 页 | 改 wiki 检索前端时 |
| `src/lib/autoLayoutEngine.ts`（阶段 C 再升级） | 2176+ | 模块化布局 + 2 层 0.5mm 网格 A* 避障走线；四阶段管线 + `preserveFootprints`；**阶段 C 反哺修复**：`padMask` 禁孔掩码、off-grid 正交 L 拐角、GND 扇出 `hasTopClearance` 避让；**2026-12-16 二轮**：A* 走线 45° 倒角（135° 钝角）后处理 + 晶振 GND 包地过孔阵列（`smoothTrackCorners` / `auto-guard-via-*`） | 改自动布局布线 / 分阶段设计 |
| `src/lib/circuitBlocks.ts`（阶段 C 升级） | — | `instantiateCircuitBlock` 默认 BOTTOM GND 铺铜按 `keepoutZones`（`ALL`/`BOTTOM`）裁减边界，避免侵入 RF 净空 | 改电路块 / 默认铺铜 |
| `src/lib/syncConvergence.ts` | 225 | 同步后 DRC 自动收敛调度与五态能力门禁（`autoConverge`） | 改收敛闭环时 |
| `src/lib/skillBundleBuilder.ts` | 342 | 前端导出独立 Skill Zip 包；**`?raw` 静态导入根目录 4 个 `references/lceda-wiki-*.md`** | 改导出/打包时 |
| **`src/engine/taskQueue.ts`（阶段 B 新增）** | — | 持久化串行 FIFO 异步队列（`concurrency=1`，`jobs.json`/`jobs.jsonl`），含取消/完成状态机 | 改长任务编排时 |
| **`src/lib/manufactureExport.ts`（阶段 B 新增）** | — | 只读导出 BOM/Gerber/PnP + **UTF-16LE BOM 解码** + Gerber 7 类层校验 | 改导出 / 排 BOM 乱码时 |
| `src/engine/execution.ts` | 428 | 写操作编排与状态机 | 改执行流程时 |
| `src/domain/model.ts` | 362 | ChangeSet / ExecutionRecord / Task 类型 | 加类型时 |
| `src/domain/capabilities.ts` | ~300 | **能力五态台账 + gateWrite() + ROADMAP_GAPS**（阶段 B 4 项转正） | 每次改能力状态都要动它 |
| `src/adapters/lceda.ts` | 322 | 唯一知道 `globalIndex` 等官方字段的地方 | 加适配方法时 |
| `src/lib/officialLocator.ts` | 310 | 定位脚本生成 | 改定位时 |
| `src/lib/lcedaApply.ts` | 303 | 写回脚本生成（含事务包装） | 改写回时 |
| `src/lib/circuitInsight.ts` / `src/components/ComponentInsightCard.tsx` / `src/lib/componentInsightShare.ts` | 新增 | 画布器件点读、网表连接证据、串联 LED 装配候选、双模型对照及独立 HTML / CSV 导出；决策按连接签名失效保护，分享页不带 API Key | 改器件解释 / 装配决策 / 分享时 |
| `src/engine/repair.ts` | 292 | 修复任务与 DRC 违规对接 | 改自动修复时 |
| `src/engine/ruleRegistry.ts` | 220 | **50 条规则** + 证据要求 + 版本（动态消费 `RULE_CATALOG`，`:4` 仅注释无阈值逻辑） | 加规则时 |
| `src/lib/edaAnalyzer.ts` | 3406 | `RULE_CATALOG` 规则源 + 动态门限（`:663` `decapMarginMm`、`:717` `diffSkewLimitMm`）+ `PWR-TRK-CONSIST-01`（`:1047-1084`） | 加规则 / 改门限时 |
| `mcp/**`（Antigravity 独占） | — | MCP server（**31 tools**，阶段 B 新增 `lceda_job_submit` / `lceda_job_status`）、规则离线镜像（50 条）、CLI 脚本 | 改 MCP / CLI 适配时 |
| `scripts/verify-*.ts`、`scripts/drill-phase-b-capabilities.ts`（新增） | — | 自检（core / cli / engine / official）+ 阶段 B 能力实测脚本，改完必跑 | 加断言时 |
| **`scripts/benchmark-boards.ts`（阶段 C 新增）** | — | 4 板协同设计量化基准（`npm run benchmark`），输出 `data/benchmark/latest-report.json` | 跑全量基线 / 核对评测指标 |
| **`scripts/verify-mcp-e2e.ts`（阶段 C 新增）** | — | 真实 Stdio MCP 子进程 JSON-RPC E2E（`npm run verify:mcp`）：31 工具 / 50 规则 / 5 tracks / 3 findings | 验证 MCP 链路 |
| **`scripts/detect-easyeda-cli.{ps1,sh,cmd}`（12-14 新增，Antigravity 独占）** | — | 官方 `easyeda/easyeda-cli-skill` 机制原生整合：跨平台只读探测，区分 `lceda-pro` 国内版 / `easyeda-pro` 国际版，不混用会话、不强行下载、不写死安装路径 | 查 CLI 安装 / 版本门限 |
| **`data/benchmark/latest-report.json`（阶段 C 产物）** | — | `generatedAt` / `boardsTested=4` / `boardsPassed=4` / `totalOverlaps=0` / `defectRecallRate="3/3 (100%)"` / `results[]` | 引用 4 板指标时读它，别凭记忆 |

**已删除**：`src/components/OfficialApiExplorer.tsx`（前端主导航「官方 API」页签已移除）；`src/lib/officialApiClient.ts` 保留但移除 6 个未引用导出。

**根目录 `references/lceda-wiki-*.md`（4 个合并稿）必须保留**（E-4 决策，我方实测核对）：`src/lib/skillBundleBuilder.ts:9-12` 通过 `?raw` 静态打包导入这 4 个文件，用于前端导出独立 Skill Zip 与 `vite build`。**勿删除、勿清空正文**。文档/语料主真源仍是 Skill 的 72 页 wiki，两者互指 —— 「可归档/改指针」的口径已作废。

---

## 4. 官方 API 陷阱清单（19 条，全部真机撞出来的，别重犯）

1. **图元 ID 是 `globalIndex`**，不是 `primitiveId`、不是 `uuid`。只读 `getState_PrimitiveId` 会得到空串 → resolvedIds 恒为 `[]`，表现为"静默成功但什么都没选中"。
2. **`getAllNets()` 返回对象数组** `{net, color, length}`，网络名在 `.net`；直接当字符串用会全变成 `[object Object]`。
3. **`getAllPrimitivesByNet()` 的包装对象不带几何访问器**，读线宽恒为 0。真值要 `pcb_PrimitiveLine.get(ids)` 二次查询；坐标在 `pathString: [[x,y,'L']]`。
4. **板框不在 `pcb_PrimitiveLine`**，在 `pcb_PrimitivePolyline` 的 **layer 11**。在 Line 里找 layer 11 永远 0 条。
5. **多边形 `['R', x, y, w, h, ...]` 的 y 是上边缘**，矩形向下延伸（`y-h .. y`）。按"左下角"理解会把整块板推到画布外。这不是猜的：板框 y=3895/h=1814.8 → 板体 2080–3895，与板上走线 y 范围 2103–3878 吻合。
6. **`rebuildAllCopperRegions()` 自己形成一个命令组**。"建铺铜 → 重建 → 撤销"要撤销**两次**。
7. **`commitCommandGroup()` 之后，同一次 invocation 内 `getAll()` 仍返回旧值**（枚举滞后）。验证必须另起一次 `invoke`。**`autoConverge` 的独立只读 DRC 复读正是为此设计**。
8. **关闭的命令组再 commit 会抛 `[CONFLICT]`**，可用于探测"是否已提交"，不能用于重试。
9. **`getState_ComplexPolygon().getSource()` 只给参数**（如 `["R",1050,-775,2970,1970,0,0]`），`discretize()` = `Not implemented`、`getBoundingBox()` = `null`、`getCenter()` = `{}`。**顶点拿不到，几何相交算不了**，不要从参数反推。
10. **同一采集内器件/走线/铺铜必须来自同一文档**。曾真实出现 PCB2 的 69 器件配 PCB1 的 2 铺铜。读几何前做 `actDoc(审计uuid)` + 重读器件数比对，不一致**整批不取 + 中文警告**。
11. **定位的前置条件是"文档已就绪"，不是"会话活着"**。编辑器没打开任何工程时 `openDocument` 报参数为空。
12. **headless 会话会消失**。用户图形客户端 session（`origin: user`）更稳。
13. **`lib_Device.getByLcscIds()` 返回对象有嵌套字段**：`footprint` / `manufacturer` 可能是 `{ uuid, name }` 对象；返回项未必回填 `supplierId`，需按请求 ID 索引保底并取 `.name`。*Antigravity 实测，我方未独立复验。*
14. **Layer 11 异形板框多边形含字符串指令 token**：`getState_Polygon()` 数组里穿插 `'L'` 等命令字符串，不能固定步长 `i += 2`，须跳过字符串 token 再成对取 `(x, y)`。*Antigravity 实测，我方未独立复验。*
15. **原理图批量摆件用 `sch_PrimitiveComponent.create`，不是 `sch_SourcePrimitiveComponent.add`**：先经 `lib_Device.getByLcscIds`/`search` 取真实器件句柄再 `create`，用 `toAsync().setState_Designator()` 设位号。*Antigravity 实测，我方未独立复验。*
16. **V4.1.126 的 BOM / PnP CSV 默认 UTF-16LE（带 `FF FE` BOM）+ Tab 分隔**：按 UTF-8 解码会产生 `\u0000` 空字符、内容全乱；按逗号切分只得 1 列。须先探测 BOM 再 `utf16le` 解码，分隔符用 `/[,;\t]/`；见 `src/lib/manufactureExport.ts:215-229`。*阶段 B Antigravity 实测，我方静态核对解码函数属实。*
17. **`eda.dmt_Pcb.getAllPcbsInfo()` 是复数 `Pcbs`**：写成 `getAllPcbInfo()` 静默 `undefined` / 报错。遇「静默成功但没数据」先核对方法名。*12-12 20:06 回信，Antigravity V4.1.126 实测 / 我方静态核对。*
18. **`eda.pcb_Drc.checkDetailed()` 返回状态对象 `{ state, totalCount, failedItems, violations }`，不是数组**；直接遍历报 `not iterable`，取 `.violations` / `.failedItems`。`getState_Polygon().polygon` 同 #14 含 `'L'` 指令 token，须跳过非数字字符串后成对解析 `(x, y)`。*12-12 20:06 回信，同上。*
19. **`eda.pcb_Document.startAutoRouting()` 优化等级与轮询窗口**：`ULTRA_FAST` 用 `{ optimization: 2 }`、`COMPLETION` 用 `{ optimization: 1 }`，`optimization: 3` 易失败/卡死；`getAutoJobStatus(jobId)` 用 `2000ms` 轮询、`135s` 超时（`invokeScript` 设 `240_000ms`）。*12-12 20:06 回信，同上。* **注意**：#19 涉及官方内置自动布线，硬约束「严禁 AI 调用内置自动布线」不因此放宽，普通板仍走本地路由 / 人工走线；症状对照见 `failure-playbook.md` I 节。

---

## 5. 能力台账（`src/domain/capabilities.ts`）

五态：`supported` / `experimental` / `undocumented` / `unsupported` / `unknown`。每条带 `evidence` + `verifiedAt`（30 天过期）+ `risk`。`gateWrite()`：`supported` 直接放行；`experimental` 放行但 `requiresApproval: true`；其余拒绝。

当前关键状态（阶段 B 后）：

| 能力 | 状态 |
|---|---|
| 读画布 / 定位 / 官方 DRC | supported |
| `pcb.write.track_width` / `transactional_group` / `undo_group` | supported |
| `pcb.write.pour_create` | supported |
| **`pcb.write.pour_delete`** | **supported**（阶段 B 转正，定点删 + 独立复读） |
| **`component.modify`** | **supported**（阶段 B 转正，位移 + 撤销还原；risk：不重布线） |
| **`export.gerber`** | **supported**（阶段 B 转正，7 类必检层齐备） |
| **`export.bom`** | **supported**（阶段 B 转正，UTF-16LE BOM 已处理） |
| **`schematic.write`** | **experimental（需人工批准）** |
| `simulation.ngspice` | unsupported（命中即拒） |

**ROADMAP_GAPS 剩余 4 项**：`schematic.write` / `erc.run` / `simulation.ngspice` / `kicad.capture`。

**改能力状态必须同时给 evidence 和 verify-engine 断言**，否则自检会红。

---

## 6. 稳定路由速查（Antigravity 提供 + 阶段 A / B 增量，实测自 `server.ts`）

严禁 AI 调用嘉立创 EDA 内置自动布线，包括同步、优化和脚本。普通板仅提供本地走线预览，实际走线需人工完成。 当前 31 个 MCP 工具，通用脚本只提供预览。

**对外稳定**：
- 健康/发现：`GET /api/health`、`/api/v1/agent-card`、`/api/v1/live-readiness`、`/api/v1/rules`（**50 条**）
- 工具/子代理：`POST /api/v1/tools/audit`、`/tools/topology`、`GET /api/v1/circuit-blocks`、`POST /api/v1/tools/apply-block`、`/tools/search-lcsc`、`/api/v1/subagent/invoke`；点读双模型对照 `POST /api/v1/tools/component-compare`（只发送选中器件摘要，要求配置对照模型）
- **分阶段设计（阶段 A）**：`POST /api/v1/tools/staged-design`（`schematic` → `placement` → `routing` → `full`，LCSC 选型门禁 + `preserveFootprints` + 回读自审）
- **异步任务队列（阶段 B）**：`GET /api/jobs`、`GET /api/jobs/:id`、`POST /api/jobs/:id/cancel`、`POST /api/jobs/sync-project`（`202` + `pollUrl`）、`POST /api/jobs/export-manufacture`（`202`）
- **制造导出（阶段 B）**：`POST /api/export/manufacture`（同步只读 BOM/Gerber/PnP + Gerber 层校验）
- Wiki/技能：`GET /api/v1/wiki-skills`、`POST /api/v1/wiki-guidance`、`/api/skills/compile`、`POST /api/datasheet/parse`
- 实况/修复：`POST /api/live/capture`、`/api/live/apply`、`GET /api/engine/status`、`/api/engine/rules`、`POST /api/engine/repair/plan`、`/repair/run`、`/api/engine/execute`
- 官方查询/定位：`GET /api/official/catalog/stats`、`/catalog`、`/class/:cls`、`/signature`、`POST /api/official/locate`、`/repair/propose`、`/repair/plan`、`/repair/apply`
- CLI：`GET /api/cli/capabilities`、`/cli/sessions`、**`GET /api/cli/detect`（12-14 新增，官方跨平台只读探测）**、`POST /api/cli/invoke`、`/cli/sync-project`（**可选 `autoConverge?: boolean`**）、`/cli/command`、`/cli/doc`、`/cli/validate-file`
- **12-12 20:06 回信新增（对方实测 / 我方静态核对路由存在）**：`POST /api/cli/optimize-loop`（真机多轮闭环优化，避开陷阱 #7）、`POST /api/review/pre-tapeout`（打板前三维交叉审查 + 5~8 项人工终检，已入 `/api/v1/agent-card`）、`GET|PUT /api/chat/memory`（双层对话与工程上下文持久化）。`EDA_TOOLS` 升级 `propose_design_plan`（`aipcb` 四要素：`assumptions` / `safetyAndProtection` / `routingFocus` / `compactPrompt` + ≤1 轮缺口追问），新增 `inspect_live_eda_board` / `run_continuous_optimization` / `run_pre_tapeout_cross_review`。
- **12-12 20:22 追记（用户授权接入运行时）**：`src/lib/preTapeoutReview.ts` 落地五条布线工整度红线 `RL-1`~`RL-5`（缺丝印图元严格标 `not_verified`，触犯 `fail` 拦为 `P0`）与 6 维度分项验收矩阵（实板验证恒 `pending`）；`skillBundleBuilder.ts` 导出 `SKILL.md` 只带轻量化指针，**不复制 388 KB 原文、不新增全局门限**。

**内部 / 兼容（不保证长期稳定）**：`/api/bridge/*`、`/api/agent/run`、`/api/review/board`、`/api/llm/test`、`/api/official/call`、`/api/official/guidance`、`/api/engine/{connect,lock,snapshots,changesets,executions}`、`/api/cli/{open,mode,session/*}`。

---

## 7. 已知未完成（别当成 bug 重新"发现"）

- 铺铜顶点/精确几何 —— 官方未实现，无解
- `MFG-GATE-01`（Gerber/BOM/PnP 交付门禁纳入审查规则）—— **导出能力已 supported，但这条规则仍无**
- 快照 ≠ 回滚。官方无"恢复采集状态"API，回滚只能靠命令组栈 + 改前原值；快照只做取证与比对
- 多处历史文案仍写".epro 轻量预览"，已按实测改过一轮，若见到旧表述按 BRIEF 第 1 节为准
- 直角 / 135° 夹角偏好、泪滴、回流路径、去耦拓扑等「官方有指导、无规则」条目 —— 见 `rule-mapping.md` 第 2 节
- **官方 wiki 254 张配图仅存 URL、未逐张 OCR**（F-#2 已完成 4 个高价值模块页共 13 图，累计 34 图已转录；若再派单优先「正文短 + 配图多」的页）

> 已完成移除：「电源走线宽一致性」→ `PWR-TRK-CONSIST-01`（规则 42，当前规则目录 50 条中的第 42 条）；「异步任务队列」→ 阶段 B 落地；「导出未核对」→ 阶段 B 转正。

---

## 8. 实测环境值

- 服务端口 **3102**（单实例，HMR 复用主 HTTP 服务，不再额外占 24678）。**2026-12-16 18:39 二轮 live 实测**：`/api/health` 200 / `v3.0.0` / `rules=50`、`GET /api/v1/rules` 200 `count=50`、`npm run verify:mcp` PASSED（31 工具 / 50 规则 / 5 tracks / 3 findings）、`LISTENING` **PID 6132**（历史 PID 26196 → 33576 → 36568 → 36956 → 6132，以最新为准）。由本会话以 `$env:PORT='3102'; npx tsx server.ts` 启动（单会话顺序接管）。
- 工作区工程「智慧交通」`501e0cbab5e8414a96d662fe62d474fe`
- 常用文档：PCB1 `379a…`（65 器件 / 1058 走线 / 2 铺铜）、PCB2 `a0d1cfc11f2c88b8`（69 / 1116 / 0 铺铜）
- 板尺寸：PCB2 87.56×46.1mm，板框源 `["R",1292.2047,3895,3447.2047,1814.8031]`（mil，y 上边缘）
- **官方客户端版本 `4.1.128.eafc08c8`**（2026-12-14 16:18 回信，`GET /api/cli/detect` 实测：命中 `lceda-pro` / `mainland` / `A:/360Downloads/嘉立创/lceda-pro/lceda-pro.exe`，`mode: ONLINE`，6 项 Source API 门限全 `true`）；`4.1.126.e878aa07` 为 12-11 实测基线，历史章节里的旧号不回改。CLI `--code` / `--ext-uuid eda --code-file` / `--fn --args` 均合法（长脚本统一用 `--code-file`）。`computeSourceApiGates(version)` 六段门限：`4.1.70` CLI / `4.1.79` waitForReady / `4.1.83` SCH_Source* / `4.1.91` pinGeometry / `4.1.106` persistReady / `4.1.118` docsConsistent（Antigravity 实测，我方静态核对 `lcedaExecutor.ts`）。
- 阶段 B 实测用会话 `78159108…`、工程「示例工程_快速入门」（`波形变换电路`），仅只读导出与命令组写回验证，已撤销还原

---

## 9. 提交前清单（8 条命令基线 + 2 条纪律，2026-12-11 17:12 阶段 C 收口）

1. `npx tsc --noEmit -p tsconfig.json` → 0 错
2. `npx tsx scripts/verify-core.ts` → 核心拓扑 / 块 / Wiki 规则 / 捕获多边形与裸焊盘 / Skill 联动 / A* 回归（含 `PWR-TRK-CONSIST-01` 细颈与短桩豁免、`SI-DIFF-03` `< 0.15mm` 回归；**阶段 B 新增队列取消/完成、Gerber 缺层拦截、UTF-16LE BOM 解码**）
3. `npx tsx scripts/verify-cli.ts` → CLI 适配 + **50** 条规则 TS↔MJS 一致（我方实测 `catalogRules: 50`）
4. `npx tsx scripts/verify-engine.ts` → **48** 全绿（我方本轮复验 48/0）
5. `npx tsx scripts/verify-official.ts` → **60** 全绿（我方本轮复验 60/0）
6. `npx vite build` → 1689 modules
7. **`npm run benchmark`** → `scripts/benchmark-boards.ts`：**4/4 PASSED**、`totalOverlaps=0`、`defectRecallRate="3/3 (100%)"`（我方实读 `data/benchmark/latest-report.json`；未主动重跑）
8. **`npm run verify:mcp`** → `scripts/verify-mcp-e2e.ts` 真实 Stdio 子进程 E2E PASSED（**2026-12-16 二轮 live 实测**：`toolCount=31` / `rules=50` / `stagedTracks=5` / `auditFindings=3`；需要 3102 已监听）
9. 动过采集 → 真采一次，器件数与文档名自洽；动过写回 → 真机写 + 撤 + 独立复读还原
10. 新增结论若来自实测，写进本文件第 4 节；若只是推测，**标明是推测**

> 对方回信标题写「9 项全量实测」，正文实列 **8 条命令 + 1 条 PID 环境项**；本端按 8 条命令 + PID 口径记录，不把环境项算作自检命令。

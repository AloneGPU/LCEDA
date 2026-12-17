---
name: lceda-pcb-design-rules
description: This skill should be used when working on the LCEDA Co-Design Agent project (嘉立创EDA 协同设计 Agent), or when answering PCB layout/routing/DFM questions for it. It bundles the project's 50 audit rules, capability ledger, 19 measured official-API traps, a symptom-to-fix failure playbook, a searchable index of the full official API catalog (893 methods), and the full 嘉立创EDA PCB design wiki corpus (72 pages, 288 image URLs, with verbatim transcriptions of 34 images across the image-only layout/routing guidance and 4 high-value module-design pages). Use it to standardise multi-agent development, validate findings against official guidance, and correct recurring errors instead of rediscovering them.
agent_created: true
---

# LCEDA PCB 设计规则与工程规范

## 目的

把两类知识集中到一个可复用包里：**（A）本工程实测出来的开发规范与纠错经验**，**（B）嘉立创EDA 官方 PCB 设计知识体系**。目标是让多个 agent 在同一套口径下开发、审查与答疑，避免重复踩坑，也避免把「看起来对」的推断当成结论。

## 何时使用

- 在 `E:/LCEDA-main/LCEDA-main` 里改采集、定位、修复、写回、规则注册表或能力台账。
- 用户问「这条 DRC / 审查结论该怎么改」「这个设计是否符合规范」。
- 遇到 `createPour` 板框找不到、定位 0 命中、铺铜串板、端口冲突、`EADDRINUSE`、`[CONFLICT]`、BOM 导出乱码等报错。
- 需要给其他 agent 写交接说明、统一术语或制定 go/no-go 判据。
- 需要用 AI agent **分阶段生成**原理图 / PCB、写提示词或编排多 agent 设计分工 → 转 `lceda-ai-design-method`（方法论层）；本 skill 只提供规则、门限与官方依据，不管生成流程。

## 使用流程

1. **先定口径**：读 `references/engineering-rules.md` 第 1–2 节（五条硬约束 + 能力台账）。任何写操作前必须确认 `gateWrite()` 状态。
2. **按症状查纠错**：报错误原文时读 `references/failure-playbook.md`，按表里的「症状原文」定位根因和处置，不要重新猜测时序问题。
3. **按规则查依据**：读 `references/rule-mapping.md`，先确认该条目是否有工程规则代码、是否可自动修、需要哪些证据。落在「官方有指导、本工程无规则」的条目，只给人工核查指引，**不生成 finding、不自动改板**。
4. **查官方原文**：用 `scripts/lookup.py <关键词>` 在 72 页语料中定位文件，然后**只读那一个文件**。禁止把整个 `references/wiki/` 目录读进上下文。
   - 图片型页面（`layout-guidance` / `routing-guidance`）的正文已全文转录在 `references/official-guidance.md`，不必再下载图片。
   - **模块化设计 4 个高价值页**（DC-DC / LDO / USB / 晶振）的配图已逐张转录在 `references/module-guidance-ocr.md`（13 图）。查这几页的图里干货先读它。
   - 其余页面的配图 URL 已列在各页末尾，按需下载查看；**未转录的图，引用时须注明「来自配图，未逐字转录」**。
   - **查「官方有没有某个方法 / 字段名 / 中文注释」**：用 `scripts/lookup.py --api <关键词>` 检索 `references/api-methods-index.md`（893 方法 / 119 命名空间 / 714 类型），定位后回到 `src/lib/officialApiCatalog.generated.json` 看完整签名；不要把 227 KB 目录整读进上下文。
5. **数值冲突时**：优先工程当前规则配置 `pcb_Drc.getCurrentRuleConfiguration()`，其次工程注册表门限，再次官方推荐值，最后才是官方截图示例值与第三方案例值。见 `rule-mapping.md` 第 3 节。注意**动态门限**：高速 SI Skill 激活时差分等长 `0.5mm → 0.15mm`、定制 Skill 激活时退耦余量 `4.0mm → 3.0mm`；`SI-DIFF-03` 的 `fixSuggestion` 已透出生效门限。**图中数值（10uF/100nF/90Ω/50-100mil 等）是教学示意，不是门限**。
6. **改代码后**：按 `engineering-rules.md` 第 6 节跑完 **8 条命令基线**（tsc → verify-core → verify-cli → verify-engine **48** → verify-official 60 → vite build → **`npm run benchmark`** → **`npm run verify:mcp`**），再加真采/真写验证，并给新坑补一条断言。

## 关键判据（不要越过）

- 写操作必须 `beginCommandGroup` / `commitCommandGroup`，失败 `rollbackCommandGroup`；**绝不 `taskkill /IM lceda-pro.exe`**。
- 图元 ID 是 `globalIndex`；板框在 `pcb_PrimitivePolyline` 的 layer 11；`['R',x,y,w,h]` 的 **y 是上边缘**；`rebuildAllCopperRegions()` 自成命令组所以撤销要两次；提交后同次 invocation 的 `getAll()` 有滞后，验证必须另起一次调用。
- 铺铜顶点拿不到（`discretize()` = `Not implemented`）。依赖 `geometryEstimated` 的几何结论一律跳过，不猜。
- 回滚靠命令组栈，不靠快照；快照只做取证与比对。
- 同一采集内几何必须来自同一文档；`src/lib/lcedaLiveCapture.ts` 的同文档断言不可绕过。
- `autoConverge` 只对 `supported` 违规项自动修补，且必须另起独立只读 DRC 复读；`experimental` / `unknown` 一律转人工确认。详见 `engineering-rules.md` 5.1。
- **长链路走 `/api/jobs` 串行 FIFO 队列，不要塞进单次 CLI**；导出 BOM/Gerber 必须校验层完整性与 UTF-16LE BOM（陷阱 #16）。详见 `engineering-rules.md` 5.2。
- **陷阱 #17–#19**（12-12 回信）：`getAllPcbsInfo()` 复数、`checkDetailed()` 返回状态对象、`startAutoRouting()` 优化等级与轮询窗口；症状对照在 `failure-playbook.md` I 节。#19 涉及官方内置自动布线，**不解除硬约束「严禁 AI 调用内置自动布线」**。
- 根目录 `references/lceda-wiki-*.md` 4 个合并稿**必须保留**（`skillBundleBuilder.ts` 用 `?raw` 打包），主真源仍是本 skill 的 `references/wiki/`。
- **阶段 C 的 4 板 `layoutScore` / 缺陷召回率是评测脚本指标，不是 DRC 门限**；`npm run benchmark` / `npm run verify:mcp` 是工程自检命令，引用数值须注明来自 `data/benchmark/latest-report.json`。
- **AI 画板规范性（2026-12-16）**：`autoLayoutEngine` 生成后必须过 `DFM-RIGHT-01` / `DFM-ACUTE-01` / `DFM-DIAG-01` / `DFM-STUB-01` / `DFM-DEAD-01` / `DFM-TEE-01` / `DFM-CROSS-01` / `DFM-REDUNDANT-01` 八条几何红线；生成器已内建 45° 倒角（135° 钝角）与晶振 GND 包地过孔（≥8 个、最近邻 ≤2.54mm）；规则侧对焊盘/过孔引线直角与碎段、端点落焊盘/过孔的 T 型做误报豁免（详见 `engineering-rules.md` 5.4 / `failure-playbook.md` J 节）。

## 资源目录

| 文件 | 内容 | 何时读 |
|---|---|---|
| `references/engineering-rules.md` | **50 条规则全表**（含动态门限与自动收敛门禁）、能力台账（**4 项阶段 B 转正**）、**19 条** API 陷阱、写操作编排、异步队列与制造导出、**8 条命令**提交清单（含阶段 C 基准 / MCP E2E）、环境值、OCR 覆盖口径 | 每次动手前 |
| `references/failure-playbook.md` | 症状 → 根因 → 处置（真实排障记录，含 G 节制造导出/队列） | 报错时 |
| `references/rule-mapping.md` | 官方指导 ↔ 规则代码 ↔ 自动修复 ↔ 证据；覆盖缺口清单 + F-#3 已落地（`PWR-TRK-CONSIST-01`，当前 50 条目录中的第 42 条）；8 条新几何规则与误报豁免见第 2 节 | 答疑 / 决定是否自动修 |
| `references/official-guidance.md` | 官方布局六步走 + 3 类布局错误 + 走线 6 原则 + 补充规范（含 10mil/20mil/135°/0Ω/Shift+B）+ 10 条走线错误，**图片全文转录** | 需要官方原文时 |
| `references/module-guidance-ocr.md` | **F-#2 成果**：DC-DC / LDO / USB / 晶振 4 页共 **13 张**官方配图逐张 OCR 转录，含图号对照、正文数值与图中数值分离、覆盖统计 | 查模块化设计页图里干货 |
| `references/api-methods-index.md` | 官方 API 893 方法 / 119 命名空间 / 714 类型的可检索索引（含中文注释） | 查「官方有没有某方法」 |
| `references/wiki-index.md` | 72 页索引（标题 / 分类 / 字数 / 配图数 / 摘要 / 源 URL） | 找页时 |
| `references/wiki/*.md` | 72 页正文 + 288 个配图 URL | 由 lookup 定位后单文件读取 |
| `scripts/lookup.py` | 关键词检索（wiki 语料 + `--api` 官方 API 索引），输出 `文件:行号:片段` | 查官方依据 |
| `scripts/verify-corpus.py` | 语料 + OCR 转录 + API 索引完整性校验（72 页 / 288 图 / 893 方法 / 34 图转录） | 改语料或索引后 |

## 语料覆盖范围与边界

- 来源栏目：`https://wiki.lceda.cn/zh-hans/design-production/pcb-design/` 下全部 72 页 —— 2 个顶层指导页、51 个知识点页、15 个模块化设计页，外加栏目页与说明页。
- **已逐张转录 34 图**：`layout-guidance`(9) + `routing-guidance`(12) 这两个正文全在图片里的页面，写进 `official-guidance.md`；**F-#2 新增** `dc-dc-moduler`(8) / `ldo-moduler`(2) / `usb-interface`(2) / `crystal-oscillator-circuit`(1)，写进 `module-guidance-ocr.md`。两组图片文件名时间戳不重合，**无重复**。
- **其余 254 图**：HTML 正文已提取为文字（约 14.7 万字符），配图以 URL 形式全部保留、按需查看；未逐张 OCR。引用图片内容时须明确说明「来自配图，未逐字转录」。
- OCR 转录遵守三条纪律：**图中文字与正文数值严格分离**、**不清晰处如实标注不臆造**、**不把教学示意数值当 DRC 门限**。
- 官方 wiki 是**设计指导**，不是本工程的 DRC 门限。引用时标明性质，不要把推荐值当强制规则。

## 维护约定

- 新增实测结论 → 追加到 `failure-playbook.md` 并在 `scripts/verify-engine.ts` / `verify-official.ts` 补断言；只写文字不写断言会在下次改动中退化。
- 能力状态变更 → 同步 `src/domain/capabilities.ts` 的 `evidence` / `verifiedAt` 与本 skill 的表格。
- 语料更新后 → 运行 `python scripts/verify-corpus.py`，页数或图片数变化时同步更新 `EXPECTED_PAGES` / `EXPECTED_IMAGES`；新增 OCR 转录时同步 `EXPECTED_OCR_IMAGES`。
- 推测与实测必须区分：任何未验证的推断都写明「推测，未验证」。

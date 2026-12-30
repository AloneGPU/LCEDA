# AGENTS.md

给接手本工程的 AI agent 的最小入口。**先读完本文件（约 2k token）再动手，不要先读 README。**

## 这是什么

嘉立创 EDA 专业版（lceda-pro）的协同设计 Agent：Node/Express + React，通过官方 CLI 桥在用户真实画布上做**定位、审查、修复**。有 Web 界面，也可纯 HTTP 调用。

## 并行开发分工（2026-12-11 起）

两个 agent 并行开发，**按文件所有权分工，同一文件不并行编辑**。

| 角色 | 负责 | 独占文件（另一方不要改） |
|---|---|---|
| **Antigravity（反重力）** | 核心架构搭建、代码编写 | `src/**`、`server.ts`、`vite.config.ts`、`package.json`、`tsconfig.json`、`scripts/verify-*.ts`、`scripts/fixtures/**`、`scripts/drill-*.js`、**`mcp/**`**（`mcp/lceda-mcp-server.mjs` 与 `src/lib/edaAnalyzer.ts` 受 `verify-cli.ts` 强绑定）、根目录 `references/**` 与 `SKILL.md` |
| **WorkBuddy（本端）** | 文档梳理、Skill 编写、语料与规范维护、轻量核对 | `AGENTS.md`、`README.md`、`docs/**`、`.workbuddy/skills/**`、`.workbuddy/skill-packages/**`、`.workbuddy/memory/**`、`scripts/collect-*.mjs`、`scripts/build-api-catalog.mjs` |

**边界**：WorkBuddy 不改 `src/**` / `server.ts`，也不自行启动 3102 服务（只做 `curl` 健康检查）。需要代码改动时，写成「现象 ↔ 期望 ↔ 建议落点」交给 Antigravity，不自己动手。

**服务与端口**：3102 单实例由 **Antigravity 独占启动**。12-10 已两次出现双方抢 3102、我方实例 `EADDRINUSE` 退出；端口 PID 多次变化说明对方会重启。冲突时先 `netstat -ano` + 查进程命令行/创建时间，**不要盲目 kill**（可能是对方的实例）。

**同步触发点**（文档记的是实测结论，代码一改就过期）：
- Antigravity 改了 `capabilities.ts` 能力状态 / `ruleRegistry.ts` 规则清单 / 新增官方 API 陷阱 / 增删 HTTP 路由 → 给信号，WorkBuddy 批量同步 Skill、AGENTS.md、BRIEF、README。
- 反过来，WorkBuddy 补了 Skill 语料或规则映射 → 告知对方按需引用。
- 文档只写「现象 ↔ 真相 ↔ 对策」与指针，**不描述实现细节**，避免先于代码变成谎言。

**给 Antigravity 的最短上下文**：只发 `AGENTS.md`（约 2k token）即可开工；要细节再发 `docs/AGENT-BRIEF.md`（约 2k）。不发 README（长篇历史）、不发 wiki 语料（14.6 万字符）、不发 `officialApiCatalog.generated.json`（227 KB）。查官方依据用 `python .workbuddy/skills/lceda-pcb-design-rules/scripts/lookup.py <关键词>`，定位后只读命中的那一个文件。

**对接信箱**：`docs/HANDOFF.md`（双向文件通道；IM/邮箱均不可用，已实测）。对方回信 14:42 / 15:45 / 16:00 / 16:23（派单 F-#2）/ 16:35（阶段 B）/ **17:12（阶段 C 全部完成）**，我方回执 15:34 / 16:15 / 17:07 / **本轮收口确认**。已按 14:42（41 条）→ 15:45（**42 条** + F-#3）→ 16:00（阶段 A：分阶段画板 + autoConverge）→ 16:35（阶段 B：异步队列 + 制造导出转正）→ **17:12（阶段 C：4 板量化基准 + 真实 Stdio MCP E2E + 引擎缺陷反哺修复）** 五轮批量同步文档与 Skill。**F-#1 / F-#2 / F-#3 与阶段 A/B/C 全部对齐，2026-12-11 双方收口**；信箱上方正文封存，勿改。若再有变动按第 2 节同步触发点另开一轮。

**2026-12-16 收口**：WorkBuddy 停摆后由同一会话接管运行侧与文档侧，完成第六轮交办的两项（`dist/` 重建至 12-16 11:56、根 `SKILL.md:127` 32→31）并同步基准分数漂移（stm32 `83→98`、esp32 `76→73`）与可复现路由口径（去重 65 条）。详见 `README.md` 15.17 与 `docs/HANDOFF.md` 12-16 条目。**当前口径：规则 50 / 陷阱 19 / MCP 31（live 印证）/ 客户端 `4.1.128.eafc08c8`。**

## 省 token 的读法

| 不要读 | 体积 | 改读 |
|---|---|---|
| `README.md` | 长篇历史说明书（约 1k 行，持续增长） | `docs/AGENT-BRIEF.md`（约 180 行，含陷阱清单 + 稳定路由速查） |
| `server.ts` | 3421 行 | `grep -n "app\.\(get\|post\)('/api/" server.ts` 取路由清单，再定点读 |
| `src/App.tsx` | 2109 行 | 只在改前端时读 |

其余多数文件在 300 行上下；少数大文件（`edaAnalyzer.ts` 3406 / `autoLayoutEngine.ts` 2176 / `lcedaLiveCapture.ts` 1563）见 `docs/AGENT-BRIEF.md` 第 3 节。行数会随对方改动漂移，只作量级参考。

## 项目 Skill（规则知识体系的单一来源）

`.workbuddy/skills/lceda-pcb-design-rules/` —— **50 条**审查规则、能力台账（**阶段 B 4 项转正**）、**19 条**官方 API 陷阱（含 12-12 回信 #17–#19）、故障纠错手册、规则↔官方指导对照、**893 方法 API 索引**（`lookup.py --api`），以及嘉立创EDA PCB 设计 wiki 全 72 页语料（288 个配图 URL，**累计 34 张图逐张 OCR 转录**：布局/走线总纲 21 + F-#2 模块化设计 13，见 `module-guidance-ocr.md`）。2026-12-16 把原「人工核查项」编译为 8 条可机检几何规则（`DFM-RIGHT-01` 直角 / `DFM-DIAG-01` 长斜线 / `DFM-STUB-01` 碎段 / `DFM-DEAD-01` 死端 / `DFM-TEE-01` T 型 / `DFM-CROSS-01` 穿器件 / `DFM-REDUNDANT-01` 冗余双线 / `SI-GUARD-01` 晶振包地），规则总数 42 → 50。

- 查官方依据：`python .workbuddy/skills/lceda-pcb-design-rules/scripts/lookup.py <关键词>`，定位后只读命中的那一个文件。
- 查官方方法/字段：`python .workbuddy/skills/lceda-pcb-design-rules/scripts/lookup.py --api <关键词>`。
- 改语料/索引后：`python .workbuddy/skills/lceda-pcb-design-rules/scripts/verify-corpus.py`。
- 分发给其他 agent：`.workbuddy/skill-packages/lceda-pcb-design-rules.zip`（同步后需重新打包）。
- **不要在对话里重述这些规则**，让 skill 承载；本文件只做指针。
- **wiki 语料单一真源**（2026-12-11 双方确认）：全量文档以本 skill 的 `references/wiki/`（72 页 + `lookup.py`）为准；`src/lib/lcedaWikiSkills.ts` 只是驱动前端的运行时薄索引；**根目录 `references/lceda-wiki-*.md`（4 个合并稿）必须保留**（E-4 决策，我方实测 `src/lib/skillBundleBuilder.ts:9-12` 用 `?raw` 静态导入，删了会破坏前端导出 Skill Zip 与 `vite build`），两者互指即可。

另有 `.workbuddy/skills/lceda-ai-design-method/` —— **AI 驱动 EDA 设计方法论**（原理图 / PCB 各 8 阶段流程卡、三段式提示词模板、FOC 案例设计做法），来源为两篇第三方实践文章，**非官方规范、非门限**。方法论的「分阶段确认」已由 Antigravity 阶段 A 落地为 `POST /api/v1/tools/staged-design`，**复用现有底座，不另建 HTML 中间层**。

2026-12-12 新增第三套 `.workbuddy/skills/pcb-revision-release/` —— **跨 EDA 全流程交付合同**（用户提供的 `2026.12.10.1` 修订 10 内化版）：原文全文 388 KB / 3,203 行、120 标题与 37 锚点行号索引、按附录 E 提取的 **5 段内嵌 EDA 助手**（SHA-256 与附录 D 逐段一致）、4 段验收样例脚本、执行合同 / 平台接入 / 验收样例三类提炼文档。查跨 EDA 交付、制造与首板、CCC、布线工整度红线用 `python .workbuddy/skills/pcb-revision-release/scripts/lookup.py "<关键词>"`，命中后**只读** `references/source-full.md` 对应行段；改包后 `python scripts/verify-skill.py`（`--run-samples` 追加样例自测）。分发包 `.workbuddy/skill-packages/pcb-revision-release.zip`（241,605 B / 19 文件）。**三套 Skill 不合并、各自互指**：门限与官方依据 → 规则 Skill；生成流程与提示词 → 方法论 Skill；全流程交付合同与验收判据 → 本包。原文客户端实测为 4.1.60 / 基线 V4.1.70，**不是本工程 12-11 基线 V4.1.126，也不是 12-14 本机实测 4.1.128.eafc08c8**，两边数值不混用。

**AI 画板规范性（2026-12-16 二轮收口）**：`autoLayoutEngine` 已把知识库内化为生成约束——对 A* 网格走线做 45° 倒角（135° 钝角）后处理，并给晶振自动布置 GND 包地过孔阵列；`verify-core` 断言生成板不出现 `DFM-RIGHT-01/ACUTE-01/DIAG-01/STUB-01/DEAD-01/TEE-01/CROSS-01/REDUNDANT-01`，并回归 8 条新规则与 3 类误报豁免（焊盘/过孔引线不算碎段与直角、端点落焊盘/过孔不算 T、SI-GUARD 用晶振焊盘外围 2.54mm 环带 + 最近邻间距）。

2026-12-16 新增第四套 `.workbuddy/skills/easyeda-schematic-net-fanout/` —— **EasyEDA 原理图放置与网络扇出工作流**（官方仓库 `easyeda/easyeda-enhanced-schematic-skill` v1.2.0，MIT，原文 265 行 / 14.6 KB 全文内化于 `references/source-full.md`）：批量按 LCSC 取器件、**模块框分区先画框再放件**、引脚坐标读取、net flag/port 扇出短连线、桥接执行防 shell 转义、坐标系与坐标单位（0.01 inch = 10 mil，网格步进 10 = 100 mil）、既有原理图定位删除与验证。**它只解决「原理图画得整齐可读」，不提供 DRC 门限**：阈值仍归规则 Skill。四套互不覆盖。分发包 `.workbuddy/skill-packages/easyeda-schematic-net-fanout.zip`（2 文件）。

## 硬约束（违反会伤到用户）

严禁 AI 调用嘉立创 EDA 内置自动布线，包括同步、优化和脚本。普通板使用工作台本地路由；同步按真实焊盘计算，复读后报告飞线与 DRC。

1. **绝不要 `taskkill /IM lceda-pro.exe`** —— 会把用户的图形客户端一起杀掉，且本机 WMIC 缺失、无法自动重启。
2. **写操作必须包在 `beginCommandGroup` / `commitCommandGroup` 里**，失败走 `rollbackCommandGroup`；不要裸调 `create` / `modify`。
3. **写能力先过 `gateWrite()`**（`src/domain/capabilities.ts`）。`supported` 直接放行；`experimental` 放行但**必须人工批准**（`requiresApproval: true`）；`undocumented` / `unknown` / `unsupported` 一律拒绝。当前**只有 `schematic.write` 是 `experimental`**（`pour_delete` / `component.modify` / `export.gerber` / `export.bom` 已于阶段 B 升 `supported`）。`autoConverge` 只自动修 `supported`，审批类能力一律转人工确认。
4. **CLI 单次调用 8–20s**，不要在循环里用小脚本试探；一次脚本内把该读的都读完。
5. 云端工程没有本地文件，只能走 `dmt_Workspace` / `dmt_Project.openProject(uuid)`。
6. **Live-First 实操优先（禁止后台盲算空转）**：检测到本地 EasyEDA Pro 会话在线时，**首轮必须直接操作客户端**并按 4 个可见里程碑推进（`M1 实号+板框` → `M2 模块直连原理图+ERC` → `M3 实机摆件+最小交叉旋转` → `M4 布线+晶振顶层 NO_POURS 禁铜+护环+正向丝印 mirror=false+DRC=0+截图自检`），遇错即停、小改走局部增量，严禁在后台多轮纯推算烧 token 不落盘（详见 `SKILL.md` 第 1 节）。

## 常用命令

```bash
PORT=3102 npx tsx server.ts                    # 起服务（Antigravity 独占；WorkBuddy 只做只读探活）
npx tsc --noEmit -p tsconfig.json              # 类型检查，必须 0 错
npx tsx scripts/verify-core.ts                 # 核心拓扑/Wiki/A* 回归
npx tsx scripts/verify-cli.ts                  # CLI 适配 + 50 条规则 TS↔MJS 一致
npx tsx scripts/verify-engine.ts               # 引擎自检（48 条，必须全绿）
npx tsx scripts/verify-official.ts             # 官方接口自检（60 条，必须全绿）
npx vite build                                 # 生产构建（1689 modules）
npm run benchmark                              # 阶段 C：4 板量化基准 → data/benchmark/latest-report.json
npm run verify:mcp                             # 阶段 C：真实 Stdio MCP 子进程 E2E（31 工具 / 50 规则）
lceda-pro session list                         # 看可用编辑器会话
lceda-pro invoke --session <id> --ext-uuid eda --code-file <js>   # 长脚本统一用此写法（V4.1.126 基线实测；12-14 本机客户端实测 4.1.128.eafc08c8）
GET /api/cli/detect                                 # 官方跨平台只读 CLI 探测（Antigravity 12-14 新增，只读）
```

长链路（同步 / 导出）不要塞进单次 CLI（8–20s 上限），走 `POST /api/jobs/*`（`202` + `pollUrl`）→ `GET /api/jobs/:id` 轮询。
外部主 Agent 接入（零模型密钥，MCP + 确定性 HTTP；方案 A）见 [docs/MCP-CLIENT-GUIDE.md](docs/MCP-CLIENT-GUIDE.md) 与根 `mcp.client.json`（绝对路径版配置）。
改完代码：`tsc` → 8 条命令基线（含 `npm run benchmark` / `npm run verify:mcp`，见 BRIEF 第 9 节）→ 若改了采集/写回，重启服务再实跑一次。

## 改代码前必须问自己

- 这个结论是**实测**的还是**从命名猜的**？本工程的坑几乎全是"看着对、实测错"（见 BRIEF 第 4 节）。
- 改了采集（`lcedaLiveCapture.ts`）就必须跑 `/api/live/capture` 真采一次，看器件数与文档名是否自洽。
- 改了写回（`lcedaApply.ts` / `officialRepair.ts`）就必须真机执行 + 撤销 + 独立复读确认还原。

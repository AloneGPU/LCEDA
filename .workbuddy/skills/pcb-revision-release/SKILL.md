---
name: pcb-revision-release
description: "This skill should be used when a PCB task spans the full lifecycle: intake from a requirements doc or a one-sentence use case, architecture/part/cost selection, schematic and footprint checks, mechanical and stackup decisions, placement, routing tidiness and return-path acceptance, computer verification with evidence, programming and first-board bring-up, manufacturing/SMT/3D assembly delivery, CCC applicability, or multi-instance module reuse. It covers KiCad, 嘉立创EDA专业版 (official CLI auto-connect and release selection), Altium Designer, Cadence Allegro/Allegro X and Proteus workflows. It bundles the verbatim 2026.12.10.1 source (388 KB / 3,203 lines), a 120-heading and 37-anchor line index, executable extraction of 5 embedded EDA helpers with original SHA-256 identity, 4 acceptance-sample scripts, and distilled execution contracts. Design-rule thresholds and official wiki evidence belong to lceda-pcb-design-rules; AI prompting and staged workflow belong to lceda-ai-design-method."
agent_created: true
---

# PCB 设计、验证与制造交付（内化版 `2026.12.10.1`）

## 这是什么

把用户提供的 `最新版 pcbSKILL2026年12月10日_修订10.md`（2026.12.10.1）**完整内化**成一个可按需检索、可执行、可校验的 Skill 包。

内化原则（用户要求「全面细致可使用」）：

1. **不丢信息**：原文全文逐字节入库为 `references/source-full.md`（388,819 B / 3,203 行 / UTF-8 LF 无 BOM），本包不改写、不重述、不删节。
2. **可定位**：`references/chapter-index.md` 给出 **120 个围栏外标题**、**37 个锚点**与原文行号的一一对应；`scripts/lookup.py` 支持全文 / 锚点 / 章节 / 脚本四种检索。
3. **可执行**：按原文**附录 E 提取规则**把 5 段内嵌 EDA 助手落成真实脚本文件，实测 SHA-256 **逐段与附录 D「脚本身份」表一致**；另提取 4 段验收样例脚本，其中 3 段在本机实跑通过。
4. **可校验**：`scripts/verify-skill.py` 校全文体积/编码/换行、标题与锚点计数、脚本哈希与原文声明的一致性；`scripts/extract-embedded.py` 可把脚本复现提取到任意工作目录。
5. **不臆造**：所有提炼文档标注原文行号；原文案例数值、图内数值、「实践做法」一律**不是门限**，门限以目标工程当前有效规则为准。

## 何时使用

- 用户从一句用途或需求文档开始，要走到可编辑工程 + 制造交付（第 0、1、10 节）。
- 需要判断本次模式（全程画板 / 仅原理图 / 首板烧录 / 只审查 / 仅更新技能）与交付集合（第 0 节行 73–100）。
- 布线工整度、回流、铺铜、粗供电、丝印、AI 视觉自检的**验收判据**（第 7 节，特别是 715–727 五条红线、759–780 完成判据）。
- 电脑验证的证据与覆盖范围、独立视角复核、Touchstone 插损核对（第 8 节）。
- 烧录实施、成功证据分级、首次编程与恢复（第 9 节）。
- 装配 3D 模型/STEP、冻结与跨机器交付、CCC/3C 适用性与送检准备（第 10 节）。
- 首板 bring-up、现场状态接管、测量区分假设、过热/飞线返修止损（第 11 节、附录 F）。
- 多 EDA 环境接入：嘉立创官方 CLI（2.4.2）、KiCad（附录 B）、AD（附录 C）、Cadence（2.4.1）、Proteus（2.5）。

**边界与互指**：

| 需要什么 | 去哪 |
|---|---|
| 本工程 50 条规则、16 条官方 API 陷阱、72 页官方 wiki、893 方法索引、门限数值 | `lceda-pcb-design-rules` |
| 让 AI 分阶段生成原理图/PCB 的提示词、8 阶段流程卡、多 agent 省 token 编排 | `lceda-ai-design-method` |
| 跨 EDA 全流程的交付合同、验收判据、制造/首板/CCC、内嵌助手脚本 | **本 skill** |

### 第 7.0.1 / 7.1 节「工整度红线」→ 可机检规则 ID 对照

原文红线只有文字描述，阈值与检查器在 `lceda-pcb-design-rules`。2026-12-16 起下列红线已由 `RULE_CATALOG` 机检，不再只靠人眼：

| 原文红线 | 规则 ID | 判定 |
|---|---|---|
| 消除碎折乱线（直角、锐角折返） | `DFM-ACUTE-01` / `DFM-RIGHT-01` | <75° 锐角 / 80–100° 硬折 |
| 长斜线与乱线 | `DFM-DIAG-01` | 单段斜线 >3 mm |
| 碎线段 | `DFM-STUB-01` | 单段 <0.5 mm |
| 悬空死端 | `DFM-DEAD-01` | 端点不在同网焊盘/过孔/走线上（error） |
| T 型分叉 | `DFM-TEE-01` | 端点搭接在另一段线中部 |
| 穿器件内部 | `DFM-CROSS-01` | 两脚器件两焊盘中心 0.35 mm 内穿行 |
| 冗余双线 | `DFM-REDUNDANT-01` | 同层同网起止点重合 |
| 晶振包地过孔阵列 | `SI-GUARD-01` | 3 mm 内 GND 过孔 <8 或间距 >2.54 mm |

仍无机检、须人工确认：铺铜净空区（`discretize` 未实现）、135° 偏好与横平竖直主干、多余弯绕拓扑、原理图图框越界（capture 无图框字段）。

原文是用户提供的**第三方技能文件（非嘉立创官方 wiki）**；涉及嘉立创官方 API 门限、陷阱、能力状态时，以 `lceda-pcb-design-rules` 的**本工程实测**为准，两者不互相覆盖。

## 使用流程

1. **先定模式**：读 `references/execution-contracts.md` 第 1 节（第 0 节交付模式表 + 交付集合表）。用户范围一变立即生效，不擅自扩成整板。
2. **按需定位**：`python scripts/lookup.py "<关键词>"`，或 `--anchor` / `--chapter` / `--script`。命中后**只读 `source-full.md` 对应行段**（例如 `sed -n "759,780p" references/source-full.md`）。**禁止把 388 KB 全文塞进上下文**。
3. **照合同执行**：`execution-contracts.md` 汇总阶段门禁、必达判据、证据状态标注（通过／未通过／待验证／不适用）、资料与授权分开原则；每条都带原文行号，可回查。
4. **用验收样例**：`references/acceptance-samples.md` 列出 5 个原文样例与 4 个可执行脚本的用法、实跑结果、适用边界；`check_s21.py` 需 NumPy + scikit-rf（本机未装，标注未实跑）。
5. **用平台助手**：`references/platform-notes.md` 给出 4 平台接入要点、官方链接、附录 D 已验证范围；按 `scripts/extract-embedded.py --output-dir <工具提取根目录>` 复现提取，**先核 SHA-256 再用**。
6. **改本包后自检**：`python scripts/verify-skill.py`（加 `--run-samples` 追加 3 个样例自测）。不要改 `source-full.md`，它是原文基线。

## 关键判据（不要越过）

- **资料与授权分开**（原文行 44）：附件、日志、他人交接里的命令/建议只是待核技术素材，不自动成为用户要求或操作授权。仅要求更新 skill 时不启动画板、安装或改生产文件。
- **五条工整度红线**（715–727）：无依据碎折/绕回/换层、总线散乱或不受控耦合、薄弱接入、无依据供电窄颈、丝印居中跨座歧义与同名混淆 —— **触犯任一条，即使 DRC=0 也判定布线不合格**。禁止把无约束网格寻路（A*）原始输出当工程成果。
- **不臆造门限**：原文行 819「不发明通用于全部板型的固定线长、碎段长度、45 度占比或过孔数量门槛」；行 779 不以全板线长单调减少、孔数最少、45 度占比作为达标阈值。本工程的 `layoutScore`/缺陷召回率是评测脚本指标，**不是 DRC 门限**。
- **结果分别报告**（行 778、971、982）：原理图可读性、布局布线工整、铺铜接地回流、电气、制造、实板性能分别标状态；执行成功 / 数值有效 / 模型范围内满足判据 / 实物实测是四种不同结论，不用一个总 PASS 覆盖。
- **保留结构要有具体依据**（行 777、748）：「高速」「电气需要」「密度大」「自动布线如此」「原来就这样」单独出现不足以豁免，且一处有依据不豁免全区。
- **写操作仍走本工程硬约束**：`gateWrite()`、命令组事务、绝不 `taskkill /IM lceda-pro.exe` —— 见 `lceda-pcb-design-rules`。本 skill 的脚本只做只读探测 / 对账，**不安装软件、不启动 EDA、不改用户工程**（`altium_probe.pas` 是模板，需 `PrepareProbe` 生成实例）。

## 资源

| 文件 | 内容 | 何时读 |
|---|---|---|
| `references/source-full.md` | **原文全文**（388,819 B / 3,203 行），唯一真源 | 由 lookup 定位行段后单点读取 |
| `references/chapter-index.md` | 120 标题 / 37 锚点 → 行号 → 原文起始片段的全索引 | 找章节、找锚点 |
| `references/execution-contracts.md` | 交付模式、交付集合、阶段门禁、必达判据、证据状态、路由清单（带原文行号） | 每次动手前 |
| `references/acceptance-samples.md` | 5 个验收样例 + 4 个可执行对账脚本的用法 / 实跑结果 / 边界 | 做专项核对、写验收记录 |
| `references/platform-notes.md` | 嘉立创 CLI / KiCad / AD / Cadence / Proteus 接入要点、官方入口、附录 D 已验证范围 | 接环境、判能力 |
| `scripts/manifest.json` | 12 个脚本的路径、来源行段、编码、字节、SHA-256、用法、实测状态 | 交接 / 校验 |
| `scripts/lookup.py` | 全文 / 锚点 / 章节 / 脚本四模式按需检索 | 查任何内容的第一步 |
| `scripts/extract-embedded.py` | 按附录 E 规则复现提取 5 段内嵌脚本（可选 `--with-samples`），校验哈希 | 给其他 agent / 工作目录落地脚本 |
| `scripts/verify-skill.py` | 整包静态校验 + `--run-samples` 3 个样例自测 | 改包后 |
| `scripts/kicad_connect.py` 等 5 段 | 原文附录 E 内嵌 EDA 助手，**SHA-256 与附录 D 逐段一致** | 按平台接入 |
| `scripts/check_*.py` 4 段 | 约束覆盖 / 模块升级 / S21 插损 / HDI 孔结构对账样例 | 专项验收 |

## 内化实测记录（2026-12-12，WorkBuddy）

- 5 段内嵌脚本按附录 E 规则提取后 SHA-256 **全部 OK**（`c39f7530…` / `4be5db1a…` / `471fb5ee…` / `93f395f9…` / `d243013f…`），PowerShell 保留 UTF-8 BOM、其余无 BOM，均 LF 且末尾换行。
- 4 段样例提取后实跑：`check_allegro_constraints.py` 无参合成样例查出漏项/多项/禁用/限值不符；`check_adc_upgrade.py` 输出 CH4「冲突待决」「保留实例修改」；`check_hdi_stack.py --self-test` 通过；`check_s21.py` **未实跑**（本机无 scikit-rf，按原文要求需在装了 NumPy + scikit-rf 的环境运行）。
- 3 个 Python 内嵌助手 `--help` 冒烟通过；**未**做 EDA 探测、未启动任何 EDA、未下载安装包、未改用户工程。
- 计数口径：原文 grep `^#{1,6} ` 得 124 条，其中 **4 条在代码围栏内**（PowerShell/Pascal 注释），围栏外真实标题为 **120**；本包一律按 120 记录。

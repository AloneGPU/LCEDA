# LCEDA Copilot · 嘉立创EDA智能协同设计与审查工作台系统说明书

**LCEDA Copilot** 是一套面向工业级硬件研发的 **AI 协同 EDA 设计与审查系统**，深度融合了器件手册多模态解析（Datasheet Reader）、原理图与 PCB 联合规则审计（ERC / DRC / SI / DFM）、AI 驱动的原理图与 PCB 自动绘制、用户专属硬件 Skill 编译定制，以及嘉立创EDA专业版官方 CLI（`easyeda-pro`）与标准 MCP Server / Sub-Agent 服务编排能力。

---

## 1. 系统整体架构

系统采用 **前后端一体化全栈架构（React + Express + Gemini Function-Calling + Local CLI Bridge）**，并同时支持 **独立 Web 工作台模式**、**HTTP Sub-Agent 服务模式** 与 **本地 stdio MCP Server 模式**。

```text
+-----------------------------------------------------------------------------------+
|                        前端工作台 (React 19 + Vite 8 + Tailwind v4)                |
|  [协同画布 Canvas]   [审查报告 Audit]   [芯片手册 Datasheet]   [Skill定制]  [CLI/MCP] |
|                                  +  右侧 AI 协同设计 & 绘制智能体 (AgentPanel)       |
+---------------------+-------------------------------------------+-----------------+
                      | HTTP / JSON (port 3000)                   | HTTP (127.0.0.1:49731)
                      v                                           v
+---------------------------------------------------+   +---------------------------+
|         Express 编排与规则引擎服务端 (server.ts)      |   |  本地桥接服务              |
|  1. /api/datasheet/parse   (PDF/图像/文本多模态解析) |   |  local-bridge.mjs         |
|  2. /api/skills/compile    (专属硬件 Skill 编译器)   |   |  转发 status / doc / exec |
|  3. /api/agent/run         (独立 LLM 工具编排循环)    |   +-------------+-------------+
|  4. /api/v1/agent-card     (子 Agent 能力发现清单)    |                 |
|  5. /api/v1/tools/audit    (纯确定性协同规则检查)      |                 v
|  6. /api/v1/subagent/invoke(主 Agent 远程委托调用)    |   +---------------------------+
+---------------------+-----------------------------+   | 嘉立创EDA专业版客户端       |
                      |                                 | (Official easyeda-pro CLI)|
                      v                                 +---------------------------+
+---------------------------------------------------+                     ^
|        Gemini 编排引擎 (gemini-4-hydrogen)         |                     | stdio MCP
|  7 项 EDA 原生 Tools + 确定性引擎回读校验循环        |   +-----------------+-------+
+---------------------------------------------------+   | mcp-server.mjs + mcp.json |
                                                        | (供 Claude/Cursor 等直连)  |
                                                        +---------------------------+
```

---

## 2. 技术栈与代码目录结构

### 2.1 核心技术栈
- **前端界面**：React 19、TypeScript、Tailwind CSS v4、Lucide React 图标库、JSZip（客户端 `.epro`/`.zip` 解析与 Skill 压缩包打包）。
- **后端服务**：Node.js + Express 4 + `tsx`（统一承载 Vite 开发中间件及生产静态资源，监听端口 `3000`）。
- **AI 编排内核**：`@google/genai` SDK 调用 `gemini-4-hydrogen`（支持多模态 Datasheet 解析、结构化 JSON Schema 输出与多轮 Function-Calling）。

### 2.2 关键文件职责说明

| 文件路径 | 模块归属 | 核心职责 |
| :--- | :--- | :--- |
| `server.ts` | 后端主服务 | 提供 Datasheet 解析、Skill 编译、Agent 工具循环、Sub-Agent HTTP API 及静态/Vite 托管 |
| `src/types/eda.ts` | 核心类型系统 | 定义原理图、PCB、Datasheet、审计缺陷、自动修复补丁、AI 绘板动作与定制 Skill 数据结构 |
| `src/lib/edaAnalyzer.ts` | 确定性 EDA 引擎 | 实现 35 条 ERC/DRC/SI/DFM/协同规则（推挽冲突、关键引脚 NC、跨电压域直连、Type-C 5.1k CC、Datasheet 逐引脚、Buck 自举电容、丝印压焊盘、装配间距等）、`RULE_CATALOG` 规则目录、补丁/绘板应用器与多格式文件解析 |
| `src/lib/topologyAnalyzer.ts` | 原理图拓扑解析器 | 自动提取电源轨、电压域、I2C/SPI/UART/USB/CAN/SWD 总线、MCU 已用/空闲引脚、下一安全位号与 PCB 空闲布局槽位 |
| `src/lib/circuitBlocks.ts` | 预验证子电路库 | 提供 Type-C 5V+ESD、AMS1117-3.3、TPS54302 Buck、CH340C、SHT30、ESP32-S3、WS2812B 等预验证电路模块一键实例化 |
| `src/lib/lcedaCli.ts` | 官方 CLI 适配器 | 按官方语法构造 `open`/`session`/`mode`/`doc api`/`format validate`/`invoke`（`--session`/`--code`/`--code-file`/`--fn`/`--args`/`--mcp`）命令，并提供 **17 个经过真实 API 校验**的 `eda.*` 脚本（采集、DRC/ERC、铺铜、器件放置、自动布线、制造文件导出） |
| `src/lib/lcedaExecutor.ts` | CLI 执行器 | 二进制探测（`lceda-pro`/`easyeda-pro`/`LCEDA_CLI_BIN`）、统一 JSON 信封解析、会话自动发现与陈旧重试、长脚本落盘切 `--code-file`、命令白名单、能力探测与错误码归一（`NEED_SESSION`/`REQUEST_TIMEOUT`/`ENAMETOOLONG`/`UNSUPPORTED`） |
| `src/lib/lcedaLiveCapture.ts` | 实时工程捕获 | 通过文档化 Source API 读取在线工程的器件/引脚/走线/过孔/铺铜/板框/丝印，Protel2 网表解析与引脚名合并，映射为 `EdaProject` 并输出 `readiness`（full/degraded）诊断 |
| `mcp/lceda-core.mjs` | MCP 执行内核 | 零依赖 CLI 内核：与 TS 侧同源的命令构造、信封解析、会话发现与 `--code-file` 落盘 |
| `mcp/lceda-scripts.mjs` | MCP 编辑器脚本库 | 精简版采集、网表、DRC/ERC、联动、自动布线、导出脚本 |
| `mcp/lceda-rules.mjs` | 规则目录镜像 | 与 `edaAnalyzer.ts` 完全一致的 35 条规则目录，使 MCP 在未启动工作台时仍可自查规则（`verify-cli.ts` 强校验一致性） |
| `mcp/lceda-mcp-server.mjs` | 独立 stdio MCP 服务 | 零依赖、可直连 Claude Code / Cursor / Codex 的 **21 工具**标准 MCP Server |
| `scripts/verify-api.ts` | API 漂移守卫 | 用 `lceda-pro doc api` 逐类核对仓库内所有 `eda.<ns>.<method>` 调用是否真实存在（可提前拦截臆造方法名） |
| `SKILL.md` / `mcp.json` | Agent Skill 入口 | 工程根目录即开即用的 Agent 技能清单与 MCP 配置文件 |
| `src/lib/skillBundleBuilder.ts` | Skill/MCP 打包器 | 生成可导出 `.zip` 包（`SKILL.md`、`hardware-context.json`、`mcp-server.mjs`、`local-bridge.mjs` 等） |
| `src/App.tsx` | 工作台主控台 | 管理工程状态、Datasheet 知识库、自定义 Skill 激活、5 大主视图切换与桥接通信 |
| `src/components/SchematicPcbCanvas.tsx` | 协同双视图画布 | 原理图与 PCB 同步矢量渲染、交叉高亮定位（Cross-Probing）、铺铜/天线净空区显示与 DFM 高亮 |
| `src/components/AuditReportView.tsx` | 协同审查报告台 | 3 源融合状态概览（手册/网表/PCB）、域/严重级过滤、缺陷定位、一键修复及 CLI 命令展示 |
| `src/components/DatasheetReaderView.tsx` | 芯片手册知识库 | 上传 PDF/截图或粘贴手册文本，提取绝对最大额定值、Vref、引脚约束与 Layout 准则 |
| `src/components/SkillDesignerView.tsx` | 专属 Skill 定制器 | 结合目标硬件简介、工艺参数、已绑手册与网表编译专属 Skill，支持规则勾选/手动增删与导出 |
| `src/components/CliMcpBridgeView.tsx` | CLI 与 MCP 控制台 | 监测 `local-bridge.mjs`、下发官方 `easyeda-pro` 指令、预览/下载 Sub-Agent 与 MCP 集成包 |
| `src/components/AgentPanel.tsx` | 智能体对话面板 | 展示多轮推理、工具链调用耗时轨迹、一键应用补丁、一键渲染 AI 生成的原理图/PCB 到画布 |

---

## 3. 完整核心功能详述

### 3.1 多源真实工程接入与同步（无预设模拟数据）
工作台启动即处于零模拟数据的生产就绪状态，支持四种真实数据源接入：
1. **文件导入解析（`parseEasyEdaFile`）**：
   - 支持嘉立创EDA专业版归档与源码文件：`.epro`、`.zip`、`.esch`、`.epcb`。
   - 支持网表与结构化工程文件：KiCad S-expression `.net` 网表、标准工程 `.json` 以及 `{ nets: [...] }` 简明网表 JSON。
2. **本地客户端实时同步**：通过下载包中的 `local-bridge.mjs`（默认监听 `http://127.0.0.1:49731`），调用 `LCEDA_CLIENT_SYNC_SCRIPT` 经由官方 `easyeda-pro exec` 读取当前桌面端打开的原理图器件、PCB 封装、走线与过孔。
3. **新建空白协同工程**：创建标准 60×45mm 双层板空白工作区，配合芯片手册或 AI 绘板从零起步。
4. **工程导出**：随时将当前含修复补丁和 AI 绘板结果的工程导出为完整 JSON。

---

### 3.2 多模态 Datasheet 智能解析引擎（`POST /api/datasheet/parse`）
- **多模态输入**：支持直接上传芯片 **PDF 文档**、**器件手册页面截图（PNG/JPEG/WebP，单文件最大 15MB）**，或**粘贴关键技术规格文本**。
- **结构化提取（JSON Schema 强约束）**：
  - 基础型号信息：`partNumber`、`manufacturer`、`lcscPart`（立创编号）、`package`、`summary`。
  - 电源反馈基准：`vrefVolts`（供后续 Buck/LDO 分压电阻数学验算使用）。
  - 电气限值表：`absMaxRatings`（绝对最大额定值）与 `recommendedOp`（推荐工作条件）。
  - 引脚强制约束：`pinRules`（引脚序号、名称、方向、耐压范围、`critical` 必检标记）。
  - 设计指南：`referenceCircuitNotes` 与 `pcbLayoutGuidelines`。
- **共享上下文**：即使尚未加载工程，解析后的手册也会暂存于工作区，在导入工程、编译 Skill 或让 AI 画板时自动注入。

---

### 3.3 原理图与 PCB 智能协同分析引擎（`runCoDesignAudit`）
该引擎完全由电路拓扑驱动（无硬编码位号），融合 **Datasheet 规则 + 原理图网表 + PCB 物理几何布局** 执行 11 类深度自动化校验：

| 检查域 | 规则代码 | 检查逻辑与判定依据 | 自动修复 / CLI 能力 |
| :--- | :--- | :--- | :--- |
| **ERC / 手册** | `ERC-001` | 检出非电源/地/NC 的单端悬空网络；若引脚名含 `EN`/`NRST` 则归类为高危使能/复位悬空 | 一键在原理图与 PCB 追加 `10kΩ` 上拉电阻（`C25804`） |
| **ERC** | `ERC-PWR-04` | 同一电源网络存在多个 `POWER_OUT` 引脚并联驱动，预警电源倒灌或短路风险 | 给出肖特基/理想二极管隔离建议 |
| **DATASHEET** | `DS-PWR-01` | 自动匹配含 `vrefVolts` 的电源芯片 `FB`/`ADJ` 网络与上下分压电阻，依据 $V_{out} = V_{ref}(1 + R_{top}/R_{bot})$ 计算实际输出并与标称轨（1.8V/3.3V/5V/12V）比对，偏差 > 4% 报错 | 自动计算精确下偏置阻值并一键修改原理图与 PCB 参数 |
| **ERC** | `ERC-I2C-02` | 动态识别包含 `SDA`/`SCL` 的开漏总线网络，核验是否连接上拉至电源轨的被动器件 | 一键在原理图与 PCB 追加 `4.7kΩ` 上拉电阻（`C23162`） |
| **ERC** | `ERC-USB-03` | 检查 MCU/接口芯片 `DP`/`D+` 与 `DM`/`DN`/`D-` 引脚是否与相反极性网络交叉错连 | 一键交换两引脚网络标签 |
| **CO_DESIGN** | `CO-SYNC-01/03` `CO-NET-02` | 双向核对原理图器件与 PCB 封装映射关系、焊盘与引脚网络名称一致性及 PCB 孤立封装 | 生成 `eda.pcb_Document.importChangesFromSchematic()` CLI 同步脚本 |
| **PCB_SI** | `SI-ANT-01` | 计算射频天线/高压隔离 `keepoutZones` 与同层（或 `ALL`）铜皮区域 `zones` 的二维矩形交叠冲突 | 一键裁剪避让铺铜边界并生成禁止铺铜区 CLI 命令 |
| **PCB_SI** | `SI-PWR-02` | 自动关联 `POWER` 类芯片的 `SW`/`LX` 引脚与功率电感 `L*`，距离 > 8mm 触发热环路过大警告 | 一键移动电感贴近芯片并将开关网络铜皮加宽至 `0.8mm` |
| **CO_DESIGN** | `CO-DEC-03` | 计算 MCU/传感器芯片 `POWER_IN` 引脚至最近对地去耦电容的距离，超过安全阈值预警 | 一键将去耦电容拉近至电源引脚侧 |
| **PCB_SI** | `SI-DIFF-03` | 动态识别 `_DP/_DM`、`_P/_N`、`CAN_H/CAN_L` 差分对走线总长，偏差 `ΔL > 0.5mm` 提示等长绕线 | 生成 `eda.pcb_Routing.tuneDiffPair(...)` CLI 脚本 |
| **DFM / DRC** | `DRC-CLR-01` `DFM-TRK-01` `DFM-VIA-02` | 同层不同网络线段间精确几何线段-线段净间距计算（扣除半线宽之和）vs `minSpaceMm`；逐条核验 `minTraceMm` 与过孔孔径/焊环宽度 `minDrillMm` | 一键加宽违规走线至 `0.15mm`，并生成焊环/过孔调整 CLI 脚本 |

---

### 3.4 AI 协同智能体与原理图/PCB 自动绘制（`POST /api/agent/run`）
后端内置最多 5 轮的 Gemini Function-Calling 自主编排闭环，向大模型暴露 10 个专用 EDA 工具（支持参考当前原理图增量设计）：
1. `inspect_schematic_summary`：读取原理图全部器件、LCSC 编号、封装及引脚网络映射。
2. `inspect_pcb_layout`：读取板框尺寸、层数、封装坐标、净空区、走线、过孔及铺铜区。
3. `analyze_circuit_topology`：提取当前原理图电源轨、电压域、通信总线、MCU 空闲引脚、下一安全位号及 PCB 空闲放置坐标。
4. `list_circuit_blocks` / `apply_circuit_block`：列出并实例化 7 大预验证子电路模块（自动防位号/坐标碰撞并挂载现有电源轨）。
5. `query_datasheet_rules`：查询已加载芯片手册的电气参数与 Layout 准则。
6. `run_erc_drc_dfm_audit`：调用上述 18 类确定性审查引擎获取实时错误/警告清单（含激活的专属 Skill 工艺阈值）。
7. `calculate_circuit_params`：实时工程计算器，支持分压输出（`voltage_divider`）、下偏置反推（`solve_divider_rbot`）、RC 延时（`rc_delay`）、IPC-2221 载流（`trace_ampacity`）与晶振负载电容匹配（`crystal_load_caps`）。
8. `propose_design_patch`：注册可直接点击生效的原理图/PCB 局部修复补丁及对应的 `lceda-pro invoke` 脚本。
9. `draw_schematic_and_pcb`：支持从零新建板卡（`new_project`）或在当前工程追加模块（`append`），并在工具内部执行回读自检（Read-Back Audit）。

---

### 3.5 专属硬件 Skill 定制设计器（`POST /api/skills/compile`）
针对通用大模型在复杂电路设计中容易遗漏特定器件与工艺细节的问题，系统提供定制化的 **Skill 编译器**：
- **多维输入融合**：
  - 硬件目标领域（MCU 控制板、开关电源/PD 快充/BMS、无线 RF/BLE/Wi-Fi、电机与功率驱动、工业总线、高速数字接口）与文字需求说明。
  - 板厂工艺与选型约束：层数（2/4/6 层）、铜厚（1/2 oz）、最小线宽/线距/钻孔（mm）、首选贴片封装（0402/0603/0805）、阻抗要求与 BOM 约束。
  - 真实上下文绑定：勾选已解析的芯片 Datasheet 及当前参考工程的原理图/网表拓扑。
- **编译产物与闭环激活**：
  - 生成结构化 **专属核验规则列表（`customRules`）**，区分 `ERC`/`DRC`/`DATASHEET`/`LAYOUT`/`BOM` 类别及 `error`/`warning`/`info` 级别，支持用户逐条勾选启停或手动追加硬件铁律。
  - 生成完整定制版 **`SKILL.md` 文档**。
  - 点击 **「激活」** 后：定制规则自动注入本地工作台 Agent 与远程 Sub-Agent 系统的 `systemInstruction`；支持一键将制板工艺阈值同步到当前 PCB 规则引擎；支持连同 `references/hardware-context.json` 一并打包导出。

---

### 3.6 双视图协同画布（`SchematicPcbCanvas.tsx`）
- **视图模式**：支持「原理图 + PCB 协同双视图」、「仅原理图」、「仅 PCB 布局」切换。
- **交叉定位（Cross-Probing）**：点击原理图器件、引脚或导线，PCB 中对应封装焊盘与走线同步高亮；反之亦然。
- **缺陷视觉标注**：存在 Error 或 Warning 的器件轮廓及网络在双画布上自动标红/标黄提示；低于 DFM 下限的细线与微孔以警示色渲染；支持显隐铺铜层与斜线阴影标注的天线净空区。

---

## 4. 外部集成架构：外接模型 vs 作为子 Agent 调用

本系统支持两种工业级集成模式，可通过 **「CLI 与 MCP」** 页面或顶部 **「导出 Agent Skill」** 获取完整集成资源包：

### 模式一：独立工作台（内置/外接大模型驱动）
用户通过 Web 工作台交互，服务端 `/api/agent/run` 负责驱动 `gemini-4-hydrogen` 完成多轮工具推理，并借助本地 `node local-bridge.mjs` 将生成的脚本实时推送至运行中的嘉立创EDA专业版桌面端。

### 模式二：作为 Sub-Agent / 工具服务由外部主 Agent 调用
1. **HTTP Sub-Agent 接口**（适用于 Dify、LangGraph、OpenClaw、自研多智能体编排器）：
   - `GET /api/v1/agent-card`：探测能力清单、版本与工具 JSON Schema。
   - `POST /api/v1/subagent/invoke`：由主 Agent 下发 `task`（及可选 `project`、`history`、`customSkill`），返回推理结果、工具调用轨迹、修补补丁与绘图方案。
   - `POST /api/v1/tools/audit`：纯确定性 ERC/DRC/SI/DFM 检查接口，无大模型调用开销，毫秒级返回结构化缺陷列表。
   - `POST /api/skills/compile` 与 `POST /api/datasheet/parse`：可作为主 Agent 的前置编译与手册结构化服务。
2. **标准 stdio MCP Server**（适用于 Claude Code、Cursor、Codex、OpenCode 等桌面编码 Agent）：
   - 导出的集成压缩包内含标准 MCP 配置文件 `mcp.json` 与零依赖执行内核，直接向主 Agent 暴露 **21 个原生工具**：
     - 环境与会话：`lceda_capabilities`（doctor + 会话 + 二进制探测）、`lceda_session`（list/close/abort/open）、`lceda_cli`（受限白名单命令）、`lceda_doc_api`（查询官方 `eda.*` 文档，禁止猜方法名）、`lceda_format_validate`（校验生成的 eprj3 源文件）
     - 编辑器执行：`lceda_invoke`（默认 `dry_run`，自动在 `--code` / `--code-file` 间切换）
     - 工程采集：`lceda_capture_project`（实时：原理图器件/网表/PCB 走线/过孔/铺铜/板框）、`lceda_read_project`
     - 分析审查：`lceda_analyze_topology`、`lceda_audit_codesign`（35 条 ERC/DRC/SI/DFM 协同规则）、`lceda_list_rules`（离线内置规则目录）
     - 设计写入：`lceda_list_circuit_blocks`、`lceda_instantiate_circuit_block`、`lceda_place_components`、`lceda_sync_schematic_to_pcb`、`lceda_autoroute`
     - 工程计算与产出：`lceda_calc_circuit`（分压/RC/载流/晶振负载）、`lceda_read_datasheet`、`lceda_run_drc_erc`、`lceda_export_artifacts`、`lceda_export_netlist`
   - 集成压缩包清单：
     - `SKILL.md`（若激活定制 Skill，则包含专属核验清单与工艺参数）
     - `references/hardware-context.json`（固化的定制 Skill、当前工程 BOM、引脚网络与绑定手册 JSON）
     - `references/lceda-pro-cli-cheatsheet.md`（官方 CLI 速查手册）
     - `mcp-server.mjs` + `lceda-core.mjs` + `lceda-scripts.mjs` + `lceda-rules.mjs`（与工作台同源，不另存模板副本）
     - `mcp.json`
     - `local-bridge.mjs`
     - `SUBAGENT_API.md`
   - 导出的 `mcp-server.mjs` / `local-bridge.mjs` 直接复用仓库内的真实运行文件（`?raw` 内联 + 相对导入重写），因此**导出包不会与工作台的 CLI 语法漂移**。

---

## 5. 本地运行与部署指南

1. **环境变量配置**（参考 `.env.example`）：
   - `GEMINI_API_KEY`：服务端调用 Gemini 多模态与 Agent 编排模型所需的密钥。
   - `PORT`：可选，默认监听 `3000`。
2. **启动与构建命令**：
   - 开发模式：`npm run dev`（通过 `tsx server.ts` 启动 Express + Vite 中间件）。
   - 类型检查：`npm run lint`（执行 `tsc --noEmit`）。
   - 生产构建与运行：`npm run build` 后执行 `npm start`。
3. **连接本地嘉立创EDA专业版客户端**：
   - 确保本地已安装嘉立创EDA专业版官方 CLI（`easyeda-pro` 可在终端响应）并打开桌面端。
   - 从界面导出 Skill 压缩包后，在本地执行 `node local-bridge.mjs`（默认监听 `http://127.0.0.1:49731`），并在工作台「CLI 与 MCP」页点击 **检测** 建立连接。

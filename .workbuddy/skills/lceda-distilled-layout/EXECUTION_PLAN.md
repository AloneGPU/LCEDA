# AloneGPU/LCEDA 下一阶段开发执行计划清单（交付反重力 / Antigravity）

> **目标仓库**：`https://github.com/AloneGPU/LCEDA.git`（基线 `v3.0.0` · Windows · 嘉立创EDA专业版 `lceda-pro >= 4.1.126`）
> **核心目标**：
> 1. 落地 **4 大用户协同模式**（AI 全栈 / 仅 AI 画原理图 / 用户画原理图 AI 矫正纠错 / AI 画原理图+布局+人工布线）；
> 2. 升级 **三角色多模型路由**（`plannerModel / executorModel / visionModel`）并预埋本地蒸馏小模型接入与轨迹采集飞轮；
> 3. 补全 **Skill 规则与自愈映射**、扩充 **电路块与基准板**、升级 **本地 4 层布线与真机写回闭环**。

---

## ⚠️ 给执行 Agent（反重力）的全局不可违背铁律

1. **严禁调用嘉立创 EDA 内置自动布线**：任何新代码、Skill、MCP 工具或测试脚本，均严禁调用 `autoRouting()` / `startAutoRouting()`。所有自动布线必须走本地 `src/lib/pcbRouter.ts`。
2. **单一写出口与可回滚**：所有对 EDA 的修改必须经过 `src/engine/execution.ts`（`ExecutionEngine` 文件锁 + 快照 + 全量复检 + 失败撤销），不得新增绕过锁的直写路由。
3. **不破坏现有架构与验证基线**：沿用现有 Express + React + MCP 单仓结构（不拆 monorepo、不引入重型 SQLite/Postgres 原生依赖）；每个阶段完成必须跑通 `npm run lint`、`npm run verify:core`、`npm run verify:mcp` 与 `npx tsx scripts/benchmark-boards.ts`。
4. **纯 JS 注入约束**：任何注入 `lceda-pro invoke` 的脚本必须是纯 JavaScript，禁止出现 TypeScript 类型标注，注释内禁止出现反引号或 `${}`。
5. **不伪造覆盖率**：未真机验证的写操作必须在能力矩阵中如实标记状态，严禁把指导性操作伪装成已验证自动修复。

---

## Phase 1：落地四大协同工作模式状态机（P0 · 最高优先级）

**目标**：让工作台 UI、HTTP API（`server.ts`）和 MCP Server（`mcp/lceda-mcp-server.mjs`）原生支持 4 种模式，并在后端硬性拦截越权写操作。

- [ ] **1.1 定义模式契约与权限矩阵（新建 `src/engine/workflowMode.ts`）**
  - 定义 `WorkflowMode = 'full_stack' | 'sch_only' | 'sch_review_fix' | 'sch_and_layout_human_route'`；
  - 实现 `assertToolAllowed(mode, toolName, writeScope)` 硬守卫：
    - `sch_only`：拒绝 `lceda_sync_schematic_to_pcb`、`lceda_place_components`、`lceda_draw_and_sync` 与所有 PCB 写操作；
    - `sch_review_fix`：首次进入强制只读采集，写操作仅允许通过已审批 `ChangeSet` 修改原理图域；
    - `sch_and_layout_human_route`：允许原理图 + 同步 + 布局 + DFM 规则写入，**硬性拦截所有布线写操作**，并在布局与 DFM 完成后自动生成《人工布线指引清单》（按功率/晶振/差分/普通信号分级）。
- [ ] **1.2 接入 MCP 与后端路由**
  - 在 `mcp/lceda-mcp-server.mjs` 中为 `lceda_staged_design`、`lceda_engine_execute` 新增可选参数 `workflowMode`（默认 `full_stack`）；
  - 在 `server.ts` 与 `src/components/AgentPanel.tsx` 顶部增加 4 模式切换器，确保前端选择透传到 Agent System Prompt 与后端守卫。
- [ ] **1.3 验收标准**
  - 编写单元测试覆盖 4 种模式的越权拦截与正常放行；
  - 在 `sch_and_layout_human_route` 模式下跑完 STM32 最小系统：输出 0 碰撞布局 + DFM 规则 + 人工布线指引，且 `tracks.length === 0`（确认未越权布线）。

---

## Phase 2：补齐「用户画原理图，AI 矫正纠错」真机写回闭环（P0）

**目标**：打通 `sch_review_fix` 模式从“只能给建议”到“精准审批、可回滚修原理图”的闭环。

- [ ] **2.1 扩展原理图修复意图（修改 `src/engine/repair.ts` 与 `src/lib/officialRepair.ts`）**
  - 将 `ADVISORY_OPS` 中的 `setComponentValue` 升级为可执行意图，并新增原理图修复原语：
    - `setComponentValue`（修正 Buck/LDO 分压电阻、上拉电阻值，修复 `DS-PWR-01` / `DS-ABS-02`）；
    - `setPinNoConnect`（调用 `SCH_SourcePin.setNoConnect`，修复 `ERC-NC-01`）；
    - `addDecouplingCap` / `addTypeCCcResistors`（基于 `SCH_SourcePrimitiveComponent` + `SCH_SourcePin.getGeometry()` 自动补 100nF 去耦或独立双 5.1kΩ CC 电阻，修复 `SCH-CAP-01` / `ERC-TYPEC-01`）。
  - 每次原理图写回后强制等待 `waitForPersistReady` 与 `waitForAllDocsConsistent`，再全量重跑 `runCoDesignAudit` 判定是否成功或撤销。
- [ ] **2.2 补齐 `ruleRegistry.ts` 生产交付门禁规则**
  - 实现已登记但未落地的 `MFG-GATE-01`（交叉核对 Gerber、BOM、PnP 位号集合与工程版本号 100% 一致，防止漏料或位号错配）。
- [ ] **2.3 验收标准**
  - 构造 3 组故意埋错的用户原理图测试用例（① Type-C 共用 5.1kΩ、② Buck 分压算成 5.2V 超出 3.3V MCU AbsMax、③ 悬空未标 NC 引脚）；
  - `sch_review_fix` 模式 100% 检出并生成可审批 `ChangeSet`，应用后复检对应错码归零且不引入新 Error。

---

## Phase 3：三角色多模型路由升级（P1）

**目标**：改造 `src/lib/llmProvider.ts` 与 `src/components/LlmConfigModal.tsx`，实现低成本、高精度、可插拔本地小模型的多模型协同。

- [ ] **3.1 实现三角色模型路由（修改 `src/lib/llmProvider.ts`）**
  - 扩展配置结构支持 `planner`（强推理：架构/Datasheet/复杂 DRC 根因）、`executor`（高频 MCP 工具调用与修板循环，支持接 Ollama/vLLM OpenAI 兼容本地模型）、`vision`（Datasheet PDF 与 PCB 截图视觉审查）；
  - 保持 100% 向后兼容旧版单模型配置与 `.env`；
  - 增加自动降级机制：当 `executor` 连续 2 次工具调用 JSON 校验失败或本地服务不可达时，自动切回 `planner` 重试。
- [ ] **3.2 更新配置弹窗（修改 `src/components/LlmConfigModal.tsx`）**
  - 增加“高级多模型路由”折叠区，支持分别配置三个角色的 `provider / baseUrl / model / apiKey` 并提供一键连通性测试。
- [ ] **3.3 验收标准**
  - 单元测试验证旧配置自动兼容、三角色正确分派、以及 `executor` 失败时自动降级到 `planner`。

---

## Phase 4：Skill 规则整合、电路块扩充与本地 4 层路由升级（P1）

**目标**：消除“内置块少、2 层路由受限、多套 Skill 上下文膨胀”三大效果上限。

- [ ] **4.1 集成 `lceda-distilled-layout` 并为 `.workbuddy/skills/` 瘦身去重**
  - 将打包好的 `lceda-distilled-layout` 安装至 `.workbuddy/skills/lceda-distilled-layout/`，同步归档 `.zip` 到 `.workbuddy/skill-packages/`；
  - 将 `references/repair-playbook.md`（50 条规则错码 -> 修复动作表）与 `references/workflow-modes.md` 纳入主 Agent 检索索引，严禁把 >50KB 的全量 API/Wiki 文档直接塞入系统提示词。
- [ ] **4.2 扩充 `src/lib/circuitBlocks.ts`（7 个 -> 15+ 个）与布局先验校准**
  - 用 `distill/export_circuit_block_ts.py` 辅助补齐：`stm32f103_min`、`stm32f407_min`、`rs485_industrial`、`can_tja1050`、`power_24v_protection`（防反接+TVS）、`charger_tp4056`、`motor_drv8833`、`oled_i2c_header`；
  - 用 `distill/extract_kicad_priors.py` 扫描 30～50 个高质量 `awesome-kicad-projects` 板子，将产出的 P50/P90 间距数据接入 `src/lib/autoLayoutEngine.ts` 默认约束权重。
- [ ] **4.3 升级 `src/lib/pcbRouter.ts` 支持 4 层板 + 扩充基准板到 12 块**
  - 将 `pcbRouter.ts` 的 `Layer` 从 `0 | 1` 扩展至支持 4 层（`TOP / INNER_GND / INNER_PWR / BOTTOM`），电源/地焊盘支持就近打孔直连内电层，补齐差分对耦合与电源干线宽度规则；
  - 修复当前基准板 `esp32_s3_rf_usb`（补齐完整本地布线，将 `tracks: 0` 提升至 100% 布通且 `layoutScore >= 90`）；
  - 将 `scripts/benchmark-boards.ts` 从 4 块扩充到 **12 块阶梯基准板**（涵盖 4 种协同模式、2/4 层板、STM32/ESP32、电源、工业总线、电机驱动）。
- [ ] **4.4 完成真机写回实测验证（关闭 README §13.2 遗留项）**
  - 在真实测试工程上完成 `setTrackWidth` / `createPour` / `deletePours` / `rebuildPours` 的写入 + 复读 + 撤销全链路实测并更新能力表状态。

---

## Phase 5：数据飞轮与专有小模型蒸馏（P2 · Phase 1–4 跑通后启动）

**目标**：用 `AloneGPU/LCEDA` 自己跑通的高质量 0-DRC 轨迹，蒸馏一个本地极速 `executorModel`。

- [ ] **5.1 轨迹自动落盘（扩展 `src/engine/store.ts`）**
  - 每次任务通过终检（`ERC=0` / `DRC=0` / `overlaps=0`）时，将完整闭环轨迹（`workflowMode`、需求、Datasheet 约束、拓扑摘要、MCP 工具调用序列、报错与自愈修复步、最终得分）追加写入 `data/trajectories/verified-runs.jsonl`（脱敏，不含 API Key）。
- [ ] **5.2 离线 SFT / DPO 数据导出脚本**
  - 将 `verified-runs.jsonl` 转换为标准 OpenAI Function-Calling SFT 格式（正样本：0-DRC 成功路径；负样本：被撤销或违背铁律的失败路径用于 DPO），优先微调 `Qwen2.5-Coder-7B/14B` 并通过 Phase 3 的 `executorModel`（Ollama/vLLM）无缝接入。
- [ ] **5.3 回归验收**
  - 在 Phase 4 的 12 块基准板上对比「纯云端强模型」与「云端 `planner` + 本地微调 `executor`」，要求：工具调用格式正确率 `>= 98%`、12 块基准板通过率不下降、平均单板耗时与 API 成本下降 `>= 50%`。

---

## 交付检查清单（每完成一个 Phase 必须执行）

```powershell
npm run lint
npm run verify:core
npm run verify:mcp
npx tsx scripts/benchmark-boards.ts
```

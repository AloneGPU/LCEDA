---
name: lceda-distilled-layout
description: Distilled hardware layout, LCSC subcircuit knowledge, and placement-prior skill natively integrated with AloneGPU/LCEDA (lceda-codesign-agent v3.0.0 MCP tools & WorkBuddy) on Windows (lceda-pro >= 4.1.126).
---

# 嘉立创EDA 蒸馏布局与原理图协同技能（对接 AloneGPU/LCEDA）

本技能作为 `AloneGPU/LCEDA`（`lceda-codesign-agent` v3.0.0）的**蒸馏知识与布局增强插件**运行，严格遵循主仓库根目录 `SKILL.md` 的全部铁律，绝不绕过 `ExecutionEngine` 串行锁与复读验证闭环。

## 0. 绝对铁律与四模式识别（与 AloneGPU/LCEDA 主控对齐）

**先锁模式再动手（详见 `references/workflow-modes.md`）**：
- `full_stack`：AI 全栈完成原理图 -> 布局 -> 本地路由 -> 复读 DRC=0 -> 制造导出；
- `sch_only`：仅 AI 画原理图并达到 ERC=0 即停机交付，**禁止写 PCB**；
- `sch_review_fix`：用户画原理图、AI 矫正纠错——先只读审计输出带规则码证据链（查 `references/repair-playbook.md`），审批后经 `ExecutionEngine` 精准修复并复检；
- `sch_and_layout_human_route`：AI 画原理图 + 无碰撞布局 + 写入 DFM 规则后**显式停机**，输出《人工布线指引清单》交接给工程师，**禁止触发任何布线写回**。

1. **严禁调用嘉立创 EDA 内置自动布线**：严禁通过 CLI、脚本或 `invoke` 调用 `autoRouting()` / `startAutoRouting()` 及任何内置同步自动布线优化。所有普通板布线必须走工作台本地路由（`src/lib/pcbRouter.ts` / `lceda_staged_design` / `lceda_draw_and_sync`），按真实焊盘坐标计算，写回后复读报告飞线与 DRC。
2. **Datasheet First + Topology First**：
   - 设计电源轨或关键 IC 前，必须先调 `lceda_read_datasheet` 提取 `Vref` / `AbsMax` / `pinRules` / `keepout` 并复核分压公式；
   - 增量加模块前，必须先调 `lceda_analyze_topology` 查清现有电源域、空余 MCU 引脚、安全位号与 PCB 空余区域。
3. **单一写出口与可回滚**：
   - `lceda_invoke` 仅用于只读探测或预览；任何正式回写必须经 `lceda_engine_execute` / 专用 MCP 工具执行（自动触发文件锁、快照与失败撤销）；
   - 注入编辑器的 JS 必须是**纯 JavaScript**（严禁 TypeScript 类型标注，注释内严禁出现反引号或 `${}` 模板语法）。
4. **环境探测与 Windows 避坑**：
   - 任务开始先调 `lceda_capabilities`（或 PowerShell `lceda-pro doctor | Out-String`），确认客户端 `>= 4.1.126`；
   - 查 API 必须渐进使用 `lceda_doc_api`（`--search` -> `--class-name` -> `--method-name`），禁止全量转储撑爆上下文；
   - 若系统缺 WMIC 导致 `SPAWN_OWNER_FAILED`，提醒用户手动打开嘉立创EDA专业版客户端。

---

## 1. 四阶段协同工作流（面向 STM32 / ESP32 综合控制板）

### 阶段 1：架构拆解、蒸馏模板检索与立创锁库
1. 输出 **功能框图 + 电源树（电流裕量 >= 1.5x）+ GPIO 引脚分配表**。
2. 先调 `lceda_list_circuit_blocks` 检查工作台已有内置块；对于未覆盖模块（如 STM32F103 最小系统、工业 RS485、专用电源拓扑），调用 `python tools/search_knowledge.py "<关键词>"` 拉取 `knowledge/subcircuits/` 蒸馏模板与 `knowledge/layout-priors.json` 间距先验。
3. 通过 `lceda_search_lcsc` 核对真实 LCSC C 编号与封装（阻容优先立创 SMT 基础库），并逐项核对 `references/mcu-stm32-esp32.md` 必查门禁。

### 阶段 2：原理图落图与 ERC 零报错闭环
1. 标准子电路优先调用 `lceda_instantiate_circuit_block`；自定义增量原理图通过 `lceda_staged_design` 或 `tools/gen_sch_js.py`（基于 `SCH_SourcePin.getGeometry()` 自动横平竖直引线 + 挂 `NetLabel`）生成，写完后等待 `waitForPersistReady` 与 `waitForAllDocsConsistent`。
2. 调用 `lceda_audit_codesign` + `lceda_run_drc_erc`（可配合 `tools/parse_drc.py` 聚类报错），**确认 ERC Error == 0 且网表与设计规格 100% 一致**后，调用 `lceda_sync_schematic_to_pcb`。

### 阶段 3：先验约束驱动的无碰撞布局（增强 autoLayoutEngine）
1. 合并 `knowledge/layout-priors.json` 蒸馏先验（如去耦电容 <= 2.5mm、晶振 <= 5.0mm、ESD 紧贴入口 <= 4.0mm、ESP32 天线 15mm 全层净空），输出语义布局约束。
2. 优先通过 `lceda_place_components`（或在离线预演时用 `tools/solve_placement.py` 校验 AABB 碰撞与 0.25mm 网格对齐）完成布局，确保 **overlaps == 0、0 越界、接口朝向正确**。
3. 结合工作台视觉截图复核，确认天线投影区无铜皮走线、DCDC 功率环路紧凑。

### 阶段 4：嘉立创 DFM 规则 -> 本地路由 -> 复读 DRC 与制造导出
1. 默认使用 4 层板叠层：`Top(信号) - Inner1(完整GND) - Inner2(电源/次要信号) - Bottom(信号)`，USB 差分按 90Ω 阻抗匹配。
2. 核对并写入嘉立创工艺基准（见 `references/jlcpcb-dfm.md`）：
   - 常规信号线宽 `>= 8mil`，电源干线 `>= 25mil`，安全间距 `>= 6mil`；
   - 过孔默认 `内径 0.3mm / 外径 0.55mm`；读取叠层 `thickness` 时注意官方单位为 `mil`（需 `× 0.0254` 换算 mm）。
3. **本地分级路由（严禁调内置自动布线）**：通过 `lceda_draw_and_sync` / 工作台本地 `pcbRouter.ts` 按「功率回路 -> 时钟/差分 -> 常规信号 -> GND 铺铜与地孔」顺序布线。
4. 每次回写后必须执行 **复读门禁**：`lceda_live_capture` -> `lceda_audit_codesign`（50 条规则）-> `lceda_run_drc_erc`，直至 **DRC Error == 0、飞线为 0、丝印不压焊盘**，再调 `lceda_export_artifacts` 导出 Gerber / BOM / PnP。

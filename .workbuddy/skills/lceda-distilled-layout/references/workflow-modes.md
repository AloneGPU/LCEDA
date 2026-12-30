# AloneGPU/LCEDA 四大协同工作模式规范（Workflow Modes）

在每次任务启动时，Agent 必须先识别并锁定当前模式（可通过参数 `workflowMode` 或用户自然语言判定），严格遵守对应模式的**允许写域**与**硬停机交接点**。

| 模式 ID | 中文名称 | 原理图权限 | PCB 布局权限 | PCB 布线权限 | 交接与交付物 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `full_stack` | AI 全栈模式 | AI 生成与修正 | AI 无碰撞布局 | AI 本地路由（`pcbRouter.ts`，严禁内置自动布线） | ERC=0 + DRC=0 + 飞线=0 + Gerber/BOM/PnP |
| `sch_only` | 仅 AI 画原理图 | AI 生成与修正 | **禁止写入** | **禁止写入** | 网表一致性报告 + BOM（立创 C 编号）+ ERC=0 |
| `sch_review_fix` | 用户画原理图，AI 矫正纠错 | 只读采集 -> 审批后经 `ExecutionEngine` 精准修复 | **禁止写入** | **禁止写入** | 带坐标/位号证据链的审计报告 + 审批后 `ChangeSet` 修复复检报告 |
| `sch_and_layout_human_route` | AI 画原理图 + 布局，人工布线 | AI 生成与修正 | AI 无碰撞布局 + 写入 DFM 规则与叠层 | **禁止写入（显式交接）** | 原理图 + 0 碰撞 PCB 布局 + 嘉立创 DFM 规则 + 人工布线优先级指引清单 |

---

## 各模式硬门禁细则

### 1. `full_stack`（全栈模式）
1. 执行完整四阶段：`lceda_capabilities` -> `lceda_read_datasheet` -> `lceda_analyze_topology` -> 原理图（ERC=0）-> 同步 PCB -> 无碰撞布局（`overlaps == 0`）-> 本地 `pcbRouter.ts` 分级布线 -> GND 铺铜 -> 复读 `lceda_audit_codesign` + `lceda_run_drc_erc`（0 Error）-> `lceda_export_artifacts`。
2. 任何阶段发现未覆盖子电路，先调 `python tools/search_knowledge.py` 检索蒸馏模块与 `knowledge/layout-priors.json`。

### 2. `sch_only`（仅 AI 画原理图）
1. 只允许调用原理图域读取/写入工具（`lceda_read_datasheet`、`lceda_search_lcsc`、`lceda_list_circuit_blocks`、`lceda_instantiate_circuit_block`、`lceda_staged_design` 的原理图阶段、`tools/gen_sch_js.py`）。
2. **硬停机点**：等待 `waitForPersistReady` 与 `waitForAllDocsConsistent`，跑完 ERC 与电源/引脚/Datasheet 核对清零后即结束交付，**严禁调用 `lceda_sync_schematic_to_pcb` 或任何 PCB 写操作**。

### 3. `sch_review_fix`（用户画原理图，AI 矫正纠错）
1. **第一步必须只读**：先调 `lceda_live_capture` + `lceda_analyze_topology` + `lceda_audit_codesign`，禁止在未审查前修改用户任何图元。
2. 输出按严重度排序的缺陷清单（每条附真实规则码如 `ERC-TYPEC-01` / `DS-PWR-01` / `SCH-CAP-01`、受影响位号/网络、依据的 Datasheet 条目和修复前后 diff）。
3. **审批与回滚门禁**：所有原理图修复打包为 `ChangeSet`，经 `ExecutionEngine`（文件锁 + 快照）写回，随后全量复检；若目标问题未减少或引入新 Error，立即自动撤销并向用户说明原因。

### 4. `sch_and_layout_human_route`（AI 画原理图 + 布局，人工布线）
1. 完成原理图（ERC=0）-> 同步到 PCB -> 基于 `knowledge/layout-priors.json` 与 `autoLayoutEngine.ts` 完成无碰撞分区布局（接口贴边、去耦 <= 2.5mm、晶振 <= 5mm、ESP32 天线 15mm 全层净空）。
2. 写入嘉立创 4 层 DFM 规则（信号 8mil / 电源 25mil / 间距 6mil / 过孔 0.3/0.55mm）。
3. **硬停机点与人工交接清单**：**严禁触发本地路由或自动布线**。停机并输出《人工布线指引清单》：
   - 优先布线顺序（1. 功率大电流环路 -> 2. 晶振包地 -> 3. USB/RS485 差分对 -> 4. 普通 GPIO）；
   - 标明每类关键网络的建议线宽、参考地层与禁止跨分割区域。

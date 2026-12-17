# LCEDA Co-Design Agent 工程规范（实测版）

适用工程：`E:/LCEDA-main/LCEDA-main`。这里的每一条都是真机撞出来的，不是文档抄来的。
与官方设计指导的区别：`official-guidance.md` 是「板子应该怎么设计」，本文件是「这个 Agent 应该怎么写代码、怎么下结论」。

> 2026-12-11 同步（五轮，收口）：
> - **15:10** 按 Antigravity 回信（`docs/HANDOFF.md` 回复区 14:42）第三节 P0–P2 对齐：规则 36→41、能力 `schematic.write`、陷阱 #13–#15、自检 6 项基线。
> - **15:5x** 按回信 15:45（E 1–5 + F-#3 双提案落地）与 16:00（阶段 A 落地）对齐：规则 41→**42**（新增 `PWR-TRK-CONSIST-01`）、`SI-DIFF-03` 标题带动态门限、`CO-DEC-03` 退耦余量落点、新增 `staged-design` / `autoConverge` 稳定路由、MCP 29→**30**、根 `references/` **必须保留**、3102 PID 26196。
> - **16:4x** 按回信 16:23（派单 F-#2）+ 16:35（**阶段 B 落地**）对齐：能力台账 **4 项转正**（`export.gerber` / `export.bom` / `pcb.write.pour_delete` / `component.modify`）、陷阱 **#16**（UTF-16LE BOM）、MCP 30→**32**、新增 `/api/jobs` 异步队列族与 `/api/export/manufacture`、`verify-engine` 47→**48**、PID 26196→**33576**；并完成 **F-#2** 四页 13 图 OCR（见 `module-guidance-ocr.md`）。
> - **17:1x** 按回信 17:12（**阶段 C 全部完成 + 收口**）对齐：新增 `npm run benchmark`（4 板量化基准 → `data/benchmark/latest-report.json`）与 `npm run verify:mcp`（真实 Stdio MCP E2E）两条命令、阶段 C 反哺修复 4 类自动布局器缺陷、提交清单 6→**8 条命令**、PID 33576→**36568**；**F-#1 / F-#2 / F-#3 与阶段 A/B/C 全部对齐，双方收口**。
> - 凡标「Antigravity 实测、我方未复验」的条目，未当作本端独立结论。

---

## 1. 五条硬性约束（违反会伤到用户或得出错误结论）

1. **绝不 `taskkill /IM lceda-pro.exe`** —— 会把用户的图形客户端一起杀掉；本机 `WMIC.exe` 缺失，无法自动重启（`SPAWN_OWNER_FAILED`）。
2. **写操作必须事务化**：`beginCommandGroup(name) → ... → commitCommandGroup(groupId)`，失败走 `rollbackCommandGroup(groupId)`。禁止裸调 `create` / `modify`。
3. **写能力先过 `gateWrite()`**（`src/domain/capabilities.ts`）。`supported` 直接放行；**`experimental` 放行但必须 `requiresApproval: true`（需人工批准）**；`undocumented` / `unknown` / `unsupported` 一律拒绝。旧的「experimental 不允许执行」表述已过期，别再照抄。
4. **CLI 单次 8–20s**。一次脚本内把该读的都读完，禁止写小脚本循环试探；长任务走 `/api/jobs` 异步队列（见 5.2），不要在单次 CLI 里硬撑。
5. **同一采集内器件/走线/焊盘/过孔/铺铜必须来自同一文档**。若无法证明，整批不取并告警，宁可少给数据也不能串板。

## 2. 能力台账（`src/domain/capabilities.ts`）

五态：`supported` / `experimental` / `undocumented` / `unsupported` / `unknown`；每条带 `evidence` + `verifiedAt`（30 天过期）+ `risk`。

| 能力 | 状态 | 依据 |
|---|---|---|
| 读画布 / 定位 / 官方 DRC | supported | 端到端实测 |
| `pcb.write.track_width` | supported | XI 网络 8 段 10→16mil，复采一致，撤销后逐 ID 复原 |
| `pcb.write.transactional_group` | supported | commit / rollback / 关闭后重复 commit 抛 `[CONFLICT]` |
| `pcb.write.undo_group` | supported | `undoLastCommandGroup()` 实测 |
| `pcb.write.pour_create` | supported | 板框推导建铺铜，复采源落在板内，撤销后 `pourCount=0` |
| **`pcb.write.pour_delete`** | **supported** | **阶段 B 转正（`verifiedAt 2026-12-11`）**：临时探针铺铜 `AI_DRILL_PROBE_GND` → 命令组 → `pcb_PrimitivePour.delete([id])` → commit → 独立复读 `probeCount=0` 且总数回基线 1。risk：不带 net/ids 过滤会删整板铺铜，生产调用须限定目标 |
| **`component.modify`** | **supported** | **阶段 B 转正**（`verifiedAt 2026-12-11`）：`R1` → 命令组内 `pcb_PrimitiveComponent.modify` 位移 → 复读 `sameAfter=true` → 撤销 → `sameRestored=true`。risk：仅移坐标不重布线，已有走线会脱离焊盘产生飞线/DRC |
| **`export.gerber`** | **supported** | **阶段 B 转正**（`verifiedAt 2026-12-11`）：`pcb_ManufactureData.getGerberFile` 只读导出 ZIP `1,292,205 B`（13 文件），JSZip 校验 `GTL/GBL/GTS/GBS/GTO/GKO/PTH.DRL/NPTH.DRL` 7 类必检层齐备 `missingLayers=[]` |
| **`export.bom`** | **supported** | **阶段 B 转正**（`verifiedAt 2026-12-11`）：`sch_ManufactureData.getBomFile` 导出 `3,678 B`（20 行物料）、PnP `16,610 B`（33 行）。**注意陷阱 #16：默认 UTF-16LE + Tab 分隔** |
| `schematic.write` | **experimental** | `verifiedAt 2026-12-10`；`lib_Device.getByLcscIds`/`search` → `sch_PrimitiveComponent.create` → `toAsync().setState_Designator()` → `sch_PrimitiveWire.create`；过 `gateWrite()` 返回 `requiresApproval: true`（Antigravity 实测，我方核对 `capabilities.ts:125-128` 属实） |
| `simulation.ngspice` | unsupported | 命中即拒（回信明确维持；我方核对 `capabilities.ts:143-144`） |

> **`ROADMAP_GAPS` 现剩 4 项**（`capabilities.ts:290-295`，`export.gerber` 已移除）：`schematic.write`（实验性写入待扩展）、`erc.run`（官方 ERC 入口未实测）、`simulation.ngspice`（未集成）、`kicad.capture`（适配器未实现）。
> **旧的「导出 unknown / 层完整性未核 / 接口返回暂不提供」表述已全部作废** —— 阶段 B 已实测转正。同理 `pour_delete` 不再写「未真机验证」。

**改能力状态必须同时补 `evidence` 和 `verify-engine.ts` 断言**，否则自检会红。

## 3. 50 条审查规则（`src/lib/edaAnalyzer.ts` → `RULE_CATALOG`）

`src/engine/ruleRegistry.ts` 为这些规则补了版本、证据要求、证据不足时的语义（`skip` / `report insufficient_data`）和修复验证方式；离线镜像在 `mcp/lceda-rules.mjs`，由 `scripts/verify-cli.ts` 保证 TS↔MJS 一致。

> 2026-12-16 更新：`GET /api/v1/rules` 应为 `count=50`。第 43–50 条为把原「人工核查项」编译为可机检的几何规则（直角/长斜线/碎线段/死端/T 型/穿器件/冗余双线/晶振包地），实现位于 `edaAnalyzer.ts` 第 24b 段，`mcp/lceda-rules.mjs`、`ruleRegistry.ts:4` 注释均已同步为 50。同日二轮修正 4 处规则精度：`DFM-RIGHT-01` 不计焊盘/过孔引出点处的直角；`DFM-STUB-01` 不计与同网焊盘/过孔/另一同网走线端点相连的引线短段；`DFM-TEE-01` 不计端点落焊盘/过孔处的物理连接；`SI-GUARD-01` 只统计晶振焊盘外围 2.54mm 环带内 GND 过孔，间距取最近邻距离（非全集合最大两两距离）。

| 代码 | 域 | 级别 | 标题 | 依据 | 可自动修 |
|---|---|---|---|---|---|
| ERC-001 | ERC | error | 单端悬空网络（含 EN/NRST 高危） | netlist | 是 |
| ERC-PWR-04 | ERC | error | 同一网络多个 POWER_OUT 驱动源 | netlist + pin electrical type | 否 |
| ERC-PP-01 | ERC | warning | 疑似推挽输出冲突（≥2 个 OUTPUT 同网） | netlist + pin electrical type | 否 |
| ERC-NC-01 | DATASHEET | error | 关键引脚被标记 NC | netlist + pin names | 否 |
| ERC-RAIL-SHORT-01 | ERC | error | 不同电压域电源轨短接 | netlist + pin names | 否 |
| ERC-TYPEC-01 | ERC | error | Type-C CC1/CC2 缺少 5.1kΩ 下拉 | netlist + connector recognition | 是 |
| ERC-I2C-02 | ERC | warning | I2C 总线缺少上拉电阻 | netlist | 是 |
| ERC-USB-03 | ERC | error | USB D+/D- 极性交叉错连 | netlist | 是 |
| ERC-LEVEL-01 | ERC | warning | 跨电压域信号直连 | netlist + rail inference | 否 |
| DS-PWR-01 | DATASHEET | error | 反馈分压实际输出偏离标称 > 4% | netlist + Vref | 是 |
| DS-ABS-02 | DATASHEET | error | 电源轨超过下游器件绝对最大额定值 | netlist + absMax | 否 |
| DS-PIN-01 | DATASHEET | error | 手册关键引脚未连接 | netlist + pinRules | 否 |
| SCH-PWR-SRC | ERC | error | 电源轨缺少来源 | netlist | 否 |
| SCH-CAP-01 | ERC | warning | 电源轨缺少去耦电容 | netlist | 是 |
| SCH-XTAL-01 | ERC | warning | 晶振缺少负载电容 | netlist | 否 |
| PWR-BUCK-CAP | ERC | warning | Buck 自举/输入电容缺失 | netlist | 否 |
| CO-SYNC-01 | CO_DESIGN | error | 原理图器件在 PCB 缺少封装 | schematic + pcb | 否 |
| CO-NET-02 | CO_DESIGN | error | 焊盘网络与原理图不一致 | schematic + pcb pads | 否 |
| CO-SYNC-03 | CO_DESIGN | warning | PCB 存在孤立封装 | schematic + pcb | 否 |
| CO-DEC-03 | CO_DESIGN | warning | 去耦电容距电源引脚过远 | geometry | 是 |
| SI-ANT-01 | PCB_SI | error | 天线/高压净空区被铺铜侵入 | geometry | 是 |
| SI-PWR-02 | PCB_SI | warning | Buck 开关热环路过大 | geometry | 是 |
| SI-DIFF-03 | PCB_SI | warning | 差分对长度偏差超限（默认 0.5mm，高速 Skill 收紧至 0.15mm） | geometry | 否 |
| DRC-CLR-01 | DFM | error | 同层异网走线净间距不足 | geometry | 否 |
| DFM-TRK-01 | DFM | error | 线宽低于工艺下限 | geometry | 是 |
| DFM-VIA-02 | DFM | error | 过孔孔径/焊环低于工艺下限 | geometry | 是 |
| DFM-SILK-01 | DFM | warning | 丝印压焊盘 | silk + pads | 否 |
| PCB-COURTYARD-01 | DFM | warning | 封装装配间距 < 0.25mm | geometry | 否 |
| PCB-UNROUTED-01 | DFM | warning | 存在未布线的网络 | schematic + pcb tracks | 否 |
| PCB-PWR-WIDTH | DFM | warning | 电源走线宽度不足以承载电流 | geometry + IPC-2221 | 是 |
| PCB-COLLIDE-01 | DFM | error | 封装物理重叠 | geometry | 否 |
| PCB-EDGE-01 | DFM | error | 器件/走线越过板框 | geometry | 否 |
| PCB-POUR-NONE | DFM | warning | 缺少 GND 铺铜 | geometry | 是 |
| PCB-POUR-EDGE | DFM | warning | 铺铜距板边过近 | geometry | 否 |
| PCB-POUR-CLASH | DFM | error | 不同网络铺铜冲突 | geometry | 否 |
| EDA-DRC-01 | DFM | error | EDA 官方 DRC 违规项 | `pcb_Drc.checkDetailed` | 否 |
| **ERC-BJT-01** | ERC | warning | 三极管基极直连 MCU 引脚缺少限流电阻 | netlist | 否 |
| **DFM-ACUTE-01** | DFM | warning | 走线存在 <75° 锐角拐弯（酸角/阻抗突变） | geometry | 否 |
| **DFM-VIP-01** | DFM | warning | 非盘中孔工艺小封装焊盘内直接打过孔（漏锡/立碑） | geometry + pads | 否 |
| **DRC-HV-01** | DFM | error | 高压网络爬电距离/电气间隙不足（IEC 60664-1） | geometry + netlist | 否 |
| **DFM-SKILL-01** | DFM | warning | 违反激活定制 Skill 工艺与板框/层数约束 | geometry + custom_skill | 否 |
| **PWR-TRK-CONSIST-01** | DFM | warning | 同一电源网络走线存在显著细颈（线宽不一致） | geometry | 否 |
| **DFM-RIGHT-01** | DFM | warning | 走线存在 90° 直角硬折拐弯 | geometry | 否 |
| **DFM-DIAG-01** | DFM | warning | 存在超过 3mm 的长距离斜线走线 | geometry | 否 |
| **DFM-STUB-01** | DFM | warning | 存在短于 0.5mm 的碎线段 | geometry | 否 |
| **DFM-DEAD-01** | DFM | error | 走线端点悬空（死端线头） | geometry + pads | 否 |
| **DFM-TEE-01** | DFM | warning | 同层同网走线存在 T 型分叉 | geometry | 否 |
| **DFM-CROSS-01** | DFM | warning | 走线穿过两脚器件两焊盘中心（器件内部走线） | geometry + pads | 否 |
| **DFM-REDUNDANT-01** | DFM | warning | 同层同网存在冗余并行重复走线 | geometry | 否 |
| **SI-GUARD-01** | PCB_SI | warning | 晶振区域缺少 GND 包地过孔阵列 | geometry + netlist | 否 |

**动态门限（不是第二套规则）** —— 全部在 `src/lib/edaAnalyzer.ts`：

| 规则 | 变量 / 行号 | 默认 → 收紧 | 落地细节 |
|---|---|---|---|
| `SI-DIFF-03` | `diffSkewLimitMm` `:717` | `0.5mm` → `0.15mm`（激活高速 SI Skill） | RULE_CATALOG 标题已带动态说明；`fixSuggestion`（`:729`）实时展示生效门限与激活 Skill 名称（F-#3 提案 2 已编码） |
| `CO-DEC-03` | `decapMarginMm` `:663` | `4.0mm` → `3.0mm`（激活定制 Skill） | 与 `max(ic.width, ic.height) × 0.75` 叠加判距离 |

- `PWR-TRK-CONSIST-01`（F-#3 提案 1 已编码）：按 `layer::net` 分组查 `isHighCurrentNet`，排除 `<1.0mm` 短扇出/测试点短桩与跨层段；同层 ≥2 段、主干 `maxWidth ≥ 0.4mm` 且 `minWidth < maxWidth × 0.5`（`k=0.5`）时 warning，**不自动改线宽**。实现 `edaAnalyzer.ts:1047-1084`。
- `src/engine/ruleRegistry.ts:4` 只有「currently 42」的顶部注释，**不含阈值逻辑**；回信曾说落点在 `ruleRegistry.ts`、以及 `decapMarginMm` 在 `:657`，均为笔误 —— 按 `edaAnalyzer.ts` 实际行号查（我方实测，16:23 回信已确认）。

**未实现但已在目标中列出（不得假装有覆盖）**：`THERMAL-ENCLOSURE-01`（关键热源温升）、`PI-DECOUPLE-01`（去耦网络阻抗）、`MFG-GATE-01`（Gerber/BOM/PnP 交付门禁）。
> 注意：**导出能力（`export.gerber` / `export.bom`）已 supported，但 `MFG-GATE-01` 这条「把交付校验纳入审查规则」仍未实现**，两者不是一回事，别混。

## 4. 官方 API 陷阱（19 条，见 `failure-playbook.md` 的症状对照）

1. 图元 ID 是 **`globalIndex`**，不是 `primitiveId` / `uuid`。
2. `getAllNets()` 返回对象 `{net, color, length}`，名字在 `.net`。
3. `getAllPrimitivesByNet()` 包装对象不带几何访问器；真线宽要 `pcb_PrimitiveLine.get(ids)`，坐标在 `pathString: [[x,y,'L']]`。
4. 板框在 **`pcb_PrimitivePolyline` 的 layer 11**，不在 `pcb_PrimitiveLine`。
5. 多边形 `['R', x, y, w, h, ...]` 的 **y 是上边缘**，矩形向下延伸（`y-h .. y`）。
6. `rebuildAllCopperRegions()` 自己形成一个命令组 → 撤销要**两次**。
7. `commitCommandGroup()` 后**同一次 invocation 内** `getAll()` 仍返回旧值，验证必须另起一次调用。
8. 已关闭的命令组再 commit 抛 `[CONFLICT]`。
9. 铺铜只有参数化轮廓：`discretize()` = `Not implemented`、`getBoundingBox()` = `null`、`getCenter()` = `{}`。顶点拿不到，几何相交算不了。
10. 采集期间活动文档会漂移 → 必须做同文档断言（重激活 + 重读器件数比对）。
11. 定位前置条件是**文档已就绪**，不是会话活着。
12. `lceda-pro open --headless true` 的 session 会消失；用户图形会话（`origin: user`）更稳。
13. **`lib_Device.getByLcscIds()` 返回对象的嵌套字段**：`footprint` / `manufacturer` 可能是 `{ uuid, name }` 对象，直接 `String()` 会变 `"[object Object]"`；返回项未必回填 `supplierId`，需按请求 ID 索引保底并提取 `.name`（见 `src/lib/lcscLookup.ts`）。
14. **Layer 11 异形板框多边形含字符串指令 token**：心形/自定义板框 `getState_Polygon()` 数组里穿插 `'L'` 等命令字符串，不能固定步长 `i += 2` 读取，须跳过字符串 token 再成对取 `(x, y)`（见 `src/lib/lcedaLiveCapture.ts`）。
15. **原理图批量摆件用 `sch_PrimitiveComponent.create`，不是 `sch_SourcePrimitiveComponent.add`**：先经 `lib_Device.getByLcscIds`/`search` 取得真实器件句柄，再 `create`，并用 `toAsync().setState_Designator()` 设位号（见 `src/lib/lcedaCli.ts`、`mcp/lceda-scripts.mjs`）。
16. **V4.1.126 的 BOM / PnP CSV 默认 UTF-16LE（带 `FF FE` BOM）+ Tab 分隔**：直接按 UTF-8 解码会产生 `\u0000` 空字符、内容全乱。须先探测 BOM：`FF FE` → `utf16le`、`FE FF` → 字节序交换后 `utf16le`，否则才按 `utf8`；分隔符用 `/[,;\t]/`，不能只认逗号。见 `src/lib/manufactureExport.ts:215-229`（`decodeExportTextBuffer`）、`:235-241`（`verifyBomContent`）。阶段 B 实测捕获。
17. **`eda.dmt_Pcb.getAllPcbsInfo()` 是复数 `Pcbs`**：写成 `getAllPcbInfo()` 会静默 `undefined` 或报错。遇到「静默成功但没数据」先核对方法名，别急着改调用链。**2026-12-12 20:06 回信新增**。
18. **`eda.pcb_Drc.checkDetailed()` 返回状态对象，不是数组**：返回 `{ state, totalCount, failedItems, violations }`，直接遍历会报 `not iterable`；取 `.violations` / `.failedItems`。同时 `getState_Polygon().polygon` 含 `'L'` 等指令字符 token（同 #14），须跳过非数字字符串后再成对解析 `(x, y)`。**2026-12-12 20:06 回信新增**。
19. **`eda.pcb_Document.startAutoRouting()` 优化等级与轮询窗口**：`ULTRA_FAST` 用 `{ optimization: 2 }` 稳定，`COMPLETION` 用 `{ optimization: 1 }`，传 `optimization: 3` 易失败/卡死；`getAutoJobStatus(jobId)` 建议 `2000ms` 轮询间隔、`135s` 超时窗口（`invokeScript` 设 `240_000ms`）。**2026-12-12 20:06 回信新增**。

> #13–#15 为 Antigravity 回信提供、我方核对落点文件存在但**未独立真机复验**，标注「对方实测」。
> #16 我方**静态核对** `manufactureExport.ts` 解码函数与 BOM 校验逻辑属实，但未独立复现 BOM 导出，标注「对方实测 / 我方静态核对」。
> **#17–#19 为 12-12 20:06 回信提供的 V4.1.126 真机实测，我方核对文档口径并补录，未独立真机复验**；症状对照见 `failure-playbook.md` I 节。注意 #19 涉及官方内置自动布线，本工程硬约束「严禁 AI 调用内置自动布线」不因此放宽，普通板仍走本地路由 / 人工走线。
> 回信把落点写为 `manufactureExport.ts:216`，实测该函数在 `:215-229`，`:216` 是 BOM 探测行 —— 按函数整体记更准。

## 5. 写操作编排（不得跳过）

```
validate → authorize(gateWrite) → lock → snapshot → apply
        → recapture → verify → commit / rollback
```

`src/engine/execution.ts` 负责编排；`src/adapters/lceda.ts` 是唯一知道官方字段名的地方；`src/lib/lcedaApply.ts` 生成事务脚本。

**回滚靠命令组栈，不靠快照**：官方没有「恢复采集状态」的 API；`undoLastCommandGroup()` 只退最近一组，连续多次修改必须按栈序逐组回退。快照只用于取证与比对。

### 5.1 同步后 DRC 自动收敛门禁（2026-12-11 阶段 A，对方实测 / 我方静态核对）

`POST /api/cli/sync-project` 新增可选 `autoConverge?: boolean`，调度在 `src/lib/syncConvergence.ts`（Antigravity 独占）：

- **只**对 `supported` 的可自动修违规项（`pcb.write.track_width` / `pcb.write.pour_create`）自动修补，走 `beginCommandGroup` 事务。
- **另起独立只读 DRC 复读** —— 刻意避开陷阱 #7（提交后同次 invocation 的 `getAll()` 有滞后），不在同一脚本内自证。
- 回传 `convergence`：`beforeDrcCount` / `afterDrcCount` / `appliedRepairs` / `manualReviewIntents`。
- `experimental` / `unknown` **不自动执行**，转入 `manualReviewIntents` 保留人工确认。这是五态能力门禁在写回链路的落点，**不得把审批类能力塞进自动收敛**。

### 5.2 异步任务队列与制造导出（2026-12-11 阶段 B，对方实测 / 我方静态核对）

`src/engine/taskQueue.ts`（Antigravity 独占）：**持久化串行 FIFO 队列**，`concurrency=1`，落盘 `data/engine/jobs.json` + `jobs.jsonl`（服务重启后任务不丢）。

| 路由 | 作用 |
|---|---|
| `GET /api/jobs` / `GET /api/jobs/:id` / `POST /api/jobs/:id/cancel` | 任务列表 / 单任务状态（含日志与结果）/ 取消 |
| `POST /api/jobs/sync-project` | 返回 `202` + `pollUrl`，复用 `executeSyncProjectJob` 与 `autoConverge` |
| `POST /api/jobs/export-manufacture` | 返回 `202`，异步导出与校验 |
| `POST /api/export/manufacture` | **同步只读**导出 BOM/Gerber/PnP + Gerber 层校验 |

- 队列解决了硬约束 #4（CLI 单次 8–20s）：长链路任务不再塞进单次 CLI，改为提交 job 后轮询 `pollUrl`。
- **只读导出也必须有校验**：`verify-core.ts` 已含 Gerber 缺层拦截与 UTF-16LE BOM 解码回归；导出「成功」不等于「交付合格」，`missingLayers` 必须为空。
- MCP 阶段 B 新增 `lceda_job_submit` / `lceda_job_status`（当时为第 31–32 个工具）；另有 `lceda_draw_and_sync` 的 `autoConverge` 参数（阶段 A）。**当前工具总数为 31**（12-14 21:45 之后口径：`verify-mcp-e2e.ts:107` 断言 31，静态核对 `mcp/lceda-mcp-server.mjs` 的 `TOOLS` 数组亦为 31），历史文档里的 32 不再适用。
- 旧的「暂无异步任务队列」「L3 全自动闭环缺它」表述**已作废**。

### 5.3 阶段 C 量化基准与真实 MCP E2E（2026-12-11 17:12，对方实测 / 我方只读与静态核对）

两条新增工程自检命令（`package.json` 已定义，我方实测脚本存在）：

| 命令 | 脚本 | 产物 / 验证 |
|---|---|---|
| `npm run benchmark` | `scripts/benchmark-boards.ts` | `data/benchmark/latest-report.json`：4 板量化基准，`boardsTested=4` / `boardsPassed=4` / `totalOverlaps=0` / `defectRecallRate="3/3 (100%)"` |
| `npm run verify:mcp` | `scripts/verify-mcp-e2e.ts` | 拉起 `mcp/lceda-mcp-server.mjs` 真实 Stdio 子进程（JSON-RPC 2.0 → `http://127.0.0.1:3102`）：`listTools` **31 工具**（`verify-mcp-e2e.ts:107` 断言 31，静态核对 `mcp/lceda-mcp-server.mjs` 亦为 31）/ `lceda_list_rules` **50 规则** / `lceda_staged_design` 5 条 `pcbTracks` / `lceda_audit_design` 3 条缺陷（2026-12-16 二轮 live 实测） |

- 4 板（2026-12-16 二轮 live 重跑，`generatedAt 2026-12-16T10:42:19.398Z`）：`nfc_heart_bare_pads`（4 器件 / 2 裸焊盘 / 26 走线 / **89 分** / 1 error 4 warnings）、`stm32_minimal_system`（13 器件 / 55 走线 / 33 过孔 / **100 分** / 0 错 0 warning / `J1.x=7.4mm`）、`buck_tps54302_power`（6 器件 / 16 走线 / **92 分** / 4 warnings / `safeRepairIntents=3`）、`esp32_s3_rf_usb`（**79 分** / 缺陷召回 `3/3` / 7 errors）。
- **基准反哺修复的 4 类自动布局器缺陷**：`autoLayoutEngine.ts` 的 `padMask` 禁孔掩码（`DFM-VIP-01`）、off-grid 焊盘引出正交 L 型拐角（`DFM-ACUTE-01`）、GND 扇出 `hasTopClearance` 多半径避让（`DRC-CLR-01`）；`circuitBlocks.ts` 按 `keepoutZones` 裁减默认 BOTTOM GND 铺铜（`SI-ANT-01`）。这些是**修复生成器输出的缺陷，不是新增规则**。
- **`layoutScore` / 缺陷召回率是评测指标，不是 DRC 门限**，不得写进 `capabilities.ts` / `ruleRegistry.ts`；引用数值须注明来自 `data/benchmark/latest-report.json`。

### 5.4 AI 画板规范性 / 50 条几何规则收口（2026-12-16 二轮）

- **规则与知识库对齐**：`DFM-RIGHT-01`/`DFM-DIAG-01`/`DFM-STUB-01`/`DFM-DEAD-01`/`DFM-TEE-01`/`DFM-CROSS-01`/`DFM-REDUNDANT-01`/`SI-GUARD-01` 均以 wiki《PCB 设计走线指导》《走线常见错误》《晶振布局》为依据；误报口径见第 3 节 2026-12-16 说明。
- **生成器内化**：`src/lib/autoLayoutEngine.ts` 新增 `smoothTrackCorners()` — 对 A* 网格走线的 90°/锐角拐角做 45° 倒角（135° 钝角），同时守住 ≥0.5mm 非引线段、≤3mm 斜线、同层异网净距与差分包长度；并在晶振焊盘外围自动布置 GND 包地过孔阵列（≥8 个、最近邻 ≤2.54mm）。
- **块级修复**：`circuitBlocks.ts` 的 ESP32-S3 块移除两端悬空的预置 3V3 走线（原会触发 `DFM-DEAD-01`），交由自动布线/人工布线连接。
- **回归**：`verify-core.ts` 第 9 节新增 8 条新规则合成命中 + 3 类误报豁免 + 生成器合规断言；`verify-engine.ts` 规则数断言、`verify-cli.ts` `catalogRules` 与 `verify-mcp-e2e.ts` 规则数均已同步 50。

## 6. 提交前清单（8 条命令基线 + 2 条纪律，2026-12-11 17:12 阶段 C 收口）

1. `npx tsc --noEmit -p tsconfig.json` → 0 错
2. `npx tsx scripts/verify-core.ts` → 核心拓扑 / 块 / Wiki 规则 / 捕获多边形与裸焊盘 / Skill 联动 / A* 布局布线回归（含 `PWR-TRK-CONSIST-01` 细颈触发 / `<1.0mm` 短桩豁免 / `SI-DIFF-03` `< 0.15mm` 回归；**阶段 B 新增**队列取消与完成、Gerber 缺层拦截、UTF-16LE BOM 解码）
3. `npx tsx scripts/verify-cli.ts` → CLI 适配 + **50** 条规则 TS↔MJS 一致性（我方实测 `catalogRules: 50`）
4. `npx tsx scripts/verify-engine.ts` → **48** 全绿（我方本轮复验 `48 passed / 0 failed`；阶段 B 由 47 升 48）
5. `npx tsx scripts/verify-official.ts` → **60** 全绿（我方本轮复验 60/0）
6. `npx vite build` → 1689 modules
7. **`npm run benchmark`** → `scripts/benchmark-boards.ts`：**4/4 PASSED**、`totalOverlaps=0`、`defectRecallRate="3/3 (100%)"`（我方实读产物 JSON；未主动重跑）
8. **`npm run verify:mcp`** → `scripts/verify-mcp-e2e.ts` 真实 Stdio 子进程 E2E PASSED（**2026-12-16 二轮 live 实测**：`toolCount=31` / `rules=50` / `stagedTracks=5` / `auditFindings=3`；需要 3102 已监听）

补充：动过采集 → 真采一次，器件数与文档名自洽；动过写回 → 真机写 + 撤销 + **独立调用**复读确认还原；新增实测结论写进 `failure-playbook.md`，只是推测则**标明是推测**。
> 对方回信标题写「9 项全量实测」，正文实列 **8 条命令 + 1 条 PID 环境项**；本端按 8 条命令 + PID 口径记录，不把环境项算作自检命令。

## 7. 环境实测值

- 服务端口 **3102**（单实例；HMR WebSocket 复用主 HTTP 服务，不再占 24678）。**2026-12-16 18:39 二轮 live 实测**：`/api/health` 200 / `v3.0.0` / `rules=50`、`GET /api/v1/rules` `count=50`、`npm run verify:mcp` PASSED（31 工具 / 50 规则 / 5 tracks / 3 findings）、`LISTENING PID 6132`（历史 PID 26196 → 33576 → 36568 → 36956 → 6132，以最新为准）；由本会话以 `$env:PORT='3102'; npx tsx server.ts` 启动（单会话顺序接管）。
- 阶段 C 产物：`data/benchmark/latest-report.json`（当前 `generatedAt 2026-12-16T10:42:19.398Z`）；引用 4 板指标读它，不凭记忆。
- 工作区工程「智慧交通」`501e0cbab5e8414a96d662fe62d474fe`
- PCB1 `379a…`：65 器件 / 1058 走线 / 2 铺铜；PCB2 `a0d1cfc11f2c88b8`：69 / 1116 / 0 铺铜
- PCB2 板 87.56×46.1mm，板框源 `["R",1292.2047,3895,3447.2047,1814.8031]`（mil，y 为上边缘）
- 客户端 **12-14 实测 `4.1.128.eafc08c8`**（`lceda-pro` / `mainland` / `mode: ONLINE`，`GET /api/cli/detect` 命中；6 项 Source API 门限全 `true`）；`4.1.126.e878aa07` 为 12-11 实测基线。CLI `--code` / `--ext-uuid eda --code-file` / `--fn --args` 均合法（V4.1.126 实测，长脚本统一用 `--code-file` 最稳妥）。
- **12-14 新增 `computeSourceApiGates(version)` 六段版本门限**（`src/lib/lcedaExecutor.ts` / `mcp/lceda-core.mjs`，Antigravity 实测 / 我方静态核对）：`4.1.70` CLI、`4.1.79` waitForReady、`4.1.83` SCH_Source*、`4.1.91` pinGeometry、`4.1.106` persistReady、`4.1.118` docsConsistent。`GET /api/cli/detect` 为只读探测路由；`scripts/detect-easyeda-cli.{ps1,sh,cmd}` 为跨平台只读探测脚本，区分国内版 / 国际版会话，**不强行下载、不写死安装路径**。`queryDocApi` / `queryDocFormat` 的 `--search` 与 `--class-name` 互斥。
- 阶段 B 实测用编辑器会话 `78159108…`、工程「示例工程_快速入门」（`波形变换电路`），仅用于只读导出与命令组写回验证，已撤销还原。

## 8. 语料 / OCR 覆盖（F-#2 完成后口径）

- 官方 wiki 72 页 / 288 配图 URL，正文约 14.6 万字符，单一真源在 `references/wiki/`。
- 逐张全文转录：总纲页 21 图（`official-guidance.md`）+ **F-#2 模块化设计 4 页 13 图**（`module-guidance-ocr.md`）= **34 图**；余 **254 图仅存 URL**。
- F-#2 覆盖 `dc-dc-moduler`(8) / `ldo-moduler`(2) / `usb-interface`(2) / `crystal-oscillator-circuit`(1)，逐张下载官方原图转录，**图中文字与正文数值严格分离、不清晰处如实标注、不新增门限**。
- 引用配图内容时注明来自 `module-guidance-ocr.md` 的逐图转录；引用未转录的图必须写「来自配图，未逐字转录」。

# AloneGPU/LCEDA 规则错码 -> 标准自愈修复手册（Repair Playbook）

本手册对齐 `AloneGPU/LCEDA/src/lib/edaAnalyzer.ts`（50 条规则）与 `src/engine/repair.ts` / `src/engine/ruleRegistry.ts`。收到审计结果后，**必须先按错码查表，严禁盲猜修复动作**。

## 一、原理图与 Datasheet 规则（重点支撑 `sch_review_fix` 模式）

| 规则码 | 缺陷含义 | 根因排查重点 | 标准修复动作（经 ExecutionEngine） | 复检判定 |
| :--- | :--- | :--- | :--- | :--- |
| `ERC-TYPEC-01` | Type-C CC 引脚缺失或共用 5.1kΩ 电阻 | CC1/CC2 悬空或短接共用单电阻 | 拆分为两颗独立 5.1kΩ 0402（C25905）分别接 GND | 重新采集 + 本规则清零 |
| `ERC-PWR-04` / `ERC-PP-01` | 电源引脚冲突 / 电源网络缺少驱动源 | 输出脚互连或漏放电源旗标 | 核对电源树与网络标签命名，修正错误短接 | 跑 ERC + 网表连通复检 |
| `ERC-NC-01` | 关键引脚悬空未标 NC | 未用 GPIO 漏标 NC 或漏接电源/地 | 确认非必需引脚后调 `SCH_SourcePin.setNoConnect`；必需引脚补连线 | `waitForAllDocsConsistent` + ERC=0 |
| `ERC-I2C-02` / `ERC-LEVEL-01` | I2C 缺上拉或跨电压域直连 | 3.3V 与 5V IO 直接相连或漏 4.7kΩ 上拉 | 补 4.7kΩ 上拉至对应逻辑电源或加电平转换 | 拓扑复查无跨压域告警 |
| `ERC-USB-03` | USB D+/D- 缺 ESD 或接反 | 入口未过 USBLC6 或 DP/DN 交叉 | 插入 `usb_typec_5v` ESD 保护结构并核对引脚 | ERC=0 + 网络名一致 |
| `DS-PWR-01` / `DS-ABS-02` | Buck/LDO 分压超下游 AbsMax 或电压不匹配 | 反馈分压 `Vref*(1+Rtop/Rbot)` 计算错 | 调 `lceda_calc_circuit` 重算电阻值，通过 `setComponentValue` 修正 | 重新运行 Datasheet 规则通过 |
| `DS-PIN-01` | IC 必接控制脚错误（EN / BOOT / NRST / V3） | ESP32 EN 缺 RC、STM32 BOOT0 悬空 | 补 10kΩ+1uF（EN）或 10kΩ 下拉（BOOT0） | Datasheet 约束全通过 |
| `SCH-CAP-01` / `CO-DEC-03` | IC 电源脚缺 100nF 去耦或 PCB 距离超标 | 漏放去耦电容或布局远离芯片 > 2.5mm | 原理图补 100nF（C1525），PCB 移至目标电源脚 <= 2.5mm | 重跑规则 + 测距达标 |
| `SCH-XTAL-01` / `SI-GUARD-01` | 晶振负载电容不匹配或未包地 | 匹配电容缺失或下方跨分割 | 补匹配电容并移动至 MCU OSC 脚 <= 5mm，底层保留完整 GND | 晶振区域截图复核 + 规则清零 |

## 二、PCB 布局、SI、DFM 与官方 DRC 规则

| 规则码 | 缺陷含义 | 当前引擎状态 | 标准修复动作 | 复检判定 |
| :--- | :--- | :--- | :--- | :--- |
| `CO-SYNC-01` / `CO-SYNC-03` / `CO-NET-02` | 原理图与 PCB 器件/网表不同步 | 需同步 | 先确认原理图 ERC=0，再执行 `lceda_sync_schematic_to_pcb` | 同步差异数为 0 |
| `PCB-COLLIDE-01` / `PCB-COURTYARD-01` / `PCB-EDGE-01` | 器件碰撞、丝印外框重叠或越板框 | 布局求解 | 调 `lceda_place_components` / `solve_placement.py` 重算 0 碰撞坐标 | `overlaps == 0` 且 0 越界 |
| `PWR-TRK-CONSIST-01` / `SI-PWR-02` / `DFM-TRK-01` | 电源线过细或同网线宽不一致 | **已支持自动回写** | 经 `ExecutionEngine` 调 `setTrackWidth` 加粗至 >= 25mil（或按载流计算） | 重新采集 + 规则清零 |
| `SI-ANT-01` | 无线模组天线下方/周边违规铺铜或走线 | **已支持铺铜操作** | 删除/挖空天线投影区铜皮（Keepout >= 15mm）并移走侵入走线 | 铺铜重建 + 截图复核 |
| `SI-DIFF-03` | 差分对（USB/RS485）耦合或等长超差 | 本地路由重布 | 通过工作台本地 `pcbRouter.ts` 重布差分对，保持紧耦合等长 | 重跑 SI 规则通过 |
| `DFM-SILK-01` | 丝印压焊盘/过孔或字高过小 | 布局/后处理 | 移动位号丝印至器件外侧空白处，确保字高 >= 0.8mm | 视觉截图 + DFM 复查 |
| `PCB-UNROUTED-01` / `EDA-DRC-01` / `DRC-CLR-01` | 存在飞线或官方 DRC 间距/短路违例 | 本地路由闭环 | 调 `lceda_locate` 定位精确图元 ID，走本地路由重布或调整间距；**严禁调嘉立创内置自动布线** | `pcb_Drc.checkDetailed()` 返回 0 Error |

## 三、待补齐的 V4.0 计划规则（已登记于 `ruleRegistry.ts`）
- `THERMAL-ENCLOSURE-01`：关键热源（LDO/Buck/MOS）温升与铜面积估算；
- `PI-DECOUPLE-01`：多电源域去耦网络完整性评估；
- `MFG-GATE-01`：出厂门禁（交叉核对 Gerber、BOM、PnP 位号与工程版本号 100% 一致）。

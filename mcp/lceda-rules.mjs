/**
 * Audit rule catalog, mirrored from `src/lib/edaAnalyzer.ts` (RULE_CATALOG).
 *
 * Kept as a zero-dependency copy so the MCP server can answer "what rules do
 * you actually run?" even when the HTTP workbench is not started.
 * `scripts/verify-cli.ts` asserts the two stay identical.
 */

export const RULE_CATALOG = [
  { code: 'ERC-001', domain: 'ERC', severity: 'error', title: '单端悬空网络（含 EN/NRST 高危）', basis: 'netlist', autoFix: true },
  { code: 'ERC-PWR-04', domain: 'ERC', severity: 'error', title: '同一网络多个 POWER_OUT 驱动源', basis: 'netlist + pin electrical type', autoFix: false },
  { code: 'ERC-PP-01', domain: 'ERC', severity: 'warning', title: '疑似推挽输出冲突（≥2 个 OUTPUT 同网）', basis: 'netlist + pin electrical type', autoFix: false },
  { code: 'ERC-NC-01', domain: 'DATASHEET', severity: 'error', title: '关键引脚被标记 NC', basis: 'netlist + pin names', autoFix: false },
  { code: 'ERC-RAIL-SHORT-01', domain: 'ERC', severity: 'error', title: '不同电压域电源轨短接', basis: 'netlist + pin names', autoFix: false },
  { code: 'ERC-TYPEC-01', domain: 'ERC', severity: 'error', title: 'Type-C CC1/CC2 缺少 5.1kΩ 下拉', basis: 'netlist + connector recognition', autoFix: true },
  { code: 'ERC-I2C-02', domain: 'ERC', severity: 'warning', title: 'I2C 总线缺少上拉电阻', basis: 'netlist', autoFix: true },
  { code: 'ERC-USB-03', domain: 'ERC', severity: 'error', title: 'USB D+/D- 极性交叉错连', basis: 'netlist', autoFix: true },
  { code: 'ERC-LEVEL-01', domain: 'ERC', severity: 'warning', title: '跨电压域信号直连', basis: 'netlist + rail inference', autoFix: false },
  { code: 'DS-PWR-01', domain: 'DATASHEET', severity: 'error', title: '反馈分压实际输出偏离标称 > 4%', basis: 'netlist + Vref', requiresData: 'datasheet.vrefVolts', autoFix: true },
  { code: 'DS-ABS-02', domain: 'DATASHEET', severity: 'error', title: '电源轨超过下游器件绝对最大额定值', basis: 'netlist + absMax', requiresData: 'datasheet.absMaxRatings', autoFix: false },
  { code: 'DS-PIN-01', domain: 'DATASHEET', severity: 'error', title: '手册关键引脚未连接', basis: 'netlist + pinRules', requiresData: 'datasheet.pinRules', autoFix: false },
  { code: 'SCH-PWR-SRC', domain: 'ERC', severity: 'error', title: '电源轨缺少来源', basis: 'netlist', autoFix: false },
  { code: 'SCH-CAP-01', domain: 'ERC', severity: 'warning', title: '电源轨缺少去耦电容', basis: 'netlist', autoFix: true },
  { code: 'SCH-XTAL-01', domain: 'ERC', severity: 'warning', title: '晶振缺少负载电容', basis: 'netlist', autoFix: false },
  { code: 'PWR-BUCK-CAP', domain: 'ERC', severity: 'warning', title: 'Buck 自举/输入电容缺失', basis: 'netlist', autoFix: false },
  { code: 'CO-SYNC-01', domain: 'CO_DESIGN', severity: 'error', title: '原理图器件在 PCB 缺少封装', basis: 'schematic + pcb', autoFix: false },
  { code: 'CO-NET-02', domain: 'CO_DESIGN', severity: 'error', title: '焊盘网络与原理图不一致', basis: 'schematic + pcb pads', requiresData: 'pcb.footprints[].pads[].net', autoFix: false },
  { code: 'CO-SYNC-03', domain: 'CO_DESIGN', severity: 'warning', title: 'PCB 存在孤立封装', basis: 'schematic + pcb', autoFix: false },
  { code: 'CO-DEC-03', domain: 'CO_DESIGN', severity: 'warning', title: '去耦电容距电源引脚过远', basis: 'geometry', autoFix: true },
  { code: 'SI-ANT-01', domain: 'PCB_SI', severity: 'error', title: '天线/高压净空区被铺铜侵入', basis: 'geometry', autoFix: true },
  { code: 'SI-PWR-02', domain: 'PCB_SI', severity: 'warning', title: 'Buck 开关热环路过大', basis: 'geometry', autoFix: true },
  { code: 'SI-DIFF-03', domain: 'PCB_SI', severity: 'warning', title: '差分对长度偏差超限（默认 0.5mm，高速 Skill 收紧至 0.15mm）', basis: 'geometry', autoFix: false },
  { code: 'DRC-CLR-01', domain: 'DFM', severity: 'error', title: '同层异网走线净间距不足', basis: 'geometry', autoFix: false },
  { code: 'DFM-TRK-01', domain: 'DFM', severity: 'error', title: '线宽低于工艺下限', basis: 'geometry', autoFix: true },
  { code: 'DFM-VIA-02', domain: 'DFM', severity: 'error', title: '过孔孔径/焊环低于工艺下限', basis: 'geometry', autoFix: true },
  { code: 'DFM-SILK-01', domain: 'DFM', severity: 'warning', title: '丝印压焊盘', basis: 'silk + pads', requiresData: 'pcb.silkTexts', autoFix: false },
  { code: 'PCB-COURTYARD-01', domain: 'DFM', severity: 'warning', title: '封装装配间距 < 0.25mm', basis: 'geometry', autoFix: false },
  { code: 'PCB-UNROUTED-01', domain: 'DFM', severity: 'warning', title: '存在未布线的网络', basis: 'schematic + pcb tracks', autoFix: false },
  { code: 'PCB-PWR-WIDTH', domain: 'DFM', severity: 'warning', title: '电源走线宽度不足以承载电流', basis: 'geometry + IPC-2221', autoFix: true },
  { code: 'PCB-COLLIDE-01', domain: 'DFM', severity: 'error', title: '封装物理重叠', basis: 'geometry', autoFix: false },
  { code: 'PCB-EDGE-01', domain: 'DFM', severity: 'error', title: '器件/走线越过板框', basis: 'geometry', autoFix: false },
  { code: 'PCB-POUR-NONE', domain: 'DFM', severity: 'warning', title: '缺少 GND 铺铜', basis: 'geometry', autoFix: true },
  { code: 'PCB-POUR-EDGE', domain: 'DFM', severity: 'warning', title: '铺铜距板边过近', basis: 'geometry', autoFix: false },
  { code: 'PCB-POUR-CLASH', domain: 'DFM', severity: 'error', title: '不同网络铺铜冲突', basis: 'geometry', autoFix: false },
  { code: 'EDA-DRC-01', domain: 'DFM', severity: 'error', title: 'EDA 官方 DRC 违规项', basis: 'editor DRC engine (pcb_Drc.checkDetailed)', autoFix: false },
  { code: 'ERC-BJT-01', domain: 'ERC', severity: 'warning', title: '三极管基极直连 MCU 引脚缺少限流电阻', basis: 'netlist', autoFix: false },
  { code: 'DFM-ACUTE-01', domain: 'DFM', severity: 'warning', title: '走线存在 <75° 锐角拐弯（酸角/阻抗突变）', basis: 'geometry', autoFix: false },
  { code: 'DFM-VIP-01', domain: 'DFM', severity: 'warning', title: '非盘中孔工艺小封装焊盘内直接打过孔（漏锡/立碑）', basis: 'geometry + pads', autoFix: false },
  { code: 'DRC-HV-01', domain: 'DFM', severity: 'error', title: '高压网络爬电距离/电气间隙不足（IEC 60664-1）', basis: 'geometry + netlist', autoFix: false },
  { code: 'DFM-SKILL-01', domain: 'DFM', severity: 'warning', title: '违反激活定制 Skill 工艺与板框/层数约束', basis: 'geometry + custom_skill', autoFix: false },
  { code: 'PWR-TRK-CONSIST-01', domain: 'DFM', severity: 'warning', title: '同一电源网络走线存在显著细颈（线宽不一致）', basis: 'geometry', autoFix: false },
  { code: 'DFM-RIGHT-01', domain: 'DFM', severity: 'warning', title: '走线存在 90° 直角硬折拐弯', basis: 'geometry', autoFix: false },
  { code: 'DFM-DIAG-01', domain: 'DFM', severity: 'warning', title: '存在超过 3mm 的长距离斜线走线', basis: 'geometry', autoFix: false },
  { code: 'DFM-STUB-01', domain: 'DFM', severity: 'warning', title: '存在短于 0.5mm 的碎线段', basis: 'geometry', autoFix: false },
  { code: 'DFM-DEAD-01', domain: 'DFM', severity: 'error', title: '走线端点悬空（死端线头）', basis: 'geometry + pads', autoFix: false },
  { code: 'DFM-TEE-01', domain: 'DFM', severity: 'warning', title: '同层同网走线存在 T 型分叉', basis: 'geometry', autoFix: false },
  { code: 'DFM-CROSS-01', domain: 'DFM', severity: 'warning', title: '走线穿过两脚器件两焊盘中心（器件内部走线）', basis: 'geometry + pads', autoFix: false },
  { code: 'DFM-REDUNDANT-01', domain: 'DFM', severity: 'warning', title: '同层同网存在冗余并行重复走线', basis: 'geometry', autoFix: false },
  { code: 'SI-GUARD-01', domain: 'PCB_SI', severity: 'warning', title: '晶振区域缺少 GND 包地过孔阵列', basis: 'geometry + netlist', autoFix: false },
  { code: 'SI-DIFF-SKEW-01', domain: 'PCB_SI', severity: 'warning', title: '差分对等长偏差超限或跨层不一致（USB/CAN/ETH/MIPI）', basis: 'geometry + netlist', autoFix: false },
  { code: 'SI-4L-STACK-01', domain: 'PCB_SI', severity: 'warning', title: '四层板内电层参考平面缺失或高速线跨分割风险', basis: 'layers + zones + geometry', autoFix: false },
  { code: 'MFG-GATE-01', domain: 'DFM', severity: 'warning', title: '生产交付门禁（Gerber/BOM/PnP 位号与 LCSC 料号一致性）', basis: 'bom + footprints + manufacture deliverables', autoFix: false },
  { code: 'PCB-VIA-LIMIT-01', domain: 'DFM', severity: 'warning', title: '同一信号网络过孔数量超限（> 2 个/网，嘉立创认证规范）', basis: 'geometry + vias', autoFix: false },
  { code: 'SI-NO-VIA-01', domain: 'PCB_SI', severity: 'error', title: '关键高速/通信/时钟网络（USB/UART/晶振）违规换层或打孔', basis: 'geometry + vias + tracks', autoFix: false },
  { code: 'DFM-TRK-PAD-01', domain: 'DFM', severity: 'warning', title: '导线宽度大于所连焊盘宽度（嘉立创工艺扣分项）', basis: 'geometry + pads', autoFix: false },
  { code: 'DFM-SILK-SPEC-01', domain: 'DFM', severity: 'warning', title: '丝印工艺违背（字高 < 45mil / 顶层朝向 > 2 种 / 丝印重叠）', basis: 'silk', requiresData: 'pcb.silkTexts', autoFix: false },
  {"code":"SCH-LAYOUT-OVERFLOW-01","domain":"ERC","severity":"warning","title":"原理图器件越出 Bento 分区蓝框或符号互相重叠","basis":"schematic geometry","requiresData":"schematic.components[].pinBounds","autoFix":false},
  {"code":"SCH-MPN-CLUTTER-01","domain":"ERC","severity":"warning","title":"原理图阻容/接插件暴露冗长 12+ 位厂家料号（未清洗工程值）","basis":"schematic attributes","requiresData":"schematic.components[].visibleLabels","autoFix":false},
  {"code":"SCH-GND-ORIENT-01","domain":"ERC","severity":"warning","title":"原理图 GND 符号侧向/倒立或过近堆叠碰撞","basis":"schematic flags","requiresData":"schematic.netFlags","autoFix":false},
  {"code":"SCH-PIN-WIRE-SHORT-01","domain":"ERC","severity":"error","title":"原理图正交导线直穿异网引脚端点（管脚列隐性短接）","basis":"schematic geometry + netlist","requiresData":"schematic.components[].pins[].x","autoFix":false},
  {"code":"SCH-TOPOLOGY-STUB-01","domain":"ERC","severity":"warning","title":"原理图纯水平陈列+短桩堆砌（缺少 Bento 分区与竖直阻容拓扑）","basis":"schematic geometry","requiresData":"schematic.components[].rotation","autoFix":false},
];

export const RULE_CODES = RULE_CATALOG.map((r) => r.code);

/** Groups rules by domain for compact agent-facing summaries. */
export function summarizeRules() {
  const byDomain = {};
  for (const rule of RULE_CATALOG) {
    (byDomain[rule.domain] ||= []).push(rule.code);
  }
  return {
    total: RULE_CATALOG.length,
    autoFixable: RULE_CATALOG.filter((r) => r.autoFix).length,
    byDomain,
    bySeverity: RULE_CATALOG.reduce((acc, r) => {
      acc[r.severity] = (acc[r.severity] || 0) + 1;
      return acc;
    }, {}),
  };
}

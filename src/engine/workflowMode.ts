/**
 * Four-Mode Collaborative Workflow State Machine (Phase 1).
 *
 * Enforces explicit permission boundaries across Web UI, HTTP API, Agent tools,
 * and MCP tools so AI never writes PCB/routing outside the user's selected mode.
 *
 * Modes:
 *  - `full_stack`: AI schematic -> collision-free placement -> local pcbRouter.ts -> DRC=0 -> export
 *  - `sch_only`: AI schematic only (hard-blocks PCB sync/placement/routing/mutations)
 *  - `sch_review_fix`: User draws schematic, AI audits read-only & proposes approval-gated schematic ChangeSets
 *  - `sch_and_layout_human_route`: AI schematic + placement + DFM guidance, hard-blocks routing & outputs ManualRoutingGuide
 */
import type {
  DesignStage,
  EdaProject,
  ManualRoutingGuide,
  WorkflowMode,
} from '../types/eda';
import { analyzeCircuitTopology } from '../lib/topologyAnalyzer';

export interface WorkflowModeMeta {
  id: WorkflowMode;
  label: string;
  shortLabel: string;
  description: string;
  allowSchematicWrite: boolean;
  allowNewBoard: boolean;
  allowPcbPlacement: boolean;
  allowPcbRouting: boolean;
  deliverableSummary: string;
}

export const WORKFLOW_MODE_META: Record<WorkflowMode, WorkflowModeMeta> = {
  full_stack: {
    id: 'full_stack',
    label: 'AI 全栈模式',
    shortLabel: 'AI 全栈',
    description: 'AI 负责原理图、无碰撞布局、本地路由（严禁内置自动布线）、复读 DRC 与制造导出。',
    allowSchematicWrite: true,
    allowNewBoard: true,
    allowPcbPlacement: true,
    allowPcbRouting: true,
    deliverableSummary: 'ERC=0 + 0碰撞布局 + 本地路由 + DRC=0 + 飞线=0 + Gerber/BOM/PnP',
  },
  sch_only: {
    id: 'sch_only',
    label: '仅 AI 画原理图',
    shortLabel: '仅原理图',
    description: '仅允许原理图生成/修改、器件查库与 ERC 核验；硬性拦截任何 PCB 同步、布局与布线写操作。',
    allowSchematicWrite: true,
    allowNewBoard: true,
    allowPcbPlacement: false,
    allowPcbRouting: false,
    deliverableSummary: '可读原理图 + 真实 LCSC BOM + ERC=0 网表报告（不写 PCB）',
  },
  sch_review_fix: {
    id: 'sch_review_fix',
    label: '用户画原理图，AI 矫正纠错',
    shortLabel: '原理图纠错',
    description: '先只读采集与审计用户原理图，输出带规则码证据链的报告；仅经审批后通过 ExecutionEngine 精准修补原理图。',
    allowSchematicWrite: true,
    allowNewBoard: false,
    allowPcbPlacement: false,
    allowPcbRouting: false,
    deliverableSummary: '带规则码与位号证据链的审计报告 + 审批后可回滚原理图修复复检',
  },
  sch_and_layout_human_route: {
    id: 'sch_and_layout_human_route',
    label: 'AI 原理图+布局，人工布线',
    shortLabel: '布局+人工布线',
    description: 'AI 完成原理图与 0 碰撞 PCB 分区布局后显式停机，硬性拦截布线写入，并生成《人工布线优先级指引清单》。',
    allowSchematicWrite: true,
    allowNewBoard: true,
    allowPcbPlacement: true,
    allowPcbRouting: false,
    deliverableSummary: 'ERC=0 原理图 + 0碰撞 PCB 布局 + 《人工布线优先级指引清单》（0 自动走线）',
  },
};

export function normalizeWorkflowMode(raw?: unknown): WorkflowMode {
  const s = String(raw ?? '').trim();
  if (
    s === 'full_stack' ||
    s === 'sch_only' ||
    s === 'sch_review_fix' ||
    s === 'sch_and_layout_human_route'
  ) {
    return s;
  }
  if (raw === undefined) return 'full_stack';
  throw new Error('工作模式无效，请重新选择。');
}

export interface ModeGuardDecision {
  allowed: boolean;
  mode: WorkflowMode;
  reason?: string;
}

/** Check whether a design stage is allowed in the active workflow mode. */
export function assertStageAllowed(mode: WorkflowMode, stage?: DesignStage | string): ModeGuardDecision {
  const normalizedStage = String(stage || 'full');
  if (!['schematic','placement','routing','full'].includes(normalizedStage)) return { allowed: false, mode, reason: '无效的绘制阶段' };
  if (mode === 'full_stack') return { allowed: true, mode };
  if (mode === 'sch_only') {
    if (normalizedStage !== 'schematic') {
      return {
        allowed: false,
        mode,
        reason: `[模式拦截: sch_only] 当前为「仅 AI 画原理图」模式，禁止执行 stage="${normalizedStage}"，仅允许 stage="schematic"。`,
      };
    }
    return { allowed: true, mode };
  }
  if (mode === 'sch_review_fix') {
    return {
      allowed: false,
      mode,
      reason: `[模式拦截: sch_review_fix] 当前为「用户画原理图，AI 矫正纠错」模式，禁止整板重画（stage="${normalizedStage}"）；请先只读审计再生成可审批原理图补丁。`,
    };
  }
  if (mode === 'sch_and_layout_human_route') {
    if (normalizedStage === 'routing' || normalizedStage === 'full') {
      return {
        allowed: false,
        mode,
        reason: `[模式拦截: sch_and_layout_human_route] 当前为「AI 原理图+布局，人工布线」模式，禁止执行布线阶段（stage="${normalizedStage}"）；请在 stage="placement" 停机并交接《人工布线优先级指引清单》。`,
      };
    }
    return { allowed: true, mode };
  }
  return { allowed: true, mode };
}

const PCB_SYNC_OR_PLACEMENT_TOOLS = new Set([
  'lceda_sync_schematic_to_pcb',
  'lceda_apply_live_edits',
  'lceda_draw_and_sync',
]);

const PCB_ROUTING_OR_OPT_TOOLS = new Set([
  'run_continuous_optimization',
  'lceda_draw_and_sync',
]);

/**
 * Hard guard executed before Server AI tools and MCP tools mutate the design.
 */
export function assertToolAllowed(
  mode: WorkflowMode,
  toolName: string,
  opts: {
    stage?: string;
    drawMode?: string;
    patchTarget?: string;
    writeScope?: 'read' | 'schematic' | 'placement' | 'routing' | 'pcb_mutate' | 'export';
  } = {}
): ModeGuardDecision {
  if (mode === 'full_stack') return { allowed: true, mode };

  // Explicit writeScope checks (e.g. ExecutionEngine ChangeSets)
  if (opts.writeScope === 'routing' && !WORKFLOW_MODE_META[mode].allowPcbRouting) {
    return {
      allowed: false,
      mode,
      reason: `[模式拦截: ${mode}] 当前模式禁止 PCB 布线写操作（${toolName}）。`,
    };
  }
  if (
    (opts.writeScope === 'placement' || opts.writeScope === 'pcb_mutate') &&
    !WORKFLOW_MODE_META[mode].allowPcbPlacement
  ) {
    return {
      allowed: false,
      mode,
      reason: `[模式拦截: ${mode}] 当前模式禁止 PCB 布局与写回操作（${toolName}）。`,
    };
  }

  // Stage-based tools
  if (toolName === 'draw_schematic_and_pcb' || toolName === 'lceda_staged_design') {
    if (mode === 'sch_review_fix') {
      return {
        allowed: false,
        mode,
        reason: `[模式拦截: sch_review_fix] 当前模式用于审查并精准修补用户原理图，禁止调用 ${toolName} 整板生成；请使用审查工具与 propose_design_patch / 审批变更集。`,
      };
    }
    return assertStageAllowed(mode, opts.stage || (mode === 'sch_only' ? 'schematic' : 'full'));
  }

  if (toolName === 'apply_circuit_block' || toolName === 'lceda_instantiate_circuit_block') {
    return { allowed: false, mode, reason: '完整模块包含 PCB 数据，当前模式请使用分阶段绘制或局部修复。' };
  }

  if (toolName === 'propose_design_patch') {
    if (opts.patchTarget !== 'schematic') {
      return {
        allowed: false,
        mode,
        reason: `[模式拦截: ${mode}] 当前模式禁止针对 PCB 生成写回补丁，仅允许原理图域修复。`,
      };
    }
    return { allowed: true, mode };
  }

  if (mode === 'sch_only') {
    if (
      PCB_SYNC_OR_PLACEMENT_TOOLS.has(toolName) ||
      PCB_ROUTING_OR_OPT_TOOLS.has(toolName) ||
      toolName === 'repair_with_official_api'
    ) {
      return {
        allowed: false,
        mode,
        reason: `[模式拦截: sch_only] 当前为「仅 AI 画原理图」模式，禁止调用 PCB/同步/布线工具 ${toolName}。`,
      };
    }
  }

  if (mode === 'sch_review_fix') {
    if (PCB_SYNC_OR_PLACEMENT_TOOLS.has(toolName) || PCB_ROUTING_OR_OPT_TOOLS.has(toolName)) {
      return {
        allowed: false,
        mode,
        reason: `[模式拦截: sch_review_fix] 当前为「原理图纠错」模式，禁止调用 PCB 工具 ${toolName}。`,
      };
    }
  }

  if (mode === 'sch_and_layout_human_route') {
    if (PCB_ROUTING_OR_OPT_TOOLS.has(toolName)) {
      return {
        allowed: false,
        mode,
        reason: `[模式拦截: sch_and_layout_human_route] 当前为「AI 布局 + 人工布线」模式，禁止调用布线/优化工具 ${toolName}；请停机交接人工布线指引清单。`,
      };
    }
  }

  return { allowed: true, mode };
}

/**
 * Generates a concrete, board-specific manual routing handoff guide for
 * `sch_and_layout_human_route` mode. Honors `project.board.layers` (2 or 4)
 * without forcing 4-layer stackups onto 2-layer boards.
 */
export function buildManualRoutingGuide(project: EdaProject): ManualRoutingGuide {
  const topo = analyzeCircuitTopology(project);
  const layers = project.board.layers;
  const comps = project.schematic.components;

  const powerNets = topo.powerRails.map((r) => r.net);
  const crystalNets = Array.from(
    new Set(
      comps.flatMap((c) =>
        c.pins
          .map((p) => p.net || '')
          .filter((n) => /^(?:OSC_?|XTAL_|HSE_|LSE_)/i.test(n))
      )
    )
  );
  const diffAndBusNets = topo.buses.flatMap((b) =>
    b.nets.map((n) => `${b.type}:${n}`)
  );
  const rfComps = comps
    .filter((c) => /esp32|nfc|rf|st25|nt3h|nrf|lora|ble|wifi/i.test(`${c.name} ${c.value}`))
    .map((c) => c.designator);
  const xtalComps = comps
    .filter((c) => c.category === 'CRYSTAL' || /^Y\d+/i.test(c.designator))
    .map((c) => c.designator);

  const stackupAdvice =
    layers === 4
      ? '4 层板推荐叠层：Top（主信号） / Inner1（完整 GND 参考地） / Inner2（电源分区与次要信号） / Bottom（次要信号）；电源与地焊盘就近打孔直连内电层。'
      : '2 层板推荐策略：Top（主信号与电源干线优先） / Bottom（尽量保留完整连续 GND 铺铜参考面，短跳线跨层后尽快回 Top 并在两侧补 GND 缝合过孔）。';

  const priorities: ManualRoutingGuide['priorities'] = [
    {
      order: 1,
      group: '功率与供电主干回路',
      nets: powerNets.length ? powerNets : ['VBUS_5V', '3V3', 'GND'],
      recommendedWidthMm: '干线 0.50–0.80mm（大电流 ≥ 1.0mm），去耦先过电容再进 IC 引脚',
      referenceLayer: layers === 4 ? 'Inner1 完整 GND / Inner2 电源层' : 'Bottom 完整 GND 铺铜',
      notes: '优先拉通输入接口 → 稳压/Buck 热环路 → 各电源域主干；1A 以上换层至少并排 2 颗 0.3/0.6mm 过孔，避免焊盘细颈。',
    },
    {
      order: 2,
      group: '高速时钟 / 晶振包地回路',
      nets: crystalNets.length ? crystalNets : ['XTAL_IN / XTAL_OUT（如含晶振）'],
      recommendedWidthMm: '0.15–0.20mm 短直走线，45° 钝角拐弯，禁打换层过孔',
      referenceLayer: '晶振本体投影区底层保持净空/完整地，外围 2.54mm 环带打 ≥8 颗 GND 包地孔',
      notes: xtalComps.length
        ? `重点保护 ${xtalComps.join('、')} 及其负载电容，走线尽量短直对称，严禁其他数字/开关线穿行晶振下方。`
        : '当前板卡未检出外置晶振，若含时钟线（SWCLK/SCK）保持短直且避免长距离并行耦合。',
    },
    {
      order: 3,
      group: 'USB / 串口 / 工业总线与差分信号',
      nets: diffAndBusNets.length ? diffAndBusNets.slice(0, 10) : ['USB_DP / USB_DM / UART / I2C / SWD'],
      recommendedWidthMm: 'USB/RS485 差分紧耦合等长（推荐 0.20–0.25mm，等长偏差 ≤ 0.5mm，高速 ≤ 0.15mm）',
      referenceLayer: '连续 GND 参考面（严禁跨分割缝）',
      notes: 'USB D+/D- 优先等长紧耦合直连芯片；SWDIO/SWCLK 避开大电流开关节点；I2C 上拉电阻靠近总线接收侧。',
    },
    {
      order: 4,
      group: '普通 GPIO 与末段铺铜缝合',
      nets: ['其余 GPIO / LED / 按键信号'],
      recommendedWidthMm: `≥ ${Math.max(project.board.minTraceMm, 0.15).toFixed(2)}mm（建议 0.20mm）`,
      referenceLayer: '走完所有信号线后再整体铺设 GND 铺铜并清除孤岛死铜',
      notes: '遵循 45°/135° 走线避免锐角与直角，总线按方向成组走通道；完成后复跑官方 DRC 与打板前三维交叉复查。',
    },
  ];

  const keepoutWarnings: string[] = [];
  if (rfComps.length > 0) {
    keepoutWarnings.push(`射频/无线器件（${rfComps.join('、')}）天线投影区全层禁铺铜、禁走线（ESP32 模组天线端保持 ≥15mm 净空）。`);
  }
  if (xtalComps.length > 0) {
    keepoutWarnings.push(`晶振（${xtalComps.join('、')}）正下方避免无关高速/功率走线穿过，建议加设底层/顶层局部净空并外围包地过孔。`);
  }
  keepoutWarnings.push('板边非外露焊盘与走线距 BoardOutline 保持 ≥0.3–0.5mm 安全距；Type-C 等板边接口开口朝板外且外壳脚可靠接地。');

  return {
    mode: 'sch_and_layout_human_route',
    boardName: project.name,
    layers,
    footprintCount: project.pcb.footprints.length,
    tracksWritten: project.pcb.tracks.length,
    stackupAdvice,
    priorities,
    keepoutWarnings,
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
  };
}

/** Concise mode directive appended to Agent system prompt. */
export function formatWorkflowModePromptBlock(mode: WorkflowMode): string {
  const meta = WORKFLOW_MODE_META[mode];
  const lines = [
    `\n\n【当前协同工作模式已锁定：${meta.label} (${meta.id})】`,
    `- 权限边界：原理图写=${meta.allowSchematicWrite ? '允许' : '禁止'} | 新建整板=${meta.allowNewBoard ? '允许' : '禁止'} | PCB布局=${meta.allowPcbPlacement ? '允许' : '禁止'} | PCB布线=${meta.allowPcbRouting ? '允许（仅本地路由，严禁内置自动布线）' : '硬性禁止'}`,
    `- 交付目标：${meta.deliverableSummary}`,
  ];
  if (mode === 'sch_only') {
    lines.push('- 铁律：只做原理图设计与 ERC 核验（stage="schematic"），完成后显式停机，严禁调用任何 PCB 布局/布线/同步工具。');
  } else if (mode === 'sch_review_fix') {
    lines.push('- 铁律：第一步必须先只读采集与审计（run_erc_drc_dfm_audit / analyze_circuit_topology），按规则错码给出证据链，再通过 propose_design_patch 或审批 ChangeSet 精准修复用户原理图；严禁整板重画或改 PCB。');
  } else if (mode === 'sch_and_layout_human_route') {
    lines.push('- 铁律：完成原理图（ERC=0）与无碰撞 PCB 布局（stage="placement"）后必须显式停机，严禁布线或优化走线；向用户交付《人工布线优先级指引清单》。');
  }
  return lines.join('\n');
}

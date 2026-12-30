/**
 * Deterministic 4-Milestone Guardrail State Machine (M1 -> M2 -> M3 -> M4)
 * for Lightweight / Flash / External Models calling LCEDA Co-Design Sub-Agent.
 *
 * Ensures weak models cannot silently skip LCSC verification, fabricate APIs,
 * emit prose-only hallucinations on confirmed build requests, invoke prohibited
 * autorouting, or claim "PASS" while ERC/DRC errors remain.
 */
import type { AgentToolTrace, DesignDrawingAction, EdaProject } from '../types/eda';

export type MilestoneStatus = 'pass' | 'warn' | 'blocked' | 'skipped' | 'pending';

export interface MilestoneEntry {
  id: 'M1' | 'M2' | 'M3' | 'M4';
  title: string;
  status: MilestoneStatus;
  evidence: string;
}

export interface SixDimAcceptance {
  schematicReadability: 'pass' | 'warn' | 'pending' | 'na';
  layoutRoutingOrder: 'pass' | 'warn' | 'pending' | 'na';
  copperGndReturn: 'pass' | 'warn' | 'pending' | 'na';
  electricalErcDrc: 'pass' | 'warn' | 'blocked' | 'pending';
  manufacturingGate: 'pass' | 'warn' | 'pending' | 'na';
  hardwareBringup: 'pending_real_board';
}

export interface SubagentGuardrailReport {
  guardrailVersion: '1.0';
  intent: 'design_build' | 'plan_proposal' | 'audit_review' | 'general_qa';
  toolCallCount: number;
  milestones: MilestoneEntry[];
  sixDimAcceptance: SixDimAcceptance;
  warnings: string[];
  /** Non-empty actionable suffix when a weak model silently skipped required tools or left errors unresolved. */
  correctiveNotice: string | null;
}

const BUILD_CONFIRM_RE = /(按默认来|确认方案|开始画|立即画|直接画|帮我画|请画|生成原理图|生成\s*pcb|执行步骤|stage\s*=\s*(schematic|placement|routing|full))/i;
const AUDIT_INTENT_RE = /(检查|审查|体检|drc|erc|报错|排错|优化|修复|分析)/i;

/** Hard deterministic gate checked BEFORE every tool call inside the tool loop. */
export function checkToolCallGuardrail(
  toolName: string,
  toolArgs: Record<string, unknown>
): { allowed: boolean; reason?: string } {
  const joined = `${toolName} ${JSON.stringify(toolArgs ?? {})}`;
  if (/(auto.?rout|startAutoRouting|pcb_AutoRout)/i.test(joined)) {
    return {
      allowed: false,
      reason: '[GUARDRAIL-BLOCK] 严禁调用嘉立创 EDA 内置自动布线，请使用工作台本地确定性路由器或人工走线指引。',
    };
  }
  return { allowed: true };
}

/** Evaluates M1..M4 milestones & 6-dimension acceptance after an AI agent turn completes. */
export function evaluateTurnMilestones(opts: {
  prompt: string;
  replyText: string;
  toolTraces: AgentToolTrace[];
  drawings: DesignDrawingAction[];
  hasPlan: boolean;
  project: EdaProject | null;
}): SubagentGuardrailReport {
  const { prompt, replyText, toolTraces, drawings, hasPlan, project } = opts;
  const toolNames = new Set(toolTraces.map((t) => t.toolName));
  const isBuildIntent = BUILD_CONFIRM_RE.test(prompt) || drawings.length > 0;
  const isAuditIntent = !isBuildIntent && AUDIT_INTENT_RE.test(prompt);
  const intent: SubagentGuardrailReport['intent'] = isBuildIntent
    ? 'design_build'
    : hasPlan
      ? 'plan_proposal'
      : isAuditIntent
        ? 'audit_review'
        : 'general_qa';

  const warnings: string[] = [];

  // M1: LCSC part verification & datasheet/plan gate
  const allComps = drawings.flatMap(d => d.schematicComponents ?? []);
  const bound = allComps.filter(c => /^C\d+$/i.test(c.lcscPart?.trim() ?? '')).length;
  const m1Status: MilestoneStatus = bound < allComps.length ? 'warn' : 'pending';
  const m1Evidence = allComps.length
    ? `已填料号 ${bound}/${allComps.length}，型号与封装仍需核对`
    : hasPlan ? '已生成方案，待核验料号' : '尚无逐项核验结果';
  const checks = toolTraces.filter(t => typeof t.auditErrors === 'number');
  const hasAuditErrors = checks.some(t => t.auditErrors! > 0);
  const failedBuild = isBuildIntent && !hasPlan && !drawings.length && !toolTraces.length;
  const m2Status: MilestoneStatus = hasAuditErrors || failedBuild ? 'blocked' : 'pending';
  const m2Evidence = hasAuditErrors ? '本轮规则检查发现错误，需修正后重新审查'
    : failedBuild ? '未生成设计' : checks.length ? '本地规则未报错，官方 ERC 待核验' : '缺少 ERC 验收结果';
  if (hasAuditErrors) warnings.push(m2Evidence);
  const allFps = drawings.flatMap(d => d.pcbFootprints ?? []);
  const m3Status: MilestoneStatus = 'pending';
  const m3Evidence = allFps.length ? `草稿含 ${allFps.length} 个封装，实机摆件待复读` : '尚无摆件复读结果';
  const allTracks = drawings.flatMap(d => d.pcbTracks ?? []);
  const m4Status: MilestoneStatus = hasAuditErrors ? 'blocked' : 'pending';
  const m4Evidence = allTracks.length ? `草稿含 ${allTracks.length} 条走线，官方 DRC 与飞线待复读` : '尚无布线验收结果';
  const sixDimAcceptance: SixDimAcceptance = {
    schematicReadability: 'pending',
    layoutRoutingOrder: 'pending',
    copperGndReturn: 'pending',
    electricalErcDrc: hasAuditErrors ? 'blocked' : 'pending',
    manufacturingGate: 'pending',
    hardwareBringup: 'pending_real_board',
  };

  let correctiveNotice: string | null = null;
  if (isBuildIntent && !hasPlan && drawings.length === 0 && toolTraces.length === 0 && replyText.trim().length > 0) {
    correctiveNotice =
      '\n\n> ⚠️ **子 Agent 里程碑护栏提醒（M1/M2）**：当前模型本轮仅输出了文字说明，未实际调用 `propose_design_plan` 或 `draw_schematic_and_pcb` 工具落地电路。请回复「按默认来」或切换支持稳定 Function Calling 的模型（如 Gemini / Claude / GPT / DeepSeek），以触发实机四步绘制闭环。';
  } else if (warnings.length > 0 && hasAuditErrors) {
    correctiveNotice = `\n\n> 🛡️ **里程碑状态机提醒**：${warnings.join(' ')}（注：软件检查不替代实板验证）`;
  }

  return {
    guardrailVersion: '1.0',
    intent,
    toolCallCount: toolTraces.length,
    milestones: [
      { id: 'M1', title: '料号核验与约束就绪', status: m1Status, evidence: m1Evidence },
      { id: 'M2', title: '原理图拓扑落盘与 ERC', status: m2Status, evidence: m2Evidence },
      { id: 'M3', title: 'PCB 分区摆件与板边朝向', status: m3Status, evidence: m3Evidence },
      { id: 'M4', title: '无碰撞布线、铺铜与 DRC 闭环', status: m4Status, evidence: m4Evidence },
    ],
    sixDimAcceptance,
    warnings,
    correctiveNotice,
  };
}

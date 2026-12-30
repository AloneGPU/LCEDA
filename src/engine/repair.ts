/**
 * Repair loop (V4.0 §11.4).
 *
 * Turns a `Finding` into a candidate `ChangeSet`, runs it through the single
 * execution engine, then proves the fix with a **full re-audit** rather than the
 * write's own return value. A repair only counts as successful when:
 *
 *   - the target finding count went down,
 *   - no new `error`-severity finding appeared,
 *   - nothing else got worse (object counts did not collapse).
 *
 * If any of that fails the editor command group is undone, so the board goes
 * back to how it was. That is the difference between "I ran a fix" and "the
 * problem is fixed".
 */
import type { AuditFinding, EdaProject } from '../types/eda';
import type { EdaAdapter } from '../adapters/core';
import type { AutonomyPolicy, ChangeOperation, ChangeSet, RiskLevel } from '../domain/model';
import { runCoDesignAudit } from '../lib/edaAnalyzer';
import { proposeRepairForFinding, type RepairIntent } from '../lib/officialRepair';
import { draftChangeSet, executeChangeSet, type ExecuteOutcome, type VerifyOutcome } from './execution';
import { versionOf } from './snapshot';
import { ruleForFindingCode } from './ruleRegistry';

export interface RepairCandidate {
  id: string;
  title: string;
  sourceIntent: string;
  operations: ChangeOperation[];
  risk: RiskLevel;
  reversible: boolean;
  expectedEffect: string[];
  /** False when the editor path for this intent is missing or unverified. */
  applicable: boolean;
  blockedReason?: string;
  changeSet: ChangeSet;
}

export interface RepairPlanView {
  findingId: string;
  findingCode: string;
  rootCause: string;
  candidates: RepairCandidate[];
  impact: {
    affectedNets: string[];
    affectedDesignators: string[];
    affectedLayers: number[];
  };
  howTo: string;
  needsHumanDecision: string[];
  ruleKnown: boolean;
  ruleWarning?: string;
}

const GEOMETRY_OPS = new Set(['setTrackWidth', 'deletePour', 'createPour', 'rebuildPour']);
const SCHEMATIC_REPAIR_OPS = new Set([
  'setComponentValue',
  'setPinNoConnect',
  'addDecouplingCap',
  'addTypeCCcResistors',
]);
const ADVISORY_OPS = new Set(['setViaSize', 'moveComponent', 'importChanges', 'clearRouting', 'saveOnly']);

/** Intents the engine can actually execute through the adapter or human-approved schematic Source API. */
const INTENT_TO_OP: Record<string, string> = {
  setTrackWidth: 'setTrackWidth',
  deletePour: 'deletePours',
  createPour: 'createPour',
  rebuildPour: 'rebuildPours',
  setComponentValue: 'setComponentValue',
  setPinNoConnect: 'setPinNoConnect',
  addDecouplingCap: 'addDecouplingCap',
  addTypeCCcResistors: 'addTypeCCcResistors',
};

function toOperations(intent: RepairIntent, project: EdaProject): RepairCandidate['operations'] {
  const nets = (intent.nets ?? []).filter(Boolean);
  const net = intent.net ?? nets[0];

  switch (intent.kind) {
    case 'setTrackWidth': {
      if (!net) return [];
      return [
        {
          id: `op_${Math.random().toString(36).slice(2, 9)}`,
          kind: 'setTrackWidth',
          after: { net, toWidthMm: intent.toWidthMm },
          before: { net, fromWidthMm: intent.fromWidthMm },
          risk: 'medium',
          reversible: true,
          description: `将网络 ${net} 的走线宽度改为 ${intent.toWidthMm}mm`,
        },
      ];
    }
    case 'deletePour': {
      if (!net) return [];
      return [
        {
          id: `op_${Math.random().toString(36).slice(2, 9)}`,
          kind: 'deletePours',
          after: { net, requireNet: true },
          risk: 'medium',
          reversible: true,
          description: `删除网络 ${net} 的铺铜`,
        },
      ];
    }
    case 'createPour': {
      if (!net) return [];
      const layers = intent.layer ? [intent.layer] : project.board.layers === 2 ? [1, 2] : [1, 2];
      return layers.map((layer) => ({
        id: `op_${Math.random().toString(36).slice(2, 9)}`,
        kind: 'createPour',
        after: { net, layer, insetMm: 0.5 },
        risk: 'high' as RiskLevel,
        reversible: true,
        description: `在 ${layer === 1 ? '顶层' : '底层'} 为网络 ${net} 创建铺铜`,
      }));
    }
    case 'rebuildPour':
      return [
        {
          id: `op_${Math.random().toString(36).slice(2, 9)}`,
          kind: 'rebuildPours',
          risk: 'low',
          reversible: true,
          description: '重建全部铺铜填充',
        },
      ];
    case 'setComponentValue': {
      const designator = intent.designator?.trim();
      if (!designator) return [];
      return [
        {
          id: `op_${Math.random().toString(36).slice(2, 9)}`,
          kind: 'setComponentValue',
          after: { designator, value: intent.value ?? '', ...(intent.lcscPart ? { lcscPart: intent.lcscPart } : {}) },
          risk: 'high',
          reversible: true,
          description: `通过 Source API 修改原理图器件 ${designator} 参数为 ${intent.value ?? '(空)'}（schematic.write · 需人工确认）`,
        },
      ];
    }
    case 'setPinNoConnect': {
      const designator = intent.designator?.trim();
      if (!designator) return [];
      return [
        {
          id: `op_${Math.random().toString(36).slice(2, 9)}`,
          kind: 'setPinNoConnect',
          after: { designator, pinName: intent.pinName ?? '' },
          risk: 'high',
          reversible: true,
          description: `处理原理图器件 ${designator}${intent.pinName ? `.${intent.pinName}` : ''} 的 NC/悬空引脚标注（schematic.write · 需人工确认）`,
        },
      ];
    }
    case 'addDecouplingCap': {
      const designator = intent.designator?.trim();
      if (!designator) return [];
      const powerNet = intent.powerNet || net || '3V3';
      const capValue = intent.capValue || intent.value || '100nF';
      const lcscPart = intent.lcscPart || 'C14663';
      return [
        {
          id: `op_${Math.random().toString(36).slice(2, 9)}`,
          kind: 'addDecouplingCap',
          after: { designator, powerNet, capValue, lcscPart },
          risk: 'high',
          reversible: true,
          description: `为 ${designator} (${powerNet}) 补充 ${capValue} (${lcscPart}) 去耦电容（schematic.write · 需人工确认）`,
        },
      ];
    }
    case 'addTypeCCcResistors': {
      const designator = intent.designator?.trim() || 'J1';
      const resistorValue = intent.resistorValue || intent.value || '5.1k';
      const lcscPart = intent.lcscPart || 'C23186';
      return [
        {
          id: `op_${Math.random().toString(36).slice(2, 9)}`,
          kind: 'addTypeCCcResistors',
          after: { designator, resistorValue, lcscPart, independentCc1Cc2: true },
          risk: 'high',
          reversible: true,
          description: `为 Type-C 接口 ${designator} 补充两颗独立 CC1/CC2 ${resistorValue} (${lcscPart}) 下拉电阻（schematic.write · 需人工确认）`,
        },
      ];
    }
    default:
      return [];
  }
}

export function buildRepairCandidates(finding: AuditFinding, project: EdaProject): RepairPlanView {
  const proposal = proposeRepairForFinding(finding, project);
  const ruleCheck = ruleForFindingCode(finding.code);
  const baseVersion = versionOf(project);

  const candidates: RepairCandidate[] = [];
  for (const intent of proposal.intents) {
    const operations = toOperations(intent, project);
    const isGeometry = GEOMETRY_OPS.has(intent.kind);
    const isSchematicRepair = SCHEMATIC_REPAIR_OPS.has(intent.kind);
    const isAdvisory = ADVISORY_OPS.has(intent.kind);

    let applicable = true;
    let blockedReason: string | undefined;
    if (isSchematicRepair) {
      applicable = false;
      blockedReason = '原理图操作仅供人工复核，当前适配器没有经验证的事务执行能力';
    } else if (isAdvisory) {
      applicable = false;
      blockedReason = `意图 "${intent.kind}" 目前只有指导意义：编辑器侧未验证该写入路径`;
    } else if (!isGeometry && !isSchematicRepair) {
      applicable = false;
      blockedReason = `未实现的操作意图：${intent.kind}`;
    } else if (!operations.length) {
      applicable = false;
      blockedReason = '目标网络/器件信息缺失，拒绝在未知目标上执行';
    }

    const risk: RiskLevel = operations.reduce<RiskLevel>(
      (acc, op) => (op.risk === 'high' ? 'high' : acc === 'high' ? 'high' : op.risk),
      'low'
    );

    candidates.push({
      id: `cand_${Math.random().toString(36).slice(2, 8)}`,
      title: `${finding.code} · ${intent.kind}`,
      sourceIntent: intent.kind,
      operations,
      risk,
      reversible: operations.every((o) => o.reversible),
      expectedEffect: [
        `消除或减少 ${finding.code} 类问题`,
        '不新增 error 级问题（全量复检判定）',
      ],
      applicable,
      blockedReason,
      changeSet: draftChangeSet({
        projectId: project.id,
        baseVersion,
        operations,
        findingIds: [finding.id],
      }),
    });
  }

  const affectedNets = new Set<string>([
    ...(finding.affectedNets ?? []),
    ...proposal.intents.flatMap((i) => [...(i.nets ?? []), ...(i.net ? [i.net] : [])]),
  ]);
  const affectedLayers = new Set<number>(proposal.intents.map((i) => i.layer).filter(Boolean) as number[]);

  return {
    findingId: finding.id,
    findingCode: finding.code,
    rootCause: proposal.title,
    candidates,
    impact: {
      affectedNets: [...affectedNets],
      affectedDesignators: finding.affectedDesignators ?? [],
      affectedLayers: [...affectedLayers],
    },
    howTo: proposal.howTo,
    needsHumanDecision: proposal.needsHumanDecision,
    ruleKnown: ruleCheck.known,
    ruleWarning: ruleCheck.warning,
  };
}

/**
 * Full-audit verifier.
 *
 * Compares finding counts before/after and rejects any change that trades one
 * problem for another. Number of `error` findings is the hard gate; a repair
 * that removes a warning but adds an error is a failure, not a success.
 */
export function makeAuditVerifier(
  before: EdaProject,
  targetCode: string
): (b: EdaProject, a: EdaProject) => VerifyOutcome {
  const beforeFindings = runCoDesignAudit(before);
  const beforeTarget = beforeFindings.filter((f) => f.code === targetCode).length;
  const beforeErrors = beforeFindings.filter((f) => f.severity === 'error').length;

  return (_b, after) => {
    const afterFindings = runCoDesignAudit(after);
    const afterTarget = afterFindings.filter((f) => f.code === targetCode).length;
    const afterErrors = afterFindings.filter((f) => f.severity === 'error').length;
    const reasons: string[] = [];

    if (afterTarget >= beforeTarget && beforeTarget > 0) {
      reasons.push(`目标问题未减少：${targetCode} ${beforeTarget} → ${afterTarget}`);
    }
    if (afterErrors > beforeErrors) {
      reasons.push(`引入了新的严重问题：error ${beforeErrors} → ${afterErrors}`);
    }
    const newCodes = new Set(afterFindings.map((f) => f.code).filter((c) => !beforeFindings.some((b) => b.code === c)));
    if (newCodes.size) reasons.push(`出现新问题类型：${[...newCodes].join(', ')}`);

    return {
      ok: reasons.length === 0,
      reasons,
      detail: {
        targetCode: { before: beforeTarget, after: afterTarget },
        errors: { before: beforeErrors, after: afterErrors },
        total: { before: beforeFindings.length, after: afterFindings.length },
      },
    };
  };
}

export interface RepairLoopResult {
  plan: RepairPlanView;
  chosen?: RepairCandidate;
  outcome?: ExecuteOutcome;
  verify?: VerifyOutcome;
  notes: string[];
}

export interface RepairRunOptions {
  adapter: EdaAdapter;
  project: EdaProject;
  finding: AuditFinding;
  /** Index into plan.candidates; defaults to the first applicable one. */
  candidateIndex?: number;
  approved?: boolean;
  dryRun?: boolean;
  policy?: AutonomyPolicy;
}

export async function runRepairLoop(opts: RepairRunOptions): Promise<RepairLoopResult> {
  const notes: string[] = [];
  const plan = buildRepairCandidates(opts.finding, opts.project);

  if (!plan.ruleKnown) {
    notes.push(plan.ruleWarning ?? '规则未登记');
    return { plan, notes };
  }

  const applicable = plan.candidates.filter((c) => c.applicable);
  if (!applicable.length) {
    notes.push(...plan.candidates.map((c) => c.blockedReason ?? '无可用修复候选'));
    return { plan, notes };
  }

  const chosen = applicable[opts.candidateIndex ?? 0] ?? applicable[0];
  notes.push(`选择候选：${chosen.title}（风险 ${chosen.risk}，不可逆：${!chosen.reversible}）`);

  const outcome = await executeChangeSet({
    adapter: opts.adapter,
    projectId: opts.project.id,
    changeSet: chosen.changeSet,
    capturedBefore: opts.project,
    policy: opts.policy,
    approved: opts.approved,
    dryRun: opts.dryRun,
    holder: `repair-engine:${opts.finding.code}`,
    verifier: makeAuditVerifier(opts.project, opts.finding.code),
  });

  notes.push(...outcome.reasons);
  return { plan, chosen, outcome, verify: outcome.verify, notes };
}

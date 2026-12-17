/**
 * Rule registry (V4.0 §11).
 *
 * All deterministic rules live in `edaAnalyzer.RULE_CATALOG` (currently 50). This file does not
 * rewrite them — it gives them the metadata an autonomous agent needs before it
 * is allowed to act on a finding:
 *
 *   - which evidence the rule actually consumed (not "it says so")
 *   - whether the rule may run at all when capture was incomplete
 *   - what a fix would be validated against
 *
 * The `notImplemented` section is deliberately explicit: Thermal, Power
 * Integrity and Manufacturing gates are in the V4.0 target but have no rule
 * behind them today. Listing them as "planned" is more useful than letting a
 * caller assume coverage that does not exist.
 */
import { RULE_CATALOG, type RuleCatalogEntry } from '../lib/edaAnalyzer';

export const RULE_REGISTRY_VERSION = '1.1.0';

export type RuleCategory =
  | 'ERC'
  | 'DRC'
  | 'SI'
  | 'DFM'
  | 'DATASHEET'
  | 'CO_DESIGN'
  | 'THERMAL'
  | 'SAFETY'
  | 'MANUFACTURING';

export type EvidenceKind = 'netlist' | 'geometry' | 'pads' | 'silk' | 'datasheet' | 'stackup' | 'rules';

export interface EngineeringRule {
  id: string;
  version: string;
  category: RuleCategory;
  severity: 'error' | 'warning' | 'info';
  title: string;
  description: string;
  /** Evidence the rule needs to reach a verdict. */
  requiredEvidence: EvidenceKind[];
  /** Extra capture data without which the rule cannot run honestly. */
  requiresData?: string;
  autoFixSupported: boolean;
  /** How a fix is proven to have worked. */
  validationMethod: string;
  /**
   * `skip` = do not emit a finding when data is missing (silence beats a guess).
   * `report` = emit with confidence `low` and status `insufficient_data`.
   */
  insufficientDataPolicy: 'skip' | 'report';
  /** Legacy domain code so existing findings keep resolving. */
  legacyDomain: RuleCatalogEntry['domain'];
  implemented: boolean;
}

/** Domains the V4.0 target requires but which have no rule implemented yet. */
const PLANNED: Array<Pick<EngineeringRule, 'id' | 'category' | 'title' | 'description' | 'validationMethod'>> = [
  {
    id: 'THERMAL-ENCLOSURE-01',
    category: 'THERMAL',
    title: '关键热源温升评估',
    description: '依据功耗、铜面积与外壳条件估算结温（V4.0 §6 目标，未实现）。',
    validationMethod: '热仿真或实测',
  },
  {
    id: 'PI-DECOUPLE-01',
    category: 'SAFETY',
    title: '电源完整性去耦网络阻抗',
    description: '目标阻抗与去耦网络频域评估（未实现）。',
    validationMethod: 'AC 仿真 + 实测',
  },
  {
    id: 'MFG-GATE-01',
    category: 'MANUFACTURING',
    title: '生产交付门禁（Gerber/BOM/PnP 一致性）',
    description: '文件完整性与工程版本绑定检查（规则未实现；导出能力已 supported，此门禁规则仍缺）。',
    validationMethod: '文件清单 + 位号交叉核对',
  },
];

const domainToCategory = (d: RuleCatalogEntry['domain']): RuleCategory => {
  switch (d) {
    case 'PCB_SI':
      return 'SI';
    case 'CO_DESIGN':
      return 'CO_DESIGN';
    default:
      return d;
  }
};

/** Split `netlist + pin electrical type` into structured evidence kinds. */
function parseEvidence(basis: string, requiresData?: string): EvidenceKind[] {
  const kinds = new Set<EvidenceKind>();
  const text = `${basis} ${requiresData ?? ''}`.toLowerCase();
  if (text.includes('netlist')) kinds.add('netlist');
  if (text.includes('geometry')) kinds.add('geometry');
  if (text.includes('pad')) kinds.add('pads');
  if (text.includes('silk')) kinds.add('silk');
  if (text.includes('datasheet') || text.includes('absmax') || text.includes('vref') || text.includes('pinrules')) {
    kinds.add('datasheet');
  }
  if (text.includes('stackup') || text.includes('layer')) kinds.add('stackup');
  if (!kinds.size) kinds.add('netlist');
  return [...kinds];
}

function validationMethodFor(entry: RuleCatalogEntry): string {
  if (entry.autoFix) {
    return '应用修复后重新采集 + 重跑本规则 + 全量复检（不得只看脚本返回 ok）';
  }
  return '人工确认修改后重新采集 + 重跑本规则';
}

function classify(entry: RuleCatalogEntry): EngineeringRule {
  const geometryBased = /geometry/.test(entry.basis);
  return {
    id: entry.code,
    version: RULE_REGISTRY_VERSION,
    category: domainToCategory(entry.domain),
    severity: entry.severity,
    title: entry.title,
    description: `${entry.title}（判定依据：${entry.basis}）`,
    requiredEvidence: parseEvidence(entry.basis, entry.requiresData),
    requiresData: entry.requiresData,
    autoFixSupported: entry.autoFix,
    validationMethod: validationMethodFor(entry),
    // A geometry rule cannot be judged when polygons failed to serialise.
    insufficientDataPolicy: geometryBased || entry.requiresData ? 'skip' : 'report',
    legacyDomain: entry.domain,
    implemented: true,
  };
}

let cache: EngineeringRule[] | null = null;

export function getRuleRegistry(): EngineeringRule[] {
  if (cache) return cache;
  const implemented = RULE_CATALOG.map(classify);
  const planned: EngineeringRule[] = PLANNED.map((p) => ({
    ...p,
    version: RULE_REGISTRY_VERSION,
    severity: 'warning',
    requiredEvidence: ['geometry'],
    autoFixSupported: false,
    insufficientDataPolicy: 'skip',
    legacyDomain: 'DFM',
    implemented: false,
  }));
  cache = [...implemented, ...planned];
  return cache;
}

export function getRule(id: string): EngineeringRule | undefined {
  return getRuleRegistry().find((r) => r.id === id);
}

export interface RegistryStats {
  version: string;
  implemented: number;
  planned: number;
  byCategory: Record<string, number>;
  bySeverity: Record<string, number>;
  autoFixable: number;
  requiresExtraData: string[];
}

export function registryStats(): RegistryStats {
  const all = getRuleRegistry();
  const impl = all.filter((r) => r.implemented);
  const byCategory: Record<string, number> = {};
  const bySeverity: Record<string, number> = {};
  for (const r of impl) {
    byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
    bySeverity[r.severity] = (bySeverity[r.severity] ?? 0) + 1;
  }
  return {
    version: RULE_REGISTRY_VERSION,
    implemented: impl.length,
    planned: all.length - impl.length,
    byCategory,
    bySeverity,
    autoFixable: impl.filter((r) => r.autoFixSupported).length,
    requiresExtraData: impl.filter((r) => r.requiresData).map((r) => r.requiresData!) as string[],
  };
}

export interface FindingRuleCheck {
  known: boolean;
  rule?: EngineeringRule;
  /** Findings whose rule is not in the registry cannot be acted on. */
  warning?: string;
}

export function ruleForFindingCode(code: string): FindingRuleCheck {
  // A finding carries a code plus an optional suffix (e.g. `ED​A-DRC-01`).
  const rule = getRule(code);
  if (rule) return { known: true, rule };
  return {
    known: false,
    warning: `规则 ${code} 未在注册表中登记，拒绝自动修复（来源不明的问题不能猜根因）`,
  };
}

/**
 * Decide whether a rule may run given missing capture data.
 * Returns `false` when the rule must be silently withheld.
 */
export function ruleMayRun(rule: EngineeringRule, available: Set<EvidenceKind>): { ok: boolean; missing: EvidenceKind[] } {
  const missing = rule.requiredEvidence.filter((e) => !available.has(e));
  if (!missing.length) return { ok: true, missing: [] };
  if (rule.insufficientDataPolicy === 'skip') return { ok: false, missing };
  return { ok: true, missing };
}

export const __resetRuleCache = () => {
  cache = null;
};

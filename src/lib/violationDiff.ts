/**
 * R15.1 (Backplane Design Addendum) — Structured Violation Diff & Per-Net Via-Limit Decomposition.
 *
 * Strictly read-only / additive: NEVER relaxes any rule, NEVER hides worsened violations,
 * and NEVER modifies the frozen R04 evaluator (`VERIFIER_VERSION = 'local-audit-m1m2-ml-v2.1.0-r02'`).
 *
 * Key properties:
 * 1. Splits board-aggregate `PCB-VIA-LIMIT-01` into per-net records with exact real via counts,
 *    applicable limit (`<= 2` vias for non-power signal nets), and overage (`max(0, count - 2)`),
 *    derived directly from real `project.pcb.vias` rather than string-joined `affectedNets`.
 * 2. Preserves object (`affectedDesignators`), layer (extracted from finding text/meta),
 *    quantized 0.5mm spatial location, and multiplicity for all other rules.
 * 3. Classifies every item strictly into:
 *      - `added`      : newly introduced violation not present in baseline
 *      - `worsened`   : present in baseline, but strictly worse (e.g. higher overage / higher severity / more instances)
 *      - `persistent` : present in baseline and unchanged (or improved but still violating)
 *      - `resolved`   : present in baseline, no longer violating in candidate
 *      - `unverified` : insufficient evidence to prove equality or resolution (never silently treated as passed!)
 */
import { forbidsCriticalVia } from './criticalLayerRules';
import type { AuditFinding, EdaProject } from '../types/eda';

const SIGNAL_VIA_LIMIT = 2;
const EXAM_POWER_OR_GND_RE =
  /^(GND|PGND|AGND|DGND|VSS|ISO_GND|GNDA|GNDD|3V3|3\.3V|5V|12V|24V|VCC|VDD|VBUS|VIN|VSYS|VBAT|\+\d)/i;

export type ViolationDiffStatus = 'added' | 'worsened' | 'persistent' | 'resolved' | 'unverified';

export interface StructuredViolationItem {
  code: string;
  severity: AuditFinding['severity'];
  net: string | null;
  nets: string[];
  designators: string[];
  layer: string | null;
  locationKey: string | null;
  /** Exact measured quantity (e.g., via count for PCB-VIA-LIMIT-01). */
  measuredValue: number | null;
  limitValue: number | null;
  overage: number | null;
  count: number;
  sourceRuleTitle: string;
}

export interface ViolationDiffEntry {
  key: string;
  code: string;
  severity: AuditFinding['severity'];
  status: ViolationDiffStatus;
  net: string | null;
  nets: string[];
  designators: string[];
  layer: string | null;
  locationKey: string | null;
  baselineCount: number;
  candidateCount: number;
  baselineMeasured: number | null;
  candidateMeasured: number | null;
  limitValue: number | null;
  baselineOverage: number | null;
  candidateOverage: number | null;
  reason: string;
}

export interface ViolationDiffReport {
  diffEngineVersion: 'r15.1-structured-diff-v2';
  counts: Record<ViolationDiffStatus, number>;
  /** Strictly errors/warnings that are `added`, `worsened`, or `unverified` (any non-zero blocks pass). */
  blockingErrors: ViolationDiffEntry[];
  blockingWarnings: ViolationDiffEntry[];
  added: ViolationDiffEntry[];
  worsened: ViolationDiffEntry[];
  persistent: ViolationDiffEntry[];
  resolved: ViolationDiffEntry[];
  unverified: ViolationDiffEntry[];
}

function extractLayerFromFinding(f: AuditFinding): string | null {
  const m = `${f.title} ${f.description}`.match(/\b(TOP|BOTTOM|INNER\d+)\b/);
  return m ? m[1] : null;
}

function formatLocationKey(f: AuditFinding): string | null {
  if (f.location && typeof f.location.x === 'number' && typeof f.location.y === 'number') {
    const rx = Math.round(f.location.x * 2) / 2;
    const ry = Math.round(f.location.y * 2) / 2;
    return `${rx.toFixed(1)},${ry.toFixed(1)}`;
  }
  return null;
}

/** Counts real vias per non-power signal net directly from real board geometry. */
export function countSignalViasByNet(project: EdaProject): Map<string, number> {
  const map = new Map<string, number>();
  for (const v of project.pcb.vias ?? []) {
    const net = (v.net || '').trim();
    if (!net || EXAM_POWER_OR_GND_RE.test(net)) continue;
    map.set(net, (map.get(net) ?? 0) + 1);
  }
  return map;
}

/** Normalizes audit findings into per-entity records, splitting aggregate PCB-VIA-LIMIT-01 per real net. */
export function normalizeFindingsForDiff(
  project: EdaProject,
  findings: AuditFinding[],
  severityFilter?: 'error' | 'warning'
): Map<string, StructuredViolationItem> {
  const items = new Map<string, StructuredViolationItem>();
  const viaCounts = countSignalViasByNet(project);

  for (const f of findings) {
    if (severityFilter && f.severity !== severityFilter) continue;

    if (f.code === 'SI-NO-VIA-01') {
      // The UI truncates affectedNets to eight entries. A removed violation
      // can move an unrelated ninth net into view. Compare all real copper
      // by net and kind so a removed via cannot mask a new bottom trace.
      const violations = new Map<string, StructuredViolationItem>();
      const add = (net: string, kind: 'via' | 'bottom') => {
        const key = f.code + '::' + kind + '::' + net;
        const prev = violations.get(key);
        const count = (prev?.count ?? 0) + 1;
        violations.set(key, {
          code: f.code, severity: f.severity, net, nets: [net], designators: [],
          layer: kind === 'bottom' ? 'BOTTOM' : null, locationKey: null,
          measuredValue: count, limitValue: 0, overage: count, count,
          sourceRuleTitle: f.title,
        });
      };
      for (const via of project.pcb.vias ?? []) {
        const net = (via.net || '').trim();
        if (forbidsCriticalVia(net)) add(net, 'via');
      }
      for (const track of project.pcb.tracks ?? []) {
        const net = (track.net || '').trim();
        if (track.layer === 'BOTTOM' && /^(XTAL\w*|OSC_?IN|OSC_?OUT|OSC32_?IN|OSC32_?OUT|HSE_?IN|HSE_?OUT|XIN|XOUT)$/i.test(net))
          add(net, 'bottom');
      }
      for (const [key, item] of violations) items.set(key, item);
      const known = new Set([...violations.values()].map(item => item.net));
      const unknown = (f.affectedNets ?? []).filter(n => !known.has(n));
      if (!violations.size || unknown.length) {
        items.set(f.code + '::UNVERIFIED', {
          code: f.code, severity: f.severity, net: null, nets: unknown, designators: [],
          layer: null, locationKey: null, measuredValue: null, limitValue: 0,
          overage: null, count: 1, sourceRuleTitle: f.title,
        });
      }
      continue;
    }

    if (f.code === 'PCB-VIA-LIMIT-01') {
      // Authoritatively split by real board via counts (> 2 vias on non-power signal nets)
      const overNets = [...viaCounts.entries()].filter(([, cnt]) => cnt > SIGNAL_VIA_LIMIT);
      if (overNets.length === 0) {
        // Finding reported PCB-VIA-LIMIT-01, but real geometry has no >2-via signal net -> mark unverified entry
        const key = `${f.code}::UNVERIFIED::${(f.affectedNets ?? []).slice().sort().join(',')}`;
        items.set(key, {
          code: f.code,
          severity: f.severity,
          net: null,
          nets: (f.affectedNets ?? []).slice().sort(),
          designators: [],
          layer: null,
          locationKey: null,
          measuredValue: null,
          limitValue: SIGNAL_VIA_LIMIT,
          overage: null,
          count: 1,
          sourceRuleTitle: f.title,
        });
      } else {
        for (const [net, cnt] of overNets) {
          const key = `${f.code}::NET::${net}`;
          items.set(key, {
            code: f.code,
            severity: f.severity,
            net,
            nets: [net],
            designators: [],
            layer: null,
            locationKey: null,
            measuredValue: cnt,
            limitValue: SIGNAL_VIA_LIMIT,
            overage: cnt - SIGNAL_VIA_LIMIT,
            count: 1,
            sourceRuleTitle: `${f.code} ${net} (${cnt} vias > ${SIGNAL_VIA_LIMIT})`,
          });
        }
      }
      continue;
    }

    const nets = (f.affectedNets ?? []).slice().sort();
    const designators = (f.affectedDesignators ?? []).slice().sort();
    const layer = extractLayerFromFinding(f);
    const locationKey = formatLocationKey(f);
    const key = [
      f.code,
      f.severity,
      `nets=${nets.join(',')}`,
      `des=${designators.join(',')}`,
      `layer=${layer ?? '-'}`,
      `loc=${locationKey ?? '-'}`,
    ].join('|');

    const prev = items.get(key);
    if (prev) {
      prev.count += 1;
    } else {
      items.set(key, {
        code: f.code,
        severity: f.severity,
        net: nets.length === 1 ? nets[0] : null,
        nets,
        designators,
        layer,
        locationKey,
        measuredValue: null,
        limitValue: null,
        overage: null,
        count: 1,
        sourceRuleTitle: f.title,
      });
    }
  }

  return items;
}

/**
 * Computes structured R15.1 violation diff between baseline and candidate on identical audit scope.
 * Never silently downgrades worsened or unverified findings.
 */
export function computeStructuredViolationDiff(opts: {
  baselineProject: EdaProject;
  baselineFindings: AuditFinding[];
  candidateProject: EdaProject;
  candidateFindings: AuditFinding[];
}): ViolationDiffReport {
  const baseErr = normalizeFindingsForDiff(opts.baselineProject, opts.baselineFindings, 'error');
  const candErr = normalizeFindingsForDiff(opts.candidateProject, opts.candidateFindings, 'error');
  const baseWarn = normalizeFindingsForDiff(opts.baselineProject, opts.baselineFindings, 'warning');
  const candWarn = normalizeFindingsForDiff(opts.candidateProject, opts.candidateFindings, 'warning');
  const baseVias = countSignalViasByNet(opts.baselineProject);
  const candVias = countSignalViasByNet(opts.candidateProject);

  const added: ViolationDiffEntry[] = [];
  const worsened: ViolationDiffEntry[] = [];
  const persistent: ViolationDiffEntry[] = [];
  const resolved: ViolationDiffEntry[] = [];
  const unverified: ViolationDiffEntry[] = [];

  const diffMap = (
    baseMap: Map<string, StructuredViolationItem>,
    candMap: Map<string, StructuredViolationItem>,
    severity: 'error' | 'warning'
  ) => {
    const allKeys = new Set<string>([...baseMap.keys(), ...candMap.keys()]);
    for (const key of [...allKeys].sort()) {
      const b = baseMap.get(key);
      const c = candMap.get(key);

      if (c && (c.code === 'PCB-VIA-LIMIT-01' || c.code === 'SI-NO-VIA-01') && c.measuredValue === null) {
        unverified.push({
          key,
          code: c.code,
          severity,
          status: 'unverified',
          net: c.net,
          nets: c.nets,
          designators: c.designators,
          layer: c.layer,
          locationKey: c.locationKey,
          baselineCount: b?.count ?? 0,
          candidateCount: c.count,
          baselineMeasured: b?.measuredValue ?? null,
          candidateMeasured: null,
          limitValue: c.limitValue,
          baselineOverage: b?.overage ?? null,
          candidateOverage: null,
          reason: '告警缺少对应实测几何证据，按未验证保留',
        });
        continue;
      }

      if (!b && c) {
        const bRealVia = c.code === 'PCB-VIA-LIMIT-01' && c.net ? (baseVias.get(c.net) ?? 0) : null;
        added.push({
          key,
          code: c.code,
          severity,
          status: 'added',
          net: c.net,
          nets: c.nets,
          designators: c.designators,
          layer: c.layer,
          locationKey: c.locationKey,
          baselineCount: 0,
          candidateCount: c.count,
          baselineMeasured: bRealVia,
          candidateMeasured: c.measuredValue,
          limitValue: c.limitValue,
          baselineOverage: bRealVia !== null ? Math.max(0, bRealVia - SIGNAL_VIA_LIMIT) : null,
          candidateOverage: c.overage,
          reason:
            c.code === 'PCB-VIA-LIMIT-01' && c.net
              ? `网络 ${c.net} 过孔数由原板 ${bRealVia} 孔增至 ${c.measuredValue} 孔（超限 +${c.overage}）`
              : `候选新增 ${c.code}（数量 0→${c.count}${c.layer ? `，层 ${c.layer}` : ''}${c.locationKey ? `，位置 ${c.locationKey}` : ''}）`,
        });
        continue;
      }

      if (b && !c) {
        const cRealVia = b.code === 'PCB-VIA-LIMIT-01' && b.net ? (candVias.get(b.net) ?? 0) : null;
        resolved.push({
          key,
          code: b.code,
          severity,
          status: 'resolved',
          net: b.net,
          nets: b.nets,
          designators: b.designators,
          layer: b.layer,
          locationKey: b.locationKey,
          baselineCount: b.count,
          candidateCount: 0,
          baselineMeasured: b.measuredValue,
          candidateMeasured: cRealVia,
          limitValue: b.limitValue,
          baselineOverage: b.overage,
          candidateOverage: cRealVia !== null ? Math.max(0, cRealVia - SIGNAL_VIA_LIMIT) : null,
          reason:
            b.code === 'PCB-VIA-LIMIT-01' && b.net
              ? `网络 ${b.net} 过孔数由原板 ${b.measuredValue} 孔降至 ${cRealVia} 孔（≤${SIGNAL_VIA_LIMIT} 限值，已消除）`
              : `原板既有 ${b.code} 已消除（数量 ${b.count}→0）`,
        });
        continue;
      }

      if (b && c) {
        const overageWorse =
          b.overage !== null && c.overage !== null && c.overage > b.overage;
        const countWorse = c.count > b.count;
        if (overageWorse || countWorse) {
          worsened.push({
            key,
            code: c.code,
            severity,
            status: 'worsened',
            net: c.net,
            nets: c.nets,
            designators: c.designators,
            layer: c.layer,
            locationKey: c.locationKey,
            baselineCount: b.count,
            candidateCount: c.count,
            baselineMeasured: b.measuredValue,
            candidateMeasured: c.measuredValue,
            limitValue: c.limitValue,
            baselineOverage: b.overage,
            candidateOverage: c.overage,
            reason: overageWorse
              ? `网络 ${c.net} 过孔数由原板 ${b.measuredValue} 孔加重至 ${c.measuredValue} 孔（超限 ${b.overage}→${c.overage}）`
              : `${c.code} 数量加重（${b.count}→${c.count}）`,
          });
        } else {
          persistent.push({
            key,
            code: c.code,
            severity,
            status: 'persistent',
            net: c.net,
            nets: c.nets,
            designators: c.designators,
            layer: c.layer,
            locationKey: c.locationKey,
            baselineCount: b.count,
            candidateCount: c.count,
            baselineMeasured: b.measuredValue,
            candidateMeasured: c.measuredValue,
            limitValue: c.limitValue,
            baselineOverage: b.overage,
            candidateOverage: c.overage,
            reason:
              c.code === 'PCB-VIA-LIMIT-01' && c.net
                ? `既有网络 ${c.net} 持续超限（原板 ${b.measuredValue} 孔 → 候选 ${c.measuredValue} 孔，未加重）`
                : `原板既有 ${c.code} 持续存在（数量 ${b.count}→${c.count}，未加重）`,
          });
        }
      }
    }
  };

  diffMap(baseErr, candErr, 'error');
  diffMap(baseWarn, candWarn, 'warning');

  const blockingErrors = [...added, ...worsened, ...unverified].filter((e) => e.severity === 'error');
  const blockingWarnings = [...added, ...worsened, ...unverified].filter((e) => e.severity === 'warning');

  return {
    diffEngineVersion: 'r15.1-structured-diff-v2',
    counts: {
      added: added.length,
      worsened: worsened.length,
      persistent: persistent.length,
      resolved: resolved.length,
      unverified: unverified.length,
    },
    blockingErrors,
    blockingWarnings,
    added,
    worsened,
    persistent,
    resolved,
    unverified,
  };
}

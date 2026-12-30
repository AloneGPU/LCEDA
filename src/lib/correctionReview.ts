import { auditComponentAttributes, type AttributeConflictReport } from './attributeConflictAudit';
import { correctionDraft, type CrystalGuardAuditEntry, type UsbTuningResult } from './boardCorrection';
import { runCoDesignAudit } from './edaAnalyzer';
import { checkPcbConnectivity } from './pcbConnectivity';
import type { AuditFinding, EdaProject, PcbTrack, PcbVia } from '../types/eda';

export type CorrectionMode = 'auto' | 'guard' | 'usb' | 'both';

export interface FindingDelta {
  id: string;
  code: string;
  severity: AuditFinding['severity'];
  title: string;
  affectedNets: string[];
  affectedDesignators: string[];
  beforeMetricMm?: number | null;
  afterMetricMm?: number | null;
}

export interface IntegrityCheckSummary {
  untouchedNetsPreserved: boolean;
  mutatedForeignNets: string[];
  baselineOpenConnections: number;
  draftOpenConnections: number;
  noNewOpens: boolean;
  draftClearedOfficialPass: boolean;
}

function extractFirstMm(text: string): number | null {
  const m = text.match(/(\d+(?:\.\d+)?)\s*mm/i);
  return m ? Number(m[1]) : null;
}

function findingSignature(f: AuditFinding): string {
  const nets = [...(f.affectedNets ?? [])].sort().join(',');
  const refs = [...(f.affectedDesignators ?? [])].sort().join(',');
  return `${f.code}|${f.id}|${nets}|${refs}`;
}

function verifyUntouchedNets(
  source: EdaProject,
  draft: EdaProject,
  allowedTrackNets: Set<string>,
  allowedViaNets: Set<string>
): string[] {
  const mutated: string[] = [];
  const serializeTrack = (t: PcbTrack) =>
    `${t.layer}|${t.widthMm}|${t.points.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(';')}`;
  const serializeVia = (v: PcbVia) =>
    `${v.x.toFixed(4)},${v.y.toFixed(4)}|${v.drillMm}|${v.outerMm}`;

  const allNets = new Set<string>([
    ...source.pcb.tracks.map((t) => t.net),
    ...draft.pcb.tracks.map((t) => t.net),
    ...source.pcb.vias.map((v) => v.net),
    ...draft.pcb.vias.map((v) => v.net),
  ]);
  for (const net of allNets) {
    if (!allowedTrackNets.has(net)) {
      const a = source.pcb.tracks.filter((t) => t.net === net).map(serializeTrack).sort();
      const b = draft.pcb.tracks.filter((t) => t.net === net).map(serializeTrack).sort();
      if (a.length !== b.length || a.some((v, i) => v !== b[i])) mutated.push(`track:${net}`);
    }
    if (!allowedViaNets.has(net)) {
      const a = source.pcb.vias.filter((v) => v.net === net).map(serializeVia).sort();
      const b = draft.pcb.vias.filter((v) => v.net === net).map(serializeVia).sort();
      if (a.length !== b.length || a.some((v, i) => v !== b[i])) mutated.push(`via:${net}`);
    }
  }
  return mutated;
}

export function reviewCorrection(source: EdaProject, mode: CorrectionMode) {
  const baseline = structuredClone(source);
  delete baseline.capture;
  const before = runCoDesignAudit(baseline);
  const baselineConn = checkPcbConnectivity({
    footprints: baseline.pcb.footprints,
    customPads: baseline.pcb.customPads,
    tracks: baseline.pcb.tracks,
    vias: baseline.pcb.vias,
    zones: baseline.pcb.zones ?? [],
  });

  const compare = (p: EdaProject) => {
    const after = runCoDesignAudit(p);
    const beforeBySig = new Map(before.map((f) => [findingSignature(f), f]));
    const afterBySig = new Map(after.map((f) => [findingSignature(f), f]));

    const newFindings: FindingDelta[] = [];
    const worsenedFindings: FindingDelta[] = [];
    for (const f of after) {
      const sig = findingSignature(f);
      const prev = beforeBySig.get(sig);
      if (!prev) {
        newFindings.push({
          id: f.id,
          code: f.code,
          severity: f.severity,
          title: f.title,
          affectedNets: f.affectedNets ?? [],
          affectedDesignators: f.affectedDesignators ?? [],
          afterMetricMm: extractFirstMm(f.title),
        });
        continue;
      }
      const sevRank = { info: 0, warning: 1, error: 2 } as const;
      const beforeM = extractFirstMm(prev.title);
      const afterM = extractFirstMm(f.title);
      const metricWorsened =
        beforeM !== null &&
        afterM !== null &&
        (f.code === 'SI-DIFF-SKEW-01' ? afterM > beforeM + 0.005 : f.code === 'DFM-STUB-01' ? afterM < beforeM - 0.005 : false);
      if (sevRank[f.severity] > sevRank[prev.severity] || metricWorsened) {
        worsenedFindings.push({
          id: f.id,
          code: f.code,
          severity: f.severity,
          title: f.title,
          affectedNets: f.affectedNets ?? [],
          affectedDesignators: f.affectedDesignators ?? [],
          beforeMetricMm: beforeM,
          afterMetricMm: afterM,
        });
      }
    }

    const clearedFindings = before.filter((old) => !afterBySig.has(findingSignature(old)));
    return {
      newIssues: [...newFindings, ...worsenedFindings].map((f) => f.title),
      newFindings,
      worsenedFindings,
      cleared: clearedFindings.map((f) => f.code),
    };
  };

  const attempt = correctionDraft(source, mode === 'auto' ? 'both' : mode);
  const diff = compare(attempt.draft);
  const usbTried = Boolean(attempt.usb);
  const usbPassed = Boolean(attempt.usb?.passedTarget && attempt.usb.changes.length > 0);
  const rejectUsb =
    usbTried &&
    (!usbPassed ||
      diff.newIssues.length > 0 ||
      !diff.cleared.includes('SI-DIFF-SKEW-01'));

  const selected = mode === 'auto' && rejectUsb ? correctionDraft(source, 'guard') : attempt;
  const check = compare(selected.draft);
  const guardOK = !selected.added.length || check.cleared.includes('SI-GUARD-01');

  const allowedTrackNets = new Set<string>(
    selected.usb?.changes.length ? [selected.usb.netP, selected.usb.netN] : []
  );
  const allowedViaNets = new Set<string>(selected.added.length ? ['GND'] : []);
  const mutatedForeignNets = verifyUntouchedNets(source, selected.draft, allowedTrackNets, allowedViaNets);
  const draftConn = checkPcbConnectivity({
    footprints: selected.draft.pcb.footprints,
    customPads: selected.draft.pcb.customPads,
    tracks: selected.draft.pcb.tracks,
    vias: selected.draft.pcb.vias,
    zones: selected.draft.pcb.zones ?? [],
  });

  const integrityChecks: IntegrityCheckSummary = {
    untouchedNetsPreserved: mutatedForeignNets.length === 0,
    mutatedForeignNets,
    baselineOpenConnections: baselineConn.openConnections,
    draftOpenConnections: draftConn.openConnections,
    noNewOpens: draftConn.openConnections <= baselineConn.openConnections,
    draftClearedOfficialPass: selected.draft.capture === undefined,
  };

  const eligible =
    guardOK &&
    !check.newIssues.length &&
    integrityChecks.untouchedNetsPreserved &&
    integrityChecks.noNewOpens &&
    integrityChecks.draftClearedOfficialPass &&
    (mode === 'auto' || !rejectUsb) &&
    check.cleared.length > 0;

  const changes = selected.draft.pcb.tracks.filter((t) => selected.usb?.changes.includes(t.id));
  const attributeAudit: AttributeConflictReport = auditComponentAttributes(source);

  const unverifiedChecks = [
    'official_drc（草稿已清除原板官方通过状态，需在获准独立工程复读）',
    'official_ratlines（草稿未执行客户端飞线复算）',
    'filled_copper_continuity（底层 GND 铺铜仅核验外框，未核实实际铜皮与孤岛）',
    'impedance_and_timing（本地初筛不替代阻抗/时序仿真或实测）',
  ];

  return {
    mode,
    usb: attempt.usb as UsbTuningResult | undefined,
    rejectUsb,
    issues: diff.newIssues,
    ...check,
    eligible,
    guardOK,
    added: selected.added,
    guardAudit: selected.guardAudit as CrystalGuardAuditEntry[],
    changes,
    original: source.pcb.tracks.filter((t) => attempt.usb?.changes.includes(t.id)),
    integrityChecks,
    unverifiedChecks,
    attributeAudit,
    sourceId: source.capture!.pcbDocumentId,
    ranAt: source.capture!.officialDrc?.ranAt,
  };
}

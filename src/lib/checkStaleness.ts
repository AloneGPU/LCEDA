/**
 * R15.2 (Backplane Design Addendum) — CheckRun Staleness & Revision Fingerprint Guard.
 *
 * Inspired by Backplane `checkrun.rs`: binds every audit / official DRC check result to an exact
 * immutable tuple of `(projectId, documentId, geometryHash, rulesHash, verifierVersion)`.
 *
 * Hard invariant:
 * - Whenever ANY field in the revision tuple changes, prior check results immediately become `stale_revision`.
 * - Whenever official DRC is missing OR stale, `displayAsPassed` is STRICTLY `false` — the UI / API
 *   must NEVER display "合格 / Passed" from stale or offline-only checks.
 */
import crypto from 'node:crypto';
import type { EdaProject } from '../types/eda';

export interface CheckRunFingerprint {
  projectId: string;
  projectName: string;
  documentId: string | null;
  geometryHash: string;
  rulesHash: string;
  ruleVersion: string;
  verifierVersion: string;
  combinedFingerprint: string;
}

export interface CheckRunRecord {
  checkRunId: string;
  recordedAt: string;
  fingerprint: CheckRunFingerprint;
  officialDrcPresent: boolean;
  officialDrcRanAt: string | null;
  officialDrcTotal: number | null;
  officialRatlines: number | null;
  localHardErrors: number;
  localWarnings: number;
}

export type CheckFreshnessStatus =
  | 'fresh_official_passed'
  | 'fresh_official_failed'
  | 'stale_revision'
  | 'missing_official_drc';

export interface CheckFreshnessEvaluation {
  status: CheckFreshnessStatus;
  fresh: boolean;
  /** Strictly true ONLY when official DRC is present, fresh for the exact current revision, and has 0 violations & 0 ratlines. */
  displayAsPassed: boolean;
  staleReasons: string[];
  recordedFingerprint: CheckRunFingerprint;
  currentFingerprint: CheckRunFingerprint;
}

function sha256Hex(payload: string): string {
  return crypto.createHash('sha256').update(payload).digest('hex').toUpperCase();
}

function r4(n: number): number {
  return Number.isFinite(n) ? Number(n.toFixed(4)) : 0;
}

/** Deterministic SHA-256 fingerprint over all physical board geometry (footprints, pads, tracks, vias, zones, outline). */
export function computeProjectGeometryHash(project: EdaProject): string {
  const board = {
    w: r4(project.board.widthMm),
    h: r4(project.board.heightMm),
    l: project.board.layers,
    outline: (project.board.outline ?? []).map((p) => [r4(p.x), r4(p.y)]),
  };
  const footprints = (project.pcb.footprints ?? [])
    .map((fp) => ({
      d: fp.designator,
      l: fp.layer,
      x: r4(fp.x),
      y: r4(fp.y),
      r: r4(fp.rotation ?? 0),
      pads: (fp.pads ?? [])
        .map((p) => [p.number, p.net ?? '', r4(p.x), r4(p.y), r4(p.width), r4(p.height), p.throughHole ? 1 : 0])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    }))
    .sort((a, b) => a.d.localeCompare(b.d));
  const tracks = (project.pcb.tracks ?? [])
    .map((t) => `${t.net}|${t.layer}|${r4(t.widthMm)}|${(t.points ?? []).map((p) => `${r4(p.x)},${r4(p.y)}`).join(';')}`)
    .sort();
  const vias = (project.pcb.vias ?? [])
    .map((v) => `${v.net}|${r4(v.x)},${r4(v.y)}|${r4(v.drillMm)}/${r4(v.outerMm)}`)
    .sort();
  const zones = (project.pcb.zones ?? [])
    .map((z) => `${z.net}|${z.layer}|${r4(z.x)},${r4(z.y)},${r4(z.width)},${r4(z.height)}`)
    .sort();

  return sha256Hex(JSON.stringify({ board, footprints, tracks, vias, zones }));
}

/** Deterministic SHA-256 fingerprint over active design rules and rule catalog version. */
export function computeProjectRulesHash(project: EdaProject, ruleVersion: string): string {
  const payload = {
    ruleVersion,
    layers: project.board.layers,
    minTraceMm: r4(project.board.minTraceMm),
    minSpaceMm: r4(project.board.minSpaceMm),
    minDrillMm: r4(project.board.minDrillMm),
    capturedRules: project.capture?.rules ?? null,
  };
  return sha256Hex(JSON.stringify(payload));
}

export function computeProjectCheckFingerprint(
  project: EdaProject,
  opts: { ruleVersion: string; verifierVersion: string; documentId?: string | null }
): CheckRunFingerprint {
  const projectId = String(project.id || project.name || 'unknown');
  const projectName = String(project.name || projectId);
  const documentId =
    opts.documentId !== undefined
      ? opts.documentId
      : (project.capture?.pcbDocumentId ?? null);
  const geometryHash = computeProjectGeometryHash(project);
  const rulesHash = computeProjectRulesHash(project, opts.ruleVersion);
  const combinedFingerprint = sha256Hex(
    JSON.stringify({
      projectId,
      documentId,
      geometryHash,
      rulesHash,
      ruleVersion: opts.ruleVersion,
      verifierVersion: opts.verifierVersion,
    })
  );
  return {
    projectId,
    projectName,
    documentId,
    geometryHash,
    rulesHash,
    ruleVersion: opts.ruleVersion,
    verifierVersion: opts.verifierVersion,
    combinedFingerprint,
  };
}

export function createCheckRunRecord(
  project: EdaProject,
  opts: {
    checkRunId?: string;
    ruleVersion: string;
    verifierVersion: string;
    documentId?: string | null;
    localHardErrors: number;
    localWarnings: number;
  }
): CheckRunRecord {
  const fingerprint = computeProjectCheckFingerprint(project, opts);
  const drc = project.capture?.officialDrc ?? null;
  const officialDrcPresent = Boolean(drc && typeof drc.ranAt === 'string' && drc.ranAt.length > 0 && Number.isSafeInteger(drc.total));
  return {
    checkRunId: opts.checkRunId || `chk_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    recordedAt: new Date().toISOString(),
    fingerprint,
    officialDrcPresent,
    officialDrcRanAt: officialDrcPresent ? drc!.ranAt : null,
    officialDrcTotal: officialDrcPresent ? drc!.total : null,
    officialRatlines:
      typeof project.capture?.officialRatlines === 'number' && Number.isSafeInteger(project.capture.officialRatlines)
        ? project.capture.officialRatlines
        : null,
    localHardErrors: opts.localHardErrors,
    localWarnings: opts.localWarnings,
  };
}

/**
 * Evaluates whether a recorded CheckRun is still valid for `currentProject`.
 * Strictly refuses `displayAsPassed = true` whenever official DRC is absent, failed, or stale.
 */
export function evaluateCheckRunFreshness(
  recorded: CheckRunRecord,
  currentProject: EdaProject,
  opts: { ruleVersion: string; verifierVersion: string; documentId?: string | null }
): CheckFreshnessEvaluation {
  const currentFingerprint = computeProjectCheckFingerprint(currentProject, opts);
  const prev = recorded.fingerprint;
  const staleReasons: string[] = [];

  if (prev.projectId !== currentFingerprint.projectId) {
    staleReasons.push(`工程变更 (${prev.projectId} → ${currentFingerprint.projectId})`);
  }
  if (prev.documentId !== currentFingerprint.documentId) {
    staleReasons.push(`文档变更 (${prev.documentId ?? 'none'} → ${currentFingerprint.documentId ?? 'none'})`);
  }
  if (prev.geometryHash !== currentFingerprint.geometryHash) {
    staleReasons.push(`几何已变更 (${prev.geometryHash.slice(0, 12)} → ${currentFingerprint.geometryHash.slice(0, 12)})`);
  }
  if (prev.rulesHash !== currentFingerprint.rulesHash || prev.ruleVersion !== currentFingerprint.ruleVersion) {
    staleReasons.push(`规则或规则版本已变更 (${prev.ruleVersion} → ${currentFingerprint.ruleVersion})`);
  }
  if (prev.verifierVersion !== currentFingerprint.verifierVersion) {
    staleReasons.push(`评测器版本已变更 (${prev.verifierVersion} → ${currentFingerprint.verifierVersion})`);
  }

  if (staleReasons.length > 0) {
    return {
      status: 'stale_revision',
      fresh: false,
      displayAsPassed: false,
      staleReasons,
      recordedFingerprint: prev,
      currentFingerprint,
    };
  }

  if (!recorded.officialDrcPresent || recorded.officialDrcTotal === null) {
    return {
      status: 'missing_official_drc',
      fresh: true,
      displayAsPassed: false,
      staleReasons: ['缺少嘉立创 EDA 官方 DRC 实测回执（离线检查不能替代官方合格）'],
      recordedFingerprint: prev,
      currentFingerprint,
    };
  }

  const officialZero =
    recorded.officialDrcTotal === 0 &&
    (recorded.officialRatlines === null || recorded.officialRatlines === 0) &&
    recorded.localHardErrors === 0;

  return {
    status: officialZero ? 'fresh_official_passed' : 'fresh_official_failed',
    fresh: true,
    displayAsPassed: officialZero,
    staleReasons: officialZero
      ? []
      : [
          `官方 DRC=${recorded.officialDrcTotal}、飞线=${recorded.officialRatlines ?? 'unknown'}、本地硬错=${recorded.localHardErrors}`,
        ],
    recordedFingerprint: prev,
    currentFingerprint,
  };
}

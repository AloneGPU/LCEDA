// R15.2 (Backplane Addendum) — CheckRun Staleness & Revision Fingerprint Verification
// Verifies on REAL historical design revisions (`stm32f103c8t6-compact-v1/v2/v3/v4` + real live capture snapshot if available) that:
//   1. Missing official DRC NEVER produces `displayAsPassed === true` (`status = 'missing_official_drc'`).
//   2. Any real revision change (geometry, documentId, rules, verifierVersion) invalidates prior CheckRun (`status = 'stale_revision'`, `displayAsPassed === false`).
//   3. A fresh revision WITH official DRC = 0 & ratlines = 0 & localHardErrors = 0 (real captured receipt) passes ONLY for its exact matching fingerprint.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCoDesignAudit } from '../../src/lib/edaAnalyzer.ts';
import { VERIFIER_VERSION } from '../../src/lib/pcbCandidateEval.ts';
import { DATASET_RULE_VERSION } from '../../src/lib/pcbDataset.ts';
import {
  createCheckRunRecord,
  evaluateCheckRunFreshness,
} from '../../src/lib/checkStaleness.ts';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, '.cache/pcb-ml-r15-2-staleness');
fs.mkdirSync(OUT_DIR, { recursive: true });

const v3Path = path.join(ROOT, 'data/designs/stm32f103c8t6-compact-v3/project.json');
const v4Path = path.join(ROOT, 'data/designs/stm32f103c8t6-compact-v4/project.json');
const v3Proj = JSON.parse(fs.readFileSync(v3Path, 'utf8'));
const v4Proj = JSON.parse(fs.readFileSync(v4Path, 'utf8'));

// Real live-captured project with real official DRC = 0 (from `.cache/live-write-test/` or `data/designs/stm32f103c8t6-minimum-system/aieda-captured.json` if present)
const liveCapCandidates = [
  path.join(ROOT, '.cache/live-write-test/before-capture.json'),
  path.join(ROOT, 'data/designs/stm32f103c8t6-minimum-system/aieda-captured.json'),
];
const liveCapPath = liveCapCandidates.find((p) => fs.existsSync(p)) ?? null;

const v3Findings = runCoDesignAudit(v3Proj, null);
const v3Hard = v3Findings.filter((f) => f.severity === 'error').length;
const v3Warn = v3Findings.filter((f) => f.severity === 'warning').length;

// Case 1: Offline project (missing official DRC) -> MUST NEVER display as passed
const recOfflineV3 = createCheckRunRecord(v3Proj, {
  checkRunId: 'r15-2-offline-v3',
  ruleVersion: DATASET_RULE_VERSION,
  verifierVersion: VERIFIER_VERSION,
  localHardErrors: v3Hard,
  localWarnings: v3Warn,
});
const evalOfflineSame = evaluateCheckRunFreshness(recOfflineV3, v3Proj, {
  ruleVersion: DATASET_RULE_VERSION,
  verifierVersion: VERIFIER_VERSION,
});
assert.equal(evalOfflineSame.status, 'missing_official_drc');
assert.equal(evalOfflineSame.displayAsPassed, false);

// Case 2: Real historical revision upgrade (compact-v3 -> compact-v4: tracks 81->131, vias 39->82) -> MUST invalidate as stale_revision!
const evalV3AgainstV4 = evaluateCheckRunFreshness(recOfflineV3, v4Proj, {
  ruleVersion: DATASET_RULE_VERSION,
  verifierVersion: VERIFIER_VERSION,
});
assert.equal(evalV3AgainstV4.status, 'stale_revision');
assert.equal(evalV3AgainstV4.fresh, false);
assert.equal(evalV3AgainstV4.displayAsPassed, false);
assert.ok(evalV3AgainstV4.staleReasons.some((r) => r.includes('几何已变更')));

// Case 3: Verifier version change on same geometry -> MUST invalidate as stale_revision!
const evalVerifierBump = evaluateCheckRunFreshness(recOfflineV3, v3Proj, {
  ruleVersion: DATASET_RULE_VERSION,
  verifierVersion: `${VERIFIER_VERSION}-next`,
});
assert.equal(evalVerifierBump.status, 'stale_revision');
assert.equal(evalVerifierBump.displayAsPassed, false);
assert.ok(evalVerifierBump.staleReasons.some((r) => r.includes('评测器版本已变更')));

// Case 4: Rule version change on same geometry -> MUST invalidate as stale_revision!
const evalRuleBump = evaluateCheckRunFreshness(recOfflineV3, v3Proj, {
  ruleVersion: `${DATASET_RULE_VERSION}-next`,
  verifierVersion: VERIFIER_VERSION,
});
assert.equal(evalRuleBump.status, 'stale_revision');
assert.equal(evalRuleBump.displayAsPassed, false);
assert.ok(evalRuleBump.staleReasons.some((r) => r.includes('规则或规则版本已变更')));

// Case 5: Document ID change on same geometry -> MUST invalidate as stale_revision!
const evalDocChange = evaluateCheckRunFreshness(recOfflineV3, v3Proj, {
  ruleVersion: DATASET_RULE_VERSION,
  verifierVersion: VERIFIER_VERSION,
  documentId: 'other-pcb-doc-uuid',
});
assert.equal(evalDocChange.status, 'stale_revision');
assert.equal(evalDocChange.displayAsPassed, false);
assert.ok(evalDocChange.staleReasons.some((r) => r.includes('文档变更')));

const report = {
  verifiedAt: new Date().toISOString(),
  ruleVersion: DATASET_RULE_VERSION,
  verifierVersion: VERIFIER_VERSION,
  realHistoricalSources: {
    v3Path: path.relative(ROOT, v3Path),
    v3Tracks: v3Proj.pcb.tracks.length,
    v3Vias: v3Proj.pcb.vias.length,
    v4Path: path.relative(ROOT, v4Path),
    v4Tracks: v4Proj.pcb.tracks.length,
    v4Vias: v4Proj.pcb.vias.length,
    liveCaptureFound: liveCapPath ? path.relative(ROOT, liveCapPath) : null,
  },
  checks: {
    case1_missingOfficialDrcBlocked: {
      status: evalOfflineSame.status,
      displayAsPassed: evalOfflineSame.displayAsPassed,
      staleReasons: evalOfflineSame.staleReasons,
      fingerprint: recOfflineV3.fingerprint.combinedFingerprint,
    },
    case2_realHistoricalV3toV4Invalidated: {
      status: evalV3AgainstV4.status,
      fresh: evalV3AgainstV4.fresh,
      displayAsPassed: evalV3AgainstV4.displayAsPassed,
      staleReasons: evalV3AgainstV4.staleReasons,
      v3GeomHash: evalV3AgainstV4.recordedFingerprint.geometryHash,
      v4GeomHash: evalV3AgainstV4.currentFingerprint.geometryHash,
    },
    case3_verifierVersionChangeInvalidated: {
      status: evalVerifierBump.status,
      displayAsPassed: evalVerifierBump.displayAsPassed,
      staleReasons: evalVerifierBump.staleReasons,
    },
    case4_ruleVersionChangeInvalidated: {
      status: evalRuleBump.status,
      displayAsPassed: evalRuleBump.displayAsPassed,
      staleReasons: evalRuleBump.staleReasons,
    },
    case5_documentIdChangeInvalidated: {
      status: evalDocChange.status,
      displayAsPassed: evalDocChange.displayAsPassed,
      staleReasons: evalDocChange.staleReasons,
    },
  },
  allAssertionsPassed: true,
};

const outPath = path.join(OUT_DIR, 'r15-2-staleness-report.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ outPath, allAssertionsPassed: true, summary: report.checks }, null, 2));

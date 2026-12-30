// Real-board verification for M1 (unified net role recognition) and M2 (local correction & audit).
// Strictly read-only on all real snapshots; never invokes live editor writes.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { resolveProjectNetRoles, isResolvedUsbNet, isResolvedCrystalNet } from '../src/lib/netRoleResolver.ts';
import { detectDifferentialPairs } from '../src/lib/advancedPcbFeatures.ts';
import { reviewCorrection } from '../src/lib/correctionReview.ts';
import { auditComponentAttributes } from '../src/lib/attributeConflictAudit.ts';

function loadProject(path) {
  const raw = JSON.parse(fs.readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  return raw.project ?? raw;
}

// =========================================================================
// 1. M1: Real Board 1 — 51 (.cache/51-verified.json)
// =========================================================================
const p51 = loadProject('.cache/51-verified.json');
const p51BeforeJson = JSON.stringify(p51);
const res51 = resolveProjectNetRoles(p51);
assert.equal(res51.rolesByNet.get('UD+')?.role, 'USB_DP');
assert.equal(res51.rolesByNet.get('UD-')?.role, 'USB_DM');
assert.equal(res51.rolesByNet.get('UD+')?.evidenceSource, 'pin_and_component');
assert.equal(res51.usbPairs.length, 1);
assert.equal(res51.usbPairs[0].pairId, 'usb:U4->USB1');
assert.equal(res51.usbPairs[0].thresholds.workbenchScreeningMm, 1.2);
assert.equal(res51.usbPairs[0].thresholds.legacyLiveRouteLimitMm, 2.0);
assert.ok(isResolvedUsbNet('UD+', res51) && isResolvedUsbNet('UD-', res51));
assert.ok(isResolvedCrystalNet('X1', res51) && isResolvedCrystalNet('X2', res51));
assert.equal(res51.crystalGroups.length, 1);
assert.equal(res51.crystalGroups[0].designator, 'X1');
assert.deepEqual([...res51.crystalGroups[0].nets].sort(), ['X1', 'X2']);

const diff51 = detectDifferentialPairs(p51);
const usb51 = diff51.find((d) => d.netP === 'UD+' && d.netN === 'UD-');
assert.equal(usb51?.protocol, 'USB');
assert.deepEqual(usb51?.paths?.map((r) => [r.pinP, r.pinN, r.skew]), [['6', '7', 6.552], ['8', '5', 4.262]]);

// =========================================================================
// 2. M1: Real Board 2 — 智慧交通 (.cache/cap.json)
// =========================================================================
const pCap = loadProject('.cache/cap.json');
const resCap = resolveProjectNetRoles(pCap);
const capUsb = resCap.usbPairs.map((u) => `${u.netP}/${u.netN}(${u.evidenceSource},${u.status})`);
const capXtal = resCap.crystalGroups.map((g) => `${g.designator}:[${g.nets.join(',')}]`);
assert.ok(resCap.usbPairs.some((u) => u.netP === 'UD+' && u.netN === 'UD-'));
assert.ok(resCap.crystalGroups.length >= 1);

// =========================================================================
// 3. M1: Real Board 3 — STM32F103C8T6 (different crystal naming XTAL_IN/XTAL_OUT; USB_CC1/2 must NOT be misclassified as USB D+/D-)
// =========================================================================
const pStm = loadProject('data/designs/stm32f103c8t6-compact-8pin-58x45/project.json');
const resStm = resolveProjectNetRoles(pStm);
assert.equal(resStm.usbPairs.length, 0);
assert.ok(isResolvedCrystalNet('XTAL_IN', resStm) && isResolvedCrystalNet('XTAL_OUT', resStm));
assert.ok(resStm.crystalGroups.some((g) => g.designator === 'Y1' && g.nets.includes('XTAL_IN') && g.nets.includes('XTAL_OUT')));

// =========================================================================
// 4. M1: Non-target net false-positive check (arbitrary X1 net without crystal + BAT+/BAT-, LED+/LED-)
// =========================================================================
const pNeg = structuredClone(p51);
// Add non-target polarity nets and a random net named X99_GPIO on a resistor
pNeg.pcb.tracks.push(
  { id: 'neg-bat-p', net: 'BAT+', layer: 'TOP', widthMm: 0.5, points: [{ x: 1, y: 1 }, { x: 5, y: 1 }] },
  { id: 'neg-bat-n', net: 'BAT-', layer: 'TOP', widthMm: 0.5, points: [{ x: 1, y: 2 }, { x: 5, y: 2 }] },
  { id: 'neg-led-p', net: 'LED+', layer: 'TOP', widthMm: 0.25, points: [{ x: 1, y: 3 }, { x: 5, y: 3 }] },
  { id: 'neg-led-n', net: 'LED-', layer: 'TOP', widthMm: 0.25, points: [{ x: 1, y: 4 }, { x: 5, y: 4 }] },
  { id: 'neg-x9', net: 'X9', layer: 'TOP', widthMm: 0.25, points: [{ x: 1, y: 5 }, { x: 5, y: 5 }] },
);
const resNeg = resolveProjectNetRoles(pNeg);
assert.equal(isResolvedUsbNet('BAT+', resNeg), false);
assert.equal(isResolvedUsbNet('LED+', resNeg), false);
assert.equal(isResolvedCrystalNet('X9', resNeg), false);
const diffNeg = detectDifferentialPairs(pNeg);
assert.ok(!diffNeg.some((d) => d.netP === 'BAT+' || d.netP === 'LED+'));

// =========================================================================
// 5. M2.3: Structured attribute conflict audit on real 51 board
// =========================================================================
const attr51 = auditComponentAttributes(p51);
assert.deepEqual([...attr51.missingLcscDesignators].sort(), ['C24', 'C25', 'C6', 'C9', 'SW2']);
assert.deepEqual([...attr51.footprintConflictDesignators].sort(), ['C6', 'C7', 'C8', 'C9', 'R17', 'R18']);
assert.deepEqual([...attr51.valueConflictDesignators].sort(), ['C6', 'C9']);
assert.ok(attr51.items.every((it) => it.autoReplaceAllowed === false));

// =========================================================================
// 6. M2.1, M2.2, M2.4: All 4 correction modes on real 51 board
// =========================================================================
const modes = {};
for (const mode of ['auto', 'guard', 'usb', 'both']) {
  const r = reviewCorrection(p51, mode);
  assert.ok(r.integrityChecks.untouchedNetsPreserved, `${mode}: untouched nets must be preserved`);
  assert.ok(r.integrityChecks.noNewOpens, `${mode}: must not introduce opens`);
  assert.ok(r.integrityChecks.draftClearedOfficialPass, `${mode}: draft must clear official pass`);
  assert.ok(r.unverifiedChecks.length >= 3, `${mode}: must explicitly report unverified checks`);
  modes[mode] = {
    eligible: r.eligible,
    guardOK: r.guardOK,
    rejectUsb: r.rejectUsb,
    addedVias: r.added.length,
    changedTracks: r.changes.length,
    cleared: r.cleared,
    newIssues: r.newIssues,
    usbBefore: r.usb?.before?.map((b) => `${b.pinP}/${b.pinN}:${b.skew}`),
    usbAfter: r.usb?.after?.map((b) => `${b.pinP}/${b.pinN}:${b.skew}`),
    minGeneratedSegmentMm: r.usb?.minGeneratedSegmentMm ?? null,
    bottleneckReason: r.usb?.bottleneckReason ?? null,
    guardAudit: r.guardAudit,
    integrity: r.integrityChecks,
  };
}

// Verify original 51 project object was NEVER mutated
assert.equal(JSON.stringify(p51), p51BeforeJson);

console.log(JSON.stringify({
  m1: {
    board51: { usbPairs: res51.usbPairs.map((u) => ({ pairId: u.pairId, netP: u.netP, netN: u.netN, source: u.evidenceSource, status: u.status })), crystalGroups: res51.crystalGroups },
    boardSmartTraffic: { usbPairs: capUsb, crystalGroups: capXtal },
    boardStm32: { usbPairs: resStm.usbPairs.map((u) => `${u.netP}/${u.netN}(${u.evidenceSource})`), crystalGroups: resStm.crystalGroups.map((g) => `${g.designator}:[${g.nets.join(',')}]`) },
    nonTargetRejected: { batPlusUsb: false, ledPlusUsb: false, x9Crystal: false },
  },
  m2_3_attributes: {
    totalFlagged: attr51.totalFlaggedComponents,
    missingLcsc: attr51.missingLcscDesignators,
    footprintConflict: attr51.footprintConflictDesignators,
    valueConflict: attr51.valueConflictDesignators,
  },
  m2_modes: modes,
}, null, 2));

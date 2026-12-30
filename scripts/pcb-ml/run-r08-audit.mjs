// R08 Live-Board Boundary, PB14 Itemized DRC Comparison & 51 Legacy Six-Item Read-Only Audit.
// Strictly READ-ONLY: zero client writes, zero formal library changes, zero mutations to 51 or 51_copy.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runCoDesignAudit } from '../../src/lib/edaAnalyzer.ts';
import { reviewCorrection } from '../../src/lib/correctionReview.ts';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, '.cache/pcb-ml-r08-audit');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const SNAP_51 = path.join(ROOT, '.cache/51-verified.json');
const LIVE_DIR = path.join(ROOT, '.cache/live-write-test');

const sha256File = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
const formalShaBefore = sha256File(FORMAL_LIB);

fs.mkdirSync(OUT_DIR, { recursive: true });

// 1. Live EasyEDA Pro session check (strictly read-only)
let liveSessions = [];
let liveSessionError = null;
try {
  const out = execFileSync('lceda-pro', ['session', 'list'], { encoding: 'utf8', shell: true });
  const parsed = JSON.parse(out.trim());
  liveSessions = Array.isArray(parsed?.value) ? parsed.value : [];
} catch (err) {
  liveSessionError = err instanceof Error ? err.message : String(err);
}

const authorizedWritableSession = liveSessions.find(
  (s) => s.status === 'alive' && !/51单片机最小系统/.test(String(s.title || ''))
);

// 2. Itemized PB14 DRC / ERC / Ratline comparison from existing real independent test copy (`地阔星_copy`) readbacks
const readbackNames = ['dikuoxing-baseline.json', 'dikuoxing-after-write.json', 'dikuoxing-after-undo.json'];
const pb14Readbacks = {};
for (const name of readbackNames) {
  const raw = JSON.parse(fs.readFileSync(path.join(LIVE_DIR, name), 'utf8'));
  const proj = raw.project ?? raw;
  const drc = proj.capture?.officialDrc;
  const erc = proj.capture?.schematicCheck;
  pb14Readbacks[name] = {
    pcbDocumentId: proj.capture?.pcbDocumentId,
    officialDrcState: drc?.state ?? null,
    officialDrcTotal: drc?.total ?? null,
    officialDrcRanAt: drc?.ranAt ?? null,
    officialDrcViolations: (drc?.violations ?? []).map((v) => ({
      errorType: v.errorType,
      ruleName: v.ruleName,
      layerIds: v.layerIds,
      x: v.x,
      y: v.y,
      objType: v.objType,
    })),
    officialRatlines: proj.capture?.officialRatlines ?? null,
    ercErrors: erc?.errors ?? null,
    ercWarnings: erc?.warnings ?? null,
    ercRules: (erc?.violations ?? []).map((v) => ({ level: v.level, rule: v.rule, primitiveCount: v.primitives?.length ?? 0 })),
  };
}

const baseViolJson = JSON.stringify(pb14Readbacks['dikuoxing-baseline.json'].officialDrcViolations);
const afterWriteViolJson = JSON.stringify(pb14Readbacks['dikuoxing-after-write.json'].officialDrcViolations);
const afterUndoViolJson = JSON.stringify(pb14Readbacks['dikuoxing-after-undo.json'].officialDrcViolations);
const exactSamePreexistingDrcViolation = baseViolJson === afterWriteViolJson && baseViolJson === afterUndoViolJson;
assert.equal(exactSamePreexistingDrcViolation, true, 'Expected identical pre-existing DRC violation across PB14 snapshots');

// 3. Read-only audit of 51 project's 6 legacy items
const raw51 = JSON.parse(fs.readFileSync(SNAP_51, 'utf8'));
const proj51 = raw51.project ?? raw51;
const audit51 = runCoDesignAudit(proj51, null);
const warnings51 = audit51.filter((f) => f.severity === 'warning');
const errors51 = audit51.filter((f) => f.severity === 'error');
const infos51 = audit51.filter((f) => f.severity === 'info');

const corrAuto = reviewCorrection(proj51, 'auto');
const corrUsb = reviewCorrection(proj51, 'usb');
const corrGuard = reviewCorrection(proj51, 'guard');
const attrAudit = corrAuto.attributeAudit;

const legacyItems = {
  item1_51TwoWarningsAndErc: {
    status: 'verified_readonly_open_manual_review',
    localErrors: errors51.length,
    localWarningsCount: warnings51.length,
    localInfosCount: infos51.length,
    localWarnings: warnings51.map((w) => ({ code: w.code, title: w.title, affectedNets: w.affectedNets ?? [], affectedDesignators: w.affectedDesignators ?? [] })),
    officialDrc: proj51.capture?.officialDrc?.total ?? null,
    officialRatlines: proj51.capture?.officialRatlines ?? null,
    officialErcErrors: proj51.capture?.schematicCheck?.errors ?? null,
    officialErcWarnings: proj51.capture?.schematicCheck?.warnings ?? null,
    officialErcRules: (proj51.capture?.schematicCheck?.violations ?? []).map((v) => ({ rule: v.rule, count: v.primitives?.length ?? 0 })),
    note: '51 保持只读未改板，当前 2 条本地警告（MFG-GATE-01、SI-DIFF-SKEW-01）与 1 条原理图 ATTRMATCHCODE 警告均需人工确认后方可处置，不自动放行。',
  },
  item2_usbSkewAndStubs: {
    status: 'verified_readonly_no_stubfree_single_layer_solution',
    beforeBranches: corrAuto.usb?.before ?? [],
    afterBranches: corrAuto.usb?.after ?? [],
    autoModeTrackChanges: corrAuto.changes.length,
    autoModeRejectUsb: corrAuto.rejectUsb,
    usbModeRejectUsb: corrUsb.rejectUsb,
    usbBottleneckReason: corrAuto.usb?.bottleneckReason ?? corrUsb.usb?.bottleneckReason ?? null,
    issues: corrUsb.issues,
    note: 'M2.1 已禁止产出 <0.54mm 碎线段；51 单层局部布线空间无满足无碎段与等长约束的合格解，自动模式保持原走线（0 改线、0 新增碎段）。',
  },
  item3_13GuardViasActualGndCopper: {
    status: 'blocked_no_filled_copper_polygon_api_and_51_readonly',
    candidateViaCount: corrGuard.added.length,
    guardAudit: corrGuard.guardAudit,
    note: '13 个 X1 护地过孔仅核实顶层 GND 护线与底层矩形铺铜外框（POUR1/POUR2），filledCopperVerified=false；客户端只读快照未提供裁切后填充铜皮几何，且 51 严禁写入，故仅停留在预览草稿，禁止宣称已核实底层实际 GND 铜皮连通。',
  },
  item4_bomAndAttributeConflicts: {
    status: 'verified_readonly_pending_engineer_choice',
    autoReplaceAllowed: attrAudit.autoReplaceAllowed,
    totalConflictedDesignators: attrAudit.items.length,
    missingLcscDesignators: attrAudit.missingLcscDesignators,
    footprintConflictDesignators: attrAudit.footprintConflictDesignators,
    valueConflictDesignators: attrAudit.valueConflictDesignators,
    items: attrAudit.items.map((it) => ({
      designator: it.designator,
      issueTypes: it.issueTypes,
      fieldsPendingEngineerChoice: it.fieldsPendingEngineerChoice,
      schematicLcscPart: it.rawEvidence.schematicLcscPart ?? null,
      schematicFootprint: it.rawEvidence.schematicFootprint ?? null,
      pcbPackage: it.rawEvidence.pcbPackage ?? null,
    })),
    note: '已逐项列明 9 个冲突器件原始证据，严格禁止自动替换器件，待工程师人工抉择设计意图。',
  },
  item5_schematicTransactionAndFullBoardSync: {
    status: 'blocked_client_api_lacks_schematic_project_transactions',
    pcbCommandGroupSupported: true,
    schematicCommandGroupSupported: false,
    projectAtomicTransactionSupported: false,
    clientVersionVerified: 'V4.1.140',
    note: '嘉立创 EDA 专业版 V4.1.140 仅支持 PCB 文档级 beginCommandGroup/commitCommandGroup/undoLastCommandGroup，原理图级与工程级事务不支持，按硬门禁停止在只读预览，不执行整板自动写回。',
  },
  item6_r04CandidateLiveWriteback: {
    status: authorizedWritableSession ? 'ready' : 'blocked_no_authorized_non51_live_session',
    liveSessions: liveSessions.map((s) => ({ sessionId: s.sessionId, title: s.title, status: s.status })),
    liveSessionError,
    pb14ExistingCycleAudit: {
      receiptPath: '.cache/live-write-test/live-write-cycle-receipt.json',
      drcTotalTrajectory: '1 -> 1 -> 1',
      exactSamePreexistingDrcViolation,
      preexistingViolation: pb14Readbacks['dikuoxing-baseline.json'].officialDrcViolations[0] ?? null,
      wholeBoardPassed: false,
      newDrcIntroducedByPb14Write: 0,
      note: 'PB14 线宽改写（0.254→0.2032→0.254mm）经命令组提交与撤销复读 100% 还原，且前后三次官方 DRC 均为同一处既有顶层铺铜间距违规（Safe Spacing / Copper_copperRegion @ (29.7436, 14.9310)），0 新增问题；但该板官方 DRC 状态仍为 failed，严禁报零或推断整板通过。',
    },
    blockerReason: authorizedWritableSession
      ? null
      : '当前客户端仅在线打开了严格只读的「51单片机最小系统_copy」，未打开已授权独立测试副本（如「地阔星_copy」），严禁触碰 51 或自行启停客户端，故 R04 候选（如地阔星 cluster_2）实机写回与撤销复读记为阻塞待开独立副本后执行。',
  },
};

const formalShaAfter = sha256File(FORMAL_LIB);
assert.equal(formalShaAfter, formalShaBefore, 'Formal library was unexpectedly modified!');

const report = {
  auditedAt: new Date().toISOString(),
  formalLibraryUnchanged: true,
  formalLibrarySha256: formalShaAfter,
  clientWritten: false,
  pb14Readbacks,
  legacyItems,
};

const outPath = path.join(OUT_DIR, 'r08-legacy-and-live-audit.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify(
    {
      auditedAt: report.auditedAt,
      formalLibraryUnchanged: report.formalLibraryUnchanged,
      liveSessions: legacyItems.item6_r04CandidateLiveWriteback.liveSessions,
      pb14ExactSamePreexistingDrcViolation: exactSamePreexistingDrcViolation,
      pb14PreexistingViolation: legacyItems.item6_r04CandidateLiveWriteback.pb14ExistingCycleAudit.preexistingViolation,
      itemStatuses: Object.fromEntries(Object.entries(legacyItems).map(([k, v]) => [k, v.status])),
      reportPath: outPath,
    },
    null,
    2
  )
);

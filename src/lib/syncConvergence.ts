/**
 * Post-sync transactional & multi-round DRC convergence loop.
 *
 * After `sync-project` writes Schematic + PCB into EasyEDA Pro (or when
 * triggered standalone via `/api/cli/optimize-loop`), this module runs a closed loop:
 *  0. Inspect live EasyEDA Pro board state (DRC violations, ratlines, pad collisions,
 *     USB/edge connector alignment, copper lines/vias/pours, quality score).
 *  1. Apply gate-approved project repairs (track width, pour creation, etc.).
 *  2. Independently re-read the board after the approved repairs. Never rip up or reroute.
 */
import { gateWrite } from '../domain/capabilities.ts';
import { runCoDesignAuditWithReport } from './edaAnalyzer.ts';
import { LCEDA_CAPTURE_SCRIPT, buildProjectFromCapture, type RawLiveCapture } from './lcedaLiveCapture.ts';
import { buildTransactionalEditScript, type LiveEditOp } from './lcedaApply.ts';
import { invokeScript } from './lcedaExecutor.ts';
import {
  proposeRepairForFinding,
  type RepairIntent,
  type RepairIntentKind,
} from './officialRepair.ts';
import type {
  ConvergenceRoundReport,
  ConvergenceViolationDetail,
  CustomSkillProfile,
  EdaProject,
  LiveOptimizationReport,
} from '../types/eda.ts';

export interface DrcViolationItem {
  category: string;
  message: string;
  layer?: string;
}

export interface ConvergenceGatedRepair {
  findingCode: string;
  capability: string;
  intent: RepairIntent;
  reason: string;
}

export interface PostSyncConvergencePlan {
  beforeDrcCount: number | null;
  drcViolations: DrcViolationItem[];
  auditSummary: { errors: number; warnings: number; findingsCount: number };
  safeRepairIntents: RepairIntent[];
  manualReviewIntents: ConvergenceGatedRepair[];
}

export interface LiveBoardInspection {
  documentId?: string;
  ok: boolean;
  boardName?: string;
  officialDrcCount: number;
  ratTotal: number;
  copperLineCount: number;
  viaCount: number;
  pourCount: number;
  overlapCount: number;
  edgeMisalignedCount: number;
  outOfBoardCount: number;
  qualityScore: number;
  drcByType: Record<string, number>;
  drcViolations: DrcViolationItem[];
  detailedViolations: ConvergenceViolationDetail[];
  outlineBounds?: { minX: number; maxX: number; minY: number; maxY: number } | null;
  error?: string;
}

export interface AutoConvergenceResult {
  ok: boolean;
  converged: boolean;
  perfect: boolean;
  beforeDrcCount: number;
  afterDrcCount: number;
  beforeRatlines: number;
  afterRatlines: number;
  qualityScore: number;
  appliedRepairs: Array<{
    kind: RepairIntentKind;
    target: string;
    ok: boolean;
    error?: string;
  }>;
  manualReviewIntents: ConvergenceGatedRepair[];
  remainingViolations: DrcViolationItem[];
  drcByType: Record<string, number>;
  rounds: ConvergenceRoundReport[];
  stopReason: 'perfect' | 'stagnated' | 'max_rounds' | 'no_action';
  report: LiveOptimizationReport;
}

const CAPABILITY_BY_REPAIR_KIND: Record<RepairIntentKind, string> = {
  setTrackWidth: 'pcb.write.track_width',
  createPour: 'pcb.write.pour_create',
  deletePour: 'pcb.write.pour_delete',
  rebuildPour: 'pcb.write.pour_rebuild',
  moveComponent: 'component.modify',
  setComponentValue: 'schematic.write',
  setPinNoConnect: 'schematic.write',
  addDecouplingCap: 'schematic.write',
  addTypeCCcResistors: 'schematic.write',
  setViaSize: 'pcb.write.via_size',
  importChanges: 'pcb.write.import_changes',
  clearRouting: 'pcb.write.clear_routing',
  saveOnly: 'document.save',
};

const LIVE_BOARD_INSPECT_SCRIPT = `return (async () => {
const __arr = (v) => Array.isArray(v) ? v : [];
const __num = (v, fb = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const __pick = (o, m, p, fb) => {
  if (!o) return fb;
  if (typeof o[m] === 'function') { try { return o[m](); } catch {} }
  return o[p] !== undefined ? o[p] : fb;
};
const __safe = async (fn, fb) => { try { return await fn(); } catch { return fb; } };

const curDoc = await __safe(() => (eda.dmt_SelectControl && eda.dmt_SelectControl.getCurrentDocumentInfo ? eda.dmt_SelectControl.getCurrentDocumentInfo() : null), null);
if (!curDoc || curDoc.documentType !== 3 || !curDoc.uuid) throw Error('请激活目标 PCB 图页');
const boardName = curDoc && curDoc.name ? String(curDoc.name) : undefined;

const drcRes = await __safe(() => eda.pcb_Drc.check(true, false, true), null);
let checkSum = 0;
if (Array.isArray(drcRes)) {
  for (const cat of drcRes) checkSum += Number(cat && cat.count) || 0;
}
const rawDetailed = await __safe(
  () => (eda.pcb_Drc && typeof eda.pcb_Drc.checkDetailed === 'function' ? eda.pcb_Drc.checkDetailed() : null),
  null
);
const detailedList = Array.isArray(rawDetailed)
  ? rawDetailed
  : (rawDetailed?.violations ?? rawDetailed?.items ?? []);
const summaryOk = Array.isArray(drcRes) && drcRes.every(c => Number.isSafeInteger(c?.count) && c.count >= 0);
const detailOk = Array.isArray(rawDetailed) || Array.isArray(rawDetailed?.violations) || Array.isArray(rawDetailed?.items);
if (!summaryOk || !detailOk) throw Error('官方 DRC 结果不完整');
const officialDrcCount = Math.max(checkSum, detailedList.length, rawDetailed?.totalCount ?? 0);
if (!Number.isSafeInteger(officialDrcCount)) throw Error('DRC 计数无效');

const drcByType = {};
const detailedViolations = [];
const drcViolations = [];
for (const v of detailedList) {
  const errType = String((v && (v.errorType || v.category || v.type)) || 'DRC');
  const ruleName = String((v && v.ruleName) || '');
  const key = ruleName ? (errType + ':' + ruleName) : errType;
  drcByType[key] = (drcByType[key] || 0) + 1;
  const msg = String((v && (v.explanation || v.message || v.description || v.error || v.ruleName)) || JSON.stringify(v)).slice(0, 180);
  const layerStr = Array.isArray(v && v.layerIds) && v.layerIds.length ? v.layerIds.join(',') : (v && v.layer != null ? String(v.layer) : undefined);
  if (detailedViolations.length < 40) {
    detailedViolations.push({
      errorType: errType,
      ruleName,
      message: msg,
      obj1: v && v.obj1 ? String(v.obj1) : undefined,
      obj1Type: v && v.obj1Type ? String(v.obj1Type) : undefined,
      obj2: v && v.obj2 ? String(v.obj2) : undefined,
      obj2Type: v && v.obj2Type ? String(v.obj2Type) : undefined,
      layer: layerStr,
      position: v && v.position && Number.isFinite(Number(v.position.x)) && Number.isFinite(Number(v.position.y))
        ? { x: Math.round(Number(v.position.x) * 100) / 100, y: Math.round(Number(v.position.y) * 100) / 100 }
        : undefined,
      clearance: v && v.clearance !== undefined ? Number(v.clearance) : undefined,
    });
  }
  if (drcViolations.length < 25) {
    drcViolations.push({ category: key, message: msg, layer: layerStr });
  }
}

const ratObj = await __safe(() => (eda.pcb_Document && eda.pcb_Document.getRatlines ? eda.pcb_Document.getRatlines() : null), null);
if (!Number.isSafeInteger(ratObj?.total) || ratObj.total < 0) throw Error('飞线计数不可用');
const ratTotal = ratObj.total;

const allLines = eda.pcb_PrimitiveLine ? __arr(await __safe(() => eda.pcb_PrimitiveLine.getAll(), [])) : [];
let copperLineCount = 0;
let oMinX = Infinity, oMaxX = -Infinity, oMinY = Infinity, oMaxY = -Infinity;
for (const ln of allLines) {
  const ly = Number(__pick(ln, 'getState_Layer', 'layer', 0));
  if (ly === 1 || ly === 2) copperLineCount += 1;
  else if (ly === 11) {
    for (const k of [['getState_StartX', 'startX'], ['getState_EndX', 'endX']]) {
      const x = __num(__pick(ln, k[0], k[1], NaN));
      if (Number.isFinite(x)) { if (x < oMinX) oMinX = x; if (x > oMaxX) oMaxX = x; }
    }
    for (const k of [['getState_StartY', 'startY'], ['getState_EndY', 'endY']]) {
      const y = __num(__pick(ln, k[0], k[1], NaN));
      if (Number.isFinite(y)) { if (y < oMinY) oMinY = y; if (y > oMaxY) oMaxY = y; }
    }
  }
}
const allPolylines = eda.pcb_PrimitivePolyline ? __arr(await __safe(() => eda.pcb_PrimitivePolyline.getAll(), [])) : [];
for (const pl of allPolylines) {
  const ly = Number(__pick(pl, 'getState_Layer', 'layer', 0));
  if (ly === 11) {
    const poly = __pick(pl, 'getState_Polygon', 'polygon', null);
    const pts = poly && Array.isArray(poly.polygon) ? poly.polygon : [];
    let i = 0;
    while (i + 1 < pts.length) {
      if (typeof pts[i] === 'string' || !Number.isFinite(Number(pts[i]))) { i += 1; continue; }
      if (typeof pts[i + 1] === 'string' || !Number.isFinite(Number(pts[i + 1]))) { i += 1; continue; }
      const x = Number(pts[i]), y = Number(pts[i + 1]);
      i += 2;
      if (x < oMinX) oMinX = x; if (x > oMaxX) oMaxX = x;
      if (y < oMinY) oMinY = y; if (y > oMaxY) oMaxY = y;
    }
  }
}
const outlineBounds = Number.isFinite(oMinX) && Number.isFinite(oMaxX) && Number.isFinite(oMinY) && Number.isFinite(oMaxY)
  ? { minX: oMinX, maxX: oMaxX, minY: oMinY, maxY: oMaxY }
  : null;

const allVias = eda.pcb_PrimitiveVia ? __arr(await __safe(() => eda.pcb_PrimitiveVia.getAll(), [])) : [];
const allPours = eda.pcb_PrimitivePour ? __arr(await __safe(() => eda.pcb_PrimitivePour.getAll(), [])) : [];

// Check pad-level overlaps across different footprints & USB edge orientation
const comps = eda.pcb_PrimitiveComponent ? __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAll(), [])) : [];
const compPadSets = [];
let edgeMisalignedCount = 0;
let outOfBoardCount = 0;
for (const pc of comps) {
  const pid = __pick(pc, 'getState_PrimitiveId', 'primitiveId', null);
  if (!pid) continue;
  const cx = __num(__pick(pc, 'getState_X', 'x', NaN));
  const cy = __num(__pick(pc, 'getState_Y', 'y', NaN));
  const des = String(__pick(pc, 'getState_Designator', 'designator', '')).trim().toUpperCase();
  const nm = String(__pick(pc, 'getState_Name', 'name', '')).trim().toUpperCase();
  const pads = eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId
    ? __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid), []))
    : [];
  const pts = [];
  let sigX = 0, sigY = 0, sigCnt = 0, hasUsbPad = false;
  for (const rp of pads) {
    const rx = __num(__pick(rp, 'getState_X', 'x', NaN));
    const ry = __num(__pick(rp, 'getState_Y', 'y', NaN));
    const pn = String(__pick(rp, 'getState_PadNumber', 'padNumber', '')).trim().toUpperCase();
    const nt = String(__pick(rp, 'getState_Net', 'net', '')).trim().toUpperCase();
    if (pn === 'A4B9' || pn === 'A1B12' || nt === 'CC1' || nt === 'CC2' || nt === 'VBUS_5V') hasUsbPad = true;
    if (Number.isFinite(rx) && Number.isFinite(ry)) {
      pts.push({ x: rx, y: ry });
      if (/^[AB]\\d/.test(pn) || /^(VBUS|VBUS_5V|CC1|CC2|USB_DP|USB_DM|DP|DM)$/.test(nt)) {
        sigX += rx; sigY += ry; sigCnt += 1;
      }
    }
  }
  compPadSets.push(pts);
  if (outlineBounds && Number.isFinite(cx) && Number.isFinite(cy)) {
    if (cx < outlineBounds.minX + 35 || cx > outlineBounds.maxX - 35 || cy < outlineBounds.minY + 35 || cy > outlineBounds.maxY - 35) {
      outOfBoardCount += 1;
    }
  }
  if (outlineBounds && Number.isFinite(cx) && Number.isFinite(cy) && (/(USB|TYPE-?C)/.test(des + ' ' + nm) || (hasUsbPad && sigCnt >= 4))) {
    const dx = sigCnt > 0 ? sigX / sigCnt - cx : 0;
    const dy = sigCnt > 0 ? sigY / sigCnt - cy : 0;
    const dL = cx - outlineBounds.minX;
    const dR = outlineBounds.maxX - cx;
    const dB = cy - outlineBounds.minY;
    const dT = outlineBounds.maxY - cy;
    const edge = dL <= Math.min(dR, dB, dT) + 200 ? 'left' : dR <= Math.min(dB, dT) ? 'right' : (dT <= dB ? 'top' : 'bottom');
    const dirOk = edge === 'left' ? (dx > 15 && Math.abs(dx) >= Math.abs(dy))
      : edge === 'right' ? (dx < -15 && Math.abs(dx) >= Math.abs(dy))
      : edge === 'top' ? (dy < -15 && Math.abs(dy) >= Math.abs(dx))
      : (dy > 15 && Math.abs(dy) >= Math.abs(dx));
    if (!dirOk) edgeMisalignedCount += 1;
  }
}
let overlapCount = 0;
for (let i = 0; i < compPadSets.length; i++) {
  for (let j = i + 1; j < compPadSets.length; j++) {
    let hit = false;
    for (const a of compPadSets[i]) {
      for (const b of compPadSets[j]) {
        if (Math.abs(a.x - b.x) < 24 && Math.abs(a.y - b.y) < 24) { hit = true; break; }
      }
      if (hit) break;
    }
    if (hit) overlapCount += 1;
  }
}

if (!outlineBounds || outlineBounds.maxX <= outlineBounds.minX || outlineBounds.maxY <= outlineBounds.minY ||
    !comps.length || compPadSets.length !== comps.length || compPadSets.some(p => !p.length))
  throw Error('板框、器件或焊盘复读不完整');
if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== curDoc.uuid) throw Error('读取期间图页已切换');
const documentId = curDoc.uuid;
const qualityScore = Math.max(0, Math.round(100 - officialDrcCount * 6 - ratTotal * 4 - overlapCount * 10 - edgeMisalignedCount * 15 - outOfBoardCount * 8));
return {
  ok: true,
  documentId,
  boardName,
  officialDrcCount,
  ratTotal,
  copperLineCount,
  viaCount: allVias.length,
  pourCount: allPours.length,
  overlapCount,
  edgeMisalignedCount,
  outOfBoardCount,
  qualityScore,
  drcByType,
  drcViolations,
  detailedViolations,
  outlineBounds,
};
})();`;

export async function inspectLiveBoardState(sessionId?: string): Promise<LiveBoardInspection> {
  try {
    const out = await invokeScript(LIVE_BOARD_INSPECT_SCRIPT, {
      sessionId,
      timeoutMs: 60_000,
      mutating: false,
    });
    const v = out.value as Partial<LiveBoardInspection> | undefined;
    if (!out.ok || v?.ok !== true || !v.documentId || !v.outlineBounds ||
      ![v.officialDrcCount,v.ratTotal,v.overlapCount,v.edgeMisalignedCount,v.outOfBoardCount,
        v.copperLineCount,v.viaCount,v.pourCount,v.qualityScore].every(n => Number.isSafeInteger(n) && n! >= 0) ||
      !Array.isArray(v.drcViolations) || !Array.isArray(v.detailedViolations))
      throw new Error(out.error?.message || '客户端复读证据不完整');
    return v as LiveBoardInspection;
  } catch (err) {
    // Never represent unavailable readings as zero in API output.
    throw new Error(err instanceof Error ? err.message : '读取 PCB 失败');
  }
}

export function buildPostSyncConvergencePlan(
  project: EdaProject,
  syncValue: Record<string, unknown>,
  customSkill?: CustomSkillProfile | null
): PostSyncConvergencePlan {
  const count = syncValue.officialDrcCount;
  const beforeDrcCount = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null;
  const rawViolations = Array.isArray(syncValue.drcViolations)
    ? (syncValue.drcViolations as DrcViolationItem[])
    : [];

  const bundle = runCoDesignAuditWithReport(project, 'post-sync', customSkill);
  const safeRepairIntents: RepairIntent[] = [];
  const manualReviewIntents: ConvergenceGatedRepair[] = [];
  const seenKeys = new Set<string>();

  for (const finding of bundle.findings) {
    const proposal = proposeRepairForFinding(finding, project);
    if (!proposal.autoApplicable || !proposal.intents.length) continue;

    for (const intent of proposal.intents) {
      const dedupeKey = [
        intent.kind,
        (intent.nets || []).join(','),
        intent.net || '',
        intent.layer ?? '',
        intent.designator || '',
      ].join('::');
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const cap = CAPABILITY_BY_REPAIR_KIND[intent.kind] || 'pcb.write.unknown';
      const gate = gateWrite('lceda', cap);
      if (gate.allowed && !gate.requiresApproval && (intent.kind === 'setTrackWidth' || intent.kind === 'createPour')) {
        safeRepairIntents.push(intent);
      } else {
        manualReviewIntents.push({
          findingCode: finding.code,
          capability: cap,
          intent,
          reason: gate.allowed && !gate.requiresApproval ? '此类变更需要人工复核' : gate.reason,
        });
      }
    }
  }

  return {
    beforeDrcCount,
    drcViolations: rawViolations.slice(0, 25),
    auditSummary: {
      errors: bundle.findings.filter((f) => f.severity === 'error').length,
      warnings: bundle.findings.filter((f) => f.severity === 'warning').length,
      findingsCount: bundle.findings.length,
    },
    safeRepairIntents,
    manualReviewIntents,
  };
}

function isPerfectBoard(s: LiveBoardInspection): boolean {
  return (
    s.ok &&
    s.officialDrcCount === 0 &&
    s.ratTotal === 0 &&
    s.overlapCount === 0 &&
    s.edgeMisalignedCount === 0 &&
    s.outOfBoardCount === 0
  );
}

export async function runAutoConvergenceLoop(opts: {
  project?: EdaProject | null;
  syncValue?: Record<string, unknown>;
  sessionId?: string;
  customSkill?: CustomSkillProfile | null;
  maxRounds?: number;
}): Promise<AutoConvergenceResult> {
  let plan: PostSyncConvergencePlan | undefined;
  const appliedRepairs: AutoConvergenceResult['appliedRepairs'] = [];
  const rounds: ConvergenceRoundReport[] = [];

  // Baseline live inspection (Round 0)
  let current = await inspectLiveBoardState(opts.sessionId);
  const documentId = current.documentId;
  const expectedDocument = opts.syncValue?.pcbUuid || opts.project?.capture?.pcbDocumentId;
  if (expectedDocument && expectedDocument !== documentId) throw Error('当前 PCB 与同步目标不一致');
  const baselineDrc = current.officialDrcCount;
  const baselineRat = current.ok ? current.ratTotal : 0;

  if (isPerfectBoard(current)) {
    const report: LiveOptimizationReport = {
      id: `opt-${Date.now()}`,
      boardName: current.boardName,
      converged: true,
      perfect: true,
      beforeDrcCount: baselineDrc,
      afterDrcCount: 0,
      beforeRatlines: baselineRat,
      afterRatlines: 0,
      qualityScore: current.qualityScore,
      rounds: [],
      remainingViolations: [],
      drcByType: {},
      stopReason: 'perfect',
    };
    return {
      ok: true,
      converged: true,
      perfect: true,
      beforeDrcCount: baselineDrc,
      afterDrcCount: 0,
      beforeRatlines: baselineRat,
      afterRatlines: 0,
      qualityScore: current.qualityScore,
      appliedRepairs,
      manualReviewIntents: plan?.manualReviewIntents ?? [],
      remainingViolations: [],
      drcByType: {},
      rounds: [],
      stopReason: 'perfect',
      report,
    };
  }

  let stopReason: LiveOptimizationReport['stopReason'] = 'no_action';
  const limit = Math.min(8, Math.max(1, Math.floor(opts.maxRounds ?? 4)));
  for (let round = 1; round <= limit && opts.project; round++) {
    const capture = await invokeScript(LCEDA_CAPTURE_SCRIPT, { sessionId: opts.sessionId, mutating: false, timeoutMs: 180000 });
    const raw = capture.value as RawLiveCapture | undefined;
    if (!capture.ok || !raw?.pcb?.sameDocumentConfirmed || raw.pcb.documentUuid !== documentId)
      throw Error('无法复核目标 PCB，已停止优化');
    const fresh = buildProjectFromCapture(raw).project;
    plan = buildPostSyncConvergencePlan(fresh, { ...current }, opts.customSkill);
    if (!plan.safeRepairIntents.length) { stopReason = 'no_action'; break; }
    const t0 = Date.now();
    const roundBeforeDrc = current.officialDrcCount;
    const roundBeforeRat = current.ratTotal;
    const roundActions: string[] = [];

    for (const intent of plan.safeRepairIntents.slice(0, 6)) {
      const targetLabel = intent.net || (intent.nets || []).join(',');
      const nets = [...new Set(intent.nets?.length ? intent.nets : intent.net ? [intent.net] : [])];
      if (!nets.length || intent.ids?.length) continue;
      const ops: LiveEditOp[] = [];
      for (const net of nets) {
        if (intent.kind === 'setTrackWidth' && intent.toWidthMm && intent.toWidthMm > 0)
          ops.push({ kind:'setTrackWidth', net, toWidthMm:intent.toWidthMm, fromWidthMm:intent.fromWidthMm });
        if (intent.kind === 'createPour' && intent.layer)
          ops.push({ kind:'createPour', net, layer:intent.layer, insetMm:intent.insetMm });
      }
      if (!ops.length) continue;
      const guard = 'if ((await eda.dmt_SelectControl.getCurrentDocumentInfo()).uuid !== ' + JSON.stringify(documentId) + ') throw Error("目标 PCB 已切换");\n';
      const res = await invokeScript(guard + buildTransactionalEditScript(ops), {
        sessionId: opts.sessionId, timeoutMs: 120_000, mutating: true,
      });
      const val = res.value as { committed?: boolean; rolledBack?: boolean; failed?: unknown[]; applied?: unknown[] } | undefined;
      const ok = res.ok && val?.committed === true && !val.rolledBack && val.failed?.length === 0 && val.applied?.length === ops.length;
      appliedRepairs.push({
        kind: intent.kind,
        target: targetLabel,
        ok,
        error: res.error?.message,
      });
      if (!ok) throw Error(res.error?.message || '无法确认事务提交，已停止优化');
      if (ok) roundActions.push(`安全修复 ${intent.kind}(${targetLabel})`);
    }

    const strategy = 'width_and_pour';

    // Independent read-only inspection after this round (Trap #7)
    const nextState = await inspectLiveBoardState(opts.sessionId);
    if (nextState.documentId !== documentId) throw Error('复读目标已切换，需人工核验');
    const afterDrc = nextState.ok ? nextState.officialDrcCount : roundBeforeDrc;
    const afterRat = nextState.ok ? nextState.ratTotal : roundBeforeRat;
    const improved = nextState.ok && afterDrc <= roundBeforeDrc && afterRat <= roundBeforeRat &&
      nextState.overlapCount <= current.overlapCount && nextState.edgeMisalignedCount <= current.edgeMisalignedCount &&
      nextState.outOfBoardCount <= current.outOfBoardCount && (
      afterDrc < roundBeforeDrc ||
      afterRat < roundBeforeRat ||
      nextState.overlapCount < current.overlapCount ||
      nextState.edgeMisalignedCount < current.edgeMisalignedCount ||
      nextState.outOfBoardCount < current.outOfBoardCount);

    rounds.push({
      round,
      strategy,
      beforeDrc: roundBeforeDrc,
      afterDrc,
      beforeRatlines: roundBeforeRat,
      afterRatlines: afterRat,
      actions: roundActions.length ? roundActions : ['本轮无新增可执行的编辑器变更'],
      improved,
      drcByType: nextState.ok ? nextState.drcByType : current.drcByType,
      durationMs: Date.now() - t0,
    });

    if (!nextState.ok) roundActions.push('复读失败，请手动核对当前工程');
    current = nextState;

    if (isPerfectBoard(current)) { stopReason = 'perfect'; break; }
    if (!roundActions.length || !improved) { stopReason = roundActions.length ? 'stagnated' : 'no_action'; break; }
    stopReason = 'max_rounds';
  }

  const perfect = isPerfectBoard(current);
  const converged = current.ok ? current.officialDrcCount === 0 && current.ratTotal === 0 : false;
  const report: LiveOptimizationReport = {
    id: `opt-${Date.now()}`,
    boardName: current.boardName,
    converged,
    perfect,
    beforeDrcCount: baselineDrc,
    afterDrcCount: current.officialDrcCount,
    beforeRatlines: baselineRat,
    afterRatlines: current.ratTotal,
    qualityScore: current.qualityScore,
    rounds,
    remainingViolations: current.detailedViolations,
    drcByType: current.drcByType,
    stopReason,
  };

  return {
    ok: current.ok,
    converged,
    perfect,
    beforeDrcCount: baselineDrc,
    afterDrcCount: current.officialDrcCount,
    beforeRatlines: baselineRat,
    afterRatlines: current.ratTotal,
    qualityScore: current.qualityScore,
    appliedRepairs,
    manualReviewIntents: plan?.manualReviewIntents ?? [],
    remainingViolations: current.drcViolations,
    drcByType: current.drcByType,
    rounds,
    stopReason,
    report,
  };
}

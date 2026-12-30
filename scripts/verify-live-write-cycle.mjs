// Route A Real Live Transactional Write -> Official DRC/Ratlines/ERC -> Undo -> Independent Re-Capture Verification.
// Strictly pinned to an independent writable test project copy (NEVER 51 / 51_copy).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { invokeScript as invokeEditorScript } from '../src/lib/lcedaExecutor.ts';

const BASE = 'http://127.0.0.1:3105';
const OUT_DIR = path.resolve(process.cwd(), '.cache/live-write-test');
const FORMAL_LIB = path.resolve(process.cwd(), 'data/learned-patterns.json');
const CLOSED_51_SESSION = '0798957e-86b8-48b8-a202-35e5a82f394c';
const TARGET_NET = 'PB14';
const TARGET_WIDTH_MM = 0.2032; // 8 mil (from 10 mil = 0.254 mm; well above minTraceMm = 0.1524 mm)

const formalBefore = crypto.createHash('sha256').update(fs.readFileSync(FORMAL_LIB)).digest('hex');

async function postJson(endpoint, body) {
  const r = await fetch(`${BASE}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await r.json();
  } catch {
    data = null;
  }
  return { status: r.status, data };
}

function summarizeBoard(p) {
  const pb14 = (p.pcb?.tracks ?? []).filter((t) => t.net === TARGET_NET);
  const nonPb14 = (p.pcb?.tracks ?? []).filter((t) => t.net !== TARGET_NET);
  const nonPb14Hash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify(
        nonPb14
          .map((t) => [t.net, t.layer, Number(t.widthMm.toFixed(4)), t.points.map((q) => [Number(q.x.toFixed(3)), Number(q.y.toFixed(3))])])
          .sort()
      )
    )
    .digest('hex')
    .slice(0, 16);
  return {
    name: p.name,
    pcbDocumentId: p.capture?.pcbDocumentId,
    footprints: p.pcb?.footprints?.length ?? 0,
    pads: (p.pcb?.footprints ?? []).reduce((s, f) => s + (f.pads?.length ?? 0), 0),
    tracks: p.pcb?.tracks?.length ?? 0,
    vias: p.pcb?.vias?.length ?? 0,
    pb14Count: pb14.length,
    pb14Widths: [...new Set(pb14.map((t) => Number(t.widthMm.toFixed(4))))].sort(),
    nonPb14Hash,
    officialDrcTotal: p.capture?.officialDrc?.total ?? null,
    officialDrcRanAt: p.capture?.officialDrc?.ranAt ?? null,
    officialRatlines: p.capture?.officialRatlines ?? null,
    ercErrors: p.capture?.schematicCheck?.errors ?? null,
    ercWarnings: p.capture?.schematicCheck?.warnings ?? null,
    ercRanAt: p.capture?.schematicCheck?.ranAt ?? null,
  };
}

// 1. Verify alive session is the independent Dikuoxing copy (NEVER 51)
const sessionsResp = await (await fetch(`${BASE}/api/cli/sessions`)).json();
const alive = (sessionsResp.sessions ?? []).filter((s) => s.status === 'alive');
const target = alive.find((s) => (s.title || '').includes('地阔星') && (s.title || '').includes('copy'));
assert.ok(target, `未找到独立测试会话（地阔星_copy），当前在线会话：${JSON.stringify(alive)}`);
assert.ok(!(target.title || '').includes('51'), '安全拦截：严禁对 51 工程执行写入测试！');

const sid = target.sessionId;
const baseline = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'dikuoxing-baseline.json'), 'utf8'));
const docId = baseline.project.capture.pcbDocumentId;
assert.ok(docId, '基线快照缺少 pcbDocumentId');
const baseSum = summarizeBoard(baseline.project);
assert.equal(baseSum.pb14Count, 3, '基线 PB14 线段数应为 3');
assert.deepEqual(baseSum.pb14Widths, [0.254], '基线 PB14 线宽应为 0.254 mm');

console.log('[1/6] Baseline pinned:', JSON.stringify({ sid, title: target.title, ...baseSum }));

// 2. Rejection guard verification (unapproved, dryRun, wrong doc, closed 51 session, switched-to-schematic tab)
const rejUnapproved = await postJson('/api/live/apply', {
  sessionId: sid,
  expectedDocument: docId,
  approved: false,
  ops: [{ kind: 'setTrackWidth', net: TARGET_NET, toWidthMm: TARGET_WIDTH_MM }],
});
assert.equal(rejUnapproved.status, 403, `未批准写入应返回 403，实际 ${rejUnapproved.status}`);

const rejDryRun = await postJson('/api/live/apply', {
  sessionId: sid,
  expectedDocument: docId,
  approved: true,
  dryRun: true,
  ops: [{ kind: 'setTrackWidth', net: TARGET_NET, toWidthMm: TARGET_WIDTH_MM }],
});
assert.equal(rejDryRun.status, 403, `dryRun=true 应拒绝写板返回 403，实际 ${rejDryRun.status}`);

const rejWrongDoc = await postJson('/api/live/apply', {
  sessionId: sid,
  expectedDocument: 'wrong-pcb-document-uuid-guard-test',
  approved: true,
  ops: [{ kind: 'setTrackWidth', net: TARGET_NET, toWidthMm: TARGET_WIDTH_MM }],
});
assert.equal(rejWrongDoc.status, 409, `错图页 expectedDocument 应返回 409，实际 ${rejWrongDoc.status}`);

const rejClosed51 = await postJson('/api/live/apply', {
  sessionId: CLOSED_51_SESSION,
  expectedDocument: docId,
  approved: true,
  ops: [{ kind: 'setTrackWidth', net: TARGET_NET, toWidthMm: TARGET_WIDTH_MM }],
});
assert.equal(rejClosed51.status, 409, `已关闭 51 会话应返回 409，实际 ${rejClosed51.status}`);

// Explicitly test active-tab-is-schematic guard (switch to schematic page -> write MUST return 409!)
const schPageId = baseline.project.capture.schematicCheck?.pageId;
let rejSwitchedTabStatus = null;
if (schPageId) {
  await invokeEditorScript(
    `const t = await eda.dmt_EditorControl.openDocument('${schPageId}'); try { await eda.dmt_EditorControl.waitForDocumentReady(t || '${schPageId}', 15000); } catch (e) {} return true;`,
    { sessionId: sid, mutating: false, timeoutMs: 25_000 }
  );
  const rejSwitched = await postJson('/api/live/apply', {
    sessionId: sid,
    expectedDocument: docId,
    approved: true,
    ops: [{ kind: 'setTrackWidth', net: TARGET_NET, toWidthMm: TARGET_WIDTH_MM }],
  });
  assert.equal(rejSwitched.status, 409, `切换至原理图页后写入应返回 409，实际 ${rejSwitched.status}`);
  rejSwitchedTabStatus = rejSwitched.status;
}

console.log('[2/6] All 5 rejection guards passed:', {
  unapproved: rejUnapproved.status,
  dryRun: rejDryRun.status,
  wrongDoc: rejWrongDoc.status,
  closed51Session: rejClosed51.status,
  switchedToSchematicTab: rejSwitchedTabStatus,
});

// Focus the pinned target PCB document before approved transactional write
const focusPcb = await invokeEditorScript(
  `const t = await eda.dmt_EditorControl.openDocument('${docId}'); try { await eda.dmt_EditorControl.waitForDocumentReady(t || '${docId}', 20000); } catch (e) {} const info = await eda.dmt_SelectControl.getCurrentDocumentInfo(); return info;`,
  { sessionId: sid, mutating: false, timeoutMs: 30_000 }
);
assert.ok(focusPcb.ok && focusPcb.value?.uuid === docId && focusPcb.value?.documentType === 3, `未能切回目标 PCB 图页: ${JSON.stringify(focusPcb)}`);

// 3. Approved transactional write via /api/live/apply (with automatic recapture)
const writeRes = await postJson('/api/live/apply', {
  sessionId: sid,
  expectedDocument: docId,
  approved: true,
  recap: true,
  ops: [{ kind: 'setTrackWidth', net: TARGET_NET, toWidthMm: TARGET_WIDTH_MM }],
});
fs.writeFileSync(path.join(OUT_DIR, 'dikuoxing-after-write.json'), JSON.stringify(writeRes.data, null, 2));
assert.equal(writeRes.status, 200, `批准写入失败: ${writeRes.status} ${JSON.stringify(writeRes.data)}`);
assert.equal(writeRes.data.ok, true, `事务写入未通过: ${JSON.stringify(writeRes.data)}`);
assert.equal(writeRes.data.transactional, true, '必须为事务命令组');
assert.equal(writeRes.data.committed, true, '命令组必须 committed=true');
assert.equal(writeRes.data.rolledBack, false, '不应回滚');
assert.ok(writeRes.data.groupId, '必须返回非空 groupId');
assert.ok(writeRes.data.project, '必须返回提交后的独立复读快照');

const afterWriteSum = summarizeBoard(writeRes.data.project);
assert.equal(afterWriteSum.pb14Count, baseSum.pb14Count, '写入后 PB14 线段数不应变化');
assert.deepEqual(afterWriteSum.pb14Widths, [TARGET_WIDTH_MM], `写入后 PB14 线宽应变为 ${TARGET_WIDTH_MM} mm`);
assert.equal(afterWriteSum.nonPb14Hash, baseSum.nonPb14Hash, '写入后非目标网络走线必须逐字节不变');
assert.equal(afterWriteSum.footprints, baseSum.footprints);
assert.equal(afterWriteSum.pads, baseSum.pads);
assert.equal(afterWriteSum.tracks, baseSum.tracks);
assert.equal(afterWriteSum.vias, baseSum.vias);
assert.equal(afterWriteSum.officialRatlines, 0, '写入后官方飞线应保持 0');
assert.equal(afterWriteSum.officialDrcTotal, baseSum.officialDrcTotal, '写入后官方 DRC 违规数不应增加');

console.log('[3/6] Transactional write + recapture verified:', JSON.stringify({
  groupId: writeRes.data.groupId,
  committed: writeRes.data.committed,
  applied: writeRes.data.applied,
  afterWrite: afterWriteSum,
}));

// 4. Re-focus PCB document (in case recapture opened schematic for ERC), then Undo the exact committed command group
const undoScript = `
const tab = await eda.dmt_EditorControl.openDocument('${docId}');
try { await eda.dmt_EditorControl.waitForDocumentReady(tab || '${docId}', 20000); } catch (e) {}
const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!doc || doc.documentType !== 3 || doc.uuid !== '${docId}') {
  throw new Error('撤销前图页校验失败：当前图页与锁定目标不一致');
}
const undone = await eda.pcb_Document.undoLastCommandGroup();
return { undone, docUuid: doc.uuid };
`;
const undoRes = await invokeEditorScript(undoScript, { sessionId: sid, mutating: true, timeoutMs: 45_000 });
assert.ok(undoRes.ok, `撤销失败: ${JSON.stringify(undoRes)}`);
console.log('[4/6] Official undoLastCommandGroup executed:', JSON.stringify(undoRes.value));

// 5. Independent re-capture after Undo -> assert 100% restoration to baseline
const recapRes = await postJson('/api/live/capture', { sessionId: sid });
assert.equal(recapRes.status, 200, `撤销后复读失败: ${recapRes.status}`);
assert.equal(recapRes.data.ok, true);
fs.writeFileSync(path.join(OUT_DIR, 'dikuoxing-after-undo.json'), JSON.stringify(recapRes.data, null, 2));

const afterUndoSum = summarizeBoard(recapRes.data.project);
assert.deepEqual(afterUndoSum.pb14Widths, baseSum.pb14Widths, `撤销后 PB14 线宽未恢复为 ${baseSum.pb14Widths}`);
assert.equal(afterUndoSum.nonPb14Hash, baseSum.nonPb14Hash, '撤销后非目标网络走线必须完全一致');
assert.equal(afterUndoSum.footprints, baseSum.footprints);
assert.equal(afterUndoSum.pads, baseSum.pads);
assert.equal(afterUndoSum.tracks, baseSum.tracks);
assert.equal(afterUndoSum.vias, baseSum.vias);
assert.equal(afterUndoSum.officialRatlines, baseSum.officialRatlines);
assert.equal(afterUndoSum.officialDrcTotal, baseSum.officialDrcTotal);
assert.equal(afterUndoSum.ercErrors, baseSum.ercErrors);
console.log('[5/6] Post-undo independent re-capture verified 100% restored:', JSON.stringify(afterUndoSum));

// 6. Verify formal library untouched & ML runtime remains off
const formalAfter = crypto.createHash('sha256').update(fs.readFileSync(FORMAL_LIB)).digest('hex');
assert.equal(formalAfter, formalBefore, '正式学习库被修改！');
const mlModels = await (await fetch(`${BASE}/api/v1/pcb-ml/models`)).json();
assert.equal(mlModels.registry.runtimeMode, 'off', 'ML 运行模式应保持 off');

const finalReceipt = {
  verifiedAt: new Date().toISOString(),
  targetProject: target.title,
  sessionId: sid,
  pcbDocumentId: docId,
  rejectionGuards: {
    unapproved: rejUnapproved.status,
    dryRun: rejDryRun.status,
    wrongDocument: rejWrongDoc.status,
    closed51Session: rejClosed51.status,
    switchedToSchematicTab: rejSwitchedTabStatus,
  },
  transaction: {
    op: { kind: 'setTrackWidth', net: TARGET_NET, fromWidthMm: 0.254, toWidthMm: TARGET_WIDTH_MM },
    transactional: writeRes.data.transactional,
    groupId: writeRes.data.groupId,
    committed: writeRes.data.committed,
    rolledBack: writeRes.data.rolledBack,
  },
  undoResult: undoRes.value,
  baseline: baseSum,
  afterWrite: afterWriteSum,
  afterUndo: afterUndoSum,
  formalLibraryUnchanged: true,
  formalLibrarySha256: formalAfter,
  mlRuntimeMode: mlModels.registry.runtimeMode,
};
fs.writeFileSync(path.join(OUT_DIR, 'live-write-cycle-receipt.json'), JSON.stringify(finalReceipt, null, 2));
console.log('[6/6] ALL ROUTE A LIVE WRITE -> OFFICIAL DRC -> UNDO -> RECAPTURE CHECKS PASSED!');

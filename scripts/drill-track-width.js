// 写操作演练：改一条网络的全部走线线宽 → 复采比对 → 官方撤销 → 再采验证还原。
//
// 首次真机运行（2026-12-10，智慧交通 PCB2 / 网络 XI）结果：
//   8 段 10mil → 16mil（commit=true）→ 撤销 undone=true → 回到 8 段 10mil
//   groupId=apigroup-a0d1cfc11f2c88b8-1796836270876-5；写+验+撤合计 366ms
//
// 用法：改下面的 NET / TARGET_WIDTH，然后
//   lceda-pro invoke --session <id> --ext-uuid eda --code-file scripts/drill-track-width.js
// 安全：只改线宽，不改拓扑；任何异常先 rollbackCommandGroup，再退回不改状态。
const out = {
  phase: 'init', net: 'XI', targetWidth: 16, // ← 改这里 groupId: null,
  before: [], after: [], restored: [],
  committed: false, undone: false,
  sameAfter: false, sameRestored: false,
  timings: {}, notes: [],
};
const t0 = Date.now();
const ms = () => Date.now() - t0;
const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v, fb = '') => (v === undefined || v === null ? fb : String(v));
const arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const pick = (o, fn, prop, fb) => {
  try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
  return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
};

const PCB_UUID = 'a0d1cfc11f2c88b8';
const NET = out.net;

// 网络图元包装对象不一定实现 getState_PrimitiveId；此前实测真实 ID 常在
// globalIndex 字段上。三级 fallback 缺一不可，否则读到 0 段。
const pid = (o) =>
  str(pick(o, 'getState_PrimitiveId', 'primitiveId', '')) ||
  str(pick(o, 'getState_GlobalIndex', 'globalIndex', '')) ||
  str(pick(o, 'getState_Uuid', 'uuid', ''));

// 读取某网络当前所有走线段的 {id, w}
async function readWidths() {
  const prims = arr(await eda.pcb_Net.getAllPrimitivesByNet(NET));
  const ids = prims.map(pid).filter(Boolean);
  const raw = await eda.pcb_PrimitiveLine.get(ids);
  const rows = [];
  for (const l of arr(raw)) {
    const w = num(pick(l, 'getState_LineWidth', 'lineWidth', null));
    if (w === null) continue;
    rows.push({ id: str(pick(l, 'getState_PrimitiveId', 'primitiveId', '')), w });
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return rows;
}
const sig = (rows) => rows.map((r) => r.id + ':' + r.w).join(',');

try {
  out.phase = 'open';
  await eda.dmt_EditorControl.openDocument(PCB_UUID);
  await eda.dmt_EditorControl.waitForDocumentReady(PCB_UUID);

  // ── 1. 基线采集 ────────────────────────────────────────────────
  out.phase = 'baseline';
  out.before = await readWidths();
  out.timings.baseline = ms();
  const bWidths = Array.from(new Set(out.before.map((r) => r.w)));
  if (out.before.length === 0) throw new Error('基线为空：XI 没有读到走线段，已中止（未做任何修改）');
  if (bWidths.length !== 1) throw new Error('基线线宽不一致（' + bWidths.join('/') + '），为控制风险中止');
  const fromWidth = bWidths[0];
  if (fromWidth === out.targetWidth) throw new Error('目标线宽与基线相同（' + fromWidth + '），无需修改');

  // ── 2. 事务内写入 ──────────────────────────────────────────────
  out.phase = 'apply';
  const grp = await eda.pcb_Document.beginCommandGroup('AI 实验：XI 线宽 ' + fromWidth + '→' + out.targetWidth + ' mil');
  out.groupId = str(grp && grp.groupId ? grp.groupId : grp);
  let modified = 0;
  try {
    for (const row of out.before) {
      await eda.pcb_PrimitiveLine.modify(row.id, { lineWidth: out.targetWidth });
      modified++;
    }
  } catch (e) {
    out.notes.push('modify 失败于第 ' + (modified + 1) + ' 段：' + String(e && e.message ? e.message : e));
    const rb = await eda.pcb_Document.rollbackCommandGroup(out.groupId);
    out.notes.push('rollback = ' + rb);
    out.phase = 'rolled-back';
    out.timings.total = ms();
    return out;
  }
  out.committed = await eda.pcb_Document.commitCommandGroup(out.groupId);
  out.timings.apply = ms();
  out.notes.push('已修改 ' + modified + ' 段，commit = ' + out.committed);

  // ── 3. 复采比对（验证写入真的落到了画布） ──────────────────────
  out.phase = 'verify';
  out.after = await readWidths();
  out.timings.verify = ms();
  out.sameAfter =
    out.after.length === out.before.length &&
    out.after.every((r, i) => r.id === out.before[i].id && r.w === out.targetWidth);

  // ── 4. 撤销还原 ───────────────────────────────────────────────
  out.phase = 'undo';
  out.undone = await eda.pcb_Document.undoLastCommandGroup();
  out.timings.undo = ms();
  out.restored = await readWidths();
  out.timings.total = ms();
  out.sameRestored = sig(out.restored) === sig(out.before);

  out.phase = out.sameAfter && out.sameRestored ? 'restored-ok' : 'attention-needed';
  return out;
} catch (e) {
  out.error = String(e && e.message ? e.message : e);
  out.timings.total = ms();
  if (out.phase !== 'rolled-back') out.phase = 'error:' + out.phase;
  return out;
}

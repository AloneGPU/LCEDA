/**
 * Repair planning: turn a finding into (a) a human instruction that names the
 * exact official API call, and (b) an executable script that performs it.
 *
 * Design rules learned the hard way:
 *  - Every write runs inside an official command group, so the user can undo the
 *    whole thing with one Ctrl+Z (`pcb_Document.undoLastCommandGroup`).
 *  - A repair never widens its scope silently: it resolves targets by id first,
 *    then by net, then by width filter — and reports how many objects matched.
 *  - Before/after values are captured so the UI can show a real diff.
 */
import type { AuditFinding, EdaProject } from '../types/eda';

export type RepairIntentKind =
  | 'setTrackWidth'
  | 'setViaSize'
  | 'deletePour'
  | 'createPour'
  | 'rebuildPour'
  | 'moveComponent'
  | 'setComponentValue'
  | 'setPinNoConnect'
  | 'addDecouplingCap'
  | 'addTypeCCcResistors'
  | 'importChanges'
  | 'clearRouting'
  | 'saveOnly';

export interface RepairIntent {
  kind: RepairIntentKind;
  /** Explicit primitive ids — the most precise targeting available. */
  ids?: string[];
  /** Net name(s); when absent the repair applies to `ids` only. */
  nets?: string[];
  /** Designator for component-level edits. */
  designator?: string;
  /** Target pin name/number for schematic pin-level edits. */
  pinName?: string;
  /** Power rail net for addDecouplingCap (default 3V3). */
  powerNet?: string;
  /** Target capacitance/resistance string for schematic component additions. */
  capValue?: string;
  resistorValue?: string;
  /** Target width for setTrackWidth, mm. */
  toWidthMm?: number;
  /** Only touch tracks whose current width is within this tolerance of `fromWidthMm`. */
  fromWidthMm?: number;
  /** Via geometry, mm. */
  drillMm?: number;
  outerMm?: number;
  /** Pour geometry. */
  net?: string;
  layer?: 1 | 2;
  insetMm?: number;
  priority?: number;
  /** Component placement / value. */
  x?: number;
  y?: number;
  value?: string;
  lcscPart?: string;
  /** Free-text reason shown in the command-group name and the UI. */
  reason?: string;
}

export interface RepairStep {
  /** The official call, rendered exactly as the editor will execute it. */
  call: string;
  /** Why this step exists, in Chinese, referencing the finding. */
  rationale: string;
  /** `read` steps never mutate; they only resolve/verify. */
  kind: 'read' | 'write' | 'verify';
  params: Record<string, unknown>;
}

export interface RepairPlan {
  id: string;
  title: string;
  intent: RepairIntent;
  steps: RepairStep[];
  risk: 'low' | 'medium' | 'high';
  mutates: boolean;
  /** Undoable as one unit (every write is inside an official command group). */
  undoable: boolean;
  /** The script to POST to /api/official/execute. */
  script: string;
  /** Plain-language instruction for the user, for the "指导" panel. */
  guidance: string;
  prerequisites: string[];
  /** What the plan refuses to do, and why. */
  limitations: string[];
}

const MIL_PER_MM = 1 / 0.0254;

const strLit = (v: string) => JSON.stringify(String(v));
const numLit = (v: number) => (Number.isFinite(v) ? String(Number(v)) : 'NaN');

/** Editor-side helpers shared by every repair script. */
const PRELUDE = `
const __arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]);
const __num = (v, fb) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const __str = (v) => (v === null || v === undefined ? '' : String(v));
const __pick = (o, fn, prop, fb) => {
  try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
  return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
};
const __pid = (o) => __str(__pick(o, 'getState_PrimitiveId', 'primitiveId', '')) || __str(__pick(o, 'getState_Uuid', 'uuid', ''));
const __report = { plan: null, before: [], after: [], changed: 0, matched: 0, skipped: 0, notes: [], error: null };
`;

/**
 * Executes `body` inside an official command group. If any step throws, the whole
 * group is rolled back — a half-applied repair is worse than none.
 */
function wrapInCommandGroup(name: string, body: string): string {
  return `${PRELUDE}
__report.plan = ${strLit(name)};
let __groupId = null;
try {
  const __grp = await eda.pcb_Document.beginCommandGroup(${strLit(name)});
  __groupId = __grp && __grp.groupId ? __grp.groupId : null;
  if (!__groupId) __report.notes.push('未取得命令组 ID，修改将无法一键撤销');
} catch (e) {
  __report.notes.push('beginCommandGroup 不可用: ' + String(e && e.message ? e.message : e));
}
let __failed = false;
try {
${body}
} catch (e) {
  __failed = true;
  __report.error = String(e && e.message ? e.message : e);
}
if (__groupId) {
  try {
    if (__failed) await eda.pcb_Document.rollbackCommandGroup(__groupId);
    else await eda.pcb_Document.commitCommandGroup(__groupId);
  } catch (e) {
    try {
      if (__failed) await eda.pcb_Document.rollbackCommandGroup();
      else await eda.pcb_Document.commitCommandGroup();
    } catch (e2) { __report.notes.push('命令组提交失败: ' + String(e2 && e2.message ? e2.message : e2)); }
  }
}
if (!__failed) {
  try { await eda.pcb_Document.save(); } catch (e) {}
}
return __report;
`;
}

/** Plain-PCB resolution of target tracks (by ids → nets → width). */
function trackSelector(intent: RepairIntent): string {
  const ids = (intent.ids || []).filter(Boolean);
  const nets = (intent.nets || []).filter(Boolean);
  return `
const __ids = ${JSON.stringify(ids)};
const __nets = ${JSON.stringify(nets.map((n) => n.toUpperCase()))};
const __lines = __arr(await eda.pcb_PrimitiveLine.getAll());
const __targets = [];
for (const l of __lines) {
  const id = __pid(l);
  let hit = __ids.length ? __ids.indexOf(id) >= 0 : false;
  if (!hit && __nets.length) {
    const net = __str(__pick(l, 'getState_Net', 'net', '')).toUpperCase();
    if (__nets.indexOf(net) >= 0) hit = true;
  }
  if (!hit) continue;
  __targets.push(l);
}
__report.matched = __targets.length;
`;
}

function planFor(intent: RepairIntent): RepairPlan {
  const reason = intent.reason || intent.kind;
  const base = {
    id: `repair-${intent.kind}-${Date.now().toString(36)}`,
    intent,
    mutates: intent.kind !== 'saveOnly',
    undoable: intent.kind !== 'saveOnly',
  };

  switch (intent.kind) {
    case 'setTrackWidth': {
      const to = intent.toWidthMm;
      const fromMm = intent.fromWidthMm;
      if (!Number.isFinite(to as number)) {
        return {
          ...base,
          title: '修改线宽（参数缺失）',
          steps: [],
          risk: 'low',
          script: '',
          guidance: '缺少目标线宽 toWidthMm，无法生成修复计划。',
          prerequisites: [],
          limitations: ['toWidthMm 必须是有限数值（mm）。'],
        };
      }
      const steps: RepairStep[] = [
        {
          call: 'eda.pcb_PrimitiveLine.getAll()',
          rationale: '读取全部 PCB 走线图元，按 id / 网络 / 现线宽筛出目标集合，避免误改。',
          kind: 'read',
          params: {},
        },
        {
          call: `eda.pcb_PrimitiveLine.modify(id, { lineWidth: ${(to! * MIL_PER_MM).toFixed(3)} })`,
          rationale: `把命中的走线改成 ${to}mm（内核单位 mil）。改前记录原线宽，供 UI 显示差值。`,
          kind: 'write',
          params: { lineWidthMil: to! * MIL_PER_MM },
        },
        {
          call: 'eda.pcb_Drc.check(true, false, true)',
          rationale: '改完立刻跑官方 DRC 详细模式，验证间距/规则是否仍然通过。',
          kind: 'verify',
          params: {},
        },
      ];
      const script = wrapInCommandGroup(`AI 修复：线宽 → ${to}mm`, `
${trackSelector(intent)}
const __targetMil = ${numLit(to! * MIL_PER_MM)};
const __fromMm = ${fromMm === undefined ? 'null' : numLit(fromMm)};
for (const l of __targets) {
  const wMil = __num(__pick(l, 'getState_LineWidth', 'lineWidth', NaN));
  if (!Number.isFinite(wMil)) { __report.skipped += 1; continue; }
  const wMm = wMil * 0.0254;
  if (__fromMm !== null && Math.abs(wMm - __fromMm) > 0.02) { __report.skipped += 1; continue; }
  const id = __pid(l);
  __report.before.push({ id: id, widthMm: Number(wMm.toFixed(4)) });
  await eda.pcb_PrimitiveLine.modify(l, { lineWidth: __targetMil });
  __report.changed += 1;
}
try {
  const __drc = await eda.pcb_Drc.check(true, false, true);
  __report.notes.push('DRC 明细条数: ' + __arr(__drc).length);
  await eda.pcb_Document.save();
} catch (e) { __report.notes.push('DRC 复核跳过: ' + String(e && e.message ? e.message : e)); }
`);
      return {
        ...base,
        title: `走线线宽 → ${to}mm`,
        steps,
        risk: 'medium',
        script,
        guidance:
          `官方路径：先 \`pcb_PrimitiveLine.getAll()\` 锁定目标图元，再逐个 \`pcb_PrimitiveLine.modify(id, { lineWidth })\`，` +
          `最后用 \`pcb_Drc.check(true,false,true)\` 复核。改线宽会改变铜箔面积，可能触发新的间距/载流问题，` +
          `所以整个操作包在一个命令组里，Ctrl+Z 一次性回退。`,
        prerequisites: [
          'PCB 文档处于活动状态（否则 pcb_PrimitiveLine 为空）',
          '目标网络名与 PCB 网表一致（区分大小写不敏感匹配）',
        ],
        limitations: [
          fromMm === undefined
            ? '未限定原线宽：会改掉该网络/图元集合下的全部走线。'
            : `只改原线宽 ≈ ${fromMm}mm（±0.02mm）的走线。`,
        ],
      };
    }

    case 'setViaSize': {
      const steps: RepairStep[] = [
        { call: 'eda.pcb_PrimitiveVia.getAll()', rationale: '读取过孔图元，按网络筛选。', kind: 'read', params: {} },
        {
          call: `eda.pcb_PrimitiveVia.modify(id, { holeDiameter: ${numLit(intent.drillMm ?? 0.3)}, diameter: ${numLit(intent.outerMm ?? 0.6)} })`,
          rationale: '同时设置孔径与外径，避免出现环宽不足（annular ring）的新违规。',
          kind: 'write',
          params: { drillMm: intent.drillMm, outerMm: intent.outerMm },
        },
      ];
      const nets = (intent.nets || []).map((n) => n.toUpperCase());
      const script = wrapInCommandGroup('AI 修复：过孔尺寸', `
const __nets = ${JSON.stringify(nets)};
const __vias = __arr(await eda.pcb_PrimitiveVia.getAll());
const __drill = ${numLit(intent.drillMm ?? 0.3)};
const __outer = ${numLit(intent.outerMm ?? 0.6)};
for (const v of __vias) {
  const net = __str(__pick(v, 'getState_Net', 'net', '')).toUpperCase();
  if (__nets.length && __nets.indexOf(net) < 0) continue;
  __report.matched += 1;
  const id = __pid(v);
  __report.before.push({ id: id, net: net });
  await eda.pcb_PrimitiveVia.modify(v, { holeDiameter: __drill, diameter: __outer });
  __report.changed += 1;
}
`);
      return {
        ...base,
        title: `过孔尺寸 → 孔径 ${intent.drillMm ?? 0.3}mm / 外径 ${intent.outerMm ?? 0.6}mm`,
        steps,
        risk: 'medium',
        script,
        guidance:
          '官方路径：`pcb_PrimitiveVia.getAll()` 锁目标 → `pcb_PrimitiveVia.modify(id, { holeDiameter, diameter })`。' +
          '孔径与外径必须同时给，否则会出现环宽不足。嘉立创工艺下限：孔径 ≥0.30mm、外径 ≥0.50mm。',
        prerequisites: ['PCB 文档处于活动状态', '目标网络名与网表一致'],
        limitations: nets.length ? [`仅作用于网络：${nets.join(', ')}`] : ['未指定网络：会改掉板上全部过孔（慎用）。'],
      };
    }

    case 'deletePour': {
      const net = intent.net;
      const script = wrapInCommandGroup(`AI 修复：删除铺铜${net ? ' ' + net : ''}`, `
const __net = ${net ? strLit(net.toUpperCase()) : 'null'};
const __pours = __arr(await eda.pcb_PrimitivePour.getAll());
const __ids = [];
for (const p of __pours) {
  const pn = __str(__pick(p, 'getState_Net', 'net', '')).toUpperCase();
  if (__net && pn !== __net) continue;
  __report.matched += 1;
  __report.before.push({ id: __pid(p), net: pn, layer: __num(__pick(p, 'getState_Layer', 'layer', -1)) });
  __ids.push(__pid(p));
}
if (__ids.length) {
  await eda.pcb_PrimitivePour.delete(__ids);
  __report.changed = __ids.length;
  try { await eda.pcb_PrimitivePour.rebuildAllCopperRegions(); } catch (e) {}
}
`);
      return {
        ...base,
        title: net ? `删除 ${net} 铺铜` : '删除全部铺铜',
        steps: [
          { call: 'eda.pcb_PrimitivePour.getAll()', rationale: '读取全部铺铜边框，按网络过滤。', kind: 'read', params: {} },
          { call: 'eda.pcb_PrimitivePour.delete(ids)', rationale: '按图元 ID 批量删除，不会误伤其它网络。', kind: 'write', params: {} },
          { call: 'eda.pcb_PrimitivePour.rebuildAllCopperRegions()', rationale: '删除后重建剩余铺铜的铜箔区域，保持一致。', kind: 'write', params: {} },
        ],
        risk: net ? 'medium' : 'high',
        script,
        guidance:
          `官方路径：\`pcb_PrimitivePour.getAll()\` → 过滤 net → \`pcb_PrimitivePour.delete(ids)\` → \`rebuildAllCopperRegions()\`。` +
          (net ? `只删 ${net}。` : '未指定网络，会删除整板铺铜。'),
        prerequisites: ['已确认删除后不需要该铜箔的载流/屏蔽作用'],
        limitations: net ? [] : ['未指定 net：整板铺铜都会被删除。'],
      };
    }

    case 'createPour': {
      const net = intent.net || 'GND';
      const layer = intent.layer === 2 ? 2 : 1;
      const inset = intent.insetMm ?? 0.3;
      const script = wrapInCommandGroup(`AI 修复：补 ${net} 铺铜（L${layer}）`, `
const __lines = __arr(await eda.pcb_PrimitivePolyline.getAll());
let __minX = Infinity, __minY = Infinity, __maxX = -Infinity, __maxY = -Infinity, __frames = 0;
const __add = (x, y) => {
  const nx = Number(x), ny = Number(y);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
  if (nx < __minX) __minX = nx; if (nx > __maxX) __maxX = nx;
  if (ny < __minY) __minY = ny; if (ny > __maxY) __maxY = ny;
};
for (const l of __lines) {
  const layer = __str(__pick(l, 'getState_LayerId', 'layerId', __pick(l, 'getState_Layer', 'layer', '')));
  if (layer !== '11') continue;
  __frames += 1;
  const __poly = __pick(l, 'getState_Polygon', 'polygon', null);
  const __inner = __poly && __poly.polygon ? __poly.polygon : __poly;
  const __line = __pick(l, 'getState_Line', 'line', null);
  if (Array.isArray(__line)) for (let i = 0; i + 1 < __line.length; i += 2) __add(__line[i], __line[i + 1]);
  if (Array.isArray(__inner)) {
    if (__inner[0] === 'R' && __inner.length >= 5) {
      const rx = Number(__inner[1]), ryTop = Number(__inner[2]), rw = Number(__inner[3]), rh = Number(__inner[4]);
      __add(rx, ryTop); __add(rx + rw, ryTop - rh);
    } else {
      for (let i = 0; i + 1 < __inner.length; i += 1) if (typeof __inner[i] === 'number') __add(__inner[i], __inner[i + 1]);
    }
  }
}
if (!__frames || !Number.isFinite(__minX) || !(__maxX > __minX) || !(__maxY > __minY)) {
  throw new Error('板框未找到（已探测 polyline/layer 11），无法确定铺铜范围');
}
// 板框源为 ['R', x, yTop, w, h, rot, corner]；Y 轴向下，矩形跨 yTop-h..yTop。
// 数据坐标直接用，不做 Y 取反——取反会把铺铜翻到板外。
const __insetMil = ${numLit(inset)} / 0.0254;
const __rect = ['R', __minX + __insetMil, __maxY - __insetMil,
  Math.max(1, __maxX - __minX - __insetMil * 2),
  Math.max(1, __maxY - __minY - __insetMil * 2), 0];
const __poly = await eda.pcb_MathPolygon.createComplexPolygon([__rect]);
if (!__poly) throw new Error('createComplexPolygon 拒绝了矩形源');
const __pour = await eda.pcb_PrimitivePour.create(
  ${strLit(net)}, ${layer}, __poly, 'solid', false, ${strLit(net + '_AI')}, ${numLit(intent.priority ?? 5)}, 10, false
);
__report.changed = 1;
__report.after.push({ id: __pour && __pour.getState_PrimitiveId ? __str(__pour.getState_PrimitiveId()) : null, net: ${strLit(net)}, layer: ${layer} });
try { await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(${layer}); } catch (e) {}
`);
      return {
        ...base,
        title: `${net} 铺铜（第 ${layer} 层）`,
        steps: [
          { call: 'eda.pcb_PrimitivePolyline.getAll()', rationale: '板框是 polyline/layer 11（源为 ["R", x, yTop, w, h]）；据此推导铺铜边界，保证与真实板子对齐。', kind: 'read', params: {} },
          { call: 'eda.pcb_MathPolygon.createComplexPolygon([rect])', rationale: '把矩形转成内核多边形对象（SVG 源坐标，Y 需取反）。', kind: 'write', params: {} },
          { call: `eda.pcb_PrimitivePour.create('${net}', ${layer}, polygon, 'solid', false, '${net}_AI', ${intent.priority ?? 5}, 10, false)`, rationale: '创建铺铜边框。', kind: 'write', params: {} },
          { call: `eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(${layer})`, rationale: '只重建该层铜箔区域。', kind: 'write', params: {} },
        ],
        risk: 'low',
        script,
        guidance:
          `官方路径：板框 → \`pcb_MathPolygon.createComplexPolygon\` → \`pcb_PrimitivePour.create(net, layer, polygon, fillMethod, preserveSilos, name, priority, lineWidth, lock)\` → \`rebuildCopperRegionsByLayer(layer)\`。`,
        prerequisites: ['板上已有闭合板框（polyline / layer 11）', `${net} 网络在 PCB 网表中存在`],
        limitations: ['矩形按板框外接矩形内缩生成，异形板需要改用板框多边形顶点。'],
      };
    }

    case 'rebuildPour': {
      return {
        ...base,
        title: '重建全部铺铜',
        steps: [
          { call: 'eda.pcb_PrimitivePour.rebuildAllCopperRegions()', rationale: '按当前规则重算所有铺铜铜箔，修掉孤立/未填充区域。', kind: 'write', params: {} },
        ],
        risk: 'low',
        mutates: true,
        script: wrapInCommandGroup('AI 修复：重建铺铜', `
await eda.pcb_PrimitivePour.rebuildAllCopperRegions();
__report.changed = 1;
`),
        guidance: '官方路径：`pcb_PrimitivePour.rebuildAllCopperRegions()`，之后 `pcb_Document.save()`。',
        prerequisites: ['铺铜边框已存在'],
        limitations: [],
      };
    }

    case 'moveComponent': {
      const des = (intent.designator || '').toUpperCase();
      const script = wrapInCommandGroup(`AI 修复：移动 ${des}`, `
const __des = ${strLit(des)};
const __comps = __arr(await eda.pcb_PrimitiveComponent.getAll());
let __hit = null;
for (const c of __comps) {
  if (__str(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase() === __des) { __hit = c; break; }
}
if (!__hit) throw new Error('未找到器件: ' + __des);
__report.matched = 1;
__report.before.push({
  designator: __des,
  x: __num(__pick(__hit, 'getState_X', 'x', NaN)),
  y: __num(__pick(__hit, 'getState_Y', 'y', NaN))
});
await eda.pcb_PrimitiveComponent.modify(__hit, { x: ${numLit(intent.x ?? 0)}, y: ${numLit(intent.y ?? 0)} });
__report.changed = 1;
`);
      return {
        ...base,
        title: `移动 ${des} → (${intent.x ?? 0}, ${intent.y ?? 0})`,
        steps: [
          { call: 'eda.pcb_PrimitiveComponent.getAll()', rationale: '按位号找到封装对象并记录原位坐标。', kind: 'read', params: {} },
          { call: `eda.pcb_PrimitiveComponent.modify(id, { x: ${intent.x}, y: ${intent.y} })`, rationale: '移动到目标坐标（数据层单位）。', kind: 'write', params: {} },
        ],
        risk: 'medium',
        script,
        guidance: '官方路径：`pcb_PrimitiveComponent.getAll()` → `pcb_PrimitiveComponent.modify(id, { x, y })`。移动后请重跑 DRC/飞线检查。',
        prerequisites: ['目标位置不与其他器件/开窗冲突'],
        limitations: ['不会自动重布线：已有的走线会变成飞线。'],
      };
    }

    case 'setComponentValue': {
      const des = (intent.designator || '').toUpperCase();
      const script = wrapInCommandGroup(`AI 修复：${des} 参数`, `
const __info = await eda.dmt_Project.getCurrentProjectInfo();
const __b = __arr(__info && __info.data ? __info.data : __info)[0];
if (!__b || !__b.schematic) throw new Error('没有活动的原理图');
const __ctx = { projectId: __b.uuid, schematicName: __b.schematic.name, pageName: __arr(__b.schematic.page)[0].name };
const __des = ${strLit(des)};
const __all = __arr(await eda.sch_PrimitiveComponent.getAll());
let __hit = null;
for (const c of __all) {
  if (__str(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase() === __des) { __hit = c; break; }
}
if (!__hit) throw new Error('未找到器件: ' + __des);
const __pidV = __pid(__hit);
__report.matched = 1;
const __res = await eda.sch_SourcePrimitiveComponent.update(Object.assign({}, __ctx, {
  primitiveId: __pidV,
  value: ${strLit(String(intent.value ?? ''))}
  ${intent.lcscPart ? `, supplierId: ${strLit(intent.lcscPart)}` : ''}
}));
__report.changed = __res && __res.ok === false ? 0 : 1;
try { await eda.sch_SourceDocument.waitForPersistReady({ projectId: __ctx.projectId, timeoutMs: 60000 }); } catch (e) {}
`);
      return {
        ...base,
        title: `${des} → ${intent.value ?? '(空)'}`,
        steps: [
          { call: 'eda.sch_PrimitiveComponent.getAll()', rationale: '按位号定位原理图器件，取 primitiveId。', kind: 'read', params: {} },
          { call: `eda.sch_SourcePrimitiveComponent.update({ projectId, schematicName, pageName, primitiveId, value${intent.lcscPart ? ', supplierId' : ''} })`, rationale: '通过 Source API 写业务属性，保证同步到工程文件而非只改画布。', kind: 'write', params: {} },
          { call: 'eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs })', rationale: '等待持久化完成，避免读到旧值。', kind: 'verify', params: {} },
        ],
        risk: 'low',
        script,
        guidance: '官方路径：`sch_SourcePrimitiveComponent.update(...)` + `sch_SourceDocument.waitForPersistReady(...)`。改值后务必 `importChanges` 同步到 PCB。',
        prerequisites: ['原理图文档存在且已保存'],
        limitations: ['只改 Value 属性；换料（LCSC 编号）需要同时给 lcscPart。'],
      };
    }

    case 'setPinNoConnect': {
      const des = (intent.designator || '').toUpperCase();
      const pinName = intent.pinName || '';
      const script = `${PRELUDE}
__report.plan = ${strLit(`AI 修复：标注 ${des}.${pinName || 'PIN'} 悬空/NC 复核`)};
try {
  const __info = await eda.dmt_Project.getCurrentProjectInfo();
  const __b = __arr(__info && __info.data ? __info.data : __info)[0];
  if (!__b || !__b.schematic) throw new Error('没有活动的原理图');
  const __ctx = { projectId: __b.uuid, schematicName: __b.schematic.name, pageName: __arr(__b.schematic.page)[0].name };
  const __des = ${strLit(des)};
  const __pinName = ${strLit(pinName)};
  const __all = __arr(await eda.sch_PrimitiveComponent.getAll());
  let __hit = null;
  for (const c of __all) {
    if (__str(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase() === __des) { __hit = c; break; }
  }
  if (!__hit) throw new Error('未找到器件: ' + __des);
  const __pidV = __pid(__hit);
  __report.matched = 1;
  __report.before.push({ designator: __des, pinName: __pinName, primitiveId: __pidV });
  if (eda.sch_SourcePrimitiveNoConnect && typeof eda.sch_SourcePrimitiveNoConnect.create === 'function') {
    const __pins = __arr(await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(__pidV));
    const __pin = __pins.find((p) => __str(__pick(p, 'getState_Name', 'name', '')).toUpperCase() === __pinName.toUpperCase() || __str(__pick(p, 'getState_Number', 'number', '')) === __pinName) || __pins[0];
    if (__pin) {
      const __px = __num(__pick(__pin, 'getState_X', 'x', 0), 0);
      const __py = __num(__pick(__pin, 'getState_Y', 'y', 0), 0);
      await eda.sch_SourcePrimitiveNoConnect.create(Object.assign({}, __ctx, { x: __px, y: __py }));
      __report.changed = 1;
    } else {
      __report.notes.push('未定位到具体引脚，请在原理图画布中确认引脚名: ' + __pinName);
    }
  } else {
    __report.notes.push('当前客户端未暴露 sch_SourcePrimitiveNoConnect.create，已定位目标器件，请人工在原理图放置 NC 叉号或解除误标。');
  }
  try { await eda.sch_SourceDocument.waitForPersistReady({ projectId: __ctx.projectId, timeoutMs: 60000 }); } catch (e) {}
  try { await eda.sch_SourceDocument.waitForAllDocsConsistent({ projectId: __ctx.projectId, timeoutMs: 60000 }); } catch (e) {}
} catch (e) {
  __report.error = String(e && e.message ? e.message : e);
}
return __report;
`;
      return {
        ...base,
        title: `原理图引脚 NC 标注/复核：${des}${pinName ? `.${pinName}` : ''}`,
        steps: [
          { call: 'eda.sch_PrimitiveComponent.getAll()', rationale: '定位目标原理图器件与引脚坐标。', kind: 'read', params: { designator: des, pinName } },
          { call: 'eda.sch_SourcePrimitiveNoConnect.create({ projectId, schematicName, pageName, x, y })', rationale: '在指定未用引脚坐标放置标准 No-Connect 标记（需人工确认非关键引脚）。', kind: 'write', params: { designator: des, pinName } },
          { call: 'eda.sch_SourceDocument.waitForPersistReady + waitForAllDocsConsistent', rationale: '等待工程文件持久化与所有打开文档一致。', kind: 'verify', params: {} },
        ],
        risk: 'high',
        script,
        guidance: '官方路径：`sch_PrimitiveComponent.getAll()` + `getAllPinsByPrimitiveId` → `sch_SourcePrimitiveNoConnect.create` → `waitForPersistReady`。若为关键电源/复位/使能脚误标 NC，请改为连接正确网络而非放 NC。',
        prerequisites: ['原理图文档存在且已保存', '人工已确认该引脚允许 NC 或需重连'],
        limitations: ['schematic.write 处于 experimental 状态，执行前强制人工确认。'],
      };
    }

    case 'addDecouplingCap': {
      const des = (intent.designator || 'U1').toUpperCase();
      const powerNet = intent.powerNet || intent.net || '3V3';
      const capValue = intent.capValue || intent.value || '100nF';
      const lcscPart = intent.lcscPart || 'C14663';
      const script = `${PRELUDE}
__report.plan = ${strLit(`AI 修复：为 ${des} (${powerNet}) 补充 ${capValue} 去耦电容`)};
try {
  const __info = await eda.dmt_Project.getCurrentProjectInfo();
  const __b = __arr(__info && __info.data ? __info.data : __info)[0];
  if (!__b || !__b.schematic) throw new Error('没有活动的原理图');
  const __ctx = { projectId: __b.uuid, schematicName: __b.schematic.name, pageName: __arr(__b.schematic.page)[0].name };
  const __des = ${strLit(des)};
  const __all = __arr(await eda.sch_PrimitiveComponent.getAll());
  let __hit = null;
  for (const c of __all) {
    if (__str(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase() === __des) { __hit = c; break; }
  }
  const __baseX = __hit ? __num(__pick(__hit, 'getState_X', 'x', 200), 200) : 200;
  const __baseY = __hit ? __num(__pick(__hit, 'getState_Y', 'y', 200), 200) : 200;
  __report.matched = __hit ? 1 : 0;
  const __dev = await eda.lib_Device.getByLcscIds([${strLit(lcscPart)}]);
  const __first = __arr(__dev)[0];
  if (!__first) throw new Error('立创商城未检索到料号: ' + ${strLit(lcscPart)});
  const __created = await eda.sch_SourcePrimitiveComponent.create(Object.assign({}, __ctx, {
    libraryUuid: __first.libraryUuid,
    uuid: __first.uuid,
    x: __baseX + 80,
    y: __baseY - 40,
    value: ${strLit(capValue)}
  }));
  __report.changed = __created ? 1 : 0;
  __report.after.push({ nearDesignator: __des, powerNet: ${strLit(powerNet)}, capValue: ${strLit(capValue)}, lcscPart: ${strLit(lcscPart)} });
  __report.notes.push('已在 ' + __des + ' 旁放置 ' + ${strLit(capValue)} + ' (' + ${strLit(lcscPart)} + ')，请将其两端分别连接至 ' + ${strLit(powerNet)} + ' 与 GND 并执行 ERC 复检。');
  try { await eda.sch_SourceDocument.waitForPersistReady({ projectId: __ctx.projectId, timeoutMs: 60000 }); } catch (e) {}
  try { await eda.sch_SourceDocument.waitForAllDocsConsistent({ projectId: __ctx.projectId, timeoutMs: 60000 }); } catch (e) {}
} catch (e) {
  __report.error = String(e && e.message ? e.message : e);
}
return __report;
`;
      return {
        ...base,
        title: `为 ${des} (${powerNet}) 补充 ${capValue} 去耦电容 (${lcscPart})`,
        steps: [
          { call: `eda.lib_Device.getByLcscIds([${strLit(lcscPart)}])`, rationale: `通过真实立创料号 ${lcscPart} 检索 0603 ${capValue} 贴片电容。`, kind: 'read', params: { lcscPart } },
          { call: 'eda.sch_SourcePrimitiveComponent.create({ projectId, schematicName, pageName, libraryUuid, uuid, x, y, value })', rationale: `在 ${des} 电源脚附近补充去耦电容。`, kind: 'write', params: { designator: des, powerNet, capValue, lcscPart } },
          { call: 'eda.sch_SourceDocument.waitForPersistReady + waitForAllDocsConsistent', rationale: '等待工程持久化与所有文档同步一致。', kind: 'verify', params: {} },
        ],
        risk: 'high',
        script,
        guidance: `官方路径：\`lib_Device.getByLcscIds(["${lcscPart}"])\` → \`sch_SourcePrimitiveComponent.create(...)\` → 将电容两端接 \`${powerNet}\` 与 \`GND\` → 重跑 ERC。`,
        prerequisites: ['原理图文档存在且已保存', '需人工审核连线并决定是否同步到 PCB'],
        limitations: ['放置后需确认网络标签连接至目标电源轨与 GND；schematic.write 需人工审批。'],
      };
    }

    case 'addTypeCCcResistors': {
      const des = (intent.designator || 'J1').toUpperCase();
      const resistorValue = intent.resistorValue || intent.value || '5.1k';
      const lcscPart = intent.lcscPart || 'C23186';
      const script = `${PRELUDE}
__report.plan = ${strLit(`AI 修复：为 ${des} 补充独立 CC1/CC2 5.1kΩ 下拉电阻`)};
try {
  const __info = await eda.dmt_Project.getCurrentProjectInfo();
  const __b = __arr(__info && __info.data ? __info.data : __info)[0];
  if (!__b || !__b.schematic) throw new Error('没有活动的原理图');
  const __ctx = { projectId: __b.uuid, schematicName: __b.schematic.name, pageName: __arr(__b.schematic.page)[0].name };
  const __des = ${strLit(des)};
  const __all = __arr(await eda.sch_PrimitiveComponent.getAll());
  let __hit = null;
  for (const c of __all) {
    if (__str(__pick(c, 'getState_Designator', 'designator', '')).toUpperCase() === __des) { __hit = c; break; }
  }
  const __baseX = __hit ? __num(__pick(__hit, 'getState_X', 'x', 200), 200) : 200;
  const __baseY = __hit ? __num(__pick(__hit, 'getState_Y', 'y', 200), 200) : 200;
  __report.matched = __hit ? 1 : 0;
  const __dev = await eda.lib_Device.getByLcscIds([${strLit(lcscPart)}]);
  const __first = __arr(__dev)[0];
  if (!__first) throw new Error('立创商城未检索到料号: ' + ${strLit(lcscPart)});
  const __r1 = await eda.sch_SourcePrimitiveComponent.create(Object.assign({}, __ctx, {
    libraryUuid: __first.libraryUuid,
    uuid: __first.uuid,
    x: __baseX + 90,
    y: __baseY + 40,
    value: ${strLit(resistorValue)}
  }));
  const __r2 = await eda.sch_SourcePrimitiveComponent.create(Object.assign({}, __ctx, {
    libraryUuid: __first.libraryUuid,
    uuid: __first.uuid,
    x: __baseX + 90,
    y: __baseY + 90,
    value: ${strLit(resistorValue)}
  }));
  __report.changed = (__r1 ? 1 : 0) + (__r2 ? 1 : 0);
  __report.after.push({ connector: __des, count: __report.changed, resistorValue: ${strLit(resistorValue)}, lcscPart: ${strLit(lcscPart)} });
  __report.notes.push('已为 ' + __des + ' 放置两颗独立 ' + ${strLit(resistorValue)} + ' (' + ${strLit(lcscPart)} + ') 电阻，请分别接 CC1->GND 与 CC2->GND（严禁 CC1 与 CC2 短接共用单电阻）。');
  try { await eda.sch_SourceDocument.waitForPersistReady({ projectId: __ctx.projectId, timeoutMs: 60000 }); } catch (e) {}
  try { await eda.sch_SourceDocument.waitForAllDocsConsistent({ projectId: __ctx.projectId, timeoutMs: 60000 }); } catch (e) {}
} catch (e) {
  __report.error = String(e && e.message ? e.message : e);
}
return __report;
`;
      return {
        ...base,
        title: `为 ${des} 补充双独立 CC1/CC2 ${resistorValue} 下拉电阻 (${lcscPart})`,
        steps: [
          { call: `eda.lib_Device.getByLcscIds([${strLit(lcscPart)}])`, rationale: `通过真实立创料号 ${lcscPart} 检索 0603 5.1kΩ 1% 贴片电阻。`, kind: 'read', params: { lcscPart } },
          { call: 'eda.sch_SourcePrimitiveComponent.create × 2 (CC1 & CC2)', rationale: '为 Type-C CC1 与 CC2 分别创建独立 5.1kΩ 下拉电阻，避免 C-to-C 线缆无法触发 5V 供电。', kind: 'write', params: { designator: des, resistorValue, lcscPart } },
          { call: 'eda.sch_SourceDocument.waitForPersistReady + waitForAllDocsConsistent', rationale: '等待工程持久化与所有文档同步一致。', kind: 'verify', params: {} },
        ],
        risk: 'high',
        script,
        guidance: `官方路径：\`lib_Device.getByLcscIds(["${lcscPart}"])\` → 两次 \`sch_SourcePrimitiveComponent.create\` → 将两颗 5.1kΩ 分别接 \`CC1-GND\` 与 \`CC2-GND\`（若原先 CC1/CC2 短接需先断开）。`,
        prerequisites: ['原理图文档存在且已保存', '需人工确认并断开原有 CC1/CC2 短接连线'],
        limitations: ['schematic.write 处于 experimental 状态，执行前强制人工确认。'],
      };
    }

    case 'importChanges': {
      return {
        ...base,
        title: '原理图变更导入 PCB',
        steps: [
          { call: 'eda.pcb_Document.importChanges(undefined, true)', rationale: '把原理图的网络/器件变更同步到 PCB。', kind: 'write', params: {} },
          { call: 'eda.pcb_Drc.check(true, false, true)', rationale: '导入后立即跑 DRC，发现新增冲突。', kind: 'verify', params: {} },
        ],
        risk: 'medium',
        mutates: true,
        script: wrapInCommandGroup('AI 修复：导入原理图变更', `
const __r = await eda.pcb_Document.importChanges(undefined, true);
__report.changed = 1;
__report.after.push({ imported: __r ? true : false });
try { const __d = await eda.pcb_Drc.check(true, false, true); __report.notes.push('DRC 明细条数: ' + __arr(__d).length); }
catch (e) { __report.notes.push('DRC 复核跳过: ' + String(e && e.message ? e.message : e)); }
`),
        guidance: '官方路径：`pcb_Document.importChanges(undefined, true)` → `pcb_Drc.check(true,false,true)`。',
        prerequisites: ['原理图已保存'],
        limitations: ['导入会新增/删除 PCB 封装，属于结构性变更。'],
      };
    }

    case 'clearRouting': {
      return {
        ...base,
        title: '清除布线（保留布局）',
        steps: [{ call: 'eda.pcb_Document.clearRouting()', rationale: '只删走线/过孔，保留器件摆放，便于重新布。', kind: 'write', params: {} }],
        risk: 'high',
        mutates: true,
        script: wrapInCommandGroup('AI 修复：清除布线', `
await eda.pcb_Document.clearRouting();
__report.changed = 1;
`),
        guidance: '官方路径：`pcb_Document.clearRouting()`。该操作不可细粒度回退，建议先备份工程。',
        prerequisites: ['已确认可重新布线'],
        limitations: ['整板布线清空。'],
      };
    }

    default:
      return {
        ...base,
        title: '无操作',
        steps: [{ call: 'eda.pcb_Document.save()', rationale: '仅保存。', kind: 'write', params: {} }],
        risk: 'low',
        mutates: false,
        script: `${PRELUDE}
try { await eda.pcb_Document.save(); } catch (e) {}
return __report;
`,
        guidance: '仅保存当前文档。',
        prerequisites: [],
        limitations: [],
      };
  }
}

export function planRepair(intent: RepairIntent): RepairPlan {
  return planFor(intent);
}

/* ------------------------------------------------------------------ *
 * Finding → intent: the "指导用户做出修改" mapping
 * ------------------------------------------------------------------ */

export interface FindingRepairProposal {
  code: string;
  title: string;
  /** The official API story, one paragraph. */
  howTo: string;
  intents: RepairIntent[];
  /** True when this tool can execute it end-to-end without asking the user. */
  autoApplicable: boolean;
  /** When false, the user must decide (values, layout intent…). */
  needsHumanDecision: string[];
}

const currentWidthOf = (project: EdaProject | undefined, net: string): number | undefined => {
  const tracks = project?.pcb?.tracks?.filter((t) => t.net.toUpperCase() === net.toUpperCase()) ?? [];
  if (!tracks.length) return undefined;
  const widths = tracks.map((t) => t.widthMm).filter((w) => Number.isFinite(w) && w > 0);
  if (!widths.length) return undefined;
  return Math.min(...widths);
};

/** Proposes a concrete, officially-backed repair for a finding. */
export function proposeRepairForFinding(f: AuditFinding, project?: EdaProject): FindingRepairProposal {
  const nets = f.affectedNets.filter(Boolean);
  const des = f.affectedDesignators.filter(Boolean);
  const rule = project?.capture?.rules ?? undefined;
  const minTrack = rule?.minTrackWidthMm ?? 0.127;
  const minSpace = rule?.minClearanceMm ?? 0.102;

  switch (f.code) {
    case 'PCB-PWR-WIDTH':
    case 'PCB-TRACK-WIDTH': {
      const target = Math.max(minTrack, rule?.defaultTrackWidthMm ?? 0.254);
      const intents: RepairIntent[] = nets.map((net) => ({
        kind: 'setTrackWidth',
        nets: [net],
        toWidthMm: target,
        fromWidthMm: currentWidthOf(project!, net),
        reason: `${f.code}: ${f.title}`,
      }));
      return {
        code: f.code,
        title: '把偏细的走线加宽到规则默认线宽',
        howTo:
          `官方路径：\`pcb_PrimitiveLine.getAll()\` 取全图元 → 按网络过滤 → 对每条 \`pcb_PrimitiveLine.modify(id, { lineWidth })\` → ` +
          `\`pcb_Drc.check(true,false,true)\` 复核。目标线宽取当前规则默认值 ${target}mm（规则下限 ${minTrack}mm）。` +
          `改完线宽变大，可能挤占相邻走线间距（下限 ${minSpace}mm），所以必须复核 DRC。`,
        intents,
        autoApplicable: intents.length > 0,
        needsHumanDecision:
          intents.length === 0
            ? ['这条问题没有可定位的网络名，需要在 PCB 中手动确认是哪几条走线。']
            : [],
      };
    }

    case 'PCB-POUR-NONE': {
      const layers: Array<1 | 2> = project?.board.layers === 4 ? [1, 2] : [1, 2];
      const intents: RepairIntent[] = layers.map((layer) => ({
        kind: 'createPour',
        net: 'GND',
        layer,
        insetMm: 0.3,
        priority: 5,
        reason: `${f.code}: 缺 GND 铺铜`,
      }));
      return {
        code: f.code,
        title: '给缺铺铜的层补 GND 铺铜',
        howTo:
          '官方路径：取板框（layer 11）外接矩形内缩 0.3mm → `pcb_MathPolygon.createComplexPolygon([rect])` → ' +
          '`pcb_PrimitivePour.create("GND", layer, polygon, "solid", false, name, priority, lineWidth, lock)` → ' +
          '`pcb_PrimitivePour.rebuildCopperRegionsByLayer(layer)`。铺铜会重新参与 DRC 间距判定。',
        intents,
        autoApplicable: true,
        needsHumanDecision: ['铺铜内缩量（默认 0.3mm）与是否需要避让天线/晶振区，建议人工确认。'],
      };
    }

    case 'PCB-VIA-DRILL':
    case 'PCB-VIA-SIZE': {
      const drill = Math.max(project?.capture?.rules?.minDrillMm ?? 0.3, 0.3);
      const intents: RepairIntent[] = nets.map((net) => ({
        kind: 'setViaSize',
        nets: [net],
        drillMm: drill,
        outerMm: Number((drill + 0.2).toFixed(3)),
        reason: `${f.code}: 过孔尺寸超出嘉立创工艺`,
      }));
      return {
        code: f.code,
        title: '把过孔调到嘉立创工艺范围内',
        howTo:
          '官方路径：`pcb_PrimitiveVia.getAll()` → 按网络过滤 → `pcb_PrimitiveVia.modify(id, { holeDiameter, diameter })`。' +
          `嘉立创能力：孔径 ≥${project?.capture?.rules?.minDrillMm ?? 0.3}mm，外径建议 ≥0.50mm（环宽 ≥0.10mm）。`,
        intents,
        autoApplicable: intents.length > 0,
        needsHumanDecision: intents.length === 0 ? ['需要指定是哪几个过孔（可用网络名或图元 ID）。'] : [],
      };
    }

    case 'CO-SYNC-01': {
      return {
        code: f.code,
        title: '原理图与 PCB 不一致 → 导入变更',
        howTo:
          '官方路径：`pcb_Document.importChanges(undefined, true)` 把原理图的网络/器件同步到 PCB，随后 `pcb_Drc.check(true,false,true)` 复核。' +
          (des.length ? `这条问题涉及 ${des.join('、')}，导入前请确认原理图侧确实是最终版本。` : ''),
        intents: [{ kind: 'importChanges', reason: `${f.code}: ${f.title}` }],
        autoApplicable: true,
        needsHumanDecision: ['导入是结构性变更（会增删封装），需要确认原理图是最终版。'],
      };
    }

    case 'ERC-TYPEC-01': {
      const connector = des[0] || 'J1';
      return {
        code: f.code,
        title: '为 Type-C 接口补充两颗独立 5.1kΩ CC1/CC2 下拉电阻',
        howTo:
          `官方路径：\`lib_Device.getByLcscIds(["C23186"])\` → 两次 \`sch_SourcePrimitiveComponent.create\` 在 ${connector} 旁放置两颗独立 5.1kΩ 下拉电阻，分别接 CC1→GND 与 CC2→GND（严禁 CC1 与 CC2 共用一颗电阻），随后 \`waitForPersistReady\` 并重跑 ERC。`,
        intents: [
          {
            kind: 'addTypeCCcResistors',
            designator: connector,
            resistorValue: '5.1k',
            lcscPart: 'C23186',
            reason: `${f.code}: ${f.title}`,
          },
        ],
        autoApplicable: false,
        needsHumanDecision: [
          '原理图局部修复属于 high 风险写操作，需人工确认并核对原有 CC1/CC2 短接连线已断开。',
        ],
      };
    }

    case 'ERC-NC-01': {
      const targetDes = des[0] || 'U1';
      const pinMatch = `${f.title} ${f.description}`.match(/\b(BOOT0|NRST|RESET|EN|VCC|VDD|GND|SWDIO|SWCLK|PA\d+|PB\d+|PC\d+|IO\d+)\b/i);
      const pinName = pinMatch ? pinMatch[1] : undefined;
      return {
        code: f.code,
        title: `核对并修复 ${targetDes} 的 NC / 悬空引脚标记`,
        howTo:
          `官方路径：\`sch_PrimitiveComponent.getAll()\` 定位 ${targetDes}${pinName ? `.${pinName}` : ''} → 确认该引脚是应当放置 No-Connect 标记还是误标 NC 的关键功能脚 → 使用 \`sch_SourcePrimitiveNoConnect\` 或连线修正后重跑 ERC。`,
        intents: [
          {
            kind: 'setPinNoConnect',
            designator: targetDes,
            pinName,
            reason: `${f.code}: ${f.title}`,
          },
        ],
        autoApplicable: false,
        needsHumanDecision: [
          '关键引脚（如 EN / NRST / BOOT0 / 电源脚）误标 NC 时应补接上拉/下拉/电源，不能直接放 NC 叉号。',
        ],
      };
    }

    case 'DS-PWR-01':
    case 'SCH-CAP-01':
    case 'CO-DEC-03': {
      const targetDes = des[0] || 'U1';
      const powerNet = nets[0] || '3V3';
      return {
        code: f.code,
        title: `为 ${targetDes} (${powerNet}) 补充 100nF (C14663) 去耦电容`,
        howTo:
          `官方路径：\`lib_Device.getByLcscIds(["C14663"])\` → \`sch_SourcePrimitiveComponent.create\` 在 ${targetDes} 的 ${powerNet} 电源脚旁放置 100nF 0603 去耦电容并接 GND，随后 \`waitForPersistReady\` 并重跑 ERC/协同审计。`,
        intents: [
          {
            kind: 'addDecouplingCap',
            designator: targetDes,
            powerNet,
            capValue: '100nF',
            lcscPart: 'C14663',
            reason: `${f.code}: ${f.title}`,
          },
        ],
        autoApplicable: false,
        needsHumanDecision: [
          '确认去耦容值（默认 100nF 0603 C14663）以及是否需要并联 4.7uF/10uF 储能电容。',
        ],
      };
    }

    case 'DS-ABS-02':
    case 'DS-FB-01': {
      const targetDes = des[0] || 'R1';
      const suggestedVal =
        `${f.fixSuggestion || ''} ${f.description || ''}`.match(/\b(\d+(?:\.\d+)?\s*[kKmMΩuUnNpP][ΩFHF]?)\b/)?.[1] ||
        '10k';
      return {
        code: f.code,
        title: `调整 ${targetDes} 器件参数以满足芯片手册电压/绝对最大额定值`,
        howTo:
          `官方路径：\`sch_PrimitiveComponent.getAll()\` 取 ${targetDes} 的 primitiveId → \`sch_SourcePrimitiveComponent.update({ value: "${suggestedVal}" })\` → \`waitForPersistReady\` → 重跑分压与 AbsMax 复核。`,
        intents: [
          {
            kind: 'setComponentValue',
            designator: targetDes,
            value: suggestedVal,
            reason: `${f.code}: ${f.title}`,
          },
        ],
        autoApplicable: false,
        needsHumanDecision: [
          `确认分压/限流目标阻值（当前推荐 ${suggestedVal}）及实际输出电压是否低于下游芯片 AbsMax。`,
        ],
      };
    }

    case 'EDA-DRC-01':
    case 'ERC-UNCONNECTED': {
      return {
        code: f.code,
        title: '官方 DRC/ERC 报的未连接',
        howTo:
          '这类问题由编辑器自己的检查器报出，定位是精确的（违规对象带 obj1/obj2 与坐标）。' +
          '官方路径：`pcb_Drc.getDrcResult()` 取 `position` 与 `obj1`，再 `pcb_SelectControl.doSelectPrimitives([obj1])` + ' +
          '`pcb_Document.navigateToCoordinates(x, y)` 在画布上精确指出。修复需要补线或补铺铜连接，' +
          '若属于「同一网络两段未相连」，可用 `pcb_Net.getAllPrimitivesByNet(net)` 找到断点后再 `pcb_PrimitiveLine.create(...)`。',
        intents: [],
        autoApplicable: false,
        needsHumanDecision: [
          '需要人工决定连接方式（补线 / 补过孔 / 调整铺铜优先级）。',
          '自动补线会改变布线拓扑，因此这里只定位不代改。',
        ],
      };
    }

    default: {
      const intents: RepairIntent[] = [];
      if (nets.length && des.length === 0 && f.domain === 'PCB_SI') {
        intents.push({
          kind: 'setTrackWidth',
          nets,
          toWidthMm: Math.max(minTrack, rule?.defaultTrackWidthMm ?? 0.254),
          reason: `${f.code}: ${f.title}`,
        });
      }
      return {
        code: f.code,
        title: f.title,
        howTo:
          '该规则没有预设的官方修复模板。可用「官方 API 检索」面板直接调用任意 eda.* 方法（参数会按官方文档校验），' +
          '或先用定位功能在画布上确认对象，再手动修改。',
        intents,
        autoApplicable: false,
        needsHumanDecision: ['这条规则缺少可自动化的修复路径，需要人工判断。'],
      };
    }
  }
}

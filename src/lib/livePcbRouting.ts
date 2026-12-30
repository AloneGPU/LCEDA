import { READ_COPPER_STACK, stackIssue, type CopperStack } from './copperStack'
import { LIVE_PAD_GEOMETRY_JS } from './livePadGeometry'
import { invokeScript } from './lcedaExecutor'
import { routePcb } from './pcbRouter'
import { resolveProjectNetRoles, type NetRoleResolution } from './netRoleResolver'
import { gateWrite } from '../domain/capabilities'
import type { EdaProject, PcbFootprint } from '../types/eda'

const unit = 0.0254
interface NativePad {
  shape?: 'rect' | 'circle' | 'oval'
  number: string; net: string; x: number; y: number; width: number; height: number; layer: number; hole: boolean; ref?: string
}
export interface NativePcb {
  stack?: CopperStack; regions?: number; pours?: number; fills?: number
  project: string; document: string; pads: NativePad[]; copper: number; vias: number
  outline: Array<{ x: number; y: number }>
}

export function readPcbGeometryScript(document?: string) {
  return `
${LIVE_PAD_GEOMETRY_JS}
${READ_COPPER_STACK}
const requested = ${JSON.stringify(document ?? null)};
const project = await eda.dmt_Project.getCurrentProjectInfo();
const activate = async () => {
  if (requested) {
    const tab = await eda.dmt_EditorControl.openDocument(requested);
    await eda.dmt_EditorControl.waitForDocumentReady(tab || requested, 15000);
  }
  const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (!active || active.documentType !== 3 || (requested && requested !== active.uuid)) throw new Error('未能确认目标 PCB 图页');
  return active.uuid;
};
const readBoard = async () => {
  const document = await activate();
  const parts = await eda.pcb_PrimitiveComponent.getAll();
  const owned = await Promise.all(parts.map(async p => {
    const id = p.globalIndex || p.getState_PrimitiveId();
    return { ref: p.getState_Designator(), pins: await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(id) };
  }));
  const allPads = await eda.pcb_PrimitivePad.getAll();
  const pads = allPads.map(p => {
    const g = p.getState_Pad();
    const layer = p.getState_Layer();
    const size = padGeometry(g, p.getState_Hole(), layer, Number(p.getState_Rotation() || 0), p.getState_X(), p.getState_Y());
    if (!(size.spanX > 0 && size.spanY > 0 && Number.isFinite(size.spanX + size.spanY)))
      throw Error('焊盘尺寸无法确认，停止布线');
    return { number: p.getState_PadNumber(), net: p.getState_Net() || '', x: p.getState_X(), y: p.getState_Y(),
      shape: g[0] === 'ELLIPSE' && Math.abs(size.spanX-size.spanY)<0.01 ? 'circle' :
        g[0] === 'OVAL' && size.rotation % 90 === 0 ? 'oval' : 'rect',
      width:size.spanX, height:size.spanY, layer, hole:size.throughHole };
  });
  const ownerList = owned
    .filter(owner => owner && owner.ref)
    .map(owner => ({
      ref: owner.ref,
      pins: (owner.pins || []).map(pin => ({
        number: String(pin.getState_PadNumber ? pin.getState_PadNumber() : (pin.padNumber ?? '')),
        x: Number(pin.getState_X ? pin.getState_X() : pin.x),
        y: Number(pin.getState_Y ? pin.getState_Y() : pin.y),
      })),
    }));
  // Pin geometry and actual PCB pad geometry can differ by a few tenths of a mil
  // (e.g. C3.1 is 1484.2 in the footprint pin vs 1484.3 at the pad), so bind by
  // pad number within a small distance instead of requiring exact key equality.
  allPads.forEach((p, i) => {
    const number = String(p.getState_PadNumber());
    const x = Number(p.getState_X());
    const y = Number(p.getState_Y());
    let bestRef = undefined;
    let bestDist = 5; // mil
    for (const owner of ownerList) {
      for (const pin of owner.pins) {
        if (pin.number !== number) continue;
        const dist = Math.hypot(pin.x - x, pin.y - y);
        if (dist < bestDist) { bestDist = dist; bestRef = owner.ref; }
      }
    }
    if (bestRef) pads[i].ref = bestRef;
  });
  const outlines = (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === 11);
  if (outlines.length !== 1) throw new Error('本地布线需要一个可读的板框');
  const raw = outlines[0].getState_Polygon().polygon;
  if (!Array.isArray(raw)) throw Error('未能读取板框');
  const outline = raw[0] === 'R' ? rectOutline(raw) : [];
  if (raw[0] !== 'R') {
    if (raw.some(v => !Number.isFinite(v) && v !== 'L')) throw Error('板框含未支持的曲线或指令');
    const coordinates = raw.filter(Number.isFinite);
    if (coordinates.length < 6 || coordinates.length % 2) throw new Error('无法读取板框坐标');
    for (let i = 0; i < coordinates.length; i += 2) outline.push({x:coordinates[i],y:coordinates[i+1]});
  }
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo()).uuid !== document) throw new Error('读取期间 PCB 图页发生切换');
  const stack = await readStack();
  const copper = (await eda.pcb_PrimitiveLine.getAll()).filter(p => stack.copper.some(l=>l.id===p.getState_Layer())).length;
  const regions=(await eda.pcb_PrimitiveRegion.getAll()).length;
  const pours=(await eda.pcb_PrimitivePour.getAll()).length;
  const fills=(await eda.pcb_PrimitiveFill.getAll()).filter(f=>stack.copper.some(l=>l.id===f.getState_Layer())).length;
  return {project:project.uuid,document,pads,copper,stack,regions,pours,fills,vias:(await eda.pcb_PrimitiveVia.getAll()).length,outline};
};
`;
}

export function comparePadNets(native: NativePcb, project: EdaProject) {
  const pads = native.pads
  const matches = new Map<string,string>()
  const mismatches: string[] = []
  for (const pad of pads) {
    if (!pad.ref) continue
    const key = pad.ref + '.' + pad.number
    if (matches.has(key) && matches.get(key) !== pad.net) mismatches.push(key + ' 存在同号不同网的焊盘')
    matches.set(key,pad.net)
  }
  for (const c of project.schematic.components) for (const pin of c.pins) {
    if (!pin.net || /^NC(?:_|$)/i.test(pin.net)) continue
    const ref = c.designator + '.' + pin.number
    const isUsbConnector = /USB|TYPE-?C/i.test(`${c.name} ${c.value} ${c.footprint}`)
    const alternateRef = /^SW/i.test(c.designator) && c.pins.length === 2 && pin.number === '2'
      ? c.designator + '.3'
      : isUsbConnector && /^S[12]$/.test(pin.number)
        ? c.designator + '.' + (pin.number === 'S1' ? '13' : '14')
        : null
    const net = matches.get(ref) || (alternateRef ? matches.get(alternateRef) : undefined) || pads.find(p => p.ref === c.designator &&
      /^[AB][0-9]+[AB][0-9]+$/.test(p.number) &&
      p.number.match(/[AB][0-9]+/g)?.includes(pin.number))?.net
    if (net !== pin.net) mismatches.push(ref + ' ' + pin.net + ' → ' + (net || '无网络或焊盘'))
  }
  return mismatches
}

export function solveLivePcb(native: NativePcb, rules: EdaProject['board'], netRoles?: NetRoleResolution, preferredWidthsMm?: ReadonlyMap<string, number>) {
  const x0 = Math.min(...native.outline.map(p => p.x)), y0 = Math.min(...native.outline.map(p => p.y))
  const outline = native.outline.map(p => ({ x: (p.x - x0) * unit, y: (p.y - y0) * unit }))
  const board = { ...rules, outline, widthMm: Math.max(...outline.map(p => p.x)), heightMm: Math.max(...outline.map(p => p.y)) }
  const footprints: PcbFootprint[] = native.pads.map((p, i) => ({
    id: 'pad-' + i, designator: p.ref ?? 'Pad' + i, name: p.number, package: '',
    x: (p.x - x0) * unit, y: (p.y - y0) * unit, width: p.width * unit, height: p.height * unit,
    rotation: 0, layer: p.layer === 2 ? 'BOTTOM' : 'TOP',
    pads: [{ number: p.number, net: p.net, x: 0, y: 0, width: p.width * unit, height: p.height * unit, shape: p.shape ?? 'rect', throughHole: p.hole }],
  }))
  return { ...routePcb({ board, footprints, netRoles, preferredWidthsMm }), x0, y0 }
}

export async function routeSyncedPcb(
  project: EdaProject,
  sessionId: string,
  document: string,
  options: { allowPartial?: boolean } = {},
) {
  const gate = gateWrite('lceda', 'pcb.write.transactional_group')
  if (!gate.allowed) return { state: 'blocked', reason: gate.reason }

  const reader = readPcbGeometryScript(document)
  // Right after `importChanges`, pads can lag one propagation beat behind the
  // schematic and report an empty net. Re-read a few times before treating a
  // single missing pad net as a real schematic/PCB mismatch.
  let native: NativePcb | null = null
  let readFailure: string | null = null
  let mismatches: string[] = []
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1200))
    const read = await invokeScript(reader + 'return await readBoard();', { sessionId, mutating: false })
    if (!read.ok || !read.value) {
      readFailure = read.error?.message ?? '读取真实焊盘失败'
      continue
    }
    native = read.value as NativePcb
    mismatches = comparePadNets(native, project)
    if (!mismatches.length) break
  }
  if (!native) return { state: 'blocked', reason: readFailure ?? '读取真实焊盘失败' }
  if (mismatches.length) return { state: 'blocked', reason: '原理图与 PCB 焊盘网络不一致', mismatches }
  const issue = native.stack ? stackIssue(native.stack,project.board.layers) : '未取得真实叠层'
  if (issue) return { state: 'blocked', reason: issue }
  if (native.regions || native.fills || native.pours)
    return { state: 'blocked', reason: '板上有禁布区或铜区，请使用保留区域约束的分阶段布线流程' }
  if (native.copper || native.vias) return { state: 'blocked', reason: 'PCB 已有铜线或过孔，需先保留现有布线并单独处理增量' }
  const netRoles = resolveProjectNetRoles(project)
  const plan = solveLivePcb(native, project.board, netRoles)
  if (!plan.tracks.length) return { state: 'blocked', reason: '本地布线未产出任何走线' }
  const partial = plan.connectivity.openConnections > 0
  if (partial && !options.allowPartial) {
    return { state: 'blocked', reason: '本地布线未接通全部焊盘', ...plan.connectivity }
  }
  const trackNetLen = (net: string) => plan.tracks
    .filter(track => track.net === net)
    .reduce((length, track) => length + track.points.slice(1).reduce((sum, point, index) =>
      sum + Math.hypot(point.x - track.points[index].x, point.y - track.points[index].y), 0), 0)
  const usbCheckPairs = netRoles.usbPairs.length
    ? netRoles.usbPairs
    : [{ pairId: 'usb:legacy', netP: 'USB_DP', netN: 'USB_DM', status: 'resolved' as const, thresholds: { legacyLiveRouteLimitMm: 2.0, activeScreeningLimitMm: 1.2 } }]
  const usbLengths: number[] = []
  for (const pair of usbCheckPairs) {
    if (pair.status === 'needs_review' && netRoles.usbPairs.length) {
      return { state: 'blocked', reason: `USB 差分对 ${pair.netP}/${pair.netN} 待人工复核：${pair.unresolvedReason ?? '识别未决'}` }
    }
    const lenP = trackNetLen(pair.netP)
    const lenN = trackNetLen(pair.netN)
    if (lenP > 0 && lenN > 0) {
      usbLengths.push(lenP, lenN)
      const limitMm = pair.thresholds.legacyLiveRouteLimitMm
      if (Math.abs(lenP - lenN) > limitMm) {
        return {
          state: 'blocked',
          reason: `${pair.netP}/${pair.netN} 全网总长差超出旧实机路由容限（${limitMm} mm，工作台分支初筛为 ${pair.thresholds.activeScreeningLimitMm} mm）`,
          usbLengths: [lenP, lenN],
        }
      }
    }
  }
  const write = await invokeScript(reader + `
const before = ${JSON.stringify(native)};
const plan = ${JSON.stringify(plan)};
const fresh = await readBoard();
const fpOf = (b) => ({
  stack:b.stack, regions:b.regions, pours:b.pours, fills:b.fills, outline:b.outline, project:b.project, document:b.document,
  copper: Number(b?.copper || 0),
  vias: Number(b?.vias || 0),
  comps: Array.isArray(b?.components) ? b.components.length : 0,
  pads: (Array.isArray(b?.pads) ? b.pads : []).map((p) => JSON.stringify([p.ref,p.number,p.net,p.x,p.y,p.layer,p.hole,p.shape,p.width,p.height])).sort().join('|'),
});
if (JSON.stringify(fpOf(fresh)) !== JSON.stringify(fpOf(before))) throw new Error('PCB 已变化，请重新计算走线');
const group = await eda.pcb_Document.beginCommandGroup('本地 AI 布线');
if (!group?.groupId) throw new Error('无法取得命令组');
const x = p => plan.x0 + p.x / 0.0254;
const y = p => plan.y0 + p.y / 0.0254;
let segments = 0;
try {
  for (const track of plan.tracks) {
    if(!['TOP','BOTTOM'].includes(track.layer)) throw Error('受保护的内层不能写入普通信号线');
    for (let i=1;i<track.points.length;i++) {
      const a=track.points[i-1], b=track.points[i];
      const made=await eda.pcb_PrimitiveLine.create(track.net,track.layer==='TOP'?1:2,x(a),y(a),x(b),y(b),track.widthMm/0.0254,false);
      if (!made) throw new Error('无法写入走线 '+track.net);
      segments++;
    }
  }
  for (const via of plan.vias) {
    if (!await eda.pcb_PrimitiveVia.create(via.net,x(via),y(via),via.drillMm/0.0254,via.outerMm/0.0254)) throw new Error('无法写入过孔 '+via.net);
  }
  if (!await eda.pcb_Document.commitCommandGroup(group.groupId)) throw new Error('提交失败');
} catch(e) {
  await eda.pcb_Document.rollbackCommandGroup(group.groupId);
  throw e;
}
return { segments, vias:plan.vias.length };
`, { sessionId, mutating: true, timeoutMs: 300_000 })
  if (!write.ok) return { state: 'blocked', reason: write.error?.message ?? '走线写入失败' }
  const verify = await invokeScript(reader + `
const verifiedDocument = await activate();
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  const busy = s && typeof s === 'object' && (s.running === true || s.status === 'running' || s.isCalculating === true);
  if (!busy) break;
  if (i === 19) throw Error("飞线计算超时");
  await new Promise(r => setTimeout(r, 800));
}
const rats = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc && (drc.violations || drc.items)) ? (drc.violations || drc.items) : [];
if (!Number.isSafeInteger(rats?.total) || rats.total < 0 || !(Array.isArray(drc) || Array.isArray(drc?.violations) || Array.isArray(drc?.items))) throw Error('飞线或官方 DRC 结果缺失');
if ((await eda.dmt_SelectControl.getCurrentDocumentInfo()).uuid !== verifiedDocument) throw Error('复读期间目标已切换');
const summary = list.slice(0, 80).map(v => ({ type: v.errorType ?? v.type ?? v.ruleName ?? null, x: v.x ?? null, y: v.y ?? null, desc: v.description ?? v.message ?? null }));
return { ratlines: rats?.total ?? null, drcCount: Math.max(drc.totalCount ?? 0,list.length), drcSummary: summary };
`, { sessionId, mutating: false })
  const report = verify.value as {ratlines?: number; drcCount?: number; drcSummary?: unknown[]} | undefined
  return {
    state: verify.ok && report?.ratlines === 0 && report?.drcCount === 0 && !partial ? 'verified' : 'review',
    partial,
    requiredConnections: plan.connectivity.requiredConnections,
    plannedOpenConnections: plan.connectivity.openConnections,
    plannedGaps: plan.connectivity.gaps.map(gap => ({ net: gap.net, islands: gap.islands })),
    usbLengths,
    ...(write.value as {segments:number; vias:number}), ...report,
  }
}

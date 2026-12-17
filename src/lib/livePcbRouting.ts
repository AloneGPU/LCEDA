import { invokeScript } from './lcedaExecutor'
import { routePcb } from './pcbRouter'
import { gateWrite } from '../domain/capabilities'
import type { EdaProject, PcbFootprint } from '../types/eda'

const unit = 0.0254
interface NativePad {
  number: string; net: string; x: number; y: number; width: number; height: number; layer: number; hole: boolean; ref?: string
}
export interface NativePcb {
  project: string; document: string; pads: NativePad[]; copper: number; vias: number
  outline: Array<{ x: number; y: number }>
}

export function readPcbGeometryScript(document?: string) {
  return `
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
    const a = (Number(p.getState_Rotation() || 0) + Number(g[3] || 0)) * Math.PI / 180;
    return { number: p.getState_PadNumber(), net: p.getState_Net() || '', x: p.getState_X(), y: p.getState_Y(),
      width: Math.abs(g[1] * Math.cos(a)) + Math.abs(g[2] * Math.sin(a)),
      height: Math.abs(g[1] * Math.sin(a)) + Math.abs(g[2] * Math.cos(a)), layer:p.getState_Layer(),
      hole: Array.isArray(p.getState_Hole()) };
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
  const coordinates = outlines[0].getState_Polygon().polygon.filter(x => typeof x === 'number');
  if (coordinates.length < 6 || coordinates.length % 2) throw new Error('无法读取板框坐标');
  const outline = [];
  for (let i = 0; i < coordinates.length; i += 2) outline.push({x:coordinates[i],y:coordinates[i+1]});
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo()).uuid !== document) throw new Error('读取期间 PCB 图页发生切换');
  const copper = (await eda.pcb_PrimitiveLine.getAll()).filter(p => [1, 2].includes(p.getState_Layer())).length;
  return {project:project.uuid,document,pads,copper,vias:(await eda.pcb_PrimitiveVia.getAll()).length,outline};
};
`;
}

export function comparePadNets(native: NativePcb, project: EdaProject) {
  const pads = native.pads
  const matches = new Map(pads.filter(p => p.ref).map(p => [p.ref + '.' + p.number, p.net]))
  const mismatches: string[] = []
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

export function solveLivePcb(native: NativePcb, rules: EdaProject['board']) {
  const x0 = Math.min(...native.outline.map(p => p.x)), y0 = Math.min(...native.outline.map(p => p.y))
  const outline = native.outline.map(p => ({ x: (p.x - x0) * unit, y: (p.y - y0) * unit }))
  const board = { ...rules, outline, widthMm: Math.max(...outline.map(p => p.x)), heightMm: Math.max(...outline.map(p => p.y)) }
  const footprints: PcbFootprint[] = native.pads.map((p, i) => ({
    id: 'pad-' + i, designator: p.ref ?? 'Pad' + i, name: p.number, package: '',
    x: (p.x - x0) * unit, y: (p.y - y0) * unit, width: p.width * unit, height: p.height * unit,
    rotation: 0, layer: p.layer === 2 ? 'BOTTOM' : 'TOP',
    pads: [{ number: p.number, net: p.net, x: 0, y: 0, width: p.width * unit, height: p.height * unit, shape: 'rect', throughHole: p.hole }],
  }))
  return { ...routePcb({ board, footprints }), x0, y0 }
}

export async function routeSyncedPcb(
  project: EdaProject,
  sessionId: string,
  document: string,
  options: { allowPartial?: boolean } = {},
) {
  const gate = gateWrite('lceda', 'pcb.write.transactional_group')
  if (!gate.allowed) return { state: 'blocked', reason: gate.reason }
  if (project.board.layers !== 2) return { state: 'blocked', reason: '本地真机布线当前支持双层板' }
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
  if (native.copper || native.vias) return { state: 'blocked', reason: 'PCB 已有铜线或过孔，需先保留现有布线并单独处理增量' }
  const plan = solveLivePcb(native, project.board)
  if (!plan.tracks.length) return { state: 'blocked', reason: '本地布线未产出任何走线' }
  const partial = plan.connectivity.openConnections > 0
  if (partial && !options.allowPartial) {
    return { state: 'blocked', reason: '本地布线未接通全部焊盘', ...plan.connectivity }
  }
  const usbLengths = ['USB_DP', 'USB_DM'].map(net => plan.tracks
    .filter(track => track.net === net)
    .reduce((length, track) => length + track.points.slice(1).reduce((sum, point, index) =>
      sum + Math.hypot(point.x - track.points[index].x, point.y - track.points[index].y), 0), 0))
  if (usbLengths.every(length => length > 0) && Math.abs(usbLengths[0] - usbLengths[1]) > 2) {
    return { state: 'blocked', reason: 'USB_DP/DM 长度差超出 USB 2.0 全速容限（2 mm）', usbLengths }
  }
  const write = await invokeScript(reader + `
const before = ${JSON.stringify(native)};
const plan = ${JSON.stringify(plan)};
const fresh = await readBoard();
if (JSON.stringify(fresh) !== JSON.stringify(before)) throw new Error('PCB 已变化，请重新计算走线');
const group = await eda.pcb_Document.beginCommandGroup('本地 AI 布线');
if (!group?.groupId) throw new Error('无法取得命令组');
const x = p => plan.x0 + p.x / 0.0254;
const y = p => plan.y0 + p.y / 0.0254;
let segments = 0;
try {
  for (const track of plan.tracks) {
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
await activate();
try { await eda.pcb_Document.startCalculatingRatline(); } catch (e) {}
await new Promise(r => setTimeout(r, 2500));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  const busy = s && typeof s === 'object' && (s.running === true || s.status === 'running' || s.isCalculating === true);
  if (!busy) break;
  await new Promise(r => setTimeout(r, 800));
}
const rats = await eda.pcb_Document.getRatlines();
const drc = await eda.pcb_Drc.checkDetailed();
const list = Array.isArray(drc) ? drc : (drc && (drc.violations || drc.items)) ? (drc.violations || drc.items) : [];
const summary = list.slice(0, 80).map(v => ({ type: v.errorType ?? v.type ?? v.ruleName ?? null, x: v.x ?? null, y: v.y ?? null, desc: v.description ?? v.message ?? null }));
return { ratlines: rats?.total ?? null, drcCount: (drc && drc.totalCount) ?? list.length, drcSummary: summary };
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

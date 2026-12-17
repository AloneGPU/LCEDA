import { invokeScript } from '../mcp/lceda-core.mjs';
import { writeFile } from 'node:fs/promises';

const sessionId = process.argv[2];
if (!sessionId) throw new Error('An explicit editor session ID is required.');
const readBoard = String.raw`
const item = await eda.dmt_Project.getCurrentProjectInfo();
const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
const boards = await eda.dmt_Pcb.getAllPcbsInfo();
if (item?.friendlyName !== 'AIEDA') return { item, active, boards };
const target = boards.find(b => b.name === 'PCB1');
if (!target) throw new Error('PCB1 is missing');
const restore = active?.documentUuid || active?.uuid;
try {
  const tab = await eda.dmt_EditorControl.openDocument(target.uuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tab || target.uuid, 15000);
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  const get = (o, k) => typeof o['getState_'+k] === 'function' ? o['getState_'+k]() : undefined;
  const pad = p => ({ id:p.globalIndex || get(p,'PrimitiveId'), num:get(p,'PadNumber'), net:get(p,'Net'), x:get(p,'X'), y:get(p,'Y'), layer:get(p,'Layer'), geom:get(p,'Pad'), rot:get(p,'Rotation'), hole:get(p,'Hole') });
  const a = await eda.pcb_PrimitiveComponent.getAll();
  const parts = await Promise.all(a.map(async c => {
    const id = c.globalIndex || get(c,'PrimitiveId');
    const pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(id);
    return {id, ref:get(c,'Designator'), name:get(c,'Name'), x:get(c,'X'), y:get(c,'Y'), rotation:get(c,'Rotation'), layer:get(c,'Layer'), pins:(pins || []).map(pad)};
  }));
  const pads=(await eda.pcb_PrimitivePad.getAll()).map(pad);
  const outline=(await eda.pcb_PrimitivePolyline.getAll()).filter(o=>get(o,'Layer')===11).map(o=>get(o,'Polygon'));
  const rats=await eda.pcb_Document.getRatlines();
  const lines=await eda.pcb_PrimitiveLine.getAll();
  const vias=await eda.pcb_PrimitiveVia.getAll();
  const pours=await eda.pcb_PrimitivePour.getAll();
  return {item, doc, target, parts, pads, outline, rats, copper:{lines:lines.length,vias:vias.length,pours:pours.length}};
} finally { if (restore && restore !== target.uuid) await eda.dmt_EditorControl.openDocument(restore); }
`;
const r = await invokeScript(readBoard, { sessionId, timeoutMs: 90000 });
if (!r.ok) throw new Error(r.error?.message);
const { item, doc, copper, parts, pads, outline, rats } = r.value;
if (item?.friendlyName !== 'AIEDA' || !parts?.length) throw new Error(JSON.stringify({item, doc, copper}));
if (process.argv[3]) await writeFile(process.argv[3], JSON.stringify(r.value, null, 2), 'utf8');
console.log(JSON.stringify({ project: item.friendlyName, doc, copper, outline, parts: parts.map(p=>[p.ref,p.pins.length,p.x,p.y,p.rotation]), padExample: pads[0], rats: {keys:Object.keys(rats ?? {}), total:rats?.total} }, null, 2));


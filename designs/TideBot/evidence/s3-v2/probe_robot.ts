import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const OUT = path.resolve('designs/TideBot/evidence/s3-v2/pre-edit-dump.json');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
const projName = proj?.name || proj?.friendlyName || '';
if (!/robot/i.test(projName)) {
  throw new Error('SAFETY ABORT: Active project is NOT robot: ' + JSON.stringify(proj));
}
const schs = await eda.dmt_Schematic.getAllSchematicsInfo();
const pages = [];
for (const s of (schs || [])) {
  for (const p of (s.page || [])) {
    pages.push({ schUuid: s.uuid, schName: s.name, pageUuid: p.uuid, pageName: p.name });
  }
}

const origDoc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
const pageDumps = [];
for (const pg of pages) {
  await eda.dmt_EditorControl.openDocument(pg.pageUuid);
  const comps = await eda.sch_PrimitiveComponent.getAll();
  const wires = await eda.sch_PrimitiveWire.getAll();
  const compRows = [];
  for (const c of (comps || [])) {
    const pid = c.getState_PrimitiveId();
    const des = typeof c.getState_Designator === 'function' ? c.getState_Designator() : '';
    const name = typeof c.getState_Name === 'function' ? c.getState_Name() : '';
    const subType = typeof c.getState_ComponentType === 'function' ? c.getState_ComponentType() : '';
    const x = typeof c.getState_X === 'function' ? c.getState_X() : null;
    const y = typeof c.getState_Y === 'function' ? c.getState_Y() : null;
    const rot = typeof c.getState_Rotation === 'function' ? c.getState_Rotation() : 0;
    const net = typeof c.getState_Net === 'function' ? c.getState_Net() : '';
    const pinsRaw = des ? await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid).catch(() => []) : [];
    const pins = (pinsRaw || []).map(pn => ({
      num: typeof pn.getState_PinNumber === 'function' ? pn.getState_PinNumber() : '',
      name: typeof pn.getState_PinName === 'function' ? pn.getState_PinName() : '',
      x: typeof pn.getState_X === 'function' ? pn.getState_X() : null,
      y: typeof pn.getState_Y === 'function' ? pn.getState_Y() : null,
      rot: typeof pn.getState_Rotation === 'function' ? pn.getState_Rotation() : 0,
      noConnect: typeof pn.getState_NoConnected === 'function' ? pn.getState_NoConnected() : false,
    }));
    compRows.push({ pid, des, name, subType, x, y, rot, net, pins });
  }
  const wireRows = (wires || []).map(w => ({
    pid: w.getState_PrimitiveId(),
    net: typeof w.getState_Net === 'function' ? w.getState_Net() : '',
    line: typeof w.getState_Line === 'function' ? w.getState_Line() : null,
  }));
  pageDumps.push({ ...pg, compCount: compRows.length, wireCount: wireRows.length, comps: compRows, wires: wireRows });
}

const codes = ['C78988', 'C2687116', 'C19274408', 'C25803', 'C31850', 'C305171'];
const devices = await eda.lib_Device.getByLcscIds(codes);
const libInfo = (devices || []).map(d => ({
  lcsc: d.supplierId || d.otherProperty?.['Supplier Part'] || '',
  name: d.name,
  uuid: d.uuid,
  libraryUuid: d.libraryUuid,
  pkg: d.footprintName || d.package || '',
  manufacturerId: d.manufacturerId || '',
}));

if (origDoc?.uuid) {
  await eda.dmt_EditorControl.openDocument(origDoc.uuid).catch(() => {});
}

return {
  project: { name: projName, uuid: proj?.uuid },
  pages,
  libInfo,
  pageDumps,
  txCapable: ['beginCommandGroup','commitCommandGroup','rollbackCommandGroup'].every(k => typeof eda.sch_Document?.[k] === 'function'),
  schApiMethods: Object.keys(eda.sch_PrimitiveComponent || {}).filter(k => /create|delete|modify|getAll/i.test(k)),
  wireApiMethods: Object.keys(eda.sch_PrimitiveWire || {}).filter(k => /create|delete|modify|getAll/i.test(k)),
  netFlagMethods: Object.keys(eda.sch_PrimitiveComponent || {}).filter(k => /Flag|Label|Port|Power|Ground/i.test(k)),
};
`;

const res = await invokeScript(script, { sessionId: SESSION_ID, mutating: false, timeoutMs: 120_000 });
if (!res.ok) {
  console.error('PROBE FAILED:', JSON.stringify(res, null, 2));
  process.exit(1);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(res.value, null, 2), 'utf8');
console.log('PROJECT:', res.value.project);
console.log('TX CAPABLE:', res.value.txCapable);
console.log('PAGES:', res.value.pages);
console.log('LIB INFO:', JSON.stringify(res.value.libInfo, null, 2));
console.log('DUMP COUNTS:', res.value.pageDumps.map(p => `${p.pageName}: ${p.compCount} comps, ${p.wireCount} wires`));
console.log('SCH METHODS:', res.value.schApiMethods);
console.log('WIRE METHODS:', res.value.wireApiMethods);
console.log('FLAG METHODS:', res.value.netFlagMethods);

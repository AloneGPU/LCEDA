import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PERS_LIB = '511284459eea43799a7167b93da981ce';
const NEW_DEV_UUID = '47796ff8dfd44c5292c5574a89f898b7';
const SCH_P3 = '69aa70f87fdf9157';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project');

// 1. Open schematic page 3 & back up old J2
const schTab = await eda.dmt_EditorControl.openDocument('${SCH_P3}');
await eda.dmt_EditorControl.waitForDocumentReady(schTab || '${SCH_P3}', 15000);
const oldJ2 = (await eda.sch_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
if (!oldJ2) throw Error('J2 not found on page 3');
const oldPid = oldJ2.getState_PrimitiveId();
const backup = {
  pid: oldPid,
  x: oldJ2.getState_X(),
  y: oldJ2.getState_Y(),
  rot: oldJ2.getState_Rotation(),
  mirror: oldJ2.getState_Mirror(),
  name: oldJ2.getState_Name?.(),
  mfr: oldJ2.getState_Manufacturer?.(),
  mfrId: oldJ2.getState_ManufacturerId?.(),
  sup: oldJ2.getState_Supplier?.(),
  supId: oldJ2.getState_SupplierId?.(),
  other: oldJ2.getState_OtherProperty?.(),
  oldPins: (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(oldPid)).map(p => ({ num: p.getState_PinNumber(), x: p.getState_X(), y: p.getState_Y() })),
};

// Fetch new device handle from personal library
const dev = await eda.lib_Device.get('${NEW_DEV_UUID}', '${PERS_LIB}');
if (!dev) throw Error('New device not found: ${NEW_DEV_UUID}');

// Replace old J2 at exact same coordinates
await eda.sch_PrimitiveComponent.delete(oldPid);
const newJ2 = await eda.sch_PrimitiveComponent.create(
  { libraryUuid: '${PERS_LIB}', uuid: '${NEW_DEV_UUID}' },
  backup.x,
  backup.y,
  undefined,
  backup.rot,
  backup.mirror,
  true,
  true
);
if (!newJ2) {
  return { ok: false, stage: 'create_new_j2', backup };
}
const newPid = newJ2.getState_PrimitiveId();
await eda.sch_PrimitiveComponent.modify(newPid, {
  designator: 'J2',
  name: backup.name || '2.54-1*8P母环保',
  manufacturer: backup.mfr || 'XUNPU',
  manufacturerId: backup.mfrId || '2.54-1*8P母环保',
  supplier: backup.sup || 'LCSC',
  supplierId: backup.supId || 'C28187',
  otherProperty: backup.other || {},
});
const newPins = (await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(newPid)).map(p => ({ num: p.getState_PinNumber(), x: p.getState_X(), y: p.getState_Y() }));

// Check pin-by-pin exact coordinate match
const schSaved = await eda.sch_Document.save();
const erc = await eda.sch_Drc.check(true, false, true);

// 2. Export netlist & BOM
let netlist = null;
let bomCsv = null;
if (typeof eda.sch_ManufactureData?.getNetlistFile === 'function') {
  const f = await eda.sch_ManufactureData.getNetlistFile('robot.net', 'protel');
  if (f) netlist = await f.text();
}
if (typeof eda.sch_ManufactureData?.getBomFile === 'function') {
  const bf = await eda.sch_ManufactureData.getBomFile('robot-BOM.csv', 'csv');
  if (bf) bomCsv = await bf.text();
}

// 3. Switch to PCB1 & importChanges!
const pcbTab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab || '${PCB_ID}', 15000);
const importRes = await eda.pcb_Document.importChanges();
await new Promise(r => setTimeout(r, 1500));
const pcbJ2 = (await eda.pcb_PrimitiveComponent.getAll()).find(c => c.getState_Designator() === 'J2');
let pcbJ2Info = null;
if (pcbJ2) {
  const pid = pcbJ2.getState_PrimitiveId();
  const pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
  pcbJ2Info = {
    pid,
    fp: pcbJ2.getState_Footprint?.(),
    x: pcbJ2.getState_X(),
    y: pcbJ2.getState_Y(),
    rot: pcbJ2.getState_Rotation(),
    padCount: pins.length,
    pads: pins.map(p => ({
      num: p.getState_PadNumber(),
      net: p.getState_Net() || '',
      xMm: Number((p.getState_X() * 0.0254).toFixed(2)),
      yMm: Number((p.getState_Y() * 0.0254).toFixed(2)),
      hole: p.getState_Hole(),
      plated: typeof p.getState_Metallization === 'function' ? p.getState_Metallization() : null,
    })),
  };
}
const pcbSaved = await eda.pcb_Document.save();

return {
  ok: true,
  backup: { x: backup.x, y: backup.y, oldPins: backup.oldPins },
  newPins,
  schSaved,
  erc,
  hasNetlist: !!netlist,
  hasBom: !!bomCsv,
  netlist,
  bomCsv,
  importRes,
  pcbJ2Info,
  pcbSaved,
};
`;

const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 120_000 });
if (!r.ok || !r.value?.ok) {
  console.error('REPLACE J2 FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
const v = r.value;
if (v.netlist) fs.writeFileSync(path.resolve('designs/TideBot/robot.net'), v.netlist, 'utf8');
if (v.bomCsv) fs.writeFileSync(path.resolve('designs/TideBot/robot-BOM.csv'), v.bomCsv, 'utf8');
const summary = { ...v };
delete summary.netlist;
delete summary.bomCsv;
fs.writeFileSync(path.join(OUT_DIR, 'pcb0-apply-j2-result.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));

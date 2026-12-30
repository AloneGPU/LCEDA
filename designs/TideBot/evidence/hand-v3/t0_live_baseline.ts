import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';
import { gateWrite } from '../../../../src/domain/capabilities.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');
const BEFORE_DIR = path.join(OUT_DIR, 'before');
fs.mkdirSync(BEFORE_DIR, { recursive: true });

// Check gateWrite for PCB write operations upfront
const gates = {
  'component.modify': gateWrite('component.modify'),
  'pcb.route': gateWrite('pcb.route' as any),
  'pour_delete': gateWrite('pour_delete' as any),
  'schematic.write': gateWrite('schematic.write' as any),
};
console.log('GATE_WRITE CHECK:', JSON.stringify(gates));

const sessRes = await listSessions();
const sid = sessRes?.sessions?.[0]?.sessionId;
if (!sid) throw new Error('No live EasyEDA Pro session found');
console.log('SESSION:', sid, sessRes.sessions[0].title);

// 1. Capture live 4-page schematic netlist & ERC
const schScript = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);
const schs = await eda.dmt_Schematic.getAllSchematicsInfo();
const s = schs[0];
const pages = [];
for (const pg of s.page) {
  const tab = await eda.dmt_EditorControl.openDocument(pg.uuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tab || pg.uuid, 15000);
  const comps = await eda.sch_PrimitiveComponent.getAll();
  const wires = await eda.sch_PrimitiveWire.getAll();
  pages.push({ name: pg.name, uuid: pg.uuid, comps: comps.length, wires: wires.length });
}
const drc = await eda.sch_Drc.check(true, false, true);
const net = await eda.sch_Netlist.getNetlist('Protel2');
return { projUuid: proj.uuid, projName: proj.name, pages, drc, net };
`;
const schRes = await invokeScript(schScript, { sessionId: sid, mutating: false, timeoutMs: 90_000 });
if (!schRes.ok) throw new Error('liveSch failed: ' + JSON.stringify(schRes));
fs.writeFileSync(path.join(BEFORE_DIR, 'liveSch.json'), JSON.stringify(schRes.value, null, 2), 'utf8');
console.log('LIVE SCH:', { pages: schRes.value.pages, drcLen: schRes.value.drc?.length, netBytes: schRes.value.net?.length });

// 2. Backup live PCB1 source, geometry, rebuild pours, recalculate ratlines, run native DRC
const pcbScript = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;
const src = await eda.dmt_EditorControl.getDocumentSource?.('${PCB_ID}').catch(() => null)
  || await eda.pcb_Document.getDocumentSource?.().catch(() => null);
const comps = await eda.pcb_PrimitiveComponent.getAll();
const pads = await eda.pcb_PrimitivePad.getAll();
const lines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const vias = await eda.pcb_PrimitiveVia.getAll();
const pours = await eda.pcb_PrimitivePour.getAll().catch(() => []);
const regions = await eda.pcb_PrimitiveRegion.getAll().catch(() => []);
const parts = comps.map(c => ({
  des: c.getState_Designator(),
  pid: c.getState_PrimitiveId(),
  x: +(c.getState_X()/MM).toFixed(4),
  y: +(c.getState_Y()/MM).toFixed(4),
  rot: c.getState_Rotation(),
  lay: c.getState_Layer(),
  uid: c.getState_UniqueId?.() || '',
  lcsc: c.getState_SupplierId?.() || '',
  fp: c.getState_FootprintName?.() || '',
}));
const lineArr = lines.map(l => [
  l.getState_PrimitiveId(),
  l.getState_Net() || '',
  l.getState_Layer(),
  +(l.getState_StartX()/MM).toFixed(4),
  +(l.getState_StartY()/MM).toFixed(4),
  +(l.getState_EndX()/MM).toFixed(4),
  +(l.getState_EndY()/MM).toFixed(4),
  l.getState_LineWidth(),
]);
const viaArr = vias.map(v => ({
  id: v.getState_PrimitiveId(),
  net: v.getState_Net() || '',
  x: +(v.getState_X()/MM).toFixed(4),
  y: +(v.getState_Y()/MM).toFixed(4),
  hole: v.getState_HoleDiameter(),
  dia: v.getState_Diameter(),
}));
const padArr = pads.map(p => ({
  id: p.getState_PrimitiveId(),
  num: String(p.getState_PadNumber() || ''),
  net: p.getState_Net() || '',
  lay: p.getState_Layer(),
  x: +(p.getState_X()/MM).toFixed(4),
  y: +(p.getState_Y()/MM).toFixed(4),
  rot: p.getState_Rotation(),
  pad: p.getState_Pad(),
}));

await eda.pcb_PrimitivePour.rebuildAllCopperRegions().catch(() => {});
await new Promise(r => setTimeout(r, 1200));
await eda.pcb_Document.startCalculatingRatline();
await new Promise(r => setTimeout(r, 2000));
for (let i = 0; i < 20; i++) {
  const s = await eda.pcb_Document.getCalculatingRatlineStatus();
  if (!(s && (s.running === true || s.status === 'running' || s.isCalculating === true))) break;
  await new Promise(r => setTimeout(r, 700));
}
const rats = await eda.pcb_Document.getRatlines();
const drcRaw = await eda.pcb_Drc.checkDetailed();
const drcList = Array.isArray(drcRaw) ? drcRaw : (drcRaw?.violations || drcRaw?.items || []);
const dr = {
  state: drcList.length === 0 && (rats?.total ?? 0) === 0 ? 'passed' : 'failed',
  count: drcList.length,
  air: rats?.total ?? null,
  parts: comps.length,
  tracks: lines.length,
  vias: vias.length,
  pours: pours.length,
  regions: regions.length,
  violations: drcList,
  ratlines: rats?.items || [],
};
return {
  src: typeof src === 'string' ? src : null,
  pcb: { parts, lines: lineArr, vias: viaArr, pads: padArr },
  dr,
};
`;
const pcbRes = await invokeScript(pcbScript, { sessionId: sid, mutating: false, timeoutMs: 120_000 });
if (!pcbRes.ok) throw new Error('livePCB failed: ' + JSON.stringify(pcbRes));
if (pcbRes.value.src) {
  fs.writeFileSync(path.join(BEFORE_DIR, 'liveSource.json'), JSON.stringify({ src: pcbRes.value.src }, null, 2), 'utf8');
}
fs.writeFileSync(path.join(BEFORE_DIR, 'livePCB.json'), JSON.stringify(pcbRes.value.pcb, null, 2), 'utf8');
fs.writeFileSync(path.join(BEFORE_DIR, 'liveDR.json'), JSON.stringify(pcbRes.value.dr, null, 2), 'utf8');
console.log('LIVE PCB:', {
  parts: pcbRes.value.dr.parts, tracks: pcbRes.value.dr.tracks, vias: pcbRes.value.dr.vias,
  pours: pcbRes.value.dr.pours, regions: pcbRes.value.dr.regions,
  air: pcbRes.value.dr.air, drcCount: pcbRes.value.dr.count, state: pcbRes.value.dr.state,
  hasSource: !!pcbRes.value.src,
});

// 3. Workbench live/capture & v1/tools/audit
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: sid,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-Rear-Display-LiveCheck',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.1524, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
if (!capResp.ok || !capJson?.project) throw new Error('capture failed: ' + capResp.status);
fs.writeFileSync(path.join(BEFORE_DIR, 'capture.json'), JSON.stringify(capJson, null, 2), 'utf8');

const auditResp = await fetch('http://127.0.0.1:3102/api/v1/tools/audit', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ project: capJson.project }),
});
const auditJson = await auditResp.json();
fs.writeFileSync(path.join(BEFORE_DIR, 'audit.json'), JSON.stringify(auditJson, null, 2), 'utf8');
console.log('WORKBENCH AUDIT SUMMARY:', auditJson.summary);
console.log('WORKBENCH WARNINGS:', (auditJson.findings || []).filter((f: any) => f.severity === 'warning' || f.severity === 'error').map((f: any) => ({ id: f.id, code: f.code, sev: f.severity, title: f.title })));

// 4. Compare live vs hand-v2 baseline
const v2DR = JSON.parse(fs.readFileSync(path.resolve('designs/TideBot/evidence/hand-v2/rearFinalDR.json'), 'utf8'));
const v2Audit = JSON.parse(fs.readFileSync(path.resolve('designs/TideBot/evidence/hand-v2/audit.json'), 'utf8'));
const diff = {
  parts: [v2DR.parts, pcbRes.value.dr.parts],
  tracks: [v2DR.tracks, pcbRes.value.dr.tracks],
  vias: [v2DR.vias, pcbRes.value.dr.vias],
  air: [v2DR.air, pcbRes.value.dr.air],
  drcCount: [v2DR.count, pcbRes.value.dr.count],
  auditSummary: [v2Audit.summary, auditJson.summary],
};
console.log('DIFF VS HAND-V2:', JSON.stringify(diff));

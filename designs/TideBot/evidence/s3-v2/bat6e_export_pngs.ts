import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

const sessRes = await listSessions();
const SESSION_ID = sessRes?.sessions?.[0]?.sessionId;
if (!SESSION_ID) throw new Error('No live EasyEDA Pro session found');

const exportScript = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const out = { p1: null, p2: null, p3: null, pcb: null };
const s = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
for (const [key, idx] of [['p1', 0], ['p2', 1], ['p3', 2]]) {
  const pg = s.page[idx];
  const a = await eda.sch_Document.renderRegion({
    projectId: s.parentProjectUuid, schematicName: s.name, pageName: pg.name,
    region: { minX: 0, minY: 0, maxX: 1170, maxY: 830 }, width: 2200, format: 'png',
  }).catch(() => null);
  if (a?.ok && a.value) {
    const d = new Uint8Array(await a.value.arrayBuffer());
    let b = '';
    for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
    out[key] = { pageName: pg.name, b64: btoa(b), size: d.length };
  }
}
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
if (typeof eda.pcb_Document.renderRegion === 'function') {
  const a = await eda.pcb_Document.renderRegion({
    region: { minX: -260, minY: -220, maxX: 2420, maxY: 2660 }, width: 2200, format: 'png',
  }).catch(() => null);
  if (a?.ok && a.value) {
    const d = new Uint8Array(await a.value.arrayBuffer());
    let b = '';
    for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
    out.pcb = { via: 'renderRegion', b64: btoa(b), size: d.length };
  }
}
if (!out.pcb && typeof eda.dmt_EditorControl.getCurrentRenderedAreaImage === 'function') {
  await eda.pcb_Document.zoomToBoardOutline?.();
  await new Promise(r => setTimeout(r, 800));
  const f = await eda.dmt_EditorControl.getCurrentRenderedAreaImage().catch(() => null);
  if (f && f.size) {
    const d = new Uint8Array(await f.arrayBuffer());
    let b = '';
    for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
    out.pcb = { via: 'getCurrentRenderedAreaImage', b64: btoa(b), size: d.length };
  }
}
return out;
`;

const expRes = await invokeScript(exportScript, { sessionId: SESSION_ID, mutating: false, timeoutMs: 120_000 });
if (!expRes.ok || !expRes.value) {
  console.error('EXPORT FAILED:', expRes);
  process.exit(1);
}
const v = expRes.value;
for (const [k, fname] of [['p1','page01.png'], ['p2','page02.png'], ['p3','page03.png'], ['pcb','pcb-preview.png']]) {
  if (v[k]?.b64) {
    fs.writeFileSync(path.join(OUT_DIR, fname), Buffer.from(v[k].b64, 'base64'));
    console.log('EXPORTED', fname, v[k].size, v[k].via || v[k].pageName || '');
  } else {
    console.log('SKIPPED', fname);
  }
}

const sha = (p: string) => fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase() : null;
const hashes = {
  'robot.net': sha(path.resolve('designs/TideBot/robot.net')),
  'robot-BOM.csv': sha(path.resolve('designs/TideBot/robot-BOM.csv')),
  'pcb-drc-final.json': sha(path.join(OUT_DIR, 'pcb-drc-final.json')),
  'pcb-codesign-audit.json': sha(path.join(OUT_DIR, 'pcb-codesign-audit.json')),
  'robot-pcb-capture.json': sha(path.join(OUT_DIR, 'robot-pcb-capture.json')),
  'bat6c-silk-result.json': sha(path.join(OUT_DIR, 'bat6c-silk-result.json')),
};
console.log('KEY HASHES:', JSON.stringify(hashes, null, 2));

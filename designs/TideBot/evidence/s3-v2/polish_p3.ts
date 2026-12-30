import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') throw Error('wrong project');
await eda.dmt_EditorControl.openDocument('69aa70f87fdf9157');
await new Promise(r => setTimeout(r, 350));
const ts = await eda.sch_PrimitiveText.getAll();
let updated = [];
for (const t of (ts || [])) {
  const c = typeof t.getState_Content === 'function' ? t.getState_Content() : '';
  if (/LIS3DH/i.test(c)) {
    const next = c.replace(/LIS3DH/ig, 'SC7A20HTR');
    await eda.sch_PrimitiveText.modify(t.getState_PrimitiveId(), { content: next });
    updated.push([c, next]);
  }
}
const saved = await eda.sch_Document.save();
const drc = await eda.sch_Drc.check(true, false, true);
const s = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
const a = await eda.sch_Document.renderRegion({
  projectId: s.parentProjectUuid, schematicName: s.name, pageName: s.page[2].name,
  region: { minX: 0, minY: 0, maxX: 1170, maxY: 830 }, width: 2400, format: 'png',
});
let b64 = null;
if (a.ok) {
  const d = new Uint8Array(await a.value.arrayBuffer());
  let b = '';
  for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
  b64 = btoa(b);
}
return { updated, saved, drc, b64 };
`;
const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: true, timeoutMs: 90_000 });
if (!r.ok) { console.error(r); process.exit(1); }
if (r.value.b64) {
  fs.writeFileSync(path.resolve('designs/TideBot/evidence/s3-v2/page03.png'), Buffer.from(r.value.b64, 'base64'));
}
console.log('POLISH OK:', { updated: r.value.updated, saved: r.value.saved, drc: r.value.drc, pngSaved: !!r.value.b64 });

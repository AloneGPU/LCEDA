import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

async function exportPagePng(pageIdx: number, outFile: string) {
  const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') throw Error('wrong project');
const s = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
const pg = s.page[${pageIdx}];
const a = await eda.sch_Document.renderRegion({
  projectId: s.parentProjectUuid,
  schematicName: s.name,
  pageName: pg.name,
  region: { minX: 0, minY: 0, maxX: 1170, maxY: 830 },
  width: 2400,
  format: 'png',
});
if (!a.ok) return a;
const d = new Uint8Array(await a.value.arrayBuffer());
let b = '';
for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
return { ok: true, pageName: pg.name, b64: btoa(b), size: d.length };
`;
  const r = await invokeScript(script, { sessionId: SESSION_ID, mutating: false, timeoutMs: 120_000 });
  if (!r.ok || !r.value?.b64) {
    console.error(`PNG export page ${pageIdx} failed:`, r.error || r.value);
    return false;
  }
  const buf = Buffer.from(r.value.b64, 'base64');
  fs.writeFileSync(path.join(OUT_DIR, outFile), buf);
  console.log(`Exported ${outFile} (${r.value.pageName}): ${buf.length} bytes`);
  return true;
}

await exportPagePng(0, 'page01.png');
await exportPagePng(1, 'page02.png');
await exportPagePng(2, 'page03.png');

// Also try exporting fresh schematic PDF if API available
const pdfScript = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== 'e62d3a55a0bd40afa99c1502b3ee01c5') throw Error('wrong project');
if (typeof eda.sch_ManufactureData?.getPdfFile !== 'function') return { ok: false, reason: 'no getPdfFile' };
const f = await eda.sch_ManufactureData.getPdfFile('robot-schematic-v2.pdf');
if (!f || !f.size) return { ok: false, reason: 'empty pdf' };
const d = new Uint8Array(await f.arrayBuffer());
let b = '';
for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
return { ok: true, size: d.length, b64: btoa(b) };
`;
const pdfRes = await invokeScript(pdfScript, { sessionId: SESSION_ID, mutating: false, timeoutMs: 120_000 });
if (pdfRes.ok && pdfRes.value?.ok && pdfRes.value.b64) {
  const buf = Buffer.from(pdfRes.value.b64, 'base64');
  fs.writeFileSync(path.resolve('designs/TideBot/robot-schematic.pdf'), buf);
  console.log(`Exported robot-schematic.pdf: ${buf.length} bytes`);
} else {
  console.log('PDF export skipped/info:', pdfRes.value?.reason || pdfRes.error);
}

import fs from 'node:fs';
import path from 'node:path';
import { invokeScript } from '../../../../src/lib/lcedaExecutor.ts';

const SESSION_ID = 'da39c1b5-347e-4e4e-88ed-58192e2f33eb';
const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const ENC_DIR = path.resolve('designs/TideBot/enclosure');
fs.mkdirSync(ENC_DIR, { recursive: true });

// 1. Live capture of final PCB1 -> robot-pcb-capture.json
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2-Mic',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.16, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
if (!capResp.ok || !capJson?.project) {
  console.error('CAPTURE FAILED:', capResp.status, capJson);
  process.exit(1);
}
const project = capJson.project;
fs.writeFileSync(path.join(OUT_DIR, 'robot-pcb-capture.json'), JSON.stringify(project, null, 2), 'utf8');
console.log('CAPTURED:', {
  widthMm: project.board?.widthMm,
  heightMm: project.board?.heightMm,
  footprints: project.pcb?.footprints?.length,
  tracks: project.pcb?.tracks?.length,
  vias: project.pcb?.vias?.length,
  zones: project.pcb?.zones?.length,
});

// 2. 62-rule co-design audit -> pcb-codesign-audit.json
const auditResp = await fetch('http://127.0.0.1:3102/api/v1/tools/audit', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ project }),
});
const auditJson = await auditResp.json();
fs.writeFileSync(path.join(OUT_DIR, 'pcb-codesign-audit.json'), JSON.stringify(auditJson, null, 2), 'utf8');
console.log('AUDIT:', {
  status: auditResp.status,
  score: auditJson?.score ?? auditJson?.result?.score,
  summary: auditJson?.summary ?? auditJson?.result?.summary,
  counts: auditJson?.counts ?? auditJson?.result?.counts,
  keys: Object.keys(auditJson || {}),
});

// 3. Export PCB preview PNG + refreshed schematic page02.png / page03.png
const exportScript = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const out = { pcb: null, p2: null, p3: null, pcbMethods: [] };
// Schematic page02 & page03
const s = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
for (const [key, idx] of [['p2', 1], ['p3', 2]]) {
  const pg = s.page[idx];
  const a = await eda.sch_Document.renderRegion({
    projectId: s.parentProjectUuid, schematicName: s.name, pageName: pg.name,
    region: { minX: 0, minY: 0, maxX: 1170, maxY: 830 }, width: 2200, format: 'png',
  }).catch(e => ({ ok: false, err: String(e) }));
  if (a?.ok && a.value) {
    const d = new Uint8Array(await a.value.arrayBuffer());
    let b = '';
    for (let k = 0; k < d.length; k += 4096) b += String.fromCharCode(...d.slice(k, k + 4096));
    out[key] = { pageName: pg.name, b64: btoa(b), size: d.length };
  }
}
// PCB1 preview
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
out.pcbMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(eda.pcb_Document || {})).filter(k => /render|image|png|svg|export|shot|zoom/i.test(k));
if (typeof eda.pcb_Document.renderRegion === 'function') {
  const a = await eda.pcb_Document.renderRegion({
    region: { minX: -100, minY: -100, maxX: 2100, maxY: 2350 }, width: 2000, format: 'png',
  }).catch(e => ({ ok: false, err: String(e) }));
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
if (expRes.ok && expRes.value) {
  const v = expRes.value;
  if (v.p2?.b64) { fs.writeFileSync(path.join(OUT_DIR, 'page02.png'), Buffer.from(v.p2.b64, 'base64')); console.log('EXPORTED page02.png:', v.p2.size); }
  if (v.p3?.b64) { fs.writeFileSync(path.join(OUT_DIR, 'page03.png'), Buffer.from(v.p3.b64, 'base64')); console.log('EXPORTED page03.png:', v.p3.size); }
  if (v.pcb?.b64) { fs.writeFileSync(path.join(OUT_DIR, 'pcb-preview.png'), Buffer.from(v.pcb.b64, 'base64')); console.log('EXPORTED pcb-preview.png:', v.pcb.via, v.pcb.size); }
  else console.log('PCB IMAGE EXPORT SKIPPED, methods:', v.pcbMethods);
}

// 4. Generate purpose-driven 3D printable enclosure via local workbench API
const encResp = await fetch('http://127.0.0.1:3102/api/v1/tools/enclosure-design', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    project,
    purpose: '桌面电子宠物 TideBot 外壳，居中适配 1.54寸 ST7789 IPS 屏幕（显示区 27.72x27.72mm，排针侧高 11.30mm）、底部 Type-C 接口、左下外接咪头拾音引线位、右侧按键与触摸、左侧 ESP32-S3 天线净空',
    presetId: 'desktop_instrument',
    wallMm: 2.0,
    bottomHeadroomMm: 4.0,
    topHeadroomMm: 14.5,
    mountingEars: false,
    ventSlots: true,
    sealLip: true,
  }),
});
const encJson = await encResp.json();
console.log('ENCLOSURE RESP:', encResp.status, Object.keys(encJson || {}));
fs.writeFileSync(path.join(OUT_DIR, 'enclosure-api-resp.json'), JSON.stringify(encJson, null, 2), 'utf8');

// Copy all 6 generated files into designs/TideBot/enclosure/
const filesObj = encJson?.files || encJson?.artifacts || encJson?.result?.files || {};
const dirHint = encJson?.outputDir || encJson?.outDir || encJson?.dir || encJson?.result?.outputDir;
const copied: Array<{ name: string; bytes: number; triangles?: number }> = [];
const wanted = ['preview.stl', 'base.stl', 'lid.stl', 'enclosure.scad', 'enclosure_build123d.py', 'spec.json'];
for (const name of wanted) {
  const dst = path.join(ENC_DIR, name);
  const srcPath = filesObj[name] || (dirHint ? path.join(dirHint, name) : null);
  if (typeof srcPath === 'string' && fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, dst);
  } else if (typeof encJson?.contents?.[name] === 'string') {
    fs.writeFileSync(dst, encJson.contents[name], 'utf8');
  } else if (name === 'spec.json' && encJson?.spec) {
    fs.writeFileSync(dst, JSON.stringify(encJson.spec, null, 2), 'utf8');
  }
  if (fs.existsSync(dst)) {
    const stat = fs.statSync(dst);
    let triangles: number | undefined;
    if (name.endsWith('.stl') && stat.size >= 84) {
      triangles = fs.readFileSync(dst).readUInt32LE(80);
    }
    copied.push({ name, bytes: stat.size, ...(triangles !== undefined ? { triangles } : {}) });
  }
}
console.log('ENCLOSURE FILES COPIED:', copied);
console.log('ENCLOSURE SPEC STANDOFFS:', encJson?.spec?.mountingHoles ?? encJson?.spec?.standoffs ?? null);

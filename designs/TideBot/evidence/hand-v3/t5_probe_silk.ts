import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/hand-v3');

const sessRes = await listSessions();
const sid = sessRes?.sessions?.[0]?.sessionId;
if (!sid) throw new Error('No live EasyEDA Pro session found');

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;

const strs = await eda.pcb_PrimitiveString.getAll();
const one = strs[0];
const proto = one ? Object.getOwnPropertyNames(Object.getPrototypeOf(one)).filter(k => k.startsWith('getState_')) : [];
const allStrs = strs.map(s => ({
  id: s.getState_PrimitiveId(),
  text: s.getState_Text(),
  lay: s.getState_Layer(),
  x: +(s.getState_X() / MM).toFixed(3),
  y: +(s.getState_Y() / MM).toFixed(3),
  fs: s.getState_FontSize(),
  lw: s.getState_LineWidth(),
  rot: s.getState_Rotation?.(),
  align: s.getState_AlignMode?.(),
  font: s.getState_FontName?.(),
  mirror: s.getState_Mirror?.(),
  rev: s.getState_Reverse?.(),
}));

const pads = await eda.pcb_PrimitivePad.getAll();
const padBoxes = pads.map(p => {
  const g = p.getState_Pad();
  const w = Array.isArray(g) && typeof g[1] === 'number' && Number.isFinite(g[1]) ? g[1] : 20;
  const h = Array.isArray(g) && typeof g[2] === 'number' && Number.isFinite(g[2]) ? g[2] : 20;
  const rot = Math.round(p.getState_Rotation() || 0) % 180;
  const hw = ((rot === 90 ? h : w) / 2) / MM;
  const hh = ((rot === 90 ? w : h) / 2) / MM;
  const x = p.getState_X() / MM, y = p.getState_Y() / MM;
  return {
    lay: p.getState_Layer(),
    net: p.getState_Net(),
    x0: +(x - hw).toFixed(3),
    x1: +(x + hw).toFixed(3),
    y0: +(y - hh).toFixed(3),
    y1: +(y + hh).toFixed(3),
    cx: +x.toFixed(3),
    cy: +y.toFixed(3),
  };
});

// Check available bbox/layer-visibility APIs on eda
const strMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(eda.pcb_PrimitiveString));
const docMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(eda.pcb_Document)).filter(k => /layer|vis|zoom|bbox|bound|select/i.test(k));
const layerApiKeys = Object.keys(eda).filter(k => /layer/i.test(k));
const layerMethods = eda.pcb_Layer ? Object.getOwnPropertyNames(Object.getPrototypeOf(eda.pcb_Layer)) : [];

// Check getBBox if exists on primitive string
let sampleBbox = null;
try {
  if (typeof eda.pcb_PrimitiveString.getBBox === 'function') sampleBbox = await eda.pcb_PrimitiveString.getBBox(one.getState_PrimitiveId());
  else if (typeof one.getBBox === 'function') sampleBbox = await one.getBBox();
} catch (e) { sampleBbox = 'err:' + String(e); }

return {
  proto,
  totalStrs: allStrs.length,
  sampleStr: allStrs[0],
  sampleBbox,
  strMethods,
  docMethods,
  layerApiKeys,
  layerMethods,
  allStrs,
  totalPads: padBoxes.length,
  padBoxes,
  modifySig: String(eda.pcb_PrimitiveString.modify).slice(0, 400),
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: false, timeoutMs: 30_000 });
if (!r.ok) {
  console.error('PROBE FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
fs.writeFileSync(path.join(OUT_DIR, 't5-silk-probe.json'), JSON.stringify(r.value, null, 2), 'utf8');
console.log('PROTO:', r.value.proto);
console.log('TOTAL STRS:', r.value.totalStrs, '| TOTAL PADS:', r.value.totalPads);
console.log('SAMPLE STR:', r.value.sampleStr);
console.log('SAMPLE BBOX:', r.value.sampleBbox);
console.log('LAYER API KEYS:', r.value.layerApiKeys);
console.log('LAYER METHODS:', r.value.layerMethods);
console.log('DOC METHODS:', r.value.docMethods);
console.log('STR METHODS:', r.value.strMethods);
console.log('MODIFY SIG:', r.value.modifySig);

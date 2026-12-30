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
const layers = await eda.pcb_Layer.getAllLayers();
const currentLayer = await eda.pcb_Layer.getCurrentLayer();
return { layers, currentLayer };
`;

const r = await invokeScript(script, { sessionId: sid, mutating: false, timeoutMs: 20_000 });
if (!r.ok) { console.error(r); process.exit(1); }
const simplified = (r.value.layers || []).map((l: any) => ({
  id: l.id,
  name: l.name,
  type: l.type,
  layerStatus: l.layerStatus,
  visible: l.visible,
}));
console.log('CURRENT LAYER:', r.value.currentLayer);
console.log('LAYERS:', simplified.slice(0, 20));
fs.writeFileSync(path.join(OUT_DIR, 't5-layers.json'), JSON.stringify(r.value, null, 2), 'utf8');

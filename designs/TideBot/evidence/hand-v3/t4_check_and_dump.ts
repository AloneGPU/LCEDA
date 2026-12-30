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
if (proj?.uuid !== '${PROJ_UUID}') throw Error('wrong project');
const tab = await eda.dmt_EditorControl.openDocument('${PCB_ID}');
await eda.dmt_EditorControl.waitForDocumentReady(tab || '${PCB_ID}', 15000);
const MM = 1 / 0.0254;
const comps = await eda.pcb_PrimitiveComponent.getAll();
const pads = await eda.pcb_PrimitivePad.getAll();
const lines = (await eda.pcb_PrimitiveLine.getAll()).filter(l => [1, 2].includes(l.getState_Layer()));
const vias = await eda.pcb_PrimitiveVia.getAll();
const rats = await eda.pcb_Document.getRatlines();
const drcRaw = await eda.pcb_Drc.checkDetailed();
const drcList = Array.isArray(drcRaw) ? drcRaw : (drcRaw?.violations || drcRaw?.items || []);
const viaCnt = {};
for (const v of vias) { const n = v.getState_Net() || ''; viaCnt[n] = (viaCnt[n] || 0) + 1; }
return {
  parts: comps.length,
  tracks: lines.length,
  vias: vias.length,
  ratlines: rats?.total ?? null,
  drcCount: drcList.length,
  viaCnt,
  pcb: {
    lines: lines.map(l => [l.getState_PrimitiveId(), l.getState_Net()||'', l.getState_Layer(), +(l.getState_StartX()/MM).toFixed(4), +(l.getState_StartY()/MM).toFixed(4), +(l.getState_EndX()/MM).toFixed(4), +(l.getState_EndY()/MM).toFixed(4), l.getState_LineWidth()]),
    vias: vias.map(v => ({ id: v.getState_PrimitiveId(), net: v.getState_Net()||'', x: +(v.getState_X()/MM).toFixed(4), y: +(v.getState_Y()/MM).toFixed(4), hole: v.getState_HoleDiameter(), dia: v.getState_Diameter() })),
    pads: pads.map(p => ({ id: p.getState_PrimitiveId(), num: String(p.getState_PadNumber()||''), net: p.getState_Net()||'', lay: p.getState_Layer(), x: +(p.getState_X()/MM).toFixed(4), y: +(p.getState_Y()/MM).toFixed(4), rot: p.getState_Rotation(), pad: p.getState_Pad() })),
  },
};
`;

const r = await invokeScript(script, { sessionId: sid, mutating: false, timeoutMs: 60_000 });
if (!r.ok) { console.error('CHECK FAILED:', JSON.stringify(r, null, 2)); process.exit(1); }
fs.writeFileSync(path.join(OUT_DIR, 'mid-pcb-snapshot.json'), JSON.stringify(r.value.pcb), 'utf8');
console.log('LIVE STATE:', {
  parts: r.value.parts,
  tracks: r.value.tracks,
  vias: r.value.vias,
  ratlines: r.value.ratlines,
  drcCount: r.value.drcCount,
  fb: r.value.viaCnt['FB_3V3'],
  micInv: r.value.viaCnt['MIC_INV'],
  micAdc: r.value.viaCnt['MIC_ADC'],
  spiMosi: r.value.viaCnt['SPI_MOSI'],
  lcdCs: r.value.viaCnt['LCD_CS'],
  usbVias: ['D+','D-','USB_DP','USB_DM','UART_TX','SW'].reduce((s, n) => s + (r.value.viaCnt[n] || 0), 0),
});

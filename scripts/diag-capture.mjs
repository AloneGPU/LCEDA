/**
 * Read-only diagnostic: dump how the live editor is currently exposing its
 * documents and primitive counts. Used to debug "0 器件 / 图形错位" reports.
 *
 *   node scripts/diag-capture.mjs
 */
import { getCapabilities, listSessions, invokeScript } from '../mcp/lceda-core.mjs';

const PROBE = String.raw`
const out = { steps: [] };
const log = (k, v) => out.steps.push({ k, v });
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v, fb = '') => {
  if (v === undefined || v === null) return fb;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object') {
    for (const k of ['name','title','text','value','label','displayName','designator']) {
      const t = v[k]; if (typeof t === 'string' && t) return t;
    }
    return v.uuid ? String(v.uuid) : fb;
  }
  return fb;
};
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);

let info = null;
try { info = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { log('projectInfo.error', String(e)); }
log('projectInfo.raw', JSON.stringify(info && info.data ? info.data : info).slice(0, 800));

let schInfos = [];
try { schInfos = arr(await eda.dmt_Schematic.getAllSchematicsInfo()); } catch (e) { log('schInfos.error', String(e)); }
log('schInfos.count', schInfos.length);
log('schInfos.shape', JSON.stringify(schInfos.map((s) => ({ name: str(s.name), uuid: str(s.uuid), pages: arr(s.page).map((p) => ({ n: str(p.name), u: str(p.uuid) })) }))).slice(0, 1500));

let pcbInfos = [];
try { pcbInfos = arr(await eda.dmt_Pcb.getAllPcbsInfo()); } catch (e) { log('pcbInfos.error', String(e)); }
log('pcbInfos.count', pcbInfos.length);
log('pcbInfos.shape', JSON.stringify(pcbInfos.map((p) => ({ name: str(p.name), uuid: str(p.uuid) }))).slice(0, 800));

// What is active right now?
try { const c = await eda.dmt_Schematic.getCurrentSchematicPageInfo(); log('active.schPage', JSON.stringify({ name: str(c && c.name), uuid: str(c && c.uuid) })); } catch (e) { log('active.schPage.error', String(e)); }
try { const c = await eda.dmt_Pcb.getCurrentPcbInfo(); log('active.pcb', JSON.stringify({ name: str(c && c.name), uuid: str(c && c.uuid) })); } catch (e) { log('active.pcb.error', String(e)); }

// Counts on the ACTIVE document, before switching anything.
try { log('active.schComponents', arr(await eda.sch_PrimitiveComponent.getAll()).length); } catch (e) { log('active.schComponents.error', String(e)); }
try { log('active.pcbComponents', arr(await eda.pcb_PrimitiveComponent.getAll()).length); } catch (e) { log('active.pcbComponents.error', String(e)); }

// Try each schematic page and count components there.
for (const si of schInfos) {
  for (const pg of arr(si.page)) {
    const uuid = str(pg.uuid);
    if (!uuid) continue;
    let tabId = null;
    try { tabId = await eda.dmt_EditorControl.openDocument(uuid); } catch (e) { log('open.error.' + uuid, String(e)); }
    try { await eda.dmt_EditorControl.waitForDocumentReady(tabId || uuid, 15000); } catch (e) {}
    let n = 0, pins = 0, wires = 0;
    try { n = arr(await eda.sch_PrimitiveComponent.getAll()).length; } catch (e) { log('sch.prim.error.' + uuid, String(e)); }
    try { const first = arr(await eda.sch_PrimitiveComponent.getAll())[0]; if (first) pins = arr(await eda.sch_PrimitivePin.getAll(first.getState_PrimitiveId ? first.getState_PrimitiveId() : first)).length; } catch (e) {}
    try { wires = arr(await eda.sch_PrimitiveWire.getAll()).length; } catch (e) {}
    log('page.' + str(pg.name) + '.' + uuid.slice(0, 8), { components: n, wires, pinsOfFirst: pins });
  }
}

// PCB sample geometry: is it inside the outline box?
try {
  const pcbs = arr(await eda.pcb_PrimitiveComponent.getAll());
  const xs = pcbs.map((c) => num(c.getState_X && c.getState_X())).filter((v) => v !== null);
  const ys = pcbs.map((c) => num(c.getState_Y && c.getState_Y())).filter((v) => v !== null);
  log('pcb.comp.count', pcbs.length);
  log('pcb.comp.xRange', xs.length ? [Math.min(...xs), Math.max(...xs)] : null);
  log('pcb.comp.yRange', ys.length ? [Math.min(...ys), Math.max(...ys)] : null);
  log('pcb.comp.sample', JSON.stringify(pcbs.slice(0, 3).map((c) => ({
    d: str(c.getState_Designator && c.getState_Designator()),
    x: num(c.getState_X && c.getState_X()),
    y: num(c.getState_Y && c.getState_Y()),
    w: num(c.getState_Width && c.getState_Width()),
    h: num(c.getState_Height && c.getState_Height()),
  }))));
} catch (e) { log('pcb.comp.error', String(e)); }

try {
  const raw = arr(await eda.pcb_PrimitivePolyline.getAll()).filter((p) => String((p.getState_LayerId ? p.getState_LayerId() : p.layerId)) === '11');
  log('pcb.outline.count', raw.length);
  for (const p of raw.slice(0, 4)) {
    let poly = null;
    try { poly = p.getState_Polygon ? p.getState_Polygon() : p.polygon; } catch (e) {}
    const inner = poly && poly.polygon ? poly.polygon : poly;
    log('pcb.outline.sample', JSON.stringify(inner).slice(0, 300));
  }
} catch (e) { log('pcb.outline.error', String(e)); }

return out;
`;

const result = await invokeScript(PROBE, { timeoutMs: 120000 });
console.log(JSON.stringify(result, null, 2).slice(0, 12000));

/**
 * Editor-side scripts used by the MCP server (zero dependencies).
 *
 * Only documented `eda.*` APIs are used. The richer, typed variants live in
 * `src/lib/lcedaCli.ts` for the web workbench; these are the minimal set the
 * MCP tools need so the server also works without the HTTP backend running.
 */

export const PRELUDE = String.raw`
const __num = (v, fb = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const __pick = (o, fn, prop, fb) => {
  try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch (e) {}
  return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb;
};
const __safe = async (fn, fb) => { try { return await fn(); } catch (e) { return fb; } };
const __arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
// Proxy objects from the C# side stringify to "[object Object]"; unwrap the
// human-readable field instead.
const __str = (v, fb = '') => {
  if (v === undefined || v === null) return fb;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object') {
    const keys = ['name', 'title', 'text', 'value', 'label', 'displayName', 'designator'];
    for (let i = 0; i < keys.length; i++) { const t = v[keys[i]]; if (typeof t === 'string' && t) return t; }
    return v.uuid ? String(v.uuid) : fb;
  }
  return fb;
};
const __cls = (names) => {
  for (const n of names) { try { if (eda && eda[n]) return eda[n]; } catch (e) {} }
  return null;
};
const __ctx = async () => {
  const info = await eda.dmt_Project.getCurrentProjectInfo();
  const b = __arr(info && info.data ? info.data : info)[0];
  if (!b) throw new Error('No active project');
  const page = b.schematic ? __arr(b.schematic.page)[0] : null;
  return { projectId: b.uuid, schematicName: b.schematic && b.schematic.name, pageName: page && page.name };
};
`;

const wrap = (body) => `${PRELUDE}\n${body.trim()}\n`;

/** Native ERC + DRC with verbose violations. */
export const DRC_SCRIPT = wrap(`
const erc = await eda.sch_Drc.check(true, false, true);
const drc = await eda.pcb_Drc.checkDetailed();
const read = raw => {
  const rows = Array.isArray(raw) ? raw : raw?.violations ?? raw?.items;
  if (!Array.isArray(rows)) throw Error('检查结果不可用');
  const n = rows.reduce((sum,r) => sum + (r?.count ?? 1), 0);
  const count = Math.max(raw?.totalCount ?? 0,n);
  if (!Number.isSafeInteger(count) || count < 0) throw Error('检查计数无效');
  return {passed:count === 0,count,violations:rows};
};
return {erc:read(erc),drc:read(drc)};
`);

export const SYNC_SCRIPT = wrap(`
const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!active?.uuid || active.documentType !== 3) throw Error('请激活目标 PCB');
const doc = eda.pcb_Document;
const g = await doc.beginCommandGroup('导入原理图变更');
if (!g?.groupId) throw Error('未取得命令组');
try {
  if (!await doc.importChanges(undefined,true)) throw Error('导入未确认');
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== active.uuid) throw Error('目标已切换');
  if (await doc.commitCommandGroup(g.groupId) !== true) throw Error('提交未确认');
} catch(e) {
  if (await doc.rollbackCommandGroup(g.groupId) !== true) throw Error('回滚未确认');
  throw e;
}
if (await doc.save() === false) throw Error('保存未确认');
return {imported:true,verified:false};
`);

/** Export BOM / Gerber / PnP / PNG into a directory (SYS_FileSystem, no overwrite). */
export function exportScript({ dir, bomName = 'BOM', gerberName = 'Gerber', pnpName = 'PnP', pngName = 'Schematic', width = 1400 }) {
  const outDir = String(dir).endsWith('/') ? String(dir) : `${String(dir)}/`;
  return wrap(`
const dir = ${JSON.stringify(outDir)};
const saved = [];
const save = async (file) => {
  if (!file) { saved.push({ ok: false, error: 'unavailable' }); return; }
  const ok = await __safe(() => eda.sys_FileSystem.saveFileToFileSystem(dir, file), false);
  saved.push({ name: file.name || null, ok: Boolean(ok), size: file.size || null });
};
await save(await __safe(() => eda.sch_ManufactureData.getBomFile(${JSON.stringify(bomName)}, 'csv'), null));
await save(await __safe(() => eda.pcb_ManufactureData.getGerberFile(${JSON.stringify(gerberName)}), null));
await save(await __safe(() => eda.pcb_ManufactureData.getPickAndPlaceFile(${JSON.stringify(pnpName)}, 'csv'), null));
await save(await __safe(() => eda.sch_ManufactureData.getPngFile(${JSON.stringify(pngName)}, { width: ${Number(width)} }), null));
return { ok: saved.every((s) => s.ok), dir, saved };
`);
}

/** Netlist text export (Protel2) for offline pin↔net analysis. */
export const NETLIST_SCRIPT = wrap(`
const f = await eda.sch_ManufactureData.getNetlistFile('NET', 'Protel2');
if (!f) return { ok: false, error: 'Netlist unavailable — open a schematic page first' };
const text = await f.text();
return { ok: true, bytes: text.length, text };
`);

/**
 * Compact live capture for standalone MCP usage (no HTTP backend).
 * The full-fidelity capture + EdaProject mapping runs server-side at
 * `POST /api/live/capture`; this version returns what an agent needs to reason
 * about the design and to feed the netlist into the audit tool.
 */
export const COMPACT_CAPTURE_SCRIPT = wrap(`
const info = await __safe(() => eda.dmt_Project.getCurrentProjectInfo(), null);

// Activate a document by uuid and wait until its primitives are readable.
const __act = async (uuid) => {
  if (!uuid) return null;
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(uuid);
    try { await eda.dmt_EditorControl.waitForDocumentReady(tabId || uuid, 20000); } catch (e) {}
    return tabId || uuid;
  } catch (e) { return null; }
};

// Remember the user's tab so the view can be restored at the end.
let restoreUuid = null;
try {
  const curPcb = await eda.dmt_Pcb.getCurrentPcbInfo();
  if (curPcb && curPcb.uuid && __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAll(), [])).length) restoreUuid = String(curPcb.uuid);
} catch (e) {}
if (!restoreUuid) {
  try { const p = await eda.dmt_Schematic.getCurrentSchematicPageInfo(); if (p && p.uuid) restoreUuid = String(p.uuid); } catch (e) {}
}

const schInfos = __arr(await __safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), []));
const pcbInfos = __arr(await __safe(() => eda.dmt_Pcb.getAllPcbsInfo(), []));

const pageRefs = [];
for (const si of schInfos) {
  for (const pg of __arr(si && si.page)) {
    if (pg && pg.uuid) pageRefs.push({ schematic: __str(si.name), page: __str(pg.name), uuid: String(pg.uuid) });
  }
}
if (!pageRefs.length && schInfos[0] && schInfos[0].uuid) {
  pageRefs.push({ schematic: __str(schInfos[0].name), page: 'P1', uuid: String(schInfos[0].uuid) });
}

// ---------- schematic: every page, activated explicitly ----------
const schComps = [];
const seenDesignators = {};
let netlist = null;
for (const ref of (pageRefs.length ? pageRefs : [{ uuid: null, page: '', schematic: '' }])) {
  if (ref.uuid && !(await __act(ref.uuid))) continue;

  const compRaw = __arr(await __safe(() => eda.sch_PrimitiveComponent.getAll(), []));
  for (const c of compRaw) {
    const designator = __str(__pick(c, 'getState_Designator', 'designator', ''));
    if (!designator || seenDesignators[designator]) continue;
    seenDesignators[designator] = true;

    const pid = __pick(c, 'getState_PrimitiveId', 'primitiveId', null) || __pick(c, 'getState_Uuid', 'uuid', null);
    let pins = null;
    if (pid) pins = await __safe(() => eda.sch_PrimitivePin.getAll(pid), null);
    if (!pins && typeof c.getState_Pins === 'function') pins = await __safe(() => c.getState_Pins(), null);

    schComps.push({
      designator,
      value: __str(__pick(c, 'getState_Value', 'value', '')),
      name: __str(__pick(c, 'getState_Name', 'name', designator), designator),
      lcscPart: __str(__pick(c, 'getState_SupplierId', 'supplierId', null), '') || undefined,
      footprint: __str(__pick(c, 'getState_Footprint', 'footprint', '')) || undefined,
      page: ref.page || undefined,
      x: __num(__pick(c, 'getState_X', 'x', NaN)),
      y: __num(__pick(c, 'getState_Y', 'y', NaN)),
      pins: __arr(pins).map((p) => ({
        number: __str(__pick(p, 'getState_Number', 'number', '')),
        name: __str(__pick(p, 'getState_Name', 'name', '')),
        type: __str(__pick(p, 'getState_Type', 'type', '')),
        net: __str(__pick(p, 'getState_Net', 'net', '')) || undefined
      }))
    });
  }

  if (!netlist) {
    netlist = await __safe(async () => {
      const f = await eda.sch_ManufactureData.getNetlistFile('NET', 'Protel2');
      return f ? await f.text() : null;
    }, null);
  }
}

// ---------- pcb: prefer the active tab, else the first document ----------
let pcbRaw = __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAll(), []));
let pcbDocumentName = '';
try { pcbDocumentName = __str((await eda.dmt_Pcb.getCurrentPcbInfo()).name); } catch (e) {}
if (!pcbRaw.length && pcbInfos.length && pcbInfos[0] && pcbInfos[0].uuid) {
  if (await __act(String(pcbInfos[0].uuid))) {
    pcbRaw = __arr(await __safe(() => eda.pcb_PrimitiveComponent.getAll(), []));
    pcbDocumentName = __str(pcbInfos[0].name) || pcbDocumentName;
  }
}

const lineCls = __cls(['pcb_PrimitiveLine', 'pcb_PrimitiveTrack', 'pcb_PrimitiveWire']);
const lines = lineCls ? __arr(await __safe(() => lineCls.getAll(), [])) : [];
const vias = __arr(await __safe(() => eda.pcb_PrimitiveVia.getAll(), []));
const pours = __arr(await __safe(() => eda.pcb_PrimitivePour.getAll(), []));

if (restoreUuid) { try { await __act(restoreUuid); } catch (e) {} }

const warnings = [];
if (!schComps.length) warnings.push('Schematic returned 0 components: ' + schInfos.length + ' schematic(s), ' + pageRefs.length + ' page(s) discovered');
if (!pcbRaw.length) warnings.push('PCB returned 0 footprints: no PCB document could be activated');
if (pcbInfos.length > 1) warnings.push('Project contains ' + pcbInfos.length + ' PCB documents; only "' + (pcbDocumentName || 'first') + '" was read');

return {
  ok: true,
  projectName: (info && (info.friendlyName || info.name)) || 'LCEDA Live Project',
  pcbDocumentName: pcbDocumentName || undefined,
  editorVersion: await __safe(() => eda.sys_Environment.getEditorCurrentVersion(), null),
  counts: {
    schematicDocuments: schInfos.length,
    schematicPages: pageRefs.length,
    schematicComponents: schComps.length,
    pcbDocuments: pcbInfos.length,
    pcbComponents: pcbRaw.length,
    trackSegments: lines.length,
    vias: vias.length,
    pours: pours.length
  },
  netlist,
  schematic: {
    components: schComps
  },
  pcb: {
    components: pcbRaw.map((c) => ({
      designator: __str(__pick(c, 'getState_Designator', 'designator', '')),
      package: __str(__pick(c, 'getState_Footprint', 'footprint', '')) || undefined,
      x: __num(__pick(c, 'getState_X', 'x', NaN)),
      y: __num(__pick(c, 'getState_Y', 'y', NaN)),
      layer: __str(__pick(c, 'getState_Layer', 'layer', 1))
    })).filter((c) => c.designator),
    lines: lines.map((t) => ({
      net: __str(__pick(t, 'getState_Net', 'net', '')),
      layer: __str(__pick(t, 'getState_Layer', 'layer', 1)),
      width: __num(__pick(t, 'getState_LineWidth', 'lineWidth', 0), 0),
      sx: __num(__pick(t, 'getState_StartX', 'startX', NaN)),
      sy: __num(__pick(t, 'getState_StartY', 'startY', NaN)),
      ex: __num(__pick(t, 'getState_EndX', 'endX', NaN)),
      ey: __num(__pick(t, 'getState_EndY', 'endY', NaN))
    })).filter((l) => Number.isFinite(l.sx) && Number.isFinite(l.ex)),
    viaCount: vias.length,
    pourCount: pours.length
  },
  warnings: warnings
};
`);

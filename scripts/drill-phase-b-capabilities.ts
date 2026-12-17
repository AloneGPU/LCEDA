/**
 * Phase B Real-Device V4.1.126 Capability Drills:
 *  1. Read-only `export.bom` & `export.gerber` (+ layer completeness check)
 *  2. Reversible `component.modify` (move +10mil -> fresh read -> undo -> fresh restore verify)
 *  3. Reversible `pcb.write.pour_delete` (isolated `AI_DRILL_PROBE_GND` probe pour create -> fresh verify -> delete -> fresh restore verify)
 */
import { discoverSession, invokeScript, listSessions } from '../src/lib/lcedaExecutor.ts';
import { runVerifiedManufactureExport } from '../src/lib/manufactureExport.ts';

async function main() {
  const sessList = await listSessions();
  const cliSess = sessList.sessions?.find((s) => s.origin === 'cli' && s.status === 'alive');
  const userSess = sessList.sessions?.find((s) => s.origin === 'user' && s.status === 'alive');
  const picked = cliSess || userSess;
  const sessionId = picked?.sessionId || (await discoverSession()) || undefined;
  if (!sessionId) {
    throw new Error('No alive EasyEDA Pro session found');
  }
  console.log('Target session:', sessionId, picked?.origin, picked?.path || '');

  // If no schematic/pcb is loaded in the target session, open the official built-in example project `示例工程_快速入门`
  const docProbe = await invokeScript(
    `return (async () => {
      const __safe = async (fn, fb) => { try { return await fn(); } catch { return fb; } };
      const __arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
      let pcbInfos = __arr(await __safe(() => eda.dmt_Pcb.getAllPcbsInfo(), []));
      let schInfos = __arr(await __safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), []));
      if (!pcbInfos.length || !schInfos.length) {
        const opened = await __safe(() => eda.dmt_Project.openProject('d66bf69facc55752326ea268da761644a4007b9e1b1a2bbfb84f540662ab7d08'), null);
        await new Promise((r) => setTimeout(r, 1500));
        pcbInfos = __arr(await __safe(() => eda.dmt_Pcb.getAllPcbsInfo(), []));
        schInfos = __arr(await __safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), []));
      }
      const curPcb = await __safe(() => eda.dmt_Pcb.getCurrentPcbInfo(), null);
      const curSch = await __safe(() => eda.dmt_Schematic.getCurrentSchematicPageInfo(), null);
      const pcbUuid = pcbInfos[0] && pcbInfos[0].uuid ? String(pcbInfos[0].uuid) : null;
      let schUuid = null;
      for (const si of schInfos) {
        const pg = __arr(si && si.page)[0];
        if (pg && pg.uuid) { schUuid = String(pg.uuid); break; }
      }
      if (!schUuid && schInfos[0] && schInfos[0].uuid) schUuid = String(schInfos[0].uuid);
      return { ok: true, currentUuid: String((curPcb && curPcb.uuid) || (curSch && curSch.uuid) || ''), schUuid, pcbUuid };
    })();`,
    { sessionId, timeoutMs: 45_000, mutating: false }
  );
  const docs = (docProbe.value ?? {}) as { currentUuid?: string; schUuid?: string; pcbUuid?: string };
  console.log('Docs:', docs);

  // Drill 1: Unified Manufacture Export (automatically switches between SCH & PCB tabs safely)
  const mfgExport = await runVerifiedManufactureExport({
    types: ['bom', 'gerber', 'pnp'],
    sessionId,
    outputSubdir: 'drill-v4126',
  });

  if (docs.pcbUuid) {
    await invokeScript(
      `const tabId = await eda.dmt_EditorControl.openDocument(${JSON.stringify(docs.pcbUuid)}); await eda.dmt_EditorControl.waitForDocumentReady(tabId || ${JSON.stringify(docs.pcbUuid)}); return { ok: true };`,
      { sessionId, timeoutMs: 30_000, mutating: false }
    );
  }

  console.log('Drill 1 (Manufacture Export):', JSON.stringify({
    ok: mfgExport.ok,
    editorVersion: mfgExport.editorVersion,
    projectName: mfgExport.projectName,
    copperLayers: mfgExport.copperLayers,
    artifacts: mfgExport.artifacts.map((a) => ({ kind: a.kind, ok: a.ok, bytes: a.bytes, error: a.error })),
    gerberCheck: mfgExport.gerberCheck,
    bomCheck: mfgExport.bomCheck,
    pnpCheck: mfgExport.pnpCheck,
  }, null, 2));

  // Drill 2: Reversible component.modify
  const baseCompRes = await invokeScript(
    `return (async () => {
      const pick = (o, fn, prop, fb) => { try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch {} return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb; };
      const all = await eda.pcb_PrimitiveComponent.getAll();
      const list = Array.isArray(all) ? all : [];
      const hit = list.find((c) => /^(R|C)[0-9]+/i.test(String(pick(c, 'getState_Designator', 'designator', '')))) || list[0];
      if (!hit) return { ok: false, error: 'No component found', count: list.length };
      const id = String(pick(hit, 'getState_PrimitiveId', 'primitiveId', '') || pick(hit, 'getState_GlobalIndex', 'globalIndex', ''));
      const designator = String(pick(hit, 'getState_Designator', 'designator', ''));
      const x = Number(pick(hit, 'getState_X', 'x', NaN));
      const y = Number(pick(hit, 'getState_Y', 'y', NaN));
      return { ok: Boolean(id) && Number.isFinite(x) && Number.isFinite(y), id, designator, x, y };
    })();`,
    { sessionId, timeoutMs: 30_000, mutating: false }
  );
  const compBase = (baseCompRes.value ?? {}) as { ok: boolean; id: string; designator: string; x: number; y: number };
  console.log('Drill 2 baseline:', compBase);

  let compDrill = { passed: false, details: {} as Record<string, unknown> };
  if (compBase.ok) {
    const targetX = Number((compBase.x + 10).toFixed(4));
    const applyComp = await invokeScript(
      `return (async () => {
        const grp = await eda.pcb_Document.beginCommandGroup('AI 实验：器件微移复原验证');
        const gid = String((grp && grp.groupId) || grp || '');
        try {
          await eda.pcb_PrimitiveComponent.modify(${JSON.stringify(compBase.id)}, { x: ${targetX}, y: ${compBase.y} });
          const committed = await eda.pcb_Document.commitCommandGroup(gid);
          return { ok: true, groupId: gid, committed };
        } catch (e) {
          try { await eda.pcb_Document.rollbackCommandGroup(gid); } catch {}
          return { ok: false, error: String(e && e.message ? e.message : e) };
        }
      })();`,
      { sessionId, timeoutMs: 30_000, mutating: true }
    );
    const readAfterComp = await invokeScript(
      `return (async () => {
        const pick = (o, fn, prop, fb) => { try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch {} return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb; };
        const all = await eda.pcb_PrimitiveComponent.getAll();
        const hit = (Array.isArray(all) ? all : []).find((c) => String(pick(c, 'getState_Designator', 'designator', '')) === ${JSON.stringify(compBase.designator)});
        return { x: Number(pick(hit, 'getState_X', 'x', NaN)), y: Number(pick(hit, 'getState_Y', 'y', NaN)) };
      })();`,
      { sessionId, timeoutMs: 30_000, mutating: false }
    );
    const afterVal = (readAfterComp.value ?? {}) as { x: number; y: number };
    const undoComp = await invokeScript(
      `const undone = await eda.pcb_Document.undoLastCommandGroup(); return { ok: Boolean(undone), undone };`,
      { sessionId, timeoutMs: 30_000, mutating: true }
    );
    const readRestoredComp = await invokeScript(
      `return (async () => {
        const pick = (o, fn, prop, fb) => { try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch {} return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb; };
        const all = await eda.pcb_PrimitiveComponent.getAll();
        const hit = (Array.isArray(all) ? all : []).find((c) => String(pick(c, 'getState_Designator', 'designator', '')) === ${JSON.stringify(compBase.designator)});
        return { x: Number(pick(hit, 'getState_X', 'x', NaN)), y: Number(pick(hit, 'getState_Y', 'y', NaN)) };
      })();`,
      { sessionId, timeoutMs: 30_000, mutating: false }
    );
    const restoredVal = (readRestoredComp.value ?? {}) as { x: number; y: number };
    const sameAfter = Math.abs(afterVal.x - targetX) < 0.05 && Math.abs(afterVal.y - compBase.y) < 0.05;
    const sameRestored = Math.abs(restoredVal.x - compBase.x) < 0.05 && Math.abs(restoredVal.y - compBase.y) < 0.05;
    compDrill = {
      passed: Boolean(applyComp.ok && sameAfter && sameRestored),
      details: { apply: applyComp.value, afterVal, undo: undoComp.value, restoredVal, sameAfter, sameRestored },
    };
  }
  console.log('Drill 2 (component.modify):', JSON.stringify(compDrill, null, 2));

  // Drill 3: Reversible pcb.write.pour_delete via isolated AI_DRILL_PROBE_GND pour
  const basePourRes = await invokeScript(
    `return (async () => {
      const pick = (o, fn, prop, fb) => { try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch {} return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb; };
      const pours = await eda.pcb_PrimitivePour.getAll();
      const arr = Array.isArray(pours) ? pours : [];
      const lines = await eda.pcb_PrimitivePolyline.getAll();
      let cx = 500, cy = 500;
      for (const l of (Array.isArray(lines) ? lines : [])) {
        if (String(pick(l, 'getState_LayerId', 'layerId', pick(l, 'getState_Layer', 'layer', ''))) !== '11') continue;
        const poly = pick(l, 'getState_Polygon', 'polygon', null);
        const src = poly && typeof poly.getSource === 'function' ? poly.getSource() : (poly && poly.polygon ? poly.polygon : poly);
        if (Array.isArray(src) && src[0] === 'R') {
          cx = Number(src[1]) + Number(src[3]) / 2;
          cy = Number(src[2]) - Number(src[4]) / 2;
          break;
        }
      }
      const probeCount = arr.filter((p) => String(pick(p, 'getState_Net', 'net', '')).toUpperCase() === 'AI_DRILL_PROBE_GND').length;
      return { baseCount: arr.length, probeCount, cx, cy };
    })();`,
    { sessionId, timeoutMs: 30_000, mutating: false }
  );
  const pourBase = (basePourRes.value ?? {}) as { baseCount: number; probeCount: number; cx: number; cy: number };
  console.log('Drill 3 baseline:', pourBase);

  const createProbe = await invokeScript(
    `return (async () => {
      const grp = await eda.pcb_Document.beginCommandGroup('AI 实验：建临时探针铺铜');
      const gid = String((grp && grp.groupId) || grp || '');
      try {
        const poly = eda.pcb_MathPolygon.createComplexPolygon([['R', ${pourBase.cx - 40}, ${pourBase.cy + 40}, 80, 80, 0, 0]]);
        const res = await eda.pcb_PrimitivePour.create('AI_DRILL_PROBE_GND', 1, poly, 'solid', false, 'AI_DRILL_PROBE', 5, 10, false);
        const committed = await eda.pcb_Document.commitCommandGroup(gid);
        return { ok: Boolean(res), committed };
      } catch (e) {
        try { await eda.pcb_Document.rollbackCommandGroup(gid); } catch {}
        return { ok: false, error: String(e && e.message ? e.message : e) };
      }
    })();`,
    { sessionId, timeoutMs: 30_000, mutating: true }
  );
  const readProbe = await invokeScript(
    `return (async () => {
      const pick = (o, fn, prop, fb) => { try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch {} return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb; };
      const arr = Array.isArray(await eda.pcb_PrimitivePour.getAll()) ? await eda.pcb_PrimitivePour.getAll() : [];
      const hits = arr.filter((p) => String(pick(p, 'getState_Net', 'net', '')).toUpperCase() === 'AI_DRILL_PROBE_GND');
      const ids = hits.map((p) => String(pick(p, 'getState_PrimitiveId', 'primitiveId', '') || pick(p, 'getState_GlobalIndex', 'globalIndex', '')));
      return { totalCount: arr.length, probeCount: hits.length, ids };
    })();`,
    { sessionId, timeoutMs: 30_000, mutating: false }
  );
  const probeReadVal = (readProbe.value ?? {}) as { totalCount: number; probeCount: number; ids: string[] };

  let deletePourRes: unknown = null;
  let afterDeleteVal: { totalCount?: number; probeCount?: number } = {};
  if (probeReadVal.ids?.length) {
    const delOut = await invokeScript(
      `return (async () => {
        const grp = await eda.pcb_Document.beginCommandGroup('AI 实验：删除临时探针铺铜');
        const gid = String((grp && grp.groupId) || grp || '');
        try {
          const ok = await eda.pcb_PrimitivePour.delete(${JSON.stringify(probeReadVal.ids)});
          const committed = await eda.pcb_Document.commitCommandGroup(gid);
          return { ok: ok !== false, delRet: ok, committed };
        } catch (e) {
          try { await eda.pcb_Document.rollbackCommandGroup(gid); } catch {}
          return { ok: false, error: String(e && e.message ? e.message : e) };
        }
      })();`,
      { sessionId, timeoutMs: 30_000, mutating: true }
    );
    deletePourRes = delOut.value;
    const verifyDel = await invokeScript(
      `return (async () => {
        const pick = (o, fn, prop, fb) => { try { if (o && typeof o[fn] === 'function') { const v = o[fn](); if (v !== undefined && v !== null) return v; } } catch {} return o && o[prop] !== undefined && o[prop] !== null ? o[prop] : fb; };
        const pours = await eda.pcb_PrimitivePour.getAll();
        const arr = Array.isArray(pours) ? pours : [];
        const probeCount = arr.filter((p) => String(pick(p, 'getState_Net', 'net', '')).toUpperCase() === 'AI_DRILL_PROBE_GND').length;
        return { totalCount: arr.length, probeCount };
      })();`,
      { sessionId, timeoutMs: 30_000, mutating: false }
    );
    afterDeleteVal = (verifyDel.value ?? {}) as { totalCount?: number; probeCount?: number };
  }
  console.log('Drill 3 (pour_delete):', JSON.stringify({
    createProbe: createProbe.value,
    probeReadVal,
    deletePourRes,
    afterDeleteVal,
    passed: Boolean(probeReadVal.probeCount === 1 && afterDeleteVal.probeCount === 0 && afterDeleteVal.totalCount === pourBase.baseCount),
  }, null, 2));

  // Restore original active tab
  if (docs.currentUuid) {
    await invokeScript(
      `await eda.dmt_EditorControl.openDocument(${JSON.stringify(docs.currentUuid)}); return { ok: true };`,
      { sessionId, timeoutMs: 15_000, mutating: false }
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import fs from 'node:fs';
import path from 'node:path';
import { invokeScript, listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PROJ_UUID = 'e62d3a55a0bd40afa99c1502b3ee01c5';
const SYS_LIB = '0819f05c4eef4c71ace90d822a990e87';
const SCH_P1 = 'a7436190ab6ceadb';
const SCH_P2 = '7c9aa9e8017da5ee';
const SCH_P3 = '69aa70f87fdf9157';
const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');

function parseProtel2(txt: string): Record<string, string[]> {
  const nets: Record<string, string[]> = {};
  const lines = txt.split(/\r?\n/);
  let inNet = false;
  let curNet = '';
  for (const raw of lines) {
    const l = raw.trim();
    if (l === '(') { inNet = true; curNet = ''; continue; }
    if (l === ')') { inNet = false; curNet = ''; continue; }
    if (inNet) {
      if (!curNet) { curNet = l; nets[curNet] = []; }
      else if (l) nets[curNet].push(l.split(/\s+/)[0]);
    }
  }
  return nets;
}

const oldNetTxt = fs.readFileSync(path.resolve('designs/TideBot/robot.net'), 'utf8');
const oldNets = parseProtel2(oldNetTxt);
const expectedPins: Record<string, Record<string, string>> = {};
for (const des of ['J3', 'J4', 'J5', 'J6', 'J7']) {
  expectedPins[des] = {};
  for (const [netName, pins] of Object.entries(oldNets)) {
    for (const p of pins) {
      const m = p.match(/^([A-Z]+\d+)-(\w+)$/);
      if (m && m[1] === des) expectedPins[des][m[2]] = netName;
    }
  }
}
console.log('OLD PIN MAPS FROM robot.net:', JSON.stringify(expectedPins, null, 2));

// Sanity assert J6 polarity
if (expectedPins.J6['1'] !== 'VBAT' || expectedPins.J6['2'] !== 'GND') {
  throw new Error('Unexpected J6 baseline polarity: ' + JSON.stringify(expectedPins.J6));
}

const sessRes = await listSessions();
const sid = sessRes?.sessions?.[0]?.sessionId;
if (!sid) throw new Error('No live EasyEDA Pro session found: ' + JSON.stringify(sessRes));
console.log('USING SESSION:', sid);

const REPLACE_SPEC = [
  { pageId: SCH_P1, des: 'J6', uuid: '69e4b19dd0f04f0588bb0497a73650d2', label: 'S2B-PH-K-S(LF)(SN) C173752', note: 'J6 3.7V Li-Ion PH2.0 R/A: 1=VBAT(+), 2=GND(-)' },
  { pageId: SCH_P2, des: 'J3', uuid: '744b9cb4a0114d308f3d5187c0904606', label: 'PZ254R-11-04P C492412' },
  { pageId: SCH_P2, des: 'J4', uuid: '744b9cb4a0114d308f3d5187c0904606', label: 'PZ254R-11-04P C492412' },
  { pageId: SCH_P2, des: 'J7', uuid: '744b9cb4a0114d308f3d5187c0904606', label: 'PZ254R-11-04P C492412' },
  { pageId: SCH_P3, des: 'J5', uuid: '118de174bb484b60a60d4e7ac026afa6', label: 'PZ254R-11-02P C492410' },
];

const script = `
const proj = await eda.dmt_Project.getCurrentProjectInfo();
if (proj?.uuid !== '${PROJ_UUID}') throw Error('SAFETY ABORT: wrong project ' + proj?.uuid);

const C = eda.sch_PrimitiveComponent;
const W = eda.sch_PrimitiveWire;
const D = eda.sch_Document;
const T = eda.sch_PrimitiveText;

const openPage = async (id) => {
  const t = await eda.dmt_EditorControl.openDocument(id);
  await eda.dmt_EditorControl.waitForDocumentReady(t || id, 15000);
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== id) {
    throw Error('Failed to open ' + id);
  }
};
const snap5 = (v) => Math.round(v / 5) * 5;
const stubWire = async (pin, net, len = 20) => {
  const x = snap5(pin.x);
  const y = snap5(pin.y);
  const r = ((Math.round(pin.rot) % 360) + 360) % 360;
  const dx = r === 0 ? len : r === 180 ? -len : 0;
  const dy = r === 90 ? len : r === 270 ? -len : 0;
  if (dx === 0 && dy === 0) throw Error('Unexpected pin rotation ' + r + ' for ' + net);
  const w = await W.create([x, y, x + dx, y + dy], net);
  if (!w) throw Error('Wire failed: ' + net + ' at pin ' + pin.num);
  return { num: pin.num, net, x1: x, y1: y, x2: x + dx, y2: y + dy };
};

const SPECS = ${JSON.stringify(REPLACE_SPEC)};
const EXP = ${JSON.stringify(expectedPins)};
const pages = [...new Set(SPECS.map(s => s.pageId))];
const report = [];

for (const pageId of pages) {
  await openPage(pageId);
  const pageSpecs = SPECS.filter(s => s.pageId === pageId);
  for (const sp of pageSpecs) {
    const comps = await C.getAll();
    const oldComp = comps.find(c => c.getState_Designator() === sp.des);
    if (!oldComp) throw Error('Missing old component ' + sp.des + ' on ' + pageId);
    const oldPid = oldComp.getState_PrimitiveId();
    const oldX = oldComp.getState_X();
    const oldY = oldComp.getState_Y();
    const oldRot = oldComp.getState_Rotation() || 0;
    const oldMir = !!oldComp.getState_Mirror();
    const oldPins = await C.getAllPinsByPrimitiveId(oldPid);
    const oldPinPts = oldPins.map(pn => ({
      num: String(pn.getState_PinNumber()),
      x: snap5(pn.getState_X()),
      y: snap5(pn.getState_Y()),
    }));

    // Delete ONLY short stub wires touching the old component pins
    const wires = await W.getAll();
    const deletedWires = [];
    for (const w of wires) {
      const line = w.getState_Line();
      if (!Array.isArray(line) || line.length < 4) continue;
      let hit = false;
      for (const pp of oldPinPts) {
        if ((Math.abs(line[0] - pp.x) <= 2 && Math.abs(line[1] - pp.y) <= 2) ||
            (Math.abs(line[line.length - 2] - pp.x) <= 2 && Math.abs(line[line.length - 1] - pp.y) <= 2)) {
          hit = true;
          break;
        }
      }
      if (hit) {
        deletedWires.push({ id: w.getState_PrimitiveId(), net: w.getState_Net?.() || '' });
        await W.delete(w.getState_PrimitiveId());
      }
    }

    // Delete old component and place new right-angle device
    await C.delete(oldPid);
    const newComp = await C.create({ libraryUuid: '${SYS_LIB}', uuid: sp.uuid }, oldX, oldY, undefined, oldRot, oldMir, true, true);
    if (!newComp) throw Error('Failed to create new R/A device for ' + sp.des);
    const newPid = newComp.getState_PrimitiveId();
    await C.modify(newPid, { designator: sp.des });

    // Re-read new pins and wire strictly according to EXP[des]
    const newPins = await C.getAllPinsByPrimitiveId(newPid);
    const pinMap = EXP[sp.des];
    const wired = [];
    for (const pn of newPins) {
      const num = String(pn.getState_PinNumber());
      const net = pinMap[num];
      if (!net) throw Error('Unmapped pin ' + sp.des + '-' + num + ' (expected keys: ' + Object.keys(pinMap).join(',') + ')');
      wired.push(await stubWire({
        num,
        x: pn.getState_X(),
        y: pn.getState_Y(),
        rot: pn.getState_Rotation(),
      }, net, 20));
    }
    if (wired.length !== Object.keys(pinMap).length) {
      throw Error('Pin count mismatch for ' + sp.des + ': wired=' + wired.length + ' expected=' + Object.keys(pinMap).length);
    }

    // Add clear polarity note on Page 01 for J6
    let noteAdded = false;
    if (sp.note && T?.create) {
      const existingNote = (await T.getAll?.() ?? []).some(t => String(t.getState_Content?.() || '').includes('J6 3.7V Li-Ion PH2.0 R/A'));
      if (!existingNote) {
        try { noteAdded = !!(await T.create(75, 165, sp.note, undefined, '#1A5276', undefined, 7, false, false, false, 0)); } catch {}
      }
    }

    report.push({
      des: sp.des, label: sp.label,
      oldPos: [oldX, oldY, oldRot, oldMir],
      oldPins: oldPinPts,
      deletedWires,
      newPins: newPins.map(pn => ({ num: String(pn.getState_PinNumber()), x: snap5(pn.getState_X()), y: snap5(pn.getState_Y()), rot: pn.getState_Rotation() })),
      wired,
      noteAdded,
    });
  }
  await D.save();
}

// Re-verify ERC, netlist, and BOM
const drc = await eda.sch_Drc.check(true, false, true);
const netlist = await eda.sch_Netlist.getNetlist('Protel2').catch(() => null);
const bomFile = await eda.sch_ManufactureData.getBomFile('robot-BOM.csv', 'csv').catch(() => null);
const bomCsv = bomFile ? await bomFile.text() : null;

await openPage('${PCB_ID}');
return { report, drc, netlist, bomCsv };
`;

const r = await invokeScript(script, { sessionId: sid, mutating: true, timeoutMs: 120_000 });
if (!r.ok) {
  console.error('BAT6 SCH FAILED:', JSON.stringify(r, null, 2));
  process.exit(1);
}
const v = r.value;
if (!v.netlist || !v.bomCsv) {
  console.error('Missing netlist or bomCsv!');
  process.exit(1);
}

const newNets = parseProtel2(v.netlist);
const allNetNames = new Set([...Object.keys(oldNets), ...Object.keys(newNets)]);
const diffs: Array<{ net: string; added: string[]; removed: string[] }> = [];
for (const n of allNetNames) {
  const o = new Set(oldNets[n] || []);
  const nw = new Set(newNets[n] || []);
  const added = [...nw].filter(x => !o.has(x));
  const removed = [...o].filter(x => !nw.has(x));
  if (added.length || removed.length) diffs.push({ net: n, added, removed });
}

fs.writeFileSync(path.resolve('designs/TideBot/robot.net'), v.netlist, 'utf8');
fs.writeFileSync(path.resolve('designs/TideBot/robot-BOM.csv'), v.bomCsv, 'utf8');
const summary = {
  sessionId: sid,
  report: v.report,
  drc: v.drc,
  totalNetsOld: Object.keys(oldNets).length,
  totalNetsNew: Object.keys(newNets).length,
  netDiffs: diffs,
  bomHits: v.bomCsv.split(/\r?\n/).filter((l: string) => /C492412|C492410|C173752|C81276|LCD-1\.54/.test(l)),
};
fs.writeFileSync(path.join(OUT_DIR, 'bat6-sch-result.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));
if (diffs.length) {
  console.error('WARNING: NETLIST DIFF DETECTED!', diffs);
  process.exit(2);
}

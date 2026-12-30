// Run with node --import tsx --test scripts/readiness.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { instantiateCircuitBlock } from '../src/lib/circuitBlocks.ts';
import { autoLayoutAndRouteDesign } from '../src/lib/autoLayoutEngine.ts';
import { getDistilledLayoutPriors } from '../src/lib/distilledKnowledge.ts';
import { applyDesignDrawing, runCoDesignAudit } from '../src/lib/edaAnalyzer.ts';
import { checkPcbConnectivity } from '../src/lib/pcbConnectivity.ts';
import { refineDraftRouting } from '../src/lib/previewRouting.ts';

function draftBoard(blockId) {
  const { drawing } = instantiateCircuitBlock({ blockId, project: null, mode: 'new_project' });
  const a = autoLayoutAndRouteDesign({ components: drawing.schematicComponents, stage: 'full',
    boardWidthMm: 45, boardHeightMm: 35, label: blockId, layoutPriors: getDistilledLayoutPriors(), includeGndPour: true });
  return applyDesignDrawing(null, { ...drawing, ...a, board: { widthMm: a.boardWidthMm,
    heightMm: a.boardHeightMm, layers: 2, shape: a.boardShape, outline: a.boardOutline } }).project;
}

test('TPS54302 使能脚悬空，旧电路中 EN 直连 12V、24V 应报错', () => {
  const p = draftBoard('buck_tps54302_5v');
  const chip = p.schematic.components.find(c => c.value === 'TPS54302');
  const en = chip.pins.find(pin => pin.number === '5');
  assert.equal(chip.lcscPart, 'C311983');
  assert.ok(!en.net);
  assert.ok(p.schematic.components.some(c => c.designator.startsWith('C') &&
    ['12V','GND'].every(net => c.pins.some(pin => pin.net === net))));
  assert.ok(!runCoDesignAudit(p).some(f => ['DS-ABS-02','SCH-CAP-01','PCB-PWR-WIDTH'].includes(f.code)));
  for (const net of ['12V', 'VIN_24V_RAW']) {
    en.net = net;
    assert.ok(runCoDesignAudit(p).some(f => f.code === 'DS-ABS-02' && f.affectedNets.includes(net)));
  }
  en.net = '3V3';
  assert.ok(!runCoDesignAudit(p).some(f => f.code === 'DS-ABS-02'));
});

for (const [id, net] of [['buck_tps54302_5v', 'BUCK_FB'], ['stm32f103_min', '3V3']]) {
  test('草稿局部补线保留器件和其他网络 ' + net, () => {
    const p = draftBoard(id);
    const old = structuredClone(p.pcb);
    const live = { ...p, capture: { pcbDocumentId: 'captured' } };
    assert.equal(refineDraftRouting(live), live);
    const result = refineDraftRouting(p);
    assert.deepEqual(p.pcb, old);
    assert.deepEqual(result.pcb.footprints, old.footprints);
    const targets = new Set([net, ...runCoDesignAudit(p)
      .filter(f => ['DFM-STUB-01','DFM-DIAG-01','DFM-RIGHT-01','DFM-TEE-01'].includes(f.code))
      .flatMap(f => f.affectedNets ?? [])]);
    const unaffected = t => !targets.has(t.net);
    assert.deepEqual(result.pcb.tracks.filter(unaffected), old.tracks.filter(unaffected));
    assert.deepEqual(result.pcb.vias.filter(v => unaffected(v) && v.net !== 'GND'),
      old.vias.filter(v => unaffected(v) && v.net !== 'GND'));
    const ground = result.pcb.vias.filter(v => v.net === 'GND');
    assert.deepEqual(ground.slice(0, old.vias.filter(v => v.net === 'GND').length), old.vias.filter(v => v.net === 'GND'));
    assert.deepEqual(runCoDesignAudit(result).filter(f => /^(DFM-|SI-)/.test(f.code)).map(f => f.code), []);
    assert.ok(!checkPcbConnectivity(result.pcb).gaps.some(g => g.net === net));
    assert.deepEqual(runCoDesignAudit(result).filter(f => f.severity === 'error').map(f => f.code), []);
  });
}
import { runPreTapeoutCrossReview } from '../src/lib/preTapeoutReview.ts';

test('无工程或缺少文档标识时待核验，不能展示零错误', () => {
  const report = runPreTapeoutCrossReview({ project: null, liveInspection: {
    ok: true, officialDrcCount: 0, ratTotal: 0, outOfBoardCount: 0,
  } });
  assert.equal(report.ercDrcSummary.deterministicErrors, null);
  assert.equal(report.ercDrcSummary.liveDrcCount, null);
  assert.ok(report.angles.every(a => a.status !== 'pass'));
  assert.notEqual(report.readinessLevel, 'ready_after_manual_check');
});
import { evaluateTurnMilestones } from '../src/engine/subagentStateMachine.ts';
import { hasReleaseEvidence } from '../src/engine/trajectoryStore.ts';
import { verifyAndEnrichDesignParts } from '../src/lib/lcscLookup.ts';
import { verifyGerberZipBuffer } from '../src/lib/manufactureExport.ts';
import { LcedaScripts } from '../src/lib/lcedaCli.ts';
import { inEditorPreview, invokeScript } from '../src/lib/lcedaExecutor.ts';

process.env.LCEDA_DISABLE_CLI = '1';

test('红绿黄 LED 各自保留明确料号，缺失时不做替换', () => {
  const parts = ['红', '绿', '黄'].map((color, i) => ({ designator: 'D' + (i+1), name: 'LED', value: color + '色 LED' }));
  const result = verifyAndEnrichDesignParts(parts);
  assert.ok(result.components.every(c => !c.lcscPart));
  assert.ok(result.report.every(p => p.status === 'unverified'));
  const specified = parts.map((p, i) => ({ ...p, lcscPart: 'C' + (9000000 + i) }));
  assert.deepEqual(verifyAndEnrichDesignParts(specified).components, specified);
});

test('工具名和文字不能证明验收，审查错误必须阻止通过', () => {
  const evaluate = trace => evaluateTurnMilestones({
    prompt: '审查', replyText: '验收通过', toolTraces: [{ toolName: 'run_erc_drc_dfm_audit', ...trace }],
    drawings: [], hasPlan: false, project: null,
  });
  for (const trace of [{}, { auditErrors: 0 }])
    assert.ok(evaluate(trace).milestones.every(m => m.status === 'pending'));
  const report = evaluate({ auditErrors: 1 });
  assert.equal(report.sixDimAcceptance.electricalErcDrc, 'blocked');
  assert.equal(report.milestones[3].status, 'blocked');
});

test('旧版自标通过、摆件预览和缺失复核证据不得用于训练', () => {
  const entry = { source: 'pre_tapeout', verification: { verified: true, ercErrors: 0, drcErrors: 0, overlaps: 0 },
    steps: [{ ok: true, args: { stage: 'placement' } }] };
  assert.equal(hasReleaseEvidence(entry), false);
  entry.verification.evidence = { documentId: 'doc', revision: 'rev', ercReportId: 'erc', drcReportId: 'drc',
    signoffId: 'approval', ratlines: 0, measuredAt: new Date().toISOString() };
  assert.equal(hasReleaseEvidence(entry), false);
  entry.steps[0].args.stage = 'full';
  assert.equal(hasReleaseEvidence(entry), true);
  entry.verification.evidence.signoffId = '';
  assert.equal(hasReleaseEvidence(entry), false);
});

test('预演异步上下文阻断写入', async () => {
  const result = await inEditorPreview(async () => {
    await Promise.resolve();
    return invokeScript('return 1', { mutating: true });
  });
  assert.equal(result.error?.code, 'PREVIEW_ONLY');
  assert.deepEqual(result.argv, []);
});

test('Gerber 说明文件不算钻孔，重复文件不算第二个内层', async () => {
  const zip = new JSZip();
  for (const name of ['a.gtl','a.gbl','a.gts','a.gbs','a.gto','a.gko','a.g1','extra.g1']) zip.file(name, 'D01*');
  zip.file('readme.txt', 'Drill instructions');
  const result = await verifyGerberZipBuffer(await zip.generateAsync({ type: 'nodebuffer' }), 4);
  assert.deepEqual(result.missingLayers.sort(), ['drill', 'innerCopper']);
  assert.equal(result.ok, false);
});

test('新建板卡在创建图页前检查事务能力，拒绝复用旧图页', async () => {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  let creationCalls = 0;
  const eda = { dmt_Project: { getCurrentProjectInfo: async () => ({}) },
    dmt_Schematic: { createSchematic: async () => { creationCalls++; } } };
  for (const target of [undefined, { pcbUuid: 'previous' }]) {
    const script = LcedaScripts.syncFullDesignToNewBoard({ boardLabel: 'test', target, schematicComponents: [],
      pcbTracks: [], pcbFootprints: [], pcbVias: [], outline: [], boardWidthMm: 25, boardHeightMm: 30 });
    assert.doesNotMatch(script, /\.delete\(oldIds\)/);
    const result = await new AsyncFunction('eda', script)(eda);
    assert.equal(result.ok, false);
    assert.match(result.error, target ? /旧图页/ : /事务/);
    assert.equal(creationCalls, 0);
  }
});

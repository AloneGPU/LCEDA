import assert from 'node:assert/strict';
import {
  applyDesignDrawing,
  applyDesignPatch,
  runCoDesignAuditWithReport,
} from '../src/lib/edaAnalyzer.ts';
import { analyzeCircuitTopology } from '../src/lib/topologyAnalyzer.ts';
import { checkPcbConnectivity } from '../src/lib/pcbConnectivity.ts';
import { runPreTapeoutCrossReview } from '../src/lib/preTapeoutReview.ts';
import { routePcb } from '../src/lib/pcbRouter.ts';
import { instantiateCircuitBlock, listCircuitBlocks } from '../src/lib/circuitBlocks.ts';
import { BUILTIN_LCEDA_WIKI_SKILLS, retrieveWikiGuidanceForContext } from '../src/lib/lcedaWikiSkills.ts';
import { formatInvokeCommand, parseCliCommandToArgs } from '../src/lib/lcedaCli.ts';
import { buildProjectFromCapture } from '../src/lib/lcedaLiveCapture.ts';
import { searchLcscParts, verifyAndEnrichDesignParts } from '../src/lib/lcscLookup.ts';
import { autoLayoutAndRouteDesign } from '../src/lib/autoLayoutEngine.ts';
import { buildPostSyncConvergencePlan } from '../src/lib/syncConvergence.ts';
import { cancelJob, enqueueJob, getJob, listJobs, waitForJob } from '../src/engine/taskQueue.ts';
import {
  decodeExportTextBuffer,
  evaluateManufactureDeliverablesGate,
  verifyBomContent,
  verifyGerberZipBuffer,
} from '../src/lib/manufactureExport.ts';
import {
  assertStageAllowed,
  assertToolAllowed,
  buildManualRoutingGuide,
} from '../src/engine/workflowMode.ts';
import { resolveRoleLlmConfig } from '../src/lib/llmProvider.ts';
import {
  getDistilledLayoutPriors,
  lookupRepairPlaybookForCodes,
  searchDistilledSubcircuits,
} from '../src/lib/distilledKnowledge.ts';
import { sanitizeForTrajectory } from '../src/engine/trajectoryStore.ts';
import { convertTrajectoryToOpenAiSft } from './export-trajectories.ts';
import JSZip from 'jszip';
import type { DesignDrawingAction, EdaProject, PcbFootprint, PcbTrack, PcbVia } from '../src/types/eda.ts';

// 1. CLI Command Adapter Test (official v4.1.70+ syntax)
const cmd = formatInvokeCommand('return await eda.pcb_Drc.check()');
assert.ok(cmd.startsWith('lceda-pro invoke'), 'invoke command should start with the binary + invoke');
assert.ok(cmd.includes('--code'), 'invoke must pass the payload through --code');
assert.ok(!/invoke\s+"return/.test(cmd), 'payload must never be a positional argument');
const parsedCmd = parseCliCommandToArgs(cmd);
assert.equal(parsedCmd.subcommand, 'invoke');
assert.ok(parsedCmd.args.includes('--code'), 'parsed argv keeps --code');
assert.equal(parsedCmd.script, 'return await eda.pcb_Drc.check()', 'parser recovers the script body');

// Legacy `exec` form must still normalize into `invoke --code`
const legacy = parseCliCommandToArgs('easyeda-pro exec "return 1 + 1"');
assert.equal(legacy.subcommand, 'invoke');
assert.ok(legacy.args.includes('--code'));
assert.equal(legacy.script, 'return 1 + 1');

// 2. Circuit Blocks + Schematic-Informed Incremental Design Test
const blocks = listCircuitBlocks();
assert.ok(blocks.length >= 6, 'Should have >= 6 verified circuit blocks');

const typec = instantiateCircuitBlock({ blockId: 'usb_typec_5v', project: null, mode: 'new_project' });
const { project: p1 } = applyDesignDrawing(null, typec.drawing);

const ldo = instantiateCircuitBlock({ blockId: 'ldo_ams1117_3v3', project: p1, targetRail: 'VBUS_5V' });
const { project: p2 } = applyDesignDrawing(p1, ldo.drawing);

const esp = instantiateCircuitBlock({ blockId: 'mcu_esp32_s3_core', project: p2, targetRail: '3V3' });
const { project: p3 } = applyDesignDrawing(p2, esp.drawing);

const sht = instantiateCircuitBlock({ blockId: 'i2c_sensor_sht30', project: p3, targetRail: '3V3' });
const { project: p4 } = applyDesignDrawing(p3, sht.drawing);

const topo = analyzeCircuitTopology(p4);
assert.ok(topo.powerRails.some((r) => r.net === 'VBUS_5V'), 'VBUS_5V rail detected');
assert.ok(topo.powerRails.some((r) => r.net === '3V3'), '3V3 rail detected');
assert.ok(topo.buses.some((b) => b.type === 'I2C'), 'I2C bus detected');
assert.ok(topo.buses.some((b) => b.type === 'USB'), 'USB bus detected');
assert.ok(
  topo.mcuPinMap.some((m) => m.sparePins.length >= 1),
  'At least one MCU-like device should expose spare pins'
);

// 3. Deterministic 18-rule Audit & One-Click Patch Verification
const buggyProject: EdaProject = {
  id: 'test-buggy',
  name: 'Buggy Verification Board',
  description: 'Tests new Type-C CC, Level Mismatch, Buck BST, and Copper Pour checks',
  sourceFormat: 'json',
  board: { widthMm: 50, heightMm: 40, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
  schematic: {
    components: [
      {
        id: 'j1',
        designator: 'J1',
        name: 'TYPE-C-16P',
        value: 'TYPE-C',
        footprint: 'USB-C-SMD_16P',
        category: 'CONNECTOR',
        x: 80,
        y: 80,
        width: 110,
        height: 90,
        pins: [
          { number: 'A4', name: 'VBUS', type: 'POWER_OUT', net: '5V' },
          { number: 'A5', name: 'CC1', type: 'IO', net: 'USB_CC1' },
          { number: 'B5', name: 'CC2', type: 'IO', net: 'USB_CC2' },
          { number: 'A1', name: 'GND', type: 'GND', net: 'GND' },
        ],
      },
      {
        id: 'u1',
        designator: 'U1',
        name: '5V_DRIVER',
        value: '74HC595',
        footprint: 'SOIC-16',
        category: 'INTERFACE',
        x: 220,
        y: 80,
        width: 110,
        height: 80,
        pins: [
          { number: '16', name: 'VCC', type: 'POWER_IN', net: '5V' },
          { number: '8', name: 'GND', type: 'GND', net: 'GND' },
          { number: '14', name: 'DATA', type: 'OUTPUT', net: 'SIG_IO' },
        ],
      },
      {
        id: 'u2',
        designator: 'U2',
        name: 'MCU_3V3',
        value: 'STM32F103',
        footprint: 'LQFP-48',
        category: 'MCU',
        x: 380,
        y: 80,
        width: 120,
        height: 90,
        pins: [
          { number: '1', name: 'VDD', type: 'POWER_IN', net: '3V3' },
          { number: '2', name: 'VSS', type: 'GND', net: 'GND' },
          { number: '3', name: 'PA0', type: 'INPUT', net: 'SIG_IO' },
        ],
      },
    ],
    wires: [],
  },
  pcb: {
    footprints: [
      { id: 'fp-j1', designator: 'J1', name: 'TYPE-C', package: 'USB-C', x: 10, y: 15, rotation: 0, layer: 'TOP', width: 9, height: 7, pads: [] },
      { id: 'fp-u1', designator: 'U1', name: '74HC595', package: 'SOIC-16', x: 25, y: 15, rotation: 0, layer: 'TOP', width: 6, height: 6, pads: [] },
    ],
    tracks: [],
    vias: [],
    zones: [],
  },
  datasheets: [],
};

const report = runCoDesignAuditWithReport(buggyProject);
const codes = new Set(report.findings.map((f) => f.code));
assert.ok(codes.has('ERC-TYPEC-01'), 'Should detect missing Type-C CC1/CC2 5.1k pull-downs');
assert.ok(codes.has('ERC-LEVEL-01'), 'Should detect 5V <-> 3.3V cross-voltage-domain signal mismatch');
assert.ok(codes.has('PCB-POUR-NONE'), 'Should detect missing GND copper pour');

// Apply one-click Type-C CC patch & GND pour patch and verify those findings clear
const ccPatch = report.findings.find((f) => f.code === 'ERC-TYPEC-01')?.patchAction;
assert.ok(ccPatch, 'Type-C CC finding should provide one-click patchAction');
const fixed1 = applyDesignPatch(buggyProject, ccPatch);

const pourPatch = report.findings.find((f) => f.code === 'PCB-POUR-NONE')?.patchAction;
assert.ok(pourPatch, 'GND pour finding should provide one-click patchAction');
const fixed2 = applyDesignPatch(fixed1, pourPatch);

const reportAfter = runCoDesignAuditWithReport(fixed2);
const codesAfter = new Set(reportAfter.findings.map((f) => f.code));
assert.ok(!codesAfter.has('ERC-TYPEC-01'), 'Type-C CC error should be resolved after patch');
assert.ok(!codesAfter.has('PCB-POUR-NONE'), 'GND pour warning should be resolved after patch');
const preTapeoutAfter = runPreTapeoutCrossReview({ project: fixed2 });
assert.ok(
  !preTapeoutAfter.findings.some((f) => f.id === 'pt-typec-cc-check'),
  'Pre-tapeout review should recognize USB_CC1/USB_CC2 nets with independent pull-downs'
);

// Live EasyEDA captures often return generic pin names (P44/P7) for MCU pins.
// The pre-tapeout BOOT0/NRST checks must also recognize the actual net names and
// the resistor/capacitor network instead of declaring them missing.
const bootResetProject: EdaProject = {
  id: 'boot-reset-regression',
  name: 'boot-reset-regression',
  description: '',
  sourceFormat: 'json',
  board: { widthMm: 20, heightMm: 14, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
  schematic: {
    components: [
      {
        id: 'reg-u9', designator: 'U9', name: 'STM32F103C8T6', value: 'STM32F103C8T6',
        footprint: 'LQFP-48', category: 'MCU', x: 60, y: 60, width: 120, height: 100,
        pins: [
          { number: '44', name: 'P44', type: 'IO', net: 'BOOT0' },
          { number: '7', name: 'P7', type: 'IO', net: 'NRST' },
        ],
      },
      {
        id: 'reg-r4', designator: 'R4', name: '10k', value: '10k', footprint: 'R0603',
        category: 'PASSIVE', x: 0, y: 0, width: 60, height: 40,
        pins: [
          { number: '1', name: 'P1', type: 'IO', net: 'BOOT0' },
          { number: '2', name: 'P2', type: 'GND', net: 'GND' },
        ],
      },
      {
        id: 'reg-r3', designator: 'R3', name: '10k', value: '10k', footprint: 'R0603',
        category: 'PASSIVE', x: 0, y: 0, width: 60, height: 40,
        pins: [
          { number: '1', name: 'P1', type: 'IO', net: 'NRST' },
          { number: '2', name: 'P2', type: 'POWER_IN', net: '3V3' },
        ],
      },
      {
        id: 'reg-c11', designator: 'C11', name: '100nF', value: '100nF', footprint: 'C0603',
        category: 'PASSIVE', x: 0, y: 0, width: 60, height: 40,
        pins: [
          { number: '1', name: 'P1', type: 'IO', net: 'NRST' },
          { number: '2', name: 'P2', type: 'GND', net: 'GND' },
        ],
      },
    ],
    wires: [],
  },
  pcb: { footprints: [], tracks: [], vias: [], zones: [] },
  datasheets: [],
};
const bootResetReview = runPreTapeoutCrossReview({ project: bootResetProject });
assert.ok(
  !bootResetReview.findings.some((f) => f.id === 'pt-mcu-boot-state'),
  'Pre-tapeout should recognize BOOT0 net with a pull-down resistor when the pin name is generic'
);
assert.ok(
  !bootResetReview.findings.some((f) => f.id === 'pt-mcu-reset-state'),
  'Pre-tapeout should recognize the NRST RC network when the pin name is generic'
);

// 4. JLCEDA Wiki Knowledge Base & New Deterministic Wiki Audit Rules Test
assert.equal(BUILTIN_LCEDA_WIKI_SKILLS.length, 7, 'Should expose 7 official JLCEDA Wiki/Exam skill packs');
const bjtWikiCards = retrieveWikiGuidanceForContext({ query: '三极管基极直连GPIO导致单片机发热 TPS5430带载纹波很大' });
assert.ok(bjtWikiCards.some((c) => c.id === 'wiki-bjt-mos-gpio'), 'Should retrieve Wiki BJT error-01 card');
assert.ok(bjtWikiCards.some((c) => c.id === 'wiki-dcdc-ripple'), 'Should retrieve Wiki DC-DC error-02 card');

const wikiTestProj: EdaProject = {
  ...buggyProject,
  id: 'test-wiki-rules',
  schematic: {
    components: [
      ...buggyProject.schematic.components,
      {
        id: 'q1',
        designator: 'Q1',
        name: 'S8050',
        value: 'NPN_8050',
        footprint: 'SOT-23',
        category: 'INTERFACE',
        x: 420,
        y: 180,
        width: 40,
        height: 40,
        pins: [
          { number: '1', name: 'B', type: 'INPUT', net: 'SIG_IO' },
          { number: '2', name: 'E', type: 'IO', net: 'GND' },
          { number: '3', name: 'C', type: 'OUTPUT', net: 'RELAY_DRV' },
        ],
      },
    ],
    wires: [],
  },
  pcb: {
    footprints: [
      ...buggyProject.pcb.footprints,
      {
        id: 'fp-r99',
        designator: 'R99',
        name: '10k',
        package: '0603',
        x: 35,
        y: 20,
        rotation: 0,
        layer: 'TOP',
        width: 1.6,
        height: 0.8,
        pads: [{ number: '1', net: '3V3', x: -0.7, y: 0, width: 0.8, height: 0.8, shape: 'rect' }],
      },
    ],
    tracks: [
      {
        id: 'trk-acute',
        net: '3V3',
        layer: 'TOP',
        widthMm: 0.25,
        points: [
          { x: 5, y: 5 },
          { x: 10, y: 5 },
          { x: 6, y: 6.2 },
        ],
      },
      {
        id: 'trk-hv',
        net: 'AC_220V',
        layer: 'TOP',
        widthMm: 0.5,
        points: [
          { x: 20, y: 25 },
          { x: 30, y: 25 },
        ],
      },
      {
        id: 'trk-lv',
        net: 'GND',
        layer: 'TOP',
        widthMm: 0.5,
        points: [
          { x: 20, y: 26.2 },
          { x: 30, y: 26.2 },
        ],
      },
    ],
    vias: [{ id: 'v-in-pad', net: '3V3', x: 34.3, y: 20, drillMm: 0.3, outerMm: 0.6 }],
    zones: [{ id: 'z1', net: 'GND', layer: 'BOTTOM', x: 0, y: 0, width: 50, height: 40 }],
  },
};
const wikiReport = runCoDesignAuditWithReport(wikiTestProj);
const wikiCodes = new Set(wikiReport.findings.map((f) => f.code));
assert.ok(wikiCodes.has('ERC-BJT-01'), 'Should detect BJT base directly wired to MCU GPIO without series resistor');
assert.ok(wikiCodes.has('DFM-ACUTE-01'), 'Should detect <75° acute PCB trace bend');
assert.ok(wikiCodes.has('DFM-VIP-01'), 'Should detect unplugged via-in-pad on 2-layer 0603 SMD pad');
assert.ok(wikiCodes.has('DRC-HV-01'), 'Should detect AC_220V creepage < 2.5mm');

// 5. Capture Outline Polygon + Bare CustomPads Regression
const capturedRes = buildProjectFromCapture({
  ok: true,
  projectName: 'HeartPadCapture',
  schematic: { components: [], wires: [] },
  pcb: {
    board: {
      widthMil: 2000,
      heightMil: 2000,
      originXMil: 0,
      originYMil: 0,
      layers: 2,
      outlinePoints: [
        { x: 0, y: 1000 },
        { x: 1000, y: 0 },
        { x: 2000, y: 1000 },
        { x: 1000, y: 2000 },
      ],
    },
    components: [],
    lines: [],
    vias: [],
    pours: [],
    pads: [
      { number: '1', net: 'ANT1', x: 800, y: 900, width: 86.6, height: 196.85, shape: 'OVAL', layer: 1 },
      { number: '2', net: 'ANT2', x: 1036, y: 900, width: 86.6, height: 196.85, shape: 'OVAL', layer: 1 },
    ],
  },
});
assert.equal(capturedRes.project.board.outline?.length, 4, 'Capture should preserve non-rectangular polygon outline');
assert.equal(capturedRes.project.pcb.customPads?.length, 2, 'Capture should preserve unbound standalone bare SMD pads');

// 6. DFM-SKILL-01 & High-Speed SI Diff-Pair Tightening Regression
const dfmSkill = BUILTIN_LCEDA_WIKI_SKILLS.find((s) => /dfm/i.test(s.id));
const siSkill = BUILTIN_LCEDA_WIKI_SKILLS.find((s) => /routing-si|si/i.test(s.id));
assert.ok(dfmSkill && siSkill, 'Built-in DFM and SI Wiki skill packs should exist');

const oversizeAndDiffProj: EdaProject = {
  ...wikiTestProj,
  id: 'test-skill-gates',
  board: { ...wikiTestProj.board, widthMm: 112, heightMm: 85, layers: 2 },
  pcb: {
    ...wikiTestProj.pcb,
    tracks: [
      { id: 'dp1', net: 'USB_DP', layer: 'TOP', widthMm: 0.2, points: [{ x: 10, y: 10 }, { x: 20, y: 10 }] },
      { id: 'dm1', net: 'USB_DM', layer: 'TOP', widthMm: 0.2, points: [{ x: 10, y: 11 }, { x: 20.25, y: 11 }] },
    ],
  },
};
const defaultDiffReport = runCoDesignAuditWithReport(oversizeAndDiffProj);
assert.ok(
  !defaultDiffReport.findings.some((f) => f.code === 'SI-DIFF-03'),
  'Default 0.5mm skew threshold should pass 0.25mm skew'
);
const dfmGatedReport = runCoDesignAuditWithReport(oversizeAndDiffProj, 's1', dfmSkill);
assert.ok(
  dfmGatedReport.findings.some((f) => f.code === 'DFM-SKILL-01'),
  'Should fire DFM-SKILL-01 when board exceeds 100x100mm under DFM skill pack'
);
const siGatedReport = runCoDesignAuditWithReport(oversizeAndDiffProj, 's2', siSkill);
const siDiffFinding = siGatedReport.findings.find((f) => f.code === 'SI-DIFF-03');
assert.ok(
  siDiffFinding,
  'Should fire SI-DIFF-03 for 0.25mm skew when High-Speed SI skill pack tightens limit to 0.15mm'
);
assert.ok(
  siDiffFinding.fixSuggestion?.includes('< 0.15mm'),
  'SI-DIFF-03 fixSuggestion should expose the active dynamic threshold (< 0.15mm)'
);

const pwrConsistProj: EdaProject = {
  ...wikiTestProj,
  id: 'test-pwr-consist',
  pcb: {
    ...wikiTestProj.pcb,
    tracks: [
      { id: 'vbus-trunk', net: 'VBUS_5V', layer: 'TOP', widthMm: 1.0, points: [{ x: 10, y: 10 }, { x: 15, y: 10 }] },
      { id: 'vbus-neck', net: 'VBUS_5V', layer: 'TOP', widthMm: 0.3, points: [{ x: 15, y: 10 }, { x: 18, y: 10 }] },
      { id: 'vcc-trunk', net: 'VCC_3V3', layer: 'TOP', widthMm: 1.0, points: [{ x: 10, y: 20 }, { x: 15, y: 20 }] },
      { id: 'vcc-stub', net: 'VCC_3V3', layer: 'TOP', widthMm: 0.25, points: [{ x: 15, y: 20 }, { x: 15.6, y: 20 }] },
    ],
  },
};
const pwrConsistReport = runCoDesignAuditWithReport(pwrConsistProj);
assert.ok(
  pwrConsistReport.findings.some((f) => f.code === 'PWR-TRK-CONSIST-01' && f.affectedNets.includes('VBUS_5V')),
  'Should fire PWR-TRK-CONSIST-01 for same-layer VBUS_5V trunk 1.0mm + 0.3mm neck'
);
assert.ok(
  !pwrConsistReport.findings.some((f) => f.code === 'PWR-TRK-CONSIST-01' && f.affectedNets.includes('VCC_3V3')),
  'Should ignore <1.0mm short fanout stub on VCC_3V3'
);

// 7. LCSC Lookup & Modular Multi-IC AutoLayout + 2-Layer A* Router Regression
const lcscHit = await searchLcscParts({ query: 'C84256' });
assert.ok(
  lcscHit.results.some((r) => r.lcscPart === 'C84256' && r.package === 'LED0805' && (r.pins?.length ?? 0) === 2),
  'searchLcscParts should resolve C84256 with LED0805 footprint and 2 pins'
);

const generalAuto = autoLayoutAndRouteDesign({
  label: 'STM32_Minimal_Board',
  boardWidthMm: 60,
  boardHeightMm: 45,
  includeGndPour: true,
  components: [
    {
      id: 'j1',
      designator: 'J1',
      name: 'USB-C',
      value: 'TYPE-C-16P',
      footprint: 'USB-TYPE-C-16P',
      category: 'CONNECTOR',
      x: 0,
      y: 0,
      width: 120,
      height: 80,
      pins: [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'VBUS', type: 'POWER_OUT', net: 'VBUS' },
      ],
    },
    {
      id: 'u1',
      designator: 'U1',
      name: 'AMS1117-3.3',
      value: 'AMS1117-3.3',
      footprint: 'SOT-223',
      category: 'POWER',
      x: 0,
      y: 0,
      width: 120,
      height: 80,
      pins: [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'VOUT', type: 'POWER_OUT', net: '3V3' },
        { number: '3', name: 'VIN', type: 'POWER_IN', net: 'VBUS' },
      ],
    },
    {
      id: 'u2',
      designator: 'U2',
      name: 'STM32F103C8T6',
      value: 'STM32F103C8T6',
      footprint: 'LQFP-48',
      category: 'MCU',
      x: 0,
      y: 0,
      width: 160,
      height: 160,
      pins: [
        { number: '1', name: 'VDD', type: 'POWER_IN', net: '3V3' },
        { number: '2', name: 'VSS', type: 'GND', net: 'GND' },
        { number: '3', name: 'OSC_IN', type: 'INPUT', net: 'CLK_IN' },
        { number: '4', name: 'PA0', type: 'OUTPUT', net: 'LED_DRV' },
      ],
    },
    {
      id: 'y1',
      designator: 'Y1',
      name: '8MHz',
      value: '8MHz',
      footprint: 'SMD-3225',
      category: 'CRYSTAL',
      x: 0,
      y: 0,
      width: 80,
      height: 60,
      pins: [
        { number: '1', name: 'XIN', type: 'IO', net: 'CLK_IN' },
        { number: '2', name: 'GND', type: 'GND', net: 'GND' },
      ],
    },
    {
      id: 'c1',
      designator: 'C1',
      name: '100nF',
      value: '100nF',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'INPUT', net: '3V3' },
        { number: '2', name: '2', type: 'GND', net: 'GND' },
      ],
    },
    {
      id: 'r1',
      designator: 'R1',
      name: '1k',
      value: '1k',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'INPUT', net: 'LED_DRV' },
        { number: '2', name: '2', type: 'OUTPUT', net: 'LED_K' },
      ],
    },
    {
      id: 'led1',
      designator: 'LED1',
      name: 'RED',
      value: 'LED0805-RD',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: 'A', type: 'INPUT', net: 'LED_K' },
        { number: '2', name: 'K', type: 'OUTPUT', net: 'GND' },
      ],
    },
  ],
});
const fpJ1 = generalAuto.pcbFootprints.find((f) => f.designator === 'J1')!;
const fpU2 = generalAuto.pcbFootprints.find((f) => f.designator === 'U2')!;
const fpY1 = generalAuto.pcbFootprints.find((f) => f.designator === 'Y1')!;
const fpC1 = generalAuto.pcbFootprints.find((f) => f.designator === 'C1')!;
assert.ok(fpJ1 && fpU2 && fpY1 && fpC1, 'All general board footprints should be placed');
assert.ok(fpJ1.x <= 12, `Connector J1 should sit near left perimeter (got x=${fpJ1.x})`);
assert.ok(Math.hypot(fpC1.x - fpU2.x, fpC1.y - fpU2.y) <= 12, 'Decap C1 should sit close to MCU U2');
assert.ok(Math.hypot(fpY1.x - fpU2.x, fpY1.y - fpU2.y) <= 14, 'Crystal Y1 should sit close to MCU U2');
assert.ok(generalAuto.pcbTracks.length > 0, 'General A* router should produce routed copper tracks');
for (let i = 0; i < generalAuto.pcbFootprints.length; i++) {
  for (let j = i + 1; j < generalAuto.pcbFootprints.length; j++) {
    const a = generalAuto.pcbFootprints[i];
    const b = generalAuto.pcbFootprints[j];
    const overlapX = Math.abs(a.x - b.x) < (a.width + b.width) / 2;
    const overlapY = Math.abs(a.y - b.y) < (a.height + b.height) / 2;
    assert.ok(!(overlapX && overlapY), `Footprints ${a.designator} and ${b.designator} must not overlap`);
  }
}

// 7b. 画板红线 50 条规则（8 条新几何规则）回归 + A* 生成器合规
const generalDrawing: DesignDrawingAction = {
  id: 'verify-general-auto',
  label: 'general auto',
  mode: 'new_project',
  description: 'verify-generated-board compliance',
  board: {
    widthMm: generalAuto.boardWidthMm,
    heightMm: generalAuto.boardHeightMm,
    layers: 2,
    shape: generalAuto.boardShape,
    outline: generalAuto.boardOutline,
  },
  schematicComponents: generalAuto.schematicComponents,
  schematicWires: generalAuto.schematicWires,
  pcbFootprints: generalAuto.pcbFootprints,
  pcbTracks: generalAuto.pcbTracks,
  pcbVias: generalAuto.pcbVias,
  pcbZones: generalAuto.pcbZones,
  pcbCustomPads: generalAuto.pcbCustomPads ?? [],
  cliScript: '',
};
const { project: autoProj } = applyDesignDrawing(null, generalDrawing);
const autoAudit = runCoDesignAuditWithReport(autoProj, 'verify-50');
const autoCodes = new Set(autoAudit.findings.map((f) => f.code));
for (const code of [
  'DFM-RIGHT-01',
  'DFM-ACUTE-01',
  'DFM-DIAG-01',
  'DFM-STUB-01',
  'DFM-DEAD-01',
  'DFM-TEE-01',
  'DFM-CROSS-01',
  'DFM-REDUNDANT-01',
]) {
  assert.ok(!autoCodes.has(code), `A* generator must comply with ${code}: got ${JSON.stringify(autoAudit.findings.filter((f) => f.code === code).map((f) => f.title))}`);
}
assert.ok(
  generalAuto.pcbVias.filter((v) => v.id.startsWith('auto-guard-via-Y1')).length >= 8,
  'Crystal Y1 must get a GND guard-via array'
);

// 8. Phase A Regression: LCSC Part Verification Gate, Staged Pipeline & Post-Sync DRC Convergence Plan
const partGate = verifyAndEnrichDesignParts([
  {
    id: 'g-led',
    designator: 'LED1',
    name: '红色 LED',
    value: '0805 红色 LED',
    footprint: 'SMD',
    category: 'PASSIVE',
    x: 0,
    y: 0,
    width: 60,
    height: 40,
    pins: [
      { number: '1', name: 'A', type: 'INPUT', net: 'SIG' },
      { number: '2', name: 'K', type: 'OUTPUT', net: 'GND' },
    ],
  },
  {
    id: 'g-fake',
    designator: 'U99',
    name: 'CustomFake',
    value: 'FAKE99',
    lcscPart: 'C99999999',
    footprint: 'QFN-16',
    category: 'MCU',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    pins: [{ number: '1', name: 'VDD', type: 'POWER_IN', net: '3V3' }],
  },
]);
assert.equal(partGate.components[0].lcscPart, undefined, 'An LED description does not authorize a supplier ID');
assert.equal(partGate.report[0].status, 'unverified');
assert.equal(partGate.report[1].status, 'unverified', 'Fake C99999999 should be flagged unverified');

const stageSeed = [
  {
    id: 's-u1',
    designator: 'U1',
    name: 'AMS1117-3.3',
    value: 'AMS1117-3.3',
    footprint: 'SOT-223',
    category: 'POWER' as const,
    x: 0,
    y: 0,
    width: 120,
    height: 80,
    pins: [
      { number: '1', name: 'GND', type: 'GND' as const, net: 'GND' },
      { number: '2', name: 'VOUT', type: 'POWER_OUT' as const, net: '3V3' },
      { number: '3', name: 'VIN', type: 'POWER_IN' as const, net: 'VBUS' },
    ],
  },
  {
    id: 's-c1',
    designator: 'C1',
    name: '100nF',
    value: '100nF',
    footprint: '0805',
    category: 'PASSIVE' as const,
    x: 0,
    y: 0,
    width: 60,
    height: 40,
    pins: [
      { number: '1', name: '1', type: 'INPUT' as const, net: '3V3' },
      { number: '2', name: '2', type: 'GND' as const, net: 'GND' },
    ],
  },
];
const stageSch = autoLayoutAndRouteDesign({
  label: 'StagedTest',
  stage: 'schematic',
  boardWidthMm: 40,
  boardHeightMm: 30,
  components: stageSeed,
});
assert.equal(stageSch.stage, 'schematic');
assert.equal(stageSch.pcbFootprints.length, 0, 'schematic stage should emit 0 footprints');
assert.equal(stageSch.pcbTracks.length, 0, 'schematic stage should emit 0 tracks');

const stagePlace = autoLayoutAndRouteDesign({
  label: 'StagedTest',
  stage: 'placement',
  boardWidthMm: 40,
  boardHeightMm: 30,
  components: stageSeed,
});
assert.equal(stagePlace.pcbFootprints.length, 2, 'placement stage should place footprints');
assert.equal(stagePlace.pcbTracks.length, 0, 'placement stage should emit 0 tracks');

const tweakedFootprints = stagePlace.pcbFootprints.map((fp) =>
  fp.designator === 'U1' ? { ...fp, x: 14.5, y: 12.5 } : fp
);
const stageRoute = autoLayoutAndRouteDesign({
  label: 'StagedTest',
  stage: 'routing',
  boardWidthMm: 40,
  boardHeightMm: 30,
  components: stageSeed,
  preserveFootprints: tweakedFootprints,
});
const routedU1 = stageRoute.pcbFootprints.find((f) => f.designator === 'U1')!;
assert.equal(routedU1.x, 14.5, 'routing stage should preserve reviewed U1.x');
assert.equal(routedU1.y, 12.5, 'routing stage should preserve reviewed U1.y');
assert.ok(stageRoute.pcbTracks.length > 0, 'routing stage should route PCB tracks');

const convProj: EdaProject = {
  ...buggyProject,
  id: 'test-convergence-plan',
  pcb: {
    ...buggyProject.pcb,
    tracks: [
      {
        id: 't-thin-pwr',
        net: 'VBUS_5V',
        layer: 'TOP',
        widthMm: 0.15,
        points: [{ x: 10, y: 10 }, { x: 20, y: 10 }],
      },
    ],
    zones: [],
  },
};
const convPlan = buildPostSyncConvergencePlan(convProj, { officialDrcCount: 2, drcViolations: [] });
assert.ok(
  convPlan.safeRepairIntents.some((i) => i.kind === 'setTrackWidth') &&
    convPlan.safeRepairIntents.some((i) => i.kind === 'createPour'),
  'buildPostSyncConvergencePlan should extract supported setTrackWidth and createPour into safeRepairIntents'
);
assert.ok(
  convPlan.safeRepairIntents.every((i) => i.kind === 'setTrackWidth' || i.kind === 'createPour'),
  'safeRepairIntents must only include non-approval supported capabilities'
);

// 9. Phase B Regression: Durable Async Job Queue + Gerber ZIP & UTF-16LE BOM Verifiers
const j1 = enqueueJob({
  projectId: 'q-test',
  type: 'pcb',
  kind: 'custom_invoke',
  label: 'Job 1',
  inputRef: 'j1',
  runner: async ({ setProgress }) => {
    setProgress(50, 'halfway', 'running');
    await new Promise((r) => setTimeout(r, 60));
    return { done: 1 };
  },
});
const j2 = enqueueJob({
  projectId: 'q-test',
  type: 'pcb',
  kind: 'custom_invoke',
  label: 'Job 2 (cancel target)',
  inputRef: 'j2',
  runner: async () => ({ done: 2 }),
});
const cancelledJ2 = await cancelJob(j2.id);
assert.ok(cancelledJ2.ok && cancelledJ2.job?.status === 'cancelled', 'Queued job should cancel cleanly while Job 1 runs');
const doneJ1 = await waitForJob(j1.id, 5000);
assert.equal(doneJ1?.status, 'completed', 'Job 1 should complete asynchronously');
assert.equal((doneJ1?.result as { done?: number })?.done, 1);
assert.ok((await listJobs(10)).some((j) => j.id === j1.id), 'listJobs should include completed job');
assert.equal((await getJob(j2.id))?.status, 'cancelled');

const goodZip = new JSZip();
goodZip.file('Gerber_TopLayer.GTL', 'G04*');
goodZip.file('Gerber_BottomLayer.GBL', 'G04*');
goodZip.file('Gerber_TopSolderMaskLayer.GTS', 'G04*');
goodZip.file('Gerber_BottomSolderMaskLayer.GBS', 'G04*');
goodZip.file('Gerber_TopSilkscreenLayer.GTO', 'G04*');
goodZip.file('Gerber_BoardOutlineLayer.GKO', 'G04*');
goodZip.file('Drill_PTH_Through.DRL', 'M48\nMETRIC,TZ\nT01C0.30\n%\nT01\nX100Y200\nM30');
const goodBuf = await goodZip.generateAsync({ type: 'nodebuffer' });
const gerberOk = await verifyGerberZipBuffer(goodBuf, 2);
assert.ok(gerberOk.ok && gerberOk.missingLayers.length === 0, 'Complete 2-layer Gerber ZIP should pass check');

const badZip = new JSZip();
badZip.file('Gerber_TopLayer.GTL', 'G04*');
const badBuf = await badZip.generateAsync({ type: 'nodebuffer' });
const gerberBad = await verifyGerberZipBuffer(badBuf, 2);
assert.ok(!gerberBad.ok && gerberBad.missingLayers.includes('outline') && gerberBad.missingLayers.includes('drill'), 'Incomplete Gerber ZIP should flag missing layers');

const utf16Text = 'No.\tDesignator\tSupplier Part\n1\tR1\tC17513\n';
const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Text, 'utf16le')]);
const decodedBom = decodeExportTextBuffer(utf16Buf);
const bomCheckRes = verifyBomContent(decodedBom);
assert.ok(bomCheckRes.ok && bomCheckRes.rowCount === 1 && !bomCheckRes.header.includes('\u0000'), 'UTF-16LE BOM buffer should decode cleanly without NUL bytes');

const routingFixture: EdaProject['pcb'] = {
  footprints: [4, 10, 16].map((x, i) => ({
    id: 'connector-' + i, designator: 'J' + (10 + i), name: 'Pad', package: 'Pad',
    x, y: 4, width: 1, height: 1, rotation: 0, layer: 'TOP',
    pads: [{ number: '1', net: 'DATA', x: 0, y: 0, width: 0.8, height: 0.8, shape: 'rect' }],
  })),
  tracks: [{ id: 'partial', net: 'DATA', layer: 'TOP', widthMm: 0.25, points: [{ x: 4, y: 4 }, { x: 10, y: 4 }] }],
  vias: [],
  zones: [],
};
assert.equal(checkPcbConnectivity(routingFixture).openConnections, 1, 'a net with one copper segment can still have an open pad');
const routedFixture = routePcb({
  board: { widthMm: 20, heightMm: 10, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
  footprints: routingFixture.footprints,
});
assert.equal(routedFixture.connectivity.requiredConnections, 2);
assert.equal(routedFixture.connectivity.openConnections, 0);
assert.ok(routedFixture.tracks.length > 0);

// 4-pad crystal: its GND case pads sit inside the crystal keep-out area. The
// router must still connect them (regression for the crystal GND reachability fix).
const crystalRoute = routePcb({
  board: { widthMm: 20, heightMm: 14, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
  footprints: [
    {
      id: 'fp-crystal-y1', designator: 'Y1', name: '8MHz', package: 'SMD-3225', x: 10, y: 7, rotation: 0,
      layer: 'TOP', width: 4, height: 4,
      pads: [
        { number: '1', net: 'XTAL_A', x: -1.6, y: 0, width: 0.8, height: 0.8, shape: 'rect' },
        { number: '2', net: 'GND', x: 0, y: 1.6, width: 0.8, height: 0.8, shape: 'rect' },
        { number: '3', net: 'XTAL_B', x: 1.6, y: 0, width: 0.8, height: 0.8, shape: 'rect' },
        { number: '4', net: 'GND', x: 0, y: -1.6, width: 0.8, height: 0.8, shape: 'rect' },
      ],
    },
    {
      id: 'fp-crystal-mcu', designator: 'U1', name: 'MCU', package: 'LQFP-48', x: 4, y: 7, rotation: 0,
      layer: 'TOP', width: 4, height: 4,
      pads: [
        { number: '1', net: 'XTAL_A', x: 1.6, y: 0, width: 0.3, height: 0.9, shape: 'rect' },
        { number: '2', net: 'XTAL_B', x: 1.6, y: 1, width: 0.3, height: 0.9, shape: 'rect' },
        { number: '3', net: 'GND', x: 1.6, y: -1, width: 0.3, height: 0.9, shape: 'rect' },
      ],
    },
  ],
});
assert.equal(
  crystalRoute.connectivity.openConnections,
  0,
  '4-pad crystal GND case pads must be reachable by the local router'
);
assert.ok(crystalRoute.tracks.length > 0, 'crystal fixture should produce routed copper');

// 9. 50-rule geometry regressions (the 8 rules compiled from wiki human-check items) + false-positive exemptions
const rule50Board: EdaProject['board'] = { widthMm: 40, heightMm: 30, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 };
const makeRule50Project = (tracks: PcbTrack[], footprints: PcbFootprint[] = [], vias: PcbVia[] = []): EdaProject => ({
  id: 'rule50',
  name: 'rule50',
  description: '',
  sourceFormat: 'json',
  board: rule50Board,
  schematic: { components: [], wires: [] },
  pcb: { footprints, tracks, vias, zones: [] },
  datasheets: [],
});
const trk = (id: string, net: string, points: Array<{ x: number; y: number }>, layer: PcbTrack['layer'] = 'TOP'): PcbTrack => ({
  id,
  net,
  layer,
  widthMm: 0.25,
  points,
});
const twoPinFp = (designator: string, x: number, y: number, nets: [string, string]): PcbFootprint => ({
  id: 'fp-' + designator,
  designator,
  name: 'R',
  package: 'R0603',
  x,
  y,
  rotation: 0,
  layer: 'TOP',
  width: 3,
  height: 2,
  pads: [
    { number: '1', net: nets[0], x: -1.25, y: 0, width: 0.8, height: 0.8, shape: 'rect' },
    { number: '2', net: nets[1], x: 1.25, y: 0, width: 0.8, height: 0.8, shape: 'rect' },
  ],
});
const crystalFp = (designator: string, x: number, y: number): PcbFootprint => ({
  id: 'fp-' + designator,
  designator,
  name: '8MHz',
  package: 'SMD-3225',
  x,
  y,
  rotation: 0,
  layer: 'TOP',
  width: 3.8,
  height: 3,
  pads: [
    { number: '1', net: 'XTAL_A', x: -1.29, y: 0, width: 1.1, height: 1.3, shape: 'rect' },
    { number: '2', net: 'XTAL_B', x: 1.29, y: 0, width: 1.1, height: 1.3, shape: 'rect' },
  ],
});
const rule50Audit = runCoDesignAuditWithReport(
  makeRule50Project(
    [
      trk('right1', 'R', [{ x: 2, y: 20 }, { x: 6, y: 20 }, { x: 6, y: 24 }]),
      trk('diag1', 'G', [{ x: 30, y: 20 }, { x: 35, y: 25 }]),
      trk('stub1', 'S', [{ x: 2, y: 2 }, { x: 2.3, y: 2 }, { x: 6, y: 2 }]),
      trk('dead1', 'D', [{ x: 20, y: 2 }, { x: 26, y: 2 }]),
      trk('tee1', 'T', [{ x: 10, y: 20 }, { x: 16, y: 20 }]),
      trk('tee2', 'T', [{ x: 13, y: 20 }, { x: 13, y: 26 }]),
      trk('red1', 'U', [{ x: 22, y: 12 }, { x: 26, y: 12 }]),
      trk('red2', 'U', [{ x: 22, y: 12 }, { x: 26, y: 12 }]),
      trk('cross1', 'X', [{ x: 7.7, y: 10 }, { x: 8.3, y: 10 }]),
    ],
    [twoPinFp('R1', 8, 10, ['PR1', 'PR2']), crystalFp('Y1', 30, 8)]
  ),
  'verify-50-rules'
);
const rule50Codes = new Set(rule50Audit.findings.map((f) => f.code));
for (const code of [
  'DFM-RIGHT-01',
  'DFM-DIAG-01',
  'DFM-STUB-01',
  'DFM-DEAD-01',
  'DFM-TEE-01',
  'DFM-CROSS-01',
  'DFM-REDUNDANT-01',
  'SI-GUARD-01',
]) {
  assert.ok(rule50Codes.has(code), `Expected the 50-rule catalog to flag ${code}`);
}

const leadFp: PcbFootprint = {
  id: 'fp-lead',
  designator: 'J1',
  name: 'pad',
  package: 'PAD',
  x: 18,
  y: 18,
  rotation: 0,
  layer: 'TOP',
  width: 1,
  height: 1,
  pads: [{ number: '1', net: 'L', x: 0, y: 0, width: 0.8, height: 0.8, shape: 'rect' }],
};
const leadAudit = runCoDesignAuditWithReport(
  makeRule50Project([trk('lead1', 'L', [{ x: 18, y: 18 }, { x: 18.2, y: 18 }, { x: 22, y: 18 }])], [leadFp]),
  'verify-50-lead'
);
assert.ok(
  !leadAudit.findings.some((f) => f.code === 'DFM-STUB-01'),
  'A pad/via lead-in short segment must not be flagged as a meaningless stub'
);

const teePadFp: PcbFootprint = {
  ...leadFp,
  id: 'fp-teepad',
  pads: [{ number: '1', net: 'M', x: 0, y: 0, width: 0.8, height: 0.8, shape: 'rect' }],
};
const teePadAudit = runCoDesignAuditWithReport(
  makeRule50Project(
    [trk('teepad1', 'M', [{ x: 16, y: 18 }, { x: 20, y: 18 }]), trk('teepad2', 'M', [{ x: 18, y: 18 }, { x: 18, y: 22 }])],
    [teePadFp]
  ),
  'verify-50-tee-pad'
);
assert.ok(
  !teePadAudit.findings.some((f) => f.code === 'DFM-TEE-01'),
  'A pad/via landing point is a legitimate connection, not a free-air T-junction'
);

const ringFp = crystalFp('Y2', 30, 8);
const ringVias: PcbVia[] = Array.from({ length: 8 }, (_, i) => {
  const ang = (i / 8) * Math.PI * 2;
  return { id: `ring-${i}`, net: 'GND', x: 30 + 2.6 * Math.cos(ang), y: 8 + 2.6 * Math.sin(ang), drillMm: 0.3, outerMm: 0.6 };
});
const ringAudit = runCoDesignAuditWithReport(makeRule50Project([], [ringFp], ringVias), 'verify-50-guard-ring');
assert.ok(
  !ringAudit.findings.some((f) => f.code === 'SI-GUARD-01'),
  'A GND guard ring whose adjacent via spacing <= 2.54mm must pass SI-GUARD-01'
);

// 10. Four-Mode Collaborative Workflow State Machine Assertions
assert.equal(assertStageAllowed('full_stack', 'routing').allowed, true);
assert.equal(assertStageAllowed('sch_only', 'schematic').allowed, true);
assert.equal(assertStageAllowed('sch_only', 'placement').allowed, false);
assert.equal(assertStageAllowed('sch_only', 'routing').allowed, false);
assert.equal(assertStageAllowed('sch_review_fix', 'placement').allowed, false);
assert.equal(assertStageAllowed('sch_and_layout_human_route', 'placement').allowed, true);
assert.equal(assertStageAllowed('sch_and_layout_human_route', 'routing').allowed, false);
assert.equal(assertStageAllowed('sch_and_layout_human_route', 'full').allowed, false);
assert.equal(assertToolAllowed('sch_only', 'lceda_sync_schematic_to_pcb').allowed, false);
assert.equal(assertToolAllowed('sch_and_layout_human_route', 'run_continuous_optimization').allowed, false);
const manualGuide = buildManualRoutingGuide(p4);
assert.ok(manualGuide.priorities.length >= 2 && manualGuide.stackupAdvice.length > 10, 'Manual routing guide populated');

// 11. Rule #51 MFG-GATE-01 Deliverable Cross-Check Assertions
const mfgGood = evaluateManufactureDeliverablesGate({
  gerberCheck: gerberOk,
  bomText: 'Designator,Value,LCSC\nR1,10k,C17414\nC1,100nF,C14663\n',
  pnpText: 'Designator,Mid X,Mid Y\nR1,10,10\nC1,15,10\n',
});
assert.equal(mfgGood.ok, true, 'Matching BOM/PnP/Gerber should pass MFG-GATE-01');
const mfgBad = evaluateManufactureDeliverablesGate({
  gerberCheck: gerberBad,
  bomText: 'Designator,Value,LCSC\nR1,10k,C17414\nC1,100nF,C14663\n',
  pnpText: 'Designator,Mid X,Mid Y\nR1,10,10\n',
});
assert.equal(mfgBad.ok, false, 'Missing Gerber layers and missing PnP designator must fail MFG-GATE-01');
assert.ok(mfgBad.missingInPnp.includes('C1'), 'MFG-GATE-01 should pinpoint C1 missing in PnP');

// 12. Three-Role Multi-Model Routing (Backward Compat + Local Ollama + Overrides)
const singleCfg = {
  provider: 'openai_compatible' as const,
  apiKey: 'sk-test-1234567890abcdef',
  baseUrl: 'https://api.deepseek.com/v1',
  chatModel: 'deepseek-flash',
  visionModel: 'deepseek-flash',
};
assert.equal(resolveRoleLlmConfig(singleCfg, 'planner').chatModel, 'deepseek-flash');
assert.equal(resolveRoleLlmConfig(singleCfg, 'executor').chatModel, 'deepseek-flash');
assert.equal(resolveRoleLlmConfig(singleCfg, 'vision').visionModel, 'deepseek-flash');
const multiCfg = {
  ...singleCfg,
  roleRouting: {
    enabled: true,
    planner: { model: 'deepseek-flash' },
    executor: { provider: 'openai_compatible' as const, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' },
    vision: { model: 'qwen-vl-max', supportsVision: true },
  },
};
const execResolved = resolveRoleLlmConfig(multiCfg, 'executor');
assert.equal(execResolved.chatModel, 'qwen2.5-coder:7b');
assert.equal(execResolved.apiKey, 'ollama', 'Localhost Ollama endpoint should default apiKey to ollama without cloud key');
assert.equal(resolveRoleLlmConfig(multiCfg, 'vision').visionModel, 'qwen-vl-max');

// 13. Distilled Knowledge Loader, 13 Circuit Blocks & Sanitized Trajectory Flywheel
assert.ok(blocks.length >= 13, `Expected >= 13 verified circuit blocks, got ${blocks.length}`);
const priors = getDistilledLayoutPriors();
assert.ok(priors.decouplingMaxMm > 0 && priors.crystalMaxMm > 0, 'Distilled layout priors loaded');
assert.ok(searchDistilledSubcircuits('STM32').length >= 1, 'Distilled subcircuit search hits STM32');
assert.ok(Array.isArray(lookupRepairPlaybookForCodes(['ERC-TYPEC-01'])), 'Repair playbook lookup returns array');
const redacted = sanitizeForTrajectory({ apiKey: 'sk-secret12345678901234', note: 'using AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz' });
assert.equal(redacted.apiKey, '[REDACTED]', 'Secret key must be redacted');
assert.ok(!redacted.note.includes('AIza'), 'Inline Google API key must be redacted');
const sftSample = convertTrajectoryToOpenAiSft({
  id: 'traj_unit',
  timestamp: new Date().toISOString(),
  source: 'staged_design',
  workflowMode: 'sch_and_layout_human_route',
  prompt: 'STM32 board',
  boardSummary: { name: 'STM32', components: 10, tracks: 0 },
  verification: { verified: true, ercErrors: 0, drcErrors: 0, overlaps: 0 },
  steps: [{ toolName: 'lceda_staged_design', args: { apiKey: 'sk-1234567890123456', stage: 'placement' }, resultSummary: 'ok', ok: true }],
});
assert.ok(!JSON.stringify(sftSample).includes('sk-1234567890123456'), 'SFT sample must strip embedded secrets');

console.log('ALL CORE VERIFICATION ASSERTIONS PASSED:', {
  blocksCount: blocks.length,
  topoRails: topo.powerRails.map((r) => r.net),
  buggyFindings: Array.from(codes),
  postPatchFindings: Array.from(codesAfter),
  generalTracks: generalAuto.pcbTracks.length,
  generalVias: generalAuto.pcbVias.length,
});

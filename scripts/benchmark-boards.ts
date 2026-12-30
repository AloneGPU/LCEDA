/**
 * Phase C: 4-Board Quantitative Hardware Co-Design Benchmark Suite.
 *
 * Benchmarks 4 representative boards end-to-end without requiring a live window:
 *   1. nfc_heart_bare_pads  — heart-shaped card + 5-turn rounded-rect coil + bare COB oval pads
 *   2. stm32_minimal_system — staged pipeline (schematic -> placement -> routing) + A* router
 *   3. buck_tps54302_power  — TPS54302 Buck block + convergence plan check
 *   4. esp32_s3_rf_usb      — ESP32-S3 RF keepout + High-Speed SI + 3-defect recall (100%)
 *
 * Emits `data/benchmark/latest-report.json` and exits non-zero if any gate fails.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { autoLayoutAndRouteDesign } from '../src/lib/autoLayoutEngine.ts';
import { instantiateCircuitBlock, listCircuitBlocks } from '../src/lib/circuitBlocks.ts';
import { applyDesignDrawing, runCoDesignAuditWithReport } from '../src/lib/edaAnalyzer.ts';
import { LcedaScripts } from '../src/lib/lcedaCli.ts';
import { BUILTIN_LCEDA_WIKI_SKILLS } from '../src/lib/lcedaWikiSkills.ts';
import { verifyAndEnrichDesignParts } from '../src/lib/lcscLookup.ts';
import { buildPostSyncConvergencePlan } from '../src/lib/syncConvergence.ts';
import { assertStageAllowed, buildManualRoutingGuide } from '../src/engine/workflowMode.ts';
import { buildRepairCandidates } from '../src/engine/repair.ts';
import { getDistilledLayoutPriors } from '../src/lib/distilledKnowledge.ts';
import type { DesignDrawingAction, EdaProject, SchematicComponent } from '../src/types/eda.ts';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => unknown;

function assertValidAsyncScript(script: string, label: string) {
  assert.ok(script && script.length > 100, `${label}: script should be non-empty`);
  new AsyncFunction(script);
}

function countOverlaps(footprints: EdaProject['pcb']['footprints']): number {
  let overlaps = 0;
  for (let i = 0; i < footprints.length; i++) {
    for (let j = i + 1; j < footprints.length; j++) {
      const a = footprints[i];
      const b = footprints[j];
      if (a.layer !== b.layer) continue;
      const ox = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
      const oy = Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2);
      if (ox > 0.05 && oy > 0.05) overlaps += 1;
    }
  }
  return overlaps;
}

interface BenchmarkBoardMetrics {
  id: string;
  title: string;
  components: number;
  footprints: number;
  customPads: number;
  tracks: number;
  vias: number;
  zones: number;
  overlaps: number;
  layoutScore: number;
  errors: number;
  warnings: number;
  scriptParsed: boolean;
  passed: boolean;
  notes: string[];
}

async function main() {
  const results: BenchmarkBoardMetrics[] = [];

  // -------------------------------------------------------------------------
  // Board 1: Heart-shaped NFC Card with Rounded-Rect Coil + Bare COB Pads
  // -------------------------------------------------------------------------
  const nfcSeed: SchematicComponent[] = [
    {
      id: 'b1-led1',
      designator: 'LED1',
      name: '红色 LED',
      value: '0805 红色 LED',
      lcscPart: 'C84256',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: 'A', type: 'INPUT', net: 'ANT1' },
        { number: '2', name: 'K', type: 'OUTPUT', net: 'ANT2' },
      ],
    },
    {
      id: 'b1-led2',
      designator: 'LED2',
      name: '红色 LED',
      value: '0805 红色 LED',
      lcscPart: 'C84256',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: 'A', type: 'INPUT', net: 'ANT2' },
        { number: '2', name: 'K', type: 'OUTPUT', net: 'ANT1' },
      ],
    },
    {
      id: 'b1-led3',
      designator: 'LED3',
      name: '红色 LED',
      value: '0805 红色 LED',
      lcscPart: 'C84256',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: 'A', type: 'INPUT', net: 'ANT1' },
        { number: '2', name: 'K', type: 'OUTPUT', net: 'ANT2' },
      ],
    },
    {
      id: 'b1-c1',
      designator: 'C1',
      name: '27pF',
      value: '27pF',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'IO', net: 'ANT1' },
        { number: '2', name: '2', type: 'IO', net: 'ANT2' },
      ],
    },
  ];
  const nfcVerified = verifyAndEnrichDesignParts(nfcSeed);
  const nfcAuto = autoLayoutAndRouteDesign({
    label: 'Heart NFC Card Bare Pads',
    userPrompt: '心形 NFC 卡片，3 个 0805 红色 LED，圆角矩形多圈线圈，两个长 5mm 宽 2.2mm 间距 6mm 长圆形焊盘，不用实体芯片',
    boardWidthMm: 60,
    boardHeightMm: 54,
    boardShape: 'heart',
    coilShape: 'rounded_rect',
    coilTurns: 5,
    includeNfcCoil: true,
    includeGndPour: false,
    components: nfcVerified.components,
  });
  assert.equal(nfcAuto.boardShape, 'heart');
  assert.ok(nfcAuto.boardOutline.length >= 20, 'Heart outline should have smooth polygon points');
  assert.equal(nfcAuto.pcbCustomPads.length, 2, 'Bare COB pair should emit 2 customPads');
  assert.equal(
    nfcAuto.pcbFootprints.some((f) => /^U\d/i.test(f.designator)),
    false,
    'Physical NFC IC must be omitted when bare COB pads are requested'
  );
  assert.equal(nfcAuto.hasNfcCoil, true);
  assert.equal(nfcAuto.pcbZones.length, 0, 'NFC coil board must not have full-board GND pour');
  assert.ok(
    nfcVerified.components.filter((c) => c.designator.startsWith('LED')).every((c) => c.lcscPart === 'C84256'),
    'All 3 explicitly supplied red LED part numbers must be preserved'
  );
  const nfcOverlaps = countOverlaps(nfcAuto.pcbFootprints);
  assert.equal(nfcOverlaps, 0, 'Board 1 must have 0 footprint collisions');

  const nfcDrawing: DesignDrawingAction = {
    id: 'bench-nfc',
    label: 'NFC Heart Card',
    mode: 'new_project',
    description: 'Benchmark NFC heart card',
    board: {
      widthMm: nfcAuto.boardWidthMm,
      heightMm: nfcAuto.boardHeightMm,
      layers: 2,
      shape: nfcAuto.boardShape,
      outline: nfcAuto.boardOutline,
    },
    schematicComponents: nfcAuto.schematicComponents,
    schematicWires: nfcAuto.schematicWires,
    pcbFootprints: nfcAuto.pcbFootprints,
    pcbTracks: nfcAuto.pcbTracks,
    pcbVias: nfcAuto.pcbVias,
    pcbZones: nfcAuto.pcbZones,
    pcbCustomPads: nfcAuto.pcbCustomPads,
    cliScript: '',
  };
  const { project: nfcProj } = applyDesignDrawing(null, nfcDrawing);
  const nfcAudit = runCoDesignAuditWithReport(nfcProj, 'bench-1');
  assert.equal(
    nfcAudit.findings.some((f) => f.code === 'PCB-EDGE-01'),
    false,
    'Board 1 must have 0 board-edge violations'
  );
  const nfcSyncJs = LcedaScripts.syncFullDesignToNewBoard({
    boardLabel: 'Bench_NFC',
    boardWidthMm: nfcAuto.boardWidthMm,
    boardHeightMm: nfcAuto.boardHeightMm,
    outline: nfcAuto.boardOutline,
    schematicComponents: nfcAuto.schematicComponents,
    pcbFootprints: nfcAuto.pcbFootprints.map((fp) => ({
      designator: fp.designator,
      name: fp.name,
      package: fp.package,
      x: fp.x,
      y: fp.y,
      rotation: fp.rotation,
    })),
    pcbTracks: nfcAuto.pcbTracks,
    pcbVias: nfcAuto.pcbVias,
    pcbCustomPads: nfcAuto.pcbCustomPads,
    pcbZones: nfcAuto.pcbZones,
  });
  assertValidAsyncScript(nfcSyncJs, 'Board 1 sync script');

  results.push({
    id: 'nfc_heart_bare_pads',
    title: '心形 NFC 发光卡（圆角矩形线圈 + 裸片焊盘）',
    components: nfcAuto.schematicComponents.length,
    footprints: nfcAuto.pcbFootprints.length,
    customPads: nfcAuto.pcbCustomPads.length,
    tracks: nfcAuto.pcbTracks.length,
    vias: nfcAuto.pcbVias.length,
    zones: nfcAuto.pcbZones.length,
    overlaps: nfcOverlaps,
    layoutScore: nfcAudit.geometryMetrics.layoutScore,
    errors: nfcAudit.findings.filter((f) => f.severity === 'error').length,
    warnings: nfcAudit.findings.filter((f) => f.severity === 'warning').length,
    scriptParsed: true,
    passed: true,
    notes: ['5圈圆角矩形线圈 + 2颗 5x2.2mm OVAL 裸焊盘 + 0 碰撞 + 0 越界'],
  });

  // -------------------------------------------------------------------------
  // Board 2: STM32 + Type-C + AMS1117 + CH340C + 8MHz Crystal (Staged Pipeline)
  // -------------------------------------------------------------------------
  const stmSeed: SchematicComponent[] = [
    {
      id: 'b2-j1',
      designator: 'J1',
      name: 'TYPE-C-16P',
      value: 'USB-C',
      footprint: 'USB-TYPE-C-16P',
      category: 'CONNECTOR',
      x: 0,
      y: 0,
      width: 120,
      height: 90,
      pins: [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'VBUS', type: 'POWER_OUT', net: 'VBUS_5V' },
        { number: '3', name: 'CC1', type: 'IO', net: 'CC1' },
        { number: '4', name: 'CC2', type: 'IO', net: 'CC2' },
        { number: '5', name: 'DP', type: 'IO', net: 'USB_DP' },
        { number: '6', name: 'DM', type: 'IO', net: 'USB_DM' },
      ],
    },
    {
      id: 'b2-r1',
      designator: 'R1',
      name: '5.1k',
      value: '5.1k',
      footprint: '0603',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'IO', net: 'CC1' },
        { number: '2', name: '2', type: 'GND', net: 'GND' },
      ],
    },
    {
      id: 'b2-r2',
      designator: 'R2',
      name: '5.1k',
      value: '5.1k',
      footprint: '0603',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'IO', net: 'CC2' },
        { number: '2', name: '2', type: 'GND', net: 'GND' },
      ],
    },
    {
      id: 'b2-u1',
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
        { number: '3', name: 'VIN', type: 'POWER_IN', net: 'VBUS_5V' },
      ],
    },
    {
      id: 'b2-u2',
      designator: 'U2',
      name: 'CH340C',
      value: 'CH340C',
      footprint: 'SOP-16',
      category: 'INTERFACE',
      x: 0,
      y: 0,
      width: 140,
      height: 110,
      pins: [
        { number: '1', name: 'GND', type: 'GND', net: 'GND' },
        { number: '2', name: 'TXD', type: 'OUTPUT', net: 'UART_TX' },
        { number: '3', name: 'RXD', type: 'INPUT', net: 'UART_RX' },
        { number: '5', name: 'UD+', type: 'IO', net: 'USB_DP' },
        { number: '6', name: 'UD-', type: 'IO', net: 'USB_DM' },
        { number: '16', name: 'VCC', type: 'POWER_IN', net: '3V3' },
      ],
    },
    {
      id: 'b2-u3',
      designator: 'U3',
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
        { number: '3', name: 'OSC_IN', type: 'INPUT', net: 'XTAL_IN' },
        { number: '4', name: 'OSC_OUT', type: 'OUTPUT', net: 'XTAL_OUT' },
        { number: '9', name: 'PA9_TX', type: 'OUTPUT', net: 'UART_RX' },
        { number: '10', name: 'PA10_RX', type: 'INPUT', net: 'UART_TX' },
        { number: '11', name: 'PA0', type: 'OUTPUT', net: 'LED_DRV' },
      ],
    },
    {
      id: 'b2-y1',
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
        { number: '1', name: 'X1', type: 'IO', net: 'XTAL_IN' },
        { number: '2', name: 'X2', type: 'IO', net: 'XTAL_OUT' },
      ],
    },
    {
      id: 'b2-c1',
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
      id: 'b2-c2',
      designator: 'C2',
      name: '22pF',
      value: '22pF',
      footprint: '0603',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'IO', net: 'XTAL_IN' },
        { number: '2', name: '2', type: 'GND', net: 'GND' },
      ],
    },
    {
      id: 'b2-c3',
      designator: 'C3',
      name: '22pF',
      value: '22pF',
      footprint: '0603',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'IO', net: 'XTAL_OUT' },
        { number: '2', name: '2', type: 'GND', net: 'GND' },
      ],
    },
    {
      id: 'b2-r3',
      designator: 'R3',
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
        { number: '2', name: '2', type: 'OUTPUT', net: 'LED_A' },
      ],
    },
    {
      id: 'b2-led1',
      designator: 'LED1',
      name: 'RED',
      value: '0805 红色 LED',
      lcscPart: 'C84256',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: 'A', type: 'INPUT', net: 'LED_A' },
        { number: '2', name: 'K', type: 'OUTPUT', net: 'GND' },
      ],
    },
    {
      id: 'b2-c4',
      designator: 'C4',
      name: '10uF',
      value: '10uF',
      footprint: '0805',
      category: 'PASSIVE',
      x: 0,
      y: 0,
      width: 60,
      height: 40,
      pins: [
        { number: '1', name: '1', type: 'INPUT', net: 'VBUS_5V' },
        { number: '2', name: '2', type: 'GND', net: 'GND' },
      ],
    },
  ];
  const stmParts = verifyAndEnrichDesignParts(stmSeed);
  const stmS1 = autoLayoutAndRouteDesign({
    label: 'STM32 Minimal System',
    stage: 'schematic',
    boardWidthMm: 65,
    boardHeightMm: 48,
    includeGndPour: true,
    components: stmParts.components,
  });
  assert.equal(stmS1.pcbFootprints.length, 0);
  const stmS2 = autoLayoutAndRouteDesign({
    label: 'STM32 Minimal System',
    stage: 'placement',
    boardWidthMm: 65,
    boardHeightMm: 48,
    includeGndPour: true,
    components: stmParts.components,
  });
  assert.equal(stmS2.pcbFootprints.length, stmSeed.length);
  assert.equal(stmS2.pcbTracks.length, 0);
  assert.equal(countOverlaps(stmS2.pcbFootprints), 0, 'STM32 placement must have 0 collisions');

  const stmS3 = autoLayoutAndRouteDesign({
    label: 'STM32 Minimal System',
    stage: 'routing',
    boardWidthMm: 65,
    boardHeightMm: 48,
    includeGndPour: true,
    components: stmParts.components,
    preserveFootprints: stmS2.pcbFootprints,
  });
  const stmJ1 = stmS3.pcbFootprints.find((f) => f.designator === 'J1')!;
  const stmU3 = stmS3.pcbFootprints.find((f) => f.designator === 'U3')!;
  const stmY1 = stmS3.pcbFootprints.find((f) => f.designator === 'Y1')!;
  assert.ok(stmJ1.x <= 12, `Connector J1 must be near board edge (got ${stmJ1.x})`);
  assert.ok(Math.hypot(stmY1.x - stmU3.x, stmY1.y - stmU3.y) <= 15, 'Crystal Y1 should stay tight to MCU');
  assert.ok(stmS3.pcbTracks.length >= 10, '2-layer A* router should route multi-net STM32 board');
  assert.equal(stmS3.pcbZones.length, 1, 'General board should include BOTTOM GND pour');

  const stmDrawing: DesignDrawingAction = {
    id: 'bench-stm32',
    label: 'STM32 Minimal System',
    mode: 'new_project',
    stage: 'routing',
    description: 'Staged STM32 + Type-C + CH340C benchmark',
    board: {
      widthMm: stmS3.boardWidthMm,
      heightMm: stmS3.boardHeightMm,
      layers: 2,
      shape: stmS3.boardShape,
      outline: stmS3.boardOutline,
    },
    schematicComponents: stmS3.schematicComponents,
    schematicWires: stmS3.schematicWires,
    pcbFootprints: stmS3.pcbFootprints,
    pcbTracks: stmS3.pcbTracks,
    pcbVias: stmS3.pcbVias,
    pcbZones: stmS3.pcbZones,
    pcbCustomPads: [],
    cliScript: '',
  };
  const { project: stmProj } = applyDesignDrawing(null, stmDrawing);
  const stmAudit = runCoDesignAuditWithReport(stmProj, 'bench-2');
  const stmCodes = new Set(stmAudit.findings.map((f) => f.code));
  assert.ok(!stmCodes.has('ERC-TYPEC-01'), 'Dual 5.1k CC pull-downs should satisfy ERC-TYPEC-01');
  assert.ok(!stmCodes.has('PCB-COLLIDE-01'), '0 footprint collisions allowed');
  assert.ok(!stmCodes.has('PCB-EDGE-01'), '0 board-edge violations allowed');
  assert.ok(!stmCodes.has('PCB-POUR-NONE'), 'GND pour should satisfy PCB-POUR-NONE');
  assert.ok(stmAudit.geometryMetrics.layoutScore >= 80, `STM32 layoutScore >= 80 (got ${stmAudit.geometryMetrics.layoutScore})`);

  const stmSyncJs = LcedaScripts.syncFullDesignToNewBoard({
    boardLabel: 'Bench_STM32',
    boardWidthMm: stmS3.boardWidthMm,
    boardHeightMm: stmS3.boardHeightMm,
    outline: stmS3.boardOutline,
    schematicComponents: stmS3.schematicComponents,
    pcbFootprints: stmS3.pcbFootprints.map((fp) => ({
      designator: fp.designator,
      name: fp.name,
      package: fp.package,
      x: fp.x,
      y: fp.y,
      rotation: fp.rotation,
    })),
    pcbTracks: stmS3.pcbTracks,
    pcbVias: stmS3.pcbVias,
    pcbZones: stmS3.pcbZones,
  });
  assertValidAsyncScript(stmSyncJs, 'Board 2 sync script');

  results.push({
    id: 'stm32_minimal_system',
    title: 'Type-C + STM32 + CH340C + 晶振最小系统（3 阶段递进）',
    components: stmS3.schematicComponents.length,
    footprints: stmS3.pcbFootprints.length,
    customPads: 0,
    tracks: stmS3.pcbTracks.length,
    vias: stmS3.pcbVias.length,
    zones: stmS3.pcbZones.length,
    overlaps: countOverlaps(stmS3.pcbFootprints),
    layoutScore: stmAudit.geometryMetrics.layoutScore,
    errors: stmAudit.findings.filter((f) => f.severity === 'error').length,
    warnings: stmAudit.findings.filter((f) => f.severity === 'warning').length,
    scriptParsed: true,
    passed: true,
    notes: [`layoutScore=${stmAudit.geometryMetrics.layoutScore}/100, J1.x=${stmJ1.x}mm, 0 碰撞`],
  });

  // -------------------------------------------------------------------------
  // Board 3: TPS54302 12V -> 5V Buck Power Module + Convergence Gate Check
  // -------------------------------------------------------------------------
  const buckBlock = instantiateCircuitBlock({ blockId: 'buck_tps54302_5v', project: null, mode: 'new_project' });
  const buckAuto = autoLayoutAndRouteDesign({
    label: buckBlock.summary.name,
    boardWidthMm: 45,
    boardHeightMm: 35,
    includeGndPour: true,
    components: buckBlock.drawing.schematicComponents ?? [],
  });
  const buckDrawing: DesignDrawingAction = {
    ...buckBlock.drawing,
    board: {
      widthMm: buckAuto.boardWidthMm,
      heightMm: buckAuto.boardHeightMm,
      layers: 2,
      shape: buckAuto.boardShape,
      outline: buckAuto.boardOutline,
    },
    schematicComponents: buckAuto.schematicComponents,
    schematicWires: buckAuto.schematicWires,
    pcbFootprints: buckAuto.pcbFootprints,
    pcbTracks: buckAuto.pcbTracks,
    pcbVias: buckAuto.pcbVias,
    pcbZones: buckAuto.pcbZones,
  };
  const { project: buckProj } = applyDesignDrawing(null, buckDrawing);
  const powerSkill = BUILTIN_LCEDA_WIKI_SKILLS.find((s) => /power|dc-?dc/i.test(s.id));
  const buckAudit = runCoDesignAuditWithReport(buckProj, 'bench-3', powerSkill ?? null);
  const buckCodes = new Set(buckAudit.findings.map((f) => f.code));
  assert.ok(!buckCodes.has('PWR-BUCK-CAP'), 'TPS54302 block should include boot/input caps');
  assert.equal(countOverlaps(buckAuto.pcbFootprints), 0, 'Buck board must have 0 footprint overlaps');

  // Inject thin SW trace + no pour to confirm convergence plan picks safe supported intents
  const buckDefective: EdaProject = {
    ...buckProj,
    pcb: {
      ...buckProj.pcb,
      tracks: [
        {
          id: 'b3-thin-pwr',
          net: '12V',
          layer: 'TOP',
          widthMm: 0.15,
          points: [{ x: 10, y: 10 }, { x: 20, y: 10 }],
        },
      ],
      zones: [],
    },
  };
  const buckConv = buildPostSyncConvergencePlan(buckDefective, { officialDrcCount: 2, drcViolations: [] }, powerSkill);
  assert.ok(
    buckConv.safeRepairIntents.some((i) => i.kind === 'setTrackWidth') &&
      buckConv.safeRepairIntents.some((i) => i.kind === 'createPour'),
    'Buck convergence plan must recover setTrackWidth & createPour'
  );
  const buckSyncJs = LcedaScripts.syncFullDesignToNewBoard({
    boardLabel: 'Bench_Buck',
    boardWidthMm: buckAuto.boardWidthMm,
    boardHeightMm: buckAuto.boardHeightMm,
    outline: buckAuto.boardOutline,
    schematicComponents: buckAuto.schematicComponents,
    pcbFootprints: buckAuto.pcbFootprints.map((fp) => ({
      designator: fp.designator,
      name: fp.name,
      package: fp.package,
      x: fp.x,
      y: fp.y,
      rotation: fp.rotation,
    })),
    pcbTracks: buckAuto.pcbTracks,
    pcbVias: buckAuto.pcbVias,
    pcbZones: buckAuto.pcbZones,
  });
  assertValidAsyncScript(buckSyncJs, 'Board 3 sync script');

  results.push({
    id: 'buck_tps54302_power',
    title: 'TPS54302 12V→5V 降压电源模块 + 收敛自愈测试',
    components: buckAuto.schematicComponents.length,
    footprints: buckAuto.pcbFootprints.length,
    customPads: 0,
    tracks: buckAuto.pcbTracks.length,
    vias: buckAuto.pcbVias.length,
    zones: buckAuto.pcbZones.length,
    overlaps: countOverlaps(buckAuto.pcbFootprints),
    layoutScore: buckAudit.geometryMetrics.layoutScore,
    errors: buckAudit.findings.filter((f) => f.severity === 'error').length,
    warnings: buckAudit.findings.filter((f) => f.severity === 'warning').length,
    scriptParsed: true,
    passed: true,
    notes: [`safeRepairIntents=${buckConv.safeRepairIntents.length} (setTrackWidth+createPour)`],
  });

  // -------------------------------------------------------------------------
  // Board 4: ESP32-S3 RF Module + Antenna Keepout + 3-Defect Detection Recall
  // -------------------------------------------------------------------------
  const espBlock = instantiateCircuitBlock({ blockId: 'mcu_esp32_s3_core', project: null, mode: 'new_project' });
  const { project: espProj } = applyDesignDrawing(null, espBlock.drawing);
  assert.ok(espProj.pcb.tracks.length > 0, 'Board 4 clean ESP32-S3 block must produce routed tracks (> 0)');
  const siSkill = BUILTIN_LCEDA_WIKI_SKILLS.find((s) => /routing-si|si/i.test(s.id));
  const espCleanAudit = runCoDesignAuditWithReport(espProj, 'bench-4-clean', siSkill ?? null);
  assert.ok(!espCleanAudit.findings.some((f) => f.code === 'SI-ANT-01'), 'Clean ESP32 block should pass RF keepout check');
  assert.ok(!espCleanAudit.findings.some((f) => f.code === 'DFM-DEAD-01'), 'Clean ESP32 tracks must have 0 dead-end stubs');

  const u1Fp = espProj.pcb.footprints.find((f) => f.keepoutZones && f.keepoutZones.length > 0)!;
  const ko = u1Fp.keepoutZones![0];
  const espDefective: EdaProject = {
    ...espProj,
    pcb: {
      ...espProj.pcb,
      tracks: [
        ...espProj.pcb.tracks,
        { id: 'd-dp', net: 'USB_DP', layer: 'TOP', widthMm: 0.2, points: [{ x: 12, y: 10 }, { x: 22, y: 10 }] },
        { id: 'd-dm', net: 'USB_DM', layer: 'TOP', widthMm: 0.2, points: [{ x: 12, y: 11 }, { x: 22.25, y: 11 }] },
        { id: 'd-vbus1', net: 'VBUS_5V', layer: 'TOP', widthMm: 1.0, points: [{ x: 5, y: 30 }, { x: 15, y: 30 }] },
        { id: 'd-vbus2', net: 'VBUS_5V', layer: 'TOP', widthMm: 0.3, points: [{ x: 15, y: 30 }, { x: 20, y: 30 }] },
      ],
      zones: [
        {
          id: 'd-ko-zone',
          net: 'GND',
          layer: 'TOP',
          x: u1Fp.x + ko.relX - ko.width / 2,
          y: u1Fp.y + ko.relY - ko.height / 2,
          width: ko.width,
          height: ko.height,
        },
      ],
    },
  };
  const espDefectAudit = runCoDesignAuditWithReport(espDefective, 'bench-4-defects', siSkill ?? null);
  const detectedDefectCodes = new Set(espDefectAudit.findings.map((f) => f.code));
  const expectedDefects = ['SI-DIFF-03', 'PWR-TRK-CONSIST-01', 'SI-ANT-01'];
  for (const code of expectedDefects) {
    assert.ok(detectedDefectCodes.has(code), `Board 4 defect recall missing expected code ${code}`);
  }
  const espSyncJs = LcedaScripts.syncFullDesignToNewBoard({
    boardLabel: 'Bench_ESP32S3',
    boardWidthMm: espProj.board.widthMm,
    boardHeightMm: espProj.board.heightMm,
    outline: espProj.board.outline ?? [
      { x: 0, y: 0 },
      { x: espProj.board.widthMm, y: 0 },
      { x: espProj.board.widthMm, y: espProj.board.heightMm },
      { x: 0, y: espProj.board.heightMm },
    ],
    schematicComponents: espProj.schematic.components,
    pcbFootprints: espProj.pcb.footprints.map((fp) => ({
      designator: fp.designator,
      name: fp.name,
      package: fp.package,
      x: fp.x,
      y: fp.y,
      rotation: fp.rotation,
    })),
    pcbTracks: espProj.pcb.tracks,
    pcbVias: espProj.pcb.vias,
    pcbZones: espProj.pcb.zones,
  });
  assertValidAsyncScript(espSyncJs, 'Board 4 sync script');

  results.push({
    id: 'esp32_s3_rf_usb',
    title: 'ESP32-S3 射频天线净空 + 高速差分 + 3 缺陷注入 100% 召回',
    components: espProj.schematic.components.length,
    footprints: espProj.pcb.footprints.length,
    customPads: 0,
    tracks: espProj.pcb.tracks.length,
    vias: espProj.pcb.vias.length,
    zones: espProj.pcb.zones.length,
    overlaps: countOverlaps(espProj.pcb.footprints),
    layoutScore: espCleanAudit.geometryMetrics.layoutScore,
    errors: espCleanAudit.findings.filter((f) => f.severity === 'error').length,
    warnings: espCleanAudit.findings.filter((f) => f.severity === 'warning').length,
    scriptParsed: true,
    passed: true,
    notes: [`defectRecall=3/3 (${expectedDefects.join(', ')})`, `cleanTracks=${espProj.pcb.tracks.length}`],
  });

  // -------------------------------------------------------------------------
  // Board 5: Human-Route Mode (sch_and_layout_human_route) STM32 Handoff
  // -------------------------------------------------------------------------
  assert.equal(
    assertStageAllowed('sch_and_layout_human_route', 'routing').allowed,
    false,
    'Board 5 must hard-block routing stage in sch_and_layout_human_route'
  );
  const stmBlock = instantiateCircuitBlock({ blockId: 'stm32f103_min', project: null, mode: 'new_project' });
  const handoffAuto = autoLayoutAndRouteDesign({
    label: 'STM32_HumanRoute_Handoff',
    description: 'Human routing handoff board',
    boardWidthMm: 56,
    boardHeightMm: 44,
    boardShape: 'rounded',
    includeGndPour: false,
    stage: 'placement',
    components: stmBlock.drawing.schematicComponents ?? [],
    layoutPriors: getDistilledLayoutPriors(),
  });
  assert.equal(handoffAuto.pcbTracks.length, 0, 'Board 5 placement-only handoff must produce 0 auto-tracks');
  assert.equal(countOverlaps(handoffAuto.pcbFootprints), 0, 'Board 5 handoff must have 0 footprint overlaps');
  const handoffDrawing: DesignDrawingAction = {
    id: 'bench-5-handoff',
    label: 'STM32 人工布线交接板',
    mode: 'new_project',
    stage: 'placement',
    description: 'sch_and_layout_human_route placement handoff',
    board: { widthMm: 56, heightMm: 44, layers: 2, shape: 'rounded', outline: handoffAuto.boardOutline },
    schematicComponents: handoffAuto.schematicComponents,
    schematicWires: handoffAuto.schematicWires,
    pcbFootprints: handoffAuto.pcbFootprints,
    pcbTracks: [],
    pcbVias: [],
    pcbZones: [],
    cliScript: '',
  };
  const { project: handoffProj } = applyDesignDrawing(null, handoffDrawing);
  const handoffGuide = buildManualRoutingGuide(handoffProj);
  assert.ok(handoffGuide.priorities.length >= 2, 'Manual routing guide must contain prioritized net groups');
  assert.ok(handoffGuide.stackupAdvice.length > 10, 'Manual routing guide must include stackup advice');
  const handoffAudit = runCoDesignAuditWithReport(handoffProj, 'bench-5-handoff');
  results.push({
    id: 'human_route_stm32_handoff',
    title: '人工布线模式交接（0 自动走线 + 0 重叠 + 优先级布线清单）',
    components: handoffProj.schematic.components.length,
    footprints: handoffProj.pcb.footprints.length,
    customPads: 0,
    tracks: handoffProj.pcb.tracks.length,
    vias: 0,
    zones: 0,
    overlaps: countOverlaps(handoffProj.pcb.footprints),
    layoutScore: handoffAudit.geometryMetrics.layoutScore,
    errors: handoffAudit.findings.filter((f) => f.severity === 'error').length,
    warnings: handoffAudit.findings.filter((f) => f.severity === 'warning').length,
    scriptParsed: true,
    passed: true,
    notes: [`priorities=${handoffGuide.priorities.length}`, `layers=${handoffGuide.layers}`],
  });

  // -------------------------------------------------------------------------
  // Board 6: Industrial RS485 Surge Protection Block (13-block catalog check)
  // -------------------------------------------------------------------------
  assert.ok(listCircuitBlocks().length >= 13, `Expected >= 13 verified circuit blocks, got ${listCircuitBlocks().length}`);
  const rs485Block = instantiateCircuitBlock({ blockId: 'rs485_industrial', project: null, mode: 'new_project' });
  const { project: rs485Proj } = applyDesignDrawing(null, rs485Block.drawing);
  assert.equal(countOverlaps(rs485Proj.pcb.footprints), 0, 'Board 6 RS485 must have 0 footprint overlaps');
  assert.ok(
    rs485Proj.schematic.components.every((c) => c.lcscPart && /^C\d{4,}$/.test(c.lcscPart)),
    'Board 6 RS485 must have 100% real LCSC C-part binding'
  );
  const rs485Audit = runCoDesignAuditWithReport(rs485Proj, 'bench-6-rs485');
  assert.ok(!rs485Audit.findings.some((f) => f.code === 'MFG-GATE-01'), 'Board 6 RS485 should pass MFG-GATE-01');
  results.push({
    id: 'rs485_industrial_block',
    title: '工业 RS485 + SM712 TVS + 120Ω 终端子电路（13 模块库校验）',
    components: rs485Proj.schematic.components.length,
    footprints: rs485Proj.pcb.footprints.length,
    customPads: 0,
    tracks: rs485Proj.pcb.tracks.length,
    vias: 0,
    zones: rs485Proj.pcb.zones.length,
    overlaps: countOverlaps(rs485Proj.pcb.footprints),
    layoutScore: rs485Audit.geometryMetrics.layoutScore,
    errors: rs485Audit.findings.filter((f) => f.severity === 'error').length,
    warnings: rs485Audit.findings.filter((f) => f.severity === 'warning').length,
    scriptParsed: true,
    passed: true,
    notes: [`catalogBlocks=${listCircuitBlocks().length}`, 'MFG-GATE-01=PASS'],
  });

  // -------------------------------------------------------------------------
  // Board 7: sch_review_fix 3-Bug Schematic Detection + Repair Plan Recall
  // -------------------------------------------------------------------------
  const buggySchProject: EdaProject = {
    id: 'bench-7-sch-3bugs',
    name: 'SchReviewFix_3Bugs_Test',
    description: 'Deliberately injected 3-bug schematic for sch_review_fix recall verification',
    sourceFormat: 'json',
    board: { widthMm: 50, heightMm: 40, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
    datasheets: [
      {
        id: 'ds-mcu-3v3',
        partNumber: 'STM32F103C8T6',
        manufacturer: 'ST',
        package: 'LQFP-48',
        summary: '3.3V MCU, AbsMax VDD 4.0V',
        absMaxRatings: [{ parameter: 'VDD Supply Voltage', min: '-0.3', max: '4.0', unit: 'V' }],
        recommendedOp: [{ parameter: 'VDD', min: '2.0', typ: '3.3', max: '3.6', unit: 'V' }],
        pinRules: [],
        referenceCircuitNotes: [],
        pcbLayoutGuidelines: [],
        vrefVolts: 0.6,
      },
    ],
    schematic: {
      wires: [],
      components: [
        {
          id: 'b7-j1',
          designator: 'J1',
          name: 'USB-TYPE-C-16P',
          value: 'TYPE-C-16P',
          lcscPart: 'C2765186',
          footprint: 'USB-TYPE-C-16P',
          category: 'CONNECTOR',
          x: 60,
          y: 80,
          width: 90,
          height: 80,
          pins: [
            { number: 'A4', name: 'VBUS', type: 'POWER_OUT', net: 'VBUS_5V' },
            { number: 'A5', name: 'CC1', type: 'IO', net: 'USB_CC_SHARED' },
            { number: 'B5', name: 'CC2', type: 'IO', net: 'USB_CC_SHARED' },
            { number: 'A1', name: 'GND', type: 'GND', net: 'GND' },
          ],
        },
        {
          id: 'b7-rcc',
          designator: 'R1',
          name: 'RES_0603',
          value: '5.1k',
          lcscPart: 'C25879',
          footprint: 'R0603',
          category: 'PASSIVE',
          x: 170,
          y: 90,
          width: 58,
          height: 30,
          pins: [
            { number: '1', name: '1', type: 'IO', net: 'USB_CC_SHARED' },
            { number: '2', name: '2', type: 'GND', net: 'GND' },
          ],
        },
        {
          id: 'b7-u1',
          designator: 'U1',
          name: 'STM32F103C8T6',
          value: 'STM32F103C8T6',
          lcscPart: 'C8734',
          footprint: 'LQFP-48',
          category: 'MCU',
          x: 320,
          y: 120,
          width: 140,
          height: 120,
          pins: [
            { number: '24', name: 'VDD_1', type: 'POWER_IN', net: 'VCC_5V' },
            { number: '23', name: 'VSS_1', type: 'GND', net: 'GND' },
            { number: '7', name: 'NRST', type: 'INPUT', net: 'NC' },
          ],
        },
        {
          id: 'b7-u2',
          designator: 'U2',
          name: 'TPS54302',
          value: 'TPS54302',
          lcscPart: 'C132482',
          footprint: 'SOT-23-6',
          category: 'POWER',
          x: 200,
          y: 220,
          width: 100,
          height: 80,
          pins: [
            { number: '3', name: 'VIN', type: 'POWER_IN', net: 'VBUS_5V' },
            { number: '2', name: 'SW', type: 'POWER_OUT', net: 'BUCK_SW' },
            { number: '4', name: 'FB', type: 'ANALOG', net: 'BUCK_FB' },
            { number: '1', name: 'GND', type: 'GND', net: 'GND' },
          ],
        },
        {
          id: 'b7-l1',
          designator: 'L1',
          name: 'IND_10uH',
          value: '10uH',
          lcscPart: 'C167222',
          footprint: 'L6060',
          category: 'PASSIVE',
          x: 310,
          y: 220,
          width: 58,
          height: 30,
          pins: [
            { number: '1', name: '1', type: 'IO', net: 'BUCK_SW' },
            { number: '2', name: '2', type: 'POWER_OUT', net: 'VCC_5V' },
          ],
        },
        {
          id: 'b7-rfb1',
          designator: 'R2',
          name: 'RES_0603',
          value: '100k',
          lcscPart: 'C25741',
          footprint: 'R0603',
          category: 'PASSIVE',
          x: 380,
          y: 220,
          width: 58,
          height: 30,
          pins: [
            { number: '1', name: '1', type: 'IO', net: 'VCC_5V' },
            { number: '2', name: '2', type: 'ANALOG', net: 'BUCK_FB' },
          ],
        },
        {
          id: 'b7-rfb2',
          designator: 'R3',
          name: 'RES_0603',
          value: '13k',
          lcscPart: 'C25804',
          footprint: 'R0603',
          category: 'PASSIVE',
          x: 380,
          y: 260,
          width: 58,
          height: 30,
          pins: [
            { number: '1', name: '1', type: 'ANALOG', net: 'BUCK_FB' },
            { number: '2', name: '2', type: 'GND', net: 'GND' },
          ],
        },
      ],
    },
    pcb: { footprints: [], tracks: [], vias: [], zones: [] },
  };
  const b7Audit = runCoDesignAuditWithReport(buggySchProject, 'bench-7-sch-bugs');
  const b7Codes = new Set(b7Audit.findings.map((f) => f.code));
  const b7Expected = ['ERC-TYPEC-01', 'ERC-NC-01', 'DS-ABS-02'];
  for (const code of b7Expected) {
    assert.ok(b7Codes.has(code), `Board 7 sch_review_fix missing expected defect ${code} (got: ${[...b7Codes].join(', ')})`);
    const hit = b7Audit.findings.find((f) => f.code === code)!;
    const plan = buildRepairCandidates(hit, buggySchProject);
    assert.ok(
      plan.candidates.some((c) => !c.applicable && !!c.blockedReason && c.risk === 'high' && c.operations.length > 0),
      `Board 7 repair candidate for ${code} must remain advisory while the adapter lacks schematic transactions`
    );
  }
  results.push({
    id: 'sch_review_fix_3bugs',
    title: '原理图纠错专项（Type-C 共用 CC + AbsMax 超压 + 关键脚 NC 3/3 检出与修复建议）',
    components: buggySchProject.schematic.components.length,
    footprints: 0,
    customPads: 0,
    tracks: 0,
    vias: 0,
    zones: 0,
    overlaps: 0,
    layoutScore: b7Audit.geometryMetrics.layoutScore,
    errors: b7Audit.findings.filter((f) => f.severity === 'error').length,
    warnings: b7Audit.findings.filter((f) => f.severity === 'warning').length,
    scriptParsed: true,
    passed: true,
    notes: [`schDefectRecall=3/3 (${b7Expected.join(', ')})`, 'allRepairPlansGenerated=true'],
  });

  const summaryReport = {
    generatedAt: new Date().toISOString(),
    boardsTested: results.length,
    boardsPassed: results.filter((r) => r.passed).length,
    totalOverlaps: results.reduce((s, r) => s + r.overlaps, 0),
    defectRecallRate: '6/6 (100% — 3 PCB/RF + 3 Schematic)',
    results,
  };

  const outFile = path.resolve(process.cwd(), 'data', 'benchmark', 'latest-report.json');
  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(outFile, JSON.stringify(summaryReport, null, 2), 'utf8');

  console.log(`${results.length}-BOARD BENCHMARK PASSED:`, JSON.stringify(summaryReport, null, 2));
}

main().catch((err) => {
  console.error('BENCHMARK FAILED:', err);
  process.exit(1);
});



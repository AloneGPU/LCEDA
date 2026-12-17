import assert from 'node:assert/strict';
import {
  LCEDA_CAPTURE_SCRIPT,
  assessCaptureReadiness,
  buildProjectFromCapture,
  inferComponentCategory,
  parseProtelNetlist,
  type RawLiveCapture,
} from '../src/lib/lcedaLiveCapture.ts';
import { runCoDesignAuditWithReport } from '../src/lib/edaAnalyzer.ts';

// Real JLCEDA export layout: key/value pairs inside [ ], net blocks inside ( ).
const NETLIST = `PROTEL NETLIST 2.0
[
DESIGNATOR
J1
FOOTPRINT
USB-C-SMD_16P
PARTTYPE
TYPE-C-31-M-12
]
[
DESIGNATOR
U1
FOOTPRINT
LQFP-48
PARTTYPE
STM32F103C8T6
]
[
DESIGNATOR
R1
FOOTPRINT
R0603
PARTTYPE
10k
]
[
DESIGNATOR
C1
FOOTPRINT
C0603
PARTTYPE
100nF
]
(
VBUS_5V
J1-A4 USB-C-SMD_16P-A4 Passive
)
(
GND
J1-A1 USB-C-SMD_16P-A1 Passive
C1-2 C0603-2 Passive
)
(
USB_CC1
J1-A5 USB-C-SMD_16P-A5 Passive
)
(
USB_CC2
J1-B5 USB-C-SMD_16P-B5 Passive
)
(
3V3
U1-1 LQFP-48-1 Power
R1-1 R0603-1 Passive
)
(
SIG
U1-3 LQFP-48-3 Input
`;
/* 1. Netlist parsing: components, nets and reverse lookups */
const parsed = parseProtelNetlist(NETLIST);
assert.equal(parsed.components.length, 4, 'should parse 4 component blocks');
assert.equal(parsed.nets.length, 6, 'should parse 6 net blocks');
const j1 = parsed.components.find((c) => c.designator === 'J1');
assert.ok(j1, 'J1 should be parsed');
assert.equal(j1?.footprint, 'USB-C-SMD_16P', 'footprint heuristic must not swallow the value');
assert.equal(j1?.value, 'TYPE-C-31-M-12');
assert.equal(parsed.pinNet.get('J1-A4'), 'VBUS_5V');
assert.deepEqual(
  parsed.componentPins.get('U1')?.map((p) => `${p.pin}:${p.net}`).sort(),
  ['1:3V3', '3:SIG']
);

/* 2. Capture → EdaProject mapping (netlist is the pin↔net authority) */
const raw: RawLiveCapture = {
  ok: true,
  projectName: 'Capture Fixture Board',
  netlist: NETLIST,
  schematic: {
    components: [
      {
        designator: 'J1',
        value: 'TYPE-C-31-M-12',
        footprint: 'USB-C-SMD_16P',
        x: 100,
        y: 120,
        pins: [
          { number: 'A4', name: 'VBUS', type: 'POWER' },
          { number: 'A1', name: 'GND', type: 'GND' },
          { number: 'A5', name: 'CC1', type: 'IO' },
          { number: 'B5', name: 'CC2', type: 'IO' },
        ],
      },
      {
        designator: 'U1',
        value: 'STM32F103C8T6',
        footprint: 'LQFP-48',
        x: 400,
        y: 120,
        pins: [
          { number: '1', name: 'VDD', type: 'POWER' },
          { number: '2', name: 'VSS', type: 'GND' },
          { number: '3', name: 'PA0', type: 'IO' },
          { number: '7', name: 'NRST', type: 'INPUT' },
        ],
      },
      { designator: 'R1', value: '10k', footprint: 'R0603', x: 300, y: 200, pins: [{ number: '1', name: '1' }, { number: '2', name: '2' }] },
      { designator: 'C1', value: '100nF', footprint: 'C0603', x: 300, y: 260, pins: [{ number: '1', name: '1' }, { number: '2', name: '2' }] },
    ],
    wires: [{ net: '3V3', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }],
  },
  pcb: {
    components: [
      { designator: 'J1', package: 'USB-C-SMD_16P', x: 400, y: 400, layer: '1', width: 350, height: 300, pads: [{ number: 'A4', net: 'VBUS_5V', x: 0, y: 40, width: 30, height: 15 }] },
      {
        designator: 'U1',
        package: 'LQFP-48',
        x: 1200,
        y: 900,
        layer: '1',
        width: 354,
        height: 354,
        pads: [{ number: '1', net: '3V3', x: 0, y: 0, width: 40, height: 20 }],
      },
    ],
    lines: [{ net: '3V3', layer: '1', width: 10, points: [{ x: 1000, y: 500 }, { x: 1200, y: 500 }] }],
    vias: [{ net: 'GND', x: 800, y: 800, drill: 12, outer: 24 }],
    pours: [{ net: 'GND', layer: '2', x: 0, y: 0, width: 2000, height: 1000 }],
    silkTexts: [
      { text: 'REF-DES', x: 1200, y: 900, height: 40, layer: '1' },
      { text: 'GND', x: 200, y: 200, height: 30, layer: '1' },
    ],
    board: { widthMil: 2000, heightMil: 1200, layers: 2 },
  },
  rules: { source: 'official', minTraceMm: 0.15, minSpaceMm: 0.15, minDrillMm: 0.3 },
  warnings: [],
};

const built = buildProjectFromCapture(raw);
const project = built.project;

assert.equal(built.diagnostics.pinSource, 'netlist');
assert.equal(project.schematic.components.length, 4);
assert.ok(Math.abs(project.board.widthMm - 2000 * 0.0254) < 0.01, 'board width must convert mil → mm');
assert.ok(Math.abs(project.board.heightMm - 1200 * 0.0254) < 0.01);
assert.equal(project.board.minTraceMm, 0.15, 'fab rules from capture must be honored');

const j1Mapped = project.schematic.components.find((c) => c.designator === 'J1');
assert.equal(j1Mapped?.category, 'CONNECTOR', 'Type-C connector must be recognized for ERC-TYPEC-01');
assert.equal(j1Mapped?.pins.find((p) => p.number === 'A4')?.net, 'VBUS_5V', 'netlist net wins over primitive net');
assert.equal(j1Mapped?.pins.find((p) => p.number === 'A4')?.type, 'POWER_OUT', 'VBUS pin should be a power output');
assert.equal(j1Mapped?.pins.find((p) => p.number === 'A1')?.type, 'GND');

const u1Mapped = project.schematic.components.find((c) => c.designator === 'U1');
assert.equal(u1Mapped?.category, 'MCU');
assert.ok(u1Mapped?.pins.some((p) => p.number === '7' && p.net === undefined), 'NRST is unconnected in this fixture');

assert.equal(project.pcb.tracks.length, 1);
assert.ok(Math.abs(project.pcb.tracks[0].widthMm - 10 * 0.0254) < 0.001, 'track width mil → mm');
assert.ok(Math.abs(project.pcb.tracks[0].points[0].x - 1000 * 0.0254) < 0.001, 'track coordinates mil → mm');
assert.equal(project.pcb.vias[0].drillMm.toFixed(3), (12 * 0.0254).toFixed(3));
assert.equal(project.pcb.silkTexts?.length, 2);
assert.equal(project.pcb.silkTexts?.[0].estimated, true, 'silk width is estimated and flagged');

/* 3. Readiness gate */
const readiness = assessCaptureReadiness(built);
assert.equal(readiness.level, 'full');
assert.equal(readiness.ready, true, `unexpected blockers: ${readiness.blockers.join(', ')}`);

/* 4. Deterministic audit runs on the captured design */
const report = runCoDesignAuditWithReport(project);
const codes = new Set(report.findings.map((f) => f.code));
assert.ok(codes.has('ERC-TYPEC-01'), 'Type-C without 5.1k CC pulldowns must be detected from live capture');
assert.ok(codes.has('DFM-SILK-01'), 'silkscreen over the U1 pad must be detected');
assert.ok(
  report.findings.some((f) => f.code === 'DFM-SILK-01' && f.description.includes('REF-DES')),
  'silk finding should name the overlapping text'
);
assert.ok(report.coverageSummary.some((c) => c.area.includes('丝印') && c.status === 'covered'));

/* 5. Degraded capture must not pretend to be complete */
const noNetlist = buildProjectFromCapture({ ...raw, netlist: null, schematic: { components: raw.schematic?.components } });
assert.equal(noNetlist.diagnostics.pinSource, 'primitive');
const degraded = assessCaptureReadiness(noNetlist);
assert.equal(degraded.level, 'partial', 'primitive-only pins cannot be trusted as full connectivity');

const empty = buildProjectFromCapture({ ok: true, projectName: 'Empty' });
assert.equal(empty.diagnostics.pinSource, 'none');
assert.equal(assessCaptureReadiness(empty).level, 'geometry_only');
assert.ok(empty.diagnostics.warnings.length > 0, 'empty capture must warn instead of silently succeeding');

/* 6. Category inference & capture script hygiene */
assert.equal(inferComponentCategory('TPS54302', 'SOT-23-6'), 'POWER');
assert.equal(inferComponentCategory('SHT30-DIS', 'DFN-8'), 'SENSOR');
assert.equal(inferComponentCategory('CH340C', 'SOP-16'), 'INTERFACE');
assert.equal(inferComponentCategory('10k', 'R0603'), 'PASSIVE');

assert.ok(LCEDA_CAPTURE_SCRIPT.includes('getNetlistFile'), 'capture must read the documented netlist API');
assert.ok(!LCEDA_CAPTURE_SCRIPT.includes('pcb_PrimitiveTrack.getAll'), 'capture must probe track classes, not assume one');
assert.ok(LCEDA_CAPTURE_SCRIPT.includes('await'), 'capture script is async');

/* Regression: JLCEDA really exports "Protel2" as flat key/value pairs, not the
 * classic three-line-per-part layout. Blanking optional fields used to shift the
 * pairing and produce bogus components such as DESIGNATOR/FOOTPRINT. */
const REAL_JLCEDA_NETLIST = `PROTEL NETLIST 2.0
[
DESIGNATOR
U1
FOOTPRINT
LQFP-48_L7.0-W7.0-P0.50-LS9.0-BL
PARTTYPE
STM32F103C8T6
DESCRIPTION
CPU内核:CM3;程序存储容量:64KB;
Reuse Block

Group ID

Unique ID
gge10
LCSC Part Name
STM32F103C8T6 MSL=3
Supplier Part
C8734
]
[
DESIGNATOR
R17
FOOTPRINT
Res_0603
PARTTYPE
10K
Supplier Part
C25804
]
(
$1N190 
绿3-1 GL0805UG01-A Passive 
R17-2 Res_0603-2 Input   
)
(
GND
C1-2 Cap_0603-2 Passive 
U1-8 LQFP-48-8 Power   
)`;

const realParsed = parseProtelNetlist(REAL_JLCEDA_NETLIST);
assert.equal(realParsed.components.length, 2, 'key/value blocks yield exactly two components');
const u1 = realParsed.components.find((c) => c.designator === 'U1');
assert.ok(u1, 'U1 parsed');
assert.equal(u1!.footprint, 'LQFP-48_L7.0-W7.0-P0.50-LS9.0-BL', 'footprint comes from the FOOTPRINT key');
assert.equal(u1!.value, 'STM32F103C8T6', 'value comes from PARTTYPE');
assert.equal(u1!.lcscPart, 'C8734', 'LCSC comes from Supplier Part');
assert.ok(
  !realParsed.components.some((c) => /^(DESIGNATOR|FOOTPRINT|PARTTYPE|LQFP-48)/i.test(c.designator)),
  'no field key or package name may leak into the designator list'
);
assert.equal(realParsed.nets.length, 2, 'both net blocks parsed');
const net190 = realParsed.nets.find((n) => n.name === '$1N190');
assert.ok(net190, '$1N190 net parsed');
assert.deepEqual(
  net190!.pins.map((p) => `${p.designator}-${p.pin}`).sort(),
  ['R17-2', '绿3-1'].sort(),
  'only the first token of each pin line is a pin reference'
);
assert.equal(realParsed.pinNet.get('R17-2'), '$1N190', 'pin→net map resolves');
assert.equal(realParsed.pinNet.get('U1-8'), 'GND', 'pin→net map handles U1-8');

console.log('LIVE CAPTURE VERIFICATION PASSED', {
  components: built.diagnostics.components,
  nets: built.diagnostics.nets,
  tracks: built.diagnostics.tracks,
  findings: Array.from(codes),
  readiness: readiness.level,
});

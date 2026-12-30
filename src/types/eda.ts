export type PinElectricalType = 'POWER_IN' | 'POWER_OUT' | 'GND' | 'IO' | 'INPUT' | 'OUTPUT' | 'ANALOG' | 'NC';

export interface SchematicPin {
  number: string;
  name: string;
  type: PinElectricalType;
  net?: string;
  /** Optional real schematic canvas coordinates (10mil units) from live capture. */
  x?: number;
  y?: number;
  rotation?: number;
}

export interface SchematicComponent {
  id: string;
  /** Original EasyEDA Pro primitiveId when captured from live editor. */
  sourceId?: string;
  schematicUuid?: string;
  pageId?: string;
  pageName?: string;
  hierarchyPath?: string;
  designator: string;
  name: string;
  value: string;
  lcscPart?: string;
  manufacturer?: string;
  mpn?: string;
  addIntoBom?: boolean;
  addIntoPcb?: boolean;
  supplierConflict?: string;
  footprint: string;
  category: 'MCU' | 'POWER' | 'SENSOR' | 'CONNECTOR' | 'PASSIVE' | 'CRYSTAL' | 'INTERFACE';
  /** Preview only. Does not reorder library pins or PCB pads. */
  reversePreviewPins?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  mirror?: boolean;
  rawUnits?: '10mil';
  /** Real pin bounding box captured from EasyEDA Pro schematic canvas (10mil units). */
  pinBounds?: { minX: number; maxX: number; minY: number; maxY: number };
  /** Visible schematic attribute labels captured for MPN clutter audit. */
  visibleLabels?: string[];
  pins: SchematicPin[];
  datasheetId?: string;
}

export interface SchematicBoxFrame {
  id?: string;
  sourceId?: string;
  pageId?: string;
  pageName?: string;
  x: number;
  yTop: number;
  width: number;
  height: number;
  fill?: string;
}

export interface SchematicNetFlag {
  id?: string;
  sourceId?: string;
  pageId?: string;
  pageName?: string;
  flagType?: 'netflag' | 'netport' | 'netlabel' | 'sheet';
  kind: 'Ground' | 'Power' | 'Other';
  net: string;
  x: number;
  y: number;
  rotation: number;
}

export interface SchematicWire {
  id: string;
  sourceId?: string;
  pageId?: string;
  pageName?: string;
  rawUnits?: '10mil';
  net: string;
  points: Array<{ x: number; y: number }>;
}

export interface SchematicText {
  id: string;
  sourceId?: string;
  pageId?: string;
  pageName?: string;
  text: string;
  x: number;
  y: number;
}

export interface SchematicPageSummary {
  index: number;
  uuid: string;
  name: string;
  schematicName?: string;
  captured: boolean;
  verifiedUuid?: boolean;
  error?: string;
  durationMs?: number;
  wireCount: number;
  componentCount: number;
  boxCount: number;
  netFlagCount: number;
  textCount: number;
  busCount: number;
}

export interface SchematicCaptureCoverage {
  schematicUuid?: string;
  totalPages: number;
  capturedPages: number;
  failedPages: Array<{ uuid: string; name: string; reason: string }>;
  partialCapture: boolean;
  rawUnits: '10mil';
  missingCategories: Array<{ category: string; reason: string }>;
}

export interface PcbPad {
  number: string;
  net?: string;
  /** Layer of a surface pad in board coordinates. Through-hole pads connect both outer layers. */
  layer?: 'TOP' | 'BOTTOM';
  throughHole?: boolean;
  x: number; // relative to footprint center (mm)
  y: number;
  width: number;
  height: number;
  /** Optional world-space pad orientation in degrees (0-360, CCW) when non-orthogonal. */
  rotation?: number;
  shape: 'rect' | 'circle' | 'oval';
}

export interface PcbFootprint {
  id: string;
  sourceId?: string;
  designator: string;
  name: string;
  package: string;
  x: number; // mm from board bottom-left / top-left
  y: number;
  rotation: number;
  layer: 'TOP' | 'BOTTOM';
  width: number; // mm courtyard
  height: number;
  pads: PcbPad[];
  keepoutZones?: Array<{
    label: string;
    relX: number;
    relY: number;
    width: number;
    height: number;
    restrictedLayers: ('TOP' | 'BOTTOM' | 'ALL')[];
  }>;
}

export type PcbCopperLayer = 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2' | 'INNER3' | 'INNER4' | 'INNER5' | 'INNER6';

export interface PcbTrack {
  id: string;
  sourceId?: string;
  net: string;
  layer: PcbCopperLayer;
  widthMm: number;
  points: Array<{ x: number; y: number }>;
}

export interface PcbArc {
  id: string;
  sourceId?: string;
  net: string;
  layer: PcbCopperLayer;
  widthMm: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  /** Signed sweep angle in degrees (native EasyEDA Pro convention). */
  sweepAngleDeg: number;
  centerX?: number;
  centerY?: number;
  radiusMm?: number;
  arcLengthMm: number;
}

export interface PcbVia {
  id: string;
  /** Original EasyEDA Pro primitiveId when captured from live editor. */
  sourceId?: string;
  net: string;
  x: number;
  y: number;
  drillMm: number;
  outerMm: number;
  viaType?: number;
  startLayer?: string;
  endLayer?: string;
}

export interface PcbCustomPad {
  id: string;
  padNumber: string;
  net: string;
  x: number; // mm center X
  y: number; // mm center Y
  widthMm: number;
  heightMm: number;
  rotation?: number;
  shape: 'OVAL' | 'RECT' | 'ELLIPSE';
  layer?: 'TOP' | 'BOTTOM';
  label?: string;
}

export interface PcbZone {
  id: string;
  sourceId?: string;
  net: string;
  layer: PcbCopperLayer;
  name?: string;
  priority?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Real polygon outline vertices in board-local mm when captured from ComplexPolygon. */
  polygon?: Array<{ x: number; y: number }>;
  /** Number of actual filled copper islands from pcb_PrimitivePoured. */
  fillCount?: number;
  /**
   * True when the editor could not serialise the pour outline, so the box here
   * is the whole board. The pour still exists and still counts for net/plane
   * checks, but its geometry must not be used for overlap maths.
   */
  geometryEstimated?: boolean;
}

export interface PcbRegion {
  id: string;
  sourceId?: string;
  name?: string;
  layer: PcbCopperLayer | 'ALL';
  /** Raw EasyEDA Pro layer IDs (e.g. 12 = multi/all layers). */
  layerIds?: number[];
  ruleTypes: number[];
  /** Native geometry kind preserved without zero-box fallback. */
  shapeType?: 'circle' | 'rect' | 'polygon' | 'unsupported';
  /** Circle center & radius in board-local mm when shapeType === 'circle'. */
  centerX?: number;
  centerY?: number;
  radiusMm?: number;
  areaMm2?: number;
  rawShapeTag?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  polygon?: Array<{ x: number; y: number }>;
  geometryEstimated?: boolean;
}

/**
 * Silkscreen text primitive (designator or free text) with an approximate
 * bounding box. Only present when the live capture could read it; the
 * `DFM-SILK-01` rule is skipped otherwise.
 */
export interface PcbSilkText {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: 'TOP' | 'BOTTOM';
  /** Optional rotation angle in degrees (0/90/180/270) for orientation consistency checks. */
  rotation?: number;
  /** True when the box is estimated from character count rather than real geometry. */
  estimated?: boolean;
}

export interface DatasheetPinRule {
  pinNumber: string;
  pinName: string;
  direction: string;
  voltageRange: string;
  requirement: string;
  critical: boolean;
}

export interface EvidenceRef {
  sourceType: 'datasheet' | 'audit_rule' | 'schematic_net' | 'user_prompt' | 'custom_skill';
  sourceId: string;
  label: string;
  detail?: string;
}

export interface DesignConstraint {
  id: string;
  type: 'pin' | 'electrical' | 'layout' | 'topology' | 'dfm';
  targetPart: string;
  targetPinOrNet: string;
  assertion: string;
  severity: 'error' | 'warning' | 'info';
  consumer: 'ERC' | 'DRC' | 'LAYOUT' | 'AGENT';
  executable: boolean;
  source: string;
  absMaxVolts?: number;
}

export interface DatasheetSpec {
  id: string;
  partNumber: string;
  manufacturer: string;
  lcscPart?: string;
  package: string;
  summary: string;
  absMaxRatings: Array<{ parameter: string; min?: string; max: string; unit: string }>;
  recommendedOp: Array<{ parameter: string; min?: string; typ?: string; max?: string; unit: string }>;
  pinRules: DatasheetPinRule[];
  referenceCircuitNotes: string[];
  pcbLayoutGuidelines: string[];
  vrefVolts?: number; // For Buck/LDO feedback math check
  constraints?: DesignConstraint[];
}

export interface AuditFinding {
  id: string;
  code: string;
  domain: 'ERC' | 'DATASHEET' | 'CO_DESIGN' | 'PCB_SI' | 'DFM';
  severity: 'error' | 'warning' | 'info';
  title: string;
  description: string;
  affectedDesignators: string[];
  affectedNets: string[];
  location?: { view: 'schematic' | 'pcb' | 'both'; x?: number; y?: number };
  fixSuggestion: string;
  cliPatchScript?: string;
  patchAction?: DesignPatchAction;
  evidenceRefs?: EvidenceRef[];
  /**
   * `official` = reported verbatim by the editor's own DRC engine (JLC rules);
   * `heuristic` = derived by this tool from captured geometry and only a hint.
   */
  source?: 'official' | 'heuristic';
  confidence?: 'high' | 'medium' | 'low';
}

export interface AuditCoverageItem {
  area: string;
  status: 'covered' | 'partially_covered' | 'not_covered';
  method: string;
  note: string;
}

export interface GeometryMetrics {
  layoutScore: number;
  buckLoopCount: number;
  maxBuckLoopDistMm: number | null;
  decouplingCount: number;
  maxDecouplingDistMm: number | null;
  diffPairMaxSkewMm: number | null;
  minTrackClearanceMm: number | null;
}

export interface ExamRubricScore {
  /** Standard: JLCEDA Primary PCB Layout Certification (100-point scale, 75 pass). */
  standard: 'JLCEDA_PRIMARY_LAYOUT_100';
  passThreshold: number;
  rawScore: number;
  finalScore: number;
  passed: boolean;
  vetoed: boolean;
  vetoReasons: string[];
  breakdown: {
    schematic: { score: number; max: 20 };
    rulesAndBoard: { score: number; max: 13 };
    placement: { score: number; max: 22 };
    routingAndPower: { score: number; max: 30 };
    craftsmanship: { score: number; max: 15; penaltyCount: number };
  };
  deductions: Array<{ code: string; points: number; reason: string }>;
}

export interface AuditReportBundle {
  snapshotId: string;
  verificationScope: 'rule_based_only' | 'rule_plus_external_sim';
  disclaimer: string;
  coverageSummary: AuditCoverageItem[];
  geometryMetrics: GeometryMetrics;
  examRubric?: ExamRubricScore;
  findings: AuditFinding[];
}

export interface DesignPatchAction {
  id: string;
  label: string;
  target: 'schematic' | 'pcb' | 'both';
  description: string;
  baseSnapshotId?: string;
  evidenceRefs?: EvidenceRef[];
  changes: {
    updateComponentValue?: { designator: string; newValue: string; newLcscPart?: string };
    addComponent?: SchematicComponent;
    addFootprint?: PcbFootprint;
    updateTrackWidth?: { trackId?: string; net?: string; newWidthMm: number };
    moveFootprint?: { designator: string; newX: number; newY: number };
    swapPins?: { designator: string; pinA: string; pinB: string };
    trimZoneOutsideKeepout?: { zoneId: string; keepoutDesignator: string };
    addPullupResistors?: { net: string; rail: string; value: string; designator: string };
    addDecouplingCap?: {
      targetDesignator: string;
      rail: string;
      value: string;
      designator: string;
      pcbX: number;
      pcbY: number;
    };
    addTypecCcResistors?: { connectorDesignator: string; cc1Net: string; cc2Net: string };
    addGndCopperPour?: { layer: 'TOP' | 'BOTTOM'; marginMm: number };
    updateViaSize?: { viaId?: string; net?: string; drillMm: number; outerMm: number };
    renamePinNet?: { designator: string; pinNumber: string; newNet: string };
  };
  cliScript: string;
}

export interface TopologyAnalysis {
  projectName: string;
  componentCount: number;
  footprintCount: number;
  detectedVoltageDomains: number[];
  powerRails: Array<{
    net: string;
    nominalVolts: number | null;
    sources: string[];
    loads: string[];
    decouplingCaps: string[];
  }>;
  buses: Array<{
    type: 'I2C' | 'SPI' | 'UART' | 'USB' | 'CAN' | 'SWD';
    nets: string[];
    devices: string[];
    notes: string;
  }>;
  mcuPinMap: Array<{
    designator: string;
    value: string;
    totalPins: number;
    usedPins: Array<{ number: string; name: string; net: string; type: string }>;
    sparePins: Array<{ number: string; name: string; type: string; suggestedRole: string }>;
  }>;
  nextDesignators: {
    U: string;
    R: string;
    C: string;
    L: string;
    D: string;
    J: string;
    Y: string;
  };
  suggestedFreePcbSlot: {
    x: number;
    y: number;
    boardWidthMm: number;
    boardHeightMm: number;
  };
}

export interface CircuitBlockSummary {
  id: string;
  name: string;
  category: 'POWER' | 'INTERFACE' | 'MCU' | 'SENSOR' | 'INDICATOR';
  description: string;
  requiredRails: string[];
  providedRails: string[];
  keyParts: Array<{ role: string; part: string; lcscPart: string; footprint: string }>;
  designNotes: string[];
}

export interface EdaProject {
  id: string;
  name: string;
  description: string;
  sourceFormat: 'builtin' | 'epro' | 'json' | 'ai-generated';
  board: {
    widthMm: number;
    heightMm: number;
    layers: 2 | 4 | 6 | 8;
    minTraceMm: number;
    minSpaceMm: number;
    minDrillMm: number;
    /** Optional board shape preset (rectangle | rounded | circle | heart). */
    shape?: 'rectangle' | 'rounded' | 'circle' | 'heart';
    /** Optional closed polygon outline in mm (origin = board top-left). */
    outline?: Array<{ x: number; y: number }>;
  };
  schematic: {
    components: SchematicComponent[];
    wires: SchematicWire[];
    /** Optional Bento-Grid / sheet rectangle frames from live schematic capture. */
    boxes?: SchematicBoxFrame[];
    /** Optional Power/Ground net flags from live schematic capture. */
    netFlags?: SchematicNetFlag[];
    /** Optional text annotations across schematic pages. */
    texts?: SchematicText[];
    /** Per-page capture summary across multi-page schematics (B01). */
    pages?: SchematicPageSummary[];
    /** Explicit coverage and missing-category metadata (B01). */
    captureCoverage?: SchematicCaptureCoverage;
  };
  pcb: {
    footprints: PcbFootprint[];
    tracks: PcbTrack[];
    /** Native PCB arc primitives (preserved without chord discretization). */
    arcs?: PcbArc[];
    vias: PcbVia[];
    zones: PcbZone[];
    /** Prohibited / keepout regions (e.g. relay isolation or antenna keepout). */
    regions?: PcbRegion[];
    /** Standalone bare SMD pads (e.g. NFC COB 5×2.2mm oval pads without physical IC). */
    customPads?: PcbCustomPad[];
    /** Optional silkscreen primitives; enables `DFM-SILK-01`. */
    silkTexts?: PcbSilkText[];
  };
  datasheets: DatasheetSpec[];
  /**
   * Artifacts produced by the editor itself during a live capture. They make
   * the canvas a faithful reproduction instead of a re-drawing: `schSvg` is the
   * official schematic export and `pcbImage` is the real PCB canvas snapshot.
   */
  capture?: CaptureArtifacts;
}

export interface OfficialDrcViolation {
  errorType: string;
  ruleName?: string;
  layerIds?: number[];
  /** Board-local coordinates in mm (already normalised to the board origin). */
  x?: number;
  y?: number;
  objType?: string;
  globalIndex?: string;
}

export interface CaptureArtifacts {
  officialRatlines?: number;
  schematicCheck?: {
    pageId: string;
    boardId: string;
    pcbId: string;
    ranAt: string;
    errors: number;
    warnings: number;
    violations: Array<{ level: string; rule: string; net?: string; primitives: string[] }>;
  };
  sessionId?: string;
  projectUuid?: string;
  pcbDocumentId?: string;
  timingsMs?: Record<string, number>;
  /** Official `sch_ManufactureData.getSvgFile()` output (SVG markup). */
  schSvg?: string | null;
  /** Fallback PNG snapshot when the multi-page export only yields a zip. */
  schImage?: string | null;
  /** `viewBox` declared by the exported SVG, e.g. "-10.5 -1180.5 1676 1191". */
  schViewBox?: string | null;
  /** Base64 data URL of `dmt_EditorControl.getCurrentRenderedAreaImage()`. */
  pcbImage?: string | null;
  schPageName?: string;
  pcbDocumentName?: string;
  officialDrc?: {
    document: string;
    state: string;
    total: number;
    violations: OfficialDrcViolation[];
    ranAt: string;
  } | null;
  /**
   * The design-rule configuration the editor's own DRC engine enforces.
   * Heuristic checks must use these numbers instead of invented defaults.
   */
  rules?: OfficialRuleProfile | null;
}

export interface OfficialRuleProfile {
  source: 'official' | 'none';
  normalizedUnit?: 'mm';
  /** e.g. "JLCPCB Capability(Two Layers Board)" */
  configName?: string;
  /** Manual overrides win over whatever the editor reports. */
  minTraceMm?: number;
  minSpaceMm?: number;
  minDrillMm?: number;
  minTrackWidthMm?: number;
  defaultTrackWidthMm?: number;
  maxTrackWidthMm?: number;
  /** Track↔Track clearance from the "Safe Spacing" matrix. */
  minClearanceMm?: number;
  /** Track↔anything-else clearance. */
  minClearanceOtherMm?: number;
  clearanceMatrix?: Array<{ a: string; b: string; mm: number }>;
  viaOuterMinMm?: number;
  viaOuterDefaultMm?: number;
  viaInnerMinMm?: number;
  viaInnerDefaultMm?: number;
  stackup?: {
    copperLayers: number;
    totalThicknessMm?: number;
    layers: Array<{
      layerId: number;
      name: string;
      type: string;
      kind: string;
      material?: string;
      thicknessMm: number;
      permittivity: number;
    }>;
  };
}

export type DesignStage = 'schematic' | 'placement' | 'routing' | 'full';

export type WorkflowMode =
  | 'full_stack'
  | 'sch_only'
  | 'sch_review_fix'
  | 'sch_and_layout_human_route';

export interface ManualRoutingGuide {
  mode: 'sch_and_layout_human_route';
  boardName: string;
  layers: 2 | 4 | 6 | 8;
  footprintCount: number;
  tracksWritten: number;
  stackupAdvice: string;
  priorities: Array<{
    order: number;
    group: string;
    nets: string[];
    recommendedWidthMm: string;
    referenceLayer: string;
    notes: string;
  }>;
  keepoutWarnings: string[];
  generatedAt: string;
}

export interface PartVerificationItem {
  designator: string;
  requestedPart?: string;
  verifiedLcscPart?: string;
  status: 'catalog_match' | 'unverified';
  note?: string;
}

export interface DesignDrawingAction {
  id: string;
  label: string;
  mode: 'new_project' | 'append';
  stage?: DesignStage;
  /** Local copper connectivity, before editor DRC and live netlist verification. */
  routing?: { requiredConnections: number; openConnections: number; netsWithGaps: string[]; pendingPlaneNets?: string[] };
  partVerification?: PartVerificationItem[];
  projectName?: string;
  description: string;
  baseSnapshotId?: string;
  evidenceRefs?: EvidenceRef[];
  board?: {
    widthMm: number;
    heightMm: number;
    layers: 2 | 4 | 6 | 8;
    shape?: 'rectangle' | 'rounded' | 'circle' | 'heart';
    outline?: Array<{ x: number; y: number }>;
  };
  schematicComponents?: SchematicComponent[];
  schematicWires?: SchematicWire[];
  pcbFootprints?: PcbFootprint[];
  pcbTracks?: PcbTrack[];
  pcbVias?: PcbVia[];
  pcbZones?: PcbZone[];
  pcbCustomPads?: PcbCustomPad[];
  /** Official lceda-pro script to draw the Schematic (components + pins + wires + net labels). */
  cliScript: string;
  /** Official lceda-pro script to draw the PCB (outline + footprints + coil/tracks + vias). */
  pcbCliScript?: string;
  /** Attached automatically in `sch_and_layout_human_route` mode when placement finishes. */
  manualRoutingGuide?: ManualRoutingGuide | null;
}

export interface DesignPlanStep {
  step: number;
  stage: DesignStage;
  title: string;
  detail: string;
  verification: string;
}

export interface DesignPlanAction {
  id: string;
  title: string;
  summary: string;
  boardSpec: {
    widthMm: number;
    heightMm: number;
    layers: 2 | 4 | 6 | 8;
    shape?: 'rectangle' | 'rounded' | 'circle' | 'heart';
    edgeNotes: string[];
  };
  powerTree: string[];
  bomPlan: Array<{
    designator: string;
    name: string;
    value: string;
    footprint: string;
    lcscPart?: string;
    role: string;
  }>;
  pinoutPlan: Array<{
    module: string;
    connections: string[];
  }>;
  /** Four-element (aipcb) default assumptions filled in for user verification or "按默认来" */
  assumptions?: string[];
  /** Power-on safe default states & hardware protection / creepage redlines */
  safetyAndProtection?: string[];
  /** Circuit-type-driven critical routing & return-path strategy */
  routingFocus?: string[];
  /** Synthesized compact 4-element prompt ready to copy or reuse */
  compactPrompt?: string;
  steps: DesignPlanStep[];
}

export type PreTapeoutAngleId =
  | 'electrical_logic'
  | 'symbol_footprint_polarity'
  | 'current_decoupling_return';

export interface PreTapeoutFinding {
  id: string;
  angle: PreTapeoutAngleId;
  risk: 'P0' | 'P1' | 'P2';
  title: string;
  detail: string;
  targets: string[];
  verifyMethod: string;
  fixSuggestion: string;
}

export interface PreTapeoutManualCheckItem {
  id: string;
  category: '供电与耐压' | '关键引脚' | '封装与方向' | '载流与过孔' | '结构与防呆';
  risk: 'P0' | 'P1' | 'P2';
  title: string;
  targets: string[];
  howToVerify: string;
  checked?: boolean;
}

export interface PreTapeoutRedlineItem {
  code: 'RL-1' | 'RL-2' | 'RL-3' | 'RL-4' | 'RL-5';
  title: string;
  status: 'pass' | 'warn' | 'fail' | 'not_verified';
  evidence: string;
  targets: string[];
}

export interface PreTapeoutDimensionStatus {
  id:
    | 'schematic_readability'
    | 'routing_tidiness'
    | 'pour_return_path'
    | 'electrical'
    | 'manufacturing'
    | 'real_board_bringup';
  label: string;
  status: 'pass' | 'fail' | 'pending' | 'na';
  evidence: string;
}

export interface PreTapeoutReviewReport {
  id: string;
  boardName?: string;
  generatedAt: string;
  disclaimer: string;
  readinessLevel: 'ready_after_manual_check' | 'fix_before_tapeout' | 'high_risk_block';
  ercDrcSummary: {
    deterministicErrors: number | null;
    deterministicWarnings: number | null;
    liveDrcCount: number | null;
    liveRatlinesCount: number | null;
    liveOutOfBoardCount: number | null;
  };
  angles: Array<{
    id: PreTapeoutAngleId;
    title: string;
    status: 'pass' | 'warn' | 'fail' | 'pending';
    summary: string;
    findingCount: number;
  }>;
  findings: PreTapeoutFinding[];
  manualChecklist: PreTapeoutManualCheckItem[];
  tidinessRedlines?: PreTapeoutRedlineItem[];
  dimensionMatrix?: PreTapeoutDimensionStatus[];
}

export interface ConvergenceViolationDetail {
  errorType: string;
  ruleName: string;
  message: string;
  obj1?: string;
  obj1Type?: string;
  obj2?: string;
  obj2Type?: string;
  layer?: string;
  position?: { x: number; y: number };
  clearance?: number;
}

export interface ConvergenceRoundReport {
  round: number;
  strategy: string;
  beforeDrc: number;
  afterDrc: number;
  beforeRatlines: number;
  afterRatlines: number;
  actions: string[];
  improved: boolean;
  drcByType: Record<string, number>;
  durationMs: number;
}

export interface LiveOptimizationReport {
  id: string;
  boardName?: string;
  converged: boolean;
  perfect: boolean;
  beforeDrcCount: number;
  afterDrcCount: number;
  beforeRatlines: number;
  afterRatlines: number;
  qualityScore: number;
  rounds: ConvergenceRoundReport[];
  remainingViolations: ConvergenceViolationDetail[];
  drcByType: Record<string, number>;
  stopReason: 'perfect' | 'stagnated' | 'max_rounds' | 'no_action';
}

export interface DesignIntent {
  summary: string;
  targetFunction: string;
  powerRails: string[];
  keyComponents: string[];
  assumptions: string[];
  openQuestions: string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface SnapshotEntry {
  snapshotId: string;
  version: number;
  timestamp: string;
  actionLabel: string;
  project: EdaProject;
}

export interface AgentToolTrace {
  auditErrors?: number;
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  resultSummary: string;
  durationMs: number;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  toolTraces?: AgentToolTrace[];
  designIntent?: DesignIntent;
  proposedPatches?: DesignPatchAction[];
  proposedDrawings?: DesignDrawingAction[];
  proposedPlan?: DesignPlanAction | null;
  optimizationReport?: LiveOptimizationReport | null;
  preTapeoutReport?: PreTapeoutReviewReport | null;
  manualRoutingGuide?: ManualRoutingGuide | null;
  cliCommands?: Array<{ label: string; command: string }>;
  degradedMode?: boolean;
}

export interface CustomSkillRule {
  id: string;
  category: 'ERC' | 'DRC' | 'DATASHEET' | 'LAYOUT' | 'BOM';
  severity: 'error' | 'warning' | 'info';
  title: string;
  ruleText: string;
  enabled: boolean;
  source?: 'ai_compiled' | 'user_manual' | 'builtin';
  version?: string;
}

export interface RuleConflict {
  ruleAId: string;
  ruleBId: string;
  title: string;
  reason: string;
}

export interface CustomFabConstraints {
  boardLayers: 2 | 4 | 6;
  copperOz: 1 | 2;
  minTraceMm: number;
  minSpaceMm: number;
  minDrillMm: number;
  preferredPackage: string;
  impedanceRules: string;
}

export interface CustomSkillProfile {
  id: string;
  name: string;
  version?: string;
  targetDomain: string;
  hardwareBrief: string;
  fabConstraints: CustomFabConstraints;
  boundPartNumbers: string[];
  referenceTopologySummary: string;
  customRules: CustomSkillRule[];
  compiledSkillMd: string;
  createdAt: string;
}


export type LlmProviderType = 'gemini' | 'openai_compatible';

export type LlmTaskRole = 'planner' | 'executor' | 'vision';

export interface RoleEndpointConfig {
  provider?: LlmProviderType;
  apiKey?: string;
  baseUrl?: string;
  model: string;
  supportsTools?: boolean;
  supportsVision?: boolean;
}

export interface MultiRoleLlmRouting {
  enabled: boolean;
  fallbackAfterConsecutiveFailures?: number;
  planner?: RoleEndpointConfig;
  executor?: RoleEndpointConfig;
  vision?: RoleEndpointConfig;
}

export interface LlmClientConfig {
  provider: LlmProviderType;
  apiKey: string;
  baseUrl?: string;
  /** Primary text + function-calling model (e.g. gemini-3.5-flash-lite, gpt-4o, qwen-plus, deepseek-chat) */
  chatModel: string;
  /** Optional independent model used for side-by-side component interpretation. */
  comparisonModel?: string;
  /** Dedicated multimodal vision model for schematic/PCB image & datasheet analysis; falls back to chatModel if empty */
  visionModel?: string;
  /** Whether the configured visionModel (or chatModel) supports image/multimodal input */
  supportsVision: boolean;
  /** Whether chatModel supports OpenAI/Gemini tool/function calling */
  supportsTools: boolean;
  /** Optional Phase 3 three-role multi-model routing (100% backward compatible when omitted/disabled) */
  roleRouting?: MultiRoleLlmRouting;
}

export interface BoardSelfReviewMetrics {
  schematicScore: number;
  routingScore: number;
  clearanceScore: number;
  pourScore: number;
  unroutedNets: string[];
  thinPowerTracks: Array<{ net: string; widthMm: number }>;
  footprintCollisions: Array<{ a: string; b: string; layer: string }>;
  boardEdgeViolations: Array<{ target: string; clearanceMm: number }>;
  powerRailsWithoutSource: string[];
  powerRailsWithoutDecoupling: string[];
  crystalsWithoutLoadCaps: string[];
  topPourCoveragePct: number;
  bottomPourCoveragePct: number;
  zoneConflicts: Array<{ zoneA: string; zoneB: string; netA: string; netB: string; layer: string }>;
  hasGndPour: boolean;
  minTrackClearanceMm: number | null;
  examRubric?: ExamRubricScore;
}

export interface BoardReviewReport {
  verdict: 'ready_for_fab' | 'needs_minor_fixes' | 'critical_redesign';
  verdictSummary: string;
  inferredFunction: string;
  usabilityAssessment: {
    usable: boolean;
    reason: string;
    missingBlocks: string[];
  };
  schematicReview: {
    summary: string;
    strengths: string[];
    issues: Array<{
      severity: 'error' | 'warning' | 'info';
      title: string;
      detail: string;
      suggestion: string;
      designators: string[];
    }>;
  };
  routingReview: {
    summary: string;
    powerAndCurrentNotes: string;
    signalRoutingNotes: string;
    issues: Array<{
      severity: 'error' | 'warning' | 'info';
      title: string;
      detail: string;
      suggestion: string;
      nets: string[];
    }>;
  };
  clearanceReview: {
    summary: string;
    issues: Array<{
      severity: 'error' | 'warning' | 'info';
      title: string;
      detail: string;
      suggestion: string;
      targets: string[];
    }>;
  };
  pourReview: {
    summary: string;
    returnPlaneNotes: string;
    issues: Array<{
      severity: 'error' | 'warning' | 'info';
      title: string;
      detail: string;
      suggestion: string;
      zones: string[];
    }>;
  };
  priorityActions: Array<{
    priority: 'P0' | 'P1' | 'P2';
    area: string;
    action: string;
    reason: string;
  }>;
  metrics?: BoardSelfReviewMetrics;
  deterministicFindings?: AuditFinding[];
  sourceMode: 'eda_project_plus_ai' | 'multimodal_image_plus_ai' | 'deterministic_only';
  generatedAt: string;
}



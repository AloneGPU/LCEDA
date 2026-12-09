export type PinElectricalType = 'POWER_IN' | 'POWER_OUT' | 'GND' | 'IO' | 'INPUT' | 'OUTPUT' | 'ANALOG' | 'NC';

export interface SchematicPin {
  number: string;
  name: string;
  type: PinElectricalType;
  net?: string;
}

export interface SchematicComponent {
  id: string;
  designator: string;
  name: string;
  value: string;
  lcscPart?: string;
  footprint: string;
  category: 'MCU' | 'POWER' | 'SENSOR' | 'CONNECTOR' | 'PASSIVE' | 'CRYSTAL' | 'INTERFACE';
  x: number;
  y: number;
  width: number;
  height: number;
  pins: SchematicPin[];
  datasheetId?: string;
}

export interface SchematicWire {
  id: string;
  net: string;
  points: Array<{ x: number; y: number }>;
}

export interface PcbPad {
  number: string;
  net?: string;
  x: number; // relative to footprint center (mm)
  y: number;
  width: number;
  height: number;
  shape: 'rect' | 'circle' | 'oval';
}

export interface PcbFootprint {
  id: string;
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

export interface PcbTrack {
  id: string;
  net: string;
  layer: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2';
  widthMm: number;
  points: Array<{ x: number; y: number }>;
}

export interface PcbVia {
  id: string;
  net: string;
  x: number;
  y: number;
  drillMm: number;
  outerMm: number;
}

export interface PcbZone {
  id: string;
  net: string;
  layer: 'TOP' | 'BOTTOM';
  x: number;
  y: number;
  width: number;
  height: number;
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

export interface AuditReportBundle {
  snapshotId: string;
  verificationScope: 'rule_based_only' | 'rule_plus_external_sim';
  disclaimer: string;
  coverageSummary: AuditCoverageItem[];
  geometryMetrics: GeometryMetrics;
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
  };
  cliScript: string;
}

export interface EdaProject {
  id: string;
  name: string;
  description: string;
  sourceFormat: 'builtin' | 'epro' | 'json' | 'ai-generated';
  board: {
    widthMm: number;
    heightMm: number;
    layers: 2 | 4;
    minTraceMm: number;
    minSpaceMm: number;
    minDrillMm: number;
  };
  schematic: {
    components: SchematicComponent[];
    wires: SchematicWire[];
  };
  pcb: {
    footprints: PcbFootprint[];
    tracks: PcbTrack[];
    vias: PcbVia[];
    zones: PcbZone[];
  };
  datasheets: DatasheetSpec[];
}

export interface DesignDrawingAction {
  id: string;
  label: string;
  mode: 'new_project' | 'append';
  projectName?: string;
  description: string;
  baseSnapshotId?: string;
  evidenceRefs?: EvidenceRef[];
  board?: {
    widthMm: number;
    heightMm: number;
    layers: 2 | 4;
  };
  schematicComponents?: SchematicComponent[];
  schematicWires?: SchematicWire[];
  pcbFootprints?: PcbFootprint[];
  pcbTracks?: PcbTrack[];
  pcbVias?: PcbVia[];
  pcbZones?: PcbZone[];
  cliScript: string;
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

export type TerminalType = 'pc' | 'mobile';
export type TerminalPreference = 'auto' | 'pc' | 'mobile';

export interface TerminalSession {
  sessionId: string;
  ownerId: string;
  terminalType: TerminalType;
  deviceLabel: string;
  viewportWidth: number;
  bridgeConnected: boolean;
  activeProjectId?: string;
  updatedAtLabel?: string;
}

export interface UserAccountProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  preferredTerminal: TerminalPreference;
  lastActiveDevice: string;
}

export interface SharedProjectSnapshot {
  shareId: string;
  ownerId: string;
  ownerDisplayName: string;
  sourceTerminal: TerminalType;
  projectName: string;
  projectData: EdaProject;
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



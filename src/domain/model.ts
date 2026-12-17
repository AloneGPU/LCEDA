/**
 * Cross-EDA domain model (V4.0 layer 4, "工程核心层").
 *
 * Why this file exists: the existing types in `src/types/eda.ts` describe one
 * *capture* of one LCEDA project. That is enough for auditing, but it cannot
 * express "why was this changed", "which version was this produced from", or
 * "this object is a KiCad pad". This model adds those semantics without
 * replacing `EdaProject` — the capture type stays the adapter's native payload,
 * and `EdaObjectRef` is how we point back into it.
 *
 * Rule of this layer: nothing here may import an adapter, a CLI, or the editor.
 * Dependencies point downward only (domain ← engine ← adapter ← server).
 */

export type AdapterId = 'lceda' | 'kicad';

/**
 * A pointer to a real object inside a real editor.
 *
 * `nativeId` is what the editor understands (for LCEDA that is `globalIndex`
 * or `primitiveId`, *not* always a uuid). `nativeProperties` is a snapshot of
 * what we knew about it at capture time, so a stale reference can be detected
 * instead of silently resolving to the wrong object.
 */
export interface EdaObjectRef {
  adapter: AdapterId;
  projectId: string;
  documentId?: string;
  objectType: string;
  nativeId: string;
  nativeProperties?: Record<string, unknown>;
}

export type EvidenceSource =
  | 'eda'
  | 'datasheet'
  | 'calculation'
  | 'simulation'
  | 'ai_inference'
  | 'user';

/**
 * Every non-trivial conclusion must say where it came from. A heuristic guess
 * and an editor-reported DRC violation are different kinds of fact and must not
 * be presented identically.
 */
export interface EngineeringEvidence {
  source: EvidenceSource;
  sourceRef?: string;
  timestamp: string;
  confidence?: number;
  verified: boolean;
  description?: string;
}

export const evidence = (
  source: EvidenceSource,
  description: string,
  opts: { sourceRef?: string; confidence?: number; verified?: boolean } = {}
): EngineeringEvidence => ({
  source,
  description,
  timestamp: new Date().toISOString(),
  confidence: opts.confidence,
  verified: opts.verified ?? (source === 'eda' || source === 'user'),
  sourceRef: opts.sourceRef,
});

/**
 * Capability honesty. The editor ships 10 classes whose methods are marked
 * `@alpha` and are not published by `doc api`; calling those and reporting
 * "supported" would be a lie, so `undocumented` is a first-class state.
 */
export type CapabilityStatus =
  | 'supported'
  | 'experimental'
  | 'undocumented'
  | 'unsupported'
  | 'unknown';

export interface CapabilityRecord {
  status: CapabilityStatus;
  /** ISO timestamp of the last time this was proven on a real project. */
  verifiedAt?: string;
  /** What was actually observed, so the claim can be audited later. */
  evidence?: string;
  notes?: string;
}

export interface AdapterCapabilities {
  adapterId: AdapterId;
  adapterVersion: string;
  clientVersion?: string;
  generatedAt: string;
  capabilities: Record<string, CapabilityRecord>;
}

/** A version is a hash of the captured payload, not a timestamp. */
export interface ProjectVersion {
  version: string;
  projectId: string;
  capturedAt: string;
  hash: string;
  /** Counts let a reader spot "this is not the same board I audited". */
  summary: {
    footprints: number;
    tracks: number;
    vias: number;
    zones: number;
    nets: number;
  };
}

export type RiskLevel = 'low' | 'medium' | 'high' | 'irreversible';

/**
 * One atomic editor mutation. `before` is recorded *before* the write so a
 * rollback does not depend on the editor remembering anything.
 */
export interface ChangeOperation {
  id: string;
  kind: string;
  target?: EdaObjectRef;
  before?: unknown;
  after?: unknown;
  risk: RiskLevel;
  reversible: boolean;
  description: string;
}

export type ChangeSetStatus =
  | 'draft'
  | 'validated'
  | 'authorized'
  | 'executing'
  | 'committed'
  | 'rolled_back'
  | 'failed';

export interface ChangeSet {
  id: string;
  projectId: string;
  baseVersion: string;
  createdBy: { type: 'user' | 'agent' | 'system'; id: string };
  taskId?: string;
  /** Findings this change set is supposed to resolve. */
  findingIds: string[];
  risk: RiskLevel;
  operations: ChangeOperation[];
  status: ChangeSetStatus;
  createdAt: string;
  updatedAt: string;
  validationReportRefs: string[];
  /** Set once the write actually ran. */
  executionId?: string;
  rollbackReason?: string;
}

export interface ExecutionRecord {
  id: string;
  changeSetId: string;
  projectId: string;
  startedAt: string;
  finishedAt?: string;
  adapterId: AdapterId;
  adapterVersion: string;
  clientVersion?: string;
  dryRun: boolean;
  /** Per-step outcome, in order. Kept even when the run aborts mid-way. */
  steps: ExecutionStep[];
  result: 'pending' | 'committed' | 'rolled_back' | 'failed';
  error?: string;
}

export interface ExecutionStep {
  name:
    | 'validate'
    | 'authorize'
    | 'lock'
    | 'snapshot'
    | 'apply'
    | 'recapture'
    | 'verify'
    | 'commit'
    | 'rollback';
  ok: boolean;
  startedAt: string;
  durationMs: number;
  detail?: string;
  data?: Record<string, unknown>;
}

/**
 * Legal state transitions. Enforced rather than documented: a ChangeSet that
 * jumps from `draft` to `committed` is a bug, and we want it to throw.
 */
const CHANGE_SET_TRANSITIONS: Record<ChangeSetStatus, ChangeSetStatus[]> = {
  draft: ['validated', 'failed'],
  validated: ['authorized', 'failed'],
  authorized: ['executing', 'failed'],
  executing: ['committed', 'rolled_back', 'failed'],
  committed: [],
  rolled_back: [],
  failed: ['draft'],
};

export const canTransition = (from: ChangeSetStatus, to: ChangeSetStatus): boolean =>
  CHANGE_SET_TRANSITIONS[from]?.includes(to) ?? false;

export interface TransitionResult {
  ok: boolean;
  changeSet: ChangeSet;
  error?: string;
}

export function transitionChangeSet(cs: ChangeSet, to: ChangeSetStatus, reason?: string): TransitionResult {
  if (!canTransition(cs.status, to)) {
    return {
      ok: false,
      changeSet: cs,
      error: `非法状态迁移：${cs.status} → ${to}`,
    };
  }
  const next: ChangeSet = {
    ...cs,
    status: to,
    updatedAt: new Date().toISOString(),
    rollbackReason: to === 'rolled_back' ? reason ?? cs.rollbackReason : cs.rollbackReason,
  };
  return { ok: true, changeSet: next };
}

/** Risk of the whole set is the risk of its riskiest reversible operation. */
export function aggregateRisk(ops: ChangeOperation[]): RiskLevel {
  const order: RiskLevel[] = ['low', 'medium', 'high', 'irreversible'];
  let idx = 0;
  for (const op of ops) idx = Math.max(idx, order.indexOf(op.risk));
  return order[idx] ?? 'low';
}

export const highestRiskNeedsApproval = (risk: RiskLevel): boolean =>
  risk === 'high' || risk === 'irreversible';

/** Whether the given policy lets this run without a human saying yes. */
export type AutonomyLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

export interface AutonomyPolicy {
  level: AutonomyLevel;
  /** Risk levels allowed to run without explicit approval. */
  autoAllowRisk: RiskLevel[];
  /** Hard stop on the number of edits in one change set. */
  maxOperations: number;
  /** Refuse if the project is not the one that was audited. */
  requireVersionMatch: boolean;
}

export const DEFAULT_POLICY: AutonomyPolicy = {
  // L2: 执行低风险可逆修改；高风险必须人点头。
  level: 'L2',
  autoAllowRisk: ['low'],
  maxOperations: 50,
  requireVersionMatch: true,
};

export interface PolicyCheck {
  ok: boolean;
  reasons: string[];
}

export function checkPolicy(
  ops: ChangeOperation[],
  risk: RiskLevel,
  policy: AutonomyPolicy,
  opts: { approved?: boolean } = {}
): PolicyCheck {
  const reasons: string[] = [];
  if (ops.length === 0) reasons.push('变更集为空');
  if (ops.length > policy.maxOperations) {
    reasons.push(`操作数 ${ops.length} 超过策略上限 ${policy.maxOperations}`);
  }
  const irreversible = ops.filter((o) => !o.reversible);
  if (irreversible.length && !opts.approved) {
    reasons.push(`${irreversible.length} 个操作不可逆，需要显式授权`);
  }
  if (highestRiskNeedsApproval(risk) && !opts.approved) {
    reasons.push(`风险等级 ${risk} 需要显式授权`);
  }
  if (!policy.autoAllowRisk.includes(risk) && !opts.approved) {
    reasons.push(`策略 ${policy.level} 不自动允许 ${risk} 风险`);
  }
  return { ok: reasons.length === 0, reasons };
}

export type AgentTaskType =
  | 'requirement'
  | 'system_design'
  | 'schematic'
  | 'pcb'
  | 'audit'
  | 'repair'
  | 'simulation'
  | 'manufacturing';

export type AgentTaskStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface AgentTask {
  id: string;
  projectId: string;
  type: AgentTaskType;
  status: AgentTaskStatus;
  inputRef: string;
  outputRef?: string;
  progress?: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * The top-level aggregate. Deliberately *not* a copy of the editor's data:
 * `boards` holds the captured geometry, everything else holds semantics that
 * the editor has no concept of.
 */
export interface EngineeringProject {
  id: string;
  name: string;
  description?: string;
  adapter: AdapterId;
  version: ProjectVersion;
  /** Raw adapter capture; kept verbatim so nothing is lost in translation. */
  nativeRef?: { adapter: AdapterId; payloadPath?: string };
  requirements?: Record<string, unknown>;
  architecture?: Record<string, unknown>;
  constraints: DesignConstraint[];
  changeSets: ChangeSet[];
  tasks: AgentTask[];
  createdAt: string;
  updatedAt: string;
}

export interface DesignConstraint {
  id: string;
  scope: 'board' | 'net' | 'component' | 'layer' | 'global';
  kind: 'electrical' | 'mechanical' | 'si' | 'dfm' | 'thermal' | 'user';
  statement: string;
  value?: number | string;
  unit?: string;
  origin: EvidenceSource;
  sourceRef?: string;
}

export const shortId = (prefix: string): string => {
  const rnd = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rnd}`;
};

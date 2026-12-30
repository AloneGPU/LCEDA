/**
 * The adapter boundary (V4.0 layer 5).
 *
 * Everything above this line talks to `EdaAdapter`; nothing above it may import
 * `lceda-pro`, spawn a CLI, or know that `globalIndex` exists. That is what
 * makes a second EDA (KiCad) possible later without rewriting the engines.
 *
 * Adapters are deliberately dumb: they capture, they apply, they report. They
 * do not decide whether a design is correct, and they do not retry silently.
 */
import type {
  AdapterCapabilities,
  AdapterId,
  ChangeOperation,
  EdaObjectRef,
} from '../domain/model';
import type { EdaProject } from '../types/eda';

// Re-exported so adapter implementations can import the whole boundary from
// one module without reaching into the domain layer themselves.
export type {
  AdapterCapabilities,
  AdapterId,
  ChangeOperation,
  EdaObjectRef,
} from '../domain/model';

export interface AdapterStatus {
  connected: boolean;
  adapter: AdapterId;
  adapterVersion: string;
  clientVersion?: string;
  mode?: string;
  sessionId?: string;
  error?: string;
}

export interface CaptureOptions {
  /** Prefer this document; otherwise the adapter picks the active board. */
  documentId?: string;
  /** Skip the official SVG/snapshot exports to make capture fast. */
  skipArtifacts?: boolean;
}

export interface CaptureResult {
  project: EdaProject;
  documentId?: string;
  /** Non-fatal gaps, e.g. polygons that cannot be serialised. */
  warnings: string[];
  durationMs: number;
}

export interface ApplyResult {
  rolledBack?: boolean;
  ok: boolean;
  applied: Array<Record<string, unknown>>;
  failed: Array<{ op: string; error: string }>;
  /** Fresh capture after the write, when the adapter can provide one. */
  project?: EdaProject;
  error?: string;
  durationMs: number;
}

export interface DrcViolation {
  ruleName?: string;
  errorType?: string;
  obj1?: string;
  obj1Type?: string;
  obj2?: string;
  obj2Type?: string;
  position?: { x: number; y: number };
  globalIndex?: string;
  [k: string]: unknown;
}

export interface DrcResult {
  ok: boolean;
  violations: DrcViolation[];
  raw?: unknown;
  error?: string;
  durationMs: number;
}

export interface LocateResult {
  ok: boolean;
  doc?: string | null;
  resolvedIds: string[];
  highlightedNets: string[];
  navigatedTo: { x: number; y: number } | null;
  selected: boolean;
  navigated: boolean;
  notes: string[];
  error?: string;
}

export interface ExportOptions {
  format: 'gerber' | 'bom' | 'pick-and-place' | 'native';
  layers?: string[];
}

export interface ExportResult {
  ok: boolean;
  format: string;
  files: Array<{ name: string; bytes: number }>;
  error?: string;
}

/**
 * Note on `applyChanges`: it takes domain `ChangeOperation`s, not adapter
 * scripts. Translating an operation into an editor call is the adapter's job,
 * and it must refuse operation kinds it has not implemented rather than
 * best-effort guessing.
 */
export interface EdaAdapter {
  readonly id: AdapterId;
  readonly version: string;

  connect(): Promise<AdapterStatus>;
  getCapabilities(): Promise<AdapterCapabilities>;

  captureProject(opts?: CaptureOptions): Promise<CaptureResult>;
  captureBoard(documentId: string): Promise<CaptureResult>;

  /** Resolve a domain ref to something the editor can select. */
  resolveRef(ref: EdaObjectRef): Promise<{ ok: boolean; nativeId?: string; error?: string }>;

  applyChanges(ops: ChangeOperation[]): Promise<ApplyResult>;

  runDRC(documentId?: string): Promise<DrcResult>;

  locate(request: { kind: string; designators?: string[]; nets?: string[]; documentId?: string }): Promise<LocateResult>;

  exportArtifacts(opts: ExportOptions): Promise<ExportResult>;

  /** Kinds this adapter can actually perform; used to reject unknown ops. */
  supportedOperations(): string[];

  /**
   * Undo the most recently committed change group. Used when a write succeeded
   * but post-write verification failed, i.e. the change was applied and has to
   * be taken back. Adapters that cannot do this leave it undefined and the
   * engine will report an unrecoverable state instead of pretending.
   */
  revertLastChange?(): Promise<{ ok: boolean; error?: string; detail?: Record<string, unknown> }>;
}

export interface AdapterRegistry {
  register(adapter: EdaAdapter): void;
  get(id: AdapterId): EdaAdapter | undefined;
  active(): EdaAdapter;
  list(): EdaAdapter[];
}

export function createRegistry(initial: EdaAdapter[] = []): AdapterRegistry {
  const map = new Map<AdapterId, EdaAdapter>();
  for (const a of initial) map.set(a.id, a);
  return {
    register(adapter) {
      map.set(adapter.id, adapter);
    },
    get(id) {
      return map.get(id);
    },
    active() {
      const first = map.values().next();
      if (first.done) throw new Error('没有注册任何 EDA 适配器');
      return first.value;
    },
    list() {
      return [...map.values()];
    },
  };
}

export class UnsupportedOperationError extends Error {
  readonly operation: string;
  readonly adapter: AdapterId;
  constructor(adapter: AdapterId, operation: string) {
    super(`适配器 ${adapter} 不支持操作 "${operation}"`);
    this.name = 'UnsupportedOperationError';
    this.operation = operation;
    this.adapter = adapter;
  }
}

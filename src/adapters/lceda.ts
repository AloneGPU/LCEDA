/**
 * 嘉立创 EDA 专业版适配器.
 *
 * This file is the only place allowed to know that the editor identifies
 * primitives by `globalIndex`, that polygons come back unsorted, or that a
 * document must be awaited after `openDocument`. Everything above it sees
 * `EdaProject` and `ChangeOperation`.
 *
 * Dependencies are injected rather than imported from `server.ts` so that the
 * execution engine can be unit-tested with a fake editor.
 */
import type {
  AdapterCapabilities,
  AdapterId,
  AdapterStatus,
  ApplyResult,
  CaptureOptions,
  CaptureResult,
  DrcResult,
  EdaObjectRef,
  LocateResult,
  ExportOptions,
  ExportResult,
  ChangeOperation,
} from './core';
import type { EdaAdapter } from './core';
import { UnsupportedOperationError } from './core';
import type { EdaProject } from '../types/eda';
import { LCEDA_ADAPTER_VERSION, getCapabilities as seedCapabilities } from '../domain/capabilities';

/** Minimal shape of the editor's invoke result, kept local to avoid a cycle. */
export interface InvokeOutcome {
  ok: boolean;
  value?: unknown;
  error?: { message?: string; code?: string };
  hint?: string;
}

export interface LcedaAdapterDeps {
  invokeScript: (
    script: string,
    opts?: { sessionId?: string; timeoutMs?: number; mutating?: boolean }
  ) => Promise<InvokeOutcome>;
  captureScript: string;
  buildProject: (raw: unknown, opts?: { projectName?: string }) => { project: EdaProject };
  buildEditScript: (ops: unknown[]) => string;
  buildLocateScript: (req: unknown, docUuid?: string) => string;
  discoverSession?: () => Promise<string | null>;
  /** Reader for the official CLI capability envelope. */
  cliInfo?: () => Promise<{ ok: boolean; clientVersion?: string; mode?: string; error?: string }>;
}

/** The directory of operations this adapter can really perform. */
const SUPPORTED = ['setTrackWidth', 'deletePours', 'createPour', 'rebuildPours'] as const;

const DRC_SCRIPT = `
const out = { ok: true, violations: [], err: null };
try {
  const res = await eda.pcb_Drc.checkDetailed();
  const list = (res && (res.violations || res.errors || res.result)) || [];
  out.violations = Array.isArray(list) ? list.slice(0, 500) : [];
} catch (e) { out.err = String(e && e.message ? e.message : e); }
return out;
`;

/**
 * Translate a domain operation into the editor's edit op. Throws on missing
 * fields: a `setTrackWidth` without a target net must never fall back to
 * "all nets".
 */
function toLiveEditOp(op: ChangeOperation): Record<string, unknown> {
  const after = (op.after ?? {}) as Record<string, unknown>;
  const before = (op.before ?? {}) as Record<string, unknown>;
  switch (op.kind) {
    case 'setTrackWidth': {
      const net = String(after.net ?? before.net ?? '');
      const toWidthMm = Number(after.toWidthMm);
      if (!net) throw new Error('setTrackWidth 缺少目标网络（拒绝默认作用于全部网络）');
      if (!Number.isFinite(toWidthMm) || toWidthMm <= 0) throw new Error('setTrackWidth 的目标线宽无效');
      const from = Number(before.fromWidthMm ?? after.fromWidthMm);
      return {
        kind: 'setTrackWidth',
        net,
        toWidthMm,
        ...(Number.isFinite(from) && from > 0 ? { fromWidthMm: from } : {}),
      };
    }
    case 'deletePours': {
      const net = after.net ? String(after.net) : undefined;
      if (!net && after.requireNet === true) throw new Error('deletePours 未指定网络，拒绝删除整板铺铜');
      return { kind: 'deletePours', ...(net ? { net } : {}) };
    }
    case 'createPour': {
      const net = String(after.net ?? '');
      if (!net) throw new Error('createPour 缺少目标网络');
      const layer = Number(after.layer);
      if (layer !== 1 && layer !== 2) throw new Error('createPour 的 layer 必须为 1（顶层）或 2（底层）');
      return {
        kind: 'createPour',
        net,
        layer,
        insetMm: Number.isFinite(Number(after.insetMm)) ? Number(after.insetMm) : undefined,
        priority: Number.isFinite(Number(after.priority)) ? Number(after.priority) : undefined,
      };
    }
    case 'rebuildPours':
      return { kind: 'rebuildPours' };
    default:
      throw new Error(`未实现的操作类型: ${op.kind}`);
  }
}

export class LcedaAdapter implements EdaAdapter {
  readonly id: AdapterId = 'lceda';
  readonly version = LCEDA_ADAPTER_VERSION;
  private deps: LcedaAdapterDeps;
  private lastClientVersion?: string;

  constructor(deps: LcedaAdapterDeps) {
    this.deps = deps;
  }

  async connect(): Promise<AdapterStatus> {
    let sessionId: string | undefined;
    let clientVersion: string | undefined;
    let mode: string | undefined;
    let error: string | undefined;
    try {
      if (this.deps.cliInfo) {
        const info = await this.deps.cliInfo();
        if (info.ok) {
          clientVersion = info.clientVersion;
          mode = info.mode;
        } else {
          error = info.error;
        }
      }
      if (this.deps.discoverSession) {
        sessionId = (await this.deps.discoverSession()) ?? undefined;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    this.lastClientVersion = clientVersion;
    return {
      connected: !error && Boolean(sessionId || clientVersion),
      adapter: this.id,
      adapterVersion: this.version,
      clientVersion,
      mode,
      sessionId,
      error,
    };
  }

  async getCapabilities(): Promise<AdapterCapabilities> {
    return seedCapabilities(this.id, this.lastClientVersion);
  }

  async captureProject(opts: CaptureOptions = {}): Promise<CaptureResult> {
    const t0 = Date.now();
    const invoked = await this.deps.invokeScript(this.deps.captureScript, {
      timeoutMs: opts.skipArtifacts ? 120_000 : 180_000,
      mutating: false,
    });
    if (!invoked.ok) {
      throw new Error(invoked.error?.message ?? '实时采集失败');
    }
    const raw = invoked.value as { warnings?: string[]; pcb?: { uuid?: string } };
    const built = this.deps.buildProject(raw);
    return {
      project: built.project,
      documentId: raw?.pcb?.uuid,
      warnings: raw?.warnings ?? [],
      durationMs: Date.now() - t0,
    };
  }

  async captureBoard(): Promise<CaptureResult> {
    // LCEDA captures the currently active document; selecting a board is
    // `captureBoard`'s caller's job (openDocument) rather than a flag here.
    return this.captureProject();
  }

  async resolveRef(ref: EdaObjectRef): Promise<{ ok: boolean; nativeId?: string; error?: string }> {
    if (ref.adapter !== this.id) {
      return { ok: false, error: `适配器不匹配: 期望 ${this.id}，收到 ${ref.adapter}` };
    }
    if (!ref.nativeId) return { ok: false, error: '缺少 nativeId' };
    return { ok: true, nativeId: ref.nativeId };
  }

  async applyChanges(ops: ChangeOperation[]): Promise<ApplyResult> {
    const t0 = Date.now();
    if (!ops.length) return { ok: false, applied: [], failed: [], error: '没有要执行的操作', durationMs: 0 };

    const liveOps: Record<string, unknown>[] = [];
    for (const op of ops) {
      if (!(SUPPORTED as readonly string[]).includes(op.kind)) {
        throw new UnsupportedOperationError(this.id, op.kind);
      }
      liveOps.push(toLiveEditOp(op));
    }

    const script = this.deps.buildEditScript(liveOps);
    const invoked = await this.deps.invokeScript(script, { timeoutMs: 180_000, mutating: true });
    const durationMs = Date.now() - t0;

    if (!invoked.ok) {
      return {
        ok: false,
        applied: [],
        failed: [{ op: 'invoke', error: invoked.error?.message ?? '执行失败' }],
        error: invoked.error?.message,
        durationMs,
      };
    }
    const value = (invoked.value ?? {}) as {
      committed?: boolean; rolledBack?: boolean;
      applied?: Array<Record<string, unknown>>;
      failed?: Array<{ op: string; error: string }>;
    };
    const applied = value.applied ?? [];
    const failed = [...(value.failed ?? [])];
    if (value.committed !== true || value.rolledBack) failed.push({op:'commit',error:value.rolledBack ? '事务已回滚' : '未确认提交'});
    return {
      ok: failed.length === 0 && applied.length === ops.length,
      rolledBack: value.rolledBack === true,
      applied: value.committed && !value.rolledBack ? applied : [],
      failed,
      durationMs,
      error: failed.length ? failed.map((f) => `${f.op}: ${f.error}`).join('; ') : undefined,
    };
  }

  async runDRC(): Promise<DrcResult> {
    const t0 = Date.now();
    const invoked = await this.deps.invokeScript(DRC_SCRIPT, { timeoutMs: 120_000, mutating: false });
    const durationMs = Date.now() - t0;
    if (!invoked.ok) {
      return { ok: false, violations: [], error: invoked.error?.message ?? 'DRC 执行失败', durationMs };
    }
    const v = (invoked.value ?? {}) as { violations?: unknown[]; err?: string | null };
    return {
      ok: !v.err,
      violations: Array.isArray(v.violations) ? (v.violations as DrcResult['violations']) : [],
      raw: v,
      error: v.err ?? undefined,
      durationMs,
    };
  }

  async locate(request: {
    kind: string;
    designators?: string[];
    nets?: string[];
    documentId?: string;
  }): Promise<LocateResult> {
    const script = this.deps.buildLocateScript(
      {
        kind: request.kind,
        designators: request.designators ?? [],
        nets: request.nets ?? [],
        select: true,
        navigate: true,
      },
      request.documentId
    );
    const invoked = await this.deps.invokeScript(script, { timeoutMs: 180_000, mutating: false });
    if (!invoked.ok) {
      return {
        ok: false,
        resolvedIds: [],
        highlightedNets: [],
        navigatedTo: null,
        selected: false,
        navigated: false,
        notes: [],
        error: invoked.error?.message ?? '定位失败',
      };
    }
    const v = (invoked.value ?? {}) as Partial<LocateResult>;
    return {
      ok: v.ok !== false,
      doc: v.doc ?? null,
      resolvedIds: v.resolvedIds ?? [],
      highlightedNets: v.highlightedNets ?? [],
      navigatedTo: v.navigatedTo ?? null,
      selected: Boolean(v.selected),
      navigated: Boolean(v.navigated),
      notes: v.notes ?? [],
      error: v.error,
    };
  }

  async exportArtifacts(opts: ExportOptions): Promise<ExportResult> {
    // Deliberately not faked: the export entry points exist, but layer
    // completeness and version binding have never been checked. Returning a
    // plausible file list here would be a lie.
    return {
      ok: false,
      format: opts.format,
      files: [],
      error: '导出能力尚未验证（未核对层完整性/版本绑定），暂不提供',
    };
  }

  async revertLastChange(): Promise<{ ok: boolean; error?: string; detail?: Record<string, unknown> }> {
    const invoked = await this.deps.invokeScript(
      `const r = await eda.pcb_Document.undoLastCommandGroup(); return { undone: r };`,
      { timeoutMs: 120_000, mutating: true }
    );
    if (!invoked.ok) return { ok: false, error: invoked.error?.message ?? '撤销失败' };
    const v = (invoked.value ?? {}) as { undone?: boolean };
    return { ok: v.undone === true, detail: v, error: v.undone === true ? undefined : '撤销未生效' };
  }

  supportedOperations(): string[] {
    return [...SUPPORTED];
  }
}

export function createLcedaAdapter(deps: LcedaAdapterDeps): LcedaAdapter {
  return new LcedaAdapter(deps);
}

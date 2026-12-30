import { isExcludedPcbSource } from '../src/lib/pcbSourcePolicy';
/**
 * M6 & M7 Server Routes for PCB-ML Training Center, Safe Shadow/Assist Inference,
 * Real CPU Job Orchestration, and Human-Approved Model Lifecycle (Approve / Rollback / Disable).
 *
 * Strictly isolated from `data/learned-patterns.json` (formal Rev.15 statistical library).
 * ML models NEVER have editor write permissions and NEVER bypass deterministic checks or official DRC.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Express, Request, Response } from 'express';
import { DATASET_RULE_VERSION } from '../src/lib/pcbDataset.ts';
import {
  rankCandidatesWithSafeFallback,
  verifyModelArtifactIntegrity,
  type MlRuntimeMode,
} from '../src/lib/pcbMlInference.ts';
import type { CandidateRecord } from '../src/lib/pcbCandidateEval.ts';
import type { EdaProject } from '../src/types/eda.ts';

export interface MlModelRegistryEntry {
  modelId: string;
  baseModelId?: string;
  versionTag?: string | null;
  modelType: 'linear' | 'tree' | 'mlp';
  runId: string;
  seed: number;
  artifactPath: string;
  fileSha256?: string;
  contentSha256?: string | null;
  artifactSha256: string;
  ruleVersion: string;
  datasetParserVersion: string;
  supportedBoardTypes: string[];
  evaluationTier: 'exploratory_small_sample' | 'release_candidate';
  knownLimitations: string[];
  trainTimeMs: number;
  tsParity: { checked: number; maxAbsDiff: number; passed: boolean };
  status: 'candidate' | 'approved' | 'rolled_back';
  createdAt: string;
  summaryMetrics: Record<string, number | null>;
}

export interface MlModelRegistry {
  activeModelId: string | null;
  runtimeMode: MlRuntimeMode;
  previousModelId: string | null;
  approvalHistory: Array<{
    at: string;
    action: 'approve' | 'rollback' | 'mode_change' | 'disable';
    modelId: string | null;
    previousModelId: string | null;
    mode: MlRuntimeMode;
    actor: string;
    note: string;
  }>;
  models: MlModelRegistryEntry[];
}

export interface MlJobRecord {
  jobId: string;
  kind: 'dataset' | 'candidates' | 'evaluate' | 'train' | 'compare';
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  params: Record<string, string>;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  pid: number | null;
  command: string;
  logs: string[];
  error: string | null;
}

const DEFAULT_ML_DIR = path.resolve(process.cwd(), '.cache/pcb-ml');
const FORMAL_LIB_PATH = path.resolve(process.cwd(), 'data/learned-patterns.json');

function isLocalhostWriteAllowed(req: Request): boolean {
  const remote = req.socket.remoteAddress ?? '';
  const host = req.get('host') ?? '';
  const origin = req.get('Origin');
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return false;
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return false;
  if (origin && origin !== `http://${host}`) return false;
  return true;
}

function safeReadJson<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function safeReadJsonl<T>(filePath: string, limit = 500): T[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit).map((l) => JSON.parse(l) as T);
  } catch {
    return [];
  }
}

export function getMlDir(customDir?: string): string {
  return customDir ? path.resolve(customDir) : DEFAULT_ML_DIR;
}

export function readMlRegistry(mlDir = DEFAULT_ML_DIR): MlModelRegistry {
  const regPath = path.join(mlDir, 'models', 'registry.json');
  const existing = safeReadJson<MlModelRegistry>(regPath);
  if (existing && Array.isArray(existing.models)) {
    return existing;
  }
  return {
    activeModelId: null,
    runtimeMode: 'off',
    previousModelId: null,
    approvalHistory: [],
    models: [],
  };
}

function writeMlRegistryAtomic(reg: MlModelRegistry, mlDir = DEFAULT_ML_DIR): void {
  const dir = path.join(mlDir, 'models');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'registry.json');
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2));
  fs.renameSync(tmp, target);
}

export function getActiveMlRuntimeSnapshot(mlDir = getMlDir(process.env.LCEDA_ML_DIR)) {
  const reg = readMlRegistry(mlDir);
  const activeEntry = reg.activeModelId
    ? reg.models.find((m) => m.modelId === reg.activeModelId) ?? null
    : null;
  return {
    runtimeMode: reg.runtimeMode,
    activeModelId: reg.activeModelId,
    activeModelType: activeEntry?.modelType ?? null,
    evaluationTier: activeEntry?.evaluationTier ?? null,
    supportedBoardTypes: activeEntry?.supportedBoardTypes ?? [],
    ruleVersion: activeEntry?.ruleVersion ?? null,
    formalLibraryProtected: true,
    r06AssistAllowed: activeEntry?.evaluationTier === 'release_candidate',
  };
}

export interface MlCanvasRankingTrace {
  runId: string;
  entryPoint: string;
  mode: MlRuntimeMode;
  intervened: boolean;
  appliedToOrder: boolean;
  modelId: string | null;
  evaluationTier: string | null;
  totalCandidates: number;
  uniqueCandidates: number;
  gatePassedCount: number;
  candidateIds: string[];
  rulesTopCandidateId: string | null;
  modelTopCandidateId: string | null;
  selectedCandidateId: string | null;
  selectionReason: string;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  inferenceMs: number;
  offlineOnly: boolean;
  officialDrcStatus: string;
}

export function evaluateActiveMlOnCandidates(opts: {
  runId: string;
  entryPoint: string;
  candidates: CandidateRecord[];
  boardLayers: number;
  ruleVersion?: string;
  snapshotHash?: string | null;
  overrideMode?: MlRuntimeMode;
  modelId?: string;
  mlDir?: string;
}): { ok: true; trace: MlCanvasRankingTrace; decision: ReturnType<typeof rankCandidatesWithSafeFallback> } | { ok: false; status: number; error: string } {
  const mlDir = getMlDir(opts.mlDir ?? process.env.LCEDA_ML_DIR);
  const reg = readMlRegistry(mlDir);
  const chosenModelId = opts.modelId ?? reg.activeModelId;
  const entry = chosenModelId ? reg.models.find((m) => m.modelId === chosenModelId) ?? null : null;

  if (opts.overrideMode === 'assist' && (reg.runtimeMode !== 'assist' || !reg.activeModelId)) {
    return {
      ok: false,
      status: 403,
      error: '模型尚未人工批准处于 assist 模式，禁止通过请求参数强制开启辅助决策',
    };
  }
  const effectiveMode: MlRuntimeMode =
    opts.overrideMode && ['off', 'shadow', 'assist'].includes(opts.overrideMode)
      ? opts.overrideMode
      : reg.runtimeMode;
  if (effectiveMode === 'assist' && entry?.evaluationTier !== 'release_candidate') {
    return {
      ok: false,
      status: 403,
      error: `R06 独立盲测尚未通过（当前层级 ${entry?.evaluationTier ?? '未批准'}），禁止执行 assist 辅助决策；仅允许 off 或 shadow 旁路评估`,
    };
  }

  let artifact = null;
  let integrityFailureReason: string | null = null;
  if (effectiveMode !== 'off' && entry) {
    const full = path.join(mlDir, entry.artifactPath);
    const integrity = verifyModelArtifactIntegrity(full, entry);
    if (integrity.valid && integrity.artifact) {
      artifact = integrity.artifact;
    } else {
      artifact = null;
      integrityFailureReason = integrity.reason ?? '模型完整性校验失败';
    }
  }

  const ruleVersion = String(opts.ruleVersion ?? DATASET_RULE_VERSION);
  const decision = rankCandidatesWithSafeFallback({
    mode: effectiveMode,
    artifact,
    candidates: opts.candidates,
    boardLayers: opts.boardLayers,
    ruleVersion,
    snapshotHash: opts.snapshotHash ?? null,
    timeoutMs: 50,
  });
  if (integrityFailureReason && decision.fallbackUsed) {
    decision.fallbackReason = `完整性校验失败已自动回退确定性规则：${integrityFailureReason}`;
  }

  const uniqueCands = opts.candidates.filter((c) => !c.duplicateOfCandidateId);
  const gatePassed = uniqueCands.filter((c) => c.hardGate.passed);
  const selectedId = decision.orderedCandidateIds[0] ?? null;
  const selectionReason =
    effectiveMode === 'off'
      ? '模型处于关闭状态(off)，零模型干预，沿用确定性规则首选'
      : decision.fallbackUsed
        ? `触发安全降级回退确定性规则：${decision.fallbackReason}`
        : effectiveMode === 'shadow'
          ? `旁路模式(shadow)仅记录模型评分（模型首选=${decision.modelTopCandidateId ?? '无'}），不改变确定性规则选择`
          : `辅助模式(assist)按已批准模型排序（模型首选=${decision.modelTopCandidateId ?? '无'}），仍须经确定性硬门控与人工复核`;

  if (effectiveMode === 'shadow' || effectiveMode === 'assist') {
    fs.mkdirSync(mlDir, { recursive: true });
    const logEntry = {
      at: new Date().toISOString(),
      runId: opts.runId,
      entryPoint: opts.entryPoint,
      mode: decision.mode,
      appliedToOrder: decision.appliedToOrder,
      modelId: decision.modelId,
      fallbackUsed: decision.fallbackUsed,
      fallbackReason: decision.fallbackReason,
      inferenceMs: decision.inferenceMs,
      rulesTopCandidateId: decision.rulesTopCandidateId,
      modelTopCandidateId: decision.modelTopCandidateId,
      disagreed: Boolean(
        decision.modelTopCandidateId &&
          decision.rulesTopCandidateId &&
          decision.modelTopCandidateId !== decision.rulesTopCandidateId
      ),
      binding: decision.binding,
    };
    fs.appendFileSync(path.join(mlDir, 'shadow-log.jsonl'), JSON.stringify(logEntry) + '\n');
  }

  return {
    ok: true,
    decision,
    trace: {
      runId: opts.runId,
      entryPoint: opts.entryPoint,
      mode: decision.mode,
      intervened: effectiveMode !== 'off' && !decision.fallbackUsed,
      appliedToOrder: decision.appliedToOrder,
      modelId: decision.modelId,
      evaluationTier: entry?.evaluationTier ?? null,
      totalCandidates: opts.candidates.length,
      uniqueCandidates: uniqueCands.length,
      gatePassedCount: gatePassed.length,
      candidateIds: gatePassed.map((c) => c.candidateId),
      rulesTopCandidateId: decision.rulesTopCandidateId,
      modelTopCandidateId: decision.modelTopCandidateId,
      selectedCandidateId: selectedId,
      selectionReason,
      fallbackUsed: decision.fallbackUsed,
      fallbackReason: decision.fallbackReason,
      inferenceMs: decision.inferenceMs,
      offlineOnly: true,
      officialDrcStatus: '未执行官方DRC（离线草稿候选，禁止视作实板通过）',
    },
  };
}

export function registerPcbMlRoutes(
  app: Express,
  getLiveSource: () => EdaProject | undefined,
  customMlDir?: string
) {
  const mlDir = getMlDir(customMlDir ?? process.env.LCEDA_ML_DIR);
  const jobs: MlJobRecord[] = [];
  let activeChild: { jobId: string; proc: ChildProcess } | null = null;

  const jobsFilePath = path.join(mlDir, 'jobs-history.json');
  const loadedHistory = safeReadJson<MlJobRecord[]>(jobsFilePath);
  if (Array.isArray(loadedHistory)) {
    for (const j of loadedHistory.slice(-30)) {
      jobs.push(j.status === 'running' ? { ...j, status: 'failed', error: '服务重启导致运行中断' } : j);
    }
  }
  const persistJobs = () => {
    fs.mkdirSync(mlDir, { recursive: true });
    fs.writeFileSync(jobsFilePath, JSON.stringify(jobs.slice(-40), null, 2));
  };

  // 1. Dataset overview & manifest rows (Tab 1: 数据集)
  app.get('/api/v1/pcb-ml/dataset', (_req: Request, res: Response) => {
    const original = safeReadJson<Record<string, unknown>>(path.join(mlDir, 'dataset-summary.json'));
    type SourceRow = { boardId: string; familyId: string; projectName?: string; split: string; supportStatus?: string };
    const manifest = safeReadJsonl<SourceRow>(path.join(mlDir, 'manifest.jsonl'), Infinity)
      .filter(row => !isExcludedPcbSource(row));
    const tasks = safeReadJsonl<SourceRow>(path.join(mlDir, 'tasks.jsonl'), Infinity)
      .filter(row => !isExcludedPcbSource(row));
    const tasksCount = tasks.length;
    const countBy = (labels: string[], values: (string | undefined)[]) =>
      Object.fromEntries(labels.map(label => [label, values.filter(v => v === label).length]));
    const splits = ['train', 'val', 'test_holdout', 'dev_regression'];
    const families = new Set(manifest.map(m => m.familyId));
    const summary = original && {
      parserVersion: original.parserVersion,
      priorsProvenance: original.priorsProvenance,
      formalLibraryUnchanged: original.formalLibraryUnchanged,
      formalLibrarySha256: original.formalLibrarySha256,
      totalInputs: manifest.length,
      totalTasks: tasksCount,
      uniqueFamilies: families.size,
      familyOverlapCount: [...families].filter(f =>
        new Set(manifest.filter(m => m.familyId === f && m.split !== 'excluded').map(m => m.split)).size > 1).length,
      supportCounts: countBy(['supported_2l','supported_ml','excluded'],manifest.map(m => m.supportStatus)),
      splitCounts: countBy([...splits,'excluded'],manifest.map(m => m.split)),
      canonicalBoardsForTasks: new Set(tasks.map(t => t.boardId)).size,
      tasksBySplit: countBy(splits,tasks.map(t => t.split)),
    };
    const formalLibSha256 = fs.existsSync(FORMAL_LIB_PATH)
      ? crypto.createHash('sha256').update(fs.readFileSync(FORMAL_LIB_PATH)).digest('hex')
      : null;
    const hasLocalSourcesConfig = fs.existsSync(path.join(mlDir, 'local-sources.json'));
    res.json({
      ok: true,
      mlDir,
      hasLocalSourcesConfig,
      formalLibSha256,
      summary,
      manifest,
      tasksCount,
    });
  });

  // 2. Runs & A/B/C comparison reports (Tab 3: 效果对比)
  app.get('/api/v1/pcb-ml/compare', (req: Request, res: Response) => {
    const runsRoot = path.join(mlDir, 'runs');
    const taskPath = path.join(mlDir, 'tasks.jsonl');
    const tasksSha256 = fs.existsSync(taskPath) ? crypto.createHash('sha256').update(fs.readFileSync(taskPath)).digest('hex') : null;
    const availableRuns = fs.existsSync(runsRoot)
      ? fs.readdirSync(runsRoot).filter(d => {
          // Aggregate reports cannot be corrected by hiding individual rows.
          const dir = path.join(runsRoot, d);
          if (!fs.statSync(dir).isDirectory()) return false;
          if (!tasksSha256 || safeReadJson<{tasksSha256?: string}>(path.join(dir,'run-summary.json'))?.tasksSha256 !== tasksSha256) return false;
          const rows = safeReadJsonl<{boardId: string; taskId: string}>(path.join(dir, 'outcomes.jsonl'), Infinity);
          return rows.length > 0 && !rows.some(isExcludedPcbSource);
        }).sort().reverse()
      : [];
    const requestedRun = typeof req.query.run === 'string' && req.query.run ? req.query.run : availableRuns[0] ?? null;
    if (!requestedRun || !availableRuns.includes(requestedRun)) {
      return res.json({
        ok: true,
        availableRuns,
        runId: null,
        runSummary: null,
        baselineEval: null,
        compareReport: null,
      });
    }
    const safeRun = path.basename(requestedRun);
    const runDir = path.join(runsRoot, safeRun);
    const runSummary = safeReadJson<Record<string, unknown>>(path.join(runDir, 'run-summary.json'));
    const baselineEval = safeReadJson<Record<string, unknown>>(path.join(runDir, 'baseline-eval-all.json'));
    const compareReport = safeReadJson<Record<string, unknown>>(path.join(runDir, 'compare-report.json'));
    res.json({
      ok: true,
      availableRuns,
      runId: safeRun,
      runSummary,
      baselineEval,
      compareReport,
    });
  });

  // 3. Model versions, approval history & shadow logs (Tab 4: 模型版本)
  app.get('/api/v1/pcb-ml/models', (_req: Request, res: Response) => {
    const registry = readMlRegistry(mlDir);
    const shadowLogs = safeReadJsonl<Record<string, unknown>>(path.join(mlDir, 'shadow-log.jsonl'), 100);
    const formalLibSha256 = fs.existsSync(FORMAL_LIB_PATH)
      ? crypto.createHash('sha256').update(fs.readFileSync(FORMAL_LIB_PATH)).digest('hex')
      : null;
    res.json({
      ok: true,
      registry,
      shadowLogs,
      formalLibSha256,
      currentRuleVersion: DATASET_RULE_VERSION,
    });
  });

  // Approve a candidate model explicitly (never auto-approved)
  app.post('/api/v1/pcb-ml/models/approve', (req: Request, res: Response) => {
    if (!isLocalhostWriteAllowed(req)) {
      return res.status(403).json({ ok: false, error: '仅允许本机工作台执行模型人工批准' });
    }
    const { modelId, mode = 'shadow', actor = 'local-engineer', note = '' } = (req.body ?? {}) as {
      modelId?: string;
      mode?: MlRuntimeMode;
      actor?: string;
      note?: string;
    };
    if (!modelId || !['shadow', 'assist'].includes(mode)) {
      return res.status(400).json({ ok: false, error: '需要指定有效 modelId 以及模式 shadow 或 assist' });
    }
    const reg = readMlRegistry(mlDir);
    const target = reg.models.find((m) => m.modelId === modelId);
    if (!target) {
      return res.status(404).json({ ok: false, error: `找不到候选模型 ${modelId}` });
    }
    if (mode === 'assist' && target.evaluationTier !== 'release_candidate') {
      return res.status(403).json({
        ok: false,
        error: `R06 独立盲测尚未通过（当前层级 ${target.evaluationTier}），禁止批准为 assist 辅助决策；仅允许批准 shadow 旁路评估`,
      });
    }
    const artifactFull = path.join(mlDir, target.artifactPath);
    const integrity = verifyModelArtifactIntegrity(artifactFull, target);
    if (!integrity.valid || !integrity.artifact) {
      return res.status(409).json({
        ok: false,
        error: `模型完整性核验未通过，拒绝批准：${integrity.reason}`,
        integrity: {
          actualFileSha256: integrity.actualFileSha256,
          expectedFileSha256: integrity.expectedFileSha256,
          embeddedContentSha256: integrity.embeddedContentSha256,
        },
      });
    }
    if (!target.tsParity?.passed) {
      return res.status(409).json({ ok: false, error: '模型未通过 Python/TS 数值一致性校验，禁止批准' });
    }
    if (target.ruleVersion !== DATASET_RULE_VERSION) {
      return res.status(409).json({
        ok: false,
        error: `规则版本不匹配（模型 ${target.ruleVersion} vs 当前 ${DATASET_RULE_VERSION}）`,
      });
    }
    const prev = reg.activeModelId;
    if (prev && prev !== modelId) reg.previousModelId = prev;
    reg.activeModelId = modelId;
    reg.runtimeMode = mode;
    target.status = 'approved';
    reg.approvalHistory.unshift({
      at: new Date().toISOString(),
      action: 'approve',
      modelId,
      previousModelId: prev,
      mode,
      actor: String(actor).slice(0, 64),
      note: String(note).slice(0, 240),
    });
    writeMlRegistryAtomic(reg, mlDir);
    res.json({ ok: true, registry: reg });
  });

  // Switch mode: off / shadow / assist
  app.post('/api/v1/pcb-ml/models/mode', (req: Request, res: Response) => {
    if (!isLocalhostWriteAllowed(req)) {
      return res.status(403).json({ ok: false, error: '仅允许本机工作台切换模型运行模式' });
    }
    const { mode, actor = 'local-engineer', note = '' } = (req.body ?? {}) as {
      mode?: MlRuntimeMode;
      actor?: string;
      note?: string;
    };
    if (!mode || !['off', 'shadow', 'assist'].includes(mode)) {
      return res.status(400).json({ ok: false, error: '模式必须为 off、shadow 或 assist' });
    }
    const reg = readMlRegistry(mlDir);
    if (mode !== 'off') {
      if (!reg.activeModelId) {
        return res.status(409).json({ ok: false, error: '尚未批准启用任何模型版本，无法切换至 shadow/assist' });
      }
      const activeEntry = reg.models.find((m) => m.modelId === reg.activeModelId);
      if (!activeEntry) {
        return res.status(409).json({ ok: false, error: `当前激活模型 ${reg.activeModelId} 不在注册表中` });
      }
      if (mode === 'assist' && activeEntry.evaluationTier !== 'release_candidate') {
        return res.status(403).json({
          ok: false,
          error: `R06 独立盲测尚未通过（当前层级 ${activeEntry.evaluationTier}），禁止切换至 assist 辅助决策`,
        });
      }
      const integrity = verifyModelArtifactIntegrity(path.join(mlDir, activeEntry.artifactPath), activeEntry);
      if (!integrity.valid) {
        return res.status(409).json({
          ok: false,
          error: `激活模型摘要校验失败，拒绝切换至 ${mode}：${integrity.reason}`,
        });
      }
      if (activeEntry.ruleVersion !== DATASET_RULE_VERSION) {
        return res.status(409).json({
          ok: false,
          error: `激活模型规则版本不匹配（${activeEntry.ruleVersion} vs ${DATASET_RULE_VERSION}）`,
        });
      }
    }
    reg.runtimeMode = mode;
    reg.approvalHistory.unshift({
      at: new Date().toISOString(),
      action: mode === 'off' ? 'disable' : 'mode_change',
      modelId: reg.activeModelId,
      previousModelId: reg.previousModelId,
      mode,
      actor: String(actor).slice(0, 64),
      note: String(note || (mode === 'off' ? '手动关闭模型，退回确定性规则' : `切换至 ${mode}`)).slice(0, 240),
    });
    writeMlRegistryAtomic(reg, mlDir);
    res.json({ ok: true, registry: reg });
  });

  // Rollback to previous approved version (or off)
  app.post('/api/v1/pcb-ml/models/rollback', (req: Request, res: Response) => {
    if (!isLocalhostWriteAllowed(req)) {
      return res.status(403).json({ ok: false, error: '仅允许本机工作台执行模型回退' });
    }
    const { actor = 'local-engineer', note = '人工回退上一版本' } = (req.body ?? {}) as {
      actor?: string;
      note?: string;
    };
    const reg = readMlRegistry(mlDir);
    const cur = reg.activeModelId;
    const targetPrev = reg.previousModelId;
    if (cur) {
      const curModel = reg.models.find((m) => m.modelId === cur);
      if (curModel) curModel.status = 'rolled_back';
    }
    let rollbackNote = String(note);
    let restoredModelId: string | null = null;
    if (targetPrev) {
      const prevEntry = reg.models.find((m) => m.modelId === targetPrev);
      if (prevEntry) {
        const integrity = verifyModelArtifactIntegrity(path.join(mlDir, prevEntry.artifactPath), prevEntry);
        if (integrity.valid && prevEntry.ruleVersion === DATASET_RULE_VERSION) {
          restoredModelId = targetPrev;
        } else {
          rollbackNote = `${rollbackNote}（上一版本 ${targetPrev} 完整性或规则版本核验失败：${integrity.reason ?? prevEntry.ruleVersion}，自动退回确定性规则 off）`;
        }
      } else {
        rollbackNote = `${rollbackNote}（上一版本 ${targetPrev} 不存在，自动退回确定性规则 off）`;
      }
    }
    reg.activeModelId = restoredModelId;
    reg.previousModelId = null;
    if (!reg.activeModelId) reg.runtimeMode = 'off';
    reg.approvalHistory.unshift({
      at: new Date().toISOString(),
      action: 'rollback',
      modelId: reg.activeModelId,
      previousModelId: cur,
      mode: reg.runtimeMode,
      actor: String(actor).slice(0, 64),
      note: rollbackNote.slice(0, 240),
    });
    writeMlRegistryAtomic(reg, mlDir);
    res.json({ ok: true, registry: reg });
  });

  // 4. Safe Shadow/Assist Candidate Ranking Endpoint (M6 — zero editor write, strict binding & fallback)
  app.post('/api/v1/pcb-ml/rank-candidates', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      runId?: string;
      entryPoint?: string;
      candidates?: CandidateRecord[];
      boardLayers?: number;
      ruleVersion?: string;
      snapshotHash?: string | null;
      overrideMode?: MlRuntimeMode;
      modelId?: string;
    };
    if (!Array.isArray(body.candidates) || body.candidates.length === 0) {
      return res.status(400).json({ ok: false, error: '需要提供非空 candidates 列表' });
    }
    const live = getLiveSource();
    const boardLayers = Number(body.boardLayers ?? live?.board?.layers ?? 2);
    const ruleVersion = String(body.ruleVersion ?? DATASET_RULE_VERSION);
    const evalOut = evaluateActiveMlOnCandidates({
      runId: String(body.runId || `rank_${Date.now()}`),
      entryPoint: String(body.entryPoint || 'api_rank_candidates'),
      candidates: body.candidates,
      boardLayers,
      ruleVersion,
      snapshotHash: body.snapshotHash ?? live?.capture?.pcbDocumentId ?? null,
      overrideMode: body.overrideMode,
      modelId: body.modelId,
      mlDir,
    });
    if (!evalOut.ok) {
      return res.status(evalOut.status).json({ ok: false, error: evalOut.error });
    }
    res.json({ ok: true, decision: evalOut.decision, trace: evalOut.trace });
  });

  // 5. Real CPU Experiment Jobs (Tab 2: 实验任务 — single concurrency, real logs, real cancel)
  app.get('/api/v1/pcb-ml/jobs', (_req: Request, res: Response) => {
    const mem = process.memoryUsage();
    res.json({
      ok: true,
      runningJobId: activeChild?.jobId ?? null,
      hostMetrics: {
        cpuCount: os.cpus().length,
        serverRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
        freeMemGb: Number((os.freemem() / (1024 ** 3)).toFixed(2)),
        totalMemGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
      },
      jobs: [...jobs].reverse().slice(0, 30),
    });
  });

  app.post('/api/v1/pcb-ml/jobs/start', (req: Request, res: Response) => {
    if (!isLocalhostWriteAllowed(req)) {
      return res.status(403).json({ ok: false, error: '仅允许本机工作台启动实验任务' });
    }
    if (activeChild) {
      return res.status(409).json({ ok: false, error: `已有任务 ${activeChild.jobId} 正在执行，CPU 实验限单并发` });
    }
    const { kind, runId = 'm4-baseline', model = 'all', seed = '42' } = (req.body ?? {}) as {
      kind?: MlJobRecord['kind'];
      runId?: string;
      model?: string;
      seed?: string;
    };
    const safeRunId = String(runId).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 48) || 'm4-baseline';
    const safeSeed = String(Math.max(0, Number.parseInt(String(seed), 10) || 42));
    const safeModel = ['all', 'linear', 'tree', 'mlp'].includes(String(model)) ? String(model) : 'all';

    let scriptArgs: string[] = [];
    if (kind === 'dataset') {
      const cfgPath = path.join(mlDir, 'local-sources.json');
      if (!fs.existsSync(cfgPath)) {
        return res.status(409).json({ ok: false, error: '缺少本机真实来源清单 .cache/pcb-ml/local-sources.json' });
      }
      scriptArgs = ['--import', 'tsx', 'scripts/pcb-ml/build-dataset.mjs', '--config', cfgPath, '--out', mlDir];
    } else if (kind === 'candidates') {
      scriptArgs = ['--import', 'tsx', 'scripts/pcb-ml/generate-candidates.mjs', '--run', safeRunId, '--seed', safeSeed];
    } else if (kind === 'evaluate') {
      scriptArgs = ['--import', 'tsx', 'scripts/pcb-ml/evaluate-policy.mjs', '--run', safeRunId, '--policy', 'all'];
    } else if (kind === 'train') {
      scriptArgs = ['--import', 'tsx', 'scripts/pcb-ml/train-cli.mjs', '--run', safeRunId, '--model', safeModel, '--seed', safeSeed];
    } else if (kind === 'compare') {
      scriptArgs = ['--import', 'tsx', 'scripts/pcb-ml/compare-cli.mjs', '--run', safeRunId];
    } else {
      return res.status(400).json({ ok: false, error: '不支持的任务类型' });
    }

    const jobId = `job_${kind}_${Date.now()}`;
    const job: MlJobRecord = {
      jobId,
      kind,
      status: 'running',
      params: { runId: safeRunId, model: safeModel, seed: safeSeed },
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      pid: null,
      command: `node ${scriptArgs.join(' ')}`,
      logs: [],
      error: null,
    };
    jobs.push(job);

    const proc = spawn(process.execPath, scriptArgs, {
      cwd: process.cwd(),
      windowsHide: true,
      env: { ...process.env, LCEDA_ISOLATE_PRIORS: '1', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
    });
    job.pid = proc.pid ?? null;
    activeChild = { jobId, proc };
    persistJobs();

    const pushLog = (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      job.logs.push(...lines);
      if (job.logs.length > 120) job.logs.splice(0, job.logs.length - 120);
    };
    proc.stdout.on('data', pushLog);
    proc.stderr.on('data', pushLog);
    proc.on('error', (err) => {
      job.status = 'failed';
      job.error = err.message;
      job.finishedAt = new Date().toISOString();
      if (activeChild?.jobId === jobId) activeChild = null;
      persistJobs();
    });
    proc.on('close', (code) => {
      if (job.status === 'running') {
        job.status = code === 0 ? 'completed' : 'failed';
        if (code !== 0) job.error = `退出码 ${code}`;
      }
      job.exitCode = code;
      job.finishedAt = new Date().toISOString();
      if (activeChild?.jobId === jobId) activeChild = null;
      persistJobs();
    });

    res.json({ ok: true, job });
  });

  app.post('/api/v1/pcb-ml/jobs/:jobId/cancel', (req: Request, res: Response) => {
    if (!isLocalhostWriteAllowed(req)) {
      return res.status(403).json({ ok: false, error: '仅允许本机工作台取消任务' });
    }
    const { jobId } = req.params;
    const job = jobs.find((j) => j.jobId === jobId);
    if (!job) return res.status(404).json({ ok: false, error: '找不到该任务' });
    if (!activeChild || activeChild.jobId !== jobId) {
      return res.status(409).json({ ok: false, error: '该任务未在运行中' });
    }
    job.status = 'cancelled';
    job.error = '用户手动取消';
    job.finishedAt = new Date().toISOString();
    try {
      activeChild.proc.kill('SIGTERM');
    } catch {
      // ignore kill race
    }
    activeChild = null;
    persistJobs();
    res.json({ ok: true, job });
  });
}

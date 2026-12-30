/**
 * Pure TypeScript Deterministic CPU Inference & Safe Fallback Layer for PCB-ML Models.
 *
 * - Executes exported JSON models (linear_pairwise, gbdt_binary, mlp_relu_binary) in <1ms with zero external deps.
 * - Enforces strict feature-schema, rule-version, board-layer, finite-number, and timeout guards.
 * - NEVER has editor write permissions. NEVER bypasses hard deterministic gate or official DRC.
 * - Supports `off / shadow / assist` modes (default: `off`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  PRE_DECISION_FEATURE_SCHEMA,
  scoreCandidateByDeterministicRules,
  type CandidateRecord,
  type PreDecisionFeatureMap,
} from './pcbCandidateEval';

export type MlRuntimeMode = 'off' | 'shadow' | 'assist';

export interface ExportedMlModelArtifact {
  modelId: string;
  modelType: 'linear' | 'tree' | 'mlp';
  runId: string;
  seed: number;
  createdAt: string;
  datasetParserVersion: string;
  ruleVersion: string;
  supportedBoardTypes: string[];
  featureOrder: string[];
  missingPolicy: string;
  codeDigest: string;
  contentSha256?: string;
  artifactSha256?: string;
  trainTimeMs: number;
  evaluationTier: 'exploratory_small_sample' | 'release_candidate';
  knownLimitations: string[];
  metrics: Record<string, unknown>;
  paritySamples?: Array<{ candidateId: string; features: number[]; pythonScore: number }>;
  weights:
    | {
        kind: 'linear_pairwise';
        scalerMean: number[];
        scalerStd: number[];
        coef: number[];
        intercept: number;
      }
    | {
        kind: 'gbdt_binary';
        learningRate: number;
        initRaw: number;
        scalerMean: number[];
        scalerStd: number[];
        trees: Array<{
          childrenLeft: number[];
          childrenRight: number[];
          feature: number[];
          threshold: number[];
          value: number[];
        }>;
      }
    | {
        kind: 'mlp_relu_binary';
        hiddenLayers: number[];
        scalerMean: number[];
        scalerStd: number[];
        layers: Array<{
          inDim: number;
          outDim: number;
          activation: 'relu' | 'sigmoid' | 'linear';
          weights: number[][];
          bias: number[];
        }>;
      };
}

export interface MlRankingDecision {
  mode: MlRuntimeMode;
  appliedToOrder: boolean;
  modelId: string | null;
  modelType: string | null;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  inferenceMs: number;
  binding: {
    boardLayers: number;
    ruleVersion: string;
    snapshotHash: string | null;
  };
  rulesTopCandidateId: string | null;
  modelTopCandidateId: string | null;
  orderedCandidateIds: string[];
  scoresByCandidateId: Record<string, number>;
}

const EXPECTED_FEATURE_ORDER = PRE_DECISION_FEATURE_SCHEMA.map((f) => f.name);

export interface ModelIntegrityCheckResult {
  valid: boolean;
  reason: string | null;
  actualFileSha256: string | null;
  expectedFileSha256: string | null;
  embeddedContentSha256: string | null;
  expectedContentSha256: string | null;
  artifact: ExportedMlModelArtifact | null;
}

export function loadMlModelArtifact(filePath: string): ExportedMlModelArtifact {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as ExportedMlModelArtifact;
}

/**
 * Strict R05 artifact integrity verification on disk bytes, embedded content digest, and version metadata.
 * Distinguishes `fileSha256` (exact on-disk UTF-8 bytes) from `contentSha256` (JSON without hash fields).
 * Rejects any legacy entry whose `artifactSha256` disagrees with disk bytes or embedded digest.
 */
export function verifyModelArtifactIntegrity(
  filePath: string,
  expected: {
    modelId?: string;
    baseModelId?: string;
    ruleVersion?: string;
    fileSha256?: string | null;
    contentSha256?: string | null;
    artifactSha256?: string | null;
  }
): ModelIntegrityCheckResult {
  const expectedFileSha = expected.fileSha256 ?? expected.artifactSha256 ?? null;
  const expectedContentSha = expected.contentSha256 ?? null;
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      reason: `模型文件缺失：${filePath}`,
      actualFileSha256: null,
      expectedFileSha256: expectedFileSha,
      embeddedContentSha256: null,
      expectedContentSha256: expectedContentSha,
      artifact: null,
    };
  }
  const rawBuf = fs.readFileSync(filePath);
  const actualFileSha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
  let artifact: ExportedMlModelArtifact;
  try {
    artifact = JSON.parse(rawBuf.toString('utf8')) as ExportedMlModelArtifact;
  } catch {
    return {
      valid: false,
      reason: '模型文件 JSON 解析失败或已损坏',
      actualFileSha256,
      expectedFileSha256: expectedFileSha,
      embeddedContentSha256: null,
      expectedContentSha256: expectedContentSha,
      artifact: null,
    };
  }
  const embeddedContentSha256 = artifact.contentSha256 ?? artifact.artifactSha256 ?? null;
  const expectedArtifactModelId = expected.baseModelId ?? expected.modelId;
  if (expectedArtifactModelId && artifact.modelId !== expectedArtifactModelId) {
    return {
      valid: false,
      reason: `模型标识不匹配（注册表 ${expectedArtifactModelId} vs 文件内 ${artifact.modelId}）`,
      actualFileSha256,
      expectedFileSha256: expectedFileSha,
      embeddedContentSha256,
      expectedContentSha256: expectedContentSha,
      artifact: null,
    };
  }
  if (expected.ruleVersion && artifact.ruleVersion !== expected.ruleVersion) {
    return {
      valid: false,
      reason: `规则版本不匹配（注册表 ${expected.ruleVersion} vs 文件内 ${artifact.ruleVersion}）`,
      actualFileSha256,
      expectedFileSha256: expectedFileSha,
      embeddedContentSha256,
      expectedContentSha256: expectedContentSha,
      artifact: null,
    };
  }
  if (!expectedFileSha) {
    return {
      valid: false,
      reason: '注册表缺少文件字节摘要（fileSha256/artifactSha256），拒绝加载',
      actualFileSha256,
      expectedFileSha256: null,
      embeddedContentSha256,
      expectedContentSha256: expectedContentSha,
      artifact: null,
    };
  }
  if (actualFileSha256 !== expectedFileSha) {
    return {
      valid: false,
      reason: `模型文件字节摘要不匹配（期望 ${expectedFileSha.slice(0, 12)}… vs 磁盘实测 ${actualFileSha256.slice(0, 12)}…）`,
      actualFileSha256,
      expectedFileSha256: expectedFileSha,
      embeddedContentSha256,
      expectedContentSha256: expectedContentSha,
      artifact: null,
    };
  }
  if (expectedContentSha && embeddedContentSha256 !== expectedContentSha) {
    return {
      valid: false,
      reason: `模型内容摘要不匹配（期望 ${expectedContentSha.slice(0, 12)}… vs 内嵌 ${String(embeddedContentSha256).slice(0, 12)}…）`,
      actualFileSha256,
      expectedFileSha256: expectedFileSha,
      embeddedContentSha256,
      expectedContentSha256: expectedContentSha,
      artifact: null,
    };
  }
  return {
    valid: true,
    reason: null,
    actualFileSha256,
    expectedFileSha256: expectedFileSha,
    embeddedContentSha256,
    expectedContentSha256: expectedContentSha,
    artifact,
  };
}

export function validateModelCompatibility(
  artifact: ExportedMlModelArtifact | null,
  context: { boardLayers: number; ruleVersion: string }
): { compatible: boolean; reason: string | null } {
  if (!artifact) return { compatible: false, reason: '模型文件未加载或缺失' };
  const boardTag = `${context.boardLayers}L`;
  if (!artifact.supportedBoardTypes?.includes(boardTag)) {
    return {
      compatible: false,
      reason: `板型不支持（当前 ${boardTag}，模型仅支持 ${(artifact.supportedBoardTypes ?? []).join('/')}）`,
    };
  }
  if (artifact.ruleVersion !== context.ruleVersion) {
    return {
      compatible: false,
      reason: `规则版本不兼容（当前 ${context.ruleVersion} vs 模型 ${artifact.ruleVersion}）`,
    };
  }
  if (
    !Array.isArray(artifact.featureOrder) ||
    artifact.featureOrder.length !== EXPECTED_FEATURE_ORDER.length ||
    artifact.featureOrder.some((name, idx) => name !== EXPECTED_FEATURE_ORDER[idx])
  ) {
    return { compatible: false, reason: '特征顺序或维度与当前提取器不兼容' };
  }
  if (!artifact.weights || !Array.isArray(artifact.weights.scalerMean) || !Array.isArray(artifact.weights.scalerStd)) {
    return { compatible: false, reason: '模型权重结构不完整' };
  }
  return { compatible: true, reason: null };
}

export function scoreFeatureVector(artifact: ExportedMlModelArtifact, rawVec: number[]): number {
  const w = artifact.weights;
  const n = w.scalerMean.length;
  if (rawVec.length !== n) throw new Error(`特征维度不匹配: ${rawVec.length} != ${n}`);

  const xs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(rawVec[i]) ? rawVec[i] : 0;
    const s = w.scalerStd[i] > 1e-12 ? w.scalerStd[i] : 1;
    xs[i] = (v - w.scalerMean[i]) / s;
  }

  if (w.kind === 'linear_pairwise') {
    let acc = w.intercept;
    for (let i = 0; i < n; i++) acc += xs[i] * w.coef[i];
    if (!Number.isFinite(acc)) throw new Error('线性模型输出非有限值');
    return acc;
  }

  if (w.kind === 'gbdt_binary') {
    let raw = w.initRaw;
    for (const tree of w.trees) {
      let node = 0;
      let guard = 0;
      while (tree.childrenLeft[node] !== -1) {
        if (++guard > 64) throw new Error('树模型深度异常');
        const fIdx = tree.feature[node];
        node = xs[fIdx] <= tree.threshold[node] ? tree.childrenLeft[node] : tree.childrenRight[node];
      }
      raw += w.learningRate * tree.value[node];
    }
    const clamped = Math.max(-30, Math.min(30, raw));
    const prob = 1 / (1 + Math.exp(-clamped));
    if (!Number.isFinite(prob)) throw new Error('树模型输出非有限值');
    return prob;
  }

  if (w.kind === 'mlp_relu_binary') {
    let h: number[] = Array.from(xs);
    for (const layer of w.layers) {
      const out = new Array<number>(layer.outDim);
      for (let j = 0; j < layer.outDim; j++) {
        let s = layer.bias[j];
        for (let i = 0; i < layer.inDim; i++) {
          s += h[i] * layer.weights[i][j];
        }
        if (layer.activation === 'relu') out[j] = s > 0 ? s : 0;
        else if (layer.activation === 'sigmoid') out[j] = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, s))));
        else out[j] = s;
      }
      h = out;
    }
    const score = h[0];
    if (!Number.isFinite(score)) throw new Error('MLP 模型输出非有限值');
    return score;
  }

  throw new Error('未知模型结构');
}

export function featureMapToVector(features: PreDecisionFeatureMap): number[] {
  return EXPECTED_FEATURE_ORDER.map((k) => {
    const v = features[k];
    return Number.isFinite(v) ? v : 0;
  });
}

/**
 * Ranks gate-valid candidates according to runtime mode (`off` | `shadow` | `assist`).
 * - `off`: deterministic rules only, model never invoked.
 * - `shadow`: invokes model and records `modelTopCandidateId`, but preserves deterministic rules ordering.
 * - `assist`: reorders verification priority by model score ONLY if model is valid, compatible, and within timeout;
 *   otherwise automatically falls back to deterministic rules with explicit `fallbackReason`.
 */
export function rankCandidatesWithSafeFallback(input: {
  mode: MlRuntimeMode;
  artifact: ExportedMlModelArtifact | null;
  candidates: CandidateRecord[];
  boardLayers: number;
  ruleVersion: string;
  snapshotHash?: string | null;
  timeoutMs?: number;
}): MlRankingDecision {
  const { mode, artifact, candidates, boardLayers, ruleVersion, snapshotHash = null, timeoutMs = 50 } = input;
  const gateValid = candidates.filter((c) => c.poolGroup === 'policy_bc' && !c.duplicateOfCandidateId && c.hardGate.passed);

  // Deterministic rules baseline order (S1_rules_default first, then geometric rule score)
  const rulesOrdered = [...gateValid].sort((a, b) => {
    if (a.strategyId === 'S1_rules_default' && b.strategyId !== 'S1_rules_default') return -1;
    if (b.strategyId === 'S1_rules_default' && a.strategyId !== 'S1_rules_default') return 1;
    return (
      scoreCandidateByDeterministicRules(b.preDecisionFeatures) -
        scoreCandidateByDeterministicRules(a.preDecisionFeatures) ||
      a.candidateId.localeCompare(b.candidateId)
    );
  });
  const rulesIds = rulesOrdered.map((c) => c.candidateId);
  const rulesTop = rulesIds[0] ?? null;

  if (mode === 'off') {
    return {
      mode,
      appliedToOrder: false,
      modelId: null,
      modelType: null,
      fallbackUsed: false,
      fallbackReason: null,
      inferenceMs: 0,
      binding: { boardLayers, ruleVersion, snapshotHash },
      rulesTopCandidateId: rulesTop,
      modelTopCandidateId: null,
      orderedCandidateIds: rulesIds,
      scoresByCandidateId: {},
    };
  }

  const compat = validateModelCompatibility(artifact, { boardLayers, ruleVersion });
  if (!compat.compatible || !artifact) {
    return {
      mode,
      appliedToOrder: false,
      modelId: artifact?.modelId ?? null,
      modelType: artifact?.modelType ?? null,
      fallbackUsed: true,
      fallbackReason: compat.reason ?? '模型不兼容',
      inferenceMs: 0,
      binding: { boardLayers, ruleVersion, snapshotHash },
      rulesTopCandidateId: rulesTop,
      modelTopCandidateId: null,
      orderedCandidateIds: rulesIds,
      scoresByCandidateId: {},
    };
  }

  const t0 = performance.now();
  const scoresByCandidateId: Record<string, number> = {};
  try {
    for (const c of gateValid) {
      if (performance.now() - t0 > timeoutMs) {
        throw new Error(`推理超过时限（>${timeoutMs}ms）`);
      }
      const vec = featureMapToVector(c.preDecisionFeatures);
      scoresByCandidateId[c.candidateId] = Number(scoreFeatureVector(artifact, vec).toFixed(8));
    }
  } catch (err) {
    return {
      mode,
      appliedToOrder: false,
      modelId: artifact.modelId,
      modelType: artifact.modelType,
      fallbackUsed: true,
      fallbackReason: err instanceof Error ? err.message : String(err),
      inferenceMs: Number((performance.now() - t0).toFixed(4)),
      binding: { boardLayers, ruleVersion, snapshotHash },
      rulesTopCandidateId: rulesTop,
      modelTopCandidateId: null,
      orderedCandidateIds: rulesIds,
      scoresByCandidateId: {},
    };
  }

  const inferenceMs = Number((performance.now() - t0).toFixed(4));
  const modelOrdered = [...gateValid]
    .sort(
      (a, b) =>
        (scoresByCandidateId[b.candidateId] ?? -1e9) - (scoresByCandidateId[a.candidateId] ?? -1e9) ||
        a.candidateId.localeCompare(b.candidateId)
    )
    .map((c) => c.candidateId);

  return {
    mode,
    appliedToOrder: mode === 'assist',
    modelId: artifact.modelId,
    modelType: artifact.modelType,
    fallbackUsed: false,
    fallbackReason: null,
    inferenceMs,
    binding: { boardLayers, ruleVersion, snapshotHash },
    rulesTopCandidateId: rulesTop,
    modelTopCandidateId: modelOrdered[0] ?? null,
    orderedCandidateIds: mode === 'assist' ? modelOrdered : rulesIds,
    scoresByCandidateId,
  };
}

export function verifyPythonTsParity(artifact: ExportedMlModelArtifact): {
  checked: number;
  maxAbsDiff: number;
  passed: boolean;
} {
  const samples = artifact.paritySamples ?? [];
  let maxAbsDiff = 0;
  for (const s of samples) {
    const tsScore = scoreFeatureVector(artifact, s.features);
    const diff = Math.abs(tsScore - s.pythonScore);
    if (diff > maxAbsDiff) maxAbsDiff = diff;
  }
  return {
    checked: samples.length,
    maxAbsDiff: Number(maxAbsDiff.toExponential(4)),
    passed: samples.length > 0 && maxAbsDiff < 1e-5,
  };
}

export function computeSnapshotDigest(data: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16);
}

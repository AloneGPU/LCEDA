// M5/R05 Reproducible CPU Training CLI wrapper (writes isolated version directories + verifies file/content SHA-256 + TS parity + atomic registry update).
// Usage: npm run pcb:train -- --run m4-baseline --model all|linear|tree|mlp [--seed 42] [--dataset .cache/pcb-ml] [--out-dir <dir>]
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadMlModelArtifact, verifyPythonTsParity } from '../../src/lib/pcbMlInference.ts';

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const runId = getArg('--run');
const model = getArg('--model') || 'all';
const seed = getArg('--seed') || '42';
const datasetDir = path.resolve(process.cwd(), getArg('--dataset') || '.cache/pcb-ml');
const outDir = getArg('--out-dir');
if (!runId) {
  console.error('错误：必须指定 --run <运行编号>');
  process.exit(2);
}

const pyScript = path.resolve(process.cwd(), 'scripts/pcb-ml/train_models.py');
const pyExe = fs.existsSync('C:/Python314/python.exe') ? 'C:/Python314/python.exe' : 'python';

const pyArgs = [pyScript, '--run', runId, '--model', model, '--dataset', datasetDir, '--seed', String(seed)];
if (outDir) pyArgs.push('--out-dir', path.resolve(process.cwd(), outDir));

const stdout = execFileSync(pyExe, pyArgs, {
  encoding: 'utf8',
  env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '1' },
  maxBuffer: 20 * 1024 * 1024,
});

const trainResult = JSON.parse(stdout);
const modelsDir = path.join(datasetDir, 'models');
fs.mkdirSync(modelsDir, { recursive: true });
const registryPath = path.join(modelsDir, 'registry.json');
const registry = fs.existsSync(registryPath)
  ? JSON.parse(fs.readFileSync(registryPath, 'utf8'))
  : {
      activeModelId: null,
      runtimeMode: 'off',
      previousModelId: null,
      approvalHistory: [],
      models: [],
    };

for (const item of trainResult.trained) {
  const actualFileSha256 = crypto.createHash('sha256').update(fs.readFileSync(item.artifactPath)).digest('hex');
  if (item.fileSha256 && actualFileSha256 !== item.fileSha256) {
    console.error(`错误：模型 ${item.modelId} 磁盘文件字节摘要不一致 (${actualFileSha256} != ${item.fileSha256})`);
    process.exit(1);
  }
  const artifact = loadMlModelArtifact(item.artifactPath);
  const parity = verifyPythonTsParity(artifact);
  item.tsParity = parity;
  if (!parity.passed) {
    console.error(`错误：模型 ${item.modelId} 的 Python/TS 推理数值一致性校验未通过 (maxAbsDiff=${parity.maxAbsDiff})`);
    process.exit(1);
  }
  // Never overwrite an existing registered model entry in place; assign unique versioned modelId if base id already exists
  let registeredModelId = item.modelId;
  if (registry.models.some((m) => m.modelId === registeredModelId)) {
    const suffix = item.versionTag ? item.versionTag.split('_').pop() : String(Date.now());
    registeredModelId = `${item.modelId}_${suffix}`;
  }
  const rec = {
    modelId: registeredModelId,
    baseModelId: item.modelId,
    versionTag: item.versionTag ?? null,
    modelType: item.modelType,
    runId,
    seed: Number(seed),
    artifactPath: path.relative(datasetDir, item.artifactPath).replace(/\\/g, '/'),
    fileSha256: actualFileSha256,
    contentSha256: item.contentSha256 ?? artifact.contentSha256 ?? null,
    artifactSha256: actualFileSha256,
    ruleVersion: artifact.ruleVersion,
    datasetParserVersion: artifact.datasetParserVersion,
    supportedBoardTypes: artifact.supportedBoardTypes,
    evaluationTier: item.evaluationTier,
    knownLimitations: artifact.knownLimitations,
    trainTimeMs: item.trainTimeMs,
    tsParity: parity,
    status: 'candidate', // Never auto-activates on training!
    createdAt: artifact.createdAt,
    summaryMetrics: {
      valTop1PassRate: item.val?.familyMacroTop1PassRate ?? null,
      valBestRankHitRate: item.val?.familyMacroBestRankHitRate ?? null,
      holdoutTop1PassRate: item.test_holdout?.familyMacroTop1PassRate ?? null,
      holdoutBestRankHitRate: item.test_holdout?.familyMacroBestRankHitRate ?? null,
      lofoTop1PassRate: item.lofoAggregate?.familyMacroTop1PassRate ?? null,
      lofoBestRankHitRate: item.lofoAggregate?.familyMacroBestRankHitRate ?? null,
    },
  };
  registry.models.push(rec);
  item.registeredModelId = registeredModelId;
}

const tmpReg = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
fs.writeFileSync(tmpReg, JSON.stringify(registry, null, 2) + '\n');
fs.renameSync(tmpReg, registryPath);
console.log(JSON.stringify(trainResult, null, 2));

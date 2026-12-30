import { taskFileHash } from './task-file-hash.mjs'
import { isExcludedPcbSource } from '../../src/lib/pcbSourcePolicy.ts'
// M4 Real-Board Candidate Generation & Full Local Verification CLI.
// Usage: npm run pcb:candidates -- --run m4-baseline [--dataset .cache/pcb-ml] [--seed 42]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { getActivePriorsProvenance, setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts';
import {
  CANDIDATE_ENGINE_VERSION,
  CANDIDATE_STRATEGIES,
  PRE_DECISION_FEATURE_SCHEMA,
  prepareBoardEvalContext,
  runTaskCandidateExperiment,
  VERIFIER_VERSION,
} from '../../src/lib/pcbCandidateEval.ts';

setPriorsIsolationMode(true);

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const runId = getArg('--run');
const datasetDir = path.resolve(process.cwd(), getArg('--dataset') || '.cache/pcb-ml');
const seed = Number(getArg('--seed') || 42);
if (!runId) {
  console.error('错误：必须指定 --run <运行编号>，例如 --run m4-baseline');
  process.exit(2);
}

const tasksPath = path.join(datasetDir, 'tasks.jsonl');
const manifestPath = path.join(datasetDir, 'manifest.jsonl');
if (!fs.existsSync(tasksPath) || !fs.existsSync(manifestPath)) {
  console.error(`错误：找不到数据集文件 ${tasksPath}，请先运行 npm run pcb:dataset`);
  process.exit(2);
}

const formalLibPath = path.resolve(process.cwd(), 'data/learned-patterns.json');
const formalLibHashBefore = fs.existsSync(formalLibPath)
  ? crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex')
  : null;

const tasksSha256 = taskFileHash(datasetDir);
const tasks = fs
  .readFileSync(tasksPath, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l)).filter(t => !isExcludedPcbSource(t));

const runDir = path.join(datasetDir, 'runs', runId);
fs.mkdirSync(runDir, { recursive: true });

const boardCtxCache = new Map();
const allCandidates = [];
const allOutcomes = [];
const tStart = performance.now();

for (let i = 0; i < tasks.length; i++) {
  const task = tasks[i];
  let ctx = boardCtxCache.get(task.boardId);
  if (!ctx) {
    const geomPath = path.join(datasetDir, 'boards', `${task.boardId}.geometry.json`);
    if (!fs.existsSync(geomPath)) {
      console.error(`错误：找不到板几何文件 ${geomPath}`);
      process.exit(2);
    }
    const geom = JSON.parse(fs.readFileSync(geomPath, 'utf8'));
    ctx = prepareBoardEvalContext(geom);
    boardCtxCache.set(task.boardId, ctx);
  }
  const { candidates, outcomes } = runTaskCandidateExperiment(runId, task, ctx, seed);
  allCandidates.push(...candidates);
  allOutcomes.push(...outcomes);
  if ((i + 1) % 10 === 0 || i === tasks.length - 1) {
    const elapsedSec = ((performance.now() - tStart) / 1000).toFixed(1);
    const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(0);
    console.error(`[pcb:candidates] ${i + 1}/${tasks.length} tasks done (${elapsedSec}s, RSS ${rssMb}MB)`);
  }
}

const totalWallMs = Number((performance.now() - tStart).toFixed(2));
const peakMemMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

// Write to both run directory and top-level datasetDir/candidates.jsonl + outcomes.jsonl (latest run pointer)
if (taskFileHash(datasetDir) !== tasksSha256) throw Error('任务清单在布线期间发生变化，停止保存');
const candText = allCandidates.map((c) => JSON.stringify(c)).join('\n') + '\n';
const outText = allOutcomes.map((o) => JSON.stringify(o)).join('\n') + '\n';
fs.writeFileSync(path.join(runDir, 'candidates.jsonl'), candText);
fs.writeFileSync(path.join(runDir, 'outcomes.jsonl'), outText);
fs.writeFileSync(path.join(datasetDir, 'candidates.jsonl'), candText);
fs.writeFileSync(path.join(datasetDir, 'outcomes.jsonl'), outText);

const formalLibHashAfter = fs.existsSync(formalLibPath)
  ? crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex')
  : null;

const bcCands = allCandidates.filter((c) => c.poolGroup === 'policy_bc');
const uniqueBcCands = bcCands.filter((c) => !c.duplicateOfCandidateId);
const uniqueBcOutcomes = allOutcomes.filter((o) =>
  uniqueBcCands.some((c) => c.candidateId === o.candidateId)
);

const runSummary = {
  tasksSha256,
  runId,
  seed,
  candidateEngineVersion: CANDIDATE_ENGINE_VERSION,
  verifierVersion: VERIFIER_VERSION,
  priorsProvenance: getActivePriorsProvenance(),
  formalLibraryUnchanged: formalLibHashBefore === formalLibHashAfter,
  strategiesCount: CANDIDATE_STRATEGIES.length,
  featureCount: PRE_DECISION_FEATURE_SCHEMA.length,
  totalTasks: tasks.length,
  totalCandidatesAllPools: allCandidates.length,
  policyBcRawCandidates: bcCands.length,
  policyBcUniqueCandidates: uniqueBcCands.length,
  policyBcDuplicateCandidates: bcCands.length - uniqueBcCands.length,
  policyBcRouterErrors: bcCands.filter((c) => c.status === 'router_error').length,
  policyBcEmptyOutputs: bcCands.filter((c) => c.status === 'empty_output').length,
  policyBcHardGatePassed: uniqueBcCands.filter((c) => c.hardGate.passed).length,
  policyBcFullVerifyPassed: uniqueBcOutcomes.filter((o) => o.passed).length,
  totalWallMs,
  peakRssMb: peakMemMb,
};

fs.writeFileSync(path.join(runDir, 'run-summary.json'), JSON.stringify(runSummary, null, 2));
console.log(JSON.stringify(runSummary, null, 2));

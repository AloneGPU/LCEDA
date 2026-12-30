// R01: Seal read-only baseline archive + reproduce 28x7 holdout candidates in an isolated copy.
// Strictly read-only on `.cache/pcb-ml/`, `data/learned-patterns.json`, and original `.epro` archives.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const ROOT = process.cwd();
const SRC_ML = path.join(ROOT, '.cache/pcb-ml');
const ARCHIVE_DIR = path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225');
const REPRO_DIR = path.join(ROOT, '.cache/pcb-ml-r01-repro');
const FORMAL_LIB = path.join(ROOT, 'data/learned-patterns.json');
const RUN_ID = 'r01-repro-28';

const EXPECTED_R00_HASHES = {
  'tasks.jsonl': 'D1D1C92605B43F00D351759B1FC32A87E37D7115D702E54EF577C7192098C992',
  'runs/m4-multilayer-v2/candidates.jsonl': 'B9FD3438AB9E35D6BFDA2C0B3C58472B66EAD9DCE32C11F72F1B54143160BC2B',
  'runs/m4-multilayer-v2/outcomes.jsonl': '6F418A104E2A4CB71FB6A56658EC87C072DFFD64B372170415166AE2ECD14B66',
};

const sha256File = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();

const t0 = performance.now();
const formalHashBefore = sha256File(FORMAL_LIB);

// 1. Verify R00 baseline fingerprints before touching anything
const origHashes = {};
for (const [rel, expected] of Object.entries(EXPECTED_R00_HASHES)) {
  const full = path.join(SRC_ML, rel);
  const actual = sha256File(full);
  origHashes[rel] = actual;
  assert.equal(actual, expected, `R00 baseline hash mismatch for ${rel}: expected ${expected}, got ${actual}`);
}

// 2. Seal read-only archive snapshot (never overwrites if already sealed; creates fresh if absent)
if (!fs.existsSync(path.join(ARCHIVE_DIR, 'sealed-manifest.json'))) {
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  const copyFileRel = (rel) => {
    const src = path.join(SRC_ML, rel);
    if (!fs.existsSync(src)) return;
    const dst = path.join(ARCHIVE_DIR, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  };
  for (const rel of [
    'local-sources.json',
    'manifest.jsonl',
    'tasks.jsonl',
    'reviews.jsonl',
    'dataset-summary.json',
    'shadow-log.jsonl',
    'jobs-history.json',
  ]) {
    copyFileRel(rel);
  }
  for (const sub of ['boards', 'models', 'runs/m4-multilayer-v2', 'runs/m4-baseline']) {
    const srcSub = path.join(SRC_ML, sub);
    if (!fs.existsSync(srcSub)) continue;
    for (const f of fs.readdirSync(srcSub)) {
      const full = path.join(srcSub, f);
      if (fs.statSync(full).isFile()) copyFileRel(path.join(sub, f));
    }
  }

  // Compute hashes of source code, original real inputs, archived files, and formal library
  const codeFiles = [
    'src/lib/pcbDataset.ts',
    'src/lib/pcbConnectivity.ts',
    'src/lib/pcbRouter.ts',
    'src/lib/pcbCandidateEval.ts',
    'src/lib/pcbMlInference.ts',
    'src/lib/edaAnalyzer.ts',
    'src/lib/netRoleResolver.ts',
    'scripts/pcb-ml/build-dataset.mjs',
    'scripts/pcb-ml/generate-candidates.mjs',
    'scripts/pcb-ml/evaluate-policy.mjs',
    'scripts/pcb-ml/train_models.py',
    'package.json',
  ];
  const codeHashes = {};
  for (const cf of codeFiles) {
    const full = path.join(ROOT, cf);
    if (fs.existsSync(full)) codeHashes[cf] = sha256File(full);
  }

  const localCfg = JSON.parse(fs.readFileSync(path.join(SRC_ML, 'local-sources.json'), 'utf8'));
  const rawInputHashes = {};
  for (const entry of localCfg.sources ?? []) {
    const p = path.isAbsolute(entry.sourcePath) ? entry.sourcePath : path.join(ROOT, entry.sourcePath);
    rawInputHashes[entry.sourcePath] = {
      exists: fs.existsSync(p),
      authorizationScope: entry.authorizationScope,
      sha256: fs.existsSync(p) ? sha256File(p) : null,
      bytes: fs.existsSync(p) ? fs.statSync(p).size : null,
    };
  }

  const modelHashes = {};
  const modelsDir = path.join(ARCHIVE_DIR, 'models');
  if (fs.existsSync(modelsDir)) {
    for (const f of fs.readdirSync(modelsDir).sort()) {
      modelHashes[f] = sha256File(path.join(modelsDir, f));
    }
  }

  const sealedManifest = {
    sealedAt: new Date().toISOString(),
    environment: {
      os: `${os.platform()} ${os.release()} ${os.arch()}`,
      cpuCount: os.cpus().length,
      totalMemGiB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
      node: process.version,
    },
    formalLibraryPath: 'data/learned-patterns.json',
    formalLibrarySha256: formalHashBefore,
    r00VerifiedHashes: origHashes,
    codeHashes,
    modelHashes,
    rawInputHashes,
  };
  fs.writeFileSync(path.join(ARCHIVE_DIR, 'sealed-manifest.json'), JSON.stringify(sealedManifest, null, 2));
}

// 3. Build isolated writable copy for ONLY the 28 test_holdout tasks (never mutating `.cache/pcb-ml`)
fs.rmSync(REPRO_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(REPRO_DIR, 'boards'), { recursive: true });
const allTasks = fs
  .readFileSync(path.join(ARCHIVE_DIR, 'tasks.jsonl'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const holdoutTasks = allTasks.filter((t) => t.split === 'test_holdout');
assert.equal(holdoutTasks.length, 28, `Expected 28 test_holdout tasks, got ${holdoutTasks.length}`);

fs.copyFileSync(path.join(ARCHIVE_DIR, 'manifest.jsonl'), path.join(REPRO_DIR, 'manifest.jsonl'));
fs.writeFileSync(path.join(REPRO_DIR, 'tasks.jsonl'), holdoutTasks.map((t) => JSON.stringify(t)).join('\n') + '\n');
const holdoutBoardIds = [...new Set(holdoutTasks.map((t) => t.boardId))];
for (const bid of holdoutBoardIds) {
  fs.copyFileSync(
    path.join(ARCHIVE_DIR, 'boards', `${bid}.geometry.json`),
    path.join(REPRO_DIR, 'boards', `${bid}.geometry.json`)
  );
}

// 4. Reproduce 28x7 candidates in the isolated copy via the exact official generator CLI
console.error(`[R01] Running isolated reproduction of ${holdoutTasks.length} holdout tasks (28x7=196 candidates)...`);
const genT0 = performance.now();
const genOut = execFileSync(
  process.execPath,
  ['--import', 'tsx', 'scripts/pcb-ml/generate-candidates.mjs', '--dataset', REPRO_DIR, '--run', RUN_ID, '--seed', '42'],
  {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, LCEDA_ISOLATE_PRIORS: '1' },
    maxBuffer: 20 * 1024 * 1024,
  }
);
const genDurationMs = Number((performance.now() - genT0).toFixed(1));
const reproSummary = JSON.parse(genOut);

// 5. Pairwise diff by (taskId, candidateId) against archived m4-multilayer-v2
const loadMap = (fp) => {
  const m = new Map();
  for (const line of fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line);
    if (row.split !== 'test_holdout') continue;
    m.set(`${row.taskId}::${row.candidateId}`, row);
  }
  return m;
};

const oldCands = loadMap(path.join(ARCHIVE_DIR, 'runs/m4-multilayer-v2/candidates.jsonl'));
const newCands = loadMap(path.join(REPRO_DIR, 'runs', RUN_ID, 'candidates.jsonl'));
const oldOuts = loadMap(path.join(ARCHIVE_DIR, 'runs/m4-multilayer-v2/outcomes.jsonl'));
const newOuts = loadMap(path.join(REPRO_DIR, 'runs', RUN_ID, 'outcomes.jsonl'));

assert.equal(oldCands.size, 196, `Expected 196 archived holdout candidates, got ${oldCands.size}`);
assert.equal(newCands.size, 196, `Expected 196 reproduced holdout candidates, got ${newCands.size}`);
assert.equal(oldOuts.size, 196);
assert.equal(newOuts.size, 196);

const candDiffs = [];
for (const [k, oc] of oldCands) {
  const nc = newCands.get(k);
  if (!nc) {
    candDiffs.push({ key: k, field: 'missing_in_repro' });
    continue;
  }
  for (const field of ['status', 'duplicateOfCandidateId', 'geometryHash']) {
    if (oc[field] !== nc[field]) candDiffs.push({ key: k, field, old: oc[field], new: nc[field] });
  }
  if (JSON.stringify(oc.hardGate) !== JSON.stringify(nc.hardGate)) {
    candDiffs.push({ key: k, field: 'hardGate', old: oc.hardGate, new: nc.hardGate });
  }
  if (JSON.stringify(oc.preDecisionFeatures) !== JSON.stringify(nc.preDecisionFeatures)) {
    candDiffs.push({ key: k, field: 'preDecisionFeatures' });
  }
}

const outDiffs = [];
for (const [k, oo] of oldOuts) {
  const no = newOuts.get(k);
  if (!no) {
    outDiffs.push({ key: k, field: 'missing_in_repro' });
    continue;
  }
  for (const field of [
    'verifierVersion',
    'complete',
    'gatePassed',
    'targetOpenConnections',
    'newForeignOpens',
    'hardErrorsDelta',
    'warningsDelta',
    'passed',
    'failureReason',
    'outcomeRank',
  ]) {
    if (oo[field] !== no[field]) outDiffs.push({ key: k, field, old: oo[field], new: no[field] });
  }
  if (JSON.stringify(oo.qualityKey) !== JSON.stringify(no.qualityKey)) {
    outDiffs.push({ key: k, field: 'qualityKey', old: oo.qualityKey, new: no.qualityKey });
  }
}

// Verify original `.cache/pcb-ml` and formal library are 100% untouched after run
const postHashes = {};
for (const [rel, expected] of Object.entries(EXPECTED_R00_HASHES)) {
  const actual = sha256File(path.join(SRC_ML, rel));
  postHashes[rel] = actual;
  assert.equal(actual, expected, `Original .cache/pcb-ml/${rel} was modified!`);
}
const formalHashAfter = sha256File(FORMAL_LIB);
assert.equal(formalHashAfter, formalHashBefore, 'Formal library was modified!');

const report = {
  taskId: 'R01',
  completedAt: new Date().toISOString(),
  totalWallMs: Number((performance.now() - t0).toFixed(1)),
  reproGenDurationMs: genDurationMs,
  archiveDir: '.cache/pcb-ml-r01-archive-20261225',
  reproDir: '.cache/pcb-ml-r01-repro',
  reproRunId: RUN_ID,
  candidateEngineVersion: reproSummary.candidateEngineVersion,
  verifierVersion: reproSummary.verifierVersion,
  priorsProvenance: reproSummary.priorsProvenance,
  originalCacheUnchanged: true,
  formalLibraryUnchanged: formalHashAfter === formalHashBefore,
  formalLibrarySha256: formalHashAfter,
  holdoutBoards: holdoutBoardIds,
  holdoutTaskCount: holdoutTasks.length,
  comparedCandidatePairs: oldCands.size,
  candidateDiffCount: candDiffs.length,
  outcomeDiffCount: outDiffs.length,
  exactReproPassed: candDiffs.length === 0 && outDiffs.length === 0,
  candidateDiffs: candDiffs.slice(0, 20),
  outcomeDiffs: outDiffs.slice(0, 20),
  reproSummary,
};

fs.writeFileSync(path.join(ARCHIVE_DIR, 'r01-repro-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!report.exactReproPassed) process.exit(1);

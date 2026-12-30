import { isExcludedPcbSource } from '../../src/lib/pcbSourcePolicy.ts'
// Read-only M3 real PCB dataset exporter.
// Usage: npm run pcb:dataset -- --config .cache/pcb-ml/local-sources.json [--out .cache/pcb-ml]
// Fails explicitly if config or input files are missing; never synthesizes fake samples.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setPriorsIsolationMode, getActivePriorsProvenance } from '../../src/lib/learnedPriorsRuntime.ts';
import {
  assignDesignFamiliesAndSplits,
  compareEproWithSnapshot,
  DATASET_PARSER_VERSION,
  extractLocalRoutingTasks,
  parseEproToGeometry,
  parseSnapshotToGeometry,
} from '../../src/lib/pcbDataset.ts';

setPriorsIsolationMode(true);

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const configPath = getArg('--config');
const outDir = path.resolve(process.cwd(), getArg('--out') || '.cache/pcb-ml');
if (!configPath) {
  console.error('错误：必须通过 --config <本机清单.json> 指定真实工程来源清单，禁止使用虚构或默认样本。');
  process.exit(2);
}
if (!fs.existsSync(configPath)) {
  console.error(`错误：找不到本机清单文件 ${configPath}`);
  process.exit(2);
}

const formalLibPath = path.resolve(process.cwd(), 'data/learned-patterns.json');
const formalLibHashBefore = fs.existsSync(formalLibPath)
  ? crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex')
  : null;

const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
if (!Array.isArray(cfg.sources) || cfg.sources.length === 0) {
  console.error('错误：清单中 sources 为空');
  process.exit(2);
}

const parsedItems = [];
const missingSources = [];
const blockedPaths = new Set();
for (const pair of cfg.sameBoardPairs ?? []) {
  if (isExcludedPcbSource({fileName: pair.eproPath}) || isExcludedPcbSource({fileName: pair.snapshotPath})) {
    blockedPaths.add(path.resolve(pair.eproPath));
    blockedPaths.add(path.resolve(pair.snapshotPath));
  }
}
for (const entry of cfg.sources) {
  if (entry.sourcePath && (blockedPaths.has(path.resolve(entry.sourcePath)) || isExcludedPcbSource({fileName: entry.sourcePath}))) continue;
  if (!entry.sourcePath || !fs.existsSync(entry.sourcePath)) {
    missingSources.push(entry);
    continue;
  }
  const parsed =
    entry.sourceKind === 'epro'
      ? await parseEproToGeometry(entry.sourcePath)
      : parseSnapshotToGeometry(entry.sourcePath);
  if (isExcludedPcbSource(parsed.manifestDraft) || (parsed.geometry && isExcludedPcbSource(parsed.geometry))) continue;
  parsedItems.push({ ...parsed, sourceEntry: entry });
}

if (parsedItems.length === 0) {
  console.error('错误：清单中没有任何可读的真实输入文件');
  process.exit(2);
}

// Sort deterministically by sourceHash so output order is 100% repeatable
parsedItems.sort((a, b) => a.manifestDraft.sourceHash.localeCompare(b.manifestDraft.sourceHash));

const { manifestRows, familySplitMap } = assignDesignFamiliesAndSplits(
  parsedItems.map((it) => ({ draft: it.manifestDraft, geometry: it.geometry, sourceEntry: it.sourceEntry }))
);

// Check alignment for any configured same-board pairs
const alignmentReports = [];
for (const pair of cfg.sameBoardPairs ?? []) {
  const eItem = parsedItems.find((it) => path.resolve(it.sourceEntry.sourcePath) === path.resolve(pair.eproPath));
  const sItem = parsedItems.find((it) => path.resolve(it.sourceEntry.sourcePath) === path.resolve(pair.snapshotPath));
  if (eItem?.geometry && sItem?.geometry) {
    alignmentReports.push(compareEproWithSnapshot(eItem.geometry, sItem.geometry));
  }
}

// Extract reproducible local routing tasks (deduplicating identical family boards by picking canonical board per family)
const allTasks = [];
const canonicalBoardByFamily = new Map();
for (let i = 0; i < manifestRows.length; i++) {
  const row = manifestRows[i];
  const geom = parsedItems[i].geometry;
  if ((row.supportStatus !== 'supported_2l' && row.supportStatus !== 'supported_ml') || !geom) continue;
  const existing = canonicalBoardByFamily.get(row.familyId);
  // Prefer live_snapshot over epro if same family (snapshot has schematic pin names for M1 USB/crystal resolution), else more tracks
  const score = (r) => (r.sourceKind === 'live_snapshot' ? 1_000_000 : 0) + r.trackCount;
  if (!existing || score(row) > score(existing.row)) {
    canonicalBoardByFamily.set(row.familyId, { row, geom });
  }
}

for (const { row, geom } of [...canonicalBoardByFamily.values()].sort((a, b) => a.row.boardId.localeCompare(b.row.boardId))) {
  allTasks.push(...extractLocalRoutingTasks(row, geom));
}

// Verify zero family overlap across splits
const familiesBySplit = new Map();
for (const row of manifestRows) {
  if (row.split === 'excluded') continue;
  const set = familiesBySplit.get(row.split) ?? new Set();
  set.add(row.familyId);
  familiesBySplit.set(row.split, set);
}
const splitNames = [...familiesBySplit.keys()];
let familyOverlapCount = 0;
for (let i = 0; i < splitNames.length; i++) {
  for (let j = i + 1; j < splitNames.length; j++) {
    for (const f of familiesBySplit.get(splitNames[i])) {
      if (familiesBySplit.get(splitNames[j]).has(f)) familyOverlapCount++;
    }
  }
}

// Write deterministic JSONL & board geometry files
const boardsDir = path.join(outDir, 'boards');
fs.mkdirSync(boardsDir, { recursive: true });
for (let i = 0; i < manifestRows.length; i++) {
  const geom = parsedItems[i].geometry;
  if (geom) {
    fs.writeFileSync(path.join(boardsDir, `${geom.boardId}.geometry.json`), JSON.stringify(geom, null, 2));
  }
}

fs.writeFileSync(
  path.join(outDir, 'manifest.jsonl'),
  manifestRows.map((r) => JSON.stringify(r)).join('\n') + '\n'
);
fs.writeFileSync(
  path.join(outDir, 'tasks.jsonl'),
  allTasks.map((t) => JSON.stringify(t)).join('\n') + (allTasks.length ? '\n' : '')
);
// reviews.jsonl: empty unless real review records exist (never fabricate fake reviews)
if (!fs.existsSync(path.join(outDir, 'reviews.jsonl'))) {
  fs.writeFileSync(path.join(outDir, 'reviews.jsonl'), '');
}

const formalLibHashAfter = fs.existsSync(formalLibPath)
  ? crypto.createHash('sha256').update(fs.readFileSync(formalLibPath)).digest('hex')
  : null;

const summary = {
  parserVersion: DATASET_PARSER_VERSION,
  priorsProvenance: getActivePriorsProvenance(),
  formalLibraryUnchanged: formalLibHashBefore === formalLibHashAfter,
  formalLibrarySha256: formalLibHashAfter,
  totalInputs: manifestRows.length,
  missingSourcePaths: missingSources.map((m) => m.sourcePath),
  supportCounts: {
    supported_2l: manifestRows.filter((r) => r.supportStatus === 'supported_2l').length,
    supported_ml: manifestRows.filter((r) => r.supportStatus === 'supported_ml').length,
    excluded: manifestRows.filter((r) => r.supportStatus === 'excluded').length,
  },
  splitCounts: {
    dev_regression: manifestRows.filter((r) => r.split === 'dev_regression').length,
    train: manifestRows.filter((r) => r.split === 'train').length,
    val: manifestRows.filter((r) => r.split === 'val').length,
    test_holdout: manifestRows.filter((r) => r.split === 'test_holdout').length,
    excluded: manifestRows.filter((r) => r.split === 'excluded').length,
  },
  uniqueFamilies: Object.keys(familySplitMap).length,
  familySplitMap,
  familyOverlapCount,
  canonicalBoardsForTasks: canonicalBoardByFamily.size,
  totalTasks: allTasks.length,
  tasksBySplit: {
    dev_regression: allTasks.filter((t) => t.split === 'dev_regression').length,
    train: allTasks.filter((t) => t.split === 'train').length,
    val: allTasks.filter((t) => t.split === 'val').length,
    test_holdout: allTasks.filter((t) => t.split === 'test_holdout').length,
  },
  sameBoardAlignments: alignmentReports,
  canonicalBoardIds: [...canonicalBoardByFamily.values()].map(item => item.row.boardId),
};

fs.writeFileSync(path.join(outDir, 'dataset-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));

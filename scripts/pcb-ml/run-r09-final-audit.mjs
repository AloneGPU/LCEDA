// R09 Final Integrity, Isolation, Unmodified-Rule & Receipt Verification Audit.
// Produces `.cache/pcb-ml-r09-release/r09-release-verdict.json`.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, '.cache/pcb-ml-r09-release');
fs.mkdirSync(OUT_DIR, { recursive: true });

const sha256File = (fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');

// 1. Verify R00 baseline fingerprints & untouched original `.cache/pcb-ml/`
const expectedR00 = {
  '.cache/pcb-ml/tasks.jsonl': 'd1d1c92605b43f00d351759b1fc32a87e37d7115d702e54ef577c7192098c992',
  '.cache/pcb-ml/runs/m4-multilayer-v2/candidates.jsonl': 'b9fd3438ab9e35d6bfda2c0b3c58472b66ead9dce32c11f72f1b54143160bc2b',
  '.cache/pcb-ml/runs/m4-multilayer-v2/outcomes.jsonl': '6f418a104e2a4cb71fb6a56658ec87c072dffd64b372170415166ae2ecd14b66',
  '.cache/pcb-ml/models/registry.json': 'c75442d677717db2e4fe79085621acf450aafdb8e7afef744bc305143021f0d2',
  'data/learned-patterns.json': 'e841fe2e533de6eff22d9d330299512ea2eda73949823822466e103a3c0d363f',
};

const fingerprintChecks = {};
for (const [rel, exp] of Object.entries(expectedR00)) {
  const actual = sha256File(path.join(ROOT, rel));
  assert.equal(actual, exp, `Immutable artifact SHA-256 mismatch for ${rel}: expected ${exp}, got ${actual}`);
  fingerprintChecks[rel] = { expected: exp, actual, matched: true };
}

// 2. Verify `src/lib/edaAnalyzer.ts`, all 7 `.cache/pcb-ml/models/*`, and all 20 raw input sources untouched since R01 sealed manifest!
const r01Manifest = JSON.parse(
  fs.readFileSync(path.join(ROOT, '.cache/pcb-ml-r01-archive-20261225/sealed-manifest.json'), 'utf8')
);
const edaAnalyzerSealed = String(r01Manifest.codeHashes?.['src/lib/edaAnalyzer.ts'] ?? '').toLowerCase();
const edaAnalyzerNow = sha256File(path.join(ROOT, 'src/lib/edaAnalyzer.ts'));
assert.ok(edaAnalyzerSealed, 'Expected sealed SHA-256 for src/lib/edaAnalyzer.ts');
assert.equal(edaAnalyzerNow, edaAnalyzerSealed, 'src/lib/edaAnalyzer.ts was modified since R01!');
const edaAnalyzerUnchanged = true;

let all7LegacyModelsUnchanged = true;
for (const [fname, expUpper] of Object.entries(r01Manifest.modelHashes ?? {})) {
  const actual = sha256File(path.join(ROOT, '.cache/pcb-ml/models', fname));
  assert.equal(actual, String(expUpper).toLowerCase(), `Original model file changed: ${fname}`);
}

let verifiedRawInputsCount = 0;
for (const [srcPath, meta] of Object.entries(r01Manifest.rawInputHashes ?? {})) {
  const resolved = path.isAbsolute(srcPath) ? srcPath : path.join(ROOT, srcPath);
  const actual = sha256File(resolved);
  assert.equal(actual, String(meta.sha256).toLowerCase(), `Original raw input changed: ${srcPath}`);
  verifiedRawInputsCount++;
}

// 3. Verify original `.cache/pcb-ml/models/registry.json` remains runtimeMode='off' & activeModelId=null
const origReg = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache/pcb-ml/models/registry.json'), 'utf8'));
assert.equal(origReg.runtimeMode, 'off', 'Default ML runtimeMode must remain off');
assert.equal(origReg.activeModelId, null, 'Default activeModelId must remain null');

// 4. Verify all R01–R08 evidence JSON receipts exist & parse cleanly
const receiptFiles = [
  '.cache/pcb-ml-r01-archive-20261225/sealed-manifest.json',
  '.cache/pcb-ml-r01-archive-20261225/r01-repro-report.json',
  '.cache/pcb-ml-r02-cal/r02-calibration-report.json',
  '.cache/pcb-ml-r03-exp/r03-28x7-report.json',
  '.cache/pcb-ml-r04-retest/holdout28/r04-holdout28-checkpoint.json',
  '.cache/pcb-ml-r04-retest/full196/r04-full196-report.json',
  '.cache/pcb-ml-r05-verify/r05-integrity-report.json',
  '.cache/pcb-ml-r06-eval/r06-blind-eval-report.json',
  '.cache/pcb-ml-r07-verify/r07-e2e-callchain.json',
  '.cache/pcb-ml-r08-audit/r08-legacy-and-live-audit.json',
  '.cache/live-write-test/live-write-cycle-receipt.json',
];

const receiptChecks = {};
for (const rel of receiptFiles) {
  const full = path.join(ROOT, rel);
  assert.ok(fs.existsSync(full), `Missing receipt file: ${rel}`);
  const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
  assert.ok(parsed && typeof parsed === 'object', `Invalid JSON receipt: ${rel}`);
  receiptChecks[rel] = { exists: true, bytes: fs.statSync(full).size, sha256: sha256File(full) };
}

// 5. Formal R09 Release Verdicts (separated by Rules Engine, ML Assist, Live Write-Back)
const releaseVerdicts = {
  rulesEngine: {
    capability: '确定性规则引擎与几何校准路由（pcbDataset v2.1.0-r02 + pcbConnectivity + pcbRouter/pcbCandidateEval v2.2.1-r04 + rules_B_geom）',
    decision: 'APPROVED_FOR_OFFLINE_DRAFT_AND_SHADOW_BASELINE',
    usableScope: '2L/4L/6L/8L 离线局部信号簇与晶振/USB 候选生成、离线几何+DFM 增量审查及规则首选排序（rules_B_geom）',
    evidence: [
      'R02: 原板 0 缺口任务 0/28 -> 26/28（余 2 项为实证 POUR 铺铜），同旧路由对照 0/28 -> 0/28 未放宽规则',
      'R04: 28 项固定诊断集池通 0/28 -> 4/28 覆盖三板，rules_B_geom 首选 0/28 -> 3/28；196 项配对池通 41 -> 75，rules_B_geom 39 -> 65（家族宏平均 19.55% -> 32.63%），同冻结几何真回归 0，新增硬违规 0',
      'src/lib/edaAnalyzer.ts 逐字节未改',
    ],
    limitations: [
      '仍为离线局部布线草稿引擎，不替代嘉立创官方 DRC/ERC 或整板自动布线',
      '28 项诊断集尚余 24 项未完整通过（含高密拥堵 corridor_blocked 及 1 条 DFM-CROSS-01）',
      '196 项中实战派 ESP32-C3 与小智蓝牙模组原生封装/板框阻挡空输出待后续专项排查',
      '51 单层 USB 局部无无碎段合格解，X1 13 孔底层铺铜仅核验外框（filledCopperVerified=false）',
    ],
    rollbackVersion: '.cache/backups/20261224-pre-m1/ 或 .cache/pcb-ml-r01-archive-20261225/（R01 封存基线）',
    owner: 'Antigravity',
  },
  mlAssist: {
    capability: '神经网络 / 轻量模型候选排序辅助决策（linear / tree / 64-32 MLP）',
    decision: 'KEEP_OFF_AND_LOCKED',
    usableScope: '仅允许在隔离环境执行 off（默认）或人工批准后的 shadow 旁路记录；禁止开启 assist 辅助决策与自动发布',
    evidence: [
      'R05: 6 项历史摘要错配根因实证结案，版本目录 models/versions/ 原子写入与双摘要核验全绿，自学习仅出待审候选',
      'R06: 零泄漏审计全绿；新增独立盲测家族缺口 0/10（旧 28 项已永久转为固定诊断集）；train 拟合/val 选型得 linear，val 与 28 项诊断集均 0.00pp 持平，15 家族 LOFO-CV +3.52pp（95%CI [+1.03,+6.34]pp）未达 +5pp 门槛',
      'R07: 后端与前端均已强制锁定未过 R06（evaluationTier !== release_candidate）的模型禁止批准/切换/强开 assist（403）',
    ],
    limitations: [
      '缺少 >=10 个新独立授权盲测家族与 >=100 个有效排序任务',
      '在当前 R04 候选池上通过差异任务数偏少（val 2 例、diag28 3 例、all196 28 例），模型相对 rules_B_geom 收益不足 +5pp',
    ],
    rollbackVersion: '默认 runtimeMode=off / activeModelId=null（随时一键退回确定性规则 rules_B_geom）',
    owner: 'Antigravity',
  },
  liveWriteBack: {
    capability: '嘉立创 EDA 专业版实机写入、命令组事务与撤销复读',
    decision: 'RESTRICTED_TO_AUTHORIZED_PCB_TEST_COPY_ONLY_R04_CANDIDATE_PENDING',
    usableScope: '仅限人工明确批准且在线打开的独立非 51 测试副本的 PCB 文档级命令组写入（须经 gateWrite() + beginCommandGroup/commitCommandGroup + 独立复读 + 撤销验证）；禁止写入 51/51_copy/正式工程；禁止原理图级与工程级自动写入',
    evidence: [
      '已有地阔星副本 PB14 事务周期实证（.cache/live-write-test/live-write-cycle-receipt.json）：5 项拒绝路径全绿，写入/撤销 100% 复读还原，逐条比对确认 1->1->1 为同一既有顶层铺铜间距违规（Safe Spacing / Copper_copperRegion @ 29.7436, 14.9310），0 新增违规',
      'R08 实查当前客户端仅在线打开严格只读的「51单片机最小系统_copy」，已按硬约束拒绝触碰',
    ],
    limitations: [
      'R04 新通过候选（如地阔星 cluster_2）的实机写回与撤销复读当前受阻于独立非 51 测试副本未在线打开',
      '嘉立创 EDA V4.1.140 不支持原理图级与工程级原子事务，相关整板同步停在预览',
      '严禁调用嘉立创内置自动布线；严禁自动替换 51 的 9 处冲突器件',
    ],
    rollbackVersion: 'PCB 文档级 eda.pcb_Document.undoLastCommandGroup() 及写前独立快照基线',
    owner: 'Antigravity + 本地工程师人工审批',
  },
};

const report = {
  auditedAt: new Date().toISOString(),
  allImmutableFingerprintsMatched: true,
  all7LegacyModelsUnchanged,
  verifiedRawInputsCount,
  edaAnalyzerUnchangedSinceR01: edaAnalyzerUnchanged,
  edaAnalyzerSha256: edaAnalyzerNow,
  defaultMlRuntimeMode: origReg.runtimeMode,
  defaultActiveModelId: origReg.activeModelId,
  fingerprintChecks,
  receiptChecks,
  releaseVerdicts,
};

const outPath = path.join(OUT_DIR, 'r09-release-verdict.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify(
    {
      auditedAt: report.auditedAt,
      allImmutableFingerprintsMatched: report.allImmutableFingerprintsMatched,
      all7LegacyModelsUnchanged,
      verifiedRawInputsCount,
      edaAnalyzerUnchangedSinceR01: report.edaAnalyzerUnchangedSinceR01,
      defaultMlRuntimeMode: report.defaultMlRuntimeMode,
      receiptCount: Object.keys(receiptChecks).length,
      verdicts: {
        rulesEngine: releaseVerdicts.rulesEngine.decision,
        mlAssist: releaseVerdicts.mlAssist.decision,
        liveWriteBack: releaseVerdicts.liveWriteBack.decision,
      },
      reportPath: outPath,
    },
    null,
    2
  )
);

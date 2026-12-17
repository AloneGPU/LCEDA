/**
 * Offline self-check for the V4.0 engineering core.
 *
 * Runs without the EDA client: a fake adapter exercises every branch of the
 * execution engine, so a regression shows up in seconds instead of after a
 * 20-second CLI round trip.
 *
 *   npx tsx scripts/verify-engine.ts
 */
import type { EdaAdapter, ApplyResult, CaptureResult, DrcResult, LocateResult, ExportResult, AdapterStatus } from '../src/adapters/core';
import type { AdapterCapabilities, ChangeOperation } from '../src/domain/model';
import type { EdaProject } from '../src/types/eda';
import { alertIfBroken, testBrokenProject } from './fixtures/engine-fixture';
import {
  aggregateRisk,
  canTransition,
  checkPolicy,
  DEFAULT_POLICY,
  transitionChangeSet,
  type ChangeSet,
} from '../src/domain/model';
import { gateWrite, getCapabilities, staleCapabilities, ROADMAP_GAPS } from '../src/domain/capabilities';
import { executeChangeSet, draftChangeSet } from '../src/engine/execution';
import { diffProjects, summarize, saveSnapshot, loadSnapshot, listSnapshots } from '../src/engine/snapshot';
import { registryStats, getRule, ruleMayRun, ruleForFindingCode } from '../src/engine/ruleRegistry';
import { buildRepairCandidates, makeAuditVerifier } from '../src/engine/repair';
import { status as lockStatus } from '../src/engine/lock';
import { buildTransactionalEditScript } from '../src/lib/lcedaApply';

type Check = { name: string; ok: boolean; detail?: string };
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail?: string) => {
  checks.push({ name, ok, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name}${detail ? ` — ${detail}` : ''}`);
};

/** Fake editor: records calls, mutates a copy of the project on write. */
function fakeAdapter(opts: {
  project: EdaProject;
  applyOk?: boolean;
  revertOk?: boolean;
  captureFails?: boolean;
}): EdaAdapter & { calls: string[]; writes: number } {
  let project = JSON.parse(JSON.stringify(opts.project)) as EdaProject;
  let writes = 0;
  const calls: string[] = [];
  const adapter: EdaAdapter & { calls: string[]; writes: number } = {
    id: 'lceda',
    version: 'test',
    calls,
    get writes() {
      return writes;
    },
    async connect(): Promise<AdapterStatus> {
      return { connected: true, adapter: 'lceda', adapterVersion: 'test' };
    },
    async getCapabilities(): Promise<AdapterCapabilities> {
      return getCapabilities('lceda');
    },
    async captureProject(): Promise<CaptureResult> {
      calls.push('capture');
      if (opts.captureFails) throw new Error('模拟采集失败');
      return { project, warnings: [], durationMs: 1 };
    },
    async captureBoard(): Promise<CaptureResult> {
      return adapter.captureProject();
    },
    async resolveRef() {
      return { ok: true, nativeId: 'x' };
    },
    async applyChanges(ops: ChangeOperation[]): Promise<ApplyResult> {
      calls.push(`apply:${ops.length}`);
      if (opts.applyOk === false) {
        return { ok: false, applied: [], failed: [{ op: ops[0]?.kind ?? '?', error: '模拟编辑器失败' }], durationMs: 1 };
      }
      writes += 1;
      // Simulate a real width change so the recapture diff is observable.
      project = JSON.parse(JSON.stringify(project)) as EdaProject;
      for (const op of ops) {
        if (op.kind === 'setTrackWidth') {
          const after = op.after as { net: string; toWidthMm: number };
          for (const t of project.pcb.tracks) {
            if (t.net.toUpperCase() === after.net.toUpperCase()) t.widthMm = after.toWidthMm;
          }
        }
      }
      return { ok: true, applied: ops.map((o) => ({ op: o.kind })), failed: [], project, durationMs: 1 };
    },
    async runDRC(): Promise<DrcResult> {
      return { ok: true, violations: [], durationMs: 1 };
    },
    async locate(): Promise<LocateResult> {
      return { ok: true, resolvedIds: [], highlightedNets: [], navigatedTo: null, selected: false, navigated: false, notes: [] };
    },
    async exportArtifacts(): Promise<ExportResult> {
      return { ok: false, format: 'gerber', files: [], error: 'not implemented in fake' };
    },
    supportedOperations: () => ['setTrackWidth', 'deletePours', 'createPour', 'rebuildPours'],
    async revertLastChange() {
      calls.push('revert');
      if (opts.revertOk === false) return { ok: false, error: '模拟撤销失败' };
      return { ok: true, detail: { undone: true } };
    },
  };
  return adapter;
}

async function main() {
  console.log('=== V4.0 工程核心自检 ===\n');

  // ---- 1. 规则注册表 ----------------------------------------------------
  const stats = registryStats();
  check('规则注册表已实现 50 条', stats.implemented === 50, `implemented=${stats.implemented}`);
  check('目标域缺口已显式登记', stats.planned >= 3, `planned=${stats.planned}`);
  check('可自动修复规则有登记', stats.autoFixable > 0, `autoFixable=${stats.autoFixable}`);
  const pourRule = getRule('PCB-POUR-NONE');
  check('几何类规则缺失数据时跳过而非猜测', pourRule?.insufficientDataPolicy === 'skip');
  check('未知规则码被拒绝自动修复', ruleForFindingCode('NOPE-999').known === false);
  const gateMissing = ruleMayRun(getRule('CO-NET-02')!, new Set(['netlist']));
  check('缺少 pads 证据时该规则不运行', gateMissing.ok === false, `missing=${gateMissing.missing.join(',')}`);

  // ---- 2. 能力台账 ------------------------------------------------------
  const txn = gateWrite('lceda', 'pcb.write.transactional_group');
  check('命令组事务能力=supported 且无需审批', txn.allowed && !txn.requiresApproval);
  // 2026-12-10 真实网络 XI 写后撤销实验通过，能力台账已升级为 supported：
  // 断言随之改为"已实测支持、写入仍走执行器快照流程"。
  const width = gateWrite('lceda', 'pcb.write.track_width');
  check('改线宽=supported 且可放行', width.allowed, width.reason.slice(0, 40));
  const simWrite = gateWrite('lceda', 'simulation.ngspice');
  check('未集成能力(simulation.ngspice)=unsupported 直接拒绝', !simWrite.allowed);
  const schWrite = gateWrite('lceda', 'schematic.write');
  check('原理图写入=experimental 需人工审批后放行', schWrite.allowed && schWrite.requiresApproval);
  const ercCap = gateWrite('lceda', 'erc.run');
  check('未验证的能力(erc.run)不放行', !ercCap.allowed);
  const gerberCap = gateWrite('lceda', 'export.gerber');
  const bomCap = gateWrite('lceda', 'export.bom');
  const pourDelCap = gateWrite('lceda', 'pcb.write.pour_delete');
  const compModCap = gateWrite('lceda', 'component.modify');
  check(
    'Phase B 真机实测转正能力=supported (gerber/bom/pour_delete/component.modify)',
    gerberCap.allowed && !gerberCap.requiresApproval &&
      bomCap.allowed && !bomCap.requiresApproval &&
      pourDelCap.allowed && !pourDelCap.requiresApproval &&
      compModCap.allowed && !compModCap.requiresApproval
  );
  const stale = staleCapabilities('lceda');
  check('能力新鲜度可计算', Array.isArray(stale.stale) && Array.isArray(stale.neverVerified));
  check('路线图缺口有登记', ROADMAP_GAPS.length >= 4);

  // ---- 3. 状态机与策略 ---------------------------------------------------
  const draft = draftChangeSet({
    projectId: 'p',
    baseVersion: 'v1',
    operations: [
      { id: 'o1', kind: 'setTrackWidth', after: { net: 'GND', toWidthMm: 0.5 }, risk: 'medium', reversible: true, description: 'x' },
    ],
  });
  check('草稿状态可迁移到 validated', transitionChangeSet(draft, 'validated').ok);
  check('草稿状态不能直接 committed', !transitionChangeSet(draft, 'committed').ok);
  check('已提交状态不可再迁移', !canTransition('committed', 'executing'));
  const highRisk = aggregateRisk([
    { id: 'o', kind: 'createPour', risk: 'high', reversible: true, description: 'x' },
    { id: 'o2', kind: 'rebuildPours', risk: 'low', reversible: true, description: 'y' },
  ]);
  check('风险取最高值', highRisk === 'high');
  check('高风险默认需要授权', checkPolicy([{ id: 'o', kind: 'createPour', risk: 'high', reversible: true, description: 'x' }], 'high', DEFAULT_POLICY).ok === false);

  // ---- 4. 执行引擎：dry run ---------------------------------------------
  const project = testBrokenProject();
  const before = summarize(project);
  check('测试工程有可观测的走线', before.tracks > 0, `tracks=${before.tracks}`);

  const wantWidth = (net: string, mm: number): ChangeOperation => ({
    id: `op_${net}`,
    kind: 'setTrackWidth',
    after: { net, toWidthMm: mm },
    before: { net, fromWidthMm: 0.2 },
    risk: 'medium',
    reversible: true,
    description: `${net} → ${mm}mm`,
  });

  const adapterDry = fakeAdapter({ project });
  const dryCs = draftChangeSet({ projectId: project.id, baseVersion: 'v1', operations: [wantWidth('SIG1', 0.5)] });
  const dry = await executeChangeSet({
    adapter: adapterDry,
    projectId: project.id,
    changeSet: dryCs,
    capturedBefore: project,
    dryRun: true,
  });
  check('dry run 不写编辑器', dry.status === 'dry_run' && adapterDry.calls.filter((c) => c.startsWith('apply')).length === 0, dry.status);
  check('dry run 不占工程锁', !(await lockStatus(project.id)).held);

  // ---- 5. 执行引擎：需要授权 --------------------------------------------
  const adapterAuth = fakeAdapter({ project });
  const authOutcome = await executeChangeSet({
    adapter: adapterAuth,
    projectId: project.id,
    changeSet: draftChangeSet({ projectId: project.id, baseVersion: 'v1', operations: [wantWidth('SIG1', 0.5)] }),
    capturedBefore: project,
    approved: false,
  });
  check('实验性能力未授权时停在 awaiting_approval', authOutcome.status === 'awaiting_approval', authOutcome.status);
  check('未授权时不产生写入', adapterAuth.writes === 0);

  // ---- 6. 执行引擎：完整提交 --------------------------------------------
  const adapterOk = fakeAdapter({ project });
  const commitCs = draftChangeSet({ projectId: project.id, baseVersion: 'v1', operations: [wantWidth('SIG1', 0.5)] });
  const committed = await executeChangeSet({
    adapter: adapterOk,
    projectId: project.id,
    changeSet: commitCs,
    capturedBefore: project,
    approved: true,
  });
  check('授权后完整提交', committed.status === 'committed', committed.status);
  check('执行记录包含 8 个阶段', committed.execution.steps.length >= 8, `steps=${committed.execution.steps.map((s) => s.name).join('→')}`);
  check('变更集状态为 committed', committed.changeSet.status === 'committed');
  check('提交前已存快照', Boolean(committed.snapshot?.id), committed.snapshot?.id);
  check('diff 记录到线宽变化', (committed.diff?.netWidthChanges ?? []).some((c) => c.net === 'SIG1'), JSON.stringify(committed.diff?.netWidthChanges ?? []));
  check('工程锁执行后释放', !(await lockStatus(project.id)).held);
  check('快照可回读且校验通过', await (async () => {
    const loaded = await loadSnapshot(project.id, committed.snapshot!.id);
    return Boolean(loaded?.integrityOk);
  })());
  check('快照索引可列出', (await listSnapshots(project.id)).length >= 1);

  // ---- 7. 执行引擎：验证失败必须撤销 ------------------------------------
  const adapterBadVerify = fakeAdapter({ project });
  const badVerify = await executeChangeSet({
    adapter: adapterBadVerify,
    projectId: project.id,
    changeSet: draftChangeSet({ projectId: project.id, baseVersion: 'v1', operations: [wantWidth('SIG1', 0.9)] }),
    capturedBefore: project,
    approved: true,
    verifier: () => ({ ok: false, reasons: ['模拟复检不通过'] }),
  });
  check('验证失败 → 撤销命令组', badVerify.status === 'rolled_back_verify_failed', badVerify.status);
  check('撤销确实被调用', adapterBadVerify.calls.includes('revert'));
  check('验证失败后变更集标记 rolled_back', badVerify.changeSet.status === 'rolled_back');

  // ---- 8. 执行引擎：写入失败 --------------------------------------------
  const adapterFail = fakeAdapter({ project, applyOk: false });
  const failed = await executeChangeSet({
    adapter: adapterFail,
    projectId: project.id,
    changeSet: draftChangeSet({ projectId: project.id, baseVersion: 'v1', operations: [wantWidth('SIG1', 0.5)] }),
    capturedBefore: project,
    approved: true,
  });
  check('写入失败 → rolled_back', failed.status === 'rolled_back', failed.status);
  check('失败原因被记录', failed.reasons.length > 0, failed.reasons[0]);

  // ---- 9. 执行引擎：操作不受支持直接拒绝 --------------------------------
  const adapterUnsupported = fakeAdapter({ project });
  const unsupported = await executeChangeSet({
    adapter: adapterUnsupported,
    projectId: project.id,
    changeSet: draftChangeSet({
      projectId: project.id,
      baseVersion: 'v1',
      operations: [{ id: 'x', kind: 'moveComponent', risk: 'high', reversible: false, description: '移动器件' }],
    }),
    capturedBefore: project,
    approved: true,
  });
  check('未支持的操作被拒绝', unsupported.status === 'rejected' && adapterUnsupported.writes === 0, unsupported.reasons[0] ?? '');

  // ---- 10. 修复计划 -----------------------------------------------------
  const finding = {
    id: 'f1',
    code: 'PCB-PWR-WIDTH',
    domain: 'DFM' as const,
    severity: 'warning' as const,
    title: '电源走线宽度不足',
    description: '',
    affectedDesignators: [],
    affectedNets: ['VCC'],
    fixSuggestion: '',
  };
  const plan = buildRepairCandidates(finding, project);
  check('修复计划识别出候选', plan.candidates.length > 0, `candidates=${plan.candidates.length}`);
  check('修复计划记录规则登记状态', plan.ruleKnown === true);
  check('修复计划给出影响面', plan.impact.affectedNets.includes('VCC'), plan.impact.affectedNets.join(','));
  const unknownPlan = buildRepairCandidates({ ...finding, code: 'MADE-UP-99' }, project);
  check('未登记规则拒绝生成可执行修复', unknownPlan.ruleKnown === false && unknownPlan.candidates.length === 0);

  // ---- 11. 全量复检验证器 ------------------------------------------------
  const verifier = makeAuditVerifier(project, 'PCB-PWR-WIDTH');
  const sameResult = verifier(project, project);
  check('未改变时复检不放行（目标问题仍在）', sameResult.ok === false, sameResult.reasons.join('; ').slice(0, 60));

  // ---- 12. 建铺铜：板框必须走 polyline/layer 11 --------------------------
  // 真实失败案例：createPour 报「板框(line layer 11)未找到」。专业版板框是
  // Polyline 的 layer 11，pcb_PrimitiveLine 里只有 1/2 层的走线。这条断言把
  // "别再用错图元类"钉住，防止回归。
  const pourScript = buildTransactionalEditScript(
    [{ kind: 'createPour', net: 'GND', layer: 1, insetMm: 0.3, priority: 5 }],
    'selftest'
  );
  check('建铺铜脚本从 polyline/layer 11 取板框', pourScript.includes('pcb_PrimitivePolyline.getAll'));
  check(
    '建铺铜脚本保留 line/layer 11 兼容回退',
    pourScript.includes('pcb_PrimitiveLine') && pourScript.includes('Older builds keep the frame')
  );
  check(
    '建铺铜的矩形 y 取上边缘（Y 向下延伸）',
    pourScript.includes('box.maxY - inset') && !pourScript.includes('box.minY + inset')
  );
  check('建铺铜脚本语法可解析', (() => {
    try {
      new Function('return (async () => {' + pourScript + '});');
      return true;
    } catch {
      return false;
    }
  })());

  // ---- 13. 不留残留 ------------------------------------------------------
  const leftoverLocks = await lockStatus(project.id);
  check('自检结束后无残留锁', !leftoverLocks.held);

  const failedCount = checks.filter((c) => !c.ok).length;
  console.log(`\n=== ${checks.length - failedCount} passed / ${failedCount} failed ===`);
  if (failedCount) {
    console.log('\n未通过项：');
    for (const c of checks.filter((x) => !x.ok)) console.log(` - ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
    process.exitCode = 1;
  }
  void alertIfBroken;
}

main().catch((e) => {
  console.error('自检崩溃:', e);
  process.exitCode = 1;
});

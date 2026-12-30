/**
 * M7 PC Workbench Neural Network Training & Model Governance Center.
 * Adjacent to EproLearningView (strictly separated from formal statistical library `data/learned-patterns.json`).
 *
 * 4 Tabs:
 *  1. 数据集 (Dataset): real manifest, families, splits, missing fields, exclusions
 *  2. 实验任务 (Jobs): real CPU job launcher, RSS/CPU status, real log tail, cancel
 *  3. 效果对比 (Compare): real A / B / B-geom / Linear / Tree / MLP / Oracle tables, regressions, export
 *  4. 模型版本 (Models): active version, off / shadow / assist switch, explicit human approval, rollback, audit trail
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Square,
} from 'lucide-react';

type MlTab = 'dataset' | 'jobs' | 'compare' | 'models';

interface DatasetResp {
  ok: boolean;
  hasLocalSourcesConfig: boolean;
  formalLibSha256: string | null;
  tasksCount: number;
  summary: {
    parserVersion: string;
    formalLibraryUnchanged: boolean;
    totalInputs: number;
    supportCounts: { supported_2l: number; supported_ml?: number; multilayer_deferred?: number; excluded: number };
    splitCounts: Record<string, number>;
    uniqueFamilies: number;
    familyOverlapCount: number;
    canonicalBoardsForTasks: number;
    totalTasks: number;
    tasksBySplit: Record<string, number>;
    priorsProvenance?: { mode: string; revision: number; sampleCount: number };
    sameBoardAlignments?: Array<{
      eproBoardId: string;
      snapshotBoardId: string;
      designatorJaccard: number;
      eproTrackCount: number;
      snapshotTrackCount: number;
      padNetAgreementRatio: number;
    }>;
  } | null;
  manifest: Array<{
    boardId: string;
    projectName: string;
    familyId: string;
    sourceKind: string;
    authorizationScope: string;
    split: string;
    supportStatus: string;
    excludeReason: string | null;
    layerCount: { value: number | null; provenance: string };
    footprintCount: number;
    trackCount: number;
    viaCount: number;
    missingFields: string[];
  }>;
}

interface JobsResp {
  ok: boolean;
  runningJobId: string | null;
  hostMetrics: { cpuCount: number; serverRssMb: number; freeMemGb: number; totalMemGb: number };
  jobs: Array<{
    jobId: string;
    kind: string;
    status: 'running' | 'completed' | 'failed' | 'cancelled';
    params: Record<string, string>;
    startedAt: string;
    finishedAt: string | null;
    exitCode: number | null;
    command: string;
    logs: string[];
    error: string | null;
  }>;
}

interface PolicyMetrics {
  policyName: string;
  totalTasks: number;
  singleCandidateTasks: number;
  effectiveRankingTasks: number;
  effectivePassDiffTasks: number;
  familyMacroTop1PassRate: number;
  microTop1PassRate: number;
  familyMacroBestRankHitRate: number;
  microBestRankHitRate: number;
  meanTop1OpenConnections: number;
  meanTop1Vias: number;
  meanTop1LengthMm: number;
  hardGateRejectRate: number;
  verifyMedianMs: number;
  verifyP95Ms: number;
  perBoard: Array<{
    boardId: string;
    familyId: string;
    split: string;
    tasks: number;
    top1PassRate: number;
    bestRankHitRate: number;
    meanOpenConnections: number;
    meanVias: number;
    meanLengthMm: number;
  }>;
}

interface CompareResp {
  ok: boolean;
  availableRuns: string[];
  runId: string | null;
  runSummary: {
    runId: string;
    totalTasks: number;
    policyBcUniqueCandidates: number;
    policyBcHardGatePassed: number;
    policyBcFullVerifyPassed: number;
    totalWallMs: number;
    peakRssMb: number;
    formalLibraryUnchanged: boolean;
  } | null;
  baselineEval: {
    policies: Record<string, Record<string, PolicyMetrics>>;
    failureCasesCount: number;
    oracleRecoverableFailures: number;
    sampleFailureCases: Array<{
      taskId: string;
      boardId: string;
      split: string;
      taskKind: string;
      validCandidates: number;
      bPassed: boolean;
      bReason: string;
      oraclePassed: boolean;
      oracleBestStrategy: string | null;
    }>;
  } | null;
  compareReport: {
    runId: string;
    models: Record<
      string,
      {
        modelId: string;
        modelType: string;
        evaluationTier: string;
        trainTimeMs: number;
        lofoAggregate?: PolicyMetrics | null;
      }
    >;
    safetyRegressionsVsRulesB: Record<
      string,
      {
        count: number;
        cases: Array<{ taskId: string; boardId: string; split: string; bStrategy: string; cStrategy: string | null; cFailureReason: string }>;
      }
    >;
    comparison: Record<string, Record<string, PolicyMetrics>>;
  } | null;
}

interface ModelsResp {
  ok: boolean;
  formalLibSha256: string | null;
  currentRuleVersion: string;
  registry: {
    activeModelId: string | null;
    runtimeMode: 'off' | 'shadow' | 'assist';
    previousModelId: string | null;
    approvalHistory: Array<{
      at: string;
      action: string;
      modelId: string | null;
      previousModelId: string | null;
      mode: string;
      actor: string;
      note: string;
    }>;
    models: Array<{
      modelId: string;
      modelType: string;
      runId: string;
      seed: number;
      artifactSha256: string;
      ruleVersion: string;
      supportedBoardTypes: string[];
      evaluationTier: string;
      knownLimitations: string[];
      trainTimeMs: number;
      tsParity: { checked: number; maxAbsDiff: number; passed: boolean };
      status: string;
      createdAt: string;
      summaryMetrics: Record<string, number | null>;
    }>;
  };
  shadowLogs: Array<{
    at: string;
    runId?: string;
    entryPoint?: string;
    mode: string;
    modelId: string | null;
    fallbackUsed: boolean;
    fallbackReason: string | null;
    inferenceMs: number;
    rulesTopCandidateId: string | null;
    modelTopCandidateId: string | null;
    disagreed: boolean;
  }>;
}

const pct = (v: number | null | undefined) => (typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : '—');

export const PcbMlCenterPanel: React.FC<{ onNotify?: (msg: string) => void }> = ({ onNotify }) => {
  const [tab, setTab] = useState<MlTab>('dataset');
  const [dataset, setDataset] = useState<DatasetResp | null>(null);
  const [jobsData, setJobsData] = useState<JobsResp | null>(null);
  const [compare, setCompare] = useState<CompareResp | null>(null);
  const [models, setModels] = useState<ModelsResp | null>(null);
  const [selectedRun, setSelectedRun] = useState<string>('');
  const [selectedSplit, setSelectedSplit] = useState<string>('all');
  const [jobKind, setJobKind] = useState<'dataset' | 'candidates' | 'evaluate' | 'train' | 'compare'>('train');
  const [jobRunId, setJobRunId] = useState('m4-baseline');
  const [jobModel, setJobModel] = useState<'all' | 'linear' | 'tree' | 'mlp'>('all');
  const [jobSeed, setJobSeed] = useState('42');
  const [approveNote, setApproveNote] = useState('');
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshAll = useCallback(async (runOverride?: string) => {
    try {
      const runQuery = runOverride || selectedRun ? `?run=${encodeURIComponent(runOverride || selectedRun)}` : '';
      const [dRes, jRes, cRes, mRes] = await Promise.all([
        fetch('/api/v1/pcb-ml/dataset').then((r) => r.json()),
        fetch('/api/v1/pcb-ml/jobs').then((r) => r.json()),
        fetch(`/api/v1/pcb-ml/compare${runQuery}`).then((r) => r.json()),
        fetch('/api/v1/pcb-ml/models').then((r) => r.json()),
      ]);
      if (dRes?.ok) setDataset(dRes);
      if (jRes?.ok) setJobsData(jRes);
      if (cRes?.ok) {
        setCompare(cRes);
        if (!selectedRun && cRes.runId) setSelectedRun(cRes.runId);
      }
      if (mRes?.ok) setModels(mRes);
    } catch (e) {
      setBanner({ ok: false, text: `读取训练中心数据失败：${e instanceof Error ? e.message : String(e)}` });
    }
  }, [selectedRun]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!jobsData?.runningJobId) return;
    const timer = setInterval(() => {
      void refreshAll();
    }, 3000);
    return () => clearInterval(timer);
  }, [jobsData?.runningJobId, refreshAll]);

  const startJob = async (kindOverride?: 'dataset' | 'candidates' | 'evaluate' | 'train' | 'compare') => {
    setBusy(true);
    setBanner(null);
    try {
      const resp = await fetch('/api/v1/pcb-ml/jobs/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: kindOverride ?? jobKind,
          runId: jobRunId.trim() || 'm4-baseline',
          model: jobModel,
          seed: jobSeed.trim() || '42',
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '启动失败');
      const msg = `已启动本机 CPU 任务 ${data.job.jobId}（${data.job.kind}）`;
      setBanner({ ok: true, text: msg });
      onNotify?.(msg);
      setTab('jobs');
      await refreshAll();
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const cancelJob = async (jobId: string) => {
    setBusy(true);
    try {
      const resp = await fetch(`/api/v1/pcb-ml/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '取消失败');
      setBanner({ ok: true, text: `已取消任务 ${jobId}` });
      await refreshAll();
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const approveModel = async (modelId: string, mode: 'shadow' | 'assist') => {
    setBusy(true);
    setBanner(null);
    try {
      const resp = await fetch('/api/v1/pcb-ml/models/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelId,
          mode,
          actor: 'desktop-engineer',
          note: approveNote.trim() || `桌面工作台人工批准为 ${mode} 模式`,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '批准失败');
      const msg = `已人工批准模型 ${modelId}（运行模式：${mode}），不会绕过硬规则与官方 DRC`;
      setBanner({ ok: true, text: msg });
      onNotify?.(msg);
      setApproveNote('');
      await refreshAll();
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const changeMode = async (mode: 'off' | 'shadow' | 'assist') => {
    setBusy(true);
    setBanner(null);
    try {
      const resp = await fetch('/api/v1/pcb-ml/models/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, actor: 'desktop-engineer' }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '模式切换失败');
      setBanner({ ok: true, text: mode === 'off' ? '已关闭神经网络排序，恢复确定性规则基线' : `已切换运行模式至 ${mode}` });
      await refreshAll();
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const rollbackModel = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const resp = await fetch('/api/v1/pcb-ml/models/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor: 'desktop-engineer', note: '工作台人工回退上一版模型' }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '回退失败');
      setBanner({
        ok: true,
        text: data.registry.activeModelId
          ? `已回退至模型 ${data.registry.activeModelId}`
          : '无上一版本可回退，已自动关闭模型（off）',
      });
      await refreshAll();
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const exportCompareReport = () => {
    const payload = compare?.compareReport ?? compare?.baselineEval;
    if (!payload) return;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pcb-ml-report-${compare?.runId || 'latest'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const policyTable = compare?.compareReport?.comparison ?? compare?.baselineEval?.policies ?? {};
  const policyNames = Object.keys(policyTable);

  return (
    <div className="space-y-4">
      {/* Header & Isolation Guard Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-indigo-600" />
              <h3 className="text-sm font-bold text-slate-900">PCB 局部布线排序 · CPU 训练与模型治理中心</h3>
              <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                当前推理模式：{models?.registry.runtimeMode ?? 'off'}
              </span>
              {jobsData?.runningJobId && (
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                  执行中：{jobsData.runningJobId}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600">
              独立目录 <code>.cache/pcb-ml/</code>，与正式统计学习库 <code>data/learned-patterns.json</code> 物理隔离；模型无编辑器写权限，不绕过确定性硬门控与官方 DRC。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>刷新实测数据</span>
          </button>
        </div>

        {/* 4 Sub-tabs */}
        <div className="flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
          {(
            [
              ['dataset', '1. 数据集', Database],
              ['jobs', '2. 实验任务', Activity],
              ['compare', '3. 效果对比', BarChart3],
              ['models', '4. 模型版本', ShieldCheck],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition ${
                tab === id
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {banner && (
          <div
            className={`px-3 py-2 rounded-lg text-xs font-medium border ${
              banner.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {banner.text}
          </div>
        )}
      </div>

      {/* TAB 1: 数据集 */}
      {tab === 'dataset' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <div className="text-[11px] text-slate-500">真实输入总数</div>
              <div className="text-xl font-bold text-slate-900">
                {dataset?.summary ? dataset.summary.totalInputs : '缺失'}
              </div>
              <div className="text-[11px] text-slate-500">
                {dataset?.summary?.parserVersion ?? '尚未运行只读数据集导出'}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <div className="text-[11px] text-slate-500">可用规范板 (2L+多层) / 任务分母</div>
              <div className="text-xl font-bold text-indigo-700">
                {dataset?.summary
                  ? `${dataset.summary.canonicalBoardsForTasks} / ${dataset.summary.totalTasks}`
                  : '缺失'}
              </div>
              <div className="text-[11px] text-slate-500">
                {dataset?.summary
                  ? `2L ${dataset.summary.supportCounts.supported_2l} · 多层 ${dataset.summary.supportCounts.supported_ml ?? '无'} · 排除 ${dataset.summary.supportCounts.excluded}`
                  : '无数据（未填零）'}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <div className="text-[11px] text-slate-500">独立设计家族 / 跨集交集</div>
              <div className="text-xl font-bold text-emerald-700">
                {dataset?.summary
                  ? `${dataset.summary.uniqueFamilies} / ${dataset.summary.familyOverlapCount}`
                  : '缺失'}
              </div>
              <div className="text-[11px] text-slate-500">
                先验隔离：{dataset?.summary?.priorsProvenance?.mode ?? '未导出'}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <div className="text-[11px] text-slate-500">分组任务分布（分母明细）</div>
              <div className="text-xs font-mono text-slate-800 mt-1 space-y-0.5">
                {dataset?.summary?.tasksBySplit ? (
                  <>
                    <div>train: {dataset.summary.tasksBySplit.train ?? '缺失'} · val: {dataset.summary.tasksBySplit.val ?? '缺失'}</div>
                    <div>诊断集: {dataset.summary.tasksBySplit.test_holdout ?? '缺失'} · dev: {dataset.summary.tasksBySplit.dev_regression ?? '缺失'}</div>
                  </>
                ) : (
                  <div className="text-slate-500">缺少 dataset-summary.json，未编造分组</div>
                )}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col justify-between">
              <div className="text-[11px] text-slate-500">正式库保护状态</div>
              <div className="text-xs font-semibold text-emerald-700">
                {dataset?.summary?.formalLibraryUnchanged ? 'SHA-256 校验未变' : '待导出校验'}
              </div>
              <button
                type="button"
                disabled={busy || Boolean(jobsData?.runningJobId) || !dataset?.hasLocalSourcesConfig}
                onClick={() => void startJob('dataset')}
                className="mt-1 px-2.5 py-1 text-[11px] font-semibold bg-slate-900 text-white rounded-md disabled:opacity-40"
              >
                重跑只读数据集导出
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">真实工程清单元数据（manifest.jsonl）</span>
              <span className="text-[11px] text-slate-500">共 {dataset?.manifest?.length ?? 0} 条 · 只读追踪，未知字段不写零</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">工程名</th>
                    <th className="px-3 py-2">来源 / 授权</th>
                    <th className="px-3 py-2">分组</th>
                    <th className="px-3 py-2">状态</th>
                    <th className="px-3 py-2">层数</th>
                    <th className="px-3 py-2">封装 / 线 / 孔</th>
                    <th className="px-3 py-2">缺测 / 排除原因</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(dataset?.manifest ?? []).map((row) => (
                    <tr key={row.boardId} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2 font-medium text-slate-900">
                        <div>{row.projectName}</div>
                        <div className="text-[10px] font-mono text-slate-400">{row.familyId}</div>
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        <div>{row.sourceKind}</div>
                        <div className="text-[10px] text-slate-400">{row.authorizationScope}</div>
                      </td>
                      <td className="px-3 py-2">
                        <span className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-slate-100 text-slate-700">{row.split}</span>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                            row.supportStatus === 'supported_2l'
                              ? 'bg-emerald-50 text-emerald-700'
                              : row.supportStatus === 'supported_ml'
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {row.supportStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono">{row.layerCount?.value ?? '未知'}L</td>
                      <td className="px-3 py-2 font-mono text-slate-700">
                        {row.footprintCount} / {row.trackCount} / {row.viaCount}
                      </td>
                      <td className="px-3 py-2 text-[11px] text-slate-600 max-w-xs">
                        {row.excludeReason && <div className="text-amber-800">{row.excludeReason}</div>}
                        {row.missingFields?.length > 0 && (
                          <div className="text-slate-500">缺测：{row.missingFields.join(', ')}</div>
                        )}
                        {!row.excludeReason && (!row.missingFields || row.missingFields.length === 0) && '完整'}
                      </td>
                    </tr>
                  ))}
                  {(!dataset?.manifest || dataset.manifest.length === 0) && (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                        暂无真实数据集记录，请先配置 <code>.cache/pcb-ml/local-sources.json</code> 并运行 <code>npm run pcb:dataset</code>。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: 实验任务 */}
      {tab === 'jobs' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-800">本机 CPU 单并发任务调度</div>
              <div className="text-xs text-slate-600 font-mono">
                CPU 核数：{jobsData?.hostMetrics?.cpuCount ?? '-'} · 服务内存：{jobsData?.hostMetrics?.serverRssMb ?? '-'} MB · 可用内存：{jobsData?.hostMetrics?.freeMemGb ?? '-'} / {jobsData?.hostMetrics?.totalMemGb ?? '-'} GiB
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <select
                value={jobKind}
                onChange={(e) => setJobKind(e.target.value as typeof jobKind)}
                className="md:col-span-3 text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-slate-50"
              >
                <option value="dataset">M3 · 只读数据集导出 (pcb:dataset)</option>
                <option value="candidates">M4 · 候选生成与验证 (pcb:candidates)</option>
                <option value="evaluate">M4 · 规则基线评测 (pcb:evaluate)</option>
                <option value="train">M5 · CPU 模型训练 (pcb:train)</option>
                <option value="compare">M5 · 全策略对照报告 (pcb:compare)</option>
              </select>
              <input
                value={jobRunId}
                onChange={(e) => setJobRunId(e.target.value)}
                placeholder="运行编号，如 m4-baseline"
                className="md:col-span-3 text-xs border border-slate-200 rounded-lg px-2.5 py-2"
              />
              <select
                value={jobModel}
                onChange={(e) => setJobModel(e.target.value as typeof jobModel)}
                disabled={jobKind !== 'train'}
                className="md:col-span-2 text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-slate-50 disabled:opacity-40"
              >
                <option value="all">全部模型 (linear+tree+mlp)</option>
                <option value="linear">线性模型</option>
                <option value="tree">树模型 (GBDT)</option>
                <option value="mlp">小型 MLP (64/32)</option>
              </select>
              <input
                value={jobSeed}
                onChange={(e) => setJobSeed(e.target.value)}
                placeholder="随机种子"
                className="md:col-span-2 text-xs border border-slate-200 rounded-lg px-2.5 py-2 font-mono"
              />
              <button
                type="button"
                disabled={busy || Boolean(jobsData?.runningJobId)}
                onClick={() => void startJob()}
                className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 rounded-lg"
              >
                <Play className="w-3.5 h-3.5" />
                <span>启动任务</span>
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            {(jobsData?.jobs ?? []).map((job) => (
              <div key={job.jobId} className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                        job.status === 'completed'
                          ? 'bg-emerald-50 text-emerald-700'
                          : job.status === 'running'
                            ? 'bg-amber-50 text-amber-800'
                            : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {job.status}
                    </span>
                    <span className="text-xs font-mono font-semibold text-slate-800">{job.jobId}</span>
                    <span className="text-[11px] text-slate-500">
                      {job.startedAt} {job.finishedAt ? `→ ${job.finishedAt}` : '（实时执行中，无模拟进度）'}
                    </span>
                  </div>
                  {job.status === 'running' && (
                    <button
                      type="button"
                      onClick={() => void cancelJob(job.jobId)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-md"
                    >
                      <Square className="w-3 h-3" />
                      <span>取消</span>
                    </button>
                  )}
                </div>
                <div className="text-[11px] font-mono text-slate-600">{job.command}</div>
                {job.error && <div className="text-xs text-rose-700">失败/中断原因：{job.error}</div>}
                {job.logs.length > 0 && (
                  <pre className="text-[11px] font-mono bg-slate-900 text-slate-100 rounded-lg p-2.5 max-h-40 overflow-y-auto whitespace-pre-wrap">
                    {job.logs.slice(-20).join('\n')}
                  </pre>
                )}
              </div>
            ))}
            {(!jobsData?.jobs || jobsData.jobs.length === 0) && (
              <div className="bg-white border border-slate-200 rounded-xl p-6 text-center text-xs text-slate-500">
                尚无通过工作台启动的任务记录。命令行已完成的运行可在「效果对比」中直接查看。
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: 效果对比 */}
      {tab === 'compare' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="text-xs font-semibold text-slate-700">运行批次：</label>
              <select
                value={selectedRun}
                onChange={(e) => {
                  setSelectedRun(e.target.value);
                  void refreshAll(e.target.value);
                }}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50 font-mono"
              >
                {(compare?.availableRuns ?? []).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
                {(!compare?.availableRuns || compare.availableRuns.length === 0) && <option value="">尚无运行记录</option>}
              </select>

              <label className="text-xs font-semibold text-slate-700 ml-2">数据分组：</label>
              <select
                value={selectedSplit}
                onChange={(e) => setSelectedSplit(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50 font-mono"
              >
                <option value="all">all（全集汇总）</option>
                <option value="test_holdout">test_holdout（盲测留出）</option>
                <option value="val">val（验证集）</option>
                <option value="train">train（训练集）</option>
                <option value="dev_regression">dev_regression（51/智慧交通回归）</option>
              </select>
            </div>

            <button
              type="button"
              disabled={!compare?.compareReport && !compare?.baselineEval}
              onClick={exportCompareReport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出实测报告 JSON</span>
            </button>
          </div>

          {compare?.runSummary && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
                  <strong>离线复核与官方状态分离声明：</strong>
                  <span className="px-2 py-0.5 rounded bg-white border border-amber-300 font-mono text-[11px]">
                    离线状态：本地几何+DFM 复核（规则 {models?.currentRuleVersion ?? '未加载'}）
                  </span>
                  <span className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800 font-mono text-[11px]">
                    官方 DRC：未执行（禁止将离线分母等同官方通过）
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTab('jobs')}
                    className="px-2 py-1 text-[11px] font-semibold bg-white border border-amber-300 rounded hover:bg-amber-100"
                  >
                    查看运行日志
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('models')}
                    className="px-2 py-1 text-[11px] font-semibold bg-white border border-amber-300 rounded hover:bg-amber-100"
                  >
                    查看版本与旁路日志
                  </button>
                </div>
              </div>
              <div>
                批次 <code>{compare.runSummary.runId}</code> · 真实任务分母 <strong>{compare.runSummary.totalTasks}</strong> · B/C 去重候选 <strong>{compare.runSummary.policyBcUniqueCandidates}</strong>（硬门控通过 {compare.runSummary.policyBcHardGatePassed}，完整离线复核通过 {compare.runSummary.policyBcFullVerifyPassed}，耗时 {(compare.runSummary.totalWallMs / 1000).toFixed(1)}s，峰值内存 {compare.runSummary.peakRssMb} MB）。若新增独立盲测家族不足 10 个或有效排序任务不足 100 个，禁止开启辅助决策。
              </div>
            </div>
          )}

          {/* Policy A / B / C / Oracle Summary Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-100 text-xs font-bold text-slate-800">
              A / B / C / Oracle 策略对照（当前分组：{selectedSplit}）
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">策略</th>
                    <th className="px-3 py-2">任务数 / 有效排序</th>
                    <th className="px-3 py-2">家族宏平均首选通过率</th>
                    <th className="px-3 py-2">微平均通过率</th>
                    <th className="px-3 py-2">最优候选命中率(家族)</th>
                    <th className="px-3 py-2">均值断网</th>
                    <th className="px-3 py-2">均值过孔 / 线长(mm)</th>
                    <th className="px-3 py-2">相对 B 退化例</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {policyNames.map((pname) => {
                    const m = policyTable[pname]?.[selectedSplit];
                    if (!m) return null;
                    const regCount = compare?.compareReport?.safetyRegressionsVsRulesB?.[pname]?.count;
                    return (
                      <tr key={pname} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-sans font-semibold text-slate-900">{pname}</td>
                        <td className="px-3 py-2">
                          {m.totalTasks} / {m.effectiveRankingTasks}
                        </td>
                        <td className="px-3 py-2 font-bold text-indigo-700">{pct(m.familyMacroTop1PassRate)}</td>
                        <td className="px-3 py-2">{pct(m.microTop1PassRate)}</td>
                        <td className="px-3 py-2">{pct(m.familyMacroBestRankHitRate)}</td>
                        <td className="px-3 py-2">{m.meanTop1OpenConnections.toFixed(2)}</td>
                        <td className="px-3 py-2">
                          {m.meanTop1Vias.toFixed(2)} / {m.meanTop1LengthMm.toFixed(1)}
                        </td>
                        <td className="px-3 py-2">
                          {typeof regCount === 'number' ? (
                            <span className={regCount > 0 ? 'text-rose-700 font-bold' : 'text-emerald-700'}>
                              {regCount}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {policyNames.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-6 text-center font-sans text-slate-500">
                        暂无评测结果，请先运行 <code>npm run pcb:candidates</code> 与 <code>npm run pcb:evaluate</code>。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Failure cases table */}
          {compare?.baselineEval && compare.baselineEval.sampleFailureCases.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-100 text-xs font-bold text-slate-800">
                策略 B 失败案例定位（共 {compare.baselineEval.failureCasesCount} 例，其中候选池存在合格解：{compare.baselineEval.oracleRecoverableFailures} 例）
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">任务 ID</th>
                      <th className="px-3 py-2">分组 / 类型</th>
                      <th className="px-3 py-2">有效候选</th>
                      <th className="px-3 py-2">B 失败原因</th>
                      <th className="px-3 py-2">Oracle 可挽回</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {compare.baselineEval.sampleFailureCases.slice(0, 12).map((fc) => (
                      <tr key={fc.taskId}>
                        <td className="px-3 py-2 font-mono text-[11px]">{fc.taskId}</td>
                        <td className="px-3 py-2 font-mono text-[11px]">
                          {fc.split} · {fc.taskKind}
                        </td>
                        <td className="px-3 py-2 font-mono">{fc.validCandidates}</td>
                        <td className="px-3 py-2 text-rose-700">{fc.bReason}</td>
                        <td className="px-3 py-2 font-mono">
                          {fc.oraclePassed ? `是 (${fc.oracleBestStrategy})` : '否'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: 模型版本 */}
      {tab === 'models' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-bold text-slate-900">
                  当前启用模型：
                  <span className="font-mono text-indigo-700 ml-1">
                    {models?.registry.activeModelId ?? '无（纯规则模式）'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  上一版可回退：{models?.registry.previousModelId ?? '无'} · 当前规则版本：{models?.currentRuleVersion ?? '—'} · 正式学习库 SHA-256：{models?.formalLibSha256?.slice(0, 12) ?? '—'}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(['off', 'shadow', 'assist'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={busy || models?.registry.runtimeMode === m}
                    onClick={() => void changeMode(m)}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg border ${
                      models?.registry.runtimeMode === m
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 disabled:opacity-40'
                    }`}
                  >
                    {m === 'off' ? '关闭模型 (off)' : m === 'shadow' ? '旁路模式 (shadow)' : '人工辅助 (assist)'}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={busy || (!models?.registry.activeModelId && !models?.registry.previousModelId)}
                  onClick={() => void rollbackModel()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 disabled:opacity-40 rounded-lg"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>回退上一版</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
              <input
                value={approveNote}
                onChange={(e) => setApproveNote(e.target.value)}
                placeholder="人工批准备注（可选，写入可追溯回执）"
                className="flex-1 text-xs border border-slate-200 rounded-lg px-3 py-1.5"
              />
            </div>
          </div>

          {/* Candidate models list */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-100 text-xs font-bold text-slate-800">
              已训练候选模型列表（训练完成不自动上线，须明确人工批准）
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">模型 ID / 类型</th>
                    <th className="px-3 py-2">支持范围 / 层级</th>
                    <th className="px-3 py-2">TS 数值校验</th>
                    <th className="px-3 py-2">Val / Holdout / LOFO 通过率</th>
                    <th className="px-3 py-2">状态</th>
                    <th className="px-3 py-2">人工操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(models?.registry.models ?? []).map((m) => (
                    <tr key={m.modelId}>
                      <td className="px-3 py-2">
                        <div className="font-mono font-semibold text-slate-900">{m.modelId}</div>
                        <div className="text-[11px] text-slate-500">
                          {m.modelType} · seed={m.seed} · 训练 {m.trainTimeMs}ms
                        </div>
                      </td>
                      <td className="px-3 py-2 text-[11px]">
                        <div className="font-mono">{m.supportedBoardTypes.join(', ')} · {m.ruleVersion}</div>
                        <div className={m.evaluationTier === 'exploratory_small_sample' ? 'text-amber-700' : 'text-emerald-700'}>
                          {m.evaluationTier}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]">
                        {m.tsParity?.passed ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            diff={m.tsParity.maxAbsDiff}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-700">
                            <ShieldAlert className="w-3.5 h-3.5" />
                            未通过
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]">
                        {pct(m.summaryMetrics?.valTop1PassRate)} / {pct(m.summaryMetrics?.holdoutTop1PassRate)} / {pct(m.summaryMetrics?.lofoTop1PassRate)}
                      </td>
                      <td className="px-3 py-2">
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px]">
                          {models?.registry.activeModelId === m.modelId ? `active (${models.registry.runtimeMode})` : m.status}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            disabled={busy || !m.tsParity?.passed}
                            onClick={() => void approveModel(m.modelId, 'shadow')}
                            className="px-2 py-1 text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 rounded hover:bg-indigo-100 disabled:opacity-40"
                          >
                            批准旁路
                          </button>
                          <button
                            type="button"
                            disabled={busy || !m.tsParity?.passed || m.evaluationTier !== 'release_candidate'}
                            title={m.evaluationTier !== 'release_candidate' ? 'R06 独立盲测尚未达标，禁止批准 assist 辅助决策' : undefined}
                            onClick={() => void approveModel(m.modelId, 'assist')}
                            className="px-2 py-1 text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded hover:bg-emerald-100 disabled:opacity-40"
                          >
                            {m.evaluationTier === 'release_candidate' ? '批准辅助' : '辅助已锁定(R06未过)'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {(!models?.registry.models || models.registry.models.length === 0) && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                        尚未训练候选模型，请先在「实验任务」执行 <code>pcb:train</code>。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Approval & Rollback Audit Log */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2">
              <div className="text-xs font-bold text-slate-800">批准 / 回退 / 关闭审计回执</div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto text-[11px]">
                {(models?.registry.approvalHistory ?? []).map((h, i) => (
                  <div key={`${h.at}-${i}`} className="border border-slate-100 rounded-lg p-2 bg-slate-50/70">
                    <div className="font-mono text-slate-700">
                      {h.at} · <strong>{h.action}</strong> · mode={h.mode} · model={h.modelId ?? 'none'}
                    </div>
                    <div className="text-slate-600">{h.note}（{h.actor}）</div>
                  </div>
                ))}
                {(!models?.registry.approvalHistory || models.registry.approvalHistory.length === 0) && (
                  <div className="text-slate-500">暂无批准或回退记录（默认关闭）。</div>
                )}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2">
              <div className="text-xs font-bold text-slate-800">最近旁路 / 辅助推理日志（shadow-log.jsonl）</div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto text-[11px]">
                {(models?.shadowLogs ?? []).slice().reverse().slice(0, 15).map((s, i) => (
                  <div key={`${s.at}-${i}`} className="border border-slate-100 rounded-lg p-2 bg-slate-50/70 font-mono">
                    <div>
                      {s.at} · {s.runId ? `[${s.runId}] ` : ''}{s.entryPoint ? `${s.entryPoint} · ` : ''}{s.mode} · {s.modelId ?? 'rules'} · {s.inferenceMs}ms
                    </div>
                    <div className="text-slate-600">
                      {s.fallbackUsed
                        ? `回退规则：${s.fallbackReason}`
                        : s.disagreed
                          ? `意见不同：rules=${s.rulesTopCandidateId} vs model=${s.modelTopCandidateId}`
                          : `与规则一致：${s.rulesTopCandidateId}`}
                    </div>
                  </div>
                ))}
                {(!models?.shadowLogs || models.shadowLogs.length === 0) && (
                  <div className="text-slate-500">暂无推理记录。</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileImage,
  Layers,
  LocateFixed,
  Play,
  Route,
  Ruler,
  ShieldCheck,
  Trash2,
  Wrench,
} from 'lucide-react';
import { evaluateBoardSelfReview } from '../lib/edaAnalyzer';
import type {
  AuditFinding,
  BoardReviewReport,
  CustomSkillProfile,
  DesignPatchAction,
  EdaProject,
  LlmClientConfig,
} from '../types/eda';

interface BoardReviewViewProps {
  project: EdaProject | null;
  activeSkill: CustomSkillProfile | null;
  llmConfig?: LlmClientConfig | null;
  onFocusFinding: (finding: AuditFinding) => void;
  onApplyPatch: (patch: DesignPatchAction) => void;
  onRequestImportProject: () => void;
}

export const BoardReviewView: React.FC<BoardReviewViewProps> = ({
  project,
  activeSkill,
  llmConfig = null,
  onFocusFinding,
  onApplyPatch,
  onRequestImportProject,
}) => {
  const [designGoal, setDesignGoal] = useState('');
  const [uploadedFile, setUploadedFile] = useState<{
    name: string;
    mimeType: string;
    base64: string;
    previewUrl?: string;
  } | null>(null);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [aiReport, setAiReport] = useState<BoardReviewReport | null>(null);
  const [activeDim, setActiveDim] = useState<'all' | 'schematic' | 'routing' | 'clearance' | 'pour'>('all');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const liveDeterministic = useMemo(
    () => (project ? evaluateBoardSelfReview(project, activeSkill) : null),
    [project, activeSkill]
  );

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const commaIdx = dataUrl.indexOf(',');
      const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
      const mimeType = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/png');
      setUploadedFile({
        name: file.name,
        mimeType,
        base64,
        previewUrl: mimeType.startsWith('image/') ? dataUrl : undefined,
      });
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleRunDeepReview = async () => {
    if (!project && !uploadedFile) {
      setErrorMsg('请先导入你的 EDA 工程，或上传原理图 / PCB 截图或 PDF 图纸。');
      return;
    }
    setRunning(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/review/board', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project,
          designGoal,
          imageBase64: uploadedFile?.base64,
          imageMimeType: uploadedFile?.mimeType,
          fileName: uploadedFile?.name,
          customSkill: activeSkill,
          llmConfig,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || '自绘板深度体检请求失败');
      }
      setAiReport(data.report as BoardReviewReport);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '请求异常');
    } finally {
      setRunning(false);
    }
  };

  const metrics = aiReport?.metrics ?? liveDeterministic?.metrics ?? null;
  const detFindings = aiReport?.deterministicFindings ?? liveDeterministic?.findings ?? [];

  const renderIssueList = (
    issues: Array<{
      severity: 'error' | 'warning' | 'info';
      title: string;
      detail: string;
      suggestion: string;
      refs: string[];
    }>
  ) => {
    if (issues.length === 0) {
      return (
        <div className="px-3 py-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>当前维度未发现明显功能阻断或工艺隐患。</span>
        </div>
      );
    }
    return (
      <div className="space-y-2.5">
        {issues.map((item, idx) => {
          const badgeCls =
            item.severity === 'error'
              ? 'bg-rose-50 text-rose-700 border-rose-200'
              : item.severity === 'warning'
              ? 'bg-amber-50 text-amber-800 border-amber-200'
              : 'bg-slate-100 text-slate-700 border-slate-200';
          const sevLabel = item.severity === 'error' ? '阻断风险' : item.severity === 'warning' ? '改进建议' : '提示';
          return (
            <div key={idx} className="p-3 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`px-1.5 py-0.5 text-[11px] font-medium border rounded-sm shrink-0 ${badgeCls}`}>
                    {sevLabel}
                  </span>
                  <span className="text-xs font-semibold text-slate-900">{item.title}</span>
                </div>
                {item.refs.length > 0 && (
                  <span className="text-[11px] font-mono text-slate-500">
                    {item.refs.join(', ')}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{item.detail}</p>
              <p className="text-xs text-slate-800 leading-relaxed">
                <span className="font-semibold text-slate-900">整改建议：</span>
                {item.suggestion}
              </p>
            </div>
          );
        })}
      </div>
    );
  };

  const verdictLabel =
    aiReport?.verdict === 'ready_for_fab'
      ? { text: '原理图与 Layout 整体可用，可直接投板前复核', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' }
      : aiReport?.verdict === 'critical_redesign'
      ? { text: '存在原理图功能缺陷或严重布线/碰撞风险，暂不建议投板', cls: 'bg-rose-50 text-rose-800 border-rose-200' }
      : { text: '基本功能可用，建议按清单优化局部电路与布线/铺铜后打样', cls: 'bg-amber-50 text-amber-800 border-amber-200' };

  return (
    <div className="bg-white border border-slate-200 rounded-xl h-full flex flex-col overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,application/pdf"
        onChange={handleFileSelected}
        className="hidden"
      />

      {/* Top Action & Input Header */}
      <div className="p-4 sm:p-5 border-b border-slate-200 space-y-3 bg-slate-50/40 shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm sm:text-base font-semibold text-slate-900">
              自绘板原理图功能与 PCB Layout 深度体检
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              面向你自己设计、绘制的原理图与 PCB：全面核验电路功能能否正常工作、电源/信号布线宽度与飞线、封装碰撞与板边间距、GND 铺铜与回流平面合理性。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <FileImage className="w-3.5 h-3.5" />
              <span>{uploadedFile ? '更换图纸' : '上传原理图/PCB 截图或 PDF'}</span>
            </button>

            {!project && (
              <button
                type="button"
                onClick={onRequestImportProject}
                className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>导入 .epro / 网表</span>
              </button>
            )}

            <button
              type="button"
              disabled={running || (!project && !uploadedFile)}
              onClick={handleRunDeepReview}
              className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{running ? '正在深度审板...' : '开始全面体检'}</span>
            </button>
          </div>
        </div>

        {/* Design Goal Input + Optional Attached Drawing */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center">
          <div className={uploadedFile ? 'lg:col-span-8' : 'lg:col-span-12'}>
            <input
              type="text"
              value={designGoal}
              onChange={(e) => setDesignGoal(e.target.value)}
              placeholder="可选：简述这块自绘板要实现什么功能（如：24V转5V+ESP32控制步进电机，Type-C下载），AI 将据此判断原理图功能是否完备"
              className="w-full min-h-[40px] px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          {uploadedFile && (
            <div className="lg:col-span-4 flex items-center justify-between gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-lg">
              <div className="flex items-center gap-2 min-w-0">
                {uploadedFile.previewUrl ? (
                  <img
                    src={uploadedFile.previewUrl}
                    alt={uploadedFile.name}
                    className="w-7 h-7 object-cover rounded border border-slate-200 shrink-0"
                  />
                ) : (
                  <FileImage className="w-4 h-4 text-blue-600 shrink-0" />
                )}
                <span className="text-xs text-slate-700 truncate font-mono">{uploadedFile.name}</span>
              </div>
              <button
                type="button"
                aria-label="移除图纸"
                onClick={() => setUploadedFile(null)}
                className="p-1.5 text-slate-400 hover:text-rose-600 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Main Scrollable Report Content */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
        {!project && !uploadedFile && !aiReport ? (
          <div className="py-12 text-center space-y-3 max-w-lg mx-auto">
            <ShieldCheck className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="text-sm font-semibold text-slate-900">两种方式提交你的自绘板进行体检</div>
            <p className="text-xs text-slate-500 leading-relaxed">
              1. 导入嘉立创EDA工程 (.epro / .esch / .epcb / KiCad .net / JSON)，立即获取确定性几何规则扫描 + AI 功能深度审查；
              <br />
              2. 也可以直接点击上方「上传原理图/PCB 截图或 PDF」，无需导出工程文件即可由多模态审板引擎检查功能、布线、间距与铺铜。
            </p>
          </div>
        ) : (
          <>
            {/* 4-Dimension Deterministic Quantitative Score Strip */}
            {metrics && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/40">
                  <div className="text-[11px] text-slate-500 flex items-center justify-between">
                    <span>原理图功能可用性</span>
                    <Cpu className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
                    {metrics.schematicScore}
                    <span className="text-xs font-normal text-slate-400"> / 100</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600 tabular-nums">
                    缺供电源 {metrics.powerRailsWithoutSource.length} · 缺去耦 {metrics.powerRailsWithoutDecoupling.length} · 晶振电容 {metrics.crystalsWithoutLoadCaps.length}
                  </div>
                </div>

                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/40">
                  <div className="text-[11px] text-slate-500 flex items-center justify-between">
                    <span>Layout 与布线合理性</span>
                    <Route className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
                    {metrics.routingScore}
                    <span className="text-xs font-normal text-slate-400"> / 100</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600 tabular-nums">
                    未布线飞线 {metrics.unroutedNets.length} 条 · 偏细电源线 {metrics.thinPowerTracks.length} 条
                  </div>
                </div>

                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/40">
                  <div className="text-[11px] text-slate-500 flex items-center justify-between">
                    <span>封装碰撞与安全间距</span>
                    <Ruler className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
                    {metrics.clearanceScore}
                    <span className="text-xs font-normal text-slate-400"> / 100</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600 tabular-nums">
                    碰撞 {metrics.footprintCollisions.length} · 板边越界 {metrics.boardEdgeViolations.length} · 最小线距(估算){' '}
                    {metrics.minTrackClearanceMm !== null ? `${metrics.minTrackClearanceMm}mm` : '—'}
                  </div>
                </div>

                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/40">
                  <div className="text-[11px] text-slate-500 flex items-center justify-between">
                    <span>铺铜覆盖与回流平面</span>
                    <Layers className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                  <div className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
                    {metrics.pourScore}
                    <span className="text-xs font-normal text-slate-400"> / 100</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600 tabular-nums">
                    顶 {metrics.topPourCoveragePct}% / 底 {metrics.bottomPourCoveragePct}% · 铜皮冲突 {metrics.zoneConflicts.length}
                  </div>
                </div>
              </div>
            )}

            {/* AI Holistic Functional & Layout Verdict */}
            {aiReport ? (
              <div className="space-y-5">
                <div className={`p-4 rounded-xl border space-y-2 ${verdictLabel.cls}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs sm:text-sm font-semibold">{verdictLabel.text}</div>
                    <span className="text-[11px] font-mono opacity-80">生成时间 {aiReport.generatedAt}</span>
                  </div>
                  <p className="text-xs leading-relaxed opacity-95">{aiReport.verdictSummary}</p>
                  <div className="pt-2 border-t border-current/15 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="font-semibold">识别到的板卡功能定位：</span>
                      {aiReport.inferredFunction}
                    </div>
                    <div>
                      <span className="font-semibold">
                        可用性结论（{aiReport.usabilityAssessment.usable ? '功能链路完整可用' : '存在关键缺失，直接打样不可用'}）：
                      </span>
                      {aiReport.usabilityAssessment.reason}
                    </div>
                  </div>
                  {aiReport.usabilityAssessment.missingBlocks.length > 0 && (
                    <div className="text-xs pt-1">
                      <span className="font-semibold">缺失的关键电路模块：</span>
                      {aiReport.usabilityAssessment.missingBlocks.join('、')}
                    </div>
                  )}
                </div>

                {/* Priority Actions Table */}
                {aiReport.priorityActions.length > 0 && (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-900">
                      投板前优先整改清单 ({aiReport.priorityActions.length})
                    </div>
                    <div className="divide-y divide-slate-200">
                      {aiReport.priorityActions.map((act, i) => (
                        <div key={i} className="p-3 flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3 text-xs">
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`px-1.5 py-0.5 font-mono text-[11px] font-semibold border rounded-sm ${
                                act.priority === 'P0'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : act.priority === 'P1'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {act.priority}
                            </span>
                            <span className="font-medium text-slate-700">{act.area}</span>
                          </div>
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="font-semibold text-slate-900">{act.action}</div>
                            <div className="text-slate-500 leading-relaxed">{act.reason}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Dimension Filter Bar */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {(
                    [
                      ['all', '全部维度'],
                      ['schematic', `原理图功能 (${aiReport.schematicReview.issues.length})`],
                      ['routing', `Layout 与布线 (${aiReport.routingReview.issues.length})`],
                      ['clearance', `间距与碰撞 (${aiReport.clearanceReview.issues.length})`],
                      ['pour', `铺铜与平面 (${aiReport.pourReview.issues.length})`],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setActiveDim(k)}
                      className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors ${
                        activeDim === k
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* 1. Schematic Functional Rationality */}
                {(activeDim === 'all' || activeDim === 'schematic') && (
                  <section className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs sm:text-sm font-semibold text-slate-900">1. 原理图功能合理性与电路可用性</h3>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{aiReport.schematicReview.summary}</p>
                    {aiReport.schematicReview.strengths.length > 0 && (
                      <div className="text-xs text-emerald-800 bg-emerald-50/50 border border-emerald-200/80 rounded-lg px-3 py-2">
                        <span className="font-semibold">合理之处：</span>
                        {aiReport.schematicReview.strengths.join('；')}
                      </div>
                    )}
                    {renderIssueList(
                      aiReport.schematicReview.issues.map((it) => ({ ...it, refs: it.designators }))
                    )}
                  </section>
                )}

                {/* 2. PCB Layout & Routing */}
                {(activeDim === 'all' || activeDim === 'routing') && (
                  <section className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <h3 className="text-xs sm:text-sm font-semibold text-slate-900">2. PCB Layout 与布线载流审查</h3>
                    <p className="text-xs text-slate-600 leading-relaxed">{aiReport.routingReview.summary}</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                        <div className="font-semibold text-slate-800 mb-1">电源线宽与载流热环路</div>
                        <div className="text-slate-600 leading-relaxed">{aiReport.routingReview.powerAndCurrentNotes}</div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                        <div className="font-semibold text-slate-800 mb-1">信号线与过孔拓扑</div>
                        <div className="text-slate-600 leading-relaxed">{aiReport.routingReview.signalRoutingNotes}</div>
                      </div>
                    </div>
                    {renderIssueList(
                      aiReport.routingReview.issues.map((it) => ({ ...it, refs: it.nets }))
                    )}
                  </section>
                )}

                {/* 3. Clearances & Collisions */}
                {(activeDim === 'all' || activeDim === 'clearance') && (
                  <section className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <h3 className="text-xs sm:text-sm font-semibold text-slate-900">3. 安全间距、器件碰撞与板边规则</h3>
                    <p className="text-xs text-slate-600 leading-relaxed">{aiReport.clearanceReview.summary}</p>
                    {renderIssueList(
                      aiReport.clearanceReview.issues.map((it) => ({ ...it, refs: it.targets }))
                    )}
                  </section>
                )}

                {/* 4. Copper Pour & Return Plane */}
                {(activeDim === 'all' || activeDim === 'pour') && (
                  <section className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <h3 className="text-xs sm:text-sm font-semibold text-slate-900">4. 铺铜规划、回流平面与净空隔离</h3>
                    <p className="text-xs text-slate-600 leading-relaxed">{aiReport.pourReview.summary}</p>
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                      <span className="font-semibold text-slate-800">地平面与回流评估：</span>
                      <span className="text-slate-600">{aiReport.pourReview.returnPlaneNotes}</span>
                    </div>
                    {renderIssueList(
                      aiReport.pourReview.issues.map((it) => ({ ...it, refs: it.zones }))
                    )}
                  </section>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-slate-900">
                    已完成确定性预检（下方展示网表与几何规则问题），点击「开始全面体检」可追加 AI 电路功能合理性与图纸级语义审查
                  </div>
                  <div className="text-xs text-slate-500">
                    AI 审查将核对：原理图功能能否正常工作、电源拓扑与电平匹配、USB/Type-C/复位外围完整性，以及 Layout/铺铜工程优化建议。
                  </div>
                </div>
                <button
                  type="button"
                  disabled={running}
                  onClick={handleRunDeepReview}
                  className="min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0"
                >
                  {running ? '分析中...' : '运行 AI 深度审板'}
                </button>
              </div>
            )}

            {/* Deterministic Self-Board Findings List (Interactive Canvas Locate + 1-Click Patch) */}
            {detFindings.length > 0 && (
              <section className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900">
                    确定性几何与规则检出明细 ({detFindings.length})
                  </span>
                  <span className="text-slate-500 tabular-nums">
                    错误 {detFindings.filter((f) => f.severity === 'error').length} · 警告{' '}
                    {detFindings.filter((f) => f.severity === 'warning').length}
                  </span>
                </div>
                <div className="divide-y divide-slate-200">
                  {detFindings.map((f, fIdx) => (
                    <div key={`${f.id}-${fIdx}`} className="p-3.5 space-y-1.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          {f.severity === 'error' ? (
                            <AlertOctagon className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          )}
                          <div>
                            <div className="text-xs font-semibold text-slate-900">
                              <span className="font-mono text-slate-500 mr-1.5">[{f.code}]</span>
                              {f.title}
                            </div>
                            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{f.description}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => onFocusFinding(f)}
                            className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
                          >
                            <LocateFixed className="w-3.5 h-3.5" />
                            <span>定位画布</span>
                          </button>
                          {f.patchAction && (
                            <button
                              type="button"
                              onClick={() => onApplyPatch(f.patchAction!)}
                              className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                            >
                              <Wrench className="w-3.5 h-3.5" />
                              <span>一键修复</span>
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="text-xs text-slate-700 pl-6">
                        <span className="font-medium text-slate-900">建议：</span>
                        {f.fixSuggestion}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};

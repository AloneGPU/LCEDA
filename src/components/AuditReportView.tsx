import React, { useState } from 'react';
import {
  Info,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  ShieldCheck,
  Terminal,
  Wrench,
} from 'lucide-react';
import { runCoDesignAuditWithReport } from '../lib/edaAnalyzer';
import type { AuditFinding, AuditReportBundle, DesignPatchAction, EdaProject } from '../types/eda';

interface AuditReportViewProps {
  project: EdaProject;
  findings: AuditFinding[];
  reportBundle?: AuditReportBundle;
  onFocusFinding: (finding: AuditFinding) => void;
  onApplyPatch: (patch: DesignPatchAction) => void;
  /** Highlight + pan to the real object inside 嘉立创EDA (official APIs). */
  onLocateInEditor?: (finding: AuditFinding) => void;
  /** Ask the official repair engine for a plan, then apply it after confirmation. */
  onRepairInEditor?: (finding: AuditFinding) => void;
  /** True while an editor round-trip is running, to disable buttons. */
  editorBusy?: boolean;
}

const DOMAIN_LABELS: Record<AuditFinding['domain'], string> = {
  ERC: '原理图 ERC',
  DATASHEET: '手册规则校验',
  CO_DESIGN: '原理图↔PCB 协同',
  PCB_SI: 'PCB 信号/电源完整性',
  DFM: '嘉立创 DFM 工艺',
};

export const AuditReportView: React.FC<AuditReportViewProps> = ({
  project,
  findings,
  reportBundle,
  onFocusFinding,
  onApplyPatch,
  onLocateInEditor,
  onRepairInEditor,
  editorBusy,
}) => {
  const [domainFilter, setDomainFilter] = useState<'ALL' | AuditFinding['domain']>('ALL');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'error' | 'warning' | 'info'>('ALL');
  const [search, setSearch] = useState('');
  const [showCoverage, setShowCoverage] = useState(false);

  const bundle = reportBundle ?? runCoDesignAuditWithReport(project);
  const effectiveFindings = reportBundle ? bundle.findings : findings;

  const filtered = effectiveFindings.filter((f) => {
    if (domainFilter !== 'ALL' && f.domain !== domainFilter) return false;
    if (severityFilter !== 'ALL' && f.severity !== severityFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        f.title.toLowerCase().includes(q) ||
        f.description.toLowerCase().includes(q) ||
        f.affectedDesignators.some((d) => d.toLowerCase().includes(q)) ||
        f.affectedNets.some((n) => n.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const errorCount = effectiveFindings.filter((f) => f.severity === 'error').length;
  const warnCount = effectiveFindings.filter((f) => f.severity === 'warning').length;
  const uniqueNets = new Set(
    project.schematic.components.flatMap((c) => c.pins.map((p) => p.net).filter(Boolean))
  ).size;

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col lg:h-full">
      {/* Header & Summary Strip */}
      <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">协同分析引擎报告 (ERC / 手册 / SI / DFM)</h2>
          <div className="flex flex-wrap items-center gap-3 mt-1 text-xs text-slate-500 tabular-nums">
            <span className="text-rose-700 font-medium">严重错误: {errorCount} 项</span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-700 font-medium">设计警告: {warnCount} 项</span>
            <span className="text-blue-700">提示 {effectiveFindings.filter(f=>f.severity === 'info').length} 项</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-slate-800 font-medium">
              布局质量评分: {bundle.geometryMetrics.layoutScore}/100
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-slate-500">快照 {bundle.snapshotId}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索位号、网络或规则代码..."
            className="px-3 py-2 sm:py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 w-full sm:w-52"
          />

          <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
            {(['ALL', 'error', 'warning','info'] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  severityFilter === sev
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {sev === 'ALL' ? '全部等级' : sev === 'error' ? '仅错误' : sev === 'info' ? '仅提示' : '仅警告'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 3-Source Fused Analysis Engine Status */}
      <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/40 text-xs">
        <div className="px-5 py-2.5 flex items-center justify-between tabular-nums">
          <span className="text-slate-500">1. Datasheet 规则库</span>
          <span className="font-mono font-medium text-slate-900">{project.datasheets.length} 份手册规则已绑定</span>
        </div>
        <div className="px-5 py-2.5 flex items-center justify-between tabular-nums">
          <span className="text-slate-500">2. 原理图网表</span>
          <span className="font-mono font-medium text-slate-900">
            {project.schematic.components.length} 器件 · {uniqueNets} 网络
          </span>
        </div>
        <div className="px-5 py-2.5 flex items-center justify-between tabular-nums">
          <span className="text-slate-500">3. PCB 物理与几何</span>
          <span className="font-mono font-medium text-slate-900">
            {project.pcb.footprints.length} 封装 ·{' '}
            {bundle.geometryMetrics.minTrackClearanceMm !== null
              ? `最小线距(估算) ${bundle.geometryMetrics.minTrackClearanceMm}mm`
              : `${project.pcb.tracks.length} 走线`}
          </span>
        </div>
      </div>

      {/* Verification Scope Disclaimer & Expandable Coverage Matrix */}
      <div className="border-b border-slate-200 bg-amber-50/50 px-5 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-slate-700">
            <ShieldCheck className="w-3.5 h-3.5 text-amber-700 shrink-0" />
            <span>{bundle.disclaimer}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowCoverage((v) => !v)}
            className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium whitespace-nowrap shrink-0"
          >
            {showCoverage ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <span>检查覆盖边界 ({bundle.coverageSummary.length})</span>
          </button>
        </div>

        {showCoverage && (
          <div className="mt-2.5 pt-2.5 border-t border-amber-200/70 grid grid-cols-1 md:grid-cols-2 gap-2">
            {bundle.coverageSummary.map((item) => (
              <div key={item.area} className="bg-white border border-slate-200 rounded-md px-3 py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">{item.area}</span>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      item.status === 'covered'
                        ? 'text-emerald-700'
                        : item.status === 'partially_covered'
                        ? 'text-amber-700'
                        : 'text-rose-700'
                    }`}
                  >
                    {item.status === 'covered'
                      ? '已覆盖'
                      : item.status === 'partially_covered'
                      ? '部分覆盖'
                      : '未覆盖'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  {item.method} · {item.note}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Domain Filter Bar */}
      <div className="px-5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center gap-1.5">
        {(['ALL', 'ERC', 'DATASHEET', 'CO_DESIGN', 'PCB_SI', 'DFM'] as const).map((dom) => (
          <button
            key={dom}
            type="button"
            onClick={() => setDomainFilter(dom)}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              domainFilter === dom
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
            }`}
          >
            {dom === 'ALL' ? '全部检查域' : DOMAIN_LABELS[dom]}
          </button>
        ))}
      </div>

      {/* Findings List */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
        {filtered.length === 0 ? (
          <div className="py-16 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
            <div className="text-sm font-medium text-slate-900">当前筛选条件下无未解决的违例项</div>
            <p className="text-xs text-slate-500">可切换检查域、等级或清除搜索词，查看其他结果。</p>
          </div>
        ) : (
          filtered.map((finding, idx) => {
            const isError = finding.severity === 'error';
            const info = finding.severity === 'info';
            return (
              <div key={`${finding.id}-${idx}`} className="p-5 hover:bg-slate-50/60 transition-colors space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          isError ? 'text-rose-700' : info ? 'text-blue-700' : 'text-amber-700'
                        }`}
                      >
                        {info ? <Info size={14}/> : isError ? (
                          <AlertOctagon className="w-3.5 h-3.5" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5" />
                        )}
                        <span>{isError ? '严重错误' : info ? '提示' : '警告'}</span>
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="font-mono text-slate-600">{finding.code}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-slate-600">{DOMAIN_LABELS[finding.domain]}</span>
                      {finding.affectedDesignators.length > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono text-slate-700">
                            器件: {finding.affectedDesignators.join(', ')}
                          </span>
                        </>
                      )}
                      {finding.affectedNets.length > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono text-blue-700">
                            网络: {finding.affectedNets.join(', ')}
                          </span>
                        </>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900">{finding.title}</h3>
                    <p className="text-xs text-slate-600 leading-relaxed">{finding.description}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onFocusFinding(finding)}
                      className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap shrink-0"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                      <span>定位画布</span>
                    </button>
                    {onLocateInEditor && (
                      <button
                        type="button"
                        disabled={editorBusy}
                        onClick={() => onLocateInEditor(finding)}
                        title="调用官方 API：pcb_SelectControl.doSelectPrimitives + pcb_Document.navigateToCoordinates"
                        className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                        <span>EDA 精确定位</span>
                      </button>
                    )}
                    {onRepairInEditor && (
                      <button
                        type="button"
                        disabled={editorBusy}
                        onClick={() => onRepairInEditor(finding)}
                        title="生成官方 API 修复计划，确认后在编辑器内真实执行（命令组内可一键撤销）"
                        className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span>修复方案</span>
                      </button>
                    )}
                    {finding.patchAction && (
                      <button
                        type="button"
                        onClick={() => onApplyPatch(finding.patchAction!)}
                        className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span>本地修复</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700 space-y-1.5">
                  <div>
                    <span className="font-semibold text-slate-900">工程修复建议：</span>
                    {finding.fixSuggestion}
                  </div>
                  {finding.evidenceRefs && finding.evidenceRefs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span className="font-medium text-slate-700">证据引用:</span>
                      {finding.evidenceRefs.map((ev, idx) => (
                        <span key={`${ev.sourceId}-${idx}`} className="font-mono text-slate-600">
                          [{ev.sourceType}] {ev.label}
                          {idx < finding.evidenceRefs!.length - 1 ? ' ·' : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  {(finding.patchAction?.cliScript || finding.cliPatchScript) && (
                    <div className="flex items-center gap-2 font-mono text-[11px] text-slate-600 bg-white border border-slate-200 rounded px-2.5 py-1.5 overflow-x-auto">
                      <Terminal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <code>{finding.patchAction?.cliScript ?? finding.cliPatchScript}</code>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

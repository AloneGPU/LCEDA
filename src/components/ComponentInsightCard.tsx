import React, { useEffect, useState } from 'react';
import { BookOpen, Check, CircleHelp, Download, GitCompareArrows, LoaderCircle, Save, ShieldCheck, Sparkles } from 'lucide-react';
import type { AssemblyChoice, AssemblyDecision, CircuitInsight, ComponentModelComparison } from '../lib/circuitInsight';

interface ComponentInsightCardProps {
  insight: CircuitInsight;
  decision?: AssemblyDecision;
  onSave: (decision: AssemblyDecision) => void;
  onExport: () => void;
  onShare: () => void;
  comparisonModel?: string;
  onCompare?: () => Promise<ComponentModelComparison>;
}

const choiceLabels: Record<AssemblyChoice, string> = {
  keep: '应保留',
  omit_candidate: '省装候选',
  needs_review: '待确认',
};

export const ComponentInsightCard: React.FC<ComponentInsightCardProps> = ({
  insight,
  decision,
  onSave,
  onExport,
  onShare,
  comparisonModel,
  onCompare,
}) => {
  const [choice, setChoice] = useState<AssemblyChoice>(decision?.choice ?? 'needs_review');
  const [feature, setFeature] = useState(decision?.feature ?? '');
  const [noDebug, setNoDebug] = useState(decision?.noDebug ?? false);
  const [noAcceptance, setNoAcceptance] = useState(decision?.noAcceptance ?? false);
  const [comparison, setComparison] = useState<ComponentModelComparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [comparisonError, setComparisonError] = useState<string | null>(null);

  useEffect(() => {
    setChoice(decision?.choice ?? 'needs_review');
    setFeature(decision?.feature ?? '');
    setNoDebug(decision?.noDebug ?? false);
    setNoAcceptance(decision?.noAcceptance ?? false);
    setComparison(null);
    setComparisonError(null);
  }, [decision, insight.signature]);

  const canMarkOmit = insight.allowOmitCandidate && noDebug && noAcceptance && feature.trim().length > 0;
  const isDirty = decision
    ? choice !== decision.choice || feature !== decision.feature || noDebug !== decision.noDebug || noAcceptance !== decision.noAcceptance
    : choice !== 'needs_review' || Boolean(feature.trim()) || noDebug || noAcceptance;
  const evidenceItems = insight.evidence.length ? insight.evidence : ['当前工程未提供可引用的引脚网络或器件数据手册信息。'];

  const runComparison = async () => {
    if (!onCompare || comparing) return;
    setComparing(true);
    setComparisonError(null);
    try {
      setComparison(await onCompare());
    } catch (error) {
      setComparisonError(error instanceof Error ? error.message : '双模型点读失败');
    } finally {
      setComparing(false);
    }
  };

  return (
    <section className="max-h-[24rem] shrink-0 overflow-y-auto rounded-2xl border border-slate-200 bg-white text-xs shadow-[0_12px_34px_-22px_rgba(15,23,42,.45)]" aria-label={`${insight.component.designator} 电路点读`}>
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-t-2xl border-b border-blue-100 bg-gradient-to-r from-slate-50 via-blue-50/70 to-indigo-50/70 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white text-blue-700 shadow-sm ring-1 ring-blue-100"><Sparkles className="h-4 w-4" /></div>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-bold tracking-tight text-slate-900">{insight.component.designator} · {insight.component.value || insight.component.name}</h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
              <span>{insight.component.footprint}</span>
              <span aria-hidden="true">·</span>
              <span>{insight.evidence.length} 条工程证据</span>
            </div>
          </div>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${insight.confidence === 'high' ? 'bg-emerald-100 text-emerald-800' : insight.confidence === 'medium' ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'}`}>
          {insight.confidence === 'high' ? '连接关系明确' : insight.confidence === 'medium' ? '部分连接信息' : '需要补充资料'}
        </span>
      </header>

      <div className="grid gap-3 p-3 xl:grid-cols-[1.1fr_.9fr]">
        <div className="rounded-xl border border-slate-200 bg-slate-50/75 p-3">
          <div className="mb-2 flex items-center gap-2 font-semibold text-slate-800"><BookOpen className="h-3.5 w-3.5 text-blue-700" />连接分析与证据</div>
          <p className="text-[11px] leading-relaxed text-slate-800">{insight.summary}</p>
          <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500">{insight.topologyNote}</p>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {evidenceItems.slice(0, 10).map((item, index) => <li key={`${index}-${item}`} className="rounded-lg border border-slate-200/80 bg-white px-2 py-1.5 text-[10px] leading-snug text-slate-600">{item}</li>)}
          </ul>
          {insight.relatedComponents.length > 0 && (
            <p className="mt-2 text-[10px] text-slate-500">
              <span className="font-semibold text-slate-700">相关器件 </span>{insight.relatedComponents.map((part) => `${part.designator} (${part.value || part.name})`).join('、')}
            </p>
          )}
        </div>

        <div className="rounded-xl border border-amber-200/80 bg-gradient-to-br from-amber-50/90 to-white p-3">
          <div className="mb-2 flex items-center gap-2 font-semibold text-slate-800"><ShieldCheck className="h-3.5 w-3.5 text-amber-700" />装配决策</div>
          <p className="mb-2 text-[10px] leading-relaxed text-slate-600">{insight.assemblyHint}</p>
          {insight.allowOmitCandidate && (
            <p className="mb-1 text-[10px] text-slate-600">
              此判断会同时记录：{insight.assemblyTargets.map((part) => part.designator).join('、')}。
            </p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {(['keep', 'omit_candidate', 'needs_review'] as AssemblyChoice[]).map((item) => {
              const disabled = item === 'omit_candidate' && !insight.allowOmitCandidate;
              return (
                <button
                  key={item}
                  type="button"
                  disabled={disabled}
                  onClick={() => setChoice(item)}
                  className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${choice === item ? 'border-blue-600 bg-blue-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/60'}`}
                  title={disabled ? '省装候选需识别到适用支路，并确认用途、调试和验收均不依赖该功能' : undefined}
                >
                  {choice === item && <Check className="mr-1 inline h-3 w-3" />}{choiceLabels[item]}
                </button>
              );
            })}
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto]">
            <input
              value={feature}
              onChange={(event) => setFeature(event.target.value)}
              placeholder="要评估的产品功能，例如状态指示灯"
              className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              maxLength={120}
            />
            <button
              type="button"
              disabled={choice === 'omit_candidate' && !canMarkOmit}
              onClick={() => onSave({
                choice,
                feature: feature.trim(),
                noDebug,
                noAcceptance,
                signature: insight.signature,
                affectedComponents: insight.assemblyTargets.map((part) => ({
                  designator: part.designator,
                  signature: insight.assemblyTargetSignatures[part.designator],
                })),
                updatedAt: new Date().toISOString(),
              })}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-[10px] font-semibold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Save className="h-3 w-3" />保存方案
            </button>
          </div>
          {insight.allowOmitCandidate && (
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2 rounded-lg bg-white/80 p-2 text-[10px] text-slate-700">
              <label className="inline-flex items-center gap-1">
                <input type="checkbox" checked={noDebug} onChange={(event) => setNoDebug(event.target.checked)} />
                调试不依赖此功能
              </label>
              <label className="inline-flex items-center gap-1">
                <input type="checkbox" checked={noAcceptance} onChange={(event) => setNoAcceptance(event.target.checked)} />
                生产验收不依赖此功能
              </label>
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {isDirty ? (
              <div className="text-[10px] font-medium text-amber-700">有未保存的修改</div>
            ) : decision ? (
              <div className="text-[10px] font-medium text-emerald-700">已保存 {choiceLabels[decision.choice]} · {new Date(decision.updatedAt).toLocaleString('zh-CN')}</div>
            ) : null}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
              {onCompare && comparisonModel && (
                <button type="button" onClick={() => void runComparison()} disabled={comparing} className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-700 hover:text-indigo-900 disabled:opacity-50">
                  {comparing ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <GitCompareArrows className="h-3 w-3" />}
                  {comparing ? '正在对照…' : `双模型分析 · ${comparisonModel}`}
                </button>
              )}
              <button type="button" onClick={onShare} className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-700 hover:text-blue-900">
                <Download className="h-3 w-3" />离线分享 HTML
              </button>
              <button type="button" onClick={onExport} className="text-[10px] font-semibold text-slate-600 hover:text-slate-900">
                导出装配 CSV
              </button>
            </div>
          </div>
          {comparisonError && <p role="alert" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[10px] text-rose-800">{comparisonError}</p>}
          {comparison && (
            <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3">
              <div className="mb-2 flex items-center gap-2 font-semibold text-indigo-950"><GitCompareArrows className="h-3.5 w-3.5" />两种模型的独立意见</div>
              <div className="grid gap-2 lg:grid-cols-2">
                {[comparison.primary, comparison.comparison].map((opinion) => (
                  <article key={opinion.model} className="rounded-lg border border-indigo-100 bg-white p-2.5">
                    <div className="mb-1 text-[10px] font-bold text-slate-800">{opinion.model}</div>
                    {opinion.error ? (
                      <p className="rounded-md bg-rose-50 px-2 py-1.5 text-[10px] leading-relaxed text-rose-800">该模型未能完成本次分析 · {opinion.error}</p>
                    ) : (
                      <>
                        <p className="text-[10px] leading-relaxed text-slate-700">{opinion.interpretation}</p>
                        {opinion.omissionRisks.length > 0 && <p className="mt-1.5 text-[10px] text-amber-800">省装风险 · {opinion.omissionRisks.join('；')}</p>}
                        {opinion.unknowns.length > 0 && <p className="mt-1 text-[10px] text-slate-500">未确认 · {opinion.unknowns.join('；')}</p>}
                        {opinion.evidenceRefs.length > 0 && <ul className="mt-1.5 space-y-1">{opinion.evidenceRefs.map((fact) => <li key={fact} className="rounded bg-emerald-50 px-2 py-1 text-[9px] leading-snug text-emerald-900">已匹配工程证据 · {fact}</li>)}</ul>}
                      </>
                    )}
                  </article>
                ))}
              </div>
              <p className="mt-2 text-[9px] leading-relaxed text-slate-500">{comparison.disclaimer}</p>
            </div>
          )}
        </div>
      </div>

      <div className="mt-2 flex items-start gap-1 text-[10px] leading-relaxed text-slate-500">
        <CircleHelp className="mt-0.5 h-3 w-3 shrink-0" />
        方案只保存在本机浏览器，供 BOM/装配讨论使用，不会修改原理图、PCB 或正式 BOM。名称和网表只能证明已观察到的连接，不能替代数据手册、电气计算及人工复核。
      </div>
    </section>
  );
};

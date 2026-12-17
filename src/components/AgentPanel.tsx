import React, { useState } from 'react';
import { Send, Wrench, Terminal, Check, Copy, Play, Loader2, ChevronDown, ChevronRight, PenTool, ListChecks, Sparkles, CheckCircle2, AlertTriangle, Trash2, ShieldCheck } from 'lucide-react';
import type {
  AgentMessage,
  CustomSkillProfile,
  DesignDrawingAction,
  DesignPatchAction,
  DesignPlanAction,
  EdaProject,
  LiveOptimizationReport,
  PreTapeoutReviewReport,
} from '../types/eda';

interface AgentPanelProps {
  project: EdaProject | null;
  activeSkill?: CustomSkillProfile | null;
  messages: AgentMessage[];
  isRunning: boolean;
  bridgeConnected: boolean;
  optimizingLoop?: boolean;
  preTapeoutBusy?: boolean;
  onRunContinuousOptimization?: () => void;
  onRunPreTapeoutReview?: () => void;
  onTogglePreTapeoutCheck?: (messageId: string, itemId: string) => void;
  onClearMessages?: () => void;
  onSendPrompt: (prompt: string) => void;
  onApplyPatch: (patch: DesignPatchAction) => void;
  onApplyDrawing: (drawing: DesignDrawingAction) => void;
}

const REVIEW_PROMPTS = [
  '结合已导入的芯片手册，全面审查当前原理图与 PCB 的协同设计缺陷',
  '核对当前工程电源轨分压精度、去耦电容距离与开关环路安全性',
  '检查全部 PCB 走线安全间距、过孔孔径及嘉立创 DFM 合规性，生成修复脚本',
];

const DRAW_PROMPTS = [
  '参考当前原理图的电源轨和空闲引脚，追加 SHT30 I2C 温湿度传感器与 4.7kΩ 上拉并自动避让布局布线',
  '帮我设计并绘制一个 Type-C 供电的 STM32F103C8T6 + CH340C 最小系统板原理图与 PCB',
  '绘制一颗 TPS54302 12V 转 5V 3A 降压电源模块原理图与 PCB 布局布线',
  '在当前工程追加一路 WS2812B 指示灯与 330Ω 限流电阻并完成 PCB 布线',
];

const QUICK_BLOCKS: Array<{ id: string; label: string }> = [
  { id: 'usb_typec_5v', label: 'Type-C 5V+ESD' },
  { id: 'ldo_ams1117_3v3', label: 'AMS1117-3.3' },
  { id: 'buck_tps54302_5v', label: 'TPS54302 Buck' },
  { id: 'uart_ch340c', label: 'CH340C 串口' },
  { id: 'i2c_sensor_sht30', label: 'SHT30 I2C' },
  { id: 'mcu_esp32_s3_core', label: 'ESP32-S3 核心' },
  { id: 'ws2812b_led', label: 'WS2812B LED' },
];

export const AgentPanel: React.FC<AgentPanelProps> = ({
  project,
  activeSkill = null,
  messages,
  isRunning,
  bridgeConnected,
  optimizingLoop = false,
  preTapeoutBusy = false,
  onRunContinuousOptimization,
  onRunPreTapeoutReview,
  onTogglePreTapeoutCheck,
  onClearMessages,
  onSendPrompt,
  onApplyPatch,
  onApplyDrawing,
}) => {
  const [input, setInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [appliedPatches, setAppliedPatches] = useState<Set<string>>(new Set());
  const [appliedDrawings, setAppliedDrawings] = useState<Set<string>>(new Set());
  const [expandedTraces, setExpandedTraces] = useState<Set<string>>(new Set());
  const [localBusy, setLocalBusy] = useState<string | null>(null);
  const [localSummary, setLocalSummary] = useState<string | null>(null);
  const [advancingStageId, setAdvancingStageId] = useState<string | null>(null);
  const [advancedDrawings, setAdvancedDrawings] = useState<Record<string, DesignDrawingAction>>({});
  const [expandedPlanPins, setExpandedPlanPins] = useState<Set<string>>(new Set());

  const handleAdvanceStage = async (rootId: string, draw: DesignDrawingAction, nextStage: 'placement' | 'routing') => {
    setAdvancingStageId(rootId);
    try {
      const resp = await fetch('/api/v1/tools/staged-design', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project,
          mode: draw.mode,
          stage: nextStage,
          label: draw.label,
          description: draw.description,
          components: draw.schematicComponents,
          preserveFootprints: draw.pcbFootprints,
          boardWidthMm: draw.board?.widthMm,
          boardHeightMm: draw.board?.heightMm,
          boardShape: draw.board?.shape,
          layers: draw.board?.layers,
          includeGndPour: Boolean(draw.pcbZones && draw.pcbZones.length > 0) || nextStage === 'routing',
          customPads: draw.pcbCustomPads,
          customSkill: activeSkill,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok || !data?.drawing) {
        setLocalSummary(`阶段推进失败: ${data?.error || '请求异常'}`);
        return;
      }
      const nextDrawing = data.drawing as DesignDrawingAction;
      setAdvancedDrawings((prev) => ({ ...prev, [rootId]: nextDrawing }));
      onApplyDrawing(nextDrawing);
      setLocalSummary(
        `已推进至「${nextStage === 'placement' ? 'PCB 预布局' : '本地双层走线预览'}」阶段（${
          nextDrawing.pcbFootprints?.length ?? 0
        } 封装 / ${nextDrawing.pcbTracks?.length ?? 0} 走线）。`
      );
    } catch (err) {
      setLocalSummary(`阶段推进异常: ${err instanceof Error ? err.message : '网络错误'}`);
    } finally {
      setAdvancingStageId(null);
    }
  };

  const renderPlanCard = (plan: DesignPlanAction) => {
    const pinsOpen = expandedPlanPins.has(plan.id);
    const bomSummary = plan.bomPlan
      .map((b) => `${b.designator}:${b.value || b.name}${b.lcscPart ? `(${b.lcscPart})` : ''}`)
      .join('，');
    return (
      <div className="p-3 rounded-lg border border-blue-200 bg-blue-50/40 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-900">
              <ListChecks className="w-4 h-4 text-blue-700 shrink-0" />
              <span>{plan.title}</span>
              <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-blue-100 text-blue-800">
                待确认工程方案
              </span>
              <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-slate-100 text-slate-700 tabular-nums">
                {plan.boardSpec.widthMm}×{plan.boardSpec.heightMm}mm · {plan.boardSpec.layers}层
              </span>
            </div>
            {plan.summary && <div className="text-[11px] text-slate-600 mt-1">{plan.summary}</div>}
          </div>
        </div>

        {plan.powerTree.length > 0 && (
          <div className="text-[11px] bg-white/90 border border-blue-100 rounded px-2.5 py-1.5">
            <div className="font-semibold text-slate-800 mb-0.5">电源树与关键规则</div>
            <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
              {plan.powerTree.map((pt, i) => (
                <li key={i}>{pt}</li>
              ))}
            </ul>
          </div>
        )}

        {plan.boardSpec.edgeNotes.length > 0 && (
          <div className="text-[11px] bg-white/90 border border-blue-100 rounded px-2.5 py-1.5">
            <div className="font-semibold text-slate-800 mb-0.5">板框与接口朝向规划</div>
            <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
              {plan.boardSpec.edgeNotes.map((en, i) => (
                <li key={i}>{en}</li>
              ))}
            </ul>
          </div>
        )}

        {plan.bomPlan.length > 0 && (
          <div className="bg-white/90 border border-blue-100 rounded overflow-hidden">
            <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-blue-50/70 border-b border-blue-100">
              核验 BOM 清单（{plan.bomPlan.length} 项）
            </div>
            <div className="max-h-40 overflow-y-auto">
              <table className="w-full text-[10px] text-left">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-2 py-1">位号</th>
                    <th className="px-2 py-1">器件/值</th>
                    <th className="px-2 py-1">封装</th>
                    <th className="px-2 py-1">LCSC</th>
                    <th className="px-2 py-1">作用</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {plan.bomPlan.map((b, idx) => (
                    <tr key={idx}>
                      <td className="px-2 py-1 font-mono font-semibold">{b.designator}</td>
                      <td className="px-2 py-1">{b.value || b.name}</td>
                      <td className="px-2 py-1 font-mono">{b.footprint}</td>
                      <td className="px-2 py-1 font-mono text-blue-700">{b.lcscPart || '-'}</td>
                      <td className="px-2 py-1 text-slate-500">{b.role}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {plan.pinoutPlan.length > 0 && (
          <div className="bg-white/90 border border-blue-100 rounded">
            <button
              type="button"
              onClick={() =>
                setExpandedPlanPins((prev) => {
                  const next = new Set(prev);
                  if (next.has(plan.id)) next.delete(plan.id);
                  else next.add(plan.id);
                  return next;
                })
              }
              className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-blue-50/50"
            >
              <span>核心引脚与排针网络分配（{plan.pinoutPlan.length} 组）</span>
              {pinsOpen ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
            </button>
            {pinsOpen && (
              <div className="px-2.5 pb-2 space-y-1.5 border-t border-blue-100 pt-1.5 text-[11px] text-slate-600">
                {plan.pinoutPlan.map((mod, idx) => (
                  <div key={idx}>
                    <div className="font-semibold text-slate-800">{mod.module}</div>
                    <div className="font-mono text-[10px] text-slate-600 leading-relaxed">
                      {mod.connections.join(' · ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {plan.steps.length > 0 && (
          <div className="text-[11px] bg-white/90 border border-blue-100 rounded px-2.5 py-1.5 space-y-1">
            <div className="font-semibold text-slate-800">分步执行清单</div>
            {plan.steps.map((st) => (
              <div key={st.step} className="flex items-start gap-1.5 text-slate-600">
                <span className="px-1.5 py-0.2 rounded bg-blue-100 text-blue-800 font-mono text-[10px] shrink-0">
                  步骤 {st.step}
                </span>
                <div>
                  <span className="font-medium text-slate-800">{st.title}：</span>
                  <span>{st.detail}</span>
                  {st.verification && <span className="text-slate-500">（核验：{st.verification}）</span>}
                </div>
              </div>
            ))}
          </div>
        )}

        {plan.assumptions && plan.assumptions.length > 0 && (
          <div className="text-[11px] bg-indigo-50/70 border border-indigo-100 rounded px-2.5 py-1.5">
            <div className="font-semibold text-indigo-900 mb-0.5">默认工程假设（若无误可直接确认，或直接回复微调）</div>
            <ul className="list-disc pl-4 space-y-0.5 text-indigo-800/90">
              {plan.assumptions.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        )}

        {plan.safetyAndProtection && plan.safetyAndProtection.length > 0 && (
          <div className="text-[11px] bg-amber-50/80 border border-amber-200 rounded px-2.5 py-1.5">
            <div className="font-semibold text-amber-900 mb-0.5">上电默认安全状态与硬件保护红线</div>
            <ul className="list-disc pl-4 space-y-0.5 text-amber-900/90">
              {plan.safetyAndProtection.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        )}

        {plan.routingFocus && plan.routingFocus.length > 0 && (
          <div className="text-[11px] bg-emerald-50/70 border border-emerald-200 rounded px-2.5 py-1.5">
            <div className="font-semibold text-emerald-900 mb-0.5">重点布线与回流策略</div>
            <ul className="list-disc pl-4 space-y-0.5 text-emerald-900/90">
              {plan.routingFocus.map((rf, i) => (
                <li key={i}>{rf}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={isRunning}
            onClick={() =>
              onSendPrompt(
                `已确认设计方案「${plan.title}」，请按计划第 1 步执行：立即调用 draw_schematic_and_pcb(stage="schematic") 按已确认 BOM（${bomSummary}）和完整引脚分配生成原理图与网表核验结果，不要直接跳过到 PCB。`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
          >
            <Play className="w-3 h-3" />
            <span>确认方案 · 先执行第 1 步（生成原理图与网表）</span>
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() =>
              onSendPrompt(
                `已确认设计方案「${plan.title}」，请按已确认的 BOM（${bomSummary}）、板框尺寸 ${plan.boardSpec.widthMm}x${plan.boardSpec.heightMm}mm、板边朝向与完整引脚/排针分配，调用 draw_schematic_and_pcb(stage="full") 一次性生成整板原理图与 PCB 布局布线。`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium rounded border border-blue-300 bg-white hover:bg-blue-50 text-blue-900 disabled:opacity-50"
          >
            <span>确认方案 · 一键生成整板</span>
          </button>
          {plan.compactPrompt && (
            <button
              type="button"
              onClick={() => void handleCopy(`plan-4e-${plan.id}`, plan.compactPrompt!)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
              title="复制整理后的四要素标准工程提示词"
            >
              {copiedId === `plan-4e-${plan.id}` ? (
                <Check className="w-3 h-3 text-emerald-600" />
              ) : (
                <Copy className="w-3 h-3 text-slate-500" />
              )}
              <span>{copiedId === `plan-4e-${plan.id}` ? '已复制四要素提示词' : '复制四要素标准提示词'}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderOptimizationCard = (report: LiveOptimizationReport) => {
    const typeEntries = Object.entries(report.drcByType || {});
    const issueSummary = report.remainingViolations
      .slice(0, 8)
      .map((v, idx) => `${idx + 1}. [${v.errorType}${v.ruleName ? ':' + v.ruleName : ''}] ${v.message}${v.position ? ` @(${v.position.x},${v.position.y})` : ''}`)
      .join('；');
    return (
      <div
        className={`p-3 rounded-lg border space-y-2.5 ${
          report.perfect
            ? 'border-emerald-300 bg-emerald-50/50'
            : 'border-amber-300 bg-amber-50/40'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-900">
              {report.perfect ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              )}
              <span>真机持续检错与迭代优化报告{report.boardName ? ` · ${report.boardName}` : ''}</span>
              <span
                className={`px-1.5 py-0.5 text-[10px] font-medium rounded ${
                  report.perfect ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                }`}
              >
                {report.perfect
                  ? '已收敛至完美 (0 DRC / 0 飞线)'
                  : `已执行 ${report.rounds.length} 轮 · 待继续收口`}
              </span>
              <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-slate-100 text-slate-700 tabular-nums">
                评分 {report.qualityScore}/100
              </span>
            </div>
            <div className="text-[11px] text-slate-600 mt-1 tabular-nums">
              DRC: <span className="font-semibold text-slate-800">{report.beforeDrcCount} → {report.afterDrcCount}</span>
              {' · '}飞线: <span className="font-semibold text-slate-800">{report.beforeRatlines} → {report.afterRatlines}</span>
              {' · '}停止原因: {report.stopReason === 'perfect' ? '指标全清零' : report.stopReason === 'stagnated' ? '连续2轮无改善（需AI/人工介入几何或规则）' : '达到本批轮数上限'}
            </div>
          </div>
        </div>

        {report.rounds.length > 0 && (
          <div className="bg-white/90 border border-slate-200 rounded overflow-hidden">
            <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-slate-50 border-b border-slate-200">
              迭代收敛轨迹（{report.rounds.length} 轮）
            </div>
            <div className="divide-y divide-slate-100 text-[11px]">
              {report.rounds.map((r) => (
                <div key={r.round} className="px-2.5 py-1.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800">
                      第 {r.round} 轮（{r.strategy === 'width_and_pour' ? '线宽与铺铜复核' : '历史优化'}）
                    </div>
                    <div className="text-[10px] text-slate-600 mt-0.5">{r.actions.join(' → ')}</div>
                  </div>
                  <div className="shrink-0 text-right tabular-nums font-mono text-[10px] text-slate-600">
                    <div>DRC {r.beforeDrc}→{r.afterDrc}</div>
                    <div>飞线 {r.beforeRatlines}→{r.afterRatlines} · {(r.durationMs / 1000).toFixed(1)}s</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {!report.perfect && (typeEntries.length > 0 || report.remainingViolations.length > 0) && (
          <div className="text-[11px] bg-white/90 border border-amber-200 rounded px-2.5 py-1.5 space-y-1">
            <div className="font-semibold text-slate-800">
              剩余违规明细（{report.afterDrcCount} 项）
            </div>
            {typeEntries.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {typeEntries.map(([k, cnt]) => (
                  <span key={k} className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-amber-100/80 text-amber-900">
                    {k}: {cnt}
                  </span>
                ))}
              </div>
            )}
            <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-slate-600 max-h-28 overflow-y-auto">
              {report.remainingViolations.slice(0, 10).map((v, i) => (
                <li key={i}>
                  <span className="font-mono text-slate-800">[{v.errorType}{v.ruleName ? `:${v.ruleName}` : ''}]</span>{' '}
                  {v.message}
                  {v.position ? ` @(${v.position.x}, ${v.position.y})` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}

        {(!report.perfect || onRunPreTapeoutReview) && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {!report.perfect && onRunContinuousOptimization && bridgeConnected && (
              <button
                type="button"
                disabled={optimizingLoop}
                onClick={onRunContinuousOptimization}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded bg-violet-600 hover:bg-violet-700 text-white disabled:opacity-50"
              >
                {optimizingLoop ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                <span>{optimizingLoop ? '深度优化中...' : '继续深度优化（+3 轮真机自愈）'}</span>
              </button>
            )}
            {!report.perfect && (
              <button
                type="button"
                disabled={isRunning}
                onClick={() =>
                  onSendPrompt(
                    `真机板卡${report.boardName || ''}经过 ${report.rounds.length} 轮自动收敛后仍剩 ${report.afterDrcCount} 项 DRC（飞线 ${report.afterRatlines} 条）：${issueSummary}。请调用 inspect_live_eda_board 分析具体报错坐标和原因，并给出修改布局/原理图或再次调用 run_continuous_optimization 优化至 0 错误！`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium rounded border border-amber-300 bg-white hover:bg-amber-50 text-amber-900 disabled:opacity-50"
              >
                <span>交给 AI 诊断剩余问题并修改设计</span>
              </button>
            )}
            {onRunPreTapeoutReview && (
              <button
                type="button"
                disabled={preTapeoutBusy}
                onClick={onRunPreTapeoutReview}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 disabled:opacity-50"
              >
                {preTapeoutBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
                <span>{preTapeoutBusy ? '三维交叉复查中...' : '打板前三维交叉复查'}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderPreTapeoutCard = (messageId: string, report: PreTapeoutReviewReport) => {
    const totalChecks = report.manualChecklist.length;
    const doneChecks = report.manualChecklist.filter((c) => Boolean(c.checked)).length;
    const highRiskCount = report.findings.filter((f) => f.risk === 'P0' || f.risk === 'P1').length;
    const readinessLabel =
      report.readinessLevel === 'ready_after_manual_check'
        ? '满足自动规则（人工终检通过后可打板）'
        : report.readinessLevel === 'fix_before_tapeout'
        ? '存在 P1 提醒（建议复核后打板）'
        : '存在 P0 阻塞风险（修正后再打板）';
    const badgeCls =
      report.readinessLevel === 'ready_after_manual_check'
        ? 'bg-emerald-100 text-emerald-800'
        : report.readinessLevel === 'fix_before_tapeout'
        ? 'bg-amber-100 text-amber-800'
        : 'bg-rose-100 text-rose-800';
    return (
      <div className="p-3 rounded-lg border border-slate-300 bg-slate-50/70 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-900">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>打板前三维独立交叉审查{report.boardName ? ` · ${report.boardName}` : ''}</span>
              <span className={`px-1.5 py-0.5 text-[10px] font-medium rounded ${badgeCls}`}>
                {readinessLabel}
              </span>
            </div>
            <div className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-1.5">
              ⚠️ {report.disclaimer}
            </div>
            <div className="text-[10px] text-slate-500 mt-1 tabular-nums">
              确定性审查: {report.ercDrcSummary.deterministicErrors} 错误 / {report.ercDrcSummary.deterministicWarnings} 警告
              {report.ercDrcSummary.liveDrcCount !== null && (
                <>
                  {' · '}真机 DRC: {report.ercDrcSummary.liveDrcCount}
                  {' · '}飞线: {report.ercDrcSummary.liveRatlinesCount ?? '-'}
                  {' · '}越界: {report.ercDrcSummary.liveOutOfBoardCount ?? '-'}
                </>
              )}
            </div>
          </div>
        </div>

        {/* 3 Independent Angles Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
          {report.angles.map((ang) => {
            const stCls =
              ang.status === 'pass'
                ? 'border-emerald-200 bg-emerald-50/60 text-emerald-800'
                : ang.status === 'warn'
                ? 'border-amber-200 bg-amber-50/60 text-amber-900'
                : 'border-rose-200 bg-rose-50/60 text-rose-900';
            return (
              <div key={ang.id} className={`p-2 rounded border text-[10px] space-y-0.5 ${stCls}`}>
                <div className="font-semibold flex items-center justify-between gap-1">
                  <span className="truncate">{ang.title}</span>
                  <span className="font-mono shrink-0">{ang.findingCount}项</span>
                </div>
                <div className="opacity-90 leading-snug">{ang.summary}</div>
              </div>
            );
          })}
        </div>

        {/* 6-Dimension Separate Acceptance Matrix */}
        {report.dimensionMatrix && report.dimensionMatrix.length > 0 && (
          <div className="bg-white border border-slate-200 rounded overflow-hidden">
            <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-slate-50 border-b border-slate-200">
              6 维度分项验收状态矩阵（禁止单一总 PASS 掩盖缺项）
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2 text-[10px]">
              {report.dimensionMatrix.map((dim) => {
                const stText =
                  dim.status === 'pass'
                    ? '通过'
                    : dim.status === 'fail'
                    ? '未通过'
                    : dim.status === 'pending'
                    ? '待验证'
                    : '不适用';
                const stCls =
                  dim.status === 'pass'
                    ? 'bg-emerald-100 text-emerald-800'
                    : dim.status === 'fail'
                    ? 'bg-rose-100 text-rose-800'
                    : dim.status === 'pending'
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-slate-100 text-slate-600';
                return (
                  <div key={dim.id} className="p-1.5 rounded border border-slate-200 bg-slate-50/50 space-y-0.5">
                    <div className="flex items-center justify-between gap-1.5 font-semibold text-slate-800">
                      <span className="truncate">{dim.label}</span>
                      <span className={`px-1.5 py-0.2 rounded text-[9px] font-medium shrink-0 ${stCls}`}>
                        {stText}
                      </span>
                    </div>
                    <div className="text-slate-600 leading-snug">{dim.evidence}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Five Routing Tidiness Redlines */}
        {report.tidinessRedlines && report.tidinessRedlines.length > 0 && (
          <div className="bg-white border border-slate-200 rounded overflow-hidden">
            <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-slate-50 border-b border-slate-200">
              布线工整度五条红线（RL-1 ~ RL-5 · 触犯即判布线不合格）
            </div>
            <div className="divide-y divide-slate-100 text-[10px]">
              {report.tidinessRedlines.map((rl) => {
                const stText =
                  rl.status === 'pass'
                    ? '通过'
                    : rl.status === 'fail'
                    ? '红线拦截'
                    : rl.status === 'warn'
                    ? '待确认'
                    : '待核验';
                const stCls =
                  rl.status === 'pass'
                    ? 'bg-emerald-100 text-emerald-800'
                    : rl.status === 'fail'
                    ? 'bg-rose-100 text-rose-800'
                    : rl.status === 'warn'
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-slate-100 text-slate-600';
                return (
                  <div key={rl.code} className="px-2.5 py-1.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-1.5 font-semibold text-slate-800">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="px-1 py-0.2 rounded bg-slate-200 text-slate-700 font-mono text-[9px] shrink-0">
                          {rl.code}
                        </span>
                        <span className="truncate">{rl.title}</span>
                      </div>
                      <span className={`px-1.5 py-0.2 rounded text-[9px] font-medium shrink-0 ${stCls}`}>
                        {stText}
                      </span>
                    </div>
                    <div className="text-slate-600 leading-snug">{rl.evidence}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Risk-Ranked Findings */}
        {report.findings.length > 0 && (
          <div className="bg-white border border-slate-200 rounded overflow-hidden">
            <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-slate-50 border-b border-slate-200">
              风险分级排查项（共 {report.findings.length} 条）
            </div>
            <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 text-[10px]">
              {report.findings.slice(0, 10).map((f) => {
                const riskCls =
                  f.risk === 'P0'
                    ? 'bg-rose-100 text-rose-800'
                    : f.risk === 'P1'
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-slate-100 text-slate-700';
                return (
                  <div key={f.id} className="px-2.5 py-1.5 space-y-0.5">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <span className={`px-1 py-0.2 rounded font-mono text-[9px] ${riskCls}`}>{f.risk}</span>
                      <span>{f.title}</span>
                      {f.targets.length > 0 && (
                        <span className="font-mono text-[9px] text-slate-500">[{f.targets.join(', ')}]</span>
                      )}
                    </div>
                    <div className="text-slate-600">{f.detail}</div>
                    <div className="text-slate-500">核对方法：{f.verifyMethod}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Interactive 5-8 Human Final Sign-Off Checklist */}
        <div className="bg-white border border-slate-200 rounded overflow-hidden">
          <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-800 bg-slate-50 border-b border-slate-200">
            <span>打板前人工终检勾选清单（5 大必查项）</span>
            <span className="font-mono text-[10px] text-emerald-700 tabular-nums">
              已核对 {doneChecks}/{totalChecks}
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {report.manualChecklist.map((chk) => (
              <label
                key={chk.id}
                className="flex items-start gap-2 px-2.5 py-1.5 text-[11px] hover:bg-slate-50 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={Boolean(chk.checked)}
                  onChange={() => onTogglePreTapeoutCheck?.(messageId, chk.id)}
                  className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <div className="min-w-0 flex-1">
                  <div className={`font-medium ${chk.checked ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                    <span className="px-1 py-0.2 mr-1 rounded bg-slate-100 text-slate-600 text-[9px] font-mono">
                      {chk.category}
                    </span>
                    {chk.title}
                    {chk.targets.length > 0 && (
                      <span className="ml-1 font-mono text-[10px] text-blue-700">({chk.targets.join(', ')})</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">操作：{chk.howToVerify}</div>
                </div>
              </label>
            ))}
          </div>
        </div>

        {highRiskCount > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              disabled={isRunning}
              onClick={() =>
                onSendPrompt(
                  `打板前三维交叉审查检出 ${highRiskCount} 项 P0/P1 风险（${report.findings
                    .filter((f) => f.risk === 'P0' || f.risk === 'P1')
                    .slice(0, 5)
                    .map((f) => f.title)
                    .join('；')}）。请逐条给出原理图/PCB 修改补丁或运行修复优化脚本，并在修改后重新复检！`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium rounded border border-rose-300 bg-white hover:bg-rose-50 text-rose-900 disabled:opacity-50"
            >
              <span>让 AI 针对 P0/P1 风险生成修改方案</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  const handleDownloadBomCsv = (draw: DesignDrawingAction) => {
    const rows = [
      ['Designator', 'Name', 'Value', 'Footprint', 'LCSC Part'],
      ...(draw.schematicComponents ?? []).map((c) => [
        c.designator,
        c.name,
        c.value,
        c.footprint,
        c.lcscPart ?? '',
      ]),
    ];
    const csv = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${draw.label.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}_BOM.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyNetlist = async (draw: DesignDrawingAction) => {
    const netMap = new Map<string, string[]>();
    for (const c of draw.schematicComponents ?? []) {
      for (const p of c.pins) {
        if (!p.net) continue;
        const arr = netMap.get(p.net) ?? [];
        arr.push(`${c.designator}.${p.number}(${p.name})`);
        netMap.set(p.net, arr);
      }
    }
    const lines = [
      `# ${draw.label} 原理图连线清单 (${draw.schematicComponents?.length ?? 0} 器件)`,
      ...Array.from(netMap.entries()).map(([net, pins]) => `${net}: ${pins.join(' <-> ')}`),
    ];
    await handleCopy(`net-${draw.id}`, lines.join('\n'));
  };

  const handleQuickBlock = async (blockId: string, label: string) => {
    if (localBusy) return;
    setLocalBusy(blockId);
    setLocalSummary(null);
    try {
      const resp = await fetch('/api/v1/tools/apply-block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blockId,
          project,
          mode: project ? 'append' : 'new_project',
          customSkill: activeSkill,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '模块实例化失败');
      onApplyDrawing(data.drawing as DesignDrawingAction);
      setLocalSummary(
        `已插入「${label}」· 评分 ${data.readBackAudit?.layoutScore ?? '-'}/100（${data.readBackAudit?.errors ?? 0} 错 / ${data.readBackAudit?.warnings ?? 0} 警）`
      );
    } catch (e) {
      setLocalSummary(e instanceof Error ? e.message : '模块插入异常');
    } finally {
      setLocalBusy(null);
    }
  };

  const handleAnalyzeTopology = async () => {
    if (!project || localBusy) return;
    setLocalBusy('__topo__');
    setLocalSummary(null);
    try {
      const resp = await fetch('/api/v1/tools/topology', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '拓扑分析失败');
      const t = data.topology;
      const rails = (t.powerRails ?? []).map((r: { net: string }) => r.net).join(', ') || '未识别';
      const buses = (t.buses ?? []).map((b: { type: string }) => b.type).join(', ') || '无';
      const spare = (t.mcuPinMap ?? []).reduce((s: number, m: { sparePins?: unknown[] }) => s + (m.sparePins?.length ?? 0), 0);
      setLocalSummary(
        `拓扑：${t.componentCount} 器件 · 电源轨 [${rails}] · 总线 [${buses}] · 空闲引脚 ${spare} · 推荐空槽 (${t.suggestedFreePcbSlot?.x}, ${t.suggestedFreePcbSlot?.y})mm`
      );
    } catch (e) {
      setLocalSummary(e instanceof Error ? e.message : '拓扑分析异常');
    } finally {
      setLocalBusy(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isRunning) return;
    onSendPrompt(input.trim());
    setInput('');
  };

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const toggleTrace = (msgId: string) => {
    setExpandedTraces((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
  };

  return (
    <div className="flex flex-col h-full bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50/70">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">协同设计 & 绘制 AI 智能体</h2>
          <p className="text-xs text-slate-500 truncate">
            {activeSkill
              ? `专属 Skill: ${activeSkill.name} (${activeSkill.customRules.filter((r) => r.enabled).length} 条规则)`
              : 'Datasheet 解析 · ERC/DRC · 原理图/PCB 绘制'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {messages.length > 0 && (
            <>
              <span className="hidden sm:inline-flex px-2 py-0.5 text-[10px] font-medium rounded-full bg-blue-50 text-blue-700 border border-blue-200 tabular-nums">
                已自动记忆 {messages.length} 条
              </span>
              {onClearMessages && (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={onClearMessages}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 text-slate-600 disabled:opacity-50 transition-colors"
                  title="清空当前工程或工作区的对话记忆"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>清空当前对话</span>
                </button>
              )}
            </>
          )}
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {bridgeConnected ? '客户端桥接已连接' : '客户端未连接'}
          </span>
        </div>
      </div>

      {/* Zero-Key Local Verified Circuit Blocks & Topology Bar */}
      <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/40 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-700">预验证子电路一键插入（零密钥本地即用）</span>
          <div className="flex items-center gap-1.5">
            {project && (
              <button
                type="button"
                disabled={Boolean(localBusy)}
                onClick={handleAnalyzeTopology}
                className="px-2 py-0.5 text-[11px] font-medium rounded border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-50"
              >
                {localBusy === '__topo__' ? '分析中...' : '分析当前拓扑'}
              </button>
            )}
            {(project || bridgeConnected) && onRunPreTapeoutReview && (
              <button
                type="button"
                disabled={preTapeoutBusy}
                onClick={onRunPreTapeoutReview}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                title="执行打板前三维独立交叉审查（ERC/DRC 0 报错 ≠ 可直接打板）"
              >
                <ShieldCheck className="w-3 h-3" />
                <span>{preTapeoutBusy ? '交叉审查中...' : '打板前三维复查'}</span>
              </button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {QUICK_BLOCKS.map((blk) => (
            <button
              key={blk.id}
              type="button"
              disabled={Boolean(localBusy)}
              onClick={() => handleQuickBlock(blk.id, blk.label)}
              className="px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/60 text-slate-700 disabled:opacity-50"
            >
              {localBusy === blk.id ? '...' : `+ ${blk.label}`}
            </button>
          ))}
        </div>
        {localSummary && (
          <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1.5 leading-relaxed">
            {localSummary}
          </div>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 ? (
          <div className="space-y-4">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed space-y-1.5">
              <div>
                {project
                  ? `已加载工程「${project.name}」。你可以下达协同审查指令，或让我继续绘制追加原理图与 PCB 模块。`
                  : '当前工作区为空。请先导入 .epro / 网表文件、连接本地嘉立创EDA客户端，或直接用下方指令让我从零绘制新工程。'}
              </div>
              {activeSkill && (
                <div className="text-[11px] text-blue-700 font-medium">
                  已装载定制 Skill「{activeSkill.name}」，Agent 将优先按 {activeSkill.fabConstraints.boardLayers} 层板工艺及{' '}
                  {activeSkill.customRules.filter((r) => r.enabled).length} 条定制硬件铁律执行审查与绘制。
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-500">协同审查与计算</div>
              {REVIEW_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => onSendPrompt(q)}
                  disabled={isRunning}
                  className="w-full min-h-[44px] sm:min-h-0 text-left px-3 py-2 text-xs text-slate-700 bg-white hover:bg-blue-50/60 hover:text-blue-700 border border-slate-200 hover:border-blue-200 rounded-lg transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-500">AI 绘制原理图与 PCB</div>
              {DRAW_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => onSendPrompt(q)}
                  disabled={isRunning}
                  className="w-full min-h-[44px] sm:min-h-0 text-left px-3 py-2 text-xs text-slate-700 bg-white hover:bg-emerald-50/60 hover:text-emerald-800 border border-slate-200 hover:border-emerald-200 rounded-lg transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`space-y-2.5 ${
                msg.role === 'user' ? 'pl-6' : ''
              }`}
            >
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span className="font-medium text-slate-600">
                  {msg.role === 'user' ? '硬件工程师' : 'LCEDA Copilot Agent'}
                </span>
                <span className="tabular-nums">{msg.timestamp}</span>
              </div>

              {/* Tool Execution Traces */}
              {msg.toolTraces && msg.toolTraces.length > 0 && (
                <div className="border border-slate-200 rounded-lg bg-slate-50/80 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggleTrace(msg.id)}
                    className="w-full flex items-center justify-between px-3 py-2 text-xs text-slate-700 hover:bg-slate-100/80 transition-colors"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Wrench className="w-3.5 h-3.5 text-blue-600" />
                      <span>已调用 {msg.toolTraces.length} 次工程工具链进行核验</span>
                    </span>
                    {expandedTraces.has(msg.id) ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    )}
                  </button>
                  {expandedTraces.has(msg.id) && (
                    <div className="border-t border-slate-200 divide-y divide-slate-200">
                      {msg.toolTraces.map((tr) => (
                        <div key={tr.id} className="px-3 py-2 text-[11px] font-mono space-y-1 bg-white">
                          <div className="flex items-center justify-between text-slate-800">
                            <span className="font-semibold text-blue-700">{tr.toolName}</span>
                            <span className="text-slate-400 tabular-nums">{tr.durationMs} ms</span>
                          </div>
                          <div className="text-slate-500 break-all">{tr.resultSummary}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Design Intent Summary */}
              {msg.designIntent && (
                <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 space-y-0.5">
                  <div className="font-medium text-slate-800">
                    意图追踪: {msg.designIntent.targetFunction} · 置信度 {msg.designIntent.confidence.toUpperCase()}
                    {msg.degradedMode ? ' · 确定性降级模式' : ''}
                  </div>
                  {msg.designIntent.powerRails.length > 0 && (
                    <div className="font-mono text-slate-500">
                      电源轨: {msg.designIntent.powerRails.join(', ')}
                    </div>
                  )}
                </div>
              )}

              {/* Message Prose */}
              <div
                className={`p-3 rounded-lg text-xs leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-50 border border-slate-200 text-slate-800'
                }`}
              >
                {msg.content}
              </div>

              {/* Proposed Engineering Design Plan (Plan-First) */}
              {msg.proposedPlan && renderPlanCard(msg.proposedPlan)}

              {/* Live Closed-Loop Optimization Report */}
              {msg.optimizationReport && renderOptimizationCard(msg.optimizationReport)}

              {/* Pre-Tapeout 3-Angle Cross-Review & Human Sign-Off Checklist */}
              {msg.preTapeoutReport && renderPreTapeoutCard(msg.id, msg.preTapeoutReport)}

              {/* Proposed Schematic + PCB Drawings */}
              {msg.proposedDrawings && msg.proposedDrawings.length > 0 && (
                <div className="space-y-2">
                  {msg.proposedDrawings.map((rawDraw) => {
                    const rootId = rawDraw.id;
                    const draw = advancedDrawings[rootId] ?? rawDraw;
                    const isApplied = appliedDrawings.has(rootId);
                    return (
                      <div
                        key={rootId}
                        className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/40 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-900">
                              <PenTool className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              <span>{draw.label}</span>
                              {draw.stage && draw.stage !== 'full' && (
                                <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-indigo-100 text-indigo-800">
                                  {draw.stage === 'schematic'
                                    ? '阶段 1/3 · 原理图'
                                    : draw.stage === 'placement'
                                    ? '阶段 2/3 · PCB 预布局'
                                    : '阶段 3/3 · 本地走线预览'}
                                </span>
                              )}
                              {draw.partVerification && draw.partVerification.length > 0 && (
                                <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-slate-100 text-slate-700">
                                  LCSC 校验 {draw.partVerification.filter((v) => v.status !== 'unverified').length}/{draw.partVerification.length}
                                </span>
                              )}
                              <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-emerald-100 text-emerald-800">
                                {draw.board?.shape === 'heart'
                                  ? '心形异形板 · 自动布局布线'
                                  : draw.board?.shape === 'circle'
                                  ? '圆形板 · 自动布局布线'
                                  : draw.board?.shape === 'rounded'
                                  ? '圆角板 · 自动布局布线'
                                  : '自动布局布线'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                              {draw.mode === 'new_project' ? '新建板卡' : '追加模块'} · {draw.schematicComponents?.length ?? 0} 器件 ·{' '}
                              {draw.schematicWires?.length ?? 0} 原理图连线 · {draw.pcbTracks?.length ?? 0} PCB走线 · {draw.board?.widthMm ?? 58}×{draw.board?.heightMm ?? 44}mm
                            </div>
                            {draw.evidenceRefs && draw.evidenceRefs.length > 0 && (
                              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                依据: {draw.evidenceRefs.map((e) => e.label).join(' · ')}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              onApplyDrawing(draw);
                              setAppliedDrawings((prev) => new Set(prev).add(rootId));
                            }}
                            className="min-h-[36px] sm:min-h-0 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white"
                          >
                            {isApplied ? '查看拓扑图' : '载入拓扑图'}
                          </button>
                        </div>

                        {/* Real 2-Step EasyEDA Pro Write Action Bar */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {(draw.stage === 'schematic' || draw.stage === 'placement') && (
                            <button
                              type="button"
                              disabled={advancingStageId === rootId}
                              onClick={() =>
                                void handleAdvanceStage(rootId, draw, draw.stage === 'schematic' ? 'placement' : 'routing')
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
                            >
                              {advancingStageId === rootId && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>
                                {draw.stage === 'schematic' ? '→ 推进至 PCB 预布局' : '→ 推进至 本地双层走线预览'}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDownloadBomCsv(draw)}
                            className="px-2.5 py-1 text-[11px] font-medium rounded border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-900"
                          >
                            导出立创 BOM (.csv)
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyNetlist(draw)}
                            className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
                          >
                            {copiedId === `net-${draw.id}` ? '已复制连线网表' : '复制连线网表'}
                          </button>
                        </div>

                        <div className="text-[11px] text-slate-600 bg-white/80 border border-emerald-200/80 rounded-md px-2.5 py-1.5 leading-relaxed">
                          同步时按真实焊盘重新计算走线。客户端复读会显示剩余飞线和 DRC。
                        </div>

                        <div className="relative rounded-md bg-slate-900 text-slate-100 p-2.5 text-[11px] font-mono overflow-x-auto">
                          <div className="flex items-center justify-between gap-2 mb-1 text-slate-400">
                            <span className="inline-flex items-center gap-1">
                              <Terminal className="w-3 h-3" />
                              <span>lceda-pro 官方 CLI 脚本</span>
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleCopy(draw.id, draw.cliScript)}
                                className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
                              >
                                {copiedId === draw.id ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>{copiedId === draw.id ? '已复制' : '复制'}</span>
                              </button>
                            </div>
                          </div>
                          <code className="line-clamp-3">{draw.cliScript}</code>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Proposed Patches + EasyEDA Pro CLI Scripts */}
              {msg.proposedPatches && msg.proposedPatches.length > 0 && (
                <div className="space-y-2">
                  {msg.proposedPatches.map((patch) => {
                    const isApplied = appliedPatches.has(patch.id);
                    return (
                      <div
                        key={patch.id}
                        className="p-3 rounded-lg border border-blue-200 bg-blue-50/40 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900">{patch.label}</div>
                            <div className="text-[11px] text-slate-600 mt-0.5">{patch.description}</div>
                            {patch.evidenceRefs && patch.evidenceRefs.length > 0 && (
                              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                依据: {patch.evidenceRefs.map((e) => `[${e.sourceType}] ${e.label}`).join(' · ')}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={isApplied}
                            onClick={() => {
                              onApplyPatch(patch);
                              setAppliedPatches((prev) => new Set(prev).add(patch.id));
                            }}
                            className={`min-h-[40px] sm:min-h-0 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                              isApplied
                                ? 'bg-emerald-600 text-white'
                                : 'bg-blue-600 hover:bg-blue-700 text-white'
                            }`}
                          >
                            {isApplied ? '已应用到画布' : '一键应用修复'}
                          </button>
                        </div>

                        <div className="relative rounded-md bg-slate-900 text-slate-100 p-2.5 text-[11px] font-mono overflow-x-auto">
                          <div className="flex items-center justify-between gap-2 mb-1 text-slate-400">
                            <span className="inline-flex items-center gap-1">
                              <Terminal className="w-3 h-3" />
                              <span>easyeda-pro CLI</span>
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleCopy(patch.id, patch.cliScript)}
                                className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
                              >
                                {copiedId === patch.id ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>{copiedId === patch.id ? '已复制' : '复制'}</span>
                              </button>
                            </div>
                          </div>
                          <code>{patch.cliScript}</code>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))
        )}

        {isRunning && (
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>正在调取原理图网络表、PCB 坐标与芯片手册进行协同推理...</span>
          </div>
        )}
      </div>

      {/* Input Bar */}
      <form onSubmit={handleSubmit} className="p-3 border-t border-slate-200 bg-white">
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            rows={2}
            placeholder="输入电路设计需求、器件手册核对或 PCB 审查问题..."
            className="flex-1 resize-none rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
          <button
            type="submit"
            disabled={isRunning || !input.trim()}
            className="min-h-[44px] sm:min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>发送</span>
          </button>
        </div>
      </form>
    </div>
  );
};

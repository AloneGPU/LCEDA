import React, { useState } from 'react';
import { Send, Wrench, Terminal, Check, Copy, Play, Loader2, ChevronDown, ChevronRight, PenTool } from 'lucide-react';
import type {
  AgentMessage,
  CustomSkillProfile,
  DesignDrawingAction,
  DesignPatchAction,
  EdaProject,
} from '../types/eda';

interface AgentPanelProps {
  project: EdaProject | null;
  activeSkill?: CustomSkillProfile | null;
  messages: AgentMessage[];
  isRunning: boolean;
  bridgeConnected: boolean;
  onSendPrompt: (prompt: string) => void;
  onApplyPatch: (patch: DesignPatchAction) => void;
  onApplyDrawing: (drawing: DesignDrawingAction) => void;
  onExecuteCliOnBridge: (command: string) => Promise<void>;
}

const REVIEW_PROMPTS = [
  '结合已导入的芯片手册，全面审查当前原理图与 PCB 的协同设计缺陷',
  '核对当前工程电源轨分压精度、去耦电容距离与开关环路安全性',
  '检查全部 PCB 走线安全间距、过孔孔径及嘉立创 DFM 合规性，生成修复脚本',
];

const DRAW_PROMPTS = [
  '帮我设计并绘制一个 Type-C 供电的 STM32F103C8T6 + CH340C 最小系统板原理图与 PCB',
  '绘制一颗 TPS54302 12V 转 5V 3A 降压电源模块原理图与 PCB 布局布线',
  '在当前工程追加一路 WS2812B 指示灯与 330Ω 限流电阻并完成 PCB 布线',
];

export const AgentPanel: React.FC<AgentPanelProps> = ({
  project,
  activeSkill = null,
  messages,
  isRunning,
  bridgeConnected,
  onSendPrompt,
  onApplyPatch,
  onApplyDrawing,
  onExecuteCliOnBridge,
}) => {
  const [input, setInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [appliedPatches, setAppliedPatches] = useState<Set<string>>(new Set());
  const [appliedDrawings, setAppliedDrawings] = useState<Set<string>>(new Set());
  const [expandedTraces, setExpandedTraces] = useState<Set<string>>(new Set());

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
        <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
          {bridgeConnected ? '客户端桥接已连接' : '客户端未连接'}
        </span>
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

              {/* Proposed Schematic + PCB Drawings */}
              {msg.proposedDrawings && msg.proposedDrawings.length > 0 && (
                <div className="space-y-2">
                  {msg.proposedDrawings.map((draw) => {
                    const isApplied = appliedDrawings.has(draw.id);
                    return (
                      <div
                        key={draw.id}
                        className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/40 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                              <PenTool className="w-3.5 h-3.5 text-emerald-700" />
                              <span>{draw.label}</span>
                            </div>
                            <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                              {draw.mode === 'new_project' ? '新建板卡' : '追加绘制'} · {draw.schematicComponents?.length ?? 0} 器件 ·{' '}
                              {draw.pcbTracks?.length ?? 0} 走线 · {draw.board?.widthMm ?? 58}×{draw.board?.heightMm ?? 44}mm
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
                              setAppliedDrawings((prev) => new Set(prev).add(draw.id));
                            }}
                            className="min-h-[40px] sm:min-h-0 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white"
                          >
                            {isApplied ? '重新渲染画布' : '渲染到画布'}
                          </button>
                        </div>

                        <div className="relative rounded-md bg-slate-900 text-slate-100 p-2.5 text-[11px] font-mono overflow-x-auto">
                          <div className="flex items-center justify-between gap-2 mb-1 text-slate-400">
                            <span className="inline-flex items-center gap-1">
                              <Terminal className="w-3 h-3" />
                              <span>easyeda-pro 绘图脚本</span>
                            </span>
                            <div className="flex items-center gap-2">
                              {bridgeConnected && (
                                <button
                                  type="button"
                                  onClick={() => onExecuteCliOnBridge(draw.cliScript)}
                                  className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
                                >
                                  <Play className="w-3 h-3" />
                                  <span>客户端绘制</span>
                                </button>
                              )}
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
                              {bridgeConnected && (
                                <button
                                  type="button"
                                  onClick={() => onExecuteCliOnBridge(patch.cliScript)}
                                  className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
                                >
                                  <Play className="w-3 h-3" />
                                  <span>客户端执行</span>
                                </button>
                              )}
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

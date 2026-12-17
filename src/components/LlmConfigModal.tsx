import React, { useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Loader2, Sparkles, Eye, Wrench, FileText, Trash2 } from 'lucide-react';
import type { LlmClientConfig, LlmProviderType } from '../types/eda';

interface LlmConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: LlmClientConfig | null;
  onSave: (cfg: LlmClientConfig | null) => void;
}

interface Preset {
  label: string;
  tag: string;
  provider: LlmProviderType;
  baseUrl: string;
  chatModel: string;
  visionModel: string;
  supportsVision: boolean;
  supportsTools: boolean;
  note: string;
}

const PRESETS: Preset[] = [
  {
    label: 'Google Gemini（推荐·全模态）',
    tag: '支持 PDF + 看图 + 工具',
    provider: 'gemini',
    baseUrl: '',
    chatModel: 'gemini-3.5-flash-lite',
    visionModel: 'gemini-3.5-flash-lite',
    supportsVision: true,
    supportsTools: true,
    note: '原生支持 PDF 芯片手册直传、原理图/PCB 截图审查与多轮 Function Calling。',
  },
  {
    label: 'DeepSeek Flash（国内直连·全模态）',
    tag: '支持 PDF + 看图 + 工具',
    provider: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    chatModel: 'deepseek-flash',
    visionModel: 'deepseek-flash',
    supportsVision: true,
    supportsTools: true,
    note: '支持 PDF 芯片手册直传（Files API 版面解析）、原理图/PCB 截图审板、深度思考与多轮工具调用。',
  },
  {
    label: '通义千问 DashScope（国内直连）',
    tag: '对话+视觉双模型',
    provider: 'openai_compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    chatModel: 'qwen-plus',
    visionModel: 'qwen-vl-max',
    supportsVision: true,
    supportsTools: true,
    note: '对话/工具调用走 qwen-plus，看图审板与截图手册自动切换 qwen-vl-max。',
  },
  {
    label: 'OpenAI / 兼容中转 (GPT-4o)',
    tag: '支持看图 + 工具',
    provider: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    chatModel: 'gpt-4o',
    visionModel: 'gpt-4o',
    supportsVision: true,
    supportsTools: true,
    note: '支持 PNG/JPEG 截图看图审板与工具调用；也可改为 OneAPI / NewAPI 中转地址。',
  },
  {
    label: '智谱 BigModel (GLM-4V)',
    tag: '国内直连·看图+工具',
    provider: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    chatModel: 'glm-4-plus',
    visionModel: 'glm-4v-plus',
    supportsVision: true,
    supportsTools: true,
    note: '对话走 glm-4-plus，图纸/截图多模态走 glm-4v-plus。',
  },
  {
    label: 'DeepSeek（仅文本/工具）',
    tag: '⚠️ 纯文本·不可看图',
    provider: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    chatModel: 'deepseek-chat',
    visionModel: '',
    supportsVision: false,
    supportsTools: true,
    note: 'DeepSeek 为纯文本模型，不支持图片/PDF 审板，仅适用于文本对话、网表审查与 Skill 编译。',
  },
  {
    label: '本地 Ollama / vLLM',
    tag: '本地私有部署',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    chatModel: 'qwen2.5-vl:7b',
    visionModel: 'qwen2.5-vl:7b',
    supportsVision: true,
    supportsTools: true,
    note: 'API Key 可填 ollama；需拉取支持视觉与工具调用的多模态权重。',
  },
];

const TEXT_ONLY_RX =
  /(?:^|\/)(?:deepseek-(?:chat|reasoner|r1|v3)|qwen-(?:turbo|plus|max|long|coder)(?!.*vl)|o1-mini|o3-mini|gpt-3\.5|moonshot-v1)/i;

export const LlmConfigModal: React.FC<LlmConfigModalProps> = ({
  isOpen,
  onClose,
  config,
  onSave,
}) => {
  const [provider, setProvider] = useState<LlmProviderType>(config?.provider ?? 'openai_compatible');
  const [apiKey, setApiKey] = useState(config?.apiKey ?? '');
  const [baseUrl, setBaseUrl] = useState(config?.baseUrl ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  const [chatModel, setChatModel] = useState(config?.chatModel ?? 'qwen-plus');
  const [comparisonModel, setComparisonModel] = useState(config?.comparisonModel ?? '');
  const [visionModel, setVisionModel] = useState(config?.visionModel ?? 'qwen-vl-max');
  const [supportsVision, setSupportsVision] = useState<boolean>(config?.supportsVision ?? true);
  const [supportsTools, setSupportsTools] = useState<boolean>(config?.supportsTools ?? true);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    warnings?: string[];
  } | null>(null);

  if (!isOpen) return null;

  const effectiveVision = (visionModel.trim() || chatModel.trim());
  const visionBlockedByName = TEXT_ONLY_RX.test(effectiveVision);
  const effectiveVisionReady = supportsVision && !visionBlockedByName && Boolean(effectiveVision);
  const pdfDirectReady = effectiveVisionReady && (provider === 'gemini' || /(?:gemini|deepseek-flash)/i.test(effectiveVision));

  const applyPreset = (p: Preset) => {
    setProvider(p.provider);
    setBaseUrl(p.baseUrl);
    setChatModel(p.chatModel);
    setVisionModel(p.visionModel);
    setSupportsVision(p.supportsVision);
    setSupportsTools(p.supportsTools);
    setTestResult(null);
  };

  const buildDraft = (): LlmClientConfig => ({
    provider,
    apiKey: apiKey.trim(),
    baseUrl: baseUrl.trim() || undefined,
    chatModel: chatModel.trim(),
    comparisonModel: comparisonModel.trim() || undefined,
    visionModel: visionModel.trim() || undefined,
    supportsVision: effectiveVisionReady,
    supportsTools,
  });

  const handleTest = async () => {
    if (!apiKey.trim()) {
      setTestResult({ ok: false, message: '请先填写 API Key。' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const resp = await fetch('/api/llm/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ llmConfig: buildDraft() }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      setTestResult({
        ok: true,
        message: `连通成功 (${data.latencyMs}ms) · 主模型 ${data.chatModel} · 视觉模型 ${data.visionModel}`,
        warnings: data.modalityWarnings,
      });
    } catch (e) {
      setTestResult({
        ok: false,
        message: e instanceof Error ? e.message : '连接失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    if (!apiKey.trim()) {
      onSave(null);
      onClose();
      return;
    }
    onSave(buildDraft());
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-white border border-slate-200 rounded-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600" />
              <span>自定义 AI 模型与模态配置</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              本工具既可作为 MCP / Sub-Agent 被外部 Agent 调用，也可在此接入你自己的大模型独立运行
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Quick Presets */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-800">1. 快速选择服务商预设（点击自动填充）</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="text-left p-2.5 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-blue-50/40 transition-colors space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">{p.label}</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">
                      {p.tag}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 leading-snug">{p.note}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Form Fields */}
          <div className="space-y-3">
            <div className="text-xs font-semibold text-slate-800">2. 接口与模型参数（仅存于本机浏览器 localStorage）</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">接口协议</span>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as LlmProviderType)}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white text-slate-900"
                >
                  <option value="openai_compatible">OpenAI 兼容协议 (/v1/chat/completions)</option>
                  <option value="gemini">Google Gemini 原生协议</option>
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">API Key</span>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-... 或 AIza..."
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg font-mono text-slate-900"
                />
              </label>

              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="font-medium text-slate-700">
                  Base URL {provider === 'gemini' ? '（可选，填反代地址；官方直连留空）' : '（必填，如 https://api.openai.com/v1）'}
                </span>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={provider === 'gemini' ? '留空使用官方地址' : 'https://dashscope.aliyuncs.com/compatible-mode/v1'}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg font-mono text-slate-900"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">主对话 / 工具调用模型（必填）</span>
                <input
                  type="text"
                  value={chatModel}
                  onChange={(e) => setChatModel(e.target.value)}
                  placeholder="如 gemini-3.5-flash-lite / gpt-4o / qwen-plus"
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg font-mono text-slate-900"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">多模态视觉模型（看图审板 / 手册解析）</span>
                <input
                  type="text"
                  value={visionModel}
                  onChange={(e) => setVisionModel(e.target.value)}
                  placeholder="留空复用主模型；建议 qwen-vl-max / gpt-4o"
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg font-mono text-slate-900"
                />
              </label>
              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="font-medium text-slate-700">点读对照模型（可选，需与主模型不同）</span>
                <input
                  type="text"
                  value={comparisonModel}
                  onChange={(e) => setComparisonModel(e.target.value)}
                  placeholder="例如 qwen-max、deepseek-v4 或 gemini-3.5-flash-lite"
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg font-mono text-slate-900"
                />
                <span className="block text-[10px] text-slate-500">对照模型使用同一接口服务商和 Base URL。点击分析后会发起两次模型请求，并发送当前选中器件的连接摘要与证据。</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={supportsVision && !visionBlockedByName}
                  disabled={visionBlockedByName}
                  onChange={(e) => setSupportsVision(e.target.checked)}
                />
                <span>视觉模型支持图像多模态（看图审板 / 截图手册必选）</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={supportsTools}
                  onChange={(e) => setSupportsTools(e.target.checked)}
                />
                <span>主模型支持工具调用（Function Calling）</span>
              </label>
            </div>
          </div>

          {/* Modality Capability Matrix */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="text-xs font-semibold text-slate-800">3. 当前模态能力核验（缺少对应模态的功能会被提前拦截提示）</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
              <div className={`p-2 rounded-lg border flex items-start gap-2 ${supportsTools ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
                <Wrench className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <div>
                  <div className="font-semibold">协同设计 & 审查智能体</div>
                  <div>{supportsTools ? '支持多轮调用拓扑/审查/绘板工具' : '未开启工具调用，仅能纯文本回答'}</div>
                </div>
              </div>
              <div className={`p-2 rounded-lg border flex items-start gap-2 ${effectiveVisionReady ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900'}`}>
                <Eye className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <div>
                  <div className="font-semibold">原理图/PCB 截图审板 & 截图手册</div>
                  <div>
                    {effectiveVisionReady
                      ? `已就绪（使用 ${effectiveVision}）`
                      : visionBlockedByName
                      ? `「${effectiveVision}」为纯文本模型，请指定多模态视觉模型`
                      : '未启用视觉模态，上传图片将被拦截'}
                  </div>
                </div>
              </div>
              <div className={`p-2 rounded-lg border flex items-start gap-2 sm:col-span-2 ${pdfDirectReady ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
                <FileText className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <div>
                  <div className="font-semibold">整份 PDF 芯片手册直传解析</div>
                  <div>
                    {pdfDirectReady
                      ? '当前模型原生支持 PDF 芯片手册直传解析（Gemini / DeepSeek-Flash）'
                      : '当前为 OpenAI 兼容协议：上传 PDF 时请改为导出关键页 PNG/JPEG 截图上传，或直接粘贴手册文本（或切换 Gemini / DeepSeek-Flash）'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {testResult && (
            <div
              className={`p-3 rounded-lg border text-xs space-y-1 ${
                testResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                {testResult.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                <span>{testResult.message}</span>
              </div>
              {testResult.warnings?.map((w, i) => (
                <div key={i} className="text-[11px] opacity-90">
                  • {w}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testing}
              onClick={handleTest}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 disabled:opacity-50"
            >
              {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{testing ? '测试中...' : '测试连通性与模态'}</span>
            </button>
            {config && (
              <button
                type="button"
                onClick={() => {
                  onSave(null);
                  onClose();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg text-rose-700 hover:bg-rose-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清除自定义配置</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-4 py-1.5 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 text-white"
            >
              保存并生效
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

import { FunctionDeclaration, GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { LlmClientConfig, LlmTaskRole, RoleEndpointConfig } from '../types/eda.ts';

export interface ResolvedLlmConfig {
  provider: 'gemini' | 'openai_compatible';
  apiKey: string;
  baseUrl?: string;
  chatModel: string;
  visionModel: string;
  supportsVision: boolean;
  supportsTools: boolean;
  source: 'ui_config' | 'server_env';
  role?: LlmTaskRole;
}

const LOCAL_OLLAMA_URL_RX = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;

export function isLocalLlmEndpoint(baseUrl?: string): boolean {
  return Boolean(baseUrl && LOCAL_OLLAMA_URL_RX.test(baseUrl.trim()));
}

const KNOWN_TEXT_ONLY_RX =
  /(?:^|\/)(?:deepseek-(?:chat|reasoner|r1|v3)|qwen-(?:turbo|plus|max|long|coder)(?!.*vl)|qwen2\.5-(?:coder|\d+b)(?!.*vl)|o1-mini|o3-mini|gpt-3\.5|yi-large(?!.*vision)|moonshot-v1)/i;

const KNOWN_VISION_RX =
  /(?:gemini-|gpt-4o|gpt-4\.1|gpt-4-vision|gpt-5|claude-3|claude-4|qwen.*vl|glm-4v|glm-4\.5v|deepseek-flash|deepseek-v4|deepseek-vl|internvl|minicpm-v|pixtral|llava|vision|omni)/i;

const KNOWN_PDF_RX = /(?:gemini|deepseek-flash)/i;

export function inferModelSupportsVision(modelName: string): boolean {
  const m = modelName.trim();
  if (!m) return false;
  if (KNOWN_TEXT_ONLY_RX.test(m)) return false;
  if (KNOWN_VISION_RX.test(m)) return true;
  return false;
}

export function resolveLlmConfig(incoming?: Partial<LlmClientConfig> | null): ResolvedLlmConfig {
  const uiKey = incoming?.apiKey?.trim();
  const isLocalUi =
    incoming?.provider === 'openai_compatible' && isLocalLlmEndpoint(incoming?.baseUrl);
  if (incoming && (uiKey || isLocalUi)) {
    const provider = incoming.provider === 'openai_compatible' ? 'openai_compatible' : 'gemini';
    const chatModel = (
      incoming.chatModel?.trim() || (provider === 'gemini' ? 'gemini-3.5-flash-lite' : 'gpt-4o')
    ).replace(/^models\//i, '');
    const visionModel = (incoming.visionModel?.trim() || chatModel).replace(/^models\//i, '');
    const supportsVision =
      typeof incoming.supportsVision === 'boolean'
        ? incoming.supportsVision && !KNOWN_TEXT_ONLY_RX.test(visionModel)
        : inferModelSupportsVision(visionModel);
    const supportsTools = incoming.supportsTools !== false;
    return {
      provider,
      apiKey: uiKey || 'ollama',
      baseUrl: incoming.baseUrl?.trim() || undefined,
      chatModel,
      visionModel,
      supportsVision,
      supportsTools,
      source: 'ui_config',
    };
  }

  const envKey = process.env.GEMINI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || '';
  if (!envKey) {
    throw new Error(
      '尚未配置 AI 模型密钥。请点击右上角「AI 模型配置」填入自定义模型 API Key，或在 .env 中配置 GEMINI_API_KEY。'
    );
  }
  const isEnvOpenAi = !process.env.GEMINI_API_KEY?.trim() && Boolean(process.env.OPENAI_API_KEY?.trim());
  const chatModel = isEnvOpenAi
    ? process.env.OPENAI_MODEL?.trim() || 'gpt-4o'
    : process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const visionModel = process.env.VISION_MODEL?.trim() || chatModel;
  return {
    provider: isEnvOpenAi ? 'openai_compatible' : 'gemini',
    apiKey: envKey,
    baseUrl: (isEnvOpenAi ? process.env.OPENAI_BASE_URL : process.env.GEMINI_BASE_URL)?.trim() || undefined,
    chatModel,
    visionModel,
    supportsVision: inferModelSupportsVision(visionModel),
    supportsTools: true,
    source: 'server_env',
  };
}

/**
 * Resolve role-specific LLM configuration (`planner` / `executor` / `vision`).
 * Backward-compatible: when `roleRouting.enabled` is false/absent, returns the
 * single base config unchanged so existing users experience zero breakage.
 */
export function resolveRoleLlmConfig(
  incoming?: Partial<LlmClientConfig> | null,
  role: LlmTaskRole = 'executor'
): ResolvedLlmConfig {
  const routing = incoming?.roleRouting;
  const roleOverride: RoleEndpointConfig | undefined = routing?.enabled ? routing[role] : undefined;

  let base: ResolvedLlmConfig | null = null;
  try {
    base = resolveLlmConfig(incoming);
  } catch (err) {
    // Allow pure-local role override (e.g. Ollama executor) even if base key is absent
    if (roleOverride?.model?.trim() && isLocalLlmEndpoint(roleOverride.baseUrl)) {
      const model = roleOverride.model.trim().replace(/^models\//i, '');
      return {
        provider: roleOverride.provider ?? 'openai_compatible',
        apiKey: roleOverride.apiKey?.trim() || 'ollama',
        baseUrl: roleOverride.baseUrl?.trim(),
        chatModel: model,
        visionModel: model,
        supportsVision:
          typeof roleOverride.supportsVision === 'boolean'
            ? roleOverride.supportsVision && !KNOWN_TEXT_ONLY_RX.test(model)
            : inferModelSupportsVision(model),
        supportsTools: roleOverride.supportsTools !== false,
        source: 'ui_config',
        role,
      };
    }
    throw err;
  }

  if (!roleOverride || !roleOverride.model?.trim()) {
    return { ...base, role };
  }

  const provider = roleOverride.provider ?? base.provider;
  const baseUrl =
    roleOverride.baseUrl?.trim() ||
    (provider === base.provider ? base.baseUrl : undefined);
  const apiKey =
    roleOverride.apiKey?.trim() ||
    (isLocalLlmEndpoint(baseUrl) ? 'ollama' : base.apiKey);
  const model = roleOverride.model.trim().replace(/^models\//i, '');

  if (role === 'vision') {
    const supportsVision =
      typeof roleOverride.supportsVision === 'boolean'
        ? roleOverride.supportsVision && !KNOWN_TEXT_ONLY_RX.test(model)
        : inferModelSupportsVision(model);
    return {
      ...base,
      provider,
      apiKey,
      baseUrl,
      chatModel: model,
      visionModel: model,
      supportsVision,
      supportsTools: roleOverride.supportsTools ?? base.supportsTools,
      role,
    };
  }

  return {
    ...base,
    provider,
    apiKey,
    baseUrl,
    chatModel: model,
    supportsTools: roleOverride.supportsTools ?? base.supportsTools,
    role,
  };
}

export function assertMultimodalCapability(
  cfg: ResolvedLlmConfig,
  opts: { hasImage?: boolean; hasPdf?: boolean; featureName: string }
): void {
  if (!opts.hasImage && !opts.hasPdf) return;
  if (!cfg.supportsVision || KNOWN_TEXT_ONLY_RX.test(cfg.visionModel)) {
    throw new Error(
      `[模态不匹配]「${opts.featureName}」包含图片/PDF 多模态输入，但当前配置的视觉模型「${cfg.visionModel}」不支持视觉模态。请在右上角「AI 模型配置」中指定多模态模型（如 gemini-3.5-flash-lite / deepseek-flash / gpt-4o / qwen-vl-max / glm-4v-plus）。`
    );
  }
  if (opts.hasPdf && cfg.provider === 'openai_compatible' && !KNOWN_PDF_RX.test(cfg.visionModel)) {
    throw new Error(
      `[模态提示] OpenAI 兼容接口（当前模型 ${cfg.visionModel}）通常仅支持 PNG/JPEG/WebP 图像多模态，不直接接受原始 PDF 文件流。请将原理图/手册关键页导出为图片截图上传，或粘贴文本，或切换为支持原生/Files API PDF 的 Gemini / DeepSeek-Flash 模型。`
    );
  }
}

function isTransientLlmError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(503|429|502|504)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily/i.test(msg);
}

async function withTransientRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isTransientLlmError(err)) {
        await new Promise((r) => setTimeout(r, attempt * 1500));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function normalizeGeminiBaseUrl(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined;
  return raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1beta\/openai$/i, '')
    .replace(/\/v1\/chat\/completions$/i, '')
    .replace(/\/(?:v1beta|v1)$/i, '');
}

function formatLlmError(err: unknown, cfg: ResolvedLlmConfig, model: string): Error {
  const raw = err instanceof Error ? err.message : String(err ?? '未知错误');
  if (/"code"\s*:\s*404|Not Found|\b404\b/i.test(raw)) {
    const endpointHint = cfg.baseUrl
      ? `自定义地址 ${cfg.baseUrl}`
      : cfg.provider === 'gemini'
      ? 'Google Gemini 官方接口'
      : 'OpenAI 兼容接口';
    const advice =
      cfg.provider === 'gemini' && cfg.baseUrl
        ? '提示：如果该地址是 OpenAI 兼容中转（如 OneAPI / NewAPI / 含 /v1），请将「接口协议」切换为「OpenAI 兼容接口」；若为 Gemini 原生反代，请只填根域名（不要带 /v1 或 /v1beta），并核对模型名称。'
        : '提示：请打开右上角「AI 模型配置」核对模型名称与接口地址（Base URL），并点击「测试连通性与模态」验证。';
    return new Error(
      `AI 模型请求返回 404 Not Found（协议: ${cfg.provider}，模型: ${model}，地址: ${endpointHint}）。${advice}（原始返回: ${raw.slice(0, 180)}）`
    );
  }
  return err instanceof Error ? err : new Error(raw);
}

function getGeminiClient(cfg: ResolvedLlmConfig): GoogleGenAI {
  const cleanBase = normalizeGeminiBaseUrl(cfg.baseUrl);
  return new GoogleGenAI({
    apiKey: cfg.apiKey,
    httpOptions: {
      ...(cleanBase ? { baseUrl: cleanBase } : {}),
      headers: { 'User-Agent': 'lceda-codesign-agent' },
    },
  });
}

function openAiEndpoint(baseUrl?: string): string {
  const b = (baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  return b.endsWith('/chat/completions') ? b : `${b}/chat/completions`;
}

function openAiFilesEndpoint(baseUrl?: string): string {
  const b = (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  if (b.endsWith('/chat/completions')) {
    return `${b.slice(0, -'/chat/completions'.length)}/files`;
  }
  return `${b}/files`;
}

async function uploadOpenAiFile(
  cfg: ResolvedLlmConfig,
  media: { mimeType: string; base64Data: string; fileName?: string }
): Promise<string> {
  const form = new FormData();
  // DeepSeek /v1/files requires form fields (purpose) before file part.
  form.append('purpose', 'rich_layout_recognition');
  const rawBytes = Buffer.from(media.base64Data, 'base64');
  const blob = new Blob([new Uint8Array(rawBytes)], {
    type: media.mimeType || 'application/pdf',
  });
  form.append('file', blob, media.fileName?.trim() || 'document.pdf');

  const resp = await fetch(openAiFilesEndpoint(cfg.baseUrl), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: form,
  });
  const data = (await resp.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string };
  };
  if (!resp.ok || !data.id) {
    throw new Error(
      data.error?.message || `Files API 上传 PDF 失败 (HTTP ${resp.status})`
    );
  }
  return data.id;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

const DSML_INVOKE_RX =
  /<[｜|]+DSML[｜|]+\s*invoke\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/[｜|]+DSML[｜|]+\s*invoke>/gi;
const DSML_PARAM_RX =
  /<[｜|]+DSML[｜|]+\s*parameter\s+name="([^"]+)"(?:\s+string="(true|false)")?[^>]*>([\s\S]*?)<\/[｜|]+DSML[｜|]+\s*parameter>/gi;

function parseDsmlToolCalls(text: string): Array<{
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}> {
  if (!text || !/DSML/i.test(text)) return [];
  const calls: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }> = [];
  let invMatch: RegExpExecArray | null;
  DSML_INVOKE_RX.lastIndex = 0;
  while ((invMatch = DSML_INVOKE_RX.exec(text)) !== null) {
    const name = invMatch[1].trim();
    const body = invMatch[2] || '';
    const args: Record<string, unknown> = {};
    let paramMatch: RegExpExecArray | null;
    DSML_PARAM_RX.lastIndex = 0;
    while ((paramMatch = DSML_PARAM_RX.exec(body)) !== null) {
      const key = paramMatch[1].trim();
      const isStrAttr = paramMatch[2];
      const rawVal = (paramMatch[3] ?? '').trim();
      if (isStrAttr === 'false' || (isStrAttr !== 'true' && /^[\[{]|^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(rawVal))) {
        try {
          args[key] = JSON.parse(rawVal);
          continue;
        } catch {
          // keep raw string fallback
        }
      }
      args[key] = rawVal;
    }
    calls.push({
      id: `dsml_call_${Date.now()}_${calls.length}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    });
  }
  return calls;
}

function stripDsmlBlocks(text: string): string {
  if (!text) return '';
  return text
    .replace(/<[｜|]+DSML[｜|]+\s*(?:function_)?calls>[\s\S]*?(?:<\/[｜|]+DSML[｜|]+\s*(?:function_)?calls>|$)/gi, '')
    .replace(/<[｜|]+DSML[｜|]+[\s\S]*$/gi, '')
    .trim();
}

/**
 * Converts Gemini FunctionDeclaration[] schema to OpenAI Chat Completions tools[] format.
 */
function convertSchemaToJsonSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  const obj = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'type' && typeof v === 'string') {
      out.type = v.toLowerCase();
    } else if (k === 'properties' && v && typeof v === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = convertSchemaToJsonSchema(pv);
      }
      out.properties = props;
    } else if (k === 'items') {
      out.items = convertSchemaToJsonSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function convertToolsToOpenAi(tools: FunctionDeclaration[]): Array<Record<string, unknown>> {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: convertSchemaToJsonSchema(t.parameters ?? { type: 'object', properties: {} }),
    },
  }));
}

export async function generateStructuredJson<T>(opts: {
  cfg: ResolvedLlmConfig;
  prompt: string;
  inlineMedia?: { mimeType: string; base64Data: string; fileName?: string } | null;
  geminiSchema?: Record<string, unknown>;
  jsonHint?: string;
}): Promise<T> {
  const { cfg, prompt, inlineMedia, geminiSchema, jsonHint } = opts;
  const useVision = Boolean(inlineMedia);
  const model = useVision ? cfg.visionModel : cfg.chatModel;

  if (cfg.provider === 'gemini') {
    const ai = getGeminiClient(cfg);
    const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
    if (inlineMedia) {
      parts.push({ inlineData: { mimeType: inlineMedia.mimeType, data: inlineMedia.base64Data } });
    }
    parts.push({ text: prompt });
    try {
      const response = await withTransientRetry(() =>
        ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            responseMimeType: 'application/json',
            ...(geminiSchema ? { responseSchema: geminiSchema as never } : {}),
          },
        })
      );
      return JSON.parse(stripJsonFences(response.text ?? '{}')) as T;
    } catch (err) {
      throw formatLlmError(err, cfg, model);
    }
  }

  // OpenAI-compatible path
  const promptWithHint = `${prompt}\n\n请仅输出严格合法的 JSON 对象，不要包含额外 Markdown 说明。${jsonHint ? `\nJSON 字段结构要求：\n${jsonHint}` : ''}`;
  let content: unknown = promptWithHint;
  if (inlineMedia) {
    const isPdfMedia =
      inlineMedia.mimeType === 'application/pdf' ||
      Boolean(inlineMedia.fileName && inlineMedia.fileName.toLowerCase().endsWith('.pdf'));
    if (isPdfMedia && /deepseek-flash/i.test(model)) {
      const fileId = await uploadOpenAiFile(cfg, inlineMedia);
      content = [
        { type: 'file', file_id: fileId },
        { type: 'text', text: promptWithHint },
      ];
    } else {
      content = [
        {
          type: 'image_url',
          image_url: { url: `data:${inlineMedia.mimeType};base64,${inlineMedia.base64Data}` },
        },
        {
          type: 'text',
          text: promptWithHint,
        },
      ];
    }
  }

  const resp = await fetch(openAiEndpoint(cfg.baseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: '你是资深硬件与 EDA 审查专家，只返回严格合法的 JSON 对象。' },
        { role: 'user', content },
      ],
    }),
  });
  const payload = (await resp.json().catch(() => ({}))) as {
    error?: { message?: string };
    choices?: Array<{
      finish_reason?: string;
      message?: { content?: string | null; reasoning_content?: string | null };
    }>;
  };
  if (!resp.ok) {
    throw new Error(payload.error?.message || `OpenAI 兼容接口返回 HTTP ${resp.status}`);
  }
  const choice = payload.choices?.[0];
  const text = (choice?.message?.content ?? '').trim();
  if (!text) {
    if (choice?.finish_reason === 'length') {
      throw new Error(
        '[AI_OUTPUT_INCOMPLETE] 模型输出因达到 max_tokens 上限而被截断（常见于深度思考/推理模型）。请关闭深度思考或换用非推理多模态模型后重试。'
      );
    }
    if (choice?.message?.reasoning_content) {
      throw new Error(
        '[AI_EMPTY_RESPONSE] 模型仅返回了思考过程（reasoning_content），未输出结构化 JSON 正文。建议切换为标准对话/多模态模型或调高输出上限。'
      );
    }
  }
  return JSON.parse(stripJsonFences(text || '{}')) as T;
}

export async function runUnifiedToolLoop(opts: {
  cfg: ResolvedLlmConfig;
  /** Optional fallback planner config used automatically if executor fails 2 consecutive times. */
  plannerCfg?: ResolvedLlmConfig;
  fallbackThreshold?: number;
  systemInstruction: string;
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  tools: FunctionDeclaration[];
  executeTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onTrace: (toolName: string, args: Record<string, unknown>, result: Record<string, unknown>, durationMs: number, round: number) => void;
}): Promise<string> {
  const { cfg, plannerCfg, systemInstruction, prompt, history, tools, executeTool, onTrace } = opts;
  const fallbackLimit = Math.max(1, opts.fallbackThreshold ?? 2);
  const canFallbackToPlanner = Boolean(
    plannerCfg &&
      (plannerCfg.provider !== cfg.provider ||
        plannerCfg.chatModel !== cfg.chatModel ||
        (plannerCfg.baseUrl ?? '') !== (cfg.baseUrl ?? ''))
  );
  const executeWithFallback = async (reason: string, round: number): Promise<string> => {
    onTrace(
      'llm_role_fallback',
      { fromModel: cfg.chatModel, toModel: plannerCfg!.chatModel, threshold: fallbackLimit },
      { ok: true, switchedTo: 'planner', reason },
      0,
      round
    );
    return runUnifiedToolLoop({
      ...opts,
      cfg: plannerCfg!,
      plannerCfg: undefined,
    });
  };

  if (cfg.provider === 'gemini') {
    const ai = getGeminiClient(cfg);
    const contents: Array<{ role: string; parts: unknown[] }> = [
      ...history.slice(-6).map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      })),
      { role: 'user', parts: [{ text: prompt }] },
    ];

    try {
      for (let round = 0; round < 12; round++) {
        const response = await withTransientRetry(() =>
          ai.models.generateContent({
            model: cfg.chatModel,
            contents: contents as never,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
              ...(cfg.supportsTools ? { tools: [{ functionDeclarations: tools }] } : {}),
            },
          })
        );
        const candidateContent = response.candidates?.[0]?.content;
        const calls = response.functionCalls;
        if (!calls || calls.length === 0) {
          return response.text ?? '已完成分析。';
        }
        if (candidateContent) contents.push(candidateContent as never);

        const responseParts: unknown[] = [];
        for (const call of calls) {
          const t0 = Date.now();
          const toolArgs = (call.args ?? {}) as Record<string, unknown>;
          const result = await executeTool(call.name ?? '', toolArgs);
          onTrace(call.name ?? 'unknown', toolArgs, result, Date.now() - t0, round);
          responseParts.push({
            functionResponse: { id: call.id, name: call.name, response: { result } },
          });
        }
        contents.push({ role: 'user', parts: responseParts });
      }
      const summaryResp = await withTransientRetry(() =>
        ai.models.generateContent({
          model: cfg.chatModel,
          contents: contents as never,
          config: { systemInstruction },
        })
      );
      return summaryResp.text ?? '已完成协同分析。';
    } catch (err) {
      if (canFallbackToPlanner) {
        return executeWithFallback(
          `Executor(${cfg.chatModel}) 异常，自动降级至 Planner(${plannerCfg!.chatModel}): ${err instanceof Error ? err.message : String(err)}`,
          0
        );
      }
      throw formatLlmError(err, cfg, cfg.chatModel);
    }
  }

  // OpenAI-compatible multi-turn tool loop (with consecutive failure fallback to plannerCfg)
  const openAiTools = cfg.supportsTools ? convertToolsToOpenAi(tools) : undefined;
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemInstruction },
    ...history.slice(-6).map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: prompt },
  ];

  let consecutiveExecutorFailures = 0;
  for (let round = 0; round < 12; round++) {
    let resp: Response;
    let payload: {
      error?: { message?: string };
      choices?: Array<{
        finish_reason?: string;
        message?: {
          role?: string;
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            id: string;
            type: 'function';
            function: { name: string; arguments: string };
          }>;
        };
      }>;
    };
    try {
      resp = await fetch(openAiEndpoint(cfg.baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.chatModel,
          messages,
          ...(openAiTools ? { tools: openAiTools, tool_choice: 'auto' } : {}),
        }),
      });
      payload = (await resp.json().catch(() => ({}))) as typeof payload;
      if (!resp.ok) {
        throw new Error(payload.error?.message || `自定义模型接口返回 HTTP ${resp.status}`);
      }
      consecutiveExecutorFailures = 0;
    } catch (err) {
      consecutiveExecutorFailures += 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (canFallbackToPlanner && consecutiveExecutorFailures >= fallbackLimit) {
        return executeWithFallback(
          `Executor(${cfg.chatModel}) 连续失败 ${consecutiveExecutorFailures} 次，自动切换至 Planner(${plannerCfg!.chatModel})：${errMsg}`,
          round
        );
      }
      if (canFallbackToPlanner && consecutiveExecutorFailures < fallbackLimit) {
        onTrace(
          'llm_executor_retry',
          { model: cfg.chatModel, attempt: consecutiveExecutorFailures, threshold: fallbackLimit },
          { ok: false, error: errMsg },
          0,
          round
        );
        continue;
      }
      throw err instanceof Error ? err : new Error(errMsg);
    }
    const choice = payload.choices?.[0];
    const msg = choice?.message;
    let toolCalls = msg?.tool_calls;
    if ((!toolCalls || toolCalls.length === 0) && msg?.content) {
      const recovered = parseDsmlToolCalls(msg.content);
      if (recovered.length > 0 && cfg.supportsTools) {
        toolCalls = recovered;
      }
    }
    if (!toolCalls || toolCalls.length === 0) {
      if (!msg?.content?.trim() && choice?.finish_reason === 'length') {
        throw new Error('[AI_OUTPUT_INCOMPLETE] 模型输出被截断（finish_reason=length），请关闭深度思考或换用支持工具调用的快速模型。');
      }
      if (!msg?.content?.trim() && msg?.reasoning_content) {
        throw new Error('[AI_EMPTY_RESPONSE] 模型仅返回了思考内容（reasoning_content）而未返回正式回答或工具调用，请切换标准模型重试。');
      }
      return stripDsmlBlocks(msg?.content || '') || '已完成分析。';
    }
    messages.push({
      role: 'assistant',
      content: stripDsmlBlocks(msg?.content || '') || null,
      ...(msg?.reasoning_content ? { reasoning_content: msg.reasoning_content } : {}),
      tool_calls: toolCalls,
    });
    for (const tc of toolCalls) {
      const t0 = Date.now();
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}');
      } catch {
        parsedArgs = {};
      }
      const result = await executeTool(tc.function.name, parsedArgs);
      onTrace(tc.function.name, parsedArgs, result, Date.now() - t0, round);
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(result),
      });
    }
  }
  const finalMessages = [
    ...messages,
    {
      role: 'user',
      content:
        '本轮工具调用已达上限，请停止调用任何工具，切勿输出 XML 或 DSML 标签，直接用简洁中文总结已完成的设计方案、已生成的原理图/PCB 与下一步建议。',
    },
  ];
  const finalResp = await fetch(openAiEndpoint(cfg.baseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({ model: cfg.chatModel, messages: finalMessages }),
  });
  const finalPayload = (await finalResp.json().catch(() => ({}))) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return stripDsmlBlocks(finalPayload.choices?.[0]?.message?.content || '') || '已完成协同设计分析。';
}

export async function testLlmConnectivity(incoming: Partial<LlmClientConfig>): Promise<{
  ok: boolean;
  provider: string;
  chatModel: string;
  visionModel: string;
  supportsVision: boolean;
  supportsTools: boolean;
  latencyMs: number;
  replyPreview?: string;
  modalityWarnings: string[];
}> {
  const cfg = resolveLlmConfig(incoming);
  const t0 = Date.now();
  const modalityWarnings: string[] = [];
  if (!cfg.supportsVision) {
    modalityWarnings.push(
      `当前视觉模型「${cfg.visionModel}」不支持多模态视觉：原理图/PCB 截图审板与图片版芯片手册解析将被拦截，建议另配视觉模型（如 deepseek-flash / gpt-4o / qwen-vl-max / gemini-3.5-flash-lite）。`
    );
  } else if (cfg.provider === 'openai_compatible' && !KNOWN_PDF_RX.test(cfg.visionModel)) {
    modalityWarnings.push(
      `OpenAI 兼容接口支持 PNG/JPEG 截图多模态；如需直接上传整份 PDF 芯片手册，建议转换为截图或使用 Gemini / DeepSeek-Flash 多模态模型。`
    );
  }
  if (!cfg.supportsTools) {
    modalityWarnings.push('已关闭工具调用（Function Calling）：AI 对话将无法自动调用拓扑分析/审查/绘板工具。');
  }

  let replyPreview = '';
  if (cfg.provider === 'gemini') {
    const ai = getGeminiClient(cfg);
    try {
      const resp = await withTransientRetry(() =>
        ai.models.generateContent({
          model: cfg.chatModel,
          contents: 'Reply with OK',
        })
      );
      replyPreview = (resp.text ?? 'OK').trim().slice(0, 80);
    } catch (err) {
      throw formatLlmError(err, cfg, cfg.chatModel);
    }
  } else {
    const resp = await fetch(openAiEndpoint(cfg.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.chatModel,
        max_tokens: 64,
        ...(/deepseek-flash/i.test(cfg.chatModel) ? { thinking: { type: 'disabled' } } : {}),
        messages: [{ role: 'user', content: 'Reply with OK' }],
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      error?: { message?: string };
      choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null } }>;
    };
    if (!resp.ok) {
      throw new Error(data.error?.message || `HTTP ${resp.status}`);
    }
    const probeMsg = data.choices?.[0]?.message;
    replyPreview = (probeMsg?.content ?? probeMsg?.reasoning_content ?? 'OK').trim().slice(0, 80);
  }

  return {
    ok: true,
    provider: cfg.provider,
    chatModel: cfg.chatModel,
    visionModel: cfg.visionModel,
    supportsVision: cfg.supportsVision,
    supportsTools: cfg.supportsTools,
    latencyMs: Date.now() - t0,
    replyPreview,
    modalityWarnings,
  };
}

# AloneGPU/LCEDA 三角色多模型路由设计（llmProvider.ts 改造参考）

为了兼顾复杂硬件推理精度、高频 MCP 工具调用速度与未来接入本地微调小模型，建议把 `src/lib/llmProvider.ts` 从 `chatModel + visionModel` 升级为 **3 角色模型路由**：

## 1. 模型角色定义

| 角色字段 | 职责范围 | 推荐线上模型 | 后期本地替代路径 |
| :--- | :--- | :--- | :--- |
| `plannerModel` | 需求拆解、电源树计算、Datasheet 约束审核、复杂 DRC 根因诊断 | Claude / Gemini Pro / DeepSeek-R1 / Qwen-Max | 保持强云端模型（低频高价值） |
| `executorModel` | 高频 31 个 MCP 工具调用、参数拼装、子电路实例化、循环修板 | Gemini Flash / Qwen-Coder / GPT-4.1-mini | **接入你蒸馏微调的 7B/14B 本地模型（Ollama / vLLM OpenAI 兼容接口）** |
| `visionModel` | Datasheet PDF 引脚表识别、PCB 预览/晶振包地/顶层铺铜/丝印视觉复审 | Gemini / Qwen-VL / GPT-4o | 可选本地 Qwen-VL |

## 2. 建议新增的接口类型（向后兼容现有 UI 配置）

```typescript
export type LlmTaskRole = 'planner' | 'executor' | 'vision';

export interface RoleEndpointConfig {
  provider: 'gemini' | 'openai_compatible';
  apiKey: string;
  baseUrl?: string;
  model: string;
  supportsTools?: boolean;
  supportsVision?: boolean;
}

export interface MultiRoleLlmConfig {
  planner: RoleEndpointConfig;
  executor: RoleEndpointConfig;
  vision: RoleEndpointConfig;
}
```

## 3. 兼容与降级策略
- 若用户只填了旧版单组 `chatModel + visionModel`，自动映射为：`planner = chatModel`、`executor = chatModel`、`vision = visionModel`，零破坏现有用户配置。
- 若本地 `executorModel`（如 Ollama）连接失败或连续 2 次 JSON Tool Call 校验失败，自动降级回 `plannerModel` 重试并写入轨迹日志。

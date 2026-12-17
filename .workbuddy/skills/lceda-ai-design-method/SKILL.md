---
name: lceda-ai-design-method
description: "This skill should be used when driving an AI agent (Claude Code, GPT, WorkBuddy, Antigravity, DeepSeek) to produce production-grade 嘉立创EDA专业版 or KiCad schematics and PCBs; when writing or reviewing prompts for AI-assisted hardware design; when deciding how to encode design conventions into reusable skills; when planning multi-agent EDA workflows to cut token cost; or when judging the quality of an AI-generated board. It bundles a distilled digest of two 小智学长 field reports (2026-11 and 2026-12), the verbatim 8-stage schematic and 8-stage PCB workflow cards transcribed from their images, the three-round prompt template that produced an STM32G431 4-layer FOC board, and the executable PCB practices extracted from that case. Design-rule thresholds, official wiki evidence and this project's API traps live in the companion skill lceda-pcb-design-rules; this skill owns only the AI-driven workflow layer."
agent_created: true
---

# AI 驱动 EDA 设计方法论（嘉立创EDA / KiCad）

## 目的

把「用 AI 画出能生产的原理图和 PCB」从一句话 demo 变成受控流程。核心判断：**不追求一句话生成完整工程**，而是把设计规范与阶段流程沉淀成 skill，用分步提示词 + 独立审查约束模型输出。

本 skill 只负责**「怎么让 AI 按阶段把设计做出来」**。板子应该怎么设计、官方依据、工程规则门限、本项目的 API 陷阱，一律到 `lceda-pcb-design-rules`（规则知识体系单一来源）检索，不在此重述。

## 何时使用

- 要用 AI agent 生成或修改原理图 / PCB，需要决定用 skill 还是纯自然语言、怎么分轮提示。
- 要把团队设计规范固化为可复用 skill，或评估「某条经验是否该进 skill」。
- 多 agent 协作做硬件设计，需要省 token 的分工与独立审查编排。
- 审查 AI 生成工程的产出质量（布局、布线、可制造性、图纸可读性）。
- 回答「AI 现在能不能画板 / 国产模型行不行 / 立创EDA 与 KiCad 哪个效果好」。

## 核心判据（先于任何提示词）

1. **先定约束再生成**。功能、供电、接口、工作条件、板框、叠层、实际封装、工艺要求，动笔前确定；缺项就让模型先梳理并逐项确认，不要让它自行补全。
2. **成本、供应链、可制造性是硬约束**。AI 默认会给出「成本数百元、器件买不到、封装小到焊不起来」的方案；显式限定成本上限、可采购渠道、最小封装（实践默认 0603 阻容 + 好焊接封装）。
3. **skill 不是唯一也不是万能**。它承载中高级工程师的流程与规范，用于减少幻觉、收敛输出；按自身经验持续迭代，不要一上手就用它做复杂产品。
4. **分步可观察**。每轮只推进一个阶段，检查该轮输出再进下一轮；自然语言路线下每一句提示词都要能验证是否生效。
5. **独立审查不可省**。用子 Agent 审查电路正确性与图纸 / 布局质量，修复后复查；自审自改不算验收。
6. **结论标注性质**。作者实测、作者主张、本工程推测分开写；案例中的数值是**实践做法，不是门限**。

## 使用流程

1. 读 `references/workflow-cards.md` 第 1–2 节，按**原理图 8 阶段**与 **PCB 8 阶段**逐阶段推进；每阶段附「可自动核查项」，能交给本工程规则引擎的交给它。
2. 套用第 3 节的**三段式提示词模板**（需求 + 先梳理后询问 → 逐项确认规格 → 启动子 Agent 审查优化）。
3. 需要判断「用不用 skill / 用哪个模型 / 多 agent 怎么分工」时，读 `references/source-digest.md` 的结论表。
4. 涉及具体线宽、叠层、回流路径、净距等**设计依据**时，切到 `lceda-pcb-design-rules` 的 `scripts/lookup.py <关键词>`，定位后只读命中的那一个文件。
5. 落地到本工程（LCEDA Co-Design Agent）时，按 `workflow-cards.md` 第 5 节把阶段映射到现有 4 条链路；**不改动 `src/**`**（核心代码归 Antigravity）。

## 资源

| 文件 | 内容 | 何时读 |
|---|---|---|
| `references/workflow-cards.md` | 原理图 8 阶段表 + PCB 8 阶段表（图片逐条转录）、可自动核查项、三段式提示词、FOC 案例可执行做法、本工程链路映射 | 每次动手前 |
| `references/source-digest.md` | 两篇原文简练提取：行业现状、环境、两个外部 skill、模型实测、效果评价、失败清单、后续方向；标注实测 / 主张 / 推测与来源日期 | 做工具或模型选型、写方法论时 |

## 边界

- 本 skill 来源于两篇第三方公众号实践文章，**不是嘉立创官方规范**；引用时标明性质，不与官方 wiki 混为一谈。
- 案例中的 2.6 mm 主线、8 过孔/相、0603 默认封装等是**该案例的设计选择**，不得当作 DRC 门限。门限永远以 `pcb_Drc.getCurrentRuleConfiguration()` 与工程规则注册表为准。
- 「6 套 PCB」「2 小时出图」等为**作者自述，本工程未复现**，标注「未验证」。
- 不自动布局布线、不自动改原理图、不生成无证据的 finding；几何类结论若依赖 `geometryEstimated` 的铺铜框，一律跳过。

---
name: easyeda-schematic-net-fanout
description: EasyEDA Pro 原理图元件放置与网络扇出工作流。按 LCSC 批量取器件、用彩色模块框分区、在框内放件、读取引脚坐标、把每个引脚扇出到 net flag（电源/地）或 net port（信号）并连短导线；含桥接执行防转义、坐标系与单位约束、既有原理图的定位删除与验证。用于在 EasyEDA Pro 中经桥接 API 绘制或整理原理图时。
license: MIT
metadata:
  version: "1.2.0"
  source: "https://github.com/easyeda/easyeda-enhanced-schematic-skill"
  internalized: "2026-12-16"
agent_created: true
---

# EasyEDA 原理图放置与网络扇出（内化版 v1.2.0）

## 这是什么

把官方仓库 `easyeda/easyeda-enhanced-schematic-skill`（MIT）的 `SKILL.md` 全文内化为本工程可检索的 Skill。原文 265 行 / 14.6 KB 逐字保存在 [`references/source-full.md`](references/source-full.md)。

解决的问题：在 EasyEDA Pro 原理图上**先把器件摆整齐、再让每个引脚都有可见网络标签和短连线**，得到可读、不重叠、可继续手工连线的原理图。它不判断电气正确性，也不提供 DRC 门限。

## 职责边界（本工程四套 Skill 互不覆盖）

| 需要什么 | 去哪 |
|---|---|
| 50 条审查规则、间距/线宽门限、官方 API 陷阱、wiki 语料 | `lceda-pcb-design-rules` |
| AI 分阶段生成原理图/PCB 的提示词与流程卡 | `lceda-ai-design-method` |
| 跨 EDA 全流程交付合同、制造/首板/CCC、验收判据 | `pcb-revision-release` |
| **EasyEDA 原理图画布上的放置、模块框分区、网络扇出** | **本 skill** |

## 章节索引（行号指 `references/source-full.md`）

| 主题 | 行 |
|---|---|
| Overview | 14 |
| Step 1 按 LCSC 批量取器件 | 20 |
| Step 2 放置与间距 | 30 |
| Module-Box Layout（先画模块框再放件，推荐） | 32 |
| 模块内元件摆放 | 59 |
| Step 3 读取全部引脚坐标 | 81 |
| Step 4 定义网络分配 | 91 |
| Step 5 创建 net flag/port 与短连线 | 98 |
| Step 6 经桥接执行，避免 shell 转义 | 122 |
| 坐标系（关键） | 138 |
| Key Pitfalls | 144 |
| 修改既有原理图（读线位/读件位/定位删除） | 193 |
| Verification | 232 |
| Reference Example | 262 |

## 原文硬约束（摘要，细节见对应章节）

1. **原理图坐标单位 = 0.01 inch（10 mil）**；网格步进 10 = 100 mil（第 138 行）。
2. **多模块设计先画彩色模块矩形，再在矩形内放件**——这是「原理图分区」的官方做法（第 32 行）。
3. 批量取器件用 `lib_Device.getByLcscIds()` 一次拿全 uuid / libraryUuid（第 20 行）。
4. `otherProperty` 的键名是**英文**（如 "Supplier Part"），用中文键会抛 `is not defined`（第 20 行）。
5. 每个引脚都要有**可见网络标签 + 短连线**，不留裸引脚（第 98 行）。
6. 经桥接执行时按第 122 行方式传参，避免 shell 转义破坏脚本。
7. 修改既有原理图前先读线与件的位置，按定位删除流程处理，不要盲删（第 193 行起）。

## 与本工程既有实现的关系

- 本工程写操作仍受 `gateWrite()`、命令组事务约束，且**绝不调用 EDA 内置自动布线**；本 skill 只涉及原理图图面对象，不涉及 PCB 布线。
- 原理图区域/分区在规则层**仍无机检规则**（`SCH-AREA-01` 未实现，capture 无图框字段）。本 skill 提供的是"怎么画对"的操作方法，不是"画错会报错"的检查器，两者不要混淆。

## 使用方式

遇到原理图绘制/整理任务时，先看本页摘要；需要具体 API 签名、参数顺序、坑的原文表述时，只读 `references/source-full.md` 对应行段，**不要整篇加载**。

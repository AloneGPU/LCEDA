# lceda-distilled-layout

面向 **Windows + 嘉立创EDA专业版 (`lceda-pro >= 4.1.126`)** 的硬件原理图与 PCB Layout 蒸馏技能包。

- **对接模式**：对接 **AloneGPU/LCEDA (`lceda-codesign-agent` v3.0.0)** 的 31 个 MCP 工具与 `.workbuddy/skills/` 体系（严格遵守铁律：严禁调用嘉立创内置自动布线，统一走工作台本地路由 `pcbRouter.ts` 与 `ExecutionEngine` 串行锁）
- **重点板型**：STM32 / ESP32 综合控制板
- **默认叠层与工艺**：4 层板 (Top-GND-PWR-Bot)（信号线宽 8mil · 电源线宽 25mil · 间距 6mil · 过孔 0.3/0.55mm）
- **内置立创基础库子电路模块**：5 个

## 对接 AloneGPU/LCEDA 快速安装（Windows）

1. 解压压缩包到本地目录（如 `D:\skills\lceda-distilled-layout`）。
2. 安装到 `AloneGPU/LCEDA` 项目的 WorkBuddy Skills 目录：
   ```powershell
   powershell -ExecutionPolicy Bypass -File D:\skills\lceda-distilled-layout\install-windows.ps1 -TargetRoot "D:\path\to\LCEDA\.workbuddy\skills"
   ```
3. 如需留存技能归档包，将下载的 `lceda-distilled-layout.zip` 复制到 `LCEDA\.workbuddy\skill-packages\` 目录即可。

## 持续扩充你的 Agent 知识库与基准板

1. **从 `awesome-kicad-projects` 蒸馏布局先验**（增强 `autoLayoutEngine.ts` 与 `lceda_place_components` 间距手感）：
   ```powershell
   python distill/extract_kicad_priors.py D:\datasets\awesome-kicad-boards knowledge/layout-priors.json
   ```
2. **把蒸馏模块直接导出为 `AloneGPU/LCEDA/src/lib/circuitBlocks.ts` 电路块草稿**（扩充内置 7 个电路块）：
   ```powershell
   python distill/export_circuit_block_ts.py knowledge/subcircuits/mcu-stm32f103-min.json tmp/stm32_block.ts
   ```

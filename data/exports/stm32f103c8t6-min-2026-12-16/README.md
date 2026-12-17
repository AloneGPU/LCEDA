# STM32F103C8T6 最小系统板 — 交付与验收记录

- 工程：嘉立创 EDA（专业版）当前工程 `DSH` → `Board1`
- 板卡：**55 × 46 mm**，2 层，1.6 mm，圆角板框
- 器件：24 个（C8734 / C6186 / C2765186 / C2682774 等）
  - 主控 STM32F103C8T6（LQFP-48）
  - 电源：USB-C 5V 输入 + AMS1117-3.3 + 10uF×2 + 100nF×7
  - 时钟：8MHz 4P 晶振 + 22pF×2 + 8 颗 GND 包地过孔
  - 复位/启动：10k 上拉 + 100nF（NRST）、10k 下拉（BOOT0）、复位按键
  - 调试/指示：SWD 1×4 排针、PC13 LED + 1k
  - **不包含**：CH340C / USB 数据线 / GPIO 扩展排针（紧凑最小系统，烧录走 SWD）
- 最终布线：333 走线 / 52 过孔 / 1 块 GND 铺铜

## 验收结果（2026-12-16 live 实测）

| 项 | 结果 |
|---|---|
| 嘉立创 EDA 官方 DRC | **0**（passed） |
| 飞线（ratlines） | **0** |
| 板外图元 | **0** |
| 确定性审计 | `layoutScore=100`，0 error / 0 warning；仅 10 条 `DFM-DIAG-01` info（>3mm 的 45° 斜线） |
| 打板前交叉审查 | **ready_after_manual_check**（0 P0 / 0 P1；P2 = 10 条长斜线 + ESD/TVS 建议） |
| 制造导出 | BOM / Gerber / PnP 全部成功，Gerber 层校验无缺层 |
| 语料/规则 | 50 条规则；MCP 31 工具 / 50 规则（live 回归通过） |

## 文件

- `BOM_Verified.csv` — BOM（UTF-16LE 编码）
- `Gerber_Verified.zip` — Gerber 压缩包（15 项，含 GTL/GBL/GTO/GBO/GTS/GBS/GTP/GKO、3 个钻孔文件、FlyingProbeTesting.json、下单必读.txt）
- `PnP_Verified` — 贴片坐标（UTF-16LE 编码）
- `Gerber_Verified` — 原始导出文件（内容同 zip，无扩展名）

## 投板前仍需人工确认（不由自动审查代替）

1. **丝印/1 脚/极性/3D 封装与朝向**：自动采集未读取丝印图元，RL-5 为 not_verified；请在 EDA 中目视核对。
2. **USB-C 仅作 5V 供电输入**：CC1/CC2 各有 5.1k 下拉；未加 ESD/TVS，频繁插拔或量产建议在 VBUS 近接口处追加 TVS（P2 建议）。
3. **实物验证**：未做打板、受控限流上电、示波器/功能测试；电脑端验证不能替代实板验证。
4. **GB 长斜线**：10 条 >3mm 的 45° 走线是本次审计的 P2/info 级提示（45° 布线本身符合常规 PCB 实践，如必须消除可在 EDA 中改走 90°+45° 折线）。
5. **SWD 烧录**：本板没有板载 USB-UART/调试器；SWD 排针引脚顺序按 3V3 / SWDIO / SWCLK / GND 定义，接调试器前请核对线序。

> 生成方式：当前工程 → `POST /api/cli/sync-project`（Board1 原理图+封装）→ 本地 `routePcb` 走线（无 EDA 原生自动布线）→ 包地过孔/线头清理 → `rebuildPours` → 官方 DRC 复读 → `POST /api/export/manufacture`。全程未调用嘉立创 EDA 内置自动布线。

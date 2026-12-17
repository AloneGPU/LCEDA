# STM32F103C8T6 最小系统板 — 全引脚排针版交付记录

- 工程：嘉立创 EDA（专业版）当前工程 `DSH` → `Board1`
- 板卡：**56 × 44 mm**，2 层，1.6 mm，圆角板框（R3mm）
- 器件：**24 个**
  - 主控 STM32F103C8T6（LQFP-48）
  - 电源：USB-C 16P（仅 5V 输入）+ AMS1117-3.3；10uF×2（C1/C2）+ 100nF×6（C3/C4/C5/C6/C7/C11）
  - 时钟：8MHz 4P 晶振 Y1 + 22pF×2（C12/C13）；晶振放在 MCU 正上方并旋转 C13 以缩短 XTAL 成对走线
  - 复位/启动：R3 10k + C11 100nF（NRST）、R4 10k（BOOT0）、复位按键 SW1（靠近 R3/C11，NRST 不再横穿整板）
  - 指示：PC13 LED D1 + 1k R5
  - 调试/扩展：**SWD 5P 排针 J2**（C5156614）+ **H1/H2 两个 1×20 2.54 mm 排针**（C5156618，56 mm 长边首尾排布）
- 最终布线：**579 走线 / 82 过孔 / 2 块 GND 铺铜（顶层 + 底层）/ 2 个晶振净空区**
- 布局：U1 居中；H1 在上边、H2 在下边；J1 左缘；J2 右缘；SW1 在左上；晶振在 U1 上方（EDA 画布因 Y 轴向上显示在 U1 下方）

## 排针定义

### J2 SWD 5P（右缘，pin1 在捕获坐标上侧）
| Pin | 网络 | 说明 |
|---|---|---|
| 1 | 3V3 | 目标板供电（调试器可参考） |
| 2 | SWDIO | PA13 |
| 3 | SWCLK | PA14 |
| 4 | GND | |
| 5 | GND | 第二个地；**NRST 不在 J2**，改由 H1 pin7 引出 |

> 说明：为缩短 NRST 回路并把复位按键放到 R3/C11 旁，J2 pin5 由 NRST 改为第二个 GND。NRST 在 H1 pin7，SWD 调试器如需要 NRST 请从 H1 pin7 引线。

### H1（1×20，上边，从左到右 pin1→pin20）
| Pin | 网络 | Pin | 网络 |
|---|---|---|---|
| 1 | BOOT0 | 11 | PA2 |
| 2 | 3V3 | 12 | GND |
| 3 | GND | 13 | 3V3 |
| 4 | USB_5V | 14 | PA3 |
| 5 | PC13 | 15 | PA4 |
| 6 | PC14 | 16 | PA5 |
| 7 | NRST | 17 | PA6 |
| 8 | PA0 | 18 | PA7 |
| 9 | PA1 | 19 | PB0 |
| 10 | PC15 | 20 | PB1 |

### H2（1×20，下边，从左到右 pin1→pin20）
| Pin | 网络 | Pin | 网络 |
|---|---|---|---|
| 1 | PB9 | 11 | PA10 |
| 2 | PB8 | 12 | PA9 |
| 3 | PB7 | 13 | PA8 |
| 4 | PB6 | 14 | PB15 |
| 5 | PB5 | 15 | PB14 |
| 6 | PB4 | 16 | PB13 |
| 7 | PB3 | 17 | PB12 |
| 8 | PA15 | 18 | PB2 |
| 9 | PA12 | 19 | PB10 |
| 10 | PA11 | 20 | PB11 |

**GPIO 完整性**：35 个可用 GPIO 全部引出（H1 13 + H2 20 + J2 的 PA13/PA14 2）；NRST、BOOT0、5V、3V3、GND 也在排针上。PD0/PD1 已用作板载 8MHz 晶振（XTAL_IN/XTAL_OUT），不重复引出；PA11/PA12 在 H2 上（本板未做 USB 数据，可作普通 GPIO）。

## 验收结果（2026-12-16 live 实测）

| 项 | 结果 |
|---|---|
| 嘉立创 EDA 官方 DRC | **0**（passed） |
| 飞线（ratlines） | **0** |
| 板外图元 | **0** |
| 确定性审计 | 45 条 info，**0 error / 0 warning**；全部为 `DFM-DIAG-01`（>3mm 的 45° 斜线）；`DFM-RIGHT-01`/`DFM-ACUTE-01`/`SI-GUARD-01` 均为 0 |
| 打板前交叉审查 | **ready_after_manual_check**（0 P0 / 0 P1；P2 = 45 条长斜线 + USB ESD/TVS 建议；`RL-1` 提示 USB_5V 换层偏多） |
| 晶振包地/净空 | Y1 本体净空区 x=25.9–30.1 / y=9.05–12.55 mm（底层 [2,5,7] 禁器件/走线/铺铜；顶层 [7] 禁铺铜）；10 颗 GND 包地过孔（2 颗原有 + 8 颗新增），最近邻最大间距 **2.20 mm** ≤ 2.54 mm |
| 晶振走线长度 | XTAL_IN 合计 **11.9 mm**，XTAL_OUT 合计 **6.4 mm**（C13 旋转 180° 后 XTAL_OUT 走右侧，不再绕 U1 左侧） |
| SWD 排针 | 5P（pin5 改 GND），丝印 `SWD` 标题 + `3V3/SWDIO/SWCLK/GND/GND` 逐脚标签；J2 的 5 个焊盘/5 个网络全部匹配 |
| 铺铜 | **顶层 + 底层整板 GND 铺铜**；晶振净空区按顶层 [7] 禁铺、底层 [2,5,7] 禁布/禁铺自动避让；`rebuildPours` 后官方 DRC 仍 0 |
| 制造导出 | BOM 2,450B / Gerber 99,406B / PnP 10,054B 全部成功，Gerber 15 项无缺层 |

### 走线规整度说明（针对“直角/锐角/差分线”反馈）
- 本板所有信号走线均为 45° 斜线或横平竖直；审计未报任何 `DFM-RIGHT-01`（直角）或 `DFM-ACUTE-01`（锐角）。
- 45° 长斜线为 `DFM-DIAG-01` **info/P2**（>3mm），不是直角/锐角；它们是 U1 到 H1/H2 的长排针扇出（如 PB11 24.7mm）。若要进一步缩短，需要把 1×20 长排针改为 2×10 双排针并重排，属于下一版布局调整。
- 本板没有 USB 差分对（仅 5V 供电）；成对时钟 XTAL_IN/XTAL_OUT 已放在 U1 正上方、C13 旋转 180°，总长分别 11.9/6.4 mm；SWDIO/SWCLK 总长 31.7/32.0 mm，长度基本匹配（差 0.3 mm），如需更短可将 J2 再靠近 U1。

## 文件

- `BOM_Verified.csv` — BOM（UTF-16LE；24 行，含 H1/H2/J2）
- `Gerber_Verified` — Gerber 压缩包（zip，15 项，无缺层，99,406 B，含顶层/底层 GND 铺铜）
- `Gerber_Verified.zip` — 同内容、带扩展名的便携副本
- `PnP_Verified` — 贴片坐标（UTF-16LE；24 行）
- 工程/设计数据：
  - `data/designs/stm32f103c8t6-min-live-2026-12-16/full/project-56x44-final.json`（最终 live 工程快照）
  - `data/designs/stm32f103c8t6-min-live-2026-12-16/full/design-input.json`
  - `data/designs/stm32f103c8t6-min-live-2026-12-16/full/pre-tapeout-review.json`
  - `data/designs/stm32f103c8t6-min-live-2026-12-16/full/eda-board-full.png`（真实 EDA 画布快照）
  - `data/designs/stm32f103c8t6-min-live-2026-12-16/full/crystal-guard-zoom.png`（晶振净空与包地过孔局部）

## 投板前仍需人工确认

1. **丝印 / 1 脚 / 极性 / 3D 封装与朝向**：请在 EDA 中目视核对；尤其 J1 USB-C 开口朝板外、H1/H2/J2 的 1 脚方向、Y1 的 2/4 脚、SW1 与 LED 方向。
2. **USB-C 仅作 5V 供电输入**：CC1/CC2 各有 5.1k 下拉；未加 ESD/TVS，频繁插拔或量产建议在 VBUS 近接口处追加 TVS（P2 建议）。
3. **SWD 线序**：J2 pin1..5 = 3V3 / SWDIO / SWCLK / GND / GND；NRST 在 H1 pin7。接调试器前请核对。
4. **PD0/PD1**：已用于 8MHz 晶振，未引出到 H1/H2；如需使用需去掉晶振或在板外改时钟方案。
5. **45° 长斜线**：45 条 >3mm 45° 斜线为 info/P2，符合常规 45° 布线；若必须压到 3mm 内，需要改 2×10 排针或重排扇出，不是当前 1×20 版能直接消除的。
6. **实物验证**：未做打板、受控限流上电、示波器/功能测试；电脑端验证不能替代实板验证。
7. **复现说明**：最终布线是在 live 中按本次布局走的；为验证 1×20 全引出曾临时调整 `pcbRouter` 的晶振预留区与 PC15/PB11 提前量，验证完成后已把这些实验参数从通用 router 代码恢复，最终结果以本目录 live 工程快照和 Gerber 为准。

> 生成方式：当前工程 Board1 原位同步 → 手工布局（24 器件；晶振移到 U1 正上方，C13 旋转 180°，SW1 移到 R3/C11 旁，J2 pin5 改 GND）→ 本地 `routePcb` 全引脚扇出（未调用 EDA 原生自动布线）→ 手工补齐 U1.23 GND 过孔、J1 第二 VBUS 过孔 + 底层连线、GND 让位、两条 J1 悬空 GND 死端清理 → 加晶振 8 颗包地过孔 + 净空区 → 顶层补整板 GND 铺铜（保留晶振顶层禁铺）→ `rebuildPours` → 官方 DRC 复读 0 → 可选丝印 → `POST /api/export/manufacture`。

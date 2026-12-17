# STM32F103C8T6 最小系统板 — 紧凑版交付与验收记录

- 工程：嘉立创 EDA（专业版）当前工程 `DSH` → `Board1`
- 板卡：**44 × 30 mm**，2 层，1.6 mm，圆角板框（R3mm）
- 器件：24 个
  - 主控 STM32F103C8T6（LQFP-48）
  - 电源：USB-C 16P 5V 输入 + AMS1117-3.3 + 10uF×2 + 100nF×8（C3–C9、C11）
  - 时钟：8MHz 4P 晶振 Y1 + 22pF×2；**8 颗 GND 包地过孔**；晶振本体底部 netkeepout（NO_COMPONENTS / NO_WIRES / NO_POURS）+ 顶层 NO_POURS
  - 复位/启动：R3 10k 上拉 + C11 100nF（NRST）、R4 10k 下拉（BOOT0）、复位按键 SW1
  - 调试/指示：**SWD 1×5 2.54mm 排针 J2**（料号 C5156614），引脚 1=3V3、2=SWDIO、3=SWCLK、4=GND、5=NRST；丝印 `SWD` 标题 + 5 个引脚功能标签（3V3 / SWDIO / SWCLK / GND / NRST）；PC13 LED D1 + 1k R5
  - **不包含**：CH340C / USB 数据线 / GPIO 扩展排针（紧凑最小系统，烧录走 SWD）
- 最终布线：**344 走线 / 51 过孔 / 1 块 GND 铺铜**
- 布局：手工紧凑布局，J1 在左缘、J2 在右缘、U1 居中、晶振/负载电容紧邻 MCU、去耦电容分布在 U1 四周

## 验收结果（2026-12-16 live 实测）

| 项 | 结果 |
|---|---|
| 嘉立创 EDA 官方 DRC | **0**（passed） |
| 飞线（ratlines） | **0** |
| 板外图元 | **0** |
| 确定性审计 | `layoutScore=100`，0 error / 0 warning；仅 8 条 `DFM-DIAG-01` info（>3mm 的 45° 斜线） |
| 打板前交叉审查 | **ready_after_manual_check**（0 P0 / 0 P1；P2 = 8 条长斜线 + USB ESD/TVS 建议） |
| 制造导出 | BOM / Gerber / PnP 全部成功，Gerber 15 项无缺层 |
| 晶振包地/净空 | 8 颗 GND 过孔在 2.54mm 环带内（最近邻最大间距 1.22mm）；Y1 本体底部 netkeepout 已建；底层铺铜已按净空区重建 |
| SWD 排针 | 5P 含 NRST，live capture 5 个焊盘与 5 个网络全部匹配；丝印 `SWD` 标题 + 5 个引脚功能标签已加并写入 TopSilk |

## 文件

- `BOM_Verified.csv` — BOM（UTF-16LE 编码；J2 行：`2.54-1*5` / `HDR-TH_5P-P2.54-V-M` / C5156614）
- `Gerber_Verified` — Gerber 压缩包（zip，15 项，含 GTL/GBL/GTO/GBO/GTS/GBS/GTP/GKO、3 个钻孔文件、FlyingProbeTesting.json、下单必读.txt）
- `Gerber_Verified.zip` — 同内容、带扩展名的便携副本
- `PnP_Verified` — 贴片坐标（UTF-16LE 编码；24 行）

## 投板前仍需人工确认（不由自动审查代替）

1. **丝印 / 1 脚 / 极性 / 3D 封装与朝向**：请在 EDA 中目视核对；尤其 J1 USB-C 开口朝板外、J2 1 脚（3V3）位置、Y1 2/4 脚、SW1 与 LED 方向。
2. **USB-C 仅作 5V 供电输入**：CC1/CC2 各有 5.1k 下拉；未加 ESD/TVS，频繁插拔或量产建议在 VBUS 近接口处追加 TVS（P2 建议）。
3. **实物验证**：未做打板、受控限流上电、示波器/功能测试；电脑端验证不能替代实板验证。
4. **8 条长斜线**：>3mm 的 45° 走线为 P2/info 级提示（45° 布线符合常规 PCB 实践；如必须消除可在 EDA 中改为横平竖直 + 45° 转角过渡）。
5. **晶振净空**：晶振本体底部 keepout 覆盖 x=18.0–22.4、y=12.6–16.3 mm；如需连同负载电容 C12/C13 一并净空，可再扩大净空区并复跑 DRC。
6. **SWD 烧录**：本板没有板载 USB-UART/调试器；J2 引脚顺序为 1=3V3 / 2=SWDIO / 3=SWCLK / 4=GND / 5=NRST，接调试器前请核对线序。

> 生成方式：当前工程 Board1 原位同步 → 手工布局（live 命令组移动封装，J2 下移以让出 NRST 走线）→ 本地 `routePcb` 走线（未调用 EDA 原生自动布线）→ 清理 GND 死端 → 补晶振包地过孔 + 建立净空区 → `rebuildPours` → 官方 DRC 复读 → `POST /api/export/manufacture`。旧版 55×46 导出仍保留在 `data/exports/stm32f103c8t6-min-2026-12-16/`。

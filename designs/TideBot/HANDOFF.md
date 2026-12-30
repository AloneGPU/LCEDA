# TideBot 反重力接续工单 · S3 背面屏版

**已签收并完成 T0～T5 整改与重开复测（未投板、未下单、未烧录）。此节覆盖下方历史版。**

请先读仓库 AGENTS.md，在此节下填写签收时间、客户端会话、原工程核对结果和下一步。每步追加实际执行记录，列出改前、改后、保存重开复读数据及证据路径。严禁模拟数据，不能关闭规则、忽略实体干涉或调用嘉立创内置自动布线。

## 入口和冻结基线

- 目录 E:\LCEDA-main\LCEDA-main\designs\TideBot。仅操作嘉立创 robot / Board1，工程 e62d3a55a0bd40afa99c1502b3ee01c5、PCB1 d5189daa2e8f9f1c。写前核对 UUID，另存新备份，先 gateWrite，按当前授权范围操作，PCB 必须命令组可回滚。原理图无事务，涉及新增改图时按仓库规则确认。不动其他工程。
- 冻结基线 evidence/hand-v2；本轮独立基线备份与全部整改重开复测证据位于 **evidence/hand-v3**（`before/` 为写前实时备份，根目录为重开复测最终产物）。客户端是设计源，快照用于对照，未重放旧版脚本，未修改原理图。
- 重开复测最终状态：**71 位号、43 网络、225 个联网焊盘零差异**，**830 线段、206 过孔（较基线 -6 过孔）、0 飞线**。嘉立创原生 **ERC 0 错误 0 警告、DRC 0 错误 0 警告**；工作台独立审查 **`total: 21, errors: 0, warnings: 1`**（仅余 `PCB-VIA-LIMIT-01`，`DFM-DEAD-01 = 0`、`SI-DIFF-* = 0`）。未烧录、未通电、未试装、未投板。固件 `tide_s3` 已重新编译（`evidence/hand-v3/s3-build.log`）。
- 用户提供 ESP32-S3-WROOM-1-N16R8。保持 GH1.25 两针 J6，1 正 2 负，单节带保护 3.7 V 锂电，满充 4.2 V。保留 Type-C 和 J7 两路供电、LM66200 防反灌及红色 LED1。C11 不装。优先方便手焊。

## 顺序执行并逐项回填

- [x] T0 签收并独立复测。已执行留档校验与官方客户端四页原理图 / PCB1 全量重采、重算飞线、重铺和原生 DRC，并走工作台 `live/capture` 与 `v1/tools/audit`。`before/` 与 `hand-v2` **100% 一致**（71 位号、43 网络、225 脚零差异，827 线段、212 过孔、0 飞线、ERC/DRC 双零、工作台 `total: 23, errors: 0, warnings: 1`）。

~~~powershell
python robot_check.py evidence/hand-v2/rearSch.json --capture evidence/hand-v2/capture.json
python evidence/hand-v2/verify.py
python robot_check.py evidence/hand-v3/rearSch.json --capture evidence/hand-v3/capture.json
python evidence/hand-v3/verify_v3.py
~~~

- [x] T1 屏幕和机械复核。已核验底层 `J2`（`C54876673` 直排针，`BOTTOM`, `rot=180°`, `(27,51)`）针序、底层丝印、暂估 `32×43.72 mm` 投影净空、Y 轴翻面外壳 8 处开孔与 `LCD_BLK` 直连 `GPIO8` 风险；未在主板猜孔，未恢复正面排母。详列 5 项实物卡尺/万用表待测项与棱镜镜像检查（见下方执行日志）。
- [x] T2 USB 全链路。已完成 `D1 (USBLC6-2SC6 C2687116)` 原厂手册通道核验（`1↔6`, `3↔4` 对称直通），纯 PCB 旋转 `D1` `180°` 至 `(26.40, 9.50)`、对齐 `R9` 至 `(27.16, 13.09)`、补清 4 条死端残桩（含 `VBAT` 死端）、连通 `D1-2 GND` 至主地并在 `USB_DP` 顶层加单处 45° 倒角微蛇形调平段（`+1.168 mm`）。**`D+ / D- / USB_DP / USB_DM` 全部 100% 顶层 `0` 过孔**；`USB_DP 10.415 mm` vs `USB_DM 10.654 mm`（**`ΔL = -0.239 mm << 1.2 mm`**，`SI-DIFF-SKEW-01` 与 `SI-DIFF-03` 已清零）。`UART_TX` 仍全顶层 `110.179 mm / 0 过孔`，已记录 `J4/CH340N` 驱动共存边界。
- [x] T3 低电量可靠性。已完成 `pio run -e tide_s3 -j 6` 真实编译（`SUCCESS 8.94 s`，未烧录）、`Q1+L1+U2 SY8089AAAC` 与电池内阻压降实算、`src/robot.cpp` `pollBattery()` 风险审计、`TP4054` `R20=4.7 kΩ (~213 mA)` 容量匹配核查，以及 **Buck-Boost（`TPS63070/TPS63020` vs 手焊模块）+ 硬件 UVLO + `VBUS_SENSE`** 备选方案书（`evidence/hand-v3/t3-power-reliability.md`）。待用户确认电池规格与是否改版。
- [x] T4 工作台 `PCB-VIA-LIMIT-01`。已将 **`D+` (`2→0`)、`SPI_MOSI` (`3→1`)、`LCD_CS` (`4→1`)** 压缩至 `<= 2` 过孔，总过孔 `212 → 206`；对 `FB_3V3 / MIC_INV / MIC_ADC` 完成离线 `<= 2`-via 可行性复核与定量噪声/回流/手焊间距审计（`evidence/hand-v3/t4-via-hi-z-audit.json`）。遵循“不破坏完整地或屏幕顺序”原则，其余 7 条固定布局跨板/密集网络（`EN 10, BOOT 8, MIC_INV 5, FB_3V3 4, I2C_SCL 4, TOUCH 4, MIC_ADC 3`）如实保留 `PCB-VIA-LIMIT-01` 警告。
- [x] T5 收口。已显式执行保存 → 关闭 → 重开 `PCB1`，重铺铜、重算飞线、原生 DRC、工作台 `live/capture` + `v1/tools/audit`、`robot_check.py`、`verify_v3.py` 与独立子代理 `pcb-preview.png` Visual QA（**PASS with MINOR WARN**），记录全套 SHA-256 并同步本文件与 `README.md`。**`robot-assembly.pdf` 尚未重导（无本地脚本），投板前请在嘉立创客户端重导以同步 `D1` 180° 与 `R9` 对齐。暂不投板。**

## 签收与执行日志

- **签收时间**：`2026-12-30`（执行完成收口：`2026-12-30 08:33+08:00`）
- **客户端会话**：`859009b8-0c84-49b0-bee4-4e324a643372`（`robot | 嘉立创EDA(专业版) - V4.1.148`）
- **工程核对**：`AloneZ/robot`（`projUuid = e62d3a55a0bd40afa99c1502b3ee01c5`），`Board1 / PCB1 = d5189daa2e8f9f1c`；原理图四页（`01 USB与稳压电源` 26/75、`02 ESP32与下载扩展` 19/70、`03 显示触摸与运动` 25/67、`04 双路输入防反灌` 5/13）**零变更**。
- **操作边界遵守**：所有 PCB 写操作均在 `beginCommandGroup` / `commitCommandGroup` 内完成，`rebuildAllCopperRegions()` 均在命令组外执行；未调用嘉立创内置自动布线，未关闭/放宽任何 ERC/DRC/审查规则，未改原理图，未猜 LCD 安装孔，未烧录，未投板下单，未碰 `AI蜂箱` 或 `:3102` 后端。

### T0～T5 改前 / 改后 / 保存重开复读总表

| 指标 | 改前基线（`hand-v2` / `before/`） | 改后（重铺 & DRC 后） | 保存→关闭→重开复读（`hand-v3/`） | 证据路径 |
| --- | :---: | :---: | :---: | --- |
| 位号 / 网络 / 联网焊盘 | `71 / 43 / 225`（0 差异） | `71 / 43 / 225` | `71 / 43 / 225`（0 差异） | `rearSch.json`, `capture.json` |
| 走线段数 / 过孔总数 | `827 / 212` | `830 / 206` | `830 / 206`（`pours: 2, regions: 10`） | `rearFinalPCB.json`, `rearFinalDR.json` |
| 飞线 / 原生 ERC / 原生 DRC | `0 / 0 / 0` | `0 / 0 / 0` | **`0 / 0 / 0`**（`state: passed`） | `rearFinalDR.json`, `rearSch.json` |
| 工作台 `audit.json` | `{ total: 23, errors: 0, warnings: 1 }` | `{ total: 21, errors: 0, warnings: 1 }` | **`{ total: 21, errors: 0, warnings: 1 }`**（仅 `PCB-VIA-LIMIT-01`） | `audit.json` |
| `DFM-DEAD-01` / `SI-DIFF-*` | 初始无新残桩 | `0 / 0` | **`0 / 0`**（已清除 4 条死端及 `SI-DIFF-SKEW-01`） | `audit.json`, `t2-polish-skew-stubs.json` |
| `D+ / D- / USB_DP / USB_DM` | `D+` 有 2 过孔、底面斜线 | 全顶层 `0` 过孔 | **全顶层 `0` 过孔** | `usb-after-report.json`, `verify_v3.py` |
| `USB_DP` vs `USB_DM` 串阻后 | — | `10.415 / 10.654 mm` | **`10.415 / 10.654 mm`（`ΔL = -0.239 mm`）** | `verify_v3.py`, `t2-polish-skew-stubs.json` |
| 正插 `A6/A7` 端到端（Dijkstra） | `D+ 21.202 (2v) / D- 15.615 (0v)`，偏 **`+5.587 mm`** | — | `D+ 16.823 (0v) / D- 20.096 (0v)`，偏 **`-3.273 mm`** | `usb-before-report.json`, `usb-after-report.json` |
| 反插 `B6/B7` 端到端（Dijkstra） | `D+ 22.429 (2v) / D- 14.799 (0v)`，偏 **`+7.630 mm`** | — | `D+ 16.659 (0v) / D- 16.929 (0v)`，偏 **`-0.270 mm`** | `usb-before-report.json`, `usb-after-report.json` |
| `SPI_MOSI / LCD_CS / UART_TX / SW` | `3v / 4v / 0v / 0v` | `1v / 1v / 0v / 0v` | **`1v / 1v / 0v (110.179 mm) / 0v (7.415 mm)`** | `verify_v3.py`, `t4-via-hi-z-audit.json` |
| `tide_s3` 固件编译 | 历史 `s3.log` | `SUCCESS 8.94 s` | `RAM 15.1% (49,596 B) / Flash 5.1% (336,257 B)`（未烧录） | `s3-build.log` |

### T1 背面屏幕机械与 `LCD_BLK` 安全门禁（`evidence/hand-v3/t1-rear-mech-report.json`）

- **`J2` 复核**：`BOTTOM`, `rot=180°`, `(27, 51)`，从正面看 USB 边向下左→右严格为 `1=GND(35.89), 2=3V3(33.35), 3=SPI_SCK(30.81), 4=SPI_MOSI(28.27), 5=LCD_RST(25.73), 6=LCD_DC(23.19), 7=LCD_CS(20.65), 8=LCD_BLK(18.11)`，8 条底层丝印全部通过 `verify_v3.py`。
- **暂估 `32×43.72 mm` 投影与外壳 8 口**：`x∈[11..43], y∈[9.28..53.0]`，底层 4 颗贴片净空均 `>= 2.63 mm`（`U8 3.03 / C23 2.80 / C24 2.63 / C25 6.43 mm`），距左侧天线禁铜区 `2.00 mm`。Y 轴翻面外壳 8 处开孔（`J1/J6/J4/J3/J5/J7/SW2/SW1`）与翻转后 `54 - x` 坐标误差均 `<= ±0.01 mm`。**注：STL 闭合 ≠ 实物试装完成。**
- **高危门禁（`LCD_BLK`）**：实时网表确认 `LCD_BLK = ["U1-12", "J2-8"]` 直连，**无外部限流电阻或驱动三极管/MOS**。**禁止在未用万用表确认模块自带背光限流与驱动电路前向 `GPIO8` 上电驱动背光。**
- **投板前实物测量 5 项清单**：① 4× `Ø3.50 mm` 安装孔精确中心距及相对 8P 排针偏移；② 屏背 FPC/器件最大凸起高度（决定板间净距，注意 `11.30 mm` 排针侧视高 ≠ 屏下净高）；③ 实物是否自带排针、胶塑高及穿板后剪脚防顶壳短路长度；④ 屏 PCB 顶边到排针中心及 AA 区偏移（校核视窗与光轴）；⑤ `BLK` 驱动电路形式及 `30×30×30 mm` 棱镜单次反射下 ST7789 `MADCTL (0x36)` 镜像/色序。

### T2 USB 差分链路说明（`evidence/hand-v3/usb-after-report.json`）

- **L2 参考地连续性（删除死端 `VBAT` 线段后重测）**：`USB_DP 90.4%`、`USB_DM 79.7%`、`D- 77.0%`、`D+ 58.0%`。`A6↔B6` 桥接长 `3.557 mm`，`A7↔B7` 桥接长 `3.166 mm`。
- **2 层叠层客观说明**：嘉立创 2 层 `1.6 mm` FR-4（$\varepsilon_r \approx 4.4$）常规线宽线距无法实现严格 `90 Ω` 紧耦合差分阻抗，本板依靠短路径（`~16.7–20.1 mm`）、全顶层零换层、`R8/R9` 对称对齐及 `USB_DP` 调平（串阻后 `ΔL = -0.239 mm`）满足 ESP32-S3 原生 USB 2.0 Full-Speed（12 Mbps）。**仍须在实板上验证正反插枚举与持续下载稳定性。**
- **`UART_TX / UART_RX` 共存边界**：`UART_TX`（`U1-37 → J4-2` / `R25 1kΩ → U7-7`）单驱动无冲突；`UART_RX`（`U1-36 ← J4-3` / `R24 1kΩ ← U7-6`）由 `R24` 限流 `<= 3.3 mA` 不损芯片，但**禁止 `J4` 与 `J7` 同时发送**。

### T4 过孔压缩与高阻信号定量复核（`evidence/hand-v3/t4-via-hi-z-audit.json`）

- **压缩成果**：`D+` **`2 → 0`**、`SPI_MOSI` **`3 → 1`**、`LCD_CS` **`4 → 1`**（总过孔 `212 → 206`）。
- **高阻模拟/反馈网复核**（离线 4 mil 全根节点核查确认：在不移动相邻 `VSYS/3V3` 或破坏 L2 完整地前提下，无 `<= 2` 孔解）：

| 网络 | 过孔 | 总长（L1/L2） | 对侧参考地连续度 | 距 `SW` 最小边间距 | 距 `SPI_SCK` | 距 RF 禁铜区 | 焊盘手焊最小净空 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `FB_3V3` | `4` | `8.773 mm`（`3.261 / 5.511`） | `59.2%` | `2.356 mm` | `10.303 mm` | `20.435 mm` | `0.701 mm` |
| `MIC_INV` | `5` | `15.622 mm`（`9.062 / 6.560`） | `78.3%` | `12.727 mm` | `12.329 mm` | `2.474 mm` | `0.351 mm` |
| `MIC_ADC` | `3` | `18.086 mm`（`6.926 / 11.160`） | `71.8%` | `11.660 mm` | `11.396 mm` | `3.731 mm` | `0.371 mm` |

- **剩余 `PCB-VIA-LIMIT-01`（7 网）**：`EN (10), BOOT (8), MIC_INV (5), FB_3V3 (4), I2C_SCL (4), TOUCH (4), MIC_ADC (3)`。均保持完整地与屏幕针序未被破坏。

### T5 独立 Visual QA（`research` 子代理对 `pcb-preview.png` 纯文本复检）

- **总体判定：`PASS with MINOR WARN`**
  - `D1 (180°)`、`R8/R9` 对齐与 `USB_DP` 45° 微蛇形调平段：**PASS**（走线规整对称无粘连无锐角）。
  - 全板飞线与 DRC 黄色报错标识：**PASS**（0 飞线、0 DRC 标记）。
  - 左侧天线禁铜区、`J2` 底层 8P 区域与 4× M3 圆角安装孔：**PASS**。
  - 丝印：**PASS with MINOR WARN**（0 跑出板框、核心功能丝印清晰；既有 LCD 内区 `C14/C6/R7/C8` 与中下区 `C21/R23` 共 6 处轻擦焊盘边，及 `D1` 小字贴近 `Q1` 左下焊盘旁，不影响可制造性，若追求完美可顺手微调）。

### 关键证据 SHA-256（`designs/TideBot/evidence/hand-v3/`）

- `rearSch.json`: `2298AAD7F6054C5D3C09792982EEF603C36475E06D8811C70AACCB12161D8F43`
- `rearFinalPCB.json`: `66F971ED2A5B5C8A256F9ADFE3F120B7F63375DD7A955ED38FE5AE34BEB40C4A`
- `rearFinalDR.json`: `292CDF7A2A970FFF8F46CAC8A8081CFBB3CA1B90336735698DF7BF29C0B60E5A`
- `capture.json`: `08800BBF45104CF8DBDF19F34AD5BFD3260DADF137F247257DA8B3F68FFF7611`
- `audit.json`: `EC214C76A7F295D276B0F1DBD6A494C3EA37F67A155162A24F260F6F55A9F32D`
- `t1-rear-mech-report.json`: `A92ED5976A4FB210A49C76DCAE1E492FBEF6A5FCA630CB46B4598E629969A325`
- `usb-before-report.json`: `205868373FC6DDC409E19018E012653ACC17EC4D973858C40B6941929C74C3F5`
- `usb-after-report.json`: `347EDEA89C1ED35A07432D2855CF296CEB9801DE6CD5FD4FED8458B55638D849`
- `t3-power-reliability.md`: `3C5BE76701986B63122B0B8878097AD652967207E9DD06134E838E6658879F6D`
- `s3-build.log`: `04AF531813046F5317289303D1D005D43BA964D145DCA05E7D165022D0FE0BD5`
- `t4-via-hi-z-audit.json`: `1F04B82B9D6D91C068C7EBF66C58F8039388E5FF7B0F1095B0BFAC69D2400525`
- `pcb-preview.png`: `7EDA35059E82680DEA8C372671568E55DD4582A076C9B51A80FF72443D5BEB45`

### 状态与待用户确认项（暂不投板）

- **状态声明**：全部为**嘉立创真实在线工程复测、工作台规则审查、软件编译与 CAD 核查**；**未投板、未下单、未烧录、未实物试装、未通电实测**；`robot-assembly.pdf` 需投板前从客户端重导以同步 `D1` 180° 与 `R9` 对齐。
- **2026-12-30 电池规格已确认（不改原理图 / 不改 PCB）**：拟用 **`602040 3.7V 450mAh (1.66Wh, 6×20×42 mm)`** 锂电池（`R20 = 4.7 kΩ → ~213 mA ≈ 0.47 C`，无需修改）；用户明确确认 **保持 `J6 (GH1.25 C189893)` 与 `SY8089AAAC` 降压方案不变**（装配时避开天线区并垫绝缘片，上电前核对 Pin 1 左=`+`、Pin 2 右=`-`）。双路防反灌与温升台架实测记录表（空白待填真值）已补充至 [t3-power-reliability.md](evidence/hand-v3/t3-power-reliability.md)。
- **待用户确认/实测项**：① 实物屏幕 5 项卡尺尺寸与 `BLK` 板载驱动确认（确认前勿用 `GPIO8` 直驱裸背光上电）；② 实板到货后完成 USB 正反插枚举/下载、低电量跨阈值、`LM66200` 双路防反灌、温升与棱镜光学实测并回填 `t3-power-reliability.md` 第 6 节。

以下历史内容仅供追溯。

---


# 反重力接续工单 · TideBot 泡泡 A0 → A1
## 2026-12-30 01:18 S3-v2-RA 全弯排接口 + 零飞线零间距告警 + 完整丝印 + 30×30×30 棱镜定位框外壳（Antigravity）

- **本轮已获用户确认并全部落盘的变更（未碰 `AI蜂箱`、`README.md`、`firmware/tide_s3/`，未调用 EDA 内置自动布线）**：
  1. **功能排针与电池座全部改为立创官方弯插（严格保留 `J2` 屏幕 8P 母座与 `E1` 单排针不动）**：
     - **`J3`（I2C 4P）/`J4`（UART 4P）/`J7`（CH340N 4P）**：替换为 **`PZ254R-11-04P (C492412)`**（封装 `HDR-TH_4P-P2.54-H-M-W10.4`），UUID `5985ec9e9a67d030`。
     - **`J5`（MIC 2P）**：替换为 **`PZ254R-11-02P (C492410)`**（封装 `HDR-TH_2P-P2.54-H-M-W10.4`）。
     - **`J6`（3.7V 锂电池 PH2.0-2P 卧式弯插）**：替换为 **`S2B-PH-K-S(LF)(SN) (C173752)`**（封装 `CONN-TH_S2B-PH-K-S-LF-SN`），**严格核对 `1=VBAT(+)`、`2=GND(-)`** 并在第 01 页原理图补加极性说明。
     - **保留不动**：`J2`（`LCD-1.54-IPS-ST7789_32x43.72_8P`，无四角钻孔 `mhCount = 0`）与 `E1`（`2.54-1*1P针 C81276`）。
  2. **PCB1（`54.00 × 59.99 mm`，`R=3.0 mm` 圆角）弯排外向布局 + 零飞线零铜皮间距重布线**：
     - 5 处弯排全部朝板外伸出：`J4`（顶左 `18.01,55.6, rot=180` 朝 `+Y`）、`J3`（顶右 `35.99,55.6, rot=180` 朝 `+Y`）、`J5`（左下 `4.39,14.0, rot=270` 朝 `-X`）、`J7`（右下 `49.61,13.49, rot=90` 朝 `+X`）、`J6`（底左 `12.6,6.4, rot=180` 插口朝 `-Y`）。
     - 本地确定性 `routePcb` + 精确双层/单层障碍感知 BFS（线宽 `>= 5 mil`、过孔 `>= 12/20 mil`、`10` 禁铜区、`2` 层圆角实心 `GND` 铺铜、`U1` 底部热过孔桥接）：共 **`67` 器件、`820` 段走线、`209` 过孔**。
     - **官方原生 DRC（`evidence/s3-v2/pcb-drc-final.json`）**：**`ratlines: 0`**（`ratsItems: []`）| **`No Connection: 0`** | **`Safe Spacing (copperThickness1oz): 0`** | **`Via Size: 0`** | **`Track Error: 0`** | **`mhCount: 0`** | **`m3Count: 4`** | `Other Spacing (otherClearance): 52`（其中非 `J2` 器件框贴靠/孔边距离提示 `8` 条，无铜皮短路）。
     - **原理图 ERC & 网表**：**0 error**（仅 1 条已知 `J2 ATTRMATCHCODE` warn）；最新 `robot.net` 与旧基线 **`41` 个网络 `netDiffs: []`（零差异）**。
     - **62 规则协同审查（`evidence/s3-v2/pcb-codesign-audit.json`）**：`total: 76`（较上轮 `113` 明显收敛）、`errors: 52`（全部对应上述 `EDA-DRC-01` `Other Spacing`）、`warnings: 2`（`DFM-DEAD-01: 1`, `DFM-DIAG-01: 7`, `DFM-VIP-01: 8`, `DFM-REDUNDANT-01: 2`, `PCB-PWR-WIDTH: 3`, `SI-DIFF-03: 1`, `SI-DIFF-SKEW-01: 1`, `PCB-VIA-LIMIT-01: 1`）。
  3. **清晰完整丝印（`bat6c_clear_silkscreen.ts`，`alignMode = 3` 左下锚点 + `0.22 mm` 焊盘避让）**：
     - 全部 **67 个位号**规整为 `24 mil / 5 mil` 锐利字号（`desMoved: 67, desUnresolved: []`，0 个跑出板框）。
     - 新增 **61 条**顶/底层功能与真实网络引脚丝印（`strCollisions: []`）：`J6 BAT 3.7V / + / -`、`J1 USB-C / USB-C 5V`、`J4 UART / 3V RX TX G`、`J3 I2C / CL DA G 3V`、`J5 MIC / + -`、`J7 CH340 / 5V D+ D- G`、`J2 LCD 1.54 ST7789 + 8 针底面丝印`、`E1 TOUCH`、`SW1 RST`、`SW2 BOOT`、`LED1 CHG` 及底面 `TideBot S3-v2 / ESP32-S3-N16R8 54x60mm / 3.7V Li-Ion + CH340N`。
  4. **3D 打印外壳适配低矮弯排侧口 + `30×30×30 mm` 棱镜定位框（`designs/TideBot/enclosure/`）**：
     - 顶盖在居中 `28.20 × 28.20 mm` 屏幕视窗外圈新增同心 **`30×30×30 mm` 棱镜定位框**（内框 `30.50 × 30.50 mm`、壁厚 `2.0 mm`、高 `3.50 mm`、外框 `34.50 × 34.50 mm`，下方预留 **`1.15 mm` 承托台阶**防棱镜掉落）。
     - **`lid.stl`** 严格流形校验通过：**`192 tris, 7,382.8 mm³, watertight: true, unmatchedEdges: 0`**；已重合并 `preview.stl` 并更新 `enclosure.scad`、`enclosure_build123d.py`、`spec.json` 对齐 5 处低矮弯排侧口（`J6 h=5.5`、`J4/J3/J5/J7 h=4.8`）。*(注：当前 `base.stl` 仍为 API 初版底壳，正式切片打印底壳前建议从更新后的 `enclosure.scad` 或 `enclosure_build123d.py` 重新导出带精确弯排低矮侧口的底壳 STL。)*
  5. **独立 Visual QA 验收（`research` 子代理对最新真实 PNG 纯文本复检）**：
     - `page01.png` / `page02.png` / `page03.png`：**PASS**（`J6` 极性注释清晰、弯排替换无误、旧重叠标题已清除；各框内部有轻微字符拥挤 WARN，不影响电气判读）。
     - `pcb-preview.png`（精修后复检）：**PASS with MINOR WARN**（0 飞线、左天线区干净、`J2` 无四角黑洞、`E1` 完好、全部核心功能丝印 `UART/I2C/BAT 3.7V/+/−/USB-C/MIC/CH340/TOUCH/RST/BOOT` 与 `U1` 等绝大多数位号脱离焊盘清晰可读；仅余 `C14/C6/R7/C8/C21/R23/CHG` 约 7 处轻微擦碰焊盘边）。
  - **状态声明**：以上为**原理图 / PCB / 外壳 CAD 与软件验证**；**实板打样、烧录、`TP4054` 充放电温升、`BAT_ADC (IO7)` 标定、`CH340N` 串口通信、`MIC_ADC (IO6)` 采样与棱镜光学装配均为待打样实测**。

- **本轮关键产物 SHA-256（2026-12-30 Antigravity）**：
  - `robot.net`: `4116169E5591CB989ECE71309CD055222E2C701D95D2DD665B60F94FBA9732E8`
  - `robot-BOM.csv`: `0B906438BCC455D471E172FF61001325FAA66DB473AF6E09A7101A51B9FE5C4E`
  - `evidence/s3-v2/pcb-drc-final.json`: `8A804D45DB0306A928647D5168D2A954DC8B6E492EA04A23CA2C9D28CE759647`
  - `evidence/s3-v2/pcb-codesign-audit.json`: `859A7055C6F5FAD6CACF24B40C17A2541367D63ED9A67B786408CBE44E61B1EC`
  - `evidence/s3-v2/robot-pcb-capture.json`: `BF5992E15849062FE68CB3611531150E00C6AAB46C26B3933401A3FB1E9BBDBA`
  - `evidence/s3-v2/bat6c-silk-result.json`: `7B53954573D319675D4CB909FB188704183EC1CACAB97B8B888702914D66BFDF`
  - `enclosure/base.stl`: `BBA62076FBBE7E2E87BEF04058312A5984F6F57C2BCB40907A23879B5515DC15`
  - `enclosure/lid.stl` (`9,684 B`, `192 tris`, watertight): `B2542906700E3E7EBF7E2FAE05356F8C72527BD424CD0B5E4A5D1CD7379AEA23`
  - `enclosure/preview.stl` (`150,884 B`): `9788856D941B68FB013C963E7620108D49A875B66EB6A16DC3A1647A7E866A95`
  - `enclosure/enclosure.scad`: `24B79D2CAF7CB56C74DBD50984E8C33778F94802AC199DFEEF6517765D3B641D`
  - `enclosure/enclosure_build123d.py`: `8D920376AF0225F8D88057D56152D46FE20031A069D8BD2901A3BB76EF2C9E9C`
  - `enclosure/spec.json`: `8F1ADFB4B30070D46240FB1EE0AD8A02AABFF6195A94C5EEE1AC5E00A9E8A1F0`

## 2026-12-29 23:16 S3-v2 锂电池充放电/监测 + CH340N + 无钻孔屏幕封装 + 54×60mm PCB 与带视窗 3D 外壳（Antigravity）

- **用户已确认并全部落盘的本轮变更（未碰 `AI蜂箱`、`README.md`、`firmware/tide_s3/`，未调用 EDA 内置自动布线）**：
  1. **3.7V 锂电池充电管理 + 自动电源路径 + 电压监测（手焊无底部散热焊盘）**：
     - **`U6` `TP4054-42-SOT25R (C32574)`**（SOT-23-5）：`VCC→VIN5`、`GND→GND`、`BAT→VBAT`、`PROG→R20(4.7kΩ C23162)→GND`（约 `213 mA` 温和恒流，适合 300–600 mAh 小容量锂包且不易发热）、`CHRG#→LED1(KT-0603R C2286) 阴极`、`LED1 阳极←R21(2.2kΩ C4190)←VIN5`；输入/输出去耦 `C19/C20 10µF 0805 (C2980800)`。
     - **`J6` `B2B-PH-K-S(LF)(SN) (C131337)`**（JST PH2.0-2P 带防呆卡扣直插电池座）：`1=VBAT`、`2=GND`。
     - **自动 USB/电池电源路径**：`D2 B5819W SL (C8598)`（`A=VIN5, K=VSYS`）+ **`Q1 AO3401A (C15127)`**（`1=G→VIN5` + `R19 100kΩ` 下拉；**严格 `2=S→VSYS`、`3=D→VBAT`**，体二极管 `D→S` 在插 USB 时反偏防止 5V 倒灌锂电池）+ 原 `U2 (SY8089AAAC)` `EN/IN` 与 `C2-1` 已由 `VIN5` 切换至 **`VSYS`**。
     - **电池电压 ADC 监测**：`VBAT → R22(100kΩ) → BAT_ADC → R23(100kΩ) → GND` + `C21(100nF)` 滤波，接入 **`U1-7 (IO7 / ADC1_CH6)`**（`V_BAT = 2.0 × V_ADC`，静态漏电约 `21 µA`）。
  2. **CH340N 串口调试桥接（Option 2，保留 `J1` 原生 USB 自动下载与 `platformio.ini` 零回归）**：
     - **`U7` `CH340N (C2977777)`**（SOP-8，3.3V 模式：`VCC=V3=3V3`、`C22 100nF`、`RTS#` 悬空标 `NC`），经 `R24/R25 1kΩ (C21190)` 交叉隔离连接 `U1` `UART_RX (IO44/RXD0)` / `UART_TX (IO43/TXD0)`（与 `J4` 安全共存）。
     - **`J7` `PZ254V-11-04P (C492403)`**（4P 2.54mm 直插排针）：`1=GND`、`2=CH340_DM`、`3=CH340_DP`、`4=VBUS`（经 `F1` PTC 保护，插 USB 转 4P 杜邦线即可串口打印调试并可供电/充电）。
  3. **1.54" ST7789 IPS 屏幕封装重画（去掉 4 个实际钻孔）**：
     - 同步修改个人库 `54ef98daecda443ea9b94b7f10735dc3` 与工程库 `ac145a473dbc7cf9`（**未覆盖**原通用封装 `HDR-TH_8P-P2.54-V-F` `382f2e3f457a8df0`）：**移除全部 4 个 `MH1..MH4` NPTH 钻孔焊盘**（现 `PCB1` `mhCount = 0`、`j2PadCount = 8` 仅 8 个排针焊盘、4 个主板角 M3 孔 `m3Count = 4` 保留），保留丝印/装配层 `Φ3.50 mm` **非钻孔参考圆**与显示区 `AA 27.72×27.72 mm` 标记，并将 `layerId: 48` 收紧至 8P 母座实体尺寸 `20.72×2.40 mm`；同时删除 `PCB1` 上 8 个废旧 `HOLE_MH1..4` 禁铜圆（现仅保留 `10` 个禁铜区：2 天线 + 8 主板角 M3）。
  4. **`E1` 说明**：`E1`（`2.54-1*1P针`, `C81276`）接 `U4 (TTP223-BA6)` 第 3 脚（`I`），是单针**电容触摸电极引出针**，用于焊接导线/弹簧贴到 3D 打印外壳顶部内壁铜箔片实现“摸头”；若想直接触摸主板，也可随时改为板载 `8×8 mm` 裸铜触摸焊盘。

- **实测验证结果（严格区分软件/CAD 验证 vs 待打样实测）**：
  - **原理图 ERC & 网表/BOM**：**0 error**（3 条 warn：已知 `J2 ATTRMATCHCODE` + 2 条 `OBJECTOUTSIDESHEET`）；最新 Protel2 网表 **`67` 器件、`41` 网络**，`VIN5/VSYS/VBAT/BAT_ADC/CHG_PROG/CHG_LED/CHG_LED_A/CH340_DP/CH340_DM/CH340_TXD/CH340_RXD/UART_TX/UART_RX/VBUS/3V3/MIC_ADC` 逐脚核验正确；第 02 页重叠的旧 `03D` 标题已删除并重导出验证。
  - **PCB1（`54.00 × 59.99 mm`，`R=3.0 mm` 圆角，`67` 器件，`709` 段走线，`201` 过孔，`2` 层实心 `GND` 铺铜，`10` 禁铜区）**：
    - `bat3p` 规划 pass：`226` 线 / `109` 过孔 / `crossings = 0` / `finalOpen = 0`（`minSpaceMm = 0.16 mm`）。
    - 原生 DRC（`evidence/s3-v2/pcb-drc-final.json`）：**`Safe Spacing (copperThickness1oz): 0`** | **`Via Size: 0`** | **`Track Error: 0`** | **`mhCount: 0`** | **`m3Count: 4`** | **`otherNonJ2Count: 4`**（含 `D1↔R8/R9`, `LED1↔R13` 器件外框贴靠）| `Other Spacing (otherClearance): 47`（主要为 `J2` 丝印框与下方低矮贴片）。
    - **飞线现状（如实记录，投板前需在 EDA 手工收口）**：`ratlines: 18`（**`14` 条 `GND` 孤岛**、`1` 条 **`VBAT`** `(28.4,12.6)↔(25.8,10.2)`、以及 `3` 条 `0.006–0.013 mm` 亚 mil 舍入提示：`VBUS`×1、`UART_TX`×2）。
  - **62 规则协同审查**（`evidence/s3-v2/pcb-codesign-audit.json`）：`total: 113, errors: 47, warnings: 35`（`EDA-DRC-01: 79`、`DFM-DIAG-01: 18`、`DFM-DEAD-01: 5`、`PCB-PWR-WIDTH: 3`、`SI-DIFF-SKEW-01: 2` `ΔL = 1.263 mm`、`PCB-VIA-LIMIT-01: 1`）。
  - **Visual QA（`research` 子代理对真实 PNG 独立审图）**：
    - `page01.png`：**PASS（外框）/ WARN（内部标号）**（`01C/01D` 与 `01A/01B` 零重叠）。
    - `page02.png`（重导出复检）：**PASS（`02D` 标题与 `U1-7 BAT_ADC`）**（旧重叠 `03D` 标题已清除；`U7/R24/R25/J7` 内部标号略紧凑属 WARN）。
    - `page03.png`：**PASS（外框）/ WARN（内部标号）**（`03D` 已移至底部独立框，与 `03A/03C` 及 `SA0 = 0` 零重叠）。
    - `pcb-preview.png`：**板框/无钻孔 LCD/天线净空/`U1` 位号 PASS；丝印与未清零飞线待精修**（`54×60 mm R=3.0 mm` 平滑圆角、4 个 LCD 角**无黑孔**仅丝印参考圆、4 个主板角 M3 孔保留、`"U1"` 已移回板内、左天线区干净无铜；其余位号 `J6/U7/J3/J4` 等与上述飞线/黄色 DRC 标记待投板前手动精修）。
  - **3D 打印外壳（`designs/TideBot/enclosure/`，`59.60 × 65.59 × 23.90 mm`）**：
    - 已补切 **`top_lid()` 居中 `28.20 × 28.20 mm` ST7789 屏幕视窗开孔**（`AA 27.72×27.72 mm + 0.48 mm` 打印公差，壳体坐标 `x∈[15.70..43.90], y∈[19.84..48.04]`）；`lid.stl` 经严格流形校验 **`watertight: true, unmatchedEdges: 0, 128 tris`**；`enclosure.scad` 与 `enclosure_build123d.py` 已对齐 4 个角 M3 柱 `(4,4),(50,4),(4,56),(50,56)` 与全部 8 处边口（前 `J1/J6`、后 `J4/J3`、左 `J5`、右 `J7/SW2/SW1`）。*(注：当前 `base.stl` 仍来自 API 自动生成的初版侧口，正式打印底壳前建议用 `enclosure.scad` 或 `enclosure_build123d.py` 导出带精确 `J6/J7` 开孔的底壳 STL。)*
  - **状态声明**：实板打样、烧录、`TP4054` 充放电温升、`BAT_ADC (IO7)` 标定、`CH340N` 串口通信与 `MIC_ADC (IO6)` 采样均仍为**待打样实测**。

- **本轮关键产物 SHA-256（2026-12-29 Antigravity）**：
  - `robot.net`: `CCED776581D56EF8D555B42356135CF5A88A167D0C9A77028675F14052718E08`
  - `robot-BOM.csv`: `F60A8ACFF28777314FA55702941B5212A78B3B16AF4B1BAB6B2AD0166E157E15`
  - `evidence/s3-v2/pcb-drc-final.json`: `2717113A2A540C73F4997D5D5D2681F8176F1410509E08C3450AD328E88F2004`
  - `evidence/s3-v2/pcb-codesign-audit.json`: `B3DA72107DA3E6513FC49B17DCE5D6242E240F31E1021A1204CC4A11E375220F`
  - `enclosure/base.stl` (`141,284 B`, `2,824 tris`): `bba62076fbbe7e2e87bef04058312a5984f6f57c2bcb40907a23879b5515dc15`
  - `enclosure/lid.stl` (`6,484 B`, `128 tris`, watertight): `2ba336870a258f3244e340d846fd43748334456cad9b37022488dad97e17b068`
  - `enclosure/preview.stl` (`147,684 B`, `2,952 tris`): `1d807ac78feef43c72e83ae9fee7c04a6791ecdf31f20340b153ec5981bd97f3`
  - `enclosure/enclosure.scad` (`3,121 B`): `bc99a78b19044d7c620afb9f4fb0caa2b3982f9632efd27f7d3059b45d989a93`
  - `enclosure/enclosure_build123d.py` (`3,844 B`): `a3f86033825a6bd55ae55c812b02f6b8471b7c302d397a493fc6c5b2afb3d284`
  - `enclosure/spec.json` (`4,882 B`): `7eae3f1115511fa67dfffead76f409af1d6eec4a3f1f6fe9f898369ba7830fd8`

## 2026-12-29 22:08 S3-v2 + 1.54" 屏专属封装 + 方案 A 外接咪头 + PCB 与 3D 外壳闭环（Antigravity）

- **本轮已获用户确认并落盘的决策**：
  1. **下载方案**：保留 `ESP32-S3-WROOM-1-N16R8` 原生 USB-Serial/JTAG 直连 Type-C `J1`（**不加 CH340N**；`J4` 保留 UART0 备用）。
  2. **1.54" ST7789 IPS 显示屏专属封装**：按用户上传外形尺寸图新建 **`LCD-1.54-IPS-ST7789_32x43.72_8P`**（个人库 `54ef98daecda443ea9b94b7f10735dc3`，同步项目库 `ac145a473dbc7cf9`；**未覆盖**原通用封装 `HDR-TH_8P-P2.54-V-F` `382f2e3f457a8df0`），绑定新器件 `2.54-1*8P_LCD154_ST7789`（`47796ff8dfd44c5292c5574a89f898b7`）并应用至 `J2`：
     - 8 个 2.54 mm 直插焊盘（左→右 `GND VCC SCL SDA RES DC CS BLK`，钻孔 `1.10 mm` / `43.308 mil`，Pin 1 方焊盘）。
     - 4× `Φ3.50 mm`（`137.8 mil`）NPTH 机械安装孔（`MH1..MH4`，**孔距 `27.00 × 37.72 mm` 由照片按 2.54 mm 排针标尺反算，投板前请用实物游标卡尺复核**）。
     - 外框尺寸：`PCB 32.00 × 43.72 mm`（顶层丝印）、`面板 32.00 × 33.72 mm` & `屏体 31.52 × 38.72 mm`（装配层）、`显示区 AA 27.72 × 27.72 mm`（文档层 + 丝印四角 L 标记）；`layerId: 48` 实体占位已收紧至真实 `1×8P` 母座尺寸 `2.4 × 20.72 mm`。
  3. **外接咪头方案 A（易手焊）**：全部采用 **2.54 mm 直插 + SOT-23-5 + 0603**（0 颗 QFN/0402），共新增 **11 颗**器件、**5 条**网络（`MIC_RAW` / `MIC_AC` / `MIC_INV` / `MIC_VREF` / `MIC_ADC`），反相增益 `-100k/2.2k = -45.5× (33.2 dB)`、`15.9 kHz` 低通、`1.65 V` 中点偏置，输出接 `U1-6 (IO6 / ADC1_CH5)`：
     - `J5`: `PZ254V-11-02P (C492401)`（露在 LCD 左侧边缘 `x = 4.2 mm < 9.0 mm` 之外，便于直焊 2 线咪头）
     - `U5`: `LMV321IDBVR_C7972 (C7972)`（SOT-23-5 轨到轨单运放）
     - `R14/R15`: `2.2kΩ (C4190)`、`R16/R17/R18`: `100kΩ (C25803)`、`C16`: `1µF (C15849)`、`C18`: `100pF (C14858)`、`C15/C17`: `100nF (C14663)`

- **原理图 / 网表 / PCB 实测数据（禁止调用 EDA 内置自动布线；未改 `AI蜂箱`、`README.md`、`firmware/tide_s3/`）**：
  - **原理图 ERC**（`evidence/s3-v2/mic1b-drc.json`）：**0 error**（仅 1 条已知 `J2 ATTRMATCHCODE` warn）；最新 Protel2 网表 **`PARTS = 49, NETS = 31`**，5 条 `MIC_*` 网络逐脚核验通过。
  - **主板机械规格**：**`50.01 × 56.01 mm`**，**`R = 3.0 mm`（`118 mil`）** 36 顶点平滑圆角板框，**4× 主板角 M3（`3.2 mm` / `126 mil` NPTH）** 位于 `(4,4), (46,4), (4,52), (46,52) mm` + **4× LCD `Φ3.50 mm` NPTH**。
  - **零碰撞布局**（`evidence/s3-v2/mic2_sync_and_place.ts`）：49 颗器件 `COLLISIONS: 0, OUT_OF_BOARD: 0, HOLE_HITS: 0, ANT_HITS: 0, TALL_HITS_UNDER_LCD: 0`（`U1` 逆时针旋转 90°，天线朝 `-X` 位于 `[0.21..7.72] mm`，完全露在 LCD 左侧边缘 `9.0 mm` 外；`J1` `TYPE-C-31-M-12` 高 3.2 mm 位于 `11.30 mm` 高架 LCD 底部外侧；`SW1/SW2/E1` 露在右侧，`J3/J4` 露在顶部，`J5` 露在左下）。
  - **本地确定性 A* 无交叉布线**（`evidence/s3-v2/mic3_route.ts`，`0.25 mm` 网格 / `0.16 mm` 间距）：**1.2 s** 完成全部 **30 个非 GND 网络** `178` 线（`480` 段）、`81` 过孔、**`crossings: 0`、`antHits: 0`、`nonGndOpen: 0`**。
  - **双层禁铜区 + 双面圆角 GND 铺铜 + 缝合过孔 + 官方 DRC**（`evidence/s3-v2/pcb-drc-final.json`）：
    - `18` 个双层禁铜区（左侧天线 `x∈[0..7.4], y∈[19.8..38.2] mm` + 全部 8 个安装孔防短路圆）、`2` 层贴合 `R=3.0 mm` 圆角内缩 `0.35 mm` 实心 `GND` 铺铜、最终共 **`500` 段走线、`170` 过孔**（含 `12/20 mil` 缝合过孔与 `U1` 底部 `3×3` 热焊盘过孔）。
    - **`Safe Spacing (copperThickness1oz): 0`** | **`Via Size: 0`** | **`otherNonJ2Count: 0`** | **`ratlines: 1`**（仅余 `U3.1` `GND` 一脚，`I2C_SDA`/`I2C_SCL` 夹缝内，投板前在 EDA 手动拉 1 小段或微调过孔即可归零）。
    - **`Other Spacing (otherClearance): 34`**：全部由高架 `11.30 mm` `J2` 显示屏封装内四角 `MH1..MH4` 包围下方低矮 SMD 贴片（高 ≤ 3.2 mm，Z 向净空 ≥ 5.3 mm）引起；**未关闭或放宽任何 DRC 规则**。
  - **62 规则协同审查**（`evidence/s3-v2/pcb-codesign-audit.json`）：`total: 58`（`errors: 34` 全部对应上述高架 `J2` `Other Spacing`、`warnings: 3` 为 `2` 条 `U3.1` 未连提示 + `1` 条 `PCB-VIA-LIMIT-01` 过孔总数提示）。
  - **Visual QA 报告（`research` 子代理对真实 PNG 独立审图）**：
    - `evidence/s3-v2/page02.png`：**PASS**（`U1-6 IO6` 引出 `MIC_ADC` 清晰无重叠）。
    - `evidence/s3-v2/pcb-preview.png`：**PASS / MINOR**（圆角板框、4× M3 孔、双面 GND 铺铜、`U1` 天线朝 `-X` 净空、`J5`/`SW1/SW2/E1` 外露布局均合格；**投板前待精修项**：位号 `U1` 落在板外 `X < 0` 处需移回板内，以及 `U4/D1/J1/R13/U5/R14/C16` 丝印轻微重叠；`F1` 已实测 `VBUS`/`VIN5` 共 23 段连线完好）。
    - `evidence/s3-v2/page03.png`：**FAIL（仅排版美观，0 电气错误）**（新增 `03D` 区块无外框，标题与 `03A` 的 `SA0 = 0 / I2C 0x18` 重叠，`R14/R16/C18` 压到边框，部分网络标贴近位号，建议投板归档前整理一次第 03 页版式）。
  - **定制 3D 打印外壳**（`designs/TideBot/enclosure/`，`desktop_instrument`）：外尺寸 **`55.61 × 61.61 × 23.90 mm`**（壁厚 `2.0 mm`、底净空 `4.0 mm`、顶净空 `14.5 mm` 适配 `11.30 mm` 排针高），自动提取 4 枚 M3 支撑柱（`(4,4.48), (46.01,4.48), (4,51.53), (46.01,51.53)` mm）与 6 处开口（前 `USB 11×5.2mm`、后 `J3/J4`、右 `SW1/SW2`、**左 `J5` 外接咪头引线口 `7×7.5mm`**）。**注意**：当前 `lid.stl` 为整面平盖（60 tris），打印前须在 `enclosure.scad` / `enclosure_build123d.py` 上补切 **居中 `27.72 × 27.72 mm` 屏幕视窗开孔**。
  - **状态声明**：以上全部为**原理图 / PCB / 外壳 CAD 与软件验证**；**实板打样、烧录、MIC_ADC 采样测试与上电温升/射频测试仍为待打样实测**（固件尚未接入 `IO6` 咪头触发逻辑）。

- **本轮关键产物 SHA-256（2026-12-29 Antigravity）**：
  - `robot.net`: `304EBF8DA9E0FC70F31CD318AF3A74EA9176387D95328DC25EC7CE4A3C5B4775`
  - `robot-BOM.csv`: `2CA2E834C841482458DC837AA26C509064C42607083D552D0FF3E89573EE9C09`
  - `evidence/s3-v2/pcb-drc-final.json`: `9733725C687D4F561066EF427D9884642226E4AE3E6FA478F37E09E6F9F0460E`
  - `evidence/s3-v2/pcb-codesign-audit.json`: `F2D4125BC0F7D26552CC7A758A69F81E44354C9A1E78320BA67450B72868BDAE`
  - `enclosure/preview.stl` (`131,084 B`, `2,620 tris`): `0A1CC4794D0F6BE9DE2C85AAF5D7209A5C0FBE56F93FD13E22C03F4613A85C47`
  - `enclosure/base.stl` (`128,084 B`, `2,560 tris`): `B790D85A10D22A6537510A956AD764D4F5A82BB80BCEC55B35A61BC4D2F8EB85`
  - `enclosure/lid.stl` (`3,084 B`, `60 tris`): `87D0C09279CBCABA45BACFAB8CFDD47A90550603DC0A9F158836E1CBA81C27EB`
  - `enclosure/enclosure.scad` (`3,095 B`): `CDCC31EF0AD747EFA39FE189E01CB001492501BA547DE366E9A3423F13FB4A15`
  - `enclosure/enclosure_build123d.py` (`4,095 B`): `B513A3E5493517CAA6D3C616D0679EBDDCFD409961A20E0CD0B82B17F33ED672`
  - `enclosure/spec.json` (`4,158 B`): `0924B7CDC2548F54B2F49A75A70DBDF0DEB7AB7E1170D7753C1CCDBF7730B6B3`

- **投板前剩余人工复核清单（5 分钟即可完成）**：
  1. 用实物游标卡尺复核 1.54" 屏四角安装孔距（当前按照片标尺反算为 `27.00 × 37.72 mm`）。
  2. 在嘉立创客户端手动打通 `U3.1` 最后 `1` 条 `GND` 飞线（`I2C_SDA`/`I2C_SCL` 夹缝），并顺手把 `U1` 等 7 处轻微重叠位号丝印挪正。
  3. 整理原理图第 03 页 `03D` 区块外框与标签位置（无电气改动，仅排版）。
  4. 在 `enclosure.scad` / `enclosure_build123d.py` 顶盖补充居中 `27.72 × 27.72 mm` 屏幕视窗开孔后切片打印。
  5. 确认无误后导 Gerber/钻孔下单打样；实板到货后先测 `3.33 V` 与 `MIC_VREF (1.65 V)`，再接入 `IO6 (ADC1_CH5)` 固件测试。

## 2026-12-29 20:23 最新交接 · Codex 停止开发，反重力待签收

用户已指定余下工作由 Antigravity 完成。请先读仓库 AGENTS.md，在本节回填签收时间、负责人、当前项。后续逐项记录证据路径、结论、阻塞和下一步。只处理 designs/TideBot 和独立 robot 工程。未批准 PCB 写入、下单或烧录。本次仅交接，未改 EDA。

### 版本边界

- 使用当前工作区源码，或离线交接包 designs/TideBot-S3-handoff.zip。切勿将旧包覆盖工作区。robot.net、robot-BOM.csv、robot-schematic.pdf 和 evidence/s3 是已核验的 S3 硬件基线。第 02 页已完成。历史 C3 条目仅供追溯。
- 自备 ESP32-S3-WROOM-1-N16R8。首要构建目标 tide_s3。firmware/tide_s3、s3build.log、evidence/s3/build.txt 和旧版 TideBot-S3-N16R8.zip 均早于本轮桌面功能，不能用来证明新版实测。此次编译摘要另见 evidence/desk-build.txt。
- 工作中版本改动 src/desk.h、src/robot.cpp、render.cpp、pet.wasm。已写入 25 分钟专注、5 分钟休息、累计完成数、秒表、USB 串口校时和 IMU 掉线重连逻辑。未烧录、未实测，未更新发行固件。时钟无断电保持，计时与秒表断电清零，仅专注完成总数写 NVS。没有蜂鸣器，提醒只在屏上显示。
- 当前 TideBot.html 内嵌旧 WASM，3177 服务启动时读取旧 HTML，网页仍是原宠物演示。新 pet.wasm 已编译且检查过导出，未做交互验收。旧模板调用 step，新 WASM 提供 desk_frame，禁止直接替换字节发布。

### 接手顺序与验收

1. **先复现构建**。在 designs/TideBot 运行 pio run -e tide_s3 -j 6，若 pio 不在 PATH 使用 PowerShell 的 & "$env:USERPROFILE/.platformio/penv/Scripts/pio.exe"。核实 16 MB Flash 与 qio_opi。先看当前摘要，编译失败须先修复。保留旧版已编译文件作回退。
2. **完成控制和可靠性复核**。单击启停、双击依次切换宠物/时钟/专注/秒表、暂停后长按 1.6 秒复位。核对首次触摸、330 ms 双击窗口、到点确认、后台计时、休息需手动开始、跨午夜及 millis 回绕。检查整帧采样对快速点击的漏检，长按期间切页误触和到点后首次确认。验证串口 TIME HH:MM:SS、STATUS、CAL 及非法输入。检查 NVS 写失败、重启计数、传感器失联与重新静置校准。现有逻辑四次读取失败离线，每 3 秒尝试重连，稳定 32 次后启用。不得把设计参数写成实测结果。
3. **更新网页和测试**。按 src/desk.h 的 desk_frame(nowMs,x,y,down,shake,nap) 返回指针渲染 RGB565。配套导出 desk_sync、desk_total、desk_restore、desk_status、desk_action、mood。新模板接入交互说明和控件，重建 HTML，再开独立预览端口，勿盲杀现有进程。记录真实运行结果，分开标注软件测试和硬件实测。WASM 构建参数见 evidence/desk-build.txt。
4. **硬件与实物**。按下方 S3 当前基线处理供电、屏幕、触摸电极和 ESD。使用本项目 MCP、真实商城和嘉立创交叉验证。只在获得相应授权后操作实际设备。验收前不得声称已经上板或可量产。验收通过后再更新 README、二进制、ZIP 和交接信箱。

### 回执

- Codex 已发出。
- **Antigravity 已正式签收并完成本轮接管任务 1～4（软件与只读硬件审计）**：
  - 签收时间：`2026-12-29 20:30+08:00`；本轮更新：`2026-12-29 20:38+08:00`
  - 负责人：`Antigravity`
  - 版本承诺：严格基于 `ESP32-S3-WROOM-1-N16R8` 与当前工作区源码，未覆盖 `firmware/tide_s3/`、`README.md` 或旧包，未写入未授权 `robot` PCB/原理图或 `AI蜂箱`，未下单/未烧录。
  - **严格区分**：以下全部为**软件构建/单测/浏览器 WASM 交互验证**与**只读硬件/供应链交叉审计**；**尚未执行实板烧录与上电实测**。

#### 执行结果与实测证据

| 交接项 | 状态 | 证据路径与关键结论 |
| :--- | :---: | :--- |
| 1. 复现 `tide_s3` 构建 & S3 基线核验 | ✅ 通过（软件） | `evidence/s3-antigravity-build.txt`：`pio run -e tide_s3 -j 6` 成功（16MB Flash、`qio_opi`，RAM `14.9% / 48828 B`，Flash `4.7% / 305065 B`）；`python robot_check.py` 通过（`36` 位号 / `25` 网络 / `131` 接线脚 / `0` 差异 / `0` DRC，`U1 = C2913202 ESP32-S3-WROOM-1-N16R8`）。 |
| 2. 控制/可靠性复核、修复与原生单测 | ✅ 通过（软件） | 修改 `src/desk.h`（补齐缺失字库 `'J'`/`'V'`，解决 `"GOOD JOB"` / `"SAVE !"` 漏字；新增 `Desk::pollButton` + 8 槽事件队列 + `desk_poll_button`，消除 33ms 帧锁存吞快击/合并快速双击问题；闹铃触发时冲刷预排队事件；抽出 `Desk::parseSerialCmd` 纯函数）与 `src/robot.cpp`（每 loop + 每 12 行 SPI 切片高频轮询触摸；串口严格报错 `Invalid time` / `Line too long` / `Unknown command`）。原生 C++ 单测 `tests/test_desk_logic.cpp` **15 / 15 PASS**（`evidence/desk-logic-tests.txt`）。3 目标固件重建全部 SUCCESS（`cores3` / `tide_c3` / `tide_s3`）。 |
| 3. WASM 与网页原型升级及浏览器实测 | ✅ 通过（软件） | `pet.wasm`（Zig 0.13.0，**0 imports**，导出 `memory`/`mood`/`desk_sync`/`desk_status`/`desk_total`/`desk_restore`/`desk_action`/`desk_poll_button`/`desk_frame`）。新增可复现脚本 `build_demo.py`，升级 `demo.template.html` 接入 `desk_frame`、时间同步、状态解码、本地 `localStorage` 计数与画布 `dblclick` 防连跳修复，重建 `TideBot.html`（18,200 字符）。独立端口 `http://127.0.0.1:3188/TideBot.html` 浏览器实测通过（测试完毕已关闭 `3188`）：0 控制台错误 / 0 HTTP 错误，验证时间同步、`宠物→时钟→专注→秒表→宠物` 四页循环、专注启停、秒表启停复位、摇一摇/左右倾及画布直接双击（截图：`C:\Users\31569\.gemini\antigravity\brain\2aa90336-db37-4320-9e12-b3fc7eb9c1ce\browser_evidence\40abaec0-be42-4393-90f2-db71e00429f0\final_step_26.png`）。 |
| 4. S3 硬件、供应链与成本交叉审计 | ✅ 只读完成 | 实跑 `python review.py (Resolve-Path robot.net).Path`（`evidence/robot-lceda_analyze_topology.json`、`evidence/robot-lceda_audit_codesign.json`，仅 `CO-SYNC-01` 因无 PCB）。完整报告见 **`evidence/s3-hardware-bom-audit.md`**，要点：① `LIS3DHTR (LGA-16, 0x33)` 与 `SC7A20HTR (LGA-12, 0x11)` **封装与 ID 均不兼容，禁直换**；② `J2` 针序（`1=3V3, 2=GND, ...`）与市售常见 1.54" ST7789 8P（`1=GND, 2=VCC, ...`）**存在电源反接风险，投板前必须以实购屏丝印核对**；③ `J1` USB `D+/D-` **缺 ESD 防护**（建议补 `USBLC6-2SC6 C2687116`）；④ `U2 AP63203WU-7` 缺货，已在 EDA 实库核验替代 `SY8089AAAC (C78988)` / `RY9121 (C2887854)` / `TPS54302DDCR (C316459)`；⑤ 绑带脚（`GPIO3/45/46`）安全，天线区须全层禁铜。 |

#### 关键产物 SHA-256（2026-12-29 Antigravity）
- `src/desk.h`: `D24643BBE31DA8532BE8B9815DAE50CE8292169518E66DBD677C1FC62FF2F6ED`
- `src/robot.cpp`: `A77B993252D1C5C4CBE02EE962704A3D62839B57DB37D5F033D48677A78F1E3D`
- `pet.wasm`: `CDB307B561291E8A05401BBFF46C37BD62DC3E463100A559B3BF54628438001C`
- `TideBot.html`（含 `dblclick` 防连跳修复）: `FB57C6D20081EFCB2E8C06AFFAE8DF7C9F05B881519C87D4A2156BF1A927189C`
- `.pio/build/tide_s3/firmware.bin`: `A7BE64040152A65980B047C6C5D2020C7B0F600DC5A6FDD92CECEBC6187E9FBB`
- `robot.net`（未改）: `55D5650BC3C585BD4D8A625A7B452657763B420148D0CCB655B52F92C57DCB57`

#### 阻塞与下一步（等待用户拍板后再改 `robot` 原理图/PCB）
1. ~~加速度计选型~~ → **已批准并完成 S3-v2**（见下方「S3-v2 原理图与固件升级记录」）。
2. ~~Buck 替代~~ → **已批准并完成 S3-v2**（`SY8089AAAC C78988`）。
3. ~~USB ESD~~ → **已批准并完成 S3-v2**（`USBLC6-2SC6 C2687116`）。
4. ~~屏幕 `J2` 针序与背光~~ → **已按用户实拍丝印完成 S3-v2**（`GND/3V3/SPI_SCK/SPI_MOSI/LCD_RST/LCD_DC/LCD_CS/LCD_BLK` + `GPIO8` 背光控制）。
5. **实时商城价格/库存**：请在工作台 `http://127.0.0.1:3102/` → 「立创商城」完成官方 OAuth 扫码登录后，一键补全 38 颗物料实时价与库存。
6. **下一步待批准**：PCB 同步、分区布局与本地走线（严禁 EDA 内置自动布线）+ 按用途 3D 外壳建模（含天线区全层禁铜与 ≥15mm 外壳净空）。

## 2026-12-29 20:54 S3-v2 原理图与固件升级完成（Antigravity）

- **备份路径**：`evidence/s3-v1-20261229/`（已完整留档 S3-v1 的 `robot.net`、`robot-BOM.csv`、`robot-schematic.pdf`、`robot_check.py`、`audit.json`）。
- **已落盘修改（嘉立创 EDA `AloneZ/robot` 工程 `e62d3a55a0bd40afa99c1502b3ee01c5`，未动 PCB、未碰 `AI蜂箱`）**：
  1. **Page 01 (`01 USB与稳压电源`)**：移除 `U2 (AP63203WU-7)`、`C1`（BST 电容）、旧 `L1`；新增 **`D1 USBLC6-2SC6 (C2687116)`**（USB `D+/D-/VBUS/GND` ESD 防护）、**`U2 SY8089AAAC (C78988)`**（5V→3.3V 2A Buck）、**`L1 SWPA4020S2R2NT (C305171, 2.2 µH)`**、**`R12 100kΩ (C25803)`** + **`R13 22kΩ (C31850)`**（$V_{\text{out}} = 0.6 \times (1 + 100/22) = 3.327\text{ V}$）。
  2. **Page 02 (`02 ESP32与下载扩展`)**：`U1-12` (`IO8`) 新增扇出网络 `LCD_BLK`（无绑带脚/OPI PSRAM 冲突）。
  3. **Page 03 (`03 显示触摸与运动`)**：替换 `U3` 为 **`SC7A20HTR (C19274408, LGA-12)`**（`SDO/SA0→GND` 即 `0x18`，`CS→3V3`，**严格按士兰微手册将 Pin 4 接 `GND`**，`INT1/INT2/NC` 设 `noConnected`；标题更新为 `03A / SC7A20HTR · I2C 0x18`）；按用户实拍屏幕丝印重连 **`J2-1..8`**：`1=GND`、`2=3V3`、`3=SPI_SCK`、`4=SPI_MOSI`、`5=LCD_RST`、`6=LCD_DC`、`7=LCD_CS`、`8=LCD_BLK`。
- **同步固件升级（`src/robot.cpp`）**：
  - `#ifdef TIDE_S3` 新增 `BLK = 8`，`displayInit()` 期间保持 `BLK=LOW`，`command(0x29)` 后拉高消除白屏闪烁。
  - `initSensor()` 自动兼容 **`0x11` (`SC7A20H`)** 与 **`0x33` (`LIS3DH`)**，严格先写 `CTRL_REG4 (0x23)=0x88` 再写 `CTRL_REG1 (0x20)=0x57`，`STATUS` 输出 `CHIP=%s`。
- **实测验收结果（全部为原理图/软件级，尚未绘制 PCB 或上电实测）**：
  - **严格原生 ERC**：`STRICT ERC DRC: []`（0 错误 0 警告）。
  - **离线网表与 BOM 断言**（`python robot_check.py`）：`PARTS=38 NETS=26 PINS=136 DIFF=0 DRC=[]`，全部 7 颗关键料号断言通过，已刷新 `robot.net` 与 `robot-BOM.csv`。
  - **MCP 协同复核**（`python review.py (Resolve-Path robot.net).Path`）：USB 总线已识别 `D1`（`['J1', 'R1', 'D1', 'R8', 'R9', 'R2', 'U1']`），0 原理图错误（仅 `CO-SYNC-01` 因无 PCB）。
  - **3 页 PNG 视觉质检**（`evidence/s3-v2/page01.png`、`page02.png`、`page03.png`）：`page01` **PASS**、`page02` **MINOR**（`U1` 未用脚 NC 叉号轻微贴近引脚号、`SW1/SW2` 位号贴近 1 脚，无连接错误）、`page03` **PASS**（已把遗留 `03A` 标题改为 `SC7A20HTR` 并复测 ERC `[]`）。
  - **固件与主机单测**（`evidence/s3-v2/build.txt`）：`cores3` / `tide_c3` / `tide_s3` **3/3 SUCCESS**（`tide_s3`: RAM `14.9% / 48828 B`，Flash `4.7% / 305169 B`，16 MB Flash）；`tests\test_desk_logic.exe` **15/15 PASS**。
  - **注意**：`eda.sch_ManufactureData.getPdfFile` 在当前 V4.1.148 未暴露，`robot-schematic.pdf` 仍为 S3-v1 历史导出；最新 S3-v2 图纸请以 `evidence/s3-v2/page01..03.png` 及实时 `robot` 工程为准（或在客户端手动导出覆盖 PDF）。
- **S3-v2 关键产物 SHA-256**：
  - `robot.net`: `6A2BE22391D7CA29FC8064A39712F51B80552984C00EBAA9DE0A89AB9271B2D8`
  - `robot-BOM.csv`: `B12A1C847F2F8A8AB8C5113BA154EA060E0C94DD843FF70E8FD5920DC72FA36B`
  - `src/robot.cpp`: `3CF5DF897DB7BF40E7608E63E94222ACC08DD0A0E871B4ADD130991847BEA5BD`
  - `.pio/build/tide_s3/firmware.bin`: `034748A1E84637F99B002FDFE98438FBD5D3FEDD1AF4671EE4B4B30B7659BFE8`

## 当前基线 · S3 N16R8 优先于下文所有旧版

用户自备 ESP32-S3-WROOM-1-N16R8，免购 U1，禁止按旧 C3 或 N8R8 清单覆盖。已在 robot 第 02 页替换主控，移除 C3 的 R4、R6，保留 GPIO0 下载。USB 19/20，触摸 14，其余见 README.md。36 位号、25 网络、131 接线脚，严格检查双零。用 python robot_check.py 离线核验，实际新网表与 BOM 见 robot.net、robot-BOM.csv。platformio.ini 选 tide_s3，固件编译已过，尚未烧录。旧版 board.py 和 robot_plan.py 只用于 C3 历史基线，不能重建 S3。

下一步按 S3 重新核算电源、射频峰值和天线净空，确认屏幕、U2、L1、USB ESD 及触摸电极。上电核对 Flash 和 PSRAM 容量及外设响应。尚无 PCB 授权。反重力仍待签收。

## 历史记录 · C3
## 最新进度优先 · Codex 已完成 robot 原理图首版

以下旧基线中“无原理图、须新建”的状态已过期。不要重复建页或覆盖现有工程。用户本轮授权仅限 robot 原理图，PCB 未动。反重力请先签收，再只读复核现有三页。后续写入按项目审批要求执行。

- 已完成第 3 项首轮绘图。在 robot / Board1 / Schematic1 实际建立 01 USB与稳压电源、02 ESP32与下载扩展、03 显示触摸与运动。备份在 evidence/robot/P1-original.json。官方库实装 38 位号，C11 排除 BOM。4 个连接器已换有制造商信息的库器件，J1 的 SBU 和 U3 的 NC、INT 共 6 脚已明确标记。严格检查无错误警告。
- 以 robot.net、robot-BOM.csv 和 robot-schematic.pdf 为准。旧 TideBot.net 只作逻辑输入。SW1/SW2 按库图 1、2 同端，3、4 同端。J1 按复合焊脚及 4 个外壳脚展开。E1 用 1P 排针接外部电极，成板时评估改为板边一体铜电极。C11 调试电容 10 pF 默认不装。显示模组未含在连接器 BOM。
- 在本目录运行 python robot_plan.py 和 python robot_check.py 复核离线快照。真实网表 27 网络、136 接线脚与计划零差异。用 python review.py (Resolve-Path robot.net).Path 在 PowerShell 复跑 MCP。CO-SYNC-01 因无 PCB 保留。图纸修改后必须重新从客户端取数。
- 下一步仍优先工单第 1、2 项。确认 L1 饱和、U2 供货、扩展供电、传感器替代、屏的实际针序和背光，补 USB ESD，核实电极结构、按键内部短接及样机电流。未实测或未授权不得投板。

## 历史基线与原任务
2026-12-29 19:45 由 Codex 发出，待 Antigravity 签收。请先在下方追加接收时间、负责人、当前项，再按序执行。每项记录命令、真实证据路径、结论和下一步。用户要高性价比、一体板、可扩展的桌宠，屏幕表情、摸头、倾斜、摇晃。工作目录 designs/TideBot，先读仓库 AGENTS.md。仅限此机器人，不改蜂箱或其他工程。不要下单、传凭证或用模拟结果验收。
 
## 已完成的基线
- 可双击 TideBot.html 离线互动。src/pet.h 为浏览器 WASM 和 MCU 共用动画核心。src/robot.cpp 两个目标均编译通过，新增开机静置校准。CoreS3 仅作可选验证平台。
- python board.py 生成三页功能连接图、BOM、Protel2 网表，并通过本项目真实 MCP 调用拓扑及协同检查。38 位号 / 27 网络，evidence/TideBot-*.json 两份，CO-SYNC-01 因无 PCB 保留。尚无机器人 EDA 工程写入、ERC、DRC、实物测试。独立 CoreS3 网络子集不能作为自研板验收依据。
- 工作台 3102 已登录查询五料，接口返回批量阶梯且缺库存，pricing.csv 另录商城单件和库存。禁止把批量参考价当打样价。保留已有服务，不抢占端口。

## 依次执行
1. **P0 供货和成本**。先查 C19274408 SC7A20HTR 最新原厂手册，逐脚比对 LIS3DHTR 的电压、封装、上下拉、地址、ID、量程、字节序、初始化、自检。未验证前严禁直接代换。原 U2 C780769 无现货，重选有货 5V 转 3.3V 方案，实算射频峰值、屏背光、扩展余量、热耗及 USB 输入限制。复核电感饱和、有效容值和保护。确定可购 1.54 英寸 240×240 SPI ST7789 模块、孔位、偏移、背光电路及 J2 顺序，不能把裸 LED 接 3V3。对照规格核准触摸芯片、电源和 USB 座封装。输出 1/10/50 台实价、起订取整、库存、板费和装配分项，缺项列明。同步更新 board.py、驱动和 BOM，保留 A0。
2. **P0 工具复检**。通过工作台重查已知 C 码与商城交叉比对，定位数量 1 返回千件价及库存缺失的原因。区分上游缺失、解析错误、展示问题。未知库存不能写 0。若改核心按 AGENTS 跑回归。不要记录登录信息。
3. **P1 原理图先行**。先确认独立 TideBot 工程、空白页、备份与 gateWrite，实验性写入按规定另获批准。电源与 USB、C3 启动下载与排针、显示触摸及加速度分三页。核准 EN、BOOT、绑带脚、USB ESD、I²C 上拉、去耦及天线区。用本项目 Agent 逐页复读真实器件及网络，与更新的网表逐引脚核对，ERC 错误和警告均为 0 后再继续。无工程或权限时先完成其他可执行项，禁止套用蜂箱批准。
4. **P1 真机固件**。在 designs/TideBot 下执行 pio run -e tide_c3 -e cores3 和 python board.py。实板串口记录芯片 ID、静置值、启动时长、刷新率、轻触、长按、左右前后倾、摇晃、休眠唤醒及断传感器行为。检查全屏 SPI 传输阻塞采样导致漏摇，必要时分片采集或使用 FIFO。检查竖放开机与移动开机，补失败重试。原型无实体须标待测。
5. **P2 PCB 与整机**。先按实际屏和外壳验证排针、USB 进线、顶端触摸、天线与支撑孔。按项目本地工具布局布线，禁止调用 EDA 内置自动布线。复读焊盘、核对 0 飞线、DRC 双零、USB 回流、天线净空、装配干涉，保留原始报告。打样后限流上电，测 3V3 纹波、射频峰值、温升与连续运行。未通过前不宣称可量产。

## 签收与进度
- Codex 已发单，等待反重力本人追加回执。

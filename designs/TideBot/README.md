# 泡泡 TideBot · robot S3 当前版

主控为用户自备 ESP32-S3-WROOM-1-N16R8，C2913202 不必重复采购。图纸、物料和网表以 robot-schematic.pdf、robot-BOM.csv、robot.net 为准。C11 不装，屏幕另配，需核实 8 针顺序和背光驱动。C3 的 A0 文件仅供对照。

使用 PlatformIO 的 tide_s3 环境。执行 pio run -e tide_s3 编译，实机确认后 pio run -e tide_s3 -t upload。Flash 16 MB，OPI PSRAM 8 MB。按住 SW2，点按 SW1 再松 SW2 可进入下载。编译通过，未烧录。开机静置两秒。若需 UART 扩展，GPIO43/44 为 TX/RX，可能输出启动日志。

|功能|GPIO|
|---|---|
|USB D− / D+|19 / 20|
|启动下载|0|
|SDA / SCL|4 / 5|
|LCD DC / CS / MOSI / SCK / RST|9 / 10 / 11 / 12 / 13|
|头顶触摸输入|14|

## 当前版 · 背面屏幕，未投板（hand-v3）

请先读 [接续工单](HANDOFF.md)。此前正面排母版、旧压缩包与历史脚本不适用。使用 `robot-assembly.pdf` 第四页核对背面 J2 插针方向（注：`D1` 旋转 180° 与 `R9` 对齐已落盘于实时 `PCB1`，投板前请在嘉立创客户端重导装配图）。外壳为未试装草案。

- **本轮已完成（`evidence/hand-v3`）**：保持原理图零变更（`71` 位号、`43` 网络、`225` 脚零差异）；纯 PCB 旋转 `D1` `180°` 并对齐 `R9/R8`、在 `USB_DP` 加 45° 微蛇形调平段（`10.415 vs 10.654 mm`，`ΔL = -0.239 mm`）、连通 `D1-2 GND` 主地并清除 4 条死端残桩；**`D+ / D- / USB_DP / USB_DM / UART_TX / SW` 全部 100% 顶层 `0` 过孔**（反插 `B6/B7` 端到端偏 `-0.270 mm`，正插 `A6/A7` 偏 `-3.273 mm`），`SPI_MOSI` 与 `LCD_CS` 压减至 `1` 过孔。
- **保存关闭重开 `PCB1` 复测**：`830` 线段、`206` 过孔（-6）、**ERC / DRC / 飞线均为 0**；工作台审查 `total: 21, errors: 0, warnings: 1`（仅余 7 条固定布局跨板/密集网络的 `PCB-VIA-LIMIT-01`，`DFM-DEAD-01 = 0`、`SI-DIFF-* = 0`）。`tide_s3` 已重新编译（未烧录）。
- **未验证/待确认项（暂不投板）**：实物屏幕 5 项尺寸与 `LCD_BLK` 板载驱动确认（确认前勿将 `GPIO8` 直驱背光上电）、电池容量及允许充电电流（`R20=4.7 kΩ / ~213 mA`）与是否升级升降压 + `VBUS_SENSE`、USB 正反插实测、低电量台架与 `LM66200` 反灌实测、棱镜 `MADCTL` 镜像与外壳试装。

## 以下为旧版 C3 和 CoreS3 资料，仅适用于历史版本
双击 TideBot.html 即可离线试用。触摸、按住、倾斜和摇晃控件驱动同一套 C++ 表情逻辑。网页用于交互预览，不代表传感器测试。接续工作看 HANDOFF.md。
 
自研版为 USB-C 供电的 ESP32-C3-WROOM-02-N4 一体主板设计草案，顶部电极经 TTP223-BA6 接 GPIO0，高电平触发。屏幕只显示。SPI 时钟/数据/片选/DC/复位分别用 GPIO6/7/10/3/1。J2 从 1 到 8 为 3V3、GND、MOSI、SCK、CS、DC、RST、背光使能，仅接兼容模块。LIS3DH 地址 0x18。J3 为 3V3/GND/SDA4/SCL5，J4 为 GND/TX21/RX20/3V3，均为 2.54 mm、3.3 V 逻辑，不得反供。上电先按使用姿态静置 2 秒。CoreS3 版使用整机自带触屏与 IMU。
 
在本项目 designs/TideBot 目录运行 python board.py（需 reportlab 和仓库 MCP），更新 PDF、BOM、网表和 evidence。PlatformIO 执行 pio run -e tide_c3 或 pio run -e cores3 编译，连接对应设备后加 -t upload 烧录，串口 115200。firmware 中各目录的 bin 是分区文件，勿把应用镜像写到地址 0。两个目标编译通过，未烧录。TideBot-A0.pdf 是分模块连接图，尚无可投板文件。
 
pricing.csv 为 2026-12-29 立创商城快照。单件和十件取商品页面，工作台返回的量价另列。主控、加速度计、降压芯片三项标价合计 40.91 元，缺货且不含屏、其余物料、制板、装配、运费。替代料尚未验证。
 
资料：[主控](https://documentation.espressif.com/esp32-c3-wroom-02_datasheet_en.pdf) · [加速度计](https://www.st.com/resource/en/datasheet/lis3dh.pdf) · [CoreS3](https://docs.m5stack.com/en/core/CoreS3)

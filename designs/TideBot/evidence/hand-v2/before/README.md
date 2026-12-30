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

## GH1.25 手焊复核版 · 未放行

原工程 robot / Board1，板框及接口位置保留。查看 robot-assembly.pdf 三页定位图和 robot-schematic.pdf 四页原理图。定位图底面已左右翻转，板边接口向下。C11 不装，71 个位号对应 70 个 BOM 用件。J2 采购码仅对应排母。反重力早期脚本会覆盖本版，禁止直接重放。

- J6 已改为 JST SM02B-GHS-TB(LF)(SN)，1 正 2 负，固定脚接地。仅用允许约 0.2 A 充电、带保护的单节 4.2 V 满充锂电。插入前用表确认电池极性。
- J1 与 J7-4 分别输入稳压 5 V，经 U8 LM66200 选源，再经 F1 输入 VIN5。J7 也能供充电，接口共地。先分别限流验证空载、另一端反灌和带载温升，再评估同时接入。
- U6 TP4054，R20 为 4.7 kΩ。LED1 红灯由 CHRG 驱动，正常充电时亮，结束通常灭。灭灯不能单独证明充满。资料见 [C32574](https://datasheet.lcsc.com/datasheet/pdf/0b076ddf91114449998aff7a9f06b7d9.pdf?productCode=C32574)。
- 手焊先装背面 U8 和去耦，建议钢网热风，显微镜检查。正面先小件，再装接口和模组。LED1、R21 移出分压区。L1 移近 U2，SW 从 16.89 缩至 7.41 mm。最后试装屏幕，J2 顺序为 GND、3V3、SCK、MOSI、RST、DC、CS、BLK。
- 真实复读 71 封装、43 网络、830 走线段、210 过孔、0 飞线。原生 ERC 仅 J2 ATTRMATCHCODE，DRC 43 项均为 J2 器件间距。未放宽规则。核对屏下支撑高度、排母脚距和极性、背光电流、外壳开窗后再决定能否放行。
- 工作台另报 UART_TX 两次换层、若干网络过孔偏多及 USB_DP/DM 分段长度差约 3.26 mm。串口因避开电感改到底面跨接。需复核完整 USB 路径和下载稳定性。验证低电池电压时降压输出及 Wi-Fi 峰值负载，J4 与 CH340 避免同时驱动 RX。
- 运行 python robot_check.py evidence/repair-1230/finalsch.json --capture evidence/repair-1230/capture.json 检查。225 脚零差异，因 ERC 告警退出非零。真实客户端复读报告在同目录 finalDR.json，工作台结果 audit.json。未投板或上电。
- 网页 TideBot.html 离线交互预览。双击回归 15 次通过，非实机。串口 115200，BAT、MIC 为实机诊断命令，分压电池值为估算，麦克风读数非分贝。
 
## 以下为旧版 C3 和 CoreS3 资料，仅适用于历史版本
双击 TideBot.html 即可离线试用。触摸、按住、倾斜和摇晃控件驱动同一套 C++ 表情逻辑。网页用于交互预览，不代表传感器测试。接续工作看 HANDOFF.md。
 
自研版为 USB-C 供电的 ESP32-C3-WROOM-02-N4 一体主板设计草案，顶部电极经 TTP223-BA6 接 GPIO0，高电平触发。屏幕只显示。SPI 时钟/数据/片选/DC/复位分别用 GPIO6/7/10/3/1。J2 从 1 到 8 为 3V3、GND、MOSI、SCK、CS、DC、RST、背光使能，仅接兼容模块。LIS3DH 地址 0x18。J3 为 3V3/GND/SDA4/SCL5，J4 为 GND/TX21/RX20/3V3，均为 2.54 mm、3.3 V 逻辑，不得反供。上电先按使用姿态静置 2 秒。CoreS3 版使用整机自带触屏与 IMU。
 
在本项目 designs/TideBot 目录运行 python board.py（需 reportlab 和仓库 MCP），更新 PDF、BOM、网表和 evidence。PlatformIO 执行 pio run -e tide_c3 或 pio run -e cores3 编译，连接对应设备后加 -t upload 烧录，串口 115200。firmware 中各目录的 bin 是分区文件，勿把应用镜像写到地址 0。两个目标编译通过，未烧录。TideBot-A0.pdf 是分模块连接图，尚无可投板文件。
 
pricing.csv 为 2026-12-29 立创商城快照。单件和十件取商品页面，工作台返回的量价另列。主控、加速度计、降压芯片三项标价合计 40.91 元，缺货且不含屏、其余物料、制板、装配、运费。替代料尚未验证。
 
资料：[主控](https://documentation.espressif.com/esp32-c3-wroom-02_datasheet_en.pdf) · [加速度计](https://www.st.com/resource/en/datasheet/lis3dh.pdf) · [CoreS3](https://docs.m5stack.com/en/core/CoreS3)

# TideBot S3 独立复检 · 2026-12-30
检查对象为 robot / Board1，自备 ESP32-S3-WROOM-1-N16R8。时间均为本机时间。只读核对嘉立创设计，未调用内置自动布线，未更改图元、保存工程、烧录、下单或修改开发中的源码。反重力在同一时段继续编辑，以下按采样时点区分。

## 签收与交付
- designs/TideBot/HANDOFF.md 回执记载 12 月 29 日 20:30 Antigravity 签收，23:16 有硬件更新。总信箱仍写待签收。对比原交接 ZIP，固件源码、网页模板、WASM、网表、BOM 和检查脚本均已变化。无法从本地无 Git 的目录证明每个文件的作者。
- 本次独立目录重新执行 pio run -e tide_s3 -j 6，通过。RAM 48,828 B，Flash 305,169 B，见 build.log。新构建 firmware.bin 为 305,536 字节。发布目录仍为 292,768 字节的旧镜像，原理图 PDF 也早于电池版。勿据旧文件打样。
- 本机串口列表只见两项蓝牙串口。没有设备上电、真实触摸、充放电、IMU 或串口通信的独立通过证据。未使用模拟硬件、虚拟时间、替代网表或旧测试脚本中的构造输入验收。

## 软件
- 3177 服务响应仍为旧版，缺少 desk_frame。3188 只提供当前 TideBot.html，响应与文件逐字节一致，嵌入模块与 pet.wasm 一致。隔离 Chromium 148 实际操作，页面切换、本机校时、专注和秒表并行、暂停、复位及网页摇晃和倾斜按钮有响应，主流程无页面异常和 HTTP 错误。证据见 web.json、dual.png、gestures.json、double.json 及相应浏览器测试脚本。
- **双击跳页可重复**。依次使用 0、45、70、100、130 ms 的实际鼠标按下时长，每档三次。0 ms 三次切一页，其余十二次均切两页。检查 demo.template.html 的 ondblclick 直接 NEXT 和 desk.h 的第二次松手防抖后 NEXT。改成单一事件来源后，核实每次只走一页。
- 专注 25 分钟、休息 5 分钟、NVS 断电恢复、IMU 故障重连、校准等仅核实实现，未跨完整周期或实板复现。TIME 调用 tick(millis()) 后同一 loop 仍可能用较早的 now 再 tick，跨毫秒会使无符号差值变大。建议使用单一时间戳并验收。
- 没有找到 BAT_ADC、MIC_ADC 的模拟采样调用。J7 接 CH340N 再接 UART0，固件配置 USB CDC on boot，命令读取 Serial，未见 Serial0 单独处理。原生 USB 命令可用性不能证明 CH340 调试口可用。见[乐鑫 USB CDC 说明](https://docs.espressif.com/projects/arduino-esp32/en/latest/guides/tools_menu.html)。

## 电路与验收
- 现场原理图 sch.json 及 current.net 共 67 个位号、41 网络、210 个已连引脚。0 错误、1 组 J2 ATTRMATCHCODE 警告。早期同轮 PCB 采集 67 个封装，210 个有网焊盘按位号和脚号与网表一致。引脚网络一致无法证明铜皮、走线已经连通。
- robot_check.py 会重写当前目录的 robot.net 和 robot-BOM.csv。在隔离副本只读入项目原有 audit.json 得到 38 件、26 网、136 脚通过；只读入现场快照得到 67 件、41 网、210 脚、77 项与旧预期不同，断言 expected 38 parts 失败。见 supplied.log 和 current.log。77 项不能作为实际错接数。建议冻结新版预期，拆分只读检查和文件导出。
- **上电风险**。J1 VBUS 与 J7-4 在 F1 之前同网，F1 另一端为 VIN5，两输入之间没有反灌隔断。两路 5 V 暂勿同时接入。评估单一供电或带反向阻断的电源选择，见 [TI 电源复用说明](https://www.ti.com/lit/an/slvae51a/slvae51a.pdf)。U2 [SY8089A](https://uploadcdn.oneyac.com/attachments/userfile/e2/61/1594698093071_0833.pdf) 为降压器，单节锂电低电压时不能保持 3.3 V。按[乐鑫模组规格](https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf)核对 3.0–3.6 V 工作范围，验证低电压与发射峰值下的电源余量，未实测前不批准供电方案。
- STL 原文件按三顶点坐标排序比对三角形，底座 2824 面中 162 个重复面，625 条几何边连接多于两个面。盖板 128 面未发现同类问题。建议布尔合并、复检闭合、检查接口与开孔，再打印试装。

## PCB 时间线
- 第一轮 pcb.json 实测 725 段线、215 过孔、4 条 GND 飞线。原生 DRC 47 项 Other Spacing、6 项 No Connection。43 项间距涉及 J2，不能无实物高度依据直接豁免。confirm.json 复读仍有 4 条地线，涉及 U3 的 1、4、8、9 脚及 C8 的 2 脚等。两轮间距数量已有变化。
- 项目工作台真实调用 /api/live/capture 和 /api/v1/tools/audit，使用原审查参数 2 层、0.127/0.16/0.3 mm。见 capture.json 和 agent.json。规则审查 94 项，其中 48 错误、9 警告、37 提示。包含上述原生 53 项，不相加。另一个错误为 UART_TX 换层规则，需工程复核。此为确定性规则检查，不能据此证明大模型参与。
- 00:59:54 反重力更新五个弯插连接器，J3、J4、J5、J6、J7。新导出网表与本轮初次采样的 210 个引脚分配一致。01:00 后 bat6b 分阶段清除旧线、重新求解和写回，last.json、now1.json 均为过程中间态，不能拿来推算最终通过率。旧脚本分段提交，若中途失败须先核对可恢复版本。
- **01:03:23 截止**。end.json 复读只剩 5 段线、0 过孔，179 条飞线，272 项 DRC（49 间距、223 未连接）。本轮 bat6b-plan.json 尚未生成，不能据文件名 pcb-drc-final.json 认定当前已完成。暂不打样，不打断写回。重新求解和回填结束后须在同一版复读原理图、飞线、详细 DRC 和工作台审查。

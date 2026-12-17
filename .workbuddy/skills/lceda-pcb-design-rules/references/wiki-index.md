# 嘉立创EDA PCB 设计 Wiki 语料索引

共 **72** 页，正文合计 **146,056** 字符，配图 **288** 张。

来源栏目：https://wiki.lceda.cn/zh-hans/design-production/pcb-design/layout-guidance.html 及其同栏目全部子页。

> **配图转录进度**：累计 **34 张**已逐张 OCR 转录 —— 总纲页 21 图见 `official-guidance.md`；**F-#2 模块化设计 4 页 13 图**见 `module-guidance-ocr.md`：`wiki/dc-dc-moduler.md`(8) / `wiki/ldo-moduler.md`(2) / `wiki/usb-interface.md`(2) / `wiki/crystal-oscillator-circuit.md`(1)。这 4 页查图里干货先读 `module-guidance-ocr.md`；其余页的配图**仅存 URL**、引用时须注明「来自配图，未逐字转录」。

| 文件 | 标题 | 分类 | 正文字数 | 配图 | 摘要 |
|---|---|---|---|---|---|
| [wiki/3w-20h.md](wiki/3w-20h.md) | PCB 中 3W 规则，20H 规则 | 知识点 | 949 | 4 | # PCB 中 3W 规则，20H 规则 ​ ## 一、高速设计中 3W 规则指的是什么？ ​ - 3W 的规则大家可能都听说过，但是并不是每个人都能说的那么具体或到位，这里的话我… |
| [wiki/antenna.md](wiki/antenna.md) | 天线 | 模块化设计 | 378 | 1 | # 天线 ​ ## 布局参考 ​ - 天线位置：应放置在PCB板边，优先放置在四周角落，避免放置在PCB中心区域，如果使用外置天线，反馈线应远离其他信号线； - 净空区设置：禁止在… |
| [wiki/audio.md](wiki/audio.md) | Audio | 模块化设计 | 724 | 1 | # Audio ​ - RK809-5 SPK 的 LC 器件靠近 RK809-5 放置。 - RK809-5/RK817-5 的 VCC_SPK_HP 走线大于 50mil。 -… |
| [wiki/balanced-copper.md](wiki/balanced-copper.md) | 平衡铜的作用与思考 | 知识点 | 6912 | 2 | # 平衡铜的作用与思考 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 在 铺铜的作用与思考 一文中提到，铺铜有一项容易被忽视的作用——有助于板材平衡：为了… |
| [wiki/cap-affect-filter.md](wiki/cap-affect-filter.md) | 电容的谐振频率如何影响滤波效果 | 知识点 | 5980 | 3 | # 电容的谐振频率如何影响滤波效果 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ### 实际电容的等效模型 ​ 理想电容的阻抗随频率升高而持续降低，但实… |
| [wiki/cap-via-fan-out.md](wiki/cap-via-fan-out.md) | 电容过孔扇出规范 | 知识点 | 334 | 3 | # 电容过孔扇出规范 ​ ‌ 电容过孔扇出需尽可能使电源的回流路径最短，回流路径最短能够使高频噪声提供到地的阻抗路径最低。电流优先垂直电容方向输入，“U”字型输出，电源回流路径最短… |
| [wiki/characteristic-impedance.md](wiki/characteristic-impedance.md) | 了解特性阻抗 | 知识点 | 919 | 3 | # 了解特性阻抗 ​ 特性阻抗是电磁波在传输线中传播时遇到的阻抗，反映了信号传输的质量和效率。在PCB设计中，控制特性阻抗对确保信号完整性和减少反射至关重要。 特性阻抗（Z₀）是传… |
| [wiki/common-res-and-cap.md](wiki/common-res-and-cap.md) | 常见电阻电容值列举 | 知识点 | 2592 | 0 | # 常见电阻电容值列举 ​ 在PCB项目原理图设计过程中，由于分压、谐振等各种电路组合，可能会用到许许多多不同阻值、不同容值的阻容，在选择阻容的时候，不能完全以计算值为准，同时也要… |
| [wiki/copper.md](wiki/copper.md) | PCB 铺铜 | 知识点 | 772 | 1 | # PCB 铺铜 ​ PCB铺铜是指在电路板上未布线的空白区域铺设一层铜箔（通常称为“铜皮”）的操作，目的是为了减小地线阻抗，提高抗干扰能力；降低压降，提高电源效率；与地线相连，还… |
| [wiki/crosstalk-analyis-and-suppression.md](wiki/crosstalk-analyis-and-suppression.md) | 高速PCB设计中串扰分析与抑制 | 知识点 | 6646 | 0 | # 高速PCB设计中串扰分析与抑制 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ### 一、串扰的基本概念 ​ 串扰（Crosstalk） 是指一条信号… |
| [wiki/crystal-oscillator-circuit.md](wiki/crystal-oscillator-circuit.md) | 晶振电路 | 模块化设计 | 353 | 1 | # 晶振电路 ​ ## 布局参考 ​ - 晶振电路布局需要优先考虑，整体紧凑摆放，晶振尽量靠近 IC，负载电容放置于晶振与 IC 之间，以减少时钟信号传输的延迟和干扰； - 晶振摆… |
| [wiki/dc-dc-moduler.md](wiki/dc-dc-moduler.md) | DC-DC模块 | 模块化设计 | 729 | 8 | # DC-DC模块 ​ ## 布局参考 ​ PCB的良好布局对DCDC电源非常至关重要，他能直接影响到产品的稳定性和转换的效果。总结规则如下： - 旁路去耦电容靠近输入/输出端摆放… |
| [wiki/dense-via-arrangement.md](wiki/dense-via-arrangement.md) | PCB设计中密集过孔排列 | 知识点 | 394 | 4 | # PCB设计中密集过孔排列 ​ ‌ PCB设计中密集过孔的排列方式不仅影响布线的通过率，还直接关系到信号完整性、电源完整性和制造工艺等。 ‌ 一整排过孔整齐放置，看起来非常规整美… |
| [wiki/difference-pairs.md](wiki/difference-pairs.md) | (no title) | 知识点 | 1069 | 11 | ## 什么是差分信号？ ​ 差分信号是一种信号传输技术，区别于传统的一根信号线一根地线的做法，差分传输在两根数据线上都传输信号，这两个信号的振幅相等，相位相差180°（即相位相反）… |
| [wiki/differentiate-sign-speed.md](wiki/differentiate-sign-speed.md) | 怎么区分高速信号与低速信号 | 知识点 | 1882 | 0 | # 怎么区分高速信号与低速信号 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 在PCB设计中，高速信号与低速信号并不是按固定频率划分，而主要由信号边沿速度… |
| [wiki/edp.md](wiki/edp.md) | eDP接口 | 模块化设计 | 485 | 1 | # eDP接口 ​ - 整体布局时，eDP 设备尽量靠近 RK3566 放置，尽量缩短走线。 - eDP_TX_AVDD_0V9/1.8V 电源的去耦电容务必放在对应的电源管脚背面… |
| [wiki/electricity&wire.md](wiki/electricity&wire.md) | PCB设计中电流与线宽的关系 | 知识点 | 2721 | 2 | # PCB设计中电流与线宽的关系 ​ 在 PCB 设计里，电流和线宽的关联十分紧密。通常情况下，线宽越宽，其能够承载的电流也就越大。不过，这个关系并非简单的线性关系，还会受到铜箔厚… |
| [wiki/emmc.md](wiki/emmc.md) | EMMC | 模块化设计 | 684 | 1 | # EMMC ​ - 整体布局时，eMMC/Nand/SPI Flash 尽量靠近 RK3566 放置，尽量缩短走线。 - 所有 eMMC 信号都要控制 PCB 阻抗，单端信号阻抗… |
| [wiki/ethernet.md](wiki/ethernet.md) | 以太网模块 | 模块化设计 | 426 | 2 | # 以太网模块 ​ ## 布局参考 ​ - RJ45网口靠近板边摆放，与变压器靠近摆放，变压器与PHY芯片靠近摆放，距离尽可能短； - PHY芯片的时钟电路应尽量靠近芯片摆放，远离… |
| [wiki/false-laminated-structure.md](wiki/false-laminated-structure.md) | 假叠层 | 知识点 | 3678 | 4 | # 假叠层 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 PCB 的层数通常按线路（铜）层数计算，而多层板是用芯板与半固化片（PP 片）压合出来的：4 层… |
| [wiki/four-layer-board-layout.md](wiki/four-layer-board-layout.md) | 四层板PCB Layout设计规范指导 | 栏目页 | 3136 | 12 | # 四层板PCB Layout设计规范指导 ​ ## 层叠结构 ​ 四层板是四个导电铜箔的印制电路板，通常采用多层压合的方式制造，相比于两层板，它多了两个铜层，可以更好的实现电源分… |
| [wiki/fpc-parameter-introduction.md](wiki/fpc-parameter-introduction.md) | FPC参数介绍 | 栏目页 | 1719 | 10 | # FPC参数介绍 ​ FPC柔性印刷电路板虽然广泛应用于消费电子、可穿戴设备、机器人AI、医疗设备等各大领域；此处介绍FPC铜厚、最小线宽/线距、最小孔径、过孔开窗、过孔盖油、补… |
| [wiki/gnd-via.md](wiki/gnd-via.md) | PCB 设计时板边为什么要打地过孔 | 知识点 | 613 | 5 | # PCB 设计时板边为什么要打地过孔 ​ 在PCB设计中，板边打地过孔是一种常见做法，目的是为了抑制电磁干扰（EMI）、提供接地路径、屏蔽与抗干扰、增强PCB的机械强度、增强PC… |
| [wiki/hdmi.md](wiki/hdmi.md) | HDMI模块 | 模块化设计 | 738 | 2 | # HDMI模块 ​ ## 布局参考 ​ - HDMI接口要外形结构要求摆放在板边，方便插拔使用； - ESD静电保护器件一定要靠近HDMI端子进行摆放，摆放位置优先于阻容； - … |
| [wiki/high-speed-pcb-design.md](wiki/high-speed-pcb-design.md) | 高速PCB设计通用布局排布思路 | 知识点 | 1704 | 0 | # 高速PCB设计通用布局排布思路 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ### 一、综合考虑因素 ​ 核心原则：统筹性能、成本与工艺，合理规划设… |
| [wiki/homometic-regulation.md](wiki/homometic-regulation.md) | 等长调节的作用与思考 | 知识点 | 5109 | 5 | # 等长调节的作用与思考 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 在 了解差分信号 一文中提到“同组差分信号一般不超过 ±10 mil 误差”；在 … |
| [wiki/impact-of-through-holes.md](wiki/impact-of-through-holes.md) | PCB设计中通孔的影响 | 知识点 | 6758 | 2 | # PCB设计中通孔的影响 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ## 执行摘要 ​ - 通孔（Via）是多层PCB中必不可少的连接元件，但其引入… |
| [wiki/impedance-calculation.md](wiki/impedance-calculation.md) | 阻抗计算的作用与思考 | 知识点 | 5280 | 3 | # 阻抗计算的作用与思考 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 在 特性阻抗 一文中我们知道了特性阻抗 Z0=L/C 由走线的几何与介质共同决定；… |
| [wiki/impedance-matching.md](wiki/impedance-matching.md) | (no title) | 知识点 | 839 | 2 | ## 什么是阻抗匹配？ ​ 阻抗匹配是指在电路中，将负载的阻抗与信号源的输出阻抗调整为相等或接近相等，以实现信号能量的最大传输或减少信号反射的过程。 ## 造成阻抗不匹配的原因 ​… |
| [wiki/laminated-structure.md](wiki/laminated-structure.md) | PCB 层压结构 | 知识点 | 688 | 4 | # PCB 层压结构 ​ ## 1 PCB叠层的基本组成 ​ PCB 叠层（PCB Stack-up）通常由导电铜箔（信号层和电源/地层）和绝缘材料（介质层）交替组成。合理的叠层设… |
| [wiki/layout-guidance.md](wiki/layout-guidance.md) | PCB设计布局指导 | 栏目页 | 44 | 9 | # PCB设计布局指导 ​ ## PCB布局设计六步走 ​ ## PCB布局常见错误 ​… |
| [wiki/ldo-moduler.md](wiki/ldo-moduler.md) | LDO模块 | 模块化设计 | 601 | 2 | # LDO模块 ​ ## 布局参考 ​ LDO虽然电路结构简单，但其效率不高，工作时输入输出的电压差都被转换成热能消耗了。所以在进行LDO布局时需考虑散热问题，部分芯片还可添加散热… |
| [wiki/lpddr4.md](wiki/lpddr4.md) | LPDDR4/4X | 模块化设计 | 667 | 3 | # LPDDR4/4X ​ ## 布线参考 ​ - LPDDR4/4x DQ 和 DQS 之间与 DM 和 DQS 之间等长可以不严格控制，建议控制在 600mil 以内，但确保 … |
| [wiki/mipi.md](wiki/mipi.md) | MIPI接口 | 模块化设计 | 1031 | 2 | # MIPI接口 ​ ## MIPI_CSI ​ - 整体布局时，MIPI CSI 设备尽量靠近 RK3566 放置，尽量缩短走线。 - MIPI_CSI_RX_AVDD_0V9/… |
| [wiki/pcb-adjacent-orthogonal-routing.md](wiki/pcb-adjacent-orthogonal-routing.md) | PCB 相邻层走线为什么建议采用正交布线？ | 知识点 | 1937 | 2 | # PCB 相邻层走线为什么建议采用正交布线？ ​ 注：本内容由AI辅助参与，若有侵权或错误，请联系技术支持反馈指正，谢谢！ 在多层 PCB 设计中，经常会看到一条设计建议：相邻信… |
| [wiki/pcb-agnd-dgnd.md](wiki/pcb-agnd-dgnd.md) | PCB模拟地和数字地到底要不要分开？ | 知识点 | 3054 | 6 | # PCB模拟地和数字地到底要不要分开？ ​ 注：本内容由AI辅助参与，若有侵权或错误，请联系技术支持反馈指正，谢谢！ 在 PCB 设计中，模拟地（AGND）和数字地（DGND）是… |
| [wiki/pcb-differential-nets.md](wiki/pcb-differential-nets.md) | PCB设计入门：如何区分普通信号网络、电源网络和特殊网络？ | 知识点 | 5942 | 0 | # PCB设计入门：如何区分普通信号网络、电源网络和特殊网络？ ​ 在PCB设计过程中，网络是原理图与PCB之间的重要连接基础。 每个网络都对应一定的电气连接关系，设计人员需要根据… |
| [wiki/pcb-drc.md](wiki/pcb-drc.md) | PCB设计完成后为什么必须进行 DRC 检查？ | 知识点 | 3222 | 6 | # PCB设计完成后为什么必须进行 DRC 检查？ ​ 注：本内容由AI辅助参与，若有侵权或错误，请联系技术支持反馈指正，谢谢！ 在 PCB 设计过程中，原理图绘制、元器件布局、走… |
| [wiki/pcb-kelvin-connection.md](wiki/pcb-kelvin-connection.md) | PCB开尔文走线 | 知识点 | 777 | 3 | # PCB开尔文走线 ​ ‌ ‌开尔文走线（Kelvin Connection）是一种用于高精度测量低电阻的布线技术，通过分离电流传输路径和电压检测路径，消除引线电阻和接触电阻的影… |
| [wiki/pcb-land-reservation.md](wiki/pcb-land-reservation.md) | PCB设计中包地的作用与思考 | 知识点 | 5802 | 0 | # PCB设计中包地的作用与思考 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 在PCB设计中，包地（Guard Ring / Ground Shield… |
| [wiki/pcb-sch-interactive-design.md](wiki/pcb-sch-interactive-design.md) | PCB与原理图交互设计 | 知识点 | 630 | 6 | # PCB与原理图交互设计 ​ ‌ ‌嘉立创EDA的PCB与原理图交互设计主要通过交叉选择和窗口排列实现，能够迅速完成元器件的合理布局，显著提升PCB设计效率。 - 交叉选择（快捷… |
| [wiki/pcb-select-object.md](wiki/pcb-select-object.md) | PCB如何快速选择操作 | 知识点 | 707 | 11 | # PCB如何快速选择操作 ​ 在PCB里，使用“编辑-选择对象”功能，可以快捷选中所需要的元器件，提高设计效率。 ①单击鼠标左键，进行单个选择。 ②按住“Ctrl”件，多次点击鼠… |
| [wiki/pcb-silkscreen.md](wiki/pcb-silkscreen.md) | PCB常见丝印标识 | 知识点 | 2017 | 14 | # PCB常见丝印标识 ​ ## 1 元件位号标识 ​ - ANT：天线（Antenna）； - B ：电池（Battery）； - BT：蓝牙模块（Bluetooth）； - B… |
| [wiki/pcb-teardrop.md](wiki/pcb-teardrop.md) | PCB泪滴设计有什么作用？ | 知识点 | 2509 | 4 | # PCB泪滴设计有什么作用？ ​ 注：本内容由AI辅助参与，若有侵权或错误，请联系技术支持反馈指正，谢谢！ 在PCB设计中，经常会看到焊盘与走线连接的位置，或者过孔与走线连接的位… |
| [wiki/pcb-thermal-pad-via.md](wiki/pcb-thermal-pad-via.md) | PCB 为什么需要考虑热焊盘和散热过孔？ | 知识点 | 2912 | 5 | # PCB 为什么需要考虑热焊盘和散热过孔？ ​ 注：本内容由AI辅助参与，若有侵权或错误，请联系技术支持反馈指正，谢谢！ 在 PCB 设计中，电源芯片、MOSFET、功率电阻、L… |
| [wiki/pin-number-silkscreen.md](wiki/pin-number-silkscreen.md) | PCB位号丝印快速调整 | 知识点 | 761 | 12 | # PCB位号丝印快速调整 ​ ‌ 丝印是PCB表面的文字说明标记，模糊混乱及残缺的丝印可能会造成很多严重后果，例如元器件焊接错位置，极性器件焊反方向，不方便调试维修等。 ‌ 在P… |
| [wiki/positive-negative-film.md](wiki/positive-negative-film.md) | 了解正负片 | 知识点 | 472 | 3 | # 了解正负片 ​ 在PCB设计中，正片（Positive Film）和负片（Negative Film）是两种不同的图层表示方式，主要用于描述铜层的分布。在嘉立创EDA(专业版)… |
| [wiki/power-supply-refrence-plane.md](wiki/power-supply-refrence-plane.md) | 电源作为参考平面 | 知识点 | 1163 | 0 | # 电源作为参考平面 ​ 在PCB设计中，常说使用GND来作为参考平面进行阻抗控制，这是因为GND层可以为信号提供最小环路面积的返回路径，在小部分应用中，也有使用电源层来作为参考平… |
| [wiki/project-output-files.md](wiki/project-output-files.md) | 工程最终可输出文件 | 栏目页 | 1815 | 22 | # 工程最终可输出文件 ​ 在设计画完PCB电路板后，可以将PCB在各个环节中，需要使用到的文件输出整理好，为后续使用做好准备。 工程最终可输出文件目录如下。 ## 1 工程源文件… |
| [wiki/return-current-path.md](wiki/return-current-path.md) | 了解回流路径 | 知识点 | 760 | 0 | # 了解回流路径 ​ 回流路径（return current path）设计是PCB设计中的核心问题之一，涉及信号完整性、电源完整性和EMI性能。 回流路径是电流从负载返回电源的路… |
| [wiki/rf-sig.md](wiki/rf-sig.md) | RF信号线 | 模块化设计 | 271 | 1 | # RF信号线 ​ - RF 信号线优先表层走线，尽量少打孔，避免长距离走线，禁止有多余的线头。 - RF 信号周围需要铺地加地孔隔离。 - 射频信号线控制 50oHM 共面阻抗，… |
| [wiki/role-and-consideration-of-copper-pour.md](wiki/role-and-consideration-of-copper-pour.md) | PCB设计中铺铜的作用与思考 | 知识点 | 8625 | 0 | # PCB设计中铺铜的作用与思考 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 铺铜（Copper Pour，又称覆铜）是 PCB 设计中在未布线的空白区… |
| [wiki/routing-guidance.md](wiki/routing-guidance.md) | PCB设计走线指导 | 栏目页 | 56 | 12 | # PCB设计走线指导 ​ ## PCB走线六大要素 ​ ## PCB走线要点 ​ ## PCB走线常见错误 ​… |
| [wiki/safety-spacing.md](wiki/safety-spacing.md) | PCB设计中的安全间距 | 知识点 | 864 | 7 | # PCB设计中的安全间距 ​ ‌ 在PCB设计中，考虑到可制造性、电气安全性、可使用性等方面，会有各类间距要求需要遵守；包括导线到导线、导线到焊盘、过孔到导线、过孔到焊盘、电源爬… |
| [wiki/schematic-guidance.md](wiki/schematic-guidance.md) | 原理图设计规范 | 栏目页 | 559 | 6 | # 原理图设计规范 ​ 电路原理图描述了各电子元器件如何电气连接，规范绘制好原理图将可以直观清晰看懂信号在电路中的流向，辅助理解电路的功能作用。 ### (1)图纸属性标题栏信息填… |
| [wiki/sd-card.md](wiki/sd-card.md) | SD-Crad模块 | 模块化设计 | 302 | 2 | # SD-Crad模块 ​ ## 布局参考 ​ - 靠近板边摆放，方便插拔使用； - 靠近主控芯片摆放，尽量缩短信号走线，减少信号衰减和干扰； - 在电源引脚附近放置滤波电容，遵循… |
| [wiki/selection-pcb-board.md](wiki/selection-pcb-board.md) | 高速PCB设计中板材的选择 | 知识点 | 3930 | 0 | # 高速PCB设计中板材的选择 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 在高速PCB设计中，板材的选择直接影响信号完整性、电源完整性和系统可靠性。随… |
| [wiki/sim.md](wiki/sim.md) | SIM模块 | 模块化设计 | 308 | 2 | # SIM模块 ​ ## 布局参考 ​ - SIM卡靠近板边摆放，方便插拔使用； - 靠近主控芯片摆放，尽量缩短信号走线，减少信号衰减和干扰； - 在电源引脚附近放置滤波电容，遵循… |
| [wiki/six-layer-laminated-board.md](wiki/six-layer-laminated-board.md) | 六层板通用叠层参考 | 知识点 | 2755 | 0 | # 六层板通用叠层参考 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ### 叠层的基本原则 ​ 在进行六层板叠层设计时，应遵循以下基本原则： 参考：Er… |
| [wiki/solitary-copper.md](wiki/solitary-copper.md) | (no title) | 知识点 | 2229 | 5 | ## 孤铜的定义与处理 ​ ‌ 在电子工程和PCB（印刷电路板）设计领域，“孤铜”（也称为死铜、浮铜、铜岛）指的是PCB上没有通过过孔或走线连接到任何网络（尤其是地网络）的孤立铜箔… |
| [wiki/stub-lines.md](wiki/stub-lines.md) | 什么是Stub线 | 知识点 | 942 | 5 | # 什么是Stub线 ​ ‌ Stub线‌是指在设计PCB（Printed Circuit Board，印刷电路板）时，信号没有打算经过的路径或多余的线头，通常被称为线头或歪线。这… |
| [wiki/termination-strategy-match-circuit.md](wiki/termination-strategy-match-circuit.md) | 高速PCB设计中端接策略与匹配电路 | 知识点 | 8238 | 0 | # 高速PCB设计中端接策略与匹配电路 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ### 一、为什么需要端接 ​ 在高速数字系统中，当信号在传输线上传… |
| [wiki/through-hole-placement.md](wiki/through-hole-placement.md) | PCB 电源过孔放置 | 知识点 | 420 | 5 | # PCB 电源过孔放置 ​ ‌ 在PCB设计中，常遇到需要在电源线上打过孔切层的情况，此时需要注意过孔的数量/孔径等等对实际负载电流的影响；假设电源线宽20mil，理论是可以承载… |
| [wiki/tombstone-effect.md](wiki/tombstone-effect.md) | PCB设计怎么避免元件出现“立碑现象” | 知识点 | 431 | 5 | # PCB设计怎么避免元件出现“立碑现象” ​ ‌ 立碑现象（也称为“曼哈顿效应”、“墓碑效应”），指表面贴装元器件在回流焊过程中因两端受力失衡导致焊端直立的现象，该现象主要发生于… |
| [wiki/topology.md](wiki/topology.md) | PCB 常用拓扑结构 | 知识点 | 1165 | 6 | # PCB 常用拓扑结构 ​ ‌ 在PCB Layout 设计中，拓扑结构是指在电路板上信号流动的方式。通常，拓扑结构涉及到信号如何从一个组件传输到另一个组件（如：芯片与芯片的连接… |
| [wiki/two-layer-board-impedance.md](wiki/two-layer-board-impedance.md) | 两层板如何控制阻抗 | 知识点 | 707 | 3 | # 两层板如何控制阻抗 ​ 在 PCB 设计当中，两层板控阻抗是一个具有难度的问题，因为和多层板去相比，两层板没有一个专门的参考平面层构成地返回路径，那么两层板应该如何去控制阻抗？… |
| [wiki/two-layer-board-specification.md](wiki/two-layer-board-specification.md) | 两层板设计规范 | 知识点 | 895 | 5 | # 两层板设计规范 ​ ## 一、两层板设计难点 ​ - 对于两层板的设计，两层板的设计难点在于没有完整的GND参考平面和没完整的电源平面，对于电源和地的处理，在两层板当中尤为重要… |
| [wiki/usb-interface.md](wiki/usb-interface.md) | USB 接口 | 模块化设计 | 621 | 2 | # USB 接口 ​ ## 布局参考 ​ - USB接口应该靠近板边或按照结构定位摆放，方便插拔； - USB输入接口和输出接口分开放置，便于分区和使用； - 端接匹配电阻、ESD… |
| [wiki/via-cover-oil.md](wiki/via-cover-oil.md) | PCB设计过孔盖油和开窗 | 知识点 | 732 | 5 | # PCB设计过孔盖油和开窗 ​ ‌ ‌过孔盖油和过孔开窗是PCB制造过程中，两种不同的过孔处理工艺，主要区别在于是否覆盖阻焊层（绿油）。 ‌ 过孔盖油 - 定义：用阻焊层覆盖过孔… |
| [wiki/via-hole-effect.md](wiki/via-hole-effect.md) | 高速PCB设计中过孔效应与优化 | 知识点 | 4170 | 5 | # 高速PCB设计中过孔效应与优化 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ### 过孔的等效电路模型 ​ 在低频设计中，过孔可视为理想导通。但在高… |
| [wiki/via-in-pad.md](wiki/via-in-pad.md) | 盘中孔的定义与说明 | 知识点 | 3041 | 5 | # 盘中孔的定义与说明 ​ ‌ 盘中孔（via-in-pad）顾名思义是指直接在元件（通常是表面贴装元件，如BGA、QFN、LGA等）的焊盘上钻出并金属化的导通孔，这是一种在现代高… |
| [wiki/vol-creepage-clearance.md](wiki/vol-creepage-clearance.md) | PCB设计中电压的安全规范 | 知识点 | 2761 | 0 | # PCB设计中电压的安全规范 ​ 注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。 ## 电气间隙（Clearance） ​ ‌ 电气间隙是指在两个导电零部件之… |

## 源文件 URL

- 3w-20h: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/3w-20h.html
- antenna: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/antenna.html
- audio: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/audio.html
- balanced-copper: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/balanced-copper.html
- cap-affect-filter: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/cap-affect-filter.html
- cap-via-fan-out: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/cap-via-fan-out.html
- characteristic-impedance: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/characteristic-impedance.html
- common-res-and-cap: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/common-res-and-cap.html
- copper: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/copper.html
- crosstalk-analyis-and-suppression: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/crosstalk-analyis-and-suppression.html
- crystal-oscillator-circuit: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/crystal-oscillator-circuit.html
- dc-dc-moduler: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/dc-dc-moduler.html
- dense-via-arrangement: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/dense-via-arrangement.html
- difference-pairs: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/difference-pairs.html
- differentiate-sign-speed: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/differentiate-sign-speed.html
- edp: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/edp.html
- electricity&wire: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/electricity&wire.html
- emmc: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/emmc.html
- ethernet: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/ethernet.html
- false-laminated-structure: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/false-laminated-structure.html
- four-layer-board-layout: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/four-layer-board-layout.html
- fpc-parameter-introduction: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/fpc-parameter-introduction.html
- gnd-via: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/gnd-via.html
- hdmi: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/hdmi.html
- high-speed-pcb-design: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/high-speed-pcb-design.html
- homometic-regulation: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/homometic-regulation.html
- impact-of-through-holes: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/impact-of-through-holes.html
- impedance-calculation: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/impedance-calculation.html
- impedance-matching: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/impedance-matching.html
- laminated-structure: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/laminated-structure.html
- layout-guidance: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/layout-guidance.html
- ldo-moduler: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/ldo-moduler.html
- lpddr4: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/lpddr4.html
- mipi: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/mipi.html
- pcb-adjacent-orthogonal-routing: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-adjacent-orthogonal-routing.html
- pcb-agnd-dgnd: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-agnd-dgnd.html
- pcb-differential-nets: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-differential-nets.html
- pcb-drc: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-drc.html
- pcb-kelvin-connection: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-kelvin-connection.html
- pcb-land-reservation: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-land-reservation.html
- pcb-sch-interactive-design: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-sch-interactive-design.html
- pcb-select-object: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-select-object.html
- pcb-silkscreen: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-silkscreen.html
- pcb-teardrop: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-teardrop.html
- pcb-thermal-pad-via: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-thermal-pad-via.html
- pin-number-silkscreen: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pin-number-silkscreen.html
- positive-negative-film: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/positive-negative-film.html
- power-supply-refrence-plane: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/power-supply-refrence-plane.html
- project-output-files: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/project-output-files.html
- return-current-path: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/return-current-path.html
- rf-sig: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/rf-sig.html
- role-and-consideration-of-copper-pour: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/role-and-consideration-of-copper-pour.html
- routing-guidance: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/routing-guidance.html
- safety-spacing: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/safety-spacing.html
- schematic-guidance: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/schematic-guidance.html
- sd-card: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/sd-card.html
- selection-pcb-board: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/selection-pcb-board.html
- sim: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/sim.html
- six-layer-laminated-board: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/six-layer-laminated-board.html
- solitary-copper: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/solitary-copper.html
- stub-lines: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/stub-lines.html
- termination-strategy-match-circuit: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/termination-strategy-match-circuit.html
- through-hole-placement: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/through-hole-placement.html
- tombstone-effect: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/tombstone-effect.html
- topology: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/topology.html
- two-layer-board-impedance: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/two-layer-board-impedance.html
- two-layer-board-specification: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/two-layer-board-specification.html
- usb-interface: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/usb-interface.html
- via-cover-oil: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/via-cover-oil.html
- via-hole-effect: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/via-hole-effect.html
- via-in-pad: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/via-in-pad.html
- vol-creepage-clearance: https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/vol-creepage-clearance.html

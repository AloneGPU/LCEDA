import type { CustomSkillProfile, CustomSkillRule, EdaProject } from '../types/eda';

export interface WikiGuidanceCard {
  id: string;
  topic: string;
  sourceUrl: string;
  keywords: RegExp;
  summary: string;
  rules: string[];
  fixPrescription: string;
}

/**
 * High-signal engineering rule cards distilled from all 141 technical pages of
 * https://wiki.lceda.cn/zh-hans/design-production/ (including infographic slides).
 */
export const LCEDA_WIKI_GUIDANCE_CARDS: WikiGuidanceCard[] = [
  {
    id: 'wiki-layout-6steps',
    topic: 'PCB 布局六步法与三大典型错误',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/layout-guidance.html',
    keywords: /布局|摆件|摆放|模块|飞线|板框|接口|连接器|layout|placement/i,
    summary: '遵循“模块化分区，先大后小、先难后易”，顺应电源流向与主控扇出，执行高低压/数模/高低频三隔离。',
    rules: [
      '原理图按功能框选执行「设计 -> 布局传递 (Ctrl+Shift+X)」成组提取摆放；嘉立创免费打样板框上限 10cm×10cm，先放四角定位孔并用 3D 预览防干涉。',
      '布局时可在左侧网络列表隐藏 GND 飞线降噪；所有接插件/按键/开关必须靠板边且开口朝外。',
      '三大典型布局错误：① 接口放板内朝向反人类；② 晶振远离芯片或贴板边；③ 去耦电容扎堆放角落未紧贴各电源引脚（必须 ≤3~5mm）。',
    ],
    fixPrescription: '将接插件移至板边、晶振紧贴主控时钟脚内侧、每颗 100nF 去耦电容拆散紧贴对应 VDD 引脚（先大电容后小电容）。',
  },
  {
    id: 'wiki-routing-10errors',
    topic: 'PCB 走线六大要素与十大常见错误',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/routing-guidance.html',
    keywords: /走线|布线|拐角|直角|锐角|泪滴|残桩|断头线|stub|线宽|routing|trace/i,
    summary: '走线短而直、沿焊盘长轴顺向引出，拐弯用 135° 钝角或圆弧，满足“地线 > 电源线 > 信号线”分级。',
    rules: [
      '常规低速板推荐信号线 10mil、电源线 ≥20mil（>1A 按 IPC-2152 核算加宽），电源干路线宽保持一致勿忽粗忽细。',
      '严禁 <90° 锐角（酸角与电荷集中）、严禁一端悬空 Stub 断头线或同网重复闭环走线、空间充裕时勿将多条线紧贴挤在一起（宜 ≥3W）。',
      '电源滤波必须“电流先流过电容焊盘再进芯片引脚”；收尾加泪滴（高速差分/RF 慎用全局泪滴），改线后必按 Shift+B 重建铺铜并跑 DRC。',
    ],
    fixPrescription: '清理锐角与断头 Stub，将直角改为 135° 钝角，电源换层采用垂直电流方向并排多过孔过渡，重铺铜后执行官方 DRC。',
  },
  {
    id: 'wiki-dcdc-ripple',
    topic: '开关电源 (DC-DC) 热环路、FB 避障与带载纹波纠错',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/dc-dc-moduler.html',
    keywords: /dc-?dc|buck|boost|tps54|mp1584|mp23|开关电源|电感|纹波|热环路|sw|lx|fb|反馈/i,
    summary: '缩小高 di/dt 开关环路与 SW 铜皮面积，核对电感 Isat/Irms 双指标及输出电容低 ESR 要求。',
    rules: [
      '输入电容紧贴 VIN 与 GND，电感/续流管紧贴 SW/PH 引脚；输入电容、芯片与输出电容 GND 尽量共处同一块宽厚顶层铜皮并多孔缝合底层地。',
      '功率电感正下方禁止走敏感信号线，电感必须同时满足峰值饱和电流 Isat（含启动/限流上限）与温升电流 Irms。',
      'FB 反馈线用 10~15mil 细信号线从最后一个输出电容后端取样，严禁穿过电感/二极管/大电容底部或被大电流环包围。',
    ],
    fixPrescription: '【error-02 处方】若空载正常、带载纹波暴增：重构同层紧凑功率 GND 铜皮回路，并将高 ESR 普通液态铝电解替换为手册推荐的固态电容/钽电容 + MLCC 组合。',
  },
  {
    id: 'wiki-ldo-transient',
    topic: 'LDO 稳压布局与瞬态大电流拉塌 MCU 重启纠错',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/design-error-solve/error-03.html',
    keywords: /ldo|ams1117|me6211|xc6206|ht7333|稳压|重启|掉压|缓启动|软启动/i,
    summary: 'LDO 呈一字或 L 型摆放，电容按先大后小紧贴管脚且 GND 朝向一致，注意压差功耗发热与瞬态跌落。',
    rules: [
      '电流路径必须“先过大电容 -> 小电容 -> LDO 输入/输出脚”，散热焊盘与 GND 多打过孔导热。',
      '单颗小 LDO 同时给 MCU 与 >100mA 外设供电时，硬开关瞬间容性冲击极易拉塌母线触发 MCU 欠压重启。',
    ],
    fixPrescription: '【error-03 处方】① 独立增加一颗带 EN 脚的外设 LDO 由 GPIO 控制（EN 加 RC 缓启动）；② 或在负载开关前加 22~47µF 储能电容、MCU 旁加 10µF 退耦，并在开关管控制极加 RC 缓启动。',
  },
  {
    id: 'wiki-bjt-mos-gpio',
    topic: '三极管 / MOSFET 驱动与 GPIO 异常发烫纠错',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/design-error-solve/error-01.html',
    keywords: /三极管|bjt|npn|pnp|8050|8550|3904|3906|mos|ao3400|ao3401|gpio.*发热|基极|栅极/i,
    summary: 'BJT 基极严禁无电阻直连推挽 GPIO；3.3V 驱动 MOSFET 必须查低栅压保证 RDS(on) 而非仅看 VGS(th)。',
    rules: [
      'NPN 基极直连 3.3V 推挽 GPIO 会被 B-E 结钳位在 0.7V，使 MCU 内部上管承受 2.6V 压降大电流剧烈发热！必须串 330Ω~1kΩ 限流电阻（按强制饱和 IC/IB=10~20 核算）。',
      'MOSFET 的 VGS(th) 只是微导通阈值，3.3V GPIO 直驱必须选标明 @VGS=2.5V/3.3V 低 RDS(on) 的逻辑电平管，且 G-S 必加下拉/上拉电阻防复位高阻误导通；感性负载必并续流二极管。',
      'PMOS 高边防反接输入 >12~20V 时 G-S 需并稳压管钳位；电池+5V 双电源自动切换 PMOS 需选低 |VGS(th)| 防低压欠驱动发热。',
    ],
    fixPrescription: '【error-01 处方】在 MCU GPIO 与三极管 B 极之间串入 330Ω~1kΩ 电阻，或改用内置偏置电阻数字晶体管（DTC114EKA）/ 逻辑电平 MOSFET（AO3400A + 10kΩ G 极下拉）。',
  },
  {
    id: 'wiki-mlcc-dcbias',
    topic: 'MLCC 直流偏压容值衰减、反谐振与 U 型过孔扇出',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/practical-circuit/cap-dc-bias.html',
    keywords: /电容|mlcc|去耦|退耦|滤波|x5r|x7r|c0g|np0|y5v|偏压|谐振|扇出/i,
    summary: 'X5R/X7R 在满额定电压下有效容值仅剩 30%~55%（封装越小衰减越重），只有 C0G/NP0 无偏压衰减。',
    rules: [
      '电源滤波/去耦 X5R/X7R MLCC 额定耐压应 ≥2× 工作电压（偏压比 ≤50%），按实际偏压下的有效容值核算（如 3.3V 需有效 10µF 宜选 22µF/10V/0805），严禁用 Y5V。',
      '多电容并联去耦应缩小容值级差（如 10µF+1µF+100nF+10nF）抑制反谐振阻抗尖峰；100MHz 高频去耦电容距引脚走线须 ≤3~5mm（极限半径 ≤7.5mm）。',
      '去耦电容过孔扇出优先垂直电容呈“U 字型”紧贴焊盘内侧并列打孔，严禁两端向外拉成“一字型”（回流环路最长）。',
    ],
    fixPrescription: '将低压小封装 MLCC 升额至 ≥2× 工作电压及 0805/1206 封装，把电容移至芯片电源脚 3~5mm 内并改为 U 字型紧凑电源/地过孔扇出。',
  },
  {
    id: 'wiki-xtal-clock',
    topic: '晶振匹配计算、无过孔类差分与包地屏蔽规范',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/crystal-oscillator-circuit.html',
    keywords: /晶振|时钟|crystal|xtal|osc|32\.768|负载电容|不起振|包地/i,
    summary: 'CL1=CL2=2(CL-Cs)，紧靠主控远离板边与热/磁源，类差分零过孔走线并同层净空包地。',
    rules: [
      '无源晶振匹配电容 CL1 = CL2 = 2×(CL - Cs)（Cs 取 3~5pF，如 CL=20pF 选 33pF C0G/NP0）；过驱时 OSC_OUT 串 10~100Ω，难起振并 ≥1MΩ 反馈电阻。',
      '晶振远离板边、连接器、电感与 RF；晶振背面禁放器件，同层下方设禁止铺铜净空区，相邻层保持完整地平面不穿其他信号线。',
      'XI/XO 走线按类差分最短直连且严禁打过孔换层；外围用 GND 铜线紧贴包地并每 50~100mil 打屏蔽地过孔（可将容性耦合噪声降低约 14 倍/23dB）。',
    ],
    fixPrescription: '核对晶振 CL 与 ESR，重算 C0G 匹配电容，删除时钟线上的换层过孔，在晶振本体下设禁止铺铜区并围绕时钟线补齐包地铜线与缝合地孔。',
  },
  {
    id: 'wiki-usb-typec-esd',
    topic: 'USB / Type-C 双 5.1kΩ 识别与高速接口 ESD 防护规范',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/moduler-design/usb-interface.html',
    keywords: /usb|type-?c|cc1|cc2|5\.1k|d\+|d-|dp|dm|esd|tvs|静电/i,
    summary: 'Type-C 受电端 CC1/CC2 必须独立接 5.1kΩ 下拉；USB 差分 90Ω、对内 ±5mil，ESD 零 Stub 紧贴接口。',
    rules: [
      'Type-C Sink 设备 CC1 与 CC2 必须各自独立接一颗 5.1kΩ 下拉电阻到 GND（严禁两脚短接共用一颗电阻，否则 C-to-C 线缆不供电）；未用 SBU 脚标 NC。',
      'USB 差分对控 90Ω 阻抗，对内等长 ≤±5mil，总长 ≤1800mil，换层过孔 ≤2 个且紧邻配对称回流地孔；距板边 ≥90mil、距其他高速/电源线 ≥50mil。',
      '高速接口 ESD 结电容红线：USB2.0 FS <1pF、USB2.0 HS <0.7pF、USB3.0 <0.5pF、HDMI2.0 <0.4pF；拓扑必须“接口 -> ESD（零 Stub，地脚 ≥2 过孔） -> 主控”，注意 TVS 型号电压为 VRWM 而非钳位电压 VC。',
    ],
    fixPrescription: '为 CC1/CC2 补齐独立双 5.1kΩ 下拉电阻，将超低结电容 ESD 移至紧挨接口焊盘直穿走线消除残桩，修正差分对内长度差至 ±5mil 内。',
  },
  {
    id: 'wiki-bus-i2c-spi-logic',
    topic: 'I2C / SPI / UART 通信总线与 74HC 逻辑/按键消抖规范',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/practical-circuit/i2c-bus-introduce.html',
    keywords: /i2c|iic|sda|scl|spi|mosi|miso|sclk|uart|按键|消抖|74hc|逻辑门/i,
    summary: 'I2C 开漏必加上拉（按总线电容与上升时间核算），多从机 SPI 片选加上拉，CMOS 未用门输入严禁悬空。',
    rules: [
      'I2C 上拉边界：Rp,min=(VDD-0.4V)/IOL，Rp,max=tr,max/(0.8473×Cb)（400kHz tr≤300ns，Cb=100pF 时 Rp,max≈3.54kΩ，推荐 2.2kΩ~4.7kΩ）。',
      '多从机 SPI 各 CS 片选建议外置上拉防上电高阻冲突，>10MHz 时钟/数据源端可串 22~100Ω 阻尼；UART 注意 TX↔RX 交叉与电平匹配。',
      '硬件按键消抖勿仅用纯 RC 接普通门（慢边沿停留 VCC/2 易抖动穿通），宜用 RC + 74HC14 施密特触发器（R1=R2=22kΩ, C=1µF, 延迟≈20ms）；74HC 芯片内所有空闲门输入端必须接 VCC 或 GND！',
    ],
    fixPrescription: '补齐 I2C SCL/SDA 2.2kΩ~4.7kΩ 上拉与 SPI CS 上拉，将多门逻辑 IC 空闲输入脚绑定至 GND/VCC。',
  },
  {
    id: 'wiki-highspeed-diff-ddr',
    topic: '高速差分 (网口/HDMI/MIPI/eDP) 与存储 (LPDDR4/eMMC/SD) 规则',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/homometic-regulation.html',
    keywords: /差分|阻抗|等长|蛇形|3w|20h|hdmi|mipi|edp|以太网|rj45|网口|ddr|lpddr|emmc|sd卡|叠层|四层|六层|假八层/i,
    summary: '完整参考平面优先于一切；等长在失长处就近绕（折叠间距 ≥3W），严防过孔墙与六层 1.6mm 假八层成本陷阱。',
    rules: [
      '目标阻抗：RF/SD/eMMC 单端 50Ω；PCIe 85Ω；USB 90Ω；网口/HDMI/MIPI/eDP/LVDS 差分 100Ω±10%（下单勾选 ±10% 阻抗管控并指定板料）。',
      '对内等长：USB/网口 ±5~10mil，HDMI/MIPI/eDP/LPDDR4(CLK/DQS) ≤12mil（MIPI 对间 ≤36mil，eMMC 数据对时钟 ≤120mil，SD 卡 ≤300mil）；注意内外层带状线与微带线有 20% 传播速度差！',
      '以太网 RJ45 与网络变压器底部全层净空禁走线；HDMI CLK 与 D0 间距 ≥5W、数据对间 ≥4W；密集过孔必须两排交错留出过线铜带，严禁一字过孔墙截断回流；高速过孔 Stub <15mil 并配 ≤30mil 对称缝合地孔。',
      '叠层：4 层选 Sig-GND-PWR-Sig（电源内缩地层 ≥1mm/40mil 满足 20H，注意内层 0.5oz 载流打半折）；6 层高速首选 Sig1-GND-Sig2-GND-PWR-Sig4，立项先查嘉立创阻抗神器“方案一”避开夹光板的“假八层”。',
    ],
    fixPrescription: '按嘉立创阻抗神器标准叠构设定线宽线距，在弯折失长处就近做 ≥3W 间距蛇形补差，在换层信号孔旁 30mil 内补对称回流地孔并交错打散过孔墙。',
  },
  {
    id: 'wiki-rf-audio-agnd',
    topic: 'RF 天线净空、Audio 声道隔离、AGND/DGND 与孤铜/平衡铜治理',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/pcb-agnd-dgnd.html',
    keywords: /天线|rf|射频|nfc|线圈|蓝牙|wifi|音频|audio|耳机|mic|agnd|dgnd|模拟地|单点接地|铺铜|孤铜|死铜|平衡铜|开尔文|kelvin|adc/i,
    summary: '天线置板边全层净空+地孔围栏；混合信号优先共享完整连续地平面+严格分区布局，清除孤铜与锐角碎铜。',
    rules: [
      '天线放板边/角落且全铜层净空（NFC 线圈区域同样禁止铺地铜屏蔽磁通），预留 π 型匹配，50Ω 馈线两侧打非严格周期（<λ/10~λ/20）地过孔围栏。',
      'Audio：HP_L/HP_R 非差分线严禁紧挨并行，必须分别独立包地（>10mil），HP_SNS 在耳机座脚单点接地；音频相邻层必为纯地平面（禁邻电源层或高速层）。',
      'AGND/DGND：大多数混合板优先“同一完整连续地平面 + 模拟/数字严格分区（ADC 跨交界）”；若手册强制分割，仅在 ADC 下方单点连接且跨区线绝不跨分割缝（跨电源分割高速线旁放 100nF 桥接电容，禁用 0Ω 电阻）。',
      '孤铜必须删除；大面积平衡铜箔必须接 GND 并按 ≤λ/20（2.4GHz ≤6.25mm）打缝合地孔（RF/高阻模拟区严禁补平衡铜）；毫欧电流采样严格走四线 Kelvin 内侧对称引出；ADC 分压选 ≤1% 电阻且源阻抗不超手册上限。',
    ],
    fixPrescription: '挖空天线/NFC 线圈正下方全部铜皮，删除无网络孤铜并为表层地铜补齐 ≤λ/20 缝合地孔，取消盲目的地平面割裂改为分区布局或 ADC 下单点跨接。',
  },
  {
    id: 'wiki-dfm-tombstone-hv',
    topic: '嘉立创 DFM 量产红线、防立碑、盘中孔与高压爬电安规',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/tombstone-effect.html',
    keywords: /dfm|drc|打样|立碑|墓碑|盘中孔|盖油|开窗|丝印|osp|沉金|喷锡|fpc|高压|220v|市电|爬电|安全间距|v-?cut|拼板/i,
    summary: '常规线宽 ≥6mil、免费打样过孔 >0.3/0.45mm、过孔盖油 -6mil，严防小阻容立碑、非塞孔盘中孔漏锡与高压闪络。',
    rules: [
      '防 SMD 立碑三大铁律：① 0402/0603/0805 两端焊盘严格对称；② 两端出线铜面积对称；③ 铺铜连焊盘必须用发散（十字梅花 Thermal Relief），严禁一端走细线另一端全填充直连大铜皮！',
      '未采用树脂塞孔+电镀盖帽工艺（常规 2/4 层板）时，严禁将过孔直接打在贴片焊盘上（防回流焊漏锡虚焊立碑）；常规过孔设阻焊扩展 ≤-(外径-内径)/2 完全盖油。',
      '位号丝印字高 ≥1.0mm、线宽 ≥0.15mm、不超过 2 个朝向、禁压焊盘与过孔；金手指/按键/半孔板禁用 OSP 必选沉金；彩色丝印必选白油+沉金；FPC 霍尔磁敏区禁用弱磁性钢片补强。',
      'IEC 60664-1（PD2, FR-4）高压最小间隙/爬电距离：≤50V 为 0.2/0.6mm；100V 为 0.6/1.0mm；220V~250V AC 市电至少 1.5mm 间隙 / ≥2.5mm 爬电（初次级加强绝缘 ≥6.4mm + 铣隔离槽 + 铜角圆弧倒角防尖端放电）。',
    ],
    fixPrescription: '将打在 SMD 焊盘上的过孔外移扇出（或升级 6 层沉金树脂塞孔盘中孔），铺铜连接改为十字梅花发散焊盘，移开压焊盘丝印，高压网络拉大间距并开隔离槽。',
  },
  {
    id: 'wiki-jlceda-exam-rubric',
    topic: '嘉立创认证 PCB Layout 初级考试评分细则与 100 分制红线',
    sourceUrl: 'https://wiki.lceda.cn/zh-hans/design-production/pcb-design/layout-guidance.html',
    keywords: /考试|评分|认证|打分|扣分|泪滴|重铺铜|隔离地|iso_gnd|drv8876|电机|过孔上限|uart|丝印高度|arial|rubric|exam/i,
    summary: '100 分制（75 分合格）：0 DRC、100% 布通、零干涉为一票否决红线；信号≥10mil、电源≥25mil、2A 主干≥60mil，单信号网≤2过孔，USB/UART 禁换层。',
    rules: [
      '一票否决（0 分红线）：PCB DRC 必须 0 错误（添加圆弧/线条泪滴后必须立即重建铺铜！）、网络 100% 布通、禁止器件重叠/越板框/轮廓内放件（抬高 OLED 改装配层除外）。',
      '规则与线宽：1oz 线距 6mil、信号 ≥10mil、电源类 PWR_Class 默认 25mil/最小 13.5mil、2A 大电流主路径（如 +9V/电机驱动）≥60mil，过孔最小 12/24mil。',
      '布线与隔离：晶振靠 MCU 禁放板边、禁底层走线并顶层包地；USB（DP/DM/UD+/UD-）与 UART（MCU_TX/RX）顶层直连严禁打孔换层；同信号网络过孔 ≤2 个；GND 与 ISO_GND 分域隔离顶底完整铺铜。',
      '丝印与工艺扣分项（15 分，一处扣 1 分）：Arial 字体 ≥45mil、顶层朝向 ≤2 个方向；严禁直角/锐角、断头线、未从焊盘末端引出、从阻容感两焊盘中间穿过、线宽大于焊盘宽度、非 EP 盘中孔、丝印压焊盘/重叠。',
    ],
    fixPrescription: '对照 100 分评分卡逐项清零：消除直角/锐角与断头线、删除 USB/UART 换层过孔、限制单信号网过孔 ≤2 个、调小超焊盘宽走线、整理丝印 ≥45mil 且 ≤2 方向，加泪滴后必跑重建铺铜并确认 0 DRC。',
  },
];

function makeBuiltinRules(items: Array<Omit<CustomSkillRule, 'id' | 'enabled' | 'source'>>, prefix: string): CustomSkillRule[] {
  return items.map((item, idx) => ({
    ...item,
    id: `${prefix}-r${idx + 1}`,
    enabled: true,
    source: 'builtin',
  }));
}

/**
 * Six official ready-to-activate JLCEDA Wiki Skill Profiles for the Skill Designer & Sub-Agent API.
 */
export const BUILTIN_LCEDA_WIKI_SKILLS: CustomSkillProfile[] = [
  {
    id: 'builtin-wiki-general-codesign',
    name: '嘉立创官方·通用原理图与两/四层板布局走线总纲',
    targetDomain: 'MCU最小系统 / 通用嵌入式板卡全流程规范',
    hardwareBrief:
      '融合嘉立创 Wiki《原理图设计规范》《PCB设计布局指导（六步法）》《PCB设计走线指导（十大错误避坑）》与两层/四层板标准规范。',
    fabConstraints: {
      boardLayers: 2,
      copperOz: 1,
      minTraceMm: 0.15,
      minSpaceMm: 0.15,
      minDrillMm: 0.3,
      preferredPackage: '0603',
      impedanceRules: '两层板底层完整铺 GND（共面包地控阻抗），常规信号 10mil / 电源 ≥20mil',
    },
    boundPartNumbers: [],
    referenceTopologySummary:
      '左输入右输出模块化原理图 -> Ctrl+Shift+X 布局传递 -> 10×10cm 免费打样板框与四角定位孔 -> 先大后小摆件 -> 135°钝角先电容后芯片布线 -> 泪滴 + 去孤铜铺地 + 官方 DRC 0 错误闭环。',
    customRules: makeBuiltinRules(
      [
        {
          category: 'ERC',
          severity: 'warning',
          title: '原理图模块化框图、NC 标识与空闲逻辑门防悬空',
          ruleText:
            '按功能模块加矩形框与标题，去耦电容在原理图中紧靠对应芯片电源管脚；无用脚标 NC，但 74HC 等多门逻辑/多运放空闲输入端必须接确定 VCC 或 GND，严禁悬空自激。',
        },
        {
          category: 'LAYOUT',
          severity: 'error',
          title: '接口靠边、晶振近主控、去耦电容拆散紧贴电源脚 (≤3~5mm)',
          ruleText:
            '所有外部连接器/开关/按键必须置于板边且开口朝外；晶振紧靠主控时钟脚并远离板边；严禁将所有 100nF 去耦电容集中排成一排放在角落。',
        },
        {
          category: 'LAYOUT',
          severity: 'warning',
          title: '“先电容、后芯片”与 U 字型最短回流扇出',
          ruleText:
            '电源走线必须先流经大滤波电容、小去耦电容焊盘后再进入芯片电源引脚；多层板去耦过孔优先呈 U 字型紧贴焊盘内侧并列扇出，避免一字型外拉增大 ESL。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '禁锐角/断头 Stub 与线宽三级梯度 (GND > PWR > SIG)',
          ruleText:
            '全程使用 135° 钝角或圆弧，消除 <90° 酸角与一端浮空的断头线 Stub；常规信号 ≥10mil、电源干路 ≥20mil 且全程宽度一致不缩颈。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '两层板底层地平面完整性与去孤铜缝合',
          ruleText:
            '两层板信号与电源优先在顶层走完，底层仅做极短过孔跳线，保持底层完整连续 GND 参考平面；铺铜关闭“保留孤岛”，顶层地铜按 ≤15mm 间距打缝合地孔。',
        },
        {
          category: 'BOM',
          severity: 'info',
          title: 'E24 标准阻容序列与立创基础库优先',
          ruleText:
            '理论计算的非常规阻容值（如 34pF、105Ω）圆整至 E24 标准值（33pF、100Ω），优先选用立创 SMT 基础库常用封装降低换料费。',
        },
      ],
      'wiki-gen'
    ),
    compiledSkillMd: `# 嘉立创官方·通用原理图与两/四层板布局走线总纲\n\n请严格执行嘉立创 Wiki 布局六步法、走线六大要素与十大常见走线错误避坑准则，详见包内 \`references/lceda-wiki-pcb-layout-and-modules.md\` 与 \`references/lceda-wiki-routing-si-and-stackup.md\`。`,
    createdAt: '嘉立创 Wiki 官方内置',
  },
  {
    id: 'builtin-wiki-power-dcdc-ldo',
    name: '嘉立创官方·电源模块 (DC-DC/LDO) 与大电流采样规范',
    targetDomain: '开关电源 / 多轨稳压 / 电池防反切换 / 电机与功率驱动',
    hardwareBrief:
      '融合嘉立创 Wiki《DC-DC模块》《LDO模块》《MLCC直流偏压特性》《电源过孔放置》《开尔文走线》及 TPS5430 纹波/单 LDO 重启实测纠错案例。',
    fabConstraints: {
      boardLayers: 4,
      copperOz: 1,
      minTraceMm: 0.2,
      minSpaceMm: 0.15,
      minDrillMm: 0.3,
      preferredPackage: '0805',
      impedanceRules: '功率主干实心铜皮填充，内层 0.5oz 电源载流按外层 45% 折算，电源层内缩地层 ≥1mm (20H)',
    },
    boundPartNumbers: ['TPS5430', 'TPS54302', 'AMS1117-3.3', 'INA180', 'TL431'],
    referenceTopologySummary:
      '防反接/双电源防倒灌切换 -> 输入低感旁路 -> 极小 Buck 开关热环路 (VIN-SW-GND) -> 固态/MLCC 降额滤波 -> 独立外设 LDO/软启动 -> 四线 Kelvin 毫欧采样。',
    customRules: makeBuiltinRules(
      [
        {
          category: 'LAYOUT',
          severity: 'error',
          title: 'DC-DC 最小开关热环路与同层完整功率地铜皮 (防带载大纹波)',
          ruleText:
            '输入旁路电容紧贴 VIN/GND，电感与续流管紧贴 SW/PH 脚以缩小高 dv/dt 铜皮；输入电容、IC 与输出电容 GND 必须共处同一块宽厚顶层铜皮并多孔缝合底层地，输出禁用高 ESR 普通液态铝电解充当高频主滤波。',
        },
        {
          category: 'LAYOUT',
          severity: 'error',
          title: 'FB 反馈走线避障与功率电感底部禁布线',
          ruleText:
            'DC-DC 的 FB 反馈线用 10~15mil 信号线从最后一个输出滤波电容后端干净处取样，严禁穿过电感、续流二极管、大电容或芯片散热焊盘下方，电感正下方表层与相邻层禁止穿行敏感信号。',
        },
        {
          category: 'DATASHEET',
          severity: 'error',
          title: '功率电感 Isat / Irms 双重独立校核与 MLCC ≤50% 直流偏压降额',
          ruleText:
            '电感饱和电流 Isat 必须大于最坏峰值电流（含启动与短路限流容差），温升电流 Irms 大于最大有效值电流；X5R/X7R 输出与去耦电容耐压 ≥2× 工作电压并选 0805/1206 封装，按偏压衰减后的有效容值核算环路稳定性。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '大电流电源换层并排过孔阵列与内层 0.5oz 载流折算',
          ruleText:
            '0.3/0.6mm 单过孔载流按 ~1A 计，宽电源线换层严禁沿电流方向单排串联打孔，必须垂直电流方向并排打多孔并用略宽铜皮包裹；多层板内层 0.5oz 载流按外层 1oz 的 40%~50% 打折加宽，0Ω 跨接电阻严禁超封装额定电流（0603≤1A, 0805≤2A）。',
        },
        {
          category: 'LAYOUT',
          severity: 'warning',
          title: '毫欧采样电阻四线开尔文 (Kelvin) 对称差分走线',
          ruleText:
            '电流采样电阻两根细检测线必须从焊盘内侧中心独立引出（避开大电流主铜皮压降区），按等长同宽紧耦合差分对直连采样运放，远离发热功率管。',
        },
        {
          category: 'ERC',
          severity: 'warning',
          title: '大电流外设开关防拉塌 MCU 母线重启与 PMOS 栅压安全',
          ruleText:
            '>125mA 突变外设建议与 MCU 分离独立 LDO（GPIO 控 EN + RC 缓启动）或加 ≥22~47µF 储能与栅极 RC 缓启动；高边 PMOS 防反输入 >12~20V 须加 G-S 稳压管钳位，电池/5V 切换 PMOS 须选低 |VGS(th)| 逻辑管。',
        },
      ],
      'wiki-pwr'
    ),
    compiledSkillMd: `# 嘉立创官方·电源模块 (DC-DC/LDO) 与大电流采样规范\n\n严格遵循嘉立创 Wiki 开关电源热环路、MLCC 直流偏压有效容值核算、并排电源换层过孔与四线开尔文采样规范，详见 \`references/lceda-wiki-schematic-and-selection.md\` 与 \`references/lceda-wiki-pcb-layout-and-modules.md\`。`,
    createdAt: '嘉立创 Wiki 官方内置',
  },
  {
    id: 'builtin-wiki-highspeed-si',
    name: '嘉立创官方·高速接口与存储 SI 规范 (USB/网口/HDMI/MIPI/DDR)',
    targetDomain: '高速数字接口 / Linux SoC 核心板 / 多层受控阻抗板',
    hardwareBrief:
      '融合嘉立创 Wiki 四层/六层叠层指导、阻抗计算神器规则、3W/20H、等长调节、端接策略、过孔 Stub 效应及 USB/以太网/HDMI/MIPI/eDP/LPDDR4/eMMC 模块硬指标。',
    fabConstraints: {
      boardLayers: 4,
      copperOz: 1,
      minTraceMm: 0.102,
      minSpaceMm: 0.102,
      minDrillMm: 0.2,
      preferredPackage: '0402',
      impedanceRules: '单端 50Ω / USB 90Ω / 网口·HDMI·MIPI·eDP 100Ω ±10%（指定板料并附阻抗管控表）',
    },
    boundPartNumbers: [],
    referenceTopologySummary:
      '先选嘉立创阻抗神器“方案一”标准叠层（避开假八层） -> 完整连续 GND 参考层禁跨分割 -> ESD 零 Stub 紧贴连接器 -> 3W/5W 隔离与对称回流地孔 -> 失长处就近蛇形等延时补差。',
    customRules: makeBuiltinRules(
      [
        {
          category: 'DRC',
          severity: 'error',
          title: '受控特征阻抗、完整参考平面与严禁跨分割',
          ruleText:
            'USB 控 90Ω，网口/HDMI/MIPI/eDP/LVDS 控 100Ω±10%，eMMC/SD 单端控 50Ω；阻抗线正下方 ±3h 窗口内参考平面必须实心连续无开槽（跨电源分割处必放 100nF 高频回流桥接电容，禁用 0Ω 电阻），DDR/USB 走线距平面边缘 ≥40~90mil。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '协议级对内/对间等长公差与就近蛇形绕线准则',
          ruleText:
            'USB/网口对内 ≤±5~10mil（USB总长≤1800mil），HDMI/MIPI/eDP/LPDDR4(CLK/DQS) 对内 ≤12mil，MIPI 对间 ≤36mil，eMMC 数据对时钟 ≤120mil，SD 卡 ≤300mil；蛇形线在失长弯折处就近补偿，相邻折叠间距 ≥3W（敏感线 5W），跨内外层须计入 20% 传播速度差。',
        },
        {
          category: 'LAYOUT',
          severity: 'error',
          title: '超低结电容 ESD 零残桩 (Zero-Stub) 直穿拓扑',
          ruleText:
            'ESD 结电容须满足 USB2.0 HS <0.7pF、USB3.0 <0.5pF、HDMI2.0 <0.4pF、HDMI2.1 <0.2pF；必须最优先紧挨接口焊盘摆放，信号走“连接器 -> ESD 焊盘直穿无分支 -> 主控”，ESD 接地脚紧贴打 ≥2 颗过孔直通主地。',
        },
        {
          category: 'LAYOUT',
          severity: 'error',
          title: '以太网变压器底部全层净空与高速串扰间距 (3W~5W)',
          ruleText:
            'RJ45 与网络隔离变压器正下方所有铜层净空禁走任何信号；HDMI CLK 与 D0 间距 ≥5W、数据对间与 eDP 对间 ≥4W、MIPI/网口对间 ≥3W；eMMC_CLK 22Ω 串阻距主控 ≤300mil，DATA_STROBE 0Ω 串阻距颗粒 ≤300mil。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '换层过孔次数上限、对称缝合回流地孔与防“一字过孔墙”',
          ruleText:
            'USB/HDMI/网口差分换层 ≤2 次，MIPI/eDP/eMMC ≤4 次，信号过孔 ≤30mil 中心距内必配对称 GND 回流过孔（>5Gbps 控 Stub <15mil 或背钻）；密集过孔必须两排交错留出过线铜带，严禁一字排开割裂内电层。',
        },
        {
          category: 'BOM',
          severity: 'info',
          title: '六层板优选 S-G-S-G-P-S 叠层并规避 1.6mm“假八层”陷阱',
          ruleText:
            '六层高速板首选 L1(Sig)-L2(GND)-L3(带状线)-L4(GND)-L5(PWR)-L6(Sig)；立项初期必须核对嘉立创阻抗神器常规叠构，避免因 PP 连叠超 3 张被动夹入无铜光板（假八层）导致制板成本暴涨。',
        },
      ],
      'wiki-si'
    ),
    compiledSkillMd: `# 嘉立创官方·高速接口与存储 SI 规范\n\n严格执行嘉立创 Wiki 特征阻抗计算、等长等延时、3W/5W/20H、过孔回流缝合与各高速接口模块规范，详见 \`references/lceda-wiki-pcb-layout-and-modules.md\` 与 \`references/lceda-wiki-routing-si-and-stackup.md\`。`,
    createdAt: '嘉立创 Wiki 官方内置',
  },
  {
    id: 'builtin-wiki-rf-analog-xtal',
    name: '嘉立创官方·射频天线 / 晶振 / 音频与数模混合接地规范',
    targetDomain: 'Wi-Fi/BLE/LoRa/NFC 无线终端 / 音频功放 / 高精度 ADC 采集',
    hardwareBrief:
      '融合嘉立创 Wiki《天线》《RF信号线》《天线区过孔周期》《晶振包地量化分析》《Audio模块》《AGND与DGND到底要不要分开》与《ADC分压选择》。',
    fabConstraints: {
      boardLayers: 2,
      copperOz: 1,
      minTraceMm: 0.15,
      minSpaceMm: 0.15,
      minDrillMm: 0.3,
      preferredPackage: '0603',
      impedanceRules: 'RF 馈线 50Ω ±10% 共面波导（包地间距 ≥2H + <λ/20 地孔围栏），天线/NFC 线圈全层净空',
    },
    boundPartNumbers: [],
    referenceTopologySummary:
      '天线置板边角落全层挖空净空 + π 型匹配 -> 50Ω 零残桩圆弧馈线与非周期地孔围栏 -> 晶振类差分零过孔包地 -> 完整连续地平面下的模拟/数字严格分区与左右声道独立包地。',
    customRules: makeBuiltinRules(
      [
        {
          category: 'LAYOUT',
          severity: 'error',
          title: '天线与 NFC 线圈板边/净空区全铜层严禁铺铜或穿线',
          ruleText:
            'PCB/陶瓷天线必须置于板边或角落并远离 DC-DC/USB/主控，辐射净空区与 13.56MHz NFC 感应线圈区所有层严禁铺铜、放器件或穿走线（严禁补平衡铜）；射频输出端必须预留并按 π 字拓扑紧凑摆放 π 型匹配网络。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '50Ω 射频馈线零残桩与 <λ/20 防周期谐振接地过孔围栏',
          ruleText:
            'RF 走线表层最短圆弧/钝角直连、零 Stub、禁跨邻层地缝；两侧包地铜皮距线边 ≥2H，沿线密集打间距 <λ/10~λ/20（如 2.4GHz ≤6mm）且适当打乱严格周期的 GND 过孔围栏防布拉格带隙泄漏。',
        },
        {
          category: 'LAYOUT',
          severity: 'warning',
          title: '无源晶振 CL1,2=2(CL-Cs) 匹配、同层挖空与无过孔包地',
          ruleText:
            '晶振匹配电容用 C0G/NP0 材质按 2(CL-Cs) 计算；晶振紧贴主控、背面禁放器件、同层设禁止铺铜区，XI/XO 类差分走线严禁打过孔，外围紧贴 GND 包地并每 50~100mil 打地过孔。',
        },
        {
          category: 'LAYOUT',
          severity: 'warning',
          title: 'AGND / DGND 优先共享连续完整地平面 + 严格物理分区',
          ruleText:
            '切勿仅凭网络名盲目切割地平面破坏回流！优先采用同一完整地平面并将模拟电路与数字电路分区布局（ADC 跨交界处，高速数字线禁入模拟区）；仅当手册强制要求分割时，在 ADC 正下方单点连接且跨区信号必须从桥正上方走过。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: 'Audio 耳机左右声道独立包地防串音与纯地相邻参考层',
          ruleText:
            'HP_L 与 HP_R 不是差分线，严禁紧挨并行，必须分别独立包地（线宽 >10mil），HP_SNS 在耳机座脚单点短接地；SPKP/SPKN 按 ≥20mil 差分整组包地；所有音频线相邻层必须为纯 GND 平面（禁邻电源层或 LCD/DRAM 高速层）。',
        },
        {
          category: 'ERC',
          severity: 'info',
          title: 'ADC 分压 ≤1% 精度与最大源阻抗 / 运放容性负载隔离',
          ruleText:
            'ADC 分压采样电阻精度 ≥±1% 且等效源阻抗不超 MCU 采样窗口上限（高阻节点远离时钟/SW 并可并 nF 级采样电容或跟随器）；线性运放勿直接当比较器用，直驱长线/大电容输出须串 10~100Ω 隔离电阻防自激。',
        },
      ],
      'wiki-rf'
    ),
    compiledSkillMd: `# 嘉立创官方·射频天线 / 晶振 / 音频与数模混合接地规范\n\n严格执行嘉立创 Wiki 射频净空与过孔围栏、晶振包地、音频声道隔离及 AGND/DGND 回流控制准则，详见 \`references/lceda-wiki-pcb-layout-and-modules.md\` 与 \`references/lceda-wiki-routing-si-and-stackup.md\`。`,
    createdAt: '嘉立创 Wiki 官方内置',
  },
  {
    id: 'builtin-wiki-jlcpcb-dfm-safety',
    name: '嘉立创官方·量产 DFM / 防立碑 / 盘中孔 / 高压爬电安规包',
    targetDomain: '嘉立创 PCB/FPC 打样与 SMT 贴片量产 / 220V 强弱电安规板',
    hardwareBrief:
      '融合嘉立创 Wiki《PCB生产工艺14道工序》《免费打样》《OSP工艺》《防立碑现象》《盘中孔》《过孔盖油》《位号丝印》《FPC参数》《电压安全规范 IEC 60664-1》与《工程输出文件》。',
    fabConstraints: {
      boardLayers: 2,
      copperOz: 1,
      minTraceMm: 0.15,
      minSpaceMm: 0.15,
      minDrillMm: 0.3,
      preferredPackage: '0603',
      impedanceRules: '免费打样限 ≤10×10cm / 0.8~1.6mm / 1oz / 过孔 >0.3-0.45mm；220V AC 初次级爬电 ≥2.5~6.4mm',
    },
    boundPartNumbers: [],
    referenceTopologySummary:
      '常规 ≥6mil 线宽线距与标准钻头过孔 -> 焊盘十字梅花连接与对称出线防立碑 -> 禁非塞孔盘中孔 -> 过孔盖油 -6mil -> 丝印 ≥1.0/0.15mm 不压焊盘 -> 高压开槽圆角爬电校核 -> 7 步投板总检。',
    customRules: makeBuiltinRules(
      [
        {
          category: 'DRC',
          severity: 'error',
          title: '严禁非树脂塞孔工艺在贴片焊盘上直接打过孔 (防漏锡虚焊立碑)',
          ruleText:
            '常规 2/4 层未选“树脂塞孔+电镀盖帽”盘中孔工艺时，严禁将导通孔直接打在 0402/0603/0805/SOP/QFN 等焊接焊盘上，必须从焊盘外拉短线扇出；盘中孔工艺须满足厚径比 ≤8:1（1.6mm 板孔径 ≥0.2mm）且焊盘 ≥孔径+0.15mm。',
        },
        {
          category: 'LAYOUT',
          severity: 'warning',
          title: '预防 SMD 片式阻容“立碑效应（曼哈顿效应）”三大铁律',
          ruleText:
            '① 两端焊盘尺寸形状严格对称；② 两端引出导线宽度与铜面积尽量对称；③ 铺铜连接 SMD 焊盘必须启用“发散（十字梅花 Thermal Relief）”，严禁一端细线连接而另一端被大铜皮全填充直连吸热！',
        },
        {
          category: 'DRC',
          severity: 'error',
          title: 'IEC 60664-1 高压电气间隙、FR-4 爬电距离与圆角防尖端放电',
          ruleText:
            'PD2 环境下 FR-4 最小间隙/爬电：100V 为 0.6/1.0mm，220~250V AC 市电至少 1.5mm 间隙 / ≥2.5mm 爬电（初次级加强绝缘 ≥6.4mm 并铣 ≥1.5~2mm 隔离槽），400V 为 3.0/5.0mm，600V 为 5.5/8.0mm；高压铜皮拐角必须圆弧倒角消除尖端放电。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '嘉立创免费打样过孔/线宽裕量、板边内缩与过孔盖油规范',
          ruleText:
            '常规走线/间距 ≥6mil（勿贴 3.5~4mil 极限），优先选 0.3/0.6mm (12/24mil) 固定钻头规格（免费打样孔径 >0.3/0.45mm）；铜皮/走线距板边 ≥0.3~0.5mm；过孔阻焊扩展设为 ≤-(外径-内径)/2 实现全盖油。',
        },
        {
          category: 'LAYOUT',
          severity: 'warning',
          title: '位号丝印可读性规范 (字高 ≥1.0mm、线宽 ≥0.15mm、≤2 朝向)',
          ruleText:
            '选用圆润非衬线字体，全板丝印不超过 2 个阅读朝向，严禁压焊盘、阻焊开窗区或骑在过孔上；保留嘉立创客编或序列二维码以便产线分拣。',
        },
        {
          category: 'BOM',
          severity: 'info',
          title: 'OSP / 沉金 / 彩色丝印及 FPC 补强选型红线',
          ruleText:
            '金手指插拔、按键触点、半孔板、金属盲槽严禁选 OSP（必须选沉金 ENIG）；嘉立创彩色丝印必须选“白色阻焊 + 沉金”；FPC 柔性板默认过孔盖油、最小阻焊桥 0.5mm，霍尔/磁敏元件背面禁用弱磁性钢片补强。',
        },
      ],
      'wiki-dfm'
    ),
    compiledSkillMd: `# 嘉立创官方·量产 DFM / 防立碑 / 盘中孔 / 高压爬电安规包\n\n严格执行嘉立创 PCB/FPC 制造工艺参数、防立碑设计、盘中孔规范与 IEC 60664-1 高压爬电安规，详见 \`references/lceda-wiki-dfm-and-error-solving.md\`。`,
    createdAt: '嘉立创 Wiki 官方内置',
  },
  {
    id: 'builtin-wiki-error-troubleshooting',
    name: '嘉立创官方·常见硬件翻车与设计报错纠错专集',
    targetDomain: '硬件 Debug 排障 / 投板前防呆终审 / 开源项目纠错',
    hardwareBrief:
      '汇总嘉立创 Wiki《常见设计错误解决 (error-01~03)》实测翻车案例及全站高频硬件故障（Type-C 不供电、BJT 烧 IO、DC-DC 带载纹波、单 LDO 重启、ESD 失效、孤铜辐射）。',
    fabConstraints: {
      boardLayers: 2,
      copperOz: 1,
      minTraceMm: 0.15,
      minSpaceMm: 0.15,
      minDrillMm: 0.3,
      preferredPackage: '0603',
      impedanceRules: '投板前执行 7 步总检，每次改板/加泪滴/移动走线后必按 Shift+B 重铺铜并重跑官方 DRC',
    },
    boundPartNumbers: [],
    referenceTopologySummary:
      '逐项排查 IO 直驱钳位过流、单路 LDO 瞬态跌落、开关电源地回路割裂与电容高 ESR、Type-C CC 共用电阻、MLCC 偏压容值缩水、ESD 长残桩与悬空孤铜天线。',
    customRules: makeBuiltinRules(
      [
        {
          category: 'ERC',
          severity: 'error',
          title: '[ERR-01] 严禁 NPN/PNP 三极管基极无串联电阻直连推挽 GPIO',
          ruleText:
            'B-E 结会将 3.3V 推挽 GPIO 死死钳位在 ~0.7V 导致 MCU 内部上管承受 2.6V 压降大电流发热；必须在 GPIO 与基极间串入 330Ω~1kΩ 电阻或换用数字晶体管/逻辑电平 MOSFET（G 极加下拉）。',
        },
        {
          category: 'LAYOUT',
          severity: 'error',
          title: '[ERR-02] 严防 DC-DC 空载正常、带载纹波暴增与滤波电容发烫',
          ruleText:
            '核查输入电容、IC GND、输出电容是否共处同一块低感顶层铜皮，严禁用高 ESR 普通液态铝电解替代手册要求的低 ESR 钽电容/固态电容 + MLCC 组合。',
        },
        {
          category: 'ERC',
          severity: 'warning',
          title: '[ERR-03] 严防外设电源硬开启瞬间拉塌单路 LDO 致 MCU 欠压重启',
          ruleText:
            '当受控外设工作/启动电流 ≥100~125mA 时，禁止与核心 MCU 共用输出储能不足的同一小 LDO 无缓冲硬切；应分设外设独立 LDO（GPIO 控 EN）或加 ≥22~47µF 储能电容 + RC 缓启动电路。',
        },
        {
          category: 'ERC',
          severity: 'error',
          title: '[ERR-04] 严禁 Type-C 受电口 CC1/CC2 悬空或短接共用单颗 5.1kΩ',
          ruleText:
            '共用单颗 5.1kΩ 电阻在接入带 E-Marker 的 C-to-C 快充线时会因 Ra 分压识别失败而无 5V 输出；CC1 和 CC2 必须各自独立对 GND 接一颗 5.1kΩ 下拉电阻。',
        },
        {
          category: 'DATASHEET',
          severity: 'warning',
          title: '[ERR-05/07] 严防 MLCC 偏压容值缩水自激与误把 TVS VRWM 当钳位电压 VC',
          ruleText:
            '低压小封装 X5R 在接近满耐压下容值缩水超 60%，必须按 ≥2× 工作电压降额核算有效容值；TVS 型号标称值（如 SMBJ33CA 的 33V）为截止电压 VRWM，大浪涌下真实钳位电压 VC 更高，须确保 VC < 后级芯片 AbsMax 且零 Stub 摆放。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '[ERR-06] 清除孤铜/未接地大面积平衡铜箔与跨分割环路辐射',
          ruleText:
            '长度接近 λ/4（2.4GHz 约 31mm）的悬空铜皮会成为高效辐射/接收天线；必须删除死铜或赋 GND 并按 ≤λ/20 密集打缝合过孔，确保高速信号 ±3h 回流窗口无裂隙。',
        },
      ],
      'wiki-err'
    ),
    compiledSkillMd: `# 嘉立创官方·常见硬件翻车与设计报错纠错专集\n\n覆盖嘉立创 Wiki \`design-error-solve/error-01~03\` 及全站高频实测翻车纠错处方，详见 \`references/lceda-wiki-dfm-and-error-solving.md\`。`,
    createdAt: '嘉立创 Wiki 官方内置',
  },
  {
    id: 'builtin-wiki-exam-rubric',
    name: '嘉立创认证·PCB Layout 初级考试严苛标准（100分制）',
    targetDomain: '嘉立创初级认证 / 隔离电机控制板 / 竞赛与教学评估板',
    hardwareBrief:
      '基于嘉立创 EDA《PCB Layout 工程师（初级）专业技术证书考试说明》提炼：10/25/60mil 分级线宽、12/24mil 过孔、单信号网≤2过孔、USB/UART禁换层、Arial≥45mil 丝印≤2朝向、加泪滴必重建铺铜与 0 DRC 一票否决红线。',
    fabConstraints: {
      boardLayers: 2,
      copperOz: 1,
      minTraceMm: 0.254,
      minSpaceMm: 0.152,
      minDrillMm: 0.305,
      preferredPackage: '0603',
      impedanceRules: '常规信号 10mil、电源 PWR_Class 默认 25mil（局部可缩 13.5mil）、2A 电机/电源主干 ≥60mil；USB/UART 顶层禁换层',
    },
    boundPartNumbers: [],
    referenceTopologySummary:
      '0 DRC + 100% 布通率 + 0 物理干涉为一票否决红线；GND/ISO_GND 分域隔离顶底铺铜；单信号网过孔 ≤2；加泪滴后必重建铺铜。',
    customRules: makeBuiltinRules(
      [
        {
          category: 'DRC',
          severity: 'error',
          title: '[EXAM-VETO] 0 DRC 错误、100% 布通率、加泪滴后必须重建铺铜',
          ruleText: 'PCB DRC 必须 0 错误、0 飞线、0 器件重叠/越界；任何泪滴操作完成后必须执行重建铺铜并复跑 DRC。',
        },
        {
          category: 'DRC',
          severity: 'warning',
          title: '[EXAM-PWR] 分级线宽：信号 ≥10mil、电源 ≥25mil、2A 主干 ≥60mil',
          ruleText: '常规信号线宽 10mil、电源网络类 PWR_Class 默认 25mil（局部可缩 13.5mil），2A 级电源/电机路径必须 ≥60mil 且导线宽度不得大于所连焊盘宽度。',
        },
        {
          category: 'LAYOUT',
          severity: 'error',
          title: '[EXAM-VIA] USB/UART/晶振禁打孔换层，单信号网过孔 ≤2 个',
          ruleText: 'USB_DP/DM/UD+/UD- 与 MCU_TX/RX 必须在顶层连接严禁打孔换层；晶振短直禁底层走线并顶层包地；同信号网络过孔总数 ≤2 个。',
        },
        {
          category: 'LAYOUT',
          severity: 'warning',
          title: '[EXAM-CRAFT] 严禁直角/锐角、断头线、阻容焊盘中穿线、非 EP 盘中孔',
          ruleText: '走线须从焊盘末端引出，杜绝直角/锐角/断头线与非芯片散热焊盘（EP）上的盘中孔；丝印采用 Arial ≥45mil、顶层朝向 ≤2 个方向、严禁压焊盘或重叠。',
        },
      ],
      'wiki-exam'
    ),
    compiledSkillMd: `# 嘉立创认证·PCB Layout 初级考试严苛标准\n\n完整 100 分制评分细则与一票否决红线见 \`references/lceda-exam-rubric.md\`。`,
    createdAt: '嘉立创认证考试标准内置',
  },
];

/**
 * Contextually retrieves the most relevant official JLCEDA Wiki guidance cards
 * based on user prompt keywords AND active EdaProject components/nets.
 */
export function retrieveWikiGuidanceForContext(opts: {
  query?: string;
  project?: EdaProject | null;
  maxItems?: number;
}): WikiGuidanceCard[] {
  const maxItems = opts.maxItems ?? 4;
  const projectTokens: string[] = [];
  if (opts.project) {
    for (const c of opts.project.schematic.components) {
      projectTokens.push(c.designator, c.name, c.value, c.category, c.footprint || '');
      for (const p of c.pins) {
        if (p.net) projectTokens.push(p.net);
        if (p.name) projectTokens.push(p.name);
      }
    }
    if ((opts.project.board.layers ?? 2) >= 4) projectTokens.push('四层 叠层 阻抗 20H');
  }

  const promptText = (opts.query ?? '').trim();
  const fullText = `${promptText} ${projectTokens.slice(0, 160).join(' ')}`;

  const scored = LCEDA_WIKI_GUIDANCE_CARDS.map((card, idx) => {
    let score = 0;
    if (promptText && card.keywords.test(promptText)) score += 10;
    if (fullText && card.keywords.test(fullText)) score += 4;
    // Slight baseline boost for general layout/routing/troubleshooting when doing broad reviews
    if (/审查|检查|review|audit|drc|erc|问题|优化|纠错|绘制|画/i.test(promptText)) {
      if (
        card.id === 'wiki-layout-6steps' ||
        card.id === 'wiki-routing-10errors' ||
        card.id === 'wiki-dfm-tombstone-hv' ||
        card.id === 'wiki-jlceda-exam-rubric'
      ) {
        score += 2;
      }
    }
    return { card, score, idx };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, maxItems)
    .map((s) => s.card);
}

/**
 * Formats retrieved Wiki cards as an authoritative prompt block for LLM orchestration & Skill compilation.
 */
export function formatWikiGuidancePromptBlock(opts: {
  query?: string;
  project?: EdaProject | null;
  maxItems?: number;
}): string {
  const cards = retrieveWikiGuidanceForContext(opts);
  if (cards.length === 0) return '';
  const lines = cards.map(
    (c, i) =>
      `${i + 1}. 【${c.topic}】(${c.sourceUrl})\n` +
      `   - 核心要点：${c.rules.join(' ')}\n` +
      `   - 标准纠错处方：${c.fixPrescription}`
  );
  return `\n\n【嘉立创官方 Wiki 设计规范与纠错参考（已按当前任务/电路拓扑自动检索匹配）】\n${lines.join('\n')}`;
}

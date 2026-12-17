# 高速PCB设计中板材的选择

> 来源：https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/selection-pcb-board.html  
> 分类：知识点  
> 配图：0 张

## 正文

# 高速PCB设计中板材的选择 ​
注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。
在高速PCB设计中，板材的选择直接影响信号完整性、电源完整性和系统可靠性。随着信号速率不断提升（如DDR5、PCIe 5.0/6.0、112G SerDes等），传统的FR-4板材已无法满足低损耗、高稳定性的需求，合理选择板材成为高速设计的关键环节。
### 1 板材的关键参数 ​
选择高速板材时，需要重点关注以下核心参数：
| | 参数 | | 全称 | | 含义 | | 对高速设计的影响 |
| | Dk（介电常数） | | Dielectric Constant (εr) | | 材料储存电能能力的度量 | | 影响阻抗计算、信号传播速度和传输线延迟 |
| Df（损耗因子） | | Dissipation Factor (tanδ) | | 材料损耗电能能力的度量 | | 直接决定高频信号的衰减程度，Df越低损耗越小 |
| Tg（玻璃转化温度） | | Glass Transition Temperature | | 材料从刚性玻璃态转变为柔性橡胶态的温度 | | 影响焊接可靠性和高温下的尺寸稳定性 |
| Td（分解温度） | | Decomposition Temperature | | 材料发生化学分解的温度 | | 决定板材在无铅焊接等高温工艺中的耐受能力 |
| CTE（热膨胀系数） | | Coefficient of Thermal Expansion | | 温度变化时材料尺寸变化率 | | 影响BGA焊盘可靠性和多层板层间对准 |
| 吸水率 | | Moisture Absorption | | 材料吸收水分的百分比 | | 影响高频下的介电性能稳定性和可靠性 |
参考：Howard W. Johnson 在 High Speed Digital Design: A Handbook of Black Magic（Prentice Hall, 1993, ISBN 0-13-395724-1）第4章中详细讨论了介电常数对传输线阻抗和信号传播延迟的影响，以及损耗因子对高频信号衰减的作用。
### 2 常见板材分类及典型参数 ​
根据性能等级，PCB板材可分为以下几类：
| | 类别 | | 典型Dk（@1GHz） | | 典型Df（@1GHz） | | 适用场景 |
| | 标准FR-4（Standard Loss） | | 4.2 ~ 4.6 | | 0.010 ~ 0.020 | | 普通数字电路、低速信号 |
| 中速板材（Mid-loss） | | 3.7 ~ 4.0 | | 0.005 ~ 0.008 | | DDR3/DDR4、千兆以太网 |
| 高速板材（Low-loss） | | 3.3 ~ 3.6 | | 0.002 ~ 0.004 | | DDR5、PCIe 5.0、25G SerDes |
| 超低损耗（Very Low-loss） | | 3.2 ~ 3.5 | | 0.001 ~ 0.002 | | PCIe 6.0、56G/112G SerDes |
| 极低损耗（Ultra Low-loss） | | 2.1 ~ 3.0 | | < 0.001 | | 毫米波、微波、相控阵天线 |
### 3 主流板材厂商 ​
高速PCB板材市场主要由以下厂商供应，各厂商产品线覆盖不同损耗等级，具体型号和参数请参考厂商最新技术文档。
- Rogers Corporation（罗杰斯）：高频/射频领域知名品牌，产品广泛应用于射频、微波和毫米波设计，部分型号可使用标准FR-4工艺加工。
- Panasonic（松下）：MEGTRON系列是高速数字设计领域的主流选择，在网络通信、服务器等高层数板设计中广泛采用。
- 生益科技（SYTECH）：国内主要覆铜板厂商，产品线覆盖标准FR-4至超低损耗等级。
- 联茂电子（ITEQ）：产品线覆盖标准FR-4至高速等级。
- 建滔（Kingboard）：标准FR-4覆铜板主要供应商之一。
### 4 板材选择指南 ​
#### 4.1 按应用场景选型 ​
| | 应用场景 | | 推荐材料等级 |
| | 普通消费电子、低速数字电路 | | 标准FR-4（Standard Loss） |
| DDR3/DDR4、千兆以太网 | | 中速板材（Mid-loss） |
| DDR5 / PCIe 5.0 / 25G SerDes | | 高速板材（Low-loss） |
| PCIe 6.0 / 56G~112G SerDes | | 超低损耗（Very Low-loss） |
| 射频/5G Sub-6GHz | | 高频板材 |
| 毫米波/相控阵天线 | | 极低损耗PTFE基材 |
说明： DDR3/DDR4及千兆以太网等中速信号使用标准FR-4板材也可以工作，但中速板材（Mid-loss）的Dk稳定性更好、介质损耗更低，有利于阻抗控制和信号完整性设计，尤其在走线较长或多层板设计中优势更明显。设计者可根据项目预算和性能要求综合权衡。
#### 4.2 Dk与Df的选择原则 ​
- Dk的选择：Dk越低，信号传播速度越快，传输线延迟越小。但Dk也影响特性阻抗，需根据叠层设计综合考虑。通常高速数字设计选择Dk在3.0~3.6之间的材料。
- Df的选择：Df是高速设计中最关键的参数。Df越低，高频信号衰减越小。对于10GHz以上的信号，建议Df < 0.005；对于25GHz以上的信号，建议Df < 0.002。
参考：Eric Bogatin 在 Signal and Power Integrity – Simplified（Prentice Hall, 第3版, 2017, ISBN 978-0-13-451341-6）中指出，损耗因子（Df）是决定高速信号眼图质量的关键因素，当数据速率超过10Gbps时，板材损耗成为信号完整性的主要限制因素。
#### 4.3 其他选型考量 ​
- Dk稳定性：Dk随频率、温度和湿度的变化幅度。高速设计要求Dk波动小，以保证阻抗一致性。
- 热可靠性：无铅焊接工艺要求Td > 340°C，Tg > 170°C。
- CAF抗性：导电阳极丝（Conductive Anodic Filament）抗性，高层数板尤为重要。
- 加工兼容性：部分高频材料（如PTFE基材）需要特殊加工工艺，成本较高。部分高频材料可兼容标准FR-4加工工艺，适合混合叠层设计，具体请咨询板材供应商。
### 5 混压（Hybrid）叠层设计 ​
在实际项目中，为了平衡性能和成本，常采用混压叠层设计——关键高速信号层使用高性能板材，电源层和低速信号层使用标准FR-4。
混压设计要点：
- 阻抗计算：不同材料Dk不同，需分别计算各层阻抗。
- CTE匹配：不同材料的热膨胀系数差异可能导致翘曲和层间分离，需注意材料搭配。
- 成本优化：混压设计可降低成本30%~50%（相比全部使用高速板材）。
- 工艺验证：需与PCB制造商确认混压工艺能力。
参考：IPC-4101E Specification for Base Materials for Rigid and Multilayer Printed Boards（IPC, 2022）是PCB板材选型的权威行业标准，定义了各类板材的性能指标和分类体系（Slash Sheet系统），是板材采购和质量管控的重要依据。
### 6 参考资料 ​
#### 6.1 书籍与行业标准 ​
- Howard W. Johnson, Martin Graham. High Speed Digital Design: A Handbook of Black Magic. Prentice Hall, 1993. ISBN 0-13-395724-1. — 高速数字设计领域的经典著作，涵盖传输线理论、串扰、电源分配及板材对信号完整性的影响。
- Eric Bogatin. Signal and Power Integrity – Simplified. 3rd Edition. Prentice Hall, 2017. ISBN 978-0-13-451341-6. — 信号完整性领域的权威教材，深入讲解损耗因子对高速信号的影响。
- IPC-4101E. Specification for Base Materials for Rigid and Multilayer Printed Boards. IPC, 2022. — PCB板材选型的行业标准，定义了板材分类体系和性能要求（Slash Sheet系统）。详见 IPC官网。
#### 6.2 板材厂商 ​
- Rogers Corporation（罗杰斯） — Rogers官网
- Panasonic（松下） — MEGTRON系列高速板材
- 生益科技（SYTECH） — 国内主要覆铜板厂商
- 联茂电子（ITEQ） — 覆铜板厂商
说明： 本文中各板材的Dk、Df等参数均来源于厂商公开的技术数据手册，由于厂商官网页面可能随时调整，具体参数请以厂商最新发布的datasheet为准。建议通过搜索引擎搜索"厂商名+型号+datasheet"获取最新技术文档，或联系厂商/代理商索取。
注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。

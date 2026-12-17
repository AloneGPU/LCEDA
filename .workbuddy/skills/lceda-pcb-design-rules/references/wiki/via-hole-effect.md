# 高速PCB设计中过孔效应与优化

> 来源：https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/via-hole-effect.html  
> 分类：知识点  
> 配图：5 张

## 正文

# 高速PCB设计中过孔效应与优化 ​
注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。
### 过孔的等效电路模型 ​
在低频设计中，过孔可视为理想导通。但在高速设计中，过孔存在寄生电容和寄生电感，其等效电路为一个 RLC 网络：
信号入 ──── L_via ──── 信号出
│
│
C_via/2 C_via/2
│ │
GND GND1
2
3
4
5
6
其中 Lvia 为过孔寄生电感，Cvia 为过孔寄生电容（对称分布在参考平面两侧）。
参考：Eric Bogatin.《Signal and Power Integrity - Simplified》. 3rd Ed., Prentice Hall, 2017. 第7章——过孔是高速信号路径中最主要的不连续性之一，其寄生参数在 GHz 频段不可忽略。
### 过孔的寄生电容 ​
过孔的寄生电容主要由焊盘（pad）与参考平面之间的间隙电容组成，近似计算公式为：
Cvia=1.41×εr×D1×TD2−D1其中：
- εr：PCB 介质的相对介电常数（FR4 约 4.2–4.5）
- D1：过孔焊盘直径（mil）
- D2：参考平面上反焊盘（anti-pad）直径（mil）
- T：PCB 板厚（mil），即过孔长度
典型值： 常规 0.3 mm 过孔的寄生电容约 0.3–0.8 pF。
影响：
- 寄生电容使信号上升沿变缓，降低信号带宽；
- 一个 0.5 pF 的过孔电容可使 10 Gbps 信号的眼图张开度降低约 10%–15%。
参考：Howard W. Johnson, Martin Graham.《High Speed Digital Design: A Handbook of Black Magic》. Prentice Hall, 1993. 第4章——过孔的寄生电容对高速信号的上升时间有直接影响。
降低寄生电容的方法：
| | 方法 | | 原理 |
| | 增大反焊盘（anti-pad）尺寸 | | 增大 D2，减小焊盘与平面间电容 |
| 减小焊盘直径 | | 减小 D1，减小与平面的耦合面积 |
| 使用更薄的板材 | | 减小 T，缩短过孔长度 |
### 过孔的寄生电感 ​
过孔的寄生电感主要由过孔的柱状导体贡献，近似计算公式为：
Lvia=5.08×h×[ln⁡(4hd)+1]其中：
- h：过孔长度（in），即 PCB 板厚
- d：过孔钻孔直径（in）
- Lvia 单位为 nH
典型值： 1.6 mm（63 mil）板厚、0.3 mm 钻孔的过孔，寄生电感约 1.0–1.5 nH。
影响：
- 在自谐振频率以下，过孔呈感性，阻抗随频率升高而增大；
- 过孔电感与信号走线的特性阻抗不匹配，导致信号反射；
- 在 10 GHz 频段，1 nH 的电感阻抗约为 63 Ω，已远大于 50 Ω 的系统阻抗。
参考：Eric Bogatin.《Signal and Power Integrity - Simplified》. 3rd Ed., Prentice Hall, 2017. 第7章——过孔电感是导致高速信号反射和损耗的主要因素。
降低寄生电感的方法：
| | 方法 | | 原理 |
| | 使用更小的过孔 | | 缩短 h、减小 d，降低电感 |
| 过孔旁放置地过孔（via stitching） | | 提供低感回流路径，降低等效回路电感 |
| 减少换层次数 | | 每个过孔引入一次不连续，减少换层即减少不连续 |
### 过孔 Stub 效应 ​
当信号通过过孔从一层换到另一层时，过孔中未使用的部分形成Stub（残桩）。Stub 像一段末端开路的传输线，在特定频率处产生谐振，导致严重的信号衰减。
L1 ──信号入──┐
│ ← 有用部分（信号经过）
L3 ──信号出──┤
│
│ ← Stub（残桩，信号不经过但产生谐振）
│
L6 ──────────┘1
2
3
4
5
6
7
Stub 谐振频率：
fstub=c4×Lstub×εr其中 Lstub 为 stub 长度，c 为光速。
举例： 若 stub 长度为 2 mm（约 80 mil），FR4 介质（εr≈4.2），则：
fstub=3×10114×2×4.2≈18.3GHz在该频率附近，信号衰减急剧增加。
参考：Howard W. Johnson, Martin Graham.《High Speed Digital Design: A Handbook of Black Magic》. Prentice Hall, 1993. 第4章——过孔 stub 在高速设计中等效为一段开路短截线，会在谐振频率处造成严重衰减。
抑制 Stub 效应的方法：
| | 方法 | | 说明 | | 适用场景 |
| | 背钻（Back Drilling） | | 从未使用层方向钻掉 stub 部分铜柱，消除残桩 | | 最常用，适用于 >5 Gbps 的高速信号 |
| 使用盲孔/埋孔 | | 盲孔仅穿透部分层，天然无 stub | | HDI 板，成本较高 |
| 信号换层靠近板底 | | 让 stub 尽量短，提高谐振频率 | | 简单但效果有限 |
### 过孔处的阻抗不连续 ​
信号经过过孔时，由于寄生电容和电感的存在，阻抗会发生突变：
| | 频率范围 | | 阻抗变化 | | 原因 |
| | 低频（<1 GHz） | | 阻抗略低于 50 Ω | | 寄生电容主导，呈容性 |
| 中频（1–5 GHz） | | 阻抗接近 50 Ω | | 容性与感性部分抵消 |
| 高频（>5 GHz） | | 阻抗高于 50 Ω | | 寄生电感主导，呈感性 |
阻抗不连续导致信号反射，反射系数为：
Γ=Zvia−Z0Zvia+Z0其中 Zvia 为过孔的等效阻抗，Z0 为走线特性阻抗。
参考：Eric Bogatin.《Signal and Power Integrity - Simplified》. 3rd Ed., Prentice Hall, 2017. 第7章——过孔处的阻抗不连续是信号完整性分析中必须考虑的因素。
### 优化设计建议 ​
#### 一、减少过孔数量 ​
| | 原则 | | 说明 |
| | 高速信号尽量在单层走完 | | 避免换层，消除过孔不连续 |
| 必须换层时，选择相邻层 | | stub 最短，影响最小 |
| 差分对换层时，两个过孔紧邻对称 | | 保持差分对的一致性 |
#### 二、优化过孔结构 ​
| | 措施 | | 效果 |
| | 使用小尺寸过孔（0.2–0.25 mm 钻孔） | | 降低寄生电容和电感 |
| 增大反焊盘尺寸 | | 降低寄生电容 |
| 过孔焊盘使用 teardrop（泪滴） | | 改善走线与焊盘的阻抗过渡 |
#### 三、回流路径优化 ​
| | 措施 | | 说明 |
| | 高速信号过孔旁紧邻放置 GND 过孔 | | 为回流电流提供低阻抗路径，降低回路电感 |
| 信号换层处的参考平面两侧放置 GND 过孔缝合 | | 回流路径在参考平面间的切换需要低感通道 |
参考：Henry W. Ott.《Electromagnetic Compatibility Engineering》. Wiley, 2009. 第4章——过孔处的回流路径连续性是控制 EMI 的关键因素。
#### 四、高速信号过孔的 GND 过孔缝合示意 ​
GND过孔 信号过孔 GND过孔
○ ● ○ ← L1
│ │ │
○ │ ○ ← L2 (GND参考平面)
│ │ │
○ ● ○ ← L31
2
3
4
5
6
信号过孔两侧各放置一个 GND 过孔，间距尽量近（≤0.5 mm），形成"信号-GND-GND"的过孔组合。此结构可将回路电感降低 50% 以上。
### 不同速率场景下的过孔设计参考 ​
| | 信号速率 | | 过孔要求 | | 推荐措施 |
| | <1 Gbps | | 常规过孔即可 | | 标准工艺，无需特殊处理 |
| 1–5 Gbps | | 关注 stub 长度 | | 背钻或盲孔，GND 过孔缝合 |
| 5–10 Gbps | | 严格控制寄生参数 | | 背钻必须，小过孔，反焊盘优化 |
| >10 Gbps | | 过孔建模与仿真 | | 3D 全波仿真，精确提取 S 参数，背钻 + 盲孔结合 |
参考：Eric Bogatin.《Signal and Power Integrity - Simplified》. 3rd Ed., Prentice Hall, 2017. 第7章——随着数据速率提升，过孔从"可以忽略"变为"必须建模"，10 Gbps 以上设计必须对过孔进行精确的电磁仿真。
### 总结 ​
| | 过孔效应 | | 影响 | | 优化方向 |
| | 寄生电容 | | 上升沿变缓，带宽降低 | | 增大反焊盘，减小焊盘，薄板 |
| 寄生电感 | | 阻抗不匹配，信号反射 | | 小过孔，GND 过孔缝合 |
| Stub 谐振 | | 特定频率严重衰减 | | 背钻，盲孔 |
| 阻抗不连续 | | 信号反射 | | 泪滴过渡，减少换层 |
| 回流路径断裂 | | EMI 增大，信号质量下降 | | GND 过孔缝合，参考平面连续 |
参考：Howard W. Johnson, Martin Graham.《High Speed Digital Design: A Handbook of Black Magic》. Prentice Hall, 1993. 第4章；Eric Bogatin.《Signal and Power Integrity - Simplified》. 3rd Ed., Prentice Hall, 2017. 第7章。
注：本内容有AI辅助参与，若有错误，请联系技术支持反馈指正，谢谢。

## 配图（可按需下载查看）

- `/storage/images/zh-hans/design-production/pcb-design/knowledge-point/via-hole-effect/via-hole-effect_20260617_141101.png`
- `/storage/images/zh-hans/design-production/pcb-design/knowledge-point/via-hole-effect/via-hole-effect_20260617_141211.png`
- `/storage/images/zh-hans/design-production/pcb-design/knowledge-point/via-hole-effect/via-hole-effect_20260617_141250.png`
- `/storage/images/zh-hans/design-production/pcb-design/knowledge-point/via-hole-effect/via-hole-effect_20260617_141432.png`
- `/storage/images/zh-hans/design-production/pcb-design/knowledge-point/via-hole-effect/via-hole-effect_20260617_141528.png`

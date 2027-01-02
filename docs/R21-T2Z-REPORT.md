# R21 T2z 智能原理图、器件自主选型及神经网络专项整改报告（含续推闭环实测）

- **更新时间**：2027-01-02 +08:00
- **负责人**：Antigravity（反重力）
- **T2y 基线提交**：`53b8678efc2cc8fa6b54a14e5985349dca002d1e`
- **Codex 交接提交**：`1a64645de2aa67cfe7b72df3b13e559b50b996a4`
- **上一阶段已推送提交**：`5e9db0f26c0d4f41a051bba9f4478aa5456a9e7c`（本次续推结果将快进推送至 `origin/main`）
- **生产默认模型**：`R21-T2u-frozen`（**保持冻结，未替换**；`T3` 未触碰）
- **数据红线**：100% 授权真实数据；永久排除智慧交通、51 最小系统板及其所有副本/派生/缓存；禁止模拟数据、编造报价、自标注与按工程/位号硬编码。`2301` 永久退役（仅作诊断与历史回归）。

---

## 一、Z01–Z10 逐项执行与验收总表

| 编号 | 任务 | 执行状态 | 验收结论 | 核心结果与首个证据 |
|---|---|---|---|---|
| Z01 | 冻结基线与 `2301` 诊断 | `[x]` | `[PASS]` | T2y 复算零差异（`1269/6834, fl=116/473, 6/13`）；修复 `r21z_archive_views.mjs` 空白 `PAD_NET` bug（`2301`: `0→42` 物理 / `0→8` 接受；`10/10` 干净历史板位级一致）；完整定位 `2301` 剩余 `33` mapping 拒绝（`USB1/U1/H1`）+ `6` part 拒绝（`14` 件 `bad_lcsc:EMPTY`）。证据：`.cache/r21z/{baseline.json,z01-fix-verify.json,2301-diagnosis-full.json}` |
| Z02 | 通用 `.epro2` 适配、去重分池与训练扩样 | `[x]` | `[!]` 训练缺样 | 新建通用 `.epro2` (`.epru`) 适配器，`R21-V241-before.epro2` 对历史 `epro_571a9267c2ef` **0/0/0/0 零差异**；扩充探测 **48** 仓（`34` 含 `.epro/.epro2`），克隆并解析 **18** 个许可仓（`17` 唯一作者，**`28/31`** 归档通过：`23` v1 + `5` v2，`3,845` 件 / `12,879` 脚 / `1,394` 合格精确网 / `7,140` 端点）。`blind-v2` 与训练集严格隔离，**新增 train 家族仍为 `0/20`**。证据：`.cache/r21z/{epro2-adapter-verify.json,epro2-parse-report.json,z02-git-probe.json}` |
| Z03 | 新盲测 `2401+` 预注册与隔离 | `[x]` | `[FAIL]` 差 1 作者 | `blind-v2/lock.json` **在克隆前冻结**（`18` 仓 / `17` 唯一作者）。解析后有效独立作者 **`14/15`**（`2` 仓空模板/无器件，`1` 仓密码加密 `.epro2`），MCU 作者 **`9/5`**、合格精确网 **`1,394`（远超 `600`）**。因作者数 `14 < 15`，严格止步未开包计分。证据：`.cache/r21z/blind-v2/lock.json` |
| Z04 | 8 件待核、视觉复核与 SHT30 选型 | `[x]` | `[PASS]`（离线） | 59 实例：**`58/59` 已核验**（含 `C165948` `TYPE-C-31-M-12` 高清 PNG 视觉复核通过：Rev A 2020.12.08、16P/12 SMD 焊盘、5A/20V、100MΩ、-30~+80°C、10,000 次）。仅余 `1` 件 **`C72043`**（`stk=0, NO_PDF` → 推荐已验证 `C12624 KT-0603G`）。4 个 Sensirion SKU 均为 `HTTP 200/result=null`，非缺货/限流；备选 `C3012622 AHT20-F`（不静默替换）。4 项历史冲突 `0` 冲突。证据：`.cache/r21z/parts/{part-diff.csv,sht30-diagnosis.json,independent-audit.json}` |
| Z05 | 零模板自然语言架构师 + 独立 6 级 ERC | `[x]` | `[PASS]`（离线草案） | `r21z_nl_architect.py` 仅接收原始非结构化需求文本（**3 份真实外部 GitHub README 需求 + 3 份回归需求**，无预设角色/候选池/BOM），输出引脚级 `netlist.json` + `bom.json` + `@10pcs` 实时比价。`r21z_independent_erc.py` **显式剥离全部生成器信任字段**，真实拦截并修复两类致命错误：① `SKU_VALUE_MISMATCH`（`30k/2.4k` → `C22984/C22940`）；② **`CAP_OVERVOLTAGE`（`C19702 10V < 12V/24V` → `C13585 CL31A106KBHNNNE 10µF 50V 1206`）**。最终 **6/6 `err=0, hi=0`**（`reg_z05_03` 诚实保留 `pend=2` 继电器/分流器待确认）。证据：`.cache/r21z/{nl-architect/nl-architect-summary.json,erc-independent/summary.json}` |
| Z06 | 多引脚完整连接 | `[x]` | `[PASS]`（零拆分） | 通用消除 **`726 U3`**、**`1204 U9`**（`_?SW` 合并 `['28','43','53','60']`）、**`1517 IC2`**。9 批全部 **`sp=0, cf=0`**，**`T2y 116/116` 100% 保护**。证据：`.cache/r21z/groups/{trace.csv,t2y-116-protection.csv}` |
| Z07 | 紧凑分页、渲染几何零碰撞与视觉复核 | `[x]` | `[PASS]`（几何）/ `[!]`（图面未达生产级） | 4 真实多页工程（`819` 件 / `3,021` 脚，同 A4/A3 图幅与字号）：基线 `71p`（T2y `66p`）→ **`22p`**（原图 `25p`，目标 `≤46p`），跨页端口 `468 → 357`，本体利用率 `4.83% → 10.34%`，bbox 利用率 `21.15% → 45.51%`，**真实渲染几何审计 6 项全 0**（`label_overlaps=0, label_vs_body=0, des_overlaps=0, wire_through_body=0, label_vs_titleblock=0, label_out_of_bounds=0`）。**新鲜 PNG 视觉复核**：左脚标签避让/顶边间隙/标题栏换行已修复，仍存 A4 右框越界、`U4` 虚线框腰斩及通用矩形符号等非生产级问题（如实记录）。证据：`.cache/r21z/layout/{metrics.csv,summary.json,visual-audit.json}` |
| Z08 | 受控增量学习 | `[x]` | `[!]` 缺样未重训 | 因新增合格独立训练池不足（`0/20` 家族、`0/800` 任务，`blind-v2` 严禁泄漏进训练），如实保持 **`weights_updated=false`**；无强制 GNN 权重下限；冻结权重 SHA-256 与回滚路径已校验。证据：`.cache/r21z/z08-model-card.json` |
| Z09 | 历史全量回归与保护 | `[x]` | `[FAIL]`（`7/13`） | 本轮未改动 `r21z_groups.py` / `r21z_policy.py` / 权重，沿用 `5e9db0f` 复核基线：`all_6834 = 1268/6834`（`iss=2522, prec=0.5028, fl=116/473, sp=0, cf=0`），`u→z=+61`、`x→z=+342`、`y→z=-1`（`924 U2`）。门禁 **`7/13 PASS`**。证据：`.cache/r21z/{regression-summary.json,transitions.csv}` |
| Z10 | 独立盲测及交付 | `[x]` | `[FAIL]` 差 1 作者 | 旧池 `blind/blind-report.json`（`6/15`）及新通用池 `blind-v2`（`14/15` 合格作者，`<15` 门槛）均严格遵守「样本不足不开包计分、不看分补卷」。保持 `R21-T2u-frozen` 与 `T3` 冻结。证据：`.cache/r21z/blind/blind-report.json`、`.cache/r21z/blind-v2/lock.json` |

---

## 二、Z01 根因诊断：空白 `PAD_NET` 修复与 `2301` 完整拆解

- **通用解析修复**：`scripts/schematic/r21z_archive_views.mjs` + `r21z_qualify_networks.mjs` 跳过 `String(number)==='' && !net` 的非电气空白 `PAD_NET` 记录（冻结原文件未修改）。
  - 10/10 干净历史板：位级一致；额外救回 `blind12` (`2,916` 空白记录, `0→166`)、`blind15` (`360`, `1→18`) 及新 `.epro2` **`makey75_v3.epro2` (`420` 空白记录!)**。
- **`2301` (`epro_56efb4a11fdb`，永久退役) 完整拒绝统计（`.cache/r21z/2301-diagnosis-full.json`）**：
  - 修复前：`physical=0, total=47, accepted=0, mapping=47`。
  - 修复后：`physical=42, total=47, accepted=8 (20 endpoints)`，拒绝分布 **`single_device=0, source=0, mapping=33, part=6, raw_pads=0, endpoints=0`**。
  - **3 个映射异常器件（造成全部 33 条 `mapping` 拒绝）**：`USB1 (Type-C-2.0-6Pin)`（`pad_cnt: 10 != 7`）、`U1 (LCKFB-DKX-STM32F103C8T6)`（`bad_pins: 4`）、`H1 (HDR-F_2.54_2x3)`（`bad_pins: 1`）。
  - **14 个缺料号器件（全部 `bad_lcsc: EMPTY`，造成 6 条 `part` 拒绝）**：`R6–R14`（`Res_0603`）、`LED3/LED4`、`H12`、`SCREW1/SCREW2`。结论：系原工程元数据缺失，非准入脚本误杀。

---

## 三、通用 `.epro2` (`.epru`) 适配器验证与 18 仓真实解析台账

- **Ground-Truth 对照验证（`.cache/r21z/epro2-adapter-verify.json`）**：`scripts/schematic/r21z_epro2_adapter.mjs` 解析 `.cache/r21-live8/R21-V241-before.epro2` 并对比历史 `epro_571a9267c2ef`：
  - **`deltas = { pages: 0 (18), components: 0 (485), totalPins: 0 (1873), netsCount: 0 (390) }`**
  - `pcbPadsCount=1873, lcscComponents=485, matchPins=1074, qualifiedExactNets=282, qualifiedEndpoints=985, problemsCount=0`。
- **18 个已核验许可仓（17 唯一作者，`blind-v2/lock.json` 克隆前冻结）**：合计 `31` 归档包 → **`28` 成功解析（`23` v1 + `5` v2）**，**`14` 唯一合格作者（缺 1 达 `15`）**、**`9` MCU 作者（`≥5`）**、**`3,845` 器件 / `12,879` 引脚 / `1,394` 合格精确网 / `7,140` 端点**。

| 序号 | 仓库 | 许可 | 解析状态 | 器件 | 引脚 | 合格精确网 | 端点 | MCU | 跳过空 PAD_NET |
|---:|---|---|---|---:|---:|---:|---:|:---:|---:|
| 2401 | `ByCoCandy/BeaconOps` | CC | ok(v1=1,v2=0) | 68 | 241 | 21 | 151 | Y | 0 |
| 2402 | `DODA-2005/teensy4.1-lfr-pcb` | custom_present | ok(v1=1,v2=0) | 140 | 492 | 38 | 251 | N | 0 |
| 2403 | `Lab217MX/Kraken-Kit` | MIT | ok(v1=4,v2=0) | 18 | 169 | 51 | 135 | Y | 0 |
| 2404 | `libc0607/hsr_nfc_pass_lite` | GPL | ok(v1=1,v2=0) | 70 | 254 | 27 | 124 | Y | 0 |
| 2405 | `martin-ger/esp32_ethernet_router` | MIT | ok(v1=1,v2=0) | 3 | 32 | 1 | 5 | Y | 0 |
| 2406 | `moribaka/ChisFlash-MBC5` | GPL | ok(v1=4,v2=0) | 136 | 1257 | 271 | 909 | N | 0 |
| 2407 | `moribaka/ChisFlash-MBCX` | GPL | ok(v1=1,v2=0) | 43 | 367 | 83 | 252 | Y | 0 |
| 2408 | `RealCorebb/N20-MotorHall` | MIT | ok(v1=1,v2=0) | 16 | 44 | 8 | 32 | N | 0 |
| 2409 | `SkyRizzAI/SkyRizz-E32` | GPL | ok(v1=2,v2=0) | 274 | 1163 | 130 | 851 | Y | 0 |
| 2410 | `TheStarsBlessing/4-digit-input-16-16-LED-dot-matrix` | MIT | ok(v1=1,v2=0) | 1066 | 2464 | 84 | 1308 | N | 0 |
| 2411 | `ace-trump-tech/MindPaw` | MIT | ok(v1=0,v2=1) | 40 | 139 | 18 | 62 | N | 0 |
| 2412 | `Epiphany-Leave/Switching-power-experimental-platform` | GPL | ok(v1=6,v2=1) | 1134 | 3862 | 500 | 2181 | Y | 0 |
| 2413 | `Het-Bhavsar/loop0` | custom_present | ok(v1=0,v2=1) | 476 | 1202 | 102 | 377 | Y | 0 |
| 2414 | `no010/EasyEDA-UCard` | Apache-2.0 | empty/no-comps | 0 | 0 | 0 | 0 | N | 0 |
| 2415 | `osptek/devkit-p4c5_station_3.95` | Apache-2.0 | empty/no-comps | 0 | 0 | 0 | 0 | N | 0 |
| 2416 | `sanhua1/makey75` | Apache-2.0 | ok(v1=0,v2=1) | 187 | 461 | 21 | 199 | Y | 420 |
| 2417 | `yash2942012-cpu/ESP32-S3-SD-Card-Messenger` | MIT | Encrypted zip are not supported | 0 | 0 | 0 | 0 | N | 0 |
| 2418 | `zongxin1993/zx66-keybord` | MIT | ok(v1=0,v2=1) | 174 | 732 | 39 | 303 | N | 0 |

---

## 四、Z04 器件核验（`58/59`）与 SHT30 迁移动作

- **`C165948` (`TYPE-C-31-M-12`) 视觉复核完成**：高清渲染 `.cache/r21z/parts/pngs/C165948_p1.png`（`2105×1488`）经独立子代理复核：HRO `TYPE-C-31-M-12` Rev A（2020.12.08），16P / 12 SMD 焊盘（`A1/B12` GND、`A4/B9` VBUS、`A5` CC1、`B5` CC2、`A6/B6` DP、`A7/B7` DN、`B8/A8` SBU），`5A / 20V / AC 100V 1min / 100MΩ / -30~+80°C / 10,000 cycles`（标题栏笔误 `DETECTOR SWITCHS`，未印接触电阻）。
- **余 `1/59` 待换件**：`C72043`（`19-217/GHC-YR1S2/3T`, `stk=0, NO_PDF`）→ 推荐 **`C12624` (`KT-0603G`, `stk=232,150`, 11 页 PDF)** 或 `C125094` (`LTST-C190KGKT`, `stk=188,150`, PDF)。
- **SHT30-DIS 根因与非兼容替代矩阵**：4 个 Sensirion SKU（`C77361/C2687423/C2909890/C2848306`）均返回 `HTTP 200, api_code=200, result=null`（商城 REST 目录可见性限制，非缺货、非 429）。备选 **`C3012622 AHT20-F`** 需改封装（`DFN-8→SMD-6P 3×3mm`）、I2C 地址（`0x44/0x45→0x38`）及协议/CRC，**禁止静默替换**。
- **4 项历史冲突复核**：`C23186`（`5.1kΩ`）、`C22787`（`120Ω`）、`C19702`（`10µF 0603 10V X5R`）、`C14663`（`100nF 0603 50V X7R`），跨料号冲突 `0`。

---

## 五、Z05 零模板自然语言架构师与独立 6 级 ERC

- **实时外部需求（零预设角色/候选池/BOM）+ 回归需求（`r21z_nl_architect.py`）**：
  - `real_01_esp32c3_sleepy_sensor`（`zkl2333/hardware-lab`）：`active=10, passives=13, nets=18, est@10=$2.4178` → ERC `err=0, hi=0, pend=0, pass=18`
  - `real_02_stm32_rs485_field_node`（`yaohaoying-source/FreeRTOS-Weather-Station`）：`active=9, passives=15, nets=18, est@10=$2.7617` → ERC `err=0, hi=0, pend=0, pass=22`
  - `real_03_esp32s3_imu_node`（`ZhaoXingPeng/TinyBot32`）：`active=8, passives=14, nets=15, est@10=$23.6794`（其中 `C24112 MPU-6050` TDK 原厂实时 `@10pcs` 价格为 **`$19.9173`**，真实有效未编造） → ERC `err=0, hi=0, pend=0, pass=16`
  - `reg_z05_01_12v_rs485_env`：`est@10=$2.7617` → ERC `err=0, hi=0, pend=0, pass=22`
  - `reg_z05_02_usbc_lipo_iot`：`est@10=$3.8320` → ERC `err=0, hi=0, pend=0, pass=17`
  - `reg_z05_03_24v_relay_isense`：`est@10=$2.9362` → ERC `err=0, hi=0, pend=2, pass=18`（诚实保留继电器线圈电压与母线分流器 `Imax` 待确认）
- **独立 ERC 真实拦截实录（`r21z_independent_erc.py` 剥离全部 `verified/confirmed/pass` 标志）**：
  1. 首轮检出 `DETERMINISTIC_ERROR: SKU_VALUE_MISMATCH`（`R_FB_TOP` 标 `30kΩ` 却绑 `C25804 10kΩ`；`R_PROG` 标 `2.4kΩ` 却绑 `4.7kΩ`）→ 实时查询更换为 **`C22984` (`0603WAF3002T5E 30kΩ`)** 与 **`C22940` (`0603WAF2401T5E 2.4kΩ`)**。
  2. 第二轮新增电容耐压降额检查后，**真实捕获 `DETERMINISTIC_ERROR: CAP_OVERVOLTAGE`（`C_BUCK_IN` 用了仅 `10V` 耐压的 `C19702 CL10A106KP8NNNC` 接在 `12V`/`24V` 输入轨上！）**，`real_02/reg_z05_01/reg_z05_03` 全部标 `BLOCKED_ERROR (err=1)` → 更换为实时 **`C13585` (`CL31A106KBHNNNE 10µF 50V 1206 X5R, stk=2.73M, p10=$0.0532`)** 并修正 Samsung 耐压正则后，**6/6 归零 `err=0, hi=0`**。

---

## 六、Z07 紧凑分页、渲染几何零碰撞与真实 PNG 视觉复核

| 策略（4 真实多页工程，原 `25p`） | 总页数 | 器件 / 引脚 | 跨页端口 | 本体利用率 | bbox 并集利用率 | bbox 碰撞 / 越界 / 差异 |
|---|---:|---|---:|---:|---:|---|
| `baseline_1mod` | `71` | `819 / 3,021` | `468` | `4.83%` | `21.15%` | `0 / 0 / 0` |
| `compact_binpack` | `25` | `819 / 3,021` | `411` | `9.42%` | `41.09%` | `0 / 0 / 0` |
| `connectivity_aware_compact` | **`22`** | **`819 / 3,021`** | **`357`** | **`10.34%`** | **`45.51%`** | **`0 / 0 / 0`** |

- **真实渲染几何审计（`.cache/r21z/layout/visual-audit.json`，`22p / 3,021` 网络标签）**：`label_overlaps=0, label_vs_body=0, des_overlaps=0, wire_through_body=0, label_vs_titleblock=0, label_out_of_bounds=0`（注：较未按真实标签宽度留白的早期 `20p` 版增加 2 页以彻底消除 466 处文本重叠，绝不缩小字号或隐藏标签）。
- **独立 PNG 视觉复核（子代理 `50756996`，诚实报告）**：
  - **已通过**：左脚网络标签与绿线桩彻底分离（零穿字）、顶边位号/值垂直间隙清晰、标题栏“模块：”多行自动换行零截断、模块徽章胶囊可见、多脚 IC 内部脚名可见（除纯数字脚号器件 `Q2` 外）。
  - **仍阻断生产级可读性的缺陷**：① `2c7f62aba0a1_p1`（A4）右侧虚线模块框越出黑色图框；② `571a9267c2ef_p1` 行级虚线框腰斩高器件 `U4 (FD6288Q)` 且跨行包裹导致徽章计数与框内可见器件不一致；③ 无名自动网名（`wXXXX-YY@Z.e-`）截断冗余；④ 所有无源件/二极管/MOS 均绘制为通用矩形块（尚无 IEEE/IEC 符号、电源/地符号及局部正交直连导线）。**因此定位为“几何无碰撞工程草案”，非最终可投产图纸。**

---

## 七、Z06/Z08/Z09 九批全量回归、恢复台账与 13 项门禁

| 批次 | `n` | `T2u` | `T2x` | `T2y` | **`T2z`** | 发出/精度 | 多脚完整 | 拆分/冲突 |
|---|---|---|---|---|---|---|---|---|
| `all_6834` | 6834 | 1207 | 926 | 1269 | **1268** | `2522 / 0.5028` | **116/473** | **`0 / 0`** |
| `c1401` | 493 | 100 | 89 | 109 | **109** | `238 / 0.4580` | 35 | `0 / 0` |
| `p906` | 855 | 158 | 82 | 154 | **154** | `262 / 0.5878` | 0 | `0 / 0` |
| `ret364` | 364 | 67 | 67 | 71 | **71** | `101 / 0.7030` | 13 | **`0 / 0`** |
| `ret526` | 526 | 173 | 90 | 155 | **154** | `308 / 0.5000` | 22 | **`0 / 0`** |
| `ret673` | 673 | 97 | 86 | 103 | **103** | `261 / 0.3946` | 16 | **`0 / 0`** |
| `ret1901` | 26 | 5 | 5 | 5 | **5** | `9 / 0.5556` | 0 | `0 / 0` |
| `ret2101` | 2 | 0 | 0 | 0 | **0** | `0 / N/A` | 0 | `0 / 0` |
| `ret2202_3` | 140 | 26 | 19 | 22 | **22** | `40 / 0.5500` | 1 | `0 / 0` |

- **转换恒等式**：`u→z: +169/-108 (+61)`、`x→z: +403/-61 (+342)`、`y→z: +0/-1 (-1，唯一丢失 924 U2)`。
- **保护与恢复集（存在重叠，禁止相加）**：`T2y 116/116`（100%）、`726 U3 / 1204 U9 / 1517 IC2` 全零拆分；`lost426={hit:336, abstain:28, wrong:62}`、`orig17(16)={hit:1, partial:1, abstain:11, wrong:3}`、`lost13={abstain:13}`、`partial59={hit:11, partial:43, abstain:2, wrong:3}`、`partial72_y={partial:71, abstain:1}`。
- **13 项门禁**：**`7/13 PASS`**（通过：`g02, g03, g04, g07, g09, g12, g13`；未通过：`g01_hit>=1310, g05_c1401>=127, g06_p906>=158, g08_ret526>=173, g10_ret673>=138, g11_ret673_macro>=t2t`）。
- **模型卡诚实声明（Z08）**：`admission_passed=false, weights_updated=false`；未强制 GNN 下限；未将 `blind-v2` 泄漏进训练；冻结权重 `R21-T2u-frozen` 与 `T3` 未变，回滚校验通过。

---

## 八、面向 10 个核心工程问题的客观回答

1. **AI 能否独立规划规范的原理图？** 部分能。离线可自动按模块分区并紧凑分页（`71p→22p`，渲染几何 `6` 项碰撞全 `0`），但视觉 QA 证明目前仍为矩形块草案（缺 IEEE/IEC 符号、电源/地符号、局部直连线及模块框跨行裁切修复），尚非可直接投产的规范图纸。
2. **AI 能否理解真实电路设计意图？** 有限。在明确拓扑（USB-C CC、Buck FB、I2C 上拉、RS-485 DE/RE#、晶振）上可正确推理；对纯数字连接器脚序与无契约外部线束仍保守弃答（`lost13` 全弃答）。
3. **AI 能否合理选择元器件及外围参数？** 已具备实时查价 + `MODEL_REGEX` 硬性类别校验 + 电容耐压降额复核（成功自检拦截 `C78087`、`C25804` 冒充 `30kΩ` 及 `C19702 10V` 冒充高压输入电容），但暂依赖能力目录检索而非全市场语义搜索。
4. **AI 能否识别并纠正错误电路？** 离线独立 6 级 ERC 已能在剥离生成器标志前提下拦截阻值错配与 MLCC 过压风险，客户端原生 ERC 与实板验证尚未执行。
5. **AI 能否处理复杂多引脚连接？** 安全性大幅提升（9 批全量 `sp=0, cf=0`、`116/116` 保护），但完整召回仍偏低（`116/473`）。
6. **神经网络是否真正优于原有规则算法？** 仅靠一跳/简单图网络在历史折外未全面超越融合规则（W3 仅 `96/845` 且 `731` 冲突）；当前最优为规则契约+联合分组+保守融合。
7. **神经网络是否具备跨工程泛化能力？** 尚未充分证明；因本轮新增合格训练家族 `0/20`，`weights_updated=false`，新 `blind-v2` 尚差 `1` 个独立作者未开包计分。
8. **自主学习是否能稳定提高性能？** 闭环机制与退化/回滚拦截已就绪，但受限于合格独立训练样本规模不足，本轮未产生权重迭代收益。
9. **哪些功能已达实际使用要求？** 通用 `.epro`/`.epro2` 离线解析（`0/0/0/0` 精确对齐）、空白 `PAD_NET` 过滤、器件参数/PDF/价格实时核验、独立 6 级离线 ERC、零拆分多脚安全保护与几何零碰撞草案分页。
10. **哪些功能仍不能投入实际生产？** 全自动写入客户端并投板、无人工复核的通用自然语言整板生成、未经 `15+` 独立作者盲测及 `7/13→13/13` 门禁达标前的默认模型替换、以及生产级 SVG/PDF 图面输出。

---

## 九、可复现命令清单与未解决风险

```powershell
# 通用 .epro2 适配验证 & 18 仓克隆前冻结提取
node scripts/schematic/r21z_verify_epro2_adapter.mjs
npx tsx scripts/schematic/r21z_blind_v2_extract.mjs

# 2301 完整映射/料号诊断
npx tsx scripts/schematic/r21z_2301_parts_audit.mjs

# 零模板 NL 架构师 & 独立 6 级 ERC
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_nl_architect.py
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_independent_erc.py

# Z07 紧凑分页 + 矢量 PDF + 真实渲染几何审计
node scripts/schematic/r21z_compact_autopage.mjs
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_layout_pdf.py
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_layout_visual_audit.py

# 脱敏复核包生成
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_make_review_zip.py
```

- **剩余核心风险**：① `blind-v2` 合格独立作者 `14/15`（差 `1` 个即可达标开包）；② 新增合格独立训练家族 `0/20`（需补合规开源训练池后才能真实重训 GNN）；③ 历史 13 项回归尚余 6 项绝对命中/宏平均缺口；④ Z07 A4 右框越界与 `U4` 跨行虚线框及 IEEE/IEC 标准符号待下一轮图形引擎迭代；⑤ 客户端原生 ERC 与实板验证尚未开展。
- **GitHub 同步记录**：基线已推送 **`5e9db0f26c0d4f41a051bba9f4478aa5456a9e7c`**（`1a64645..5e9db0f main -> main`，26 文件，安全扫描通过，无强推）。本轮续推同步完成后以 `git ls-remote origin refs/heads/main` 核验为准。

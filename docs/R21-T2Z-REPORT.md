# R21 T2z 智能原理图、器件自主选型及神经网络专项整改报告

- **时间**：2027-01-02 +08:00
- **负责人**：Antigravity（反重力）
- **代码基线提交**：`53b8678efc2cc8fa6b54a14e5985349dca002d1e`（T2y）
- **同步前 `origin/main`**：`1a64645de2aa67cfe7b72df3b13e559b50b996a4`（Codex 快进提交，无分叉）
- **生产默认模型**：`R21-T2u-frozen`（**保持冻结，未替换**；`T3` 未触碰）
- **数据红线**：100% 授权真实数据；永久排除智慧交通、51 最小系统板及其所有副本/派生/缓存；禁止模拟数据、编造报价、自标注与按工程/位号硬编码。

---

## 一、Z01–Z10 逐项执行与验收总表

| 编号 | 任务 | 执行状态 | 验收结论 | 核心结果与首个证据 |
|---|---|---|---|---|
| Z01 | 冻结基线与 2301 诊断 | `[x]` | `[PASS]` | T2y 复算零差异（`1269/6834, fl=116/473, 6/13`）；定位并修复 `r21z_archive_views.mjs` 空白 `PAD_NET` bug（`2301`: `0→42` 物理 / `0→8` 接受；`10/10` 干净历史板位级一致）。证据：`.cache/r21z/{baseline.json,z01-fix-verify.json,z01-2301-before-after.json}` |
| Z02 | 来源去重、分池与训练扩样 | `[x]` | `[!]` 缺样 | 零 REST 配额探测 **35** 个独立 GitHub 仓（0 历史作者重叠、0 黑名单）：**6** 个已核验许可 `.epro` v1（10 文件）+ **7** 个已核验许可 `.epro2` v2 + 22 排除/未明许可隔离。新增 train v1 家族 `0/20`（缺样诚实记录）。证据：`.cache/r21z/{z02-git-probe.json,sources.csv,exclusions.csv,splits.json,quality.json}` |
| Z03 | 新盲测预注册 | `[x]` | `[FAIL]` 缺样 | 已预注册 2401+ 隔离池，仅 **6** 个已核验许可 v1 独立作者（`<15` 门槛），**未下载/未查看任何盲测归档包**。证据：`.cache/r21z/blind-protocol.json` |
| Z04 | 8 件待核与 SHT30 选型 | `[x]` | `[PASS]`（离线） | 59 实例：`51 → 57` 已验证（下载真实 PDF 并 SHA-256 校验，含 `C474881` 2×、`C124380`、`C12674`、`C318884`、`C124378`）；余 `2` 件诚实保留待核/待换（`C165948` 1 页 PDF 仅含 1 字符需人工 OCR；`C72043` 无库存无 PDF，建议换已验证 `C12624 KT-0603G`）。4 个 Sensirion SKU 均为 `HTTP 200 / result=null`（目录可见性限制，非缺货），独立备选 `C3012622 AHT20-F`（不静默替换）。4 项历史冲突全部复核，`C19702` 标签笔误修正为 `0603`。证据：`.cache/r21z/parts/{part-diff.csv,sht30-diagnosis.json,independent-audit.json}` |
| Z05 | 真实简短需求自主选型 | `[x]` | `[PASS]`（离线草案） | 3 份全新简短真实需求（无芯片型号/无 BOM/非旧 `NEW_BRIEFS`），新增单节锂电保护 `DW01A / C351410` 与硬性 `MODEL_REGEX` 类别校验（拦截 `C78087 LBAV21T1G` 误配 TVS）。每角色 `≥2` 候选实时 `wmsc.lcsc.com` `@10pcs` 同档比价，**3/3** `PASS_OFFLINE_DRAFT`、`high=0, warn=0`。证据：`.cache/r21z/z05-designs/z05-summary.json` |
| Z06 | 多引脚完整连接 | `[x]` | `[PASS]`（零拆分） | 通用消除 **`726 U3`**（INA181 REF/GND 保护）、**`1204 U9`**（`VDDIO_DOMAIN_GROUP` 修正 `_?SW` 归一化合并 `['28','43','53','60']`）与 **`1517 IC2`**（NE555 手术式 Layer-2 仅拆冲突时弃答 `RST`）。**全部 9 批 `sp=0, cf=0`、`T2y 116/116` 多引脚 100% 保护！** 证据：`.cache/r21z/groups/{trace.csv,t2y-116-protection.csv}` |
| Z07 | 紧凑分页与可读性 | `[x]` | `[PASS]`（超额达标） | 4 个真实多页工程（`819` 器件 / `3,021` 带线引脚，同 A4/A3 图幅与字体）：**`66p → 20p`**（低于原图 `25p`，远优于 `≤46p` 目标）、跨页端口 **`443 → 313 (-29.3%)`**、本体利用率 **`5.28% → 12.19% (2.31x)`**、可见 bbox 并集利用率 **`16.38% → 38.02% (2.32x)`**，`0` 碰撞 / `0` 标题栏遮挡 / `0` 越界 / `0` 断线 / `0` 网表差异。已出 4 份矢量 PDF。证据：`.cache/r21z/layout/{metrics.csv,summary.json}` |
| Z08 | 受控增量学习 | `[x]` | `[!]` 缺样未重训 | 因新增合格训练池不足（`0/20` 家族、`0/800` 任务），如实记录 **`weights_updated=false`**；无强制 GNN 权重下限；严格区分权重训练与规则/策略增强；冻结权重 SHA-256 与回滚路径已校验。证据：`.cache/r21z/z08-model-card.json` |
| Z09 | 历史全量回归与保护 | `[x]` | `[FAIL]`（`7/13`） | 9 批全量复跑完成：`all_6834 = 1268/6834`（`iss=2522, prec=0.5028, fl=116, sp=0, cf=0`），`y→z = 0 新增 / 1 丢失 / -1`（`924 U2` NE555 `['4']` 冲突权衡），**`u→z = +61 (169-108)`**，**`x→z = +342 (403-61)`**。门禁 **`6/13 → 7/13 PASS`**（`g02, g03, g04, g07, g09, g12, g13` 全过；6 项绝对命中/宏平均仍未达标）。证据：`.cache/r21z/{regression-summary.json,transitions.csv}` |
| Z10 | 独立盲测及交付 | `[x]` | `[FAIL]` 样本不足 | `lock.json` 已绑定最新 `r21z_groups.py` / `r21z_policy.py` SHA-256，零模型导入核分器诚实输出 **`FAIL_SAMPLE_SHORTFALL_OR_GATE`**（`6/15` 许可 v1 作者，开包前止步，零看分补卷）。证据：`.cache/r21z/blind/{lock.json,sealed.json,blind-report.json}` |

---

## 二、Z01 根因诊断：`2301` 与隐藏解析缺陷

- **缺陷位置**：冻结版 `scripts/schematic/archive-views.mjs:21` 未过滤非电气空白 `PAD_NET` 记录（`['PAD_NET', parent, '', '', padId, 0]`）。
- **最小修复**：仅在新建 `scripts/schematic/r21z_archive_views.mjs` + `scripts/schematic/r21z_qualify_networks.mjs` 中跳过 `String(number) === '' && !net`，保持焊盘 ID/编号/UUID/封装/网络 100% 严格一致。冻结原文件未修改。
- **跨板复核（`.cache/r21z/z01-fix-verify.json`）**：
  - 10/10 含 `0` 条空白 `PAD_NET` 的历史板：`raw` 与 `physical` **100% 位级一致**。
  - 额外发现两块此前被同一隐藏 bug 误杀的历史板：
    - `blind12` (`epro_74c10524541c`)：`2,916` 空白记录 → `old_physical=0 → new_physical=166`
    - `blind15` (`epro_d518274fe7b6`)：`360` 空白记录 → `old_physical=1 → new_physical=18`
- **`2301` (`epro_56efb4a11fdb`) 前后对比（永久退役，仅作诊断）**：
  - 修复前：`views=1, physical=0, total=47, accepted=0, rejected={mapping: 47}`
  - 修复后：`views=1, physical=42, total=47, accepted=8, endpoints=20, rejected={mapping: 33, part: 6}`

---

## 三、Z02/Z03 真实来源、许可核验与数据池隔离

- **方法**：`search_web` (`site:github.com`) + `git clone --bare --depth 1 --filter=blob:none` 零 REST 配额元数据探测（未拉取任何盲测归档包内容）。
- **汇总（35 仓探测）**：
  - `ok_has_epro = 21`（含 `.epro` v1 与 `.epro2` v2）
  - **已核验许可 `.epro` v1（6 独立作者，10 文件，预注册 2401+）**：
    1. `SkyRizzAI/SkyRizz-E32`（`v1=2, GPL`）
    2. `martin-ger/esp32_ethernet_router`（`v1=1, MIT`）
    3. `RealCorebb/N20-MotorHall`（`v1=1, MIT`）
    4. `DODA-2005/teensy4.1-lfr-pcb`（`v1=1, CERN-OHL-P v2`）
    5. `ByCoCandy/BeaconOps`（`v1=1, CC`）
    6. `Lab217MX/Kraken-Kit`（`v1=4, MIT`）
  - **已核验许可 `.epro2` v2（7 独立作者，待 `.epro2` 解析器接入）**：`Epiphany-Leave/Switching-power-experimental-platform`、`Het-Bhavsar/loop0`、`ace-trump-tech/MindPaw`、`sanhua1/makey75`、`osptek/devkit-p4c5_station_3.95`、`zongxin1993/zx66-keybord`、`yash2942012-cpu/ESP32-S3-SD-Card-Messenger`
  - **隔离/排除**：22 仓（无 `.epro`、克隆失败或缺少可核验开源许可）。
  - **缺口**：新 blind v1 作者 `6/15`，新增 train v1 家族 `0/20`。

---

## 四、Z04 器件选型、8 件待核、SHT30 诊断与 4 项历史冲突

- **8 件待核（7 SKU）实时 `wmsc.lcsc.com` + 真实 PDF SHA-256 核验**：
  - 已验证（6 SKU / 6 实例标 `verified_with_pdf_and_params`）：`C474881` (`KF301-5.0-2P`, 250V/17A, 2× 实例 Buck J1 & Relay J1)、`C124380` (`B-2100S06P-A110`, 250V/3A 6P)、`C12674` (`X49SM8MSD2SC`, 8MHz CL=20pF ESR=70Ω)、`C318884` (`TS-1187A-B-A-B`, 12V 5.1×5.1mm)、`C124378` (`B-2100S04P-A110`, 250V/3A 4P)。
  - 待人工 OCR（1 实例）：`C165948` (`TYPE-C-31-M-12`, stk=113,230, 1 页 PDF 文本长度极短，按严格阈值保留 `pdf_downloaded_needs_manual_ocr`)。
  - 缺货无 PDF（1 实例）：`C72043` (`19-217/GHC-YR1S2/3T`, `stk=0, NO_PDF`) → 已实测验证替代候选 **`C12624` (`KT-0603G`, stk=232,150, 11 页文本 PDF 关键词全命中)** 与 **`C125094` (`LTST-C190KGKT`, stk=188,150, PDF)**。
- **SHT30-DIS 根因区分**：
  - `C77361`、`C2687423`、`C2909890`、`C2848306`（4 个 Sensirion SKU）全部返回 **`HTTP 200, api_code=200, result=null`**，属 REST API 目录可见性/区域限制，**并非 429 限流，也并非库存为 0**。
  - 独立备选：**`C3012622` (`AHT20-F`, `SMD-6P 3×3mm`, stk=1,553, PDF)**，明确标注需改封装（`DFN-8 → SMD-6P`）、I2C 地址（`0x44/0x45 → 0x38`）及 CRC/指令协议，**禁止静默替换**。
- **4 项历史冲突复核**：`C23186` (`5.1kΩ 0603`)、`C22787` (`120Ω 0603`)、`C19702` (`10μF 0603 10V X5R` — 已修正报告标签笔误 `0805→0603`)、`C14663` (`100nF 0603 50V X7R`) 全部复核有现货+PDF，跨料号冲突 `0`；另核实 `C23208` 实为 `590kΩ`。

---

## 五、Z05 全新简短需求自主选型与独立 ERC（`qty=10` 实时同档比价）

1. **`z05_01_12v_rs485_env`**（12V 工业 RS-485 温湿度节点 + 防浪涌 + 防反接）：`8` 角色全 `≥2` 候选，关键料预估 **`$2.5471`**，`PASS_OFFLINE_DRAFT`（`high=0, warn=0`）。核心选中：`STM32F103C8T6 (C8734)`、`XL1509-ADJE1 (C74192, Vref=1.23V)`、`ME6211C33M5G-N (C82942)`、`AHT20-F (C3012622)`、`SP3485EN-L/TR (C8963)`、`SS34 (C8678)`、**`SMBJ15A (C726824)`**、`KT-0603G (C12624)`。
2. **`z05_02_usbc_lipo_iot`**（USB-C 5V 便携无线温湿度终端 + 单节锂电充电与保护）：`6` 角色全 `≥2` 候选，关键料预估 **`$3.6326`**，`PASS_OFFLINE_DRAFT`（`high=0, warn=0`）。核心选中：`ESP32-C3-MINI-1-N4 (C2838502)`、`TP4056 (C382139)`、**`DW01A (C351410)`**、`ME6211C33M5G-N (C82942)`、`AHT20-F (C3012622)`、`KT-0603G (C12624)`。
3. **`z05_03_24v_relay_isense`**（24V 四路隔离继电器控制板 + 单路母线电流采样）：`8` 角色全 `≥2` 候选，关键料预估 **`$2.7302`**，`PASS_OFFLINE_DRAFT`（`high=0, warn=0`）。核心选中：`STM32F103C8T6 (C8734)`、`XL1509-ADJE1 (C74192, Vref=1.23V)`、`ME6211C33M5G-N (C82942)`、`ULN2803CDWR (C7494313)`、`INA181A2IDBVR(LX) (C53198613)`、`SS34 (C8678)`、**`SMAJ28A (C148227)`**、`KT-0603G (C12624)`。
- **自检拦截记录**：首轮曾误将 `C78087 (LBAV21T1G)` 选入 TVS 槽位；新增硬性 `MODEL_REGEX` 类别校验后自动拦截并切换至真实 TVS `SMBJ15A` / `SMAJ28A`。

---

## 六、Z07 原理图紧凑分页对比（W4 四块真实多页工程）

| 策略 | 总页数（原 `25`） | 器件 / 引脚 | 跨页端口 | 平均本体利用率 | 平均 bbox 并集利用率 | 碰撞/越界/差异 |
|---|---|---|---|---|---|---|
| `baseline_1mod` (T2y) | `66` | `819 / 3,021` | `443` | `5.28%` | `16.38%` | `0 / 0 / 0` |
| `compact_binpack` | `19` (-71.2%) | `819 / 3,021` | `358` (-19.2%) | `12.04%` | `37.48%` | `0 / 0 / 0` |
| `connectivity_aware_compact` | **`20` (-69.7%)** | **`819 / 3,021`** | **`313` (-29.3%)** | **`12.19%` (2.31×)** | **`38.02%` (2.32×)** | **`0 / 0 / 0`** |

已生成 4 份可缩放矢量 PDF（`2+13+3+2 = 20` 页）及逐页 SVG（`.cache/r21z/layout/`），保持相同 A4/A3 图幅、字号与 `scope` 隔离。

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

- **逐条转换恒等式**：`u→z`: `1207 + 169 - 108 = 1268 (+61)`；`x→z`: `926 + 403 - 61 = 1268 (+342)`；`y→z`: `1269 + 0 - 1 = 1268 (-1)`（唯一丢失：`924 U2` NE555 `['4']` 手术式消拆权衡）。
- **专项保护**：**`T2y 116/116`（100%）**；`32 H3_wrong = 0`；`1421 USB4 = 4/4`；`906 coil_wrong = 0/119`；**`726 U3`、`1204 U9`、`1517 IC2` 全部零拆分**。
- **5 组固定恢复集（存在重叠，严禁相加）**：
  - `lost426`: `hit=336, abstain=28, wrong=62`
  - `orig17` (16 映射项): `hit=1, partial=1, abstain=11, wrong=3`
  - `lost13`: `abstain=13`
  - `partial59`: `hit=11, partial=43, abstain=2, wrong=3`
  - `partial72_y`: `partial=71, abstain=1`
- **13 项门禁**：**`7/13 PASS`**（通过：`g02_full>=108`、`g03_split=0`、`g04_conflict=0`、`g07_ret364>=69`、`g09_ret526_full>=22`、`g12_ret673_full>=13`、`g13_ret673_split=0`；未通过：`g01_hit>=1310`、`g05_c1401>=127`、`g06_p906>=158`、`g08_ret526>=173`、`g10_ret673>=138`、`g11_ret673_macro>=t2t`）。

---

## 八、关键结论与剩余风险

1. **AI 当前能做到**：离线解析与修复真实 `.epro` 归档、对真实多页原理图做紧凑连通性感知分页（`66p→20p, 0 碰撞/0 差异`）、从简短自然语言需求实时查价并自主比选合规器件（带硬性类别校验）、保持 9 批历史全量 **0 拆分 / 0 冲突 / 116/116 保护**、执行诚实的零模型导入核分拦截。
2. **尚不能投入生产的原因**：新独立盲测有效 v1 许可工程仍缺 `9` 个（`6/15`）、新增训练家族不足（`0/20`，神经网络权重本轮未重训）、历史 13 项回归尚余 `6` 项绝对命中/宏平均缺口、客户端 ERC 与实板验证尚未执行。
3. **下一步建议**：接入 `.epro2` 原生解析器（立即解锁已探测到的 `7` 个带许可 `.epro2` 开源工程）、继续拓展合规开源硬件仓补齐 `15+` 独立盲测与 `20+` 新增训练家族后再启动新一轮 GNN 权重重训。

---

## 九、可复现命令

```powershell
# Z01
node scripts/schematic/r21z_z01_verify_fix.mjs
npx tsx scripts/schematic/r21z_z01_2301_after.mjs

# Z02/Z03
C:\Users\31569\anaconda3\python.exe -u scripts/schematic/r21z_z02_git_probe_fast.py

# Z04 & Z05
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_z04_parts.py
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_z04_verify_pdfs.py
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_z05_autoselect.py

# Z07
node scripts/schematic/r21z_compact_autopage.mjs
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_layout_pdf.py

# Z08/Z09/Z10
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_z08_train_ablation.py
$env:PYTHONPATH="scripts\schematic"; C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_z09_regression.py
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_make_z10_lock.py
C:\Users\31569\anaconda3\python.exe scripts/schematic/r21z_z10_blind_score.py
```

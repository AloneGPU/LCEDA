# R21 T2y（Y01–Y10）智能原理图与电路设计能力专项整改验收报告

- **执行时间**：2027-01-02 15:19 – 15:46 +08:00
- **执行人**：Antigravity（反重力）
- **基线提交**：`c6c1117a1334b469fbaec683ad0d895eb4b0d24e`（`origin/main`）
- **环境**：Windows / Python `3.12.4` / `torch 2.2.2+cpu` / `numpy 1.26.4` / `scipy 1.13.1` / PyMuPDF (`fitz`) `1.27.2.3`
- **架构约束**：**零新增神经网络架构**（严格复用冻结 `T2u` 与 `T2v CircuitPinGNN` 分数头；取消强制 `w_g >= 0.10` 下限）
- **总体验收结论**：**`[FAIL]`**（Y01–Y04/Y02/Y03/Y06 W4 均实质突破且真实复现，全量 6,834 从 T2x **`926` 大幅恢复至 `1,269`（`+343`, `fl=116/473` 历史新高、`lost426=336/426`、门禁 `2/13 → 6/13`、`525 U12` 与 `1724 X1` 拆分清零）**；但全量尚余 2 处新拆分、7 条回归门禁未达标、Y06 `new02` 缺 `SHT30-DIS` LCSC API 实证、`2301+` 新盲测有效样本 `0 < 15` 仓）
- **生产状态**：**`R21-T2u-frozen` 默认模型与 `T3` 继续冻结**；未写入 EasyEDA Pro 客户端、未改动 `robot`、`AI蜂箱`、PCB 或 `:3102` 服务。客户端 ERC 与硬件实测均为 **`NOT_EXECUTED`**。

---

## 一、Y01–Y10 执行与验收总览

| 编号 | 任务内容 | 执行状态 | 验收结论 | 核心实测结果与证据 |
| :---: | :--- | :---: | :---: | :--- |
| **Y01** | 冻结基线与独立复算 | `[x]` | `[PASS]` | 6,834 唯一行（`dups=0, empty_gold=0`）与 Codex 基线表**零差异**：`u=2429/1207/108/79`, `v=1575/973/98/59`, `w=1971/1030/101/59`, `x=1534/926/106/55`；`w→x=911/119(全弃答)/15/-104`；旧盲测 `2202=8, 2203=132, x=27/19`；排除库 `2,411` owners / `2,090` slugs / `103` blobs / `396` hashes。证据：`.cache/r21y/{baseline.json,exclusions.json,lineage.csv}` |
| **Y02** | 四组料号及全量 59 实例整改 | `[x]` | `[PASS]`（冲突清零，8 件待核） | 实查官方 `wmsc.lcsc.com` `paramVOList` + PyMuPDF 实读 PDF。检出 **4 组 Codex 冲突 + 6 类隐藏重错**（见第二节）。`BEFORE: fail=7, 5 类跨板冲突 → AFTER: verified=51, pending_datasheet=8, fail=0, cross_conflicts=[]`。含实读 **TI `SLRS076B` p.3** 修正 `ULN2803CDWR` SOIC-20 脚位（`GND=9, NC=10/11, COM=12, 2C=19, 1C=20`）。证据：`.cache/r21y/{part-diff.csv,part-evidence.json,part-failures.json,y02-revised/}` |
| **Y03** | 独立电气检查器（禁用生成端标志） | `[x]` | `[PASS]`（离线规则） | `r21y_independent_erc.py` 强制剥离 `confirmed/kb_verified/pass/calculations`。`BEFORE: 14 高危 fail (Buck 10, Relay 4) → AFTER: 0 fail (0 高危), 10 pending_confirm, 2 warn`。客户端 ERC / 硬件实测：`NOT_EXECUTED`。证据：`.cache/r21y/{independent-check.json,independent-part-evidence.csv}` |
| **Y04** | 通用需求解析与可组合合成 | `[x]` | `[PASS]`（离线架构） | `r21y_nl_parser.py` + `r21y_circuit_synth.py` 彻底移除 3 个固定整板 builder；动态选型、逐连接 `trace_source`、缺失规格诚实列 `unknowns`。 |
| **Y05** | 电路拓扑与多脚联合推理 | `[x]` | `[!]`（旧拆分清零，余 2 新拆分） | 新增通用 `XTAL_GND_PAIR`（4 脚晶振双地原子组）与 `is_symmetric_multi_gate_logic`（四二输入与非门对称性保护）。**`525 U12` 与 `1724 X1` 拆分清零**，`1123 U11/U12=['2','3']`、`32 H3_wrong=0`、`1421 USB4=4/4`、`906 coil_wrong=0/119`。证据：`.cache/r21y/{logic-paths.json,group-audit.csv,danger-audit.json}` |
| **Y06** | 3 份全新需求盲评 + W4 4 工程回归 | `[x]` | `[FAIL]`（`new02` 缺 SKU 阻断） | 锁定 `y06-lock.json`（`1a817343...`）→ `new01_24v_can_node`（34 件, 0 缺失, 8 页, 0 碰撞, 块 `10/10`, 网 `13/13`, 0 ERC 错, 97.6KB PDF）、`new03_lipo_monitor_fe`（21 件, 0 缺失, 5 页, 0 碰撞, 块 `6/6`, 网 `11/11`, 0 ERC 错, 65.9KB PDF）、`new02_esp32_sht30_usb`（23 件, **`SHT30-DIS` 诚实阻断 `MISSING_SKU`**, 6 页, 0 碰撞, 72.6KB PDF）。W4 回归 `4/4 offlinePass=true`（`25→66p`, `819` 件, `3,021` 脚，**体面积利用率 `4.35%–6.41%`**）。证据：`.cache/r21y/{y06-summary.json,y06-w4-regression.json,y06-blind/}` |
| **Y07** | 历史恢复与退化保护 | `[x]` | `[!]`（大幅恢复，未满额） | 定位退化根因为全局过度保守 `margin_hungarian` + `hmin=999`。改用两层高覆盖 `standard_plus_repair`：`x→y: 926→1,269 (+343, gained=403, lost=60)`，`u→y: 1,207→1,269 (+62, gained=169, lost=107)`；**`lost426`: `336/426 (78.9%)` 恢复**、`orig17`: `1 hit / 1 partial / 11 abstain / 3 wrong`、`lost13`: `0 hit / 13 abstain`、`partial59`: `11 hit / 43 partial / 1 split / 3 wrong / 1 abstain`。证据：`.cache/r21y/{transitions.csv,lost426-recovery.csv,orig17-recovery.csv,lost13-recovery.csv,partial59-recovery.csv,partial55-x-audit.csv}` |
| **Y08** | 真实扩样与受控自学习 | `[x]` | `[FAIL]`（扩样不足） | 预注册规则 `y08-admission-rules.json`；多路检索获 `29` 个全新未曝光 GitHub 作者仓（通过 `2,411` owners / `2,090` slugs 查重 + 黑名单），改用零 REST 配额 `git clone --bare --filter=blob:none` 探测（`errs=0`）命中 3 仓/5 文件（1 仓为 `backup`、1 仓为 `example` 依规剔除）。取消强制 `w_g >= 0.10` 下限，1,018 折外确定性 `exact_match=True`（`64dfc9e2...`），`y_std_rep_v_heavy` 达 **`185/1,018`（`845=156, sp=0, cf=0`）**。证据：`.cache/r21y/{y08-admission-rules.json,y08-data-audit.json,y08-ablation.json,cv.json,model-card.json}` |
| **Y09** | 13 门禁回归 + `2301+` 独立盲测 | `[x]` | `[FAIL]` | 回归门禁 **`2/13 → 6/13 PASS`**（`g02/g04/g07/g09/g12/g13` 通过）。`2301+` 新盲测锁定 `JayooYuan/stm32-quadruped-robot` → **`qualify_err:1`**；零模型导入独立核分器 `r21y_blind_score.py` 校验 `sealed_verified=True, scorer_imports_model=False`，如实判 `FAIL_INSUFFICIENT_NEW_BLIND_SAMPLES`。证据：`.cache/r21y/{regression-summary.json,lock.json,sealed.json,blind-report.json}` |
| **Y10** | 报告、脱敏包与 GitHub 同步 | `[x]` | `[FAIL]`（冻结归档） | 本报告 + `.cache/R21-T2y-review.zip` + 安全同步（见第八节）。 |

---

## 二、Y02 四组已知冲突 + 6 类隐藏重错逐项整改表

| 冲突/缺陷料号 | 影响位置 | 原声明值（缺陷） | 官方 LCSC `paramVOList` 实查真相 | 替换后真实 SKU（PDF 实读） |
| :--- | :--- | :--- | :--- | :--- |
| **`C23186`** | Buck `R2` | `5.9kΩ 1%` | `0603WAF5101T5E` **5.1kΩ**（致 Buck `Vout=3.615V` 过压！） | **`C23071`** `0603WAF5901T5E`（5.9kΩ ±1% 0603, `Vout=3.291V`, 9p PDF） |
| **`C22787`** | Relay `RSH1` | `10mΩ 1% 1W R1206` | `0603WAF1200T5E` **120Ω 0.1W 0603**（阻值错 12,000 倍，功率缺 10 倍！） | **`C270826`** `MS061WF100MT5E`（10mΩ ±1% 1W 1206） |
| **`C19702`** | Buck `C1` / `C3` | `10uF 25V C1206` / `22uF C0805` | `CL10A106KP8NNNC` **10µF 10V 0603**（12V 轨耐压超限！） | `C1→`**`C15850`**（10µF 25V 0805, 84p PDF）；`C3→`**`C45783`**（22µF 25V 0805） |
| **`C14663`** | Buck `C2` | `10nF BOOT` | `CC0603KRX7R9BB104` **100nF 50V 0603**（容值大 10 倍！） | **`C57112`** `0603B103K500NT`（10nF 50V X7R 0603, 30p PDF） |
| **`C105998`**（隐藏） | Relay `K1/K2` | `TQ2-24V` 继电器 | **`C1206N473K050T` 47nF 50V NP0 电容！** | **`C190558`** Panasonic `TQ2-24V`（11p PDF） |
| **`C136841`**（隐藏） | Buck `D1` | `SMBJ15A` TVS | **`YC124-JR-075R1L` 5.1Ω 排阻！** | **`C83846`** `SMBJ15A`（6p PDF） |
| **`C124377`**（隐藏） | 5 处 `J1/J2` | 2P/3P/4P/6P 连接器 | **`B-2100S40P-A110` 40 针排针！** | 2P→`C474881`, 3P→`C8406`(3p PDF), 4P→`C124378`, 6P→`C124380` |
| **`C129211`**（隐藏） | Buck `L1` | `10uH 3A` | LCSC API **不存在** | **`C167223`** `FXL0630-100-M`（10µH 4.5A, 110p PDF） |
| **`C2197`**（隐藏） | Relay `U3` | `ULN2803APG` | LCSC API **不存在** | **`C7494313`** TI `ULN2803CDWR` SOIC-20（实读 **SLRS076B p.3** 修正 `COM=12, GND=9, NC=10/11, 2C=19, 1C=20`） |
| **`C12674`**（隐藏） | STM32 `Y1/C5/C6` | `8MHz CL=12pF` / `22pF` | 实物 `X49SM8MSD2SC` **`CL=20pF`** | `C5/C6→`**`C1663`**（33pF 50V C0G 0603, `C_eff=18.5pF, -7.5%`） |

> 同时拦截了我方检索过程中的 3 个错号：`C23208`（实为 **590kΩ**）、`C91739`（实为 **UC2845** SOIC-8）、`C124379`（实为 **5P** 排针）。8 件 `pending_datasheet` 为 1 页矢量/光栅工程图 PDF 或缺 PDF URL，诚实保留待核，绝不伪造已核验。

---

## 三、Y06 全新 3 份需求盲评与 W4 四工程重排

- **生成器冻结哈希**：`.cache/r21y/y06-lock.json` = `1a81734302459f25bdbcdf1a12062044272df06c7a9ef403cdc393b7e4b54448`
- **矢量 PDF 输出**：通过 PyMuPDF (`fitz`) 矢量绘制（非截图），全部零碰撞、零断线。

| 需求 ID | 器件数 / 缺失 | 页数 | 碰撞 | 块覆盖 | 参考网表一致度 | 独立 ERC | 矢量 PDF |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `new01_24v_can_node` | 34 / **0** | 8 | **0** | **10/10 (100%)** | **13/13 (100%)** | `pass=15, fail=0, pend=6` | 97,577 B |
| `new02_esp32_sht30_usb` | 23 / **1** (`SHT30-DIS`) | 6 | **0** | **8/8 (100%)** | **13/13 (100%)** | `pass=13, fail=1, pend=5`（诚实阻断缺 SKU） | 72,603 B |
| `new03_lipo_monitor_fe` | 21 / **0** | 5 | **0** | **6/6 (100%)** | **11/11 (100%)** | `pass=9, fail=0, pend=3` | 65,898 B |

- **W4 4 工程重排回归**：`4/4 all_offline_pass=True`，`25 → 66` 页，`819` 件、`3,021` 带线脚；**实测体面积空间利用率**：`epro_2c7f62aba0a1 = 5.01%`、`epro_c8e8f1039f1b = 4.35%`、`epro_fc6c3b37089c = 6.41%`、`epro_571a9267c2ef = 4.50%`（偏低，后续应增加紧凑排页算法）。

---

## 四、Y07/Y08 `1,018` 外部折外消融（取消强制 `w_g >= 0.10` 下限）

选中配置：**`y_std_rep_v_heavy`**（`decoder="standard_plus_repair"`, `w={k:0.10, l:0.10, n:0.20, u:0.20, v:0.25, g:0.15}`, `temp=2.0`, `forced_w_g_floor=null`, 两次运行确定性 SHA-256 = `64dfc9e2...a60`）。

| 方案 | `1,018` 外部折外 | `iss` / `prec` / `fl` / `sp` / `cf` / `macro` | 原 `845` 折外 |
| :--- | :---: | :---: | :---: |
| `rules_k_only_std` | 126 | 321 / 39.3% / 20 / 3 / 0 / 0.1177 | 103 (fl=18) |
| `gnn_only_mh` | 21 | 23 / 91.3% / 7 / 0 / 0 / 0.0185 | 17 (fl=7) |
| `x_floor_ctrl` (T2x) | 127 | 231 / 55.0% / 16 / 0 / 0 / 0.1654 | 113 (fl=16) |
| `y_mh_no_floor_w` (T2w) | 155 | 307 / 50.5% / 16 / 0 / 0 / 0.1948 | 141 (fl=16) |
| `t2u_frozen_std` | 173 | 356 / 48.6% / 20 / 2 / 0 / 0.2025 | 148 (fl=18) |
| **`y_std_rep_v_heavy` (T2y)** | **185** | **372 / 49.7% / 20 / 0 / 0 / 0.2128** | **156 (fl=18, sp=0, cf=0, mac=0.2203)** |

---

## 五、Y09 全量 9 批分离回归对比与 13 条门禁

| 批次 | `u` | `v` | `w` | `x` | **`y`（发出 / 精率 / 多脚 / 拆分 / 冲突 / 宏平均）** |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `all_6834` | 1,207 | 973 | 1,030 | 926 | **1,269**（2,526 / 50.2% / **116** / 2 / **0** / **0.1949**） |
| `c1401_493` | 100 | 78 | 91 | 89 | **109**（238 / 45.8% / **35** / **0** / **0** / **0.2102**） |
| `p906_855` | 158 | 68 | 88 | 82 | **154**（262 / 58.8% / 0 / **0** / **0** / **0.1801**） |
| `ret364` | 67 | 77 | 80 | 67 | **71**（103 / 68.9% / **13** / 1 / **0** / **0.2756**） |
| `ret526` (含 `1613`) | 173 | 92 | 104 | 90 | **155**（309 / 50.2% / **22** / **0** / **0** / **0.2398**） |
| `ret673` | 97 | 95 | 98 | 86 | **103**（261 / 39.5% / **16** / **0** / **0** / **0.1561**） |
| `ret1901_26` | 5 | 4 | 5 | 5 | **5**（9 / 55.6% / 0 / **0** / **0** / 0.2152） |
| `ret2101_2` | 0 | 2 | 0 | 0 | **0**（0 / N/A / 0 / 0 / 0 / 0.0000） |
| `ret2202_2203_140` | 26 | 26 | 24 | 19 | **22**（40 / 55.0% / **1** / **0** / **0** / **0.4943**） |

- **转移恒等式验证**：`x→y: 926 + 403 − 60 = 1,269 (+343)`；`u→y: 1,207 + 169 − 107 = 1,269 (+62)`；`w→y: 1,030 + 398 − 159 = 1,269 (+239)`（均 `identity_ok=True`）。
- **4 个重叠固定恢复集（禁止相加）**：`lost426 = 336 hit / 28 abstain / 62 wrong`、`orig17 = 1 hit / 1 partial / 11 abstain / 3 wrong`、`lost13 = 0 hit / 13 abstain`、`partial59 = 11 hit / 43 partial / 1 split / 3 wrong / 1 abstain`；`partial55_x = 52 partial / 2 split / 1 wrong`。
- **专项审计**：`1123 U12=['2','3'] ok=True`、`1123 U11=['2','3'] ok=True`、**`525 U12` 拆分已清零**、**`1724 X1` 拆分已清零**、`32 H3_wrong=0`、`1421 USB4=4/4`、`906 coil_wrong=0/119`。
- **残留拆分（诚实记录，未硬编码）**：`all_6834` 余 2 处 `[726, 'U3', ['2','4','5']]`、`[1204, 'U9', ['28','40','43','53','60']]`；`ret364` 余 1 处 `[1517, 'IC2', ['4','8']]`。
- **13 门禁结果：`6/13 PASS`**（`g02_full>=108`, `g04_cf=0`, `g07_ret364>=69`, `g09_ret526_full>=22`, `g12_ret673_full>=13`, `g13_ret673_sp=0` 通过；`g01=1269<1310`, `g03_sp=2`, `g05_c1401=109<127`, `g06_p906=154<158`, `g08_ret526=155<173`, `g10_ret673=103<138`, `g11_ret673_macro=0.1561<T2t` 未通过）。

---

## 六、`2301+` 全新独立盲测与剩余风险

- 锁定文件：`.cache/r21y/lock.json`（`d4b2d0a7a8cb8df61ba292e26994ad0750be1acd0167e338e77e6c4b113ab95f`）
- 29 个未曝光公开仓通过零 REST 配额 `git clone --bare --filter=blob:none` 探测命中 3 仓/5 文件；其中 `2059511991/pbc-project`（含 `backup`）和 `Ju11u5/acquisition-verify`（含 `example`）依 `BAD` 正则剔除，`2301 JayooYuan/stm32-quadruped-robot` 实测 `qualify_err:1`。
- 独立零模型导入核分器 `r21y_blind_score.py`：`sealed_verified=True, scorer_imports_model=False, valid_projects=0, tasks=0, status="FAIL_INSUFFICIENT_NEW_BLIND_SAMPLES"`。
- **未执行项**：EasyEDA Pro 客户端写入、客户端 ERC、硬件打板实测均为 **`NOT_EXECUTED`**。
- **核心剩余风险**：
  1. `all_6834` 仍有 `2` 处、`ret364` 有 `1` 处通用多脚拆分，需下一轮分析 `726 U3`、`1204 U9`、`1517 IC2` 的物理引脚类别。
  2. `orig17` 仅恢复 `1/17`、`lost13` 仍为 `0/13`，主要受制于缺少外部线束/固件契约与多脚器件手册。
  3. 公开未曝光且通过 `qualify` 的 `.epro`/`.epro2` 盲测样本严重稀缺（后续需授权/人工收集真实工程或扩展 `oshwhub`/竞赛开源库）。
  4. W4 自动分页体面积利用率仅 `4.35%–6.41%`，视觉偏疏。
  5. `new02` 中的 `SHT30-DIS`（`C77361`/`C2687423`）在 LCSC REST API 缺失，需补查真实有效在售替代料号。

---

## 七、可独立复现命令

```powershell
Set-Location E:\LCEDA-main\LCEDA-main
$env:PYTHONPATH = "scripts\schematic"
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_baseline.py
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_y02_audit.py
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_independent_erc.py
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_y06_blind_and_w4.py
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_y07_diagnose_and_cv.py
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_regression.py
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_blind_run.py
C:\Users\31569\anaconda3\python.exe scripts\schematic\r21y_blind_score.py
```

---

## 八、交付归档与 GitHub 同步

- **脱敏复核包**：`.cache/R21-T2y-review.zip`（SHA-256 见 `.cache/r21y/review-zip-sha256.json`）
- **GitHub 同步**：待本轮提交推送并经 `git ls-remote` 核实后写入四份进度文档（基线 `c6c1117a1334b469fbaec683ad0d895eb4b0d24e`）。

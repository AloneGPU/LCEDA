# R21 T2u 验收报告（`U01–U10`）

- **时间**：2027-01-01 17:10 +08:00
- **执行人**：Antigravity（Windows，仓库根目录，Python 3.14.7，Node v22.23.2）
- **最终门禁结论**：**`FAIL`（保持默认模型与 `T3` 冻结；不部署、不自动接线、不改 EDA/PCB/3102、不推送远端）**
- **冻结复核**：`r21r (79/13) = True`、`r21s (62/19) = True`、`r21t (55/16) = True`、`r21u (58/15) = True`

---

## 一、关键成果与诚实边界摘要

| 维度 | T2t 基线 | T2u 实测 | 变化与结论 |
|---|---:|---:|---|
| 历史 `6,834` 跨任务拆分 | `1`（`1104 U_ENC`） | **`0`** | ✅ **全量历史拆分清零（`17 → 5 → 1 → 0`）**，冲突 `0` |
| 历史 `6,834` 完整命中 | `1,210` (`prec=49.71%`) | `1,207` (`prec=49.69%`) | `-3`，多脚完整 **`107 → 108`**；未达放行线 `1,310` |
| 退役 `c1401`（`493` 子集） | `96` (`prec=44.24%`) | **`100`** (`prec=46.30%`) | **`+4`**，`sp=0, fl=31`；未达 `127` |
| `906` 继电器单工程 | `153/855` (`prec=59.77%`) | **`158/855`** (`prec=60.77%`) | **`+5`**，线圈 **`32/32`**，**创历史新高** |
| 退役 `1501–1532`（`364`） | `69/364` (`prec=68.32%`) | `67/364` (`prec=67.00%`) | `-2`，`sp=0, fl=13` |
| 退役 `1601–1631`（`526` 含 `1613`） | `151/526` (`prec=52.07%`, `fl=6`) | **`173/526`** (`prec=56.91%`, `fl=22`) | **`+22`**，精确率 **`+4.84 pp`**，多脚完整 **`+16`**，宏平均 **`+6.70 pp`** |
| 退役 `1601–1631`（去 `1613`，`389`） | `77/389` (`prec=40.53%`, `fl=6`) | **`94/389`** (`prec=45.85%`, `fl=20`) | **`+17`**，证明增益不依赖最大工程 `1613` |
| `1421 USB4` 专项 | `4/4` | **`4/4`** | ✅ `DN=[12,5], DP=[11,4], CC2=[10], CC1=[3]` |
| `lost13` 历史 13 条 | `1 hit / 0 wrong / 12 abstain` | `1 hit / 0 wrong / 12 abstain` | 4 仓 commit 均一致；无独立线束脚序，诚实阻断 |
| **`U09` 全新单次盲测 `1701–1725`（`673`）** | `t=103/673` (`macro=21.94%`, `sp=2`) | **`u=97/673`** (`macro=14.24%`, `sp=2`) | ❌ **未过门禁**（`m=138, n_s=114, s=104, r=96, sp=0`） |

---

## 二、逐项任务执行与验收状态（`U01–U10`）

### U01 基线与快照
- 正式签收记录见 `docs/HANDOFF.md`、`docs/EXECUTION-PLAN.md`、`docs/R21-T2S-ANTIGRAVITY.md`。
- `scripts/schematic/r21u_baseline.py` 实测通过：`lock=55/55`、`sealed=16/16`、快照 `49` 文件（`.cache/r21u/t2t-snapshot/`）、`recount.py` 完全一致、`excluded.json` 覆盖 **`1,826` 位历史作者 / `1,505` 仓库 / `331` 原件哈希**（含 `T2s` 全部 `32` 项与 `T2t` 全部 `31` 项候选）。

### U02–U04 离线根因剖析与整改结果
1. **原 17 组（`.cache/r21u/original17.csv`）**：
   - 唯一剩余拆分 **`1104 U_ENC`（`AM26LV32IDR`）已清零**（防 `G/G#` 使能绑带抢占信号脚）；终态分布 `wrong=4, abstain=12, partial=1`（拆分 `0`）。未恢复项主要为无独立线束脚序的纯数字接插件（`1118 J801`, `1001 U57/U19`, `908 U54–U57`, `728 CN6/CN4×2/CN1`）及板级绑带（`1125 U5` `1:VIN+3:CE`）。
2. **`partial79`（`.cache/r21u/partial79.csv`）**：
   - 分类：`identical_power_rail=36`、`identical_return_gnd=22`、`numbered_power_return=7`、`control_or_strap=6`、`other_parallel_ic=5`、`crystal_4pin_or_osc=1`、`thermal_or_shield_pad=1`、`mosfet_parallel_sd=1`。
   - 关键判定：大量为 `TYPE-C` 外壳 `EH/SHELL` 与板级 `EN/CE-VIN` 绑带，接线前不存在内部短接证据，**严禁盲目强并**。`u` 终态 `partial=77, wrong=2`。
3. **`wrong94`（`.cache/r21u/wrong94.csv`）**：
   - 分类：`exact_sibling_swap=46`、`unrelated_wrong_pins=34`、`mosfet_sd_swap=11`（半桥/串联 `Q_high.S ↔ Q_low.D` 在 `SH*/VS*` 节点触发同名反转）、`polarity_swap_dp_dn=2`、`sibling_overlap_swap=1`。`u` 终态 `wrong=92, abstain=1, hit=1`。
4. **通用修复落地**：
   - `r21u_contracts.py` / `r21u_policy.py`：新增通用 **USB-C `SBU1/SBU2` 排他约束**（无显式 `SBU/AUX/音频` 对端证据时禁止分配，一并修复 `1613 USB3`、`1408 U2`、`1420 USB4`、`1001 USB2`、`1629 J1` 5 块板）。
   - `r21u_groups.py`：新增多脚 SMD LED（≥4 脚）精确同名 `A`/`K` 并脚分组（修复 `1628 LED1..LED13`）。
   - `r21u_model.py`：新增精确非数字信号/GPIO 同名匹配特征与功率 MOSFET 半桥开关节点极性特征。

### U05 历史 12 条公开仓库核查（`.cache/r21u/lost13.csv` + `lost13-repo-scan.json`）
- 因 GitHub 未认证 REST API 返回 `403`，改用 `git clone --bare --depth=1 --filter=blob:none` 只读拉取 4 个公开仓库文件树与文档/固件头文件（**未读 `.epro` 网表答案**）：
  - `21 jirouvan/ads1299-and-f4-mcu`（`commit_match=True`, `docs=2`, `hits=0`）
  - `25 SovIoTech/UWB-Receiver-Module`（`commit_match=True`, `docs=1`, `hits=0`）
  - `32 MinghaoStark/STM32G431CBU6_Mini_Board`（`commit_match=True`, `docs=40`, `hits=4` 均为 CMSIS 寄存器宏，无线束脚序）
  - `36 ReikiC/SmartHome-Hardwares`（`commit_match=True`, `docs=10`, `hits=7` 仅为 ESP32 `GPIO_NUM_6` 电源使能，无 `H1/H3/H4/U5` 端序表）
- 终态：**`hit=1 (21 H2=['2'])`、`wrong=0`、`abstain=12`**，诚实标为 `未恢复/缺证阻断`。

### U06 有向电路逻辑与 `1421 U7` 双模式可见性证明（`.cache/r21u/evidence-paths.json`）
- `all_visibility_checks_passed = true`：
  - `1421 U7.38`（`RN6.4, D10.1, RN4.5`）：`normal → ['usb_cc1']`，`all_u7_masked → ['usb_cc1']`（`no_target_self_leak=true`），**`u7_and_usb4_masked → []`**（`requires_visible_usb4_edge=true`）。
  - `1421 U7.39`（`RN6.3, D10.6, RN4.8`）：`normal → ['usb_cc2']`，`all_u7_masked → ['usb_cc2']`（`no_target_self_leak=true`），**`u7_and_usb4_masked → []`**（`requires_visible_usb4_edge=true`）。
  - `1421 USB4`：`4/4` 全通（无自泄漏）；`906` 继电器提案 `22` 对 / `32` 槽位（`0` 拒绝）；退役 `16xx` 负例误触发 **`0`**。

### U07 退役 `526` 归因（`.cache/r21u/retired526-delta.csv` + `per-family.csv`）
- 含 `1613`（`526` 条）：`t=151 → u=173`（**`+22`**），`issued=290 → 304`，`prec=52.07% → 56.91%`，`full=6/47 → 22/47`，`macro=20.73% → 27.43%`。
- 去 `1613`（`389` 条）：`t=77 → u=94`（**`+17`**），`issued=190 → 205`，`prec=40.53% → 45.85%`，`full=6 → 20`。

### U08 重训、消融、未见家族留出与三批回归
- **训练**（`r21u_train.py`，`1,654` 原始 → `1,618` 质检保留，`845` 外部折外任务，6 字段严格 OOF 缓存键）：
  - `models.json SHA-256 = 0960037471c0766f55e353f22ee9fac56ebf92c9d387389a9cd7228ce6bdea77`
  - 选中配置：`w={k:0.15, l:0.15, n:0.25, u:0.45}, temp=2.0, margin=0.0`
  - 折外表现：**`131/845`**（vs `T2t 129/845`），`iss=311`, `prec=42.12%`, `macro=16.60%`, `multiFull=17`, `splits=3`, `conflicts=0`, `dangerous=0`, `candRecall=100%`, `top3=465`
- **双轴消融（OOF `845`）**：
  - `no_guard=173 (sp=10)` · `topo_only=173 (sp=10)` · `topo_and_contract_t2u=131 (sp=3)`
  - `T2k=102` · `T2l=96` · `T2n_fold=133` · `T2u_fold=126 (sp=2)` · `ensemble=131`
- **交叉消融（固定旧权重 + 新策略 `old_w_new_p`）**：
  - `all_6834`：`1,210 → 1,214`（`+4`, `full=107 → 111`, `prec=49.92%`, `sp=0`）
  - `ret526`：`151 → 167`（新策略贡献 `+16`，叠加新权重再 `+6 → 173`）
- **未见器件家族留出**：
  - `usb_conn`: `26/51` (`iss=32, prec=81.25%, sp=0`)
  - `power_reg`: `29/78` (`iss=53, prec=54.72%, sp=1`)
  - `driver_fet_io`: `14/51` (`iss=26, prec=53.85%, sp=0`)
  - `other`: `47/516` (`iss=103, prec=45.63%, sp=1`)
  - `mcu`: `2/140` (`iss=13, prec=15.38%, sp=1`) — 诚实暴露 MCU 大封装跨家族泛化弱项。
- **净变化恒等式**：全部 6 组（`6834 u/t`, `6834 u/s`, `c1401 u/t`, `364 u/t`, `526 u/t`, `526 u/s`）均通过 `new = old + gained - lost`（`identity_ok=true`）。

### U09 全新独立单次盲测（`1701–1725`，现已退役）
- 锁仓：`lock.json SHA-256 = 454f537bd550cdf6a8c3c67fc32f6b5a786ab72ad5397b3768a9d69d301e0a8c`（`25` 候选，`15` 有效工程，**`673` 任务 / `63` 多脚 / `353` 唯一职责 / `886` 网 `0` 风险 / `0` 复核告警**）。
- 切片：`connector=223, control=107, usb=18, relay_like=0`（无继电器样本，该切片标未验证）。
- `sealed.json SHA-256 = 54e2f61dd02f962f72675df010d8b48594e5e2599129d855be0ce95398ba3598`。
- `verified.json SHA-256 = fe52602797b0f74930e2df1d61171225633e032e135df2a5c0c422b2724a77c9`（零模型导入独立计分）。

| 模型 | 命中/673 | 发出 | 覆盖率 | 精确率 | 多脚/63 | 拆分 | 部分 | 宏平均 | 去最大(/525) | 冲突 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`m`** | **138** | **466** | **69.24%** | 29.61% | 12 | 8 | 26 | **26.72%** | **126** | 0 |
| `t2n_strict` | 114 | 333 | 49.48% | 34.23% | 10 | 2 | 22 | 16.19% | 110 | 0 |
| `o` | 102 | 266 | 39.52% | 38.35% | 13 | 4 | 22 | 22.21% | 99 | 0 |
| `p` | 94 | 259 | 38.48% | 36.29% | **14** | 1 | 21 | 14.94% | 93 | 0 |
| `q` | 100 | 307 | 45.62% | 32.57% | 13 | 2 | 22 | 17.93% | 97 | 0 |
| `r` | 96 | 276 | 41.01% | 34.78% | 13 | **0** | **20** | 24.19% | 94 | 0 |
| **`s`** | 104 | 253 | 37.59% | **41.11%** | 13 | 1 | 23 | 21.98% | 102 | 0 |
| `t` | 103 | 256 | 38.04% | 40.23% | 13 | 2 | 23 | 21.94% | 99 | 0 |
| **`u`** | 97 | 256 | 38.04% | 37.89% | 13 | 2 | 21 | 14.24% | 93 | 0 |

- **`u` 的 2 处拆分（未做回调重跑）**：`1714 U2 ['19','57']`（同 `t`/`s`）、`1715 U_RST ['5','6']`（同 `t`/`s`）。
- **宏平均骤降根因**：仅 `1706`（`n=2`）一处从 `m/r/s/t=2` 降至 `u=0`，单项目拉低宏平均 `-6.67 pp`；`1712/1713/1725`（`n=14/54/4`）全弃答。

---

## 三、关键产物哈希

- `.cache/r21u/models.json`: `0960037471c0766f55e353f22ee9fac56ebf92c9d387389a9cd7228ce6bdea77`
- `.cache/r21u/lock.json`: `454f537bd550cdf6a8c3c67fc32f6b5a786ab72ad5397b3768a9d69d301e0a8c`
- `.cache/r21u/sealed.json`: `54e2f61dd02f962f72675df010d8b48594e5e2599129d855be0ce95398ba3598`
- `.cache/r21u/verified.json`: `fe52602797b0f74930e2df1d61171225633e032e135df2a5c0c422b2724a77c9`
- `.cache/r21u/regression.csv`: `e1767d361046ea6f571c82e2655d5bd6df08ad4e862e97198fd8c50d958832d2`
- `.cache/r21u/blind-cases.csv`: `9629ca5dc725ca8c5fc8eba52ede117ac10c681600cd33c78f078449526c9fa2`
- `.cache/r21u/new-risk.json`: `da81bac314f9f9cabe5bdd7443042fa1ac6006b62a2d5f4d5bd4bf0219a9d9c2`
- `.cache/r21u/baseline.json`: `26cfa4573c824910f9efc20daff5cb9163ce2a4a59bbdc88e5de4123d5774bdc`
- `.cache/r21u/excluded.json`: `a647547b88bd8b6ca7b38dd1c693a5665069edcfb6fceac1a448072f414935eb`

---

## 四、复现命令

```bash
python .cache/r21u-handoff/recount.py
python scripts/schematic/r21u_baseline.py
python scripts/schematic/r21u_error_audit.py
python scripts/schematic/r21u_evidence_paths.py
python scripts/schematic/r21u_train.py
python scripts/schematic/r21u_eval.py
python scripts/schematic/r21u_update_audits.py
python scripts/schematic/r21u_lost13_check.py
python scripts/schematic/r21u_verify_results.py
python scripts/schematic/r21u_postcheck.py
python scripts/schematic/r21u_audit.py
```

---

## 五、下一步建议（`T2u` 后）

1. **优先扩充真实训练数据规模（尤其是 MCU `LQFP/BGA` 与小样本板家族）**：当前 `mcu` 家族留出仅 `2/140 (prec=15.38%)`，且 `1701–1725` 大规模新卷暴露过度依赖 `1613` 式双芯片同网镜像与 `n=2` 波动。
2. **引入器件级联合约束防止 `1714 U2` / `1715 U_RST` 类跨任务拆分**（在 `constrained_inference_n` 外增加基于相似功能组的统一互斥锁定）。
3. **继续保持 `T3` 与默认模型冻结**，直至全新独立盲测卷在命中、覆盖、精确率、宏平均、多脚完整及 `split=0 / partial=0` 上全面达标。

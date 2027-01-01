# R21 T2v (V01–V10) + W4–W6 智能原理图专项整改验收报告

- **执行时间**：2027-01-01 22:36 – 23:36 +08:00
- **执行人**：Antigravity（反重力）
- **Codex 基线提交**：`d3246f459029c542280f416daaadf23eec61b27a`
- **同步前远端 HEAD**：`06d3ae7917328a6f92405cdc9f964359bbcfd961`（`origin/main`）
- **总体验收结论**：**`[FAIL]`（工程与离线算法均已执行完毕，但 V08 全量命中放行线与 V09 独立盲测样本规模门槛未达成）**
- **生产状态**：**`R21-T2u-frozen` 默认模型与 `T3` 继续冻结**；未写入 EasyEDA 客户端、未改动 `robot` / `AI蜂箱` / PCB / `:3102` 服务。

---

## 1. W4–W6 完整执行清单

| 工作包 | 执行状态 | 验收状态 | 核心证据 |
| :--- | :--- | :--- | :--- |
| W4 AI 原理图自动绘制（功能识别/智能分页/排版/电气核验） | `[x]` 已完成并验证（4/4 真实多页工程离线通过，0 碰撞） | `[PASS]`（离线边界） | `.cache/r21v/w4/w4-summary.json`、`scripts/schematic/r21v_sch_autopage.mjs`、`r21v_sch_verify.mjs` |
| W5 电路设计逻辑推理（手册 KB/电源/MCU/USB/继电器/多引脚防拆/可解释路径） | `[x]` 已完成并验证 | `[PASS]` | `.cache/r21v/w5-logic-audit.json`、`kb-report.json`、`scripts/schematic/r21v_knowledge.json` |
| W6 神经网络自主学习（扩样/质检/GNN 重训/7 路消融/自学习回滚/盲测） | `[x]` 已完成并验证 | `[FAIL]`（V03 样本短缺、V08 总命中未全绿、V09 样本不足） | `.cache/r21v/ablation.json`、`registry/registry.json`、`regression-summary.json`、`v09-blind-report.json` |

## 2. R21 T2v V01–V10 逐项验收清单

| 任务 | 执行状态 | 验收状态 | 核心实测结果与证据路径 |
| :--- | :--- | :--- | :--- |
| V01 基线冻结与复现 | `[x]` 已完成并验证 | `[PASS]` | W3 `oof.json` SHA-256 `437cd607...96d0` 精确复现；`r21t` 锁定/封存 100%；`r21u` 封存 15/15、`lock=53/58`（5 辅助脚本于 T2u 17:12:19 脱敏后写，已如实注记）；`excl_owners=2,393`。`.cache/r21v/baseline.json`、`excluded.json` |
| V02 673 泛化退化诊断 | `[x]` 已完成并验证 | `[PASS]` | 逐层拆解 673 退化（`m=138/t=103/u=97`, macro `0.2672/0.2194/0.1424`）及 W3 GNN 845 冲突根因（`731` 共享脚冲突）。`.cache/r21v/v02-diagnosis.json`、`delta673.csv`、`family-errors.csv` |
| V03 真实训练样本扩充 | `[x]` 已完成并披露缺口 | `[!]` 未达 `20` 族/`800` 项 | 扫描 `364` 棵未曝光仓库树→`14` 个唯一作者新仓（4 `.epro2` + 10 `.epro`）→互斥切分 `v03=8` / `v09=6`；V03 合格入库 `4/8`（`1802, 1803, 1806, 1807`），净增 `+173` 任务（`mcu=71`, `multi=11`），总训练 `1,791`。`.cache/r21v/train-manifest.json`、`v03-available.json` |
| V04 训练数据质量准入与隔离 | `[x]` 已完成并验证 | `[PASS]` | 强制 SHA-256、永久黑名单（智慧交通/51最小系统板）、BOM Jaccard `<0.45`、端点签名去重、电气合理性与 `1..1725` 及 V09 零泄漏断言。`.cache/r21v/quality-report.json`、`quarantine.csv`、`excluded-plus-v03.json` |
| V05 电路设计逻辑推理增强 | `[x]` 已完成并验证 | `[PASS]` | `r21v_knowledge.json`（SHA-256 `4a04d118...7b14`，15 条 PDF 精确契约 + `68/75` LCSC 官方 REST 元数据与 PDF 链接）；`1421 USB4=4/4`、`906 线圈=32/32`、`U7` 无自泄；8 条 `u-review` 提示与 9 条 W3 补答逐条归因并隔离。`.cache/r21v/w5-logic-audit.json`、`kb-report.json` |
| V06 多引脚联合分配及历史恢复 | `[x]` 已完成并验证 | `[PASS]` | 原子槽匈牙利联合解码器（`r21v_joint_decoder.py`）消除 `1714 U2`（`TESTEN` 工厂测试脚防护）与 `1715 U_RST`（电压监控 `SENSE/PREN/CLRN` 防护）两处拆分（`splits=0, conflicts=0`）；`lost13` 终态 `2/0/11`、`original17` 终态 `wrong=2/abstain=13/partial=2`。`.cache/r21v/w5-logic-audit.json` |
| V07 模型重新训练及消融实验 | `[x]` 已完成并验证 | `[PASS]` | `CircuitPinGNN` + 14 维逻辑特征 + 手动 AdamW + 匈牙利解码器；`models.json` SHA-256 `9dbfb074...774c`、`gnn-bundle.pt` SHA-256 `82f715d4...fa32`。1,018 折外：`rules=51`, `gnn_only=135 (sp=0,cf=0)`, `v_hybrid=144 (prec=57.60%, top3=578, fl=17/73, sp=0, cf=0, dng=0)`；MCU 留出 **`6/315 (prec=42.86%, sp=0)`** vs T2u `2/140`。`.cache/r21v/ablation.json`、`cv.json`、`model-card.json` |
| V08 全量历史回归 | `[x]` 已完成并验证 | `[FAIL]`（部分子集通过） | `ret364=77/364 (prec=78.57%) [PASS>=69]`、`ret673 macro=0.2397>=T2t 0.2194 [PASS]`、`all_6834 sp=0/cf=0 [PASS]`；但因 `tau=0.4` 弃答偏保守，`all_6834=973 (prec=61.78%)`、`c1401=78`、`p906=68 (prec=81.93%)`、`ret526=92 (sp=1)`、`ret673=95 (prec=60.90%, sp=1)` 未达总命中门槛。`.cache/r21v/regression-summary.json`、`v08-*.csv` |
| V09 全新工程独立盲测 | `[x]` 已完成并验证 | `[FAIL]`（样本规模未达标） | 预注册锁定 `6` 仓（`1901..1906`，`lock.json` SHA-256 `93057bb0...30a7`），`2` 仓有效（`1901`, `1906`）、`26` 任务、`1` 多脚、`1` MCU。封存校验与零模型导入独立计分通过：`gnn=6/26 (prec=75.00%, sp=0, cf=0)`、`u/t/s/m=5/26`、`v=4/26 (prec=66.67%)`、`rules=0/26`。样本门槛 `<15/600/60/5` 全 `False`。`.cache/r21v/v09-blind-report.json`、`v09-risk.json` |
| V10 最终验收及交付 | `[x]` 已完成并验证 | `[FAIL]`（保持冻结归档） | 完成本报告、4 份文档同步、脱敏证据包 `.cache/R21-T2v-review.zip` 与受审 GitHub 同步；`R21-T2u-frozen` 与 `T3` 保持冻结。 |

---

## 3. W4 AI 原理图自动绘制前后对比

脚本：[`r21v_sch_autopage.mjs`](../scripts/schematic/r21v_sch_autopage.mjs)、[`r21v_sch_verify.mjs`](../scripts/schematic/r21v_sch_verify.mjs)。全部为**离线草稿与核验产出**，未写入 EasyEDA Pro 客户端。

| 工程 ID | 工程标题 | 页数（前→后） | 作用域数 | 模块数 | 器件（前/后） | 连接引脚/线触点 | 网络（前/后） | 跨页端口 | 碰撞总数 | 离线通过 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `epro_2c7f62aba0a1` | STM32 电赛单片机开发板 | 3 → 9 | 1 | 9 | 105 / 105 | 497 / 497 | 136 / 136 | 100 | 0 | `true` |
| `epro_c8e8f1039f1b` | Power Ultra 高精度迷你数控电源 | 2 → 12 | 2 | 12 | 147 / 147 | 463 / 463 | 122 / 122 | 31 | 0 | `true` |
| `epro_fc6c3b37089c` | ESP32S3 86盒开发板带触摸 | 2 → 7 | 1 | 7 | 82 / 82 | 294 / 294 | 96 / 96 | 32 | 0 | `true` |
| `epro_571a9267c2ef` | MOONPILOT H743 飞控&电调套装 | 18 → 38 | 6 | 35 | 485 / 485 | 1,767 / 1,767 | 471 / 471 | 280 | 0 | `true` |

- **通用排版修复记录**：首跑 `epro_fc6c3b37089c` 检出 2 处导线穿器件（`U2.38/39` 穿过 `R5`），根因为非对称 IN/OUT 引脚数溢出预设 `bodyH`。已在 `r21v_sch_autopage.mjs` 改为按实际引脚堆叠高度 `actualBodyH`（最小节距 ≥10 单位）计算包围盒，复跑后 4/4 工程全部达到 `componentOverlap=0, labelOverlap=0, wireThroughComponent=0, titleBlockIntrusion=0, outOfBounds=0`。

## 4. W4 自动分页及排版验证报告

- 全部 4 个工程均实现：按功能模块自动分页（电源、MCU、时钟、复位/启动、调试、通信、驱动、接口等）、跨作用域同名网络零合并（`crossScopeMerged=0`）、跨页端口自动配对（总计 `443` 端口）、精确网表一致性（`missingNetsCount=0, extraNetsCount=0, diffNetsCount=0`）以及调整前后 SVG 可视化输出（`beforeSvgCount / afterSvgCount` 均齐全，存于 `.cache/r21v/w4/<boardId>/index.html`）。
- 边界说明：W1 实机验证（`verify-robot-reflow.mjs`）仍保留 EasyEDA 客户端阻断（exit 2：`ATTRMATCHCODE`、`Netlist Error`），W4 尚未执行实机写图验证。

## 5. W5 / V05 / V06 电路设计逻辑推理专项报告

- **专项核验结果**（`.cache/r21v/w5-logic-audit.json`）：
  - **`1421 USB4`**：`4/4` 完整命中（`DN=5,12`、`DP=4,11`、`CC2=10`、`CC1=3`），均附 1-hop/2-hop 上游 `RN4` + `U7` 可见证据边；`U7` 第 38/39 脚遮蔽测试 `self_leak=false`。
  - **`906 继电器线圈`**：`32/32` 专项命中（`coil_906_v` 在 V08 报 `[32, 35]`，因分母含 3 条非 TQ2 K-ref 引脚，32 条 TQ2-24V 线圈全部命中）。
  - **两处 T2u 新增拆分清零**：`1714 U2`（`TESTEN` 工厂测试脚防护）与 `1715 U_RST`（电压监控 `SENSE/PREN/CLRN` 防抢脚隔离）复核均为 **`splits=0, conflicts=0`**。
  - **重点观察板复核**：`1127=18/102`、`1202=2/4`、`1304=31/45`、`1324=23/127`。
  - **历史提示与补答归因**：Codex `u-review.json` 全部 **8 条**提示（6 条 `usb-needs-contract`、2 条 `check-strap-or-sense`）与 W3 `disagreements.json` 全部 **9 条**补答（仅 1 条真阳性，其余 8 条因无 2-hop 证据、晶振互补混淆或弱特征噪声）均已完成逐条归因并标记 `allow_training=False`。
  - **`lost13` / `original17`（V08）**：`lost13_v_status = {'abstain': 11, 'hit': 2}`（保住 `21 H2` 并新增 1 命中，误荐 `0`）；`original17_v_status = {'wrong': 2, 'abstain': 13, 'partial': 2}`（拆分 `0`）。

## 6. 真实器件知识库扩充报告 & 7. 数据手册解析验证报告

- 知识库文件：[`scripts/schematic/r21v_knowledge.json`](../scripts/schematic/r21v_knowledge.json)（SHA-256 = `4a04d118d80c2dc3e8d8ad8e85e97bca15b864e6c0406e28fc11c2c4b3f47b14`）。
- 解析报告：`.cache/r21v/kb-report.json`。
- **内容与溯源**：
  - 保留并复验 **15 条** TI/ST/Panasonic/Toshiba/Diodes/ADI PDF 精确引脚契约。
  - 通过官方 `wmsc.lcsc.com` REST API 实时查询 **75** 个高频训练器件，成功补全 **68/75** 条真实元数据与官方 PDF 数据手册 URL；其余 **7 条**（`C9900148259`, `C356849`, `C19269238`, `C2828498`, `C9900000389`, `C9900004571`, `C46970`）返回 `empty_result`，诚实标注缺失，零伪造。
  - 训练集中共有 `232` 个唯一 LCSC 料号，后续仍需扩充人工复核的封装级引脚契约与页码摘录。

## 8. 真实训练数据扩充与质量报告（V03 + V04）

- 证据：`.cache/r21v/train-manifest.json`、`quality-report.json`、`quarantine.csv`、`v03-available.json`、`v09-available-frozen.json`。
- **发现与分池**：通过 `r21v_discover_pool.py` 扫描 `364` 棵排除既有 `2,393` 作者后的裸 GitHub 树，获得 **14 个**全新未曝光唯一作者仓库（`4` `.epro2` + `10` `.epro`），按元数据互斥划分：`v03=8`（`1801..1808`, `mcu=3`）与 `v09=6`（`1901..1906`, `mcu=2`）。
- **入库统计**：
  - 基础合规训练集：`1,618` 条。
  - V03 入库：`4/8` 工程有效（`1802, 1803, 1806, 1807`），新增 **`+173` 条**合格任务（门禁拦截 `0`，`mcu=71`, `multi=11`）。
  - 合并有效训练集：**`1,791` 条**（`35` 外部工程家族，折外 `1,018` 条）。
  - 隔离/拒绝：`4/8` V03 候选工程未能提取合格网络任务，全部如实记录。
- **质量控制**：强制执行 `source_sha256`、`blacklist_smart_traffic_51`、`owner_repo_dedup`、`bom_jaccard_lt_0.45_inter_and_intra`、`endpoint_signature_dedup`、`epro2_parse_integrity`、`symbol_pin_mapping`、`power_gnd_sanity`、`multi_pin_completeness`、`zero_leak_vs_1_1725`。
- **缺口披露（`[!]`）**：因未认证 GitHub Search API 限制（`10 req/min`）与公开 `.epro/.epro2` 稀缺，未达建议目标（`20` 新家族 / `800` 新任务 / `200` MCU / `100` 多脚）。

## 9. 神经网络训练报告（W6.4 + V07）

- 模型脚本：[`r21v_gnn.py`](../scripts/schematic/r21v_gnn.py)、[`r21v_train.py`](../scripts/schematic/r21v_train.py)、[`r21v_joint_decoder.py`](../scripts/schematic/r21v_joint_decoder.py)。
- 模型文件哈希（仅本地留存，不上传）：
  - `.cache/r21v/models.json`：`9dbfb0748015938a811186ef019fa44bbea842475709fc7a34bf058d7bd3774c`
  - `.cache/r21v/gnn-bundle.pt`：`82f715d4167ca64b5be0aedfec64fc6ee0866583241c5db916a901f96a24fa32`
- **关键架构改进**：
  1. `CircuitPinGNN`：14 维电路逻辑特征 + 同器件兄弟脚池化 + 对端上下文池化，针对本机 Windows PyTorch `2.2.2+cpu` ONNX/Dynamo 原生崩溃问题，沿用 `torch.no_grad()` 内显式手动 AdamW 更新。
  2. 原子槽匈牙利联合解码器（`joint_hungarian`）：取代 Codex W3 的扁平阈值切分（`>=max-0.20`），在单器件所有任务上强制互斥分配与弃答门控，彻底根除重复占脚。
  3. 断点续训：已保存 8 个分折检查点（`.cache/r21v/checkpoints/gnn_fold{0..3}_s{42,137}_n*.pt`），总训练耗时 `1,051.2s`，exit 0。
- **稳定性与留出验证**：
  - 种子方差：`seed 42 = 225/1,018`、`seed 137 = 218/1,018`。
  - 未见 MCU 型号留出（`train_n=1,230`, `eval_n=315`）：**`hit=6/315 (iss=14, prec=42.86%, top3=68, sp=0)`**，超过历史 `T2u`（`2/140`）。

## 10. 新旧模型性能对照报告 & 11. 模型消融实验报告

### 10.1 扩充后 1,018 条外部四折折外消融（`.cache/r21v/ablation.json`）

| 方案 | 命中 / 1,018 | 发出 | 覆盖率 | 发出准确率 | Top3 | 宏平均 | 多脚完整 / 73 | 拆分 | 冲突 | 危险 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `rules_only` | 51 | 56 | 5.50% | 91.07% | 461 (45.28%) | 0.0406 | 11 | 0 | 0 | 0 |
| `t2u_blend_old_policy` | 175 | 360 | 35.36% | 48.61% | 562 (55.21%) | 0.2040 | 19 | 2 | 0 | 0 |
| `t2u_blend_new_v_policy` | 175 | 360 | 35.36% | 48.61% | 562 (55.21%) | 0.2040 | 19 | 2 | 0 | 0 |
| `v_feat_only` | 164 | 350 | 34.38% | 46.86% | 559 (54.91%) | 0.1900 | 19 | 1 | 0 | 0 |
| `gnn_only_joint_hungarian` (`tau=0.35`) | **135** | 259 | 25.44% | **52.12%** | 536 (52.65%) | 0.1709 | 16 | **0** | **0** | **0** |
| **`v_hybrid_pick`** (`k0.15/l0.15/n0.30/v0.25/g0.15`, `tau=0.4`) | **144** | 250 | 24.56% | **57.60%** | **578 (56.78%)** | 0.1714 | 17 | **0** | **0** | **0** |

### 10.2 原 845 条折外基线对照

| 方案 | 命中 / 845 | 发出 | 发出准确率 | 多脚完整 / 62 | 拆分 | 冲突 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Codex W3 1-hop GNN（原始） | 96 | 845 | 11.36% | 7 | 4 | 731 |
| Codex W3 Joint | 55 | 114 | 48.25% | 4 | 0 | 0 |
| `T2u` 原参考 | 131 | 311 | 42.12% | 17 | — | 0 |
| **`v_hybrid`（本轮）** | **126** | 212 | **59.43%** | 15 | **0** | **0** |

- **关键发现**：`CircuitPinGNN + Hungarian` 相比 Codex W3 1-hop GNN 将冲突从 `731` 彻底清零，并在原 845 折外与 V09 盲测上均超越 `W3` 与 `W3_joint`。但 `v_hybrid` 的 `tau=0.4` 阈值牺牲了覆盖率换取更高精确率（`57.60%`–`81.93%`），导致绝对命中数低于 `t2u_blend`。

## 12. 全新工程独立盲测报告（V09）

- 锁定文件：`.cache/r21v/lock.json`（SHA-256 = `93057bb03648d58bce89136c4024746762fbe3879342a651b9ede505777930a7`）。
- 预注册候选：`6` 仓（`1901..1906`），最终有效 **`2` 仓**（`1901 Kevin-2450/-UPS-`, `1906 CynixPub/CyMouse`，均为 `.epro` v1），共 **`26` 条**独立任务、`1` 条多脚、`1` 个 MCU 工程。其余 4 仓因 `no_eligible_network`（`1902`）、`extract_err`（`1903`）、`qualify_err`（`1904`, `1905`）如实记阻断。
- **独立核分保障**：修复 `r21v_independent_scorer.py` 的 `.epro` v1 `.epcb` 偏移索引（`ATTR`: `arr[3]/arr[7]/arr[8]`, `PAD_NET`: `arr[1]/arr[2]/arr[3]`）后独立重算；**未改动任何封存预测与 `lock.json`**，`sealed_verified=True`、`scorer_imports_model=False`。

| 方案 | 命中 / 26 | 发出 | 覆盖率 | 发出准确率 | 多脚完整 / 1 | 拆分 | 冲突 | 宏平均 | 去最大工程 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `rules` | 0 | 0 | 0.00% | 0.00% | 0 | 0 | 0 | 0.0000 | 0/11 |
| `m` | 5 | 11 | 42.31% | 45.45% | 0 | 0 | 0 | 0.2152 | 4/11 |
| `t2n_strict` | 5 | 12 | 46.15% | 41.67% | 0 | 0 | 0 | 0.2152 | 4/11 |
| `s` | 5 | 10 | 38.46% | 50.00% | 0 | 0 | 0 | 0.2152 | 4/11 |
| `t` | 5 | 8 | 30.77% | 62.50% | 0 | 0 | 0 | 0.2152 | 4/11 |
| `u` | 5 | 10 | 38.46% | 50.00% | 0 | 0 | 0 | 0.2152 | 4/11 |
| **`gnn`（本轮 `CircuitPinGNN`）** | **6** | 8 | 30.77% | **75.00%** | 0 | **0** | **0** | **0.2727** | **6/11** |
| `v`（本轮混合） | 4 | 6 | 23.08% | 66.67% | 0 | 0 | 0 | 0.1818 | 4/11 |

- **源网表风险扫描**（`.cache/r21v/v09-risk.json`）：扫描 `412` 条网络，检出 **`22` 条** `duplicate_terminal` 提示（`1901: 21`, `1906: 1`），无其他危险规则命中。
- **盲测门禁判定**：**`[FAIL]`**——`projects_ge_15=False (2)`、`tasks_ge_600=False (26)`、`multi_ge_60=False (1)`、`mcu_projects_ge_5=False (1)`。绝不将小样本盲测结果夸大为通过验证。

## 13. 全量历史回归报告（V08）

证据：`.cache/r21v/regression-summary.json`、`v08-*.csv`。

| 批次 | `rules` | `m` | `t2n_strict` | `s` | `t` | `u` | `gnn`（本轮） | **`v`（本轮混合）** | `v` 增失（vs `u`） |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `all_6834` | 364 (88.1%) | 1,310 (sp=35) | 1,270 (sp=31) | 1,210 (sp=5) | 1,210 (sp=1) | 1,207 (49.7%, fl=108, sp=0) | 1,085 (52.2%, sp=10) | **973** (61.8%, fl=98, **sp=0, cf=0**) | +192 / -426 |
| `c1401_493` | 41 | 113 | 127 | 90 | 96 | 100 (fl=31) | 95 (sp=1) | 78 (54.6%, fl=26, sp=0) | +10 / -32 |
| `p906_855` | 42 | 120 | 140 | 155 | 153 | 158 (60.8%) | 58 (57.4%) | 68 (**81.9%**, sp=0) | — |
| `ret364` | 36 | 97 | 82 | 65 | 69 | 67 (67.0%) | 64 (sp=1) | **77** (**78.6%**, fl=13, sp=0, macro=0.2952) **[PASS]** | +19 / -9 |
| `ret526` (含 `1613`) | 25 | 151 | 148 | 153 | 151 | 173 (fl=22) | 149 (66.5%, fl=20, sp=1) | 92 (59.0%, fl=17, sp=1) | +27 / -108 |
| `ret526` (去 `1613`) | 25 | 76 | 85 | 77 | 77 | 94 (macro=0.2541) | 114 (macro=0.2915) | 89 (61.4%, macro=0.2815) | — |
| `ret673` | 37 | 138 (macro=0.2672) | 114 | 104 | 103 (macro=0.2194) | 97 (37.9%, fl=13, sp=2, macro=0.1424) | **111** (56.1%, fl=13, sp=2, macro=0.2980) | 95 (**60.9%**, fl=12, sp=1, **macro=0.2397 [PASS]**) | +19 / -21 |

- **V08 仅余 2 处拆分根因定位**：
  1. `ret526`：`1607 U5` 真实 `['1','2','4']` / `['6']` → `v` 预测 `['1','2']` / `['4']`（3 脚同组被切分）。
  2. `ret673`：`1724 X1` 真实 `['3','4']` / `['2']` / `['1']` → `v` 预测 `['2','4']` / `['1']` / `['3']`（晶振外壳接地引脚顺序与常见 2/4 接地封装存在差异）。
- **门禁判定**：**`[FAIL]`**——`all_6834_split_0=True`、`all_6834_conflict_0=True`、`ret364_ge_69=True`、`ret673_macro_ge_t2t=True` 通过，其余绝对命中项因 `tau=0.4` 保守弃答未达放行线。所有 5 组 `deltas_v_vs_u` 净变化恒等式均 `identity_ok=True`。

## 14. 模型自主学习闭环验证 & 15. 退化拦截与回滚验证（W6.5）

证据：`.cache/r21v/registry/registry.json`、`registry/error-archive.json`、`scripts/schematic/r21v_self_learn.py`。

- **版本登记与准入测试**：
  - `Codex-W3-PinGraph-1hop` → **自动拦截（`allow_promote=False`）**：检出 `conflicts=731`、`splits=4`、`dangerous=2`、命中 `96<131`、多脚 `7<17`、精确率暴跌 `0.1136<0.4212`。
  - `Codex-W3-Joint` → **自动拦截（`allow_promote=False`）**：命中 `55<131`、多脚 `4<17`。
  - `synthetic_self_label_reject` → **自动拦截（`allow_promote=False`）**：严禁模型自标注预测回灌训练。
  - `R21-T2v-hybrid` → 仅 OOF 门禁通过（`allow_promote=True`），但因 V08/V09 验收未全绿，保持 `status=shadow_candidate, promoted=False`。
- **回滚实测**：模拟候选 `Codex-W3-PinGraph-1hop` 触发退化后自动执行 `auto_reject_and_rollback`，前后默认指针均保持 `active_default=R21-T2u-frozen`、`production_t3=FROZEN`，**`rollback_ok=True`**。

## 16. 未解决问题与剩余风险清单

1. **真实公开样本稀缺（P0）**：未认证 GitHub Search API 限流导致 V03 仅入库 `4/8`（`+173`）与 V09 仅 `2/6`（`26` 任务），远低于统计显著性要求的 `15` 工程/`600` 任务。
2. **覆盖率 vs 精确率权衡（P0）**：`joint_hungarian` + `tau=0.4` 显著抬高了精确率（`60.9%`–`81.9%`），但在 `6834` / `906` / `526` 上过度弃答。
3. **MCU 引脚与固件契约缺口（P0）**：未见 MCU 留出虽从 `2/140` 提至 `6/315`，但缺乏独立固件宏定义/设备树支撑，难以判断纯数字 GPIO 设计意图。
4. **V08 残留 2 处拆分（P1）**：`1607 U5`（3 脚同组）与 `1724 X1`（晶振非常规脚序）。
5. **历史 `lost13` 11 项缺证（P1）**：21/25/32/36 原仓库缺乏独立线束图与连接器配对视图，禁止按原网表背答案。
6. **器件知识库覆盖率（P1）**：`68/75` 已拉到官方元数据与 PDF URL，但尚有 `7` 款为空、且多数器件缺少页码级人工核实的引脚角色矩阵。
7. **EasyEDA 客户端 W1 阻断（P1）**：`verify-robot-reflow.mjs` 仍报 `ATTRMATCHCODE` 与 `Netlist Error`，W4 暂未实机写入。
8. **V09 源网表 `duplicate_terminal` 提示（P2）**：`412` 网中 `22` 条触发重复端子（主要集中在 `1901` 多焊盘 MOSFET），需区分封装并焊盘与源图重复连线。

## 17. GitHub 同步记录

- 起始基线提交（Codex）：`d3246f459029c542280f416daaadf23eec61b27a`
- 同步前远端 HEAD：`06d3ae7917328a6f92405cdc9f964359bbcfd961`
- 同步仓库：`.cache/github-sync-r21` → `origin/main`（非强推；仅白名单 `scripts/schematic/r21v_*.py|mjs`、`r21v_knowledge.json` 及 5 份文档；严格排除 `.cache/`、`.epro/.epro2`、`.pt/.npz`、`models.json`、PDF 及凭据）。
- 推送后远程 SHA 将核对并追加至 [`docs/HANDOFF.md`](HANDOFF.md) 末尾。

## 18. 可独立复现的测试命令与证据路径

```powershell
Set-Location E:\LCEDA-main\LCEDA-main
$py = "C:\Users\31569\anaconda3\python.exe"
$env:PYTHONPATH = "scripts\schematic"

# W1 复现（预期第 2 条 exit 2 保留客户端阻断）
node designs/TideBot/evidence/hand-v4/plan.mjs
node scripts/schematic/verify-robot-reflow.mjs

# V01–V02 基线与退化诊断
& $py scripts/schematic/r21v_baseline.py
& $py scripts/schematic/r21v_diagnose_673.py

# W4 自动分页与碰撞核验
node scripts/schematic/r21v_sch_autopage.mjs
node scripts/schematic/r21v_sch_verify.mjs

# W5 / V05–V06 知识库与逻辑专项
& $py scripts/schematic/r21v_w5_v06_audit.py

# W6 / V07–V08 训练、消融、自学习与全量回归（耗时长）
& $py scripts/schematic/r21v_train.py
& $py scripts/schematic/r21v_self_learn.py
& $py scripts/schematic/r21v_eval.py

# V09 独立核分与源网表风险扫描（零模型导入）
& $py scripts/schematic/r21v_independent_scorer.py
& $py scripts/schematic/r21v_audit.py
```

---

## 十问诚实总结（回应专项交付要求）

1. **AI 是否能够独立规划规范的原理图？** — **部分可以（离线拓扑重排/分页已达标，从零创图未达标）**。对已有真实原理图，W4 已在 4 个独立多页工程（最高 485 件 / 1,767 脚 / 38 页 / 6 作用域）实现 0 碰撞、网表 100% 一致的离线自动分页与 SVG 渲染；但从自然语言需求独立生成完整新电路仍需器件选型与规则闭环补强。
2. **AI 是否能够理解真实电路设计意图？** — **有限理解，远未成熟**。对标准拓扑（USB 差分/CC、继电器线圈、LDO 反馈、TESTEN/监控 IC 防抢脚）已具备可解释的 1–2 跳推理能力；但对缺少固件/线束契约的纯数字 GPIO 与自定义板级连接器，仍缺乏可靠意图理解。
3. **AI 是否能够合理选择元器件及外围参数？** — **尚不能独立完成工程级选型与参数计算**。目前仅建立了 `15` 条精确 PDF 契约与 `68/75` LCSC 官方手册元数据检索链路，尚未形成电压/电流/热耗/容值降额的自动计算验收闭环。
4. **AI 是否能够识别并纠正错误电路？** — **具备离线预警与冲突拦截能力**。可稳定识别重复占脚、多引脚拆分、USB 无 2-hop 证据误连、监控 IC `SENSE` 抢脚与 `duplicate_terminal` 等风险；但在自动改图前必须人工复核，不能自动写回真实用户工程。
5. **AI 是否能够处理复杂多引脚连接？** — **明显改善但仍有边界漏洞**。原子槽匈牙利解码器彻底清除了 W3 的 `731` 共享脚冲突以及 `1714 U2` / `1715 U_RST` 拆分，在 `all_6834` 与 `1,018` 折外实现 `splits=0, conflicts=0`；但在 V08 历史集仍残余 `2` 例边缘拆分（`1607 U5`、`1724 X1`）。
6. **神经网络是否真正优于原有规则算法？** — **在覆盖率与泛化上优于纯规则，但尚不足以全面替代混合策略**。纯规则在 `1,018` 折外仅 `51/1,018`（V09 盲测 `0/26`），而 `CircuitPinGNN + Hungarian` 达到 `135/1,018`（`sp=0, cf=0`）并在 V09 取得最高 `6/26 (prec=75.00%)`；不过在 `all_6834` 等大批量历史回归中，其总命中（`1,085`）仍低于规则+传统特征混合的 `T2u`（`1,207`）。
7. **神经网络是否具备跨工程泛化能力？** — **具备初步泛化，尚未通过大样本盲测**。未见 MCU 留出从 `2/140` 提升至 `6/315 (prec=42.86%, sp=0)`，并在 `ret364`（`77` vs `67`）与 `ret673` 宏平均（`0.2397` vs `0.1424`）及 V09 盲测上体现出正收益，但受限于独立工程样本规模，远不足以宣称泛化成熟。
8. **自主学习是否能够稳定提高性能？** — **安全闭环已就绪，性能单调提升尚未验证**。版本登记、自标注拦截、退化检测与自动回滚均已实测通过（`blocked_w3=True, rollback_ok=True`）；但因真实数据新增仅 `+173` 条且缺少多轮增量样本，尚无法证实持续学习能稳定拉升绝对命中率。
9. **哪些功能已经达到实际使用要求？** — ① **离线多页原理图智能分页与 SVG 审阅草稿**（W4，4/4 零碰撞、零网表差异）；② **离线电路风险审查与冲突拦截**（重复占脚、USB 角色/缺组、继电器线圈、监控 IC 绑带警告）；③ **可追溯官方 LCSC 手册查询与模型退化自动回滚框架**。
10. **哪些功能仍不能投入实际生产使用？** — ① **全自动无人值守原理图绘制/改图写回 EDA 客户端**；② **用 `R21-T2v-hybrid` 或 `CircuitPinGNN` 替换线上默认模型 `R21-T2u-frozen` 与 `T3`**；③ **缺乏固件/线束契约时的纯数字引脚与板间连接器自动配线**；④ **缺少计算依据的电源/外围器件自动选型**。

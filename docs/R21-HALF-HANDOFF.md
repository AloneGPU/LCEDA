# R21 原理图、推理与学习交接 · 2027-01-01

反重力待签收。六个工作包已执行前三个，属于阶段分工，不能折算为产品完成度。暂停主子 Agent 架构升级。复用 [T2v 原工单](R21-T2S-ANTIGRAVITY.md#r21-t2v-整改工单) V01–V10 的全部门槛。仅真实工程，排除模拟、智慧交通及 51 最小系统板及其别名、派生和副本。没有来源或授权证据则隔离。禁止修改用户画布、robot、PCB、3102、当前默认模型。禁用 EDA 内置布线。禁止发布私有数据、缓存和权重。

## Codex 已执行 W1–W3

1. **W1 既有图纸自动重排与实机验证。** scripts/schematic/reflow-page.mjs 支持原点 A4、指定分区和水平扇出，pin-incidence.mjs 对照实测符号相对坐标逐脚比对线段。robot 三页重排，第四页保持，四页重开 225 个引脚接触一致、43 网与 225 个带网焊盘一致。实录 J2 断线反例可拦截。范围仅适配已有分区，尚不能自动生成任意新图。客户端剩一条属性警告、一条网表错误，不放行。证据保留在本机 designs/TideBot/evidence/hand-v4/STATUS.md。
2. **W2 逻辑审查与联合分配。** r21_logic_review.py 和 r21_joint.py 分别检查 USB 角色和缺组、供电回流、NC、控制绑带、占脚，以及带弃答的整组分配。审查输入仅作用域、候选、脚名和对端，标签只用于计分。真实历史 R/S/T/U 各 493/364/526/673 项。R 标出 2 个 USB 缺组，均原本错误。U 标出 8 项，其中 5 错 3 对，均属提示，不能自动删改。SENSE、PRE_N 等需要器件证据，不能推定应接电源。重复占脚标记冲突双方，不能认为双方均错。
3. **W3 神经网络离线训练和拒绝替换。** r21_graph_candidate.py 以候选脚、同器件脚集合和已知对端作一跳聚合。真实 1654 项剔除 33 重复、3 不完整后 1618 项。按家族四折，外部 31 族共 845 项，分折 52/264/225/304，种子 42，32 轮。与原 T2u 折外表逐行核对家族、板、PCB、目标及参考集合。仅历史交叉验证，无新盲测。两遍 oof.json SHA-256 相同，437cd60714c642370354fa8045b60cc6de80d712c05bfeca2db79838588c96d0。训练输入指纹见 metrics.json。PyTorch 本机默认优化器加载 ONNX 时原生崩溃，采用显式 AdamW 更新，不修改系统环境。

|同批方案|发出|完整命中 / 845|多脚完整 / 62|
|---|---:|---:|---:|
|T2u 原模型|311|131|17|
|一跳网络|845|96|7|
|联合分配|114|55|4|
|仅补原模型弃答|320|132|17|

原始网络有 731 条涉及冲突，联合分配为 0，覆盖明显退化。补答 9 项仅对 1 项，禁止启用。disagreements.json 的 9 条只供复核，不得自标注回灌。全部候选只离线保存，未接入写图。

### 本机复现

依赖同一工作区已有的 T2s/T2u 等历史脚本、真实缓存和客户端复读件。公开仓库不含所有依赖与私有数据，缺失时停止并列明。先封存 .cache/r21-graph-candidate 再复跑，禁止覆盖 T2u 基线。

~~~powershell
node designs/TideBot/evidence/hand-v4/plan.mjs
node scripts/schematic/verify-robot-reflow.mjs
python scripts/schematic/r21_graph_candidate.py
python scripts/schematic/r21_logic_review.py
Get-FileHash .cache/r21-graph-candidate/oof.json
~~~

第二条预期退出 2，保留客户端阻断。训练和审查均应退出 0。核对 quality.json、metrics.json、audit.json 和各批 review.json。带标签文件不得作为推理输入。

## 反重力后半程

**正式签收（2027-01-01 22:36 +08:00）**：负责人 Antigravity（反重力），基线提交 `d3246f459029c542280f416daaadf23eec61b27a`，W3 复现基线 `.cache/r21-graph-candidate/oof.json` SHA-256 = `437cd60714c642370354fa8045b60cc6de80d712c05bfeca2db79838588c96d0`，执行顺序 `V01–V02 → W4 → W5/V05–V06 → V03–V04 → W6/V07 → V08 → V09 → V10`。只新增 `scripts/schematic/r21v_*`、`docs/R21-T2V-REPORT.md` 与 `.cache/r21v/`，不改冻结基线、robot、AI蜂箱、PCB、3102 或默认模型。

先在原工单及 HANDOFF 末签收，记录负责人、时间、基线哈希、数据范围。只新增 scripts/schematic/r21v_* 与 .cache/r21v/，不改以上基线。每次里程碑记录命令、样本、前后指标、证据路径、阻断与下一项。

- [x] **W4 自动绘制，配合 V01–V04。** `r21v_sch_autopage.mjs` + `r21v_sch_verify.mjs` 已在 4 个独立真实多页工程上完成离线自动功能分区、A4/A3 智能分页、作用域隔离（`scope`）、跨页端口与前后 SVG 生成：`epro_2c7f62aba0a1`（3p→9p, 105/105 件, 497/497 脚, 136/136 网, 100 跨页端口, 0 碰撞）、`epro_c8e8f1039f1b`（2p→12p, 2 作用域, 147/147 件, 463/463 脚, 122/122 网, 31 端口, 0 碰撞）、`epro_fc6c3b37089c`（2p→7p, 82/82 件, 294/294 脚, 96/96 网, 32 端口, 0 碰撞；首跑检出 `U2.38/39` 穿 `R5`，已通过通用引脚堆叠包围盒 `actualBodyH` 修复归零）、`epro_571a9267c2ef`（18p→38p, 6 作用域, 485/485 件, 1,767/1,767 脚, 471/471 网, 280 端口, 0 碰撞）。**全部 4/4 `offlinePass=true`**（未写入客户端，证据：`.cache/r21v/w4/w4-summary.json`）。
- [x] **W5 电路逻辑，配合 V05–V06、V08。** 扩展真实 LCSC 公开手册库 `r21v_knowledge.json`（保留 15 条 TI/ST/Panasonic/Toshiba/Diodes/ADI PDF 精确契约 + 新增 `68/75` 款官方 REST 元数据与 PDF 手册链接，7 款未命中诚实标缺失不编造，SHA-256 `4a04d118d80c`）。新建零泄漏推理引擎 `r21v_circuit_logic.py`（支持 5.1kΩ Type-C Rd 下拉、分压反馈、SW 电感、UART TX↔RX 交叉、晶振互补对、TESTEN 与电压监控 IC `SENSE/PREN/CLRN` 防抢脚隔离）及原子槽匈牙利联合解码器 `r21v_joint_decoder.py`。实测：`1421 USB4 = 4/4`、`906 线圈 = 32/32`、**`1714 U2` 与 `1715 U_RST` 两组新拆分清零（`splits=0, conflicts=0`）**、`1127/1202/1304/1324` 全部复核完成，8 条 `u-review` 提示与 9 条 W3 补答均完成逐条归因并禁止自标注（证据：`.cache/r21v/w5-logic-audit.json`、`kb-report.json`）。
- [x] **W6 自学习与盲测，配合 V03–V04、V07–V10。** V03/V04 已完成（364 树→14 唯一作者 `.epro/.epro2`→互斥分池 V03=8 / V09=6，V03 入库 `4/8` 工程 `+173` 任务 / 总训练 `1,791`，缺口已如实披露）。V07 已完成（`1,018` 外部折外，`sp=0, cf=0, dng=0`）：`rules_only=51`, `gnn_only(CircuitPinGNN+Hungarian)=135 (prec=52.12%)`, `v_feat=164 (sp=1)`, **`v_hybrid=144/1,018 (prec=57.60%, top3=578, fl=17/73)`**, 未见 MCU 留出 **`6/315 (prec=42.86%, sp=0)`**；原 845 折外 `v_hybrid=126/845 (prec=59.43%)` vs `T2u=131/845` vs Codex `W3_GNN=96/845 (cf=731)`。W6.5 自学习闭环通过（`blocked_w3=True`, `synthetic_self_label_reject=True`, `rollback_ok=True`）。V08 全量回归完成（`[FAIL]`，`ret364=77 [PASS]`, `ret673 macro=0.2397>=T2t 0.2194 [PASS]`, `all_6834=973 (prec=61.78%, sp=0, cf=0)`, `ret526=92 (sp=1: 1607 U5)`, `ret673=95 (sp=1: 1724 X1)`）。V09 独立盲测完成（`[FAIL]`，样本不足 `2/6` 有效、`26` 任务、`1` 多脚、`1` MCU；`sealed_verified=True, scorer_imports_model=False`；`gnn=6/26 (prec=75.00%, sp=0, cf=0)`、`u/t/s/m=5/26`、`v=4/26 (prec=66.67%)`、`rules=0/26`；源风险 `412` 网 `22` `duplicate_terminal`）。**结论：保持 `R21-T2u-frozen` 默认模型与 `T3` 冻结，详见 [R21-T2V-REPORT.md](R21-T2V-REPORT.md)、[R21-T2W-REPORT.md](R21-T2W-REPORT.md) 与 [R21-T2X-REPORT.md](R21-T2X-REPORT.md)。**



### 2027-01-02 15:19 +08:00 · R21 T2y 已正式签收（Y01 执行完成）

- **负责人**：Antigravity（反重力）｜**基线提交**：`c6c1117a1334b469fbaec683ad0d895eb4b0d24e`｜**顺序**：`Y01→Y02→Y03→Y04→Y05→Y06→Y07→Y08→Y09→Y10`。
- **Y01**：`[x]` 执行完成 / `[PASS]` 独立复算精确一致。`scripts/schematic/r21y_baseline.py` 独立复算 `6,834` 项与 Codex 基线表零差异（`T2u=2429/1207/108/79`、`T2v=1575/973/98/59`、`T2w=1971/1030/101/59`、`T2x=1534/926/106/55`；`T2w→T2x` 保留 `911`/丢失 `119`（全为弃答）/新增 `15`/净减 `104`；旧盲测 `2202=8`、`2203=132`，`T2x=27/19, multi=0/3`）。证据：`.cache/r21y/{baseline.json,exclusions.json,lineage.csv}`。
- **Y02–Y03 `[x]` / `[PASS]`（离线）**：全部 59 实例经 LCSC 官方 REST `paramVOList` + PyMuPDF PDF 核验（`BEFORE fail=7 / 5 跨板冲突 → AFTER verified=51, pending_datasheet=8, fail=0, cross_conflicts=[]`）；另检出并修正 `C105998`/`C136841`/`C124377`/`C129211`/`C2197`/`C12674` 与 `ULN2803CDWR` SOIC-20 脚位（`TI SLRS076B p.3`）。独立电气检查器 `BEFORE 14 高危 → AFTER 0 高危 / 10 待确认 / 2 警告`（客户端 ERC/实测未执行）。
- **Y04/Y06 `[x]`**：通用可组合 `r21y_nl_parser.py` + `r21y_circuit_synth.py` 盲评 3 份全新需求（`new01` 34 件 0 错、`new03` 21 件 0 错、`new02` SHT30 API 缺货诚实阻断；矢量 SVG/PDF 零碰撞，块/网覆盖 100%）。W4 4 工程重排回归 `4/4 offlinePass=true`（`25→66p`, `819` 件, `3,021` 脚，实测体面积利用率 `4.35%–6.41%`）。
- **Y05/Y07/Y08/Y09/Y10 `[x]`（总评 `[FAIL]`，冻结归档）**：详见 [R21-T2Y-REPORT.md](R21-T2Y-REPORT.md)。取消强制 `w_g>=0.10` 下限后，`y_std_rep_v_heavy`（`standard_plus_repair`）在 `1,018` 折外达 **`185/1,018`（`845=156`, `sp=0, cf=0`）**；全量 6,834 从 T2x **`926 → 1,269 (+343, fl=116/473 新高, lost426=336/426, cf=0)`**，门禁 **`2/13 → 6/13 PASS`**；`525 U12` 与 `1724 X1` 拆分清零，`1123 U11/U12=['2','3']`，`32 H3_wrong=0`，`USB4=4/4`，`906 coil=0/119`（余 2 处新拆分 `726 U3`/`1204 U9`）。`2301+` 新盲测 29 仓→3 仓/5 文件（2 仓 BAD 剔除，`2301` `qualify_err:1`），零模型导入核分诚实判 `FAIL_INSUFFICIENT_NEW_BLIND_SAMPLES`。已推送 **`53b8678efc2cc8fa6b54a14e5985349dca002d1e`**。**保持 `R21-T2u-frozen` 默认模型与 `T3` 冻结。**


### 2027-01-02 20:42 +08:00 · R21 T2z 已正式签收（执行中）

- **负责人**：Antigravity（反重力）｜**基线提交**：`53b8678efc2cc8fa6b54a14e5985349dca002d1e`｜**执行顺序**：`Z01 → Z02/Z03 → Z04 → Z05 → Z06 → Z07 → Z08 → Z09 → Z10`｜**新增文件**：`scripts/schematic/r21z_*`、`.cache/r21z/`、`docs/R21-T2Z-REPORT.md`。保持 `R21-T2u-frozen` 默认模型与 `T3` 冻结，永久排除智慧交通、51 最小系统板及所有衍生。

### 2027-01-02 21:22 +08:00 · R21 T2z 已执行完成（`7/13` 门禁 / 盲测缺样 `[FAIL]`）

- 详见 [R21-T2Z-REPORT.md](R21-T2Z-REPORT.md)。
- **Z01 `[PASS]`**：`r21z_archive_views.mjs` 修复空白 `PAD_NET` 隐藏 bug（`2301`: `0→42` 物理/`0→8` 接受，干净历史板 `10/10` 一致，`blind12`/`blind15` 同源修复）。
- **Z02/Z03/Z08/Z10 `[FAIL]` 样本不足**：35 仓探测得 6 个已核验许可 `.epro` v1（10 文件）+ 7 个 `.epro2` v2（`<15` blind、`0/20` train），`weights_updated=false`，`lock.json` 冻结后在开包前止步（`FAIL_SAMPLE_SHORTFALL_OR_GATE`）。
- **Z04/Z05 `[PASS]`（离线）**：`57/59` PDF+参数已验证（`C165948` 待 OCR、`C72043→C12624`、4 个 Sensirion 均为 `200/null` 目录限制、备选 `AHT20-F`）；3 份全新需求含 `DW01A` / `SMBJ15A` / `SMAJ28A` 与 `MODEL_REGEX` 校验 `3/3 PASS_OFFLINE_DRAFT`。
- **Z06/Z07/Z09**：Z07 紧凑分页 **`66p → 20p / 443 → 313 跨页端口 (-29.3%) / 0 碰撞 0 差异`**；Z09 **9 批全量 `sp=0, cf=0, 116/116` 保护**（`726 U3`/`1204 U9`/`1517 IC2` 全消拆，`all_6834=1268/6834`, `gates=7/13`）。保持 `R21-T2u-frozen` 默认模型与 `T3` 冻结。

- **GitHub 远程提交**：`5e9db0f26c0d4f41a051bba9f4478aa5456a9e7c`（`1a64645..5e9db0f main -> main`，26 文件，安全扫描通过，无强推）

### 2027-01-02 21:44 +08:00 · R21 T2z 续推闭环（`.epro2` 通用解析 + 独立 ERC 过压拦截 + `58/59` + `22p` 零重叠）

- 详见 [R21-T2Z-REPORT.md](R21-T2Z-REPORT.md)。`.epro2` 通用适配器 `0/0/0/0` 验证通过；`blind-v2`（克隆前冻结 18 仓 / 17 作者）实测解析 **`28/31`（`23` v1 + `5` v2）、`14/15` 合格作者、`9/5` MCU、`1,394` 合格网 / `7,140` 端点**（差 1 作者未开包）。`2301` 完整定位 `USB1/U1/H1` + `14` 件 `bad_lcsc:EMPTY`；`Z04` `58/59`（`C165948` 视觉复核完成）；`Z05` 零模板 + 独立 ERC 实测拦截并修复 `SKU_VALUE_MISMATCH` 与 `CAP_OVERVOLTAGE`（`C19702 10V→C13585 50V`），**6/6 `err=0, hi=0`**；`Z07` **`22p` / 6 项真实渲染几何全 `0`**（视觉复核诚实保留非生产级图面缺口）。`Z08` `weights_updated=false`、`Z09` 沿用 `1268/6834, sp=0, cf=0, 116/116, 7/13`，`R21-T2u-frozen` 与 `T3` 冻结。

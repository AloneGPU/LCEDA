# 豆包接手执行单 R18 · 真实 PCB 局部布线

## 2026-12-26 23:34 · R20 复测收口

- [x] 原第 14 项从固定铜与真实焊盘自动生成双线通道，索引 12 联合调整过孔与邻近走线。两个 S6 首选均双评通过，复读无新增断点、阻断或未验证项。独立检查最小间距分别为 0.152757 / 0.102182 mm，门限 0.1524 / 0.1016 mm。裕量小于 1 微米。[历史专项](../.cache/r20-final-old-result/results.json) · [自动方案 14](../.cache/r20/auto14.json) · [自动方案 12](../.cache/r20/auto12.json)
- [x] [全量实测](../.cache/r20-audit208/results.json) 208 项、1456 候选，连通 169、常规首选 146、逐网首选 148、双评首选 144，漏选和已通过任务退化均为 0。逐网硬错误候选 0，常规 12 条过孔判定分歧仍保留。P95 133.945 秒。42 项历史诊断集双评通过 28 项。类型检查与构建通过，仍有超过 500 kB 的分块。
- [ ] 晶振固定范围仍余 2 处。未指定铜段，自动选出 e300 换层，[24 个变体中 15 个离线通过](../.cache/r20-clock-final/summary.md)。已纠正非目标铜变更标识，e767 仍需客户端铺铜复核。未写 EDA。
- [ ] [39 项未连通队列](validation/R20-open39.csv) 已逐项更新。局部检查提示 9、85、91、92、156 存在受阻焊盘，仍需复核。索引 96 换序离线试验接通 4 网，仍有 5 个碎段警告和 1 个叠层警告，未并入自动成绩。另有 25 项连通但未过双评。

本轮仅用 takeover-clean-final 与 r17-old2。候选引擎 v2.8.0-r20 的 S6 局部优化依赖 Python，版本在 scripts/pcb-ml/requirements-refinement.txt。缺依赖或优化超时退回原候选。本机使用现有 Python 环境及 .cache/pcb-python 中的 Shapely。正式基准与专项原始数据分别在 .cache/r20-full208 和 .cache/r20-final-old。

## 2026-12-26 21:12 · Codex 接管 R19

- [x] 恢复退化前路由器，撤回 R18 窄通道实验与调试缓存，原版本保存在 .cache/codex-r18-2027。保留评估开关及晶振提案工具。新增 S6 短网优先偏移搜索。保护项 50、66、100 均双评通过，PA0、PA1 死端消除，86 仍有 3 处断点。
- [x] [真实全量复测](../.cache/r19-audit208/results.json) 共 208 项、1456 候选。连通 169，常规首选 145，逐网首选 147，双评首选 143，漏选 0。对比 R18 无任务丢失。逐网硬违规候选 0，常规仍有 12 条 SI-NO-VIA-01 差异待查。P95 124.301 秒。类型检查和构建通过，分块仍超 500 kB。
- [x] [原第 14 项离线提案](../.cache/r19-work/proposal14.json) 在原固定铜下优化 U0TX、GPIO18、GPIO21 路径，保留 GPIO40 连接。早期探索用过移动障碍的搜索种子，最终按原始 e115 复核，未改任何非目标铜。9 走线、4 过孔，最小间距 0.15276 mm，要求 0.1524 mm。[复核](../.cache/r19-work/review14.json) 无断点或新增阻断。复读命令 `node --import tsx scripts/pcb-ml/review-local-proposal.mjs r17-old2 .cache/r19-work/proposal14.json`。
- [ ] 索引 12 新增连通但有 DFM-VIA-02。[单独移孔提案](../.cache/r19-work/proposal12.json) 已通过整板离线检查，尚未通用化。历史第 14 项也只完成单板离线解。晶振固定范围仍有 2 断点，改层方案待 e767 铺铜复核。未写 EDA，未做官方 DRC，提案不计自动成绩。
- [ ] [剩余队列](validation/R18-routing-queue.csv) 单断点 19、双断点 14、三断点 5、四断点 1，另 26 项连通但双评未过。数据仅用 takeover-clean-final 和 r17-old2。

交接于 2026-12-26。先读根目录 AGENTS.md，再按下列顺序执行。你负责接手布线代码和复测，单人写入，同一文件不与其他端并改。每完成一批就更新 [总清单](EXECUTION-PLAN.md)、[实测台账](validation/pcb-ml-holdout-rectification.md) 和 [逐项工作表](validation/R18-routing-queue.csv)。未通过的项目保留失败原因和下一次验证方法。

## 01　先接住正在运行的回归

- [x] 16:20:54 本地时间已观察到 R17 完成 68/208（豆包 16:31 接手核查，R17 于 16:31 自然完成 208/208；start==end、33 项哈希一致）。先读 `.cache/r17-full208/progress.jsonl` 最新记录。运行时不要改源码、规则、先验及数据，不要重复启动。进度按唯一 task 数统计，不用最后一个 i 推算。结束后检查 plan、208 个 t*.json、start 和 end 的一致性。若中断，保留旧目录，确认没有运行中的同批进程再用新名称重跑。
- [x] 以下命令在项目根目录 PowerShell 执行（R17 未重跑，官方 audit 已执行并落盘 `.cache/r17-final208`，退出码 0，摘要见本节末“豆包实测批注”）。审计会调用当前评分器，先核对 start 中所有文件的 SHA-256，尤其是 pcbCandidateEval.ts。哈希发生变化就停止同版本比较。

```powershell
$run = '.cache/r17-full208'
$p = Get-Content "$run/progress.jsonl" -Encoding utf8 | ForEach-Object { ConvertFrom-Json $_ }
($p.task | Sort-Object -Unique).Count
Test-Path "$run/end.json"
# 仅在正常结束且收齐 208 项后执行
node --import tsx scripts/pcb-ml/audit-real-routing.mjs r17-full208 r17-final208
```

- [x] 用 taskId、boardId、目标网络集合及板几何哈希对齐（65 行 CSV 已回填且前 9 列 SHA 冻结；原 143 池通过退化 0 项，结果见下方批注） [旧基线](../.cache/clean-confirm208/results.json) 和新结果。逐行填入 CSV 的 R17复核列。原 43 项逐一标记仍断、已通待审、双评通过。另列本轮新增失败。检查原池通过的 143 项，发生退化也要加行。历史逐网 v1 与本轮 v2 分列，若要归因，须固定 v2 复跑相同输入。42 项历史诊断已参与调试，不能宣称独立盲测。

| clean-full208 对照指标 | 实测 | R18 验收方式 |
|---|---:|---|
| 有候选连通 | 165/208 | 列出新增和丢失 ID |
| 原判定池通过、首选通过 | 143、140 | 分别计算，漏选为 pool 且非 first |
| 双评池通过、双评首选、验证后可选 | 139、138、139 | 同一候选通过两套检查，单列未验证和回退 |
| 已连通但池未通过 | 22 | 逐项按实际规则定位 |

### 豆包 R18 实测批注（2026-12-26 16:53）

- R17 审计输出：`connected=168, pool=145, first=145, structuredPool=147, structuredFirst=147, bothPool=143, bothFirst=143, fallback=0, hard=12(全部来自 SI-NO-VIA-01 前8截断排序误报，逐网 structHard=0), structHard=0, miss=[], p95ms=115902, maxWorkerKiB=294740`。基线 v1：`connected=165, pool=143, first=140, structuredPool=144, structuredFirst=144, bothPool=139, bothFirst=138`。新增连通 3 项、丢失连通 0 项；双评池新增 4、丢失 0；双评首选新增 5、丢失 0。首阶段 170 目标未达（当前 168），继续冲 170+。
- `test_holdout` 42 项为历史调试集（连通 30、双评首选 27、双评池 27），不作独立盲测结论。

## 02　守住 3 项间距和 3 项首选修复

| R17 索引（从 0 起） | 已取得证据 | 必须继续做 |
|---|---|---|
| 53、86、119 | [3 项专项](../.cache/r17-clear-audit/results.json) 中原 8 条违规候选修复后硬错误为 0 | 复核每条候选同层异网线间距、焊盘和过孔，记录最近对象、实距、阈值。86 仍有 3 个断点，优先查 BOOT0 与 VCC_5V 周边，禁止缩小安全距离 |
| 50、66、100 | [12 项专项](../.cache/r17-rank-audit/results.json) 中这 3 项首选均双评通过 | 复核首选策略、得分、线长、过孔、焊盘覆盖。全量分别列原漏选、双评漏选、回退。发现合格但排在后面，先查评分。池内无合格解则修生成 |

- [ ] 排查入口为 src/lib/pcbRouter.ts 的 routePcb、routeOnce，以及 src/lib/pcbCandidateEval.ts。保留有界间距重试和 6 条主策略预算。核对 S4/S5 细网格是否挤掉原合格策略，S6 偏移是否引入新退化。按开关逐项消融，保留同输入前后样本。
- [ ] 通过条件为原 8 条硬违规无复发、3 项首选仍双评通过、全量无新增硬违规。禁止按任务 ID、板名、答案布线或审查标签选策略。不得靠删除失败候选、跳过规则或更改分母提高通过率。

## 03　原第 14 项单独处理

使用 [历史两项复测](../.cache/r17-legacy-audit/results.json) 中的 epro_51217a03ce55_local_signal_cluster_8。固定输入在 .cache/r17-old2。索引 0，勿套用 208 项中的第 14 行。当前最少 1 处断点，首选另有 DFM-STUB-01。

1. [ ] 输出 GPIO18、GPIO21、U0TX、GPIO40 的焊盘岛、过孔和阻塞对象。还原原始固定铜，尤其保留 340_TX 的 e115 原坐标。此前移动过孔的试探结果不得用于验收。
2. [ ] 复核底层 GPIO17 与 e115 间的有效宽度。按实际线宽、两侧间距及线间距计算双线可行区间。先尝试两线联合分配通道、交换顺序和局部偏移，再做目标网内拆线重布。参考 .cache/r17-probe/lane.py 的探查方法，禁止硬编码坐标。搜索有时间与节点上限，超限记录失败。
3. [ ] 简化折点后重新计算最小间距、端点连接和碎段。固定铜差异为零、目标岛全部接通、其他网络断点不增加、双评无阻断且无未验证项才可关闭。无解时保存最窄截面、阻塞对象及搜索范围，不能仅凭一次网格失败声称物理无解。

## 04　晶振排针分两个范围验收

历史索引 1，epro_e85b1019a269_crystal_group_2。OSC32_IN、OSC32_OUT 在原范围仍有 2 处断点。[可达区分析](../.cache/r17-probe/barrier.txt) 和 [离线改层候选](../.cache/r17-probe/spane3001.json) 分开保存。

1. [ ] 先固定非目标铜复核 U1、X5、H2 的引脚映射、层和禁布区。若顶层可达区仍分离，保留原任务失败。不得用信号过孔绕过限制。
2. [ ] 将 .cache/r17-probe/span.mjs 整理成只读提案脚本 scripts/pcb-ml/plan-clock-escape.mjs。显式输入真实数据目录、taskId、唯一输出目录。校验来源、板层、输入哈希。仅考虑端点分别落在两颗不同 GND 通孔、内部无接触分支的直线段。拒绝未知禁布区、铜皮或层信息不完整的自动改动。输出原段与提议段、唯一图元 ID、走线、复核报告和待人工确认事项。
3. [ ] 复现 e300 在 e70、e71 间由顶层移到底层的离线方案。保留原线宽 0.508 mm，核对两端 GND、回流连续性、晶振护地和禁铜区。现有候选为 6 条顶层信号线，未新增信号过孔。[独立几何测量](../.cache/r17-probe/clock-verification.txt) 最小间距 0.154819 mm，要求 0.1524 mm，裕量约 2.4 微米。必须检查导出舍入后的间距并尝试扩大裕量。
4. [ ] 扩围结果单列。即使离线检查通过也不并入固定范围指标，不写入真实工程，不宣称官方 DRC 或生产验收通过。后续实机验证须另行确认工程和改动范围。

## 05　分批减少原 43 项未连通

[逐项工作表](validation/R18-routing-queue.csv) 取自 clean-full208。原始列冻结，空白结果列等待实测。先扣除 R17 已解决项，再按下表处理。每批先重复原失败，再对单一改动跑目标项和第 02 节保护项，确认无退化后扩大范围。

| 顺序 | 旧基线规模 | 操作和交付 |
|---|---:|---|
| A 单断点 | 22 | 检查焊盘逃逸、网格相位、窄通道、终点吸附。输出失败焊盘对和阻塞几何 |
| B 双断点 | 10 | 比较网络顺序、瓶颈预留和有限拆线重布，逐网记录岛数变化 |
| C 三至四断点 | 9 + 2 | 先处理索引 86，按阻塞关系划分局部窗口。记录节点数、超时和无法移动的障碍 |
| D 已通未过 | 22 | 按真实 blocking、why、unverified 分组，查碎段、转角、过孔、差分等实际命中项。修改后再次验连通 |

- [ ] 建议首阶段目标为原 43 项至少新增 5 项连通，原有 165 项无退化，即至少 170/208。若 R17 已达到，则继续提高并以 R17 为保护线。另报新增双评通过数，不能把连通直接计为合格。目标未达如实记录，不能改阈值。

## 06　复测命令和交付

仅使用指定的真实数据。禁止模拟、随机造板、智慧交通工程及其派生数据、旧混合归档、外部上传和自动训练。不要省略 PCB_REAL_EXPORT。保留来源排除策略和先验隔离。禁止调用 EDA 内置自动布线，不重启 3102，不做客户端写操作。缺少 .cache 输入时先恢复同哈希真实归档，不能回退默认数据源。

```powershell
# 每条 verify 正常结束后再执行相应 audit。重跑时两个目录名均换新。
$env:PCB_REAL_EXPORT = 'takeover-clean-final'
node --import tsx scripts/pcb-ml/verify-real-routing.mjs r18-protect 50,53,66,86,100,119 4
node --import tsx scripts/pcb-ml/audit-real-routing.mjs r18-protect r18-protect-audit
$env:PCB_REAL_EXPORT = 'r17-old2'
node --import tsx scripts/pcb-ml/verify-real-routing.mjs r18-legacy all 2
node --import tsx scripts/pcb-ml/audit-real-routing.mjs r18-legacy r18-legacy-audit
$env:PCB_REAL_EXPORT = 'takeover-clean-final'
npx tsc --noEmit -p tsconfig.json
npx vite build --outDir .cache/r18-build
node --import tsx scripts/pcb-ml/verify-real-routing.mjs r18-full208 all 4
node --import tsx scripts/pcb-ml/audit-real-routing.mjs r18-full208 r18-final208
```

- [ ] 收齐 208 × 7 = 1456 条输出，6 条主策略与 1 条旧算法对照分开。检查重复、空输出、无有效候选、异常、超时、硬违规和未验证。按全量、家族、数据划分报告首选、候选池、双评、回退、P95 时间及单进程峰值内存。逐项列出新增成功和退化，任何未解释退化都不发布。
- [ ] 每批及长跑每 10 分钟记录本地时间、运行名、唯一完成数、变更文件、输入与版本哈希、实际结果、证据路径、阻塞和下一步。交付代码差异、更新后的 CSV、逐项 JSON、失败样本及复现命令。把必要证据保存在项目内，避免只交聊天截图。离线回归与实机验证分开签收。

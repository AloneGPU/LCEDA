# 故障纠错手册（症状 → 根因 → 处置）

按用户/日志里出现的**原话**检索。每条都对应一次真实排障，不给「可能是时序问题」这类无证据的猜测。

---

## A. 写回与铺铜

| 症状原文 | 根因 | 处置 |
|---|---|---|
| `部分写入失败：createPour（板框(line layer 11)未找到，无法确定铺铜范围）` | 板框在 `pcb_PrimitivePolyline` 的 layer 11，代码却在 `pcb_PrimitiveLine` 里找 | 优先读 `pcb_PrimitivePolyline.getAll()` 按 layer 11 过滤，保留 Line/layer 11 兼容回退。实测 PCB2 有 1 条、Line/layer 11 为 0 条 |
| 铺铜建出来了但位置在板外 | 把 `['R', x, y, w, h]` 的 y 当成下边缘/左下角 | y 是**上边缘**，矩形范围 `y-h .. y`；用 `y = box.maxY - inset`。判据：板框 y=3895、h=1814.8 → 板体 2080–3895，与板上走线 y 范围 2103–3878 吻合 |
| 撤销后铺铜还在（`pourCount=1`） | 验证脚本里调了 `rebuildAllCopperRegions()`，它自己形成一个命令组，占掉了「最近一组」 | 连续撤销**两次**，然后另起一次调用独立复读 `getAll().length` |
| 提交后同一次调用里 `getAll()` 仍是旧值，误判「没写进去」 | `commitCommandGroup()` 后枚举有滞后 | 验证必须**另起一次 `lceda-pro invoke`**，不要在同一脚本里自证 |
| `commitCommandGroup` 抛 `[CONFLICT]` | 命令组已关闭后重复提交 | 用于探测「是否已提交」，不要拿来重试 |
| 铺铜数在两次相同请求里 `2 → 0` | 采集期间活动标签漂移，把 PCB1 的 2 个铺铜挂到了 PCB2 的器件上 | `src/lib/lcedaLiveCapture.ts` 已加同文档断言：读几何前 `actDoc(审计uuid)` + 重读器件数比对；不一致则走线/焊盘/过孔/铺铜**整批不取**并中文告警 |

## B. 定位与采集

| 症状原文 | 根因 | 处置 |
|---|---|---|
| `resolvedIds: []`，但接口返回 `ok: true` | 图元 ID 字段是 `globalIndex`，代码只读 `getState_PrimitiveId` / `uuid` | `__pid` 三级 fallback：`primitiveId → globalIndex → uuid`。修复后 0 → 18 |
| 网络名全是 `[object Object]` | `getAllNets()` 返回 `{net, color, length}` 对象 | 取 `.net` 字段 |
| 线宽恒为 0 / 坐标取不到 | `getAllPrimitivesByNet()` 的包装对象不带几何访问器；线段无 `startX/x` | 真值走 `pcb_PrimitiveLine.get(ids)`；坐标用 `__xyOf()` 三级 fallback：`center → pathString[0] → x/y` |
| `openDocument` 报参数为空、定位失败 | 编辑器**没打开任何工程**（不是会话挂了） | 先 `dmt_Workspace.getWorkspaceTree(wsId)` → `dmt_Project.openProject(uuid)` → `waitForDocumentReady`。定位前置条件是文档就绪 |
| 「铺铜/异形铺铜看不到」 | 官方 `getState_ComplexPolygon().getSource()` 只给参数化轮廓，`discretize()` = `Not implemented`、`getBoundingBox()` = `null`、`getCenter()` = `{}` | 顶点拿不到、精确相交算不了。采集保留「整板外接框 + `geometryEstimated: true`」，几何类规则遇此**跳过**，不猜 |
| 采集结果里板框尺寸和铺铜尺寸对不上 | `'R'` 源数字语义未定义（POUR1 的 2970×1970 比板宽还大） | 不要从参数反推包围盒；需要真实框时读 polyline/layer 11 |

## C. 服务与进程

| 症状原文 | 根因 | 处置 |
|---|---|---|
| `WebSocket server error: Port 24678 is already in use` | vite `middlewareMode: true` 会额外创建独立 HMR WebSocket 服务 | `server.ts` 显式创建 `httpServer`，vite 配 `server: { middlewareMode: true, ws: { server: httpServer } }`，`httpServer.listen`。vite 8.x 里 `server.hmr.server` 已废弃，用 `server.ws.server` |
| `EADDRINUSE: address already in use 0.0.0.0:3102` | 已有另一个实例（可能是别的 agent/工具链启动的）占用端口 | **不要盲目 kill**。先 `netstat -ano \| grep 3102` + `Get-CimInstance Win32_Process` 看命令行和创建时间，确认是谁的实例；必要时换端口（如 3103） |
| 后台任务反复报 `exit code 1 / 127` | 旧实例被主动停止后补发的退出回执；127 是 shell 包装层的产物 | 核对当前端口与健康检查即可，不要当成代码故障反复重启 |
| `SPAWN_OWNER_FAILED: WMIC.exe ENOENT` | 本机 WMIC 缺失，`lceda-pro open` 无法拉起客户端 | 请用户手动重开图形客户端；**不要**用 `taskkill /IM lceda-pro.exe` |
| vite 启动打印 `__dirname` / `configLoader: 'native'` 警告 | `vite.config.ts` 用了 CJS 全局 | 改为 `import.meta.dirname`（项目 `type: module` + Node 22 合法） |
| 前端页面频繁 `page reload data/engine/locks/...` | `data/engine/*.jsonl`、`.cache/` 在项目根内，被 vite 监视；每次 ChangeSet/Execution 写入都刷新页面 | `server.watch.ignored` 加 `**/data/**`、`**/.cache/**`、`**/logs/**`、`**/*.jsonl` |

## D. 自检与类型

| 症状 | 根因 | 处置 |
|---|---|---|
| `verify-engine` 断言「改线宽=experimental」失败 | 能力台账升级为 `supported` 后断言过期 | 同步改断言，不要用 `--no-verify` 绕过 |
| 夹具字段类型错 | `type: 'power_in'` 应为 `'POWER_IN'`；`PcbPad` 是 `width/height` 非 `widthMm/heightMm`；`SchematicPin` 无 x/y | 按 `src/types/eda.ts` 实际定义修夹具 |
| 中文搜「铺铜」返回 0 条 | 官方用词是「覆铜」「直线」 | `officialApiCatalog.ts` 加中文同义词映射（铺铜/敷铜→覆铜，走线/布线→直线） |
| 生成的注入脚本语法错误 | 脚本里出现无归属的自由函数/中文标点 | 生成后用 `new Function('return (async()=>{'+code+'})')` 做语法校验，再送 CLI |

## E. 器件检索 / 异形板框 / 原理图摆件（2026-12-11 由 Antigravity 回信补充）

> 以下 3 条为对方实测、我方核对落点文件存在但**未独立真机复验**；出现症状时按处置走，并补一条断言固定住。

| 症状原文 | 根因 | 处置 |
|---|---|---|
| 立创器件搜索结果的 `footprint` / `manufacturer` 变成 `[object Object]`，或 `supplierId` 为空 | `lib_Device.getByLcscIds()` 返回项的部分字段是 `{ uuid, name }` 对象，且返回项未必回填 `supplierId` | 按**请求 ID 索引**保底，取嵌套字段的 `.name`；见 `src/lib/lcscLookup.ts` |
| 心形 / 自定义异形板框解析出 `NaN` 坐标或点数为 0 | `getState_Polygon()` 数组里穿插 `'L'` 等字符串命令 token，固定步长 `i += 2` 会把 token 当坐标 | 先跳过字符串 token，再成对提取 `(x, y)`；见 `src/lib/lcedaLiveCapture.ts`（该版本已加多边形 `board.outline` 回采） |
| 原理图批量摆件无效果 / 位号丢失 / 调 `sch_SourcePrimitiveComponent.add` 报错 | 官方入口是 `sch_PrimitiveComponent.create`，且必须先用 `lib_Device.getByLcscIds`/`search` 拿真实器件句柄 | 顺序：`getByLcscIds` → `create` → `toAsync().setState_Designator()` 设位号；连线用 `sch_PrimitiveWire.create`。见 `src/lib/lcedaCli.ts`、`mcp/lceda-scripts.mjs`。注意 `schematic.write` 仍是 `experimental`，过 `gateWrite()` 返回 `requiresApproval: true`，**必须人工批准** |

## F. 同步后 DRC 自动收敛（2026-12-11 阶段 A 新增契约，非症状）

> 这一节不是排障记录，是「为什么这样设计」的口径。Antigravity 实测，我方静态核对路由与字段，**未触发真机写**。

- `POST /api/cli/sync-project` 的 `autoConverge?: boolean` **只对 `supported` 违规项**（`pcb.write.track_width` / `pcb.write.pour_create`）自动修补，走 `beginCommandGroup` 事务。
- **另起独立只读 DRC 复读**是刻意为之：直接复用陷阱 #7（提交后同次 invocation `getAll()` 有滞后）会导致收敛结果误判。若遇到「收敛后 DRC 数没降」，先查是不是在同一脚本内自证。
- `experimental` / `unknown` 不自动执行，转入 `manualReviewIntents` 保留人工确认 —— 不得把审批类能力塞进自动收敛。
- 回传 `convergence`：`beforeDrcCount` / `afterDrcCount` / `appliedRepairs` / `manualReviewIntents`；调度在 `src/lib/syncConvergence.ts`（Antigravity 独占）。详见 `engineering-rules.md` 5.1。

## G. 制造导出与异步任务（2026-12-11 阶段 B 新增，Antigravity 实测 / 我方静态核对）

> 这一节对应 `export.gerber` / `export.bom` 转正后暴露的新坑。解码逻辑我方静态核对 `src/lib/manufactureExport.ts` 属实，**未独立复现导出**。

| 症状原文 | 根因 | 处置 |
|---|---|---|
| BOM / PnP 导出内容全是 `\u0000` 空字符、中文乱码、按逗号切分只得 1 列 | V4.1.126 的 `sch_ManufactureData.getBomFile` / PnP CSV 默认 **UTF-16LE 带 `FF FE` BOM + Tab 分隔**，按 UTF-8 解码会把高位 0 当空字符 | 先探测 BOM：`FF FE` → `utf16le`、`FE FF` → 字节序交换后 `utf16le`、否则 `utf8`；分隔符用 `/[,;\t]/`。见 `decodeExportTextBuffer`（`manufactureExport.ts:215-229`）、`verifyBomContent`（`:235-241`） |
| Gerber 导出「成功」但缺 GTL / GKO / PTH.DRL 等层 | 只读导出 ZIP 未做层完整性校验 | 用 JSZip 解包后比对 7 类必检层 `GTL/GBL/GTS/GBS/GTO/GKO/PTH.DRL/NPTH.DRL`，`missingLayers` 非空即判失败；`verify-core.ts` 已加缺层拦截断言 |
| 长链路同步 / 导出把单次 CLI 拖过 8–20s 甚至超时 | 把整条链路塞进一次 `lceda-pro invoke`（违反硬约束 #4） | 改走 `/api/jobs` 持久化串行 FIFO 队列：`POST /api/jobs/sync-project` 或 `/api/jobs/export-manufacture` → `202` + `pollUrl` → 轮询 `GET /api/jobs/:id`；可用 `POST /api/jobs/:id/cancel` 取消。落盘 `data/engine/jobs.json` + `jobs.jsonl`，重启不丢 |
| `component.modify` 移完器件后走线脱离焊盘、冒出飞线 | `modify` 只改坐标，不重布线（能力台账 risk 字段已写明） | 位移后必须跑 DRC / 未布线检查；若属批量布局调整，用 `staged-design` 的 `preserveFootprints` 路线，别裸调 `modify` |
| 删铺铜后整板铜皮都没了 | `pcb_PrimitivePour.delete` 不带 net / ids 过滤会删整板铺铜 | 生产调用必须限定目标网络或图元 ID（`AI_DRILL_PROBE_GND` 探针转正实测即用 `[id]` 定点删），并在命令组内操作 + 独立复读 `probeCount` |

---

## H. 量化基准反哺的自动布局器缺陷（2026-12-11 阶段 C 新增，Antigravity 实测 / 我方静态核对）

> 这一节记录 `npm run benchmark` 4 板基准跑出来的**生成器自身缺陷**，均已由 Antigravity 修复合入。遇到同类 finding 先确认是不是旧版生成结果，别当成待修的设计缺陷。我方静态核对 `autoLayoutEngine.ts` / `circuitBlocks.ts` 落点存在，**未主动重跑基准**。

| 症状原文 | 根因 | 处置 |
|---|---|---|
| 自动布局产出的板子触犯 `DFM-VIP-01`（小封装焊盘内打过孔） | 2 层 0.5mm 网格 A* 布线器允许在 SMD 焊盘 footprint 内部换层打孔 | `autoLayoutEngine.ts` 新增 `padMask` 禁孔掩码（`:1165` / `:1214` / `:1363`），A* 换层前检查 `padMask[cell] === 0` |
| 起止 off-grid 焊盘引出段出现 `<90°` 锐角拐弯（`DFM-ACUTE-01`） | 焊盘不在网格上时直接斜连到网格点 | 引出段补齐**正交 L 型拐角**，不再斜连 |
| 有底层 GND 铺铜时仍出现 `DRC-CLR-01` 净间距不足 / 盲目跨板底面主干线 | GND 扇出过孔半径、方向单一，缺顶层净空判断 | 多半径多方向搜索 + `hasTopClearance`（`:1576` / `:1613`）避让；存在底层 GND 铺铜时免去跨板底面主干线 |
| 干净的 ESP32-S3 模块触犯 `SI-ANT-01`（天线净空被铺铜侵入） | `instantiateCircuitBlock` 生成默认 `BOTTOM` GND 铺铜时未考虑 `keepoutZones` | `circuitBlocks.ts` 按 `built.footprints[].keepoutZones`（`ALL`/`BOTTOM`，`:638` / `:849`）裁减铺铜边界 |

- **这些是修复生成器输出，不是新增规则**；4 板 `layoutScore` / 缺陷召回率是评测指标，不是 DRC 门限。
- 引用 4 板指标读 `data/benchmark/latest-report.json`，别凭记忆；`npm run verify:mcp` 的 **31 工具** / **50 规则**属工程自检（`verify-mcp-e2e.ts:107` 断言 31，静态核对 `mcp/lceda-mcp-server.mjs` 亦为 31）。

---

## I. 官方 API 陷阱 #17–#19（2026-12-12 20:06 回信，Antigravity 实测 / 我方静态核对）

> 这 3 条由 12-12 20:06 回信给出，均为 **V4.1.126 真机实测**；我方核对 `engineering-rules.md` / `AGENT-BRIEF.md` 第 4 节原只到 #16，本轮补录。落点在 `src/lib/lcedaCli.ts`、`mcp/lceda-core.mjs`、`server.ts`（Antigravity 独占），我方**未独立真机复验**，按「对方实测 / 我方静态核对」标注。

| 症状原文 | 根因 | 处置 |
|---|---|---|
| 调用 `eda.dmt_Pcb.getAllPcbInfo()` 静默得到 `undefined` 或报错 | **陷阱 #17**：官方方法名是复数 `getAllPcbsInfo()`，少一个 `s` 就会写到不存在的方法上 | 一律用 `eda.dmt_Pcb.getAllPcbsInfo()`；遇到「静默成功但没数据」先核对方法名复数形式，别急着改调用链 |
| 官方 DRC 校验拿不到违规明细，或遍历 `checkDetailed()` 结果报 `not iterable` | **陷阱 #18**：`eda.pcb_Drc.checkDetailed()` 返回的是**状态对象** `{ state, totalCount, failedItems, violations }`，不是数组；同时 `getState_Polygon().polygon` 含 `'L'` 等指令字符 token（同陷阱 #14） | 先读 `.violations` / `.failedItems` 再遍历；多边形 token 须跳过非数字字符串后成对解析 `(x, y)`，不能固定步长 `i += 2` |
| `startAutoRouting()` 失败 / 卡死，或状态轮询一直拿不到终态 | **陷阱 #19**：优化等级取值与轮询窗口有实测约束 —— `ULTRA_FAST` 用 `{ optimization: 2 }` 稳定，`COMPLETION` 用 `{ optimization: 1 }`，传 `optimization: 3` 易失败/卡死；`getAutoJobStatus(jobId)` 建议 `2000ms` 轮询间隔、`135s` 超时窗口（`invokeScript` 设 `240_000ms`） | 按等级传对应 `optimization`；长链路仍走 `/api/jobs` 串行 FIFO（见 G 节），别把轮询塞进单次 CLI（硬约束 #4） |

> 与硬约束的关系：#19 的 `startAutoRouting()` 属**官方内置自动布线**范畴，本工程硬约束「严禁 AI 调用嘉立创 EDA 内置自动布线，包括同步、优化和脚本」依然有效；此处记录的是对方在闭环优化链路里的实测参数，**不是给 WorkBuddy 放行自动布线**，普通板仍走工作台本地路由 / 人工走线。

---

## J. 50 条画板红线规则的误报口径与生成器合规（2026-12-16 二轮）

| 症状原文 | 根因 | 处置 |
|---|---|---|
| 基准/生成板报 `DFM-RIGHT-01`（90° 硬折），但 90° 是 A* 网格走线的自然拐角 | 生成器只走 0.5mm 网格正交线；规则把焊盘/过孔引出点处由封装位置决定的直角也算进去了 | `autoLayoutEngine.ts` 的 `smoothTrackCorners()` 把非引出点拐角切成 45° 倒角（135° 钝角），并守住 ≥0.5mm 非引线段、≤3mm 斜线、同层异网净距；规则侧对焊盘/过孔引出点 90° 豁免（官方「过孔处允许上下 90°」） |
| 报 `DFM-STUB-01`（碎线段），实际是焊盘中心到布线网格的 off-grid 引线 | 规则把任意 <0.5mm 段都当「多余碎线」，未区分必要引线 | 规则豁免「端点连到同网焊盘/过孔或另一同网走线端点」的引线短段；其余（悬空无意义碎段）仍报 |
| 报 `DFM-TEE-01`（T 型分叉），但端点落在焊盘/过孔上 | 规则先判 `onTrack` 后判 `onPad/onVia`，把合法连接点误判为自由空间 T 型 | 规则要求 `!onPad && !onVia` 才报 T 型；端点落焊盘/过孔属合法连接 |
| 报 `SI-GUARD-01`，晶振周围明明已有包地过孔；或环形阵列被算成「最大两两距离 >2.54」 | 原实现把「相邻间距」写成全集合最大两两距离，且按中心 3mm 方框把无关的远处 GND 过孔也算进来 | 改为：统计晶振焊盘外围 2.54mm 环带内的 GND 过孔，要求 ≥8 个且每个过孔到最近邻 ≤2.54mm；`autoLayoutEngine` 自动布置 ≥8 个包地过孔并淘汰孤立孔 |
| 生成板报 `DFM-DEAD-01`（error），如 ESP32-S3 块预置 3V3 线 | 预置线的两端是封装中心/未落焊盘，本身即悬空段 | `circuitBlocks.ts` 移除该悬空线，交由自动布线/人工布线连接；规则保持不变 |
| `verify-engine` / `verify-mcp` 红的「规则注册表已实现 42 条 / Expected 42 deterministic rules」 | 规则目录扩到 50 后下游断言未同步 | 断言/注释统一 42→50；`verify-cli` 的 TS↔MJS parity 继续强制 `mcp/lceda-rules.mjs` 与 `RULE_CATALOG` 一致 |
| 基准断言 `STM32 layoutScore >= 80` 失败（75） | 50 条规则新增 warning 导致 STM32 单板 29 条 warning 封顶扣 25 分 | 生成器合规后 0 错 0 warning、`layoutScore=100`；`nfc` 另有线圈固有几何告警（89），`buck 92`、`esp32 79`，`boardsPassed=4/4` |

> 这些是**规则精度修正 + 生成器合规**，不是放宽门限：`DFM-RIGHT-01`/`DFM-STUB-01`/`DFM-TEE-01` 的核心判据（80–100°、<0.5mm、同网 T 型）不变；`SI-GUARD-01` 的 2.54mm 上限来自官方 `50–100mil` 间距表述，只是从「集合直径」修正为「最近邻间距」。生成器输出的合规由 `verify-core.ts` 第 9 节与 `benchmark-boards.ts` 双重固定。

---

## 纠错原则

1. **先复现再改**：任何「看着像时序问题」的结论，必须有一次独立调用能复现或证伪。
2. **区分实测与推测**：本文件所有「根因」都标注了实测依据；新增条目若只是推断，必须写明「推测，未验证」。
3. **不要静默成功**：接口返回 `ok: true` 但 `resolvedIds: []`、采集返回器件数却夹带邻板铺铜，都属于缺陷，不能当作正常。
4. **改完补断言**：每修一个坑，在 `scripts/verify-engine.ts` / `verify-official.ts` 加一条断言固定住，否则下次改动会退化。

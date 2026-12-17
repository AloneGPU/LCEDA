# 多平台接入要点与官方入口

> 原文第 2 节（165–449）、2.4.1（242–252）、2.4.2（378–408）、2.5（409–422）、附录 B（1391–1494）、附录 C（1495–1578）、附录 D（1579–1668）、附录 E（1684–2909）。
> **能力边界只看实测**：附录 D 明确「本节记录内嵌接入助手的证据范围，不是任何实际 PCB 的电气、布线或制造验收报告」；现场使用不同平台/版本/接口时仍需最小试验。

## 0. 通用接入合同（第 2 节）

1. **先确认目标名称和平台**（221）：用户用含糊软件名时结合上下文判别；用户指定 KiCad 或 AD 时沿用，**不为了助手方便擅换 EDA**。
2. **缺软件时的连续执行**（223）：只读探测 → 官方平台下载页查当前适用版本/CPU 架构 → 在已有授权内下载并核来源、签名或发布校验值 → 按该版本官方流程安装必需组件 → 重探测 → 核 CLI/API/脚本入口 → 真实最小操作和保存重开。**下载成功、安装器退出、应用启动、读取成功、写入保存成功分别记录**。
3. **接入闭环三步**（2.3，211–217）：运行条件 → 入口与身份 → 持久化。用 MCP 时核宿主实际加载、协议/schema 及只读功能；**写好配置、端口通或进程活着不够**；stdio 服务通常由宿主管理，不能另开无连接进程冒充接通。
4. **只读核操作系统/架构、工程格式、已有 EDA 路径/版本、许可、运行会话和 AI 可用工具**（196）；区分未安装、未启动、未配置、未获许可、宿主未加载和功能不支持。
5. **获取指令顺序**（198）：已安装程序的版本/帮助 → 对应版本官方指南/API 索引 → 官方维护示例或明确版本的桥接实现；官方文档导航过长时提取相关章节，**避免反复把整份 API 目录塞进上下文**。
6. **WorkBuddy 宿主**（187）：按当前桌面版 Skill 导入入口或项目指令机制读取，检查已启用的本地命令、文件、MCP/连接器权限；桌面 WorkBuddy 与 CodeBuddy CLI **不是同一配置入口**，不能把 `codebuddy` 命令或其配置目录直接写进 WorkBuddy 设置。

## 1. 嘉立创 EDA 专业版（2.4.2，378–408）★ 与本工程最相关

官方 CLI 指南基线 **V4.1.70**；原文 2026-12-10 在 Apple 芯片 Mac 实测的是**改名且未加 PATH 的国内客户端 `--help` 实报 4.1.60**。

> **版本口径区分（重要）**：本工程 LCEDA Co-Design Agent 的实测客户端是 **V4.1.126**（命令口径 `lceda-pro invoke --session <id> --ext-uuid eda --code-file <js>`、`doc api`、893 方法目录、16 条 API 陷阱），记录在 `lceda-pcb-design-rules`。原文的 V4.1.70 基线 / 4.1.60 实测**不是**本工程环境，查阅时不要把两边数值混用。

三步：

| 步骤 | 动作 | 助手 |
|---|---|---|
| 1 找客户端 | `python3 cli_connect.py`，已知位置加 `--exe`；宿主无 Python 时等价原生探测（PATH / 系统 / 用户安装目录 → `--help` → `doctor`）；Windows 读完整标准输出，macOS 从 Info.plist 取 `CFBundleExecutable` | `scripts/cli_connect.py` |
| 2 取包（仅在缺失或版本过低） | 官方下载页实时选适配 OS/CPU 的最新推荐包，版本号按数值比较；`python3 cli_release.py --download-dir "<本次下载目录>"`，已有安装传 `--min-version`；返回 `browser_download_required` 时用宿主可控浏览器点**完整文件名**或 `cli_release.py --browser`；**仅 `downloaded` 才算助手已校验并保存包** | `scripts/cli_release.py` |
| 3 绑定会话 | `python3 cli_connect.py --project "<实际工程入口的绝对路径>"`，仅在 `status=session_ready` 时用返回的 `sessionId`；先 `session list`，已打开目标按工程绝对路径及工程身份匹配，**匹配不唯一时继续辨认，不凭窗口顺序或标题相似度写入** | `scripts/cli_connect.py` |

探测状态处置表（原文 384–388）：`not_found` / `upgrade_required` → 第 2 步；`connected` → 确认 `doctor` 的 `value.connected` 与 `value.versionMatch` 皆真后进第 3 步；`disconnected` → 按本机 `open --help` 打开目标工程或创建测试会话再重查端点；`probe_failed` / `doctor_error` / `version_mismatch` / `identity_unconfirmed` → 核启动路径、标准输出、进程和桥接版本，涉及重启先确认现有窗口及工程已保存。

官方调用与通过条件（原文 398–403）：

| 用途 | 命令 / 通过条件 |
|---|---|
| 最小只读握手 | `lceda-pro invoke --session "<ID>" --code "return {isClient:eda.sys_Environment.isClient(),version:eda.sys_Environment.getEditorCurrentVersion(),probe:6*7}"`；要求进程成功、JSON 顶层 `ok:true`、`value.isClient` 真、`value.probe` 为 42、编辑器版本与目标发行版相符 |
| 找到实际工程和图页 | `doc api --class-name DMT_Project`、`doc api --class-name DMT_EditorControl`；核工程标识、目标原理图图页或 PCB 的 UUID，打开目标文档并等它就绪再回读身份；**无图页焦点时 `getCurrentProjectInfo()` 可返回空值** |
| 执行原生设计并验收 | 从本机 `doc api` 查 SCH/PCB/制造方法；短调用用 `invoke --session`，较长脚本在支持版本用 `--code-file`；支持时用 `waitForReady` / `waitForDocumentReady` / `waitForAllDocsConsistent` / `waitForPersistReady`；**头部 `ok:true` 只证明脚本执行完毕**，导出还要核文件可读、与目标板同版 |
| 重试与释放 | `invoke` 超时后编辑器仍可能继续运行，**先核实际对象/作业/文件状态再决定是否补做**，避免重复放置或重复导出；完成后仅对本次创建且无需保留的会话用 `session close --session "<ID>" --destroy`，用会话列表核状态为 `closed` |

其他要点：本地文件夹工程 `.eprj3` 会与编辑器**双向同步**，通过 API 修改时由编辑器独占写入；`mode query` 查支持版本的当前方式；宿主支持 MCP 时可用**同一可执行文件**加 `--mcp stdio` 启动官方 MCP，**直接使用 CLI 已足以完成上述流程，无须先装额外扩展或扫描第三方桥接端口**。

原文该节末尾的实测边界：2026-12-10 在衰减板副本的新建隐藏会话中通过官方 `invoke` 取得编辑器版本及预期返回值，关闭后状态 `closed`；**该旧版不接受无路径的 `open`**，旧版在另一轮工程复开中超时，未完成目标 PCB 对象回读；官网选包已实测，**推荐新版的安装、原生写入和导出，以及 Windows/Linux 上的完整接入留待相应环境验证**。

## 2. KiCad（附录 B，1391–1494）

- 按附录 E 提取 `scripts/kicad_connect.py` 后运行；只依赖 Python 3.9+ 标准库，依次查 PATH 和有限常见安装位置；**没有找到不等于肯定没安装**（便携、自定义、Flatpak 需再核官方入口或用户给出的路径）。
- 示例：`python3 scripts/kicad_connect.py`、`… --cli "/实际安装目录/kicad-cli" --output "新建的接入报告.json"`、`… --smoke`、`… --ipc`；Windows 用已检测到的 Python 命令，**不能假定一定有 `py` 或 `python3`**；`--timeout` 每进程秒数上限默认 10、最大 60；`--output` 只接受新的 `.json` 路径且**绝不覆盖已有文件**。
- 读返回的 `cli.version` 与各项 `capabilities`：`help_available` 仅说明该子命令帮助可调用；`editing.schematic` 和 `editing.pcb_gui_or_ipc` 默认 `not_verified`；**退出码 0 只表示本次探测完成，不是设计合格或全部编辑能力可用**。

能力边界表（1424–1438）：

| 入口 | 可以证明 | 不能推出 |
|---|---|---|
| CLI 默认探测 | 本机版本；ERC/PDF/网表/BOM、DRC/Gerber/钻孔/坐标/STEP/SVG/重存命令的帮助可用性 | 已执行项目检查、原理图编辑、自动布局布线、GUI 已连接 |
| `--smoke` | 自建隔离 PCB 被原生 CLI 重存，独立进程再次读取，指定图形 UUID/位置/图层保留，SVG 非空且可解析 | 真实工程的库/针网保留、电气正确、GUI/IPC 写入可用、图面视觉验收通过 |
| `--ipc` | 当前 Python 能导入官方绑定，向运行中实例只读查询版本和已打开 PCB 文档身份 | 该实例是本任务工作副本、已经保存、写入/导出可用或原理图 IPC 可用 |

- KiCad 9/10 的 IPC 面向**运行中的 PCB 编辑器**；不要把开发版文档中 KiCad 11 的无界面、原理图或导出功能套给 KiCad 10。CLI 与 IPC 可组合（PCB 编辑走已验证接口、制造导出走 CLI）。
- 原理图任务可先用 CLI 做 ERC、网表和图纸导出；**这些命令不负责摆符号、连线和整理页面**；旧 `pcbnew` SWIG 绑定与 `kicad-python` IPC 绑定不是同一模块，不能互换命令。
- 附录 D 实测：macOS arm64 / Python 3.9.6 / KiCad CLI 10.0.6，12 组正反向检查均得预期结果；**尚未实测** Windows/Linux、真实 IPC、GUI 编辑与重开、实际项目编辑和完整库依赖、工程电气/制造检查。

## 3. Altium Designer（附录 C，1495–1578）

- 适用：用户指定 AD 或已有 `.PrjPcb/.SchDoc/.PcbDoc` 工程；**只在当前任务确实使用 AD 时读本节**。
- `scripts/altium_connect.ps1` 默认 `Detect` 只读取进程路径、注册表安装位置、常见安装目录和可执行文件的产品/版本信息并返回 JSON；`not_detected` 不等于一定没安装，再查用户已知快捷方式或明确 `-ExePath`，**不扫描整个磁盘，不仅凭文件叫 `X2.exe` 就启动**。
- 四个动作：`Detect` → `Launch -ExePath $actualExe`（确认授权覆盖启动后）→ `PrepareProbe -ProbeDirectory $newProbeDirectory` → `VerifyProbe -ProbeDirectory $newProbeDirectory`。`$skillRoot` 指附录 E 的**工具提取根目录**。
- `PrepareProbe` 生成 `altium_probe.pas` + `probe_request.json`，嵌入随机 ID、报告位置并记录脚本 SHA-256，**不启动 AD、不写用户工程**；成功状态是 `probe_prepared_not_executed`。模板**不能原样运行**，先由本步骤替换占位符。
- AD 内用 `File > Run Script > Browse > From File` 选生成脚本和无参数过程 `RunPcbSkillProbe`；模板只读 `Client.GetCurrentView`、其文档的 `FileName` 和 `Kind`，写自己的 `altium_probe_result.txt`；路径与文档类型编码为 UTF-16 十六进制，报告本身为 ASCII。**当前视图可能是脚本编辑器或没打开文档，不能推断目标 PCB 已接通**。
- `VerifyProbe` 仅当本次 ID、脚本哈希、报告结构和允许状态吻合时返回 `readonly_handshake_observed`；**该本地报告用于避免拿错结果，不是防篡改认证机制，也不证明后台连接仍存活**。
- 附录 D / 附录 C 第 5 节：**已审查源码，运行待验证** —— 编写环境为 macOS，无 PowerShell 与 AD；9 项静态检查 + 16 项动态案例均未执行，未做 PowerShell 语法解析/执行、AD 内脚本编译、真实安装/启动/登录、握手及原生编辑导出。**不能把静态检查写成 AD 实机通过**。

## 4. Cadence Allegro / Allegro X（2.4.1，242–252）

- 用户说「阿里狗」且上下文为 PCB 设计时优先按 Cadence Allegro 确认；先识别原理图前端（System Capture 或 OrCAD Capture/CIS）、PCB Editor、发行版本与补丁，再记录编辑/约束/仿真各自可用的许可；**单凭 `.brd` 扩展名无法识别原理图、库和工具版本**，沿用源工程前端。
- 连接原生数据库：在 PCB Editor 命令窗口输入 `skill`，出现 `skill>` 后先求值 `axlDBGetDesign()`，再求值 `axlDBGetDesign()->nets~>name` 抽核网名，输入 `exit` 返回；**两条表达式仅读取数据库**。首次编辑只在测试副本做可撤销小修改、另存、关闭、独立重开并读回对象，随后才声明相应写能力。
- 约束落实到对象：ECO 中保留层级、位号、引脚及网络映射；在 Constraint Manager 按作用域分配 Physical / Spacing / Electrical CSet，检查 Net、XNet、差分对与匹配组；**抽取关键端点，导出实际生效约束、从版图提取的实际值、裕量及覆盖/禁用状态**；ECO 后再查孤立成员和意外继承。
- 按问题接分析引擎：Sigrity X（通道/供电网络）、Clarity 3D Solver（三维不连续结构多端口 S 参数）、AWR Microwave Office（射频匹配/滤波/电路电磁协同），**只在工程需要且有相应模型和许可时启用**，几何、叠层、端口、参考阻抗、求解范围和结果都绑定到同一版板文件。
- 保存与制造：独立重开设计副本核 DRC 模式与忽略项、未连通数、网表/ECO 差异、动态铺铜状态及目标层叠；按板厂要求输出 Gerber/钻孔或约定格式，用独立查看器核单位、正负片、镜像、层序及钻孔对位。

## 5. Proteus（2.5，409–422）

仅当用户指定或实际使用 Proteus 时适用，其他 EDA 沿用各自流程。顺序：

1. ISIS 绘制原理图并按 4.1 整理图面 → 2. ERC + 按第 4 节复查针网 → 3. 按实际模型/许可/接口能力执行适用 SPICE 或 VSM 仿真（支持的 MCU 可加载固件，**无可用模型的器件明确缺口，不能把外围通过称为整机通过**）→ 4. 仅全程画板/PCB 改版模式继续：原理图定稿、分配封装、导入 ARES 布局布线（按第 6、7 节）→ 5. 布线与敷铜（敷铜按 7.4 判定）+ DRC → 6. LVS 一致性 + 第 8 节项目 → 7. 区分适用验证/合理不适用/待验证及影响，**对应制板条件闭合后才标可制板**。

仅原理图模式在第 1–3 步和图纸交付后结束，**不进入 ARES 和生产导出**。

## 6. 官方入口索引（原文 231–237、244–251、378、1397–1410、1503–1550）

| 类别 | 入口 |
|---|---|
| 嘉立创 CLI | [官方 CLI 指南](https://prodocs.lceda.cn/cn/api/guide/cli.html) · [面向智能体的精简文档](https://prodocs.lceda.cn/storage/texts/api/guide/cli-for-ai.md) · [下载页](https://lceda.cn/page/download) · [版本记录](https://pro.lceda.cn/page/update-record) |
| 嘉立创 3D/工程 | [工程另存为本地](https://prodocs.lceda.cn/cn/project/file-save-as-local/) · [3D 模型管理器](https://prodocs.lceda.cn/cn/pcb/tools-3d-model-manager/index.html) · [STEP 导出条件](https://prodocs.lceda.cn/cn/pcb/export-3d-file/index.html) · [版本功能对比](https://prodocs.lceda.cn/cn/introduction/std-vs-pro/) |
| KiCad | [下载](https://www.kicad.org/download/) · [官方 CLI](https://docs.kicad.org/10.0/en/cli/cli.html) · [IPC 及版本边界](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/) · [pcbnew 绑定](https://dev-docs.kicad.org/en/apis-and-binding/pcbnew/) |
| Altium | [安装指南](https://www.altium.com/documentation/altium-designer/installation-management/installing) · [系统要求](https://www.altium.com/documentation/altium-designer/installation-management/system-requirements) · [脚本接口](https://www.altium.com/documentation/altium-designer/scripting/writing-scripts) · [脚本创建](https://www.altium.com/documentation/altium-designer/scripting/creating-storing-scripts) · [3D Body](https://www.altium.com/documentation/altium-designer/pcb/3d-bodies) |
| Cadence | [Allegro X 中国区](https://www.cadence.com/zh_CN/home/tools/pcb-design-and-analysis/allegro-x-design-platform.html) · [软件/Viewer 下载](https://www.cadence.com/en_US/home/support/software-downloads.html) · [客户下载入口](https://downloads.cadence.com/) · [Constraint Manager 与 CSet](https://community.cadence.com/cadence_technology_forums/pcb-design/f/allegro-x-pcb-editor/59115/pcb-design-rule-checks-demystified/1398530) |
| 宿主/规范 | [Agent Skills 规范](https://agentskills.io/specification) · [WorkBuddy 技能规范](https://open.workbuddy.cn/docs/skill) · [WorkBuddy 技能使用](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market) · [MCP 架构](https://modelcontextprotocol.io/docs/learn/architecture) · [DeepSeek 工具调用](https://api-docs.deepseek.com/guides/tool_calls/) |

> 链接不是永久兼容承诺，不固定其他用户的安装路径、端口或命令（231）。**只读取所选 EDA 需要的资料，并按实际版本现场核验**。

## 7. 与本工程（LCEDA Co-Design Agent）的衔接

- 本 skill 提供**跨 EDA 全流程交付合同与接入方法**；本工程的 API 门限、16 条陷阱、50 条规则、893 方法索引、`gateWrite()` / 命令组事务 / `/api/jobs` 队列口径全在 `lceda-pcb-design-rules` 与 `AGENTS.md`，**以本工程实测为准**。
- 原文 2.4.2 的 `doc api` / `invoke --session` / `--code-file` / `session list` 与本工程 CLI 用法同源，但**版本不同**（原文 4.1.60 / 基线 4.1.70；本工程 V4.1.126），具体命令以本工程 `AGENTS.md` 常用命令段为准。
- WorkBuddy 侧边界：不碰 `src/**` / `server.ts` / `mcp/**`，不自行启动 3102，只做只读探活；代码需求写成「现象 ↔ 期望 ↔ 建议落点」交 Antigravity。

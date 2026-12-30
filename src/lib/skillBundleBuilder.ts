import JSZip from 'jszip';
import type { CustomSkillProfile, EdaProject } from '../types/eda';
// Raw sources: the exported Skill/MCP bundle reuses the exact same CLI kernel.
import MCP_SERVER_SRC from '../../mcp/lceda-mcp-server.mjs?raw';
import LCEDA_CORE_SRC from '../../mcp/lceda-core.mjs?raw';
import LCEDA_SCRIPTS_SRC from '../../mcp/lceda-scripts.mjs?raw';
import LCEDA_RULES_SRC from '../../mcp/lceda-rules.mjs?raw';
import LOCAL_BRIDGE_SRC from '../../scripts/local-bridge.mjs?raw';
import WIKI_SCH_SELECTION_MD from '../../references/lceda-wiki-schematic-and-selection.md?raw';
import WIKI_LAYOUT_MODULES_MD from '../../references/lceda-wiki-pcb-layout-and-modules.md?raw';
import WIKI_ROUTING_SI_MD from '../../references/lceda-wiki-routing-si-and-stackup.md?raw';
import WIKI_DFM_ERRORS_MD from '../../references/lceda-wiki-dfm-and-error-solving.md?raw';
import GOLDEN_EPRO_PATTERNS_MD from '../../references/lceda-golden-epro-patterns.md?raw';
import EXAM_RUBRIC_MD from '../../references/lceda-exam-rubric.md?raw';
import DETECT_CLI_SH from '../../scripts/detect-easyeda-cli.sh?raw';
import DETECT_CLI_PS1 from '../../scripts/detect-easyeda-cli.ps1?raw';
import DETECT_CLI_CMD from '../../scripts/detect-easyeda-cli.cmd?raw';

export interface GeneratedSkillFiles {
  skillMd: string;
  hardwareContextJson: string;
  mcpServerJs: string;
  mcpCoreJs: string;
  mcpScriptsJs: string;
  mcpRulesJs: string;
  mcpConfigJson: string;
  cliCheatsheetMd: string;
  localBridgeJs: string;
  subagentApiDoc: string;
  wikiSchSelectionMd: string;
  wikiLayoutModulesMd: string;
  wikiRoutingSiMd: string;
  wikiDfmErrorsMd: string;
  goldenEproPatternsMd: string;
  examRubricMd: string;
  detectCliSh: string;
  detectCliPs1: string;
  detectCliCmd: string;
}


/** Rewrites repo-relative imports so the flattened zip stays self-contained. */
function patchBundleImports(source: string): string {
  return source
    .replace(/from '\.\.\/mcp\/lceda-core\.mjs'/g, "from './lceda-core.mjs'")
    .replace(/from '\.\.\/mcp\/lceda-scripts\.mjs'/g, "from './lceda-scripts.mjs'")
    .replace(/from '\.\.\/scripts\/local-bridge\.mjs'/g, "from './local-bridge.mjs'");
}

export function buildAgentSkillFiles(
  bridgePort = 49731,
  customSkill?: CustomSkillProfile | null,
  project?: EdaProject | null
): GeneratedSkillFiles {
  const baseSkillMd = `---
name: lceda-codesign-agent
description: >
  Unified AI Agent Skill combining Datasheet Reader (datasheet_reader_skill),
  Schematic-Informed Circuit Design & Verified Subcircuits (easyeda-agent),
  Schematic-PCB Co-Design ERC/DRC/SI/DFM Review (eda-ai-review), and Official
  EasyEDA Pro CLI/MCP (easyeda-api-skill & prodocs.lceda.cn/cn/api/guide/cli.html).
---

# LCEDA Pro Co-Design & Review Agent Skill

You are an autonomous hardware co-design & review engineer driving **嘉立创EDA专业版 / EasyEDA Pro** via the official CLI (\`lceda-pro\` / \`easyeda-pro\`) and extension API (\`eda.*\`).

## 1. Core Workflow (4-Stage Hardware Loop)

1. **Datasheet First (\`datasheet_reader_skill\`)**
   - Extract pin numbers, names, electrical direction, Absolute Maximum Ratings, Vref, and layout keepout rules before placing or reviewing components.
   - Verify feedback divider math ($V_{out} = V_{ref}(1 + R_{top}/R_{bot})$) against downstream MCU VDD max ratings.
2. **Official CLI Introspection (\`easyeda-api-skill\` & \`easyeda/easyeda-cli-skill\`)**
   - Always detect first (never hardcode paths or assume PATH): run bundled \`scripts/detect-easyeda-cli.ps1\` / \`scripts/detect-easyeda-cli.sh\` (or \`GET /api/cli/detect\`), then \`lceda-pro doctor\` and \`lceda-pro mode query\`.
   - Never guess \`eda.*\` API signatures. Query \`doc api\` progressively (\`--search\` → \`--class-name\` → \`--method-name\`; never dump bare \`doc api\` and never combine \`--search\` with \`--class-name\`):
     \`\`\`bash
     lceda-pro doc api --search PrimitiveComponent
     lceda-pro doc api --class-name SCH_PrimitiveComponent
     lceda-pro doc format --class-name TMSchComponent
     \`\`\`
   - Respect Source API version gates (\`>=4.1.83\` \`SCH_Source*\`, \`>=4.1.106\` \`waitForPersistReady\`, \`>=4.1.118\` \`waitForAllDocsConsistent\`); \`PCB_Source*\` is alpha (keep \`PCB_Primitive*\` fallback). Write only under \`SYS_FileSystem.getProjectsPaths()\`.
3. **Schematic-Informed Incremental Design & Co-Design Audit (\`eda-ai-review\` + \`easyeda-agent\`)**
   - Call \`lceda_analyze_topology\` before adding circuits to inspect existing power rails, voltage domains, bus pull-ups, MCU spare pins, and free PCB slots.
   - Prefer \`lceda_instantiate_circuit_block\` for verified subcircuits (Type-C 5.1k CC + ESD, AMS1117-3.3, TPS54302 Buck, CH340C, SHT30, ESP32-S3, WS2812B).
   - **ERC / Datasheet / SI / DFM**: Type-C CC 5.1k pull-downs, floating EN/NRST pins, cross-voltage-domain mismatch, missing I2C pull-ups, USB DP/DM swaps, Buck hot-loop & bootstrap cap, RF antenna keepout vs GND pour collision, decoupling cap proximity, and JLCPCB DFM trace/space/via thresholds.
4. **Dry-Run + Read-Back Verification**
   - Preview scripts only. Use dedicated tools for approved changes and verify the result independently.

## 1.5 Four-Element Requirements & Pre-Tapeout 3-Angle Cross-Review (\`aipcb\` Methodology)

1. **Four-Element Dynamic Requirements Structuring (\`四要素需求工程化\`)**
   - When requirements miss critical specs (power rail/current rating, core architecture, safety/isolation), ask at most 1 lightweight round of 2–4 targeted questions with concrete defaults ("按默认来" skips).
   - Always structure designs into 4 elements before drawing:
     1. 场景、板厂工艺约束、供电树与电流等级；
     2. 核心器件选型与真实 LCSC 料号/封装；
     3. 外设接口、控制逻辑、**上电默认安全状态**与防反接/过流/ESD 硬件保护；
     4. 原理图/PCB 功能分区与按电路类型点名的重点走线/回流策略（功率/射频/DC-DC/模拟/高速）。
2. **Pre-Tapeout 3-Angle Independent Cross-Review (\`ERC/DRC 0 报错 ≠ 可直接打板\`)**
   - Even after \`ERC/DRC = 0\`, call \`POST /api/review/pre-tapeout\` (or perform 3 independent checks):
     1. 原理图电气逻辑（耐压余量、BOOT/NRST/TX-RX、上电默认电平与保护）；
     2. 符号-封装-极性-丝印与接插件板边朝向一致性；
     3. 载流线宽、换层过孔、去耦贴片距离、净空区与完整地回流。
   - Output risk-ranked findings (\`P0/P1/P2\`) plus 5–8 concrete human final sign-off items (\`供电与耐压\`、\`关键引脚\`、\`封装与方向\`、\`载流与过孔\`、\`结构与防呆\`).
3. **Routing Tidiness Redlines & 6-Dimension Matrix (\`pcb-revision-release\` Contracts)**
   - **5 Routing Redlines (\`RL-1~RL-5\`)**: ①无依据碎折/绕回/冗余换层、②总线散乱或不受控耦合、③薄弱接入/盘中孔、④无依据供电窄颈、⑤丝印跨座歧义（插座 1 脚/正负极与多芯片前缀）；触犯任一条即使 \`DRC=0\` 也判布线不合格，禁止将无约束 A* 原生输出当作工程成果。
   - **6-Dimension Separate Reporting**: 原理图可读性 / 布局布线工整 / 铺铜接地回流 / 电气 / 制造 / 实板验证分别标状态（\`通过/未通过/待验证/不适用\`），不以总 PASS 掩盖缺项；工作区可按需用 \`.workbuddy/skills/pcb-revision-release/scripts/lookup.py\` 检索完整交付/首板/CCC 合同。

## 2. Official JLCEDA Wiki Engineering References (Bundled in \`references/\`)
- \`references/lceda-wiki-schematic-and-selection.md\`: 原理图规范、26 类实战电路公式（MLCC DC 偏压降额、I2C 上拉、晶振匹配、Type-C 双 5.1k、接口 ESD 结电容）与 23 类器件选型。
- \`references/lceda-wiki-pcb-layout-and-modules.md\`: 嘉立创《PCB 设计布局指导》六步法与 14 大模块（DC-DC/LDO/晶振/天线/USB/网口/HDMI/MIPI/eDP/Audio/LPDDR4/eMMC/SD/SIM）硬性布局布线指标。
- \`references/lceda-wiki-routing-si-and-stackup.md\`: 《PCB 设计走线指导》十大错误避坑、载流与换层过孔、开尔文连接、2/4/6 层叠层与假八层避坑、3W/5W/20H、等长/端接、过孔 Stub、AGND/DGND 与孤铜/平衡铜治理。
- \`references/lceda-wiki-dfm-and-error-solving.md\`: 嘉立创 DFM 工艺与免费打样红线、防立碑三大铁律、盘中孔塞孔、IEC 60664-1 高压爬电距离及 \`ERR-01~08\` 实测翻车纠错处方。
- \`references/lceda-golden-epro-patterns.md\`: 从 5 份立创官方/精品原生 \`.epro\` 工程蒸馏的实战规范：原理图紧致原子分区（紧邻 \`40–55×10mil\`、模块内直连导线）、\`12/20mil\` 过孔 + 60–85% GND 缝合孔阵、晶振顶层 \`[6,7]\` 与 ESP32 天线双层 \`[6,7]\` 禁铜区、顶底双面排针功能丝印（\`mirror: false\`）以及多板实测黄金 LCSC 料号库。

## 2.5 Live-First 实操优先与黄金工艺红线
- 检测到本地嘉立创 EDA 会话在线时，**首轮必须直接操作客户端**并按 4 阶段可见推进（\`M1 实号+板框\` → \`M2 紧致直连原理图+ERC\` → \`M3 实机摆件+最小交叉旋转\` → \`M4 布线+禁铜区+GND缝合孔+双面正向丝印+DRC=0+截图自检\`），严禁后台空转推算烧 token。
- 顶底丝印（\`pcb_PrimitiveString\`）必须传布尔 \`mirror: false\`（禁止传数字 \`0/1\`）；晶振顶层铺铜前必放 \`pcb_PrimitiveRegion\` \`[6,7]\` 禁铜区；紧凑型双层板优先选用实测黄金小封装（如 \`ME6211 C82942\`、\`CH340K C968586\`、\`Type-C 16P C2765186\`）。
`;

  const wikiFooter = `
### 嘉立创官方 Wiki 与原生 .epro 黄金工程规范（已随包内置）
- \`references/lceda-wiki-schematic-and-selection.md\`（原理图、实战电路计算与元器件选型）
- \`references/lceda-wiki-pcb-layout-and-modules.md\`（PCB 布局六步法与 14 大核心模块规范）
- \`references/lceda-wiki-routing-si-and-stackup.md\`（走线十大避坑、层叠阻抗、高速 SI/PI 与铺铜接地）
- \`references/lceda-wiki-dfm-and-error-solving.md\`（嘉立创 DFM 量产工艺、高压安规与常见报错纠错）
- \`references/lceda-golden-epro-patterns.md\`（立创地阔星/天空星/ESP32 原生 .epro 原理图紧致分区、GND 缝合过孔、晶振/天线禁铜、双面丝印与黄金 LCSC 料号）`;

  const enabledRules = customSkill?.customRules.filter((r) => r.enabled) ?? [];
  const skillMd = customSkill
    ? `${customSkill.compiledSkillMd}

---

## 补充工艺与启用的专属核验规则 (${enabledRules.length} 条)
- **目标领域**: ${customSkill.targetDomain}
- **板层/铜厚**: ${customSkill.fabConstraints.boardLayers} 层板 · ${customSkill.fabConstraints.copperOz} oz
- **最小线宽/线距/钻孔**: ${customSkill.fabConstraints.minTraceMm}mm / ${customSkill.fabConstraints.minSpaceMm}mm / ${customSkill.fabConstraints.minDrillMm}mm
- **首选贴片封装与阻抗**: ${customSkill.fabConstraints.preferredPackage} · ${customSkill.fabConstraints.impedanceRules}
- **绑定核心芯片手册**: ${customSkill.boundPartNumbers.join(', ') || '未指定'}

### 专属核验清单
${enabledRules.map((r, i) => `${i + 1}. [${r.severity.toUpperCase()}][${r.category}] **${r.title}**: ${r.ruleText}`).join('\n')}

### 上下文挂载文件
请同时读取 \`references/hardware-context.json\` 中固化的 BOM、引脚约束和参考网表拓扑。

### 四要素规划与打板前三维交叉审查铁律（\`ERC/DRC 0 报错 ≠ 可直接打板\`）
- 前向设计前先核对「供电树与默认假设 / LCSC 选型 / 上电默认安全状态与保护 / 重点走线与回流」四要素；缺关键参数最多追问 1 轮（附默认值）。
- 生成或优化完成后，调用 \`POST /api/review/pre-tapeout\` 执行「电气逻辑与安全 / 符号封装极性与朝向 / 载流去耦与回流」三维交叉复查，核验布线工整度五条红线（\`RL-1~RL-5\`）、输出 6 维分项验收矩阵与 5 大人工终检清单；完整交付合同见工作区 \`.workbuddy/skills/pcb-revision-release/\`（\`lookup.py\` 按需检索）。
${wikiFooter}
`
    : baseSkillMd;

  const hardwareContextJson = JSON.stringify(
    {
      schemaVersion: '1.0',
      generatedAt: new Date().toISOString(),
      customSkill: customSkill
        ? {
            id: customSkill.id,
            name: customSkill.name,
            targetDomain: customSkill.targetDomain,
            hardwareBrief: customSkill.hardwareBrief,
            fabConstraints: customSkill.fabConstraints,
            boundPartNumbers: customSkill.boundPartNumbers,
            referenceTopologySummary: customSkill.referenceTopologySummary,
            activeRules: enabledRules,
          }
        : null,
      activeProjectContext: project
        ? {
            name: project.name,
            board: project.board,
            bomSummary: project.schematic.components.map((c) => ({
              designator: c.designator,
              value: c.value,
              lcscPart: c.lcscPart,
              footprint: c.footprint,
              pins: c.pins.map((p) => `${p.number}:${p.name}->${p.net || 'NC'}`),
            })),
            datasheets: project.datasheets.map((d) => ({
              partNumber: d.partNumber,
              lcscPart: d.lcscPart,
              package: d.package,
              vrefVolts: d.vrefVolts,
              absMaxRatings: d.absMaxRatings,
              pinRules: d.pinRules,
              pcbLayoutGuidelines: d.pcbLayoutGuidelines,
            })),
          }
        : null,
    },
    null,
    2
  );

  // Bundle the *real* runtime files instead of duplicating templates, so the
  // exported package can never drift from the CLI syntax used by this app.
  // (`../mcp/lceda-core.mjs` is flattened to `./lceda-core.mjs` inside the zip.)
  const mcpServerJs = patchBundleImports(MCP_SERVER_SRC);
  const localBridgeJs = patchBundleImports(LOCAL_BRIDGE_SRC);
  const mcpCoreJs = LCEDA_CORE_SRC;
  const mcpScriptsJs = LCEDA_SCRIPTS_SRC;

  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        'lceda-codesign': {
          command: 'node',
          args: ['<ABSOLUTE_PATH_TO>/mcp-server.mjs'],
          env: {
            LCEDA_SERVER_URL: typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)
              ? window.location.origin : 'http://127.0.0.1:3102',
            LCEDA_CLI_BIN: '',
            LCEDA_MCP_PROFILE: 'full',
          },
        },
      },
    },
    null,
    2
  );

  const cliCheatsheetMd = `# 嘉立创EDA专业版官方 CLI 速查（lceda-pro / easyeda-pro v4.1.70+）

> 权威来源：\`https://prodocs.lceda.cn/cn/api/guide/cli.html\`、\`https://prodocs.lceda.cn/docs/cli-for-ai.md\` 与官方 \`easyeda/easyeda-cli-skill\` (Apache-2.0)
> 本机 \`--help\` / \`doc api\` / \`doc format\` 永远优先于任何文档。

## 0. 安装探测与铁律
0. **会话开始先只读探测**（勿硬编码 \`C:\\Program Files\\...\`，国内 \`lceda-pro\` 与国际 \`easyeda-pro\` 严禁混用）：
   - Windows：\`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/detect-easyeda-cli.ps1 -Text\`
   - macOS / Linux / Git Bash：\`bash scripts/detect-easyeda-cli.sh --text --doctor\`
1. 所有命令返回统一 JSON：\`{ ok, value, logs, durationMs }\`；失败为 \`{ ok:false, error:{code,message} }\`。
2. **\`invoke\` 的 \`ok:true\` 只代表 JS 跑完**，业务结果与 Source API 内层 \`res.ok\` 都必须检查并 \`throw\` 失败。
3. 长脚本用 \`--code-file\`（Windows \`--code\` 约 32KB 上限，超限无 JSON 信封）。
4. PowerShell 抓不到 stdout，请用 bash 或管道 \`| Out-String\`。
5. 关闭 CLI 打开的会话时带 \`--destroy\`；**不要关闭用户自己打开的会话**（\`origin:user\`）。
6. 文件写入仅限 \`SYS_FileSystem.getProjectsPaths()\` 根目录内；\`saveFileToFileSystem(uri, data, fileName?)\` 无第 4 个 \`force\` 参数。

## 1. 环境与会话
\`\`\`bash
lceda-pro doctor                       # 探测端点/桥接，看 connected / versionMatch
lceda-pro open                         # 新建编辑器窗口，返回 sessionId
lceda-pro open --path "C:/proj/My.eprj3" --headless true
lceda-pro session list
lceda-pro session close --session <id> --destroy
lceda-pro mode query
lceda-pro mode switch --target half_offline
lceda-pro functions --session <id>
\`\`\`

## 2. API 检索（渐进披露，不要整表倾倒或将 \`--search\` 与 \`--class-name\` 混用）
\`\`\`bash
lceda-pro doc api --search createBoard              # 1. 关键词定位（≤50 条）
lceda-pro doc api --class-name DMT_Project          # 2. 单类方法列表
lceda-pro doc api --class-name DMT_Project --method-name createProject  # 3. 单方法详情
lceda-pro doc external --session <id> --class-name <group>
lceda-pro doc format --class-name TMSchComponent
# 禁止裸跑 doc api / doc format（约 62KB）直接塞入对话上下文
\`\`\`
> 提示：\`SCH_Source*\`（v4.1.83+）为原理图快路径；\`PCB_Source*\` / \`DMT_Source*\` 当前仍为 alpha，默认走 \`PCB_Primitive*\` 画布路径。

## 3. 执行脚本
\`\`\`bash
lceda-pro invoke --session <id> --code "return 1 + 1"
lceda-pro invoke --session <id> --code-file step.js
lceda-pro invoke --session <id> --args '{"d":"R1"}' --code "const a=__CLI__.args; return a.d;"
\`\`\`

## 4. 写入原理图（实测 V4.1.126 验证流程）
\`\`\`js
const map = await eda.lib_Device.getByLcscIds(['C17513'], undefined, true);
const hit = map['C17513'] || (await eda.lib_Device.search('C17513'))[0];
const comp = await eda.sch_PrimitiveComponent.create(hit, 400, 610, undefined, 0, false, true, true);
const asyncComp = typeof comp.toAsync === 'function' ? comp.toAsync() : comp;
if (asyncComp.setState_Designator) { asyncComp.setState_Designator('R1'); await asyncComp.done?.(); }
const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(comp.getState_PrimitiveId());
await eda.sch_PrimitiveWire.create([400, 660, 400, 630]);
await eda.sch_PrimitiveComponent.createNetFlag('Power', 'VCC', 400, 660, 0, false);
await eda.sch_Document.save();
\`\`\`

## 5. 检查与同步
\`\`\`js
await eda.sch_Document.save();
await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
const erc = await eda.sch_Drc.check(true, false, true);      // verbose 违规
const passed = await eda.pcb_Drc.check(true, false, false);  // 布尔
const detail = passed ? null : await eda.pcb_Drc.checkDetailed();
await eda.pcb_Document.importChanges(undefined, true);       // 设计 → 导入变更
\`\`\`

## 6. 制造导出
严禁 AI 调用嘉立创 EDA 内置自动布线，包括同步、优化和脚本。普通板使用工作台本地路由；同步按真实焊盘计算，复读后报告飞线与 DRC。
\`\`\`js
const gerber = await eda.pcb_ManufactureData.getGerberFile('Gerber');
const pnp = await eda.pcb_ManufactureData.getPickAndPlaceFile('PnP', 'csv');
const bom = await eda.sch_ManufactureData.getBomFile('BOM', 'xlsx');
const net = await (await eda.sch_ManufactureData.getNetlistFile('NET', 'Protel2')).text();
await eda.sys_FileSystem.saveFileToFileSystem('C:/proj/out/', gerber);  // 不覆盖同名文件
\`\`\`

## 7. 顺序、版本门限与屏障（不可混用）
| 场景 | API | 最低版本 |
| :-- | :-- | :-- |
| 项目树就绪 | \`DMT_Project.waitForReady()\` | \`v4.1.79+\` |
| 文档/标签页就绪 | \`DMT_EditorControl.openDocument()\` → \`waitForDocumentReady(tabId)\` | \`v4.1.79+\` |
| Source 原理图写入 | \`SCH_Source*\` + \`SCH_SourcePin.getGeometry()\` | \`v4.1.83+ / v4.1.91+\` |
| Source 数据刷盘（\`.eprj3\`） | \`SCH_SourceDocument.waitForPersistReady()\` | \`v4.1.106+\` |
| 画布/DRC/网表重建 | \`SCH_Document.waitForAllDocsConsistent()\` | \`v4.1.118+\` |

## 8. 常见错误码
| code | 处理 |
| :-- | :-- |
| \`NOT_CONNECTED\` / \`connected:false\` | 打开客户端工程，或用 \`open\` 建会话 |
| \`ENAMETOOLONG\` | 改用 \`--code-file\` |
| \`REQUEST_TIMEOUT\` | 提高 \`--timeout\`（最大 86400000），拆分批量操作 |
| \`PERSIST_TIMEOUT\` | 可重试；\`PERSIST_FAILED\` 为真实失败 |
| \`INVALID_PARAM\` | 参数非法 |
`;

  const subagentApiDoc = `# 子 Agent (Sub-Agent) 与专属 Skill 调用指南

本系统支持两种生产集成架构，并支持透传用户定制的 \`customSkill\` 规则包：
1. **外接大模型独立运行**：服务端内置 Gemini Function-Calling 编排循环（/api/agent/run）。
2. **作为子 Agent / 工具服务由其他主 Agent 调用**（Claude Code、Cursor、Dify、LangGraph、OpenClaw 等）：

## 方式 A：HTTP Sub-Agent 接口（远程或跨框架主 Agent 编排）
- **能力清单探测**：\`GET /api/v1/agent-card\`
- **编译专属硬件 Skill**：\`POST /api/skills/compile\`
- **子 Agent 任务委托**（可附带 \`customSkill\`）：\`POST /api/v1/subagent/invoke\`
\`\`\`bash
curl -X POST http://localhost:3102/api/v1/subagent/invoke \\
  -H "Content-Type: application/json" \\
  -d '{
    "task": "基于已附带工程与专属 Skill 执行 ERC/DRC 协同审查并生成修复脚本",
    "project": { "...": "EdaProject JSON" },
    "customSkill": { "...": "CustomSkillProfile JSON (可选)" }
  }'
\`\`\`
- **纯确定性规则引擎接口**（零大模型耗时）：\`POST /api/v1/tools/audit\`
- **多模态 Datasheet 解析接口**：\`POST /api/datasheet/parse\`

## 方式 B：本地 MCP Server（stdio 协议直接挂载至主 Agent）
使用本压缩包内的 \`mcp.json\` 与 \`mcp-server.mjs\`，配合已定制导出的 \`SKILL.md\` 和 \`references/hardware-context.json\`，主 Agent 可精准理解目标板卡约束并直驱 \`easyeda-pro\` CLI。
`;

  return {
    skillMd: skillMd + "\n\n## 布线限制\n严禁 AI 调用嘉立创 EDA 内置自动布线，包括同步、优化和脚本。普通板使用工作台本地路由；同步按真实焊盘计算，复读后报告飞线与 DRC。\n",
    hardwareContextJson,
    mcpServerJs,
    mcpCoreJs,
    mcpScriptsJs,
    mcpRulesJs: LCEDA_RULES_SRC,
    mcpConfigJson,
    cliCheatsheetMd,
    localBridgeJs,
    subagentApiDoc,
    wikiSchSelectionMd: WIKI_SCH_SELECTION_MD,
    wikiLayoutModulesMd: WIKI_LAYOUT_MODULES_MD,
    wikiRoutingSiMd: WIKI_ROUTING_SI_MD,
    wikiDfmErrorsMd: WIKI_DFM_ERRORS_MD,
    goldenEproPatternsMd: GOLDEN_EPRO_PATTERNS_MD,
    examRubricMd: EXAM_RUBRIC_MD,
    detectCliSh: DETECT_CLI_SH,
    detectCliPs1: DETECT_CLI_PS1,
    detectCliCmd: DETECT_CLI_CMD,
  };
}

export async function downloadAgentSkillZip(
  bridgePort = 49731,
  customSkill?: CustomSkillProfile | null,
  project?: EdaProject | null
): Promise<Blob> {
  const files = buildAgentSkillFiles(bridgePort, customSkill, project);
  const zip = new JSZip();
  zip.file('SKILL.md', files.skillMd);
  zip.file('scripts/detect-easyeda-cli.sh', files.detectCliSh);
  zip.file('scripts/detect-easyeda-cli.ps1', files.detectCliPs1);
  zip.file('scripts/detect-easyeda-cli.cmd', files.detectCliCmd);
  zip.file('references/hardware-context.json', files.hardwareContextJson);
  zip.file('references/lceda-pro-cli-cheatsheet.md', files.cliCheatsheetMd);
  zip.file('references/lceda-wiki-schematic-and-selection.md', files.wikiSchSelectionMd);
  zip.file('references/lceda-wiki-pcb-layout-and-modules.md', files.wikiLayoutModulesMd);
  zip.file('references/lceda-wiki-routing-si-and-stackup.md', files.wikiRoutingSiMd);
  zip.file('references/lceda-wiki-dfm-and-error-solving.md', files.wikiDfmErrorsMd);
  zip.file('references/lceda-golden-epro-patterns.md', files.goldenEproPatternsMd);
  zip.file('references/lceda-exam-rubric.md', files.examRubricMd);
  // Dynamically bundle live self-evolved .epro learned patterns when server is reachable
  if (typeof fetch === 'function') {
    try {
      const resp = await fetch('/api/v1/learn/library');
      if (resp.ok) {
        const data = (await resp.json()) as { ok?: boolean; markdownPreview?: string };
        if (data?.ok && data.markdownPreview) {
          zip.file('references/lceda-learned-patterns.md', data.markdownPreview);
        }
      }
    } catch {
      // Offline export fallback still includes static golden patterns
    }
  }
  zip.file('mcp-server.mjs', files.mcpServerJs);
  zip.file('lceda-core.mjs', files.mcpCoreJs);
  zip.file('lceda-scripts.mjs', files.mcpScriptsJs);
  zip.file('lceda-rules.mjs', files.mcpRulesJs);
  zip.file('mcp.json', files.mcpConfigJson);
  zip.file('local-bridge.mjs', files.localBridgeJs);
  zip.file('SUBAGENT_API.md', files.subagentApiDoc);
  return zip.generateAsync({ type: 'blob' });
}


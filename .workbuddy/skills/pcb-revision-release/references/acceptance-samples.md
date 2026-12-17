# 验收样例与可执行脚本清单

> 原文有 **5 段内嵌 EDA 助手**（附录 E）与 **4 段对账/核对样例脚本**。本包已按附录 E 规则把它们提取为真实脚本文件，逐段记录来源行段、编码、SHA-256、实跑结果与**不能推出的结论**。
> 脚本清单的机器可读版见 `scripts/manifest.json`（`python scripts/lookup.py --script <关键词>` 可查）。

## 1. 五段内嵌 EDA 助手（附录 E，原文 1684–2909）

按原文附录 E 的规则提取：定位 `BEGIN/END EMBEDDED SCRIPT` 标记之间唯一代码块、排除标记与围栏、统一 LF 且保留末尾换行、Python/Pascal 用 UTF-8 无 BOM、PowerShell 用 UTF-8 带 BOM、保存后核 SHA-256 与附录 D「脚本身份」表（1668–1678）。

**本包实测：5/5 段 SHA-256 与原文声明及附录 D 表格逐条一致。**

| 脚本 | 原文行段 | 编码 | SHA-256（前 12） | 平台 / 用途 |
|---|---|---|---|---|
| `scripts/kicad_connect.py` | 1705–2080 | utf-8 | `c39f7530577b` | KiCad CLI 有界探测、可选只读 IPC / 隔离 CLI smoke |
| `scripts/altium_connect.ps1` | 2089–2314 | utf-8-sig | `4be5db1a9164` | AD 探测 / 显式启动 / 生成只读握手脚本 / 核验报告 |
| `scripts/altium_probe.pas` | 2322–2372 | utf-8 | `471fb5eed574` | AD DelphiScript **模板**，需 `PrepareProbe` 生成实例后才能用 |
| `scripts/cli_connect.py` | 2380–2618 | utf-8 | `93f395f9ea81` | 嘉立创 EDA 专业版国内版 CLI 定位与端点检查 |
| `scripts/cli_release.py` | 2626–2904 | utf-8 | `d243013f37e7` | 官方安装包选择 / 公开直链下载 / 浏览器接管 |

本机冒烟（**只读**）：3 个 Python 助手 `--help` 均正常输出；**未**做 EDA 探测、未启动任何 EDA、未下载安装包、未改用户工程。

复现提取到工作目录：

```bash
python scripts/extract-embedded.py --verify-only                  # 只核哈希
python scripts/extract-embedded.py --output-dir ./extracted-tools  # 落地 5 段到 <dir>/scripts/
python scripts/extract-embedded.py --output-dir ./extracted-tools --with-samples --only cli_connect.py
```

> 附录 E 第 5 条：附录 B 的 `scripts/...` 与附录 C 的 `$skillRoot` 都指**工具提取根目录**，不是 SKILL.md 所在目录；AD 两段必须同放该目录的 `scripts/`。

## 2. 四段对账 / 核对样例脚本

| 脚本 | 原文行段 | 命令 | 本机实测（2026-12-12） |
|---|---|---|---|
| `check_allegro_constraints.py` | 269–372 | `python check_allegro_constraints.py` 或 `… expected.csv actual.csv` | **通过**：无参合成样例输出 `TX0 覆盖匹配` / `TX1 预期约束缺失` / `TX2 检查禁用` / `TX3 有例外待核 W7` / `TX4 有效限值不符，要求 10 ps，实际 16 ps` / `AUX 意外成员` |
| `check_adc_upgrade.py` | 582–617 | `python check_adc_upgrade.py` | **通过**：CH1/CH2 `采用模块修改`、CH3 `Rf_ohm 一致`、CH4 `冲突待决` + `cal 保留实例修改` |
| `check_s21.py` | 1006–1088 | `python check_s21.py filter.s2p 1e9 3.1 --z0-ohm 50` | **未实跑**：本机无 `scikit-rf`（原文要求 NumPy + scikit-rf 环境），如实标注 |
| `check_hdi_stack.py` | 2920–3164 | `python check_hdi_stack.py --self-test` / `… design.json --fab fab.json` / `… hdi_fixture.json` | **通过**：`合成基线、板号/工厂、工序可达、连续子叠层、通孔/埋孔分类及组合均符合预期` |

`check_adc_upgrade.py` 是本包内化时**新起的文件名**（原文只说「用 Python 3 运行此例」，未给文件名），代码逐字提取自 582–617 围栏，未改动。

一键复跑三个无第三方依赖的样例：`python scripts/verify-skill.py --run-samples`。

## 3. 五个原文验收样例：能证明什么 / 不能推出什么

| 样例 | 原文 | 能证明 | **不能推出** |
|---|---|---|---|
| 查出漏约束的差分对 | 2.4.1，256–377 / `allegro-coverage-check` | 从接口设计要求与原理图引脚独立建立**预期覆盖**，与同一板版 Constraint Manager 的**实际覆盖**对账；比较键用层级实例、对象类型、端点/正负成员和约束项，单位归一后比较实际生效限值 | **CSet 同名、成员数量相等或 DRC 为零**都不能单独回答「每条指定通道都受到了预期约束吗」；来源不全/重复键/解析失败标资料不足；脚本只查**对内偏斜上限（ps）**一个指标，**实际布线偏斜另测**（258、260） |
| 升级四路 ADC 时保住第四路量程 | 3.7，576–620 / `adc-upgrade-check` | 取 B（最初模块版）/ U（拟升级版）/ L（当前实例）三方比较，用层级路径 + 模块内稳定对象身份 + 属性作键，先统一单位；区分对象不存在、属性为空、器件 DNP；定位升级方向与冲突 | 合成电路只用于**演示三方比较与冲突定位**；冲突保留旧模块、新模块、本地值和功能理由供裁决，整组关联的料值、补偿、校准和固件配置须在工作副本一起核准后再提交 ECO；取得样机后还要对各路施加已知输入核校准读数（576、620） |
| 指定频点 S21 插损核对 | 8.3，998–1091 / `touchstone-check` | 按 `−20 log10 | S21 |` 以正值损耗计算，补上项目参考阻抗，两端口与目标阻抗不符时返回复核状态；确认端口、模式和参考面后可加 `--renormalize` 对完整二端口矩阵作数学换算 | 只适用于**被动、两端口、单端**网络；四端口差分数据要另求混模 Sdd21；**重归一化不能移除夹具或补上缺失的连接器**；仅使用专用 Touchstone 文本解析器（1002–1004） |
| HDI 孔结构与压合阶段对账 | 附录 E，2910–3169 / `hdi-stack-check` | 用设计侧 `operations` 与板厂侧 `stages` 两份独立记录，核 `board_id / board_rev / plant / stack_rev / source / layers`，工序可达、连续子叠层切片、`entry_faces`、`stacked`/`staggered` 组合、通孔/埋孔分类；`--self-test` 用合成 12 层数据回归 | **孔表匹配仅证明声明的字段相符**；实际孔位、孔壁质量及可靠性按制造资料和对应批次试验确认；示例的层号、工序名称及微孔组合**只用于回归**（1660、2918） |
| 附录 F 历次实板踩坑教训 | 3170–3203 / `appendix-bringup-lessons` | 8 条案例的「可采纳的教训与不能越过的结论」，及 U201 电源案例的准确边界（SGM62117 Rev.B 2A 输出条件、5A 是典型电感峰值限流、BQ25616 RILIM 510Ω ≈ 0.937A） | 本附录是**案例说明，不是新项目默认 BOM/针序/电压，也不是已完成下一版的证明**；不能锁定「圣邦芯片容量必然不足」为唯一根因，也不能放行原供电设计；品牌喜好、典型值、换件偶然恢复与 DRC 均不能代替逐轨预算、上游功率、启动稳定性、布局/装配及实板并发热测试的证据 |

## 4. 附录 D 的验证边界（1579–1668）

- 原接入助手检查版本 `2026.10.19.1`，首次采用此封装的历史单文件版 `2026.10.27.1`，继承的检查日期 `2026-10-19`；**本节记录内嵌助手的证据范围，不是任何实际 PCB 的电气、布线或制造验收报告**。
- **KiCad：本机 CLI 实测通过** —— macOS arm64 / Python 3.9.6 / KiCad CLI 10.0.6，12 组正向与失败路径检查全得预期结果；但 11 项帮助查询仅证明命令入口存在，隔离图形样本只证明基础文件读写与 SVG 导出链路。**尚未实测**：Windows/Linux、真实 IPC、GUI 编辑与重开、实际项目编辑和完整库依赖、工程电气/制造检查。
- **Altium Designer：已审查源码，运行待验证** —— 本机无 Windows AD / PowerShell / DelphiScript 环境，9 项静态检查 + 16 项动态案例**均未执行**；**不能把静态检查写成 AD 实机通过**。
- 跨平台三维交付实测（1664–1666）：KiCad 10.0.6 与嘉立创 EDA 专业版 4.1.60 均从各自工程导出装配 STEP 并独立读回五个器件；**AD 桌面端重开及 Cadence 原生板重开待相应工作站复验**，结果只适用于该五器件示例。
- 16 层通孔测试板（1662）：可选 ZIP 另附，覆盖该测试板的层序和钻孔映射；复杂产品的 BGA 逃线、高速裕量、板厂加工和批次可靠性由项目分别验证。

## 5. 使用纪律

1. **先用 `scripts/verify-skill.py` 核哈希再用脚本**；脚本被修改后按受影响范围重新检查，**不能沿用不匹配的测试结论**（1670）。
2. 不因读取技能就执行全部源码或启动 EDA；讨论需求、读取或更新技能**不触发软件安装**（1688）。
3. 样例是合成数据回归，**不等于**本板/本工程验收通过；引用结论时标明「合成样例 / 本机实测 / 未实跑」。
4. 本工程（LCEDA Co-Design Agent）的 50 条规则、16 条 API 陷阱与门限数值在 `lceda-pcb-design-rules`，**不与本包样例数值混用**。

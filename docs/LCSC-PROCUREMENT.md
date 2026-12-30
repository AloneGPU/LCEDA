# 从 EDA 导出到立创商城询价

只算缺口时不需要商城账号。Web 工作台可以直接连接商城，也可以将备料工具与商城 MCP 分别接入主 Agent。

## 在 Web 工作台查价

1. 从本机工作台顶部打开「立创商城」，或在工作台地址后加 `#lcsc`。本地地址支持 localhost 和 127.0.0.1，授权期间请使用同一浏览器和地址。
2. 从补购表复制商品编号和数量两列，或粘贴本地备料工具返回的 JSON。点击「核对清单」。重复的编号会合并，单次最多输入 100 行。
3. 点击「连接商城并查询」，在新标签页完成嘉立创官方授权。保留原查询面板，连接成功后它会自动取回结果。若关闭了面板，可重新打开后点击「查询价格和库存」。
4. 核对库存状态、起订量、购买倍数和价格档位。返回的价格不一定适用于补购数量。页面只统计已命中档位且未标记无货的行，参考小计不含运费。请以商城最终结算为准。

工作台使用 OAuth 授权码流程和 PKCE。授权仅存于本机服务内存，用浏览器会话区分。断开连接、授权过期或重启服务后需重新登录。浏览器标签页仅暂存已核对的料号与数量，点击「清空」可移除。查询接口 `POST /api/lcsc/query` 仅调用官方批量详情工具，每批最多发送 10 个编号，数量、位号及本地库存不发送到商城。工作台不提供订单提交功能。

## 接入选择

| 用途 | 配置与检查 |
|---|---|
| 离线备料 | 从仓库根目录使用 [mcp.json](../mcp.json)。保留原有设计服务，新增本地 `lceda-procurement`。在主 Agent 工具列表确认 `lceda_plan_restock`。 |
| 备料及商城询价 | 将 [mcp.client.json](../mcp.client.json) 中所需服务合并进支持 HTTP MCP 和 OAuth 的宿主。此文件使用本机绝对路径及 3103 端口。不要把同名服务导入两次。 |
| 仅连接商城 | 在宿主中添加 HTTP MCP 服务 `lcsc-agent`，地址 `https://agent.szlcsc.com/mcp`，超时 60 秒。在官方页面完成 OAuth。未授权时不能把历史价格当作实时报价。 |

官方入口见[立创商城 Agent](https://www.szlcsc.com/lc_agent.html)。地址和超时取自[官方包](https://agent.szlcsc.com/skills/lcsc-agent.zip)中的 mcp.json。包版本 1.1.12 的工具清单包含商品详情、规格书、替代料、BOM 配单与预下单链接。实际以授权后宿主发现的工具为准。项目未保存商城密码或令牌，也未安装全局插件。

若更换目录或端口，在项目根目录运行以下 PowerShell 命令预览配置，再按宿主支持的格式合并。3102 是项目默认端口，3103 是本次启动端口。

```powershell
$env:LCEDA_SERVER_URL = 'http://127.0.0.1:3103'
node scripts/collect-procurement.mjs --config
```

## 本地核对

1. 在 EDA 中确认当前工程。用设计 MCP 的 full 档调用 `lceda_job_submit`，传入 `{"kind":"export_manufacture","types":["bom","pnp"]}`，再用 `lceda_job_status` 查询 jobId。也可使用 POST /api/jobs/export-manufacture 和返回的 pollUrl。
2. 确认任务完成、result.ok 为 true，从 result.outputDir 取最后一级目录名。核算只读取该目录下同批次的 BOM_Verified.csv 与 PnP_Verified。导出这两个文件没有验证 Gerber。
3. 将下例保存为 plan.json，按实际工程替换所有示例值。库存是每个商城编号的可用总量。同一编号有多笔到货时先相加，预留或已领用的数量先扣除。未列出的库存按零计算。
4. 执行 `node scripts/collect-procurement.mjs plan.json`，或把相同 JSON 交给本地 MCP 工具 `lceda_plan_restock` 或 POST /api/v1/tools/plan-restock。当前输入为 JSON，不直接解析购物车 XLS。

```json
{
  "exportFolder": "export-示例",
  "boards": 45,
  "spares": 5,
  "inventory": { "C99771": 100, "C330747": 60, "C779430": 60 },
  "byRef": { "LED6": "C99771", "LED9": "C99771", "LED12": "C99771", "LED15": "C99771" },
  "exclude": ["TP1", "TP2", "TP3", "TP4"]
}
```

只在确认替代料和安装位后填写 byRef 和 exclude。相同容值的 0603、0805 和直插器件不能仅按名称合并。每个标准料号按全部位号合计用量，乘以目标套数后扣一次库存，缺口下限为零。

- `calculated` 表示数量可计算，核对 substitutions、excluded 和 unusedInventory。仍需确认选型、电气参数及实物适配性。
- `needs_mapping` 表示存在未定料号，查看 unresolved 并按位号补齐。totalBuy 和 quoteItems 保持为空，命令行退出码为 2。
- 无效输入、位号重复、两表位号或封装不一致时停止计算，命令行退出码为 1。
- `quoteItems` 是本地询价预览。用户同意后，主 Agent 仅将必要的 C 码及数量按商城工具声明的参数查询，不传项目路径、整表、位号或库存。核对起订量、包装倍数与价格阶梯后再决定采购。创建在线 BOM、生成预订单、提交订单均需要单独明确的用户指令。

## 回归

运行 `node --import tsx --test scripts/procurement.test.mjs scripts/lcsc-workbench.test.mjs`。测试覆盖库存扣减、缺映射、导出异常、stdio 工具发现、异步任务状态、待人工复核标记、模拟 OAuth 回调、查询拆批和价格档位，不访问商城或真实画布。

项目当前还有两项既有检查待核心维护方处理。运行时规则有 62 条，离线镜像有 57 条，引擎自检也仍预期 57 条。建议从相同规则源重新生成镜像并核对新增规则 ID 和元数据，再更新测试预期。

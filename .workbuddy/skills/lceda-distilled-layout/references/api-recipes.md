# AloneGPU/LCEDA MCP 与 lceda-pro (v4.1.126+) 调用速查

## 1. AloneGPU/LCEDA 标准 MCP 工具调用链路
```text
1. lceda_capabilities              -> 探测客户端与桥接就绪
2. lceda_read_datasheet            -> 提取 Vref / AbsMax / pinRules / keepout
3. lceda_analyze_topology          -> 读取现有电源域、空余 MCU 引脚与 PCB 空间
4. lceda_list_circuit_blocks       -> 优先复用已验证内置电路块
   + tools/search_knowledge.py     -> 检索蒸馏扩展子电路与布局间距先验
5. lceda_instantiate_circuit_block -> 实例化标准电路块
   / lceda_staged_design           -> 分阶段生成原理图与约束布局
6. lceda_place_components          -> 应用无碰撞 PCB 布局（0 overlaps）
7. lceda_draw_and_sync             -> 走工作台本地 pcbRouter.ts 布线（严禁调内置自动布线）
8. lceda_audit_codesign            -> 运行 50 条 ERC/DRC/DFM/SI 联合审查
   + lceda_run_drc_erc             -> 读取官方精确 DRC 坐标与图元 ID
9. lceda_export_artifacts          -> 确认 0 阻塞缺陷后导出 Gerber / BOM / PnP
```

## 2. Windows PowerShell 实测避坑（来自 AloneGPU/LCEDA 排错基线）
- **PowerShell 捕获 stdout**：必须加管道 `| Out-String`，否则返回空输出：
  ```powershell
  lceda-pro doctor | Out-String
  lceda-pro doc api --class-name SCH_SourcePrimitiveWire | Out-String
  ```
- **纯 JS 约束**：通过 `--code-file` 注入编辑器的代码**禁止写 TypeScript 类型标注**（如 `(p: any)` 会报 `Unexpected token ':'`），注释中**禁止出现反引号或 `${}`**。
- **WMIC 缺失报错**：若 `lceda-pro open` 报 `SPAWN_OWNER_FAILED`，请先手动打开嘉立创EDA专业版客户端窗口再执行 `doctor`。
- **图元定位字段**：优先读 `primitiveId`，按三级 fallback 兼容，不要误用 `globalIndex`。

## 3. 原理图 Source API 写入后双屏障
```javascript
const persist = await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 60000 });
if (!persist?.ok) throw new Error('PERSIST_FAILED');
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
```

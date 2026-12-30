# AloneGPU/LCEDA 与大模型画板高频翻车清单

1. **调用嘉立创内置自动布线（最高级别禁令）**：严禁调用 `autoRouting()` / `startAutoRouting()`，必须走 `AloneGPU/LCEDA` 工作台本地 `pcbRouter.ts` / `lceda_draw_and_sync`。
2. **绕过 `ExecutionEngine` 直接野写**：写操作必须走 `lceda_engine_execute` 或专用 MCP 工具，确保有文件锁、快照与自动回滚。
3. **注入脚本夹带 TS 类型或反引号注释**：`lceda-pro invoke` 执行的是纯 JS，带 `(x: number)` 或注释里的 `${}` 会直接导致语法失败或 400。
4. **凭记忆编造引脚号或立创封装**：必须先 `lceda_read_datasheet` + `lceda_search_lcsc` 锁定真实引脚与 C 编号。
5. **手算原理图导线坐标**：`SCH_SourcePrimitiveWire` 不自动吸附；必须通过 `SCH_SourcePin.getGeometry()` 自动引出正交短线并挂 NetLabel。
6. **写完 Source API 未等屏障就读网表/跑 ERC**：必须等待 `waitForPersistReady` 与 `waitForAllDocsConsistent`。
7. **Type-C 共用一颗 5.1kΩ 电阻 / 12V 直挂 AMS1117 给 ESP32 供电**：分别会导致 C-to-C 无电与 LDO 过热烧毁。
8. **忽略叠层 `thickness` 单位是 mil**：未乘 `0.0254` 会把板厚算成 62.99mm。

# PC 工作台与机械协同

在 [本机工作台](http://127.0.0.1:3103/) 打开「外壳建模」。窗口低于 1120 px 时使用横向滚动，保留完整桌面工具。收起助手只影响可见区域，切换工程不会更新已载入的机械模型。

## 从 PCB 开始

1. 在「协同工作台」采集目标 PCB。核对官方图页名。如果切换了板卡，重新采集，避免误用旧快照。
2. 在「外壳建模」选择「读取 PCB 装配体」。客户端按 STEP 装配体导出，仅包含可导出的真实模型。缺少三维模型的器件不会自动补形，实际高度和接口位置要另行核实。
3. 已在嘉立创中绘制外壳时选择「读取 EDA 外壳」。无原生壳时先参考[嘉立创外壳边框指南](https://prodocs.lceda.cn/cn/pcb/place-3d-shell-outline/)绘制并预览。工作台不创建或覆盖原生外壳。
4. 直接导入限制为 64 MiB。客户端桥接另受单次返回上限限制，压缩结果超过 6,650,000 字节时，在 EDA 导出 STEP 后从工作台导入。

## 从机械软件开始

- [Fusion 格式说明](https://help.autodesk.com/view/fusion360/ENU/?caas=caas%2Fsfdcarticles%2Fsfdcarticles%2FFile-formats-supported-by-Fusion-360.html)和 [SolidWorks STEP 导入说明](https://help.solidworks.com/2025/english/SolidWorks/sldworks/t_reading_step_iges_acis_sw.htm?id=18.17.8)介绍各自的实体交换能力。
- 可直接从 CAD 导出 STEP，也可下载工作台的导出助手。Fusion 解压后使用脚本管理器添加 FusionStepLink 目录。SolidWorks 在 VBA 编辑器中导入 SolidWorksStepLink.bas，运行 main，会清空当前选择以导出整个活动零件或装配体。脚本均需在相应软件内执行。接口依据见 [Fusion ExportManager](https://help.autodesk.com/cloudhelp/ENU/Fusion-360-API/files/fusion_ExportManager_createSTEPExportOptions.htm) 和 [SolidWorks SaveAs3](https://help.solidworks.com/2026/english/api/sldworksapi/SolidWorks.Interop.sldworks~SolidWorks.Interop.sldworks.IModelDocExtension~SaveAs3.html?format=P&value=)。
- 支持文件选择器的浏览器可点击「链接 STEP」。外部导出到同一文件后点击「重新读取链接」。浏览器权限失效、文件被替换或移动时重新选择。通用「导入 STEP」始终可用。链接只读，返回 CAD 时请下载新版本并另行打开。
- 仅通过 STEP/STP 交换几何。不能直接解析 SLDPRT、SLDASM 或 F3D 的特征树。没有后台监听或原生双向同步。

## 参数化改模

初值用于调节草稿，单位为 mm。选择「AI 建议参数」并明确确认后，使用本机登录的 Codex，仅发送三轴尺寸、实体数、所选目标和参数约束。请复核建议值后点击「生成新版本」。未获得模型结果时不会填入替代建议。

矩形底壳和平盖按装配体轴对齐包围盒创建，保留原坐标。余量按每侧计算。导出后重新读取，并检查实体有效性、数量和体积。上盖和底壳可单独下载。开孔以所选零件包围盒的最小 X 和最小 Y 为原点，沿 Z 方向贯穿单个实体。输出只有改动后的零件。重新装配时请保留其他零件。

交付前还需要核实器件模型覆盖、连接器与按键开口、螺柱、紧固结构、散热、机械公差及装配干涉。不要将参数建议作为生产验收。

## 本机运行

在项目根目录使用 Python 3.12 创建 .cad-env 并安装 scripts/requirements-cad.txt 中的 CadQuery。CAD 模型由独立本地进程处理，输入、预览和结果存于 .cache/cad。仅导入可信的本地文件。按 PCB 文档隔离版本索引，无 PCB 时使用本机导入列表。同一浏览器和地址可恢复最近 30 个新版本及建模参数。旧版无索引文件、清空浏览器存储或换浏览器需重新导入。链接文件需重新选择授权。缓存不会自动清理，需按项目归档。

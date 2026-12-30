"""Autodesk Fusion script. Run manually in the Design workspace."""
from pathlib import Path
import adsk.core
import adsk.fusion


def run(context):
    app = adsk.core.Application.get()
    ui = app.userInterface
    design = adsk.fusion.Design.cast(app.activeProduct)
    if not design:
        ui.messageBox('请先打开需要导出的设计。')
        return
    try:
        dialog = ui.createFileDialog()
        dialog.title = '导出 STEP 供工作台链接'
        dialog.filter = 'STEP (*.step)'
        dialog.initialFilename = 'FusionLink.step'
        if dialog.showSave() != adsk.core.DialogResults.DialogOK:
            return
        target = Path(dialog.filename)
        if target.suffix.lower() not in ('.stp', '.step'):
            ui.messageBox('请选择 .step 或 .stp 扩展名。')
            return
        if target.exists() and ui.messageBox('替换已有 STEP？\n'+str(target), 'LCEDA',
                adsk.core.MessageBoxButtonTypes.YesNoButtonType) != adsk.core.DialogResults.DialogYes:
            return
        exporter = design.exportManager
        options = exporter.createSTEPExportOptions(str(target))
        if not options or not exporter.execute(options) or not target.is_file() or not target.stat().st_size:
            raise RuntimeError('未确认 STEP 导出成功')
        ui.messageBox('在工作台选择“链接 STEP”或“重新读取链接”。\n'+str(target))
    except Exception as exc:
        ui.messageBox('STEP 导出失败：'+str(exc))

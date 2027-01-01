import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileImage,
  Layers,
  Minus,
  Plus,
  Printer,
  QrCode,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { parseLcscQrPayload } from '../lib/lcscQrParser';
import {
  buildLabelQrPayload,
  buildPrintableLabelsHtml,
  DEFAULT_LABEL_OPTIONS,
  encodeCode128B,
  generateQrSvgString,
  getLabelPreset,
  LABEL_PRESETS,
  renderLabelCardSvg,
  resolveBarcodeText,
  type BarcodeSource,
  type LabelCodeMode,
  type LabelPresetId,
  type LabelRenderOptions,
  type WarehouseLabelData,
} from '../lib/warehouseLabel';
import type { WarehouseItem } from '../../server/warehouseStore';

interface Props {
  items: WarehouseItem[];
  initialDraft: WarehouseLabelData | null;
  onNotify: (msg: string) => void;
  onQueueCountChange?: (count: number) => void;
}

export function warehouseItemToLabel(it: WarehouseItem): WarehouseLabelData {
  const friendlyName = it.category || (it.name && it.name !== it.mpn && it.name !== it.lcscPart ? it.name : '');
  const friendlyNote = it.notes || it.value || it.description || '';
  return {
    id: `lbl_${it.lcscPart}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    lcscPart: it.lcscPart,
    mpn: it.mpn || '',
    name: friendlyName,
    package: it.package || '',
    quantity: it.quantity > 0 ? it.quantity : 1,
    unit: '个',
    location: it.location || '',
    orderNo: it.lastOrderNo || '',
    batchNo: it.lastBatchNo || '',
    note: friendlyNote,
    customQrText: '',
    customBarcodeText: '',
    copies: 1,
  };
}

function createSampleLcscLabel(): WarehouseLabelData {
  return {
    id: `lbl_sample_${Date.now()}`,
    lcscPart: 'C5613',
    mpn: '74HC165D,653',
    name: '移位寄存器',
    package: 'SOIC-16',
    quantity: 5,
    unit: '个',
    location: 'A-03',
    orderNo: 'SO26121113282',
    batchNo: '1211-0038',
    note: '并行或串行至串行移位',
    customQrText: '',
    customBarcodeText: '',
    copies: 1,
  };
}

function createBlankLabel(): WarehouseLabelData {
  return {
    id: `lbl_${Date.now()}`,
    lcscPart: '',
    mpn: '',
    name: '',
    package: '',
    quantity: 1,
    unit: '个',
    location: '',
    orderNo: '',
    batchNo: '',
    note: '',
    customQrText: '',
    customBarcodeText: '',
    copies: 1,
  };
}

function openPrintHtml(html: string) {
  const win = window.open('', '_blank', 'width=960,height=720');
  if (win) {
    win.document.open();
    win.document.write(html);
    win.document.close();
    return;
  }
  // Fallback: hidden iframe if popup was blocked by embedded browser
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.srcdoc = html;
  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch {
      // ignore print errors in headless environments
    }
    window.setTimeout(() => iframe.remove(), 60_000);
  };
  document.body.appendChild(iframe);
}

async function downloadSvgAsPng(svgString: string, widthMm: number, heightMm: number, filename: string) {
  // 300 DPI = 11.811 px/mm
  const pxPerMm = 300 / 25.4;
  const w = Math.max(200, Math.round(widthMm * pxPerMm));
  const h = Math.max(150, Math.round(heightMm * pxPerMm));

  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('SVG 渲染 PNG 失败'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 不可用');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const pngUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = filename;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function WarehouseLabelDesigner({ items, initialDraft, onNotify, onQueueCountChange }: Props) {
  const [draft, setDraft] = useState<WarehouseLabelData>(() => initialDraft || createSampleLcscLabel());
  const [options, setOptions] = useState<LabelRenderOptions>(DEFAULT_LABEL_OPTIONS);
  const [queue, setQueue] = useState<WarehouseLabelData[]>([]);
  const [previewSvg, setPreviewSvg] = useState<string>('');
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    if (initialDraft) {
      setDraft({ ...initialDraft });
    }
  }, [initialDraft]);

  const totalQueueCopies = useMemo(
    () => queue.reduce((s, q) => s + Math.max(1, Number(q.copies) || 1), 0),
    [queue]
  );

  useEffect(() => {
    onQueueCountChange?.(totalQueueCopies);
  }, [totalQueueCopies, onQueueCountChange]);

  const qrPayload = useMemo(() => buildLabelQrPayload(draft), [draft]);
  const parsedCheck = useMemo(() => parseLcscQrPayload(qrPayload), [qrPayload]);
  const barcodeText = useMemo(() => resolveBarcodeText(draft, options.barcodeSource), [draft, options.barcodeSource]);
  const barcodeValid = useMemo(() => Boolean(barcodeText && encodeCode128B(barcodeText)), [barcodeText]);
  const activePreset = getLabelPreset(options.preset);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const qrSvg = options.codeMode === 'barcode_only' ? '' : await generateQrSvgString(qrPayload);
        const card = renderLabelCardSvg(draft, options, qrSvg);
        if (!cancelled) setPreviewSvg(card);
      } catch {
        if (!cancelled) setPreviewSvg('');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [draft, options, qrPayload]);

  const updateDraft = <K extends keyof WarehouseLabelData>(key: K, val: WarehouseLabelData[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const handleLoadFromInventory = (code: string) => {
    if (!code) return;
    const hit = items.find((i) => i.lcscPart === code);
    if (!hit) return;
    setDraft(warehouseItemToLabel(hit));
    onNotify(`已载入 ${hit.lcscPart} 到标签编辑区`);
  };

  const handleAddToQueue = () => {
    const entry: WarehouseLabelData = {
      ...draft,
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      copies: Math.max(1, Math.min(99, Number(draft.copies) || 1)),
    };
    setQueue((prev) => [...prev, entry]);
    onNotify(`已加入打印队列：${entry.lcscPart || entry.name || '自定义标签'} × ${entry.copies}`);
  };

  const handleAddAllInventory = () => {
    if (!items.length) {
      onNotify('当前仓库暂无库存物料');
      return;
    }
    const batch = items.map((it) => warehouseItemToLabel(it));
    setQueue((prev) => [...prev, ...batch]);
    onNotify(`已将 ${batch.length} 种库存物料加入打印队列`);
  };

  const handlePrintLabels = async (list: WarehouseLabelData[]) => {
    if (!list.length) return;
    setPrinting(true);
    try {
      const svgs: string[] = [];
      for (const lbl of list) {
        const copies = Math.max(1, Math.min(99, Number(lbl.copies) || 1));
        const payload = buildLabelQrPayload(lbl);
        const qrSvg = options.codeMode === 'barcode_only' ? '' : await generateQrSvgString(payload);
        const svg = renderLabelCardSvg(lbl, options, qrSvg);
        for (let i = 0; i < copies; i++) svgs.push(svg);
      }
      const html = buildPrintableLabelsHtml(svgs, options.preset);
      openPrintHtml(html);
      onNotify(`已打开打印预览（${svgs.length} 张 · ${activePreset.label}）`);
    } catch {
      onNotify('生成打印页面失败');
    } finally {
      setPrinting(false);
    }
  };

  const handleDownloadSvg = () => {
    if (!previewSvg) return;
    const base = (draft.lcscPart || draft.location || 'custom-label').replace(/[^a-zA-Z0-9_-]+/g, '_');
    const blob = new Blob([previewSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${base}-${activePreset.id}.svg`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('已下载矢量 SVG 标签');
  };

  const handleDownloadPng = async () => {
    if (!previewSvg) return;
    const base = (draft.lcscPart || draft.location || 'custom-label').replace(/[^a-zA-Z0-9_-]+/g, '_');
    try {
      await downloadSvgAsPng(previewSvg, activePreset.widthMm, activePreset.heightMm, `${base}-${activePreset.id}-300dpi.png`);
      onNotify('已下载 300DPI PNG 标签（可导入热敏 App）');
    } catch {
      onNotify('导出 PNG 失败，请改用下载 SVG');
    }
  };

  return (
    <div className="h-full min-h-0 overflow-auto p-3 sm:p-4 bg-slate-50/60">
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_440px] gap-4 items-start">
        {/* Left: Form & Customization Controls */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
          {/* Quick Load Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center">
                <QrCode size={14} />
              </div>
              <div>
                <h3 className="text-xs font-bold text-slate-900">自定义二维码 / 条形码标签设计</h3>
                <p className="text-[11px] text-slate-500">支持立创物料袋同款双码布局，打印后可用手机端直接回扫入库</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {items.length > 0 && (
                <select
                  defaultValue=""
                  onChange={(e) => {
                    handleLoadFromInventory(e.target.value);
                    e.target.value = '';
                  }}
                  className="px-2 py-1 rounded-lg border border-slate-200 text-xs bg-white max-w-[180px]"
                >
                  <option value="">从库存快速载入…</option>
                  {items.map((it) => (
                    <option key={it.lcscPart} value={it.lcscPart}>
                      {it.lcscPart} · {it.mpn || it.name} ({it.quantity})
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => {
                  setDraft(createSampleLcscLabel());
                  onNotify('已填入立创袋示例（C5613 移位寄存器）');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs text-slate-700"
              >
                <Sparkles size={12} /> 立创袋示例
              </button>
              <button
                type="button"
                onClick={() => setDraft(createBlankLabel())}
                className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs text-slate-600"
              >
                清空重填
              </button>
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={handleAddAllInventory}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs text-blue-700 font-medium"
                >
                  <Layers size={12} /> 全部库存入队 ({items.length})
                </button>
              )}
            </div>
          </div>

          {/* Core Label Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">立创编号 / 主编码</span>
              <input
                type="text"
                value={draft.lcscPart}
                onChange={(e) => updateDraft('lcscPart', e.target.value.toUpperCase())}
                placeholder="如 C5613"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">型号 (MPN)</span>
              <input
                type="text"
                value={draft.mpn}
                onChange={(e) => updateDraft('mpn', e.target.value)}
                placeholder="如 74HC165D,653"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">类别 / 名称</span>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => updateDraft('name', e.target.value)}
                placeholder="如 移位寄存器"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">封装</span>
              <input
                type="text"
                value={draft.package}
                onChange={(e) => updateDraft('package', e.target.value)}
                placeholder="如 SOIC-16 / C0603"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
              />
            </label>
            <div className="space-y-1">
              <span className="text-slate-600 font-medium block">数量与单位</span>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={draft.quantity}
                  onChange={(e) => updateDraft('quantity', e.target.value)}
                  placeholder="5"
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
                />
                <input
                  type="text"
                  value={draft.unit}
                  onChange={(e) => updateDraft('unit', e.target.value)}
                  placeholder="个"
                  className="w-12 px-2 py-1.5 rounded-lg border border-slate-200 text-center"
                />
              </div>
            </div>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">料盒位 / 库位</span>
              <input
                type="text"
                value={draft.location}
                onChange={(e) => updateDraft('location', e.target.value)}
                placeholder="如 A-03 / 011-002"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">订单号 / 来源</span>
              <input
                type="text"
                value={draft.orderNo}
                onChange={(e) => updateDraft('orderNo', e.target.value)}
                placeholder="如 SO26121113282"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">批次 / 货架码</span>
              <input
                type="text"
                value={draft.batchNo}
                onChange={(e) => updateDraft('batchNo', e.target.value)}
                placeholder="如 1211-0038"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">打印份数</span>
              <input
                type="number"
                min={1}
                max={99}
                value={draft.copies}
                onChange={(e) => updateDraft('copies', Math.max(1, Math.min(99, Number(e.target.value) || 1)))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono"
              />
            </label>
            <label className="space-y-1 sm:col-span-2 md:col-span-3">
              <span className="text-slate-600 font-medium">描述 / 备注（支持多行显示）</span>
              <input
                type="text"
                value={draft.note}
                onChange={(e) => updateDraft('note', e.target.value)}
                placeholder="如 并行或串行至串行移位 / 3.3V 耐压 / TideBot 项目专用"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200"
              />
            </label>
          </div>

          {/* Preset Size & Code Mode */}
          <div className="pt-3 border-t border-slate-100 space-y-3 text-xs">
            <div className="space-y-1.5">
              <div className="font-semibold text-slate-700">标签纸尺寸（支持热敏标签机 & A4 裁切）</div>
              <div className="flex flex-wrap gap-1.5">
                {LABEL_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setOptions((o) => ({ ...o, preset: p.id as LabelPresetId }))}
                    className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                      options.preset === p.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span className="font-semibold font-mono">{p.label}</span>
                    <span className={`ml-1.5 text-[10px] ${options.preset === p.id ? 'text-slate-300' : 'text-slate-400'}`}>
                      {p.desc}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="font-semibold text-slate-700">码制布局</div>
                <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                  {([
                    ['both', '二维码 + 条形码'],
                    ['qr_only', '仅二维码'],
                    ['barcode_only', '仅条形码'],
                  ] as [LabelCodeMode, string][]).map(([mode, lbl]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setOptions((o) => ({ ...o, codeMode: mode }))}
                      className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                        options.codeMode === mode ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {options.codeMode !== 'qr_only' && (
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700">一维条形码 (Code 128) 内容</div>
                  <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                    {([
                      ['lcscPart', 'C 码'],
                      ['location', '料盒位'],
                      ['mpn', '型号'],
                      ['custom', '自定义'],
                    ] as [BarcodeSource, string][]).map(([src, lbl]) => (
                      <button
                        key={src}
                        type="button"
                        onClick={() => setOptions((o) => ({ ...o, barcodeSource: src }))}
                        className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                          options.barcodeSource === src ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Custom Payload Overrides */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {options.codeMode !== 'barcode_only' && (
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">自定义二维码内容（可选，留空自动生成标准 JSON）</span>
                  <input
                    type="text"
                    value={draft.customQrText || ''}
                    onChange={(e) => updateDraft('customQrText', e.target.value)}
                    placeholder="留空自动打包 pc/pm/qty/loc，手机可回扫"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono text-[11px]"
                  />
                </label>
              )}
              {options.codeMode !== 'qr_only' && options.barcodeSource === 'custom' && (
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">自定义条形码文本（仅限 ASCII 字符）</span>
                  <input
                    type="text"
                    value={draft.customBarcodeText || ''}
                    onChange={(e) => updateDraft('customBarcodeText', e.target.value)}
                    placeholder="如 BIN-A-03 或 SN2027001"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono text-[11px]"
                  />
                </label>
              )}
            </div>

            {/* Visibility Toggles */}
            <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
              {([
                ['showBorder', '外边框'],
                ['showQty', '数量'],
                ['showPackage', '封装徽标'],
                ['showLocation', '料盒位'],
                ['showOrder', '单号/批次'],
                ['showNote', '备注描述'],
                ['showBarcodeText', '条码明文'],
              ] as const).map(([key, label]) => (
                <label key={key} className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={options[key]}
                    onChange={(e) => setOptions((o) => ({ ...o, [key]: e.target.checked }))}
                    className="rounded border-slate-300"
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Live Preview + Print Queue */}
        <div className="space-y-3">
          {/* Live Label Card Preview */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-900">实时预览（等比矢量）</span>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                {activePreset.widthMm} × {activePreset.heightMm} mm
              </span>
            </div>

            <div className="rounded-xl bg-slate-100 border border-dashed border-slate-300 p-4 flex items-center justify-center min-h-[210px]">
              {previewSvg ? (
                <div
                  className="bg-white shadow-md max-w-full overflow-hidden rounded-xs [&>svg]:w-full [&>svg]:h-auto [&>svg]:max-w-[380px] [&>svg]:block"
                  dangerouslySetInnerHTML={{ __html: previewSvg }}
                />
              ) : (
                <span className="text-xs text-slate-400">正在生成标签预览…</span>
              )}
            </div>

            {/* Round-trip compatibility indicator */}
            <div className="text-[11px] space-y-1">
              {options.codeMode !== 'barcode_only' && (
                parsedCheck ? (
                  <div className="px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center gap-1.5">
                    <CheckCircle2 size={13} className="shrink-0" />
                    <span className="truncate">
                      手机扫码可自动识别：<strong>{parsedCheck.lcscPart}</strong>
                      {parsedCheck.qty ? ` · 数量 ${parsedCheck.qty}` : ''}
                      {parsedCheck.location ? ` · 库位 ${parsedCheck.location}` : ''}
                    </span>
                  </div>
                ) : (
                  <div className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-600">
                    自定义文本模式（不含立创 C 码，适合普通料盒 / 工具 / 资产标签）
                  </div>
                )
              )}
              {options.codeMode !== 'qr_only' && !barcodeValid && (
                <div className="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
                  当前条形码内容为空或包含非 ASCII 字符，请改用英文/数字/连字符。
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={printing || !previewSvg}
                onClick={() => void handlePrintLabels([draft])}
                className="col-span-2 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-45"
              >
                <Printer size={14} /> 打印当前标签（{Math.max(1, Number(draft.copies) || 1)} 张）
              </button>
              <button
                type="button"
                onClick={handleAddToQueue}
                className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
              >
                <Plus size={13} /> 加入批量队列
              </button>
              <button
                type="button"
                disabled={!previewSvg}
                onClick={handleDownloadSvg}
                className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium"
              >
                <Download size={13} /> 下载 SVG
              </button>
              <button
                type="button"
                disabled={!previewSvg}
                onClick={() => void handleDownloadPng()}
                className="col-span-2 inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium"
              >
                <FileImage size={13} /> 下载 300DPI PNG（适合精臣 / 汉印 / Dlabel App）
              </button>
            </div>
          </div>

          {/* Batch Print Queue */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-900">
                批量打印队列（{queue.length} 种 / {totalQueueCopies} 张）
              </span>
              {queue.length > 0 && (
                <button
                  type="button"
                  onClick={() => setQueue([])}
                  className="text-[11px] text-rose-600 hover:text-rose-700"
                >
                  清空队列
                </button>
              )}
            </div>

            {queue.length === 0 ? (
              <div className="text-[11px] text-slate-400 py-4 text-center border border-dashed border-slate-200 rounded-lg">
                点击「加入批量队列」或在「库存台账」行内点「打标」，可一次性拼版打印多张标签。
              </div>
            ) : (
              <>
                <div className="max-h-48 overflow-auto divide-y divide-slate-100 border border-slate-100 rounded-lg">
                  {queue.map((q) => (
                    <div key={q.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                      <div className="min-w-0 flex-1">
                        <div className="font-mono font-semibold text-slate-900 truncate">
                          {q.lcscPart || q.location || '自定义'}
                          {q.mpn ? ` · ${q.mpn}` : ''}
                        </div>
                        <div className="text-slate-400 truncate">
                          {[q.name, q.location ? `位:${q.location}` : '', q.quantity ? `QTY:${q.quantity}${q.unit}` : '']
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setQueue((prev) =>
                              prev.map((x) => (x.id === q.id ? { ...x, copies: Math.max(1, x.copies - 1) } : x))
                            )
                          }
                          className="w-5 h-5 rounded border border-slate-200 flex items-center justify-center hover:bg-slate-50"
                        >
                          <Minus size={10} />
                        </button>
                        <span className="font-mono w-5 text-center font-bold">{q.copies}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setQueue((prev) =>
                              prev.map((x) => (x.id === q.id ? { ...x, copies: Math.min(99, x.copies + 1) } : x))
                            )
                          }
                          className="w-5 h-5 rounded border border-slate-200 flex items-center justify-center hover:bg-slate-50"
                        >
                          <Plus size={10} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setQueue((prev) => prev.filter((x) => x.id !== q.id))}
                          className="p-1 text-slate-400 hover:text-rose-600"
                          title="移出队列"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={printing}
                  onClick={() => void handlePrintLabels(queue)}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-45"
                >
                  <Printer size={14} /> 批量打印队列（共 {totalQueueCopies} 张）
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

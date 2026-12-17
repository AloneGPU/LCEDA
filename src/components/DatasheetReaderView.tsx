import React, { useRef, useState } from 'react';
import { FileUp, FileText, Loader2, ShieldAlert, Cpu } from 'lucide-react';
import type { DatasheetSpec, LlmClientConfig } from '../types/eda';

interface DatasheetReaderViewProps {
  datasheets: DatasheetSpec[];
  llmConfig?: LlmClientConfig | null;
  onAddDatasheet: (spec: DatasheetSpec) => void;
}

export const DatasheetReaderView: React.FC<DatasheetReaderViewProps> = ({
  datasheets,
  llmConfig = null,
  onAddDatasheet,
}) => {
  const [selectedId, setSelectedId] = useState<string>(datasheets[0]?.id ?? '');
  const [rawText, setRawText] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeSpec = datasheets.find((d) => d.id === selectedId) ?? datasheets[0];

  const handleParseText = async () => {
    if (!rawText.trim() || isParsing) return;
    setIsParsing(true);
    setError(null);
    try {
      const resp = await fetch('/api/datasheet/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: 'Pasted Datasheet Excerpt', rawText, llmConfig }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || '解析失败');
      onAddDatasheet(data.datasheet);
      setSelectedId(data.datasheet.id);
      setRawText('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '解析请求失败');
    } finally {
      setIsParsing(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      setError('文件超过 15MB 限制，请截取关键章节 PDF 或页面截图上传。');
      return;
    }
    setIsParsing(true);
    setError(null);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const commaIdx = result.indexOf(',');
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(file);
      });

      const resp = await fetch('/api/datasheet/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'application/pdf',
          base64Data,
          llmConfig,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Datasheet 解析失败');
      onAddDatasheet(data.datasheet);
      setSelectedId(data.datasheet.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传解析异常');
    } finally {
      setIsParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:h-full">
      {/* Left: Datasheet Library & Uploader */}
      <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Datasheet 规则知识库</h2>
            <p className="text-xs text-slate-500">支持 PDF / 截图提取引脚与电气约束</p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,image/png,image/jpeg,image/webp"
            onChange={handleFileUpload}
            className="hidden"
          />
          <button
            type="button"
            disabled={isParsing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white whitespace-nowrap shrink-0"
          >
            {isParsing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileUp className="w-3.5 h-3.5" />}
            <span>解析 PDF/截图</span>
          </button>
        </div>

        {/* Parsed List */}
        <div className="divide-y divide-slate-200 overflow-y-auto flex-1">
          {datasheets.map((ds) => {
            const active = activeSpec?.id === ds.id;
            return (
              <button
                key={ds.id}
                type="button"
                onClick={() => setSelectedId(ds.id)}
                className={`w-full text-left px-4 py-3 transition-colors ${
                  active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold font-mono text-slate-900 truncate">
                    {ds.partNumber}
                  </span>
                  {ds.lcscPart && (
                    <span className="text-[11px] font-mono text-blue-700 shrink-0">{ds.lcscPart}</span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {ds.manufacturer} · {ds.package}
                </div>
                <div className="text-[11px] text-slate-600 mt-1 line-clamp-2">{ds.summary}</div>
              </button>
            );
          })}
        </div>

        {/* Quick Text Paste Parser */}
        <div className="p-3.5 border-t border-slate-200 bg-slate-50/70 space-y-2">
          <div className="text-xs font-medium text-slate-700">粘贴器件手册文本快速建模</div>
          <textarea
            rows={3}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder="例如粘贴：CH340C 工作电压 3.3V-5V，V3 引脚需接 100nF 退耦电容..."
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
          {error && <div className="text-xs text-rose-700">{error}</div>}
          <button
            type="button"
            disabled={isParsing || !rawText.trim()}
            onClick={handleParseText}
            className="w-full py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800"
          >
            {isParsing ? '正在提取结构化规则...' : '提取并注入工程审核上下文'}
          </button>
        </div>
      </div>

      {/* Right: Active Datasheet Spec Inspector */}
      <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl lg:overflow-y-auto p-4 sm:p-6 space-y-6">
        {!activeSpec ? (
          <div className="py-20 text-center space-y-2">
            <FileText className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="text-sm font-medium text-slate-900">尚未选择器件手册</div>
            <p className="text-xs text-slate-500">请从左侧选择已有手册，或上传芯片 PDF / 截图自动提取。</p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span>{activeSpec.manufacturer}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{activeSpec.package}</span>
                  {activeSpec.lcscPart && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-blue-700">立创编号 {activeSpec.lcscPart}</span>
                    </>
                  )}
                </div>
                <h2 className="text-xl font-bold text-slate-900 mt-1 font-mono">
                  {activeSpec.partNumber}
                </h2>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed max-w-3xl">
                  {activeSpec.summary}
                </p>
              </div>
              {activeSpec.vrefVolts !== undefined && (
                <div className="px-3.5 py-2 rounded-lg bg-slate-50 border border-slate-200 text-right">
                  <div className="text-[11px] text-slate-500">内部反馈基准 Vref</div>
                  <div className="text-base font-bold font-mono text-slate-900 tabular-nums">
                    {activeSpec.vrefVolts} V
                  </div>
                </div>
              )}
            </div>

            {/* Absolute Max & Recommended Operating */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                  <span>绝对最大额定值 (Absolute Max)</span>
                </div>
                <table className="w-full text-xs">
                  <tbody className="divide-y divide-slate-100">
                    {activeSpec.absMaxRatings.map((r, i) => (
                      <tr key={i}>
                        <td className="px-3.5 py-2 text-slate-700">{r.parameter}</td>
                        <td className="px-3.5 py-2 text-right font-mono tabular-nums text-rose-700 font-medium">
                          {r.min ? `${r.min} ~ ` : ''}{r.max} {r.unit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-blue-600" />
                  <span>推荐工作条件 (Recommended Op)</span>
                </div>
                <table className="w-full text-xs">
                  <tbody className="divide-y divide-slate-100">
                    {activeSpec.recommendedOp.map((r, i) => (
                      <tr key={i}>
                        <td className="px-3.5 py-2 text-slate-700">{r.parameter}</td>
                        <td className="px-3.5 py-2 text-right font-mono tabular-nums text-slate-900">
                          {[r.min, r.typ, r.max].filter(Boolean).join(' / ')} {r.unit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Pin Rules Table */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-800">
                关键引脚电气约束与协同检查规则
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-xs">
                  <thead className="bg-slate-50/50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="text-left font-medium px-4 py-2">Pin</th>
                      <th className="text-left font-medium px-4 py-2">名称</th>
                      <th className="text-left font-medium px-4 py-2">方向/电平</th>
                      <th className="text-left font-medium px-4 py-2">设计强制约束</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {activeSpec.pinRules.map((pin, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/60">
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-900">{pin.pinNumber}</td>
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{pin.pinName}</td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {pin.direction} · <span className="font-mono">{pin.voltageRange}</span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 leading-relaxed">
                          {pin.critical && (
                            <span className="text-rose-700 font-semibold mr-1.5">[必检]</span>
                          )}
                          {pin.requirement}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Reference Circuit & PCB Layout Guidelines */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-lg border border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-slate-900">参考电路设计要点</div>
                <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                  {activeSpec.referenceCircuitNotes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </div>
              <div className="p-4 rounded-lg border border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-slate-900">PCB Layout 强制规范</div>
                <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                  {activeSpec.pcbLayoutGuidelines.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

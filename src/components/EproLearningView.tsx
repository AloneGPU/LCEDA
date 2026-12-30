import {mapPcbPriors,setRuntimeLearnedPriors} from '../lib/learnedPriorsRuntime';
import { PcbMlCenterPanel } from './PcbMlCenterPanel';
import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  FolderUp,
  Layers,
  Plug,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';

interface LearnedEproRecord {
  id: string;
  projectName: string;
  fileName: string;
  ingestedAt: string;
  source: string;
  tags: string[];
  notes: string;
  schematic: {
    sheetCount: number;
    sheetWidth10Mil: number;
    sheetHeight10Mil: number;
    realComponentCount: number;
    bentoBoxCount: number;
    wireLenMedian10Mil: number;
    verticalPassiveRatio: number;
    medianNearestNeighbor10Mil: number;
  };
  pcb: {
    pcbCount: number;
    boardWidthMm: number;
    boardHeightMm: number;
    layerCount: number;
    footprintCount: number;
    signalTrackMedianMil: number;
    powerTrackMedianMil: number;
    viaCount: number;
    gndViaCount: number;
    gndStitchingRatio: number;
    viaModeDrillMil: number;
    viaModeOuterMil: number;
    keepoutRegionCount: number;
    topSilkCount: number;
    bottomSilkCount: number;
    hasDualSidedSilk: boolean;
  };
  lcscParts: Array<{ lcscPart: string; value: string; name: string; footprint: string; count: number }>;
  distilledHighlights: string[];
}

interface EvolvedDesignPriors {
  revision: number;
  updatedAt: string;
  sampleCount: number;
  schematic: {
    targetSheet10Mil: { width: number; height: number };
    avgBentoBoxCount: number;
    targetNearestNeighbor10Mil: number;
    targetWireMedian10Mil: number;
    targetVerticalPassiveRatio: number;
  };
  pcb: {
    recommendedSignalWidthMil: number;
    recommendedPowerWidthMil: number;
    recommendedGndWidthMil: number;
    recommendedViaDrillMil: number;
    recommendedViaOuterMil: number;
    targetGndStitchingRatio: number;
    keepoutUsageRate: number;
    dualSidedSilkRate: number;
  };
  goldenLcscCatalog: Array<{
    lcscPart: string;
    value: string;
    name: string;
    footprint: string;
    designatorPrefix: string;
    seenInProjects: number;
    totalInstances: number;
    projects: string[];
  }>;
  learnedBlocks?: Array<{
    blockId: string;
    title: string;
    sourceProject: string;
    category: string;
    boxWidth10Mil: number;
    boxHeight10Mil: number;
    wireCount: number;
    powerNets: string[];
    components: Array<{ designator: string; value: string; name: string; lcscPart: string; rotation: number }>;
  }>;
  evolvedRules: string[];
}

interface ExtensionSlot {
  id: string;
  name: string;
  status: 'active';
  updateCadence: string;
  endpoint: string;
  cliScript?: string;
  mcpTools?: string[];
  summary: string;
}

interface EproLearningViewProps {
  onExportSkillZip: () => void;
  onNotify?: (msg: string) => void;
}

export const EproLearningView: React.FC<EproLearningViewProps> = ({ onExportSkillZip, onNotify }) => {
  const [loading, setLoading] = useState(true);
  const [ingesting, setIngesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [previous,setPrevious]=useState<number|null>(null);
  const [revision, setRevision] = useState(0);
  const [records, setRecords] = useState<LearnedEproRecord[]>([]);
  const [priors, setPriors] = useState<EvolvedDesignPriors | null>(null);
  const [slots, setSlots] = useState<ExtensionSlot[]>([]);
  const [workspaceSection, setWorkspaceSection] = useState<'statistical' | 'ml_center'>('statistical');
  const [subTab, setSubTab] = useState<'corpus' | 'blocks' | 'lcsc' | 'extensions'>('corpus');
  const [localPath, setLocalPath] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [lcscQuery, setLcscQuery] = useState('');
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [libRes, extRes] = await Promise.all([
        fetch('/api/v1/learn/library').then((r) => r.json()),
        fetch('/api/v1/extensions').then((r) => r.json()),
      ]);
      if (libRes?.ok) {
        if (!Number.isInteger(libRes.revision) || !Array.isArray(libRes.records) || !libRes.priors) throw Error('学习记录不完整');
        setRevision(libRes.revision);
        setPrevious(libRes.rollbackRevision??null);
        setRuntimeLearnedPriors(mapPcbPriors(libRes.priors));
        setRecords(Array.isArray(libRes.records) ? libRes.records : []);
        setPriors(libRes.priors ?? null);
      } else throw Error(libRes?.error || '未获取到学习记录');
      if (extRes?.ok && Array.isArray(extRes.slots)) {
        setSlots(extRes.slots.filter((s: ExtensionSlot) => s.status === 'active'));
      }
    } catch (err) {
      setPriors(null);
      setRecords([]);
      setSlots([]);
      setBanner({ ok: false, text: `读取工程学习库失败：${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const parseTags = () =>
    tagsInput
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    setIngesting(true);
    setBanner(null);
    let okCount = 0;
    const errors: string[] = [];
    for (const file of Array.from(fileList)) {
      try {
        const base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('读取文件失败'));
          reader.readAsDataURL(file);
        });
        const resp = await fetch('/api/v1/learn/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: file.name,
            base64Data,
            tags: parseTags(),
            notes: notesInput.trim(),
            source: 'upload',
          }),
        });
        await activate(resp);
        okCount++;
      } catch (e) {
        errors.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setIngesting(false);
    await loadAll();
    const msg =
      okCount > 0
        ? `已导入 ${okCount} 份工程并更新布局参考${errors.length ? `（另有 ${errors.length} 份失败）` : ''}`
        : `导入学习失败：${errors.join('；')}`;
    setBanner({ ok: okCount > 0, text: msg });
    onNotify?.(msg);
  };

  async function activate(response:Response){
    const candidate=await response.json();
    if(!response.ok||!candidate.ok||!candidate.previewOnly)throw Error(candidate.error||'未获得候选评估，请核实服务版本');
    const v=candidate.preview;
    const text=[v.projectName+' · 基于版本 '+v.revision,
      ...(v.replaces?['将替换已有记录 '+v.replaces]:[]),
      '信号线宽 '+v.before.signalWidthMm+' → '+v.after.signalWidthMm+' mm',
      '电源线宽 '+v.before.powerWidthMm+' → '+v.after.powerWidthMm+' mm',
      '过孔内径 '+v.before.viaDrillMm+' → '+v.after.viaDrillMm+' mm',
      ...(v.compareCount?['与其他 '+v.compareCount+' 份工程的信号线宽中位数相比，平均绝对偏差 '+v.previousDeviation+' → '+v.candidateDeviation+' mm']:['没有可比较的历史布线记录']),
      '这是历史统计比较，不能证明制造效果。确认启用并备份当前版本吗？'].join('\n');
    if(!window.confirm(text))throw Error('已取消，学习库未修改');
    const result=await fetch('/api/v1/learn/activate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:candidate.ticket,approved:true})});
    const data=await result.json();
    if(!result.ok||!data.ok)throw Error(data.error||'未启用候选');
    return data;
  }
  async function restore(){
    if(previous===null||!window.confirm('确认将当前版本 '+revision+' 的学习库恢复到版本 '+previous+' 的内容？本次操作将创建新版本。'))return;
    setIngesting(true);
    try{
      const result=await fetch('/api/v1/learn/rollback',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision,approved:true})});
      const data=await result.json();
      if(!result.ok||!data.ok)throw Error(data.error||'回退失败');
      await loadAll();setBanner({ok:true,text:'已恢复历史学习内容，当前版本 '+data.revision});
    }catch(e){setBanner({ok:false,text:e instanceof Error?e.message:'回退未完成'})}
    finally{setIngesting(false)}
  }

  const handleIngestLocalPath = async () => {
    if (!localPath.trim()) return;
    setIngesting(true);
    setBanner(null);
    try {
      const resp = await fetch('/api/v1/learn/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: localPath.trim(),
          tags: parseTags(),
          notes: notesInput.trim(),
          source: 'local_path',
        }),
      });
      const data = await activate(resp);
      setLocalPath('');
      await loadAll();
      const msg = `已学习工程「${data.record?.projectName}」（Rev.${data.revision}），工程统计已更新`;
      setBanner({ ok: true, text: msg });
      onNotify?.(msg);
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setIngesting(false);
    }
  };

  const handleDeleteRecord = async (id: string, name: string) => {
    try {
      const resp = await fetch(`/api/v1/learn/library/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '删除失败');
      await loadAll();
      const msg = `已移除样本「${name}」并重新聚合进化规则（Rev.${data.revision}）`;
      setBanner({ ok: true, text: msg });
      onNotify?.(msg);
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const handleSyncSkill = async () => {
    setSyncing(true);
    try {
      const resp = await fetch('/api/v1/learn/sync-skill', { method: 'POST' });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || '同步失败');
      const msg = `已刷新 references/lceda-learned-patterns.md（Rev.${data.revision}，${data.evolvedRulesCount} 条规则 / ${data.goldenLcscCount} 颗工程料号）`;
      setBanner({ ok: true, text: msg });
      onNotify?.(msg);
    } catch (e) {
      setBanner({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSyncing(false);
    }
  };

  const filteredParts = (priors?.goldenLcscCatalog ?? []).filter((p) => {
    const q = lcscQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      p.lcscPart.toLowerCase().includes(q) ||
      p.value.toLowerCase().includes(q) ||
      p.name.toLowerCase().includes(q) ||
      p.footprint.toLowerCase().includes(q)
    );
  });

  return (
    <div className="h-full flex flex-col gap-4 overflow-y-auto pr-1">
      {/* Top-level switcher separating formal Rev.15 statistical library from isolated PCB-ML Training Center */}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => setWorkspaceSection('statistical')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition ${
            workspaceSection === 'statistical'
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          正式工程统计学习库（Rev.{revision || '—'} · 只读隔离保护）
        </button>
        <button
          type="button"
          onClick={() => setWorkspaceSection('ml_center')}
          className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition ${
            workspaceSection === 'ml_center'
              ? 'bg-indigo-600 text-white border-indigo-600'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          PCB 神经网络训练中心（数据集 · 任务 · 对比 · 版本）
        </button>
      </div>

      {workspaceSection === 'ml_center' ? (
        <PcbMlCenterPanel onNotify={onNotify} />
      ) : (
        <>
      {/* Hidden multi-file picker */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".epro,.eprj3,.zip"
        onChange={(e) => {
          void handleUploadFiles(e.target.files);
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Top Ingest & Self-Evolution Control Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600" />
              <h2 className="text-base font-bold text-slate-900">工程布局学习</h2>
              <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                {priors ? `版本 ${revision} · ${records.length} 份工程` : loading ? '加载中' : '尚无学习结果'}
              </span>
            </div>
            <p className="text-xs text-slate-600 max-w-3xl">
              导入 .epro 或 .eprj3 工程，提取线宽、过孔和布局统计，供布线器和 Agent 参考。这里不训练模型权重。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={ingesting}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg"
            >
              <FolderUp className="w-3.5 h-3.5" />
              <span>{ingesting ? '正在深度剖析...' : '上传 .epro 工程学习'}</span>
            </button>
            <button
              type="button"
              disabled={syncing||ingesting}
              onClick={() => void handleSyncSkill()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100/70 disabled:opacity-50 rounded-lg"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>同步到 Skill 规则库</span>
            </button>
            {previous!==null&&<button className="rounded-lg border px-3 text-xs" disabled={ingesting||loading||syncing} onClick={()=>void restore()}>回退至版本 {previous}</button>}
            <button
              type="button"
              onClick={onExportSkillZip}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出进化 Skill ZIP</span>
            </button>
          </div>
        </div>

        {/* Local Path Quick Ingest Bar (for direct desktop .epro ingestion) */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-2 border-t border-slate-100">
          <input
            type="text"
            value={localPath}
            onChange={(e) => setLocalPath(e.target.value)}
            placeholder="输入本机工程文件路径"
            className="md:col-span-6 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
          <input
            type="text"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
            placeholder="工程标签（可选）"
            className="md:col-span-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
          <input
            type="text"
            value={notesInput}
            onChange={(e) => setNotesInput(e.target.value)}
            placeholder="学习重点备注（可选）"
            className="md:col-span-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
          <button
            type="button"
            disabled={ingesting || !localPath.trim()}
            onClick={() => void handleIngestLocalPath()}
            className="md:col-span-2 px-3 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-lg"
          >
            本地路径学习
          </button>
        </div>

        {banner && (
          <div
            className={`px-3 py-2 rounded-lg text-xs font-medium border ${
              banner.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {banner.text}
          </div>
        )}
      </div>

      {records.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
          {[
            ['导入工程', records.length],
            ['含原理图的工程', records.filter(r => r.schematic.sheetCount > 0).length],
            ['含 PCB 的工程', records.filter(r => r.pcb.pcbCount > 0).length],
            ['提取的 LCSC 料号', priors?.goldenLcscCatalog.length ?? '未提取'],
          ].map(([label, count]) => (
            <div key={label} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
              <div className="text-xs text-slate-500">{label}</div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{count}</div>
            </div>
          ))}
        </div>
      )}

      {/* Sub-Navigation Pills */}
      <div className="flex items-center justify-between gap-3 shrink-0">
        <div className="inline-flex p-0.5 bg-slate-200/70 rounded-lg border border-slate-200">
          {(
            [
              ['corpus', `自进化规则与已学工程 (${records.length})`, Layers],
              ['blocks', `布局参考 (${priors?.learnedBlocks?.length ?? 0})`, Sparkles],
              ['lcsc', `工程料号 (${priors?.goldenLcscCatalog.length ?? 0})`, Cpu],
              ['extensions', `已启用扩展 (${slots.length})`, Plug],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                subTab === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="text-xs text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>刷新</span>
        </button>
      </div>

      {/* Tab 1: Evolved Rules + Learned Corpus */}
      {subTab === 'corpus' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pb-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
              <BookOpen className="w-4 h-4 text-blue-600" />
              <span>设计建议</span>
            </div>
            <div className="space-y-2">
              <p className="text-xs text-slate-500">建议包含内置工艺默认值，仅供设计参考。工程统计以上方导入记录为准。</p>
              {(records.length ? priors?.evolvedRules ?? [] : []).filter(rule =>
                rule.startsWith('[SCH-') ? records.some(r => r.schematic.sheetCount > 0) : records.some(r => r.pcb.pcbCount > 0)
              ).map((rule, idx) => (
                <div key={idx} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs text-slate-700 leading-relaxed">
                  {rule}
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                <Database className="w-4 h-4 text-emerald-600" />
                <span>已学习工程样本明细</span>
              </div>
              <span className="text-[11px] text-slate-500">支持主 Agent 通过 MCP 或 HTTP 持续追加</span>
            </div>
            {loading || !priors ? <p className="text-xs text-slate-500">{loading ? '正在读取工程记录…' : '工程记录暂不可用'}</p> : records.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                暂无已学习工程，请上传工程文件。
              </div>
            ) : (
              <div className="space-y-2.5">
                {records.map((rec) => (
                  <div key={rec.id} className="p-3 rounded-lg border border-slate-200 hover:border-slate-300 transition-colors space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-slate-900">{rec.projectName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {rec.fileName} · {rec.source}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRecord(rec.id, rec.projectName)}
                        className="p-1 text-slate-400 hover:text-rose-600 rounded"
                        title="移除该学习样本"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums">
                      <div className="bg-slate-50 px-2 py-1 rounded">
                        原理图 {rec.schematic.sheetCount > 0 ? `${rec.schematic.realComponentCount} 件` : '未提取'}
                      </div>
                      <div className="bg-slate-50 px-2 py-1 rounded">
                        图页 {rec.schematic.sheetCount > 0 ? rec.schematic.sheetCount : '未提取'}
                      </div>
                      <div className="bg-slate-50 px-2 py-1 rounded">
                        封装 {rec.pcb.pcbCount > 0 ? rec.pcb.footprintCount : '未提取'}
                      </div>
                      <div className="bg-slate-50 px-2 py-1 rounded">
                        过孔 {rec.pcb.pcbCount > 0 ? rec.pcb.viaCount : '未提取'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 1.5: Auto-Extracted Reusable Subcircuit Templates */}
      {subTab === 'blocks' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 mb-6">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-900">
              仅供布局参考 · 缺少原始逐引脚网表，不能直接用于电气连接
            </div>
            <span className="text-[11px] text-slate-500">共 {priors?.learnedBlocks?.length ?? 0} 个模板</span>
          </div>
          {!priors?.learnedBlocks?.length ? (
            <div className="py-8 text-center text-xs text-slate-500">暂未抽取到原子子电路模板，请先上传带原理图分框的 `.epro` 工程。</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {priors.learnedBlocks.map((b) => (
                <div key={b.blockId} className="p-3 rounded-lg border border-slate-200 hover:border-blue-300 transition-colors space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-slate-900">{b.title}</div>
                      <div className="text-[11px] text-slate-500">来源：{b.sourceProject}</div>
                    </div>
                    <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-blue-50 text-blue-700 border border-blue-200 shrink-0">
                      {b.category}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 tabular-nums">
                    {b.components.length} 器件 · 框 {b.boxWidth10Mil}×{b.boxHeight10Mil} · 导线 {b.wireCount} 段
                    {b.powerNets.length ? ` · 电源轨 ${b.powerNets.join('/')}` : ''}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {b.components.slice(0, 6).map((c, idx) => (
                      <span key={idx} className="px-1.5 py-0.5 text-[10px] font-mono bg-slate-100 text-slate-700 rounded">
                        {c.designator}:{c.value || c.name}{c.lcscPart ? `(${c.lcscPart})` : ''}
                      </span>
                    ))}
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 truncate">ID: {b.blockId}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Golden LCSC Catalog */}
      {subTab === 'lcsc' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 mb-6">
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-bold text-slate-900">工程中出现的立创料号（按多板出现频次排序）</div>
            <input
              type="text"
              value={lcscQuery}
              onChange={(e) => setLcscQuery(e.target.value)}
              placeholder="筛选料号 / 容阻值 / 封装..."
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 w-60 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">立创料号</th>
                  <th className="py-2 pr-3 font-medium">规格 / 型号</th>
                  <th className="py-2 pr-3 font-medium">封装</th>
                  <th className="py-2 pr-3 font-medium">出现工程数</th>
                  <th className="py-2 font-medium">来源工程</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredParts.map((p) => (
                  <tr key={p.lcscPart} className="hover:bg-slate-50">
                    <td className="py-2 pr-3 font-mono font-semibold text-blue-700">{p.lcscPart}</td>
                    <td className="py-2 pr-3 text-slate-800">{p.value || p.name || '-'}</td>
                    <td className="py-2 pr-3 text-slate-600 font-mono">{p.footprint || '-'}</td>
                    <td className="py-2 pr-3 tabular-nums font-medium text-slate-900">
                      {p.seenInProjects} 工程 ({p.totalInstances} 颗)
                    </td>
                    <td className="py-2 text-slate-500 truncate max-w-xs">{p.projects.join('、')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Reserved Updatable Extension Slots */}
      {subTab === 'extensions' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 mb-6">
          <div className="text-xs font-bold text-slate-900">已启用的导入方式</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {slots.map((s) => (
              <div key={s.id} className="p-3.5 rounded-lg border border-slate-200 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900">{s.name}</span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="w-3 h-3" />已启用
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">{s.summary}</p>
                <div className="text-[11px] font-mono text-blue-700 bg-slate-50 px-2 py-1 rounded truncate">
                  {s.endpoint}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};

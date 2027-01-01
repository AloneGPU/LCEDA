import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  FileText,
  History,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  Send,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import type { EdaProject } from '../types/eda';
import type {
  ActiveBomState,
  ShortageSummary,
  WarehouseItem,
  WarehouseLog,
} from '../../server/warehouseStore';
import WarehouseLabelDesigner, { warehouseItemToLabel } from './WarehouseLabelDesigner';
import type { WarehouseLabelData } from '../lib/warehouseLabel';

interface Props {
  project: EdaProject | null;
  onNotify: (msg: string) => void;
  onSendShortageToLcsc: (itemsText: string) => void;
}

interface SnapshotData {
  totalParts: number;
  totalUnits: number;
  items: WarehouseItem[];
  logs: WarehouseLog[];
  activeBom: ActiveBomState | null;
  shortage: ShortageSummary | null;
  updatedAt: string;
}

interface ConnectionInfo {
  port: number;
  httpsPort?: number | null;
  httpsEnabled?: boolean;
  pairingToken: string;
  primaryUrl: string;
  pairUrl: string;
  httpPairUrl?: string;
  allUrls: string[];
  qrDataUrl: string;
  online: { pc: number; mobile: number };
}

type SubTab = 'inventory' | 'shortage' | 'logs' | 'labels';

export default function WarehouseView({ project, onNotify, onSendShortageToLcsc }: Props) {
  const [subTab, setSubTab] = useState<SubTab>('inventory');
  const [snapshot, setSnapshot] = useState<SnapshotData | null>(null);
  const [conn, setConn] = useState<ConnectionInfo | null>(null);
  const [online, setOnline] = useState<{ pc: number; mobile: number }>({ pc: 0, mobile: 0 });
  const [sseConnected, setSseConnected] = useState(false);
  const [liveToast, setLiveToast] = useState<string>('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // PC barcode gun / quick paste bar
  const [scanInput, setScanInput] = useState('');
  const [scanAction, setScanAction] = useState<'in' | 'out'>('in');

  // Inventory search & edit
  const [query, setQuery] = useState('');
  const [pkgFilter, setPkgFilter] = useState('ALL');
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{ quantity: string; location: string; mpn: string; name: string; notes: string }>({
    quantity: '',
    location: '',
    mpn: '',
    name: '',
    notes: '',
  });
  const [enriching, setEnriching] = useState(false);
  const [brokenImgCodes, setBrokenImgCodes] = useState<Record<string, boolean>>({});
  const [showAddForm, setShowAddForm] = useState(false);
  const [addDraft, setAddDraft] = useState({ lcscPart: '', mpn: '', package: '', quantity: '1', location: '' });

  // Shortage / BOM sync controls
  const [boards, setBoards] = useState(1);
  const [spares, setSpares] = useState(0);
  const [showBomPaste, setShowBomPaste] = useState(false);
  const [bomPasteText, setBomPasteText] = useState('');

  // Custom printable label designer state
  const [labelDraft, setLabelDraft] = useState<WarehouseLabelData | null>(null);
  const [labelQueueCount, setLabelQueueCount] = useState(0);

  const fileImportRef = useRef<HTMLInputElement>(null);

  const loadConnInfo = async () => {
    try {
      const r = await fetch('/api/warehouse/connection-info');
      const d = await r.json();
      if (d?.ok) {
        setConn(d);
        if (d.online) setOnline(d.online);
      }
    } catch {
      // ignore transient error
    }
  };

  const loadSnapshot = async () => {
    try {
      const r = await fetch('/api/warehouse/snapshot');
      const d = await r.json();
      if (d?.ok && d.snapshot) {
        setSnapshot(d.snapshot);
        if (d.online) setOnline(d.online);
      }
    } catch {
      setError('无法连接后端物料仓库接口');
    }
  };

  useEffect(() => {
    void loadConnInfo();
    void loadSnapshot();

    const es = new EventSource('/api/warehouse/events?client=pc');
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.addEventListener('warehouse_update', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data?.snapshot) setSnapshot(data.snapshot);
        if (data?.online) setOnline(data.online);
        const last = data?.lastEvent;
        if (last?.type === 'scan' && last.log) {
          const srcLabel = last.source === 'mobile' ? '📱 手机' : '💻 PC';
          const actLabel = last.log.action === 'in' ? '入库' : last.log.action === 'out' ? '出库' : '盘点';
          const msg = `${srcLabel}${actLabel} ${last.log.lcscPart} (${last.log.delta >= 0 ? '+' : ''}${last.log.delta}) → 当前 ${last.log.afterQuantity}`;
          setLiveToast(msg);
          if (last.source === 'mobile') onNotify(msg);
        } else if (last?.type === 'undo' && last.log) {
          const msg = `↩ 已撤销 ${last.log.lcscPart} → 当前 ${last.log.afterQuantity}`;
          setLiveToast(msg);
        } else if (last?.type === 'item_enrich' && last.lcscPart) {
          setLiveToast(`✨ 已自动识别 ${last.lcscPart} 的中文器件名称与规格`);
        }
      } catch {
        // ignore parse error
      }
    });
    return () => es.close();
  }, []);

  const packages = useMemo(() => {
    const set = new Set<string>();
    for (const it of snapshot?.items || []) {
      if (it.package) set.add(it.package);
    }
    return ['ALL', ...Array.from(set).sort()];
  }, [snapshot?.items]);

  const missingMetaCount = useMemo(
    () => (snapshot?.items || []).filter((it) => !it.category || !it.enrichedAt).length,
    [snapshot?.items]
  );

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (snapshot?.items || []).filter((it) => {
      if (pkgFilter !== 'ALL' && it.package !== pkgFilter) return false;
      if (!q) return true;
      return (
        it.lcscPart.toLowerCase().includes(q) ||
        it.mpn.toLowerCase().includes(q) ||
        it.name.toLowerCase().includes(q) ||
        (it.category || '').toLowerCase().includes(q) ||
        (it.value || '').toLowerCase().includes(q) ||
        (it.description || '').toLowerCase().includes(q) ||
        it.package.toLowerCase().includes(q) ||
        it.location.toLowerCase().includes(q)
      );
    });
  }, [snapshot?.items, query, pkgFilter]);

  const handleEnrichAll = async (force = false) => {
    setEnriching(true);
    setError('');
    try {
      const r = await fetch('/api/warehouse/enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '自动识别器件信息失败');
        return;
      }
      if (d.snapshot) setSnapshot(d.snapshot);
      if (d.totalRequested === 0) {
        onNotify('所有在库物料都已识别完成');
      } else if (d.failedCodes?.length > 0) {
        onNotify(`已识别 ${d.enrichedCount} / ${d.totalRequested} 种器件（未命中：${d.failedCodes.join(', ')}）`);
      } else {
        onNotify(`已自动识别 ${d.enrichedCount} 种器件的中文名称、规格与封装`);
      }
    } catch {
      setError('联网识别器件信息失败，请检查网络');
    } finally {
      setEnriching(false);
    }
  };

  const handleQuickScan = async (forceDuplicate = false) => {
    const text = scanInput.trim();
    if (!text) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/warehouse/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawQr: text, action: scanAction, source: 'pc', forceDuplicate }),
      });
      const d = await r.json();
      if (r.status === 409 && d.duplicateWarning) {
        if (window.confirm(`${d.error}\n是否仍要再次入库？`)) {
          await handleQuickScan(true);
        }
        return;
      }
      if (!r.ok || !d.ok) {
        setError(d.error || '扫码录入失败');
        return;
      }
      setScanInput('');
      if (d.snapshot) setSnapshot(d.snapshot);
      onNotify(`${scanAction === 'in' ? '已入库' : '已出库'} ${d.item.lcscPart} → 当前 ${d.item.quantity}`);
    } catch {
      setError('网络请求异常');
    } finally {
      setBusy(false);
    }
  };

  const handleRotateToken = async () => {
    if (!window.confirm('重置配对码后，已连接的手机需重新扫码配对。确认重置？')) return;
    try {
      const r = await fetch('/api/warehouse/rotate-token', { method: 'POST' });
      const d = await r.json();
      if (d?.ok) {
        setConn(d);
        onNotify(`已生成新配对码：${d.pairingToken}`);
      }
    } catch {
      setError('重置配对码失败');
    }
  };

  const handleCopyPairUrl = async () => {
    if (!conn?.pairUrl) return;
    try {
      await navigator.clipboard.writeText(conn.pairUrl);
      onNotify('已复制手机端配对链接');
    } catch {
      onNotify(`手机链接：${conn.pairUrl}`);
    }
  };

  const handleQuickStep = async (item: WarehouseItem, delta: number) => {
    try {
      const r = await fetch('/api/warehouse/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lcscPart: item.lcscPart,
          action: delta >= 0 ? 'in' : 'out',
          quantity: Math.abs(delta),
          source: 'pc',
          forceDuplicate: true,
        }),
      });
      const d = await r.json();
      if (d?.snapshot) setSnapshot(d.snapshot);
    } catch {
      setError('库存调整失败');
    }
  };

  const handleSaveEdit = async (code: string) => {
    const qty = Number(editDraft.quantity);
    if (!Number.isFinite(qty) || qty < 0) {
      setError('库存数量须为 >= 0 的整数');
      return;
    }
    try {
      const r = await fetch(`/api/warehouse/items/${encodeURIComponent(code)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quantity: Math.round(qty),
          location: editDraft.location,
          mpn: editDraft.mpn,
          name: editDraft.name,
          notes: editDraft.notes,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '保存失败');
        return;
      }
      setEditingCode(null);
      if (d.snapshot) setSnapshot(d.snapshot);
      onNotify(`已更新 ${code}`);
    } catch {
      setError('保存失败');
    }
  };

  const handleDelete = async (code: string) => {
    if (!window.confirm(`确认从仓库移除 ${code}？（流水保留）`)) return;
    try {
      const r = await fetch(`/api/warehouse/items/${encodeURIComponent(code)}`, { method: 'DELETE' });
      const d = await r.json();
      if (d?.snapshot) setSnapshot(d.snapshot);
      onNotify(`已移除 ${code}`);
    } catch {
      setError('删除失败');
    }
  };

  const handleManualAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(addDraft.quantity);
    if (!addDraft.lcscPart.trim()) {
      setError('请输入立创 C 码');
      return;
    }
    try {
      const r = await fetch('/api/warehouse/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lcscPart: addDraft.lcscPart.trim(),
          mpn: addDraft.mpn.trim() || undefined,
          package: addDraft.package.trim() || undefined,
          quantity: Number.isFinite(qty) && qty > 0 ? Math.round(qty) : 1,
          location: addDraft.location.trim(),
          action: 'in',
          source: 'pc',
          forceDuplicate: true,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '新增失败');
        return;
      }
      setAddDraft({ lcscPart: '', mpn: '', package: '', quantity: '1', location: '' });
      setShowAddForm(false);
      if (d.snapshot) setSnapshot(d.snapshot);
      onNotify(`已入库 ${d.item.lcscPart} × ${qty}`);
    } catch {
      setError('新增失败');
    }
  };

  const handleUndo = async (logId: string) => {
    try {
      const r = await fetch(`/api/warehouse/undo/${encodeURIComponent(logId)}`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '撤销失败');
        return;
      }
      if (d.snapshot) setSnapshot(d.snapshot);
      onNotify(`已撤销操作，${d.item.lcscPart} 当前库存 ${d.item.quantity}`);
    } catch {
      setError('撤销失败');
    }
  };

  const handleSyncProjectBom = async () => {
    if (!project?.schematic?.components?.length) {
      setError('当前无激活工程原理图，可点「粘贴 / 导入 BOM」直接导入 CSV 或 C 码清单。');
      return;
    }
    const merged = new Map<string, { lcscPart: string; designators: string; name: string; value: string; package: string; perBoard: number }>();
    for (const c of project.schematic.components) {
      const code = String(c.lcscPart || '').trim().toUpperCase();
      if (!/^C[1-9]\d{0,14}$/.test(code)) continue;
      const prev = merged.get(code);
      if (prev) {
        prev.perBoard += 1;
        prev.designators = [prev.designators, c.designator].filter(Boolean).join(',');
      } else {
        merged.set(code, {
          lcscPart: code,
          designators: c.designator || '',
          name: c.mpn || c.name || c.value || code,
          value: c.value || '',
          package: c.footprint || '',
          perBoard: 1,
        });
      }
    }
    if (!merged.size) {
      setError('当前工程器件未包含有效立创 C 码，请改用「粘贴 / 导入 BOM」。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/warehouse/bom-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: project.name || '当前工程',
          boards,
          spares,
          lines: [...merged.values()],
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '同步工程 BOM 失败');
        return;
      }
      if (d.snapshot) setSnapshot(d.snapshot);
      setSubTab('shortage');
      onNotify(`已同步 ${merged.size} 种物料到缺料清单（含手机端）`);
    } catch {
      setError('同步工程 BOM 失败');
    } finally {
      setBusy(false);
    }
  };

  const handleSyncPastedBom = async () => {
    if (!bomPasteText.trim()) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/warehouse/bom-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: project?.name ? `${project.name} (导入)` : '导入 BOM 清单',
          boards,
          spares,
          bomText: bomPasteText,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '解析 BOM 失败');
        return;
      }
      setShowBomPaste(false);
      setBomPasteText('');
      if (d.snapshot) setSnapshot(d.snapshot);
      setSubTab('shortage');
      onNotify(`已同步 ${d.activeBom.lines.length} 种物料（手机端已联动）`);
    } catch {
      setError('同步 BOM 失败');
    } finally {
      setBusy(false);
    }
  };

  const handleSendShortage = () => {
    const missing = (snapshot?.shortage?.rows || []).filter((r) => r.toBuy > 0);
    if (!missing.length) {
      onNotify('当前 BOM 已全部齐料，无需补购！');
      return;
    }
    const text = missing.map((r) => `${r.lcscPart} ${r.toBuy}`).join('\n');
    onSendShortageToLcsc(text);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ items: snapshot?.items || [], logs: snapshot?.logs || [], exportedAt: new Date().toISOString() }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lceda-warehouse-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const handleImportFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const text = await file.text();
    try {
      let body: Record<string, unknown>;
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(text);
        body = { mode: 'add', items: Array.isArray(parsed) ? parsed : (parsed.items || []) };
      } else {
        body = { mode: 'add', text };
      }
      const r = await fetch('/api/warehouse/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '导入失败');
        return;
      }
      if (d.snapshot) setSnapshot(d.snapshot);
      onNotify(`已导入 ${d.importedCount} 种物料`);
    } catch {
      setError('导入文件解析失败');
    }
  };

  const shortage = snapshot?.shortage;

  return (
    <div className="h-full min-h-0 flex flex-col gap-3 p-4 bg-slate-50 overflow-hidden">
      {/* Top Pairing & Quick Scan Banner */}
      <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-3 shrink-0">
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center">
                <Archive size={18} />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">物料仓库（PC ↔ 手机扫码实时联动）</h2>
                <p className="text-xs text-slate-500">
                  在库 <strong className="text-slate-800">{snapshot?.totalParts ?? 0}</strong> 种 /{' '}
                  <strong className="text-slate-800">{snapshot?.totalUnits ?? 0}</strong> 颗
                  {shortage ? (
                    <>
                      {' · '}工程缺料{' '}
                      <strong className={shortage.shortageLines > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                        {shortage.shortageLines} / {shortage.totalLines} 项
                      </strong>
                    </>
                  ) : null}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border ${
                  sseConnected
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {sseConnected ? <Wifi size={12} /> : <WifiOff size={12} />}
                {sseConnected ? `实时联动 · 手机在线 ${online.mobile}` : '正在重连…'}
              </span>
              <button
                type="button"
                onClick={() => { void loadSnapshot(); void loadConnInfo(); }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw size={12} /> 刷新
              </button>
            </div>
          </div>

          {/* USB barcode gun / manual quick scan bar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200 shrink-0">
              <button
                type="button"
                onClick={() => setScanAction('in')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md ${
                  scanAction === 'in' ? 'bg-emerald-600 text-white' : 'text-slate-600'
                }`}
              >
                + 扫码入库
              </button>
              <button
                type="button"
                onClick={() => setScanAction('out')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md ${
                  scanAction === 'out' ? 'bg-amber-600 text-white' : 'text-slate-600'
                }`}
              >
                - 领料出库
              </button>
            </div>
            <div className="relative flex-1 min-w-[220px]">
              <ScanLine size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleQuickScan();
                  }
                }}
                placeholder="USB 扫码枪直扫，或粘贴立创二维码内容 / 输入 C14663 100 回车"
                className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
            <button
              type="button"
              disabled={busy || !scanInput.trim()}
              onClick={() => void handleQuickScan()}
              className="px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-45"
            >
              提交
            </button>
          </div>

          {liveToast && (
            <div className="text-xs px-3 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 flex items-center justify-between gap-2">
              <span>{liveToast}</span>
              <button type="button" onClick={() => setLiveToast('')} className="text-blue-500 hover:text-blue-700">×</button>
            </div>
          )}
        </div>

        {/* Mobile QR Pairing Card */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center gap-3">
          {conn?.qrDataUrl ? (
            <img
              src={conn.qrDataUrl}
              alt="手机扫码打开精简版物料仓库"
              className="w-24 h-24 rounded-lg border border-slate-200 shrink-0 bg-white"
            />
          ) : (
            <div className="w-24 h-24 rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400 shrink-0">
              生成二维码中
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-slate-900">
              <Smartphone size={14} className="text-blue-600 shrink-0" />
              <span className="whitespace-nowrap">手机扫码联动入口</span>
              {conn?.httpsEnabled && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold whitespace-nowrap shrink-0">
                  HTTPS 实时连扫
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-500 leading-relaxed">
              {conn?.httpsEnabled
                ? <>同一 Wi-Fi 下扫码直达<strong>实时连扫版</strong>（首次提示证书风险时点「高级 → 继续访问」即可自动开摄像头）。</>
                : <>同一 Wi-Fi 下扫码直达<strong>极简移动端</strong>（仅含扫码、查库存、看缺料）。</>}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-500">配对码</span>
              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-900 tracking-wider">
                {conn?.pairingToken || '------'}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopyPairUrl()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] text-slate-700"
              >
                <Copy size={11} /> 复制链接
              </button>
              <button
                type="button"
                onClick={() => void handleRotateToken()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-rose-50 hover:text-rose-700 text-[11px] text-slate-600"
              >
                <RotateCcw size={11} /> 重置码
              </button>
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div role="alert" className="px-3.5 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center justify-between shrink-0">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-rose-500">×</button>
        </div>
      )}

      {/* Main Content Card */}
      <section className="flex-1 min-h-0 flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-b border-slate-100 shrink-0">
          <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setSubTab('inventory')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md ${
                subTab === 'inventory' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Archive size={13} /> 库存台账 ({snapshot?.totalParts ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('shortage')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md ${
                subTab === 'shortage' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ClipboardList size={13} /> 工程缺料核对
              {shortage && shortage.shortageLines > 0 && (
                <span className="px-1.5 py-0 rounded-full text-[10px] bg-amber-100 text-amber-800 font-semibold">
                  缺 {shortage.shortageLines}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSubTab('logs')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md ${
                subTab === 'logs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History size={13} /> 出入库流水 ({snapshot?.logs.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('labels')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md ${
                subTab === 'labels' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Printer size={13} /> 打印标签
              {labelQueueCount > 0 && (
                <span className="px-1.5 py-0 rounded-full text-[10px] bg-blue-100 text-blue-800 font-semibold">
                  {labelQueueCount}
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {subTab === 'inventory' && (
              <>
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜 C 码 / 电容 / LED / 型号"
                    className="pl-8 pr-2.5 py-1 rounded-lg border border-slate-200 text-xs w-48"
                  />
                </div>
                <select
                  value={pkgFilter}
                  onChange={(e) => setPkgFilter(e.target.value)}
                  className="px-2 py-1 rounded-lg border border-slate-200 text-xs bg-white"
                >
                  {packages.map((p) => (
                    <option key={p} value={p}>{p === 'ALL' ? '全部封装' : p}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={enriching || (snapshot?.totalParts ?? 0) === 0}
                  onClick={() => void handleEnrichAll(missingMetaCount === 0)}
                  title="从立创公开器件库与客户端库自动补全中文分类、参数、封装与缩略图"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-xs font-medium hover:bg-blue-100 disabled:opacity-45"
                >
                  <Sparkles size={12} className={enriching ? 'animate-spin' : ''} />
                  {enriching ? '识别中…' : missingMetaCount > 0 ? `识别器件 (${missingMetaCount})` : '刷新器件信息'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
                >
                  <Plus size={12} /> 手动入库
                </button>
                <input ref={fileImportRef} type="file" accept=".json,.csv,.tsv,.txt" hidden onChange={(e) => void handleImportFile(e)} />
                <button
                  type="button"
                  onClick={() => fileImportRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-700 hover:bg-slate-50"
                >
                  <Upload size={12} /> 导入
                </button>
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-700 hover:bg-slate-50"
                >
                  <Download size={12} /> 备份
                </button>
              </>
            )}

            {subTab === 'shortage' && (
              <>
                <label className="inline-flex items-center gap-1 text-xs text-slate-600">
                  套数
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={boards}
                    onChange={(e) => setBoards(Math.max(1, Number(e.target.value) || 1))}
                    className="w-12 px-1.5 py-1 rounded border border-slate-200 text-xs text-center"
                  />
                </label>
                <label className="inline-flex items-center gap-1 text-xs text-slate-600">
                  备损
                  <input
                    type="number"
                    min={0}
                    max={99}
                    value={spares}
                    onChange={(e) => setSpares(Math.max(0, Number(e.target.value) || 0))}
                    className="w-12 px-1.5 py-1 rounded border border-slate-200 text-xs text-center"
                  />
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSyncProjectBom()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
                >
                  <RefreshCw size={12} /> 同步当前工程 BOM
                </button>
                <button
                  type="button"
                  onClick={() => setShowBomPaste((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
                >
                  <Upload size={12} /> 粘贴 / 导入 BOM
                </button>
                <button
                  type="button"
                  disabled={!shortage || shortage.shortageLines === 0}
                  onClick={handleSendShortage}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-45"
                >
                  <Send size={12} /> 缺料送立创查价 ({shortage?.shortageLines ?? 0})
                </button>
              </>
            )}
          </div>
        </div>

        {/* Manual Add Drawer */}
        {subTab === 'inventory' && showAddForm && (
          <form onSubmit={(e) => void handleManualAdd(e)} className="px-3 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="text"
              placeholder="C 码（必填，如 C14663）"
              value={addDraft.lcscPart}
              onChange={(e) => setAddDraft((d) => ({ ...d, lcscPart: e.target.value }))}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white text-xs font-mono w-36"
            />
            <input
              type="text"
              placeholder="型号（可选）"
              value={addDraft.mpn}
              onChange={(e) => setAddDraft((d) => ({ ...d, mpn: e.target.value }))}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white text-xs w-40"
            />
            <input
              type="text"
              placeholder="封装（如 C0603）"
              value={addDraft.package}
              onChange={(e) => setAddDraft((d) => ({ ...d, package: e.target.value }))}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white text-xs w-28"
            />
            <input
              type="number"
              min={1}
              placeholder="数量"
              value={addDraft.quantity}
              onChange={(e) => setAddDraft((d) => ({ ...d, quantity: e.target.value }))}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white text-xs w-20"
            />
            <input
              type="text"
              placeholder="料盒位（如 A-03）"
              value={addDraft.location}
              onChange={(e) => setAddDraft((d) => ({ ...d, location: e.target.value }))}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white text-xs w-28"
            />
            <button type="submit" className="px-3 py-1 rounded bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700">
              确认入库
            </button>
          </form>
        )}

        {/* BOM Paste Drawer */}
        {subTab === 'shortage' && showBomPaste && (
          <div className="p-3 bg-slate-50 border-b border-slate-200 space-y-2 shrink-0">
            <div className="text-xs text-slate-600">
              可直接粘贴嘉立创导出的 <code>robot-BOM.csv</code> 内容，或每行一条 <code>C14663 9</code> 格式：
            </div>
            <textarea
              rows={5}
              value={bomPasteText}
              onChange={(e) => setBomPasteText(e.target.value)}
              placeholder={'C14663 9\nC23186 2\nC3235556 1'}
              className="w-full p-2 rounded border border-slate-200 bg-white text-xs font-mono"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowBomPaste(false)} className="px-3 py-1 rounded border border-slate-200 bg-white text-xs">
                取消
              </button>
              <button type="button" onClick={() => void handleSyncPastedBom()} className="px-3 py-1 rounded bg-slate-900 text-white text-xs font-semibold">
                解析并同步到缺料表
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Table Area */}
        <div className="flex-1 min-h-0 overflow-auto">
          {subTab === 'inventory' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 z-10">
                <tr>
                  <th className="py-2 px-3">立创编号</th>
                  <th className="py-2 px-3">器件名称 / 规格 / 型号</th>
                  <th className="py-2 px-3">封装</th>
                  <th className="py-2 px-3">库存数量</th>
                  <th className="py-2 px-3">料盒位</th>
                  <th className="py-2 px-3">最近单号 / 备注</th>
                  <th className="py-2 px-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400">
                      仓库暂无匹配物料。用右侧二维码打开手机端扫码，或直接用上方输入框录入。
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((it) => {
                    const isEditing = editingCode === it.lcscPart;
                    return (
                      <tr key={it.lcscPart} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3 font-mono font-semibold text-blue-700 whitespace-nowrap">{it.lcscPart}</td>
                        <td className="py-2 px-3 min-w-[260px]">
                          {isEditing ? (
                            <div className="space-y-1">
                              <input
                                value={editDraft.name}
                                onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
                                placeholder="中文名称 / 用途（如 铝电解电容 · 220uF 16V）"
                                className="px-2 py-0.5 rounded border border-slate-300 text-xs w-full"
                              />
                              <input
                                value={editDraft.mpn}
                                onChange={(e) => setEditDraft((d) => ({ ...d, mpn: e.target.value }))}
                                placeholder="原厂型号 MPN"
                                className="px-2 py-0.5 rounded border border-slate-300 text-[11px] font-mono w-full"
                              />
                            </div>
                          ) : (
                            <div className="flex items-start gap-2.5">
                              {it.imageUrl && !brokenImgCodes[it.lcscPart] ? (
                                <img
                                  src={it.imageUrl}
                                  alt={it.name || it.mpn}
                                  referrerPolicy="no-referrer"
                                  onError={() => setBrokenImgCodes((prev) => ({ ...prev, [it.lcscPart]: true }))}
                                  className="w-9 h-9 rounded-md border border-slate-200 object-contain bg-white shrink-0"
                                />
                              ) : null}
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {it.category && (
                                    <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/70 text-[10px] font-semibold whitespace-nowrap">
                                      {it.category}
                                    </span>
                                  )}
                                  <span className="font-semibold text-slate-900">
                                    {it.category
                                      ? (it.value || it.name || it.mpn)
                                      : (it.name && it.name !== it.mpn ? it.name : (it.mpn || it.lcscPart))}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-500">
                                  <span className="font-mono text-slate-600">{it.mpn || it.lcscPart}</span>
                                  {it.manufacturer && <span className="text-slate-400">{it.manufacturer}</span>}
                                  {it.datasheetUrl && (
                                    <a
                                      href={it.datasheetUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-0.5 text-blue-600 hover:underline"
                                    >
                                      <FileText size={10} /> 手册
                                    </a>
                                  )}
                                  {it.lcscUrl && (
                                    <a
                                      href={it.lcscUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-0.5 text-slate-500 hover:text-blue-600 hover:underline"
                                    >
                                      <ExternalLink size={10} /> 立创
                                    </a>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">{it.package || '—'}</td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {isEditing ? (
                            <input
                              type="number"
                              min={0}
                              value={editDraft.quantity}
                              onChange={(e) => setEditDraft((d) => ({ ...d, quantity: e.target.value }))}
                              className="px-2 py-0.5 rounded border border-slate-300 text-xs w-20"
                            />
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleQuickStep(it, -1)}
                                className="w-5 h-5 rounded border border-slate-200 hover:bg-slate-100 flex items-center justify-center"
                                title="-1"
                              >
                                <Minus size={11} />
                              </button>
                              <span className="font-mono font-bold text-slate-900 min-w-[32px] text-center">{it.quantity}</span>
                              <button
                                type="button"
                                onClick={() => void handleQuickStep(it, 1)}
                                className="w-5 h-5 rounded border border-slate-200 hover:bg-slate-100 flex items-center justify-center"
                                title="+1"
                              >
                                <Plus size={11} />
                              </button>
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {isEditing ? (
                            <input
                              value={editDraft.location}
                              onChange={(e) => setEditDraft((d) => ({ ...d, location: e.target.value }))}
                              placeholder="A-01"
                              className="px-2 py-0.5 rounded border border-slate-300 text-xs w-24"
                            />
                          ) : (
                            <span className={it.location ? 'px-1.5 py-0.5 rounded bg-slate-100 font-mono text-slate-700' : 'text-slate-300'}>
                              {it.location || '未设'}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-500 max-w-[180px] truncate">
                          {isEditing ? (
                            <input
                              value={editDraft.notes}
                              onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))}
                              className="px-2 py-0.5 rounded border border-slate-300 text-xs w-full"
                            />
                          ) : (
                            [it.lastOrderNo, it.notes].filter(Boolean).join(' · ') || '—'
                          )}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {isEditing ? (
                            <div className="inline-flex gap-1.5">
                              <button type="button" onClick={() => void handleSaveEdit(it.lcscPart)} className="px-2 py-0.5 rounded bg-blue-600 text-white text-[11px]">
                                保存
                              </button>
                              <button type="button" onClick={() => setEditingCode(null)} className="px-2 py-0.5 rounded border border-slate-200 text-[11px]">
                                取消
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setLabelDraft(warehouseItemToLabel(it));
                                  setSubTab('labels');
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 text-[11px] text-slate-700"
                                title="生成并打印此物料二维码/条形码标签"
                              >
                                <Printer size={11} /> 打标
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCode(it.lcscPart);
                                  setEditDraft({
                                    quantity: String(it.quantity),
                                    location: it.location || '',
                                    mpn: it.mpn || '',
                                    name: it.name || '',
                                    notes: it.notes || '',
                                  });
                                }}
                                className="px-2 py-0.5 rounded border border-slate-200 hover:bg-slate-100 text-[11px] text-slate-700"
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDelete(it.lcscPart)}
                                className="p-1 rounded border border-slate-200 hover:bg-rose-50 hover:text-rose-600 text-slate-400"
                                title="删除"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {subTab === 'shortage' && (
            shortage ? (
              <div>
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between text-xs text-slate-600">
                  <span>
                    对比工程：<strong>{snapshot?.activeBom?.projectName}</strong>（制作 {snapshot?.activeBom?.boards} 套 + 备损 {snapshot?.activeBom?.spares} 套）
                  </span>
                  <span>
                    已齐料 <strong className="text-emerald-700">{shortage.readyLines}</strong> / {shortage.totalLines} 项 · 合计还需补购{' '}
                    <strong className={shortage.totalToBuyQty > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                      {shortage.totalToBuyQty}
                    </strong>{' '}
                    颗
                  </span>
                </div>
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2 px-3">立创编号</th>
                      <th className="py-2 px-3">型号 / 位号</th>
                      <th className="py-2 px-3">封装</th>
                      <th className="py-2 px-3">单板</th>
                      <th className="py-2 px-3">总需求</th>
                      <th className="py-2 px-3">现有库存</th>
                      <th className="py-2 px-3">料盒位</th>
                      <th className="py-2 px-3">还需购买</th>
                      <th className="py-2 px-3">状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shortage.rows.map((r) => (
                      <tr key={r.lcscPart} className={r.status === 'ok' ? 'opacity-75' : 'bg-amber-50/25'}>
                        <td className="py-2 px-3 font-mono font-semibold text-blue-700">{r.lcscPart}</td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-slate-900">{r.name}</div>
                          {r.designators && <div className="text-[11px] text-slate-400 font-mono max-w-[200px] truncate">{r.designators}</div>}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600">{r.package || '—'}</td>
                        <td className="py-2 px-3 font-mono">{r.perBoard}</td>
                        <td className="py-2 px-3 font-mono font-semibold">{r.required}</td>
                        <td className="py-2 px-3 font-mono">{r.inStock}</td>
                        <td className="py-2 px-3 font-mono text-slate-600">{r.location || '—'}</td>
                        <td className={`py-2 px-3 font-mono font-bold ${r.toBuy > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                          {r.toBuy}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {r.status === 'ok' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px]">
                              <CheckCircle2 size={11} /> 已齐料
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px]">
                              <AlertTriangle size={11} /> {r.status === 'low' ? '库存不足' : '完全缺货'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="py-14 text-center space-y-3 text-xs text-slate-500">
                <div>尚未同步工程 BOM，点击上方「同步当前工程 BOM」或「粘贴 / 导入 BOM」（如 <code>robot-BOM.csv</code>）。</div>
                <div className="text-slate-400">同步后，手机端「缺料」标签会实时显示还需购买哪些物料。</div>
              </div>
            )
          )}

          {subTab === 'logs' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3">时间</th>
                  <th className="py-2 px-3">来源</th>
                  <th className="py-2 px-3">动作</th>
                  <th className="py-2 px-3">立创编号</th>
                  <th className="py-2 px-3">变动 / 结存</th>
                  <th className="py-2 px-3">单号 / 备注</th>
                  <th className="py-2 px-3 text-right">撤销</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(snapshot?.logs || []).length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400">暂无出入库流水</td>
                  </tr>
                ) : (
                  (snapshot?.logs || []).map((l) => (
                    <tr key={l.id} className={l.reverted ? 'opacity-50 line-through' : ''}>
                      <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">{new Date(l.timestamp).toLocaleString()}</td>
                      <td className="py-2 px-3 whitespace-nowrap">{l.source === 'mobile' ? '📱 手机' : '💻 PC'}</td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        {l.action === 'in' ? '入库' : l.action === 'out' ? '出库' : l.action === 'set' ? '盘点' : '撤销'}
                      </td>
                      <td className="py-2 px-3 font-mono font-semibold text-blue-700">{l.lcscPart}</td>
                      <td className="py-2 px-3 font-mono whitespace-nowrap">
                        <span className={l.delta >= 0 ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                          {l.delta >= 0 ? `+${l.delta}` : l.delta}
                        </span>
                        <span className="text-slate-400"> → {l.afterQuantity}</span>
                      </td>
                      <td className="py-2 px-3 text-[11px] text-slate-500">{[l.orderNo, l.batchNo, l.note].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="py-2 px-3 text-right">
                        {!l.reverted && l.action !== 'undo' && (
                          <button
                            type="button"
                            onClick={() => void handleUndo(l.id)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 hover:bg-slate-100 text-[11px] text-slate-600"
                          >
                            <RotateCcw size={10} /> 撤销
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {subTab === 'labels' && (
            <WarehouseLabelDesigner
              items={snapshot?.items || []}
              initialDraft={labelDraft}
              onNotify={onNotify}
              onQueueCountChange={setLabelQueueCount}
            />
          )}
        </div>
      </section>
    </div>
  );
}

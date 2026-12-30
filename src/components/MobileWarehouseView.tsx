import React, { useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  CheckCircle2,
  ClipboardList,
  Minus,
  Package,
  Plus,
  RotateCcw,
  ScanLine,
  Search,
  Video,
  VideoOff,
  Wifi,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import { parseLcscQrPayload, type ParsedLcscQr } from '../lib/lcscQrParser';
import type { ActiveBomState, ShortageSummary, WarehouseItem, WarehouseLog } from '../../server/warehouseStore';

interface SnapshotData {
  totalParts: number;
  totalUnits: number;
  items: WarehouseItem[];
  logs: WarehouseLog[];
  activeBom: ActiveBomState | null;
  shortage: ShortageSummary | null;
}

type MobileTab = 'scan' | 'stock' | 'shortage';
type ScanAction = 'in' | 'out' | 'set';

const LS_TOKEN_KEY = 'lceda-warehouse-token.v1';

function readInitialToken(): string {
  const params = new URLSearchParams(window.location.search);
  const urlTok = params.get('token')?.trim().toUpperCase();
  if (urlTok) {
    try { localStorage.setItem(LS_TOKEN_KEY, urlTok); } catch {}
    return urlTok;
  }
  try { return localStorage.getItem(LS_TOKEN_KEY) || ''; } catch { return ''; }
}

function decodeQrFromImageData(ctx: CanvasRenderingContext2D, w: number, h: number): string | null {
  try {
    const imgData = ctx.getImageData(0, 0, w, h);
    const hit = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
    return hit?.data || null;
  } catch {
    return null;
  }
}

async function decodeQrFromFile(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const scales = [1, 1400 / Math.max(bitmap.width, bitmap.height), 900 / Math.max(bitmap.width, bitmap.height)];
  for (const rawScale of scales) {
    const scale = Math.min(1, rawScale);
    const w = Math.max(100, Math.round(bitmap.width * scale));
    const h = Math.max(100, Math.round(bitmap.height * scale));
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const res = decodeQrFromImageData(ctx, w, h);
    if (res) return res;
  }
  return null;
}

export default function MobileWarehouseView() {
  const [token, setToken] = useState<string>(() => readInitialToken());
  const [tokenInput, setTokenInput] = useState<string>('');
  const [authed, setAuthed] = useState<boolean>(false);
  const [checkingAuth, setCheckingAuth] = useState<boolean>(true);
  const [sseOk, setSseOk] = useState<boolean>(false);
  const [pcOnline, setPcOnline] = useState<number>(0);

  const [tab, setTab] = useState<MobileTab>('scan');
  const [action, setAction] = useState<ScanAction>('in');
  const [autoSubmit, setAutoSubmit] = useState<boolean>(false);
  const [snapshot, setSnapshot] = useState<SnapshotData | null>(null);
  const [query, setQuery] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const [manualText, setManualText] = useState('');
  const [busy, setBusy] = useState(false);

  // Parsed confirmation card state
  const [pending, setPending] = useState<{
    parsed: ParsedLcscQr;
    qty: string;
    location: string;
    duplicateMsg?: string;
  } | null>(null);

  // Live video scanner state (HTTPS / localhost only)
  const [cameraOn, setCameraOn] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const canLiveCamera = typeof window !== 'undefined' && window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);

  const authHeaders = useMemo<Record<string, string>>(
    () => (token ? ({ 'x-warehouse-token': token } as Record<string, string>) : {}),
    [token]
  );

  const showToast = (kind: 'ok' | 'err' | 'warn', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  };

  const verifyAndConnect = async (tok: string) => {
    setCheckingAuth(true);
    try {
      const r = await fetch(`/api/warehouse/verify-token?token=${encodeURIComponent(tok)}`, {
        headers: tok ? { 'x-warehouse-token': tok } : {},
      });
      if (r.ok) {
        setAuthed(true);
        if (tok) {
          try { localStorage.setItem(LS_TOKEN_KEY, tok); } catch {}
        }
        const sr = await fetch(`/api/warehouse/snapshot?token=${encodeURIComponent(tok)}`, {
          headers: tok ? { 'x-warehouse-token': tok } : {},
        });
        if (sr.ok) {
          const sd = await sr.json();
          if (sd?.snapshot) setSnapshot(sd.snapshot);
          if (sd?.online) setPcOnline(sd.online.pc || 0);
        }
      } else {
        setAuthed(false);
      }
    } catch {
      setAuthed(false);
    } finally {
      setCheckingAuth(false);
    }
  };

  useEffect(() => {
    void verifyAndConnect(token);
  }, []);

  useEffect(() => {
    if (!authed) return;
    const es = new EventSource(`/api/warehouse/events?client=mobile&token=${encodeURIComponent(token)}`);
    es.onopen = () => setSseOk(true);
    es.onerror = () => setSseOk(false);
    es.addEventListener('warehouse_update', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        if (d?.snapshot) setSnapshot(d.snapshot);
        if (d?.online) setPcOnline(d.online.pc || 0);
      } catch {}
    });
    es.addEventListener('auth_reset', () => {
      setAuthed(false);
      setToken('');
      try { localStorage.removeItem(LS_TOKEN_KEY); } catch {}
      showToast('warn', 'PC 端已重置配对码，请重新扫码配对');
    });
    return () => es.close();
  }, [authed, token]);

  const stopCamera = () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    setCameraOn(false);
  };

  useEffect(() => () => stopCamera(), []);

  const handleParsedText = async (rawText: string) => {
    const parsed = parseLcscQrPayload(rawText);
    if (!parsed) {
      showToast('err', '未识别到有效立创 C 码');
      return;
    }
    const existing = snapshot?.items.find((it) => it.lcscPart === parsed.lcscPart);
    if (autoSubmit && action !== 'set') {
      await submitScan(parsed, parsed.qty ?? 1, existing?.location || '', false);
      return;
    }
    setPending({
      parsed,
      qty: String(parsed.qty ?? (action === 'set' ? (existing?.quantity ?? 0) : 1)),
      location: existing?.location || '',
    });
    if (navigator.vibrate) navigator.vibrate(40);
  };

  const submitScan = async (
    parsed: ParsedLcscQr,
    qtyNum: number,
    location: string,
    forceDuplicate: boolean
  ) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/warehouse/scan?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          rawQr: parsed.rawText,
          lcscPart: parsed.lcscPart,
          mpn: parsed.mpn || undefined,
          package: parsed.package || undefined,
          manufacturer: parsed.manufacturer || undefined,
          orderNo: parsed.orderNo || undefined,
          batchNo: parsed.batchNo || undefined,
          action,
          quantity: qtyNum,
          location: location.trim() || undefined,
          source: 'mobile',
          forceDuplicate,
        }),
      });
      const d = await r.json();
      if (r.status === 409 && d.duplicateWarning) {
        setPending({
          parsed,
          qty: String(qtyNum),
          location,
          duplicateMsg: d.error,
        });
        showToast('warn', '检测到 24 小时内重复扫码，请确认');
        return;
      }
      if (!r.ok || !d.ok) {
        showToast('err', d.error || '提交失败');
        return;
      }
      if (d.snapshot) setSnapshot(d.snapshot);
      setPending(null);
      setManualText('');
      const actText = action === 'in' ? '入库' : action === 'out' ? '出库' : '盘点';
      showToast('ok', `已${actText} ${d.item.lcscPart} → 库存 ${d.item.quantity}`);
    } catch {
      showToast('err', '网络断开，请检查 Wi-Fi');
    } finally {
      setBusy(false);
    }
  };

  const handlePhotoChange = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const text = await decodeQrFromFile(file);
      if (!text) {
        showToast('err', '未识别出二维码，请靠近对焦、避免反光重拍');
        return;
      }
      await handleParsedText(text);
    } catch {
      showToast('err', '图片解析失败');
    } finally {
      setBusy(false);
    }
  };

  const startLiveCamera = async () => {
    if (!canLiveCamera) {
      showToast('warn', '当前为 HTTP 局域网环境，请使用「拍照识别」按钮');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOn(true);
      window.setTimeout(() => {
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        void videoRef.current.play();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        let lastCode = '';
        let lastAt = 0;
        const tick = () => {
          const v = videoRef.current;
          if (!v || !streamRef.current) return;
          if (v.readyState >= 2 && ctx && v.videoWidth > 0) {
            const w = Math.min(640, v.videoWidth);
            const h = Math.round((v.videoHeight * w) / v.videoWidth);
            canvas.width = w;
            canvas.height = h;
            ctx.drawImage(v, 0, 0, w, h);
            const hit = decodeQrFromImageData(ctx, w, h);
            if (hit && (hit !== lastCode || Date.now() - lastAt > 2500)) {
              lastCode = hit;
              lastAt = Date.now();
              void handleParsedText(hit);
            }
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      }, 100);
    } catch {
      showToast('err', '无法打开摄像头，请检查权限或使用拍照按钮');
    }
  };

  const handleQuickStep = async (item: WarehouseItem, delta: number) => {
    try {
      const r = await fetch(`/api/warehouse/scan?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          lcscPart: item.lcscPart,
          action: delta >= 0 ? 'in' : 'out',
          quantity: Math.abs(delta),
          source: 'mobile',
          forceDuplicate: true,
        }),
      });
      const d = await r.json();
      if (d?.snapshot) setSnapshot(d.snapshot);
    } catch {
      showToast('err', '调整失败');
    }
  };

  const handleUndo = async (logId: string) => {
    try {
      const r = await fetch(`/api/warehouse/undo/${encodeURIComponent(logId)}?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: authHeaders,
      });
      const d = await r.json();
      if (d?.snapshot) setSnapshot(d.snapshot);
      if (d?.ok) showToast('ok', `已撤销，${d.item.lcscPart} 库存 ${d.item.quantity}`);
    } catch {
      showToast('err', '撤销失败');
    }
  };

  const filteredStock = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (snapshot?.items || []).filter((it) => {
      if (!q) return true;
      return (
        it.lcscPart.toLowerCase().includes(q) ||
        it.mpn.toLowerCase().includes(q) ||
        it.name.toLowerCase().includes(q) ||
        it.location.toLowerCase().includes(q)
      );
    });
  }, [snapshot?.items, query]);

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        正在连接 PC 物料仓库…
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-5">
        <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 p-6 space-y-4 shadow-sm">
          <div className="text-center space-y-1">
            <div className="w-12 h-12 mx-auto rounded-xl bg-slate-900 text-white flex items-center justify-center">
              <ScanLine size={24} />
            </div>
            <h1 className="text-base font-bold text-slate-900 pt-1">物料仓库 · 手机精简版</h1>
            <p className="text-xs text-slate-500">扫描 PC 端「物料仓库」二维码即可自动配对，或手动输入 6 位配对码。</p>
          </div>
          <input
            type="text"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value.toUpperCase())}
            placeholder="输入 6 位配对码"
            className="w-full px-4 py-3 text-center text-lg font-mono tracking-widest rounded-xl border border-slate-300"
          />
          <button
            type="button"
            onClick={() => {
              const t = tokenInput.trim().toUpperCase();
              setToken(t);
              void verifyAndConnect(t);
            }}
            className="w-full py-3 rounded-xl bg-slate-900 text-white text-sm font-semibold active:scale-[0.99]"
          >
            连接 PC 物料仓库
          </button>
        </div>
      </div>
    );
  }

  const shortage = snapshot?.shortage;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col pb-20 max-w-lg mx-auto">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-20 bg-white border-b border-slate-200 px-4 py-3 flex items-center justify-between">
        <div>
          <h1 className="text-sm font-bold text-slate-900">物料仓库</h1>
          <div className="text-[11px] text-slate-500">
            在库 {snapshot?.totalParts ?? 0} 种 / {snapshot?.totalUnits ?? 0} 颗
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium ${
            sseOk ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
          }`}
        >
          {sseOk ? <Wifi size={12} /> : <WifiOff size={12} />}
          {sseOk ? (pcOnline > 0 ? '已联动 PC' : '实时在线') : '重连中'}
        </span>
      </header>

      {/* Toast */}
      {toast && (
        <div
          className={`fixed top-14 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full text-xs font-medium shadow-lg max-w-[92vw] text-center ${
            toast.kind === 'ok'
              ? 'bg-emerald-600 text-white'
              : toast.kind === 'warn'
                ? 'bg-amber-500 text-white'
                : 'bg-rose-600 text-white'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Tab Body */}
      <main className="flex-1 p-3 space-y-3">
        {tab === 'scan' && (
          <>
            {/* Mode Switch */}
            <div className="grid grid-cols-3 gap-1.5 bg-white p-1.5 rounded-2xl border border-slate-200">
              {([
                ['in', '+ 入库', 'bg-emerald-600 text-white'],
                ['out', '- 领料', 'bg-amber-600 text-white'],
                ['set', '= 盘点', 'bg-slate-900 text-white'],
              ] as const).map(([key, label, activeCls]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setAction(key)}
                  className={`py-2.5 rounded-xl text-sm font-bold transition-colors ${
                    action === key ? activeCls : 'text-slate-600 bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Primary Scan Actions */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => void handlePhotoChange(e)}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => photoInputRef.current?.click()}
                className="w-full py-4 rounded-xl bg-blue-600 active:bg-blue-700 text-white text-base font-bold flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
              >
                <Camera size={22} /> 拍照识别立创二维码
              </button>

              {canLiveCamera && (
                <button
                  type="button"
                  onClick={() => (cameraOn ? stopCamera() : void startLiveCamera())}
                  className="w-full py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  {cameraOn ? <VideoOff size={15} /> : <Video size={15} />}
                  {cameraOn ? '关闭实时取景' : '开启连续扫码取景'}
                </button>
              )}

              {cameraOn && (
                <div className="overflow-hidden rounded-xl border border-slate-300 bg-black">
                  <video ref={videoRef} playsInline muted className="w-full max-h-64 object-cover" />
                </div>
              )}

              <label className="flex items-center justify-between text-xs text-slate-600 pt-1">
                <span>识码后直接入/出库（免点确认）</span>
                <input
                  type="checkbox"
                  checked={autoSubmit}
                  onChange={(e) => setAutoSubmit(e.target.checked)}
                  className="w-4 h-4 accent-blue-600"
                />
              </label>
            </div>

            {/* Confirmation Card */}
            {pending && (
              <div className="bg-white rounded-2xl border-2 border-blue-500 p-4 space-y-3 shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-lg font-mono font-bold text-blue-700">{pending.parsed.lcscPart}</div>
                    <div className="text-xs text-slate-600">{pending.parsed.mpn || '未知型号'}</div>
                  </div>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                    现存 {snapshot?.items.find((it) => it.lcscPart === pending.parsed.lcscPart)?.quantity ?? 0}
                  </span>
                </div>
                {pending.parsed.orderNo && (
                  <div className="text-[11px] text-slate-500 font-mono">单号：{pending.parsed.orderNo}</div>
                )}
                {pending.duplicateMsg && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-1.5">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    <span>{pending.duplicateMsg}</span>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">数量</label>
                    <input
                      type="number"
                      min={action === 'set' ? 0 : 1}
                      value={pending.qty}
                      onChange={(e) => setPending((p) => (p ? { ...p, qty: e.target.value } : null))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-base font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">料盒位（可选）</label>
                    <input
                      type="text"
                      value={pending.location}
                      onChange={(e) => setPending((p) => (p ? { ...p, location: e.target.value } : null))}
                      placeholder="如 A-03"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-base"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPending(null)}
                    className="py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const q = Math.max(action === 'set' ? 0 : 1, Math.round(Number(pending.qty) || 1));
                      void submitScan(pending.parsed, q, pending.location, Boolean(pending.duplicateMsg));
                    }}
                    className={`py-2.5 rounded-xl text-white text-sm font-bold ${
                      pending.duplicateMsg ? 'bg-amber-600' : action === 'out' ? 'bg-amber-600' : 'bg-emerald-600'
                    }`}
                  >
                    {pending.duplicateMsg ? '仍要入库' : action === 'in' ? '确认入库' : action === 'out' ? '确认出库' : '确认盘点'}
                  </button>
                </div>
              </div>
            )}

            {/* Quick Paste / Manual Entry */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2">
              <div className="text-xs font-semibold text-slate-700">手动输入 C 码 / 粘贴扫码结果</div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualText}
                  onChange={(e) => setManualText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleParsedText(manualText);
                    }
                  }}
                  placeholder="例：C14663 100 或粘贴二维码文本"
                  className="flex-1 min-w-0 px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={() => void handleParsedText(manualText)}
                  className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold shrink-0"
                >
                  识别
                </button>
              </div>
            </div>

            {/* Recent 5 Logs */}
            {(snapshot?.logs || []).length > 0 && (
              <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2">
                <div className="text-xs font-semibold text-slate-700">最近记录</div>
                <div className="divide-y divide-slate-100">
                  {(snapshot?.logs || []).slice(0, 5).map((l) => (
                    <div key={l.id} className={`py-2 flex items-center justify-between gap-2 text-xs ${l.reverted ? 'opacity-45 line-through' : ''}`}>
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-blue-700">{l.lcscPart}</span>
                        <span className={`ml-2 font-mono font-semibold ${l.delta >= 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {l.delta >= 0 ? `+${l.delta}` : l.delta}
                        </span>
                        <span className="ml-1 text-slate-400">→ {l.afterQuantity}</span>
                      </div>
                      {!l.reverted && l.action !== 'undo' && (
                        <button
                          type="button"
                          onClick={() => void handleUndo(l.id)}
                          className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg border border-slate-200 text-[11px] text-slate-600 shrink-0"
                        >
                          <RotateCcw size={11} /> 撤销
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'stock' && (
          <>
            <div className="relative">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜 C 码 / 型号 / 料盒位"
                className="w-full pl-10 pr-3 py-3 rounded-xl bg-white border border-slate-200 text-sm"
              />
            </div>
            <div className="space-y-2">
              {filteredStock.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">暂无匹配物料</div>
              ) : (
                filteredStock.map((it) => (
                  <div key={it.lcscPart} className="bg-white rounded-2xl border border-slate-200 p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-sm font-bold text-blue-700">{it.lcscPart}</span>
                        {it.location && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-[10px] text-slate-700">
                            {it.location}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-700 truncate">{it.mpn || it.name}</div>
                      {it.package && <div className="text-[11px] text-slate-400 font-mono">{it.package}</div>}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleQuickStep(it, -1)}
                        className="w-9 h-9 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center active:bg-slate-200"
                      >
                        <Minus size={16} />
                      </button>
                      <span className="font-mono text-base font-bold min-w-[36px] text-center">{it.quantity}</span>
                      <button
                        type="button"
                        onClick={() => void handleQuickStep(it, 1)}
                        className="w-9 h-9 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center active:bg-slate-200"
                      >
                        <Plus size={16} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === 'shortage' && (
          shortage ? (
            <div className="space-y-3">
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <strong className="text-slate-900 truncate">{snapshot?.activeBom?.projectName}</strong>
                  <span className="text-slate-500 shrink-0">
                    {snapshot?.activeBom?.boards}+{snapshot?.activeBom?.spares} 套
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.round((shortage.readyLines / Math.max(1, shortage.totalLines)) * 100)}%` }}
                  />
                </div>
                <div className="flex justify-between text-[11px] text-slate-600">
                  <span>已齐 {shortage.readyLines} / {shortage.totalLines} 项</span>
                  <span className={shortage.shortageLines > 0 ? 'text-rose-600 font-bold' : 'text-emerald-700 font-bold'}>
                    {shortage.shortageLines > 0 ? `还缺 ${shortage.shortageLines} 项（共 ${shortage.totalToBuyQty} 颗）` : '全部齐料'}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                {shortage.rows.map((r) => (
                  <div
                    key={r.lcscPart}
                    className={`rounded-2xl border p-3 flex items-center justify-between gap-2 ${
                      r.status === 'ok' ? 'bg-white border-slate-200 opacity-70' : 'bg-amber-50/40 border-amber-200'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-sm font-bold text-blue-700">{r.lcscPart}</span>
                        {r.location && (
                          <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px]">
                            {r.location}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-700 truncate">{r.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        已有 {r.inStock} / 需求 {r.required}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      {r.status === 'ok' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                          <CheckCircle2 size={14} /> 齐料
                        </span>
                      ) : (
                        <div>
                          <div className="text-[10px] text-rose-600">需购</div>
                          <div className="font-mono text-lg font-bold text-rose-600 leading-none">{r.toBuy}</div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500 space-y-1">
              <div className="font-semibold text-slate-700">PC 端尚未同步工程 BOM</div>
              <div>请在电脑端「物料仓库 → 工程缺料核对」点击「同步当前工程 BOM」或导入 CSV。</div>
            </div>
          )
        )}
      </main>

      {/* Fixed Bottom 3-Tab Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-slate-200 grid grid-cols-3 max-w-lg mx-auto">
        {([
          ['scan', '扫码', ScanLine],
          ['stock', '库存', Package],
          ['shortage', `缺料${shortage && shortage.shortageLines > 0 ? `(${shortage.shortageLines})` : ''}`, ClipboardList],
        ] as const).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`py-2.5 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${
              tab === key ? 'text-blue-600' : 'text-slate-500'
            }`}
          >
            <Icon size={20} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

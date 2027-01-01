import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Flashlight,
  FlashlightOff,
  Image as ImageIcon,
  Lock,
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
  X,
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

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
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

function playScanBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1480;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.08);
    window.setTimeout(() => { void ctx.close(); }, 180);
  } catch {}
}

function decodeQrFromImageData(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  inversion: 'dontInvert' | 'attemptBoth' = 'attemptBoth'
): string | null {
  try {
    const imgData = ctx.getImageData(0, 0, w, h);
    const hit = jsQR(imgData.data, w, h, { inversionAttempts: inversion });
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
    const res = decodeQrFromImageData(ctx, w, h, 'attemptBoth');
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
  const [httpsPort, setHttpsPort] = useState<number | null>(null);

  const [tab, setTab] = useState<MobileTab>('scan');
  const [action, setAction] = useState<ScanAction>('in');
  const [autoSubmit, setAutoSubmit] = useState<boolean>(false);
  const [snapshot, setSnapshot] = useState<SnapshotData | null>(null);
  const [query, setQuery] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const [manualText, setManualText] = useState('');
  const [busy, setBusy] = useState(false);
  const [brokenImgCodes, setBrokenImgCodes] = useState<Record<string, boolean>>({});

  // Bottom-sheet confirmation state
  const [pending, setPending] = useState<{
    parsed: ParsedLcscQr;
    qty: string;
    location: string;
    duplicateMsg?: string;
  } | null>(null);

  // Live continuous scanner state
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraPausedByUser, setCameraPausedByUser] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [scanFlash, setScanFlash] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const timerRef = useRef<number | null>(null);
  const decodingRef = useRef(false);
  const frameCountRef = useRef(0);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const detectorRef = useRef<BarcodeDetectorLike | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const pendingOpenRef = useRef(false);
  const autoSubmitRef = useRef(autoSubmit);
  const actionRef = useRef(action);
  const snapshotRef = useRef(snapshot);

  pendingOpenRef.current = Boolean(pending);
  autoSubmitRef.current = autoSubmit;
  actionRef.current = action;
  snapshotRef.current = snapshot;

  const canLiveCamera =
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    Boolean(navigator.mediaDevices?.getUserMedia);

  const authHeaders = useMemo<Record<string, string>>(
    () => (token ? ({ 'x-warehouse-token': token } as Record<string, string>) : {}),
    [token]
  );

  const showToast = useCallback((kind: 'ok' | 'err' | 'warn', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 2800);
  }, []);

  const verifyAndConnect = useCallback(async (tok: string) => {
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
  }, []);

  useEffect(() => {
    void verifyAndConnect(token);
  }, []);

  // Discover companion HTTPS port when opened on plain HTTP LAN
  useEffect(() => {
    if (canLiveCamera) return;
    fetch('/api/warehouse/https-info')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.httpsEnabled && typeof d.httpsPort === 'number') setHttpsPort(d.httpsPort);
      })
      .catch(() => {});
  }, [canLiveCamera]);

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
  }, [authed, token, showToast]);

  const submitScan = useCallback(
    async (
      parsed: ParsedLcscQr,
      qtyNum: number,
      location: string,
      forceDuplicate: boolean
    ) => {
      setBusy(true);
      const act = actionRef.current;
      try {
        const r = await fetch(`/api/warehouse/scan?token=${encodeURIComponent(token)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            rawQr: parsed.rawText,
            lcscPart: parsed.lcscPart,
            mpn: parsed.mpn || undefined,
            name: parsed.name || undefined,
            package: parsed.package || undefined,
            manufacturer: parsed.manufacturer || undefined,
            orderNo: parsed.orderNo || undefined,
            batchNo: parsed.batchNo || undefined,
            action: act,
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
          showToast('warn', '24 小时内重复扫码，请确认');
          return;
        }
        if (!r.ok || !d.ok) {
          showToast('err', d.error || '提交失败');
          return;
        }
        if (d.snapshot) setSnapshot(d.snapshot);
        setPending(null);
        setManualText('');
        const actText = act === 'in' ? '入库' : act === 'out' ? '出库' : '盘点';
        showToast('ok', `已${actText} ${d.item.lcscPart} → 库存 ${d.item.quantity}`);
      } catch {
        showToast('err', '网络断开，请检查 Wi-Fi');
      } finally {
        setBusy(false);
      }
    },
    [authHeaders, showToast, token]
  );

  const handleParsedText = useCallback(
    async (rawText: string) => {
      const parsed = parseLcscQrPayload(rawText);
      if (!parsed) {
        showToast('err', '未识别到有效立创 C 码');
        return;
      }
      setScanFlash(true);
      window.setTimeout(() => setScanFlash(false), 380);
      playScanBeep();
      if (navigator.vibrate) navigator.vibrate(40);

      const existing = snapshotRef.current?.items.find((it) => it.lcscPart === parsed.lcscPart);
      const defaultLocation = existing?.location || parsed.location || '';
      if (autoSubmitRef.current && actionRef.current !== 'set') {
        await submitScan(parsed, parsed.qty ?? 1, defaultLocation, false);
        return;
      }
      setPending({
        parsed,
        qty: String(parsed.qty ?? (actionRef.current === 'set' ? (existing?.quantity ?? 0) : 1)),
        location: defaultLocation,
      });
    },
    [showToast, submitScan]
  );

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    trackRef.current = null;
    setTorchSupported(false);
    setTorchOn(false);
    setCameraOn(false);
  }, []);

  const startLiveCamera = useCallback(async () => {
    if (!canLiveCamera) return;
    stopCamera();
    setCameraError('');

    // Prepare native hardware-accelerated BarcodeDetector when available
    if (!detectorRef.current && 'BarcodeDetector' in window) {
      const BD = (window as unknown as { BarcodeDetector: new (opts: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
      try {
        detectorRef.current = new BD({ formats: ['qr_code', 'code_128'] });
      } catch {
        try {
          detectorRef.current = new BD({ formats: ['qr_code'] });
        } catch {
          detectorRef.current = null;
        }
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0] || null;
      trackRef.current = track;

      // Enable continuous autofocus & detect torch support when exposed
      if (track && typeof track.getCapabilities === 'function') {
        try {
          const caps = track.getCapabilities() as { torch?: boolean; focusMode?: string[] };
          if (caps.torch) setTorchSupported(true);
          if (caps.focusMode?.includes('continuous') && typeof track.applyConstraints === 'function') {
            void track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] });
          }
        } catch {}
      }

      setCameraOn(true);
      setCameraPausedByUser(false);

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const attachAndRun = () => {
        const v = videoRef.current;
        if (!v || !streamRef.current) return;
        v.srcObject = stream;
        void v.play().catch(() => {});

        timerRef.current = window.setInterval(async () => {
          if (decodingRef.current || pendingOpenRef.current) return;
          const video = videoRef.current;
          if (!video || !streamRef.current || video.readyState < 2 || video.videoWidth === 0) return;

          decodingRef.current = true;
          try {
            let hit: string | null = null;
            const fc = frameCountRef.current++;

            // 1. Hardware-accelerated native BarcodeDetector first
            if (detectorRef.current) {
              try {
                const results = await detectorRef.current.detect(video);
                const raw = results.find((x) => x.rawValue)?.rawValue;
                if (raw) hit = raw;
              } catch {}
            }

            // 2. Fast jsQR fallback: alternate 60% center ROI (tiny LCSC QR) & full frame
            if (!hit && ctx) {
              const vw = video.videoWidth;
              const vh = video.videoHeight;
              const useRoi = fc % 2 === 0;
              const inversion = fc % 4 === 3 ? 'attemptBoth' : 'dontInvert';

              if (useRoi) {
                const side = Math.min(vw, vh) * 0.65;
                const sx = (vw - side) / 2;
                const sy = (vh - side) / 2;
                const dw = Math.min(540, Math.round(side));
                canvas.width = dw;
                canvas.height = dw;
                ctx.drawImage(video, sx, sy, side, side, 0, 0, dw, dw);
                hit = decodeQrFromImageData(ctx, dw, dw, inversion);
              } else {
                const dw = Math.min(720, vw);
                const dh = Math.round((vh * dw) / vw);
                canvas.width = dw;
                canvas.height = dh;
                ctx.drawImage(video, 0, 0, dw, dh);
                hit = decodeQrFromImageData(ctx, dw, dh, inversion);
              }
            }

            if (hit) {
              const now = Date.now();
              const cooldown = autoSubmitRef.current ? 1800 : 1200;
              if (hit !== lastScanRef.current.code || now - lastScanRef.current.at > cooldown) {
                lastScanRef.current = { code: hit, at: now };
                await handleParsedText(hit);
              }
            }
          } finally {
            decodingRef.current = false;
          }
        }, 100);
      };

      window.setTimeout(attachAndRun, 60);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setCameraError(
        msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('permission')
          ? '未授予摄像头权限，请在浏览器地址栏允许摄像头后重试'
          : '无法打开后置摄像头，请确认未被其他应用占用'
      );
      setCameraOn(false);
    }
  }, [canLiveCamera, handleParsedText, stopCamera]);

  // Auto-start camera when entering the scan tab on a secure context
  useEffect(() => {
    if (authed && tab === 'scan' && canLiveCamera && !cameraPausedByUser) {
      void startLiveCamera();
    } else if (tab !== 'scan') {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [authed, tab, canLiveCamera, cameraPausedByUser, startLiveCamera, stopCamera]);

  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track || !torchSupported || typeof track.applyConstraints !== 'function') return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      showToast('warn', '当前设备不支持开启闪光灯');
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
        showToast('err', '图片中未识别出二维码');
        return;
      }
      await handleParsedText(text);
    } catch {
      showToast('err', '图片解析失败');
    } finally {
      setBusy(false);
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
        (it.category || '').toLowerCase().includes(q) ||
        (it.value || '').toLowerCase().includes(q) ||
        (it.description || '').toLowerCase().includes(q) ||
        it.location.toLowerCase().includes(q)
      );
    });
  }, [snapshot?.items, query]);

  const httpsSwitchUrl = useMemo(() => {
    if (!httpsPort) return '';
    return `https://${window.location.hostname}:${httpsPort}/mobile${window.location.search}`;
  }, [httpsPort]);

  if (checkingAuth) {
    return (
      <div className="mobile-app-shell bg-slate-50 flex items-center justify-center text-sm text-slate-500 px-6">
        正在连接 PC 物料仓库…
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="mobile-app-shell bg-slate-50 flex items-center justify-center p-5">
        <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 p-6 space-y-4 shadow-sm">
          <div className="text-center space-y-1.5">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-slate-900 text-white flex items-center justify-center">
              <ScanLine size={24} />
            </div>
            <h1 className="text-lg font-bold text-slate-900 pt-1">物料仓库 · 手机扫码版</h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              扫描 PC 端「物料仓库」二维码自动配对，或手动输入 6 位配对码。
            </p>
          </div>
          <input
            type="text"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value.toUpperCase())}
            placeholder="输入 6 位配对码"
            autoCapitalize="characters"
            autoCorrect="off"
            className="w-full min-h-[48px] px-4 py-3 text-center text-lg font-mono tracking-widest rounded-xl border border-slate-300"
          />
          <button
            type="button"
            onClick={() => {
              const t = tokenInput.trim().toUpperCase();
              setToken(t);
              void verifyAndConnect(t);
            }}
            className="w-full min-h-[48px] rounded-xl bg-slate-900 text-white text-base font-semibold active:scale-[0.99]"
          >
            连接 PC 物料仓库
          </button>
        </div>
      </div>
    );
  }

  const shortage = snapshot?.shortage;

  return (
    <div className="mobile-app-shell w-full max-w-md mx-auto bg-slate-50 flex flex-col">
      {/* Compact Sticky Top Bar with Safe-Area Top Inset */}
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-slate-200 px-3.5 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-sm font-bold text-slate-900 leading-tight truncate">物料仓库 · 扫码</h1>
          <div className="text-[11px] text-slate-500 leading-tight mt-0.5 tabular-nums">
            在库 {snapshot?.totalParts ?? 0} 种 / {snapshot?.totalUnits ?? 0} 颗
          </div>
        </div>
        <span
          className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium ${
            sseOk ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70' : 'bg-amber-50 text-amber-700 border border-amber-200/70'
          }`}
        >
          {sseOk ? <Wifi size={12} /> : <WifiOff size={12} />}
          {sseOk ? (pcOnline > 0 ? '已联动 PC' : '实时在线') : '重连中'}
        </span>
      </header>

      {/* Toast */}
      {toast && (
        <div
          className={`fixed top-[max(3.75rem,calc(env(safe-area-inset-top)+3.25rem))] left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full text-xs font-semibold shadow-lg max-w-[92vw] text-center pointer-events-none ${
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

      {/* Main Scrollable Content */}
      <main className="flex-1 px-3 pt-2.5 pb-[calc(env(safe-area-inset-bottom)+5.25rem)] space-y-2.5">
        {tab === 'scan' && (
          <>
            {/* Mode Switch */}
            <div className="grid grid-cols-3 gap-1.5 bg-white p-1 rounded-2xl border border-slate-200 shadow-xs">
              {([
                ['in', '+ 入库', 'bg-emerald-600 text-white shadow-xs'],
                ['out', '- 领料', 'bg-amber-600 text-white shadow-xs'],
                ['set', '= 盘点', 'bg-slate-900 text-white shadow-xs'],
              ] as const).map(([key, label, activeCls]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setAction(key)}
                  className={`min-h-[44px] rounded-xl text-sm font-bold transition-colors ${
                    action === key ? activeCls : 'text-slate-600 bg-slate-50 active:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Hero Live Continuous QR Scanner Viewfinder */}
            {canLiveCamera ? (
              <div
                className={`relative rounded-2xl overflow-hidden bg-slate-950 h-[44dvh] min-h-[240px] max-h-[340px] border-2 transition-colors shadow-sm ${
                  scanFlash ? 'border-emerald-400' : 'border-slate-800'
                }`}
              >
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={`w-full h-full object-cover ${cameraOn ? 'opacity-100' : 'opacity-20'}`}
                />

                {/* Top Status Pill */}
                <div className="absolute top-3 left-0 right-0 flex justify-center pointer-events-none">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold backdrop-blur-md ${
                      pending
                        ? 'bg-amber-500/90 text-white'
                        : cameraOn
                          ? 'bg-slate-900/75 text-emerald-300 border border-emerald-400/30'
                          : 'bg-slate-900/80 text-slate-200'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        pending ? 'bg-white' : cameraOn ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'
                      }`}
                    />
                    {pending ? '已暂停 · 请确认下方数量' : cameraOn ? '对准立创袋二维码 · 实时扫描中' : '摄像头已暂停'}
                  </span>
                </div>

                {/* Center Square Scan Frame with Corner Brackets & Laser Line */}
                {cameraOn && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="relative w-[min(56vw,210px)] h-[min(56vw,210px)]">
                      <span className="absolute top-0 left-0 w-6 h-6 border-t-4 border-l-4 border-emerald-400 rounded-tl-lg" />
                      <span className="absolute top-0 right-0 w-6 h-6 border-t-4 border-r-4 border-emerald-400 rounded-tr-lg" />
                      <span className="absolute bottom-0 left-0 w-6 h-6 border-b-4 border-l-4 border-emerald-400 rounded-bl-lg" />
                      <span className="absolute bottom-0 right-0 w-6 h-6 border-b-4 border-r-4 border-emerald-400 rounded-br-lg" />
                      {!pending && (
                        <div className="absolute inset-x-2 inset-y-2 overflow-hidden">
                          <div className="w-full h-0.5 bg-gradient-to-r from-transparent via-emerald-400 to-transparent mobile-scanline" />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Camera Error Overlay */}
                {!cameraOn && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center gap-3">
                    {cameraError ? (
                      <div className="text-xs text-rose-300 leading-relaxed">{cameraError}</div>
                    ) : (
                      <div className="text-xs text-slate-300">已暂停实时扫描</div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setCameraPausedByUser(false);
                        void startLiveCamera();
                      }}
                      className="min-h-[44px] px-5 rounded-xl bg-emerald-600 active:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-2"
                    >
                      <Video size={18} /> 开启实时扫码
                    </button>
                  </div>
                )}

                {/* Bottom Floating Controls */}
                {cameraOn && (
                  <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCameraPausedByUser(true);
                        stopCamera();
                      }}
                      className="min-h-[44px] px-3.5 rounded-xl bg-slate-900/75 backdrop-blur-md text-white text-xs font-semibold inline-flex items-center gap-1.5 border border-white/15 active:bg-slate-800"
                    >
                      <VideoOff size={16} /> 暂停
                    </button>
                    {torchSupported && (
                      <button
                        type="button"
                        onClick={() => void toggleTorch()}
                        className={`min-h-[44px] px-3.5 rounded-xl backdrop-blur-md text-xs font-semibold inline-flex items-center gap-1.5 border ${
                          torchOn
                            ? 'bg-amber-500/90 text-slate-950 border-amber-300'
                            : 'bg-slate-900/75 text-white border-white/15'
                        }`}
                      >
                        {torchOn ? <FlashlightOff size={16} /> : <Flashlight size={16} />}
                        {torchOn ? '关灯' : '补光'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* Plain HTTP LAN Guide -> One-tap jump to companion HTTPS port */
              <div className="bg-slate-900 text-white rounded-2xl p-5 space-y-3.5 shadow-sm">
                <div className="flex items-start gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
                    <Lock size={20} />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="text-sm font-bold leading-snug">需要 HTTPS 才能开启实时连扫</div>
                    <div className="text-xs text-slate-300 leading-relaxed">
                      手机浏览器禁止在 HTTP 局域网地址下直接打开摄像头。切换到本地 HTTPS 后即可免拍照连续扫描。
                    </div>
                  </div>
                </div>
                {httpsSwitchUrl ? (
                  <>
                    <a
                      href={httpsSwitchUrl}
                      className="w-full min-h-[48px] rounded-xl bg-emerald-500 active:bg-emerald-600 text-slate-950 text-sm font-bold flex items-center justify-center gap-2"
                    >
                      <Video size={18} /> 切换到 HTTPS 开启实时扫码
                    </a>
                    <div className="text-[11px] text-slate-400 text-center leading-relaxed">
                      首次打开若提示证书不受信任，点击「高级 → 继续访问」即可永久开启摄像头扫码。
                    </div>
                  </>
                ) : (
                  <div className="text-xs text-amber-300 leading-relaxed bg-amber-500/10 rounded-xl p-3 border border-amber-400/20">
                    当前服务未检测到 HTTPS 端口（默认 `3443`），请检查电脑端是否已启用 `HTTPS_PORT` 或直接用下方手动输入/相册选图。
                  </div>
                )}
              </div>
            )}

            {/* Rapid-fire toggle + demoted gallery fallback */}
            <div className="bg-white rounded-2xl border border-slate-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 min-h-[36px] flex-1">
                <input
                  type="checkbox"
                  checked={autoSubmit}
                  onChange={(e) => setAutoSubmit(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600 shrink-0"
                />
                <span>识码后直接入/出库（免点确认）</span>
              </label>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => void handlePhotoChange(e)}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => photoInputRef.current?.click()}
                className="shrink-0 min-h-[36px] px-2.5 rounded-lg text-[11px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1 disabled:opacity-50"
              >
                <ImageIcon size={14} /> 相册选图
              </button>
            </div>

            {/* Quick Paste / Manual Entry (16px font prevents iOS zoom) */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2">
              <div className="text-xs font-semibold text-slate-700">手动输入 C 码 / 扫码枪粘贴</div>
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
                  placeholder="例：C14663 100"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  className="flex-1 min-w-0 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-base font-mono"
                />
                <button
                  type="button"
                  onClick={() => void handleParsedText(manualText)}
                  className="min-h-[44px] px-4 rounded-xl bg-slate-900 active:bg-slate-800 text-white text-sm font-bold shrink-0"
                >
                  识别
                </button>
              </div>
            </div>

            {/* Recent 5 Logs */}
            {(snapshot?.logs || []).length > 0 && (
              <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-1.5">
                <div className="text-xs font-semibold text-slate-700">最近记录</div>
                <div className="divide-y divide-slate-100">
                  {(snapshot?.logs || []).slice(0, 5).map((l) => (
                    <div
                      key={l.id}
                      className={`py-2 flex items-center justify-between gap-2 text-xs ${l.reverted ? 'opacity-45 line-through' : ''}`}
                    >
                      <div className="min-w-0 truncate">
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
                          className="min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-slate-200 text-[11px] font-medium text-slate-600 active:bg-slate-100 shrink-0"
                        >
                          <RotateCcw size={12} /> 撤销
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
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜 C 码 / 电容 / LED / 型号 / 库位"
                className="w-full min-h-[46px] pl-10 pr-3 py-2.5 rounded-xl bg-white border border-slate-200 text-base"
              />
            </div>
            <div className="space-y-2">
              {filteredStock.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">暂无匹配物料</div>
              ) : (
                filteredStock.map((it) => (
                  <div
                    key={it.lcscPart}
                    className="bg-white rounded-2xl border border-slate-200 p-3 flex items-center justify-between gap-2.5"
                  >
                    {it.imageUrl && !brokenImgCodes[it.lcscPart] ? (
                      <img
                        src={it.imageUrl}
                        alt={it.name || it.mpn}
                        referrerPolicy="no-referrer"
                        onError={() => setBrokenImgCodes((prev) => ({ ...prev, [it.lcscPart]: true }))}
                        className="w-10 h-10 rounded-lg border border-slate-200 object-contain bg-white shrink-0"
                      />
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-sm font-bold text-blue-700">{it.lcscPart}</span>
                        {it.category && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/60 text-[10px] font-semibold">
                            {it.category}
                          </span>
                        )}
                        {it.location && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-[10px] text-slate-700">
                            {it.location}
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-medium text-slate-800 truncate">
                        {it.category ? (it.value || it.name || it.mpn) : (it.mpn || it.name)}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono truncate">
                        {[it.mpn !== (it.value || it.name) ? it.mpn : '', it.package].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleQuickStep(it, -1)}
                        className="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center active:bg-slate-200"
                        aria-label={`减少 ${it.lcscPart}`}
                      >
                        <Minus size={18} />
                      </button>
                      <span className="font-mono text-base font-bold min-w-[34px] text-center tabular-nums">{it.quantity}</span>
                      <button
                        type="button"
                        onClick={() => void handleQuickStep(it, 1)}
                        className="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center active:bg-slate-200"
                        aria-label={`增加 ${it.lcscPart}`}
                      >
                        <Plus size={18} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === 'shortage' &&
          (shortage ? (
            <div className="space-y-2.5">
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <strong className="text-slate-900 truncate">{snapshot?.activeBom?.projectName}</strong>
                  <span className="text-slate-500 shrink-0 tabular-nums">
                    {snapshot?.activeBom?.boards}+{snapshot?.activeBom?.spares} 套
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.round((shortage.readyLines / Math.max(1, shortage.totalLines)) * 100)}%` }}
                  />
                </div>
                <div className="flex justify-between text-[11px] text-slate-600 tabular-nums">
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
                      r.status === 'ok' ? 'bg-white border-slate-200 opacity-75' : 'bg-amber-50/50 border-amber-200'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-sm font-bold text-blue-700">{r.lcscPart}</span>
                        {r.location && (
                          <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px]">
                            {r.location}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-700 truncate">{r.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        已有 {r.inStock} / 需求 {r.required}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      {r.status === 'ok' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                          <CheckCircle2 size={15} /> 齐料
                        </span>
                      ) : (
                        <div>
                          <div className="text-[10px] text-rose-600">需购</div>
                          <div className="font-mono text-lg font-bold text-rose-600 leading-none tabular-nums">{r.toBuy}</div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500 space-y-1.5">
              <div className="font-semibold text-slate-700 text-sm">PC 端尚未同步工程 BOM</div>
              <div className="leading-relaxed">请在电脑端「物料仓库 → 工程缺料核对」点击「同步当前工程 BOM」或导入 CSV。</div>
            </div>
          ))}
      </main>

      {/* Bottom-Sheet Scan Confirmation Drawer */}
      {pending && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-slate-950/45 backdrop-blur-[2px]">
          <div className="w-full max-w-md bg-white rounded-t-3xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3.5 shadow-2xl border-t border-slate-200">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xl font-mono font-bold text-blue-700">{pending.parsed.lcscPart}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 tabular-nums shrink-0">
                    现存 {snapshot?.items.find((it) => it.lcscPart === pending.parsed.lcscPart)?.quantity ?? 0}
                  </span>
                </div>
                <div className="text-xs text-slate-600 truncate mt-0.5">
                  {pending.parsed.mpn || '未知型号'}
                  {pending.parsed.package ? ` · ${pending.parsed.package}` : ''}
                </div>
                {pending.parsed.orderNo && (
                  <div className="text-[11px] text-slate-400 font-mono truncate">单号：{pending.parsed.orderNo}</div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPending(null)}
                className="w-10 h-10 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center shrink-0"
                aria-label="关闭"
              >
                <X size={18} />
              </button>
            </div>

            {pending.duplicateMsg && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-1.5">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>{pending.duplicateMsg}</span>
              </div>
            )}

            {/* Quantity Stepper + Quick Chips */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-slate-600">数量</label>
                <div className="flex gap-1.5">
                  {[10, 50, 100].map((inc) => (
                    <button
                      key={inc}
                      type="button"
                      onClick={() =>
                        setPending((p) => (p ? { ...p, qty: String(Math.max(0, (Number(p.qty) || 0) + inc)) } : null))
                      }
                      className="min-h-[34px] px-2.5 rounded-lg bg-slate-100 active:bg-slate-200 text-xs font-mono font-bold text-slate-700"
                    >
                      +{inc}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPending((p) =>
                      p ? { ...p, qty: String(Math.max(action === 'set' ? 0 : 1, (Number(p.qty) || 1) - 1)) } : null
                    )
                  }
                  className="w-12 h-12 rounded-xl border border-slate-300 bg-slate-50 active:bg-slate-200 flex items-center justify-center shrink-0"
                >
                  <Minus size={20} />
                </button>
                <input
                  type="number"
                  inputMode="numeric"
                  min={action === 'set' ? 0 : 1}
                  value={pending.qty}
                  onChange={(e) => setPending((p) => (p ? { ...p, qty: e.target.value } : null))}
                  className="flex-1 min-w-0 min-h-[48px] px-3 rounded-xl border border-slate-300 font-mono text-xl font-bold text-center tabular-nums"
                />
                <button
                  type="button"
                  onClick={() =>
                    setPending((p) => (p ? { ...p, qty: String((Number(p.qty) || 0) + 1) } : null))
                  }
                  className="w-12 h-12 rounded-xl border border-slate-300 bg-slate-50 active:bg-slate-200 flex items-center justify-center shrink-0"
                >
                  <Plus size={20} />
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">料盒位（可选）</label>
              <input
                type="text"
                value={pending.location}
                onChange={(e) => setPending((p) => (p ? { ...p, location: e.target.value } : null))}
                placeholder="如 A-03"
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 font-mono text-base"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setPending(null)}
                className="min-h-[48px] rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 active:bg-slate-100"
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
                className={`min-h-[48px] rounded-xl text-white text-sm font-bold disabled:opacity-60 ${
                  pending.duplicateMsg ? 'bg-amber-600 active:bg-amber-700' : action === 'out' ? 'bg-amber-600 active:bg-amber-700' : 'bg-emerald-600 active:bg-emerald-700'
                }`}
              >
                {pending.duplicateMsg ? '仍要入库' : action === 'in' ? '确认入库' : action === 'out' ? '确认出库' : '确认盘点'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fixed Bottom 3-Tab Bar with Safe-Area Bottom Inset */}
      <nav className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 grid grid-cols-3 max-w-md mx-auto pb-[max(0.4rem,env(safe-area-inset-bottom))]">
        {([
          ['scan', '扫码', ScanLine],
          ['stock', '库存', Package],
          ['shortage', `缺料${shortage && shortage.shortageLines > 0 ? `(${shortage.shortageLines})` : ''}`, ClipboardList],
        ] as const).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`min-h-[56px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
              tab === key ? 'text-emerald-700' : 'text-slate-500 active:text-slate-800'
            }`}
          >
            <Icon size={21} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

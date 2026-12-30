import React, { useEffect, useState } from 'react';
import {
  QrCode,
  Search,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  ArrowRightLeft,
  ShieldCheck,
  LogOut,
  PackageCheck,
  Sparkles,
  KeyRound,
  Cpu,
} from 'lucide-react';
import type { EdaProject } from '../types/eda';
import type {
  BomComparisonReport,
  LcscAuthStatus,
  LcscMallCandidate,
  SchematicReplacementPlan,
} from '../lib/lcscMallService';

interface Props {
  project: EdaProject | null;
  quoteSeedTrigger?: number;
  onUpdateProject: (next: EdaProject) => void;
  onNotify: (msg: string) => void;
}

interface OAuthQuoteRow {
  productCode: string;
  quantity?: number;
  model?: string;
  package?: string;
  url?: string | null;
  minimum?: number | null;
  multiple?: number | null;
  orderQuantity?: number;
  stock?: string | null;
  price?: number | null;
  tierStart?: number | null;
  tierEnd?: number | null;
  subtotal?: number | null;
  error?: string;
}

const SOURCE_LABELS: Record<LcscMallCandidate['source'], string> = {
  lcsc_mall_session: '立创商城实时',
  live_lceda_client: 'EDA客户端库',
  local_catalog: '已验证常用库',
};

export default function LcscMallView({ project, quoteSeedTrigger, onUpdateProject, onNotify }: Props) {
  const [auth, setAuth] = useState<LcscAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [oauthConnected, setOauthConnected] = useState(false);
  const [oauthPending, setOauthPending] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthQuotes, setOauthQuotes] = useState<Record<string, OAuthQuoteRow>>({});
  const [showCookiePanel, setShowCookiePanel] = useState(false);
  const [cookieInput, setCookieInput] = useState('');
  const [accountLabel, setAccountLabel] = useState('');
  const [loginGuide, setLoginGuide] = useState<string[]>([]);

  // Main mode: 'bom' (compare active schematic BOM) | 'search' (free LCSC Mall search) | 'quote' (purchase list & MOQ/price calculator)
  const [viewMode, setViewMode] = useState<'bom' | 'search' | 'quote'>('bom');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchModeLabel, setSearchModeLabel] = useState('');
  const [mallNotice, setMallNotice] = useState('');
  const [searchResults, setSearchResults] = useState<LcscMallCandidate[]>([]);

  // Purchase List / Quote Calculator state (consolidated from legacy lcsc-workbench.js)
  const QUOTE_STORE_KEY = 'lcsc-quote-items.v1';
  const [quoteText, setQuoteText] = useState<string>(() => {
    try { return sessionStorage.getItem('lcsc-quote-items.v1') || ''; } catch { return ''; }
  });
  const [quoteItems, setQuoteItems] = useState<Array<{ productCode: string; quantity: number }>>([]);
  const [quoteRows, setQuoteRows] = useState<OAuthQuoteRow[]>([]);
  const [quoteQueriedAt, setQuoteQueriedAt] = useState<string | null>(null);
  const [quoteEditing, setQuoteEditing] = useState<boolean>(true);
  const [quoteBusy, setQuoteBusy] = useState<boolean>(false);

  // BOM Comparison state
  const [bomBusy, setBomBusy] = useState(false);
  const [bomReport, setBomReport] = useState<BomComparisonReport | null>(null);

  // Replacement Preview & Apply state
  const [targetDesignator, setTargetDesignator] = useState('');
  const [selectedCandidate, setSelectedCandidate] = useState<LcscMallCandidate | null>(null);
  const [replacePlan, setReplacePlan] = useState<SchematicReplacementPlan | null>(null);
  const [replaceBusy, setReplaceBusy] = useState(false);
  const [confirmLiveWrite, setConfirmLiveWrite] = useState(false);
  const [error, setError] = useState('');

  const loadOauthStatus = async () => {
    try {
      const r = await fetch('/api/lcsc/status', { credentials: 'same-origin' });
      if (!r.ok) return;
      const d = await r.json();
      setOauthConnected(Boolean(d.connected));
      setOauthPending(Boolean(d.pending));
      setOauthError(typeof d.error === 'string' && d.error ? d.error : null);
    } catch {
      // ignore transient network failure
    }
  };

  const loadAuthStatus = async () => {
    setAuthLoading(true);
    try {
      const [v1Res] = await Promise.all([
        fetch('/api/v1/lcsc/auth/status'),
        loadOauthStatus(),
      ]);
      const d = await v1Res.json();
      if (d?.ok && d.status) setAuth(d.status);
    } catch {
      setError('无法连接后端获取立创商城登录状态');
    } finally {
      setAuthLoading(false);
    }
  };

  useEffect(() => {
    void loadAuthStatus();
    void runSearch('');
  }, []);

  useEffect(() => {
    if (!quoteSeedTrigger) return;
    try {
      const saved = sessionStorage.getItem('lcsc-quote-items.v1') || '';
      if (saved.trim()) {
        setQuoteText(saved);
        setQuoteEditing(true);
        setViewMode('quote');
      }
    } catch {
      // ignore storage error
    }
  }, [quoteSeedTrigger]);

  useEffect(() => {
    if (!oauthPending) return;
    const timer = window.setInterval(() => {
      void loadOauthStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [oauthPending]);

  useEffect(() => {
    if (project?.schematic?.components?.length && !targetDesignator) {
      setTargetDesignator(project.schematic.components[0].designator);
    }
  }, [project?.id]);

  const handleOauthDisconnect = async () => {
    setOauthBusy(true);
    setError('');
    try {
      await fetch('/api/lcsc/disconnect', { method: 'POST', credentials: 'same-origin' });
      setOauthConnected(false);
      setOauthPending(false);
      setOauthError(null);
      setOauthQuotes({});
      onNotify('已断开立创官方 OAuth 授权');
    } catch {
      setError('断开立创官方 OAuth 授权失败');
    } finally {
      setOauthBusy(false);
    }
  };

  const handleFetchOauthQuotes = async (explicitCodes?: string[]) => {
    if (!oauthConnected) {
      setError('请先点击「立创官方扫码登录 (OAuth) ↗」完成授权。');
      return;
    }
    const collected = new Set<string>();
    const addCode = (code?: string | null) => {
      const norm = String(code || '').trim().toUpperCase();
      if (/^C[1-9]\d{0,14}$/.test(norm)) collected.add(norm);
    };
    if (explicitCodes?.length) {
      explicitCodes.forEach(addCode);
    } else if (viewMode === 'bom') {
      if (bomReport) {
        for (const row of bomReport.rows) {
          addCode(row.currentLcscPart);
          row.candidates.forEach((c) => addCode(c.lcscPart));
        }
      } else if (project) {
        project.schematic.components.forEach((c) => addCode(c.lcscPart));
      }
    } else {
      searchResults.forEach((c) => addCode(c.lcscPart));
    }

    const codes = Array.from(collected).slice(0, 100);
    if (!codes.length) {
      setError('当前列表中没有可查询的立创 C 码料号。');
      return;
    }

    setOauthBusy(true);
    setError('');
    try {
      const r = await fetch('/api/lcsc/query', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: codes.map((productCode) => ({ productCode, quantity: 10 })),
        }),
      });
      const d = await r.json();
      if (!r.ok) {
        if (r.status === 401) setOauthConnected(false);
        throw Error(d?.error || `查询失败 (HTTP ${r.status})`);
      }
      const nextQuotes: Record<string, OAuthQuoteRow> = { ...oauthQuotes };
      let okCount = 0;
      for (const row of (d?.rows || []) as OAuthQuoteRow[]) {
        if (row?.productCode) {
          nextQuotes[row.productCode.toUpperCase()] = row;
          if (!row.error) okCount++;
        }
      }
      setOauthQuotes(nextQuotes);
      onNotify(`已拉取 ${okCount}/${codes.length} 条立创官方实时库存与阶梯价`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '拉取立创官方实时库存与阶梯价失败');
    } finally {
      setOauthBusy(false);
    }
  };

  const handleOpenQrLogin = async () => {
    setError('');
    try {
      const r = await fetch('/api/v1/lcsc/auth/open-login', { method: 'POST' });
      const d = await r.json();
      if (d?.instructions) setLoginGuide(d.instructions);
      setShowCookiePanel(true);
      onNotify(
        d?.launched
          ? '已在浏览器打开立创商城扫码登录页，请使用微信或立创 App 扫码'
          : `请手动打开立创商城登录页：${d?.url || 'https://passport.szlcsc.com/login'}`
      );
    } catch {
      setError('打开立创商城扫码登录页失败，请点击右上角直达链接打开。');
    }
  };

  const handleSaveSession = async () => {
    if (!cookieInput.trim()) {
      setError('请先粘贴立创商城扫码登录后的浏览器 Cookie');
      return;
    }
    setAuthLoading(true);
    setError('');
    try {
      const r = await fetch('/api/v1/lcsc/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cookieHeader: cookieInput.trim(),
          accountLabel: accountLabel.trim() || undefined,
          source: 'qr_browser',
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        setError(d.error || '保存会话失败');
      } else {
        setAuth(d.status);
        setCookieInput('');
        setShowCookiePanel(false);
        onNotify(d.probeNote || '立创商城登录会话已保存');
      }
    } catch {
      setError('网络请求异常，保存会话失败');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    setAuthLoading(true);
    try {
      const r = await fetch('/api/v1/lcsc/auth/logout', { method: 'POST' });
      const d = await r.json();
      if (d?.status) setAuth(d.status);
      onNotify('已清除本机立创商城登录会话');
    } finally {
      setAuthLoading(false);
    }
  };

  const runSearch = async (q: string) => {
    setSearchBusy(true);
    setError('');
    setMallNotice('');
    try {
      const targetComp = project?.schematic?.components?.find(
        (c) => c.designator.toUpperCase() === targetDesignator.toUpperCase()
      );
      const r = await fetch('/api/v1/lcsc/mall/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q.trim(),
          targetFootprint: targetComp?.footprint,
          limit: 12,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw Error(d.error || '搜料失败');
      setSearchResults(d.candidates || []);
      setSearchModeLabel(d.authMode || '');
      if (d.mallNotice) setMallNotice(d.mallNotice);
    } catch (e) {
      setError(e instanceof Error ? e.message : '立创商城搜料失败');
    } finally {
      setSearchBusy(false);
    }
  };

  const handleCompareBom = async () => {
    if (!project) {
      setError('当前尚无活动工程，请先在「协同工作台」采集实时工程或导入 .epro / 网表文件。');
      return;
    }
    setBomBusy(true);
    setError('');
    setMallNotice('');
    try {
      const r = await fetch('/api/v1/lcsc/compare-bom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, limit: 25 }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw Error(d.error || 'BOM 比对失败');
      setBomReport(d.report);
      if (d.report?.mallNotice) setMallNotice(d.report.mallNotice);
      onNotify(`已完成 ${d.report.summary.comparedComponents} 颗器件的立创物料比对`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'BOM 比对失败');
    } finally {
      setBomBusy(false);
    }
  };

  const handlePreviewReplacement = async (designator: string, candidate: LcscMallCandidate) => {
    if (!project) {
      setError('当前无活动工程，无法预览替换。');
      return;
    }
    setTargetDesignator(designator);
    setSelectedCandidate(candidate);
    setConfirmLiveWrite(false);
    setReplaceBusy(true);
    setError('');
    try {
      const r = await fetch('/api/v1/lcsc/replace-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, designator, candidate }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw Error(d.error || '替换预览失败');
      setReplacePlan(d.plan);
    } catch (e) {
      setError(e instanceof Error ? e.message : '生成替换预览失败');
    } finally {
      setReplaceBusy(false);
    }
  };

  const parseQuoteInput = (rawText: string): Array<{ productCode: string; quantity: number }> => {
    const text = rawText.trim();
    if (!text) throw Error('请先填写立创 C 码和补购数量。');
    let rows: Array<{ productCode?: unknown; quantity?: unknown }>;
    if (/^[{[]/.test(text)) {
      let data: unknown;
      try { data = JSON.parse(text); } catch { throw Error('请粘贴完整的 JSON 清单。'); }
      const list = Array.isArray(data) ? data : (data as { quoteItems?: unknown })?.quoteItems;
      if (!Array.isArray(list)) throw Error('JSON 需为数组或包含 quoteItems 字段。');
      rows = list as Array<{ productCode?: unknown; quantity?: unknown }>;
    } else {
      rows = text.split(/\r?\n/).filter((s) => s.trim()).map((line) => {
        const cells = line.trim().split(/[\s,，;；]+/);
        return { productCode: cells[0], quantity: cells.length === 2 ? Number(cells[1]) : NaN };
      });
    }
    const grouped = new Map<string, number>();
    if (!rows.length || rows.length > 100) throw Error('请提供 1 至 100 行有效的料号和数量。');
    rows.forEach((row, i) => {
      const code = String(row?.productCode ?? '').toUpperCase().trim();
      const qty = Number(row?.quantity);
      if (!/^C[1-9]\d{0,14}$/.test(code) || !Number.isSafeInteger(qty) || qty < 1 || (grouped.get(code) || 0) + qty > 999999999) {
        throw Error(`第 ${i + 1} 行需要有效的 C 码和正整数数量。`);
      }
      grouped.set(code, (grouped.get(code) || 0) + qty);
    });
    return Array.from(grouped, ([productCode, quantity]) => ({ productCode, quantity }));
  };

  const handleImportBomToQuote = () => {
    if (!project?.schematic?.components?.length) {
      setError('当前无活动工程，无法导入 BOM。');
      return;
    }
    const grouped = new Map<string, number>();
    for (const c of project.schematic.components) {
      const code = String(c.lcscPart || '').trim().toUpperCase();
      if (/^C[1-9]\d{0,14}$/.test(code)) {
        grouped.set(code, (grouped.get(code) || 0) + 1);
      }
    }
    if (!grouped.size) {
      setError('当前工程原理图器件中未找到有效的立创 C 码料号。');
      return;
    }
    const entries = Array.from(grouped, ([productCode, quantity]) => ({ productCode, quantity })).slice(0, 100);
    const formatted = entries.map((r) => `${r.productCode} ${r.quantity}`).join('\n');
    setQuoteText(formatted);
    setQuoteItems(entries);
    setQuoteRows([]);
    setQuoteQueriedAt(null);
    setQuoteEditing(false);
    setError('');
    try { sessionStorage.setItem(QUOTE_STORE_KEY, formatted); } catch {}
    onNotify(`已从当前工程 BOM 汇总导入 ${entries.length} 种立创料号`);
  };

  const handlePreviewQuoteList = (): Array<{ productCode: string; quantity: number }> | null => {
    try {
      const parsed = parseQuoteInput(quoteText);
      const normalized = parsed.map((r) => `${r.productCode} ${r.quantity}`).join('\n');
      setQuoteText(normalized);
      setQuoteItems(parsed);
      setQuoteEditing(false);
      setError('');
      try { sessionStorage.setItem(QUOTE_STORE_KEY, normalized); } catch {}
      return parsed;
    } catch (e) {
      setError(e instanceof Error ? e.message : '清单格式校验失败');
      return null;
    }
  };

  const handleQueryQuoteList = async () => {
    const list = quoteEditing ? handlePreviewQuoteList() : (quoteItems.length ? quoteItems : handlePreviewQuoteList());
    if (!list?.length) return;
    if (!oauthConnected) {
      setError('请先点击顶部「立创官方扫码登录 (OAuth) ↗」完成授权，再查询实时价格和库存。');
      return;
    }
    setQuoteBusy(true);
    setError('');
    try {
      const r = await fetch('/api/lcsc/query', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: list }),
      });
      const d = await r.json();
      if (!r.ok) {
        if (r.status === 401) setOauthConnected(false);
        throw Error(d?.error || `查询失败 (HTTP ${r.status})`);
      }
      const rows = (d?.rows || []) as OAuthQuoteRow[];
      setQuoteRows(rows);
      setQuoteQueriedAt(d?.queriedAt || new Date().toISOString());
      setOauthQuotes((prev) => {
        const next = { ...prev };
        for (const row of rows) {
          if (row?.productCode) next[row.productCode.toUpperCase()] = row;
        }
        return next;
      });
      onNotify(`已完成 ${rows.length} 种物料的实时查价与库存核验`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '查询价格和库存失败');
    } finally {
      setQuoteBusy(false);
    }
  };

  const handleApplyReplacement = async (writeToEditor: boolean) => {
    if (!project || !replacePlan || !selectedCandidate) return;
    if (writeToEditor && !confirmLiveWrite) {
      setError('请先勾选下方的确认复选框，再执行写入嘉立创EDA实时画布。');
      return;
    }
    setReplaceBusy(true);
    setError('');
    try {
      const r = await fetch('/api/v1/lcsc/replace-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project,
          designator: replacePlan.designator,
          candidate: selectedCandidate,
          writeToEditor,
          confirmed: writeToEditor ? confirmLiveWrite : false,
          sessionId: project.capture?.sessionId,
        }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw Error(d.error || '替换失败');
      if (d.updatedProject) {
        onUpdateProject(d.updatedProject);
      }
      if (writeToEditor) {
        const edOk = d.editorResult?.ok;
        onNotify(
          edOk
            ? `已将 ${replacePlan.designator} 替换为 ${replacePlan.after.lcscPart} 并写入嘉立创EDA原理图`
            : `本地工程已更新，但画布写入返回提示：${d.editorResult?.error || '请确认活动原理图页已打开'}`
        );
      } else {
        onNotify(`已将工作台工程中 ${replacePlan.designator} 替换为 ${replacePlan.after.lcscPart}`);
      }
      setConfirmLiveWrite(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '执行替换失败');
    } finally {
      setReplaceBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 gap-3">
      {/* ==================== STEP 1: LCSC MALL QR LOGIN BAR ==================== */}
      <section className="bg-white border border-slate-200 rounded-xl p-3.5 shrink-0 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
              <QrCode size={17} className="text-blue-600" />
              立创商城扫码登录与物料选型
            </div>
            <span
              className={
                'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border ' +
                (oauthConnected
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : oauthPending
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : auth?.loggedIn
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200')
              }
            >
              {oauthConnected || auth?.loggedIn ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
              {oauthConnected
                ? '官方 OAuth 已授权'
                : oauthPending
                  ? '等待扫码授权…'
                  : auth?.loggedIn
                    ? `Cookie 会话已保存 · ${auth.accountLabel}`
                    : '商城未扫码登录'}
            </span>
            <span
              className={
                'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border ' +
                (auth?.editorConnected
                  ? 'bg-blue-50 text-blue-700 border-blue-200'
                  : 'bg-slate-50 text-slate-600 border-slate-200')
              }
            >
              <Cpu size={12} />
              {auth?.editorConnected ? '嘉立创EDA客户端库已连通' : 'EDA客户端未连接'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!oauthConnected ? (
              <form
                action="/api/lcsc/connect"
                method="post"
                target="_blank"
                rel="noopener"
                onSubmit={() => {
                  setOauthPending(true);
                  setOauthError(null);
                  onNotify('已打开立创官方 OAuth 扫码登录窗口，授权完成后本页会自动更新状态');
                }}
              >
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
                >
                  <QrCode size={14} /> 立创官方扫码登录 (OAuth) ↗
                </button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  disabled={oauthBusy}
                  onClick={() => void handleFetchOauthQuotes()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  <PackageCheck size={14} />
                  {oauthBusy ? '拉取实时报价中…' : '拉取官方实时库存与阶梯价'}
                </button>
                <button
                  type="button"
                  disabled={oauthBusy}
                  onClick={() => void handleOauthDisconnect()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 text-xs text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                >
                  <LogOut size={12} /> 断开官方授权
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleOpenQrLogin()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
            >
              <ExternalLink size={13} /> 网页登录页
            </button>
            <button
              type="button"
              onClick={() => setShowCookiePanel((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
            >
              <KeyRound size={13} /> {showCookiePanel ? '收起 Cookie 同步' : 'Cookie 会话同步'}
            </button>
            <button
              type="button"
              disabled={authLoading}
              onClick={() => void loadAuthStatus()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw size={12} className={authLoading ? 'animate-spin' : ''} /> 刷新
            </button>
            {auth?.loggedIn && (
              <button
                type="button"
                disabled={authLoading}
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 text-xs text-rose-700 hover:bg-rose-50"
              >
                <LogOut size={12} /> 清除 Cookie
              </button>
            )}
          </div>
        </div>

        {(oauthError || auth?.lastCheckNote) && (
          <div className="text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
            <span>{oauthError ? `官方授权提示：${oauthError}` : auth?.lastCheckNote}</span>
            {auth?.cookieMasked && <span className="text-[11px] text-slate-500 font-mono">{auth.cookieMasked}</span>}
          </div>
        )}

        {showCookiePanel && (
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-2.5 text-xs">
            <div className="font-semibold text-slate-800">扫码后同步立创商城会话（仅存于本机 data/lcsc-session.json，不上传、不绕过验证码）</div>
            {loginGuide.length > 0 && (
              <ul className="space-y-0.5 text-[11px] text-slate-600">
                {loginGuide.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
            <div className="grid grid-cols-1 md:grid-cols-[180px_minmax(0,1fr)_auto] gap-2">
              <input
                type="text"
                value={accountLabel}
                onChange={(e) => setAccountLabel(e.target.value)}
                placeholder="账号备注（可选，如研发号）"
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              />
              <input
                type="password"
                value={cookieInput}
                onChange={(e) => setCookieInput(e.target.value)}
                placeholder="粘贴浏览器立创商城登录后的 Cookie 请求头..."
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono"
              />
              <button
                type="button"
                disabled={authLoading}
                onClick={() => void handleSaveSession()}
                className="px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
              >
                验证并保存会话
              </button>
            </div>
          </div>
        )}
      </section>

      {error && (
        <div role="alert" className="px-3.5 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 shrink-0">
          {error}
        </div>
      )}
      {mallNotice && (
        <div className="px-3.5 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 shrink-0">
          {mallNotice}
        </div>
      )}

      {/* ==================== STEP 2 & 3: BOM COMPARISON + REPLACEMENT ==================== */}
      <div className="flex-1 min-h-0 grid grid-cols-[minmax(0,1fr)_390px] gap-3">
        {/* Left Main Area */}
        <section className="flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0 min-h-0">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-b border-slate-100">
            <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('bom')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  viewMode === 'bom' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                当前原理图 BOM 比对 {project ? `(${project.schematic.components.length})` : ''}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('search')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  viewMode === 'search' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                立创商城自由搜料
              </button>
              <button
                type="button"
                onClick={() => setViewMode('quote')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  viewMode === 'quote' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                补购清单与算价
              </button>
            </div>

            {viewMode === 'bom' ? (
              <button
                type="button"
                disabled={!project || bomBusy}
                onClick={() => void handleCompareBom()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-45"
              >
                <Sparkles size={13} />
                {bomBusy ? '正在比对立创物料…' : '一键比对当前原理图 BOM'}
              </button>
            ) : viewMode === 'quote' ? (
              <div className="flex items-center gap-2">
                {!quoteEditing && (
                  <button
                    type="button"
                    disabled={quoteBusy}
                    onClick={() => setQuoteEditing(true)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
                  >
                    编辑清单
                  </button>
                )}
                <button
                  type="button"
                  disabled={!project || quoteBusy}
                  onClick={handleImportBomToQuote}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 text-xs font-medium text-slate-700 disabled:opacity-45"
                >
                  从当前工程 BOM 导入
                </button>
                <button
                  type="button"
                  disabled={quoteBusy}
                  onClick={() => void handleQueryQuoteList()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-45"
                >
                  <PackageCheck size={13} />
                  {quoteBusy ? '正在查价…' : '查询价格和库存'}
                </button>
              </div>
            ) : (
              <form
                className="flex items-center gap-2 flex-1 max-w-md justify-end"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runSearch(searchQuery);
                }}
              >
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="型号、参数或 C 码，如 0603 10k / C25804"
                  className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:outline-none focus:border-blue-400"
                />
                <button
                  type="submit"
                  disabled={searchBusy}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  <Search size={13} /> 搜索
                </button>
              </form>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-3">
            {viewMode === 'bom' ? (
              !project ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-8 text-xs text-slate-500 space-y-2">
                  <PackageCheck size={36} className="text-slate-300" />
                  <div className="text-sm font-semibold text-slate-800">尚未载入原理图工程</div>
                  <p className="max-w-md">
                    先在「协同工作台」采集嘉立创 EDA 实时工程或导入 .epro / 网表文件，即可在此一键比对所有器件的立创料号、基础库状态与封装兼容性，并支持直接替换。
                  </p>
                </div>
              ) : !bomReport ? (
                <div className="space-y-3">
                  <div className="rounded-lg bg-blue-50/70 border border-blue-100 p-3 text-xs text-blue-900 flex items-center justify-between">
                    <span>
                      当前工程 <strong>{project.name}</strong> 共包含{' '}
                      <strong>{project.schematic.components.length}</strong> 个原理图器件，点击右上角「一键比对当前原理图 BOM」启动立创物料比对。
                    </span>
                  </div>
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2">位号</th>
                          <th className="px-3 py-2">型号 / 值</th>
                          <th className="px-3 py-2">封装</th>
                          <th className="px-3 py-2">当前立创料号</th>
                          <th className="px-3 py-2">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {project.schematic.components.slice(0, 30).map((c) => (
                          <tr key={c.id} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2 font-semibold text-slate-900">{c.designator}</td>
                            <td className="px-3 py-2 text-slate-700">{c.value || c.name}</td>
                            <td className="px-3 py-2 font-mono text-slate-600">{c.footprint}</td>
                            <td className="px-3 py-2 font-mono">
                              {c.lcscPart ? (
                                <span className="text-emerald-700">{c.lcscPart}</span>
                              ) : (
                                <span className="text-amber-600">未绑定</span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setTargetDesignator(c.designator);
                                  setSearchQuery(`${c.value || c.name} ${c.footprint}`.trim());
                                  setViewMode('search');
                                  void runSearch(`${c.value || c.name}`);
                                }}
                                className="text-blue-600 hover:underline font-medium"
                              >
                                去商城选替代料
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-4 gap-2 text-xs">
                    <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2">
                      <div className="text-[11px] text-emerald-700">已核验 OK</div>
                      <div className="text-base font-bold text-emerald-800">{bomReport.summary.verifiedOk}</div>
                    </div>
                    <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                      <div className="text-[11px] text-amber-700">缺立创料号</div>
                      <div className="text-base font-bold text-amber-800">{bomReport.summary.missingLcsc}</div>
                    </div>
                    <div className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2">
                      <div className="text-[11px] text-blue-700">可优化选型</div>
                      <div className="text-base font-bold text-blue-800">{bomReport.summary.betterCandidate}</div>
                    </div>
                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
                      <div className="text-[11px] text-slate-600">已比对总数</div>
                      <div className="text-base font-bold text-slate-800">{bomReport.summary.comparedComponents}</div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {bomReport.rows.map((row) => (
                      <div
                        key={row.designator}
                        className="rounded-lg border border-slate-200 p-3 hover:border-blue-200 transition-colors space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-bold text-slate-900">{row.designator}</span>
                            <span className="text-slate-700">{row.value || row.name}</span>
                            <span className="font-mono text-[11px] px-1.5 py-0.5 bg-slate-100 rounded text-slate-600">
                              {row.footprint}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">
                              原料号: {row.currentLcscPart || '无'}
                            </span>
                          </div>
                          <span
                            className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                              row.status === 'verified_ok'
                                ? 'bg-emerald-50 text-emerald-700'
                                : row.status === 'missing_lcsc'
                                  ? 'bg-amber-50 text-amber-800'
                                  : row.status === 'better_candidate'
                                    ? 'bg-blue-50 text-blue-700'
                                    : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {row.status === 'verified_ok'
                              ? '料号有效'
                              : row.status === 'missing_lcsc'
                                ? '缺料号'
                                : row.status === 'better_candidate'
                                  ? '有优选替代'
                                  : '待复核'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">{row.recommendation}</p>
                        {row.candidates.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {row.candidates.slice(0, 3).map((cand) => {
                              const live = oauthQuotes[cand.lcscPart.toUpperCase()];
                              return (
                                <button
                                  key={cand.lcscPart}
                                  type="button"
                                  onClick={() => void handlePreviewReplacement(row.designator, cand)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 text-[11px] text-slate-800 transition-colors"
                                >
                                  <ArrowRightLeft size={11} className="text-blue-600" />
                                  <span className="font-mono font-semibold text-blue-700">{cand.lcscPart}</span>
                                  <span>{cand.package}</span>
                                  {cand.libraryType === 'basic' && (
                                    <span className="px-1 rounded bg-emerald-100 text-emerald-800 text-[10px]">
                                      基础库
                                    </span>
                                  )}
                                  {live && !live.error && (
                                    <span className="text-[10px] font-medium text-emerald-700">
                                      {live.stock || '在售'}
                                      {live.price !== null && live.price !== undefined ? ` ¥${live.price}` : ''}
                                    </span>
                                  )}
                                  <span className="text-slate-500">{cand.matchScore}分</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )
            ) : viewMode === 'quote' ? (
              <div className="space-y-3">
                {quoteEditing ? (
                  <div className="space-y-2.5">
                    <label htmlFor="lcsc-quote-input" className="block text-xs text-slate-600">
                      粘贴立创 C 码和补购数量（每行一项，如 <code className="bg-slate-100 px-1 rounded">C25804 100</code>），也可粘贴含 <code className="bg-slate-100 px-1 rounded">quoteItems</code> 的 JSON。
                    </label>
                    <textarea
                      id="lcsc-quote-input"
                      rows={8}
                      spellCheck={false}
                      value={quoteText}
                      onChange={(e) => setQuoteText(e.target.value)}
                      placeholder={'C25804 100\nC14663 50\nC84256 20'}
                      className="w-full rounded-lg border border-slate-200 p-3 text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-400"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span>仅查询商品编号，不上传项目文件，不创建订单。</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setQuoteText('');
                            setQuoteItems([]);
                            setQuoteRows([]);
                            setQuoteQueriedAt(null);
                            try { sessionStorage.removeItem(QUOTE_STORE_KEY); } catch {}
                          }}
                          className="px-2.5 py-1.5 rounded-md border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
                        >
                          清空
                        </button>
                        <button
                          type="button"
                          onClick={() => handlePreviewQuoteList()}
                          className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                        >
                          核对清单
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (() => {
                  const displayRows: OAuthQuoteRow[] = quoteRows.length
                    ? quoteRows
                    : quoteItems.map((it) => ({ productCode: it.productCode, quantity: it.quantity }));
                  const totalQty = displayRows.reduce((s, r) => s + (r.quantity || 0), 0);
                  let pricedCount = 0;
                  let sumCents = 0;
                  for (const r of displayRows) {
                    if (typeof r.subtotal === 'number') {
                      pricedCount++;
                      sumCents += Math.round(r.subtotal * 100);
                    }
                  }
                  return (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2 border border-slate-200">
                        <span>
                          <strong>{displayRows.length}</strong> 种物料 · 补购共{' '}
                          <strong>{totalQty.toLocaleString('zh-CN')}</strong> 件
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {quoteQueriedAt
                            ? `${new Date(quoteQueriedAt).toLocaleString('zh-CN')} · ${
                                pricedCount
                                  ? `适用档位 ${pricedCount}/${displayRows.length} 项，参考小计 ¥${(sumCents / 100).toFixed(2)}`
                                  : '暂无适用档位小计'
                              } · 不含运费`
                            : oauthConnected
                              ? '已核对，点击右上角「查询价格和库存」获取实时报价'
                              : '需先点击顶部「立创官方扫码登录 (OAuth) ↗」授权后查价'}
                        </span>
                      </div>

                      <div className="border border-slate-200 rounded-lg overflow-hidden">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2">立创编号 / 型号</th>
                              <th className="px-3 py-2">补购量</th>
                              <th className="px-3 py-2">起订 / 倍数</th>
                              <th className="px-3 py-2">建议订量</th>
                              <th className="px-3 py-2">库存状态</th>
                              <th className="px-3 py-2">单价 · 元</th>
                              <th className="px-3 py-2">小计 · 元</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {displayRows.map((r) => {
                              const overOrder = r.orderQuantity != null && r.quantity != null && r.orderQuantity > r.quantity;
                              const stockBad = Boolean(r.error) || (quoteQueriedAt && !r.stock) || r.stock === '无货';
                              const stockGood = r.stock === '有货' || r.stock === '充足';
                              return (
                                <tr key={r.productCode} className="hover:bg-slate-50/80">
                                  <td className="px-3 py-2">
                                    {r.url ? (
                                      <a
                                        href={r.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="font-mono font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
                                      >
                                        {r.productCode} <ExternalLink size={10} />
                                      </a>
                                    ) : (
                                      <span className="font-mono font-semibold text-slate-900">{r.productCode}</span>
                                    )}
                                    {r.model && (
                                      <div className="text-[11px] text-slate-500" title={r.package || ''}>
                                        {r.model}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-3 py-2">{r.quantity ?? '—'}</td>
                                  <td className="px-3 py-2 text-slate-600">
                                    {quoteQueriedAt && !r.error ? `${r.minimum ?? '—'} / ${r.multiple ?? '—'}` : '—'}
                                  </td>
                                  <td className={`px-3 py-2 ${overOrder ? 'text-amber-700 font-semibold' : ''}`}>
                                    {r.orderQuantity ?? '—'}
                                  </td>
                                  <td
                                    className={`px-3 py-2 ${
                                      stockBad ? 'text-rose-700 font-medium' : stockGood ? 'text-emerald-700 font-medium' : 'text-slate-500'
                                    }`}
                                  >
                                    {r.error || r.stock || (quoteQueriedAt ? '未返回' : '—')}
                                  </td>
                                  <td className="px-3 py-2">
                                    {r.price != null ? `¥${r.price}${r.subtotal == null ? '（参考）' : ''}` : quoteQueriedAt ? '未报价' : '—'}
                                    {r.tierStart && (
                                      <div className="text-[10px] text-slate-500">
                                        {r.tierStart}{r.tierEnd ? `–${r.tierEnd}` : '+'} 件
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 font-mono font-medium text-slate-900">
                                    {r.subtotal != null ? r.subtotal.toFixed(2) : '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        起售价不等于本次数量报价，库存状态不代表保证供货。
                      </p>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2 border border-slate-200">
                  <div className="flex items-center gap-2">
                    <span>目标替换位号：</span>
                    {project?.schematic?.components?.length ? (
                      <select
                        value={targetDesignator}
                        onChange={(e) => setTargetDesignator(e.target.value)}
                        className="border border-slate-200 bg-white rounded px-2 py-1 text-xs font-semibold text-slate-900"
                      >
                        {project.schematic.components.map((c) => (
                          <option key={c.id} value={c.designator}>
                            {c.designator} · {c.value || c.name} ({c.footprint})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-slate-400">未载入工程（仅浏览搜料）</span>
                    )}
                  </div>
                  {searchModeLabel && (
                    <span className="text-[11px] text-slate-500">当前数据源：{searchModeLabel}</span>
                  )}
                </div>

                {searchResults.length === 0 ? (
                  <div className="text-center py-12 text-xs text-slate-500">
                    {searchBusy ? '正在检索立创商城与本地验证料库…' : '暂无匹配结果，请尝试输入立创 C 料号或标准封装关键词。'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2">
                    {searchResults.map((cand) => {
                      const live = oauthQuotes[cand.lcscPart.toUpperCase()];
                      const detailHref = live?.url || cand.detailUrl;
                      return (
                        <div
                          key={cand.lcscPart}
                          className="rounded-lg border border-slate-200 p-3 hover:border-blue-300 transition-colors flex flex-wrap items-center justify-between gap-3"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="font-mono font-bold text-blue-700">{cand.lcscPart}</span>
                              <span className="font-semibold text-slate-900">{cand.mpn || cand.name}</span>
                              <span className="font-mono text-[11px] px-1.5 py-0.5 bg-slate-100 rounded text-slate-700">
                                {cand.package}
                              </span>
                              {cand.libraryType === 'basic' && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                                  基础库
                                </span>
                              )}
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">
                                {SOURCE_LABELS[cand.source]}
                              </span>
                              {live && !live.error && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                                  官方{live.stock ? `·${live.stock}` : '实时'}
                                  {live.price !== null && live.price !== undefined ? ` ¥${live.price}` : ''}
                                  {live.minimum ? ` (MOQ ${live.minimum})` : ''}
                                </span>
                              )}
                              {live?.error && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px]">
                                  {live.error}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-600">
                              {cand.description}
                              {cand.stock !== null && ` · 库存 ${cand.stock}`}
                              {cand.unitPriceCny !== null && ` · ¥${cand.unitPriceCny}`}
                            </div>
                            <div className="flex flex-wrap gap-1.5 text-[10px] text-slate-500">
                              {cand.matchReasons.map((r, i) => (
                                <span key={i} className="bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5">
                                  {r}
                                </span>
                              ))}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <a
                              href={detailHref}
                              target="_blank"
                              rel="noreferrer"
                              className="px-2.5 py-1.5 rounded-md border border-slate-200 text-xs text-slate-600 hover:bg-slate-50 inline-flex items-center gap-1"
                            >
                              商城详情 <ExternalLink size={11} />
                            </a>
                            <button
                              type="button"
                              disabled={!project || !targetDesignator}
                              onClick={() => void handlePreviewReplacement(targetDesignator, cand)}
                              className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-45 inline-flex items-center gap-1"
                            >
                              <ArrowRightLeft size={12} /> 选为替换料
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right Panel: Safe Replacement Preview & Transactional Apply */}
        <aside className="overflow-y-auto bg-white border border-slate-200 rounded-xl p-4 space-y-3.5 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5">
              <ShieldCheck size={16} className="text-emerald-600" />
              原理图安全替换预览
            </h3>
            {replacePlan && (
              <span className="font-mono font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded">
                {replacePlan.designator}
              </span>
            )}
          </div>

          {!replacePlan ? (
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 text-slate-600 leading-6 space-y-2">
              <p className="font-medium text-slate-800">使用流程：</p>
              <ol className="list-decimal pl-4 space-y-1">
                <li>点击顶部「立创官方扫码登录 (OAuth) ↗」完成授权，或直接复用已连接的嘉立创EDA客户端库。</li>
                <li>在左侧运行「一键比对当前原理图 BOM」或搜料，点击任意候选料号。</li>
                <li>在此核对封装与引脚兼容性，确认后一键更新本地工程或写入嘉立创EDA画布。</li>
              </ol>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-slate-700 leading-5 bg-blue-50/70 border border-blue-100 rounded-lg p-2.5">
                {replacePlan.summary}
              </p>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-1.5 text-left">字段</th>
                      <th className="px-2.5 py-1.5 text-left">原器件</th>
                      <th className="px-2.5 py-1.5 text-left">替换为</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="px-2.5 py-1.5 text-slate-500">立创料号</td>
                      <td className="px-2.5 py-1.5 font-mono text-slate-600">{replacePlan.before.lcscPart}</td>
                      <td className="px-2.5 py-1.5 font-mono font-bold text-blue-700">{replacePlan.after.lcscPart}</td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5 text-slate-500">型号 / 值</td>
                      <td className="px-2.5 py-1.5 text-slate-600">{replacePlan.before.value}</td>
                      <td className="px-2.5 py-1.5 font-medium text-slate-900">{replacePlan.after.value}</td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5 text-slate-500">封装</td>
                      <td className="px-2.5 py-1.5 font-mono text-slate-600">{replacePlan.before.footprint}</td>
                      <td className="px-2.5 py-1.5 font-mono font-semibold text-slate-900">{replacePlan.after.footprint}</td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5 text-slate-500">引脚数</td>
                      <td className="px-2.5 py-1.5">{replacePlan.before.pinCount || '—'}</td>
                      <td className="px-2.5 py-1.5">{replacePlan.after.pinCount || '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {replacePlan.compatibility.warnings.length > 0 ? (
                <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 space-y-1 text-amber-900">
                  <div className="font-semibold flex items-center gap-1">
                    <AlertTriangle size={13} /> 兼容性提示
                  </div>
                  {replacePlan.compatibility.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5 text-emerald-800 flex items-center gap-1.5 font-medium">
                  <CheckCircle2 size={14} /> 封装与引脚数完全兼容，可安全替换
                </div>
              )}

              <details className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                <summary className="cursor-pointer font-medium text-slate-700">
                  查看嘉立创EDA 官方事务替换脚本
                </summary>
                <pre className="mt-2 p-2 rounded bg-slate-900 text-slate-100 text-[10px] overflow-x-auto max-h-44">
                  {replacePlan.edaproScript}
                </pre>
              </details>

              <div className="space-y-2 pt-1 border-t border-slate-100">
                <button
                  type="button"
                  disabled={replaceBusy}
                  onClick={() => void handleApplyReplacement(false)}
                  className="w-full py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold disabled:opacity-45"
                >
                  仅应用到工作台工程快照（安全）
                </button>

                <label className="flex items-start gap-2 text-[11px] text-slate-600 cursor-pointer bg-slate-50 p-2 rounded-lg border border-slate-200">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={confirmLiveWrite}
                    onChange={(e) => setConfirmLiveWrite(e.target.checked)}
                  />
                  <span>我已核对位号、封装与引脚兼容性，确认将替换写入当前打开的嘉立创EDA原理图页。</span>
                </label>

                <button
                  type="button"
                  disabled={replaceBusy || !confirmLiveWrite || !auth?.editorConnected}
                  onClick={() => void handleApplyReplacement(true)}
                  className="w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-45"
                >
                  确认并写入嘉立创EDA实时原理图
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

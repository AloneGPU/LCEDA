import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Link2,
  Download,
  RotateCcw,
  Layers,
  FileUp,
  Sparkles,
  CheckCircle2,
  Wrench,
  Printer,
  Cpu,
  RefreshCw,
  Eye,
  EyeOff,
  Radio,
  FolderOpen,
} from 'lucide-react';
import {
  CadPreview,
  type CadAssemblyVisibility,
  type CadCameraPreset,
  type CadPreviewSpec,
} from './CadPreview';
import type { EdaProject } from '../types/eda';
import type { EnclosurePurposeId } from '../lib/enclosureGenerator';

type Model = {
  id: string;
  operation: 'inspect' | 'enclosure' | 'bore' | 'purpose_enclosure' | 'agent_assembly';
  size: number[];
  solids: number;
  label: string;
  source?: 'workspace_agent' | 'agent_tool' | 'workbench_ui' | 'step_edit';
  sourcePath?: string;
  updatedAt?: string;
  project?: string;
  spec?: CadPreviewSpec;
  triangleCounts?: { base: number; lid: number; preview: number };
  files?: string[];
  assembly?: {
    hasBase: boolean;
    hasLid: boolean;
    hasPcbStl: boolean;
    hasPreview: boolean;
    hasStep: boolean;
  };
  options?: Partial<Record<Field, number>> & { parent?: string; part?: string };
};

type LinkHandle = { getFile: () => Promise<File> };
type Picker = { showOpenFilePicker?: (options: object) => Promise<LinkHandle[]> };

const labels = {
  wall: '侧壁厚度',
  bottom: '底板厚度',
  top: '上盖厚度',
  gap: '单侧余量',
  x: '孔心 X',
  y: '孔心 Y',
  diameter: '孔径',
};
type Field = keyof typeof labels;
const shellFields: Field[] = ['wall', 'bottom', 'top', 'gap'];
const holeFields: Field[] = ['x', 'y', 'diameter'];

const FILE_LABELS: Record<string, string> = {
  'base.stl': '底壳 STL (打印)',
  'lid.stl': '上盖 STL (打印)',
  'preview.stl': '装配预览 STL',
  'assembly.stl': '装配体 STL',
  'pcb.stl': 'PCB STL',
  'base.step': '底壳 STEP',
  'lid.step': '上盖 STEP',
  'assembly.step': '装配体 STEP',
  'model.step': '零件 STEP',
  'source.step': '源 STEP',
  'enclosure.scad': 'OpenSCAD 源码',
  'enclosure_build123d.py': 'Build123d 脚本',
  'spec.json': '结构规格 JSON',
};

const SOURCE_BADGES: Record<string, { text: string; cls: string }> = {
  workspace_agent: { text: '主 Agent 工程', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  agent_tool: { text: '对话 Agent 生成', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  workbench_ui: { text: '工作台生成', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  step_edit: { text: 'STEP 改模', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
};

interface PresetOption {
  id: EnclosurePurposeId;
  shortName: string;
  name: string;
  summary: string;
  defaults: {
    wallMm: number;
    bottomMm: number;
    topMm: number;
    clearanceMm: number;
    bottomHeadroomMm: number;
    topHeadroomMm: number;
    mountingEars: boolean;
    ventSlots: boolean;
    sealLip: boolean;
    channelCount: number;
  };
}

const FALLBACK_PRESETS: PresetOption[] = [
  {
    id: 'outdoor_waterproof',
    shortName: '户外防水',
    name: '户外防水防尘壳（蜂箱 / 农林监测 / 网关）',
    summary: '加厚壁厚 2.8mm、外伸 M4 安装耳、密封止口上盖、防雨防虫。',
    defaults: { wallMm: 2.8, bottomMm: 2.6, topMm: 2.4, clearanceMm: 1.2, bottomHeadroomMm: 4.5, topHeadroomMm: 20, mountingEars: true, ventSlots: false, sealLip: true, channelCount: 0 },
  },
  {
    id: 'optical_counter',
    shortName: '光电计数',
    name: '光电计数 / 多通道传感器全包裹壳',
    summary: '全包裹遮光壳，前后对称贯穿光耦通道窗口，底面留弯折电容空间。',
    defaults: { wallMm: 2.0, bottomMm: 2.0, topMm: 2.0, clearanceMm: 0.6, bottomHeadroomMm: 4.5, topHeadroomMm: 14, mountingEars: true, ventSlots: false, sealLip: true, channelCount: 6 },
  },
  {
    id: 'desktop_instrument',
    shortName: '桌面仪表',
    name: '桌面仪表 / 开发板保护壳',
    summary: '两侧散热格栅、自动避让板边接口开窗，内部 M3 支撑柱定位。',
    defaults: { wallMm: 2.0, bottomMm: 2.0, topMm: 1.8, clearanceMm: 0.8, bottomHeadroomMm: 3.5, topHeadroomMm: 14, mountingEars: false, ventSlots: true, sealLip: true, channelCount: 0 },
  },
  {
    id: 'handheld_portable',
    shortName: '手持便携',
    name: '手持便携终端 / 电池设备外壳',
    summary: '1.8mm 薄壁轻量化结构，底部预留电池仓净空。',
    defaults: { wallMm: 1.8, bottomMm: 1.8, topMm: 1.8, clearanceMm: 0.6, bottomHeadroomMm: 7.0, topHeadroomMm: 12, mountingEars: false, ventSlots: false, sealLip: true, channelCount: 0 },
  },
  {
    id: 'din_industrial',
    shortName: '工控导轨',
    name: '工控继电器 / 导轨安装控制盒',
    summary: '2.6mm 加强壳体，适配继电器与端子排高净空，带散热与安装耳。',
    defaults: { wallMm: 2.6, bottomMm: 2.6, topMm: 2.2, clearanceMm: 1.0, bottomHeadroomMm: 4.5, topHeadroomMm: 22, mountingEars: true, ventSlots: true, sealLip: true, channelCount: 0 },
  },
  {
    id: 'compact_3dprint',
    shortName: '紧凑3D打印',
    name: '通用紧凑 3D 打印保护盒',
    summary: '1.6mm 省料快打外壳，免支撑平放打印，适合快速打样验证。',
    defaults: { wallMm: 1.6, bottomMm: 1.6, topMm: 1.6, clearanceMm: 0.5, bottomHeadroomMm: 3.0, topHeadroomMm: 12, mountingEars: false, ventSlots: false, sealLip: true, channelCount: 0 },
  },
];

const button =
  'inline-flex justify-center items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-blue-50 hover:border-blue-200 disabled:opacity-45 transition-colors';
const primary =
  'inline-flex justify-center items-center gap-1.5 rounded-lg w-full bg-blue-600 text-white px-3 py-2 text-xs font-semibold hover:bg-blue-700 disabled:opacity-45 transition-colors';

function mergeModels(serverList: Model[], localList: Model[]): Model[] {
  const byId = new Map<string, Model>();
  for (const m of localList) {
    byId.set(m.id, m);
  }
  for (const m of serverList) {
    const prev = byId.get(m.id);
    byId.set(m.id, prev ? { ...prev, ...m, label: m.label || prev.label } : m);
  }
  return [...byId.values()].sort((a, b) => {
    const ta = Date.parse(a.updatedAt || '') || 0;
    const tb = Date.parse(b.updatedAt || '') || 0;
    return tb - ta;
  });
}

function normProjName(raw?: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[-_]+/g, '');
}

function doesModelMatchProject(model: Model, project: EdaProject | null): boolean {
  if (!project) return true;
  const docId = project.capture?.pcbDocumentId?.trim();
  const modelProj = String(model.project || '').trim();
  const specProj = String(model.spec?.projectName || '').trim();

  // 1. Exact document UUID or project ID match
  if (docId && modelProj && docId === modelProj) return true;
  if (project.id && modelProj && project.id === modelProj) return true;

  // 2. Normalized project name match
  const pNorm = normProjName(project.name);
  const candidates = [modelProj, specProj].map(normProjName).filter(Boolean);
  if (pNorm && candidates.length) {
    for (const c of candidates) {
      if (pNorm === c) return true;
      // Allow clean prefix/substring match for projects like "AI蜂箱" ↔ "AI蜂箱监测板",
      // avoiding accidental matches on tiny names or unrelated versioned suffixes
      if (pNorm.length >= 3 && c.length >= 3 && !/stm32|minsys/i.test(pNorm) && !/stm32|minsys/i.test(c)) {
        if (pNorm.includes(c) || c.includes(pNorm)) return true;
      }
    }
  }

  // 3. For main-agent workspace enclosures, allow tight board-dimension match (e.g. EasyEDA Pro "robot" 54×60mm ↔ TideBot 54×59.99mm)
  if (
    model.source === 'workspace_agent' &&
    project.board &&
    model.spec?.board &&
    Number.isFinite(project.board.widthMm) &&
    Number.isFinite(project.board.heightMm) &&
    Number.isFinite(model.spec.board.widthMm) &&
    Number.isFinite(model.spec.board.heightMm)
  ) {
    const dw = Math.abs(project.board.widthMm - model.spec.board.widthMm);
    const dh = Math.abs(project.board.heightMm - model.spec.board.heightMm);
    const dwSwap = Math.abs(project.board.widthMm - model.spec.board.heightMm);
    const dhSwap = Math.abs(project.board.heightMm - model.spec.board.widthMm);
    if ((dw <= 0.6 && dh <= 0.6) || (dwSwap <= 0.6 && dhSwap <= 0.6)) return true;
  }

  return false;
}

function getPreferredModel(list: Model[]): Model | undefined {
  if (!list.length) return undefined;
  return list.find((m) => m.source === 'workspace_agent') ?? list[0];
}

export default function CadWorkbench({ project }: { project: EdaProject | null }) {
  const [history, setHistory] = useState<Model[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const projectRef = useRef<EdaProject | null>(project);
  projectRef.current = project;

  const projectModels = useMemo(
    () => history.filter((m) => doesModelMatchProject(m, project)),
    [history, project]
  );
  const otherModels = useMemo(
    () => (project ? history.filter((m) => !doesModelMatchProject(m, project)) : []),
    [history, project]
  );
  const current = useMemo(
    () => (selectedId ? history.find((m) => m.id === selectedId) : undefined),
    [history, selectedId]
  );
  const isViewingOtherProject = Boolean(current && project && !doesModelMatchProject(current, project));
  const currentIndex = current ? history.findIndex((m) => m.id === current.id) : -1;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [syncConnected, setSyncConnected] = useState(false);
  const [syncToast, setSyncToast] = useState('');
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Interactive 3D assembly state
  const [viewMode, setViewMode] = useState<'assembly' | 'preview'>('assembly');
  const [explodeMm, setExplodeMm] = useState(6);
  const [xrayShell, setXrayShell] = useState(false);
  const [visibility, setVisibility] = useState<CadAssemblyVisibility>({
    base: true,
    lid: true,
    pcb: true,
    optics: true,
  });
  const [cameraPreset, setCameraPreset] = useState<CadCameraPreset>({ view: 'iso', seq: 0 });

  // Right panel tabs: 'purpose' (AI by purpose, default) | 'step_cad' (legacy STEP edit)
  const [panelTab, setPanelTab] = useState<'purpose' | 'step_cad'>('purpose');

  // Purpose-driven AI enclosure state
  const [presets, setPresets] = useState<PresetOption[]>(FALLBACK_PRESETS);
  const [selectedPreset, setSelectedPreset] = useState<EnclosurePurposeId | ''>('');
  const [purposeText, setPurposeText] = useState('');
  const [boardW, setBoardW] = useState(() => String(project?.board?.widthMm ?? 70));
  const [boardH, setBoardH] = useState(() => String(project?.board?.heightMm ?? 50));
  const [wallMm, setWallMm] = useState('2.4');
  const [bottomMm, setBottomMm] = useState('2.2');
  const [topMm, setTopMm] = useState('2.0');
  const [clearanceMm, setClearanceMm] = useState('1.0');
  const [bottomHeadroomMm, setBottomHeadroomMm] = useState('4.5');
  const [topHeadroomMm, setTopHeadroomMm] = useState('18');
  const [channelCount, setChannelCount] = useState('0');
  const [mountingEars, setMountingEars] = useState(true);
  const [ventSlots, setVentSlots] = useState(false);
  const [sealLip, setSealLip] = useState(true);

  // Legacy STEP edit state
  const [mode, setMode] = useState<'enclosure' | 'bore'>('enclosure');
  const [part, setPart] = useState('lid.step');
  const [goal, setGoal] = useState('预留装配空间');
  const [plan, setPlan] = useState('');
  const [params, setParams] = useState<Record<Field, string>>({
    wall: '2',
    bottom: '2',
    top: '2',
    gap: '1',
    x: '',
    y: '',
    diameter: '',
  });
  const file = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState<LinkHandle | null>(null);
  const [linkedName, setLinkedName] = useState('');

  const pcbDocumentId = project?.capture?.pcbDocumentId;
  const projectIdentity = `${pcbDocumentId || ''}|${project?.id || ''}|${project?.name || ''}`;
  const fields = mode === 'bore' ? holeFields : shellFields;
  const key = 'cad-versions-v1:' + (pcbDocumentId || project?.id || 'local');

  const cacheBust = current?.updatedAt ? `?v=${encodeURIComponent(current.updatedAt)}` : '';
  const url = (name: string) => '/api/cad/' + current?.id + '/' + name + cacheBust;
  const downloadUrl = (name: string) => '/api/cad/' + current?.id + '/' + name;

  const showToast = useCallback((msg: string) => {
    setSyncToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setSyncToast(''), 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (project?.board?.widthMm) setBoardW(String(project.board.widthMm));
    if (project?.board?.heightMm) setBoardH(String(project.board.heightMm));
  }, [project?.board?.widthMm, project?.board?.heightMm]);

  useEffect(() => {
    fetch('/api/cad/presets')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.presets?.length) setPresets(d.presets);
      })
      .catch(() => {});
  }, []);

  const applyPresetDefaults = (p: PresetOption) => {
    setSelectedPreset(p.id);
    setPurposeText(p.name);
    setWallMm(String(p.defaults.wallMm));
    setBottomMm(String(p.defaults.bottomMm));
    setTopMm(String(p.defaults.topMm));
    setClearanceMm(String(p.defaults.clearanceMm));
    setBottomHeadroomMm(String(p.defaults.bottomHeadroomMm));
    setTopHeadroomMm(String(p.defaults.topHeadroomMm));
    setChannelCount(String(p.defaults.channelCount));
    setMountingEars(p.defaults.mountingEars);
    setVentSlots(p.defaults.ventSlots);
    setSealLip(p.defaults.sealLip);
  };

  const selectModel = useCallback((m: Model | undefined) => {
    if (!m) return;
    setSelectedId(m.id);
    setPlan('');
    setError('');
    if (m.operation === 'enclosure' || m.operation === 'bore') {
      setMode(m.operation);
      const keys = m.operation === 'bore' ? holeFields : shellFields;
      setParams((prev) => ({
        ...prev,
        ...Object.fromEntries(keys.map((k) => [k, String(m.options?.[k] ?? '')])),
      }));
    }
    if (m.assembly?.hasBase || m.assembly?.hasLid) {
      setViewMode('assembly');
    } else {
      setViewMode('preview');
    }
  }, []);

  const fetchCatalogAndMerge = useCallback(
    async (opts?: { preferId?: string; resetForProject?: boolean; toastMsg?: string; signal?: AbortSignal }) => {
      const saved: { id: string; label: string; project?: string }[] = (() => {
        try {
          return JSON.parse(localStorage.getItem(key) || '[]');
        } catch {
          return [];
        }
      })();

      const [catResp, restoreResp] = await Promise.all([
        fetch('/api/cad/catalog', { signal: opts?.signal }).then((r) => (r.ok ? r.json() : null)),
        saved.length
          ? fetch('/api/cad/restore', {
              method: 'POST',
              signal: opts?.signal,
              headers: { 'X-Workbench': 'CAD', 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids: saved.map((m) => m.id) }),
            }).then((r) => (r.ok ? r.json() : []))
          : Promise.resolve([]),
      ]);
      if (opts?.signal?.aborted) return;

      const serverModels: Model[] = Array.isArray(catResp?.models) ? catResp.models : [];
      const localModels: Model[] = (Array.isArray(restoreResp) ? restoreResp : []).map((m: Model) => ({
        ...m,
        ...saved.find((s) => s.id === m.id),
      }));
      const merged = mergeModels(serverModels, localModels);
      setHistory(merged);

      const activeProj = projectRef.current;
      const matched = merged.filter((m) => doesModelMatchProject(m, activeProj));
      const bestForProject = getPreferredModel(matched);

      if (opts?.preferId) {
        const target = merged.find((m) => m.id === opts.preferId);
        if (target) selectModel(target);
      } else if (opts?.resetForProject) {
        if (bestForProject) selectModel(bestForProject);
        else setSelectedId('');
      } else {
        setSelectedId((prev) => {
          if (prev && merged.some((m) => m.id === prev && doesModelMatchProject(m, activeProj))) {
            return prev;
          }
          return bestForProject?.id || '';
        });
      }
      if (opts?.toastMsg) showToast(opts.toastMsg);
    },
    [key, selectModel, showToast]
  );

  // Initial load & re-scope whenever the active project changes
  useEffect(() => {
    const controller = new AbortController();
    setPlan('');
    setError('');
    setLink(null);
    setSelectedId('');
    setBusy('同步 3D 模型库');
    fetchCatalogAndMerge({ resetForProject: true, signal: controller.signal })
      .catch(() => {
        if (!controller.signal.aborted) setError('模型库读取失败，请检查本地服务状态');
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy('');
      });
    return () => controller.abort();
  }, [fetchCatalogAndMerge, projectIdentity]);

  // Real-time SSE sync from main agent / file watcher / dialog agent tools
  useEffect(() => {
    const es = new EventSource('/api/cad/events');
    es.addEventListener('connected', () => setSyncConnected(true));
    es.addEventListener('model_synced', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as { model?: Model };
        const synced = payload.model;
        if (synced?.id) {
          setHistory((prev) => mergeModels([synced], prev));
          if (doesModelMatchProject(synced, projectRef.current)) {
            selectModel(synced);
            showToast(`已同步当前工程 3D 模型：${synced.label || synced.id}`);
          } else {
            showToast(`后台收到其他工程模型：${synced.label || synced.id}（未切换当前视图）`);
          }
        } else {
          void fetchCatalogAndMerge({ toastMsg: '已刷新主 Agent 3D 模型列表' });
        }
      } catch {
        void fetchCatalogAndMerge();
      }
    });
    es.addEventListener('catalog_updated', () => {
      void fetchCatalogAndMerge({ toastMsg: '已刷新主 Agent 3D 模型库' });
    });
    es.onerror = () => setSyncConnected(false);
    return () => {
      setSyncConnected(false);
      es.close();
    };
  }, [fetchCatalogAndMerge, selectModel, showToast]);

  async function refreshFromMainAgent() {
    if (busy) return;
    setBusy('扫描主 Agent 3D 模型');
    setError('');
    try {
      const resp = await fetch('/api/cad/refresh', {
        method: 'POST',
        headers: { 'X-Workbench': 'CAD', 'Content-Type': 'application/json' },
      });
      const data = await resp.json();
      if (!resp.ok) throw Error(data.error || '刷新失败');
      const serverModels: Model[] = Array.isArray(data.models) ? data.models : [];
      setHistory((prev) => {
        const merged = mergeModels(serverModels, prev);
        const best = getPreferredModel(merged.filter((m) => doesModelMatchProject(m, projectRef.current)));
        if (best && !selectedId) setSelectedId(best.id);
        return merged;
      });
      showToast(`已扫描到 ${serverModels.length} 个 3D 模型`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '扫描主 Agent 模型失败');
    } finally {
      setBusy('');
    }
  }

  const appendVersion = (result: Model, label: string, projectTag?: string) => {
    const item: Model = {
      ...result,
      label,
      project: projectTag,
      updatedAt: result.updatedAt || new Date().toISOString(),
    };
    const next = mergeModels([item], history).slice(0, 30);
    setHistory(next);
    selectModel(item);
    try {
      localStorage.setItem(
        key,
        JSON.stringify(
          next
            .filter((m) => m.source !== 'workspace_agent')
            .map(({ id, label: l, project: p }) => ({ id, label: l, project: p }))
        )
      );
    } catch {
      setError('浏览器未保存版本索引，请及时下载');
    }
  };

  async function generateByPurpose() {
    if (busy) return;
    setBusy('AI 按用途生成 3D 外壳');
    setError('');
    try {
      const payload = {
        purpose: purposeText.trim() || undefined,
        presetId: selectedPreset || undefined,
        boardWidthMm: Number(boardW) || undefined,
        boardHeightMm: Number(boardH) || undefined,
        wallMm: Number(wallMm) || undefined,
        bottomMm: Number(bottomMm) || undefined,
        topMm: Number(topMm) || undefined,
        clearanceMm: Number(clearanceMm) || undefined,
        bottomHeadroomMm: Number(bottomHeadroomMm) || undefined,
        topHeadroomMm: Number(topHeadroomMm) || undefined,
        channelCount: Number(channelCount) || 0,
        mountingEars,
        ventSlots,
        sealLip,
        project: project || undefined,
      };
      const response = await fetch('/api/cad/purpose-enclosure', {
        method: 'POST',
        headers: { 'X-Workbench': 'CAD', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'AI 外壳建模失败');
      const shortLabel =
        (result.spec?.presetName?.split('（')[0] || 'AI 定制外壳') +
        ` (${result.size?.join('×')}mm)`;
      appendVersion(result, shortLabel, pcbDocumentId || project?.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'AI 外壳建模失败');
    } finally {
      setBusy('');
    }
  }

  async function run(action: string, label: string, source?: File) {
    if (busy) return;
    if (source && (source.size > 64 * 1024 * 1024 || !/\.(step|stp)$/i.test(source.name))) {
      setError('请选择不超过 64 MiB 的 STEP 或 STP 文件');
      return;
    }
    if (
      action === 'plan' &&
      !window.confirm(
        '调用已登录的 Codex 生成参数建议，将发送当前模型的三个包围尺寸、实体数和所选目标。会消耗模型额度，不上传文件。继续吗？'
      )
    )
      return;
    setBusy(label);
    setError('');
    setPlan('');
    try {
      const values = Object.fromEntries(
        fields.map((k) => [k, params[k] === '' ? null : Number(params[k])])
      );
      const response = await fetch('/api/cad/' + action, {
        method: 'POST',
        headers: {
          'X-Workbench': 'CAD',
          'Content-Type': source ? 'application/octet-stream' : 'application/json',
        },
        body:
          source ??
          JSON.stringify({
            id: current?.id,
            pcbDocumentId,
            sessionId: project?.capture?.sessionId,
            part,
            goal,
            approved: action === 'plan',
            ...values,
          }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || '建模未完成');
      if (action === 'plan') {
        setParams((prev) => ({
          ...prev,
          ...Object.fromEntries(shellFields.map((k) => [k, String(result.choice[k])])),
        }));
        setPlan(result.model + ' · ' + result.answer);
        return;
      }
      appendVersion(
        result,
        label,
        source ? undefined : ['pcb', 'shell'].includes(action) ? pcbDocumentId : current?.project
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败');
    } finally {
      setBusy('');
    }
  }

  async function linkStep(existing?: LinkHandle) {
    try {
      const handle =
        existing ??
        (
          await (window as Picker).showOpenFilePicker!({
            multiple: false,
            types: [{ description: 'STEP', accept: { 'application/octet-stream': ['.step', '.stp'] } }],
          })
        )[0];
      const f = await handle.getFile();
      setLink(handle);
      setLinkedName(f.name);
      await run('import', f.name, f);
    } catch (e) {
      if ((e as Error).name !== 'AbortError')
        setError('无法读取链接文件，请重新选择或直接导入 STEP。');
    }
  }

  const isAssemblyCapable = Boolean(
    current?.assembly?.hasBase ||
      current?.assembly?.hasLid ||
      current?.operation === 'purpose_enclosure' ||
      current?.operation === 'agent_assembly'
  );
  const hasOptics = Boolean(current?.spec?.rearDisplay || current?.spec?.lcdWindow || current?.spec?.prismHolder);
  const isViewingCrossProject = Boolean(
    isViewingOtherProject ||
      (current?.source === 'step_edit' && current?.project && pcbDocumentId && current.project !== pcbDocumentId)
  );
  const activeSpec = current?.spec;
  const badge = current?.source ? SOURCE_BADGES[current.source] : undefined;
  const previewFallbackFile = current?.files?.includes('preview.stl')
    ? 'preview.stl'
    : current?.files?.includes('assembly.stl')
      ? 'assembly.stl'
      : 'preview.stl';

  const downloadableFiles = useMemo(() => {
    if (!current) return [];
    const list = current.files?.length
      ? current.files
      : current.operation === 'purpose_enclosure'
        ? ['base.stl', 'lid.stl', 'preview.stl', 'enclosure.scad', 'enclosure_build123d.py', 'spec.json']
        : [current.operation === 'inspect' ? 'source.step' : 'model.step', 'preview.stl'];
    const order = ['base.stl', 'lid.stl', 'preview.stl', 'assembly.stl', 'base.step', 'lid.step', 'assembly.step', 'model.step', 'source.step', 'enclosure.scad', 'enclosure_build123d.py', 'spec.json'];
    return [...new Set(list)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }, [current]);

  const togglePart = (partKey: keyof CadAssemblyVisibility) => {
    setVisibility((prev) => ({ ...prev, [partKey]: !prev[partKey] }));
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_390px] gap-3">
      <section className="flex flex-col bg-white rounded-xl overflow-hidden border border-slate-200 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 text-white px-3 py-1.5 text-xs font-semibold hover:bg-blue-700 disabled:opacity-45"
              disabled={!!busy}
              onClick={() => void generateByPurpose()}
            >
              <Sparkles size={14} /> AI 一键按用途建壳
            </button>
            <button
              className={button}
              disabled={!!busy}
              onClick={() => void refreshFromMainAgent()}
              title="立即重新扫描主 Agent 写入 designs/ 或 data/cad-models/ 的 3D 模型"
            >
              <RefreshCw size={13} className={busy === '扫描主 Agent 3D 模型' ? 'animate-spin' : ''} />
              同步主 Agent 模型
            </button>
            <button
              className={button}
              disabled={!pcbDocumentId || !!busy}
              onClick={() => void run('pcb', 'EDA 装配体')}
            >
              <Layers size={14} /> 读取 PCB 装配体
            </button>
            <button
              className={button}
              disabled={!pcbDocumentId || !!busy}
              onClick={() => void run('shell', 'EDA 原生外壳')}
            >
              <Box size={14} /> 读取 EDA 外壳
            </button>
            <input
              hidden
              ref={file}
              type="file"
              accept=".step,.stp"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void run('import', f.name, f);
                e.target.value = '';
              }}
            />
            <button className={button} disabled={!!busy} onClick={() => file.current?.click()}>
              <FileUp size={14} /> 导入 STEP
            </button>
            {!!(window as Picker).showOpenFilePicker && (
              <button className={button} disabled={!!busy} onClick={() => void linkStep()}>
                <Link2 size={14} /> 链接 STEP
              </button>
            )}
            {link && (
              <button
                className={button}
                title={linkedName}
                disabled={!!busy}
                onClick={() => void linkStep(link)}
              >
                <RotateCcw size={13} /> 重新读取链接
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span
              className={
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ' +
                (syncConnected
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-slate-50 text-slate-500 border-slate-200')
              }
              title="与后端 /api/cad/events SSE 实时联动，主 Agent 建模完毕自动载入"
            >
              <Radio size={11} className={syncConnected ? 'animate-pulse text-emerald-600' : ''} />
              {syncConnected ? '主 Agent 已联动' : '离线模式'}
            </span>
            {project && (
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1">
                <Cpu size={13} className="text-blue-600" />
                {project.name} · {project.board.widthMm} × {project.board.heightMm} mm
              </span>
            )}
          </div>
        </div>

        {/* Interactive Assembly Control Toolbar */}
        {current && isAssemblyCapable && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 bg-slate-900 text-slate-100 text-[11px] border-b border-slate-800">
            <div className="inline-flex rounded bg-slate-800 p-0.5">
              <button
                type="button"
                className={
                  'px-2 py-0.5 rounded font-medium transition-colors ' +
                  (viewMode === 'assembly' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white')
                }
                onClick={() => setViewMode('assembly')}
              >
                装配视图
              </button>
              <button
                type="button"
                className={
                  'px-2 py-0.5 rounded font-medium transition-colors ' +
                  (viewMode === 'preview' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white')
                }
                onClick={() => setViewMode('preview')}
              >
                合并预览
              </button>
            </div>

            {viewMode === 'assembly' && (
              <>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-300">爆炸间距</span>
                  <input
                    type="range"
                    aria-label="爆炸间距"
                    min={0}
                    max={32}
                    step={1}
                    value={explodeMm}
                    onChange={(e) => setExplodeMm(Number(e.target.value))}
                    className="w-24 accent-cyan-400"
                  />
                  <span className="w-9 font-mono text-cyan-300">{explodeMm}mm</span>
                  <button
                    type="button"
                    className="rounded bg-slate-800 hover:bg-slate-700 px-1.5 py-0.5 text-slate-200"
                    onClick={() => setExplodeMm(0)}
                  >
                    闭合
                  </button>
                  <button
                    type="button"
                    className="rounded bg-slate-800 hover:bg-slate-700 px-1.5 py-0.5 text-slate-200"
                    onClick={() => setExplodeMm(16)}
                  >
                    爆炸
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setXrayShell((v) => !v)}
                  className={
                    'inline-flex items-center gap-1 rounded px-2 py-0.5 border transition-colors ' +
                    (xrayShell
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white')
                  }
                >
                  {xrayShell ? <Eye size={12} /> : <EyeOff size={12} />} X-Ray 半透明
                </button>

                <div className="flex items-center gap-1">
                  {([
                    ['base', '底壳'],
                    ['lid', '上盖'],
                    ['pcb', 'PCB'],
                    ...(hasOptics ? ([['optics', '屏/棱镜']] as const) : []),
                  ] as Array<[keyof CadAssemblyVisibility, string]>).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => togglePart(k)}
                      className={
                        'rounded px-2 py-0.5 border transition-colors ' +
                        (visibility[k]
                          ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                          : 'bg-slate-800 border-slate-700 text-slate-400 line-through')
                      }
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="ml-auto flex items-center gap-1">
              {([
                ['iso', '等轴测'],
                ['front', '前'],
                ['back', '后'],
                ['top', '俯'],
              ] as Array<[CadCameraPreset['view'], string]>).map(([v, lbl]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setCameraPreset((prev) => ({ view: v, seq: prev.seq + 1 }))}
                  className="rounded bg-slate-800 hover:bg-slate-700 px-1.5 py-0.5 text-slate-200"
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        )}

        {syncToast && (
          <div role="status" className="px-4 py-1.5 text-emerald-800 bg-emerald-50 text-xs border-b border-emerald-100 flex items-center gap-1.5">
            <CheckCircle2 size={13} className="text-emerald-600" />
            {syncToast}
          </div>
        )}
        {error && (
          <div role="alert" className="px-4 py-2 text-rose-700 bg-rose-50 text-xs border-b border-rose-100">
            {error}
          </div>
        )}
        {isViewingCrossProject && (
          <div className="text-xs text-amber-900 bg-amber-50 px-4 py-1.5 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              当前正在查看其他工程的 3D 模型（<strong>{current?.label}</strong>），并非当前工程「
              <strong>{project?.name || '未命名'}</strong>」。
            </span>
            <button
              type="button"
              onClick={() => {
                const own = getPreferredModel(projectModels);
                if (own) selectModel(own);
                else setSelectedId('');
              }}
              className="px-2 py-0.5 rounded border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-medium text-[11px]"
            >
              {projectModels.length > 0 ? '切回当前工程模型' : '清空视图'}
            </button>
          </div>
        )}

        <div className="flex-1 min-h-0 relative grid place-items-center bg-[#0f1c2e] text-slate-300">
          {current ? (
            <CadPreview
              url={url(previewFallbackFile)}
              baseUrl={current.assembly?.hasBase ? url('base.stl') : undefined}
              lidUrl={current.assembly?.hasLid ? url('lid.stl') : undefined}
              pcbUrl={current.assembly?.hasPcbStl ? url('pcb.stl') : undefined}
              spec={current.spec}
              project={project}
              viewMode={viewMode}
              explodeMm={explodeMm}
              xrayShell={xrayShell}
              visibility={visibility}
              cameraPreset={cameraPreset}
            />
          ) : (
            <div className="max-w-md text-center text-sm leading-7 px-6 space-y-3">
              <Sparkles size={42} strokeWidth={1.3} className="mx-auto text-teal-300" />
              <h2 className="text-lg font-semibold text-white">
                {project
                  ? `当前工程「${project.name}」暂无 3D 外壳模型`
                  : 'AI 按用途 PCB 外壳建模与 3D 装配'}
              </h2>
              <p className="text-xs text-slate-300 leading-6">
                {project ? (
                  <>
                    板框尺寸 <span className="font-mono text-cyan-300">{project.board.widthMm} × {project.board.heightMm} mm</span>。
                    点击下方按钮即可按用途一键为当前工程生成外壳，不会混显其他工程的模型。
                  </>
                ) : (
                  <>
                    在右侧输入产品用途或选择预设一键生成外壳；当外部主 Agent 在{' '}
                    <code className="text-cyan-300">designs/&lt;工程&gt;/enclosure/</code> 完成建模时，本页会自动同步。
                  </>
                )}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => void generateByPurpose()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 text-xs font-semibold disabled:opacity-45"
                >
                  <Sparkles size={14} /> AI 一键为当前工程生成外壳
                </button>
                {otherModels.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const hit = otherModels.find((m) => m.id === e.target.value);
                      if (hit) selectModel(hit);
                      e.target.value = '';
                    }}
                    className="rounded-lg bg-slate-800/90 border border-slate-600 text-slate-200 px-2.5 py-2 text-xs max-w-[230px]"
                  >
                    <option value="">临时查看其他工程模型 ({otherModels.length})…</option>
                    {otherModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          )}
          {busy && (
            <div role="status" className="absolute top-3 rounded-md bg-slate-950/85 text-white px-3.5 py-2 text-xs">
              {busy} · 正在处理…
            </div>
          )}
          {current && (
            <div className="absolute bottom-3 left-4 text-xs text-slate-300/90 pointer-events-none flex items-center gap-2">
              <span>左键拖动旋转 · 滚轮缩放 · 右键平移</span>
              {viewMode === 'assembly' && isAssemblyCapable && (
                <span className="text-cyan-300/90">
                  · 颜色：蓝=底壳 / 灰=上盖 / 绿=PCB{hasOptics ? ' / 冰蓝=屏与棱镜' : ''}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs border-t border-slate-100 bg-slate-50/50">
          {current ? (
            <>
              <div className="flex items-center gap-2 min-w-0 max-w-[66%]">
                <select
                  className="max-w-[320px] border border-slate-200 bg-white rounded-md px-2.5 py-1.5 text-xs"
                  aria-label="模型版本"
                  disabled={!!busy}
                  value={current.id}
                  onChange={(e) => {
                    if (!e.target.value) {
                      setSelectedId('');
                      return;
                    }
                    const hit = history.find((m) => m.id === e.target.value);
                    selectModel(hit);
                  }}
                >
                  {projectModels.length > 0 && (
                    <optgroup label={`当前工程模型 (${projectModels.length})`}>
                      {projectModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id === current.id ? '● ' : ''}
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {otherModels.length > 0 && (
                    <optgroup label={`其他工程模型 (${otherModels.length})`}>
                      {otherModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id === current.id ? '● ' : ''}
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!project && history.map((m, i) => (
                    <option key={m.id} value={m.id}>
                      {i === currentIndex ? '● ' : ''}
                      {m.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setSelectedId('')}
                  className="shrink-0 rounded-md border border-slate-200 bg-white hover:bg-slate-100 px-2 py-1 text-[11px] text-slate-600"
                  title="清空当前 3D 预览"
                >
                  清空视图
                </button>
                {badge && (
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                    {badge.text}
                  </span>
                )}
              </div>
              <span className="text-slate-600 font-mono">
                {current.solids} 个实体 · {current.size.join(' × ')} mm
                {current.triangleCounts ? ` · ${current.triangleCounts.preview} 三角面` : ''}
              </span>
            </>
          ) : (
            <span className="text-slate-500">
              {project ? `当前工程「${project.name}」尚未生成 3D 外壳模型` : '尚未生成或载入 3D 外壳模型'}
            </span>
          )}
        </div>
      </section>

      <aside className="overflow-y-auto bg-white rounded-xl border border-slate-200 p-4 space-y-4 text-sm">
        <div className="flex rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            className={
              'flex-1 py-1.5 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors ' +
              (panelTab === 'purpose' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900')
            }
            onClick={() => setPanelTab('purpose')}
          >
            <Sparkles size={13} /> 装配 / AI 按用途
          </button>
          <button
            type="button"
            className={
              'flex-1 py-1.5 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors ' +
              (panelTab === 'step_cad' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900')
            }
            onClick={() => setPanelTab('step_cad')}
          >
            <Wrench size={13} /> STEP 改模 / 开孔
          </button>
        </div>

        {panelTab === 'purpose' ? (
          <div className="space-y-3.5">
            {current && (
              <div className="space-y-2.5 rounded-lg bg-slate-50 border border-slate-200 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 truncate">{current.label}</span>
                  {badge && (
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                      {badge.text}
                    </span>
                  )}
                </div>
                {current.sourcePath && (
                  <div className="flex items-center gap-1 text-[11px] text-slate-500 font-mono truncate" title={current.sourcePath}>
                    <FolderOpen size={11} className="shrink-0" />
                    <span>{current.sourcePath}</span>
                  </div>
                )}

                {activeSpec && (
                  <div className="space-y-2 text-[11px] text-slate-700 border-t border-slate-200/80 pt-2">
                    <div className="flex items-center justify-between font-semibold text-slate-900">
                      <span className="inline-flex items-center gap-1">
                        <Printer size={12} className="text-emerald-600" /> 结构与装配规格
                      </span>
                      {activeSpec.presetName && (
                        <span className="text-blue-700">{activeSpec.presetName.split('（')[0]}</span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1 text-slate-600">
                      <div>
                        外尺寸：
                        {activeSpec.outer
                          ? `${activeSpec.outer.lengthXMm}×${activeSpec.outer.widthYMm}×${activeSpec.outer.totalHeightZMm} mm`
                          : `${current.size.join('×')} mm`}
                      </div>
                      <div>
                        PCB：{activeSpec.board ? `${activeSpec.board.widthMm}×${activeSpec.board.heightMm}×${activeSpec.board.thicknessMm} mm` : '—'}
                      </div>
                      <div>安装柱：{activeSpec.mountingHoles?.length ?? 0} 根 M3</div>
                      <div>外壳开口：{activeSpec.cutouts?.length ?? 0} 处</div>
                      {activeSpec.lcdWindow && (
                        <div>屏幕窗：{activeSpec.lcdWindow.widthMm}×{activeSpec.lcdWindow.heightMm} mm</div>
                      )}
                      {activeSpec.prismHolder && (
                        <div>棱镜座：{activeSpec.prismHolder.prismMm?.join('×')} mm</div>
                      )}
                      {activeSpec.printEstimate && (
                        <>
                          <div>估算耗材：约 {activeSpec.printEstimate.estimatedWeightGrams} g</div>
                          <div>预计时长：{activeSpec.printEstimate.estimatedPrintMinutes} 分钟</div>
                        </>
                      )}
                    </div>
                    {activeSpec.printEstimate?.recommendedMaterial && (
                      <div className="text-slate-600">
                        推荐耗材：<strong className="text-slate-800">{activeSpec.printEstimate.recommendedMaterial}</strong>
                      </div>
                    )}
                    {activeSpec.engineeringNotes && activeSpec.engineeringNotes.length > 0 && (
                      <ul className="space-y-1 text-slate-600 border-t border-slate-200/80 pt-1.5">
                        {activeSpec.engineeringNotes.slice(0, 4).map((n, idx) => (
                          <li key={idx} className="flex items-start gap-1">
                            <CheckCircle2 size={11} className="text-emerald-600 shrink-0 mt-0.5" />
                            <span>{n}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <div className="border-t border-slate-200/80 pt-2 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-800 flex items-center gap-1">
                    <Download size={12} className="text-blue-600" /> 模型文件下载
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {downloadableFiles.map((f) => (
                      <a className={button} key={f} href={downloadUrl(f)} download>
                        <Download size={11} /> {FILE_LABELS[f] || f}
                      </a>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-1.5 border-t border-slate-100 pt-3">
              <label className="text-xs font-semibold text-slate-800 block">
                1. 描述使用场景 / 产品用途（新建外壳）
              </label>
              <textarea
                rows={2}
                value={purposeText}
                onChange={(e) => {
                  setPurposeText(e.target.value);
                  setSelectedPreset('');
                }}
                placeholder="例如：户外防水蜂箱监测盒，需要安装耳与防雨密封盖；或：6通道光电计数全包裹壳，底面电容留4.5mm..."
                className="w-full rounded-lg border border-slate-200 p-2 text-xs text-slate-800 focus:outline-none focus:border-blue-400"
              />
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={!!busy}
                    onClick={() => applyPresetDefaults(p)}
                    className={
                      'px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ' +
                      (selectedPreset === p.id
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-blue-50 hover:border-blue-200')
                    }
                    title={p.summary}
                  >
                    {p.shortName}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">2. 结构参数 (mm)</span>
                <span className="text-[11px] text-slate-500">
                  {project ? '已同步活动 PCB 尺寸' : '手动尺寸'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-slate-600">
                  PCB 长度 X
                  <input
                    type="number"
                    step="0.5"
                    value={boardW}
                    onChange={(e) => setBoardW(e.target.value)}
                    className="mt-0.5 block w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
                  />
                </label>
                <label className="text-[11px] text-slate-600">
                  PCB 宽度 Y
                  <input
                    type="number"
                    step="0.5"
                    value={boardH}
                    onChange={(e) => setBoardH(e.target.value)}
                    className="mt-0.5 block w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
                  />
                </label>
                <label className="text-[11px] text-slate-600">
                  侧壁厚度
                  <input
                    type="number"
                    step="0.2"
                    value={wallMm}
                    onChange={(e) => setWallMm(e.target.value)}
                    className="mt-0.5 block w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
                  />
                </label>
                <label className="text-[11px] text-slate-600">
                  单侧装配间隙
                  <input
                    type="number"
                    step="0.1"
                    value={clearanceMm}
                    onChange={(e) => setClearanceMm(e.target.value)}
                    className="mt-0.5 block w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
                  />
                </label>
                <label className="text-[11px] text-slate-600">
                  板底净空 (弯折件)
                  <input
                    type="number"
                    step="0.5"
                    value={bottomHeadroomMm}
                    onChange={(e) => setBottomHeadroomMm(e.target.value)}
                    className="mt-0.5 block w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
                  />
                </label>
                <label className="text-[11px] text-slate-600">
                  板顶净空 (器件高)
                  <input
                    type="number"
                    step="1"
                    value={topHeadroomMm}
                    onChange={(e) => setTopHeadroomMm(e.target.value)}
                    className="mt-0.5 block w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
                  />
                </label>
                <label className="text-[11px] text-slate-600">
                  底板 / 上盖厚
                  <div className="mt-0.5 grid grid-cols-2 gap-1">
                    <input
                      type="number"
                      step="0.2"
                      value={bottomMm}
                      onChange={(e) => setBottomMm(e.target.value)}
                      className="rounded-md border border-slate-200 px-1.5 py-1 text-xs text-slate-900"
                      title="底板厚度"
                    />
                    <input
                      type="number"
                      step="0.2"
                      value={topMm}
                      onChange={(e) => setTopMm(e.target.value)}
                      className="rounded-md border border-slate-200 px-1.5 py-1 text-xs text-slate-900"
                      title="上盖厚度"
                    />
                  </div>
                </label>
                <label className="text-[11px] text-slate-600">
                  贯穿光耦通道数
                  <input
                    type="number"
                    min={0}
                    max={12}
                    value={channelCount}
                    onChange={(e) => setChannelCount(e.target.value)}
                    className="mt-0.5 block w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-3 pt-1 text-xs text-slate-700">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mountingEars}
                    onChange={(e) => setMountingEars(e.target.checked)}
                  />
                  外伸 M4 安装耳
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sealLip}
                    onChange={(e) => setSealLip(e.target.checked)}
                  />
                  上盖止口唇边
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ventSlots}
                    onChange={(e) => setVentSlots(e.target.checked)}
                  />
                  侧壁散热槽
                </label>
              </div>
            </div>

            <button
              type="button"
              className={primary}
              disabled={!!busy}
              onClick={() => void generateByPurpose()}
            >
              <Sparkles size={14} /> 生成 3D 外壳并实时预览
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">STEP 实体改模</h2>
              <span className="text-xs text-slate-500">单位 mm</span>
            </div>
            <div className="flex rounded-lg bg-slate-100 p-1">
              {(['enclosure', 'bore'] as const).map((k) => (
                <button
                  key={k}
                  disabled={!!busy}
                  aria-pressed={mode === k}
                  className={
                    'flex-1 py-1.5 rounded-md text-xs ' +
                    (mode === k ? 'bg-white text-blue-700 shadow-xs' : '')
                  }
                  onClick={() => {
                    setMode(k);
                    setPlan('');
                  }}
                >
                  {k === 'bore' ? '零件开孔' : '底壳与上盖'}
                </button>
              ))}
            </div>
            {mode === 'enclosure' ? (
              <>
                <p className="text-xs leading-5 text-slate-600">
                  按当前导入的 STEP 实体包围盒生成矩形壳和平盖（需本机 CadQuery 环境）。
                </p>
                <div className="flex gap-2">
                  <select
                    disabled={!!busy}
                    value={goal}
                    onChange={(e) => {
                      setGoal(e.target.value);
                      setPlan('');
                    }}
                    className="border border-slate-200 rounded-md px-2 text-xs flex-1"
                    aria-label="建模目标"
                  >
                    {['预留装配空间', '减小外形', '增加刚度'].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                  <button
                    className={button}
                    disabled={!current || current.operation === 'purpose_enclosure' || !!busy}
                    onClick={() => void run('plan', 'Codex 建模建议')}
                  >
                    AI 建议参数
                  </button>
                </div>
                {plan && <p className="text-xs bg-blue-50 text-blue-800 p-3 rounded-lg leading-5">{plan}</p>}
              </>
            ) : (
              <>
                {(current?.operation === 'enclosure' || current?.operation === 'agent_assembly') && (
                  <select
                    value={part}
                    className="p-2 border rounded w-full text-xs"
                    aria-label="选择零件"
                    onChange={(e) => setPart(e.target.value)}
                  >
                    <option value="lid.step">上盖</option>
                    <option value="base.step">底壳</option>
                  </select>
                )}
                <p className="text-xs text-slate-600">
                  以零件包围盒最小 X、Y 为原点，沿 Z 轴贯穿。仅输出修改后的单个零件。
                </p>
              </>
            )}
            <div className="grid grid-cols-2 gap-3">
              {fields.map((k) => (
                <label className="text-xs text-slate-600" key={k}>
                  {labels[k]}
                  <input
                    type="number"
                    step="any"
                    min={0}
                    disabled={!!busy}
                    className="block w-full rounded-md border border-slate-200 mt-1 p-2 text-sm text-slate-900"
                    value={params[k]}
                    onChange={(e) => {
                      setParams({ ...params, [k]: e.target.value });
                      setPlan('');
                    }}
                  />
                </label>
              ))}
            </div>
            <button
              className={primary}
              disabled={
                !current ||
                current.operation === 'purpose_enclosure' ||
                !!busy ||
                fields.some((k) => !params[k])
              }
              onClick={() => void run(mode, mode === 'bore' ? '贯穿孔零件' : '底壳与上盖')}
            >
              生成新版本
            </button>
            {current && current.operation !== 'purpose_enclosure' && (
              <div className="flex flex-wrap gap-2">
                {downloadableFiles.map((f) => (
                  <a className={button} key={f} href={downloadUrl(f)} download>
                    <Download size={13} /> {FILE_LABELS[f] || f}
                  </a>
                ))}
              </div>
            )}
            <div className="text-xs text-slate-600 leading-5 space-y-2 border-t border-slate-200 pt-4">
              <b>SolidWorks / Fusion 360 联动</b>
              <p>
                在 CAD 中导出 STEP 并链接，或直接下载左侧「装配 / AI 按用途」中的 Build123d / OpenSCAD 参数化脚本在外部 CAD 继续编辑。
              </p>
              <div className="flex gap-3">
                <a download className="text-blue-700 hover:underline" href="/cad/FusionStepLink.zip">
                  Fusion 脚本
                </a>
                <a download className="text-blue-700 hover:underline" href="/cad/SolidWorksStepLink.bas">
                  SolidWorks 宏
                </a>
              </div>
              <a
                className="text-blue-700 hover:underline block"
                href="https://prodocs.lceda.cn/cn/pcb/place-3d-shell-outline/"
                target="_blank"
                rel="noreferrer"
              >
                嘉立创外壳绘制指南 ↗
              </a>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

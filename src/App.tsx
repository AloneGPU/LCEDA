import { assertStageAllowed } from './engine/workflowMode';
import {CorrectionDialog} from './components/CorrectionDialog';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderUp,
  Download,
  RefreshCw,
  AlertOctagon,
  AlertTriangle,
  Plus,
  Cpu,
  FileCode2,
  Undo2,
  CircuitBoard,
  PanelRight,
  ShieldCheck,
  BookOpen,
  Sliders,
  Terminal,
  Sparkles,
} from 'lucide-react';
import {
  applyDesignDrawing,
  applyDesignPatch,
  parseEasyEdaFile,
  runCoDesignAuditWithReport,
} from './lib/edaAnalyzer';
import { downloadAgentSkillZip } from './lib/skillBundleBuilder';
import { SchematicPcbCanvas } from './components/SchematicPcbCanvas';
import { ComponentInsightCard } from './components/ComponentInsightCard';
import { applyLiveEdits, type LiveEditOp } from './lib/lcedaApply';
import { AgentPanel } from './components/AgentPanel';
import { AuditReportView } from './components/AuditReportView';
import { BoardReviewView } from './components/BoardReviewView';
import { DatasheetReaderView } from './components/DatasheetReaderView';
import { CliMcpBridgeView } from './components/CliMcpBridgeView';
import { SkillDesignerView } from './components/SkillDesignerView';
import { EproLearningView } from './components/EproLearningView';
import { LlmConfigModal } from './components/LlmConfigModal';
import { useChatMemory } from './hooks/useChatMemory';
import { applyRepair, locateInEditor, proposeRepair } from './lib/officialApiClient';
import { locateRequestForFinding } from './lib/officialLocator';
import { buildAssemblyDecisionCsv, circuitInsightForComponent, type AssemblyDecision } from './lib/circuitInsight';
import { buildComponentInsightShareHtml } from './lib/componentInsightShare';
import type { ComponentModelComparison } from './lib/circuitInsight';
import type {
  AgentMessage,
  AuditFinding,
  CustomFabConstraints,
  CustomSkillProfile,
  DatasheetSpec,
  DesignDrawingAction,
  DesignPatchAction,
  EdaProject,
  LiveOptimizationReport,
  LlmClientConfig,
  PreTapeoutReviewReport,
  SnapshotEntry,

  WorkflowMode,
} from './types/eda';

const LS_PROJECTS_KEY = 'lceda_local_projects_v1';
const LS_DATASHEETS_KEY = 'lceda_local_datasheets_v1';
const LS_SKILLS_KEY = 'lceda_local_skills_v1';
const LS_LLM_CONFIG_KEY = 'lceda_llm_config_v1';
const LS_ACTIVE_PROJECT_KEY = 'lceda_active_project_id_v1';
const LS_ACTIVE_SKILL_KEY = 'lceda_active_skill_id_v1';
const LS_ASSEMBLY_DECISIONS_KEY = 'lceda_assembly_decisions_v1';
const LS_WORKFLOW_MODE_KEY = 'lceda_workflow_mode_v1';

function loadLocalJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocalJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore localStorage quota exceeded on very large captures
  }
}


const CadWorkbench = React.lazy(() => import('./components/CadWorkbench'));
const LcscMallView = React.lazy(() => import('./components/LcscMallView'));
const WarehouseView = React.lazy(() => import('./components/WarehouseView'));

type DesktopTab = 'mechanical' | 'lcsc' | 'warehouse' | 'canvas' | 'audit' | 'learn' | 'datasheet' | 'skill';


export default function App() {
  const [projects, setProjects] = useState<EdaProject[]>(() => loadLocalJson<EdaProject[]>(LS_PROJECTS_KEY, []));
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    const saved = loadLocalJson<EdaProject[]>(LS_PROJECTS_KEY, []);
    const storedActive = loadLocalJson<string | null>(LS_ACTIVE_PROJECT_KEY, null);
    // Keep the conversation key even if the larger project payload failed to persist.
    if (storedActive && (!saved.length || saved.some(p => p.id === storedActive))) return storedActive;
    return saved[0]?.id ?? null;
  });
  const [standaloneDatasheets, setStandaloneDatasheets] = useState<DatasheetSpec[]>(() =>
    loadLocalJson<DatasheetSpec[]>(LS_DATASHEETS_KEY, [])
  );
  const [customSkills, setCustomSkills] = useState<CustomSkillProfile[]>(() =>
    loadLocalJson<CustomSkillProfile[]>(LS_SKILLS_KEY, [])
  );
  const [activeSkillId, setActiveSkillId] = useState<string | null>(() =>
    loadLocalJson<string | null>(LS_ACTIVE_SKILL_KEY, null)
  );
  const [snapshotsByProject, setSnapshotsByProject] = useState<Record<string, SnapshotEntry[]>>({});
  const [llmConfig, setLlmConfig] = useState<LlmClientConfig | null>(() =>
    loadLocalJson<LlmClientConfig | null>(LS_LLM_CONFIG_KEY, null)
  );
  const [llmModalOpen, setLlmModalOpen] = useState(false);

  const [activeTab, setActiveTab] = useState<DesktopTab>('canvas');
  const [lcscQuoteSeed, setLcscQuoteSeed] = useState(0);
  const [cadOpened,setCadOpened] = useState(false);
  useEffect(() => { if (activeTab === 'mechanical') setCadOpened(true); },[activeTab]);
  useEffect(() => {
    const syncHash = () => {
      if (window.location.hash === '#lcsc') setActiveTab('lcsc');
      else if (window.location.hash === '#warehouse') setActiveTab('warehouse');
      else if (window.location.hash === '#mechanical' || window.location.hash === '#cad') setActiveTab('mechanical');
    };
    syncHash();
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);
  const [agentHidden, setAgentHidden] = useState(false);
  const [agentWidth, setAgentWidth] = useState(416);
  const [capturing, setCapturing] = useState(false);
  const captureLock = useRef(false);
  const [skillSubTab, setSkillSubTab] = useState<'designer' | 'cli'>('designer');
  const [canvasSubView, setCanvasSubView] = useState<'workbench' | 'topology'>('workbench');
  const [drcRefreshing, setDrcRefreshing] = useState(false);
  const [auditSubMode, setAuditSubMode] = useState<'board-review' | 'rule-list'>('board-review');


  const [selectedDesignator, setSelectedDesignator] = useState<string | null>(null);
  const [selectedNet, setSelectedNet] = useState<string | null>(null);
  const [assemblyDecisions, setAssemblyDecisions] = useState<Record<string, AssemblyDecision>>(() =>
    loadLocalJson<Record<string, AssemblyDecision>>(LS_ASSEMBLY_DECISIONS_KEY, {})
  );

  const { messagesByKey, setMessagesByKey } = useChatMemory({
    activeProjectId,
    activeSkillId,
    onRecoverProjectId: (id) => setActiveProjectId(current => current ?? (projects.some(p => p.id === id) || !projects.length ? id : projects[0].id)),
    onRecoverSkillId: (id) => setActiveSkillId(id),
  });
  const [workflowMode, setWorkflowMode] = useState<WorkflowMode>(() => {
    try {
      const saved = localStorage.getItem(LS_WORKFLOW_MODE_KEY);
      if (
        saved === 'full_stack' ||
        saved === 'sch_only' ||
        saved === 'sch_review_fix' ||
        saved === 'sch_and_layout_human_route'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage error
    }
    return 'full_stack';
  });
  const handleChangeWorkflowMode = (mode: WorkflowMode) => {
    setWorkflowMode(mode);
    try {
      localStorage.setItem(LS_WORKFLOW_MODE_KEY, mode);
    } catch {
      // Ignore storage error
    }
  };
  const [agentRunning, setAgentRunning] = useState(false);

  // Default to the same origin: `server.ts` now serves the bridge routes itself,
  // so the workbench works with a single process (no second terminal needed).
  // A user can still point this at the standalone `local-bridge.mjs` (49731).
  const [bridgeUrl, setBridgeUrl] = useState(() =>
    typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)
      ? `${window.location.origin}/api/bridge`
      : 'http://127.0.0.1:49731'
  );
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [cliLogs, setCliLogs] = useState<Array<{ id: string; command: string; output: string; ok: boolean }>>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [liveEditBusy, setLiveEditBusy] = useState(false);
  const [syncToEdaBusy, setSyncToEdaBusy] = useState(false);
  const [optimizingLoop, setOptimizingLoop] = useState(false);
  const [preTapeoutBusy, setPreTapeoutBusy] = useState(false);
  const [autoSyncToEda, setAutoSyncToEda] = useState(false);
  const [syncedProjectIds, setSyncedProjectIds] = useState<Set<string>>(() => new Set());
  const syncInFlightRef = useRef(false);
  /** Round-trip to the editor for official locate / repair is in flight. */
  const [officialBusy, setOfficialBusy] = useState(false);


  const projectFileInputRef = useRef<HTMLInputElement>(null);


  const activeProject = useMemo(
    () => (activeProjectId ? projects.find((p) => p.id === activeProjectId) ?? null : null),
    [projects, activeProjectId]
  );

  const activeSkill = useMemo(
    () => (activeSkillId ? customSkills.find((s) => s.id === activeSkillId) ?? null : null),
    [customSkills, activeSkillId]
  );

  const activeSnapshots = activeProject ? snapshotsByProject[activeProject.id] ?? [] : [];
  const currentSnapshotId = activeProject
    ? activeSnapshots[0]?.snapshotId ?? `snap-${activeProject.id.slice(-6)}-v0`
    : undefined;

  const reportBundle = useMemo(
    () => (activeProject ? runCoDesignAuditWithReport(activeProject, currentSnapshotId, activeSkill) : null),
    [activeProject, currentSnapshotId, activeSkill]
  );
  const hasDesign = !!activeProject && !!(activeProject.schematic.components.length || activeProject.pcb.footprints.length || activeProject.pcb.tracks.length);
  const lastDrc = activeProject?.capture?.pcbDocumentId ? activeProject.capture.officialDrc : null;
  const findings = reportBundle?.findings ?? [];
  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  const messageKey = activeProject?.id ?? activeProjectId ?? '__workspace_empty__';
  const activeMessages = messagesByKey[messageKey] ?? [];
  const activeDatasheets = activeProject?.datasheets ?? standaloneDatasheets;

  const showNotice = (msg: string) => {
    setStatusNotice(msg);
    setTimeout(() => setStatusNotice(null), 5000);
  };


  // Local persistence (projects, datasheets, custom skills, chat history)
  useEffect(() => {
    saveLocalJson(LS_PROJECTS_KEY, projects.slice(0, 8));
  }, [projects]);

  useEffect(() => {
    saveLocalJson(LS_DATASHEETS_KEY, standaloneDatasheets);
  }, [standaloneDatasheets]);

  useEffect(() => {
    saveLocalJson(LS_SKILLS_KEY, customSkills);
  }, [customSkills]);

  useEffect(() => {
    saveLocalJson(LS_ACTIVE_PROJECT_KEY, activeProjectId);
  }, [activeProjectId]);

  useEffect(() => {
    saveLocalJson(LS_ACTIVE_SKILL_KEY, activeSkillId);
  }, [activeSkillId]);

  useEffect(() => {
    saveLocalJson(LS_ASSEMBLY_DECISIONS_KEY, assemblyDecisions);
  }, [assemblyDecisions]);

  // Probe the bridge without automatically importing a live design.
  useEffect(() => {
    let cancelled = false;
    fetch(`${bridgeUrl.replace(/\/$/, '')}/health`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const ok = Boolean(data?.connected);
        setBridgeConnected(ok);
      })
      .catch(() => {
        if (!cancelled) setBridgeConnected(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridgeUrl]);

  const [probeRevision, setProbeRevision] = useState(0);
  const [sessions,setSessions]=useState<{sessionId:string;title?:string}[]>([]);
  const [captureSession,setCaptureSession]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    fetch('/api/cli/sessions',{signal:controller.signal,cache:'no-store'})
      .then(r=>r.json()).then(data=>{
        if(controller.signal.aborted)return;
        const live=data.sessions.filter((s:{status:string})=>s.status==='alive');
        setSessions(live);
        setCaptureSession(prev=>prev ? (live.some((s:{sessionId:string})=>s.sessionId===prev)?prev:'') : live.length===1?live[0].sessionId:'');
        setBridgeConnected(live.length>0);
      }).catch(()=>{if(!controller.signal.aborted){setSessions([]);setCaptureSession('');setBridgeConnected(false)}});
    return ()=>controller.abort();
  },[probeRevision]);
  const [transactions, setTransactions] = useState<{ schematic: boolean; pcb: boolean; newBoard: boolean } | null>(null);
  const [probeFailed, setProbeFailed] = useState(false);

  useEffect(() => {
    setTransactions(null);
    setProbeFailed(false);
    if (!bridgeConnected || !captureSession) return;
    const controller = new AbortController();
    fetch('/api/cli/write-readiness?sessionId='+encodeURIComponent(captureSession), { signal: controller.signal, cache: 'no-store' })
      .then(res => res.json())
      .then(data => {
        if (controller.signal.aborted) return;
        if (data.ok && typeof data.schematic === 'boolean' && typeof data.pcb === 'boolean') setTransactions(data);
        else setProbeFailed(true);
      })
      .catch(() => { if (!controller.signal.aborted) setProbeFailed(true); });
    return () => controller.abort();
  }, [bridgeConnected, probeRevision, bridgeUrl,captureSession]);
  const writeStatus = !captureSession ? '请选择采集会话' : !transactions ? (probeFailed ? '无法确认事务支持，请重新检测客户端。' : '正在检测文档事务支持…')
    : !transactions.schematic && !transactions.pcb ? '客户端缺少事务接口，仅可预览。'
    : !transactions.schematic ? '原理图不支持事务，整板同步已停用。可导出网表和 BOM。'
    : !transactions.pcb ? 'PCB 不支持事务，整板同步已停用。' : !transactions.newBoard ? '缺少工程级事务，无法安全新建板卡。' : '';

  const handleToggleAutoSync = () => {
    setAutoSyncToEda((prev) => {
      const next = !prev;
      showNotice(next ? '生成整板后会提示确认，确认后才新建板卡。' : '已关闭同步提醒，可手动提交。');
      return next;
    });
  };

  const updateActiveProject = (updater: (prev: EdaProject) => EdaProject) => {
    if (!activeProject) return;
    const next = updater(activeProject);
    setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? next : p)));
  };



  const handleCreateBlankProject = () => {
    const blank: EdaProject = {
      id: `proj-${Date.now()}`,
      name: `新建生产工程 (${new Date().toLocaleTimeString('zh-CN', { hour12: false })})`,
      description: '空白工业级原理图与 PCB 协同工程，可通过 AI 智能体绘制或从本地嘉立创EDA客户端同步。',
      sourceFormat: 'json',
      board: {
        widthMm: 60,
        heightMm: 45,
        layers: 2,
        minTraceMm: 0.127,
        minSpaceMm: 0.127,
        minDrillMm: 0.3,
      },
      schematic: { components: [], wires: [] },
      pcb: { footprints: [], tracks: [], vias: [], zones: [] },
      datasheets: [...standaloneDatasheets],
    };
    setProjects((prev) => [blank, ...prev]);
    setActiveProjectId(blank.id);
    setActiveTab('canvas');

  };

  const handleExportProjectJson = () => {
    if (!activeProject) return;
    const blob = new Blob([JSON.stringify(activeProject, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeProject.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const pushSnapshot = (proj: EdaProject, actionLabel: string) => {
    setSnapshotsByProject((prev) => {
      const existing = prev[proj.id] ?? [];
      const nextVersion = existing.length + 1;
      const entry: SnapshotEntry = {
        snapshotId: `snap-${proj.id.slice(-6)}-v${nextVersion}`,
        version: nextVersion,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        actionLabel,
        project: structuredClone(proj),
      };
      return {
        ...prev,
        [proj.id]: [entry, ...existing].slice(0, 15),
      };
    });
  };

  const handleRollbackSnapshot = () => {
    if (!activeProject || activeSnapshots.length === 0) return;
    const [latest, ...rest] = activeSnapshots;
    setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? latest.project : p)));
    setSnapshotsByProject((prev) => ({
      ...prev,
      [activeProject.id]: rest,
    }));
    showNotice(`已回滚至快照 ${latest.snapshotId}（撤销：${latest.actionLabel}）`);
  };

  /**
   * Re-captures the live board from 嘉立创EDA (including official pcb_Drc / sch_Drc)
   * and updates the active workspace in-place so every AI or CLI edit reflects real DRC.
   */
  const handleRefreshLiveDrc = async (reason?: string) => {
    if (!captureSession || activeProject?.capture?.sessionId!==captureSession) return alert('请选择快照对应的会话或重新采集');
    if (!bridgeConnected) {
      showNotice('未连接本地嘉立创EDA客户端，无法刷新真机 DRC。');
      return;
    }
    setDrcRefreshing(true);
    try {
      const resp = await fetch('/api/live/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({sessionId:captureSession,expectedDocument:activeProject.capture.pcbDocumentId}),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.project) {
        throw new Error(data.error || '刷新真机画布与 DRC 失败');
      }
      const captured = data.project as EdaProject;
      if (!activeProject?.capture?.pcbDocumentId || activeProject.capture.pcbDocumentId !== captured.capture?.pcbDocumentId)
        throw Error('当前画布与所选快照不匹配，未覆盖工程。请切回对应板卡或单独采集。');
      const merged: EdaProject = {
        ...captured,
        id: activeProject?.id ?? captured.id,
        name: activeProject?.name ?? captured.name,
        datasheets: activeProject?.datasheets?.length ? activeProject.datasheets : [...standaloneDatasheets],
      };
      if (activeProject) {
        setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? merged : p)));
      } else {
        setProjects((prev) => [merged, ...prev]);
        setActiveProjectId(merged.id);
      }
      const freshReport = runCoDesignAuditWithReport(merged, currentSnapshotId, activeSkill);
      const errs = freshReport.findings.filter((f) => f.severity === 'error').length;
      const warns = freshReport.findings.filter((f) => f.severity === 'warning').length;
      showNotice(
        `${reason ? `已完成「${reason}」并` : '已'}采集客户端。工作台规则检查发现  ${errs} 项错误 / ${warns} 项警告（评分 ${freshReport.geometryMetrics.layoutScore}/100）`
      );
    } catch (err) {
      showNotice(`⚠️ 刷新真机 DRC 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDrcRefreshing(false);
    }
  };

  const handleApplyPatch = async (patch: DesignPatchAction) => {
    if (!activeProject) return;
    // When connected to live 嘉立创EDA and the patch maps to a verified real write,
    // push it directly into the editor (transactional command group) and re-capture official DRC.
    if (bridgeConnected) {
      const ops: LiveEditOp[] = [];
      if (patch.changes.updateTrackWidth?.net) {
        ops.push({
          kind: 'setTrackWidth',
          net: patch.changes.updateTrackWidth.net,
          toWidthMm: patch.changes.updateTrackWidth.newWidthMm,
        });
      }
      if (patch.changes.addGndCopperPour) {
        ops.push({
          kind: 'createPour',
          net: 'GND',
          layer: patch.changes.addGndCopperPour.layer === 'TOP' ? 1 : 2,
          insetMm: patch.changes.addGndCopperPour.marginMm,
        });
      }
      if (ops.length > 0) {
        await handleLiveEdit(ops);
        return;
      }
    }
    pushSnapshot(activeProject, patch.label);
    updateActiveProject((prev) => applyDesignPatch(prev, patch));
    showNotice(
      `已应用本地补丁「${patch.label}」${
        bridgeConnected ? '（该类型暂不支持直接写回桌面端，请在嘉立创EDA修改后点「刷新真机 DRC」）' : '，可随时一键回滚'
      }`
    );
  };

  /**
   * Send reviewer decisions back into 嘉立创EDA, then re-read the editor so the
   * board on screen is what the board actually is. Without this the panel was a
   * mock-up: deleting a pour here left the real design untouched.
   */
  const handleLiveEdit = async (ops: LiveEditOp[]) => {
    if (!activeProject) return;
    if (workflowMode !== 'full_stack') { showNotice('此模式仅提供 PCB 修复建议'); return; }
    if (!captureSession || !transactions?.pcb || activeProject.capture?.sessionId !== captureSession || !activeProject.capture?.pcbDocumentId) {
      showNotice('请先采集所选 PCB，确认事务能力后再修改。');return;
    }
    if (!window.confirm(`确认修改所选会话中的「${activeProject.capture.pcbDocumentName || activeProject.name}」？`)) return;
    setLiveEditBusy(true);
    try {
      const out = await applyLiveEdits(ops,{sessionId:captureSession,expectedDocument:activeProject.capture.pcbDocumentId,approved:true});
      if (!out.ok || out.committed !== true || out.rolledBack) throw Error(out.error || out.failed.map(f => f.error).join('、') || '未确认提交，请复核客户端');
      if (out.failed.length) {
        showNotice(`⚠️ 部分写入失败：${out.failed.map((f) => `${f.op}（${f.error}）`).join('；')}`);
      }
      if (out.applied.length) {
        const parts = out.applied.map((a) => {
          const op = String(a.op ?? '');
          if (op === 'deletePours') return `删除铺铜 ${a.removed ?? '未读'} 个`;
          if (op === 'createPour') return `新建 ${a.net ?? '网络未读'}@${a.layer ?? '?'} 铺铜`;
          if (op === 'setTrackWidth') return `改线宽 ${a.changed ?? '未读'} 段`;
          return op;
        });
        showNotice(`已写入嘉立创EDA：${parts.join('，')}`);
      }
      if (out.project) {
        const captured = out.project;
        const merged: EdaProject = {
          ...captured,
          id: activeProject.id,
          name: activeProject.name,
          datasheets: activeProject.datasheets,
        };
        setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? merged : p)));
        const freshReport = runCoDesignAuditWithReport(merged, currentSnapshotId, activeSkill);
        const errs = freshReport.findings.filter((f) => f.severity === 'error').length;
        const warns = freshReport.findings.filter((f) => f.severity === 'warning').length;
        showNotice(`已写入嘉立创EDA，工作台规则复查发现  ${errs} 项错误 / ${warns} 项警告（评分 ${freshReport.geometryMetrics.layoutScore}/100）`);
      }
    } catch (err) {
      showNotice(`⚠️ 写入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLiveEditBusy(false);
    }
  };

  const handleSyncProjectToEda = async (
    mode: 'new_board' | 'current_sch' | 'current_pcb',
    overrideProject?: EdaProject
  ) => {
    const targetProj = overrideProject ?? activeProject;
    if (!targetProj) return;
    if (!bridgeConnected) {
      showNotice('⚠️ 未连接嘉立创EDA客户端，请先点击顶部「检测客户端 CLI」建立连接。');
      return;
    }
    if (!captureSession || (targetProj.capture?.sessionId && targetProj.capture.sessionId!==captureSession)) {
      showNotice('请先选择与工程对应的客户端会话。');return;
    }
    if ((mode === 'new_board' && !transactions?.newBoard) || (mode !== 'current_pcb' && !transactions?.schematic) || (mode !== 'current_sch' && !transactions?.pcb)) {
      showNotice(writeStatus); return;
    }
    if (syncInFlightRef.current) {
      showNotice('⏳ 当前已有同步写入正在嘉立创EDA客户端中执行，请等待本次完成…');
      return;
    }
    if (workflowMode !== 'full_stack' && !(mode === 'current_sch' && workflowMode === 'sch_only')) {
      showNotice('当前协作模式不允许该写入。'); return;
    }
    const destination = mode === 'new_board' ? '在客户端当前工程中新建一块板，保留现有板卡' :
      mode === 'current_sch' ? '向客户端当前原理图追加内容' : '向客户端当前 PCB 追加内容';
    if (!window.confirm(`确认将「${targetProj.name}」写入嘉立创 EDA？\n${destination}。\n请确认当前工程及图页正确。仅本次提交有效。`)) return;
    syncInFlightRef.current = true;
    setSyncToEdaBusy(true);
    const label =
      mode === 'new_board'
        ? '同步原理图 + PCB'
        : mode === 'current_sch'
        ? '当前原理图页'
        : '当前 PCB 页';
    showNotice(`正在提交到嘉立创 EDA（${label}），等待客户端确认…`);
    try {
      const resp = await fetch('/api/cli/sync-project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: targetProj,
          sessionId:captureSession,
          mode,
          workflowMode, approved: true,
          autoConverge: false,
        }),
      });
      const data = await resp.json();
      const val = data?.value && typeof data.value === 'object' ? data.value : data;
      const ok = Boolean(resp.ok && data?.ok && val?.ok !== false);
      setCliLogs((prev) => [
        {
          id: `sync-${Date.now()}`,
          command: `POST /api/cli/sync-project (mode=${mode}, project=${targetProj.name})`,
          output: JSON.stringify(val, null, 2),
          ok,
        },
        ...prev,
      ]);
      if (!ok) {
        const errText =
          val?.error?.message ||
          (typeof val?.error === 'string' ? val.error : null) ||
          data?.error?.message ||
          (typeof data?.error === 'string' ? data.error : null) ||
          '写入失败，请检查嘉立创EDA客户端是否已打开工程（详情见 CLI 日志）';
        showNotice(`⚠️ 同步写入未完成：${errText}`);
        return;
      }
      if (data.routing?.state === 'verified') setSyncedProjectIds((prev) => {
        const next = new Set(prev);
        next.add(targetProj.id);
        return next;
      });
      const conv = data?.convergence as
        | {
            beforeDrcCount?: number;
            afterDrcCount?: number;
            beforeRatlines?: number;
            afterRatlines?: number;
            appliedRepairs?: Array<{ ok: boolean }>;
            report?: LiveOptimizationReport;
          }
        | undefined;
      const drcAfter = conv?.afterDrcCount ?? (typeof val?.officialDrcCount === 'number' ? val.officialDrcCount : null);
      const fixedCnt = conv?.appliedRepairs?.filter((r) => r.ok).length ?? 0;
      const drcText =
        drcAfter === null
          ? ''
          : fixedCnt > 0 || (conv?.report?.rounds?.length ?? 0) > 0
          ? ` · DRC 收敛: ${conv?.beforeDrcCount ?? drcAfter}→${drcAfter}${conv?.afterRatlines !== undefined ? ` · 飞线 ${conv.afterRatlines}` : ''}`
          : ` · 官方 DRC: ${drcAfter}`;
      if (conv?.report) {
        const rep = conv.report;
        const roundMsg: AgentMessage = {
          id: `opt-sync-${Date.now()}`,
          role: 'assistant',
          content: rep.perfect
            ? `客户端复读「${rep.boardName || targetProj.name}」：DRC ${rep.beforeDrcCount} → 0，飞线 ${rep.beforeRatlines} → 0（评分 ${rep.qualityScore}/100）。`
            : `已完成「${rep.boardName || targetProj.name}」${rep.rounds.length} 轮自动收敛优化：DRC ${rep.beforeDrcCount} → ${rep.afterDrcCount}，飞线 ${rep.beforeRatlines} → ${rep.afterRatlines}（评分 ${rep.qualityScore}/100）。请查看下方报告或继续深度优化 / 交由 AI 修改设计。`,
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          optimizationReport: rep,
        };
        setMessagesByKey((prev) => ({
          ...prev,
          [messageKey]: [...(prev[messageKey] ?? []), roundMsg],
        }));
      }
      if (data.routing) {
        const routing = data.routing;
        const detail = routing.mismatches?.slice(0, 4).join('、') || routing.gaps?.slice(0, 6).map((gap: {net:string}) => gap.net).join('、');
        showNotice(routing.state === 'verified'
          ? `本地走线已写入并复读 · ${routing.segments} 段 · 飞线 0 · 官方 DRC 0`
          : routing.state === 'review'
            ? `走线已写入，待复核 · 飞线 ${routing.ratlines ?? '未知'} · 官方 DRC ${routing.drcCount ?? '未知'}`
            : `PCB 布线未完成 · ${routing.reason}${detail ? ' · ' + detail : ''}`);
      } else if (mode === 'new_board') {
        showNotice(

          `已新建「${val.boardName || targetProj.name}」，原理图 ${val.schPlaced ?? "未读"} 个器件，PCB ${val.footprintsPlaced ?? "未读"} 个封装${drcText}。仍需独立复核。`
        );
      } else if (mode === 'current_sch') {
        showNotice(
          `✅ 已写入嘉立创EDA原理图：放置器件 ${val.placedCount ?? '未读'} 个，自动连线 ${val.wiredPins ?? '未读'} 引脚（网络标识 ${val.netFlags ?? '未读'} / 网络端口 ${val.netLabels ?? '未读'}）。`
        );
      } else {
        showNotice(
          `✅ 已写入嘉立创EDA PCB：板框${val.outlineDrawn ? '已绘' : '未绘'}，封装 ${val.footprintsPlaced ?? '未读'} 个，走线段 ${val.trackSegsDrawn ?? '未读'} 条，过孔 ${val.viasDrawn ?? '未读'} 个${drcText}。`
        );
      }
    } catch (err) {
      showNotice(`⚠️ 同步写入异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      syncInFlightRef.current = false;
      setSyncToEdaBusy(false);
    }
  };

  const handleRunContinuousOptimization = async (maxRounds = 4) => {
    if (!bridgeConnected) {
      showNotice('⚠️ 未连接嘉立创EDA客户端，请先点击顶部「检测客户端 CLI」建立连接。');
      return;
    }
    if (optimizingLoop || syncInFlightRef.current) {
      showNotice('⏳ 正在执行真机优化或同步中，请稍候...');
      return;
    }
    if (workflowMode !== 'full_stack' || !activeProject) { showNotice('请在全栈模式打开工程后再优化。'); return; }
    if(!captureSession || !transactions?.pcb || activeProject.capture?.sessionId!==captureSession || !activeProject.capture?.pcbDocumentId){
      showNotice('当前快照与所选会话不一致，请重新采集后再优化。');return;
    }
    if (!window.confirm('将重新采集客户端当前 PCB，并尝试修改线宽和铺铜。请确认图页已选对且已备份。')) return;
    setOptimizingLoop(true);
    showNotice('正在复核 DRC、飞线和可修复的线宽与铺铜问题…');
    try {
      const resp = await fetch('/api/cli/optimize-loop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          sessionId:captureSession, maxRounds, workflowMode, approved: true,
          customSkill: activeSkill,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok || !data?.report) {
        throw new Error(data?.error || '闭环优化执行失败');
      }
      const rep = data.report as LiveOptimizationReport;
      setCliLogs((prev) => [
        {
          id: `opt-${Date.now()}`,
          command: `POST /api/cli/optimize-loop (maxRounds=${maxRounds})`,
          output: JSON.stringify(rep, null, 2),
          ok: true,
        },
        ...prev,
      ]);
      const optMsg: AgentMessage = {
        id: `opt-msg-${Date.now()}`,
        role: 'assistant',
        content: rep.perfect
          ? `✅ 本次客户端复读结果：DRC ${rep.beforeDrcCount} → 0，飞线 ${rep.beforeRatlines} → 0（评分 ${rep.qualityScore}/100）。`
          : `已完成 ${rep.rounds.length} 轮持续检错与优化：DRC ${rep.beforeDrcCount} → ${rep.afterDrcCount}，飞线 ${rep.beforeRatlines} → ${rep.afterRatlines}（评分 ${rep.qualityScore}/100）。`,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        optimizationReport: rep,
      };
      setMessagesByKey((prev) => ({
        ...prev,
        [messageKey]: [...(prev[messageKey] ?? []), optMsg],
      }));
      showNotice(
        rep.perfect
          ? `客户端复读 DRC ${rep.afterDrcCount} · 飞线 ${rep.afterRatlines} · 评分 ${rep.qualityScore}/100`
          : `⚙️ 已优化 ${rep.rounds.length} 轮：DRC ${rep.beforeDrcCount}→${rep.afterDrcCount} · 飞线 ${rep.beforeRatlines}→${rep.afterRatlines}（见对话区详情）`
      );
    } catch (err) {
      showNotice(`⚠️ 持续优化失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOptimizingLoop(false);
    }
  };

  const handleRunPreTapeoutReview = async () => {
    if (!activeProject && !bridgeConnected) {
      showNotice('请先打开/生成设计工程，或连接嘉立创 EDA 客户端后再执行打板前三维交叉复查。');
      return;
    }
    if (preTapeoutBusy) return;
    setPreTapeoutBusy(true);
    showNotice('正在执行打板前三维独立交叉审查（电气逻辑 / 符号封装极性 / 载流去耦回流）...');
    try {
      const resp = await fetch('/api/review/pre-tapeout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          customSkill: activeSkill,
          includeLiveBoard: bridgeConnected,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok || !data?.report) {
        throw new Error(data?.error || '打板前三维交叉复查失败');
      }
      const rep = data.report as PreTapeoutReviewReport;
      const p0Cnt = rep.findings.filter((f) => f.risk === 'P0').length;
      const p1Cnt = rep.findings.filter((f) => f.risk === 'P1').length;
      const ptMsg: AgentMessage = {
        id: `pt-msg-${Date.now()}`,
        role: 'assistant',
        content: `打板前复查 · ${data.liveStatus === 'read' ? '已读取客户端' : data.liveStatus === 'unmatched' ? '无法确认是同一份 PCB，已排除客户端结果' : '未取得客户端结果'} · 尚未签核（${rep.disclaimer}）：当前共检出 P0 阻塞 ${p0Cnt} 项、P1 提醒 ${p1Cnt} 项，并生成 ${rep.manualChecklist.length} 项人工终检勾选清单。`,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        preTapeoutReport: rep,
      };
      setMessagesByKey((prev) => ({
        ...prev,
        [messageKey]: [...(prev[messageKey] ?? []), ptMsg],
      }));
      showNotice(
        p0Cnt > 0
          ? `⚠️ 打板前交叉复查检出 ${p0Cnt} 项 P0 风险，请先在对话区核对处理。`
          : `✅ 打板前交叉复查已生成 ${rep.manualChecklist.length} 项人工终检清单，请逐项勾选确认。`
      );
    } catch (err) {
      showNotice(`⚠️ 打板前交叉复查失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPreTapeoutBusy(false);
    }
  };

  const handleTogglePreTapeoutCheck = (msgId: string, itemId: string) => {
    setMessagesByKey((prev) => {
      const list = prev[messageKey] ?? [];
      const nextList = list.map((m) => {
        if (m.id !== msgId || !m.preTapeoutReport) return m;
        return {
          ...m,
          preTapeoutReport: {
            ...m.preTapeoutReport,
            manualChecklist: m.preTapeoutReport.manualChecklist.map((chk) =>
              chk.id === itemId ? { ...chk, checked: !chk.checked } : chk
            ),
          },
        };
      });
      return { ...prev, [messageKey]: nextList };
    });
  };

  const handleApplyDrawing = (drawing: DesignDrawingAction) => {
    if (!assertStageAllowed(workflowMode, drawing.stage).allowed) { showNotice('当前模式不允许载入此阶段的草稿。'); return; }
    if (activeProject && drawing.mode === 'append') {
      pushSnapshot(activeProject, drawing.label);
    }
    const { project: nextProj, createdNew } = applyDesignDrawing(activeProject, drawing);
    if (createdNew) {
      setProjects((prev) => [nextProj, ...prev]);
      setActiveProjectId(nextProj.id);
      setMessagesByKey((prev) => ({
        ...prev,
        [nextProj.id]: prev[messageKey] ?? [],
      }));
    } else if (activeProject) {
      setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? nextProj : p)));
    }
    setSelectedDesignator(null);
    setSelectedNet(null);
    setActiveTab('canvas');
    setCanvasSubView('topology');

    const modeAllowsAutoSync = workflowMode === 'full_stack';
    const stageReadyForSync = !drawing.stage || drawing.stage === 'full' || drawing.stage === 'routing';
    if (bridgeConnected && autoSyncToEda && stageReadyForSync && modeAllowsAutoSync) {
      void handleSyncProjectToEda('new_board', nextProj);
    } else {
      const stageHint =
        drawing.stage === 'schematic'
          ? workflowMode === 'sch_only' || workflowMode === 'sch_review_fix'
            ? '（当前为原理图模式，已禁止同步 PCB）'
            : '（原理图阶段已就绪，审核后可点击「推进至 PCB 预布局」）'
          : drawing.stage === 'placement'
          ? workflowMode === 'sch_and_layout_human_route'
            ? '（请按指引核对布局并手工布线）'
            : '（PCB 预布局已就绪，审核后可推进到本地布线）'
          : '';
      showNotice(
        `已将「${drawing.label}」渲染至画布（${drawing.schematicComponents?.length ?? 0} 器件 / ${
          drawing.pcbTracks?.length ?? 0
        } 走线）${stageHint}`
      );
    }
  };

  const handleFocusFinding = (finding: AuditFinding) => {
    setSelectedDesignator(finding.affectedDesignators[0] ?? null);
    setSelectedNet(finding.affectedNets[0] ?? null);
    setActiveTab('canvas');

  };

  /**
   * Precise localization inside 嘉立创EDA: highlight the real primitives and pan
   * to their anchor. Uses pcb_SelectControl.doSelectPrimitives +
   * pcb_Document.navigateToCoordinates — no redrawn approximation.
   */
  const handleLocateInEditor = async (finding: AuditFinding) => {
    setOfficialBusy(true);
    try {
      const req = locateRequestForFinding(finding);
      const out = await locateInEditor({ ...req, bridgeUrl });
      if (!out.ok) {
        showNotice(`⚠️ 编辑器定位失败：${out.error || out.result?.notes?.join('；') || '无响应'}`);
        return;
      }
      const ids = out.result?.resolvedIds ?? [];
      const nets = out.result?.highlightedNets ?? [];
      const pt = out.result?.navigatedTo;
      const bits = [
        `${ids.length} 个图元已选中`,
        nets.length ? `网络高亮 ${nets.join(', ')}` : '',
        pt ? `跳转到 (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})` : '',
      ].filter(Boolean);
      showNotice(`已在嘉立创EDA定位：${bits.join('，') || '已打开文档'}`);
    } catch (err) {
      showNotice(`⚠️ 定位失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOfficialBusy(false);
    }
  };

  /**
   * Official repair: ask the server for a plan (official call chain + risk),
   * show it, then execute inside an editor command group and re-capture.
   */
  const handleRepairInEditor = async (finding: AuditFinding) => {
    if (!activeProject) return;
    setOfficialBusy(true);
    try {
      const proposal = await proposeRepair(finding, activeProject, bridgeUrl);
      if (workflowMode !== 'full_stack' || proposal.plans.some(p => !['setTrackWidth','createPour','deletePour','rebuildPour'].includes(p.intent.kind))) {
        showNotice('请人工复核 · ' + (proposal.proposal.howTo || proposal.proposal.title)); return;
      }
      if (!proposal.plans.length) {
        const why = proposal.proposal.needsHumanDecision.join('；') || '该规则没有可自动化的官方修复路径';
        showNotice(`这条问题需要人工判断：${why}`);
        return;
      }
      const chain = proposal.plans
        .map((p, i) => `${i + 1}. ${p.title}（风险 ${p.risk}，${p.undoable ? '可一键撤销' : '不可撤销'}）\n   ${p.steps.map((s) => s.call).join('\n   ')}`)
        .join('\n\n');
      const notes = proposal.proposal.needsHumanDecision.length
        ? `\n\n注意：${proposal.proposal.needsHumanDecision.join('；')}`
        : '';
      const okGo = window.confirm(
        `${proposal.proposal.title}\n\n官方调用链：\n${chain}${notes}\n\n确认在嘉立创EDA中执行？`
      );
      if (!okGo) return;

      let latest: EdaProject | undefined;
      const done: string[] = [];
      for (const plan of proposal.plans) {
        const out = await applyRepair(plan.intent, { bridgeUrl, recap: true, approved:true });
        if (!out.ok) {
          showNotice(`⚠️ 「${plan.title}」失败：${out.error || out.report?.error || '未知错误'}`);
          break;
        }
        done.push(out.report?.changed == null ? plan.title : `${plan.title}（改动 ${out.report.changed} 处）`);
        if (out.project) latest = out.project;
      }
      if (latest) {
        const captured = latest;
        const merged: EdaProject = {
          ...captured,
          id: activeProject.id,
          name: activeProject.name,
          datasheets: activeProject.datasheets,
        };
        setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? merged : p)));
        const freshReport = runCoDesignAuditWithReport(merged, currentSnapshotId, activeSkill);
        const errs = freshReport.findings.filter((f) => f.severity === 'error').length;
        const warns = freshReport.findings.filter((f) => f.severity === 'warning').length;
        if (done.length) {
          showNotice(`已在嘉立创EDA完成：${done.join('，')} · 已刷新官方 DRC（${errs} 错 / ${warns} 警）`);
        }
      } else if (done.length) {
        showNotice(`已在嘉立创EDA完成：${done.join('，')}`);
      }
    } catch (err) {
      showNotice(`⚠️ 修复失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOfficialBusy(false);
    }
  };

  const handleAddDatasheet = (spec: DatasheetSpec) => {
    if (activeProject) {
      updateActiveProject((prev) => ({
        ...prev,
        datasheets: [spec, ...prev.datasheets],
      }));
    } else {
      setStandaloneDatasheets((prev) => [spec, ...prev]);
    }
  };

  const handleImportProject = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseEasyEdaFile(file);
      if (standaloneDatasheets.length > 0 && parsed.datasheets.length === 0) {
        parsed.datasheets = [...standaloneDatasheets];
      }
      setProjects((prev) => [parsed, ...prev]);
      setActiveProjectId(parsed.id);
      setSelectedDesignator(null);
      setSelectedNet(null);
      setActiveTab('canvas');

      showNotice(`已导入工程：${parsed.name}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '导入工程失败');
    } finally {
      if (projectFileInputRef.current) projectFileInputRef.current.value = '';
    }
  };

  const handleSyncFromLocalClient = async () => {
    if (captureLock.current) return;
    captureLock.current = true;
    setCapturing(true);
    try { await captureFromClient(); }
    finally { captureLock.current = false; setCapturing(false); }
  };
  const captureFromClient = async () => {
    if(!captureSession)return alert('请在底栏刷新并选择采集会话');
    try {
      const resp = await fetch('/api/live/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({sessionId:captureSession}),
      });
      const data = await resp.json();
      if (!data.ok || !data.project) {
        throw new Error(
          data.error
            ? `${data.error}${data.hint ? `（${data.hint}）` : ''}`
            : '未能从嘉立创EDA客户端读取工程数据'
        );
      }
      const synced: EdaProject = {
        ...data.project,
        datasheets: [...(data.project.datasheets ?? []), ...standaloneDatasheets],
      };
      const diag = data.diagnostics;
      const warnings: string[] = diag?.warnings ?? [];
      const readiness = diag?.readiness;
      setProjects((prev) => [synced, ...prev]);
      setBridgeConnected(true);
      setProbeRevision(n => n + 1);
      setActiveProjectId(synced.id);
      setActiveTab('canvas');

      const base = `已实时捕获：${diag?.components ?? 0} 器件 / ${diag?.nets ?? 0} 网络 / ${diag?.tracks ?? 0} 走线段`;
      if (readiness && !readiness.ready) {
        showNotice(`${base}；覆盖度 ${readiness.level}，待补：${readiness.blockers.join('、')}`);
      } else {
        showNotice(warnings.length ? `${base}；${warnings.length} 条采集告警（详见审查报告覆盖说明）` : base);
      }
    } catch (err) {
      showNotice(
        err instanceof Error
          ? err.message
          : '同步客户端工程失败（请确认已打开嘉立创EDA专业版工程 v4.1.70+，并可直接运行 lceda-pro doctor）'
      );
    }
  };

  const handleExportSkillZip = async (skillOverride?: CustomSkillProfile | null) => {
    const targetSkill = skillOverride !== undefined ? skillOverride : activeSkill;
    const blob = await downloadAgentSkillZip(49731, targetSkill, null);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = targetSkill
      ? `${targetSkill.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}-skill.zip`
      : 'lceda-codesign-agent-skill.zip';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSyncFabToProject = (fab: CustomFabConstraints) => {
    if (!activeProject) return;
    pushSnapshot(activeProject, `同步工艺 ${fab.boardLayers}层/${fab.minTraceMm}mm`);
    updateActiveProject((prev) => ({
      ...prev,
      board: {
        ...prev.board,
        layers: fab.boardLayers === 4 ? 4 : 2,
        minTraceMm: fab.minTraceMm,
        minSpaceMm: fab.minSpaceMm,
        minDrillMm: fab.minDrillMm,
      },
    }));
    showNotice(`已将工艺约束 (${fab.boardLayers}层 / ${fab.minTraceMm}mm) 同步到当前 PCB 规则引擎`);
  };

  const handleCheckBridge = async () => {
    try {
      const resp = await fetch(`${bridgeUrl.replace(/\/$/, '')}/health`);
      const data = await resp.json();
      setBridgeConnected(Boolean(data.connected));
      setProbeRevision(n => n + 1);
      setCliLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          command: 'lceda-pro doctor / status',
          output: JSON.stringify(data, null, 2),
          ok: Boolean(data.connected),
        },
        ...prev,
      ]);
    } catch {
      setBridgeConnected(false);
      setCliLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          command: 'lceda-pro doctor / status',
          output: `连接失败：未检测到桥接服务 (${bridgeUrl})。\n主路径：确认工作台服务已启动（npm run dev，同源 /api/bridge 会自动提供）。\n备用：若在另一台机器/容器中，请在 PC 终端运行下载包里的 node local-bridge.mjs，并把地址改为 http://127.0.0.1:49731。\n诊断：先在终端执行 lceda-pro doctor，确认 connected 为 true 且编辑器已打开工程。`,
          ok: false,
        },
        ...prev,
      ]);
    }
  };

  const handleRunCliArgs = async (args: string[], labelCommand: string) => {
    try {
      const resp = await fetch(`${bridgeUrl.replace(/\/$/, '')}/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ args }),
      });
      const data = await resp.json();
      setCliLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          command: labelCommand,
          output: data.stdout || data.error || JSON.stringify(data, null, 2),
          ok: Boolean(data.ok),
        },
        ...prev,
      ]);
    } catch (e) {
      setCliLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          command: labelCommand,
          output: e instanceof Error ? e.message : 'CLI 执行请求失败',
          ok: false,
        },
        ...prev,
      ]);
    }
  };

  const handleSendAgentPrompt = async (prompt: string) => {
    const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const userMsg: AgentMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: prompt,
      timestamp: nowStr,
    };

    const currentKey = messageKey;
    const prevMsgs = messagesByKey[currentKey] ?? [];
    setMessagesByKey((prev) => ({
      ...prev,
      [currentKey]: [...prevMsgs, userMsg],
    }));
    setAgentRunning(true);

    const richHistory = prevMsgs.slice(-24).map((m) => {
      let text = m.content || '';
      if (m.role === 'assistant' && m.proposedPlan) {
        const bom = m.proposedPlan.bomPlan
          .map((b) => `${b.designator}:${b.value || b.name}(${b.lcscPart || b.footprint})`)
          .join(', ');
        const extraAssump = m.proposedPlan.assumptions?.length
          ? ` | 默认假设: ${m.proposedPlan.assumptions.join('; ')}`
          : '';
        const extraSafety = m.proposedPlan.safetyAndProtection?.length
          ? ` | 安全与保护: ${m.proposedPlan.safetyAndProtection.join('; ')}`
          : '';
        text += `\n[已归档设计方案「${m.proposedPlan.title}」| ${m.proposedPlan.boardSpec.widthMm}x${m.proposedPlan.boardSpec.heightMm}mm | BOM: ${bom} | 板边规则: ${m.proposedPlan.boardSpec.edgeNotes.join('; ')}${extraAssump}${extraSafety}]`;
      }
      if (m.role === 'assistant' && m.optimizationReport) {
        const rep = m.optimizationReport;
        const viols = rep.remainingViolations
          .slice(0, 4)
          .map((v) => `${v.errorType}:${v.ruleName} ${v.message}${v.position ? `@(${v.position.x},${v.position.y})` : ''}`)
          .join('; ');
        text += `\n[真机优化状态: DRC ${rep.beforeDrcCount}->${rep.afterDrcCount}, 飞线 ${rep.beforeRatlines}->${rep.afterRatlines}, 评分 ${rep.qualityScore}/100${viols ? ` | 剩余: ${viols}` : ''}]`;
      }
      if (m.role === 'assistant' && m.preTapeoutReport) {
        const pt = m.preTapeoutReport;
        const p0 = pt.findings.filter((f) => f.risk === 'P0').length;
        const p1 = pt.findings.filter((f) => f.risk === 'P1').length;
        const checked = pt.manualChecklist.filter((c) => Boolean(c.checked)).length;
        const failRl = (pt.tidinessRedlines ?? [])
          .filter((r) => r.status === 'fail')
          .map((r) => r.code)
          .join(',');
        const dims = (pt.dimensionMatrix ?? [])
          .map((d) => `${d.id}=${d.status}`)
          .join(',');
        text += `\n[打板前三维审查: readiness=${pt.readinessLevel}, P0=${p0}, P1=${p1}, 人工终检=${checked}/${pt.manualChecklist.length}${failRl ? `, 红线拦截=${failRl}` : ''}${dims ? `, 6维=${dims}` : ''}]`;
      }
      return { role: m.role, content: text };
    });

    try {
      const resp = await fetch('/api/agent/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          project: activeProject,
          customSkill: activeSkill,
          workflowMode,
          baseSnapshotId: currentSnapshotId,
          llmConfig,
          history: richHistory,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'AI 协同分析请求失败');
      }

      const assistantMsg: AgentMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: data.reply,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        toolTraces: data.toolTraces,
        designIntent: data.designIntent,
        proposedPatches: data.proposedPatches,
        proposedDrawings: data.proposedDrawings,
        proposedPlan: data.proposedPlan ?? null,
        optimizationReport: data.optimizationReport ?? null,
        preTapeoutReport: data.preTapeoutReport ?? null,
        manualRoutingGuide: data.manualRoutingGuide ?? null,
        cliCommands: data.cliCommands,
        degradedMode: data.degradedMode,
      };

      const nextMsgs = [...prevMsgs, userMsg, assistantMsg];

      if (Array.isArray(data.proposedDrawings) && data.proposedDrawings.length > 0) {
        const drawingsList = data.proposedDrawings as DesignDrawingAction[];
        if (!drawingsList.every(d => assertStageAllowed(workflowMode, d.stage).allowed)) throw Error('返回的绘制阶段与当前协作模式不符，已取消载入。');
        let drawnProj = activeProject;
        let createdNew = false;
        for (const drawItem of drawingsList) {
          const applied = applyDesignDrawing(drawnProj, drawItem);
          drawnProj = applied.project;
          if (applied.createdNew) createdNew = true;
        }
        if (drawnProj && standaloneDatasheets.length > 0 && drawnProj.datasheets.length === 0) {
          drawnProj.datasheets = [...standaloneDatasheets];
        }
        if (drawnProj && createdNew) {
          setProjects((prev) => [drawnProj!, ...prev]);
          setActiveProjectId(drawnProj.id);
          setMessagesByKey((prev) => ({
            ...prev,
            [drawnProj!.id]: nextMsgs,
          }));
        } else if (activeProject && drawnProj) {
          setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? drawnProj! : p)));
          setMessagesByKey((prev) => ({
            ...prev,
            [currentKey]: nextMsgs,
          }));
        }
        setActiveTab('canvas');
        setCanvasSubView('topology');
        const firstDraw = drawingsList[drawingsList.length - 1];
        const allStagesReady =
          workflowMode === 'full_stack' &&
          drawingsList.every((d) => !d.stage || d.stage === 'full' || d.stage === 'routing');
        if (bridgeConnected && autoSyncToEda && allStagesReady && drawnProj) {
          void handleSyncProjectToEda('new_board', drawnProj);
        } else {
          showNotice(
            `已生成「${firstDraw.label}」（累计 ${drawnProj?.schematic.components.length ?? 0} 器件 / ${
              drawnProj?.pcb.tracks.length ?? 0
            } 走线）。${
              !allStagesReady
                ? '当前为分阶段预览，请先在画布确认后再推进下一阶段。'
                : bridgeConnected
                ? writeStatus || '请核对草稿和目标图页，再选择提交。'
                : '当前为工作台草稿，尚未连接客户端。'
            }`
          );
        }
      } else {
        setMessagesByKey((prev) => ({
          ...prev,
          [currentKey]: nextMsgs,
        }));
      }
    } catch (err) {
      const errMsg: AgentMessage = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: `执行出错：${err instanceof Error ? err.message : '未知错误'}。`,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      };
      setMessagesByKey((prev) => ({
        ...prev,
        [currentKey]: [...(prev[currentKey] ?? []), errMsg],
      }));
    } finally {
      setAgentRunning(false);
    }
  };

  const selectedComp = activeProject?.schematic.components.find(
    (c) => c.designator === selectedDesignator
  );
  const selectedFp = activeProject?.pcb.footprints.find(
    (f) => f.designator === selectedDesignator
  );
  const assemblyDecisionKey = activeProject && selectedDesignator
    ? `${activeProject.id}::${selectedDesignator}`
    : '';
  const selectedInsight = useMemo(
    () => activeProject && selectedDesignator
      ? circuitInsightForComponent(activeProject, selectedDesignator, assemblyDecisions[assemblyDecisionKey])
      : null,
    [activeProject, selectedDesignator, assemblyDecisions, assemblyDecisionKey]
  );
  const selectedAssemblyDecision = selectedInsight && assemblyDecisionKey &&
    assemblyDecisions[assemblyDecisionKey]?.signature === selectedInsight.signature
    ? assemblyDecisions[assemblyDecisionKey]
    : undefined;
  const handleExportAssemblyCsv = () => {
    if (!activeProject) return;
    const blob = new Blob([buildAssemblyDecisionCsv(activeProject, assemblyDecisions)], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const safeName = activeProject.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80) || 'eda-project';
    anchor.href = url;
    anchor.download = `${safeName}-assembly-review.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const handleExportInsightHtml = () => {
    if (!activeProject) return;
    const html = buildComponentInsightShareHtml(activeProject, assemblyDecisions);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const safeName = activeProject.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80) || 'eda-project';
    anchor.href = url;
    anchor.download = `${safeName}-offline-insight.html`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const handleCompareSelectedComponent = async (): Promise<ComponentModelComparison> => {
    if (!selectedInsight) throw new Error('请先在拓扑画布中选中器件。');
    if (!llmConfig?.apiKey) throw new Error('请先配置 AI 模型和 API Key。');
    const resp = await fetch('/api/v1/tools/component-compare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llmConfig,
        context: {
          component: {
            designator: selectedInsight.component.designator,
            name: selectedInsight.component.name,
            value: selectedInsight.component.value,
            footprint: selectedInsight.component.footprint,
            category: selectedInsight.component.category,
          },
          summary: selectedInsight.summary,
          topologyNote: selectedInsight.topologyNote,
          relatedComponents: selectedInsight.relatedComponents.map((part) => ({
            designator: part.designator,
            name: part.name,
            value: part.value,
            footprint: part.footprint,
            category: part.category,
          })),
          evidence: selectedInsight.evidence.slice(0, 24),
          assemblyHint: selectedInsight.assemblyHint,
        },
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data?.ok) throw new Error(data?.error || `双模型点读失败（HTTP ${resp.status}）`);
    return data as ComponentModelComparison;
  };
  const handleSaveAssemblyDecision = (decision: AssemblyDecision) => {
    if (!activeProject || !selectedInsight || !assemblyDecisionKey) return;
    setAssemblyDecisions((previous) => {
      const next = { ...previous };
      for (const target of decision.affectedComponents) {
        next[`${activeProject.id}::${target.designator}`] = { ...decision, signature: target.signature };
      }
      if (!decision.affectedComponents.length) {
        next[assemblyDecisionKey] = { ...decision, signature: selectedInsight.signature };
      }
      return next;
    });
    showNotice('装配取舍方案已保存到本机浏览器，不会改动工程文件。');
  };

  const handleClearCurrentMessages = () => {
    setMessagesByKey((prev) => {
      const next = { ...prev };
      delete next[messageKey];
      return next;
    });
    showNotice('已清空当前对话记录（本地缓存与磁盘记忆已同步更新）');
  };

  const [reviewBusy, setReviewBusy] = useState(false);
  const [review, setReview] = useState<{id:string; capturedAt:string; scope:string;
    main:{model:string;answer:string;reportedTokens?:number}; sub:{model:string;answer:string};
    reviews?:{scope:string;model:string;answer:string;reportedTokens?:number}[];resumed?:number} | null>(null);
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const runReview = async () => {
    if (!activeProject || !lastDrc || reviewBusy) return;
    if (!window.confirm('复核本次客户端采集的原始快照。使用本机登录的 Codex 按问题分派，最多发起四次推理，会消耗额度。只发送标准规则编号、检查计数和任务说明，不发送工程文件和聊天记录。继续吗？')) return;
    setReviewBusy(true);
    try {
      const resp = await fetch('/api/live/agent-review', {method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({pcbDocumentId:activeProject.capture?.pcbDocumentId, ranAt:lastDrc.ranAt, approveCodex:true,multi:true})});
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw Error(data.error || '复核未完成');
      setReview({...data.review, id:activeProject.id});
      showNotice('交叉复核完成，可查看复核记录');
    } catch (e) { showNotice(e instanceof Error ? e.message : '复核失败'); }
    finally { setReviewBusy(false); }
  };
  const matchingReview = review && review.id === activeProject?.id && review.capturedAt === lastDrc?.ranAt ? review : null;

  const renderAgentPanel = () => (
    <AgentPanel
      project={activeProject}
      localAudit={hasDesign ? {errors:errorCount,warnings:warningCount} : undefined}
      activeSkill={activeSkill}
      workflowMode={workflowMode}
      onChangeWorkflowMode={handleChangeWorkflowMode}
      messages={activeMessages}
      isRunning={agentRunning}
      bridgeConnected={bridgeConnected}
      onSendPrompt={handleSendAgentPrompt}
      onClearMessages={handleClearCurrentMessages}
      onApplyPatch={handleApplyPatch}
      onApplyDrawing={handleApplyDrawing}
      onViewTopology={() => { setActiveTab('canvas'); setCanvasSubView('topology'); }}
      optimizingLoop={optimizingLoop}
      preTapeoutBusy={preTapeoutBusy}
      onRunContinuousOptimization={transactions?.pcb && workflowMode === 'full_stack' && activeProject?.capture?.pcbDocumentId ? () => void handleRunContinuousOptimization(3) : undefined}
      onRunPreTapeoutReview={() => void handleRunPreTapeoutReview()}
      onTogglePreTapeoutCheck={handleTogglePreTapeoutCheck}
    />
  );

  const renderSkillDesigner = () => (
    <SkillDesignerView
      project={activeProject}
      datasheets={activeDatasheets}
      skills={customSkills}
      activeSkillId={activeSkillId}
      llmConfig={llmConfig}
      onAddCompiledSkill={(skill, activate = true) => {
        setCustomSkills((prev) => [skill, ...prev]);
        if (activate) {
          setActiveSkillId(skill.id);
          showNotice(`已编译并激活专属 Skill：${skill.name}`);
        }
      }}
      onUpdateSkill={(updated) => {
        setCustomSkills((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }}
      onSelectActiveSkill={(id) => {
        setActiveSkillId(id);
        const found = customSkills.find((s) => s.id === id);
        showNotice(found ? `已激活 Skill：${found.name}` : '已切换回默认通用 EDA Skill');
      }}
      onDeleteSkill={(id) => {
        setCustomSkills((prev) => prev.filter((s) => s.id !== id));
        if (activeSkillId === id) setActiveSkillId(null);
      }}
      onSyncFabToProject={handleSyncFabToProject}
      onExportSkillZip={handleExportSkillZip}
      onJumpToDatasheetTab={() => {
        setActiveTab('datasheet');

      }}
    />
  );

  const renderEmptyCanvasOnboarding = () => (
    <section className="start-board">
      <div className="start-content">
        <div className="start-emblem"><CircuitBoard size={32} strokeWidth={1.6}/></div>
        <h1>开始电路设计</h1>
        <p>从嘉立创 EDA 读取当前画布，或在工作台中打开、新建工程。</p>
        <div className="start-actions">
          <button
            type="button"
            onClick={() => projectFileInputRef.current?.click()}
            className="min-h-[44px] p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors space-y-1.5"
          >
            <FolderUp className="w-5 h-5 text-blue-600" />
            <div className="text-sm font-semibold text-slate-900">导入工程文件</div>
            <div className="text-xs text-slate-500 leading-relaxed">
              .epro、网表或 JSON
            </div>
          </button>

          <button
            type="button"
            disabled={capturing} onClick={handleSyncFromLocalClient}
            className="min-h-[44px] p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors space-y-1.5"
          >
            <Cpu className="w-5 h-5 text-slate-900" />
            <div className="text-sm font-semibold text-slate-900">{capturing ? '正在读取…' : '采集 EDA 画布'}</div>
            <div className="text-xs text-slate-500 leading-relaxed">
              读取原理图、PCB 和 DRC
            </div>
          </button>

          <button
            type="button"
            onClick={handleCreateBlankProject}
            className="min-h-[44px] p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors space-y-1.5"
          >
            <Plus className="w-5 h-5 text-emerald-700" />
            <div className="text-sm font-semibold text-slate-900">新建空白工程</div>
            <div className="text-xs text-slate-500 leading-relaxed">
              60 × 45 mm 双层板
            </div>
          </button>
        </div>

        <div className="pt-1 flex flex-wrap items-center justify-center gap-2 scroll-mb-24 text-xs text-slate-500">
          <button
            type="button"
            onClick={() => {
              setAuditSubMode('board-review');
              setActiveTab('audit');

            }}
            className="min-h-[40px] inline-flex items-center gap-1.5 text-blue-700 hover:underline font-medium"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>截图体检</span>
          </button>
          <span className="hidden sm:inline" aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              setActiveTab('datasheet');

            }}
            className="min-h-[40px] inline-flex items-center gap-1.5 text-slate-700 hover:text-blue-600 font-medium"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>芯片手册</span>
          </button>
          <span className="hidden sm:inline" aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              setSkillSubTab('cli');
              setActiveTab('skill');


            }}
            className="min-h-[40px] scroll-mb-24 inline-flex items-center gap-1 text-slate-700 hover:text-blue-600 font-medium"
          >
            <Terminal className="h-3.5 w-3.5" />
            CLI / MCP
          </button>
        </div>
      </div>
    </section>
  );

  return (
    <div className="desktop-shell">
      {/* Shared Hidden File Input */}
      <input
        ref={projectFileInputRef}
        type="file"
        accept=".epro,.json,.zip,.net,.esch,.epcb"
        onChange={handleImportProject}
        className="hidden"
      />

      <div className="desktop-window">
        {/* ======================== PC TOP BAR ======================== */}

            <header className="desk-head">
              <a
                href="#top"
                onClick={(e) => {
                  e.preventDefault();
                  setActiveTab('canvas');
                }}
                className="desk-logo"><CircuitBoard size={24}/> LCEDA Copilot
              </a>

              <nav aria-label="工作区" className="desk-tabs">
                {(
                  [
                    ['canvas', '协同工作台'],
                    ['audit', '深度审查'],
                    ['mechanical', '外壳建模'],
                    ['lcsc', '立创商城'],
                    ['warehouse', '物料仓库'],
                    ['learn', '工程学习'],
                    ['datasheet', '芯片手册'],
                    ['skill', 'Skill 与接入'],
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    aria-current={activeTab === tab ? 'page' : undefined}
                  >
                    {label}
                  </button>
                ))}
              </nav>

              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setLlmModalOpen(true)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    llmConfig
                      ? 'bg-blue-50 border-blue-200 text-blue-800 hover:bg-blue-100/70'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span className="max-w-[130px] truncate">
                    {llmConfig ? `AI: ${llmConfig.chatModel}` : 'AI 模型配置'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSkillSubTab('cli');
                    setActiveTab('skill');
                    void handleCheckBridge();
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    bridgeConnected
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100/70'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      bridgeConnected ? 'bg-emerald-500' : 'bg-slate-400'
                    }`}
                  />
                  <span>{bridgeConnected ? '客户端已连接' : '检测客户端 CLI'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportSkillZip()}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {activeSkill ? '导出专属 Skill' : '导出 Agent Skill'}
                </button>
              </div>
            </header>

            {/* PC Workspace Context Sub-Bar */}
            <div className="desk-tools">
              <div className="desk-actions">
                <label htmlFor="project-select" className="text-xs font-medium text-slate-500 shrink-0">
                  工程
                </label>
                <select
                  id="project-select"
                  value={activeProject?.id ?? ''}
                  onChange={(e) => {
                    setActiveProjectId(e.target.value || null);
                    setCanvasSubView('workbench');
                    setSelectedDesignator(null);
                    setSelectedNet(null);
                  }}
                  className="text-xs font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 max-w-md focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                >
                  {projects.length === 0 ? (
                    <option value="">未打开工程</option>
                  ) : (
                    projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))
                  )}
                </select>

                <button
                  type="button"
                  onClick={() => projectFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  <FolderUp className="w-3.5 h-3.5" />
                  <span>导入 .epro / 网表</span>
                </button>

                <button
                  type="button"
                  disabled={drcRefreshing || capturing}
                  onClick={() =>
                    activeProject?.capture?.pcbDocumentId && activeProject.capture.sessionId===captureSession && bridgeConnected
                      ? void handleRefreshLiveDrc('手动复查')
                      : void handleSyncFromLocalClient()
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100/70 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${drcRefreshing ? 'animate-spin' : ''}`} />
                  <span>{drcRefreshing || capturing ? '正在读取…' : activeProject?.capture?.pcbDocumentId && activeProject.capture.sessionId===captureSession && bridgeConnected ? '刷新官方 DRC' : '采集画布与 DRC'}</span>
                </button>

                {bridgeConnected && (
                  <button
                    type="button"
                    disabled={!activeProject?.capture?.pcbDocumentId || !transactions?.pcb || workflowMode !== 'full_stack' || optimizingLoop || syncToEdaBusy}
                    onClick={() => void handleRunContinuousOptimization(4)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-violet-700 bg-violet-50 border border-violet-200 hover:bg-violet-100/80 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                    title={!activeProject?.capture?.pcbDocumentId ? '请先采集目标 PCB' : '检查 DRC 和飞线，复核线宽与铺铜修复结果'}
                  >
                    <Sparkles className={`w-3.5 h-3.5 ${optimizingLoop ? 'animate-spin' : ''}`} />
                    <span>{optimizingLoop ? '多轮持续优化中...' : '检查并优化 PCB'}</span>
                  </button>
                )}

                {activeProject && (
                  <button
                    type="button"
                    onClick={handleExportProjectJson}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出 JSON</span>
                  </button>
                )}

                {activeProject && activeSnapshots.length > 0 && (
                  <button
                    type="button"
                    onClick={handleRollbackSnapshot}
                    title={`撤销：${activeSnapshots[0].actionLabel}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    <span>撤销回滚 ({activeSnapshots.length})</span>
                  </button>
                )}
              </div>
              {(activeTab === 'canvas' || activeTab === 'audit') && <div className="flex items-center gap-3">
                {!agentHidden && <input type="range" aria-label="助手面板宽度" title="调整助手面板宽度" min={360} max={540} step={8}
                  value={agentWidth} onChange={e => setAgentWidth(Number(e.target.value))} />}
                <button className="flex gap-1.5 items-center text-xs font-medium text-slate-700" aria-expanded={!agentHidden}
                    onClick={() => setAgentHidden(v => !v)}><PanelRight size={16}/>{agentHidden ? '展开助手' : '收起助手'}</button>
              </div>}
            </div>
            <footer className="desk-status">
              <span className="flex items-center gap-2">
                <span className={bridgeConnected ? 'text-emerald-700' : 'text-slate-500'}>{bridgeConnected ? 'EDA 已连接' : 'EDA 未连接'}</span>
                <select className="w-40 border rounded" aria-label="采集会话" disabled={capturing||drcRefreshing||liveEditBusy||optimizingLoop||syncToEdaBusy} value={captureSession} onChange={e=>setCaptureSession(e.target.value)}>
                  <option value="">选择采集会话</option>
                  {sessions.map(s=><option key={s.sessionId} value={s.sessionId}>{s.title?.split('|')[0] || 'EDA'} · {s.sessionId.slice(0,6)}</option>)}
                </select>
                <button disabled={capturing||drcRefreshing} onClick={()=>setProbeRevision(n=>n+1)}>刷新会话</button>
                {bridgeConnected && <button className="hover:underline" title="重新检测写入能力"  onClick={() => setProbeRevision(n => n+1)}>{writeStatus || '事务接口可用'}</button>}
              </span>
              <div className="flex items-center gap-3 tabular-nums">
                {activeSkill && (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveTab('skill')}
                      className="text-emerald-700 hover:underline font-medium truncate max-w-[200px]"
                    >
                      Skill: {activeSkill.name}
                    </button>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                  </>
                )}
                {hasDesign ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveTab('audit')}
                      className="inline-flex items-center gap-1.5 text-rose-700 hover:underline font-medium"
                    >
                      <AlertOctagon className="w-3.5 h-3.5" />
                      <span>本地错误 {errorCount}</span>
                    </button>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <button
                      type="button"
                      onClick={() => setActiveTab('audit')}
                      className="inline-flex items-center gap-1.5 text-amber-700 hover:underline font-medium"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>警告 {warningCount}</span>
                    </button>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="text-slate-600 tabular-nums">
                      {lastDrc ? `官方 DRC 快照 ${lastDrc.total} 项 · ${new Date(lastDrc.ranAt).toLocaleString('zh-CN')}` : '官方 DRC 未采集'}
                    </span>
                  </>
                ) : (
                  <span className="text-slate-500">手册 {activeDatasheets.length} 份 · 等待工程接入</span>
                )}
              </div>
            </footer>
            {statusNotice && <div className="desk-notice" role="status">{statusNotice}</div>}

          <main className="desk-main">
            {activeTab === 'canvas' && (
              <div className="desk-split" data-hide-agent={agentHidden} style={{gridTemplateColumns: agentHidden ? "minmax(0,1fr)" : "minmax(0,1fr) min("+agentWidth+"px, 38%)"}}>
                <div className="flex flex-col gap-2 min-w-0 min-h-0">
                  {activeProject ? (
                    <>
                      {/* Workbench Switcher: Real DRC/Repair List (Default) vs Optional Topology Index */}
                      <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                        <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                          <button
                            type="button"
                            onClick={() => setCanvasSubView('workbench')}
                            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                              canvasSubView === 'workbench'
                                ? 'bg-slate-900 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            规则审查（{findings.length}）
                          </button>
                          <button
                            type="button"
                            onClick={() => setCanvasSubView('topology')}
                            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                              canvasSubView === 'topology'
                                ? 'bg-slate-900 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            原理图与 PCB
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5">
                          {bridgeConnected && activeProject.capture?.pcbDocumentId && (
                            <button
                              type="button"
                              disabled={drcRefreshing || capturing}
                              onClick={() => void handleRefreshLiveDrc('复跑官方 DRC')}
                              className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium whitespace-nowrap disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${drcRefreshing ? 'animate-spin' : ''}`} />
                              <span>{drcRefreshing ? '正在刷新 DRC...' : '刷新真机 DRC'}</span>
                            </button>
                          )}
                          {activeProject.capture?.pcbDocumentId && <CorrectionDialog key={activeProject.id+lastDrc?.ranAt} project={activeProject}/>}
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          {lastDrc && activeProject.capture?.rules?.normalizedUnit !== 'mm' && <span className="text-amber-700">旧快照单位未核实，请刷新</span>}
                          {lastDrc && <button type="button" className="text-blue-700 font-medium disabled:opacity-60"
                            disabled={reviewBusy} onClick={() => matchingReview ? reviewDialog.current?.showModal() : void runReview()}>
                            {reviewBusy ? 'Codex 复核中…' : matchingReview ? '查看复核记录' : '主子 Agent 复核'}
                          </button>}
                          <button
                            type="button"
                            onClick={() => {
                              setAuditSubMode('board-review');
                              setActiveTab('audit');
                            }}
                            className="text-slate-700 hover:underline font-medium whitespace-nowrap"
                          >
                            截图审查
                          </button>
                        </div>
                      </div>

                      {canvasSubView === 'workbench' ? (
                        <div className="flex-1 min-h-0">
                          <AuditReportView
                            project={activeProject}
                            findings={findings}
                            reportBundle={reportBundle ?? undefined}
                            onFocusFinding={(f) => {
                              setSelectedDesignator(f.affectedDesignators[0] ?? null);
                              setSelectedNet(f.affectedNets[0] ?? null);
                              if (bridgeConnected) {
                                void handleLocateInEditor(f);
                              } else {
                                setCanvasSubView('topology');
                              }
                            }}
                            onApplyPatch={handleApplyPatch}
                            onLocateInEditor={handleLocateInEditor}
                            onRepairInEditor={handleRepairInEditor}
                            editorBusy={officialBusy || liveEditBusy || drcRefreshing}
                          />
                        </div>
                      ) : (
                        <>
                          <div className="flex-1 min-h-0">
                            <SchematicPcbCanvas
                              project={activeProject}
                              findings={findings}
                              selectedDesignator={selectedDesignator}
                              selectedNet={selectedNet}
                              onSelectDesignator={setSelectedDesignator}
                              onSelectNet={setSelectedNet}
                              onLiveEdit={handleLiveEdit}
                              liveEditBusy={liveEditBusy}
                              onSyncToEda={workflowMode === 'full_stack' || workflowMode === 'sch_only' ? (m) => void handleSyncProjectToEda(m) : undefined} schematicOnly={workflowMode === 'sch_only'}
                              syncBusy={syncToEdaBusy}
                              bridgeConnected={bridgeConnected}
                              autoSyncEnabled={autoSyncToEda} transactions={transactions} writeStatus={writeStatus} onRecheck={() => setProbeRevision(n => n + 1)}
                              onToggleAutoSync={handleToggleAutoSync}
                              isSyncedToEda={syncedProjectIds.has(activeProject.id)}
                            />
                          </div>
                          {selectedInsight && (
                            <ComponentInsightCard
                              insight={selectedInsight}
                              decision={selectedAssemblyDecision}
                              onExport={handleExportAssemblyCsv}
                              onShare={handleExportInsightHtml}
                              comparisonModel={llmConfig?.comparisonModel}
                              onCompare={llmConfig?.comparisonModel ? handleCompareSelectedComponent : undefined}
                              onSave={handleSaveAssemblyDecision}
                            />
                          )}
                          <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-4 text-xs">
                            {selectedComp || selectedNet ? (
                              <div className="flex flex-wrap items-center gap-3">
                                {selectedComp && (
                                  <>
                                    <span className="font-mono font-bold text-slate-900">
                                      {selectedComp.designator} · {selectedComp.value}
                                    </span>
                                    <span className="text-slate-500">封装 {selectedComp.footprint}</span>
                                  </>
                                )}
                                {selectedNet && (
                                  <span className="font-mono text-blue-700">网络 {selectedNet}</span>
                                )}
                                {selectedFp && (
                                  <span className="font-mono text-slate-600 tabular-nums">
                                    ({selectedFp.x}mm, {selectedFp.y}mm) · {selectedFp.layer}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-500">
                                点击拓扑图中的器件或网络，可一键在嘉立创EDA桌面端高亮跳转（外观请以桌面端为准）
                              </span>
                            )}
                            <div className="flex items-center gap-2.5 shrink-0">
                              {(selectedDesignator || selectedNet) && bridgeConnected && (
                                <button
                                  type="button"
                                  disabled={officialBusy}
                                  onClick={() =>
                                    void locateInEditor({
                                      kind: selectedDesignator ? 'pcb-designator' : 'pcb-net',
                                      designators: selectedDesignator ? [selectedDesignator] : undefined,
                                      nets: selectedNet ? [selectedNet] : undefined,
                                      bridgeUrl,
                                    }).then((out) => {
                                      showNotice(
                                        out.ok
                                          ? `已在嘉立创EDA定位并高亮 ${selectedDesignator || selectedNet}`
                                          : `⚠️ 定位失败：${out.error || '未找到对应图元'}`
                                      );
                                    })
                                  }
                                  className="px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"
                                >
                                  在嘉立创EDA定位
                                </button>
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    renderEmptyCanvasOnboarding()
                  )}
                </div>

                <div className="desk-agent min-w-0 min-h-0">{renderAgentPanel()}</div>
              </div>
            )}

            {activeTab === 'audit' && (
              <div className="desk-split" data-hide-agent={agentHidden} style={{gridTemplateColumns: agentHidden ? "minmax(0,1fr)" : "minmax(0,1fr) min("+agentWidth+"px, 38%)"}}>
                <div className="flex flex-col gap-2 min-w-0 min-h-0">
                  <div className="flex items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-3 py-2 shrink-0">
                    <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                      <button
                        type="button"
                        onClick={() => setAuditSubMode('board-review')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          auditSubMode === 'board-review'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        自绘板功能与 Layout 体检
                      </button>
                      <button
                        type="button"
                        onClick={() => setAuditSubMode('rule-list')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          auditSubMode === 'rule-list'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        ERC / DRC 规则明细 ({findings.length})
                      </button>
                    </div>
                    <span className="text-xs text-slate-500 hidden sm:inline">
                      检查自绘板：原理图是否可用 + 布线 / 间距 / 铺铜合理性
                    </span>
                  </div>

                  <div className="flex-1 min-h-0">
                    {auditSubMode === 'board-review' ? (
                      <BoardReviewView
                        project={activeProject}
                        activeSkill={activeSkill}
                        llmConfig={llmConfig}
                        onFocusFinding={handleFocusFinding}
                        onApplyPatch={handleApplyPatch}
                        onRequestImportProject={() => projectFileInputRef.current?.click()}
                      />
                    ) : activeProject && reportBundle ? (
                      <AuditReportView
                        project={activeProject}
                        findings={findings}
                        reportBundle={reportBundle}
                        onFocusFinding={handleFocusFinding}
                        onApplyPatch={handleApplyPatch}
                        onLocateInEditor={handleLocateInEditor}
                        onRepairInEditor={handleRepairInEditor}
                        editorBusy={officialBusy}
                      />
                    ) : (
                      <div className="bg-white border border-slate-200 rounded-xl h-full flex flex-col items-center justify-center p-10 text-center space-y-3">
                        <div className="text-base font-semibold text-slate-900">尚无待审查的工程数据</div>
                        <p className="text-xs text-slate-500 max-w-md">
                          规则明细引擎需要导入 .epro / .net / JSON 工程；若你只有原理图或 PCB 截图，可切换左侧「自绘板功能与 Layout 体检」直接上传图纸审查。
                        </p>
                        <button
                          type="button"
                          onClick={() => projectFileInputRef.current?.click()}
                          className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800"
                        >
                          导入工程或网表文件
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                <div className="desk-agent min-w-0 min-h-0">{renderAgentPanel()}</div>
              </div>
            )}

            {cadOpened && <div hidden={activeTab !== 'mechanical'} className="h-full">
              <React.Suspense fallback={<div>加载建模工具…</div>}><CadWorkbench key={activeProject?.capture?.pcbDocumentId || 'local'} project={activeProject} /></React.Suspense>
            </div>}
            {activeTab === 'lcsc' && (
              <div className="h-full min-h-0">
                <React.Suspense fallback={<div className="p-6 text-xs text-slate-500">加载立创商城选型模块…</div>}>
                  <LcscMallView
                    project={activeProject}
                    quoteSeedTrigger={lcscQuoteSeed}
                    onUpdateProject={(next) => {
                      setProjects((prev) => prev.map((p) => (p.id === next.id ? next : p)));
                    }}
                    onNotify={showNotice}
                  />
                </React.Suspense>
              </div>
            )}
            {activeTab === 'warehouse' && (
              <div className="h-full min-h-0">
                <React.Suspense fallback={<div className="p-6 text-xs text-slate-500">加载物料仓库模块…</div>}>
                  <WarehouseView
                    project={activeProject}
                    onNotify={showNotice}
                    onSendShortageToLcsc={(itemsText) => {
                      try { sessionStorage.setItem('lcsc-quote-items.v1', itemsText); } catch {}
                      setLcscQuoteSeed((n) => n + 1);
                      setActiveTab('lcsc');
                      showNotice('已将缺料清单导入「补购清单与算价」');
                    }}
                  />
                </React.Suspense>
              </div>
            )}
            {activeTab === 'learn' && (
              <div className="h-full min-h-0">
                <EproLearningView
                  onExportSkillZip={() => void handleExportSkillZip()}
                  onNotify={showNotice}
                />
              </div>
            )}

            {activeTab === 'datasheet' && (
              <div className="h-full min-h-0">
                <DatasheetReaderView
                  datasheets={activeDatasheets}
                  llmConfig={llmConfig}
                  onAddDatasheet={handleAddDatasheet}
                />
              </div>
            )}

            {activeTab === 'skill' && (
              <div className="flex flex-col gap-3 h-full min-h-0">
                <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2 flex items-center justify-between gap-3 shrink-0">
                  <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setSkillSubTab('designer')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        skillSubTab === 'designer'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Skill 规则与工艺定制
                    </button>
                    <button
                      type="button"
                      onClick={() => setSkillSubTab('cli')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        skillSubTab === 'cli'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      CLI / MCP 子 Agent 接入与联调
                    </button>
                  </div>
                  <span className="text-xs text-slate-500 hidden sm:inline">
                    一键导出 Agent Skill ZIP 或挂载 stdio MCP（`mcp.json`）供主 Agent 直接调用
                  </span>
                </div>
                <div className="flex-1 min-h-0">
                  {skillSubTab === 'designer' ? (
                    renderSkillDesigner()
                  ) : (
                    <CliMcpBridgeView
                      bridgeUrl={bridgeUrl}
                      bridgeConnected={bridgeConnected}
                      activeSkill={activeSkill}
                      project={activeProject}

                      onBridgeUrlChange={setBridgeUrl}
                      onCheckBridge={handleCheckBridge}
                      cliLogs={cliLogs}
                      onRunCliArgs={handleRunCliArgs}
                      onLiveCapture={handleSyncFromLocalClient}
                    />
                  )}
                </div>
              </div>
            )}
          </main>

      </div>

      {matchingReview && <dialog className="m-auto w-[560px] rounded-xl shadow-xl p-6 backdrop:bg-slate-900/40" ref={reviewDialog}>
        <header className="flex items-center justify-between"><h2 className="font-semibold">实机快照交叉复核</h2>
          <button onClick={() => reviewDialog.current?.close()}>关闭</button></header>
        <p className="mt-2 text-xs text-slate-500">{new Date(matchingReview.capturedAt).toLocaleString()} · 标准规则 · 仅复核脱敏统计</p>
        {!!matchingReview.resumed&&<p>复用本次快照已完成的 {matchingReview.resumed} 项复核</p>}
        {([matchingReview.main,...(matchingReview.reviews??[matchingReview.sub])]).map((r,i) => <section key={i} className="mt-5">
          <h3 className="font-semibold text-blue-700 text-sm">{i ? '子 Agent · '+(matchingReview.reviews?.[i-1]?.scope??matchingReview.scope) : '主 Agent'} · {r.model}
          {'reportedTokens' in r && typeof r.reportedTokens==='number' && <span className="ml-2 text-xs text-slate-500">CLI 报告 {r.reportedTokens} tokens</span>}</h3>
          <p className="mt-2 text-sm leading-6">{r.answer}</p>
        </section>)}
      </dialog>}
      <LlmConfigModal
        isOpen={llmModalOpen}
        onClose={() => setLlmModalOpen(false)}
        config={llmConfig}
        onSave={(cfg) => {
          setLlmConfig(cfg);
          if (cfg) {
            saveLocalJson(LS_LLM_CONFIG_KEY, cfg);
            showNotice(`已启用自定义 AI 模型：${cfg.chatModel}（视觉：${cfg.visionModel || cfg.chatModel}）`);
          } else {
            try {
              localStorage.removeItem(LS_LLM_CONFIG_KEY);
            } catch {
              // ignore
            }
            showNotice('已清除自定义 AI 配置，恢复服务端默认/离线规则模式');
          }
        }}
      />
    </div>
  );
}

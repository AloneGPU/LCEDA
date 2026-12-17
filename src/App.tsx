import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderUp,
  Download,
  RefreshCw,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Plus,
  Cpu,
  FileCode2,
  Undo2,
  Laptop,
  Smartphone,
  LayoutGrid,
  MessageSquare,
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
import { LlmConfigModal } from './components/LlmConfigModal';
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
  TerminalPreference,
  TerminalType,
} from './types/eda';

const LS_PROJECTS_KEY = 'lceda_local_projects_v1';
const LS_DATASHEETS_KEY = 'lceda_local_datasheets_v1';
const LS_SKILLS_KEY = 'lceda_local_skills_v1';
const LS_LLM_CONFIG_KEY = 'lceda_llm_config_v1';
const LS_MESSAGES_KEY = 'lceda_chat_messages_v1';
const LS_ACTIVE_PROJECT_KEY = 'lceda_active_project_id_v1';
const LS_ACTIVE_SKILL_KEY = 'lceda_active_skill_id_v1';
const LS_ASSEMBLY_DECISIONS_KEY = 'lceda_assembly_decisions_v1';

function compactMessagesForStorage(
  map: Record<string, AgentMessage[]>
): Record<string, AgentMessage[]> {
  const keys = Object.keys(map).slice(-12);
  const out: Record<string, AgentMessage[]> = {};
  for (const k of keys) {
    const list = Array.isArray(map[k]) ? map[k].slice(-40) : [];
    if (!list.length) continue;
    out[k] = list.map((m) => ({
      ...m,
      toolTraces: m.toolTraces?.slice(-12).map((t) => ({
        ...t,
        resultSummary: String(t.resultSummary || '').slice(0, 240),
      })),
      proposedDrawings: m.proposedDrawings?.map((d) => ({
        ...d,
        cliScript:
          d.cliScript && d.cliScript.length > 8000
            ? `${d.cliScript.slice(0, 8000)} /* truncated in storage */`
            : d.cliScript,
        pcbCliScript:
          d.pcbCliScript && d.pcbCliScript.length > 8000
            ? `${d.pcbCliScript.slice(0, 8000)} /* truncated in storage */`
            : d.pcbCliScript,
      })),
    }));
  }
  return out;
}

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

function detectViewportTerminal(): { terminalType: TerminalType; viewportWidth: number } {
  if (typeof window === 'undefined') return { terminalType: 'pc', viewportWidth: 1440 };
  const w = window.innerWidth;
  return { terminalType: w < 900 ? 'mobile' : 'pc', viewportWidth: w };
}

type DesktopTab = 'canvas' | 'audit' | 'datasheet' | 'skill' | 'cli';
type MobileNavTab = 'canvas' | 'agent' | 'audit' | 'datasheet' | 'more';

export default function App() {
  const [projects, setProjects] = useState<EdaProject[]>(() => loadLocalJson<EdaProject[]>(LS_PROJECTS_KEY, []));
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    const saved = loadLocalJson<EdaProject[]>(LS_PROJECTS_KEY, []);
    const storedActive = loadLocalJson<string | null>(LS_ACTIVE_PROJECT_KEY, null);
    // Keep the conversation key even if the larger project payload failed to persist.
    if (storedActive) return storedActive;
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
  const [canvasSubView, setCanvasSubView] = useState<'workbench' | 'topology'>('workbench');
  const [drcRefreshing, setDrcRefreshing] = useState(false);
  const [auditSubMode, setAuditSubMode] = useState<'board-review' | 'rule-list'>('board-review');
  const [mobileNav, setMobileNav] = useState<MobileNavTab>('canvas');
  const [mobileMoreView, setMobileMoreView] = useState<'hub' | 'skill' | 'cli'>('hub');

  const [selectedDesignator, setSelectedDesignator] = useState<string | null>(null);
  const [selectedNet, setSelectedNet] = useState<string | null>(null);
  const [assemblyDecisions, setAssemblyDecisions] = useState<Record<string, AssemblyDecision>>(() =>
    loadLocalJson<Record<string, AssemblyDecision>>(LS_ASSEMBLY_DECISIONS_KEY, {})
  );

  const [messagesByKey, setMessagesByKey] = useState<Record<string, AgentMessage[]>>(() =>
    loadLocalJson<Record<string, AgentMessage[]>>(LS_MESSAGES_KEY, {})
  );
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
  const [autoSyncToEda, setAutoSyncToEda] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('lceda_auto_sync_eda_v1');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [syncedProjectIds, setSyncedProjectIds] = useState<Set<string>>(() => new Set());
  /** Board (schematic+PCB) this tool created in EasyEDA; every later AI change redraws it IN PLACE. */
  const aiBoardTargetRef = useRef<{ schUuid?: string; pcbUuid?: string; boardName?: string } | null>(
    loadLocalJson<{ schUuid?: string; pcbUuid?: string; boardName?: string } | null>('lceda_ai_board_target_v1', null)
  );
  const syncInFlightRef = useRef(false);
  const memoryHydratedRef = useRef(false);
  const memorySaveTimerRef = useRef<number | null>(null);
  /** Round-trip to the editor for official locate / repair is in flight. */
  const [officialBusy, setOfficialBusy] = useState(false);

  // Local responsive terminal mode (PC / mobile viewport without cloud login)
  const [terminalEnv, setTerminalEnv] = useState(() => detectViewportTerminal());
  const [terminalPref, setTerminalPref] = useState<TerminalPreference>(() => {
    try {
      const saved = localStorage.getItem('lceda_terminal_pref');
      if (saved === 'pc' || saved === 'mobile' || saved === 'auto') return saved;
    } catch {
      // Ignore storage error
    }
    return 'auto';
  });

  const projectFileInputRef = useRef<HTMLInputElement>(null);

  const effectiveTerminal: TerminalType =
    terminalPref === 'auto' ? terminalEnv.terminalType : terminalPref;
  const isMobileMode = effectiveTerminal === 'mobile';
  const isSimulatedMobileOnPc = terminalEnv.terminalType === 'pc' && terminalPref === 'mobile';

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

  // Track viewport resize for responsive terminal matching
  useEffect(() => {
    const handleResize = () => {
      setTerminalEnv(detectViewportTerminal());
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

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

  // Hydrate durable server-side chat memory on mount (survives cache clear / localhost vs 127.0.0.1)
  useEffect(() => {
    let cancelled = false;
    fetch('/api/chat/memory')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.ok || !data.messagesByKey || typeof data.messagesByKey !== 'object') return;
        const diskMap = data.messagesByKey as Record<string, AgentMessage[]>;
        setMessagesByKey((localMap) => {
          const merged: Record<string, AgentMessage[]> = { ...localMap };
          for (const [k, diskList] of Object.entries(diskMap)) {
            if (!Array.isArray(diskList) || diskList.length === 0) continue;
            const localList = Array.isArray(merged[k]) ? merged[k] : [];
            const seenIds = new Set<string>();
            const combined: AgentMessage[] = [];
            for (const m of [...diskList, ...localList]) {
              if (!m || !m.id || seenIds.has(m.id)) continue;
              seenIds.add(m.id);
              combined.push(m);
            }
            merged[k] = combined.slice(-60);
          }
          return merged;
        });
        if (!activeProjectId) {
          const recoveredId = data.activeProjectId
            ? String(data.activeProjectId)
            : Object.entries(diskMap)
                .filter(([key, list]) => key !== '__workspace_empty__' && Array.isArray(list) && list.length > 0)
                .map(([key, list]) => ({
                  key,
                  latestId: Math.max(
                    0,
                    ...list.map((m) => Number(m?.id?.match(/(\d+)$/)?.[1] ?? 0))
                  ),
                }))
                .sort((a, b) => b.latestId - a.latestId)[0]?.key;
          if (recoveredId) setActiveProjectId(recoveredId);
        }
        if (!activeSkillId && data.activeSkillId) {
          setActiveSkillId(String(data.activeSkillId));
        }
      })
      .catch(() => {
        /* ignore disk memory unavailability */
      })
      .finally(() => {
        if (!cancelled) memoryHydratedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Save chat memory to both localStorage (immediate) and server disk (400ms debounced)
  useEffect(() => {
    const compacted = compactMessagesForStorage(messagesByKey);
    saveLocalJson(LS_MESSAGES_KEY, compacted);
    if (!memoryHydratedRef.current) return;
    if (memorySaveTimerRef.current) {
      window.clearTimeout(memorySaveTimerRef.current);
    }
    memorySaveTimerRef.current = window.setTimeout(() => {
      void fetch('/api/chat/memory', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messagesByKey: compacted,
          activeProjectId,
          activeSkillId,
        }),
      }).catch(() => {
        /* non-fatal */
      });
    }, 400);
    return () => {
      if (memorySaveTimerRef.current) {
        window.clearTimeout(memorySaveTimerRef.current);
      }
    };
  }, [messagesByKey, activeProjectId, activeSkillId]);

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

  const handleToggleAutoSync = () => {
    setAutoSyncToEda((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('lceda_auto_sync_eda_v1', next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      showNotice(next ? '已开启「实时自动同步到嘉立创EDA」：AI 绘板后将自动同步写入桌面端' : '已暂停自动同步（仅网页预览，仍可随时手动同步）');
      return next;
    });
  };

  const updateActiveProject = (updater: (prev: EdaProject) => EdaProject) => {
    if (!activeProject) return;
    const next = updater(activeProject);
    setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? next : p)));
  };

  const handleChangeTerminalPref = (pref: TerminalPreference) => {
    setTerminalPref(pref);
    try {
      localStorage.setItem('lceda_terminal_pref', pref);
    } catch {
      // Ignore storage error
    }
    showNotice(
      pref === 'auto'
        ? '已切换为自动匹配当前设备屏幕'
        : pref === 'pc'
        ? '已锁定 PC 桌面工作台视图'
        : '已切换为移动端触控审查视图'
    );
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
    setMobileNav('canvas');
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
    if (!bridgeConnected) {
      showNotice('未连接本地嘉立创EDA客户端，无法刷新真机 DRC。');
      return;
    }
    setDrcRefreshing(true);
    try {
      const resp = await fetch('/api/live/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectName: activeProject?.name }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.project) {
        throw new Error(data.error || '刷新真机画布与 DRC 失败');
      }
      const captured = data.project as EdaProject;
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
        `${reason ? `已完成「${reason}」并` : '已'}刷新真机官方 DRC：当前 ${errs} 项错误 / ${warns} 项警告（评分 ${freshReport.geometryMetrics.layoutScore}/100）`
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
    setLiveEditBusy(true);
    try {
      const out = await applyLiveEdits(ops);
      if (out.failed.length) {
        showNotice(`⚠️ 部分写入失败：${out.failed.map((f) => `${f.op}（${f.error}）`).join('；')}`);
      }
      if (out.applied.length) {
        const parts = out.applied.map((a) => {
          const op = String(a.op ?? '');
          if (op === 'deletePours') return `删除铺铜 ${a.removed ?? 0} 个`;
          if (op === 'createPour') return `新建 ${a.net ?? 'GND'}@${a.layer ?? '?'} 铺铜`;
          if (op === 'setTrackWidth') return `改线宽 ${a.changed ?? 0} 段`;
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
        showNotice(`已写入嘉立创EDA并刷新官方 DRC：当前 ${errs} 项错误 / ${warns} 项警告（评分 ${freshReport.geometryMetrics.layoutScore}/100）`);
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
    if (syncInFlightRef.current) {
      showNotice('⏳ 当前已有同步写入正在嘉立创EDA客户端中执行，请等待本次完成…');
      return;
    }
    syncInFlightRef.current = true;
    setSyncToEdaBusy(true);
    const label =
      mode === 'new_board'
        ? '同步原理图 + PCB'
        : mode === 'current_sch'
        ? '当前原理图页'
        : '当前 PCB 页';
    showNotice(`正在自动同步写入嘉立创EDA（${label}），请稍候约 15~40 秒，客户端窗口将实时绘制...`);
    try {
      const resp = await fetch('/api/cli/sync-project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: targetProj,
          mode,
          target: mode === 'new_board' ? aiBoardTargetRef.current : undefined,
          autoConverge: mode !== 'current_sch',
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
      if (!data.routing || data.routing.state === 'verified') setSyncedProjectIds((prev) => {
        const next = new Set(prev);
        next.add(targetProj.id);
        return next;
      });
      if (mode === 'new_board' && val?.schUuid && val?.pcbUuid) {
        aiBoardTargetRef.current = { schUuid: val.schUuid, pcbUuid: val.pcbUuid, boardName: val.boardName };
        saveLocalJson('lceda_ai_board_target_v1', aiBoardTargetRef.current);
      }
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
            ? `已自动完成「${rep.boardName || targetProj.name}」多轮真机检错与收敛：DRC ${rep.beforeDrcCount} → 0，飞线 ${rep.beforeRatlines} → 0（评分 ${rep.qualityScore}/100）。`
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
          `✅ 已实时同步到嘉立创EDA「${val.boardName || targetProj.name}」（${val.log?.find?.((l: { step: string }) => l.step === 'targetBoard')?.replaceExisting ? '原地覆盖更新，未新建板卡' : '首次创建'}）：原理图 ${val.schPlaced ?? 0} 器件 / ${val.wiredPins ?? 0} 引脚扇出；PCB 板框${val.outlineDrawn ? '已绘' : '未绘'} / ${val.footprintsPlaced ?? 0} 封装 / ${val.trackSegsDrawn ?? 0} 走线段 / ${val.viasDrawn ?? 0} 过孔${drcText}！`
        );
      } else if (mode === 'current_sch') {
        showNotice(
          `✅ 已写入嘉立创EDA原理图：放置器件 ${val.placedCount ?? 0} 个，自动连线 ${val.wiredPins ?? 0} 引脚（网络标识 ${val.netFlags ?? 0} / 网络端口 ${val.netLabels ?? 0}）。`
        );
      } else {
        showNotice(
          `✅ 已写入嘉立创EDA PCB：板框${val.outlineDrawn ? '已绘' : '未绘'}，封装 ${val.footprintsPlaced ?? 0} 个，走线段 ${val.trackSegsDrawn ?? 0} 条，过孔 ${val.viasDrawn ?? 0} 个${drcText}。`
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
    setOptimizingLoop(true);
    showNotice('正在复核 DRC、飞线和可修复的线宽与铺铜问题…');
    try {
      const resp = await fetch('/api/cli/optimize-loop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: activeProject,
          maxRounds,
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
          ? `✅ 持续优化已收敛至完美状态：DRC ${rep.beforeDrcCount} → 0，飞线 ${rep.beforeRatlines} → 0（评分 ${rep.qualityScore}/100）。`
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
          ? `✅ 完美收敛：DRC=0 / 飞线=0 / 评分 100`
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
        content: `已完成打板前三维独立交叉审查（${rep.disclaimer}）：当前共检出 P0 阻塞 ${p0Cnt} 项、P1 提醒 ${p1Cnt} 项，并生成 ${rep.manualChecklist.length} 项人工终检勾选清单。`,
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
    setMobileNav('canvas');
    const stageReadyForSync = !drawing.stage || drawing.stage === 'full' || drawing.stage === 'routing';
    if (bridgeConnected && autoSyncToEda && stageReadyForSync) {
      void handleSyncProjectToEda('new_board', nextProj);
    } else {
      const stageHint =
        drawing.stage === 'schematic'
          ? '（原理图阶段已就绪，审核后可点击「推进至 PCB 预布局」）'
          : drawing.stage === 'placement'
          ? '（PCB 预布局已就绪，审核后可推进到本地布线）'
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
    setMobileNav('canvas');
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
        const out = await applyRepair(plan.intent, { bridgeUrl, recap: true });
        if (!out.ok) {
          showNotice(`⚠️ 「${plan.title}」失败：${out.error || out.report?.error || '未知错误'}`);
          break;
        }
        done.push(`${plan.title}（改动 ${out.report?.changed ?? 0} 处）`);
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
      setMobileNav('canvas');
      showNotice(`已导入工程：${parsed.name}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '导入工程失败');
    } finally {
      if (projectFileInputRef.current) projectFileInputRef.current.value = '';
    }
  };

  const handleSyncFromLocalClient = async () => {
    try {
      const resp = await fetch('/api/live/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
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
      setActiveProjectId(synced.id);
      setActiveTab('canvas');
      setMobileNav('canvas');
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
        cliCommands: data.cliCommands,
        degradedMode: data.degradedMode,
      };

      const nextMsgs = [...prevMsgs, userMsg, assistantMsg];

      if (Array.isArray(data.proposedDrawings) && data.proposedDrawings.length > 0) {
        const drawingsList = data.proposedDrawings as DesignDrawingAction[];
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
        const allStagesReady = drawingsList.every(
          (d) => !d.stage || d.stage === 'full' || d.stage === 'routing'
        );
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
                ? '已开启手动模式，可点顶部按钮写入嘉立创EDA。'
                : '连接嘉立创EDA客户端后即可实时同步绘制！'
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
      const compacted = compactMessagesForStorage(next);
      saveLocalJson(LS_MESSAGES_KEY, compacted);
      if (memoryHydratedRef.current) {
        void fetch('/api/chat/memory', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messagesByKey: compacted,
            activeProjectId,
            activeSkillId,
          }),
        }).catch(() => {});
      }
      return next;
    });
    showNotice('已清空当前对话记录（本地缓存与磁盘记忆已同步更新）');
  };

  const renderAgentPanel = () => (
    <AgentPanel
      project={activeProject}
      activeSkill={activeSkill}
      messages={activeMessages}
      isRunning={agentRunning}
      bridgeConnected={bridgeConnected}
      onSendPrompt={handleSendAgentPrompt}
      onClearMessages={handleClearCurrentMessages}
      onApplyPatch={handleApplyPatch}
      onApplyDrawing={handleApplyDrawing}
      optimizingLoop={optimizingLoop}
      preTapeoutBusy={preTapeoutBusy}
      onRunContinuousOptimization={() => void handleRunContinuousOptimization(3)}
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
        setMobileNav('datasheet');
      }}
    />
  );

  const renderEmptyCanvasOnboarding = (compact = false) => (
    <div className={`flex-1 bg-white border border-slate-200 rounded-xl flex flex-col justify-center items-center ${compact ? 'p-5' : 'p-10'} text-center`}>
      <div className="max-w-xl space-y-5">
        <div className="space-y-2">
          <h1 className={`${compact ? 'text-lg' : 'text-xl'} font-bold text-slate-900`}>
            接入真实 EDA 工程或由 AI 创建原理图与 PCB
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            本地即开即用，无需登录。支持导入设计文件、通过官方 CLI 采集运行中的嘉立创 EDA 专业版画布，或由 AI 结合原理图与芯片手册协同设计、审查与矫正。
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
          <button
            type="button"
            onClick={() => projectFileInputRef.current?.click()}
            className="min-h-[44px] p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors space-y-1.5"
          >
            <FolderUp className="w-5 h-5 text-blue-600" />
            <div className="text-sm font-semibold text-slate-900">导入工程文件</div>
            <div className="text-xs text-slate-500 leading-relaxed">
              支持 .epro、.esch、.epcb、KiCad .net 与 JSON。
            </div>
          </button>

          <button
            type="button"
            onClick={handleSyncFromLocalClient}
            className="min-h-[44px] p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors space-y-1.5"
          >
            <Cpu className="w-5 h-5 text-slate-900" />
            <div className="text-sm font-semibold text-slate-900">采集桌面客户端</div>
            <div className="text-xs text-slate-500 leading-relaxed">
              通过官方 lceda-pro CLI 直接采集当前画布器件、网络与 DRC。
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
              创建 60×45mm 双层板工程，配合 AI 绘制或手册校验。
            </div>
          </button>
        </div>

        <div className="pt-1 flex flex-wrap items-center justify-center gap-2 scroll-mb-24 text-xs text-slate-500">
          <button
            type="button"
            onClick={() => {
              setAuditSubMode('board-review');
              setActiveTab('audit');
              setMobileNav('audit');
            }}
            className="min-h-[40px] inline-flex items-center gap-1.5 text-blue-700 hover:underline font-medium"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{isMobileMode ? '截图体检' : '自绘板原理图/PCB 截图体检'}</span>
          </button>
          <span className="hidden sm:inline" aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              setActiveTab('datasheet');
              setMobileNav('datasheet');
            }}
            className="min-h-[40px] inline-flex items-center gap-1.5 text-slate-700 hover:text-blue-600 font-medium"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>{isMobileMode ? '芯片手册' : '先上传芯片 Datasheet PDF'}</span>
          </button>
          <span className="hidden sm:inline" aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              setActiveTab('cli');
              setMobileNav('more');
              setMobileMoreView('cli');
            }}
            className="min-h-[40px] scroll-mb-24 inline-flex items-center gap-1 text-slate-700 hover:text-blue-600 font-medium"
          >
            <Terminal className="h-3.5 w-3.5" />
            {isMobileMode ? 'CLI / MCP' : '打开 CLI / MCP 控制台'}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className={`min-h-screen bg-slate-100/70 ${isSimulatedMobileOnPc ? 'py-0 sm:py-4' : ''}`}>
      {/* Shared Hidden File Input */}
      <input
        ref={projectFileInputRef}
        type="file"
        accept=".epro,.json,.zip,.net,.esch,.epcb"
        onChange={handleImportProject}
        className="hidden"
      />

      <div
        className={`min-h-screen flex flex-col bg-slate-50 text-slate-900 ${
          isSimulatedMobileOnPc
            ? 'max-w-[430px] mx-auto border-x border-slate-200 shadow-sm min-h-screen'
            : ''
        }`}
      >
        {/* ======================== PC TOP BAR ======================== */}
        {!isMobileMode ? (
          <>
            <header className="bg-white border-b border-slate-200 px-6 h-14 flex items-center justify-between gap-8 shrink-0">
              <a
                href="#top"
                onClick={(e) => {
                  e.preventDefault();
                  setActiveTab('canvas');
                }}
                className="text-base font-bold font-display tracking-tight text-slate-900 whitespace-nowrap shrink-0"
              >
                LCEDA Copilot
              </a>

              <nav className="flex items-center gap-6 overflow-x-auto">
                {(
                  [
                    ['canvas', '协同画布'],
                    ['audit', '审查报告'],
                    ['datasheet', '芯片手册'],
                    ['skill', 'Skill 定制'],
                    ['cli', 'CLI 与 MCP'],
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                      activeTab === tab
                        ? 'border-slate-900 text-slate-900'
                        : 'border-transparent text-slate-500 hover:text-slate-900'
                    }`}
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
                    setActiveTab('cli');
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
            <div className="bg-white border-b border-slate-200 px-6 py-2.5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <label htmlFor="project-select" className="text-xs font-medium text-slate-500 shrink-0">
                  工程工作区
                </label>
                <select
                  id="project-select"
                  value={activeProject?.id ?? ''}
                  onChange={(e) => {
                    setActiveProjectId(e.target.value || null);
                    setSelectedDesignator(null);
                    setSelectedNet(null);
                  }}
                  className="text-xs font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 max-w-md focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                >
                  {projects.length === 0 ? (
                    <option value="">尚未加载工程 (请导入或创建)</option>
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
                  disabled={drcRefreshing}
                  onClick={() =>
                    activeProject && bridgeConnected
                      ? void handleRefreshLiveDrc('手动复查')
                      : void handleSyncFromLocalClient()
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100/70 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${drcRefreshing ? 'animate-spin' : ''}`} />
                  <span>{drcRefreshing ? '刷新官方 DRC 中...' : '刷新真机画布 & DRC'}</span>
                </button>

                {bridgeConnected && (
                  <button
                    type="button"
                    disabled={optimizingLoop || syncToEdaBusy}
                    onClick={() => void handleRunContinuousOptimization(4)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-violet-700 bg-violet-50 border border-violet-200 hover:bg-violet-100/80 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                    title="检查 DRC 和飞线，复核线宽与铺铜修复结果"
                  >
                    <Sparkles className={`w-3.5 h-3.5 ${optimizingLoop ? 'animate-spin' : ''}`} />
                    <span>{optimizingLoop ? '多轮持续优化中...' : '持续优化至 0 DRC'}</span>
                  </button>
                )}

                {activeProject && (
                  <button
                    type="button"
                    onClick={handleExportProjectJson}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出工程 JSON</span>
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

              {/* Unboxed Tabular Audit Metrics */}
              <div className="flex items-center gap-3.5 text-xs tabular-nums">
                {statusNotice && <span className="text-blue-700 font-medium">{statusNotice}</span>}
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
                {activeProject ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveTab('audit')}
                      className="inline-flex items-center gap-1.5 text-rose-700 hover:underline font-medium"
                    >
                      <AlertOctagon className="w-3.5 h-3.5" />
                      <span>错误 {errorCount}</span>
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
                    {errorCount === 0 && warningCount === 0 ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>规则通过</span>
                      </span>
                    ) : (
                      <span className="text-slate-500">手册 {activeDatasheets.length} 份</span>
                    )}
                  </>
                ) : (
                  <span className="text-slate-500">手册 {activeDatasheets.length} 份 · 等待工程接入</span>
                )}
              </div>
            </div>
          </>
        ) : (
          /* ======================== MOBILE COMPACT TOP BAR (<=52px) ======================== */
          <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 px-3 h-[52px] flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setMobileNav('canvas');
              }}
              className="min-h-[44px] px-1 flex items-center gap-1.5 text-sm font-bold font-display text-slate-900 whitespace-nowrap shrink-0"
            >
              <span>LCEDA</span>
            </button>

            <div className="min-w-0 flex-1 text-center px-1">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {activeProject ? activeProject.name : '移动端协同审查台'}
              </div>
              <div className="text-[10px] text-slate-500 truncate tabular-nums">
                {activeProject
                  ? `错误 ${errorCount} · 警告 ${warningCount}`
                  : bridgeConnected
                  ? '本地客户端已连接'
                  : '本地工作台模式'}
              </div>
            </div>

            <button
              type="button"
              onClick={() => handleChangeTerminalPref('pc')}
              aria-label="切换桌面端视图"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <Laptop className="w-4.5 h-4.5" />
            </button>
          </header>
        )}

        {/* ======================== PC MAIN VIEWPORT ======================== */}
        {!isMobileMode ? (
          <main className="flex-1 p-5 max-w-[1600px] w-full mx-auto min-h-0">
            {activeTab === 'canvas' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 h-[calc(100vh-148px)] min-h-[640px]">
                <div className="lg:col-span-8 flex flex-col gap-3 min-h-0">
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
                            真机缺陷与一键修复（{findings.length}）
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
                            拓扑索引图（辅佐定位）
                          </button>
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          {bridgeConnected && (
                            <button
                              type="button"
                              disabled={drcRefreshing}
                              onClick={() => void handleRefreshLiveDrc('复跑官方 DRC')}
                              className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium whitespace-nowrap disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${drcRefreshing ? 'animate-spin' : ''}`} />
                              <span>{drcRefreshing ? '正在刷新 DRC...' : '刷新真机 DRC'}</span>
                            </button>
                          )}
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <button
                            type="button"
                            onClick={() => {
                              setAuditSubMode('board-review');
                              setActiveTab('audit');
                            }}
                            className="text-slate-700 hover:underline font-medium whitespace-nowrap"
                          >
                            自绘板深度体检 →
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
                              onSyncToEda={(m) => void handleSyncProjectToEda(m)}
                              syncBusy={syncToEdaBusy}
                              bridgeConnected={bridgeConnected}
                              autoSyncEnabled={autoSyncToEda}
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
                    renderEmptyCanvasOnboarding(false)
                  )}
                </div>

                <div className="lg:col-span-4 min-h-0">{renderAgentPanel()}</div>
              </div>
            )}

            {activeTab === 'audit' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 h-[calc(100vh-148px)] min-h-[640px]">
                <div className="lg:col-span-8 flex flex-col gap-3 min-h-0">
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
                <div className="lg:col-span-4 min-h-0">{renderAgentPanel()}</div>
              </div>
            )}

            {activeTab === 'datasheet' && (
              <div className="h-[calc(100vh-148px)] min-h-[640px]">
                <DatasheetReaderView
                  datasheets={activeDatasheets}
                  llmConfig={llmConfig}
                  onAddDatasheet={handleAddDatasheet}
                />
              </div>
            )}

            {activeTab === 'skill' && (
              <div className="h-[calc(100vh-148px)] min-h-[640px]">
                {renderSkillDesigner()}
              </div>
            )}

            {activeTab === 'cli' && (
              <div className="h-[calc(100vh-148px)] min-h-[640px]">
                <CliMcpBridgeView
                  bridgeUrl={bridgeUrl}
                  bridgeConnected={bridgeConnected}
                  activeSkill={activeSkill}
                  project={activeProject}
                  isMobileTerminal={false}
                  onBridgeUrlChange={setBridgeUrl}
                  onCheckBridge={handleCheckBridge}
                  cliLogs={cliLogs}
                  onRunCliArgs={handleRunCliArgs}
                  onLiveCapture={handleSyncFromLocalClient}
                />
              </div>
            )}
          </main>
        ) : (
          /* ======================== MOBILE MAIN VIEWPORT ======================== */
          <main className="flex-1 p-3 pb-20 space-y-3 min-w-0">
            {/* Scrollable mobile context notice & quick project bar */}
            {statusNotice && (
              <div className="px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-800 font-medium">
                {statusNotice}
              </div>
            )}

            {mobileNav !== 'agent' && (
              <div className="bg-white border border-slate-200 rounded-xl p-2.5 flex items-center gap-2">
                <select
                  aria-label="切换当前工程"
                  value={activeProject?.id ?? ''}
                  onChange={(e) => {
                    setActiveProjectId(e.target.value || null);
                    setSelectedDesignator(null);
                    setSelectedNet(null);
                  }}
                  className="flex-1 min-w-0 min-h-[40px] text-xs font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                >
                  {projects.length === 0 ? (
                    <option value="">未加载工程（请导入或云端拉取）</option>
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
                  className="min-h-[40px] px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg whitespace-nowrap shrink-0"
                >
                  导入
                </button>
                {activeProject && activeSnapshots.length > 0 && (
                  <button
                    type="button"
                    onClick={handleRollbackSnapshot}
                    className="min-h-[40px] px-2.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg whitespace-nowrap shrink-0"
                  >
                    撤销
                  </button>
                )}
              </div>
            )}

            {mobileNav === 'canvas' && (
              <div className="space-y-3">
                {activeProject ? (
                  <>
                    {activeProject.sourceFormat === 'epro' && (
                      <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-slate-700">
                        <span className="leading-snug">
                          .epro 为轻量拓扑预览（器件 / 网络 / 走线实测；符号图形与铺铜顶点不采集）；1:1 原生编辑与实时 DRC 需在 PC 端连接嘉立创EDA客户端。
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setMobileNav('more');
                            setMobileMoreView('cli');
                          }}
                          className="min-h-[36px] px-2 text-blue-700 font-medium whitespace-nowrap shrink-0"
                        >
                          查看桥接
                        </button>
                      </div>
                    )}
                    <div className="min-h-[460px]">
                      <SchematicPcbCanvas
                        project={activeProject}
                        findings={findings}
                        selectedDesignator={selectedDesignator}
                        selectedNet={selectedNet}
                        onSelectDesignator={setSelectedDesignator}
                        onSelectNet={setSelectedNet}
                        onLiveEdit={handleLiveEdit}
                        liveEditBusy={liveEditBusy}
                        onSyncToEda={(m) => void handleSyncProjectToEda(m)}
                        syncBusy={syncToEdaBusy}
                        bridgeConnected={bridgeConnected}
                        autoSyncEnabled={autoSyncToEda}
                        onToggleAutoSync={handleToggleAutoSync}
                        isSyncedToEda={syncedProjectIds.has(activeProject.id)}
                        compactMobile={true}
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
                    <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2 text-xs">
                      {selectedComp ? (
                        <div className="space-y-1">
                          <div className="font-mono font-bold text-slate-900">
                            {selectedComp.designator} · {selectedComp.value}
                          </div>
                          <div className="text-slate-500">
                            封装 {selectedComp.footprint}
                            {selectedComp.lcscPart ? ` · ${selectedComp.lcscPart}` : ''}
                            {selectedFp ? ` · (${selectedFp.x}mm, ${selectedFp.y}mm)` : ''}
                          </div>
                        </div>
                      ) : (
                        <div className="text-slate-600 leading-relaxed">{activeProject.description}</div>
                      )}
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setMobileNav('audit')}
                          className="flex-1 min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 font-medium"
                        >
                          查看 {findings.length} 项审查
                        </button>
                        <button
                          type="button"
                          onClick={() => setMobileNav('agent')}
                          className="flex-1 min-h-[44px] px-3 py-2 rounded-lg bg-slate-900 text-white font-medium"
                        >
                          唤起 AI 协同分析
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  renderEmptyCanvasOnboarding(true)
                )}
              </div>
            )}

            {mobileNav === 'agent' && (
              <div className="h-[calc(100dvh-136px)] min-h-[420px]">
                {renderAgentPanel()}
              </div>
            )}

            {mobileNav === 'audit' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-200/70 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setAuditSubMode('board-review')}
                    className={`min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                      auditSubMode === 'board-review' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    自绘板体检
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuditSubMode('rule-list')}
                    className={`min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                      auditSubMode === 'rule-list' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    ERC/DRC 明细 ({findings.length})
                  </button>
                </div>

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
                  <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                    <div className="text-sm font-semibold text-slate-900">尚无待审查的工程数据</div>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      请先导入工程、从本地嘉立创客户端采集画布，或切换到「自绘板体检」直接上传原理图/PCB 截图审查。
                    </p>
                    <button
                      type="button"
                      onClick={() => projectFileInputRef.current?.click()}
                      className="min-h-[44px] px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg"
                    >
                      导入工程文件
                    </button>
                  </div>
                )}
              </div>
            )}

            {mobileNav === 'datasheet' && (
              <DatasheetReaderView
                datasheets={activeDatasheets}
                llmConfig={llmConfig}
                onAddDatasheet={handleAddDatasheet}
              />
            )}

            {mobileNav === 'more' && (
              <div className="space-y-3">
                {/* Mobile More Sub-Navigation */}
                <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-200/70 rounded-xl">
                  {(
                    [
                      ['hub', '工作台工具'],
                      ['skill', 'Skill 定制'],
                      ['cli', 'CLI / MCP'],
                    ] as const
                  ).map(([view, label]) => (
                    <button
                      key={view}
                      type="button"
                      onClick={() => setMobileMoreView(view)}
                      className={`min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                        mobileMoreView === view
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {mobileMoreView === 'hub' && (
                  <div className="space-y-3">
                    <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => handleChangeTerminalPref('pc')}
                        className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50"
                      >
                        <div className="flex items-center gap-3">
                          <Smartphone className="w-4.5 h-4.5 text-blue-600" />
                          <div>
                            <div className="text-xs font-semibold text-slate-900">
                              切换桌面工作台视图
                            </div>
                            <div className="text-[11px] text-slate-500">
                              本地运行模式（已自动保存工程与芯片手册至浏览器）
                            </div>
                          </div>
                        </div>
                        <span className="text-xs text-blue-600 font-medium">切换</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => projectFileInputRef.current?.click()}
                        className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50"
                      >
                        <div className="flex items-center gap-3">
                          <FolderUp className="w-4.5 h-4.5 text-slate-700" />
                          <div>
                            <div className="text-xs font-semibold text-slate-900">导入 .epro / 网表 / JSON</div>
                            <div className="text-[11px] text-slate-500">从手机本地文件管理器加载工程</div>
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={handleCreateBlankProject}
                        className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50"
                      >
                        <div className="flex items-center gap-3">
                          <Plus className="w-4.5 h-4.5 text-emerald-700" />
                          <div>
                            <div className="text-xs font-semibold text-slate-900">新建空白工程</div>
                            <div className="text-[11px] text-slate-500">创建双层板配合 AI 直接绘制</div>
                          </div>
                        </div>
                      </button>

                      {activeProject && (
                        <button
                          type="button"
                          onClick={handleExportProjectJson}
                          className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50"
                        >
                          <div className="flex items-center gap-3">
                            <Download className="w-4.5 h-4.5 text-slate-700" />
                            <div>
                              <div className="text-xs font-semibold text-slate-900">导出当前工程 JSON</div>
                              <div className="text-[11px] text-slate-500">下载结构化网表与 PCB 快照</div>
                            </div>
                          </div>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleExportSkillZip()}
                        className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50"
                      >
                        <div className="flex items-center gap-3">
                          <Terminal className="w-4.5 h-4.5 text-slate-700" />
                          <div>
                            <div className="text-xs font-semibold text-slate-900">
                              {activeSkill ? '导出当前专属 Skill 包' : '导出通用 Agent Skill (.zip)'}
                            </div>
                            <div className="text-[11px] text-slate-500">含 MCP Server 与本地桥接脚本</div>
                          </div>
                        </div>
                      </button>
                    </div>
                  </div>
                )}

                {mobileMoreView === 'skill' && renderSkillDesigner()}

                {mobileMoreView === 'cli' && (
                  <CliMcpBridgeView
                    bridgeUrl={bridgeUrl}
                    bridgeConnected={bridgeConnected}
                    activeSkill={activeSkill}
                    project={activeProject}
                    isMobileTerminal={true}
                    onBridgeUrlChange={setBridgeUrl}
                    onCheckBridge={handleCheckBridge}
                    cliLogs={cliLogs}
                    onRunCliArgs={handleRunCliArgs}
                    onLiveCapture={handleSyncFromLocalClient}
                  />
                )}
              </div>
            )}
          </main>
        )}

        {/* ======================== MOBILE FIXED BOTTOM TAB BAR (56px) ======================== */}
        {isMobileMode && (
          <nav
            aria-label="移动端主导航"
            className={`fixed bottom-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 h-[56px] grid grid-cols-5 items-center ${
              isSimulatedMobileOnPc
                ? 'left-1/2 -translate-x-1/2 w-full max-w-[430px]'
                : 'left-0 right-0'
            }`}
          >
            {(
              [
                ['canvas', '画布', LayoutGrid],
                ['agent', 'AI助手', MessageSquare],
                ['audit', '审查', ShieldCheck],
                ['datasheet', '手册', BookOpen],
                ['more', '更多', Sliders],
              ] as const
            ).map(([tab, label, Icon]) => {
              const active = mobileNav === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setMobileNav(tab)}
                  className={`h-full min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                    active ? 'text-blue-600 font-semibold' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <div className="relative">
                    <Icon className="w-5 h-5" />
                    {tab === 'audit' && errorCount > 0 && (
                      <span className="absolute -top-1 -right-2 text-[9px] font-mono font-bold text-rose-700 bg-rose-100 px-1 rounded-xs tabular-nums">
                        {errorCount}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] leading-none">{label}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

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

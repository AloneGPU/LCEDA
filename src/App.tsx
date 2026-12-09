import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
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
  Share2,
} from 'lucide-react';
import {
  LCEDA_CLIENT_SYNC_SCRIPT,
  applyDesignDrawing,
  applyDesignPatch,
  parseEasyEdaFile,
  runCoDesignAuditWithReport,
} from './lib/edaAnalyzer';
import { downloadAgentSkillZip } from './lib/skillBundleBuilder';
import { auth, signInWithGoogle, signOutUser } from './lib/firebase';
import {
  createSharedProjectSnapshot,
  deleteCloudSkill,
  detectTerminalEnvironment,
  ensureUserProfile,
  fetchSharedProjectSnapshot,
  getOrCreateTerminalSessionId,
  subscribeCloudWorkspace,
  updateUserTerminalPreference,
  upsertCloudDatasheet,
  upsertCloudProject,
  upsertCloudSkill,
  upsertTerminalSession,
} from './lib/cloudWorkspace';
import { SchematicPcbCanvas } from './components/SchematicPcbCanvas';
import { AgentPanel } from './components/AgentPanel';
import { AuditReportView } from './components/AuditReportView';
import { BoardReviewView } from './components/BoardReviewView';
import { DatasheetReaderView } from './components/DatasheetReaderView';
import { CliMcpBridgeView } from './components/CliMcpBridgeView';
import { SkillDesignerView } from './components/SkillDesignerView';
import { MultiTerminalPanel } from './components/MultiTerminalPanel';
import type {
  AgentMessage,
  AuditFinding,
  CustomFabConstraints,
  CustomSkillProfile,
  DatasheetSpec,
  DesignDrawingAction,
  DesignPatchAction,
  EdaProject,
  SnapshotEntry,
  TerminalPreference,
  TerminalSession,
  TerminalType,
  UserAccountProfile,
} from './types/eda';

type DesktopTab = 'canvas' | 'audit' | 'datasheet' | 'skill' | 'cli';
type MobileNavTab = 'canvas' | 'agent' | 'audit' | 'datasheet' | 'more';

export default function App() {
  const [projects, setProjects] = useState<EdaProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [standaloneDatasheets, setStandaloneDatasheets] = useState<DatasheetSpec[]>([]);
  const [customSkills, setCustomSkills] = useState<CustomSkillProfile[]>([]);
  const [activeSkillId, setActiveSkillId] = useState<string | null>(null);
  const [snapshotsByProject, setSnapshotsByProject] = useState<Record<string, SnapshotEntry[]>>({});

  const [activeTab, setActiveTab] = useState<DesktopTab>('canvas');
  const [auditSubMode, setAuditSubMode] = useState<'board-review' | 'rule-list'>('board-review');
  const [mobileNav, setMobileNav] = useState<MobileNavTab>('canvas');
  const [mobileMoreView, setMobileMoreView] = useState<'hub' | 'skill' | 'cli'>('hub');

  const [selectedDesignator, setSelectedDesignator] = useState<string | null>(null);
  const [selectedNet, setSelectedNet] = useState<string | null>(null);

  const [messagesByKey, setMessagesByKey] = useState<Record<string, AgentMessage[]>>({});
  const [agentRunning, setAgentRunning] = useState(false);

  const [bridgeUrl, setBridgeUrl] = useState('http://127.0.0.1:49731');
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [cliLogs, setCliLogs] = useState<Array<{ id: string; command: string; output: string; ok: boolean }>>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Multi-user & Multi-terminal state
  const [terminalEnv, setTerminalEnv] = useState(() => detectTerminalEnvironment());
  const [terminalPref, setTerminalPref] = useState<TerminalPreference>(() => {
    try {
      const saved = localStorage.getItem('lceda_terminal_pref');
      if (saved === 'pc' || saved === 'mobile' || saved === 'auto') return saved;
    } catch {
      // Ignore storage error
    }
    return 'auto';
  });
  const [sessionId] = useState(() => getOrCreateTerminalSessionId());
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserAccountProfile | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [terminalSessions, setTerminalSessions] = useState<TerminalSession[]>([]);
  const [cloudCounts, setCloudCounts] = useState({ projects: 0, datasheets: 0, skills: 0 });
  const [terminalCenterOpen, setTerminalCenterOpen] = useState(false);
  const [pendingShareId, setPendingShareId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    return params.get('share');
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
    () => (activeProject ? runCoDesignAuditWithReport(activeProject, currentSnapshotId) : null),
    [activeProject, currentSnapshotId]
  );
  const findings = reportBundle?.findings ?? [];
  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  const messageKey = activeProject?.id ?? '__workspace_empty__';
  const activeMessages = messagesByKey[messageKey] ?? [];
  const activeDatasheets = activeProject?.datasheets ?? standaloneDatasheets;

  const showNotice = (msg: string) => {
    setStatusNotice(msg);
    setTimeout(() => setStatusNotice(null), 5000);
  };

  // Track viewport resize for responsive terminal matching
  useEffect(() => {
    const handleResize = () => {
      setTerminalEnv(detectTerminalEnvironment());
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      setAuthReady(true);
      if (!u) {
        setUserProfile(null);
        setTerminalSessions([]);
        setCloudCounts({ projects: 0, datasheets: 0, skills: 0 });
      }
    });
    return unsub;
  }, []);

  // Ensure profile + subscribe cloud workspace when authenticated
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    let active = true;

    ensureUserProfile(firebaseUser, terminalPref, terminalEnv.deviceLabel)
      .then((profile) => {
        if (!active) return;
        setUserProfile(profile);
      })
      .catch((err) => {
        console.error('Failed to ensure user profile:', err);
      });

    const unsubCloud = subscribeCloudWorkspace(firebaseUser.uid, {
      onProjects: (cloudProjects) => {
        setCloudCounts((prev) => ({ ...prev, projects: cloudProjects.length }));
        setProjects((prev) => {
          const cloudIds = new Set(cloudProjects.map((p) => p.id));
          const localOnly = prev.filter((p) => !cloudIds.has(p.id));
          return [...cloudProjects, ...localOnly];
        });
        setActiveProjectId((curr) => curr ?? cloudProjects[0]?.id ?? null);
      },
      onDatasheets: (cloudDs) => {
        setCloudCounts((prev) => ({ ...prev, datasheets: cloudDs.length }));
        setStandaloneDatasheets((prev) => {
          const cloudIds = new Set(cloudDs.map((d) => d.id));
          const localOnly = prev.filter((d) => !cloudIds.has(d.id));
          return [...cloudDs, ...localOnly];
        });
      },
      onSkills: (cloudSkills) => {
        setCloudCounts((prev) => ({ ...prev, skills: cloudSkills.length }));
        setCustomSkills((prev) => {
          const cloudIds = new Set(cloudSkills.map((s) => s.id));
          const localOnly = prev.filter((s) => !cloudIds.has(s.id));
          return [...cloudSkills, ...localOnly];
        });
      },
      onSessions: (sessions) => {
        setTerminalSessions(sessions);
      },
    });

    return () => {
      active = false;
      unsubCloud();
    };
  }, [authReady, firebaseUser?.uid]);

  // Register/refresh current device session (debounced on key changes)
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    const timer = setTimeout(() => {
      upsertTerminalSession(firebaseUser.uid, {
        sessionId,
        terminalType: terminalEnv.terminalType,
        deviceLabel: terminalEnv.deviceLabel,
        viewportWidth: terminalEnv.viewportWidth,
        bridgeConnected,
        activeProjectId: activeProject?.id,
      }).catch((err) => console.error('Session sync failed:', err));
    }, 600);
    return () => clearTimeout(timer);
  }, [
    authReady,
    firebaseUser?.uid,
    sessionId,
    terminalEnv.terminalType,
    terminalEnv.deviceLabel,
    terminalEnv.viewportWidth,
    bridgeConnected,
    activeProject?.id,
  ]);

  const handleLoadSharedSnapshot = async (rawInput: string) => {
    let cleanId = rawInput.trim();
    const match = cleanId.match(/[?&]share=([a-zA-Z0-9_-]+)/);
    if (match) cleanId = match[1];
    if (!cleanId) throw new Error('无效的共享链接或共享码');

    const snapshot = await fetchSharedProjectSnapshot(cleanId);
    if (!snapshot) {
      throw new Error('未找到对应的共享工程快照，请核对共享码是否正确。');
    }

    const cloned: EdaProject = {
      ...structuredClone(snapshot.projectData),
      id: `shared-${cleanId}-${Date.now().toString(36)}`,
      name: `[共享 · ${snapshot.ownerDisplayName}] ${snapshot.projectName}`.slice(0, 120),
    };

    setProjects((prev) => [cloned, ...prev]);
    setActiveProjectId(cloned.id);
    setActiveTab('canvas');
    setMobileNav('canvas');
    if (firebaseUser) {
      void upsertCloudProject(firebaseUser.uid, cloned, effectiveTerminal);
    }
    showNotice(`已拉取来自「${snapshot.ownerDisplayName}」(${snapshot.sourceTerminal === 'pc' ? 'PC端' : '移动端'}) 的共享工程`);
  };

  // Auto-load ?share=<shareId> once authenticated
  useEffect(() => {
    if (!pendingShareId || !authReady) return;
    if (!firebaseUser) {
      showNotice('检测到多用户共享工程链接，请登录后一键拉取评审。');
      setTerminalCenterOpen(true);
      return;
    }
    const target = pendingShareId;
    setPendingShareId(null);
    void handleLoadSharedSnapshot(target)
      .then(() => {
        const cleanUrl = `${window.location.pathname}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
      })
      .catch((err) => {
        showNotice(err instanceof Error ? err.message : '拉取共享工程失败');
      });
  }, [pendingShareId, authReady, firebaseUser?.uid]);

  const persistProjectIfSignedIn = (proj: EdaProject) => {
    if (!firebaseUser) return;
    void upsertCloudProject(firebaseUser.uid, proj, effectiveTerminal).catch((err) => {
      console.error('Cloud project sync error:', err);
    });
  };

  const updateActiveProject = (updater: (prev: EdaProject) => EdaProject) => {
    if (!activeProject) return;
    const next = updater(activeProject);
    setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? next : p)));
    persistProjectIfSignedIn(next);
  };

  const handleSignIn = async () => {
    setAuthBusy(true);
    try {
      await signInWithGoogle();
      showNotice('账号已登录，PC 端与移动端云端同步已就绪');
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '登录失败，请检查弹窗权限');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setAuthBusy(true);
    try {
      await signOutUser();
      showNotice('已退出账号，当前为本地离线工作台模式');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleChangeTerminalPref = (pref: TerminalPreference) => {
    setTerminalPref(pref);
    try {
      localStorage.setItem('lceda_terminal_pref', pref);
    } catch {
      // Ignore storage error
    }
    if (firebaseUser) {
      void updateUserTerminalPreference(firebaseUser.uid, pref, terminalEnv.deviceLabel);
    }
    showNotice(
      pref === 'auto'
        ? '已切换为自动匹配当前设备屏幕'
        : pref === 'pc'
        ? '已锁定 PC 桌面工作台视图'
        : '已切换为移动端触控审查视图'
    );
  };

  const handleCreateShareLink = async (): Promise<string | null> => {
    if (!firebaseUser || !activeProject) return null;
    const displayName = userProfile?.displayName || firebaseUser.displayName || '硬件工程师';
    return await createSharedProjectSnapshot(
      firebaseUser.uid,
      displayName,
      effectiveTerminal,
      activeProject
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
    persistProjectIfSignedIn(blank);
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
    persistProjectIfSignedIn(latest.project);
    showNotice(`已回滚至快照 ${latest.snapshotId}（撤销：${latest.actionLabel}）`);
  };

  const handleApplyPatch = (patch: DesignPatchAction) => {
    if (!activeProject) return;
    pushSnapshot(activeProject, patch.label);
    updateActiveProject((prev) => applyDesignPatch(prev, patch));
    showNotice(`已应用补丁「${patch.label}」，可随时一键回滚`);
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
      persistProjectIfSignedIn(nextProj);
    } else if (activeProject) {
      setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? nextProj : p)));
      persistProjectIfSignedIn(nextProj);
    }
    setSelectedDesignator(null);
    setSelectedNet(null);
    setActiveTab('canvas');
    setMobileNav('canvas');
  };

  const handleFocusFinding = (finding: AuditFinding) => {
    setSelectedDesignator(finding.affectedDesignators[0] ?? null);
    setSelectedNet(finding.affectedNets[0] ?? null);
    setActiveTab('canvas');
    setMobileNav('canvas');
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
    if (firebaseUser) {
      void upsertCloudDatasheet(firebaseUser.uid, spec).catch((err) =>
        console.error('Cloud datasheet sync error:', err)
      );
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
      persistProjectIfSignedIn(parsed);
      showNotice(`已导入工程：${parsed.name}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '导入工程失败');
    } finally {
      if (projectFileInputRef.current) projectFileInputRef.current.value = '';
    }
  };

  const handleSyncFromLocalClient = async () => {
    if (!bridgeConnected) {
      setActiveTab('cli');
      setMobileNav('more');
      setMobileMoreView('cli');
      showNotice('请先在「CLI 与 MCP」页启动并检测 PC 本地 local-bridge.mjs 桥接连接。');
      return;
    }
    try {
      const resp = await fetch(`${bridgeUrl.replace(/\/$/, '')}/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ args: ['exec', LCEDA_CLIENT_SYNC_SCRIPT] }),
      });
      const data = await resp.json();
      if (!data.ok || !data.stdout) {
        throw new Error(data.error || '未能从嘉立创EDA客户端读取工程数据');
      }
      const parsedPayload = JSON.parse(data.stdout);
      const boardW = Number(parsedPayload.board?.widthMm);
      const boardH = Number(parsedPayload.board?.heightMm);
      const synced: EdaProject = {
        id: `live-${Date.now()}`,
        name: `${parsedPayload.projectName || 'LCEDA 实时工程'} (客户端同步)`,
        description: `直接从本地嘉立创EDA专业版客户端读取：${parsedPayload.schematicComponents?.length ?? 0} 原理图器件、${parsedPayload.schematicWires?.length ?? 0} 连线、${parsedPayload.pcbFootprints?.length ?? 0} PCB 封装、${parsedPayload.pcbTracks?.length ?? 0} 走线。`,
        sourceFormat: 'epro',
        board: {
          widthMm: Number.isFinite(boardW) && boardW > 10 ? boardW : 80,
          heightMm: Number.isFinite(boardH) && boardH > 10 ? boardH : 60,
          layers: 2,
          minTraceMm: 0.127,
          minSpaceMm: 0.127,
          minDrillMm: 0.3,
        },
        schematic: {
          components: parsedPayload.schematicComponents ?? [],
          wires: parsedPayload.schematicWires ?? [],
        },
        pcb: {
          footprints: parsedPayload.pcbFootprints ?? [],
          tracks: parsedPayload.pcbTracks ?? [],
          vias: parsedPayload.pcbVias ?? [],
          zones: [],
        },
        datasheets: [...standaloneDatasheets],
      };
      setProjects((prev) => [synced, ...prev]);
      setActiveProjectId(synced.id);
      setActiveTab('canvas');
      setMobileNav('canvas');
      persistProjectIfSignedIn(synced);
      showNotice(`已从嘉立创EDA专业版同步实时工程：${synced.name}`);
    } catch (err) {
      showNotice(
        err instanceof Error
          ? err.message
          : '同步客户端工程失败（请确认 local-bridge.mjs 已更新并运行，且桌面端已打开工程）'
      );
    }
  };

  const handleExportSkillZip = async (skillOverride?: CustomSkillProfile | null) => {
    const targetSkill = skillOverride !== undefined ? skillOverride : activeSkill;
    const blob = await downloadAgentSkillZip(49731, targetSkill, activeProject);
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
          command: 'easyeda-pro status',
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
          command: 'easyeda-pro status',
          output:
            '连接失败：未检测到本地桥接服务 (http://127.0.0.1:49731)。请在 PC 本地终端运行下载包中的 node local-bridge.mjs 后重试。',
          ok: false,
        },
        ...prev,
      ]);
    }
  };

  const handleRunCliArgs = async (args: string[], labelCommand: string) => {
    if (!bridgeConnected) {
      setCliLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          command: labelCommand,
          output: '未连接本地嘉立创EDA客户端桥接服务。请先启动 node local-bridge.mjs 并点击「检测」建立连接后再执行客户端命令。',
          ok: false,
        },
        ...prev,
      ]);
      return;
    }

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

    try {
      const resp = await fetch('/api/agent/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          project: activeProject,
          customSkill: activeSkill,
          baseSnapshotId: currentSnapshotId,
          history: prevMsgs.map((m) => ({ role: m.role, content: m.content })),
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
        cliCommands: data.cliCommands,
        degradedMode: data.degradedMode,
      };

      const nextMsgs = [...prevMsgs, userMsg, assistantMsg];

      if (!activeProject && Array.isArray(data.proposedDrawings) && data.proposedDrawings.length > 0) {
        const firstDraw = data.proposedDrawings[0] as DesignDrawingAction;
        const { project: drawnProj, createdNew } = applyDesignDrawing(null, firstDraw);
        if (standaloneDatasheets.length > 0 && drawnProj.datasheets.length === 0) {
          drawnProj.datasheets = [...standaloneDatasheets];
        }
        if (createdNew) {
          setProjects((prev) => [drawnProj, ...prev]);
          setActiveProjectId(drawnProj.id);
          setMessagesByKey((prev) => ({
            ...prev,
            [drawnProj.id]: nextMsgs,
          }));
          persistProjectIfSignedIn(drawnProj);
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

  const renderAgentPanel = () => (
    <AgentPanel
      project={activeProject}
      activeSkill={activeSkill}
      messages={activeMessages}
      isRunning={agentRunning}
      bridgeConnected={bridgeConnected}
      onSendPrompt={handleSendAgentPrompt}
      onApplyPatch={handleApplyPatch}
      onApplyDrawing={handleApplyDrawing}
      onExecuteCliOnBridge={async (cmd) => {
        const m = cmd.match(/easyeda-pro\s+exec\s+"(.+)"/);
        await handleRunCliArgs(m ? ['exec', m[1]] : ['status'], cmd);
      }}
    />
  );

  const renderSkillDesigner = () => (
    <SkillDesignerView
      project={activeProject}
      datasheets={activeDatasheets}
      skills={customSkills}
      activeSkillId={activeSkillId}
      onAddCompiledSkill={(skill, activate = true) => {
        setCustomSkills((prev) => [skill, ...prev]);
        if (activate) {
          setActiveSkillId(skill.id);
          showNotice(`已编译并激活专属 Skill：${skill.name}`);
        }
        if (firebaseUser) {
          void upsertCloudSkill(firebaseUser.uid, skill);
        }
      }}
      onUpdateSkill={(updated) => {
        setCustomSkills((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        if (firebaseUser) {
          void upsertCloudSkill(firebaseUser.uid, updated);
        }
      }}
      onSelectActiveSkill={(id) => {
        setActiveSkillId(id);
        const found = customSkills.find((s) => s.id === id);
        showNotice(found ? `已激活 Skill：${found.name}` : '已切换回默认通用 EDA Skill');
      }}
      onDeleteSkill={(id) => {
        setCustomSkills((prev) => prev.filter((s) => s.id !== id));
        if (activeSkillId === id) setActiveSkillId(null);
        if (firebaseUser) {
          void deleteCloudSkill(id);
        }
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
            本工作台不包含预设模拟数据。支持从本地导入设计文件、同步 PC 端嘉立创EDA客户端，或通过云端账号在 PC 与手机之间无缝同步审查。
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

          {!isMobileMode ? (
            <button
              type="button"
              onClick={handleSyncFromLocalClient}
              className="min-h-[44px] p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors space-y-1.5"
            >
              <Cpu className="w-5 h-5 text-slate-900" />
              <div className="text-sm font-semibold text-slate-900">同步 PC 客户端</div>
              <div className="text-xs text-slate-500 leading-relaxed">
                通过 official easyeda-pro CLI 桥接直接拉取当前设计。
              </div>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setTerminalCenterOpen(true)}
              className="min-h-[44px] p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors space-y-1.5"
            >
              <Share2 className="w-5 h-5 text-slate-900" />
              <div className="text-sm font-semibold text-slate-900">云端跨端拉取</div>
              <div className="text-xs text-slate-500 leading-relaxed">
                登录账号或输入共享码，同步 PC 端同步上来的工程。
              </div>
            </button>
          )}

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

        <div className="pt-1 flex flex-wrap items-center justify-center gap-3 text-xs text-slate-500">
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
            <span>自绘板原理图/PCB 截图体检</span>
          </button>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              setActiveTab('datasheet');
              setMobileNav('datasheet');
            }}
            className="min-h-[40px] inline-flex items-center gap-1.5 text-slate-700 hover:text-blue-600 font-medium"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>先上传芯片 Datasheet PDF</span>
          </button>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => setTerminalCenterOpen(true)}
            className="min-h-[40px] text-slate-700 hover:text-blue-600 font-medium"
          >
            登录并配对 PC / 手机跨端工作台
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
                  onClick={() => setTerminalCenterOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Laptop className="w-3.5 h-3.5 text-slate-600" />
                  <span className="max-w-[120px] truncate">
                    {userProfile ? userProfile.displayName : '多端同步 / 登录'}
                  </span>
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
                  onClick={handleSyncFromLocalClient}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>同步客户端工程</span>
                </button>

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
                  : userProfile
                  ? `${userProfile.displayName} · 云同步`
                  : '本地离线模式'}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setTerminalCenterOpen(true)}
              aria-label="账号与多端匹配中心"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <Smartphone className="w-4.5 h-4.5" />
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
                      {activeProject.sourceFormat === 'epro' && (
                        <div className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700 shrink-0">
                          <span className="truncate">
                            当前为 <span className="font-semibold text-slate-900">.epro</span> 轻量拓扑预览（自定义库符号/完整异形铺铜请在桌面端查看，本台主攻规则审查与自绘板体检）。
                          </span>
                          <div className="flex items-center gap-3 shrink-0">
                            <button
                              type="button"
                              onClick={handleSyncFromLocalClient}
                              className="text-blue-700 hover:underline font-medium whitespace-nowrap"
                            >
                              {bridgeConnected ? '刷新客户端同步' : '连接嘉立创EDA客户端 →'}
                            </button>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <button
                              type="button"
                              onClick={() => setActiveTab('cli')}
                              className="text-slate-700 hover:underline font-medium whitespace-nowrap"
                            >
                              CLI / MCP 配置
                            </button>
                          </div>
                        </div>
                      )}
                      <div className="flex-1 min-h-0">
                        <SchematicPcbCanvas
                          project={activeProject}
                          findings={findings}
                          selectedDesignator={selectedDesignator}
                          selectedNet={selectedNet}
                          onSelectDesignator={setSelectedDesignator}
                          onSelectNet={setSelectedNet}
                        />
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-4 text-xs">
                        {selectedComp ? (
                          <div className="flex flex-wrap items-center gap-4">
                            <span className="font-mono font-bold text-slate-900">
                              {selectedComp.designator} · {selectedComp.value}
                            </span>
                            <span className="text-slate-500">封装 {selectedComp.footprint}</span>
                            {selectedComp.lcscPart && (
                              <span className="font-mono text-blue-700">立创 {selectedComp.lcscPart}</span>
                            )}
                            {selectedFp && (
                              <span className="font-mono text-slate-600 tabular-nums">
                                PCB 坐标 ({selectedFp.x}mm, {selectedFp.y}mm) · {selectedFp.layer}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-500">{activeProject.description}</span>
                        )}
                        <div className="flex items-center gap-3 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setAuditSubMode('board-review');
                              setActiveTab('audit');
                            }}
                            className="text-slate-900 hover:underline font-medium whitespace-nowrap"
                          >
                            自绘板深度体检
                          </button>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <button
                            type="button"
                            onClick={() => {
                              setAuditSubMode('rule-list');
                              setActiveTab('audit');
                            }}
                            className="text-blue-600 hover:underline font-medium whitespace-nowrap"
                          >
                            查看 {findings.length} 项检查详情 →
                          </button>
                        </div>
                      </div>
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
                          .epro 为轻量拓扑预览；1:1 原生编辑与实时 DRC 需在 PC 端连接嘉立创EDA客户端。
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
                        compactMobile={true}
                      />
                    </div>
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
                  />
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                    <div className="text-sm font-semibold text-slate-900">尚无待审查的工程数据</div>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      请先导入工程、通过账号从 PC 端同步设计，或切换到「自绘板体检」直接上传原理图/PCB 截图审查。
                    </p>
                    <button
                      type="button"
                      onClick={() => setTerminalCenterOpen(true)}
                      className="min-h-[44px] px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg"
                    >
                      登录并同步 PC 端工程
                    </button>
                  </div>
                )}
              </div>
            )}

            {mobileNav === 'datasheet' && (
              <DatasheetReaderView
                datasheets={activeDatasheets}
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
                        onClick={() => setTerminalCenterOpen(true)}
                        className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50"
                      >
                        <div className="flex items-center gap-3">
                          <Smartphone className="w-4.5 h-4.5 text-blue-600" />
                          <div>
                            <div className="text-xs font-semibold text-slate-900">
                              多用户账号与 PC / 移动端同步
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {userProfile
                                ? `已登录 ${userProfile.displayName} · 点击管理共享与终端切换`
                                : '登录后跨设备同步工程与共享评审'}
                            </div>
                          </div>
                        </div>
                        <span className="text-xs text-blue-600 font-medium">管理</span>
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

      {/* Multi-User & PC/Mobile Terminal Matching Modal / Sheet */}
      <MultiTerminalPanel
        isOpen={terminalCenterOpen}
        onClose={() => setTerminalCenterOpen(false)}
        user={userProfile}
        authReady={authReady}
        authBusy={authBusy}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        detectedTerminal={terminalEnv.terminalType}
        terminalPref={terminalPref}
        onChangeTerminalPref={handleChangeTerminalPref}
        sessions={terminalSessions}
        currentSessionId={sessionId}
        activeProject={activeProject}
        onCreateShareLink={handleCreateShareLink}
        onImportByShareId={handleLoadSharedSnapshot}
        cloudProjectCount={cloudCounts.projects}
        cloudDatasheetCount={cloudCounts.datasheets}
        cloudSkillCount={cloudCounts.skills}
      />
    </div>
  );
}

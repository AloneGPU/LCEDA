import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  Check,
  Copy,
  Download,
  Loader2,
  Plus,
  Trash2,
  Sliders,
  CheckSquare,
  Square,
  Cpu,
  FileText,
  BookOpen,
} from 'lucide-react';
import { detectRuleConflicts } from '../lib/edaAnalyzer';
import { BUILTIN_LCEDA_WIKI_SKILLS } from '../lib/lcedaWikiSkills';
import type {
  CustomFabConstraints,
  CustomSkillProfile,
  CustomSkillRule,
  DatasheetSpec,
  EdaProject,
  LlmClientConfig,
} from '../types/eda';

interface SkillDesignerViewProps {
  project: EdaProject | null;
  datasheets: DatasheetSpec[];
  skills: CustomSkillProfile[];
  activeSkillId: string | null;
  llmConfig?: LlmClientConfig | null;
  onAddCompiledSkill: (skill: CustomSkillProfile, activate?: boolean) => void;
  onUpdateSkill: (skill: CustomSkillProfile) => void;
  onSelectActiveSkill: (id: string | null) => void;
  onDeleteSkill: (id: string) => void;
  onSyncFabToProject: (fab: CustomFabConstraints) => void;
  onExportSkillZip: (skill: CustomSkillProfile | null) => Promise<void>;
  onJumpToDatasheetTab: () => void;
}

const DOMAIN_OPTIONS = [
  'MCU控制板与外设接口',
  '开关电源 / PD快充 / BMS',
  '无线 RF / BLE / Wi-Fi 模组',
  '电机驱动与功率逆变',
  '工业现场总线与采集板',
  '高速数字 / USB / 以太网',
];

export const SkillDesignerView: React.FC<SkillDesignerViewProps> = ({
  project,
  datasheets,
  skills,
  activeSkillId,
  llmConfig = null,
  onAddCompiledSkill,
  onUpdateSkill,
  onSelectActiveSkill,
  onDeleteSkill,
  onSyncFabToProject,
  onExportSkillZip,
  onJumpToDatasheetTab,
}) => {
  const [name, setName] = useState('');
  const [targetDomain, setTargetDomain] = useState(DOMAIN_OPTIONS[0]);
  const [hardwareBrief, setHardwareBrief] = useState('');
  const [extraNotes, setExtraNotes] = useState('');
  const [fab, setFab] = useState<CustomFabConstraints>({
    boardLayers: project?.board.layers === 4 ? 4 : 2,
    copperOz: 1,
    minTraceMm: project?.board.minTraceMm ?? 0.127,
    minSpaceMm: project?.board.minSpaceMm ?? 0.127,
    minDrillMm: project?.board.minDrillMm ?? 0.3,
    preferredPackage: '0603',
    impedanceRules: '常规单端 50Ω / USB 90Ω 差分',
  });

  const [selectedDsIds, setSelectedDsIds] = useState<string[]>([]);
  const [bindActiveProject, setBindActiveProject] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [inspectId, setInspectId] = useState<string | null>(activeSkillId ?? skills[0]?.id ?? null);
  const [rightTab, setRightTab] = useState<'rules' | 'markdown'>('rules');
  const [copiedMd, setCopiedMd] = useState(false);

  const [newRuleCat, setNewRuleCat] = useState<CustomSkillRule['category']>('ERC');
  const [newRuleSev, setNewRuleSev] = useState<CustomSkillRule['severity']>('error');
  const [newRuleTitle, setNewRuleTitle] = useState('');
  const [newRuleText, setNewRuleText] = useState('');

  useEffect(() => {
    setSelectedDsIds((prev) => {
      const validIds = new Set(datasheets.map((d) => d.id));
      const kept = prev.filter((id) => validIds.has(id));
      const newlyAdded = datasheets.map((d) => d.id).filter((id) => !kept.includes(id));
      return [...kept, ...newlyAdded];
    });
  }, [datasheets]);

  useEffect(() => {
    if (skills.length > 0 && (!inspectId || !skills.some((s) => s.id === inspectId))) {
      setInspectId(activeSkillId ?? skills[0].id);
    }
  }, [skills, activeSkillId, inspectId]);

  const inspectedSkill = skills.find((s) => s.id === inspectId) ?? null;
  const ruleConflicts = inspectedSkill ? detectRuleConflicts(inspectedSkill.customRules) : [];

  const toggleDatasheetBind = (id: string) => {
    setSelectedDsIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCompileSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCompiling(true);
    try {
      const boundDatasheets = datasheets.filter((d) => selectedDsIds.includes(d.id));
      const resp = await fetch('/api/skills/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || undefined,
          targetDomain,
          hardwareBrief,
          extraNotes,
          fabConstraints: fab,
          datasheets: boundDatasheets,
          project: bindActiveProject ? project : null,
          llmConfig,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || '编译专属 Skill 失败');
      }
      const compiled = data.skill as CustomSkillProfile;
      onAddCompiledSkill(compiled, true);
      setInspectId(compiled.id);
      setRightTab('rules');
    } catch (err) {
      setError(err instanceof Error ? err.message : '编译请求失败');
    } finally {
      setCompiling(false);
    }
  };

  const handleToggleRule = (ruleId: string) => {
    if (!inspectedSkill) return;
    onUpdateSkill({
      ...inspectedSkill,
      customRules: inspectedSkill.customRules.map((r) =>
        r.id === ruleId ? { ...r, enabled: !r.enabled } : r
      ),
    });
  };

  const handleDeleteRule = (ruleId: string) => {
    if (!inspectedSkill) return;
    onUpdateSkill({
      ...inspectedSkill,
      customRules: inspectedSkill.customRules.filter((r) => r.id !== ruleId),
    });
  };

  const handleAddManualRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectedSkill || !newRuleTitle.trim() || !newRuleText.trim()) return;
    const added: CustomSkillRule = {
      id: `manual-rule-${Date.now()}`,
      category: newRuleCat,
      severity: newRuleSev,
      title: newRuleTitle.trim(),
      ruleText: newRuleText.trim(),
      enabled: true,
      source: 'user_manual',
      version: 'manual',
    };
    onUpdateSkill({
      ...inspectedSkill,
      customRules: [added, ...inspectedSkill.customRules],
    });
    setNewRuleTitle('');
    setNewRuleText('');
  };

  const handleCopyMarkdown = async () => {
    if (!inspectedSkill) return;
    await navigator.clipboard.writeText(inspectedSkill.compiledSkillMd);
    setCopiedMd(true);
    setTimeout(() => setCopiedMd(false), 1600);
  };

  const handleActivateWikiPreset = (preset: CustomSkillProfile) => {
    const existing = skills.find((s) => s.id === preset.id);
    if (existing) {
      setInspectId(existing.id);
      onSelectActiveSkill(existing.id);
      return;
    }
    const cloned: CustomSkillProfile = {
      ...preset,
      fabConstraints: { ...preset.fabConstraints },
      boundPartNumbers: [...preset.boundPartNumbers],
      customRules: preset.customRules.map((r) => ({ ...r })),
    };
    onAddCompiledSkill(cloned, true);
    setInspectId(cloned.id);
  };

  const handleMergeWikiPresetIntoCurrent = (preset: CustomSkillProfile) => {
    if (!inspectedSkill) return;
    const existingTitles = new Set(inspectedSkill.customRules.map((r) => r.title.trim()));
    const toAppend: CustomSkillRule[] = preset.customRules
      .filter((r) => !existingTitles.has(r.title.trim()))
      .map((r, i) => ({
        ...r,
        id: `merged-${preset.id}-${Date.now()}-${i}`,
        source: 'builtin',
        enabled: true,
      }));
    if (toAppend.length === 0) return;
    onUpdateSkill({
      ...inspectedSkill,
      customRules: [...inspectedSkill.customRules, ...toAppend],
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:h-full">
      {/* Left: Hardware Context & Constraints Compiler Form */}
      <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">专属硬件 Skill 定制器</h2>
            <p className="text-xs text-slate-500">
              融合目标需求、器件手册与参考网表，编译高精度审查与绘板规则
            </p>
          </div>
          <Sliders className="w-4 h-4 text-slate-400 shrink-0" />
        </div>

        <form onSubmit={handleCompileSkill} className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Skill 名称</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：ESP32-S3 工业网关板 Skill"
                className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">硬件领域</label>
              <select
                value={targetDomain}
                onChange={(e) => setTargetDomain(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                {DOMAIN_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">
              目标硬件功能与设计规范描述
            </label>
            <textarea
              rows={3}
              value={hardwareBrief}
              onChange={(e) => setHardwareBrief(e.target.value)}
              placeholder="输入你要制作的硬件详情，例如：24V 转 5V/3.3V 双路隔离电源，主控 STM32G431 + CAN FD + RS485，要求 TVS 浪涌防护、MOS 管驱动回路最短、立创基础库贴片..."
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          {/* Context Sources: Datasheets & Active Schematic/Netlist */}
          <div className="space-y-2 pt-1 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">挂载参考数据源</span>
              <button
                type="button"
                onClick={onJumpToDatasheetTab}
                className="text-xs text-blue-600 hover:underline"
              >
                + 上传更多芯片手册
              </button>
            </div>

            {/* Active Project Netlist Binding */}
            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 bg-slate-50/70 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(project) && bindActiveProject}
                disabled={!project}
                onChange={(e) => setBindActiveProject(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <div className="min-w-0 flex-1 text-xs">
                <div className="flex items-center gap-1.5 font-medium text-slate-900">
                  <Cpu className="w-3.5 h-3.5 text-slate-600" />
                  <span>
                    {project
                      ? `绑定当前工程网表：${project.name}`
                      : '当前工作区暂无参考工程（可先导入 .epro / .net）'}
                  </span>
                </div>
                {project && (
                  <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    包含 {project.schematic.components.length} 个器件、{project.pcb.footprints.length} 个 PCB 封装与网络拓扑
                  </div>
                )}
              </div>
            </label>

            {/* Uploaded Datasheets Binding */}
            {datasheets.length > 0 ? (
              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                {datasheets.map((ds) => {
                  const checked = selectedDsIds.includes(ds.id);
                  return (
                    <label
                      key={ds.id}
                      className="flex items-start gap-2.5 p-2 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDatasheetBind(ds.id)}
                        className="mt-0.5 rounded border-slate-300"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-mono font-semibold text-slate-900">
                          {ds.partNumber}
                          {ds.lcscPart ? ` · ${ds.lcscPart}` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {ds.package} · {ds.pinRules.length} 条引脚规则 · {ds.pcbLayoutGuidelines.length} 条 Layout 指南
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="px-3 py-2 rounded-lg border border-dashed border-slate-200 text-[11px] text-slate-500 flex items-center gap-2">
                <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>暂未解析芯片 Datasheet，强烈建议先在「芯片手册」页上传核心芯片手册以大幅提升引脚校验命中率。</span>
              </div>
            )}
          </div>

          {/* Fab & Package Constraints */}
          <div className="space-y-2.5 pt-2 border-t border-slate-100">
            <div className="text-xs font-semibold text-slate-800">嘉立创板厂工艺与封装偏好</div>
            <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-500">板层数</label>
                <select
                  value={fab.boardLayers}
                  onChange={(e) => setFab({ ...fab, boardLayers: Number(e.target.value) as 2 | 4 | 6 })}
                  className="w-full px-2 py-1.5 border border-slate-200 rounded-md bg-white"
                >
                  <option value={2}>2 层板</option>
                  <option value={4}>4 层板</option>
                  <option value={6}>6 层板</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-500">铜厚 (oz)</label>
                <select
                  value={fab.copperOz}
                  onChange={(e) => setFab({ ...fab, copperOz: Number(e.target.value) as 1 | 2 })}
                  className="w-full px-2 py-1.5 border border-slate-200 rounded-md bg-white"
                >
                  <option value={1}>1 oz</option>
                  <option value={2}>2 oz</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-500">首选贴片封装</label>
                <select
                  value={fab.preferredPackage}
                  onChange={(e) => setFab({ ...fab, preferredPackage: e.target.value })}
                  className="w-full px-2 py-1.5 border border-slate-200 rounded-md bg-white"
                >
                  <option value="0402">0402 (高密度)</option>
                  <option value="0603">0603 (基础库通用)</option>
                  <option value="0805">0805 (耐压/手焊)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-500">最小线宽 (mm)</label>
                <input
                  type="number"
                  step="0.001"
                  value={fab.minTraceMm}
                  onChange={(e) => setFab({ ...fab, minTraceMm: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 font-mono border border-slate-200 rounded-md"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-500">最小线距 (mm)</label>
                <input
                  type="number"
                  step="0.001"
                  value={fab.minSpaceMm}
                  onChange={(e) => setFab({ ...fab, minSpaceMm: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 font-mono border border-slate-200 rounded-md"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-500">最小钻孔 (mm)</label>
                <input
                  type="number"
                  step="0.05"
                  value={fab.minDrillMm}
                  onChange={(e) => setFab({ ...fab, minDrillMm: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 font-mono border border-slate-200 rounded-md"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-500">阻抗与额外安规/BOM 备注</label>
              <input
                type="text"
                value={fab.impedanceRules}
                onChange={(e) => setFab({ ...fab, impedanceRules: e.target.value })}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
              />
            </div>

            <div className="space-y-1">
              <input
                type="text"
                value={extraNotes}
                onChange={(e) => setExtraNotes(e.target.value)}
                placeholder="补充约束，例如：所有电容优先立创基础库、电源指示灯不可省略..."
                className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
              />
            </div>
          </div>

          {error && (
            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={compiling}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white transition-colors"
          >
            {compiling ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            <span>{compiling ? '正在编译专属硬件 Skill...' : 'AI 编译生成专属 Skill'}</span>
          </button>
        </form>
      </div>

      {/* Right: Compiled Skill Library, Active Rule Checklist & SKILL.md Export */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
        {/* Official JLCEDA Wiki Built-in Skill Packs Strip */}
        <div className="px-4 py-3 border-b border-slate-200 bg-emerald-50/50 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-950">
              <BookOpen className="w-3.5 h-3.5 text-emerald-700" />
              <span>嘉立创官方 Wiki 知识体系规范包（141 篇设计/选型/DFM/报错文档提炼 · 零密钥一键启用）</span>
            </div>
            <a
              href="https://wiki.lceda.cn/zh-hans/design-production/pcb-design/layout-guidance.html"
              target="_blank"
              rel="noreferrer"
              className="text-[11px] text-emerald-700 hover:underline"
            >
              官方 Wiki 原文 ↗
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-1.5">
            {BUILTIN_LCEDA_WIKI_SKILLS.map((preset) => {
              const isLoaded = skills.some((s) => s.id === preset.id);
              const isActive = activeSkillId === preset.id;
              const canMerge = Boolean(inspectedSkill && inspectedSkill.id !== preset.id);
              return (
                <div
                  key={preset.id}
                  className={`px-2.5 py-2 rounded-lg border text-left transition-colors flex items-center justify-between gap-1.5 ${
                    isActive
                      ? 'bg-emerald-700 border-emerald-700 text-white'
                      : isLoaded
                      ? 'bg-white border-emerald-300 text-slate-900'
                      : 'bg-white/90 border-slate-200 text-slate-700 hover:border-emerald-400'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleActivateWikiPreset(preset)}
                    className="flex-1 min-w-0 text-left"
                    title={`${preset.hardwareBrief}（共 ${preset.customRules.length} 条可执行工程规则）`}
                  >
                    <div className="text-[11px] font-semibold truncate">
                      {isActive ? '● ' : ''}
                      {preset.name.replace('嘉立创官方·', '')}
                    </div>
                    <div
                      className={`text-[10px] truncate ${
                        isActive ? 'text-emerald-100' : 'text-slate-500'
                      }`}
                    >
                      {preset.customRules.length} 条规范 · {isActive ? '当前已激活' : isLoaded ? '点击切换激活' : '点击装载并激活'}
                    </div>
                  </button>
                  {canMerge && (
                    <button
                      type="button"
                      onClick={() => handleMergeWikiPresetIntoCurrent(preset)}
                      title={`将该官方包的 ${preset.customRules.length} 条规则合并到当前查看的「${inspectedSkill?.name}」`}
                      className={`px-1.5 py-0.5 text-[10px] rounded border shrink-0 ${
                        isActive
                          ? 'border-emerald-200 text-white hover:bg-emerald-600'
                          : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                      }`}
                    >
                      +合并
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {skills.length === 0 || !inspectedSkill ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-3">
            <Sparkles className="w-8 h-8 text-slate-300" />
            <div className="text-base font-semibold text-slate-900">点击上方官方嘉立创 Wiki 规范包即可一键启用</div>
            <p className="text-xs text-slate-500 max-w-md leading-relaxed">
              无需配置大模型密钥即可直接装载上方 6 套「嘉立创官方 Wiki 规范包」（覆盖原理图、布局六步法、14 大模块、高速 SI、量产 DFM 与实测报错纠错）；也可在左侧结合具体芯片 Datasheet 编译项目专属 Skill，并将官方规范一键「+合并」进来。
            </p>
          </div>
        ) : (
          <>
            {/* Saved Skills Switcher Strip */}
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center gap-2 overflow-x-auto">
              <span className="text-[11px] font-medium text-slate-500 shrink-0">已定制 Skill:</span>
              {skills.map((s) => {
                const isInspected = s.id === inspectedSkill.id;
                const isActive = s.id === activeSkillId;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setInspectId(s.id)}
                    className={`px-3 py-1.5 text-xs rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                      isInspected
                        ? 'bg-white border-slate-900 text-slate-900 font-semibold'
                        : 'bg-transparent border-slate-200 text-slate-600 hover:bg-white'
                    }`}
                  >
                    {isActive ? '● ' : ''}
                    {s.name}
                  </button>
                );
              })}
            </div>

            {/* Active Skill Header */}
            <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <h3 className="text-sm font-bold text-slate-900">{inspectedSkill.name}</h3>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-600">{inspectedSkill.targetDomain}</span>
                  <span className="text-slate-400">·</span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {inspectedSkill.fabConstraints.boardLayers}L / {inspectedSkill.fabConstraints.copperOz}oz /{' '}
                    {inspectedSkill.fabConstraints.minTraceMm}mm
                  </span>
                </div>
                <p className="text-xs text-slate-500 line-clamp-2">
                  {inspectedSkill.referenceTopologySummary}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    onSelectActiveSkill(activeSkillId === inspectedSkill.id ? null : inspectedSkill.id)
                  }
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                    activeSkillId === inspectedSkill.id
                      ? 'bg-emerald-700 border-emerald-700 text-white'
                      : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  {activeSkillId === inspectedSkill.id ? '已激活到 Agent（点击停用）' : '设为当前激活 Skill'}
                </button>

                {project && (
                  <button
                    type="button"
                    onClick={() => onSyncFabToProject(inspectedSkill.fabConstraints)}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap"
                  >
                    同步工艺到当前 PCB
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onExportSkillZip(inspectedSkill)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出专属包</span>
                </button>

                <button
                  type="button"
                  onClick={() => onDeleteSkill(inspectedSkill.id)}
                  title="删除此 Skill"
                  className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Sub-Tabs */}
            <div className="px-4 py-2 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div className="flex items-center gap-4 text-xs">
                <button
                  type="button"
                  onClick={() => setRightTab('rules')}
                  className={`py-1 font-medium border-b-2 transition-colors ${
                    rightTab === 'rules'
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-900'
                  }`}
                >
                  专属规则清单 ({inspectedSkill.customRules.filter((r) => r.enabled).length}/
                  {inspectedSkill.customRules.length} 启用)
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('markdown')}
                  className={`py-1 font-medium border-b-2 transition-colors ${
                    rightTab === 'markdown'
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-900'
                  }`}
                >
                  SKILL.md 源码预览
                </button>
              </div>

              {rightTab === 'markdown' && (
                <button
                  type="button"
                  onClick={handleCopyMarkdown}
                  className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900"
                >
                  {copiedMd ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedMd ? '已复制' : '复制 SKILL.md'}</span>
                </button>
              )}
            </div>

            {/* Content Area */}
            {rightTab === 'rules' ? (
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {ruleConflicts.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                    <div className="font-semibold">
                      检测到 {ruleConflicts.length} 处规则冲突（建议停用或统一数值后再激活）
                    </div>
                    {ruleConflicts.map((c) => (
                      <div key={`${c.ruleAId}-${c.ruleBId}`} className="text-[11px] text-amber-800">
                        · {c.title}：{c.reason}
                      </div>
                    ))}
                  </div>
                )}

                {/* Inline Manual Rule Adder */}
                <form
                  onSubmit={handleAddManualRule}
                  className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2"
                >
                  <div className="text-xs font-semibold text-slate-800">手动追加一条硬件铁律</div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
                    <select
                      value={newRuleCat}
                      onChange={(e) => setNewRuleCat(e.target.value as CustomSkillRule['category'])}
                      className="px-2 py-1.5 border border-slate-200 rounded-md bg-white"
                    >
                      <option value="ERC">ERC 电气规则</option>
                      <option value="DRC">DRC 间距/工艺</option>
                      <option value="DATASHEET">DATASHEET 器件</option>
                      <option value="LAYOUT">LAYOUT 布局布线</option>
                      <option value="BOM">BOM 选型规范</option>
                    </select>
                    <select
                      value={newRuleSev}
                      onChange={(e) => setNewRuleSev(e.target.value as CustomSkillRule['severity'])}
                      className="px-2 py-1.5 border border-slate-200 rounded-md bg-white"
                    >
                      <option value="error">阻断级 (Error)</option>
                      <option value="warning">警告级 (Warning)</option>
                      <option value="info">建议级 (Info)</option>
                    </select>
                    <input
                      type="text"
                      value={newRuleTitle}
                      onChange={(e) => setNewRuleTitle(e.target.value)}
                      placeholder="规则标题（如：RS485 总线 TVS）"
                      className="sm:col-span-2 px-2.5 py-1.5 border border-slate-200 rounded-md bg-white"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newRuleText}
                      onChange={(e) => setNewRuleText(e.target.value)}
                      placeholder="详细核验与设计要求（例如：A/B 差分线对地必须放置 SMBJ6.5CA，且距接口端子小于 10mm）"
                      className="flex-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                    />
                    <button
                      type="submit"
                      disabled={!newRuleTitle.trim() || !newRuleText.trim()}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加规则</span>
                    </button>
                  </div>
                </form>

                {/* Compiled Rules List */}
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                  {inspectedSkill.customRules.map((rule) => (
                    <div
                      key={rule.id}
                      className={`p-3 flex items-start gap-3 transition-colors ${
                        rule.enabled ? 'bg-white' : 'bg-slate-50/80 opacity-60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleRule(rule.id)}
                        className="mt-0.5 text-slate-700 hover:text-blue-600 shrink-0"
                        title={rule.enabled ? '停用规则' : '启用规则'}
                      >
                        {rule.enabled ? (
                          <CheckSquare className="w-4 h-4 text-blue-600" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-400" />
                        )}
                      </button>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`font-mono font-semibold ${
                              rule.severity === 'error'
                                ? 'text-rose-700'
                                : rule.severity === 'warning'
                                ? 'text-amber-700'
                                : 'text-blue-700'
                            }`}
                          >
                            {rule.severity.toUpperCase()}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="font-mono text-slate-600">{rule.category}</span>
                          <span className="text-slate-300">·</span>
                          <span className="font-semibold text-slate-900">{rule.title}</span>
                          <span className="text-slate-300">·</span>
                          <span
                            className={`text-[11px] font-mono ${
                              rule.source === 'builtin'
                                ? 'px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'text-slate-400'
                            }`}
                          >
                            {rule.source === 'user_manual'
                              ? '手动添加'
                              : rule.source === 'builtin'
                              ? '嘉立创Wiki规范'
                              : 'AI编译'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 leading-relaxed">{rule.ruleText}</p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDeleteRule(rule.id)}
                        className="text-slate-400 hover:text-rose-600 p-1 shrink-0"
                        title="移除规则"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex-1 overflow-auto bg-slate-950 p-4">
                <pre className="text-xs font-mono text-slate-100 leading-relaxed whitespace-pre-wrap">
                  {inspectedSkill.compiledSkillMd}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

import React, { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  Laptop,
  LogIn,
  LogOut,
  Share2,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import type {
  EdaProject,
  TerminalPreference,
  TerminalSession,
  TerminalType,
  UserAccountProfile,
} from '../types/eda';

interface MultiTerminalPanelProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserAccountProfile | null;
  authReady: boolean;
  authBusy: boolean;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  detectedTerminal: TerminalType;
  terminalPref: TerminalPreference;
  onChangeTerminalPref: (pref: TerminalPreference) => void;
  sessions: TerminalSession[];
  currentSessionId: string;
  activeProject: EdaProject | null;
  onCreateShareLink: () => Promise<string | null>;
  onImportByShareId: (input: string) => Promise<void>;
  cloudProjectCount: number;
  cloudDatasheetCount: number;
  cloudSkillCount: number;
}

export const MultiTerminalPanel: React.FC<MultiTerminalPanelProps> = ({
  isOpen,
  onClose,
  user,
  authReady,
  authBusy,
  onSignIn,
  onSignOut,
  detectedTerminal,
  terminalPref,
  onChangeTerminalPref,
  sessions,
  currentSessionId,
  activeProject,
  onCreateShareLink,
  onImportByShareId,
  cloudProjectCount,
  cloudDatasheetCount,
  cloudSkillCount,
}) => {
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareCodeInput, setShareCodeInput] = useState('');
  const [importing, setImporting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleGenerateShare = async () => {
    setActionError(null);
    setSharing(true);
    try {
      const id = await onCreateShareLink();
      if (id) {
        const url = `${window.location.origin}${window.location.pathname}?share=${id}`;
        setShareUrl(url);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '生成共享链接失败');
    } finally {
      setSharing(false);
    }
  };

  const handleCopyShare = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 1800);
  };

  const handleLoadShared = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shareCodeInput.trim()) return;
    setActionError(null);
    setImporting(true);
    try {
      await onImportByShareId(shareCodeInput.trim());
      setShareCodeInput('');
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '读取共享工程失败');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end lg:items-center justify-center bg-slate-950/45 backdrop-blur-xs p-0 lg:p-4"
      onClick={onClose}
    >
      <div
        className="w-full lg:max-w-2xl bg-white border border-slate-200 rounded-t-3xl lg:rounded-2xl max-h-[88vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="lg:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-slate-300" />
        </div>

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900">多用户账号与 PC / 移动端匹配中心</h2>
            <p className="text-xs text-slate-500 truncate">
              跨设备实时同步工程 · 多终端界面模式切换 · 多人协作评审分享
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* 1. User Account & Cloud Sync */}
          <section className="space-y-3">
            <div className="text-xs font-semibold text-slate-900">01. 多用户云端账号与跨端同步</div>
            {!authReady ? (
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-500">
                正在检查登录状态...
              </div>
            ) : user ? (
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {user.photoURL ? (
                      <img
                        src={user.photoURL}
                        alt={user.displayName}
                        referrerPolicy="no-referrer"
                        className="w-10 h-10 rounded-full border border-slate-200 object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-slate-900 text-white flex items-center justify-center text-sm font-bold shrink-0">
                        {user.displayName.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">{user.displayName}</div>
                      <div className="text-xs text-slate-500 truncate">{user.email}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={onSignOut}
                    className="min-h-[44px] sm:min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap shrink-0"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>退出账号</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200 text-xs text-slate-600 tabular-nums">
                  <span className="text-emerald-700 font-medium">云端实时同步已开启</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>工程 {cloudProjectCount} 份</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>芯片手册 {cloudDatasheetCount} 份</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>定制 Skill {cloudSkillCount} 份</span>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-900">登录账号以开启 PC / 手机跨端同步</div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    不同用户数据严格隔离。登录后在 PC 端导入或绘制的原理图、PCB、芯片手册与定制 Skill 将自动同步至手机移动端。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={onSignIn}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium rounded-xl bg-slate-900 hover:bg-slate-800 text-white whitespace-nowrap shrink-0"
                >
                  <LogIn className="w-4 h-4" />
                  <span>{authBusy ? '正在登录...' : 'Google 账号登录'}</span>
                </button>
              </div>
            )}
          </section>

          {/* 2. PC & Mobile Terminal Adaptation */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900">02. PC 端 / 移动端界面与能力匹配</div>
              <span className="text-xs text-slate-500">
                当前硬件检测：{detectedTerminal === 'pc' ? 'PC 桌面工作台' : '移动端触控终端'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 p-1 bg-slate-100 rounded-xl">
              {(
                [
                  ['auto', '自动匹配'],
                  ['pc', 'PC 桌面端'],
                  ['mobile', '移动端视图'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeTerminalPref(mode)}
                  className={`min-h-[44px] sm:min-h-[38px] px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                    terminalPref === mode
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 rounded-xl border border-slate-200 space-y-1">
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  <Laptop className="w-4 h-4 text-blue-600" />
                  <span>PC 桌面工作台模式</span>
                </div>
                <p className="text-slate-600 leading-relaxed">
                  双栏协同画布 + AI 助手并行工作，支持本地 <code className="font-mono">easyeda-pro</code> CLI 实机桥接与 Skill 打包下载。
                </p>
              </div>
              <div className="p-3.5 rounded-xl border border-slate-200 space-y-1">
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  <Smartphone className="w-4 h-4 text-emerald-700" />
                  <span>移动端便携审查模式</span>
                </div>
                <p className="text-slate-600 leading-relaxed">
                  底部拇指导航 + 全屏 AI 对话 + 触控缩放画布，适合打样现场、通勤随时复核 ERC/DRC 报告与芯片引脚。
                </p>
              </div>
            </div>

            {/* Active Terminals List */}
            {user && sessions.length > 0 && (
              <div className="border border-slate-200 rounded-xl divide-y divide-slate-200 overflow-hidden">
                {sessions.map((s) => {
                  const isSelf = s.sessionId === currentSessionId;
                  return (
                    <div
                      key={s.sessionId}
                      className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs bg-white"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {s.terminalType === 'pc' ? (
                          <Laptop className="w-4 h-4 text-slate-700 shrink-0" />
                        ) : (
                          <Smartphone className="w-4 h-4 text-emerald-700 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 truncate">
                            {s.deviceLabel} {isSelf ? '（本机）' : ''}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {s.bridgeConnected ? '已连本地 EDA 客户端' : '云端协同终端'}
                            {s.updatedAtLabel ? ` · 活跃于 ${s.updatedAtLabel}` : ''}
                          </div>
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                        {s.terminalType.toUpperCase()}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 3. Multi-User Shared Project Collaboration */}
          <section className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <Users className="w-4 h-4 text-slate-700" />
              <span>03. 多用户跨端协同共享</span>
            </div>

            {actionError && (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {actionError}
              </div>
            )}

            <div className="p-4 rounded-xl border border-slate-200 space-y-3 bg-slate-50/50">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  {activeProject
                    ? `将当前工程「${activeProject.name}」生成跨用户评审链接，同事可在 PC 或手机端直接打开。`
                    : '请先加载或创建一个工程，即可生成多用户协同评审链接。'}
                </div>
                <button
                  type="button"
                  disabled={!user || !activeProject || sharing}
                  onClick={handleGenerateShare}
                  className="min-h-[44px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white whitespace-nowrap shrink-0"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>{sharing ? '生成中...' : '生成共享链接'}</span>
                </button>
              </div>

              {shareUrl && (
                <div className="flex items-center gap-2 p-2.5 rounded-lg bg-white border border-slate-200 text-xs">
                  <ExternalLink className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span className="font-mono text-slate-700 truncate flex-1">{shareUrl}</span>
                  <button
                    type="button"
                    onClick={handleCopyShare}
                    className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 whitespace-nowrap shrink-0"
                  >
                    {copiedShare ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedShare ? '已复制' : '复制链接'}</span>
                  </button>
                </div>
              )}

              <form onSubmit={handleLoadShared} className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-200">
                <input
                  type="text"
                  value={shareCodeInput}
                  onChange={(e) => setShareCodeInput(e.target.value)}
                  placeholder="输入他人发来的共享链接或共享码 (share-...)..."
                  className="flex-1 min-h-[44px] sm:min-h-[36px] px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <button
                  type="submit"
                  disabled={!user || !shareCodeInput.trim() || importing}
                  className="min-h-[44px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white whitespace-nowrap shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{importing ? '拉取中...' : '拉取共享工程'}</span>
                </button>
              </form>
              {!user && (
                <div className="text-[11px] text-slate-500">
                  提示：多用户共享与跨设备云同步需先登录 Google 账号。
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500">
            未登录状态下本地工作台依然可离线使用
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] sm:min-h-[36px] inline-flex items-center px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800"
          >
            <span>完成</span>
          </button>
        </div>
      </div>
    </div>
  );
};

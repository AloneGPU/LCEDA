import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronRight, Copy, Download, ExternalLink, ListChecks, Plug, RefreshCw, ScanSearch, Terminal, Workflow } from 'lucide-react';
import { buildAgentSkillFiles, downloadAgentSkillZip } from '../lib/skillBundleBuilder';
import type { CustomSkillProfile, EdaProject } from '../types/eda';

interface CliMcpBridgeViewProps {
  bridgeUrl: string;
  bridgeConnected: boolean;
  activeSkill?: CustomSkillProfile | null;
  project?: EdaProject | null;
  isMobileTerminal?: boolean;
  onBridgeUrlChange: (url: string) => void;
  onCheckBridge: () => Promise<void>;
  cliLogs: Array<{ id: string; command: string; output: string; ok: boolean }>;
  onRunCliArgs: (args: string[], labelCommand: string) => Promise<void>;
  /** Capture the live editor project through the server (/api/live/capture). */
  onLiveCapture?: () => Promise<void>;
}

export const CliMcpBridgeView: React.FC<CliMcpBridgeViewProps> = ({
  bridgeUrl,
  bridgeConnected,
  activeSkill = null,
  project = null,
  isMobileTerminal = false,
  onBridgeUrlChange,
  onCheckBridge,
  cliLogs,
  onRunCliArgs,
  onLiveCapture,
}) => {

  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [includeProject, setIncludeProject] = useState(false);
  const [backend, setBackend] = useState('检测中');
  const [readiness, setReadiness] = useState('');
  const [caps, setCaps] = useState<Record<string, { status: string }> | null>(null);
  const [file, setFile] = useState<keyof typeof previews>('mcpConfigJson');
  const [preview, setPreview] = useState(false);
  const [script, setScript] = useState('');
  const [copied, setCopied] = useState(false);
  const context = includeProject ? project : null;
  const files = useMemo(() => expanded && preview ? buildAgentSkillFiles(49731, activeSkill, context) : null,
    [expanded, preview, activeSkill, context]);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/health', { signal: controller.signal }).then(r => r.json())
      .then(data => setBackend(data.ok ? '工作台在线' : '工作台不可用'))
      .catch(() => { if (!controller.signal.aborted) setBackend('工作台不可用'); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    fetch('/api/engine/status', { signal: controller.signal }).then(r => r.json())
      .then(data => setCaps(data.capabilities?.capabilities ?? {}))
      .catch(() => { if (!controller.signal.aborted) setCaps({}); });
    return () => controller.abort();
  }, [expanded]);

  useEffect(() => {
    setIncludeProject(false);
    setReadiness('');
  }, [project?.id, activeSkill?.id]);

  const run = async (label: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    setNotice('');
    try {
      await action();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '操作未完成');
    } finally {
      setBusy('');
    }
  };

  const download = async () => {
    const url = URL.createObjectURL(await downloadAgentSkillZip(49731, activeSkill, context));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'lceda-codesign-agent-skill.zip';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const checkCoverage = async () => {
    const resp = await fetch('/api/v1/live-readiness');
    const result = await resp.json();
    setReadiness((result.ready ? '采集就绪' : '采集受限') + ' · ' +
      (result.blockers?.join('、') || result.level || '请检查当前工程'));
  };

  const unavailable = Boolean(busy) || !bridgeConnected || isMobileTerminal;
  const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed';
  const primary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50';
  const field = 'min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-800';
  const row = 'flex flex-wrap items-center justify-between gap-4 py-5';
  const heading = 'flex items-center gap-2 text-sm font-semibold text-slate-900';

  return (
    <div className="mx-auto max-w-4xl min-w-0 text-sm lg:h-full lg:overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 pt-2">
        <h2 className="text-lg font-semibold text-slate-900">连接与集成</h2>
        <span className="text-xs text-slate-500" role="status">{backend}</span>
      </div>
      <div className="divide-y divide-slate-200 border-y border-slate-200">
        <section className={row}>
          <div>
            <h3 className={heading}><Plug size={17} />嘉立创 EDA 专业版</h3>
            <p role="status" className={'mt-2 text-xs ' + (bridgeConnected ? 'text-emerald-700' : 'text-slate-500')}>
              {isMobileTerminal ? '移动端只读' : bridgeConnected ? '客户端已连接' : '客户端未连接'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!!busy || isMobileTerminal} onClick={() => void run('check', onCheckBridge)}>
              <RefreshCw size={15} className={busy === 'check' ? 'animate-spin' : ''} />{busy === 'check' ? '检测中' : '检测连接'}
            </button>
            <button type="button" className={primary} disabled={unavailable || !onLiveCapture} onClick={() => onLiveCapture && void run('capture', onLiveCapture)}>
              <ScanSearch size={15} />{busy === 'capture' ? '采集中' : '采集当前工程'}
            </button>
          </div>
        </section>
        <section className={row}>
          <div className="min-w-0 break-words">
            <h3 className={heading}><Workflow size={17} />MCP 与 Skill</h3>
            <p className="mt-2 text-xs text-slate-500">{activeSkill?.name || '标准 Skill'} · stdio · 未检测宿主连接</p>
            {project && <label className="mt-3 flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={includeProject} onChange={e => setIncludeProject(e.target.checked)} />
              附带工程数据（BOM、引脚网络、手册参数）
            </label>}
          </div>
          <button type="button" disabled={!!busy} onClick={() => void run('zip', download)} className={button}>
            <Download size={15} />{busy === 'zip' ? '打包中' : '下载集成包'}
          </button>
        </section>
        <button type="button" className="flex w-full items-center gap-2 py-4 text-sm font-medium text-slate-700 hover:text-blue-700" aria-expanded={expanded} aria-controls="bridge-advanced" onClick={() => setExpanded(!expanded)}>
          <ChevronRight size={16} className={expanded ? 'rotate-90' : ''} />高级设置与诊断
        </button>
      </div>
      {notice && <p role="alert" className="py-2 text-xs text-rose-700">{notice}</p>}
      <div id="bridge-advanced" hidden={!expanded}>
        {expanded && <div className="divide-y divide-slate-200 text-xs text-slate-700">
          <div className={row}>
            <label className="flex min-w-0 flex-1 flex-col gap-2 font-medium">桥接地址
              <input className={field} value={bridgeUrl} onChange={e => onBridgeUrlChange(e.target.value)} />
            </label>
            <a className="inline-flex items-center gap-1 text-blue-700" href="https://prodocs.lceda.cn/cn/api/guide/cli.html" target="_blank" rel="noreferrer">CLI 文档<ExternalLink size={13} /></a>
          </div>
          <details className="py-4">
            <summary className="cursor-pointer font-medium">会话与只读诊断</summary>
            <div className="mt-3 flex flex-wrap gap-2">
              {diagnostics.map(([label, ...args]) => <button key={label} type="button" className={button}
                disabled={!!busy || isMobileTerminal}
                onClick={() => void run(label, () => onRunCliArgs(args, 'lceda-pro ' + args.join(' ')))}>
                <Terminal size={14} />{label}
              </button>)}
              <button type="button" className={button} disabled={unavailable} onClick={() => void run('coverage',checkCoverage)}><ListChecks size={14} />检查覆盖度</button>
            </div>
            {readiness && <p className="mt-2" role="status">{readiness}</p>}
            <dl className="mt-4 grid gap-1 sm:grid-cols-2">
              {caps && Object.entries(caps).map(([name, cap]) => <div key={name} className="flex flex-wrap justify-between gap-1 border-b border-slate-100 py-1 sm:mr-4">
                <dt className="font-mono">{name}</dt><dd>{cap.status}</dd>
              </div>)}
            </dl>
          </details>
          <details className="py-4">
            <summary className="cursor-pointer font-medium">脚本预览</summary>
            <textarea className={field + ' mt-3 w-full'} rows={4} aria-label="脚本草稿" value={script} onChange={e => setScript(e.target.value)} />
            <p className="mt-2">{new Blob([script]).size} 字节 · 仅本地预览 · 原生自动布线已禁用</p>
          </details>
          <details className="py-4">
            <summary className="cursor-pointer font-medium">执行日志（{cliLogs.length}）</summary>
            {!cliLogs.length && <p className="mt-3">暂无记录</p>}
            {cliLogs.map(log => <div key={log.id} className="mt-3 break-all">
              <div className={log.ok ? 'text-emerald-700' : 'text-rose-700'}>{log.command}</div>
              <pre className="mt-1 max-h-52 overflow-auto whitespace-pre-wrap bg-slate-100 p-3">{log.output}</pre>
            </div>)}
          </details>
          <details className="py-4" onToggle={e => setPreview(e.currentTarget.open)}>
            <summary className="cursor-pointer font-medium">集成文件预览</summary>
            {files && <>
              <div className="my-3 flex flex-wrap gap-2">
                <select aria-label="集成文件" className={field + ' flex-1'} value={file} onChange={e => { setFile(e.target.value as keyof typeof previews); setCopied(false); }}>
                  {Object.entries(previews).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
                </select>
                <button type="button" className={button} disabled={!!busy} onClick={() => void run('copy', async () => {
                  await navigator.clipboard.writeText(files[file]);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                })}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? '已复制' : '复制'}</button>
              </div>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-4 leading-relaxed text-slate-100">{files[file]}</pre>
            </>}
          </details>
        </div>}
      </div>
    </div>
  );
};

const diagnostics = [
  ['客户端诊断', 'doctor'], ['会话列表', 'session', 'list'], ['工作模式', 'mode', 'query'],
  ['原理图接口', 'doc', 'api', '--class-name', 'SCH_SourcePrimitiveComponent'],
  ['DRC 接口', 'doc', 'api', '--search', 'pcb_Drc'], ['文件格式', 'doc', 'format'],
];

const previews = {
  mcpConfigJson: 'mcp.json', subagentApiDoc: 'Sub-Agent API', skillMd: 'SKILL.md',
  hardwareContextJson: 'hardware-context.json', mcpServerJs: 'mcp-server.mjs',
  localBridgeJs: 'local-bridge.mjs', cliCheatsheetMd: 'CLI 速查手册',
};

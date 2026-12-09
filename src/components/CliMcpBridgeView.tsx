import React, { useState } from 'react';
import { Terminal, Download, Check, Copy, Play, RefreshCw, ExternalLink } from 'lucide-react';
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
}) => {
  const [activeFile, setActiveFile] = useState<
    | 'skillMd'
    | 'hardwareContextJson'
    | 'mcpServerJs'
    | 'mcpConfigJson'
    | 'localBridgeJs'
    | 'subagentApiDoc'
    | 'cliCheatsheetMd'
  >('skillMd');
  const [copied, setCopied] = useState(false);
  const [customJs, setCustomJs] = useState("return eda.sys_Environment.getEditorCurrentVersion()");
  const [downloading, setDownloading] = useState(false);

  const files = buildAgentSkillFiles(49731, activeSkill, project);
  const activeContent = files[activeFile];

  const handleCopy = async () => {
    await navigator.clipboard.writeText(activeContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownloadZip = async () => {
    setDownloading(true);
    try {
      const blob = await downloadAgentSkillZip(49731, activeSkill, project);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'lceda-codesign-agent-skill.zip';
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:h-full">
      {/* Left: Local EasyEDA Pro CLI Bridge & Live Runner */}
      <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">嘉立创EDA专业版官方 CLI 桥接台</h2>
            <p className="text-xs text-slate-500">对接 easyeda-pro status / doc / exec 原生指令</p>
          </div>
          <a
            href="https://prodocs.lceda.cn/cn/api/guide/cli.html"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline whitespace-nowrap shrink-0"
          >
            <span>官方文档</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        <div className="p-4 space-y-4 flex-1 lg:overflow-y-auto">
          {isMobileTerminal && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
              当前处于移动端视图：本地 <code className="font-mono">127.0.0.1:49731</code> CLI 桥接需在运行嘉立创EDA客户端的 PC 端使用；你在手机端仍可查看导出脚本或通过云端同步与 PC 端联动。
            </div>
          )}

          {/* Bridge Connection Config */}
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">本地 CLI Relay 地址</span>
              <span className={`text-xs font-medium ${bridgeConnected ? 'text-emerald-700' : 'text-slate-500'}`}>
                {bridgeConnected ? '已连接客户端' : '未连接本地桥接'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={bridgeUrl}
                onChange={(e) => onBridgeUrlChange(e.target.value)}
                className="flex-1 min-h-[40px] sm:min-h-0 px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
              <button
                type="button"
                onClick={onCheckBridge}
                className="min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>检测</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              下载集成包后，在 PC 本地终端执行 <code className="font-mono text-slate-800">node local-bridge.mjs</code>，即可让本工作台与运行中的嘉立创EDA专业版客户端直连。
            </p>
            <ol className="text-[11px] text-slate-600 space-y-1 pt-1 border-t border-slate-200 list-decimal list-inside">
              <li>在电脑上打开嘉立创EDA专业版并打开目标工程（v2.2+ 内置 CLI）。</li>
              <li>点击右侧「下载完整 Skill + MCP (.zip)」，解压并在本机运行 <code className="font-mono text-slate-800">node local-bridge.mjs</code>。</li>
              <li>点击上方「检测」显示已连接后，回画布顶部点「同步客户端工程」即可实时拉取与写回。</li>
            </ol>
          </div>

          {/* Preset Official CLI Quick Actions */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-800">官方 CLI 实机指令执行</div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onRunCliArgs(['status'], 'easyeda-pro status')}
                className="px-3 py-2 text-left text-xs font-mono border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-800"
              >
                easyeda-pro status
              </button>
              <button
                type="button"
                onClick={() => onRunCliArgs(['doc', 'api', 'sch_PrimitiveComponent'], 'easyeda-pro doc api sch_PrimitiveComponent')}
                className="px-3 py-2 text-left text-xs font-mono border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-800"
              >
                doc api sch_Primitive...
              </button>
              <button
                type="button"
                onClick={() => onRunCliArgs(['doc', 'format'], 'easyeda-pro doc format')}
                className="px-3 py-2 text-left text-xs font-mono border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-800"
              >
                easyeda-pro doc format
              </button>
              <button
                type="button"
                onClick={() =>
                  onRunCliArgs(
                    ['exec', 'return await eda.pcb_Drc.check()'],
                    'easyeda-pro exec "return await eda.pcb_Drc.check()"'
                  )
                }
                className="px-3 py-2 text-left text-xs font-mono border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-800"
              >
                exec pcb_Drc.check()
              </button>
            </div>
          </div>

          {/* Custom JS Execution */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-800">执行自定义 eda.* 脚本 (easyeda-pro exec)</div>
            <textarea
              rows={3}
              value={customJs}
              onChange={(e) => setCustomJs(e.target.value)}
              className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-200 bg-slate-900 text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
            />
            <button
              type="button"
              onClick={() => onRunCliArgs(['exec', customJs], `easyeda-pro exec "${customJs}"`)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 text-white"
            >
              <Play className="w-3.5 h-3.5" />
              <span>运行 exec 脚本</span>
            </button>
          </div>

          {/* Execution Logs */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-800">客户端返回输出 (JSON Output)</div>
            <div className="rounded-lg bg-slate-950 text-slate-200 p-3 font-mono text-[11px] max-h-48 overflow-y-auto space-y-2.5">
              {cliLogs.length === 0 ? (
                <div className="text-slate-500">连接本地桥接服务后，点击上方指令将实时输出嘉立创EDA客户端执行结果...</div>
              ) : (
                cliLogs.map((log) => (
                  <div key={log.id} className="space-y-1 border-b border-slate-800 pb-2 last:border-b-0 last:pb-0">
                    <div className="text-blue-400">$ {log.command}</div>
                    <pre className={`whitespace-pre-wrap break-all ${log.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {log.output}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Right: AI-Callable MCP Server, Sub-Agent HTTP API & Skill Bundle Generator */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">子 Agent / MCP Server / Skill 集成包</h2>
            <p className="text-xs text-slate-500">
              {activeSkill
                ? `已封装专属 Skill「${activeSkill.name}」与硬件上下文，支持主 Agent / MCP 直连`
                : '支持主 Agent 通过 HTTP 子智能体接口或 MCP 协议直接调用'}
            </p>
          </div>
          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadZip}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloading ? '打包中...' : '下载完整 Skill + MCP (.zip)'}</span>
          </button>
        </div>

        {/* File Tabs */}
        <div className="px-4 py-2 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['skillMd', 'SKILL.md'],
                ['hardwareContextJson', 'hardware-context.json'],
                ['mcpServerJs', 'mcp-server.mjs'],
                ['mcpConfigJson', 'mcp.json'],
                ['localBridgeJs', 'local-bridge.mjs'],
                ['subagentApiDoc', 'Sub-Agent API'],
                ['cliCheatsheetMd', 'CLI 速查手册'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveFile(key)}
                className={`px-2.5 py-1.5 text-xs font-mono rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeFile === key
                    ? 'bg-white text-slate-900 border border-slate-200 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? '已复制' : '复制代码'}</span>
          </button>
        </div>

        <div className="flex-1 overflow-auto bg-slate-950 p-4">
          <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 mb-2">
            <Terminal className="w-3.5 h-3.5" />
            <span>{activeFile}</span>
          </div>
          <pre className="text-xs font-mono text-slate-100 leading-relaxed whitespace-pre-wrap">
            {activeContent}
          </pre>
        </div>
      </div>
    </div>
  );
};

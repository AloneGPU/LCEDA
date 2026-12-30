import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { runCoDesignAudit } from '../src/lib/edaAnalyzer.ts';
import { getActiveMlRuntimeSnapshot } from './pcbMlRoutes.ts';
import type { EdaProject } from '../src/types/eda.ts';

/**
 * Resolves the local `codex` CLI executable cleanly across server shells where PATH
 * does not include VSCode/Codex extension binary directories.
 */
export function resolveCodexBinary(): string {
  const fromEnv = process.env.CODEX_BIN?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const probe = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['codex'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 3000,
  });
  if (probe.status === 0 && probe.stdout) {
    const first = probe.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    if (first && existsSync(first)) return first;
  }

  if (process.platform === 'win32') {
    const home = homedir();
    const extRoot = join(home, '.vscode', 'extensions');
    if (existsSync(extRoot)) {
      const dirs = readdirSync(extRoot)
        .filter(d => d.startsWith('openai.chatgpt-'))
        .sort()
        .reverse();
      for (const d of dirs) {
        const cand = join(extRoot, d, 'bin', 'windows-x86_64', 'codex.exe');
        if (existsSync(cand)) return cand;
      }
    }
    const appServerBin = join(home, '.codex', 'plugins', '.plugin-appserver', 'codex.exe');
    if (existsSync(appServerBin)) return appServerBin;
  }

  return 'codex';
}

export async function ask(task: string, facts: object, signal: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), 'lceda-review-'));
  try {
    signal.throwIfAborted();
    const codexBin = resolveCodexBinary();
    const child = spawn(codexBin, ['exec','--ephemeral','--skip-git-repo-check','--ignore-user-config',
      '--sandbox','read-only','--disable','shell_tool','--disable','multi_agent','--color','never','-'],
      {cwd, windowsHide:true, timeout:110000, signal});
    let text = '', diagnostic = '';
    child.stdout.setEncoding('utf8').on('data', chunk => text += chunk);
    child.stderr.setEncoding('utf8').on('data', chunk => diagnostic += chunk);
    child.stdin.on('error', () => {});
    child.stdin.end('只依据脱敏汇总做只读复核，不访问文件或工具。只回复单行 JSON。' + task + JSON.stringify(facts));
    const [code] = await once(child, 'close');
    const model = diagnostic.match(/^model:\s*([\w.\-]+)/m)?.[1];
    if (code !== 0 || !model) throw Error('本机 Codex 不可用，请核对登录状态、网络或额度。');
    const result = JSON.parse(text.trim().replace(/^[\x60]{3}json\s*/i,'').replace(/[\x60]{3}$/,''));
    if (typeof result?.answer !== 'string' || !result.answer.trim() || result.answer.length > 800)
      throw Error('模型未返回有效复核结果');
    const tokens=diagnostic.match(/tokens used\s+([\d,]+)/i)?.[1];
    return { model, answer: result.answer.trim(), choice: result.delegate,
      ...(tokens?{reportedTokens:Number(tokens.replace(/,/g,''))}:{}) };
  } finally {
    await rmdir(cwd).catch(() => {});
  }
}

type Answer = Awaited<ReturnType<typeof ask>>;
type Checkpoint = {main?:Answer; parts:Map<string,Answer>};
const pending = new WeakMap<EdaProject, Checkpoint>();

export async function reviewCapture(
  p: EdaProject,
  signal: AbortSignal,
  multi = false,
  onProgress?: (scope: string) => void,
  runId?: string
) {
  const effectiveRunId = runId || `review_${Date.now()}`;
  const c = p.capture, e = c?.schematicCheck;
  if (!e || !c?.pcbDocumentId || c.pcbDocumentId !== e.pcbId || !c.officialDrc?.ranAt)
    throw Error('未获得同板原理图和 DRC 快照');
  const found = runCoDesignAudit(p);
  const rules: Record<string, number> = {};
  for (const f of found) {
    if (!/^[A-Z][A-Z0-9-]{1,40}$/.test(f.code)) throw Error('规则标识未通过脱敏校验');
    rules[f.code] = (rules[f.code] ?? 0) + 1;
  }
  const facts = { PCB_DRC: c.officialDrc.total, ratlines: c.officialRatlines,
    ERC_errors: e.errors, ERC_warnings: e.warnings, localTotal: found.length,
    localErrors: found.filter(f => f.severity === 'error').length,
    localWarnings: found.filter(f => f.severity === 'warning').length };
  if (!Object.values(facts).every(v => Number.isSafeInteger(v) && Number(v) >= 0))
    throw Error('检查结果不完整，请重新采集');
  const mlRuntime = getActiveMlRuntimeSnapshot();
  const data = { ...facts, rules, mlMode: mlRuntime.runtimeMode, mlModelActive: Boolean(mlRuntime.activeModelId) };
  const checkpoint=pending.get(p)??{parts:new Map<string,Answer>(),main:undefined};
  pending.set(p,checkpoint);
  const resumed=checkpoint.parts.size+(checkpoint.main?1:0);
  const main = checkpoint.main ?? await ask('主审。区分官方与本地结果，选择一个优先方向交给独立复核。返回 {"answer":"中文结论，100字以内","delegate":"manufacturing 或 signal 或 schematic 三选一的英文值"}。', data, signal);
  const tasks = new Map([['manufacturing','制造和物料'],['signal','信号与布线'],['schematic','原理图与网络']]);
  const scope = tasks.get(main.choice);
  if (!scope) throw Error('主审未选择有效复核方向');
  checkpoint.main=main;
  const queue=new Set<string>([main.choice]);
  if(multi){
    if(rules['MFG-GATE-01'])queue.add('manufacturing');
    if(rules['SI-DIFF-SKEW-01']||rules['SI-GUARD-01'])queue.add('signal');
    if(facts.ERC_warnings||facts.ERC_errors||rules['SCH-GND-ORIENT-01'])queue.add('schematic');
  }
  // A failed invocation leaves completed steps reusable only on this server snapshot.
  const reviews=[];
  for(const key of queue){
    signal.throwIfAborted();
    const direction=tasks.get(key)!;
    const answer=checkpoint.parts.get(key)??await ask('独立复核'+direction+'。仅依据计数和规则号，说明优先检查项及验证边界。返回 {"answer":"中文建议，120字以内"}。', data,signal);
    checkpoint.parts.set(key,answer);
    onProgress?.(direction);
    reviews.push({scope:direction,model:answer.model,answer:answer.answer,reportedTokens:answer.reportedTokens});
  }
  pending.delete(p);
  return {
    runId: effectiveRunId,
    desensitizedPayloadKeys: Object.keys(data),
    main: { model: main.model, answer: main.answer, delegate: main.choice, reportedTokens: main.reportedTokens },
    sub: reviews[0],
    scope,
    reviews,
    resumed,
    facts,
    mlRuntime,
    capturedAt: c.officialDrc.ranAt,
  };
}

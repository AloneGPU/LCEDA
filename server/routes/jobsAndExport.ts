import type { Express } from 'express';
import { cancelJob, enqueueJob, getJob, listJobs } from '../../src/engine/taskQueue.ts';
import { runVerifiedManufactureExport, type ManufactureArtifactKind } from '../../src/lib/manufactureExport.ts';
import { runPreTapeoutCrossReview } from '../../src/lib/preTapeoutReview.ts';
import { inspectLiveBoardState } from '../../src/lib/syncConvergence.ts';
import type { CustomSkillProfile, EdaProject } from '../../src/types/eda.ts';
import { planFromExport } from '../procurement.mjs';
import { registerLcsc } from './lcsc.mjs';

const exportKinds: ManufactureArtifactKind[] = ['bom', 'gerber', 'pnp'];

export interface JobsAndExportDeps {
  exportManufacture?: typeof runVerifiedManufactureExport;
  executeSyncProjectJob: (opts: {
    proj: EdaProject;
    mode: 'new_board' | 'current_sch' | 'current_pcb';
    sessionId?: string;
    target?: { schUuid?: string; pcbUuid?: string; boardName?: string };
    autoConverge?: boolean;
    customSkill?: CustomSkillProfile | null;
    onProgress?: (pct: number, step: string, detail?: string) => void;
  }) => Promise<{ ok: boolean; error?: { message?: string } }>;
}

export function registerJobsAndExportRoutes(app: Express, deps: JobsAndExportDeps): void {
  registerLcsc(app);
  // All HTTP callers must wait for the same cold load before persisting a new job.
  let history: ReturnType<typeof listJobs> | undefined;
  app.use('/api/jobs', (_req, _res, next) => {
    history ??= listJobs(1);
    history.then(() => next(), next);
  });

  app.post('/api/v1/tools/plan-restock', async (req, res) => {
    try {
      const plan = await planFromExport(req.body);
      res.json({ ok: plan.status === 'calculated', ...plan });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : '备料核算失败' });
    }
  });

  app.post(['/api/jobs/export-manufacture', '/api/export/manufacture'], (req, res, next) => {
    const types = req.body?.types ?? exportKinds;
    if (!Array.isArray(types) || !types.length || new Set(types).size !== types.length ||
        !types.every(kind => exportKinds.includes(kind)) || req.body?.types === null) {
      return res.status(400).json({ ok: false, error: 'types 应为 bom、gerber、pnp 的非空无重复子集' });
    }
    next();
  });

  async function exportChecked(opts: { types: ManufactureArtifactKind[]; sessionId?: string; outputSubdir?: string }) {
    const out = await (deps.exportManufacture ?? runVerifiedManufactureExport)(opts);
    const checks = { bom: out.bomCheck, pnp: out.pnpCheck, gerber: out.gerberCheck };
    const missing = opts.types.filter(kind => !checks[kind]?.ok || !out.artifacts.some(a => a.kind === kind && a.ok));
    const issues = [...(out.mfgGate?.issues ?? [])];
    if (missing.length) issues.push('导出失败或缺失 ' + missing.join(', '));
    if (!out.mfgGate) issues.push('缺少制造校验结果');
    const ok = out.ok && issues.length === 0 && out.mfgGate?.ok === true;
    if (!ok && !issues.length) issues.push('导出未通过校验');
    const summary = ok
      ? '已校验 ' + opts.types.join(' / ') + (opts.types.includes('gerber') ? '' : '（未检查 Gerber）')
      : issues.join('；');
    return { ...out, ok, summary, mfgGate: out.mfgGate && { ...out.mfgGate, ok, issues, summary } };
  }

  app.post('/api/review/pre-tapeout', async (req, res) => {
    const {
      project: proj = null,
      customSkill = null,
      includeLiveBoard = true,
      sessionId,
    } = req.body as {
      project?: EdaProject | null;
      customSkill?: CustomSkillProfile | null;
      includeLiveBoard?: boolean;
      sessionId?: string;
    };
    try {
      let liveInspection: Awaited<ReturnType<typeof inspectLiveBoardState>> | null = null;
      if (includeLiveBoard) {
        try {
          liveInspection = await inspectLiveBoardState(sessionId);
        } catch {
          liveInspection = null;
        }
      }
      const report = runPreTapeoutCrossReview({
        project: proj,
        customSkill,
        liveInspection: liveInspection && liveInspection.ok ? liveInspection : null,
      });
      // Manual sign-off and measured ERC/DRC are not available at this endpoint.
      const liveStatus = !includeLiveBoard ? 'skipped' : report.ercDrcSummary.liveDrcCount !== null ? 'read' :
        liveInspection?.ok ? 'unmatched' : 'unavailable';
      res.json({ ok: true, report, liveStatus, verified: false });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Pre-tapeout review failed' });
    }
  });

  app.get('/api/jobs', async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    res.json({ ok: true, jobs: await listJobs(limit) });
  });

  app.get('/api/jobs/:id', async (req, res) => {
    const job = await getJob(req.params.id);
    if (!job) return res.status(404).json({ ok: false, error: 'Job not found' });
    res.json({ ok: true, job });
  });

  app.post('/api/jobs/:id/cancel', async (req, res) => {
    const outcome = await cancelJob(req.params.id);
    if (!outcome.job) return res.status(404).json({ ok: false, error: outcome.reason || 'Job not found' });
    res.status(outcome.ok ? 200 : 409).json(outcome);
  });

  app.post('/api/jobs/sync-project', (req, res) => {
    const {
      project: proj,
      mode = 'new_board',
      sessionId,
      target,
      autoConverge = false,
      customSkill = null,
    } = req.body as {
      project?: EdaProject;
      mode?: 'new_board' | 'current_sch' | 'current_pcb';
      sessionId?: string;
      target?: { schUuid?: string; pcbUuid?: string; boardName?: string };
      autoConverge?: boolean;
      customSkill?: CustomSkillProfile | null;
    };
    if (!proj || !proj.schematic || !proj.pcb) {
      return res.status(400).json({ ok: false, error: 'project payload is required' });
    }
    const job = enqueueJob({
      projectId: proj.id || 'default',
      type: mode === 'current_sch' ? 'schematic' : 'pcb',
      kind: 'sync_project',
      label: `同步到嘉立创EDA (${mode}: ${proj.name || 'Board'})`,
      inputRef: `${mode}:${proj.name || 'Board'}`,
      runner: async ({ setProgress }) => {
        const out = await deps.executeSyncProjectJob({
          proj,
          mode,
          sessionId,
          target,
          autoConverge,
          customSkill,
          onProgress: setProgress,
        });
        if (!out.ok) {
          throw new Error(out.error?.message || 'sync-project failed');
        }
        return out;
      },
    });
    res.status(202).json({ ok: true, job, pollUrl: `/api/jobs/${job.id}` });
  });

  app.post('/api/jobs/export-manufacture', (req, res) => {
    const { types = exportKinds, sessionId, outputSubdir } = (req.body ?? {}) as {
      types?: ManufactureArtifactKind[];
      sessionId?: string;
      outputSubdir?: string;
    };
    const job = enqueueJob({
      projectId: 'live',
      type: 'manufacturing',
      kind: 'export_manufacture',
      label: `导出并校验制造文件 (${types.join('+')})`,
      inputRef: types.join(','),
      runner: async ({ setProgress }) => {
        setProgress(25, 'invoking_manufacture_export', '调用嘉立创 EDA 只读导出接口');
        const out = await exportChecked({ types, sessionId, outputSubdir });
        if (!out.ok) throw new Error(out.summary);
        setProgress(85, 'verified_artifacts', out.summary);
        return out;
      },
    });
    res.status(202).json({ ok: true, job, pollUrl: `/api/jobs/${job.id}` });
  });

  app.post('/api/export/manufacture', async (req, res) => {
    try {
      const { types = exportKinds, sessionId, outputSubdir } = (req.body ?? {}) as {
        types?: ManufactureArtifactKind[];
        sessionId?: string;
        outputSubdir?: string;
      };
      const result = await exportChecked({ types, sessionId, outputSubdir });
      res.status(result.ok ? 200 : 500).json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Manufacture export failed' });
    }
  });
}

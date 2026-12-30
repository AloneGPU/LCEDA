import type express from 'express';
import type { EdaProject } from '../../src/types/eda.ts';
import {
  ENCLOSURE_PURPOSE_PRESETS,
  type EnclosureDesignInput,
} from '../../src/lib/enclosureGenerator.ts';
import {
  createPurposeEnclosureArtifact,
  scanWorkspaceModels,
  syncAgentEnclosureModel,
  type CadModelSpec,
} from '../cad.ts';
import {
  applySchematicReplacement,
  buildSchematicReplacementPlan,
  clearLcscSession,
  compareProjectBomWithLcsc,
  getFeaturedLcscBasicParts,
  getLcscAuthStatus,
  openLcscQrLoginInBrowser,
  saveLcscSession,
  searchLcscMallParts,
} from '../../src/lib/lcscMallService.ts';

export function registerLcscAndEnclosureRoutes(
  app: express.Express,
  getLatestCapturedProject: () => EdaProject | undefined
): void {
  /* ---------------- AI Purpose-Driven PCB 3D Enclosure API ---------------- */

  app.get('/api/v1/tools/enclosure-presets', (_req, res) => {
    res.json({ ok: true, presets: Object.values(ENCLOSURE_PURPOSE_PRESETS) });
  });

  app.get('/api/v1/tools/enclosure-catalog', (_req, res) => {
    const models = scanWorkspaceModels();
    res.json({ ok: true, models });
  });

  app.post('/api/v1/tools/enclosure-sync', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        directory?: string;
        label?: string;
        projectName?: string;
        spec?: CadModelSpec;
      };
      const synced = await syncAgentEnclosureModel(body);
      res.json({ ok: true, model: synced, urls: synced.urls });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '同步主 Agent 3D 模型失败',
      });
    }
  });

  app.post('/api/v1/tools/enclosure-design', async (req, res) => {
    try {
      const body = (req.body || {}) as EnclosureDesignInput & { project?: EdaProject | null };
      const targetProject = body.project || getLatestCapturedProject() || null;
      const artifact = await createPurposeEnclosureArtifact(targetProject, body);
      res.json({
        ok: true,
        id: artifact.id,
        size: artifact.size,
        solids: artifact.solids,
        spec: artifact.spec,
        triangleCounts: artifact.triangleCounts,
        urls: artifact.urls,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '外壳建模失败',
      });
    }
  });

  /* ---------------- LCSC Mall QR Login & Part Selection API --------------- */

  app.get('/api/v1/lcsc/auth/status', async (_req, res) => {
    try {
      const status = await getLcscAuthStatus();
      res.json({ ok: true, status });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : '获取立创商城登录状态失败' });
    }
  });

  app.post('/api/v1/lcsc/auth/open-login', async (_req, res) => {
    try {
      const out = await openLcscQrLoginInBrowser();
      res.json(out);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : '拉起立创商城登录页失败' });
    }
  });

  app.post('/api/v1/lcsc/auth/session', async (req, res) => {
    try {
      const { cookieHeader, accountLabel, source } = (req.body || {}) as {
        cookieHeader?: string;
        accountLabel?: string;
        source?: 'qr_browser' | 'cookie_import' | 'lceda_client';
      };
      const out = await saveLcscSession({
        cookieHeader: cookieHeader || '',
        accountLabel,
        source,
      });
      res.status(out.ok ? 200 : 400).json(out);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : '保存立创商城登录会话失败' });
    }
  });

  app.post('/api/v1/lcsc/auth/logout', async (_req, res) => {
    try {
      const out = await clearLcscSession();
      res.json(out);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : '退出立创商城登录失败' });
    }
  });

  app.post('/api/v1/lcsc/mall/search', async (req, res) => {
    try {
      const { query, lcscIds, targetFootprint, limit } = (req.body || {}) as {
        query?: string;
        lcscIds?: string[];
        targetFootprint?: string;
        limit?: number;
      };
      if (!query?.trim() && (!Array.isArray(lcscIds) || lcscIds.length === 0)) {
        return res.json({
          ok: true,
          authMode: 'local_catalog',
          candidates: getFeaturedLcscBasicParts(),
        });
      }
      const out = await searchLcscMallParts({ query, lcscIds, targetFootprint, limit });
      res.json(out);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : '立创商城搜料失败' });
    }
  });

  app.post('/api/v1/lcsc/compare-bom', async (req, res) => {
    try {
      const { project, designators, limit } = (req.body || {}) as {
        project?: EdaProject | null;
        designators?: string[];
        limit?: number;
      };
      const targetProject = project || getLatestCapturedProject();
      if (!targetProject) {
        return res.status(400).json({
          ok: false,
          error: '当前无活动工程，请先在协同工作台采集实时工程或导入 .epro / 网表文件。',
        });
      }
      const report = await compareProjectBomWithLcsc(targetProject, { designators, limit });
      res.json({ ok: true, report });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'BOM 比对失败' });
    }
  });

  app.post('/api/v1/lcsc/replace-preview', async (req, res) => {
    try {
      const { project, designator, candidate } = (req.body || {}) as {
        project?: EdaProject | null;
        designator?: string;
        candidate?: {
          lcscPart: string;
          name?: string;
          value?: string;
          mpn?: string;
          manufacturer?: string;
          package?: string;
          pinCount?: number;
        };
      };
      const targetProject = project || getLatestCapturedProject();
      if (!targetProject) {
        return res.status(400).json({ ok: false, error: '当前无活动工程，无法预览替换方案。' });
      }
      if (!designator || !candidate?.lcscPart) {
        return res.status(400).json({ ok: false, error: '缺少 designator 或 candidate.lcscPart 参数。' });
      }
      const comp = targetProject.schematic.components.find(
        (c) => c.designator.toUpperCase() === designator.trim().toUpperCase()
      );
      if (!comp) {
        return res.status(404).json({ ok: false, error: `工程原理图中未找到位号 ${designator}` });
      }
      const plan = buildSchematicReplacementPlan(comp, candidate);
      res.json({ ok: true, plan });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : '生成替换预览失败' });
    }
  });

  app.post('/api/v1/lcsc/replace-apply', async (req, res) => {
    try {
      const { project, designator, candidate, writeToEditor, confirmed, sessionId } = (req.body || {}) as {
        project?: EdaProject | null;
        designator?: string;
        candidate?: {
          lcscPart: string;
          name?: string;
          value?: string;
          mpn?: string;
          manufacturer?: string;
          package?: string;
          pinCount?: number;
        };
        writeToEditor?: boolean;
        confirmed?: boolean;
        sessionId?: string;
      };
      const targetProject = project || getLatestCapturedProject();
      if (!targetProject) {
        return res.status(400).json({ ok: false, error: '当前无活动工程，无法应用替换。' });
      }
      if (!designator || !candidate?.lcscPart) {
        return res.status(400).json({ ok: false, error: '缺少 designator 或 candidate.lcscPart 参数。' });
      }
      if (writeToEditor && confirmed !== true) {
        return res.status(403).json({
          ok: false,
          error: '写入嘉立创EDA实时原理图必须显式确认（confirmed=true）。',
        });
      }
      const result = await applySchematicReplacement(targetProject, designator, candidate, {
        writeToEditor: Boolean(writeToEditor),
        confirmed: confirmed === true,
        sessionId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : '执行原理图替换失败' });
    }
  });
}

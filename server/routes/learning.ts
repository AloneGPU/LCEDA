import {randomUUID} from 'node:crypto';
import {stat} from 'node:fs/promises';
import type { Express } from 'express';
import { readFile as readFileAsync } from 'node:fs/promises';
import path from 'node:path';
import {
  analyzeEproBuffer, analyzeEprj3Directory, persistRecord, evaluateLearning,
  availableRollback, rollbackLearning, type LearnedEproRecord,
  loadLearnedLibrary,
  removeLearnedRecord,
  renderLearnedPatternsMarkdown,
  syncLearnedReference,
} from '../../src/lib/eproLearner.ts';
import { instantiateCircuitBlock, listCircuitBlocks } from '../../src/lib/circuitBlocks.ts';
import { applyDesignDrawing, runCoDesignAuditWithReport } from '../../src/lib/edaAnalyzer.ts';
import { BUILTIN_LCEDA_WIKI_SKILLS, LCEDA_WIKI_GUIDANCE_CARDS } from '../../src/lib/lcedaWikiSkills.ts';
import type { ApiCatalog } from '../../src/lib/officialApiCatalog.ts';
import type { CustomSkillProfile, EdaProject } from '../../src/types/eda.ts';

export interface LearningRoutesDeps {
  loadOfficialCatalog: () => ApiCatalog | null;
}

export function registerLearningAndBlockRoutes(app: Express, deps: LearningRoutesDeps): void {
  // 1. Self-Evolution `.epro` Learning Library
  app.get('/api/v1/learn/library', async (_req, res) => {
    try {
      const store = await loadLearnedLibrary();
      res.json({
        ok: true,
        ...store,
        rollbackRevision:await availableRollback(store.revision),
        markdownPreview: renderLearnedPatternsMarkdown(store),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'failed to load learned library' });
    }
  });

  const candidates=new Map<string,{record:LearnedEproRecord;match:boolean;revision:number;expires:number}>();
  app.post('/api/v1/learn/activate',async(req,res)=>{
    const {ticket,approved}=req.body??{};
    const item=candidates.get(ticket);
    if(approved!==true)return res.status(403).json({ok:false,error:'需要明确批准'});
    if(!item||item.expires<Date.now())return res.status(409).json({ok:false,error:'候选已过期，请重新导入'});
    candidates.delete(ticket);
    try{
      const {store,record,replacedExisting}=await persistRecord(item.record,item.match,item.revision);
      res.json({ok:true,record,replacedExisting,revision:store.revision,totalLearnedProjects:store.records.length});
    }catch(e){res.status(409).json({ok:false,error:e instanceof Error?e.message:'未能启用'})}
  });
  app.post('/api/v1/learn/rollback',async(req,res)=>{
    if(req.body?.approved!==true||!Number.isSafeInteger(req.body.revision))
      return res.status(403).json({ok:false,error:'恢复需要确认当前版本'});
    try{
      const store=await rollbackLearning(req.body.revision);
      res.json({ok:true,revision:store.revision,totalLearnedProjects:store.records.length});
    }catch(e){res.status(409).json({ok:false,error:e instanceof Error?e.message:'未能恢复'})}
  });
  app.post(['/api/v1/learn/epro','/api/v1/learn/preview'], async (req, res) => {
    try {
      const { fileName, base64Data, filePath, tags = [], notes = '', source } = (req.body ?? {}) as {
        fileName?: string;
        base64Data?: string;
        filePath?: string;
        tags?: string[];
        notes?: string;
        source?: 'upload' | 'local_path' | 'builtin_seed' | 'mcp_agent';
      };

      const resolvedSource = source ?? (filePath ? 'local_path' : 'upload');
      const learnOpts = {
        fileName,
        source: resolvedSource,
        tags: Array.isArray(tags) ? tags.map(String).filter(Boolean) : [],
        notes: typeof notes === 'string' ? notes.trim() : '',
      };

      let record:LearnedEproRecord;
      let match=true;
      if(base64Data&&typeof base64Data==='string'){
        const bytes=Buffer.from(base64Data.slice(base64Data.indexOf(',')+1),'base64');
        record=await analyzeEproBuffer(bytes,fileName||'imported.epro',learnOpts);
      }else if(filePath&&typeof filePath==='string'){
        match=!((await stat(filePath)).isDirectory()||filePath.toLowerCase().endsWith('.eprj3'));
        record=match?await analyzeEproBuffer(await readFileAsync(filePath),fileName||path.basename(filePath),learnOpts)
          :await analyzeEprj3Directory(filePath,learnOpts);
      }else return res.status(400).json({ok:false,error:'请选择本机工程文件'});
      const preview=await evaluateLearning(record,match);
      const ticket=randomUUID();
      for(const [id,item] of candidates)if(item.expires<Date.now())candidates.delete(id);
      if(candidates.size>=32)candidates.delete(candidates.keys().next().value!);
      candidates.set(ticket,{record,match,revision:preview.revision,expires:Date.now()+900000});
      res.json({ok:true,previewOnly:true,ticket,preview,record,revision:preview.revision});
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: `解析并学习 .epro 工程失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.delete('/api/v1/learn/library/:id', async (req, res) => {
    try {
      const { removed, store } = await removeLearnedRecord(req.params.id);
      if (!removed) return res.status(404).json({ ok: false, error: '未找到指定已学工程记录' });
      res.json({ ok: true, removed: true, revision: store.revision, totalLearnedProjects: store.records.length, priors: store.priors });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'delete failed' });
    }
  });

  app.post('/api/v1/learn/sync-skill', async (_req, res) => {
    try {
      const store = await syncLearnedReference();
      const markdown = renderLearnedPatternsMarkdown(store);
      res.json({
        ok: true,
        revision: store.revision,
        sampleCount: store.records.length,
        referenceFile: 'references/lceda-learned-patterns.md',
        evolvedRulesCount: store.priors.evolvedRules.length,
        goldenLcscCount: store.priors.goldenLcscCatalog.length,
        learnedBlocksCount: (store.priors.learnedBlocks ?? []).length,
        markdown,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'sync-skill failed' });
    }
  });

  // 2. Converged Circuit Blocks (Built-in Verified + Auto-Extracted `.epro` Subcircuit Templates!)
  app.get('/api/v1/circuit-blocks', async (_req, res) => {
    const builtin = listCircuitBlocks();
    const store = await loadLearnedLibrary();
    res.json({ ok: true, blocks: builtin, builtinCount: builtin.length,
      layoutReferenceCount: store.priors.learnedBlocks?.length ?? 0 });
  });

  app.post('/api/v1/tools/apply-block', async (req, res) => {
    try {
      const {
        blockId,
        project = null,
        targetRail,
        signalNetA,
        signalNetB,
        anchorX,
        anchorY,
        mode,
        customSkill = null,
      } = req.body as {
        blockId?: string;
        project?: EdaProject | null;
        targetRail?: string;
        signalNetA?: string;
        signalNetB?: string;
        anchorX?: number;
        anchorY?: number;
        mode?: 'new_project' | 'append';
        customSkill?: CustomSkillProfile | null;
      };
      if (!blockId) {
        return res.status(400).json({ error: 'Missing required "blockId".' });
      }

      if (blockId.startsWith('learned_')) {
        return res.status(422).json({ok:false,error:'学习模板缺少原始网表，仅供布局参考。'});
      }
      if (req.body.workflowMode !== undefined && req.body.workflowMode !== 'full_stack')
        return res.status(403).json({ok:false,error:'完整模块含 PCB 数据，仅全栈模式可插入。'});
      let built: ReturnType<typeof instantiateCircuitBlock>;
      {
        built = instantiateCircuitBlock({
          blockId,
          project,
          targetRail,
          signalNetA,
          signalNetB,
          anchorX,
          anchorY,
          mode,
        });
      }

      const { project: nextProject } = applyDesignDrawing(project, built.drawing);
      const bundle = runCoDesignAuditWithReport(nextProject, undefined, customSkill);
      res.json({
        ok: true,
        block: built.summary,
        attachedToExistingRails: built.attachedToExistingRails,
        drawing: built.drawing,
        updatedProject: nextProject,
        readBackAudit: {
          errors: bundle.findings.filter((f) => f.severity === 'error').length,
          warnings: bundle.findings.filter((f) => f.severity === 'warning').length,
          layoutScore: bundle.geometryMetrics.layoutScore,
          findings: bundle.findings,
        },
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to instantiate circuit block' });
    }
  });

  // Only publish implemented extensions.
  app.get('/api/v1/extensions', async (_req, res) => {
    const store = await loadLearnedLibrary();
    res.json({
      ok: true,
      slots: [
        {
          id: 'epro_pattern_corpus',
          name: '嘉立创 .epro / .eprj3 优秀工程自学习库',
          status: 'active',
          updateCadence: 'on_demand',
          endpoint: 'POST /api/v1/learn/epro',
          mcpTools: ['lceda_learn_epro', 'lceda_get_learned_patterns'],
          summary: `已导入 ${store.records.length} 份工程（版本 ${store.revision}），提取 ${(store.priors.learnedBlocks ?? []).length} 个布局参考。`,
        },
      ],
    });
  });

  app.post('/api/v1/extensions/import', async (req, res) => {
    const { slot } = (req.body ?? {}) as { slot?: string; payload?: Record<string, unknown> };
    if (!slot) return res.status(400).json({ ok: false, error: 'slot 字段必填（查看 GET /api/v1/extensions）' });
    if (slot === 'epro_pattern_corpus') {
      return res.status(200).json({
        ok: true,
        slot,
        status: 'active',
        redirectEndpoint: 'POST /api/v1/learn/epro',
        message: '请直接调用 POST /api/v1/learn/epro 上传 .epro 文件或传入本地 filePath 执行实时自学习。',
      });
    }
    res.status(404).json({ ok: false, error: '此导入方式未启用，未保存任何内容。' });
  });
}

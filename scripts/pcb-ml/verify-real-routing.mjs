import { isExcludedPcbSource } from '../../src/lib/pcbSourcePolicy.ts'
// Real archived design regression only. No EDA writes or shared output files.
import fs from 'node:fs'
import crypto from 'node:crypto'
import { computeStructuredViolationDiff } from '../../src/lib/violationDiff.ts'
import { fileURLToPath } from 'node:url'
import { fork } from 'node:child_process'
import { setPriorsIsolationMode } from '../../src/lib/learnedPriorsRuntime.ts'
import { prepareBoardEvalContext, runTaskCandidateExperiment, scoreCandidateByDeterministicRules } from '../../src/lib/pcbCandidateEval.ts'
setPriorsIsolationMode(true)
const read = p => fs.readFileSync(p, 'utf8')
const dataset = process.env.PCB_REAL_EXPORT
if (dataset && !/^[a-z0-9-]+$/.test(dataset)) throw Error('invalid real export name')
const taskFile = '.cache/'+(dataset || 'pcb-ml-r01-archive-20261225')+'/tasks.jsonl'
const tasks = read(taskFile).trim().split(/\r?\n/).map(JSON.parse).filter(t=>!isExcludedPcbSource(t)).sort((a,b) => Number(b.split==='test_holdout') - Number(a.split==='test_holdout'))
const geom = t => '.cache/'+(dataset || 'pcb-ml-r02-dataset-preview')+'/boards/'+t.boardId+'.geometry.json'
if (new Set(tasks.map(t=>t.taskId)).size !== tasks.length || !tasks.length) throw Error('invalid task list')
if (!workerCheck()) throw Error('missing or unrecognized real source')
function workerCheck(){
  const known = new Map(read('.cache/pcb-ml-r02-dataset-preview/manifest.jsonl').trim().split(/\r?\n/).map(line=>{
    const b=JSON.parse(line)
    return [b.boardId,b.sourceHash]
  }))
  for(const boardId of new Set(tasks.map(t=>t.boardId))){
    if(!known.get(boardId)) return false
    const b=JSON.parse(read(geom({boardId})))
    if(b.boardId!==boardId || b.sourceHash!==known.get(boardId)) return false
  }
  return true
}
const [run, scope='all', workers='4', worker] = process.argv.slice(2)
if (!/^[a-z0-9-]+$/.test(run||'') || !run || !/^[1-8]$/.test(workers)) throw Error('usage: node --import tsx scripts/pcb-ml/verify-real-routing.mjs <unique-id> all|holdout|indices 1..8')
const dir = '.cache/'+run+'/'
const save = (f,x) => fs.writeFileSync(dir+f+'.json',JSON.stringify(x),{flag:'wx'})
const files = ['src/lib/pcbLocalRefinement.ts','scripts/pcb-ml/fit-annulus.py','scripts/pcb-ml/route-terminal.py','scripts/pcb-ml/route-paired-lanes.py','src/lib/pcbSourcePolicy.ts','src/lib/pcbExcludedSources.json','scripts/pcb-ml/verify-real-routing.mjs','src/lib/pcbDataset.ts','src/lib/violationDiff.ts',taskFile,...new Set(tasks.map(geom)),...['pcbRouter','pcbCandidateEval','pcbConnectivity','advancedPcbFeatures','criticalLayerRules','edaAnalyzer'].map(n=>'src/lib/'+n+'.ts'),'data/learned-patterns.json']
const sourceFile = f => /^(src|scripts)\//.test(f) ? fileURLToPath(new URL('../../'+f,import.meta.url)) : f
const hash = () => Object.fromEntries(files.map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(sourceFile(f))).digest('hex')]))
if (worker) {
  let board, ctx
  process.on('message', i => {
    const t=tasks[i], clock=Date.now()
    if (t.boardId!==board) {ctx=prepareBoardEvalContext(JSON.parse(read(geom(t))));board=t.boardId}
    const structured = {}
    const {candidates,outcomes}=runTaskCandidateExperiment(run,t,ctx,42,obs=>{
      const diff=computeStructuredViolationDiff({
        baselineProject:obs.baselineSlice, baselineFindings:obs.baselineFindings,
        candidateProject:obs.candidateSlice, candidateFindings:obs.candidateFindings
      })
      const blocking=[...diff.blockingErrors,...diff.blockingWarnings]
      structured[obs.candidateId]={
        passed:obs.status==='generated' && obs.hardGatePassed && obs.targetOpenConnections===0 &&
          obs.newForeignOpens===0 && blocking.length===0,
        ...(obs.refinement ? {refinement:obs.refinement} : {}),
        counts:diff.counts, blocking, unverified:diff.unverified,
        frozenAdded:[...obs.frozenNewErrors,...obs.frozenNewWarnings].map(f=>({code:f.code,nets:f.affectedNets}))
      }
    })
    for(const c of candidates.filter(c=>c.poolGroup==='policy_bc')){
      if(c.duplicateOfCandidateId) structured[c.candidateId]=structured[c.duplicateOfCandidateId]
      if(!structured[c.candidateId]) throw Error('missing dual evaluation '+c.candidateId)
    }
    const scores=candidates.map(c=>c.hardGate.passed?scoreCandidateByDeterministicRules(c.preDecisionFeatures):null)
    const first=candidates.filter(c=>c.poolGroup==='policy_bc'&&!c.duplicateOfCandidateId&&c.hardGate.passed)
      .sort((a,b)=>scores[candidates.indexOf(b)]-scores[candidates.indexOf(a)]||a.candidateId.localeCompare(b.candidateId))[0]
    const selected=outcomes.find(o=>o.candidateId===first?.candidateId)
    if (candidates.length!==7 || outcomes.length!==7 || candidates.some(c=>c.status==='router_error')) throw Error('invalid run '+t.taskId)
    save('t'+i,{taskId:t.taskId,candidates,outcomes,scores,structured,workerPeakKiB:process.resourceUsage().maxRSS,ms:Date.now()-clock})
    process.send({i,task:t.taskId,first:first?.strategyId,why:selected?.failureReason,pass:!!selected?.passed,pool:candidates.some(c=>c.poolGroup==='policy_bc'&&!c.duplicateOfCandidateId&&c.hardGate.passed&&outcomes.find(o=>o.candidateId===c.candidateId)?.passed),ms:Date.now()-clock})
  })
} else {
  const q=scope==='all'||scope==='holdout'?tasks.map((_,i)=>i).filter(i=>scope==='all'||tasks[i].split==='test_holdout'):scope.split(',').map(Number)
  if (!q.length||new Set(q).size!==q.length||q.some(i=>!tasks[i])) throw Error('invalid indices')
  const total=q.length
  fs.mkdirSync(dir)
  const start=hash()
  save('start',start)
  save('plan',q.map(i=>({i,taskId:tasks[i].taskId})))
  let done=0,failed=0
  function launch(){
    const child=fork(new URL(import.meta.url),[run,scope,workers,'worker'])
    let i,timeout
    function next(){
      if(!q.length){ child.disconnect(); return }
      i=q.shift()
      child.send(i)
      timeout=setTimeout(()=>child.kill(),900000)
    }
    function finish(result){
      clearTimeout(timeout)
      fs.appendFileSync(dir+'progress.jsonl',JSON.stringify({...result,at:new Date().toISOString()})+'\n')
      done++
      if(total<=30||done%10===0||done===total) console.log(done,total,JSON.stringify(result))
      if(done===total){
        const end=hash()
        save('end',end)
        if(failed||JSON.stringify(start)!==JSON.stringify(end)){console.error({failed,changed:files.filter(f=>start[f]!==end[f])});process.exitCode=1}
      }
      i=undefined
    }
    child.on('message',r=>{finish(r);next()})
    child.on('exit',(code,signal)=>{
      if(i!==undefined){failed++;finish({i,task:tasks[i].taskId,code,signal,completed:false});if(q.length)launch()}
    })
    next()
  }
  for(let i=0;i<Math.min(Number(workers),total);i++)launch()
}


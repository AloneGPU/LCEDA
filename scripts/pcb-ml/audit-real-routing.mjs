/** Re-score retained real captures only. Never use archived scores as model inputs. */
import fs from 'node:fs'
import crypto from 'node:crypto'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
import {scoreCandidateByDeterministicRules} from '../../src/lib/pcbCandidateEval.ts'

const [run, name] = process.argv.slice(2)
if (![run,name].every(x=>x && /^[a-z0-9-]+$/.test(x))) throw Error('expected run and output names')
const dir='.cache/'+run+'/'
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'))
const assert=(x,k)=>{if(!x)throw Error('validation failed '+k)}
const start=read(dir+'start.json')
assert(JSON.stringify(start)===JSON.stringify(read(dir+'end.json')),'run changed')
const taskFile=Object.keys(start).find(f=>f.endsWith('/tasks.jsonl'))
const tasks=fs.readFileSync(taskFile,'utf8').trim().split(/\r?\n/).map(JSON.parse).filter(t=>!isExcludedPcbSource(t))
const allowed=new Map(tasks.map(t=>[t.taskId,t]))
const plan=read(dir+'plan.json').filter(p=>allowed.has(p.taskId))
assert(new Set(plan.map(p=>p.taskId)).size===plan.length && plan.length, 'task ids')
const boards=new Set(plan.map(p=>allowed.get(p.taskId).boardId))
const sourceFiles=[taskFile,'src/lib/pcbRouter.ts','src/lib/violationDiff.ts','src/lib/advancedPcbFeatures.ts','src/lib/edaAnalyzer.ts','src/lib/pcbConnectivity.ts','src/lib/criticalLayerRules.ts','data/learned-patterns.json']
for(const id of boards)sourceFiles.push(Object.keys(start).find(f=>f.endsWith('/'+id+'.geometry.json')))
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
for(const f of sourceFiles) {
  // Historical comparisons keep their exact verifier. Never mix versions.
  const snapshot=dir+'violationDiff-v1.ts'
  const actual=f==='src/lib/violationDiff.ts' && fs.existsSync(snapshot) ? snapshot : f
  assert(f && start[f]===hash(actual),f)
}
const rows=[]
for(const {i,taskId} of plan){
  const {candidates,outcomes,structured,ms,workerPeakKiB,taskId:id}=read(dir+'t'+i+'.json')
  const task=allowed.get(id)
  assert(id===taskId && candidates.length===7 && outcomes.length===7,taskId)
  const outcomesById=new Map(outcomes.map(o=>[o.candidateId,o]))
  assert(outcomesById.size===7 && new Set(candidates.map(c=>c.candidateId)).size===7,id)
  const eligible=[]
  let empty=0,hard=0,structHard=0
  for(const c of candidates){
    const o=outcomesById.get(c.candidateId)
    assert(c.seed===42 && c.taskId===id && o.taskId===id && c.boardId===task.boardId && o.boardId===task.boardId &&
      !o.officialDrcAvailable && !isExcludedPcbSource(c) && !isExcludedPcbSource(o),id)
    const connected=!o.targetOpenConnections&&!o.newForeignOpens
    const valid=c.status==='generated' && c.hardGate.passed
    assert(o.passed===(valid && connected && !o.hardErrorsDelta && !o.warningsDelta),id)
    if(c.status==='empty_output')empty++
    if(c.poolGroup!=='policy_bc')continue
    const diff=structured[c.candidateId]
    assert(diff.passed===(valid && connected && !diff.blocking.length),id)
    if(o.hardErrorsDelta||o.newForeignOpens)hard++
    if(diff.blocking.some(b=>b.severity==='error')||o.newForeignOpens)structHard++
    if(!valid||c.duplicateOfCandidateId)continue
    eligible.push({id:c.candidateId,strategy:c.strategyId,score:scoreCandidateByDeterministicRules(c.preDecisionFeatures),
      connected,passed:o.passed,structured:diff.passed,why:o.failureReason,blocking:diff.blocking.map(b=>b.code),
      gap:o.targetOpenConnections,usbSkewMm:o.usbMaxSkewMm,unverified:diff.unverified.length})
  }
  eligible.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))
  const first=eligible[0]
  // This is post-verification fallback only. Never feed it into rank features.
  const verified=eligible.find(x=>x.passed&&x.structured&&!x.unverified)
  rows.push({taskId,verified:verified?.strategy??null,fallback:!!verified && verified!==first,boardId:task.boardId,family:task.familyId,split:task.split,ms,workerPeakKiB,empty,hard,structHard,
    connected:eligible.some(x=>x.connected),pool:eligible.some(x=>x.passed),first:!!first?.passed,
    structuredPool:eligible.some(x=>x.structured),structuredFirst:!!first?.structured,
    bothPool:eligible.some(x=>x.structured&&x.passed),bothFirst:!!first?.structured&&first.passed,
    gap:eligible.length?Math.min(...eligible.map(x=>x.gap)):null,eligible})
}
function summarize(r){
 const counts=Object.fromEntries(['connected','pool','first','structuredPool','structuredFirst','bothPool','bothFirst','fallback','empty','hard','structHard'].map(k=>[k,r.reduce((a,x)=>a+Number(x[k]),0)]))
 return {n:r.length,...counts,noValid:r.filter(x=>x.gap===null).length,miss:r.filter(x=>x.pool&&!x.first).map(x=>x.taskId),
  p95ms:r.map(x=>x.ms).sort((a,b)=>a-b)[Math.ceil(r.length*.95)-1],maxWorkerKiB:Math.max(...r.map(x=>x.workerPeakKiB))}
}
const summary={all:summarize(rows)}
for(const split of new Set(rows.map(x=>x.split)))summary[split]=summarize(rows.filter(x=>x.split===split))
const dest='.cache/'+name
fs.mkdirSync(dest)
fs.writeFileSync(dest+'/results.json',JSON.stringify({run,sourceCount:tasks.length,verifierSha256:start['src/lib/violationDiff.ts'],policy:hash('src/lib/pcbSourcePolicy.ts'),excluded:hash('src/lib/pcbExcludedSources.json'),ranker:hash('src/lib/pcbCandidateEval.ts'),summary,rows},null,2))
console.log(summary.all,summary.test_holdout)

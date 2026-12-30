// Read-only review of a saved target-only proposal. Never feeds the candidate generator.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {isExcludedPcbSource} from '../../src/lib/pcbSourcePolicy.ts'
import {setPriorsIsolationMode} from '../../src/lib/learnedPriorsRuntime.ts'
import {prepareBoardEvalContext} from '../../src/lib/pcbCandidateEval.ts'
import {checkPcbConnectivity} from '../../src/lib/pcbConnectivity.ts'
import {computeStructuredViolationDiff} from '../../src/lib/violationDiff.ts'
import {runCoDesignAudit} from '../../src/lib/edaAnalyzer.ts'

setPriorsIsolationMode(true)
const [dataset,proposalFile]=process.argv.slice(2)
assert(['r17-old2','takeover-clean-final'].includes(dataset))
const read=p=>fs.readFileSync(p,'utf8')
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const proposal=JSON.parse(read(proposalFile))
const dir='.cache/'+dataset+'/'
const tasks=read(dir+'tasks.jsonl').trim().split(/\r?\n/).map(JSON.parse)
assert(!tasks.some(isExcludedPcbSource))
const matches=tasks.filter(t=>t.taskId===proposal.taskId)
assert.equal(matches.length,1)
const task=matches[0]
assert.deepEqual([...task.targetNets].sort(),[...proposal.targetNets].sort())
const path=dir+'boards/'+task.boardId+'.geometry.json'
const baseline=JSON.parse(read(path))
assert(!isExcludedPcbSource(baseline))
assert.equal(baseline.boardId,task.boardId)
assert.equal(hash(path),proposal.geometrySha256)
assert.equal(baseline.sourceHash,proposal.sourceHash)
const ctx=prepareBoardEvalContext(baseline)
const p=ctx.geometry.project
const pcb={...p.pcb}
const ids=new Set()
for(const key of ['tracks','vias']){
  const fixed=pcb[key].filter(t=>!task.targetNets.includes(t.net))
  const proposed=proposal.out[key]
  for(const item of proposed){
    assert(task.targetNets.includes(item.net))
    assert(item.id && !ids.has(item.id) && !fixed.some(t=>t.id===item.id))
    ids.add(item.id)
    if(key==='tracks'){
      assert(item.widthMm>=p.board.minTraceMm && item.points.length>=2)
      assert(['TOP','BOTTOM'].includes(item.layer))
    }else assert(item.outerMm>item.drillMm && item.drillMm>0)
    for(const point of key==='tracks'?item.points:[item])assert(Number.isFinite(point.x)&&Number.isFinite(point.y))
  }
  pcb[key]=fixed.concat(proposed)
}
const candidateProject={...p,pcb}
const gaps=checkPcbConnectivity(pcb).gaps
const opens=gaps.filter(g=>task.targetNets.includes(g.net))
const foreign=gaps.filter(g=>!task.targetNets.includes(g.net)&&g.islands.length-1>(ctx.originalForeignOpenByNet.get(g.net)??0))
const diff=computeStructuredViolationDiff({baselineProject:p,baselineFindings:runCoDesignAudit(p,null),candidateProject,candidateFindings:runCoDesignAudit(candidateProject,null)})
const blocking=[...diff.blockingErrors,...diff.blockingWarnings]
const ok=!(opens.length||foreign.length||blocking.length||diff.unverified.length)
console.log(JSON.stringify({taskId:task.taskId,proposalHash:hash(proposalFile),opens,foreign,blocking,unverified:diff.unverified,localReviewPassed:ok,officialDrcAvailable:false},null,2))
if(!ok)process.exitCode=1

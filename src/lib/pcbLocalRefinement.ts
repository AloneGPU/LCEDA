import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { isResolvedCrystalNet, isResolvedUsbNet } from './netRoleResolver'
import { forbidsCriticalVia } from './criticalLayerRules'
import { isPowerRailNet } from './topologyAnalyzer'
import { routePcb } from './pcbRouter'
import { checkPcbConnectivity } from './pcbConnectivity'
import type { PcbTrack, PcbVia } from '../types/eda'

type Input = Parameters<typeof routePcb>[0]
type Seed = ReturnType<typeof routePcb>
type Copper = {tracks: PcbTrack[], vias: PcbVia[]}

// Local, bounded refinement. No board IDs, original target copper or audit labels.
export function refineLocalCopper(input: Input, initial: Seed, reverse: Input['strategy'], previous: Seed[]) {
  if (!input.onlyNets?.length || input.customPads?.length) return
  const nets = input.onlyNets
  const pads = input.footprints.flatMap(f => f.pads.map(p => ({
    ...p, x:f.x+p.x, y:f.y+p.y, layer:p.layer ?? f.layer, rotation:p.rotation ?? 0,
  })))
  const signal = (n:string) => !forbidsCriticalVia(n) && !isPowerRailNet(n) &&
    !isResolvedCrystalNet(n,input.netRoles) && !isResolvedUsbNet(n,input.netRoles) &&
    !/HDMI|CSI|MIPI|_DP$|_DN$|DDR|EMMC/i.test(n)
  const search = (seed:Seed, mode:'paired_lanes'|'annulus'|'terminal', extra:object) => {
    const script = {paired_lanes:'route-paired-lanes.py', annulus:'fit-annulus.py',terminal:'route-terminal.py'}[mode]
    const payload=JSON.stringify({board:input.board,pads,obstacles:input.obstacles,
      seed:{tracks:seed.tracks,vias:seed.vias},...extra})
    const r=spawnSync('python',[path.resolve('scripts/pcb-ml',script)],{
      input:payload,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:4194304,
      env:{...process.env,PYTHONUTF8:'1',PYTHONPATH:path.resolve('.cache/pcb-python'),OPENBLAS_NUM_THREADS:'1'},
    })
    if (r.status!==0) {
      console.warn('PCB local refinement unavailable',script,r.error?.message ?? r.stderr.slice(-240))
      return
    }
    const result: Copper|null=JSON.parse(r.stdout)
    if (!result || result.tracks.some(t=>!nets.includes(t.net)||t.widthMm<input.board.minTraceMm) ||
        result.vias.some(v=>!nets.includes(v.net)||v.drillMm<input.board.minDrillMm)) return
    const check=checkPcbConnectivity({footprints:input.footprints,customPads:[],zones:[],
      tracks:[...(input.obstacles?.tracks??[]),...result.tracks],
      vias:[...(input.obstacles?.vias??[]),...result.vias]})
    if (check.gaps.some(g=>nets.includes(g.net))) return
    return {...result,mode,diagnostics:seed.diagnostics}
  }
  if (!initial.connectivity.openConnections) {
    if (initial.vias.some(v=>v.outerMm-v.drillMm<0.2-1e-7)) return search(initial,'annulus',{})
    return
  }
  if (previous.some(s=>!s.connectivity.openConnections)) return
  const paired = () => {
    if ( nets.length < 2 || nets.length > 5) return
    const pin = (n: string) => pads.filter(p => p.net===n && p.layer==='TOP' && !p.throughHole)
    const candidates = nets.filter(n => signal(n) && pin(n).length===1 &&
      pads.some(p=>p.net===n && p.throughHole && p.shape==='circle'))
    const close = (a:string,b:string) => a!==b &&
      Math.hypot(pin(a)[0].x-pin(b)[0].x,pin(a)[0].y-pin(b)[0].y)<2
    if (!candidates.some(a=>candidates.some(b=>close(a,b)))) return
    const seed=routePcb({...input,strategy:{...reverse,gridStepMm:0.07,localGridPhase:'x'}})
    if (seed.connectivity.openConnections!==1) return
    const missing=seed.connectivity.gaps[0]?.net
    if (!missing || !candidates.includes(missing)) return
    const sibling=candidates.find(n=>close(n,missing) && seed.vias.filter(v=>v.net===n).length===1 &&
      seed.tracks.some(t=>t.net===n && t.layer==='BOTTOM'))
    if (!sibling) return
    return search(seed,'paired_lanes',{pair:[missing,sibling]})
  }
  const merged=paired()
  if (merged) return merged
  const tried=new Set<string>()
  for (const seed of [initial,...previous]) {
    if (seed.connectivity.openConnections!==1) continue
    const net=seed.connectivity.gaps[0]?.net
    if (!net || !signal(net) || tried.has(net) || pads.filter(p=>p.net===net).length!==2 ||
        seed.tracks.some(t=>t.net===net) || seed.vias.some(v=>v.net===net)) continue
    tried.add(net)
    const d=seed.diagnostics
    const out=search(seed,'terminal',{net,diameter:d.viaOuterMm,drill:d.viaDrillMm,
      width:Math.max(input.board.minTraceMm,Math.min(...seed.tracks.map(t=>t.widthMm)))})
    if (out) return out
    if (tried.size>=2) break
  }
}

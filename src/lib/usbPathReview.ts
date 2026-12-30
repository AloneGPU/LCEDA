import type { EdaProject, PcbTrack } from '../types/eda';

type XY = {x:number; y:number};
type Port = XY & {designator:string; pin:string; side:string};

// Resolve USB-C mirrored contacts by actual schematic pin names and PCB pad numbers.
function contacts(project:EdaProject, net:string, positive:boolean):Port[] {
  const out:Port[]=[];
  for(const fp of project.pcb.footprints) {
    const part=project.schematic.components.find(c=>c.designator===fp.designator);
    for(const pad of fp.pads) {
      if(pad.net!==net)continue;
      const pin=part?.pins.find(p=>p.number===pad.number && p.net===net);
      const match=pin?.name?.match(positive ? /^DP([12])$/i : /^D[NM]([12])$/i);
      out.push({designator:fp.designator,pin:pad.number,side:match?.[1]??'',x:fp.x+pad.x,y:fp.y+pad.y});
    }
  }
  return out;
}

// Accept only a single connected, acyclic copper tree with unique pad endpoint matches.
function lengths(tracks:PcbTrack[], pads:Port[]) {
  const nodes:XY[]=[], edges:Map<number,number>[]=[];
  const near=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y)<0.005;
  function index(p:XY) {
    const i=nodes.findIndex(q=>near(p,q));
    if(i>=0)return i;
    edges.push(new Map());
    return nodes.push(p)-1;
  }
  let count=0;
  for(const track of tracks)for(let i=1;i<track.points.length;i++){
    const a=track.points[i-1],b=track.points[i],u=index(a),v=index(b);
    if(u===v||edges[u].has(v))return;
    const d=Math.hypot(a.x-b.x,a.y-b.y);
    edges[u].set(v,d);edges[v].set(u,d);count++;
  }
  if(count!==nodes.length-1)return;
  const ids=pads.map(p=>nodes.flatMap((q,i)=>near(p,q)?[i]:[]));
  if(ids.some(a=>a.length!==1)||new Set(ids.flat()).size!==3)return;
  const root=ids[0][0], distances=new Map([[root,0]]);
  for(const [u,d] of distances)for(const [v,w] of edges[u]){
    if(!distances.has(v))distances.set(v,d+w);
  }
  if(distances.size!==nodes.length)return;
  return ids.slice(1).map(([i])=>distances.get(i)!);
}

export interface UsbBranchMeasurement {
  from: string;
  to: string;
  side: number;
  pinP: string;
  pinN: string;
  positive: number;
  negative: number;
  skew: number;
}

export interface UsbPathAnalysisResult {
  status: 'resolved' | 'needs_review';
  paths?: UsbBranchMeasurement[];
  unresolvedReason?: string;
}

export function usbPathAnalysis(project: EdaProject, p: PcbTrack[], n: PcbTrack[]): UsbPathAnalysisResult {
  if (!p.length || !n.length) {
    return { status: 'needs_review', unresolvedReason: '缺少正/负网络铜线，无法复核分支路径' };
  }
  const layers = new Set([...p, ...n].map((t) => t.layer));
  if (layers.size !== 1) {
    return { status: 'needs_review', unresolvedReason: `USB 差分线跨层（${[...layers].join('/')}），禁止自动判定单层等长` };
  }
  if (project.pcb.vias?.some((v) => v.net === p[0].net || v.net === n[0].net)) {
    return { status: 'needs_review', unresolvedReason: 'USB 差分网络包含过孔，需人工复核换层与回流' };
  }
  const a = contacts(project, p[0].net, true).sort((x, y) => x.side.localeCompare(y.side));
  const b = contacts(project, n[0].net, false).sort((x, y) => x.side.localeCompare(y.side));
  if (
    [a, b].some(
      (group) =>
        group.length !== 3 ||
        group.map((c) => c.side).join(',') !== ',1,2' ||
        group[1].designator !== group[2].designator ||
        group[0].designator === group[1].designator
    )
  ) {
    return { status: 'needs_review', unresolvedReason: '未匹配到标准单主机对双镜像接插件引脚结构（DP1/DP2, DN1/DN2）' };
  }
  if (a.some((c, i) => c.designator !== b[i].designator)) {
    return { status: 'needs_review', unresolvedReason: '正负网络对应的器件位号不一致' };
  }
  const pos = lengths(p, a);
  const neg = lengths(n, b);
  if (!pos || !neg) {
    return { status: 'needs_review', unresolvedReason: '铜线拓扑存在环路、断路或焊盘端点匹配不唯一，拒绝估算分支长度' };
  }
  return {
    status: 'resolved',
    paths: pos.map((v, i) => ({
      from: a[0].designator,
      to: a[1].designator,
      side: i + 1,
      pinP: a[i + 1].pin,
      pinN: b[i + 1].pin,
      positive: +v.toFixed(3),
      negative: +neg[i].toFixed(3),
      skew: +Math.abs(v - neg[i]).toFixed(3),
    })),
  };
}

export function usbPaths(project: EdaProject, p: PcbTrack[], n: PcbTrack[]) {
  return usbPathAnalysis(project, p, n).paths;
}

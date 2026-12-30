import type {SchematicComponent,SchematicWire,SchematicNetFlag} from '../types/eda';

// Keep coincident segment crossings disconnected unless explicit vertices are shared,
// and isolate geometric coordinates strictly by pageId so multi-page sheets never merge.
export function traceSchematic(wires:SchematicWire[],components:SchematicComponent[]){
  const key=(pageId:string|undefined,p:{x?:number;y?:number})=>`${pageId||'__p0__'}:${p.x},${p.y}`;
  const links=new Map<string,Set<string>>(),names=new Map<string,Set<string>>();
  const pins=new Map<string,Set<string>>();
  function add(map:Map<string,Set<string>>,a:string,b:string){
    if(!map.has(a))map.set(a,new Set());
    map.get(a)!.add(b);
  }
  for(const wire of wires){
    const pts=wire.points;
    if(!pts?.length||pts.some(q=>!Number.isFinite(q.x)||!Number.isFinite(q.y)))continue;
    const anchor=key(wire.pageId,pts[0]);
    for(const q of pts){add(links,anchor,key(wire.pageId,q));add(links,key(wire.pageId,q),anchor)}
    if(wire.net&&!/^NET_W\d+$/.test(wire.net))add(names,anchor,wire.net);
  }
  for(const c of components)for(const pin of c.pins){
    if(Number.isFinite(pin.x)&&Number.isFinite(pin.y)&&pin.net){
      const pk=key(c.pageId,pin);
      add(names,pk,pin.net);
      add(pins,pk,pin.net);
    }
  }
  const cache=new Map<string,{net:string;pinned:boolean}>();
  function trace(p:{x:number;y:number},pageId?:string){
    const start=key(pageId,p);
    const known=cache.get(start);if(known)return known;
    const points=new Set([start]),nets=new Set<string>();
    let pinned=false;
    for(const k of points){
      for(const v of links.get(k)??[])points.add(v);
      for(const n of names.get(k)??[])nets.add(n);
      if(pins.has(k))pinned=true;
    }
    const data={net:nets.size===1?[...nets][0]:'',pinned};
    for(const k of points)cache.set(k,data);
    return data;
  }
  return {trace,groundConfirmed(f:SchematicNetFlag){
    const result=trace(f,f.pageId);
    return result.pinned&&f.net==='GND'&&result.net===f.net;
  }};
}

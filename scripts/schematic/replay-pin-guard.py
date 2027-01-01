"""Replay past decisions against independently checked snapshot geometry; no label fitting."""
from collections import Counter
import json,sys,re,hashlib
from pathlib import Path
guard=sys.argv[1]
assert re.fullmatch('r21-guard[0-9]+',guard)
base=Path('.cache')
out=base/guard
def rows(p):
    return [json.loads(l) for l in p.read_text('utf8').splitlines()]
def key(t):
    return t['board'],t.get('pcb'),t['target'],tuple(t['origin'])
def path_to_pin(pin,page,root):
    # A wireGroup ID refers to the first polyline. Follow explicit vertices only.
    points=lambda w:{(q['x'],q['y']) for q in w['points']}
    goal=(pin['x'],pin['y'])
    wires={w['id']:points(w) for w in page['wires']}
    if root not in wires:return []
    queue=[[root]]
    seen={root}
    for path in queue:
        pts=wires[path[-1]]
        if goal in pts:return path
        for name,other in wires.items():
            if name not in seen and pts.intersection(other):
                seen.add(name)
                queue.append(path+[name])
    return []
hashes=json.loads((base/'r21-v2b/report.json').read_text('utf8'))['hashes']
snapshots={}
def evidence(t,n):
    b=t['board']
    assert re.fullmatch('epro_[0-9a-f]{12}',b)
    if b not in snapshots:
        f=base/'r21-t1a'/(b+'.json')
        assert hashlib.sha256(f.read_bytes()).hexdigest()==hashes[f.name]
        snapshots[b]=json.loads(f.read_text('utf8'))
    d=snapshots[b]
    pins=[p for p in d['pins'] if p.get('pcbId')==t.get('pcb') and p['id']==t['target']+'.'+n]
    if len(pins)!=1:return dict(verified=False)
    pin=pins[0]
    for page in d['pages']:
        if page['source']['page']!=pin['page']:continue
        for c in page['components']:
            if c['designator']!=t['target']:continue
            for p in c['pins']:
                if p['number']!=n:continue
                direct=path_to_pin(p,page,pin.get('wireGroup'))
                nc=bool(p.get('noConnectId'))
                if direct or nc:
                    return dict(verified=True,path=direct,mpn=c.get('name'),name=p['name'],nc=nc,wire=pin.get('wireGroup'),
                        net=pin.get('net'),padNets=pin.get('padNets'),state=pin.get('state'))
    return dict(verified=False)
summary={}
for split,tag in [('train','cv'),('val','val')]:
    guards={key(t):t for t in rows(out/(split+'.jsonl'))}
    for variant in [3,4]:
        path=base/('r21-completion'+str(variant))
        gate=json.loads((path/'frozen-gate.json').read_text('utf8'))['gate']
        counts=Counter()
        review=[]
        cases=rows(path/(tag+'-cases.jsonl'))
        assert len(cases)==len(guards) and {key(t) for t in cases}==set(guards)
        for t in cases:
            g=guards[key(t)]
            assert not set(t['truth']).intersection(g['reasons'])
            if not t['mlp']['covered']:continue
            n=t['mlp']['choice'][0]
            reason=g['reasons'].get(n)
            counts['recommended']+=1
            if not reason:
                assert n in t['truth']
                continue
            assert n not in t['truth']
            counts['blocked']+=1
            counts[reason]+=1
            ev=evidence(t,n)
            counts['geometry_or_nc']+=ev['verified']
            if t['score']>=gate:counts['high_score_blocked']+=1
            review.append(dict(board=t['board'],pcb=t.get('pcb'),target=t['target'],prediction=n,truth=t['truth'],
                origin=t['origin'],reason=reason,score=t['score'],evidence=ev))
        summary[tag+str(variant)]=dict(counts=counts,review=review)
        print(tag,variant,dict(counts))
with (out/'replay-vertices.json').open('x',encoding='utf8') as f:json.dump(summary,f,indent=1,ensure_ascii=False)

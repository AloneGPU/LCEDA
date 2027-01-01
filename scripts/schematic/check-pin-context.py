"""Ablate observed context only. No generated networks, order is not edit history."""
import json
from collections import defaultdict
from importlib import import_module
v=import_module('train-pin-v2')
m=v.v1
m.features=v.contextual
def rows(path):
    return [json.loads(l) for l in path.read_text('utf8').splitlines()]
def evaluate(tag,visible,expected):
    m.root=v.src
    tasks=v.enrich('val',visible)
    m.root=v.dest
    used=defaultdict(dict)
    for b,pcb,origin in visible:
        for eid in origin:
            ref,num=eid.rsplit('.',1)
            used[b,pcb,ref][num]=origin
    for t in tasks:
        blocked={num for num,origin in used[t['board'],t.get('pcb'),t['target']].items() if origin!=tuple(t['origin'])}
        assert not blocked.intersection(t['numbers'][j] for j in t['truth'])
        for n,p in zip(t['numbers'],t['candidates'],strict=True):
            if n in blocked:p['veto']=True
    result={}
    for label,model in models.items():
        records=list(m.evaluate(model,tasks))
        assert len(records)==73 and not any(r['truthVeto'] for r in records)
        for name in ['rules','freq','mlp']:
            key=label if name=='mlp' else name
            counts={k:sum(r[name][k] for r in records) for k in ('hit','covered','top3')}
            if key in result:assert counts==result[key]
            result[key]=counts
            if expected:
                assert all(expected[label][name][k]==num for k,num in counts.items())
    print(tag,result)
    return result
by=defaultdict(list)
for r in rows(v.src/'val.jsonl'):
    by[v.ident(r)].append(v.ident(r)+(tuple(e['id'] for e in r['endpoints']),))
models={}; expected={}
for label,run,fn in [('v2',4,'pin-v2.json'),('masked',3,'pin-v2-masked.json')]:
    path=v.src.parent/('r21-completion'+str(run))
    model=v.load(path/fn)
    assert model['trainingHash']==v.prior['sha256']['tasks-train.jsonl']
    models[label]=model
    expected[label]=v.load(path/'completion.json')['val']
out={}
for pct in [0,25,50,75,100]:
    for order in ['forward','reverse'] if pct not in (0,100) else ['forward']:
        visible={k for nets in by.values() for k in (nets if order=='forward' else nets[::-1])[:len(nets)*pct//100]}
        tag=str(pct)+'-'+order
        out[tag]=dict(visible=len(visible),scores=evaluate(tag,visible,expected if pct==100 else None))
v.save('context.json',out)

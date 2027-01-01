"""Separate benchmark for partially wired boards. No new labels, no EDA writes."""
from importlib import import_module
import json,sys
from collections import defaultdict
v=import_module('train-pin-v2')
np=v.np
m=v.v1
m.features=v.contextual
def load_rows(split):
    m.root=v.src
    tasks=v.enrich(split)
    m.root=v.dest
    used=defaultdict(dict)
    for line in (v.src/(split+'.jsonl')).read_text('utf8').splitlines():
        r=json.loads(line)
        net=tuple(e['id'] for e in r['endpoints'])
        for e in r['endpoints']:
            key=v.ident(r)+(v.ref(e),)
            assert e['pin'] not in used[key]
            used[key][e['pin']]=net
    for t in tasks:
        key=t['board'],t.get('pcb'),t['target']
        others={pin for pin,net in used[key].items() if net!=tuple(t['origin'])}
        assert not any(t['numbers'][i] in others for i in t['truth'])
        t['busy']=others
    return tasks

def evaluate(model,tasks):
    x,inv=v.sparse_matrix(tasks,model['vocab'])
    w,b,u=map(np.array,model['weights'])
    scores=(np.tanh(x@w+b)@u)[inv]
    start=0
    for t,raw in zip(tasks,m.evaluate(model,tasks),strict=True):
        pins=t['candidates']
        z=scores[start:start+len(pins)]
        start+=len(pins)
        rec={k:raw[k] for k in ('board','target','origin','truth','family')}
        rec['pcb']=t.get('pcb')
        rec['fold']=v.fold(t)
        free=[i for i,p in enumerate(pins) if not p['veto'] and t['numbers'][i] not in t['busy']]
        rec['available']=len(free)
        for name,s in [('rules',[p['rule'] for p in pins]),('freq',[model['freq'].get(p['name'],0) for p in pins]),('mlp',z)]:
            ranked=sorted(free,key=lambda i:-s[i])
            def best(k):
                n=min(k,len(ranked))
                while n and n<len(ranked) and abs(s[ranked[n-1]]-s[ranked[n]])<1e-8:n-=1
                return [t['numbers'][i] for i in ranked[:n]]
            one,three=best(1),best(3)
            assert not t['busy'].intersection(three)
            rec[name]=dict(rawConflict=int(bool(raw[name]['covered'] and raw[name]['choice'][0] in t['busy'])),
                hit=int(bool(set(one).intersection(raw['truth']))),top3=int(bool(set(three).intersection(raw['truth']))),
                covered=int(bool(one)),choice=three)
            if name=='mlp':
                rec['score']=float(1/np.exp(z[free]-z[ranked[0]]).sum()) if one else 0.
        yield rec
    assert start==len(scores)

def totals(rows):
    result={'n':len(rows),'onlyOne':sum(r['available']==1 for r in rows)}
    for name in ('rules','freq','mlp'):
        result[name]={k:sum(r[name][k] for r in rows) for k in ('rawConflict','hit','top3','covered')}
    return result
def summary(rows,gate):
    out=totals(rows)
    out['families']={f:totals([r for r in rows if r['family']==f]) for f in sorted({r['family'] for r in rows})}
    out['moreThanThree']=totals([r for r in rows if r['available']>3])
    # Compare on exactly the same questions, without picking by observed success.
    out['commonFreqMlp']=totals([r for r in rows if r['freq']['covered'] and r['mlp']['covered']])
    out['accepted']=totals([r for r in rows if gate is not None and r['score']>=gate])
    return out
def fit(rows):
    if len(sys.argv)==3:
        return m.fit(rows)
    assert sys.argv[3:] == ['--masked']
    pruned=[]
    for t in rows:
        # Same independently proven occupied pins as inference. Keep all true pins.
        left=[j for j,num in enumerate(t['numbers']) if num not in t['busy']]
        assert set(t['truth']).issubset(left)
        pruned.append(dict(t,candidates=[t['candidates'][j] for j in left],
                           numbers=[t['numbers'][j] for j in left],truth=[left.index(j) for j in t['truth']]))
    return m.fit(pruned)

train=load_rows('train')
cv=[]
for f in sorted({v.fold(t) for t in train}):
    model=fit([t for t in train if v.fold(t)!=f])
    cv.extend(evaluate(model,[t for t in train if v.fold(t)==f]))
# Conservative experimental gate on OOF only. Never choose thresholds from validation.
grid=[]
gate=None
for i in range(1,21):
    level=i/20
    subset=[r for r in cv if r['score']>=level]
    hits=sum(r['mlp']['hit'] for r in subset)
    folds=len(set(r['fold'] for r in subset))
    grid.append(dict(level=level,n=len(subset),hits=hits,folds=folds))
    if gate is None and len(subset)>=20 and folds>=3 and hits>=.8*len(subset):gate=level
v.save('frozen-gate.json',dict(gate=gate,grid=grid))
model=fit(train)
model['trainingHash']=v.prior['sha256']['tasks-train.jsonl']
model_path='pin-v2.json' if len(sys.argv)==3 else 'pin-v2-masked.json'
v.save(model_path,model)
model=v.load(v.dest/model_path)
if len(sys.argv)==3:assert model==v.load(v.src.parent/'r21-v2a'/'pin-v2.json')
val=list(evaluate(model,load_rows('val')))
v.audit()
out={}
for tag,rows in [('cv',cv),('val',val)]:
    out[tag]=summary(rows,gate)
    (v.dest/(tag+'-cases.jsonl')).write_text(''.join(json.dumps(r,ensure_ascii=False)+'\n' for r in rows),'utf8')
    print(tag,gate,totals(rows),flush=True)
out['sha256']={p.name:v.v1.sha(p) for p in [v.Path(__file__),v.Path(v.__file__),v.Path(m.__file__),v.dest/model_path]}
v.save('completion.json',out)

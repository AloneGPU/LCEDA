"""Offline recovery of one known pin from other components' pin names. No EDA writes."""
import os
for var in ['OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','OMP_NUM_THREADS']:
    os.environ[var]='1'
import numpy as np
import json, sys, hashlib, re
from pathlib import Path
from collections import Counter, defaultdict

run=sys.argv[1]
assert re.fullmatch('r21-[a-z0-9-]+',run)
root=Path('.cache')/run
def read(split):
    return [json.loads(l) for l in (root/f'tasks-{split}.jsonl').read_text('utf8').splitlines()]
def save(name,data):
    (root/name).write_text(json.dumps(data,ensure_ascii=False,allow_nan=False),'utf8')
def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

def features(t,p):
    f={'c:'+p['role'],'n:'+p['name']}
    for q in t['peers']:
        f.update(['peer:'+q['role'],'pair:'+q['role']+'>'+p['role'],'other:'+q['name']])
    f.update(k for k in ('same','match','opposite') if p[k])
    return tuple(sorted(f))
def matrix(rows,vocab):
    idx={s:i for i,s in enumerate(vocab)}
    unique={}
    inv=[unique.setdefault(features(t,p),len(unique)) for t in rows for p in t['candidates']]
    x=np.zeros((len(unique),len(idx)))
    for f,i in unique.items():
        x[i,[idx[k] for k in f if k in idx]]=1
    return x,np.array(inv)

def fit(rows,seed=42,sample_weights=None):
    counts=Counter(k for t in rows for k in {k for p in t['candidates'] for k in features(t,p)})
    vocab=sorted(k for k,v in counts.items() if v>=3)
    x,inv=matrix(rows,vocab)
    sizes=[len(t['candidates']) for t in rows]
    starts=np.cumsum([0]+sizes[:-1])
    groups=np.repeat(np.arange(len(rows)),sizes)
    if sample_weights is not None:
        assert len(sample_weights)==len(rows) and np.all(sample_weights>0)
        scale=(sample_weights/sample_weights.mean())[groups]
    y=np.zeros(len(groups))
    freq=Counter()
    for start,t in zip(starts,rows):
        for j in t['truth']:
            y[start+j]=1/len(t['truth'])
            freq[t['candidates'][j]['name']]+=1/len(t['truth'])
    rng=np.random.default_rng(seed)
    w,b,v=rng.normal(0,.1,(len(vocab),16)),np.zeros(16),rng.normal(0,.1,16)
    params=[w,b,v]
    m,r=([np.zeros_like(a) for a in params] for _ in range(2))
    for step in range(1,61):
        h=np.tanh(x@w+b)
        z=(h@v)[inv]
        prob=np.exp(z-np.maximum.reduceat(z,starts)[groups])
        prob/=np.add.reduceat(prob,starts)[groups]
        grad=(prob-y)/len(rows)
        d=np.bincount(inv,weights=grad if sample_weights is None else grad*scale)
        dh=d[:,None]*v*(1-h*h)
        for a,g,u,s in zip(params,[x.T@dh,dh.sum(0),h.T@d],m,r):
            g+=.0001*a
            u*=.9
            u+=.1*g
            s*=.999
            s+=.001*g*g
            a-=.01*(u/(1-.9**step))/(np.sqrt(s/(1-.999**step))+1e-8)
    return dict(vocab=vocab,weights=[p.tolist() for p in params],freq=dict(freq),seed=seed,epochs=60)

def predict_scores(model,rows):
    x,inv=matrix(rows,model['vocab'])
    w,b,v=map(np.array,model['weights'])
    scores=(np.tanh(x@w+b)@v)[inv]
    return scores

def evaluate(model,rows,scores=None):
    if scores is None: scores=predict_scores(model,rows)
    offset=0
    for t in rows:
        pins=t['candidates']
        good=set(t['truth'])
        result={k:t[k] for k in ('board','family','target','origin')}
        result['truth']=[t['numbers'][j] for j in sorted(good)]
        result['truthVeto']=sum(pins[j]['veto'] for j in good)
        for name,z in [('rules',[p['rule'] for p in pins]),
                       ('freq',[model['freq'].get(p['name'],0) for p in pins]),
                       ('mlp',scores[offset:offset+len(pins)])]:
            order=sorted(range(len(pins)),key=lambda i:-z[i])
            def pick(k,seq):
                j=min(len(seq),k)
                while j and j<len(seq) and abs(z[seq[j-1]]-z[seq[j]])<1e-8:
                    j-=1
                return seq[:j]
            safe=[i for i in order if not pins[i]['veto']]
            one,three=pick(1,safe),pick(3,safe)
            result[name]=dict(hit=int(bool(good.intersection(one))),top3=int(bool(good.intersection(three))),
                covered=int(bool(one)),abstain=int(not one),rawVeto=sum(int(pins[i]['veto']) for i in pick(1,order)),
                violation=sum(int(pins[i]['veto']) for i in one),choice=[t['numbers'][i] for i in three])
        offset+=len(pins)
        yield result

def report(tag,records):
    (root/(tag+'-cases.jsonl')).write_text(''.join(json.dumps(t,ensure_ascii=False)+'\n' for t in records),'utf8')
    by=defaultdict(list)
    for t in records:
        by[t['family']].append(t)
    out={'n':len(records),'truthVeto':sum(t['truthVeto'] for t in records)}
    for model in ('rules','freq','mlp'):
        keys=['hit','top3','covered','abstain','rawVeto','violation']
        def totals(rows):
            return dict(n=len(rows),**{k:sum(t[model][k] for t in rows) for k in keys})
        families={f:totals(rr) for f,rr in by.items()}
        macro={k:round(100*sum(a[k]/a['n'] for a in families.values())/len(by),3) for k in keys[:4]}
        print(tag,model,totals(records),macro,flush=True)
        out[model]=dict(total=totals(records),macroPct=macro,families=families)
    return out

if __name__=='__main__':
    train=read('train')
    families=sorted({t['family'] for t in train})
    assert len(families)==9
    cv=[]
    for f in families:
        cv.extend(evaluate(fit([t for t in train if t['family']!=f]),[t for t in train if t['family']==f]))
    results={'cv':report('cv',cv)}
    model=fit(train)
    model['trainingHash']=sha(root/'tasks-train.jsonl')
    save('pin-v1.json',model)
    reload_model=json.loads((root/'pin-v1.json').read_text('utf8'))
    assert model==reload_model
    val=read('val')
    assert len({t['family'] for t in val})==3 and not set(families).intersection(t['family'] for t in val)
    results['val']=report('val',list(evaluate(reload_model,val)))
    results['sha256']={str(p.name):sha(p) for p in [root/i for i in ['train.jsonl','val.jsonl','tasks-train.jsonl','tasks-val.jsonl','pin-v1.json']]+[Path(__file__),*Path(__file__).parent.glob('*.mjs'),Path('src/lib/topologyAnalyzer.ts')]}
    results.update(numpy=np.__version__,python=sys.version)
    save('pin-report.json',results)

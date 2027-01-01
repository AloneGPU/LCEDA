"""T2f: compare training-only held-family predictions; freeze two weight files."""
from importlib import import_module
from collections import Counter
x=import_module('train-pin-transfer')
g,m,v,np=x.g,x.m,x.v,x.np
train,stats=g.dataset('train')
assert len(train)==788
def models(items):
    counts=Counter(v.fold(t) for t in items)
    w=np.array([counts[v.fold(t)]**-.5 for t in items])
    m.features=x.compact
    return [m.fit(items,k,w) for k in (42,137)]
def predict(fit,ev):
    for t in ev:t['novel']=t['signature'] not in {r['signature'] for r in fit}
    ensemble=models(fit)
    s=np.mean([m.predict_scores(a,ev) for a in ensemble],axis=0)
    return [dict(r,novel=t['novel'],fold=v.fold(t)) for t,r in zip(ev,m.evaluate(ensemble[0],ev,s),strict=True)]
records=[]
for group in sorted({v.fold(t) for t in train}):
    records+=predict([t for t in train if v.fold(t)!=group],[t for t in train if v.fold(t)==group])
    print(len(records),flush=True)
metrics=x.metrics(records)
v.save('cv.json',metrics)
v.save('family-members.json',models(train))
v.save('signatures.json',sorted({t['signature'] for t in train}))
v.save('training-manifest.json',{str(p):m.sha(p) for p in [v.Path(__file__),v.Path(m.__file__),v.Path(v.__file__),v.Path(g.__file__),v.Path(x.__file__),v.src/'train.jsonl',v.src/'tasks-train.jsonl',g.store/'train.jsonl',v.dest/'family-members.json',v.dest/'signatures.json']})
print(metrics['total'],metrics['unseen'],metrics['macro'])

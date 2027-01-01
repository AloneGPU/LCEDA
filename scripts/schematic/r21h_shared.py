"""Numeric symbol expert. Features use terminal order and peer symbols, never board routing or target net names."""
import r21g as r
from collections import defaultdict,Counter
import re
v,x,m,g,np=r.v,r.x,r.m,r.g,r.np

def numeric(t):
    return all(s.isascii() and s.isdecimal() for _,s in t['signature'])

def prepare(items):
    groups=defaultdict(list)
    for t in items:
        if numeric(t):groups[g.key(t)[:3]].append(t)
    for group in groups.values():
        coords=defaultdict(list)
        for t in group:
            t['bank']=[]
            for peer in t['peers']:
                a=re.match(r'^([A-Z_]*)(\d+)(?:_|$)',peer['name'])
                if a:coords[a[1]].append((int(a[2]),t))
        for prefix,pairs in coords.items():
            nums=[i for i,_ in pairs]
            if len(pairs)<2 or len(set(nums))!=len(nums):continue
            for rank,(_,t) in enumerate(sorted(pairs,key=lambda a:a[0])):
                t['bank'].append((bool(prefix),rank,len(pairs)))
        for t in group:
            for p in t['candidates']:
                n=int(p['name'])
                labels=[int(s) for _,s in t['signature']]
                p['position']=(n,max(labels),sorted(int(q['name']) for q in t['candidates']).index(n))
    return items

def features(t,p):
    if 'position' not in p:return r.features(t,p)
    n,size,rank=p['position']
    f=set(r.features(t,p))
    region=str(min(3,max(0,4*(n-1)//max(1,size))))
    f.update(['region='+region,'parity='+str(n%2),'end='+str(n in (1,size))])
    for q in t['peers']:
        role=r.classify(q)
        f.add('location='+role+region)
        if q['name'].isascii() and q['name'].isdecimal():
            i=int(q['name'])
            if i==n:f.add('direct')
            if i+n==size+1:f.add('reverse')
            if abs(i-n)==1:f.add('adjacent')
            if (i-n)%2==0:f.add('same-parity')
    for named,j,count in t['bank']:
        for rel,z in [('fwd',j),('rev',count-j-1)]:
            if z==rank:
                f.add(rel+'-bank')
                f.add(rel+'-named='+str(named))
            if rank//2==z//2:f.add(rel+'-pair')
    return tuple(sorted(f))

def fit(items):
    m.features=features
    return [m.fit(items,s) for s in (42,137)]

def train():
    data=prepare(g.dataset('train')[0])
    queries=[t for t in data if numeric(t)]
    keys={g.key(t) for t in queries}
    old=[t for t in v.load(v.Path('.cache/r21-gfit/oof.json')) if g.key(t) in keys]
    assert len(old)==len(keys)==len(queries)
    variants={a:[] for a in [0,.5,1]}
    oldmap={g.key(t):t for t in old}
    for f in sorted({v.fold(t) for t in queries}):
        training=[t for t in data if v.fold(t)!=f]
        test=[t for t in queries if v.fold(t)==f]
        known={t['signature'] for t in data if v.fold(t)!=f}
        for t in test:t['novel']=t['signature'] not in known
        models=fit(training)
        z=r.logits(models,test,features)
        joint=r.joint(test,z)
        for a in variants:
            new=r.measure(test,(1-a)*z+a*joint,models[0])
            variants[a]+=[q if q['options']>=8 else oldmap[g.key(q)] for q in new]
        print(f,len(test),flush=True)
    def met(rows):return dict(**x.metrics(rows),collisions=r.collisions(rows))
    baseline=met(old)
    candidates=[dict(**met(rows),joint=w) for w,rows in variants.items()]
    allowed=[s for s in candidates if all(s[k][j]>=baseline[k][j] for k in ('total','unseen','macro') for j in ('hit','top3')) and s['collisions']<=baseline['collisions']]
    best=max(allowed,key=lambda s:(s['macro']['hit'],s['total']['hit'],-s['collisions']),default=None)
    v.save('selection.json',dict(old=baseline,variants=candidates,chosen=best))
    v.save('numeric.json',fit(data))
    print('chosen',best and best['joint'])
if __name__=='__main__':train()


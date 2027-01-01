"""Select base vs neural mixture on training families only."""
import os
for name in ('OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','OMP_NUM_THREADS'):os.environ[name]='1'
import json,hashlib,re
from pathlib import Path
from collections import defaultdict
import r21j_train as jt
from r21j_assign import allocate_grouped
from r21j_assign import contract_terminal_groups
b,r,h=jt.b,jt.run,jt.h
out=Path('.cache/r21k')
out.mkdir(exist_ok=True)
def prepare():
    man=jt.load_json(jt.out_dir/'j07-train-manifest.json')
    for path,digest in [('trainSource','trainSha256'),('guardSource','guardSha256')]:
        assert jt.sha256_file(Path(man[path]))==man[digest]
    assert jt.sha256_file(Path('.cache/r21-unit1/tasks-train.jsonl'))==man['tasksSha256']
    b.v.src=Path('.cache/r21-unit1')
    b.g.store=Path('.cache/r21-guard6')
    train=b.g.dataset('train')[0]
    assert len(train)==788 and sorted({b.v.fold(t) for t in train})==man['uniqueFamilies']
    assert not any(re.search('智慧交通|51.*最小|最小.*51',family) for family in man['uniqueFamilies'])
    h.prepare(train)
    groups={}
    for bid in {t['board'] for t in train}:
        doc=jt.load_json(b.v.src/(bid+'.json'))
        syms=defaultdict(list)
        for page in doc['pages']:
            for c in page['components']:syms[bid,page['source'].get('pcb'),c['designator']].append(c)
        groups.update({k:contract_terminal_groups(v[0]) for k,v in syms.items() if len(v)==1})
    return train,groups
def fit(train,ev):
    def model(fn,ts=ev):
        b.m.features=fn
        return r.logits([b.m.fit(train,s) for s in (42,137)],ts,fn)
    a,w=jt.load_json(b.fit/'selection.json')['selected']['weights']
    z=(1-a)*(model(b.x.compact)+model(b.v.contextual))/2+a*model(r.features)
    z=(1-w)*z+w*r.joint(ev,z)
    mask=[h.numeric(t) and len(t['numbers'])>=8 for t in ev]
    if any(mask):
        hs=model(h.features,[t for t,ok in zip(ev,mask) if ok])
        z[b.np.repeat(mask,[len(t['numbers']) for t in ev])]=hs
    return z,model(jt.j07_features)
if __name__=='__main__':
    data,groups=prepare()
    scores=defaultdict(list)
    for fold in sorted({b.v.fold(t) for t in data}):
        tr=[t for t in data if b.v.fold(t)!=fold]
        ev=[t for t in data if b.v.fold(t)==fold]
        base,new=fit(tr,ev)
        for ratio in (0,.5,1):
            rr=jt.make_rows(ev,base*(1-ratio)+new*ratio)
            gold=[set(row.pop('truth')) for row in rr]
            for row in rr:row.pop('origin')
            for temp in (.5,1,2):
                pred=allocate_grouped(rr,groups,topk=0,score_temp=temp)
                hit=sum(set(p or [])==t for p,t in zip(pred,gold,strict=True))
                scores[ratio,temp].append(dict(fold=fold,hit=hit,n=len(ev),issued=sum(map(bool,pred))))
        print(fold,len(ev),flush=True)
    variants=[]
    for (ratio,temp),stats in scores.items():
        variants.append(dict(blend=ratio,temp=temp,folds=stats,hits=sum(s['hit'] for s in stats),macro=sum(s['hit']/s['n'] for s in stats)/len(stats),issued=sum(s['issued'] for s in stats)))
    winner=max(variants,key=lambda s:(s['hits'],s['macro'],s['issued']))
    (out/'cv.json').write_text(json.dumps(dict(selected=winner,variants=variants),indent=2))
    print([(v['blend'],v['temp'],v['hits'],v['issued']) for v in variants])



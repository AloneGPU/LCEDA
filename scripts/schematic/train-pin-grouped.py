"""Closed-set assignment benchmark: hide ALL qualified nets at a target device."""
from importlib import import_module
from collections import Counter,defaultdict
import sys,json,re
v=import_module('train-pin-v2')
m=v.v1
guard=sys.argv[3]
assert re.fullmatch('r21-guard[0-9]+',guard)
store=v.src.parent/guard

def key(t):
    return t['board'],t.get('pcb'),t['target'],tuple(t['origin'])
def rows(p):
    return [json.loads(l) for l in p.read_text('utf8').splitlines()]

def dataset(split):
    m.root=v.src
    tasks=v.enrich(split,hide_component=True)
    m.root=v.dest
    guards=rows(store/(split+'.jsonl'))
    nets=defaultdict(set)
    for net in rows(v.src/(split+'.jsonl')):
        for e in net['endpoints']:
            nets[v.ident(net)+(v.ref(e),)].add(e['pin'])
    samples=[]
    audit=Counter()
    for t,g in zip(tasks,guards,strict=True):
        assert key(t)==key(g) and not g['missing'] and not g['truthBlocked']
        assert all(a['consistent'] for a in g['manual'].values())
        truth={t['numbers'][i] for i in t['truth']}
        free=set(t['numbers'])-set(g['reasons'])
        audit['single_remaining']+=len(free)==1
        audit['single_all_correct']+=free==truth
        keep=[j for j,n in enumerate(t['numbers']) if n not in g['componentReasons']]
        valid={t['numbers'][j] for j in keep}
        assert truth.issubset(valid)
        if valid==truth:
            audit['no_distractor']+=1
            continue
        audit['has_other_pin']+=1
        audit['closed_set']+=valid.issubset(nets[key(t)[:3]])
        audit['manual_present']+=bool(g['manual'])
        samples.append(dict(t,signature=tuple(sorted((n,c['name']) for n,c in zip(t['numbers'],t['candidates']))),numbers=[t['numbers'][j] for j in keep],
            candidates=[t['candidates'][j] for j in keep],truth=[keep.index(j) for j in t['truth']],
            manual=g['manual']))
    print(split,dict(audit),flush=True)
    return samples,dict(audit)

def evaluate(model,items):
    for t,r in zip(items,m.evaluate(model,items),strict=True):
        r['pcb']=t.get('pcb')
        r['options']=len(t['numbers'])
        r['manual']=t['manual']
        for method in ('rules','freq','mlp'):
            entry=r[method]
            assert set(entry['choice']).issubset(t['numbers'])
            if entry['covered']:
                n=entry['choice'][0]
                entry['predictedRole']=t['manual'].get(n,{}).get('role')
                entry['actualRoles']=[t['manual'].get(i,{}).get('role') for i in r['truth']]
        yield r
def report(tag,records):
    out=m.report(tag,records)
    out['over3']={}
    for name in ['rules','freq','mlp']:
        rr=[t[name] for t in records if t['options']>3]
        out['over3'][name]=dict(n=len(rr),hit=sum(t['hit'] for t in rr),top3=sum(t['top3'] for t in rr))
    return out

if __name__=='__main__':
    train,trainStats=dataset('train')
    results=dict(trainStats=trainStats)
    for label,fn in [('names',v.base_features),('context',v.contextual)]:
        m.features=fn
        cv=[]
        for group in sorted({v.fold(t) for t in train}):
            fit=[t for t in train if v.fold(t)!=group]
            ev=[t for t in train if v.fold(t)==group]
            cv.extend(evaluate(m.fit(fit),ev))
        results[label]=report(label,cv)
        v.save(label+'.json',m.fit(train))
    val,results['valStats']=dataset('val')
    for label,fn in [('names',v.base_features),('context',v.contextual)]:
        m.features=fn
        results['val-'+label]=report('val-'+label,list(evaluate(v.load(v.dest/(label+'.json')),val)))
    v.audit()
    results['sha256']={str(p):m.sha(p) for p in [v.Path(__file__),v.Path(m.__file__),v.Path(v.__file__),
        v.Path('scripts/schematic/build-pin-guard.mjs'),v.Path('src/lib/schematicPinGuard.ts'),
        store/'train.jsonl',store/'val.jsonl',v.src/'tasks-train.jsonl',v.src/'tasks-val.jsonl']}
    v.save('grouped-report.json',results)

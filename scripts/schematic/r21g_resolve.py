"""POST-HOC audit only. Require uniqueness across all optimal assignments.
No fabricated slots for partial groups and no automatic writes."""
import r21g_blind as b
from scipy.optimize import linear_sum_assignment
from collections import Counter,defaultdict
from pathlib import Path
import sys,json
v,m,g,x,np=b.v,b.m,b.g,b.x,b.np
run=b.run

def solve(cost):
    try:
        rows,cols=linear_sum_assignment(cost)
    except ValueError:return None
    return cols,float(cost[rows,cols].sum())

def unique(cost):
    best=solve(cost)
    if best is None:return [None]*len(cost)
    cols,value=best
    result=[]
    for row,col in enumerate(cols):
        other=cost.copy()
        other[row,col]=np.inf
        alt=solve(other)
        result.append(int(col) if alt is None or alt[1]>value+1e-7 else None)
    return result

def resolve(items,z,raw):
    groups=defaultdict(list)
    start=0
    for t,r in zip(items,raw,strict=True):
        end=start+len(t['numbers'])
        groups[t['board'],t.get('pcb'),t['target']].append((t,r,z[start:end]))
        start=end
    assert start==len(z)
    records=[]
    for group in groups.values():
        slots=group[0][0]['numbers']
        square=len(group)==len(slots) and all(t['numbers']==slots for t,_,_ in group)
        claimed=Counter(r['mlp']['choice'][0] for _,r,_ in group if r['mlp']['covered'])
        if square:
            cost=np.array([[np.inf if p['veto'] else -s for p,s in zip(t['candidates'],row,strict=True)] for t,_,row in group])
            mapping=unique(cost)
        used=set()
        for j,(t,r,_) in enumerate(group):
            initial=r['mlp']['choice'][0] if r['mlp']['covered'] else None
            if square:
                col=mapping[j]
                num=slots[col] if col is not None else None
                reason='unique_optimum' if num else 'ambiguous_or_infeasible'
            else:
                num=initial if initial and claimed[initial]==1 else None
                reason='partial_review' if num else 'partial_conflict_or_tie'
            if num:
                assert num not in used
                used.add(num)
                assert not t['candidates'][t['numbers'].index(num)]['veto']
            # Disagreement never becomes a silent pin substitution.
            proposed=num if num==initial else None
            records.append(dict(board=r['board'],pcb=r.get('pcb'),target=t['target'],origin=t['origin'],
                initial=initial,optimum=num,review=proposed,reason=reason,truth=r['truth'],canWrite=False))
    return records

if __name__=='__main__':
    i=int(sys.argv[4])
    assert i in (14,16,18,20)
    score=Path('.cache/r21-gscore'+str(i))
    info=v.load(score/'results.json')
    lock=b.fit/('freeze.json' if i<16 else 'freeze-additional.json')
    assert b.sha(lock)==info['lock'] and all(b.sha(Path(p))==h for p,h in v.load(lock)['hashes'].items())
    v.src=b.path(i)
    items,_=g.dataset('blind')
    raw=v.load(score/'candidate.json')
    keys={g.key(t) for t in raw}
    items=[t for t in items if g.key(t) in keys]
    for t,r in zip(items,raw,strict=True):
        assert g.key(t)==g.key(r)
        t['novel']=r['novel']
    def logits(path,features):
        return run.logits(v.load(path),items,features)
    a,c=v.load(b.fit/'selection.json')['selected']['weights']
    initial=(logits(b.root/'r21-transfer1/context-members.json',v.contextual)+logits(b.root/'r21-transfer1/compact-members.json',x.compact))/2
    members=v.load(b.fit/'intent-models.json')
    z=initial*(1-a)+a*run.logits(members,items,run.features)
    final=(1-c)*z+c*run.joint(items,z)
    assert run.measure(items,final,members[0])==raw
    records=resolve(items,final,raw)
    v.save('assignment.json',records)
    print(i,len(records),{key:(sum(r[key] in r['truth'] for r in records),sum(bool(r[key]) for r in records)) for key in ('initial','optimum','review')})

"""Recompute physical ownership and coverage from source tasks and guard files."""
from pathlib import Path
import json,csv,hashlib
from collections import Counter,defaultdict
root=Path('.cache')
out=root/'r21i'
def load(p):return json.loads(p.read_bytes())
def rows(p):return [json.loads(l) for l in p.read_bytes().splitlines()]
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def key(t):return t['board'],t['pcb'],t['target'],tuple(t['origin'])
def sig(n):return tuple(sorted((t['part'],t['pin']) for t in n['endpoints']))
lock=out/'freeze.json'
config=load(lock)
assert all(sha(Path(k))==v for k,v in config['hashes'].items())
seen={sig(n) for p in [root/'r21-unit1/train.jsonl',root/'r21-unit1/val.jsonl'] for n in rows(p)}
totals={'regression':Counter(),'blind':Counter()}
details=[]
for i in [*range(1,29),423,*range(29,38)]:
    p=root/f'r21-blind{i}'
    if 29<=i<=37:
        meta=load(root/f'r21-blind{i}-input/manifest.jsonl')
        entry=config['projects'][i-29]
        assert [meta['projectName'],meta['commit'],meta['original']]==[entry[k] for k in ['repo','commit','path']]
        assert sha(root/f'r21-blind{i}-input'/meta['fileName'])==meta['sourceHash']
    if not (p/'blind.jsonl').exists():
        if 29<=i<=37:assert ' 0 0 0 ' in (root/f'r21-blind{i}-qualify-networks.log').read_text('utf8')
        continue
    nets=rows(p/'blind.jsonl')
    excluded={(n.get('pcbId'),tuple(t['id'] for t in n['endpoints'])) for n in nets if sig(n) in seen}
    seen.update(map(sig,nets))
    if i not in [21,24,25,*range(29,38)]:continue
    tasks={key(t):t for t in rows(p/'tasks-blind.jsonl')}
    guards={key(t):t for t in rows(root/f'r21-guard2{i}/blind.jsonl')}
    assert tasks.keys()==guards.keys()
    valid={k:set(t['numbers'])-set(guards[k]['componentReasons']) for k,t in tasks.items() if k[1:] and (k[1],k[3]) not in excluded}
    valid={k:s for k,s in valid.items() if len(s)>len(tasks[k]['truth'])}
    if not valid:continue
    rep=load(root/f'r21-ires{i}/review.json')
    if i>=29:assert rep['freeze']==sha(lock) and rep['meta']==meta
    assert len(valid)==len(rep['records']) and valid.keys()=={key(t) for t in rep['records']}
    old,new,true=Counter(),Counter(),Counter()
    stats=Counter()
    for r in rep['records']:
        k=key(r)
        t=tasks[k]
        actual={t['numbers'][j] for j in t['truth']}
        assert actual==set(r['truth'])
        true.update(k[:3]+(n,) for n in actual)
        x=r['mlp']['choice'][0] if r['mlp']['covered'] else None
        y=r['proposed']
        for n,c in [(x,old),(y,new)]:
            if n is not None:
                assert n in valid[k] and not t['candidates'][t['numbers'].index(n)]['veto']
                c[k[:3]+(n,)]+=1
        stats.update(n=1,before=int(x is not None),after=int(y is not None),base=int(x in actual),hit=int(y in actual),
                     multi=int(len(actual)>1),multiIssued=int(len(actual)>1 and y is not None),
                     retained=int(x in actual and y in actual),lost=int(x in actual and y not in actual),gained=int(x not in actual and y in actual))
        details.append([i,k[1],k[2],','.join(k[3]),x,y,','.join(sorted(actual)),int(y in actual)])
    assert max(true.values())==1 and max(new.values(),default=0)<=1
    stats.update(conflicts=sum(old.values())-len(old),remaining=sum(new.values())-len(new))
    assert all(stats[k]==v for k,v in rep['counts'].items() if k in stats)
    totals['regression' if i<29 else 'blind'].update(stats)
with (out/'comparisons.csv').open('w',newline='',encoding='utf-8-sig') as f:
    w=csv.writer(f)
    w.writerow(['index','pcb','target','auditOrigin','baseline','assigned','actual','hit'])
    w.writerows(details)
print(totals)
(out/'audit.json').write_text(json.dumps(totals,indent=1))


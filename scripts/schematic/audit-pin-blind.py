"""Verify locks and recalculate per-family results from every scored case."""
from pathlib import Path
import json,hashlib,sys
from collections import Counter
root=Path('.cache')
def load(path):
    return json.loads(path.read_text('utf8'))
def rows(path):
    return [json.loads(l) for l in path.read_text('utf8').splitlines()]
def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()
def signature(row):
    return tuple(sorted((e['part'],e['pin']) for e in row['endpoints']))
def key(t):
    return t['board'],t.get('pcb'),t['target'],tuple(t['origin'])
seen=set()
for split in ['train','val']:
    seen.update(signature(r) for r in rows(root/'r21-unit1'/(split+'.jsonl')))
models=['family','selected','names','compact','context','freq','rules']
summary={}
for i in (1,2,3,6,7):
    out=root/f'r21-score{i}'
    lock=root/'r21-family1'/('freeze.json' if i<=2 else 'freeze-extra.json' if i<=4 else 'freeze-final.json')
    policy=load(lock)
    assert all(sha(Path(f))==h for f,h in policy['hashes'].items())
    report=load(out/'blind-report.json')
    meta=report['source']
    assert [meta['projectName'],meta['commit']] in policy['sources']
    assert report['lock']==sha(lock) and sha(root/f'r21-blind{i}-input'/meta['fileName'])==meta['sourceHash']
    assert report['excluded']==0
    networks={signature(r) for r in rows(root/f'r21-blind{i}/blind.jsonl')}
    assert not networks.intersection(seen)
    seen.update(networks)
    tasks={key(t):t for t in rows(root/f'r21-blind{i}/tasks-blind.jsonl')}
    guards={key(t):t for t in rows(root/f'r21-guard9{i}/blind.jsonl')}
    allowed={k for k,t in tasks.items() if len(t['numbers'])-len(guards[k]['componentReasons'])>len(t['truth'])}
    metrics={}
    for name in models:
        base=name if name not in ('freq','rules') else 'family'
        cases=load(out/(base+'-blind.json'))
        assert len(cases)==len(allowed) and {key(r) for r in cases}==allowed
        total=Counter()
        for r in cases:
            t=tasks[key(r)]
            truth={t['numbers'][j] for j in t['truth']}
            assert set(r['truth'])==truth
            m=r[name if name in ('freq','rules') else 'mlp']
            available=set(t['numbers'])-set(guards[key(r)]['componentReasons'])
            assert set(m['choice'])<=available and len(available)==r['options']
            assert m['hit']==int(bool(m['covered'] and m['choice'][0] in truth))
            assert m['top3']==int(bool(set(m['choice'])&truth))
            total.update(n=1,hit=m['hit'],top3=m['top3'],covered=m['covered'],novel=int(r['novel']),
                         novelHit=int(r['novel'])*m['hit'],over3=int(r['options']>3),
                         over3Hit=int(r['options']>3)*m['hit'])
        assert all(total[k]==n for k,n in report['metrics'][name]['total'].items())
        metrics[name]=dict(total)
    summary[meta['projectName']]=metrics
all_metrics={}
for name in models:
    total=Counter()
    for row in summary.values():total.update(row[name])
    total['familyMean']=sum(r[name]['hit']/r[name]['n'] for r in summary.values())/len(summary)
    print(name,dict(total))
    all_metrics[name]=dict(total)
dest=root/'r21-family1'/'audit.json'
payload=dict(projects=summary,combined=all_metrics)
if dest.exists():
    assert load(dest)==payload
    print('Existing audit exactly reproduced')
else:
    with dest.open('x',encoding='utf8') as f:json.dump(payload,f,indent=1)


"""Independent replay of membership, masks, hits and simultaneous choices, no training."""
import json,hashlib
from collections import Counter
from pathlib import Path
root=Path('.cache')
def load(p):return json.loads(p.read_bytes())
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(l) for l in p.read_bytes().splitlines()]
def key(t):return (t['board'],t.get('pcb'),t['target'],tuple(t['origin']))
def pattern(n):return tuple(sorted((p['part'],p['pin']) for p in n['endpoints']))
def inputs(t):return tuple(sorted((n,c['name']) for n,c in zip(t['numbers'],t['candidates'],strict=True)))
old={pattern(n) for s in ['train','val'] for n in lines(root/'r21-unit1'/(s+'.jsonl'))}
seen=set()
for t in lines(root/'r21-unit1/tasks-train.jsonl'):
    seen.add(inputs(t))
for i in range(1,21):
    f=root/f'r21-blind{i}/blind.jsonl'
    if f.exists():old.update(map(pattern,lines(f)))
known={tuple(map(tuple,s)) for s in load(root/'r21-family1/signatures.json')}
assert known<=seen
models=['g','family','selected','candidate','compact','context','intent','freq','rules']
totals={k:Counter() for k in models}
results={}
for i in range(21,29):
    p=root/f'r21-blind{i}'
    out=root/f'r21-hscore{i}'
    lock=root/'r21-hbus'/'freeze.json'
    config=load(lock)
    assert all(sha(Path(f))==h for f,h in config['hashes'].items())
    source=lines(root/f'r21-blind{i}-input/manifest.jsonl')[0]
    assert [source['projectName'],source['commit']]==config['projects'][i-21]
    assert sha(root/f'r21-blind{i}-input'/source['fileName'])==source['sourceHash']
    if not (p/'blind.jsonl').exists():
        logs=' '.join(f.read_text('utf8') for f in root.glob(f'r21-blind{i}-*.log'))
        assert any(error in logs for error in ['0 0 0','Error: Ambiguous single-board reference','Error: No unique PCB'])
        continue
    nets=lines(p/'blind.jsonl')
    assert all(n['sourceHash']==source['sourceHash'] for n in nets)
    duplicates={(n.get('pcbId'),tuple(e['id'] for e in n['endpoints'])) for n in nets if pattern(n) in old}
    old.update(map(pattern,nets))
    tasks={key(t):t for t in lines(p/'tasks-blind.jsonl')}
    guard={key(t):t for t in lines(root/f'r21-guard2{i}/blind.jsonl')}
    allowed={k for k,t in tasks.items() if (k[1],k[3]) not in duplicates and len(t['numbers'])-len(guard[k]['componentReasons'])>len(t['truth'])}
    if not allowed:continue
    r=load(out/'results.json')
    assert r['lock']==sha(lock) and r['meta']==source
    entry=results[source['projectName']]={}
    for label in models:
        model=label if label not in ('freq','rules') else 'candidate'
        rr=load(out/(model+'.json'))
        assert len(rr)==len(allowed) and {key(t) for t in rr}==allowed
        counts=Counter()
        choices=Counter()
        for rec in rr:
            t=tasks[key(rec)]
            actual={t['numbers'][j] for j in t['truth']}
            pred=rec[label if label!=model else 'mlp']
            available=set(t['numbers'])-set(guard[key(t)]['componentReasons'])
            assert actual==set(rec['truth']) and set(pred['choice'])<=available and len(available)==rec['options']
            numeric=all(c['name'].isdecimal() for c in t['candidates'])
            counts.update(numeric=int(numeric),numericHits=int(numeric)*pred['hit'],largeNumeric=int(numeric and len(available)>=8))
            novel=inputs(t) not in known
            assert rec['novel']==novel
            hit=int(bool(pred['covered'] and pred['choice'][0] in actual))
            if pred['covered']:choices[key(t)[:3]+(pred['choice'][0],)]+=1
            counts.update(n=1,hit=hit,top3=int(bool(actual.intersection(pred['choice']))),covered=pred['covered'],
                novel=int(novel),novelHit=hit*novel,over3=int(len(available)>3),over3hit=hit*(len(available)>3))
        counts['collisions']=sum(c-1 for c in choices.values())
        assert all(counts[k]==v for k,v in r['metrics'][label]['total'].items())
        entry[label]=dict(counts)
        totals[label].update(counts)
for k,t in totals.items():
    t['macro']=sum(a[k]['hit']/a[k]['n'] for a in results.values())/len(results)
    print(k,*[t[j] for j in ('hit','top3','covered','novelHit','novel','over3hit','over3','collisions')],round(100*t['macro'],2),t['numeric'],t['numericHits'],t['largeNumeric'])
data=dict(projects=results,total=totals)
path=root/'r21-hbus/audit.json'
if path.exists():assert data==load(path)
else:path.write_text(json.dumps(data,indent=1),'utf8')


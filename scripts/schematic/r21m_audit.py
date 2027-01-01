"""Independent membership, physical ownership, paired score and project-level review."""
import csv,hashlib,json,subprocess
from collections import Counter,defaultdict
from pathlib import Path
import r21m_ep as ep
root=Path('.cache')
out=root/'r21m'
a=out/'test'
def read(p):return json.loads(p.read_bytes())
def rows(p):return [json.loads(l) for l in p.read_bytes().splitlines()]
def sig(n):return tuple(sorted((e['part'],e['pin']) for e in n['endpoints']))
def key(t):return t['pcb'],tuple(t['origin']),t['target']
def sha(raw):return hashlib.sha256(raw).hexdigest()
f=read(out/'lock.json')
assert all(sha(Path(p).read_bytes())==h for p,h in f['hashes'].items())
archives=[p for p in root.glob('r21-blind*/blind.jsonl') if int(p.parent.name[9:])<901]+[root/f'r21-unit1/{split}.jsonl' for split in ('train','val')]
prior={sig(n) for p in archives for n in rows(p)}
known={n['sourceHash'] for p in archives for n in rows(p)}
past={rows(p)[0]['projectName'].split('/')[0].lower() for p in root.glob('r21-blind*-input/manifest.jsonl') if int(p.parent.name[9:-6])<901}
scores=defaultdict(Counter)
details=[]
models=['k','l','grouped','m']
def report(label,cases):
    for m in models:
        owners=defaultdict(list)
        for j,t in enumerate(cases):
            for pin in t[m]:owners[t['pcb'],t['target'],pin].append(j)
        stat=scores[label,m]
        stat['conflict']=sum(len(v)-1 for v in owners.values())
        for t in cases:
            actual=set(t['gold'])
            assigned={j for n in actual for j in owners[t['pcb'],t['target'],n]}
            stat.update(n=1,hit=int(t[m]==t['gold']),issued=int(bool(t[m])),multi=int(len(actual)>1),full=int(len(actual)>1 and t[m]==t['gold']),
                        fragments=int(len(actual)>1 and any(not actual<=set(cases[j][m]) for j in assigned)),
                        split=int(len(assigned)>1))
    for t in cases:
        details.append(dict(batch=label,pcb=t['pcb'],target=t['target'],origin=','.join(t['origin']),gold=','.join(t['gold']),**{m:','.join(t[m]) for m in models}))
for p in sorted((out/'history').glob('*-scores.json')):
    i=int(p.name.split('-')[0])
    old=read(root/'r21l'/('historical' if i<700 else 'batchA')/p.name)
    new=read(p)
    assert len(old)==len(new)
    assert all(key(x)==key(y) and x['gold']==y['gold'] and x['neural']==y['l'] and x['k']==y['k'] for x,y in zip(old,new))
    report(i,new)
assert len(details)==1157
sources=[]
for i,x in enumerate(f['projects'],901):
    assert x['slug'].split('/')[0].lower() not in past and not ep.deny.search(x['slug']+x['epros'][0])
    raw=subprocess.check_output(['git','--git-dir='+x['gitDir'],'show',x['commit']+':'+x['epros'][0]])
    assert sha(raw)==read(a/f'{i}-source.json')['source'] and sha(raw) not in known
    known.add(sha(raw))
    row=dict(index=i,project=x['slug'],commit=x['commit'],digest=sha(raw),result='excluded')
    sources.append(row)
    p=root/f'r21-blind{i}'
    before=prior.copy()
    if (p/'blind.jsonl').exists():
        nets=rows(p/'blind.jsonl')
        prior.update(map(sig,nets))
    assert not (a/f'{i}-score-error.txt').exists()
    if not (a/f'{i}-scores.json').exists():
        if (a/f'{i}-error.txt').exists():row['result']=(a/f'{i}-error.txt').read_text('utf8').splitlines()[-1][:140]
        elif not (p/'blind.jsonl').exists():row['result']='no qualified nets'
        elif not (root/f'r21-guard2{i}/blind.jsonl').exists():row['result']='tasks or guard rejected'
        else:row['result']='no new eligible task'
        continue
    assert all(n['sourceHash']==sha(raw) for n in nets)
    docs=ep.documents(raw)
    physical={}
    for (kind,uid),doc in docs.items():
        if kind!='PCB':continue
        refs=ep.attrs(doc)
        links=defaultdict(list)
        for k,v in doc['PAD_NET'].items():
            _,parent,n,_=json.loads(k)
            if not v['padNet']:continue
            links[v['padNet']].append(str(refs[parent].get('Designator'))+'.'+str(n))
        physical[uid]={tuple(sorted(v)) for v in links.values()}
    assert all(tuple(sorted(e['id'] for e in n['endpoints'])) in physical[n['pcbId']] for n in nets)
    unique={(n['pcbId'],tuple(e['id'] for e in n['endpoints'])) for n in nets if sig(n) not in before}
    tasks=rows(p/'tasks-blind.jsonl')
    guard=rows(root/f'r21-guard2{i}/blind.jsonl')
    valid={}
    for t,g in zip(tasks,guard,strict=True):
        assert key(t)==key(g) and not g['missing'] and not g['truthBlocked']
        available=set(t['numbers'])-set(g['componentReasons'])
        if key(t)[:2] in unique and len(available)>len(t['truth']):valid[key(t)]=(available,t)
    cases=read(a/f'{i}-scores.json')
    assert len(cases)==len(valid) and set(map(key,cases))==valid.keys()
    for t in cases:
        allowed,q=valid[key(t)]
        assert t['gold']==sorted(e.rpartition('.')[2] for e in t['origin'] if e.rpartition('.')[0]==t['target'])
        for m in models:assert all(n in allowed and not q['candidates'][q['numbers'].index(n)]['veto'] for n in t[m])
    report(i,cases)
    row['result']='scored'
    row['tasks']=len(cases)
    row['uniqueOrigins']=len({(t['pcb'],tuple(t['origin'])) for t in cases})
for label,lo,hi in [('historical',1,37),('j',501,526),('old35',601,601),('old776',701,799),('new',901,999)]:
    for m in models:
        records=[s for (i,k),s in scores.items() if type(i)==int and lo<=i<=hi and m==k]
        total=sum(records,Counter())
        total['macro']=sum(s['hit']/s['n'] for s in records)/len(records)
        scores[label,m]=total
        print(label,m,len(records),*[total[k] for k in 'n hit issued multi full fragments split conflict'.split()],round(total['macro'],4))
def save(file,data):
    with (out/file).open('w',encoding='utf-8-sig',newline='') as fp:
        w=csv.DictWriter(fp,fieldnames=list(dict.fromkeys(k for row in data for k in row)))
        w.writeheader();w.writerows(data)
save('sources.csv',sources)
save('cases.csv',details)
lost=rows_old=list(csv.DictReader((root/'r21k/lost13.csv').open(encoding='utf-8-sig')))
failed=[t for t in details if any((str(t['batch']),t['pcb'],t['origin'],t['target'])==(q['index'],q['pcb'],q['auditOrigin'],q['target']) for q in lost)]
assert len(failed)==13
save('lost13.csv',failed)
(out/'audit.json').write_text(json.dumps({str(i)+'-'+m:dict(stats) for (i,m),stats in scores.items()},indent=1))



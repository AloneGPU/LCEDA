"""Read-only replay from frozen task, guard and model files. No retraining."""
import csv, hashlib, json, re
from collections import Counter,defaultdict
from pathlib import Path
import r21j_train as train
import r21i_assign
from r21j_assign import allocate_grouped,contract_terminal_groups
r,h,b=train.run,train.h,train.b
root=Path('.cache')
d=root/'r21j'
import sys
audit_k='--t2k' in sys.argv
out=root/('r21k' if audit_k else 'r21j-crosscheck')
if audit_k:
    import r21k_logic as logic
    choice=json.loads((out/'cv.json').read_bytes())['selected']
out.mkdir(exist_ok=True)
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def read(p):return json.loads(p.read_bytes())
def sig(n):return tuple(sorted((e['part'],e['pin']) for e in n['endpoints']))
def key(t):return t['board'],t['pcb'],t['target'],tuple(t['origin'])
def get(p):return b.g.rows(p)
locks={}
for folder,offset in [('blind',500),('blind-batch2',520)]:
    loc=d/folder
    frozen=read(loc/'freeze.json')
    assert all(sha(k)==v for k,v in frozen['hashes'].items())
    for f in (loc/'results').glob('*.json'):
        a=read(f)
        assert a['freezeSha256']==sha(loc/'freeze.json')
        repo=frozen['projects'][a['idx']-1]
        assert a['meta']['projectName']==repo['repo'] and a['meta']['commit']==repo['commit']
        locks[offset+a['idx']]=a
assert len(locks)==6
cfg=read(d/'j07-models/t2j-config.json')
assert sha(cfg['modelPath'])==cfg['modelSha256']
params=read(d/'j04-cv-ablation.json')['selectedParams']
known={tuple(map(tuple,s)) for s in read(root/'r21-family1/signatures.json')}
prior={sig(n) for split in ('train','val') for n in get(root/f'r21-unit1/{split}.jsonl')}
old=set()
for p in (root/'r21-unit1/train.jsonl',root/'r21-unit1/val.jsonl'):
    old.update(n['sourceHash'] for n in get(p))
stats=defaultdict(Counter)
detail=[]
for i in [*range(1,29),423,*range(29,38),*range(501,508),*range(521,527)]:
    src=b.path(i)
    if not (src/'blind.jsonl').exists():continue
    nets=get(src/'blind.jsonl')
    duplicate={(n['pcbId'],tuple(e['id'] for e in n['endpoints'])) for n in nets if sig(n) in prior}
    prior.update(map(sig,nets))
    if i>=501:assert all(n['sourceHash'] not in old for n in nets)
    old.update(n['sourceHash'] for n in nets)
    if i not in (21,24,25,29,32,35,36) and i<501:continue
    meta=get(b.folder(i)/'manifest.jsonl')[0]
    assert sha(b.folder(i)/meta['fileName'])==meta['sourceHash'] and all(n['sourceHash']==meta['sourceHash'] for n in nets)
    assert not re.search('智慧交通|51.*最小|最小.*51',str(meta))
    b.v.src=src
    b.g.store=root/f'r21-guard2{i}'
    items=[t for t in b.g.dataset('blind')[0] if t.get('pcb') and (t['pcb'],tuple(t['origin'])) not in duplicate]
    if not items:assert i not in locks;continue
    h.prepare(items)
    def calc(file,fn,ts=items):return r.logits(read(root/file),ts,fn)
    a,w=read(b.fit/'selection.json')['selected']['weights']
    z=(calc('r21-transfer1/compact-members.json',b.x.compact)+calc('r21-transfer1/context-members.json',b.v.contextual))*(1-a)/2+a*calc('r21-gfit/intent-models.json',r.features)
    z=(1-w)*z+w*r.joint(items,z)
    mask=[h.numeric(t) and len(t['numbers'])>=8 for t in items]
    if any(mask):
        zz=calc('r21-hbus/numeric.json',h.features,[t for t,m in zip(items,mask) if m])
        off=j=0
        for t,m in zip(items,mask):
            l=len(t['numbers'])
            if m:z[off:off+l]=zz[j:j+l];j+=l
            off+=l
    blend=cfg['blendWeightT2jOnly']
    zonly=r.logits(read(Path(cfg['modelPath'])),items,train.j07_features)
    znew=z*(1-blend)+blend*zonly
    syms=defaultdict(list)
    for page in read(next(src.glob('epro*.json')))['pages']:
        for c in page['components']:syms[meta['boardId'],page['source']['pcb'],c['designator']].append(c)
    groups={k:contract_terminal_groups(v[0]) for k,v in syms.items() if len(v)==1}
    def rows(vec):
        start=0
        for t in items:
            end=start+len(t['numbers'])
            peers=set(map(r.classify,t['peers']))-{'gpio','other','num'}
            yield dict(scope=key(t)[:3],pins=t['numbers'],scores=list(vec[start:end]),roles=list(map(r.classify,t['candidates'])),peer=next(iter(peers)) if len(peers)==1 else None,blocked=[p['veto'] for p in t['candidates']])
            start=end
    def grouped(vec):
        rr=list(rows(vec))
        pred=allocate_grouped(rr,groups,**params)
        assert pred==allocate_grouped(rr[::-1],groups,**params)[::-1]
        return pred
    predictions=dict(t2i=[[v] if v else None for v in r21i_assign.allocate(list(rows(z)))],t2j_assign_only=grouped(z),t2j=grouped(znew))
    if audit_k:
        table=logic.parts(syms)
        mix=choice['blend']
        rr=list(rows(z*(1-mix)+mix*zonly))
        for row,t in zip(rr,items,strict=True):
            row['peers']=logic.peer_contract(row['scope'],t['origin'],table)
        for label,hyp in [('t2k',False),('hypothesis',True)]:
            predictions[label]=logic.solve(rr,groups,table,choice['temp'],hyp)
            assert predictions[label]==logic.solve(rr[::-1],groups,table,choice['temp'],hyp)[::-1]
    if i in locks:
        refs={key(x):x for x in locks[i]['records']}
        assert len(items)==len(refs)
    else:
        refs={key(x):x for x in read(root/f'r21-ires{i}/review.json')['records']}
        assert len(items)==len(refs)
    used=defaultdict(Counter)
    corpus='113' if i<=25 else '148' if i<=37 else '85'
    for j,t in enumerate(items):
        k=key(t)
        ref=refs[k]
        actual={t['numbers'][n] for n in t['truth']}
        assert actual==set(ref['truth'])
        novel=t['signature'] not in known
        if i in locks:assert novel==ref['novel']
        base=ref['mlp']['choice'][0] if i not in locks and ref['mlp']['covered'] else ''
        rec=dict(index=i,pcb=t['pcb'],project=meta['projectName'],target=k[2],auditOrigin=','.join(k[3]),actual=','.join(sorted(actual)),oldLost=int(base in actual and ref.get('proposed') not in actual),novel=int(novel))
        for name,values in predictions.items():
            selected=set(values[j] or [])
            if i in locks and name not in ('t2k','hypothesis'):assert selected==set(ref['predictions'][name] or [])
            elif name=='t2i':assert selected==({ref['proposed']} if ref['proposed'] else set())
            assert all(n in t['numbers'] and not t['candidates'][t['numbers'].index(n)]['veto'] for n in selected)
            rec[name]=','.join(sorted(selected))
            used[name].update(k[:3]+(n,) for n in selected)
            split=any(selected.intersection(g) and not set(g)<=selected for g in groups.get(k[:3],{}).values())
            for bucket in (corpus,'p'+str(i)):
                stats[bucket,name].update(n=1,hit=int(selected==actual),issued=int(bool(selected)),multi=int(len(actual)>1),multiHit=int(len(actual)>1 and selected==actual),split=int(split),lostRecovered=int(rec['oldLost'] and selected==actual),novel=int(novel),novelHit=int(novel and selected==actual),partial=int(bool(selected&actual) and selected!=actual))
        detail.append(rec)
    for name,c in used.items():
        for bucket in (corpus,'p'+str(i)):stats[bucket,name]['collisions']+=sum(c.values())-len(c)
assert len(detail)==346 and sum(x['oldLost'] for x in detail)==13
with (out/'replay.csv').open('w',encoding='utf-8-sig',newline='') as f:
    writer=csv.DictWriter(f,fieldnames=detail[0].keys());writer.writeheader();writer.writerows(detail)
(out/'audit.json').write_text(json.dumps({k+'-'+m:c for (k,m),c in stats.items()},indent=2))
for (k,m),c in stats.items():
    if not k.startswith('p'):print(k,m,*[c[x] for x in 'n hit issued multiHit split collisions lostRecovered novelHit novel partial'.split()])



# Post-scoring only: independent net membership from physical records, never a feature.
import zipfile,subprocess
checks=[]
for i in sorted({x['index'] for x in detail} if audit_k else locks):
    report=dict(meta=get(b.folder(i)/'manifest.jsonl')[0])
    with zipfile.ZipFile(b.folder(i)/report['meta']['fileName']) as z:
        for pcb in {q['pcb'] for q in detail if q['index']==i and ',' in q['actual']}:
            records=[json.loads(s) for s in z.read('PCB/'+pcb+'.epcb').splitlines() if s.strip()]
            parts=[q for q in detail if q['index']==i and q['pcb']==pcb]
            for q in parts:
                if ',' not in q['actual']:continue
                ref=q['target']
                uid,=[s[3] for s in records if s[0]=='ATTR' and s[7:9]==['Designator',ref]]
                pads={str(s[2]):s[3] for s in records if s[0]=='PAD_NET' and s[1]==uid}
                expected=set(q['actual'].split(','))
                net,={pads[n] for n in expected}
                assert net and expected=={n for n,v in pads.items() if v==net}
                owners=[p['actual'] for p in parts if p['target']==ref and expected.intersection(p['t2j'].split(','))]
                if audit_k:
                    for name in ('t2j','t2k','hypothesis'):
                        selected=[p for p in parts if p['target']==ref and expected.intersection(p[name].split(','))]
                        checks.append(dict(index=i,pcb=pcb,ref=ref,model=name,actual=sorted(expected),physicalNet=net,
                            proposed=q[name],assignedTo=[p['actual'] for p in selected],fragment=any(not expected.issubset(p[name].split(',')) for p in selected)))
                    continue
                checks.append(dict(index=i,pcb=pcb,ref=ref,actual=sorted(expected),physicalNet=net,selected=q['t2j'],assignedTo=owners))
if audit_k:
    for name in ('t2j','t2k','hypothesis'):
        sub=[x for x in checks if x['model']==name]
        assert len(sub)==15
        print(name,'groups, fragmented, split across requests',len(sub),sum(x['fragment'] for x in sub),sum(len(x['assignedTo'])>1 for x in sub))
else:print('actual multi groups, spread across different tasks',len(checks),sum(len(x['assignedTo'])>1 for x in checks))
(out/'physical.json').write_text(json.dumps(checks,indent=2))
contracts=list(csv.DictReader((d/'j06-contracts.csv').open(encoding='utf-8-sig')))
for repo in {t['sourceRepo'] for t in contracts}:
    subset=[t for t in contracts if t['sourceRepo']==repo]
    t=subset[0]
    raw=subprocess.check_output(['git','--git-dir=.cache/r21h-'+repo.split('/')[0]+'.git','show',t['commit']+':'+t['file']])
    assert all(hashlib.sha256(raw).hexdigest()==x['sourceSha256'] and x['signal'] in raw.decode('utf8','replace').splitlines()[int(x['line'])-1] for x in subset)
print('verified source lines',len(contracts))


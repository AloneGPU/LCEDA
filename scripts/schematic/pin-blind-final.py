"""Freeze before fetching project blobs. Only evaluate unseen external archives. No fitting."""
import sys,subprocess,json,hashlib,re
from pathlib import Path
from importlib import import_module
from collections import Counter
x=import_module('train-pin-transfer')
v,m,g=x.v,x.m,x.g
root=Path('.cache')
sources=[
 ('jskxl/Three-phase-inverter','8cf0097b763e2d97b86670c265eac13caf64dca9'),
 ('WeltStalin/RM-SP-LT8708-SuperCapacitor','806230e5cb4b2272d1fe7bbe970a2ae774acb33e'),
 ('yagami-light7/2025_TI_electronic_source_A','50db6345f79077ac8516624a8c4bfc5dc212eb39')]
paths_filter=['逆变器','V1.1','STM32G474RET6']
weights={'family':root/'r21-family1/family-members.json'}
for name in x.functions:weights[name]=root/f'r21-transfer1/{name}-members.json'
scripts=Path(__file__).parent
previous=v.load(root/'r21-family1/freeze.json')
assert all(m.sha(Path(f))==h for f,h in previous['hashes'].items())
lock=root/'r21-family1/freeze-final.json'
def freeze():
    files=[*weights.values(),root/'r21-family1/signatures.json',root/'r21-transfer1/selection.json',
           *[scripts/n for n in ['train-pin-v1.py','train-pin-v2.py','train-pin-grouped.py','train-pin-transfer.py','train-pin-family.py','pin-blind-final.py','build-pin-tasks.mjs','build-pin-guard.mjs','qualify-networks.mjs','extract-real-pages.mjs','archive-views.mjs','resolve-scopes.mjs','physical-index.mjs']],
           Path('src/lib/schematicPinGuard.ts'),Path('src/lib/topologyAnalyzer.ts')]
    for split in ('train','val'):files.append(v.src/(split+'.jsonl'))
    return dict(primary='family',baseline='selected',selection='all eligible nets with >=2 answer possibilities, count ties as abstentions; exclude identical prior patterns',sources=[list(s) for s in sources],hashes={str(f):m.sha(f) for f in files})
def git(repo,*args):
    return subprocess.check_output(['git','--git-dir='+str(root/('r21-'+repo.split('/')[0]+'.git')),*args])
def fetch(i):
    repo,commit=sources[i]
    assert git(repo,'rev-parse','HEAD').decode().strip()==commit
    assert git(repo,'remote','get-url','origin').decode().strip()=='https://github.com/'+repo
    paths=[p for p in git(repo,'ls-tree','-rz','--name-only',commit).decode().split('\0') if p.endswith('.epro') and paths_filter[i] in p]
    assert len(paths)==1 and not re.search('智慧交通|51.*最小',paths[0])
    buf=git(repo,'show',commit+':'+paths[0])
    sha=hashlib.sha256(buf).hexdigest()
    old=g.rows(root/'takeover-clean-final/manifest.jsonl')
    assert all(t['sourceHash']!=sha for t in old)
    path=root/('r21-blind'+str(i+5)+'-input')
    path.mkdir()
    file=path/(sha+'.epro')
    file.write_bytes(buf)
    meta=dict(boardId='epro_'+sha[:12],sourceHash=sha,familyId='external_'+repo.split('/')[0],
        fileName=file.name,projectName=repo,sourceKind='epro',split='blind',commit=commit,original=paths[0])
    (path/'manifest.jsonl').write_text(json.dumps(meta)+'\n','utf8')
    (path/'sources.json').write_text(json.dumps({'sources':[{'sourcePath':str(file)}]}),'utf8')
    print(repo,sha,len(buf))
def signature(net):
    return tuple(sorted((p['part'],p['pin']) for p in net['endpoints']))
def evaluate(i):
    old={signature(net) for s in ('train','val') for net in g.rows(v.src/(s+'.jsonl'))}
    v.src=root/('r21-blind'+str(i+5))
    manifest=g.rows(root/(v.src.name+'-input')/'manifest.jsonl')[0]
    assert manifest['commit']==sources[i][1] and manifest['projectName']==sources[i][0]
    assert m.sha(root/(v.src.name+'-input')/manifest['fileName'])==manifest['sourceHash']
    nets=g.rows(v.src/'blind.jsonl')
    assert all(n['sourceHash']==manifest['sourceHash'] and n['split']=='blind' for n in nets)
    duplicate={tuple(e['id'] for e in n['endpoints']) for n in nets if signature(n) in old}
    items,stats=g.dataset('blind')
    items=[t for t in items if tuple(t['origin']) not in duplicate]
    assert items,'No nontrivial new tasks'
    known={tuple(map(tuple,s)) for s in v.load(root/'r21-family1/signatures.json')}
    for t in items:t['novel']=t['signature'] not in known
    values={}
    for label,path in weights.items():
        m.features=x.compact if label=='family' else x.functions[label]
        members=v.load(path)
        values[label]=v.np.mean([m.predict_scores(a,items) for a in members],axis=0)
    values['selected']=sum(w*values[k] for w,k in zip(v.load(root/'r21-transfer1/selection.json')['selected']['weights'],x.functions))
    result={}
    for label,z in values.items():
        recs=[dict(r,pcb=t.get('pcb'),novel=t['novel'],fold=v.fold(t),options=len(t['numbers'])) for t,r in zip(items,m.evaluate(members[0],items,z),strict=True)]
        v.save(label+'-blind.json',recs)
        result[label]=x.metrics(recs)
    for method in ('freq','rules'):
        result[method]=x.metrics([dict(r,mlp=r[method]) for r in recs])
    v.save('blind-report.json',dict(source=manifest,stats=stats,excluded=len(duplicate),metrics=result,lock=m.sha(lock)))
    print({k:v['total'] for k,v in result.items()})
mode=sys.argv[4]
if mode=='freeze':
    with lock.open('x',encoding='utf8') as f:json.dump(freeze(),f,indent=1)
else:
    assert freeze()==v.load(lock)
    i=int(sys.argv[5])-1
    assert 0<=i<len(sources)
    if mode=='fetch':fetch(i)
    elif mode=='score':evaluate(i)
    else:raise ValueError(mode)

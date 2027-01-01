"""T2g independent evaluation. Commit list fixed before fetching any design files."""
from pathlib import Path
import subprocess,json,hashlib,re,sys,zipfile
import r21g as run
x,v,m,g,np=run.x,run.v,run.m,run.g,run.np
root=Path('.cache')
fit=root/'r21-gfit'
lock=fit/'freeze.json'
projects=[
 ('ego10-ai/flight-controller','7b56cfacceb23e225911b8ec210c57d0058133b7'),
 ('My-user04/Origin','dc35d5a83fb1831bef87c394507e656f7cc6cfd9'),
 ('vheathen/midal','436943cddb2c2d3b4707cc51ad5b2b2b6f67a94d'),
 ('DaveKnell/RP2350-test','4df05174ee49736884b0b2d1680eb653b8379d81'),
 ('tomorrozy/gesture-control-car','bcca6e7a971bc6cb73a041362dc2b5872da0d27e')]
def path(i):return root/('r21-blind'+str(i))
def folder(i):return Path(str(path(i))+'-input')
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def freeze():
    prior=v.load(root/'r21-family1/freeze.json')
    assert all(sha(Path(f))==h for f,h in prior['hashes'].items())
    files=[fit/'selection.json',fit/'intent-models.json',Path(__file__),Path(run.__file__),root/'r21-family1/freeze.json']
    return dict(projects=[list(p) for p in projects],primary='candidate',baseline='selected',
        conditions='Exact prior signatures excluded, no trivial tasks, ties abstain. Keep all eligible projects.',
        hashes={str(f):sha(f) for f in files})
def fetch(i):
    repo,commit=projects[i-11]
    def git(*args):
        return subprocess.check_output(['git','--git-dir='+str(root/('r21g-'+repo.split('/')[0]+'.git')),*args])
    assert git('remote','get-url','origin').decode().strip()=='https://github.com/'+repo
    assert git('rev-parse','HEAD').decode().strip()==commit
    paths=[p for p in git('ls-tree','-rz','--name-only',commit).decode().split('\0') if p.endswith('.epro')]
    assert len(paths)==1 and not re.search('智慧交通|51.*最小',paths[0])
    data=git('show',commit+':'+paths[0])
    digest=hashlib.sha256(data).hexdigest()
    assert not any(a['sourceHash']==digest for a in g.rows(root/'takeover-clean-final/manifest.jsonl'))
    assert all(g.rows(p)[0]['sourceHash']!=digest for p in root.glob('r21-blind*-input/manifest.jsonl'))
    folder(i).mkdir()
    f=folder(i)/(digest+'.epro')
    f.write_bytes(data)
    meta=dict(boardId='epro_'+digest[:12],sourceHash=digest,familyId='external_'+repo.split('/')[0],
        fileName=f.name,projectName=repo,sourceKind='epro',split='blind',commit=commit,original=paths[0])
    (folder(i)/'manifest.jsonl').write_text(json.dumps(meta)+'\n','utf8')
    (folder(i)/'sources.json').write_text(json.dumps({'sources':[{'sourcePath':str(f)}]}),'utf8')
    with zipfile.ZipFile(f) as z:
        assert sum(q.file_size for q in z.infolist())<200_000_000 and z.testzip() is None
        assert not any(re.search('智慧交通|51.*最小',n) for n in z.namelist())
    print(repo,digest[:12])
def sig(r):return tuple(sorted((e['part'],e['pin']) for e in r['endpoints']))
def score(i):
    old=[v.src/(s+'.jsonl') for s in ('train','val')]+[path(j)/'blind.jsonl' for j in range(1,i)]
    used={sig(n) for f in old if f.exists() for n in g.rows(f)}
    v.src=path(i)
    meta=g.rows(folder(i)/'manifest.jsonl')[0]
    assert (meta['projectName'],meta['commit'])==projects[i-11]
    assert sha(folder(i)/meta['fileName'])==meta['sourceHash']
    nets=g.rows(v.src/'blind.jsonl')
    assert all(n['sourceHash']==meta['sourceHash'] and n['split']=='blind' for n in nets)
    blocked={(n.get('pcbId'),tuple(e['id'] for e in n['endpoints'])) for n in nets if sig(n) in used}
    items,stats=g.dataset('blind')
    items=[t for t in items if (t.get('pcb'),tuple(t['origin'])) not in blocked]
    if not items:raise ValueError('no nontrivial new queries')
    known={tuple(map(tuple,s)) for s in v.load(root/'r21-family1/signatures.json')}
    for t in items:t['novel']=t['signature'] not in known
    scores={}
    for tag,fn in [('intent',run.features),('compact',x.compact),('context',v.contextual),('family',x.compact)]:
        src={'intent':fit/'intent-models.json','family':root/'r21-family1/family-members.json'}.get(tag,root/'r21-transfer1'/(tag+'-members.json'))
        mods=v.load(src)
        scores[tag]=run.logits(mods,items,fn)
    scores['selected']=(scores['compact']+scores['context'])/2
    a,b=v.load(fit/'selection.json')['selected']['weights']
    z=(1-a)*scores['selected']+a*scores['intent']
    scores['candidate']=(1-b)*z+b*run.joint(items,z)
    out={}
    for k,s in scores.items():
        rr=run.measure(items,s,mods[0])
        out[k]=dict(**x.metrics(rr),collisions=run.collisions(rr))
        v.save(k+'.json',rr)
    for k in ['freq','rules']:
        out[k]=x.metrics([dict(r,mlp=r[k]) for r in rr])
    v.save('results.json',dict(meta=meta,stats=stats,excluded=len(blocked),lock=sha(lock),metrics=out))
    print(meta['projectName'],len(items),{k:r['total']['hit'] for k,r in out.items()})
if __name__=='__main__':
    action=sys.argv[4]
    if action=='freeze':
        with lock.open('x',encoding='utf8') as f:json.dump(freeze(),f,indent=1)
    else:
        assert freeze()==v.load(lock)
        i=int(sys.argv[5])
        assert 11<=i<=15
        if action=='fetch':fetch(i)
        elif action=='score':score(i)
        else:raise ValueError(action)

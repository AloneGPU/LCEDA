"""R21 T2i. Run from repository root. The mapping derivatives are never blind tests."""
import sys,json,subprocess,hashlib,zipfile,re
from pathlib import Path
from collections import Counter
import r21h_blind as b
from r21i_assign import allocate
from r21i_map import pipeline
root=b.root
sha=b.sha
out=root/'r21i'
out.mkdir(exist_ok=True)
lock=out/'freeze.json'
def put(p,data):
    with p.open('x',encoding='utf8') as f:json.dump(data,f,indent=1,ensure_ascii=False)
def manifest():
    entries=[]
    for name in ['AtomicBool','Fukochann','libc0607','MinghaoStark','mithro','NANchenp','PricoEye','ReikiC','youcandoitwtt']:
        def git(*args):return subprocess.check_output(['git','--git-dir=.cache/r21i-'+name+'.git',*args]).decode().strip()
        url=git('remote','get-url','origin')
        assert url.startswith('https://github.com/'+name+'/')
        commit=git('rev-parse','HEAD')
        paths=[p for p in git('ls-tree','-rz','--name-only',commit).split('\0') if p.endswith('.epro') and (name!='NANchenp' or '三相逆变器' in p)]
        assert len(paths)==1 and not re.search('智慧交通|51.*最小|最小.*51',paths[0])
        entries.append(dict(repo=url[19:],commit=commit,path=paths[0]))
    assert b.freeze()==b.v.load(b.lock)
    files=[Path(__file__),Path(__file__).with_name('r21i_assign.py'),Path(__file__).with_name('r21i_map.py'),b.lock,root/'r21i-mapping400.json']
    return dict(projects=entries,hashes={str(f):sha(f) for f in files})
def fetch(i,project):
    repo=project['repo']
    data=subprocess.check_output(['git','--git-dir=.cache/r21i-'+repo.split('/')[0]+'.git','show',project['commit']+':'+project['path']])
    digest=hashlib.sha256(data).hexdigest()
    assert not any(t['sourceHash']==digest for t in b.g.rows(root/'takeover-clean-final/manifest.jsonl'))
    for p in root.glob('r21-blind*-input/manifest.jsonl'):
        t=b.g.rows(p)[0]
        assert digest!=t['sourceHash'] and repo!=t['projectName']
    d=b.folder(i)
    d.mkdir()
    f=d/(digest+'.epro')
    f.write_bytes(data)
    with zipfile.ZipFile(f) as z:
        assert sum(t.file_size for t in z.infolist())<200_000_000 and not any(re.search('智慧交通|51.*最小|最小.*51',n) for n in z.namelist())
        assert z.testzip() is None
    meta=dict(boardId='epro_'+digest[:12],sourceHash=digest,familyId='external_'+repo.split('/')[0],fileName=f.name,projectName=repo,sourceKind='epro',split='blind',commit=project['commit'],original=project['path'])
    (d/'manifest.jsonl').write_text(json.dumps(meta)+'\n')
    put(d/'sources.json',dict(sources=[dict(sourcePath=str(f))]))
    print(i,repo,pipeline(i),flush=True)
def score(i):
    previous=[b.v.src/(s+'.jsonl') for s in ['train','val']]+[b.path(j)/'blind.jsonl' for j in range(1,i)]
    if i>=29:previous.append(b.path(423)/'blind.jsonl')
    seen={b.sig(n) for f in previous if f.exists() for n in b.g.rows(f)}
    b.v.src=b.path(i)
    meta=b.g.rows(b.folder(i)/'manifest.jsonl')[0]
    assert sha(b.folder(i)/meta['fileName'])==meta['sourceHash']
    nets=b.g.rows(b.v.src/'blind.jsonl')
    assert all(n['sourceHash']==meta['sourceHash'] for n in nets)
    blocked={(n.get('pcbId'),tuple(e['id'] for e in n['endpoints'])) for n in nets if b.sig(n) in seen}
    items,_=b.g.dataset('blind')
    items=[t for t in items if (t.get('pcb'),tuple(t['origin'])) not in blocked]
    if not items:
        print(i,'no new eligible queries')
        return
    b.h.prepare(items)
    known={tuple(map(tuple,s)) for s in b.v.load(root/'r21-family1/signatures.json')}
    for t in items:t['novel']=t['signature'] not in known
    def logits(file,fn,ts=items):return b.run.logits(b.v.load(file),ts,fn)
    z=sum(logits(root/'r21-transfer1'/(tag+'-members.json'),fn) for tag,fn in [('compact',b.x.compact),('context',b.v.contextual)])/2
    a,w=b.v.load(b.fit/'selection.json')['selected']['weights']
    z=(1-a)*z+a*logits(b.fit/'intent-models.json',b.run.features)
    z=(1-w)*z+w*b.run.joint(items,z)
    use=lambda t:b.h.numeric(t) and len(t['numbers'])>=8
    nums=[t for t in items if use(t)]
    if nums:
        assert b.v.load(b.hfit/'selection.json')['chosen']['joint']==0
        hs=logits(b.hfit/'numeric.json',b.h.features,nums)
    rows=[]
    start=pos=0
    for t in items:
        n=len(t['numbers'])
        if use(t):
            z[start:start+n]=hs[pos:pos+n]
            pos+=n
        peers={b.run.classify(p) for p in t['peers']}-{'other','num','gpio'}
        rows.append(dict(scope=b.g.key(t)[:3],pins=t['numbers'],roles=list(map(b.run.classify,t['candidates'])),peer=next(iter(peers)) if len(peers)==1 else None,
            scores=z[start:start+n],blocked=[p['veto'] for p in t['candidates']]))
        start+=n
    assert start==len(z)
    choices=allocate(rows)
    assert choices==allocate(rows[::-1])[::-1]
    raw=b.run.measure(items,z,b.v.load(b.hfit/'numeric.json')[0])
    if i<29:
        prev=b.v.load(root/f'r21-hscore{i}/candidate.json')
        assert [r['mlp'] for r in raw]==[r['mlp'] for r in prev]
    counts=Counter()
    used=[]
    for t,r,pin in zip(items,raw,choices,strict=True):
        if pin is not None:
            k=b.g.key(t)[:3]+(pin,)
            assert k not in used and not t['candidates'][t['numbers'].index(pin)]['veto']
            used.append(k)
        r['proposed']=pin
        counts.update(n=1,base=r['mlp']['hit'],hit=int(pin in r['truth']),before=r['mlp']['covered'],after=int(pin is not None),
            novel=int(t['novel']),oldNovel=int(t['novel'] and r['mlp']['hit']),newNovel=int(t['novel'] and pin in r['truth']),numeric=int(b.h.numeric(t)),multi=int(len(r['truth'])>1))
    counts.update(conflicts=b.run.collisions(raw),remaining=len(used)-len(set(used)))
    b.v.save('review.json',dict(meta=meta,counts=counts,records=raw,freeze=sha(lock) if i>=29 else None))
    print(i,dict(counts))
if __name__=='__main__':
    action=sys.argv[4]
    if action=='freeze':put(lock,manifest())
    elif action=='fetch':
        assert manifest()==b.v.load(lock)
        for i,p in enumerate(manifest()['projects'],29):
            if not b.folder(i).exists():fetch(i,p)
    else:
        i=int(action)
        assert i in (21,24,25) or 29<=i<=37
        assert b.g.guard=='r21-guard2'+str(i)
        if i>=29:
            assert manifest()==b.v.load(lock)
            entry=manifest()['projects'][i-29]
            meta=b.g.rows(b.folder(i)/'manifest.jsonl')[0]
            assert (entry['repo'],entry['commit'])==(meta['projectName'],meta['commit'])
        score(i)



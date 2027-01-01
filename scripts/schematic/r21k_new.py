"""New EPRO2 direct-only blind cohort. Score once; log exclusions."""
import json,subprocess,hashlib,csv,re,sys,traceback
from pathlib import Path
from collections import defaultdict,Counter
import r21k_epro2 as ep
from r21k_logic import parts,peer_contract,solve
import r21j_train as jt
b,h,r=jt.b,jt.h,jt.run
root=ep.root
out=ep.out/'fresh'
out.mkdir(exist_ok=True)
def read(p):return json.loads(p.read_bytes())
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def put(p,v):
    with p.open('x',encoding='utf8') as f:json.dump(v,f,indent=2)
def freeze():
    selected={'gridinwork/STM32-3-Axis-Gimbal-Controller-DRV8311-SimpleFOC','TexhFexLabs/HydroNodeStation','PrashantHalai-212/STM32-FLIGHT-CONTROLLER','evenwhite0406/ESP32-Bionic-Butterfly','HiggsQi/agentpad-s3-hardware','codi668/esp32-h2-zigbee-board','robinphilip957-pixel/Flight-Computer-2025'}
    projects=[x for x in read(root/'r21j/j08-metadata-scan.json')['results'] if x['slug'] in selected]
    assert len(projects)==len(selected)
    for x in projects:
        assert x['epros'][0].endswith('.epro2') and not ep.deny.search(x['slug']+x['epros'][0])
    files=[Path(__file__),Path(ep.__file__),Path(__file__).with_name('r21k_logic.py'),ep.out/'cv.json',root/'r21j/blind-batch2/freeze.json']
    files.extend(Path(__file__).with_name(p) for p in ('build-pin-guard.mjs','build-pin-tasks.mjs','r21j_assign.py','r21j_train.py','r21h_shared.py'))
    for k,v in read(root/'r21j/blind-batch2/freeze.json')['hashes'].items():assert sha(Path(k))==v
    return dict(projects=projects,hashes={str(p):sha(p) for p in files},criteria='first listed archive only; direct geometry, unique identity and entire physical net; no tuning')
def build(x,i,old):
    def git(*args):return subprocess.check_output(['git','--git-dir='+x['gitDir'],*args])
    assert git('rev-parse','HEAD').decode().strip()==x['commit']
    raw=git('show',x['commit']+':'+x['epros'][0])
    digest=hashlib.sha256(raw).hexdigest()
    assert digest not in old
    old.add(digest)
    put(out/f'{i}-source.json',dict(hash=digest,slug=x['slug'],path=x['epros'][0],commit=x['commit']))
    result={}
    summary=ep.extract(raw,result)
    put(out/f'{i}-geometry.json',summary)
    assert summary['direct']==summary['consistent']
    pcb=result['pcb']
    bid='epro_'+digest[:12]
    family='external_'+x['slug'].split('/')[0]
    src=root/f'r21-blind{i}'
    inp=root/f'r21-blind{i}-input'
    src.mkdir();inp.mkdir()
    meta=dict(boardId=bid,familyId=family,sourceHash=digest,sourceKind='epro2',projectName=x['slug'],commit=x['commit'],fileName=digest+'.epro2',split='blind')
    (inp/meta['fileName']).write_bytes(raw)
    (inp/'manifest.jsonl').write_text(json.dumps(meta)+'\n')
    inventory=result['inventory']
    pins=[]
    bypage=defaultdict(set)
    for p in result['bound']:
        bypage[p['page']].add(p['ref'])
        pins.append(dict(pcbId=pcb,id=p['ref']+'.'+p['num'],page=p['page'],wireGroup=p['cluster']))
    pages=[dict(source=dict(**meta,pcb=pcb,page=page),components=[inventory[k] for k in sorted(refs)]) for page,refs in bypage.items()]
    put(src/(bid+'.json'),dict(pages=pages,pins=pins))
    nets=[]
    for g in result['valid']:
        ends=[]
        for p in g:
            c=inventory[p['ref']]
            if not re.fullmatch(r'C[0-9]+',c['lcscPart'] or '') or not p['name']:break
            ends.append(dict(id=p['ref']+'.'+p['num'],page=p['page'],part=c['lcscPart'],symbol=c['symbol'],unit=c['part'],pin=p['num'],name=p['name']))
        else:nets.append(dict(boardId=bid,pcbId=pcb,family=family,split='blind',sourceHash=digest,endpoints=ends))
    if not nets:return 'no complete direct net with catalog IDs'
    (src/'blind.jsonl').write_text(''.join(json.dumps(n)+'\n' for n in nets))
    for action,args in [('build-pin-tasks',[src.name]),('build-pin-guard',[f'r21-guard2{i}',src.name])]:
        with (out/f'{i}-{action}.log').open('x') as log:
            if subprocess.run(['node','--import','tsx',f'scripts/schematic/{action}.mjs',*args],stdout=log,stderr=log).returncode:return action
    return 'ready'
def score(i,prior):
    b.v.src=root/f'r21-blind{i}'
    b.g.store=root/f'r21-guard2{i}'
    if not (b.g.store/'blind.jsonl').exists():return None
    items=b.g.dataset('blind')[0]
    blocked={tuple(e['id'] for e in n['endpoints']) for n in b.g.rows(b.v.src/'blind.jsonl') if sig(n) in prior}
    items=[t for t in items if tuple(t['origin']) not in blocked]
    if not items:return None
    h.prepare(items)
    def calc(file,fn,ts=items):return r.logits(read(root/file),ts,fn)
    a,w=read(b.fit/'selection.json')['selected']['weights']
    z=(calc('r21-transfer1/compact-members.json',b.x.compact)+calc('r21-transfer1/context-members.json',b.v.contextual))*(1-a)/2+a*calc('r21-gfit/intent-models.json',r.features)
    z=(1-w)*z+w*r.joint(items,z)
    mask=[h.numeric(t) and len(t['numbers'])>=8 for t in items]
    if any(mask):
        z[b.np.repeat(mask,[len(t['numbers']) for t in items])]=calc('r21-hbus/numeric.json',h.features,[t for t,m in zip(items,mask) if m])
    j=calc('r21j/j07-models/t2j-contract-members.json',jt.j07_features)
    cfg=read(ep.out/'cv.json')['selected']
    syms=defaultdict(list)
    for page in read(next(b.v.src.glob('epro*.json')))['pages']:
        for c in page['components']:syms[page['source']['boardId'],page['source']['pcb'],c['designator']].append(c)
    groups={k:jt.contract_terminal_groups(v[0]) for k,v in syms.items() if len(v)==1}
    tab=parts(syms)
    stats={}
    cases=[dict(origin=t['origin'],target=t['target'],gold=sorted(t['numbers'][a] for a in t['truth'])) for t in items]
    for label,weight in [('j',.5),('k',cfg['blend'])]:
        rr=jt.make_rows(items,z*(1-weight)+j*weight)
        for row in rr:
            row.pop('truth')
            row['peers']=peer_contract(row['scope'],row.pop('origin'),tab)
        def predict(rows):
            return solve(rows,groups,tab,cfg['temp']) if label=='k' else jt.allocate_grouped(rows,groups,topk=0)
        choices=predict(rr)
        assert choices==predict(rr[::-1])[::-1]
        counts=Counter()
        for case,ch in zip(cases,choices,strict=True):
            case[label]=sorted(ch or [])
            counts.update(n=1,issued=int(bool(ch)),hit=int(case['gold']==case[label]),multi=int(len(case['gold'])>1))
        stats[label]=counts
    put(out/f'{i}-scores.json',cases)
    return stats
def sig(n):return tuple(sorted((e['part'],e['pin']) for e in n['endpoints']))
if __name__=='__main__':
    f=freeze()
    if sys.argv[1]=='freeze':put(out/'freeze.json',f);sys.exit()
    assert f==read(out/'freeze.json')
    inputs=[root/f'r21-unit1/{s}.jsonl' for s in ('train','val')]+[p for p in root.glob('r21-blind*/blind.jsonl') if int(p.parent.name[9:])<600]
    prior={sig(n) for p in inputs for n in b.g.rows(p)}
    old={n['sourceHash'] for p in inputs for n in b.g.rows(p)}
    old.update(t['sourceHash'] for t in b.g.rows(root/'takeover-clean-final/manifest.jsonl'))
    for i,x in enumerate(f['projects'],601):
        try:
            status=build(x,i,old)
            result=score(i,prior) if status=='ready' else None
            print(i,status,result,flush=True)
        except Exception:
            (out/f'{i}-error.txt').write_text(traceback.format_exc())
            print(i,'excluded; see log',flush=True)
        p=root/f'r21-blind{i}/blind.jsonl'
        if p.exists():prior.update(map(sig,b.g.rows(p)))


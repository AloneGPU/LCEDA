"""Offline frozen comparison and new EPRO2 batches; never reuse a batch."""
import hashlib,json,re,sys,subprocess,traceback
from collections import defaultdict,Counter
from pathlib import Path
import r21l_model as l
import r21l_ep as ep
from r21k_logic import parts,peer_contract,solve
b,h,r,jt=l.b,l.h,l.r,l.k.jt
root=Path('.cache')
base=l.base
out=base/sys.argv[1]
out.mkdir(exist_ok=True)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def read(p):return json.loads(p.read_bytes())
def put(p,data):
    with p.open('x',encoding='utf8') as f:json.dump(data,f,indent=1)
def sig(n):return tuple(sorted((e['part'],e['pin']) for e in n['endpoints']))
def load_tasks(i,x,digest,boards):
    tag=f'r21-blind{i}'
    src=root/tag
    inp=root/(tag+'-input')
    pages=[]; pins=[]; nets=[]; summaries=[]
    bid='epro_'+digest[:12]
    family='external_'+x['slug'].split('/')[0]
    meta=dict(boardId=bid,familyId=family,sourceHash=digest,sourceKind='epro2',projectName=x['slug'],commit=x['commit'],fileName=digest+'.epro2',split='blind')
    for a in boards:
        pcb=a['pcb']
        summaries.append({k:v for k,v in a.items() if type(v) in (str,int)})
        if a['direct']!=a['consistent']:continue
        inv=a['inventory']
        by=defaultdict(set)
        for p in a['bound']:
            by[p['page']].add(p['ref'])
            pins.append(dict(pcbId=pcb,id=p['ref']+'.'+p['num'],page=p['page'],wireGroup=p['cluster']))
        for pg,refs in by.items():pages.append(dict(source=dict(**meta,pcb=pcb,page=pg),components=[inv[k] for k in sorted(refs)]))
        for group in a['valid']:
            ends=[]
            for p in group:
                c=inv[p['ref']]
                if not c.get('uid') or not re.fullmatch('C[0-9]+',c['lcscPart'] or '') or not p['name']:break
                ends.append(dict(id=p['ref']+'.'+p['num'],page=p['page'],part=c['lcscPart'],symbol=c['symbol'],unit=c['part'],pin=p['num'],name=p['name']))
            else:nets.append(dict(boardId=bid,pcbId=pcb,family=family,split='blind',sourceHash=digest,endpoints=ends))
    put(out/f'{i}-geometry.json',summaries)
    if not nets:return 'no eligible network'
    src.mkdir();inp.mkdir()
    (inp/'manifest.jsonl').write_text(json.dumps(meta)+'\n')
    put(src/(bid+'.json'),dict(pages=pages,pins=pins))
    (src/'blind.jsonl').write_text(''.join(json.dumps(n)+'\n' for n in nets))
    for action,args in [('build-pin-tasks',[tag]),('build-pin-guard',[f'r21-guard2{i}',tag])]:
        with (out/f'{i}-{action}.log').open('x') as log:
            if subprocess.run(['node','--import','tsx',f'scripts/schematic/{action}.mjs',*args],stdout=log,stderr=log).returncode:return action
    return 'ready'
def score(i,prior):
    b.v.src=root/f'r21-blind{i}'
    b.g.store=root/f'r21-guard2{i}'
    blocked={(n.get('pcbId'),tuple(e['id'] for e in n['endpoints'])) for n in b.g.rows(b.v.src/'blind.jsonl') if sig(n) in prior}
    items=[t for t in b.g.dataset('blind')[0] if (t['pcb'],tuple(t['origin'])) not in blocked]
    if not items:return {}
    h.prepare(items)
    def calc(file,fn,ts=items):return r.logits(read(root/file),ts,fn)
    a,w=read(b.fit/'selection.json')['selected']['weights']
    z=(calc('r21-transfer1/compact-members.json',b.x.compact)+calc('r21-transfer1/context-members.json',b.v.contextual))*(1-a)/2+a*calc('r21-gfit/intent-models.json',r.features)
    z=(1-w)*z+w*r.joint(items,z)
    mask=[h.numeric(t) and len(t['numbers'])>=8 for t in items]
    if any(mask):z[b.np.repeat(mask,[len(t['numbers']) for t in items])]=calc('r21-hbus/numeric.json',h.features,[t for t,m in zip(items,mask) if m])
    syms=l.symbols(b.v.src.glob('epro*.json'))
    groups={k:jt.contract_terminal_groups(v[0]) for k,v in syms.items() if len(v)==1}
    tab=parts(syms)
    rr=jt.make_rows(items,z)
    for row in rr:
        row.pop('truth')
        row['peers']=peer_contract(row['scope'],row.pop('origin'),tab)
    l.augment(items,syms)
    znew=calc('r21l/models.json',l.features)
    methods={'k':solve(rr,groups,tab,2),'logic':l.constrained(items,z,groups,syms,2),'neural':l.constrained(items,znew,groups,syms,read(base/'cv.json')['temp'])}
    cases=[]
    for j,t in enumerate(items):
        cases.append(dict(pcb=t['pcb'],target=t['target'],origin=t['origin'],gold=sorted(t['numbers'][n] for n in t['truth']),**{m:sorted(v[j] or []) for m,v in methods.items()}))
    put(out/f'{i}-scores.json',cases)
    return {m:[len(cases),sum(c[m]==c['gold'] for c in cases),sum(bool(c[m]) for c in cases)] for m in methods}
def prepare():
    files=[Path(__file__),Path(ep.__file__),Path(l.__file__),base/'cv.json',base/'models.json',base/(out.name+'.json')]
    files.extend(Path(__file__).with_name(n) for n in ('r21k_logic.py','r21k_fit.py','r21j_assign.py','r21j_train.py','r21h_shared.py','build-pin-tasks.mjs','build-pin-guard.mjs'))
    for k,v in read(root/'r21j/blind-batch2/freeze.json')['hashes'].items():assert sha(Path(k))==v
    assert read(base/'cv.json')['sha']==sha(base/'models.json')
    projects=read(files[5])
    assert len({x['slug'].split('/')[0].lower() for x in projects})==len(projects)
    return dict(hashes={str(p):sha(p) for p in files},projects=projects,protocol='full-set exact, abstentions included, first listed file, complete physical groups, T2k vs logic vs neural')
def grab(x,i):
    def git(*args):return subprocess.check_output(['git','--git-dir='+x['gitDir'],*args],timeout=90)
    assert git('rev-parse','HEAD').decode().strip()==x['commit']
    assert git('remote','get-url','origin').decode().strip()=='https://github.com/'+x['slug']
    assert not ep.deny.search(x['slug']+x['epros'][0])
    raw=git('show',x['commit']+':'+x['epros'][0])
    digest=hashlib.sha256(raw).hexdigest()
    assert digest not in old
    put(out/f'{i}-source.json',dict(source=digest,project=x['slug']))
    status=load_tasks(i,x,digest,ep.extract_all(raw))
    if status=='ready':(root/f'r21-blind{i}-input'/(digest+'.epro2')).write_bytes(raw)
    return status
if __name__=='__main__':
    start=int(sys.argv[2])
    if sys.argv[3]=='freeze':
        put(out/'freeze.json',dict(start=start,**prepare()));sys.exit()
    prior={sig(n) for split in ('train','val') for n in b.g.rows(root/f'r21-unit1/{split}.jsonl')}
    old={n['sourceHash'] for n in b.g.rows(root/'takeover-clean-final/manifest.jsonl')}
    def remember(i):
        file=root/f'r21-blind{i}/blind.jsonl'
        if file.exists():
            rows=b.g.rows(file)
            prior.update(map(sig,rows));old.update(n['sourceHash'] for n in rows)
    if sys.argv[3]=='regress':
        for i in [*range(1,29),423,*range(29,38),*range(501,508),*range(521,527),601]:
            if i in (21,24,25,29,32,35,36,505,507,522,524,525,526,601):print(i,score(i,prior))
            remember(i)
        sys.exit()
    cfg=read(out/'freeze.json')
    assert cfg==dict(start=start,**prepare())
    for i in range(1,start):remember(i)
    for i,x in enumerate(cfg['projects'],start):
        try:
            status=grab(x,i)
            print(i,status,score(i,prior) if status=='ready' else '',flush=True)
        except Exception:
            (out/f'{i}-error.txt').write_text(traceback.format_exc(),'utf8')
            print(i,'excluded',flush=True)
        remember(i)


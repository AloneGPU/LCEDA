"""Offline frozen comparison and new EPRO2 batches; never reuse a batch."""
import hashlib,json,re,sys,subprocess,traceback
from collections import defaultdict,Counter
from pathlib import Path
import r21l_model as l
import r21m_ep as ep
from r21k_logic import parts,peer_contract,solve
b,h,r,jt=l.b,l.h,l.r,l.k.jt
root=Path('.cache')
base=Path('.cache/r21m')
out=base/'train'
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
def grab(x,i):
    def git(*args):return subprocess.check_output(['git','--git-dir='+x['gitDir'],*args],timeout=90)
    assert git('rev-parse','HEAD').decode().strip()==x['commit']
    assert git('remote','get-url','origin').decode().strip()=='https://github.com/'+x['slug']
    assert not ep.deny.search(x['slug']+x['epros'][0])
    raw=git('show',x['commit']+':'+x['epros'][0])
    digest=hashlib.sha256(raw).hexdigest()
    assert digest not in old
    old.add(digest)
    put(out/f'{i}-source.json',dict(source=digest,project=x['slug']))
    status=load_tasks(i,x,digest,ep.extract_all(raw))
    if status=='ready':(root/f'r21-blind{i}-input'/(digest+'.epro2')).write_bytes(raw)
    return status

def ingest(mode):
    global old,out
    out=base/mode
    out.mkdir(exist_ok=True)
    start={'train':801,'test':901}[mode]
    old={n['sourceHash'] for n in b.g.rows(root/'takeover-clean-final/manifest.jsonl')}
    previous=[b.g.rows(p)[0] for p in root.glob('r21-blind*-input/manifest.jsonl') if int(p.parent.name[9:-6])<start]
    past={x['projectName'].lower().split('/')[0] for x in previous}
    old.update(x['sourceHash'] for x in previous)
    states={}
    for i,x in enumerate(read(base/(mode+'.json')),start):
        try:
            owner=x['slug'].lower().split('/')[0]
            assert owner not in past
            past.add(owner)
            states[i]=grab(x,i)
        except Exception:
            (out/f'{i}-error.txt').write_text(traceback.format_exc(),'utf8')
            states[i]='error'
    put(out/'states.json',states)
    print(mode,Counter(states.values()))
if __name__=='__main__':ingest('train')

"""Read-only source audit; derived EPRO views are for regression only."""
import json,zipfile,hashlib,collections,subprocess
from pathlib import Path
root=Path('.cache')
def pipeline(i):
    tag='r21-blind'+str(i)
    for step,args in [('extract-real-pages',[tag]),('qualify-networks',[tag,'blind','blind','units']),('build-pin-tasks',[tag]),('build-pin-guard',['r21-guard2'+str(i),tag])]:
        log=root/(tag+'-'+step+'.log')
        with log.open('xb') as f:
            p=subprocess.run(['node','--import','tsx','scripts/schematic/'+step+'.mjs',*args],stdout=f,stderr=f)
        if p.returncode:return step
    return 'ready'
def read(z,k):return [json.loads(l) for l in z.read(k).splitlines() if l.strip()]
def encode(rs):return ('\n'.join(json.dumps(t,ensure_ascii=False,separators=(',',':')) for t in rs)+'\n').encode()
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def convert(i,idx):
    src=root/f'r21-blind{i}-input'
    meta=json.loads((src/'manifest.jsonl').read_bytes())
    p=src/meta['fileName']
    assert sha(p)==meta['sourceHash']
    z=zipfile.ZipFile(p)
    boards=[n for n in z.namelist() if n.endswith('.epcb')]
    pages=[n for n in z.namelist() if n.endswith('.esch')]
    result=dict(parent=sha(p),pages=len(pages),pcbs=len(boards),aliases=[],graphics=collections.Counter())
    if not boards or not pages:return dict(result,status='missing PCB' if not boards else 'missing schematic')
    assert len(boards)==1
    pcb=boards[0]
    r=read(z,pcb)
    attrs=collections.defaultdict(dict)
    for t in r:
        if t[0]=='ATTR':attrs[t[3]][t[7]]=t
    objs={t[1]:t[7].get('Unique ID') for t in r if t[0]=='COMPONENT'}
    def get(k,s):return attrs[k][s][8] if s in attrs[k] else None
    refs=collections.Counter(get(k,'Designator') for k in objs)
    dupe={ref for ref,n in refs.items() if ref and n>1}
    change={}
    mapped={}
    for k,uid in objs.items():
        ref=get(k,'Designator')
        if ref not in dupe:continue
        assert uid and list(objs.values()).count(uid)==1
        alias=ref+'__'+uid.replace('$','dollar')
        assert alias not in refs and alias not in mapped.values()
        mapped[ref,uid]=alias
        attrs[k]['Designator'][8]=alias
        result['aliases'].append([ref,uid,alias])
    for page in pages:
        rs=read(z,page)
        uids={t[2]:t[4] for t in rs if t[0]=='ATTR' and t[3]=='Unique ID'}
        for t in rs:
            if t[0]=='ATTR' and t[3]=='Designator' and t[4] in dupe:
                t[4]=mapped.get((t[4],uids[t[2]]),t[4])
        if dupe:change[page]=encode(rs)
    cache={}
    out=[]
    for t in r:
        if t[0]=='PAD_NET' and not t[2] and not t[3]:
            fp=get(t[1],'Footprint')
            name=f'FOOTPRINT/{fp}.efoo'
            if name in z.namelist():
                if fp not in cache:
                    kinds=collections.defaultdict(list)
                    for a in read(z,name):
                        if len(a)>1 and isinstance(a[1],str):kinds[a[1]].append(a[0])
                    cache[fp]=kinds
                kinds=cache[fp][t[4]]
                if len(kinds)==1 and kinds[0] in ('FILL','POLY','STRING','ARC','LINE','REGION','CIRCLE','RECT'):
                    result['graphics'][kinds[0]]+=1
                    continue
        out.append(t)
    # Only transfer aliases already proven by singleBoardPads (UID, device, footprint and pin set).
    preview=root/f'r21-blind{300+i}'
    if idx!=300+i:
        a=json.loads(next(preview.glob('epro*.json')).read_bytes())
        assert a['pages'][0]['source']['sourceHash']==sha(preview.with_name(preview.name+'-input')/'review.epro')
        for page in a['pages']:
            for c in page['components']:
                if not c.get('physicalRef'):continue
                k,=[k for k,uid in objs.items() if uid==c['uid'] and get(k,'Designator')==c['physicalRef']]
                assert get(k,'Device')==c['device'] and get(k,'Footprint')==c['footprintId']
                assert not any(get(o,'Designator')==c['designator'] for o in objs)
                attrs[k]['Designator'][8]=c['designator']
                result['aliases'].append([c['physicalRef'],c['uid'],c['designator']])
    change[pcb]=encode(out)
    d=root/f'r21-blind{idx}-input'
    d.mkdir()
    dest=d/'review.epro'
    with zipfile.ZipFile(dest,'x',zipfile.ZIP_DEFLATED) as w:
        for n in z.namelist():w.writestr(n,change[n] if n in change else z.read(n))
    meta.update(sourceHash=sha(dest),fileName=dest.name,boardId='epro_'+sha(dest)[:12],reviewParent=sha(p))
    (d/'manifest.jsonl').write_text(json.dumps(meta)+'\n')
    (d/'sources.json').write_text(json.dumps({'sources':[{'sourcePath':str(dest)}]}))
    return dict(result,derived=sha(dest),run=idx,status=pipeline(idx))
if __name__=='__main__':
    import sys
    report={}
    for i in (22,23,26,27,28):
        report[i]=convert(i,int(sys.argv[1])+i)
        print(i,report[i]['status'],report[i]['graphics'],flush=True)
    (root/('r21i-mapping'+sys.argv[1]+'.json')).write_text(json.dumps(report,indent=1))




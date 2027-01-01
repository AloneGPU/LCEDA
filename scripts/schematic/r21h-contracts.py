"""T2g retrospective engineering review. Never fed into fitting or blind scoring."""
from pathlib import Path
import json,csv,sys,re,hashlib
from collections import Counter,defaultdict
root=Path('.cache')
assert re.fullmatch('r21-hcontracts[0-9]+',sys.argv[1])
out=root/sys.argv[1]
out.mkdir()
def load(p):return json.loads(p.read_bytes())
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(l) for l in p.read_bytes().splitlines()]
def key(t):return (t['board'],t.get('pcb'),t['target'],tuple(t['origin']))
def export(name,rows):
    with (out/name).open('x',encoding='utf-8-sig',newline='') as f:
        wr=csv.DictWriter(f,fieldnames=list(rows[0]))
        wr.writeheader()
        wr.writerows(rows)

# Page 4, component side, USB-C down. Match only using existing ground anchor locations.
pdf=sha(root/'r21-hdocs/C20626143.pdf')
assert pdf=='9efdf6464bc913831b7ed678c6a4020765389d66bb4384b8cf4c99b75eb44c9b'
module={'left':'01 02 03 04 05 06 GND 07 08 09 10 11 12 13 14 RESET 3V3 3V3 3V3 GND'.split(),
        'right':'46 45 42 41 15 16 17 18 GND 21 40 39 38 47 48 BOOT 5V 5V 5V GND'.split()}
def anchors(row):return {j+1 for j,n in enumerate(row) if n=='GND'}
def bind(c):
    if len(c['pins'])!=20:return None
    known={int(p['number']) for p in c['pins'] if p.get('net')=='GND'}
    options=[(side,rev,row[::rev]) for side,row in module.items() for rev in (1,-1) if anchors(row[::rev])==known]
    return options[0] if len(options)==1 else None
def paired(a,b,n):
    assert a['ref']!=b['ref'] and a['pcb']==b['pcb']
    pins=lambda c:{int(p['number']):p.get('net') for p in c['pins'] if int(p['number'])<=n}
    aa,bb=map(pins,(a,b))
    assert len(aa)==len(bb)==n and all(aa.values()) and all(bb.values())
    assert len(set(aa.values()))==n and sorted(aa.values())==sorted(bb.values())
    return [(j,next(k for k in bb if bb[k]==aa[j]),aa[j]) for j in sorted(aa)]

rows=[];cables=[];proof=[];firmware=[];swd=[]
for i in [14,16,18,20]:
    folder=root/f'r21-blind{i}'
    meta=lines(root/f'r21-blind{i}-input/manifest.jsonl')[0]
    assert sha(root/f'r21-blind{i}-input'/meta['fileName'])==meta['sourceHash']
    assert meta==load(root/f'r21-gscore{i}/results.json')['meta']
    d=load(folder/(meta['boardId']+'.json'))
    cs=defaultdict(list)
    for page in d['pages']:
        for c in page['components']:
            pcb=page['source'].get('pcb')
            cs[pcb,c['designator']].append(dict(c,pcb=pcb,ref=c['designator']))
    physical={(p.get('pcbId'),p['id']):p for p in d['pins']}
    tasks={key(t):t for t in lines(folder/'tasks-blind.jsonl')}
    if i==20:
        import subprocess
        mcus=[(k,parts[0]['name']) for k,parts in cs.items() if len(parts)==1 and str(parts[0].get('name')).startswith('STM32')]
        for file in ['Code/FinalChasisCode/STM32F407VET6.ioc','Code/FinalUpperCode/UPPER.ioc']:
            raw=subprocess.check_output(['git','--git-dir=.cache/r21g-ZexinLiang.git','show',meta['commit']+':'+file])
            params=dict(l.split('=',1) for l in raw.decode('utf8').splitlines() if '=' in l)
            for (pcb,ref),mpn in mcus:
                if not any(t['pcb']==pcb and t['target']=='U6' and t['numbers'] and len(t['numbers'])==8 for t in tasks.values()):continue
                firmware.append(dict(pcb=pcb,device=mpn,source=file,sha256=hashlib.sha256(raw).hexdigest(),controller=params['Mcu.UserName'],
                     PA6=params['PA6.Signal'],PA7=params['PA7.Signal'],status='different_mcu' if mpn[:9]!=params['Mcu.UserName'][:9] else 'needs_revision_check'))
    if i==14:
        # Wire colours per Raspberry Pi Debug Probe. Board header order from this archive only.
        for k,parts in cs.items():
            if len(parts)!=1 or len(parts[0]['pins'])!=3:continue
            if {p.get('net') for p in parts[0]['pins']}!={'SWCLK','GND','SWDIO'}:continue
            for p in parts[0]['pins']:
                net=p['net']
                assert physical[k[0],k[1]+'.'+p['number']]['padNets']==[net]
                probe,color={'SWCLK':('SC','橙'),'GND':('GND','黑'),'SWDIO':('SD','黄')}[net]
                swd.append(dict(project=meta['projectName'],ref=k[1],pin=p['number'],role=net,probe=probe,wire=color))
    attached={}
    if i==16:
        for k,parts in cs.items():
            if len(parts)!=1:continue
            bound=bind(parts[0])
            if not bound:continue
            side,rev,contract=bound
            attached[k]=contract
            for p in parts[0]['pins']:
                idx=int(p['number'])
                observed=p.get('net')
                proof.append(dict(ref=k[1],side=side,orientation=rev,pin=idx,expected=contract[idx-1],
                    observed=observed,status='unbound' if not observed else 'equal' if observed==contract[idx-1] else 'conflict'))
    pairs={16:[('U20','U22'),('U21','U23'),('H4','CN18'),('H4','CN19')],20:[('U6','U18')]}.get(i,[])
    for a,b in pairs:
        n=4 if a=='H4' else 6
        linked=[]
        for (pcb,ref),parts in cs.items():
            if ref!=a or len(parts)!=1 or len(cs.get((pcb,b),[]))!=1:continue
            other=cs[pcb,b][0]
            if not all(c.get('footprint','').startswith(('CONN-','HDR-')) for c in (parts[0],other)):continue
            linked.append((pcb,paired(parts[0],other,n)))
        assert len(linked)==1
        pcb,links=linked[0]
        for j,k,net in links:
            for ref,num in [(a,j),(b,k)]:
                p=physical[pcb,ref+'.'+str(num)]
                assert p['padNets']==[net] and p['net']==net
            cables.append(dict(project=meta['projectName'],pcb=pcb,source=a,pin=j,other=b,otherPin=k,net=net,
              evidence='same-board alternate ports; not an instruction to bridge'))
    for t in load(root/f'r21-gscore{i}/candidate.json'):
        q=tasks[key(t)]
        if not all(p['name'].isdigit() for p in q['candidates']):continue
        _,pcb,ref,_=key(t)
        c,=cs[pcb,ref]
        assert all(p['number']==p['name'] for p in c['pins'])
        scope=attached.get((pcb,ref))
        for pin in t['truth']:
            p=physical[pcb,ref+'.'+pin]
            assert p['wireGroup'] and len(p['padNets'])==1
            if scope and p.get('net'):
                assert p['net']==scope[int(pin)-1]
            peers=[e for e in t['origin'] if not e.startswith(ref+'.')]
            group='module' if scope else 'paired' if any(r['pcb']==pcb and ref in (r['source'],r['other']) for r in cables) else 'component' if c['footprint'].startswith('RES-') else 'board_only'
            rows.append(dict(project=meta['projectName'],pcb=pcb,ref=ref,part=c['name'],pin=pin,observedNet=p.get('net') or '',peers=' '.join(peers),
                peerFunctions=' '.join(a['name'] for a in q['peers']),moduleRole=scope[int(pin)-1] if scope else '',kind=group,
                source=meta['sourceHash'],evidence=p['state'],eligibleForTraining='no'))
assert len(rows)==91 and len(proof)==40
assert len(swd)==3 and len(firmware)==2 and all(f['status']=='different_mcu' for f in firmware)
export('swd-cable.csv',sorted(swd,key=lambda r:int(r['pin'])))
export('firmware-scope.csv',firmware)
(out/'contracts.json').write_text(json.dumps(dict(rows=rows,cables=cables,module=proof,firmware=firmware,swd=swd),ensure_ascii=False),'utf8')
export('numeric-91.csv',rows)
export('port-equivalence.csv',cables)
export('module-40.csv',proof)
print(Counter(r['kind'] for r in rows),Counter(r['status'] for r in proof),len(cables))
print(sha(root/'r21-hdocs/C20626143.pdf'))


"""T2l offline model. Feature labels use only device and pin descriptions; references are join keys."""
import os
for name in ('OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','OMP_NUM_THREADS'):os.environ[name]='1'
import json,re,hashlib
from collections import defaultdict,Counter
from pathlib import Path
import r21k_fit as k
import r21k_logic as logic
b,h,r=k.b,k.h,k.r
base=Path('.cache/r21l')
def role(name):
    s=name.strip().upper()
    for patt,label in [(r'^(?:AGND|GND|VSS|DGND)\d*$','ground'),(r'^(?:D\+|DP|USB_DP)\d*$','usb+'),(r'^(?:D-|DM|DN|USB_D[MN])\d*$','usb-'),
        (r'^RFI_[PN](?:_OUT)?$',s[:5]),(r'^(?:RF[IO]|ANT)','rf'),
        (r'^(?:VBUS|VIN|VBAT|VSYS|VDD|VCC|AVDD|VREF|VDDA|PVIN|DVDD|BAT|IN$)','supply'),
        (r'^(?:VOUT|OUT$|LDO|VREG|REGOUT)','output'),(r'^(LX|SW|BST|PH|VLXSMPS)\d*$','switch'),
        (r'^(?:FB|ADJ|COMP|VSENSE|SENSE)','feedback'),(r'^(?:EN|SHDN|RST|NRST|RESET|BOOT|CTRL|CE|SEL|CFG|MODE|STBY|ISET|ILIM|STAT)(?:\d|#|$|_)','control'),
        (r'OSC|XTAL|XIN|XOUT','crystal'),(r'^(?:EP|EPAD|EXPOSED)$','thermal')]:
        if re.search(patt,s):return label
    return r.classify({'name':s})
def package(c):
    s={role(str(p.get('name') or '')) for p in c['pins']}
    if len(c['pins'])==2:
        text=str(c.get('value','')).upper()+' '+str(c.get('footprint','')).upper()
        if re.search(r'\d\s*(?:NF|PF|UF|ΜF)|\bC(?:AP)?0\d{3}',text):return 'capacitor'
        if re.search(r'\d\s*(?:UH|NH|MH)|\bL(?:IND)?0\d{3}',text):return 'inductor'
        if re.search(r'\d\s*(?:OHM|Ω|[RK]\b)|\bR0\d{3}',text):return 'resistor'
        return 'two'
    if s=={'num'}:return 'header'
    if 'switch' in s and 'supply' in s:return 'power'
    if 'gpio' in s and len(c['pins'])>12:return 'controller'
    if 'rf' in s:return 'rf'
    return 'other'
def symbols(paths):
    syms=defaultdict(list)
    for path in paths:
        for pg in json.loads(path.read_bytes())['pages']:
            for c in pg['components']:syms[pg['source']['boardId'],pg['source'].get('pcb'),c['designator']].append(c)
    return syms
def augment(items,syms):
    desc={scope:package(v[0]) for scope,v in syms.items() if len(v)==1}
    for t in items:
        scope=b.g.key(t)[:3]
        others=[p.rpartition('.')[0] for p in t['origin'] if p.rpartition('.')[0]!=scope[2]]
        t['neighbours']=sorted(desc.get((*scope[:2],ref),'unknown') for ref in others)
        t['package']=desc.get(scope,'unknown')
def features(t,p):
    f=set(h.features(t,p))
    y=role(p['name'])
    f.update(('function='+y,'part-function='+t['package']+'>'+y))
    for kind,n in Counter(t['neighbours']).items():
        f.add('external='+kind+str(min(n,3))+'>'+y)
    for peer in t['peers']:
        q=role(peer['name'])
        f.add('interaction='+q+'>'+y)
        if y==q and y not in ('gpio','num','other','control','switch'):f.add('linked-function')
    if all(x in ('two','capacitor','resistor','inductor') for x in t['neighbours']):f.add('passive>'+y)
    return tuple(sorted(f))
def constrained(items,z,groups,syms,temp):
    table=logic.parts(syms)
    rr=k.jt.make_rows(items,z)
    for row,t in zip(rr,items,strict=True):
        row.pop('truth')
        row['peers']=logic.peer_contract(row['scope'],row.pop('origin'),table)
        peers=set(role(p['name']) for p in t['peers'])
        diff=peers&{'RFI_P','RFI_N','usb+','usb-'}
        for j,c in enumerate(t['candidates']):
            y=role(c['name'])
            if diff and (len(diff)>1 or y not in diff):row['blocked'][j]=True
            if ('ground' in peers and y in ('supply','output','switch')) or ('supply' in peers and y in ('ground','thermal','switch')):row['blocked'][j]=True
            if peers<= {'num','A','K','other'} and y in ('ground','thermal') and 'capacitor' not in t['neighbours']:row['blocked'][j]=True
    answers=logic.solve(rr,groups,table,temp)
    assert answers==logic.solve(rr[::-1],groups,table,temp)[::-1]
    return answers
def train():
    items,groups=k.prepare()
    syms=symbols(b.v.src/(bid+'.json') for bid in {t['board'] for t in items})
    augment(items,syms)
    by=defaultdict(list)
    for fold in sorted({b.v.fold(t) for t in items}):
        ds=[t for t in items if b.v.fold(t)!=fold]
        ev=[t for t in items if b.v.fold(t)==fold]
        b.m.features=features
        z=r.logits([b.m.fit(ds,s) for s in (42,137)],ev,features)
        for temp in (.5,1,2):
            ans=constrained(ev,z,groups,syms,temp)
            hit=sum(set(p or [])=={t['numbers'][j] for j in t['truth']} for p,t in zip(ans,ev,strict=True))
            by[temp].append(dict(fold=fold,n=len(ev),issued=sum(map(bool,ans)),hits=hit))
        print(fold,len(ev),flush=True)
    win=max(by,key=lambda t:sum(a['hits'] for a in by[t]))
    b.m.features=features
    models=[b.m.fit(items,s) for s in (42,137)]
    (base/'models.json').write_text(json.dumps(models))
    (base/'cv.json').write_text(json.dumps(dict(temp=win,folds=by,sha=hashlib.sha256((base/'models.json').read_bytes()).hexdigest()),indent=2))
    print(win,{t:sum(a['hits'] for a in rows) for t,rows in by.items()})
if __name__=='__main__':train()


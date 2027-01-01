"""T2g. Peer-only function features and group competition. No edits or synthetic examples."""
from importlib import import_module
from collections import defaultdict,Counter
from pathlib import Path
import json,sys,re
x=import_module('train-pin-transfer')
v,m,g,np=x.v,x.m,x.g,x.np

def classify(pin):
    s=pin['name'].strip().upper()
    for pattern,role in [
        (r'^(?:[ADP]?GND|VSS|VSSA)(?:\d+|_.*)?$','ground'),
        (r'^(?:VDD|VCC|VBAT|AVDD|DVDD|VIN|VBUS|VSYS|3V3|5V)\w*$','supply'),
        (r'^(UD|D|USB_?D)(P|\+)\d*$','dp'),(r'^(UD|D|USB_?D)(N|M|-)\d*$','dm'),
        (r'^(TXD?|RXD?|SCL|SDA|MOSI|MISO|SCK|SWCLK|SWDIO|DTR|RTS|CTS|CLK|SCLK)(?:#|\d+)?$',None),
        (r'^(?:EN|CE|SHDN|RST|RESET|NRST|STBY|CTRL|BOOT[01]|INT|CS)\b','control'),
        (r'^(?:SW|BST|BOOT|LX|FB|VCAP.*|VREF.*)$','regulate'),
        (r'^(?:B|E|C|S|G|D)$',None),
        (r'^(?:[A-Z]+[_-])?(?:PA|PB|PC|PD|PE|PF|PG|PH|IO|GPIO)\d+', 'gpio'),
        (r'^\d+$','num')]:
        if re.match(pattern,s):
            return role or re.sub(r'[#0-9]+$','',s).replace('TXD','TX').replace('RXD','RX')
    return 'other'

def features(t,p):
    f=set(x.compact(t,p))
    role=classify(p)
    f.add('intent-role='+role)
    qroles=Counter(map(classify,t['peers']))
    for q,n in qroles.items():
        f.add(f'peer-role={q}:{min(3,n)}>{role}')
        if q==role and q not in ('other','num','gpio','control','regulate'):f.add('functional-match')
        if (q,role) in [('TX','RX'),('RX','TX')]:f.add('serial-link')
    for k in t['context']:
        if k.startswith(('peerDevice=','far=','arity=')):
            f.add('signature='+k+'>'+role)
    return tuple(sorted(f))

def joint(items,z):
    # Balance only square groups with a complete common candidate set.
    # Targets never supply assignments, numbers are used only for joining columns.
    by=defaultdict(list)
    offset=0
    result=z.copy()
    for t in items:
        n=len(t['numbers'])
        by[t['board'],t.get('pcb'),t['target']].append((t,slice(offset,offset+n)))
        offset+=n
    for rr in by.values():
        n=len(rr)
        if n<2 or any(t['numbers']!=rr[0][0]['numbers'] or len(t['numbers'])!=n for t,_ in rr):continue
        scores=np.stack([z[sl] for _,sl in rr])
        ok=np.array([[not p['veto'] for p in t['candidates']] for t,_ in rr])
        if not ok.any(1).all() or not ok.any(0).all():continue
        mat=np.where(ok,np.exp(np.clip(scores-scores.max(1,keepdims=True),-40,0)),0.)
        for _ in range(32):
            mat/=mat.sum(1,keepdims=True)
            mat/=mat.sum(0,keepdims=True)
        if abs(mat.sum(1)-1).max()>.02:continue
        for i,(_,sl) in enumerate(rr):
            result[sl]=np.log(np.maximum(mat[i],1e-40))
    return result

def logits(models,items,fn):
    m.features=fn
    return np.mean([m.predict_scores(a,items) for a in models],axis=0)

def measure(items,scores,model):
    return [dict(r,pcb=t.get('pcb'),novel=t['novel'],fold=v.fold(t),options=len(t['numbers']))
        for t,r in zip(items,m.evaluate(model,items,scores),strict=True)]

def collisions(rows):
    keys=Counter((t['board'],t.get('pcb'),t['target'],t['mlp']['choice'][0]) for t in rows if t['mlp']['covered'])
    return sum(n-1 for n in keys.values())

def train():
    data,_=g.dataset('train')
    assert len(data)==788
    fn={'context':v.contextual,'compact':x.compact,'intent':features}
    grid=[(a,b) for a in (0,.5,1) for b in (0,.5,1)]
    results={k:[] for k in grid}
    for f in sorted({v.fold(t) for t in data}):
        fit=[t for t in data if v.fold(t)!=f]
        ev=[t for t in data if v.fold(t)==f]
        known={t['signature'] for t in fit}
        for t in ev:t['novel']=t['signature'] not in known
        values={}
        for label,feature in fn.items():
            m.features=feature
            models=[m.fit(fit,k) for k in [42,137]]
            values[label]=logits(models,ev,feature)
        base=(values['context']+values['compact'])/2
        for a,b in grid:
            z=(1-a)*base+a*values['intent']
            scores=(1-b)*z+b*joint(ev,z)
            results[a,b].extend(measure(ev,scores,models[0]))
        print('OOF',f,len(ev),flush=True)
    stats=[]
    for k,rows in results.items():
        d=x.metrics(rows)
        if not stats:ref=d
        ok=all(d[s][j]>=ref[s][j] for s in ('total','unseen','macro') for j in ('hit','top3'))
        stats.append(dict(**d,weights=k,eligible=ok,collisions=collisions(rows)))
        print(k,ok,d['total']['hit'],d['unseen']['hit'],d['total']['top3'],collisions(rows),flush=True)
    best=max((a for a in stats if a['eligible']),key=lambda a:(a['total']['hit'],a['macro']['hit'],a['unseen']['hit'],-a['collisions']))
    v.save('selection.json',dict(grid=stats,selected=best))
    m.features=features
    v.save('intent-models.json',[m.fit(data,k) for k in [42,137]])
    v.save('oof.json',results[tuple(best['weights'])])
    print('selected',best['weights'])
if __name__=='__main__':train()

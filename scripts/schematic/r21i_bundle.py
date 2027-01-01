"""Atomic, post-hoc connector checks. Observed bundles never enter model input."""
import csv,json,hashlib
from pathlib import Path
from collections import defaultdict
root=Path('.cache/r21i')
def atomic(groups):
    owners=defaultdict(set)
    for label,contacts in groups.items():
        for contact in contacts:owners[contact].add(label)
    return {label:sorted(contacts) for label,contacts in groups.items()
            if contacts and len(set(contacts))==len(contacts) and all(owners[c]=={label} for c in contacts)}
def check():
    # SparkFun cable drawing ACCA-1571 rev 1, P1/P2 pin numbers, not board footprint numbering.
    assert hashlib.sha256((root/'cable.pdf').read_bytes()).hexdigest()=='bf5a91ad8ebdafa23f7971e2e0bf35abc1e2ea0d9eba1963ae43ea82f438daef'
    cable=[('yellow','SCL'),('blue','SDA'),('red','3V3'),('black','GND')]
    ports=list(csv.DictReader((root/'ports.csv').read_text('utf-8-sig').splitlines()))
    bundles=defaultdict(list)
    for row in ports:
        ref,pin=row['id'].split('.')
        bundles[row['net']].append(row['id'])
    mapped=atomic(bundles)
    assert sum(map(len,mapped.values()))==20
    observations={}
    for ref in ('H1','H2','U5'):
        nets=[next(t['net'] for t in ports if t['id']==ref+'.'+str(i)) for i in range(1,5)]
        mismatch=[i for i,((_,role),n) in enumerate(zip(cable,nets),1) if role!=n.removeprefix('I2C_')]
        observations[ref]=dict(nets=nets,mismatch=mismatch,allowDirect=False if mismatch else None)
        assert mismatch and '+5V' in nets
    data=dict(cable=cable,source='https://cdn.sparkfun.com/assets/e/9/8/9/8/Qwiic-Cable.pdf',
              roles='https://www.sparkfun.com/qwiic',boardBundles=mapped,comparison=observations)
    (root/'wiring.json').write_text(json.dumps(data,indent=1))
    print(len(mapped),observations)
if __name__=='__main__':check()


def terminal_groups(symbol):
    # Group only complete, unambiguous roles. No net, peer or truth input.
    pins={p['number']:p['name'] for p in symbol['pins']}
    if len(pins)!=len(symbol['pins']):return {}
    usb={'A7':'DN1','B7':'DN2','A6':'DP1','B6':'DP2','A4':'VBUS','A9':'VBUS','B4':'VBUS','B9':'VBUS'}
    if all(pins.get(n)==s for n,s in usb.items()):
        return atomic({'DN':['A7','B7'],'DP':['A6','B6'],'VBUS':['A4','A9','B4','B9']})
    return {}

def posthoc():
    import collections
    load=lambda p:json.loads(p.read_bytes())
    evidence=[]
    for i in (21,24,25,29,32,35,36):
        review=load(root.parent/f'r21-ires{i}/review.json')
        board=load(next((root.parent/f'r21-blind{i}').glob('epro*.json')))
        symbols=collections.defaultdict(list)
        for page in board['pages']:
            for c in page['components']:symbols[page['source']['pcb'],c['designator']].append(c)
        groups=collections.defaultdict(dict)
        for j,r in enumerate(review['records']):
            scope=r['pcb'],r['target']
            syms=symbols[scope]
            if len(syms)!=1:continue
            wanted=terminal_groups(syms[0])
            if not wanted:continue
            for role,contacts in wanted.items():
                if r['proposed'] in contacts:
                    groups[scope][j]=contacts
        for scope,claims in groups.items():
            keep=atomic(claims)
            for j,contacts in claims.items():
                evidence.append(dict(index=i,scope=scope,request=j,contacts=contacts,accepted=j in keep))
    assert evidence and not any(e['accepted'] for e in evidence if e['index']==32)
    (root/'bundle-regression.json').write_text(json.dumps(evidence,indent=1))
    print('bundle claims',len(evidence),'rejected',sum(not e['accepted'] for e in evidence))
if __name__=='__main__':posthoc()

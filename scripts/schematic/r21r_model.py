"""Offline T2o policy. No completed nets or target cardinality used in scoring."""
from collections import Counter
import re
import r21n_model as n
from r21m_data import b,r
import numpy as np

def features(t,c):
    out=set(n.features_n(t,c))
    kind=n.detailed_role(c['name'])
    neighbors=Counter(t.get('neighbours') or [])
    roles=Counter(n.detailed_role(p['name']) for p in t['peers'])
    for part in ('inductor','resistor','capacitor','diode','connector'):
        for role in roles:
            if neighbors[part]:
                out.add(f'o:{part}:{min(2,neighbors[part])}:{role}>{kind}')
    # Topology of visible peers only. Never use target number, board id, coordinates or degree.
    x=str(c['name']).upper()
    def family(name):
        return re.sub(r'\d+', '#',name.upper()) if not name.isdecimal() else 'passive'
    neighborhood=sorted(family(q['name']) for q in t['peers'])
    channel=re.fullmatch(r'([A-Z]+)([0-9]+)',x)
    out.add(f'fan={min(len(neighborhood),5)}>{kind}')
    out.add('pair='+','.join(sorted(set(neighborhood))[:3])+'>'+family(x))
    for q in t['peers']:
        peer=q['name'].upper()
        same=re.fullmatch(r'([A-Z]+)([0-9]+)',peer)
        if same and channel and same[2]==channel[2]:
            out.add(f'channel={same[1]}>{channel[1]}')
    return tuple(sorted(out))

def score(items,groups,models):
    cc=n.compressed_strict(items,groups,False)
    logits=iter(r.logits(models,cc,features))
    vals=[]
    for t in cc:
        v=np.empty(len(t['numbers']))
        for c in t['candidates']:v[c['members']]=next(logits)
        vals.extend(v)
    return np.array(vals)


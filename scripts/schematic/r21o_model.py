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

def risk(sym,t):
    names={p['name'].upper().strip() for p in sym['pins']}
    meta=' '.join(str(sym.get(k,'')) for k in ('name','footprint','value')).upper()
    if len(names)>2 and all(x.isdecimal() or x in ('+','-') for x in names):
        if re.search(r'RELAY|继电器|WAFER|CONN|MX1[.]25|WH[0-9]+|XT[0-9]+|POT|可调|XH2',meta):
            return 'unbound_mechanical'
    if {'RE','DE','RO','DI'}<=names:return 'direction_strap'
    if names.intersection({'EN','CE','SEL'}) and names.intersection({'IN','VIN','VINA'}):return 'supply_strap'
    return ''

def infer(items,groups,syms,z,strict=True):
    if not strict:return n.constrained_inference_n(items,groups,syms,z,temp=2,strict_numeric_guard=False)[0]
    safe=[]
    for t in items:
        sy=syms.get(b.g.key(t)[:3],[])
        tag=risk(sy[0],t) if len(sy)==1 else ''
        peers={p['name'].upper().strip() for p in t['peers']}
        roles={n.detailed_role(x) for x in peers}
        cs=[]
        for c in t['candidates']:
            x=c['name'].upper().strip()
            d=n.detailed_role(x)
            stop=(tag=='unbound_mechanical' or
                  (tag=='direction_strap' and x in ('RE','DE')) or
                  (tag=='supply_strap' and d=='enable_config' and not roles.intersection({'control','gpio','enable_config'})) or
                  (x.startswith('SBU') and 'VBUS' in peers) or
                  (x=='VBUS' and any(a.startswith('SBU') for a in peers)) or
                  (d=='switch' and 'supply' in roles))
            cs.append(dict(c,veto=bool(c['veto'] or stop)))
        safe.append(dict(t,candidates=cs))
    return n.constrained_inference_n(safe,groups,syms,z,temp=2)[0]

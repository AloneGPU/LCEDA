"""Use the frozen T2p guards; only admit nonconflicting, ranked alternatives."""
from collections import defaultdict
import numpy as np
import re
import r21p_policy as base
import r21n_model as n
from r21r_quality import groups,match,role,norm
from r21m_data import b

def infer(items,syms,z,margin):
    guarded=[];quarantine=set()
    gm=groups(syms)
    for j,t in enumerate(items):
        scope=b.g.key(t)[:3]
        sy=syms.get(scope,[])
        c=sy[0] if len(sy)==1 else {}
        meta=str(c.get('footprint','')).upper()
        names={norm(p['name']) for p in c.get('pins',[])}
        peers={norm(p['name']) for p in t['peers']}
        types={role(x) for x in peers}
        if len(sy)!=1 or match(c) is False or ('return' in types and 'power' in types):
            quarantine.add(j)
        cs=[]
        for p in t['candidates']:
            x=norm(p['name'])
            stop=(('FUSE' in meta and len(names)>=4 and x.isdecimal()) or
                  (x=='FB' and 'BAT' in names) or
                  ('return' in types and role(x) in ('power','switch')) or
                  ('power' in types and role(x)=='return') or
                  ('return' in types and x in ('OUT','IN','VM','TAB')) or
                  ('power' in types and x=='ADJ/GND' and not base.regulator(c)))
            cs.append(dict(p,veto=p['veto'] or stop))
        guarded.append(dict(t,candidates=cs))
    # Same gating as P, but pass only data-sheet verified extra terminal bundles.
    choices=base.infer(guarded,syms,z)
    relaxed=n.constrained_inference_n(guarded,gm,syms,z,temp=2,strict_numeric_guard=False)[0]
    owners=set()
    scopes=[b.g.key(t)[:3] for t in items]
    for i,ch in enumerate(choices):
        if i in quarantine:choices[i]=None;continue
        if ch and not base.regulator(syms[scopes[i]][0]):
            if any(set(ch)&set(v) and not set(v)<=set(ch) for v in gm.get(scopes[i],{}).values()):
                choices[i]=None;continue
        owners.update((scopes[i],p) for p in choices[i] or [])
    off=0
    for i,t in enumerate(guarded):
        scores=z[off:off+len(t['numbers'])];off+=len(scores)
        if i in quarantine or choices[i] or not relaxed[i]:continue
        c=syms[scopes[i]][0]
        if n.is_uncontracted_numeric_part(c)!='uncontracted_pin_header':continue
        if base.prev.risk(c,t) or len(relaxed[i])!=1:continue
        labels={norm(q['name']) for q in t['peers']}
        if not any(re.fullmatch(r'P[A-K]\d+|GPIO\d+|SDA|SCL|SCLK|RXD?|TXD?|MOSI|MISO',x) for x in labels):continue
        if any(role(x)!='other' for x in labels):continue
        pin=relaxed[i][0];idx=t['numbers'].index(pin)
        if (scopes[i],pin) in owners or t['candidates'][idx]['veto']:continue
        if scores[idx]-np.max(np.delete(scores,idx),initial=-np.inf)>=margin:
            choices[i]=[pin];owners.add((scopes[i],pin))
    from r21r_contracts import apply
    return apply(items,syms,choices)

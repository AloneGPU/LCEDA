"""Pre-wire knowledge gate. No board, reference, truth, net label or pad-set lookup."""
import re
from collections import defaultdict
from r21m_data import b
import r21o_model as prev
import r21n_model as n

def norm(x):
    return str(x).upper().strip().strip('/~#').replace('_N','') if str(x).upper().strip() in ('RE_N','RE#','/RE','~RE') else str(x).upper().strip()

def regulator(c):
    # HTC LM1117 Rev 1.22 p.4, SOT-223 fixed output. C126027 only.
    if not (c.get('lcscPart')=='C126027' and c.get('name')=='LM1117S-3.3'
            and c.get('footprint','').startswith('SOT-223-3')):return False
    ps=c['pins']
    return len(ps)==4 and {p['number']:norm(p['name']) for p in ps}=={'1':'ADJ/GND','2':'OUT','3':'IN','4':'TAB'}

def contract(c,peers):
    if not regulator(c):return None
    roles=set()
    if peers & {'VSS','GND','AGND','DGND','PGND'}:roles.add(('1',))
    if peers & {'VIN','VBUS','+5V','5V','5V0'}:roles.add(('3',))
    if peers & {'+3V3','3V3','+3.3V','3.3V'}:roles.add(('2','4'))
    return list(next(iter(roles))) if len(roles)==1 else []

def exclude(names,x,meta,peers):
    # Optional strap endpoints are withheld, never shorted from names.
    if re.search('SW-TH|SW-SMD|SWITCH',meta) and all(a.isdecimal() for a in names):return True
    if {'RE','DE','RO','DI'}<=names and x in {'RE','DE'}:return True
    if re.fullmatch(r'EN\d*',x) and any(re.fullmatch(r'VCC\d*|VIN|IN',v) for v in names):
        return True
    if x in ('VREF+','VREF-') and 'VDDA' in names:return True
    if x in ('V3',) and {'UD-','UD+','VCC'}<=names:return True
    if {'VIN+','VIN-','VBUS'}<=names and x=='VBUS':return True
    if {'VDD_IO','VDD'}<=names and x in {'VDD_IO','CS','OCS_AUX'}:return True
    if x in ('TAB','EP','EPAD','ADJ/GND') and peers&{'GND','VSS','AGND','VIN','VCC','VDD','+3V3','VBUS'}:return True
    return False

def infer(items,syms,z):
    safe=[];locked=defaultdict(list)
    for i,t in enumerate(items):
        scope=b.g.key(t)[:3]
        cs=syms.get(scope,[])
        c=cs[0] if len(cs)==1 else {}
        names={norm(p['name']) for p in c.get('pins',[])}
        peers={norm(p['name']) for p in t['peers']}
        meta=str(c.get('footprint','')).upper()
        exact=contract(c,peers)
        if exact is not None:
            avail={a for a,p in zip(t['numbers'],t['candidates'],strict=True) if not p['veto']}
            locked[scope].append((i,exact if set(exact)<=avail else []))
        safe.append(dict(t,candidates=[dict(p,veto=bool(p['veto'] or exact is not None or
            exclude(names,norm(p['name']),meta,peers))) for p in t['candidates']]))
    preds=prev.infer(safe,n.group_map_strict(syms),syms,z)
    for entries in locked.values():
        for i,ch in entries:
            unique=not any(set(ch)&set(v) for j,v in entries if i!=j)
            preds[i]=ch if ch and unique else None
    return preds

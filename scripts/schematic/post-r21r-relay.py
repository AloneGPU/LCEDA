"""Post-lock diagnostic ONLY. Panasonic TQ catalog ASCTB14E 2025-10 p12,
single-side stable, and Toshiba ULN2803APG pin configuration p1.
Require paired driver duties or a visible matching coil on clamp rail. No answers used in proposal.
"""
from collections import defaultdict, Counter
from pathlib import Path
import csv, ast, json
import r21m_model as m

def proposal(tasks, sy):
    pairs = defaultdict(lambda: defaultdict(list))
    for i,t in enumerate(tasks):
        scope=t['board'],t['pcb']
        devices=sy.get((*scope,t['target']),[])
        if len(devices)!=1: continue
        u=devices[0]
        if (u['lcscPart'],u['part'],u['footprint'])!=('C190558','TQ2-24V.1','RELAY-TH_TQ2-XXV'): continue
        for e in t['origin']:
            ref,pin=e.rsplit('.',1)
            if ref==t['target']: continue
            parts=sy.get((*scope,ref),[])
            if len(parts)!=1: continue
            d=parts[0]
            if (d['lcscPart'],d['part'])!=('C5252','ULN2803APG.1'): continue
            names=[p['name'] for p in d['pins'] if p['number']==pin]
            slot=None
            if pin=='10' and names==['CD+']: slot='1'
            if pin in map(str,range(11,19)) and names==['O'+str(19-int(pin))]: slot='10'
            if slot and slot in t['numbers'] and not t['candidates'][t['numbers'].index(slot)]['veto']:
                pairs[(*scope,t['target'])][slot].append((ref,i))
    for (board,pcb,ref),group in pairs.items():
        if not group['10'] and len({i for _,i in group['1']})==1:
            i=group['1'][0][1]
            for e in tasks[i]['origin']:
                other,pin=e.rsplit('.',1)
                if other==ref or pin!='1': continue
                dev=sy.get((board,pcb,other),[])
                if len(dev)==1 and all(dev[0][k]==sy[board,pcb,ref][0][k] for k in ('lcscPart','part','footprint')):
                    yield {i:['1']}
                    break
        if len({i for _,i in group['1']})==len(group['10'])==1:
            a,b=group['1'][0],group['10'][0]
            if (b[0],a[1]) in group['1'] and a[1]!=b[1]: yield {a[1]:['1'],b[1]:['10']}

if __name__=='__main__':
    D=Path('.cache/r21r')
    ts,sy=m.sample(906,m.prior_to(906))
    rows={(t['pcb'],t['target'],tuple(sorted(ast.literal_eval(t['origin'])))):t for t in csv.DictReader((D/'regression.csv').open(encoding='utf-8-sig')) if t['index']=='906'}
    data=[rows[t['pcb'],t['target'],tuple(sorted(t['origin']))] for t in ts]
    old=[ast.literal_eval(t['r']) for t in data]
    new=old.copy()
    used=Counter((t['pcb'],t['target'],p) for t,a in zip(ts,old) for p in a)
    for pair in proposal(ts,sy):
        if any(old[i] and old[i]!=v or not old[i] and used[ts[i]['pcb'],ts[i]['target'],v[0]] for i,v in pair.items()): continue
        for i,v in pair.items(): new[i]=v
    assert max(Counter((t['pcb'],t['target'],p) for t,a in zip(ts,new) for p in a).values())==1
    gold=[ast.literal_eval(t['gold']) for t in data]
    result=dict(n=len(ts),before=sum(a==b for a,b in zip(old,gold)),after=sum(a==b for a,b in zip(new,gold)),changes=[(t['target'],p,g) for t,o,p,g in zip(ts,old,new,gold) if p!=o])
    print(result['before'],result['after'],len(result['changes']))
    (D/'relay-post.json').write_text(json.dumps(result,indent=2))


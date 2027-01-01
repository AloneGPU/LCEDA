"""T2m offline. Train on functional terminal groups, not copies of physical terminals."""
import os
for k in ('OPENBLAS_NUM_THREADS','OMP_NUM_THREADS','MKL_NUM_THREADS'):os.environ[k]='1'
import r21l_model as l
from r21m_data import base,read,root,sig,b,h,jt,r
from pathlib import Path
from collections import Counter,defaultdict
import hashlib,json,re
np=b.np
def terminal_groups(c):
    groups=jt.contract_terminal_groups(c)
    names={p['number']:str(p.get('name') or '').strip().upper() for p in c['pins']}
    if len(names)!=len(c['pins']):return {}
    # Different gate/source channels or Kelvin suffixes must never collapse.
    hist=Counter(names.values())
    fet=set(hist)=={'D','S','G'} and hist['G']==1
    common={'VBUS','VSS','VIN','VOUT','VDD3P3','VCC','GND','VDD'}
    if fet:common.update(('S','D'))
    def group(k,numbers):
        occupied={p for g in groups.values() for p in g}
        if len(numbers)>1 and not occupied.intersection(numbers):groups[k]=sorted(numbers)
    for label in sorted(common):group(label,[n for n,y in names.items() if y==label])
    if names.get('A5')=='CC1' and names.get('B5')=='CC2':
        for i,role in [('6','usb+'),('7','usb-')]:
            ns=['A'+i,'B'+i]
            if all(l.role(names.get(n,''))==role for n in ns):group(role,ns)
    return groups
def group_map(syms):
    return {k:terminal_groups(v[0]) for k,v in syms.items() if len(v)==1}
def compressed(items,groups,train):
    output=[]
    for t in items:
        sets=groups.get(b.g.key(t)[:3],{})
        aliases={n:key for key,g in sets.items() for n in g}
        cols=defaultdict(list)
        for i,n in enumerate(t['numbers']):cols[aliases.get(n,('single',n))].append(i)
        cs=[];gold=[]
        for idx in cols.values():
            if train and set(idx).intersection(t['truth']):gold.append(len(cs))
            cs.append(dict(t['candidates'][idx[0]],members=idx))
        output.append(dict(t,candidates=cs,truth=gold))
    return output
def features(t,p):
    f=set(l.features(t,p))
    count=min(len(p['members']),4)
    x=p['name'].upper()
    f.add('bundle='+str(count))
    domains=Counter(q['name'].upper() for q in t['peers'])
    for q,n in domains.items():
        if q.isdecimal():continue
        f.add(f'connection={q}/{min(3,n)}>{x}/{count}')
        if q==x:f.add('same_terminal_count='+str(min(3,n)))
    return tuple(sorted(f))
def scores(items,groups,models):
    cc=compressed(items,groups,False)
    zz=r.logits(models,cc,features)
    out=[]
    pos=0
    for c in cc:
        v=np.zeros(len(c['numbers']))
        for p in c['candidates']:
            v[p['members']]=zz[pos];pos+=1
        out.extend(v)
    assert pos==len(zz)
    return np.array(out)
def inference(items,groups,syms,z):
    # No PCB or actual endpoints. An enable/feedback pin is not a second VIN.
    arr=z.copy()
    off=0
    for t in items:
        peers=Counter(q['name'].upper() for q in t['peers'])
        options={s.upper() for _,s in t['signature']}
        fet=options=={'G','S','D'}
        passive=all(p.isdecimal() for p in peers)
        for j,c in enumerate(t['candidates']):
            x=c['name'].upper()
            if fet:
                if x in ('S','D') and peers[x]>=2 and not peers['S' if x=='D' else 'D']:arr[off+j]+=3
                if x=='G' and (peers['D']+peers['S']>=2 or 'supply' in map(l.role,peers)):arr[off+j]=-np.inf
                if x=='G' and passive and len(t['peers'])<=2:arr[off+j]+=1
            if x in ('FB','ADJ','COMP') and 'resistor' in t['neighbours'] and t['neighbours'].count('resistor')>=2:arr[off+j]+=1
            if x in ('EN','CE','EN#','SEL','FB','ADJ','COMP') and any(l.role(q)=='switch' for q in peers):arr[off+j]=-np.inf
            if x in ('EN','SEL','CE','FB','COMP','ADJ') and passive and 'inductor' in t['neighbours']:arr[off+j]=-np.inf
        off+=len(t['candidates'])
    return l.constrained(items,arr,groups,syms,2)
def prior_to(first):
    files=[root/f'r21-unit1/{s}.jsonl' for s in ('train','val')]+[p for p in root.glob('r21-blind*/blind.jsonl') if int(p.parent.name[9:])<first]
    return {sig(n) for p in files for n in b.g.rows(p)}
def sample(i,prior):
    src=root/f'r21-blind{i}'
    b.g.store=root/f'r21-guard2{i}'
    b.v.src=src
    nets=b.g.rows(src/'blind.jsonl')
    blocked={(n.get('pcbId'),tuple(e['id'] for e in n['endpoints'])) for n in nets if sig(n) in prior}
    prior.update(map(sig,nets))
    items=[t for t in b.g.dataset('blind')[0] if (t['pcb'],tuple(t['origin'])) not in blocked]
    syms=l.symbols(src.glob('epro*.json'))
    l.augment(items,syms)
    h.prepare(items)
    return items,syms
def train():
    data,_=l.k.prepare()
    syms=l.symbols(b.v.src/(bid+'.json') for bid in {t['board'] for t in data})
    l.augment(data,syms)
    prior=prior_to(801);counts={}
    for i,status in read(base/'train/states.json').items():
        if status!='ready':continue
        tasks,scope=sample(int(i),prior)
        if not tasks:continue
        assert not syms.keys()&scope.keys()
        for t in tasks:
            t['split']='train'
        data.extend(tasks);syms.update(scope);counts[i]=len(tasks)
    print('training',len(data),counts,flush=True)
    groups=group_map(syms)
    samples=compressed(data,groups,True)
    b.m.features=features
    def fit(ts):
        # Cap large project influence without discarding real difficult cases.
        freq=Counter(t['family'] for t in ts)
        weights=np.array([(max(1,freq[t['family']]/80))**-.5 for t in ts])
        return [b.m.fit(ts,seed,weights) for seed in (42,137)]
    models=fit(samples)
    (base/'models.json').write_text(json.dumps(models))
    (base/'manifest.json').write_text(json.dumps(dict(n=len(data),added=counts,old=788,terminalSamples=sum(any(len(p['members'])>1 for p in t['candidates']) for t in samples),seeds=[42,137],modelHash=hashlib.sha256((base/'models.json').read_bytes()).hexdigest()),indent=2))
if __name__=='__main__':train()


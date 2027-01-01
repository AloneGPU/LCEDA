"""Frozen R21 v1 cohort. Add non-target symbol and peer context, never net names."""
from importlib import import_module
import json,re,sys,itertools
from pathlib import Path
from collections import defaultdict,Counter
v1=import_module('train-pin-v1')
from scipy.sparse import csr_matrix
import numpy as np
src=v1.root
dest=Path('.cache')/sys.argv[2]
assert re.fullmatch('r21-[a-z0-9-]+',sys.argv[2]) and re.fullmatch('r21-(t1a|unit[0-9]+)',src.name)
dest.mkdir()
def save(name,data):
    (dest/name).write_text(json.dumps(data,ensure_ascii=False,indent=1),'utf8')
def load(p):
    return json.loads(p.read_text('utf8'))
prior=load(src.parent/'r21-t1a'/'pin-report.json')
for file in ['train.jsonl','val.jsonl','tasks-train.jsonl','tasks-val.jsonl']:
    if src.name.startswith('r21-unit') and file.endswith('train.jsonl'):
        def records(path):
            return set(path.read_bytes().splitlines())
        assert records(src.parent/'r21-t1a'/file).issubset(records(src/file))
    else:
        assert v1.sha(src/file)==prior['sha256'][file]
def device(c):
    n=len(c['pins'])
    val=str(c.get('value','')).strip().upper()
    if n==2:
        m=re.fullmatch(r'[\d.]+(PF|NF|UF|ΜF|F|UH|NH|MH|Ω|R|K|M|OHM|)',val)
        if m:return 'two-'+m[1]
        return 'two-other'
    if re.match(r'(GD32|STM32|ESP32|CW32)',str(c.get('name','')).upper()):return 'controller'
    if sum(str(p.get('name','')).isdigit() for p in c['pins'])>n*.7:return 'numbered'
    return 'small' if n<=8 else 'medium' if n<=24 else 'large'
def kind(s):
    for label,pattern in [('gnd',r'^(GND|VSS|AGND|DGND|EP$)'),('rail',r'^(VDD|VCC|VBUS|VIN|VBAT|AVDD|DVDD)'),
                          ('gpio',r'^(P[A-Z]\d|IO\d|GPIO)'),('clock',r'CLK|OSC|XTAL|XIN|XOUT|SCL|SCK'),
                          ('ctrl',r'RST|BOOT|RESET|^EN$|^CS$'),('num',r'^\d+$'),('data',r'SDA|MOSI|MISO|RX|TX|D[+-]')]:
        if re.search(pattern,s):return label
    return 'other'
def ident(r):
    return r['boardId'],r.get('pcbId')
def ref(e):
    return e['id'].rsplit('.',1)[0]
def token(c):
    return tuple(sorted((str(p.get('number')),str(p.get('name'))) for p in c['pins']))
inventory={}
def enrich(split,visible=None,hide_component=False):
    tasks=v1.read(split)
    nets=[json.loads(l) for l in (src/(split+'.jsonl')).read_text('utf8').splitlines()]
    idx={}; other=defaultdict(list); symbols={}
    for b in sorted({t['board'] for t in tasks}):
        assert re.fullmatch('epro_[0-9a-f]{12}',b)
        pages=load(src/(b+'.json'))['pages']
        inventory[b]=dict(split=split,parts=set(),nets=set(),pairs=set())
        for page in pages:
            for c in page['components']:
                if c.get('lcscPart'):
                    inventory[b]['parts'].add(c['lcscPart'])
                    symbols[b,page['source']['page'],c['designator'],c['symbol'],c['part']]=c
    for r in nets:
        b,pcb=ident(r)
        ends=r['endpoints']
        key=b,pcb,tuple(e['id'] for e in ends)
        assert key not in idx
        idx[key]=ends
        inv=inventory[b]
        labels=sorted((e['part'],e['pin']) for e in ends)
        inv['nets'].add(tuple(labels))
        inv['pairs'].update(itertools.combinations(labels,2))
        for e in ends:
            other[b,pcb,ref(e)].append((key,e,ends))
    groups=defaultdict(list)
    for t in tasks:
        b=t['board']; pcb=t.get('pcb')
        key=b,pcb,tuple(t['origin'])
        ends=idx[key]
        def component(e):
            return symbols[b,e['page'],ref(e),e['symbol'],e['unit']]
        target=next(e for e in ends if ref(e)==t['target'])
        c=component(target)
        types={p['number']:str(p.get('type','?')) for p in c['pins']}
        for i,p in enumerate(t['candidates']):
            p['type']=t['unitTypes'][i] if 'unitTypes' in t else types[t['numbers'][i]]
            p['kind']=kind(p['name'])
        peerends=[e for e in ends if ref(e)!=t['target']]
        ctx={'target='+device(c),'arity='+str(min(5,len(peerends)))}
        for e in peerends:
            cp=component(e)
            ctx.add('peerDevice='+device(cp))
            if len(cp['pins'])==2:
                # Only other qualified nets on a peer two-terminal part. Hide target everywhere.
                for k,q,adj in other[b,pcb,ref(e)]:
                    if hide_component and any(ref(a)==t['target'] for a in adj):continue
                    if visible is not None and k not in visible:continue
                    if k==key or q['pin']==e['pin'] or q['page']!=e['page'] or q['symbol']!=e['symbol']:continue
                    for a in adj:
                        if ref(a) not in (ref(e),t['target']):
                            ctx.add('far='+kind(str(a['name']).upper()))
                            ctx.add('farDevice='+device(component(a)))
        t['context']=sorted(ctx)
        groups[tuple((p['name'],p['type']) for p in t['candidates']),tuple(sorted(set(p['name'] for p in t['peers']))),tuple(t['context'])].append(t)
    conflicts=[[{k:t[k] for k in ('board','origin','target','truth','numbers','context')} for t in ts]
               for ts in groups.values() if not set.intersection(*(set(t['truth']) for t in ts))]
    if visible is None:save(split+'-conflicts.json',conflicts)
    print(split,len(tasks),len(groups),'ambiguous',sum(map(len,conflicts)),flush=True)
    return tasks

def audit():
    pairs=[]
    for a,b in itertools.combinations(inventory,2):
        row={'a':a,'b':b,'cross':inventory[a]['split']!=inventory[b]['split']}
        for tag in ['parts','nets','pairs']:
            x,y=inventory[a][tag],inventory[b][tag]
            row[tag]=[len(x&y),len(x|y)]
        pairs.append(row)
    save('overlap.json',pairs)
    assert all(not r['nets'][0] for r in pairs if r['cross'])
    print('cross pairs',sum(r['pairs'][0] for r in pairs if r['cross']))
    print('Liang',next(r for r in pairs if {r['a'],r['b']}=={'epro_10d7a40488b7','epro_9c0b0209a966'}))

base_features=v1.features
def contextual(t,p):
    f=set(base_features(t,p))
    f.update(['kind='+p['kind'],'type='+p['type']])
    for k in t['context']:
        f.update([k,k+'>'+p['kind'],k+'@'+p['type']])
    for q in t['peers']:
        f.add('matchKind='+kind(q['name'])+'>'+p['kind'])
    return tuple(sorted(f))
def sparse_matrix(rows,vocab):
    indices={s:i for i,s in enumerate(vocab)}
    unique={}; inv=[]
    for t in rows:
        for p in t['candidates']:
            f=tuple(indices[k] for k in v1.features(t,p) if k in indices)
            inv.append(unique.setdefault(f,len(unique)))
    cols=[k for row in unique for k in row]
    ptr=np.cumsum([0]+list(map(len,unique)))
    return csr_matrix((np.ones(len(cols)),cols,ptr),shape=(len(unique),len(indices))),np.array(inv)
v1.matrix=sparse_matrix
v1.root=dest
def fold(t):
    return 'liang' if t['board'] in {'epro_10d7a40488b7','epro_9c0b0209a966'} else t['family']
def run_cv(train):
    folds=sorted({fold(t) for t in train})
    assert len(folds)==8
    cv=[]
    for f in folds:
        trainfold=[t for t in train if fold(t)!=f]
        test=[t for t in train if fold(t)==f]
        cv.extend(v1.evaluate(v1.fit(trainfold),test))
    return cv
def train_v2():
    v1.root=src
    train=enrich('train')
    v1.root=dest
    results={}
    for name,fn in [('base',base_features),('v2',contextual)]:
        v1.features=fn
        results[name]=v1.report(name,run_cv(train))
    model=v1.fit(train)
    model['trainingHash']=v1.sha(src/'tasks-train.jsonl')
    save('pin-v2.json',model)
    v1.root=src
    val=enrich('val')
    audit()
    v1.root=dest
    results['val']=v1.report('val',list(v1.evaluate(load(dest/'pin-v2.json'),val)))
    results['hashes']={p.name:v1.sha(p) for p in [Path(__file__),Path(v1.__file__),dest/'pin-v2.json',*sorted(src.glob('epro_*.json'))]}
    save('report.json',results)
if __name__=='__main__':train_v2()

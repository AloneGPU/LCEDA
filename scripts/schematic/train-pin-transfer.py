"""OOF-only selection. No testing on the historical holdout; no EDA writes."""
from importlib import import_module
import re
g=import_module('train-pin-grouped')
v,m=g.v,g.m
np=v.np

def semantic(name):
    if re.match(r'^(?:[ADP]?GND|VSS|AGND|PGND|DGND)',name):return 'return'
    if re.match(r'^(?:VCC|VDD|VBAT|AVDD|DVDD|VSYS|VIN$|VBUS$|[35]V)',name):return 'supply'
    if re.match(r'^(?:EN($|[/_])|CTRL|SHDN|ENABLE|RESET|NRST|RST|BOOT[01])',name):return 'control'
    if re.match(r'^(?:FB$|VCAP|VREF|SW$|LX$|BST$|BOOT$)',name):return 'regulator'
    if re.match(r'^(?:DP|D\+|UD\+|USB_DP)\d*$',name):return 'dp'
    if re.match(r'^(?:DM|DN|D-|UD-|USB_DM)\d*$',name):return 'dm'
    if re.match(r'^(?:SCL|SDA|TXD?|RXD?)\d*$',name):return name[:2]
    return v.kind(name)

def compact(t,p):
    # No raw library Pin Type, no part number or pin ordinal. Preserve old name priors.
    f=set(v.base_features(t,p))
    role=semantic(p['name'])
    f.add('class='+role)
    for q in t['peers']:
        far=semantic(q['name'])
        f.add('link='+far+'>'+role)
        if far==role and far not in ('other','num','gpio'):f.add('same_function')
    for s in t['context']:
        if s.startswith(('peerDevice=','far=','arity=')):f.add(s+'>'+role)
    return tuple(sorted(f))

functions={'names':v.base_features,'context':v.contextual,'compact':compact}
def score(fit,ev,save=False):
    result={}
    known={t['signature'] for t in fit}
    for t in ev:t['novel']=t['signature'] not in known
    for label,fn in functions.items():
        m.features=fn
        models=[m.fit(fit,seed) for seed in (42,137)]
        if save:v.save(label+'-members.json',models)
        result[label]=np.mean([m.predict_scores(mod,ev) for mod in models],axis=0)
    return result,models[0]

def evaluate(items,values,model,weights):
    scores=sum(w*values[k] for k,w in zip(functions,weights))
    return [dict(r,pcb=t.get('pcb'),novel=t['novel'],fold=v.fold(t),options=len(t['numbers']))
            for t,r in zip(items,m.evaluate(model,items,scores),strict=True)]
def metrics(rows):
    def stats(rr):
        return {k:sum(r['mlp'][k] for r in rr) for k in ('hit','top3','covered')}|{'n':len(rr)}
    by={f:stats([r for r in rows if r['fold']==f]) for f in sorted({r['fold'] for r in rows})}
    macros={k:np.mean([a[k]/a['n'] for a in by.values()]) for k in ('hit','top3')}
    return dict(total=stats(rows),unseen=stats([r for r in rows if r['novel']]),macro=macros,folds=by)

if __name__=='__main__':
    train,ts=g.dataset('train')
    folds=[]
    for group in sorted({v.fold(t) for t in train}):
        fit=[t for t in train if v.fold(t)!=group]
        ev=[t for t in train if v.fold(t)==group]
        folds.append((ev,*score(fit,ev)))
        print('fold',group,len(ev),flush=True)
    grid=[]
    for a in (4,3,2,1,0):
        for b in range(5-a):
            w=[a/4,b/4,(4-a-b)/4]
            cv=[r for part,scores,model in folds for r in evaluate(part,scores,model,w)]
            result=metrics(cv)
            if not grid:base=result
            ok=all(result[k][metric]>=base[k][metric] for k in ['total','unseen','macro'] for metric in ['hit','top3'])
            grid.append(dict(weights=w,eligible=ok,**result))
    best=max((r for r in grid if r['eligible']),key=lambda r:(r['macro']['hit'],r['unseen']['hit'],r['total']['hit']))
    v.save('selection.json',dict(training=ts,seeds=[42,137],order=list(functions),grid=grid,selected=best))
    print('frozen',best['weights'],best['total'],best['unseen'],flush=True)
    val,vs=g.dataset('val')
    values,model=score(train,val,True)
    result={}
    for tag,w in [('names',[1,0,0]),('context',[0,1,0]),('compact',[0,0,1]),('selected',best['weights'])]:
        rr=evaluate(val,values,model,w)
        result[tag]=metrics(rr)
        v.save(tag+'-validation.json',rr)
        print(tag,result[tag]['total'],result[tag]['unseen'])
    v.audit()
    v.save('transfer-report.json',dict(validation=vs,metrics=result,hashes={str(p):m.sha(p) for p in [
        v.Path(__file__),v.Path(g.__file__),v.Path(v.__file__),v.Path(m.__file__),g.store/'train.jsonl',
        g.store/'val.jsonl',v.src/'tasks-train.jsonl',v.src/'tasks-val.jsonl',v.dest/'selection.json',*v.dest.glob('*-members.json')]}))
    

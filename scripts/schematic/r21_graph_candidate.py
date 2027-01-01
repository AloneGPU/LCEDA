"""Offline one-hop pin graph experiment. No EDA writes or model promotion."""
import json, re, hashlib, collections, sys
from pathlib import Path
import torch
from torch import nn
import r21s_quality as quality
import r21u_train as baseline

OUT = Path('.cache/r21-graph-candidate')
def tokens(pin):
    name=str(pin.get('name') or '').upper().strip()
    if name.isdecimal():
        name='<numeric>'
    return ['role='+str(pin.get('role','')), 'name='+name, 'family='+re.sub(r'\d+', '#', name)]

def encode(samples, vocab):
    # Separate neighborhoods: exposed peer pins, other pins of target package.
    def ids(p):
        return [vocab.get(k,0) for k in tokens(p)]
    candidates, peers, targets, aux, owners, offsets=[],[],[],[],[],[0]
    for i,t in enumerate(samples):
        for p in t['peers']:
            peers.append(ids(p))
            targets.append(i)
        for c in t['candidates']:
            candidates.append(ids(c))
            owners.append(i)
            aux.append([float(bool(c.get(k))) for k in ('same','opposite','match','veto')])
        offsets.append(len(owners))
    return (torch.tensor(candidates),torch.tensor(peers,dtype=torch.long).reshape(-1,3),
            torch.tensor(targets,dtype=torch.long),torch.tensor(owners),torch.tensor(aux),offsets)

class PinGraph(nn.Module):
    def __init__(self,size):
        super().__init__()
        self.emb=nn.Embedding(size,24,padding_idx=0)
        self.rank=nn.Sequential(nn.Linear(24*4+4,48),nn.ReLU(),nn.Dropout(.12),nn.Linear(48,1))
    def forward(self,data):
        cand,peer,pi,ci,aux,offset=data
        x=self.emb(cand).sum(1)
        def pool(h,idx):
            sums=h.new_zeros(len(offset)-1,h.size(1)).index_add_(0,idx,h)
            return sums/torch.bincount(idx,minlength=len(offset)-1).clamp_min(1).unsqueeze(1)
        msg=pool(self.emb(peer).sum(1),pi)[ci]
        package=pool(x,ci)[ci]
        return self.rank(torch.cat([x,msg,x*msg,package,aux],1)).flatten().masked_fill(aux[:,3].bool(),-1e6)

def loss(logit,inputs,labels):
    owner,offset=inputs[3],inputs[5]
    peak=logit.new_full((len(offset)-1,),-1e6).scatter_reduce_(0,owner,logit.detach(),'amax')
    scaled=logit-peak[owner]
    den=peak.new_zeros(peak.shape).index_add_(0,owner,scaled.exp()).clamp_min(1e-8)
    return -((scaled-den[owner].log())*labels).sum()/len(peak)

def run():
    torch.set_num_threads(2)
    torch.use_deterministic_algorithms(True)
    OUT.mkdir(parents=True,exist_ok=True)
    quality.D=OUT
    data,sy=baseline.load_training_data()
    folds,_=baseline.tr.make_family_folds(data,k=4)
    groups=quality.groups(sy)
    report=[]
    corpus=hashlib.sha256()
    for t in data:
        corpus.update(json.dumps([t['board'],t.get('pcb'),t['target'],t['family'],sorted(t.get('origin',[])),t['numbers'],sorted(t['truth']),
            [tokens(p) for p in t['peers']],[[tokens(c),*[bool(c.get(k)) for k in ('same','opposite','match','veto')]] for c in t['candidates']],
            groups.get(quality.b.g.key(t)[:3],{})],sort_keys=True).encode())
    for fold in range(4):
        train=[t for t in data if folds[t['family']]!=fold]
        test=[t for t in data if folds[t['family']]==fold and t['family'].startswith('ext_')]
        if not test: continue
        assert not {t['board'] for t in train}&{t['board'] for t in test}
        vocab={k:i+1 for i,k in enumerate(sorted({k for t in train for p in [*t['peers'],*t['candidates']] for k in tokens(p)}))}
        x=encode(train,vocab)
        y=torch.tensor([float(j in t['truth'])/len(t['truth']) for t in train for j in range(len(t['numbers']))])
        torch.manual_seed(42)
        model=PinGraph(len(vocab)+1)
        moments=[(torch.zeros_like(p),torch.zeros_like(p)) for p in model.parameters()]
        for epoch in range(32):
            model.zero_grad()
            cost=loss(model(x),x,y)
            if not torch.isfinite(cost):raise ValueError('non-finite loss')
            cost.backward()
            # Explicit AdamW avoids loading unrelated native ONNX plugins via Dynamo.
            step=epoch+1
            with torch.no_grad():
                for p,(m,v) in zip(model.parameters(),moments):
                    m.lerp_(p.grad,.1)
                    v.mul_(.999).addcmul_(p.grad,p.grad,value=.001)
                    p.mul_(1-.009*.01).addcdiv_(m,(v/(1-.999**step)).sqrt()+1e-8,value=-.009/(1-.9**step))
        model.eval()
        z=encode(test,vocab)
        with torch.inference_mode():
            logits=model(z)
        for t,start,end in zip(test,z[-1],z[-1][1:]):
            vec=logits[start:end]
            selected=[i for i in range(len(vec)) if vec[i]>-1e5 and vec[i]>=vec.max()-0.20]
            order=sorted([i for i in range(len(vec)) if vec[i]>-1e5],key=lambda j:-float(vec[j]))
            report.append(dict(fold=fold,family=t['family'],key=hashlib.sha256(json.dumps([t['board'],t.get('pcb'),t['target'],sorted(t.get('origin',[]))]).encode()).hexdigest(),
                scope=hashlib.sha256(json.dumps([t['board'],t.get('pcb'),t['target']]).encode()).hexdigest(),
                groups=list(groups.get(quality.b.g.key(t)[:3],{}).values()),
                scores={str(n):float(score) for n,score in zip(t['numbers'],vec,strict=True) if score>-1e5},
                names={str(n):c.get('name') for n,c in zip(t['numbers'],t['candidates'])},
                peers=[p.get('name') for p in t['peers']],pred=[str(t['numbers'][i]) for i in selected],
                gold=[str(t['numbers'][i]) for i in t['truth']],top3=bool(set(order[:3])&set(t['truth'])),multi=len(t['truth'])>1,hit=set(selected)==set(t['truth']),issued=bool(selected)))
        torch.save(dict(vocab=vocab,state=model.state_dict()),OUT/f'fold-{fold}.pt')
        print('fold',fold,'train',len(train),'test',len(test),flush=True)
    assert len({r['key'] for r in report})==len(report)>0
    result=dict(n=len(report),families=len({r['family'] for r in report}),hits=sum(r['hit'] for r in report),
        multi=sum(r['multi'] for r in report),full=sum(r['multi'] and r['hit'] for r in report),
        issued=sum(r['issued'] for r in report),top3_any=sum(r['top3'] for r in report),
        corpus=corpus.hexdigest(),seed=42,epochs=32,mode='shadow-only',promoted=False)
    (OUT/'oof.json').write_text(json.dumps(report))
    (OUT/'metrics.json').write_text(json.dumps(result,indent=2))
    print(result)
if __name__=='__main__':
    run()


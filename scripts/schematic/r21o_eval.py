"""Prediction and label-side evaluation are separate stages."""
import json,sys
from collections import defaultdict,Counter
from statistics import mean
import r21o_model as o
import r21n_train as tr
import r21n_run as pre
from r21o_ledger import D,B,read,key,save
from r21m_data import r,b,sig
import numpy as np

def predict(items,sy,blind):
 g=o.n.group_map_strict(sy)
 zk=tr.compute_base_t2k_scores(items)
 zl=r.logits(read(D.parent/'r21l/models.json'),items,tr.l.features)
 zo=o.score(items,g,read(D/'models.json'))
 w=read(D/'cv.json')['pick']['w']
 z=w[0]*zk+w[1]*zl+w[2]*zo
 preds={'o':o.infer(items,g,sy,z),'relaxed':o.infer(items,g,sy,z,False)}
 if blind:
  gm=tr.m.group_map(sy)
  zm=tr.m.scores(items,gm,read(D.parent/'r21m/models.json'))
  preds['m']=tr.m.inference(items,gm,sy,0.75*zk+0.25*zm)
  zn=o.n.score_n(items,g,read(D.parent/'r21n/models.json'))
  cfg=read(D.parent/'r21n/model-manifest.json')
  a=cfg['weights']
  preds['t2n_strict']=o.n.constrained_inference_n(items,g,sy,a['w_k']*zk+a['w_l']*zl+a['w_n']*zn,temp=cfg['temp'])[0]
 return preds

def run(ids,prior,out,blind):
 out.mkdir(exist_ok=False)
 for i in ids:
  ts,sy=tr.m.sample(i,prior)
  if not ts:continue
  masked=[dict(t,truth=[],origin=[e for e in t['origin'] if e.rsplit('.',1)[0]!=t['target']]) for t in ts]
  preds=predict(masked,sy,blind)
  cases=[]
  for j,t in enumerate(masked):
   names={p['number']:p['name'] for c in sy.get(b.g.key(t)[:3],[]) for p in c['pins']}
   cases.append(dict(target=t['target'],pcb=t['pcb'],peers=t['origin'],names=names,peerNames=[p['name'] for p in t['peers']],**{k:sorted(v[j] or []) for k,v in preds.items()}))
  pre.put_once(out/f'{i}.json',cases)

def metrics(rows,k):
 by=defaultdict(list);owners=defaultdict(list)
 for j,t in enumerate(rows):
  by[t['index']].append(t[k]==t['gold'])
  for pin in t[k]:owners[key(t)[:3]+(pin,)].append(j)
 hit=sum(sum(x) for x in by.values())
 issued=sum(bool(t[k]) for t in rows)
 multi=[t for t in rows if len(t['gold'])>1]
 splits=[];danger=[]
 for t in multi:
  ids={j for pin in t['gold'] for j in owners.get(key(t)[:3]+(pin,),[])}
  if len(ids)>1:splits.append([t['index'],t['target'],t['gold']])
 for t in rows:
  roles={o.n.detailed_role(p) for p in t['peerNames']}
  for pin in t[k]:
   role=o.n.detailed_role(t['names'].get(pin,''))
   if ((role in ('ground','domain_ground') and roles&{'supply','output','switch'}) or
       (role in ('supply','switch') and roles&{'ground','domain_ground'}) or
       (role in ('enable_config','feedback') and 'switch' in roles) or
       (role=='switch' and 'supply' in roles)):
    danger.append([t['index'],t['target'],pin])
 largest=max(by,key=lambda x:len(by[x]))
 return dict(n=len(rows),hit=hit,issued=issued,wrong=issued-hit,abstain=len(rows)-issued,
  multi=len(multi),full=sum(t[k]==t['gold'] for t in multi),split=splits,conflict=sum(len(x)-1 for x in owners.values()),
  riskFlags=danger,macro=mean(mean(x) for x in by.values()),projects={i:[sum(x),len(x)] for i,x in by.items()},
  dropLargest=[hit-sum(by[largest]),len(rows)-len(by[largest])])

def merge(rows,out):
 by=Counter()
 for t in rows:
  i=t['index']
  if by[i]==0:cases=read(out/f'{i}.json')
  q=cases[by[i]];by[i]+=1
  assert q['target']==t['target'] and q['pcb']==t['pcb'] and q['peers']==[e for e in t['origin'] if e.rsplit('.',1)[0]!=t['target']]
  t.update(q)
 return rows

def history():
 out=D/'regression';out.mkdir(exist_ok=False)
 allrows=[];report={}
 for start in [1001,901,1]:
  rows=read(B/f'{start}.json')
  ids=list(dict.fromkeys(t['index'] for t in rows))
  before=tr.m.prior_to(start)
  sub=out/str(start)
  sub.mkdir()
  for i in ([*range(1,29),423,*range(29,38),*range(501,508),*range(521,527),601,*range(701,735)] if start==1 else range(start,max(ids)+1)):
   f=D.parent/f'r21-blind{i}/blind.jsonl'
   if i in ids:
    run([i],before,sub/str(i),False)
    (sub/str(i)/f'{i}.json').rename(sub/f'{i}.json')
   elif f.exists():before.update(map(sig,b.g.rows(f)))
  merge(rows,sub)
  allrows+=rows;report[str(start)]=rows
 lost={key(t) for t in read(B/'lost13.json')}
 report['lost']=[t for t in allrows if key(t) in lost]
 report['906']=[t for t in allrows if t['index']==906]
 report['rest']=[t for t in allrows if 901<=t['index']<=949 and t['index']!=906]
 save('retention.csv',[{f:t[f] for f in ('index','pcb','target','origin','gold','l','m','t2n_strict','o','relaxed')} for t in allrows])
 (D/'regression.json').write_text(json.dumps({s:{k:metrics(v,k) for k in ('m','t2n_strict','o','relaxed')} for s,v in report.items()},indent=2))
if __name__=='__main__':history()

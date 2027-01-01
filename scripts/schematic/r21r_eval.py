"""Frozen policy replay. Neither gold terminal IDs nor target cardinality are model inputs."""
from r21o_eval import tr,read,key,save as oldsave,pre,o,r,b,sig,np,metrics,merge
from r21p_policy import infer
from pathlib import Path
import json,csv,ast
from r21q_policy import infer as qinfer
from r21q_quality import groups as qgroups
Q=Path('.cache/r21q')
D=Path('.cache/r21r')
from r21r_policy import infer as rinfer
import r21r_model as model
from r21r_quality import groups as rgroups
P=D.parent/'r21p'
OLD=D.parent/'r21o'
def save(name,rows):
 with (D/name).open('w',encoding='utf-8-sig',newline='') as f:
  w=csv.DictWriter(f,fieldnames=rows[0]);w.writeheader();w.writerows(rows)

def predict(ts,sy,blind):
 items=[dict(t,truth=[],origin=[e for e in t['origin'] if e.rsplit('.',1)[0]!=t['target']]) for t in ts]
 g=o.n.group_map_strict(sy)
 zr=model.score(items,rgroups(sy),read(D/'models.json'))
 preds={'r':rinfer(items,sy,zr,read(D/'cv.json')['pick']['margin'])}
 if blind:
  zq=o.score(items,qgroups(sy),read(Q/'models.json'))
  preds['q']=qinfer(items,sy,zq,read(Q/'cv.json')['pick']['margin'])
  zk=tr.compute_base_t2k_scores(items)
  zl=r.logits(read(D.parent/'r21l/models.json'),items,tr.l.features)
  zp=o.score(items,g,read(P/'models.json'))
  a,c,d=read(P/'cv.json')['pick']['w']
  preds['p']=infer(items,sy,a*zk+c*zl+d*zp)
  gm=tr.m.group_map(sy)
  zm=tr.m.scores(items,gm,read(D.parent/'r21m/models.json'))
  preds['m']=tr.m.inference(items,gm,sy,0.75*zk+0.25*zm)
  zn=o.n.score_n(items,g,read(D.parent/'r21n/models.json'))
  cfg=read(D.parent/'r21n/model-manifest.json')
  w=cfg['weights']
  preds['t2n_strict']=o.n.constrained_inference_n(items,g,sy,w['w_k']*zk+w['w_l']*zl+w['w_n']*zn,temp=cfg['temp'])[0]
  preds['o']=o.infer(items,g,sy,o.score(items,g,read(OLD/'models.json')))
 cases=[]
 for j,t in enumerate(items):
  names={p['number']:p['name'] for part in sy.get(b.g.key(t)[:3],[]) for p in part['pins']}
  cases.append(dict(target=t['target'],pcb=t['pcb'],peers=t['origin'],names=names,peerNames=[p['name'] for p in t['peers']],**{k:sorted(v[j] or []) for k,v in preds.items()}))
 return cases

def run(ids,prior,out,blind):
 out.mkdir(exist_ok=False)
 for i in ids:
  ts,sy=tr.m.sample(i,prior)
  if ts:pre.put_once(out/f'{i}.json',predict(ts,sy,blind))

def history():
 hist={}
 for i in [1,901,1001]:
  hist[i]=merge(read(OLD/f'baseline/{i}.json'),OLD/'regression'/str(i))
 hist[1101]=[]
 for t in csv.DictReader((OLD/'blind-cases.csv').open(encoding='utf-8-sig')):
  hist[1101].append(dict(index=int(t['index']),pcb=t['pcb'],target=t['target'],**{k:ast.literal_eval(t[k]) for k in ('origin','gold','m','t2n_strict','o')}))
 for t in csv.DictReader((P/'blind-cases.csv').open(encoding='utf-8-sig')):
  hist.setdefault(1201,[]).append(dict(index=int(t['index']),pcb=t['pcb'],target=t['target'],**{k:ast.literal_eval(t[k]) for k in ('origin','gold','m','t2n_strict','o','p')}))
 frozen={(int(t['index']),t['pcb'],t['target'],tuple(sorted(ast.literal_eval(t['origin'])))):ast.literal_eval(t['p']) for t in csv.DictReader((P/'regression.csv').open(encoding='utf-8-sig'))}
 for cohort in [1,901,1001,1101]:
  for t in hist[cohort]:t['p']=frozen[key(t)]
 frozen_q={(int(t['index']),t['pcb'],t['target'],tuple(sorted(ast.literal_eval(t['origin'])))):ast.literal_eval(t['q']) for t in csv.DictReader((Q/'regression.csv').open(encoding='utf-8-sig'))}
 for cohort in hist.values():
  for t in cohort:t['q']=frozen_q[key(t)]
 for t in csv.DictReader((Q/'blind-cases.csv').open(encoding='utf-8-sig')):
  hist.setdefault(1301,[]).append(dict(index=int(t['index']),pcb=t['pcb'],target=t['target'],**{k:ast.literal_eval(t[k]) for k in ('origin','gold','m','t2n_strict','o','p','q')}))
 rows=[]
 for start in [1301,1201,1101,1001,901,1]:
  before=tr.m.prior_to(start)
  seen={t['index'] for t in hist[start]}
  for i in ([*range(1,29),423,*range(29,38),*range(501,508),*range(521,527),601,*range(701,735)] if start==1 else range(start,max(seen)+1)):
   f=D.parent/f'r21-blind{i}/blind.jsonl'
   if i not in seen:
    if f.exists():before.update(map(sig,b.g.rows(f)))
    continue
   ts,sy=tr.m.sample(i,before)
   pred=predict(ts,sy,False)
   original=[t for t in hist[start] if t['index']==i]
   for t,q in zip(original,pred,strict=True):
    assert (q['target'],q['pcb'])==(t['target'],t['pcb'])
    assert sorted(q['peers'])==sorted(e for e in t['origin'] if e.rsplit('.',1)[0]!=t['target'])
    t.update(q);rows.append(t)
  print('finished',start,len(rows),flush=True)
 assert len(rows)==6341
 lost={key(t) for t in read(OLD/'baseline/lost13.json')}
 hist['lost']=[t for t in rows if key(t) in lost]
 for i in (906,1127):hist[str(i)+'-single']=[t for t in rows if t['index']==i]
 hist['u4']=[t for t in rows if t['index']==1127 and t['target']=='U4']
 save('regression.csv',[{k:t[k] for k in ['index','pcb','target','origin','gold','m','t2n_strict','o','p','q','r']} for t in rows])
 (D/'regression.json').write_text(json.dumps({s:{k:metrics(v,k) for k in ('m','t2n_strict','o','p','q','r')} for s,v in hist.items()},indent=2))
if __name__=='__main__':history()

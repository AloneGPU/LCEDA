import r21n_train as tr
import r21o_model as o
from r21o_ledger import D as OLD,read
from r21p_policy import infer
D=OLD.parent/"r21p"
from collections import Counter
import numpy as np,json,hashlib
from r21m_data import b,r
def train():
 data,syms,_=tr.load_training_1554()
 assert len(data)==1554
 prior=tr.m.prior_to(1051)
 added={}
 for i,status in read(OLD/'train/states.json').items():
  if status!='ready':continue
  ts,sy=tr.m.sample(int(i),prior)
  assert not syms.keys()&sy.keys()
  for t in ts:t.update(split='train',family='ext_'+i)
  syms.update(sy);data+=ts;added[i]=len(ts)
 print('new',added,flush=True)
 groups=o.n.group_map_strict(syms)
 folds,_=tr.make_family_folds(data,k=4)
 def fit(ts):
  cc=o.n.compressed_strict(ts,groups,True)
  cnt=Counter(t['family'] for t in cc)
  b.m.features=o.features
  weights=np.array([max(1,cnt[t['family']]/35)**-.75 for t in cc])
  return [b.m.fit(cc,s,weights) for s in (42,137)]
 ev=[];zo=[]
 for i in range(4):
  test=[t for t in data if folds[t['family']]==i and t['family'].startswith('ext_')]
  if not test:continue
  mods=fit([t for t in data if folds[t['family']]!=i])
  ev+=test;zo.extend(o.score(test,groups,mods))
  print('fold',i,len(test),flush=True)
 zk=tr.compute_base_t2k_scores(ev)
 zl=r.logits(read(D.parent/'r21l/models.json'),ev,tr.l.features)
 trials=[]
 for w in [(0.75,0,0.25),(0.5,0.25,0.25),(0.25,0.25,0.5),(0.25,0.5,0.25),(0,0,1)]:
  z=w[0]*zk+w[1]*zl+w[2]*np.array(zo)
  pred=infer(ev,syms,z)
  metrics=tr.eval_metrics(ev,pred,groups,z)
  metrics['multiFull']=sum(len(t['truth'])>1 and set(ch or [])=={t['numbers'][j] for j in t['truth']} for t,ch in zip(ev,pred))
  trials.append(dict(w=w,**metrics))
 pick=max(trials,key=lambda a:(-a['dangerous'],-a['conflicts'],a['macroHitRate']+a['hitRate']-a['splits']/a['n']+a['multiFull']/a['n']))
 models=fit(data)
 raw=json.dumps(models).encode()
 (D/'models.json').write_bytes(raw)
 (D/'cv.json').write_text(json.dumps(dict(total=len(data),added=added,folds=folds,trials=trials,pick=pick,seeds=[42,137],sha=hashlib.sha256(raw).hexdigest()),indent=2))
 print('pick',pick)
if __name__=='__main__':train()

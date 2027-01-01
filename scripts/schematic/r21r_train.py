import r21n_train as tr
import r21r_model as o
from r21o_ledger import D as OLD,read
from r21r_policy import infer
import r21r_quality as quality
D=OLD.parent/"r21r"
from collections import Counter
import numpy as np,json,hashlib
from r21m_data import b,r
def train():
 import r21r_data
 data,syms=r21r_data.train()
 groups=quality.groups(syms)
 folds,_=tr.make_family_folds(data,k=4)
 def fit(ts):
  cc=o.n.compressed_strict(ts,groups,True)
  cnt=Counter(t['family'] for t in cc)
  b.m.features=o.features
  weights=np.array([max(1,cnt[t['family']]/60)**-.55 for t in cc])
  return [b.m.fit(cc,s,weights) for s in (42,137)]
 ev=[];zo=[]
 for i in range(4):
  test=[t for t in data if folds[t['family']]==i and t['family'].startswith('ext_')]
  if not test:continue
  mods=fit([t for t in data if folds[t['family']]!=i])
  ev+=test;zo.extend(o.score(test,groups,mods))
  print('fold',i,len(test),flush=True)
 z=np.array(zo)
 trials=[]
 for margin in [99,2,1,0.5,0]:
  pred=infer(ev,syms,z,margin)
  metrics=tr.eval_metrics(ev,[a or None for a in pred],groups,z)
  metrics['multiFull']=sum(len(t['truth'])>1 and set(ch or [])=={t['numbers'][j] for j in t['truth']} for t,ch in zip(ev,pred))
  trials.append(dict(margin=margin,**metrics))
 pick=max(trials,key=lambda a:(-a['dangerous'],-a['conflicts'],a['macroHitRate']+a['hitRate']+0.45*a['precisionOnIssued']-a['splits']/a['n']+a['multiFull']/a['n']))
 models=fit(data)
 raw=json.dumps(models).encode()
 (D/'models.json').write_bytes(raw)
 (D/'cv.json').write_text(json.dumps(dict(total=len(data),quality=read(D/"quality.json"),folds=folds,trials=trials,pick=pick,seeds=[42,137],sha=hashlib.sha256(raw).hexdigest()),indent=2))
 print('pick',pick)
if __name__=='__main__':train()

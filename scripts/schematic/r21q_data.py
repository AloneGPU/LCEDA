import r21n_train as tr
import r21o_model as o
from r21o_ledger import D as OLD,read
from r21p_policy import infer
D=OLD.parent/"r21q"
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
 from r21q_quality import gate
 return gate(data,syms),syms
if __name__=='__main__':train()

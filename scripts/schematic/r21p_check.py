from pathlib import Path
import json
from r21o_eval import tr,read,D,o
from r21p_policy import infer
def check():
 items,syms=tr.m.sample(1127,tr.m.prior_to(1127))
 masked=[dict(t,truth=[],origin=[e for e in t['origin'] if e.rsplit('.',1)[0]!=t['target']]) for t in items]
 z=o.score(masked,o.n.group_map_strict(syms),read(D/'models.json'))
 a=infer(masked,syms,z)
 out=[]
 for t,pred in zip(items,a):
  if t['target']=='U4':
   gold=sorted(t['numbers'][j] for j in t['truth'])
   out.append([t['pcb'],gold,pred])
 print(out)
 (D.parent/'r21p/check.json').write_text(json.dumps(out))
if __name__=='__main__':check()

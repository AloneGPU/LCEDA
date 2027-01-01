"""Post-seal independent CSV counter; no model imports."""
import ast,csv,json,hashlib,statistics
from collections import Counter,defaultdict
from pathlib import Path
D=Path('.cache/r21r')
read=lambda p:json.loads((D/p).read_bytes())
lock=read('lock.json')
assert all(hashlib.sha256(Path(p).read_bytes()).hexdigest()==v for p,v in lock['hashes'].items())
assert all(hashlib.sha256(Path(p).read_bytes()).hexdigest()==v for p,v in read('sealed.json').items())
report=read('blind-report.json')
a=list(csv.DictReader((D/'blind-cases.csv').open(encoding='utf-8-sig')))
for t in a:
 for k in ['gold','origin',*report]:t[k]=ast.literal_eval(t[k])
 assert sorted(e.split('.')[-1] for e in t['origin'] if e.rsplit('.',1)[0]==t['target'])==t['gold']
scores={}
for k,v in report.items():
 hits=Counter();ns=Counter();groups=defaultdict(list)
 for t in a:
  i=int(t['index']);ns[i]+=1;hits[i]+=int(t[k]==t['gold'])
  groups[i,t['pcb'],t['target']].append(t)
 splits=sum(sum(bool(set(t['gold'])&set(u[k])) for u in group)>1 for group in groups.values() for t in group if len(t['gold'])>1)
 assert splits==len(v['split'])
 assert v['hit']==sum(hits.values()) and v['n']==len(a)
 assert v['full']==sum(t[k]==t['gold'] and len(t['gold'])>1 for t in a)
 assert v['issued']==sum(bool(t[k]) for t in a)
 assert abs(statistics.mean(hits[i]/ns[i] for i in ns)-v['macro'])<1e-9
 scores[k]=dict(n=len(a),projects=len(ns),hits=v['hit'],issued=v['issued'],multi=v['multi'],full=v['full'],split=splits,macro=v['macro'],drop=v['dropLargest'],flags=len(v['riskFlags']),conflict=v['conflict'])
 print(k,scores[k])
assert len(lock['projects'])==len(read('blind/states.json'))==len(read('available-frozen.json'))
print('unique peer duties',len({(t['index'],t['pcb'],tuple(sorted(t['origin']))) for t in a}))
(D/'verified.json').write_text(json.dumps(scores,indent=2))

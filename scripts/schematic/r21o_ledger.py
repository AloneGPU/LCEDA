import csv,json,hashlib
from pathlib import Path
from collections import defaultdict
D=Path('.cache/r21o')
B=D/'baseline'
def read(f):return json.loads(f.read_bytes())
def save(name,rows):
 with (D/name).open('w',encoding='utf-8-sig',newline='') as f:
  w=csv.DictWriter(f,fieldnames=rows[0]);w.writeheader();w.writerows(rows)
def key(t):return (t['index'],t['pcb'],t['target'],tuple(sorted(t['origin'])))
def main():
 rows={}; summary={}
 for i in (1,901,1001):
  p=B/f'{i}.json'
  a=read(p)
  assert a==read(B.parent.parent/'r21n-recheck'/p.name)
  summary[i]=[len(a),hashlib.sha256(p.read_bytes()).hexdigest()]
  rows.update((key(t),t) for t in a)
 assert len(rows)==3217
 summary['physical']=sum(v['count'] for v in read(B/'physical.json').values())+len(read(B/'lost13.json'))
 assert summary['physical']==1282
 (D/'baseline.json').write_text(json.dumps(summary,indent=2))
 candidates=defaultdict(list)
 for t in rows.values():candidates[key(t)[:3]].append(t)
 splits=[]
 for t in rows.values():
  if len(t['gold'])<2:continue
  def claims(k):return [(q['gold'],q[k]) for q in candidates[key(t)[:3]] if set(t['gold'])&set(q[k])]
  m,n=claims('m'),claims('t2n_strict')
  if max(len(m),len(n))<=1:continue
  comp=[c for f in Path(f".cache/r21-blind{t['index']}").glob('epro*.json') for p in read(f)['pages'] if p['source']['pcb']==t['pcb'] for c in p['components'] if c['designator']==t['target']]
  splits.append(dict(index=t['index'],pcb=t['pcb'],ref=t['target'],symbol=[c['name'] for c in comp],pins=[(p['number'],p['name']) for c in comp for p in c['pins'] if p['number'] in t['gold']],expected=t['gold'],mClaims=m,nClaims=n,source='physical audit only; no independent wiring contract'))
 save('split-ledger.csv',splits)
 save('lost13.csv',[{**t,'evidence':'missing independent harness or firmware contract'} for t in read(B/'lost13.json')])
 print(summary,len(splits))
if __name__=='__main__':main()


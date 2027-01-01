"""Separate source-net review and outcome accounting. Never edits prediction files."""
import ast,csv,json,hashlib,sys
from collections import Counter,defaultdict
from pathlib import Path
from r21r_quality import D,risks,role
from r21m_ep import documents,attrs
def read(p):return json.loads(p.read_bytes())
def rows(name):
 with (D/name).open(encoding='utf-8-sig') as f:return list(csv.DictReader(f))
def audit(ids,name):
 flags=[];sources={};scanned=0
 for i in ids:
  root=D.parent/f'r21-blind{i}'
  src=root.with_name(root.name+'-input')
  m=read(src/'manifest.jsonl')
  raw=(src/m['fileName']).read_bytes()
  assert hashlib.sha256(raw).hexdigest()==m['sourceHash']
  sources[i]=m['sourceHash']
  symbols=defaultdict(list)
  for pg in read(next(root.glob('epro*.json')))['pages']:
   for c in pg['components']:symbols[pg['source']['pcb'],c['designator']].append(c)
  for (kind,uid),doc in documents(raw).items():
   if kind!='PCB':continue
   ref=attrs(doc);nets=defaultdict(list)
   for k,v in doc['PAD_NET'].items():
    _,parent,num,_=json.loads(k)
    des=ref[parent].get('Designator')
    sy=symbols[uid,des]
    if len(sy)!=1 or not v['padNet']:continue
    c=sy[0];labels=[p['name'] for p in c['pins'] if p['number']==str(num)]
    if len(labels)!=1:continue
    nets[v['padNet']].append(dict(id=f'{des}.{num}',pin=str(num),part=c.get('lcscPart'),name=labels[0]))
   for net,ends in nets.items():
    scanned+=1
    why=risks(ends)
    if why:flags.append(dict(index=i,pcb=uid,net=net,reasons=sorted(why),endpoints=ends))
 (D/name).write_text(json.dumps(dict(sources=sources,scanned=scanned,flags=flags),indent=1))
 print(name,len(sources),scanned,len(flags))
def delta(name):
 a=rows(name+'.csv')
 for t in a:
  for k in ('q','r','gold'):t[k]=ast.literal_eval(t[k])
 out={}
 for k in ('total',*sorted({t['index'] for t in a})):
  b=a if k=='total' else [t for t in a if t['index']==k]
  out[k]=dict(restored=sum(not t['q'] and bool(t['r']) for t in b),restoredCorrect=sum(not t['q'] and t['r']==t['gold'] for t in b),
              toAbstain=sum(bool(t['q']) and not t['r'] for t in b),lost=sum(t['q']==t['gold']!=t['r'] for t in b),
              gained=sum(t['q']!=t['gold']==t['r'] for t in b))
 (D/(name+'-delta.json')).write_text(json.dumps(out,indent=1))
 print(name,out['total'])
if __name__=='__main__':
 if sys.argv[1]=='pre':
  audit([1202,1127,1304,1324],'past-risk.json')
  assert any('local_return_conflict' in f['reasons'] and f['index']==1202 for f in read(D/'past-risk.json')['flags'])
 else:
  audit([int(p.stem) for p in (D/'blind-pred').glob('*.json')],'new-risk.json')
  delta('regression');delta('blind-cases')

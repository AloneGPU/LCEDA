"""One-shot diagnostic. Only run after regression; lock the complete batch before reading content."""
from r21r_eval import *
from collections import defaultdict
import sys
from r21o_ingest import process
from r21p_sources import old,bad
import hashlib,subprocess
def hashes():
 files=[*D.glob('models.json'),D/'cv.json',D/'regression.json',*D.glob('train-selection.json'),D/'available-frozen.json',*__import__('pathlib').Path('scripts/schematic').glob('r21[opqr]_*.py')]
 files+=[Q/'models.json',Q/'cv.json',Q/'lock.json',Path('scripts/schematic/knowledge-r21q-addendum.json'),Path('scripts/schematic/r21r_knowledge.json'),D/'pin-evidence.json',D/'quality-rows.json',D/'past-risk.json',P/'models.json',P/'cv.json',P/'lock.json',Path('scripts/schematic/r21q_knowledge.json'),D/'quality.json',OLD/'models.json',OLD/'cv.json',OLD/'lock.json',Path('docs/R21-T2R-GATE.md')]
 return {**pre.frozen_hashes(),**{str(f):pre.sha_file(f) for f in files}}
def freeze():
 projects=read(D/'available-frozen.json')
 excluded={x['slug'].lower().split('/')[0] for x in read(OLD/'available.json')}|old
 excluded.update(x['slug'].lower().split('/')[0] for x in read(P/'lock.json')['projects'])
 excluded.update(x['slug'].lower().split('/')[0] for x in read(Q/'lock.json')['projects'])
 for x in projects:
  owner=x['slug'].lower().split('/')[0]
  assert owner not in excluded and not bad.search(x['slug']+x['path'])
  excluded.add(owner)
  cmd=['git','--git-dir='+x['gitDir']]
  blob=subprocess.check_output(cmd+['rev-parse',x['commit']+':'+x['path']]).decode().strip()
  import os
  assert subprocess.run(cmd+['cat-file','-e',blob],env=dict(os.environ,GIT_NO_LAZY_FETCH='1'),stderr=subprocess.DEVNULL).returncode!=0,'already local '+x['slug']
 pre.put_once(D/'lock.json',dict(projects=projects,hashes=hashes(),purpose='diagnostic only; no deployment',stop='all frozen projects, no replacement',eligibility='EPRO2 direct consistency + guard, no duplicate hashes or old endpoint signatures, BOM Jaccard <0.45',gate='7 projects,180 tasks,20 multi; all O09 criteria; no unreviewed risk',primary='r'))
def audit():
 rows=[]
 for f in sorted((D/'blind-pred').glob('*.json')):
  i=int(f.stem)
  source=read(D/'blind'/f'{i}-source.json')
  raw=subprocess.check_output(['git','--git-dir='+source['gitDir'],'show',source['commit']+':'+source['path']])
  assert hashlib.sha256(raw).hexdigest()==source['sha']
  nets=defaultdict(list)
  for (kind,uid),doc in pre.ep.documents(raw).items():
   if kind!='PCB':continue
   refs=pre.ep.attrs(doc)
   for k,v in doc['PAD_NET'].items():
    _,parent,num,_=json.loads(k)
    if v['padNet']:nets[uid,v['padNet']].append(f"{refs[parent].get('Designator')}.{num}")
  physical={(u,tuple(sorted(p))) for (u,_),p in nets.items()}
  for q in read(f):
   prefix=q['target']+'.'
   matches=[ends for u,ends in physical if u==q['pcb'] and any(e.startswith(prefix) for e in ends) and sorted(e for e in ends if not e.startswith(prefix))==sorted(q['peers'])]
   assert len(matches)==1,(i,q['target'],len(matches))
   origin=matches[0]
   rows.append(dict(index=i,origin=origin,gold=sorted(e.rsplit('.',1)[1] for e in origin if e.startswith(prefix)),**q))
 assert len(rows)==len({key(t) for t in rows})
 save('blind-cases.csv',rows)
 report={k:metrics(rows,k) for k in ('m','t2n_strict','o','p','q','r')}
 pre.put_once(D/'blind-report.json',report)
 print('scored',len(rows))
if __name__=='__main__':
 if sys.argv[1]=='freeze':freeze()
 lock=read(D/'lock.json')
 assert lock['hashes']==hashes()
 if sys.argv[1]=='get':
  from concurrent.futures import ThreadPoolExecutor
  def fetch(x):
   try:
    subprocess.run(['git','--git-dir='+x['gitDir'],'cat-file','-s',x['commit']+':'+x['path']],timeout=60,check=True,stdout=subprocess.DEVNULL)
   except subprocess.SubprocessError:print('retry in parser',x['slug'])
  with ThreadPoolExecutor(5) as ex:list(ex.map(fetch,lock['projects']))
  process(lock['projects'],1401,D/'blind')
 if sys.argv[1]=='test':
  ids=[int(i) for i,s in read(D/'blind/states.json').items() if s=='ready']
  run(ids,tr.m.prior_to(1401),D/'blind-pred',True)
  pre.put_once(D/'sealed.json',{str(p):pre.sha_file(p) for p in (D/'blind-pred').glob('*.json')})
 if sys.argv[1]=='audit':
  assert all(pre.sha_file(pre.Path(p))==v for p,v in read(D/'sealed.json').items())
  audit()


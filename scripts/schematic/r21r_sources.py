"""Metadata only. Do not fetch design blobs before freezing the selected cohort."""
import json,re,subprocess,urllib.request,urllib.parse,concurrent.futures
from pathlib import Path
from r21n_run import prior_owners_and_hashes,forbid_re,read
D=Path('.cache/r21r')
old=prior_owners_and_hashes()[0]|set(read(D.parent/'r21n/n08-reusable-unused-epro2.json')['priorOwners'])
old.update(p['slug'].split('/')[0].lower() for p in read(D.parent/'r21n/lock.json')['projects'])
bad=re.compile(r'智慧交通|智能交通|smart.?traffic|traffic.?light|最小系统|minimal.?system|(?:stc|at|89|c|mcs|80)?51(?:单片机|[-_ ]?(?:board|mcu|mini|dev))|8051|89[cs]5|backup|ProDoc_|demo|sample|example|template|simulation|模拟数据|fixture|synthetic|mock',re.I)
def tree(x):
 slug=x['full_name']
 git=D/'trees'/(slug.replace('/','__')+'.git')
 def run(*a):
  return subprocess.check_output(['git',*a],timeout=32,stderr=subprocess.DEVNULL).decode('utf8')
 try:
  if not (git/'HEAD').exists():run('clone','--bare','--depth=1','--filter=blob:none','--single-branch','https://github.com/'+slug+'.git',str(git))
  paths=run('--git-dir='+str(git),'-c','core.quotepath=false','ls-tree','-r','--name-only','HEAD').splitlines()
  if any(bad.search(p) and not re.search('backup|ProDoc_',p,re.I) for p in paths):return
  ps=[p for p in paths if p.lower().endswith('.epro2') and not bad.search(p) and not forbid_re.search(p)]
  if ps:return dict(slug=slug,gitDir=git.as_posix(),commit=run('--git-dir='+str(git),'rev-parse','HEAD').strip(),path=min(ps,key=lambda p:(len(p),p)),license=(x.get('license') or {}).get('spdx_id','unknown'))
 except Exception as e:print(type(e).__name__,slug,flush=True)
if __name__=='__main__':
 old.update(x['slug'].lower().split('/')[0] for x in read(D.parent/'r21o/available.json'))
 old.update(p.name.split('__')[0].lower() for p in (D.parent/'r21o/trees').glob('*.git'))
 for d in ('r21p','r21p2','r21q','r21q2'):
  old.update(t.name.split('__')[0].lower() for t in (D.parent/d/'trees').glob('*.git'))
 pool={}
 for q,page in [(q,4) for q in ['"epro2" in:readme','"epro2" in:readme language:C','"epro2" in:readme language:C++','"嘉立创EDA专业版" in:readme','"EasyEDA Pro" in:readme PCB']]+[(q,1) for q in ['"epro2" in:readme language:Verilog','"epro2" in:readme language:JavaScript','"epro2" in:readme language:Assembly','"epro2" in:readme language:HTML']]:
  try:
   url='https://api.github.com/search/repositories?'+urllib.parse.urlencode(dict(q=q,per_page=100,sort='updated',page=page))
   for x in json.load(urllib.request.urlopen(url,timeout=16))['items']:
    owner=x['owner']['login'].lower()
    if owner not in old and not x['fork'] and not bad.search(x['full_name']+' '+(x['description'] or '')) and not forbid_re.search(x['full_name']):
     pool.setdefault(owner,x)
  except Exception as e:print(e,flush=True)
 print('pool',len(pool),flush=True)
 (D/'trees').mkdir(exist_ok=True)
 results=[]
 with concurrent.futures.ThreadPoolExecutor(5) as ex:
  for r in ex.map(tree,list(pool.values())[:145]):
   if r:
    results.append(r)
    (D/'available.json').write_text(json.dumps(results,indent=2),encoding='utf8')
    print(len(results),r['slug'],flush=True)

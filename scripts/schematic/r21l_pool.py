"""Metadata only. Read Git trees, not designs."""
import subprocess,json,re,requests,sys,os
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
root=Path('.cache/r21l')
pool=root/'repos';pool.mkdir(exist_ok=True)
deny=re.compile(r'智慧交通|51.*最小|最小.*51|c51|stc[89]|8051|traffic|simulat|mock|demo|example|template|tutorial|library|skill|parser|convert|plugin|course|benchmark|fixture|kicad|\.zip|备份|教程|仿真|样例|模板|备份',re.I)
old=set()
for f in Path('.cache').glob('r21-blind*-input/manifest.jsonl'):
    for l in f.read_bytes().splitlines():
        old.add(json.loads(l)['projectName'].split('/')[0].lower())
for f in Path('.cache').glob('r21*git/config'):
    old.update(s.lower() for s in re.findall(r'github.com/([^/]+)/',f.read_text('utf8',errors='ignore')))
for f in Path('.cache/r21k').glob('epro2-*.json'):old.add(json.loads(f.read_bytes())['source'].split('/')[0].lower())
def scan(repo):
    d=pool/(repo.replace('/','__')+'.git')
    try:
        def git(*a):return subprocess.check_output(['git','--git-dir='+str(d),*a],stderr=subprocess.DEVNULL,timeout=50).decode().strip()
        if not d.exists():subprocess.run(['git','clone','-q','--bare','--depth=1','--filter=blob:none','https://github.com/'+repo,str(d)],timeout=60,check=True,stderr=subprocess.DEVNULL)
        assert git('remote','get-url','origin')=='https://github.com/'+repo
        files=git('ls-tree','-rz','--name-only','HEAD').split('\0')
        paths=sorted(p for p in files if p.lower().endswith('.epro2') and not deny.search(p))
        if paths and not any(re.search(r'智慧交通|51.*最小|最小.*51|traffic|8051',f,re.I) for f in files):
            return dict(slug=repo,gitDir=str(d),commit=git('rev-parse','HEAD'),epros=paths)
    except Exception:return None
os.environ['GIT_TERMINAL_PROMPT']='0'
for index in sys.argv[1:]:
    cache=root/f'listing{index}.json'
    if not cache.exists():
        resp=requests.get('https://api.github.com/search/repositories',params={'q':'epro2 in:readme','per_page':100,**({} if index=='1' else {'page':index})},timeout=30)
        resp.raise_for_status()
        cache.write_text(json.dumps([r['full_name'] for r in resp.json()['items'] if not r['fork'] and r['size']<300000 and not deny.search(r['full_name']+' '+(r.get('description') or ''))]))
    repos=[r for r in json.loads(cache.read_bytes()) if r.split('/')[0].lower() not in old and re.fullmatch(r'[\w.-]+/[\w.-]+',r)]
    with ThreadPoolExecutor(6) as ex:
        records=[x for x in ex.map(scan,repos) if x]
    (root/f'pool{index}.json').write_text(json.dumps(records,indent=1))
    print(index,len(repos),len(records),flush=True)



"""Scan local author documents, recording metadata only, never firmware contents."""
from pathlib import Path
import re,subprocess,json,fitz
from r21o_ledger import D,read
out={}
for i in (21,25,32,36):
 meta=read(Path(f'.cache/r21-blind{i}-input/manifest.jsonl'))
 owner=meta['projectName'].split('/')[0]
 repo,=list(Path('.cache').glob('r21*-'+owner+'.git'))
 def git(*args):return subprocess.check_output(['git','--git-dir='+str(repo),*args])
 commit=meta.get('commit') or git('rev-parse','HEAD').decode().strip()
 files=git('ls-tree','-rz','--name-only',commit).decode().split('\0')
 checked=[]
 for f in files:
  if not re.search(r'\.(?:md|ino|h|c|ioc|txt)$|CASE_STUDY.pdf$',f,re.I) or re.search(r'Drivers/|startup|Middlewares|network.h|secret|password',f,re.I):continue
  raw=git('show',commit+':'+f)
  if f.endswith('.pdf'):
   if raw[:4]!=b'%PDF':continue
   with fitz.open(stream=raw,filetype='pdf') as pdf:text='\n'.join(p.get_text() for p in pdf)
  else:text=raw.decode('utf8','ignore')
  hits=[j+1 for j,line in enumerate(text.splitlines()) if re.search(r'\bH[1-4]\b|排针|线束|header\s+pin|pinout',line,re.I)]
  checked.append(dict(path=f,chars=len(text),lines=hits))
 out[i]=dict(repo=meta['projectName'],commit=commit,checked=checked)
 print(i,len(checked),[(x['path'],x['lines'][:4]) for x in checked if x['lines']][:5])
(D/'contract-scan.json').write_text(json.dumps(out,indent=2))

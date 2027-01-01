"""New isolated cohorts. Reuse the frozen parser and pin guards, never load code from archives."""
import subprocess,json,re,sys,hashlib
from pathlib import Path
import r21n_run as pre
from r21o_sources import bad
from r21n_audit import load_train_bom_profiles,jaccard
D=Path('.cache/r21o')
read=pre.read
def process(selection,start,out):
 pre.test_dir=out
 out.mkdir(exist_ok=False,parents=True)
 profiles=load_train_bom_profiles()
 seen=pre.prior_owners_and_hashes()[1]
 for f in Path('.cache').glob('r21-blind*-input/manifest.jsonl'):
  for e in pre.b.g.rows(f):seen.add(e['sourceHash'])
 for f in Path('.cache').glob('r21-blind*/epro*.json'):
  profiles[str(f)]={str(c['lcscPart']).strip().upper() for pg in read(f)['pages'] for c in pg['components'] if c.get('lcscPart')}
 states={}
 for i,x in enumerate(selection,start):
  assert not bad.search(x['slug']+x['path']) and not pre.forbid_re.search(x['slug']+x['path'])
  assert not Path(f'.cache/r21-blind{i}').exists()
  try:
   raw=subprocess.check_output(['git','--git-dir='+x['gitDir'],'show',x['commit']+':'+x['path']],timeout=90)
   digest=pre.sha_bytes(raw)
   pre.put_once(out/f'{i}-source.json',dict(**x,sha=digest))
   if digest in seen:states[i]='duplicate'
   elif raw.startswith(b'version https://git-lfs'):states[i]='lfs'
   else:
    seen.add(digest)
    boards=list(pre.ep.extract_all(raw))
    bom={str(c['lcscPart']).strip().upper() for a in boards for c in a.get('inventory',{}).values() if c.get('lcscPart')}
    overlap,key=max((jaccard(bom,v),k) for k,v in profiles.items())
    if overlap>=.45:states[i]=f'near {key} {overlap}'
    else:
     profiles[str(i)]=bom
     states[i]=pre.ingest_epro2(i,x,raw,digest,boards)
  except Exception as e:states[i]=repr(e)
  print(i,states[i],flush=True)
  (out/'states.json').write_text(json.dumps(states,indent=2))
if __name__=='__main__':
 selection=[x for x in read(D/'available.json') if x['slug'].split('/')[0] in ('Melody-ly','xiaofeiyihou','yoofa','JasperDDD','kaiture')]
 pre.put_once(D/'train-selection.json',selection)
 process(selection,1051,D/'train')

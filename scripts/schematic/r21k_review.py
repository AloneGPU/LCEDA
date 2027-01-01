"""Recompute frozen blind scores and separately check weak evidence before manual review."""
import csv,json,re,hashlib,subprocess
from collections import Counter,defaultdict
from pathlib import Path
from r21k_epro2 import extract
root=Path('.cache')
out=root/'r21k'
fresh=out/'fresh'
def load(p):return json.loads(p.read_bytes())
def lines(p):return [json.loads(s) for s in p.read_bytes().splitlines()]
def guard(peers,selected):
    # No claim that a non-generic peer proves a safe connection.
    flags=[]
    if not peers or all(re.fullmatch(r'\d+|[AK]',p['name'].upper()) for p in peers):
        flags.append('passive_or_unknown_context')
    if any(re.fullmatch(r'(?:EP|GND|VSS|VDD|VIN|VOUT|VBUS|VCC|EN|SEL|CTRL|OSC\w*|.*-OSC\w*)\d*',s.upper()) for s in selected):
        flags.append('requires_domain_or_control_contract')
    return flags
def signature(n):return tuple(sorted((e['part'],e['pin']) for e in n['endpoints']))
frozen=load(fresh/'freeze.json')
assert all(hashlib.sha256(Path(k).read_bytes()).hexdigest()==v for k,v in frozen['hashes'].items())
old={signature(n) for p in [root/'r21-unit1/train.jsonl',root/'r21-unit1/val.jsonl',*root.glob('r21-blind*/blind.jsonl')] if not re.search('r21-blind6[0-9]+',str(p)) for n in lines(p)}
summary={}
for i,x in enumerate(frozen['projects'],601):
    meta=load(fresh/f'{i}-source.json')
    assert x['slug']==meta['slug'] and x['commit']==meta['commit']
    raw=subprocess.check_output(['git','--git-dir='+x['gitDir'],'show',meta['commit']+':'+meta['path']])
    assert hashlib.sha256(raw).hexdigest()==meta['hash']
    report=summary[i]=dict(project=x['slug'])
    if not (fresh/f'{i}-scores.json').exists():
        report['status']='excluded'
        continue
    verified={}
    extract(raw,verified)
    direct={tuple(t['ref']+'.'+t['num'] for t in group) for group in verified['valid']}
    p=root/f'r21-blind{i}'
    nets=lines(p/'blind.jsonl')
    keep={tuple(t['id'] for t in n['endpoints']) for n in nets if signature(n) not in old}
    assert keep<=direct
    old.update(signature(n) for n in nets)
    tasks=lines(p/'tasks-blind.jsonl')
    gates=lines(root/f'r21-guard2{i}/blind.jsonl')
    valid={}
    for task,g in zip(tasks,gates,strict=True):
        assert task['origin']==g['origin'] and task['target']==g['target'] and not g['truthBlocked'] and not g['missing']
        pins=set(task['numbers'])-set(g['componentReasons'])
        key=(tuple(task['origin']),task['target'])
        if key[0] in keep and len(pins)>len(task['truth']):valid[key]=(task,pins)
    cases=load(fresh/f'{i}-scores.json')
    assert len(cases)==len(valid) and {(tuple(c['origin']),c['target']) for c in cases}==valid.keys()
    for model in ('j','k'):
        counts=Counter()
        claimed=defaultdict(list)
        for row,c in enumerate(cases):
            task,pins=valid[tuple(c['origin']),c['target']]
            pred=set(c[model])
            assert pred<=pins
            lookup={pin:v['name'] for pin,v in zip(task['numbers'],task['candidates'],strict=True)}
            if pred:
                c[model+'_review']=guard(task['peers'],[lookup[n] for n in pred])
                for n in pred:claimed[c['target'],n].append(row)
        for c in cases:
            pred=set(c[model])
            gold={s.rsplit('.',1)[1] for s in c['origin'] if s.rsplit('.',1)[0]==c['target']}
            assert gold==set(c['gold'])
            owners={a for n in gold for a in claimed[c['target'],n]}
            counts.update(n=1,issued=int(bool(pred)),hit=int(gold==pred),multi=int(len(gold)>1),
                          fragment=int(len(gold)>1 and any(not gold<=set(cases[o][model]) for o in owners)),
                          split=int(len(owners)>1),flagged=int(bool(c.get(model+'_review'))))
        assert all(len(v)<=1 for v in claimed.values())
        report[model]=counts
        print(i,model,counts)
    (out/f'{i}-review.json').write_text(json.dumps(cases,indent=2))
(out/'fresh-review.json').write_text(json.dumps(summary,indent=2))
with (out/'replay.csv').open(encoding='utf-8-sig') as src,(out/'lost13.csv').open('w',encoding='utf-8-sig',newline='') as dest:
    reader=csv.DictReader(src)
    writer=csv.DictWriter(dest,fieldnames=reader.fieldnames)
    writer.writeheader()
    cases=[r for r in reader if r['oldLost']=='1']
    assert len(cases)==13
    writer.writerows(cases)
    for k in ('t2j','t2k'):print(k,Counter('correct' if r[k]==r['actual'] else 'wrong' if r[k] else 'abstained' for r in cases))


# Never transfer a GPIO definition by chip name or index alone.
contracts=list(csv.DictReader((root/'r21j/j06-contracts.csv').open(encoding='utf-8-sig')))
scope=defaultdict(list)
for c in contracts:
    scope[c['sourceRepo'],c['commit'],c['file'],c['sourceSha256'],c['pinName']].append(c)
def lookup(repo,commit,file,digest,pin):
    candidates=scope.get((repo,commit,file,digest,pin),[])
    if len(candidates)!=1 or candidates[0]['status']!='verified_firmware':return None
    return candidates[0]['signal']
accepted=0
for key,cc in scope.items():
    repo,commit,file,digest,pin=key
    raw=subprocess.check_output(['git','--git-dir=.cache/r21h-'+repo.split('/')[0]+'.git','show',commit+':'+file])
    assert hashlib.sha256(raw).hexdigest()==digest
    for c in cc:
        assert c['signal'] in raw.decode('utf8','replace').splitlines()[int(c['line'])-1]
        accepted+=int(lookup(*key)==c['signal'])
assert accepted==24 and len(contracts)==26
bound=[p['slug'] for p in frozen['projects'] if any(key[:2]==(p['slug'],p['commit']) for key in scope)]
assert not bound
print('firmware declarations, unique, conflicts, applicable new repos',len(contracts),accepted,len(contracts)-accepted,len(bound))

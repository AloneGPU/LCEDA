"""Retrospective novelty analysis only. No fitting or changing membership."""
import json,sys,re
from pathlib import Path
from collections import Counter
assert re.fullmatch('r21-group[0-9]+',sys.argv[1])
root=Path('.cache')/sys.argv[1]
def rows(path):
    return [json.loads(l) for l in path.read_text('utf8').splitlines()]
def key(t):
    return t['board'],t.get('pcb'),t['target'],tuple(t['origin'])
def signature(t):
    return tuple(sorted((n,c['name']) for n,c in zip(t['numbers'],t['candidates'],strict=True)))
def peer(t):
    return tuple(sorted(p['role'] for p in t['peers']))
def metrics(cases):
    return {name:{k:sum(t[name][k] for t in cases) for k in ('hit','top3','covered')} for name in ('rules','freq','mlp')}
source=sys.argv[2] if len(sys.argv)>2 else 'r21-t1a'
assert re.fullmatch('r21-(t1a|unit[0-9]+)',source)
raw={}
for split in ('train','val'):
    raw[split]={key(t):t for t in rows(Path('.cache')/source/('tasks-'+split+'.jsonl'))}
report={}
for model in ('names','context'):
    train=[raw['train'][key(t)] for t in rows(root/(model+'-cases.jsonl'))]
    val=rows(root/('val-'+model+'-cases.jsonl'))
    known={signature(t) for t in train}
    # Compare the whole symbol, never the true answer or the candidate mask.
    seen={signature(raw['val'][key(t)]) for t in val}&known
    motifs={(signature(t),peer(t)) for t in train}
    groups={'new_symbol':[],'known_symbol_new_peer_roles':[],'known_symbol_and_peer_roles':[]}
    for t in val:
        q=raw['val'][key(t)]
        s=signature(q)
        group='new_symbol' if s not in known else 'known_symbol_and_peer_roles' if (s,peer(q)) in motifs else 'known_symbol_new_peer_roles'
        groups[group].append(t)
    assert sum(map(len,groups.values()))==len(val)
    report[model]={'shared_symbols':len(seen)}
    for g,cases in groups.items():
        report[model][g]=dict(n=len(cases),families=dict(Counter(t['family'] for t in cases)),metrics=metrics(cases))
        print(model,g,len(cases),metrics(cases)['mlp'])
with (root/'transfer.json').open('x',encoding='utf8') as f:json.dump(report,f,ensure_ascii=False,indent=1)

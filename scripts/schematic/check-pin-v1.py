"""Compare two offline runs and identify indistinguishable queries without changing training."""
import json,sys,re
from pathlib import Path
from collections import defaultdict,Counter
assert len(sys.argv)==3 and all(re.fullmatch('r21-[a-z0-9-]+',v) for v in sys.argv[1:])
a,b=[Path('.cache')/v for v in sys.argv[1:]]
assert a.resolve()!=b.resolve()
files=['pin-report.json','pin-v1.json','cv-cases.jsonl','val-cases.jsonl','task-stats.json']
for split in ['train','val']:
    files.extend([split+'.jsonl','tasks-'+split+'.jsonl',split+'-targets.jsonl'])
for f in files:
    assert (a/f).read_bytes()==(b/f).read_bytes(),f
print(len(files),'files byte-identical')
for split in ['train','val']:
    groups=defaultdict(list)
    for line in (a/('tasks-'+split+'.jsonl')).read_text('utf8').splitlines():
        t=json.loads(line)
        key=tuple(p['name'] for p in t['candidates']),tuple(sorted(set(p['name'] for p in t['peers'])))
        groups[key].append(t)
    conflicts=[]
    ceiling=0
    for rows in groups.values():
        ceiling+=max(Counter(i for t in rows for i in t['truth']).values())
        if not set.intersection(*(set(t['truth']) for t in rows)):
            conflicts.append([dict(board=t['board'],target=t['target'],origin=t['origin'],
                                   truth=[t['numbers'][i] for i in t['truth']]) for t in rows])
    print(split,len(groups),'input groups',sum(map(len,conflicts)),'ambiguous queries',ceiling,'upper bound')
    (a/(split+'-conflicts.json')).write_text(json.dumps(conflicts,indent=2),'utf8')

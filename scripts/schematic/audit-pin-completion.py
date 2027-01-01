"""Read-only post-hoc review. Never promote a result or learn from this audit."""
import json,re,sys,hashlib
from pathlib import Path
from collections import Counter,defaultdict

run=sys.argv[1]
assert re.fullmatch(r'r21-completion\d+',run)
root=Path('.cache')/run
src=Path('.cache/r21-t1a')
def read(p):
    return json.loads(p.read_text('utf8'))
def rows(p):
    return [json.loads(l) for l in p.read_text('utf8').splitlines()]
def key(t):
    return t['board'],t.get('pcb'),t['target'],tuple(t['origin'])
def critical(p):
    return p['role'] in ('ground','power') or re.search(
        r'^(?:[ADP]?GND|VSS|VCC|VDD|VREF|VBUS|VBAT|VSYS|VOUT|VIN|VREG|AVDD|DVDD|VIO|AVCC|DVCC|PVDD|EP$|V[+-]$|RST|NRST|RESET|BOOT|EN$|SWD|SWCLK|JTAG|XIN|XOUT|OSC|XTAL)',p['name'])
gate=read(root/'frozen-gate.json')['gate']
summary={}
for split,tag in [('train','cv'),('val','val')]:
    for name in [split+'.jsonl','tasks-'+split+'.jsonl']:
        assert hashlib.sha256((src/name).read_bytes()).hexdigest()==read(src/'pin-report.json')['sha256'][name]
    tasks={key(t):t for t in rows(src/('tasks-'+split+'.jsonl'))}
    results=rows(root/(tag+'-cases.jsonl'))
    assert len(tasks)==len(results) and tasks.keys()=={key(r) for r in results}
    assigned=defaultdict(dict)
    for net in rows(src/(split+'.jsonl')):
        origin=frozenset(e['id'] for e in net['endpoints'])
        for e in net['endpoints']:
            assigned[net['boardId'],net.get('pcbId')][e['id']]=origin
    report=[];counts=Counter()
    for r in results:
        t=tasks[key(r)]
        truth={t['numbers'][j] for j in t['truth']}
        assert truth==set(r['truth'])
        used=assigned[t['board'],t.get('pcb')]
        remaining={}
        for num,p in zip(t['numbers'],t['candidates'],strict=True):
            net=used.get(t['target']+'.'+num)
            if net and net!=frozenset(t['origin']):continue
            if not p['veto']:remaining[num]=p
        assert len(remaining)==r['available']
        for method in ('rules','freq','mlp'):
            method_row=r[method]
            choice=method_row['choice']
            assert all(n in remaining for n in choice)
            assert method_row['hit']==int(bool(method_row['covered'] and choice[0] in truth))
            assert method_row['top3']==int(bool(truth.intersection(choice)))
        if gate is None or r['score']<gate:continue
        counts['scored']+=1
        flags=[]
        if any(critical(p) for p in remaining.values()):flags.append('critical_option')
        if any(critical(p) for p in t['peers']):flags.append('critical_peer')
        if len(remaining)==1:flags.append('forced')
        first=r['mlp']['choice'][0]
        if r['rules']['covered'] and r['rules']['choice'][0]!=first:flags.append('disagrees_with_rule')
        if not flags:counts['unflagged']+=1
        if not r['mlp']['hit']:counts['flagged_error' if flags else 'unflagged_error']+=1
        counts.update(flags)
        report.append(dict(board=t['board'],pcb=t.get('pcb'),origin=t['origin'],target=t['target'],
            score=r['score'],prediction=[first,remaining[first]['name']],
            truth=[[i,t['candidates'][t['numbers'].index(i)]['name']] for i in sorted(truth)],flags=flags))
    summary[tag]={'verified':len(tasks),'counts':dict(counts),'review':report}
    print(tag,len(tasks),dict(counts))
(root/'risk-review.json').write_text(json.dumps(summary,ensure_ascii=False,indent=1),'utf8')

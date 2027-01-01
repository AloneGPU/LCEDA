"""Evidence triage after scoring only, never modifies blind predictions or serves as an approval."""
import csv,json,re
from collections import defaultdict,Counter
from pathlib import Path
from r21l_model import role
root=Path('.cache')
out=root/'r21m'
def review(names,candidate,peers):
    # No binding of a harness, power domain or strap state in the score-only corpus.
    reasons=[]
    roles={role(name) for name in names.values()}
    selected={role(names[pin]) for pin in candidate}
    if all(n.isdecimal() or n in ('+','-') for n in names.values()):
        reasons.append('missing_harness')
    if selected & {'ground','supply','control','thermal','feedback','switch'}:
        reasons.append('verify_rail_and_strap')
    if selected & {'crystal','rf','output','gpio','other'} and all(n.isdecimal() or n in ('A','K') for n in peers):
        reasons.append('passive_or_unknown_peer')
    if 'supply' in roles and selected & {'other','num'}:
        reasons.append('check_unknown_function')
    return reasons
def run(i,group):
    src=root/f'r21-blind{i}'
    symbols=defaultdict(list)
    for pg in json.loads(next(src.glob('epro*.json')).read_bytes())['pages']:
        for c in pg['components']:symbols[pg['source']['pcb'],c['designator']].append(c)
    def key(t):return t['pcb'],t['target'],tuple(t['origin'])
    tasks={key(t):t for t in map(json.loads,(src/'tasks-blind.jsonl').read_bytes().splitlines())}
    data=json.loads((out/group/f'{i}-scores.json').read_bytes())
    for t in data:
        pins=t['m']
        if not pins:continue
        q=tasks[key(t)]
        names={n:p['name'] for n,p in zip(q['numbers'],q['candidates'],strict=True)}
        peers=[p['name'] for p in q['peers']]
        flags=review(names,pins,peers)
        all_roles={v.strip().upper() for v in names.values()}
        wanted={names[n].strip().upper() for n in pins}
        if all_roles=={'G','D','S'} and len(pins)>1:flags.append('verify_mosfet_package_and_current_path')
        if wanted & {'G','S','D','SW','FB','EN','COMP','V3','VREF+','SEL','VIN','VDD','CE','CE#','OUT','LX1','LX2','ADJ','IN'}:
            flags.append('power_or_control_intent')
        # USB dual-orientation contacts can be combined for supply yet separate for data.
        for unit in symbols[t['pcb'],t['target']]:
            ports={p['number']:str(p['name']).strip().upper() for p in unit['pins']}
            if ports.get('A5')=='CC1' and ports.get('B5')=='CC2':
                for pair,labels in [(('A6','B6'),{'DP1','DP2'}),(('A7','B7'),{'DN1','DN2'})]:
                    if {ports.get(n) for n in pair}==labels and set(pins)&set(pair) and not set(pair)<=set(pins):
                        flags.append('incomplete_usb_pair')
        if len(symbols[t['pcb'],t['target']])!=1:flags.append('unit_scope')
        t['flags']=flags
        t['functions']=[names[n] for n in pins]
    counts=Counter()
    for t in data:
        by_task=[q for q in data if q['pcb']==t['pcb'] and q['target']==t['target'] and not q.get('flags') and set(t['gold'])&set(q['m'])]
        counts.update(n=1,held=int(bool(t.get('flags'))),remaining=int(bool(t['m']) and not t.get('flags')),hit=int(t['m']==t['gold'] and not t.get('flags')),split=int(len(by_task)>1),
                      fragments=int(len(t['gold'])>1 and any(not set(t['gold'])<=set(q['m']) for q in by_task)))
    return data,counts
result={}
for folder in ('history','test'):
    total=Counter()
    for file in (out/folder).glob('*-scores.json'):
        i=int(file.name.split('-')[0])
        data,counts=run(i,folder)
        result[i]=dict(counts=counts,cases=data)
        if i==601:print(i,counts)
        total.update(counts)
    print(folder,total)
(out/'post-review.json').write_text(json.dumps(result,indent=1))




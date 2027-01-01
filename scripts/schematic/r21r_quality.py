"""Label-side training gate. Neither rejected rows nor reasons enter the scorer."""
from pathlib import Path
from collections import defaultdict,Counter
import json,re,hashlib
from r21m_data import b
import r21n_model as n
D=Path('.cache/r21r')
KB=json.loads(Path(__file__).with_name('r21q_knowledge.json').read_bytes())
for filename in ('knowledge-r21q-addendum.json','r21r_knowledge.json'):
    extra=json.loads(Path(__file__).with_name(filename).read_bytes())
    assert not KB.keys() & extra.keys()
    KB.update(extra)
def norm(x):return str(x).strip().upper().replace('_','')
def match(c):
    spec=KB.get(c.get('lcscPart'))
    if not spec:return None
    model,pkg,pins,_,_=spec
    names={p['number']:norm(p['name']) for p in c['pins']}
    if (len(names)==len(c['pins']) and c['name']==model and str(c.get('footprint','')).startswith(pkg)
        and all(names.get(p)==name for p,name in pins.items())):return spec
    return False
def groups(syms):
    result=n.group_map_strict(syms)
    for key,parts in syms.items():
        if len(parts)!=1:continue
        spec=match(parts[0])
        if spec:
            for ids in spec[3]:
                used=set(ids)
                result[key]={k:v for k,v in result[key].items() if not used.intersection(v)}
                result[key]['verified_'+ids[0]]=ids
    return result
def role(x):
    x=norm(x)
    if re.fullmatch(r'(?:[ADP]?GND|VSS)[A-Z0-9]*',x):return 'return'
    if re.fullmatch(r'VCC\d*|VDD[A-Z0-9]*|V(IN|BUS|BAT|OUT)|[+]?(3V3|3\.3V|5V|12V)',x):return 'power'
    if re.fullmatch(r'(SW|LX)\d*',x):return 'switch'
    return 'other'
def risks(ends):
    reasons=set();by=defaultdict(list)
    for e in ends:by[e['id'].rsplit('.',1)[0]].append(e)
    for bundle in by.values():
        rs={role(e['name']) for e in bundle}
        if 'return' in rs and rs&{'power','switch'}:
            # Independently referenced supplies need review even when cross-domain.
            reasons.add('isolated_domain_review' if bundle[0]['part']=='C2866570' else 'local_return_conflict')
        if any(norm(e['name'])=='DNC' for e in bundle):reasons.add('connected_dnc')
        if {'power','switch'}<=rs:reasons.add('local_power_switch')
        for e in bundle:
            spec=KB.get(e['part'])
            if spec and spec[2].get(e['pin'],norm(e['name']))!=norm(e['name']):reasons.add('pin_role_mismatch')
    if len({e['id'] for e in ends})<len(ends):reasons.add('duplicate_terminal')
    return reasons
def gate(data,syms):
    bad=re.compile('智慧交通|智能交通|51.*最小|最小.*51|smart.?traffic|traffic.?light|simulat|synthetic|mock',re.I)
    g=groups(syms); log=[];kept=[];counts=Counter();seen=set();catalog=Counter()
    inputnets={};conflicts=set();netowners={};sources={}
    for f in [D.parent/'r21-unit1/train.jsonl']+[D.parent/f'r21-blind{i}/blind.jsonl' for i in [*range(801,840),1051,1052,1053]]:
        if not f.exists():continue
        man=f.parent.with_name(f.parent.name+'-input')/'manifest.jsonl'
        if man.exists():
            x=json.loads(man.read_bytes())
            assert not bad.search(x['projectName']+x.get('original',''))
            assert hashlib.sha256((man.parent/x['fileName']).read_bytes()).hexdigest()==x['sourceHash']
        raw=f.read_bytes()
        sources[str(f)]=hashlib.sha256(raw).hexdigest()
        for ln in raw.splitlines():
            row=json.loads(ln);ends=row['endpoints']
            assert not bad.search(row['family'])
            if man.exists():assert row['sourceHash']==x['sourceHash']
            scope=row['boardId'],row.get('pcbId')
            k=(*scope,tuple(sorted(e['id'] for e in ends)))
            inputnets[k]=ends
            for e in ends:
                prev=netowners.setdefault((*scope,e['id']),k)
                if prev!=k:conflicts.update((k,prev))
    for t in data:
        scope=b.g.key(t)[:3]; k=(*scope[:2],tuple(sorted(t['origin'])))
        ends=inputnets[k];reasons=risks(ends)
        if k in conflicts:reasons.add('terminal_multiple_nets')
        if not t['truth'] or any(t['candidates'][j]['veto'] for j in t['truth']):reasons.add('invalid_gold')
        truth={t['numbers'][i] for i in t['truth']}
        if truth!={e['pin'] for e in ends if e['id'].rsplit('.',1)[0]==t['target']}:reasons.add('label_mismatch')
        for parts in g.get(scope,{}).values():
            if set(parts)&truth and not set(parts)<=truth:reasons.add('partial_group')
        for e in ends:
            cs=syms.get((*scope[:2],e['id'].rsplit('.',1)[0]),[])
            if len(cs)==1:
                status=match(cs[0])
                if status is False:reasons.add('symbol_mismatch')
                if status:catalog[e['part']]+=1
        fingerprint=tuple(sorted((e['part'],e['pin'],e['id'].rsplit('.',1)[0]==t['target']) for e in ends))
        if fingerprint in seen:reasons.add('duplicate_task')
        if not reasons:seen.add(fingerprint);kept.append(t)
        counts.update(reasons)
        log.append(dict(board=t['board'],pcb=t.get('pcb'),family=t['family'],target=t['target'],origin=t['origin'],reasons=sorted(reasons)))
    result=dict(total=len(data),kept=len(kept),dropped=len(data)-len(kept),reasons=counts,matchedEndpointUses=catalog,files=sources)
    (D/'quality.json').write_text(json.dumps(result,indent=2))
    (D/'quality-rows.json').write_text(json.dumps(log))
    assert kept and len(kept)==len(seen)
    return kept

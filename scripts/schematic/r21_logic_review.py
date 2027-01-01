"""Read-only review of predictions. Never infer a wire from evaluation labels."""
import ast
import csv
import hashlib
import json
import re
from collections import defaultdict, Counter
from pathlib import Path
from r21_joint import assign

OUT = Path('.cache/r21-graph-candidate')


def norm(s):
    return re.sub(r'[\s_.]', '', str(s or '').upper())


def role(s):
    n = norm(s)
    if n in ('GND', 'VSS', 'AGND', 'DGND', 'PGND', 'AVSS'):
        return 'return'
    if n in ('VBUS', 'VCC', 'VDD', 'AVDD', 'DVDD', '3V3', '5V', '12V', '+5V', '+12V', '+3V3'):
        return 'rail'
    if n in ('CC1', 'CC2'):
        return n
    if re.fullmatch(r'(?:USB)?D(?:P|\+)[12]?', n):
        return 'DP'
    if re.fullmatch(r'(?:USB)?D(?:N|M|-)[12]?', n):
        return 'DM'
    return ''


def review(rows):
    """rows only contain package scope, proposed pin numbers, symbol and peer names."""
    used = defaultdict(list)
    issues = [set() for _ in rows]
    for i, (scope, names, peers, proposal) in enumerate(rows):
        reasons = issues[i]
        if not proposal:
            continue
        peer = {role(p) for p in peers} - {''}
        names = {k: norm(v) for k, v in names.items()}
        usb = {'CC1', 'CC2'} <= set(names.values())
        groups = defaultdict(set)
        for k, n in names.items():
            groups[role(n)].add(k)
        for k in proposal:
            used[scope, k].append(i)
            if k not in names or names[k] in ('NC', 'DNC', 'DONOTCONNECT'):
                reasons.add('unknown-or-nc')
                continue
            r = role(names[k])
            if r == 'rail' and 'return' in peer or r == 'return' and 'rail' in peer:
                reasons.add('rail-return')
            if usb and r in ('DP', 'DM', 'CC1', 'CC2'):
                if peer & ({'DP', 'DM', 'CC1', 'CC2', 'rail', 'return'} - {r}):
                    reasons.add('usb-role')
                elif r not in peer:
                    reasons.add('usb-needs-contract')
                if r in ('DP', 'DM') and len(groups[r]) == 2 and not groups[r] <= proposal:
                    reasons.add('usb-partial')
            if r == 'rail' and 'rail' in peer:
                # Monitor and strap pins may share a rail, but require a part contract.
                if set(names.values()) & {'SENSE', 'PREN', 'CLRN'}:
                    if (set(names.values()) & {'SENSE','PREN','CLRN'}) - {names[j] for j in proposal if j in names}:
                        reasons.add('check-strap-or-sense')
        assigned = {role(names.get(k)) for k in proposal}
        if {'rail','return'} <= assigned:
            reasons.add('rail-return')
        if usb and len(assigned & {'DP','DM','CC1','CC2'}) > 1:
            reasons.add('usb-mixed')
    for ids in used.values():
        if len(ids) > 1:
            for i in ids:
                issues[i].add('shared-pin')
    return issues


def audit(tag, rows):
    issues = review([(r['scope'], r['names'], r['peers'], set(r['pred'])) for r in rows])
    counts = Counter()
    results = []
    for r, why in zip(rows, issues):
        correct = set(r['pred']) == set(r['gold'])
        counts['tasks'] += 1
        counts['multi_exact'] += correct and len(r['gold'])>1
        if why - {'usb-needs-contract','check-strap-or-sense'}:
            counts['conflict_correct' if correct else 'conflict_wrong'] += 1
        counts['exact'] += correct
        counts['issued'] += bool(r['pred'])
        if why:
            counts['held_correct' if correct else 'held_wrong'] += 1
            counts.update(why)
            results.append(dict(key=r['key'], reasons=sorted(why), exact=correct))
    (OUT / (tag+'-review.json')).write_text(json.dumps(results, indent=2))
    return dict(counts)


def historic(v):
    with open('.cache/r21'+v+'/blind-cases.csv', encoding='utf-8-sig') as f:
        for i,r in enumerate(csv.DictReader(f)):
            yield dict(key=i,scope=(r['index'],r['pcb'],r['target']),
                       names=ast.literal_eval(r['names']),peers=ast.literal_eval(r['peerNames']),
                       pred=ast.literal_eval(r[v]),gold=ast.literal_eval(r['gold']))


def main():
    rows = json.loads((OUT/'oof.json').read_text())
    with open('.cache/r21u/oof-predictions.csv',encoding='utf-8-sig') as f:
        ref = list(csv.DictReader(f))
    if len(ref) != len(rows):
        raise ValueError('OOF length changed')
    base = []
    for r,b in zip(rows,ref):
        scope = hashlib.sha256(json.dumps([b['board'],b['pcb'],b['target']]).encode()).hexdigest()
        if r['scope'] != scope or r['family'] != b['family'] or set(r['gold']) != set(ast.literal_eval(b['gold'])):
            raise ValueError('OOF population/order changed')
        base.append(dict(r,pred=ast.literal_eval(b['pred'])))
    stats = {'graph':audit('graph',rows),'reference':audit('reference',base)}
    pred = assign([(r['scope'],r['scores'],r['groups']) for r in rows])
    joint = [dict(r,pred=p) for r,p in zip(rows,pred,strict=True)]
    stats['joint'] = audit('joint',joint)
    if stats['joint'].get('shared-pin'):
        raise ValueError('conflicting assignment')
    # Freeze existing assignments and consider suggestions only for unanswered rows.
    used = defaultdict(set)
    for b in base:
        used[b['scope']].update(b['pred'])
    shadow = []
    for b,j in zip(base,joint,strict=True):
        choice = j['pred']
        if b['pred'] or used[b['scope']].intersection(choice):
            choice = b['pred']
        shadow.append(dict(b,pred=choice))
    stats['supplement'] = audit('supplement',shadow)
    if stats['supplement'].get('shared-pin'):
        raise ValueError('occupied pin')
    feedback = []
    for r,b in zip(shadow,base,strict=True):
        if set(r['pred']) != set(b['pred']):
            feedback.append(dict(key=r['key'],candidate=r['pred'],reference=b['pred'],
                                 needs_review=True,allow_training=False))
    (OUT/'disagreements.json').write_text(json.dumps(feedback))
    stats['gate'] = dict(differences=len(feedback),promoted=False,
                         joint_regressed=stats['joint']['exact']<stats['reference']['exact'],
                         independent_blind=False)
    for v in 'rstu':
        stats[v] = audit(v,list(historic(v)))
    (OUT/'audit.json').write_text(json.dumps(stats,indent=2))
    print(stats)


if __name__ == '__main__':
    main()

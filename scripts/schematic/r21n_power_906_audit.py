"""R21 T2n - N05: Audit project 601 (35 tasks) and project 906 regression (137 -> 120: 34 lost, 17 gained).

Strictly audit-only; outputs are for error diagnosis, never leaked into inference features.
"""
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path
import r21l_model as l

root = Path('.cache')
m_dir = root / 'r21m'
n_dir = root / 'r21n'
n_dir.mkdir(parents=True, exist_ok=True)


def load_json(p: Path):
    return json.loads(p.read_text(encoding='utf8'))


def load_jsonl(p: Path):
    return [json.loads(line) for line in p.read_bytes().splitlines() if line.strip()]


def inspect_601():
    src = root / 'r21-blind601'
    meta = load_jsonl(root / 'r21-blind601-input/manifest.jsonl')[0]
    epro = load_json(next(src.glob('epro*.json')))
    comps = {}
    for pg in epro['pages']:
        for c in pg['components']:
            comps[(pg['source']['pcb'], c['designator'])] = c
    tasks = {(t['pcb'], t['target'], tuple(t['origin'])): t for t in load_jsonl(src / 'tasks-blind.jsonl')}
    scores = load_json(m_dir / 'history/601-scores.json')

    rows = []
    power_bundles = []
    for s in scores:
        k = (s['pcb'], s['target'], tuple(s['origin']))
        t = tasks[k]
        c = comps.get((s['pcb'], s['target']), {})
        pin_names = {p['number']: p['name'] for p in c.get('pins', [])}
        gold_names = [pin_names.get(p, '') for p in s['gold']]
        gold_roles = [l.role(n) for n in gold_names]
        m_names = [pin_names.get(p, '') for p in s['m']]
        row = {
            'target': s['target'],
            'partName': c.get('name'),
            'lcsc': c.get('lcscPart'),
            'gold': s['gold'],
            'goldNames': gold_names,
            'goldRoles': gold_roles,
            'k': s['k'],
            'l': s['l'],
            'grouped': s['grouped'],
            'm': s['m'],
            'mNames': m_names,
            'kHit': s['k'] == s['gold'],
            'lHit': s['l'] == s['gold'],
            'groupedHit': s['grouped'] == s['gold'],
            'mHit': s['m'] == s['gold'],
        }
        rows.append(row)
        if len(s['gold']) > 1 and any(r in ('supply', 'ground', 'output', 'switch') for r in gold_roles):
            power_bundles.append(row)

    summary = {
        'project': meta['projectName'],
        'n': len(rows),
        'kHit': sum(r['kHit'] for r in rows),
        'lHit': sum(r['lHit'] for r in rows),
        'groupedHit': sum(r['groupedHit'] for r in rows),
        'mHit': sum(r['mHit'] for r in rows),
        'powerBundles': power_bundles,
        'roleCounts': dict(Counter(role for r in rows for role in r['goldRoles'])),
    }
    return summary, rows


def inspect_906():
    src = root / 'r21-blind906'
    meta = load_jsonl(root / 'r21-blind906-input/manifest.jsonl')[0]
    epro = load_json(next(src.glob('epro*.json')))
    comps = {}
    for pg in epro['pages']:
        for c in pg['components']:
            comps[(pg['source']['pcb'], c['designator'])] = c
    tasks = {(t['pcb'], t['target'], tuple(t['origin'])): t for t in load_jsonl(src / 'tasks-blind.jsonl')}
    scores = load_json(m_dir / 'test/906-scores.json')

    lost_rows = []
    gain_rows = []
    cause_lost = Counter()
    cause_gain = Counter()
    role_lost = Counter()
    role_gain = Counter()

    for s in scores:
        l_ok = s['l'] == s['gold']
        g_ok = s['grouped'] == s['gold']
        k_ok = s['k'] == s['gold']
        m_ok = s['m'] == s['gold']
        if l_ok == m_ok:
            continue
        t = tasks[(s['pcb'], s['target'], tuple(s['origin']))]
        c = comps.get((s['pcb'], s['target']), {})
        pin_names = {p['number']: p['name'] for p in c.get('pins', [])}
        gold_names = [pin_names.get(p, '') for p in s['gold']]
        gold_roles = sorted({l.role(n) for n in gold_names})
        rec = {
            'target': s['target'],
            'partName': c.get('name'),
            'lcsc': c.get('lcscPart'),
            'gold': s['gold'],
            'goldNames': gold_names,
            'goldRoles': gold_roles,
            'k': s['k'],
            'l': s['l'],
            'grouped': s['grouped'],
            'm': s['m'],
            'kHit': k_ok,
            'groupedHit': g_ok,
            'mIssued': bool(s['m']),
            'lIssued': bool(s['l']),
        }
        if l_ok and not m_ok:
            # Classify WHY lost relative to T2l
            if not k_ok and not g_ok and not s['m']:
                cause = 'base_t2k_or_grouped_abstained'
            elif not k_ok and not g_ok and s['m']:
                cause = 'base_t2k_wrong_pin'
            elif g_ok and not m_ok and not s['m']:
                cause = 't2m_blend_25pct_abstained'
            elif g_ok and not m_ok and s['m']:
                cause = 't2m_blend_25pct_wrong_pin'
            elif k_ok and not g_ok:
                cause = 'grouped_or_temp2_lost_k_hit'
            else:
                cause = 'other'
            rec['cause'] = cause
            cause_lost[cause] += 1
            for r in gold_roles:
                role_lost[r] += 1
            lost_rows.append(rec)
        else:
            if k_ok and g_ok:
                cause = 'base_t2k_and_grouped_already_right'
            elif g_ok and not k_ok:
                cause = 'grouped_constraints_gained'
            elif not g_ok and m_ok:
                cause = 't2m_blend_25pct_gained'
            else:
                cause = 'other'
            rec['cause'] = cause
            cause_gain[cause] += 1
            for r in gold_roles:
                role_gain[r] += 1
            gain_rows.append(rec)

    summary = {
        'project': meta['projectName'],
        'n': len(scores),
        'kHit': sum(s['k'] == s['gold'] for s in scores),
        'lHit': sum(s['l'] == s['gold'] for s in scores),
        'groupedHit': sum(s['grouped'] == s['gold'] for s in scores),
        'mHit': sum(s['m'] == s['gold'] for s in scores),
        'kIssued': sum(bool(s['k']) for s in scores),
        'lIssued': sum(bool(s['l']) for s in scores),
        'groupedIssued': sum(bool(s['grouped']) for s in scores),
        'mIssued': sum(bool(s['m']) for s in scores),
        'lostCount': len(lost_rows),
        'gainCount': len(gain_rows),
        'lostCauses': dict(cause_lost),
        'gainCauses': dict(cause_gain),
        'lostRoles': dict(role_lost),
        'gainRoles': dict(role_gain),
    }
    return summary, lost_rows, gain_rows


def main():
    s601, r601 = inspect_601()
    s906, lost906, gain906 = inspect_906()
    print('=== 601 SUMMARY ===')
    print(json.dumps(s601, indent=2, ensure_ascii=False))
    print('\n=== 906 SUMMARY ===')
    print(json.dumps(s906, indent=2, ensure_ascii=False))
    out = {'s601': s601, 'r601': r601, 's906': s906, 'lost906': lost906, 'gain906': gain906}
    (n_dir / 'n05-power-906-audit.json').write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding='utf8')
    print('\nSAVED -> .cache/r21n/n05-power-906-audit.json')


if __name__ == '__main__':
    main()

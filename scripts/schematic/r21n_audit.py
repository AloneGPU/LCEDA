"""R21 T2n - N08/N09: Independent audit of brand-new blind set (r21-blind1001..).

Recomputes every metric directly from raw git PAD_NET, tasks-blind.jsonl, guard files,
lock.json hashes, and immutable test/{i}-scores.json.
Also checks BOM Jaccard near-duplicates against ALL training projects and computes
largest-project drop sensitivity!
"""
from collections import Counter, defaultdict
import csv
import hashlib
import json
import subprocess
from pathlib import Path
import numpy as np

import r21m_ep as ep

root = Path('.cache')
n_dir = root / 'r21n'
test_dir = n_dir / 'test'
lock_path = n_dir / 'lock.json'
MODELS = ('k', 'l', 'm', 'grouped_n', 't2n_strict', 't2n_no_num_guard')
INCOMPAT_D = {
    ('ground', 'supply'), ('ground', 'output'), ('ground', 'switch'),
    ('supply', 'ground'), ('supply', 'thermal'), ('supply', 'switch'),
    ('switch', 'enable_config'), ('switch', 'feedback'),
    ('usb+', 'usb-'), ('usb-', 'usb+'),
}


def read(p: Path):
    return json.loads(p.read_bytes())


def rows(p: Path):
    return [json.loads(line) for line in p.read_bytes().splitlines() if line.strip()]


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def sig(net: dict):
    return tuple(sorted((e['part'], e['pin']) for e in net['endpoints']))


def key(t: dict):
    return (t['pcb'], tuple(t['origin']), t['target'])


def jaccard(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def load_train_bom_profiles():
    profs = {}
    for epf in sorted((root / 'r21-unit1').glob('epro*.json')):
        doc = read(epf)
        lcsc = {str(c['lcscPart']).strip().upper() for pg in doc.get('pages', []) for c in pg.get('components', []) if c.get('lcscPart')}
        profs[f'unit1:{epf.stem}'] = lcsc
    for p in sorted(root.glob('r21-blind*')):
        if not p.is_dir() or not p.name[9:].isdigit():
            continue
        i = int(p.name[9:])
        if 801 <= i <= 839:
            epfs = list(p.glob('epro*.json'))
            if epfs:
                doc = read(epfs[0])
                lcsc = {str(c['lcscPart']).strip().upper() for pg in doc.get('pages', []) for c in pg.get('components', []) if c.get('lcscPart')}
                profs[f'tr:{i}'] = lcsc
    return profs


def main():
    lock = read(lock_path)
    lock_sha = sha(lock_path.read_bytes())
    assert all(sha(Path(p).read_bytes()) == hsh for p, hsh in lock['hashes'].items()), 'Lock hash mismatch!'

    archives = [p for p in root.glob('r21-blind*/blind.jsonl') if p.parent.name[9:].isdigit() and int(p.parent.name[9:]) < 1001]
    archives += [root / f'r21-unit1/{s}.jsonl' for s in ('train', 'val')]
    prior = {sig(net) for p in archives for net in rows(p)}
    known_hashes = {net['sourceHash'] for p in archives for net in rows(p)}
    past_owners = {
        rows(p)[0]['projectName'].split('/')[0].lower()
        for p in root.glob('r21-blind*-input/manifest.jsonl')
        if p.parent.name[9:-6].isdigit() and int(p.parent.name[9:-6]) < 1001
    }
    train_boms = load_train_bom_profiles()

    sources = []
    details = []
    errors = []
    bom_warnings = []
    per_proj_stats = defaultdict(dict)
    total_by_model = {mk: Counter() for mk in MODELS}

    for i, x in enumerate(lock['projects'], start=1001):
        owner = x['slug'].split('/')[0].lower()
        assert owner not in past_owners, f'Owner overlap with history: {x["slug"]}'
        assert not ep.deny.search(x['slug'] + x['path'])

        row = dict(index=i, project=x['slug'], commit=x['commit'], path=x['path'], result='excluded', tasks=0, multiTasks=0)
        sources.append(row)
        p = root / f'r21-blind{i}'
        before = set(prior)
        if (p / 'blind.jsonl').exists():
            nets = rows(p / 'blind.jsonl')
            prior.update(map(sig, nets))
        assert not (test_dir / f'{i}-score-error.txt').exists(), f'Score error exists on {i}'
        score_file = test_dir / f'{i}-scores.json'
        if not score_file.exists():
            if (test_dir / f'{i}-error.txt').exists():
                row['result'] = (test_dir / f'{i}-error.txt').read_text('utf8').splitlines()[-1][:140]
            elif (test_dir / 'states.json').exists():
                row['result'] = read(test_dir / 'states.json').get(str(i), 'excluded')
            continue

        raw = subprocess.check_output(['git', '--git-dir=' + x['gitDir'], 'show', f"{x['commit']}:{x['path']}"], timeout=90)
        digest = sha(raw)
        assert digest == read(test_dir / f'{i}-source.json')['source'] and digest not in known_hashes
        known_hashes.add(digest)
        row['digest'] = digest

        # BOM near-duplicate check against ALL training projects
        doc_ep = read(next(p.glob('epro*.json')))
        cur_lcsc = {str(c['lcscPart']).strip().upper() for pg in doc_ep.get('pages', []) for c in pg.get('components', []) if c.get('lcscPart')}
        for tk, tbom in train_boms.items():
            jl = jaccard(cur_lcsc, tbom)
            if jl >= 0.45:
                bom_warnings.append({'blindIndex': i, 'blindRepo': x['slug'], 'trainKey': tk, 'lcscJaccard': round(jl, 3), 'shared': len(cur_lcsc & tbom)})

        # Independently re-extract physical PAD_NET sets directly from raw git archive!
        assert all(net['sourceHash'] == digest for net in nets)
        docs = ep.documents(raw)
        physical = {}
        for (kind, uid), doc in docs.items():
            if kind != 'PCB':
                continue
            refs = ep.attrs(doc)
            links = defaultdict(list)
            for k, v in doc['PAD_NET'].items():
                _, parent, num, _ = json.loads(k)
                if not v['padNet']:
                    continue
                links[v['padNet']].append(f"{refs[parent].get('Designator')}.{num}")
            physical[uid] = {tuple(sorted(v)) for v in links.values()}
        assert all(tuple(sorted(e['id'] for e in net['endpoints'])) in physical[net['pcbId']] for net in nets)

        unique = {(net['pcbId'], tuple(e['id'] for e in net['endpoints'])) for net in nets if sig(net) not in before}
        tasks = rows(p / 'tasks-blind.jsonl')
        guard = rows(root / f'r21-guard2{i}/blind.jsonl')
        valid = {}
        for t, g in zip(tasks, guard, strict=True):
            assert key(t) == key(g) and not g['missing'] and not g['truthBlocked']
            available = set(t['numbers']) - set(g['componentReasons'])
            if key(t)[:2] in unique and len(available) > len(t['truth']):
                valid[key(t)] = (available, t)

        cases = read(score_file)
        assert len(cases) == len(valid) and set(map(key, cases)) == valid.keys()
        for t in cases:
            allowed, q = valid[key(t)]
            assert t['gold'] == sorted(e.rpartition('.')[2] for e in t['origin'] if e.rpartition('.')[0] == t['target'])
            for mk in MODELS:
                assert all(pin in allowed and not q['candidates'][q['numbers'].index(pin)]['veto'] for pin in t[mk])

        for mk in MODELS:
            owners = defaultdict(list)
            st = Counter()
            for j, t in enumerate(cases):
                for pin in t[mk]:
                    owners[(t['pcb'], t['target'], pin)].append(j)
            st['conflict'] = sum(len(v) - 1 for v in owners.values())
            for t in cases:
                gset = set(t['gold'])
                pset = set(t[mk])
                ok = (t[mk] == t['gold'])
                issued = bool(pset)
                t3_ok = bool(set(t['top3'][mk]) & gset)
                # Dangerous role violation check
                danger = 0
                if issued:
                    pin_idx = {pn: idx_p for idx_p, pn in enumerate(t['pins'])}
                    for pin in pset:
                        pi = pin_idx[pin]
                        if t['veto'][pi] or any((pr, t['candRoles'][pi]) in INCOMPAT_D for pr in t['peerRoles']):
                            danger = 1
                assigned = {j for pin in gset for j in owners[(t['pcb'], t['target'], pin)]}
                st.update(
                    n=1,
                    hit=int(ok),
                    issued=int(issued),
                    abstain=int(not issued),
                    top3=int(t3_ok),
                    dangerous=danger,
                    multi=int(len(gset) > 1),
                    multiFull=int(len(gset) > 1 and ok),
                    fragments=int(len(gset) > 1 and any(not (gset <= set(cases[j][mk])) for j in assigned)),
                    split=int(len(gset) > 1 and len(assigned) > 1),
                )
            per_proj_stats[mk][i] = dict(st)
            total_by_model[mk].update(st)

        for t in cases:
            details.append({
                'index': i, 'repo': x['slug'], 'pcb': t['pcb'], 'target': t['target'],
                'origin': ','.join(t['origin']), 'gold': ','.join(t['gold']),
                'multi': int(len(t['gold']) > 1),
                **{mk: ','.join(t[mk]) for mk in MODELS},
            })
            if t['t2n_strict'] != t['gold']:
                errors.append({
                    'index': i, 'repo': x['slug'], 'target': t['target'],
                    'origin': ','.join(t['origin']), 'gold': ','.join(t['gold']),
                    'multi': int(len(t['gold']) > 1),
                    't2n_strict': ','.join(t['t2n_strict']),
                    'status': 'abstain' if not t['t2n_strict'] else 'wrong',
                    'm': ','.join(t['m']), 'l': ','.join(t['l']), 'k': ','.join(t['k']),
                })

        row['result'] = 'scored'
        row['tasks'] = len(cases)
        row['multiTasks'] = sum(len(t['gold']) > 1 for t in cases)

    # Compute summary + largest-project drop sensitivity!
    scored_ids = sorted(per_proj_stats['t2n_strict'].keys())
    largest_id = max(scored_ids, key=lambda idx_p: per_proj_stats['t2n_strict'][idx_p]['n']) if scored_ids else None
    summary = {}
    for mk in MODELS:
        tot = total_by_model[mk]
        n_tot = max(1, tot['n'])
        macro = float(np.mean([st['hit'] / max(1, st['n']) for st in per_proj_stats[mk].values()])) if per_proj_stats[mk] else 0.0
        # Drop largest project
        drop_recs = [st for idx_p, st in per_proj_stats[mk].items() if idx_p != largest_id]
        drop_n = sum(st['n'] for st in drop_recs)
        drop_hit = sum(st['hit'] for st in drop_recs)
        drop_iss = sum(st['issued'] for st in drop_recs)
        summary[mk] = {
            **dict(tot),
            'hitRate': round(tot['hit'] / n_tot, 4),
            'coverage': round(tot['issued'] / n_tot, 4),
            'precisionOnIssued': round(tot['hit'] / max(1, tot['issued']), 4),
            'top3Rate': round(tot['top3'] / n_tot, 4),
            'macroHitRate': round(macro, 4),
            'dropLargest': {
                'droppedIndex': largest_id,
                'n': drop_n,
                'hit': drop_hit,
                'hitRate': round(drop_hit / max(1, drop_n), 4),
                'issued': drop_iss,
                'coverage': round(drop_iss / max(1, drop_n), 4),
            },
        }

    # Honest gate check against ALL baselines (k, l, m)
    def gate_vs(cand: str, base: str):
        c, b_ = summary[cand], summary[base]
        checks = {
            'zeroConflicts': c['conflict'] == 0,
            'zeroSplits': c['split'] == 0,
            'zeroDangerous': c['dangerous'] == 0,
            'hitGeBase': c['hit'] >= b_['hit'],
            'macroGeBase': c['macroHitRate'] >= b_['macroHitRate'],
            'dropLargestHitGeBase': c['dropLargest']['hitRate'] >= b_['dropLargest']['hitRate'],
        }
        return {'pass': all(checks.values()), 'checks': checks}

    gate = {
        't2n_strict_vs_m': gate_vs('t2n_strict', 'm'),
        't2n_strict_vs_l': gate_vs('t2n_strict', 'l'),
        't2n_strict_vs_k': gate_vs('t2n_strict', 'k'),
        't2n_no_num_guard_vs_m': gate_vs('t2n_no_num_guard', 'm'),
        't2n_no_num_guard_vs_l': gate_vs('t2n_no_num_guard', 'l'),
    }

    report = {
        'lockSha256': lock_sha,
        'hashCheckPassed': True,
        'validProjects': len(scored_ids),
        'totalTasks': total_by_model['t2n_strict']['n'],
        'totalMultiTasks': total_by_model['t2n_strict']['multi'],
        'targetMet_4proj_150tasks': (len(scored_ids) >= 4 and total_by_model['t2n_strict']['n'] >= 150),
        'bomNearDuplicateWarnings': bom_warnings,
        'summary': summary,
        'perProject': {mk: per_proj_stats[mk] for mk in MODELS},
        'gate': gate,
    }
    (n_dir / 'audit.json').write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding='utf8')

    def save_csv(fname, data):
        if not data:
            return
        with (n_dir / fname).open('w', encoding='utf-8-sig', newline='') as fp:
            w = csv.DictWriter(fp, fieldnames=list(dict.fromkeys(k for row in data for k in row)))
            w.writeheader()
            w.writerows(data)

    save_csv('sources.csv', sources)
    save_csv('cases.csv', details)
    save_csv('errors.csv', errors)

    print(f'=== N08 INDEPENDENT AUDIT: {len(scored_ids)} valid projects, {total_by_model["t2n_strict"]["n"]} tasks, {total_by_model["t2n_strict"]["multi"]} multi ===')
    if bom_warnings:
        print(f'BOM NEAR-DUP WARNINGS ({len(bom_warnings)}):', bom_warnings[:5])
    for mk in MODELS:
        s = summary[mk]
        print(f"  {mk:18s} | hit={s['hit']}/{s['n']} ({s['hitRate']:.4f}) | iss={s['issued']} ({s['coverage']:.4f}) "
              f"| prec={s['precisionOnIssued']:.4f} | t3={s['top3']} | macro={s['macroHitRate']:.4f} "
              f"| dropL={s['dropLargest']['hit']}/{s['dropLargest']['n']} ({s['dropLargest']['hitRate']:.4f}) "
              f"| multi={s['multiFull']}/{s['multi']} frag={s['fragments']} split={s['split']} conf={s['conflict']} dng={s['dangerous']}")
    print('GATE:', json.dumps(gate, indent=2))


if __name__ == '__main__':
    main()

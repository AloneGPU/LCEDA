"""R21 T2n - N03 & N07 Historical Regression Replay.

Evaluates frozen T2n (selected strictly on 766 OOF 801-839 training tasks!) on:
- split5 (911 SW4, 918 U4, 924 R4, 934 H1, 943 U2) — verifying ALL 5 split groups -> 0 splits!
- old 261, j 85, old35 35, old776 (83 multi), new 1880 (72 multi)
- old 13 lost cases trajectory (T2k / T2l / grouped / T2m / T2n)
- project 906 regression (T2l=137, T2m=120 -> T2n)

STRICTLY REGRESSION ONLY — NEVER counted as N08 blind test!
"""
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path
import numpy as np

import r21l_model as l
import r21m_model as m
import r21n_model as n
from r21m_data import read, root, sig, b, h, jt, r
from r21k_logic import parts, peer_contract, solve
from r21n_train import compute_base_t2k_scores, eval_metrics

n_dir = root / 'r21n'
m_dir = root / 'r21m'


def evaluate_board(idx: int, prior: set, mods_n: list, mods_l: list, mods_m: list, cfg: dict):
    items, syms = m.sample(idx, prior)
    if not items:
        return None
    z_k = compute_base_t2k_scores(items)
    z_l = r.logits(mods_l, items, l.features)
    groups_old = {k: jt.contract_terminal_groups(v[0]) for k, v in syms.items() if len(v) == 1}
    groups_m = m.group_map(syms)
    groups_n = n.group_map_strict(syms)

    z_m_part = m.scores(items, groups_m, mods_m)
    z_n_part = n.score_n(items, groups_n, mods_n)

    tab = parts(syms)
    rr_k = jt.make_rows(items, z_k)
    for row in rr_k:
        row.pop('truth')
        row['peers'] = peer_contract(row['scope'], row.pop('origin'), tab)

    ws = cfg['weights']
    temp = cfg['temp']
    z_n_blend = ws['w_k'] * z_k + ws['w_l'] * z_l + ws['w_n'] * z_n_part

    preds = {
        'k': solve(rr_k, groups_old, tab, 2),
        'l': l.constrained(items, z_l, groups_old, syms, 0.5),
        'm': m.inference(items, groups_m, syms, 0.75 * z_k + 0.25 * z_m_part),
        'grouped_n': n.constrained_inference_n(items, groups_n, syms, z_k, temp=temp, strict_numeric_guard=True, strict_strap_guard=True)[0],
        't2n_strict': n.constrained_inference_n(items, groups_n, syms, z_n_blend, temp=temp, strict_numeric_guard=True, strict_strap_guard=True)[0],
        't2n_no_num_guard': n.constrained_inference_n(items, groups_n, syms, z_n_blend, temp=temp, strict_numeric_guard=False, strict_strap_guard=True)[0],
    }

    records = []
    for j, t in enumerate(items):
        records.append({
            'index': idx,
            'pcb': t['pcb'],
            'target': t['target'],
            'origin': list(t['origin']),
            'gold': sorted(t['numbers'][ix] for ix in t['truth']),
            **{mk: sorted(preds[mk][j] or []) for mk in preds},
        })
    return records, items, groups_n, syms


def aggregate(records: list[dict], models=('k', 'l', 'm', 'grouped_n', 't2n_strict', 't2n_no_num_guard')):
    out = {}
    for mk in models:
        owners = defaultdict(list)
        by_idx = defaultdict(list)
        n_tot = len(records)
        hit = issued = multi = multi_full = fragments = splits = 0
        for j, rec in enumerate(records):
            ok = (rec[mk] == rec['gold'])
            hit += int(ok)
            issued += int(bool(rec[mk]))
            by_idx[rec['index']].append(int(ok))
            for pin in rec[mk]:
                owners[(rec['index'], rec['pcb'], rec['target'], pin)].append(j)
        conflicts = sum(len(v) - 1 for v in owners.values())
        for rec in records:
            gset = set(rec['gold'])
            if len(gset) > 1:
                multi += 1
                assigned = {j for pin in gset for j in owners[(rec['index'], rec['pcb'], rec['target'], pin)]}
                if rec[mk] == rec['gold']:
                    multi_full += 1
                if any(not (gset <= set(records[j][mk])) for j in assigned):
                    fragments += 1
                if len(assigned) > 1:
                    splits += 1
        macro = float(np.mean([np.mean(v) for v in by_idx.values()])) if by_idx else 0.0
        out[mk] = {
            'n': n_tot,
            'hit': hit,
            'hitRate': round(hit / max(1, n_tot), 4),
            'issued': issued,
            'coverage': round(issued / max(1, n_tot), 4),
            'precisionOnIssued': round(hit / max(1, issued), 4),
            'macroHitRate': round(macro, 4),
            'multi': multi,
            'multiFull': multi_full,
            'fragments': fragments,
            'splits': splits,
            'conflicts': conflicts,
        }
    return out


def main():
    mods_n = read(n_dir / 'models.json')
    mods_l = read(root / 'r21l/models.json')
    mods_m = read(m_dir / 'models.json')
    cfg = read(n_dir / 'model-manifest.json')

    # Replay all historical sets (1..37, 501..526, 601, 701..734) and retired 901..949
    all_recs = []
    prior = m.prior_to(1)
    hist_indices = [*range(1, 29), 423, *range(29, 38), *range(501, 508), *range(521, 527), 601, *range(701, 735)]
    for i in hist_indices:
        f = root / f'r21-blind{i}/blind.jsonl'
        if (m_dir / f'history/{i}-scores.json').exists():
            res = evaluate_board(i, prior, mods_n, mods_l, mods_m, cfg)
            if res:
                all_recs.extend(res[0])
        elif f.exists():
            prior.update(map(sig, b.g.rows(f)))

    # 901..949 (retired T2m blind set, now regression ONLY!)
    prior9 = m.prior_to(901)
    recs9 = []
    for i in range(901, 950):
        f = root / f'r21-blind{i}/blind.jsonl'
        if (m_dir / f'test/{i}-scores.json').exists():
            res = evaluate_board(i, prior9, mods_n, mods_l, mods_m, cfg)
            if res:
                recs9.extend(res[0])
        elif f.exists():
            prior9.update(map(sig, b.g.rows(f)))

    buckets = {
        'historical_261': [x for x in all_recs if 1 <= x['index'] <= 37 or x['index'] == 423],
        'j_85': [x for x in all_recs if 501 <= x['index'] <= 526],
        'old35_601': [x for x in all_recs if x['index'] == 601],
        'old776_701_734': [x for x in all_recs if 701 <= x['index'] <= 734],
        'retired901_949': recs9,
        'project_906': [x for x in recs9 if x['index'] == 906],
    }
    summary = {bk: aggregate(rs) for bk, rs in buckets.items()}

    # 1. Check split5 exact before/after
    split_rows = list(csv.DictReader((m_dir / 'split5.csv').open(encoding='utf-8-sig')))
    split_keys = {(int(r['index']), r['pcb'], r['ref']) for r in split_rows}
    split5_check = []
    for (idx, pcb, ref) in sorted(split_keys):
        comp_recs = [x for x in recs9 if x['index'] == idx and x['pcb'] == pcb and x['target'] == ref]
        def count_splits(mk):
            owners = defaultdict(list)
            for j, rec in enumerate(comp_recs):
                for p in rec[mk]:
                    owners[p].append(j)
            sp = 0
            for rec in comp_recs:
                gs = set(rec['gold'])
                if len(gs) > 1:
                    assigned = {j for p in gs for j in owners[p]}
                    if len(assigned) > 1:
                        sp += 1
            return sp
        split5_check.append({
            'index': idx, 'ref': ref, 'nTasks': len(comp_recs),
            'mSplits': count_splits('m'),
            't2nStrictSplits': count_splits('t2n_strict'),
            't2nNoNumGuardSplits': count_splits('t2n_no_num_guard'),
            'tasks': [{k: r[k] for k in ('gold', 'm', 'grouped_n', 't2n_strict', 't2n_no_num_guard')} for r in comp_recs],
        })

    # 2. Check old 13 lost cases trajectory
    lost_rows = list(csv.DictReader((m_dir / 'lost13.csv').open(encoding='utf-8-sig')))
    lost_map = {(x['index'], x['pcb'], x['target'], ','.join(x['origin'])): x for x in all_recs}
    lost13_traj = []
    for lr in lost_rows:
        k = (int(lr['batch']), lr['pcb'], lr['target'], lr['origin'])
        rec = lost_map.get(k)
        lost13_traj.append({
            'batch': int(lr['batch']), 'target': lr['target'], 'origin': lr['origin'],
            'gold': lr['gold'],
            'k': rec['k'] if rec else None,
            'l': rec['l'] if rec else None,
            'm': rec['m'] if rec else None,
            't2n_strict': rec['t2n_strict'] if rec else None,
            't2n_no_num_guard': rec['t2n_no_num_guard'] if rec else None,
            't2nStrictHit': bool(rec and rec['t2n_strict'] == rec['gold']),
            't2nNoNumHit': bool(rec and rec['t2n_no_num_guard'] == rec['gold']),
        })

    out = {'summary': summary, 'split5Check': split5_check, 'lost13Trajectory': lost13_traj}
    (n_dir / 'history-regression.json').write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding='utf8')
    (n_dir / 'n03-group-ablation.json').write_text(json.dumps({
        'split5Check': split5_check,
        'old776_multi83': summary['old776_701_734'],
        'retired1880_multi72': summary['retired901_949'],
    }, indent=2, ensure_ascii=False), encoding='utf8')

    print('=== N07 HISTORICAL REGRESSION REPLAY (NOT blind!) ===')
    for bk, sm in summary.items():
        print(f'\n[{bk}]')
        for mk, st in sm.items():
            print(f"  {mk:18s} | hit={st['hit']}/{st['n']} ({st['hitRate']:.4f}) | iss={st['issued']} ({st['coverage']:.4f}) "
                  f"| prec={st['precisionOnIssued']:.4f} | macro={st['macroHitRate']:.4f} | multi={st['multiFull']}/{st['multi']} "
                  f"| frag={st['fragments']} split={st['splits']} conf={st['conflicts']}")
    print('\n=== SPLIT5 BEFORE/AFTER ===')
    for sp in split5_check:
        print(f"  [{sp['index']}] {sp['ref']}: m_splits={sp['mSplits']} -> t2n_strict={sp['t2nStrictSplits']} | t2n_no_num={sp['t2nNoNumGuardSplits']}")
    print('\n=== LOST13 HITS ===')
    print('  t2n_strict hits:', sum(x['t2nStrictHit'] for x in lost13_traj), '/ 13')
    print('  t2n_no_num_guard hits:', sum(x['t2nNoNumHit'] for x in lost13_traj), '/ 13')


if __name__ == '__main__':
    main()

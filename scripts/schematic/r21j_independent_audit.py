"""R21 T2j - J09: Independent audit script for Batch 1, Batch 2, and Combined J08 Blind Set.

Recomputes every metric, ownership invariant, leakage check, and gate verdict
directly from raw tasks, guards, freeze.json, and immutable blind results.
Does NOT import r21j_blind, r21j_blind_batch2, or r21j_assign scoring helpers.
"""
from collections import Counter, defaultdict
import csv
import hashlib
import json
from pathlib import Path
import re
import numpy as np

root = Path('.cache')
j_dir = root / 'r21j'

INCOMPAT = {
    ('ground', 'supply'), ('supply', 'ground'),
    ('dp', 'dm'), ('dm', 'dp'),
    ('SCL', 'SDA'), ('SDA', 'SCL'),
}
METHODS = ('rules', 't2h', 't2i', 't2j_assign_only', 't2j')


def load_json(p: Path):
    return json.loads(p.read_text(encoding='utf8'))


def load_jsonl(p: Path):
    return [json.loads(line) for line in p.read_bytes().splitlines() if line.strip()]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def key(t: dict):
    return (t['board'], t.get('pcb'), t['target'], tuple(t['origin']))


def net_sig(n: dict):
    return tuple(sorted((e['part'], e['pin']) for e in n['endpoints']))


def is_dangerous(rec: dict, pred: list[str] | None) -> bool:
    if not pred:
        return False
    pin_idx = {p: i for i, p in enumerate(rec['pins'])}
    peer = rec.get('peer')
    for p in pred:
        idx = pin_idx[p]
        if rec['blocked'][idx]:
            return True
        if (peer, rec['roles'][idx]) in INCOMPAT:
            return True
    return False


def build_summary(per_project: dict, overall_cnt: dict, overall_inv: dict, cat_cnt: dict):
    summary = {}
    for m in METHODS:
        c = overall_cnt[m]
        inv = overall_inv[m]
        n = max(1, c['n'])
        macro_hit = float(np.mean([p['hitRate'] for p in per_project[m]])) if per_project[m] else 0.0
        macro_cov = float(np.mean([p['coverage'] for p in per_project[m]])) if per_project[m] else 0.0
        cats = {}
        for ck, cc in cat_cnt[m].items():
            cn = max(1, cc['n'])
            cats[ck] = {
                **dict(cc),
                'hitRate': round(cc['fullHit'] / cn, 4),
                'top3Rate': round(cc['top3Hit'] / cn, 4),
                'coverage': round(cc['issued'] / cn, 4),
            }
        summary[m] = {
            'all': {
                **dict(c),
                'hitRate': round(c['fullHit'] / n, 4),
                'top3Rate': round(c['top3Hit'] / n, 4),
                'coverage': round(c['issued'] / n, 4),
                'abstainRate': round(c['abstain'] / n, 4),
                'novelHitRate': round(c['novelHit'] / max(1, c['novel']), 4),
            },
            'macroHitRate': round(macro_hit, 4),
            'macroCoverage': round(macro_cov, 4),
            'categories': cats,
            'invariants': dict(inv),
            'perProject': per_project[m],
        }
    return summary


def check_gate(summary: dict, cand_name: str, base_name: str):
    cand = summary[cand_name]
    base = summary[base_name]
    checks = {
        'zeroSinglePinConflicts': cand['invariants']['singlePinConflicts'] == 0,
        'zeroGroupSplits': cand['invariants']['groupSplits'] == 0,
        'zeroKnownHardViolations': cand['invariants']['knownHardViolations'] == 0,
        'overallHitGeBaseline': cand['all']['hitRate'] >= base['all']['hitRate'],
        'macroHitGeBaseline': cand['macroHitRate'] >= base['macroHitRate'],
        'overallCovGeBaseline': cand['all']['coverage'] >= base['all']['coverage'],
    }
    return {'pass': all(checks.values()), 'checks': checks}


def audit_batch(batch_label: str, blind_dir: Path, hist_hashes: set[str], seen_sigs: set, seen_source_hashes: set[str]):
    lock_path = blind_dir / 'freeze.json'
    res_dir = blind_dir / 'results'
    assert lock_path.exists(), f'Missing freeze manifest: {lock_path}'
    freeze = load_json(lock_path)
    freeze_sha = sha256_file(lock_path)

    # 1. Verify EVERY frozen file hash
    hash_mismatches = []
    for fpath, expected in freeze['hashes'].items():
        p = Path(fpath)
        if not p.exists() or sha256_file(p) != expected:
            hash_mismatches.append(fpath)
    assert not hash_mismatches, f'{batch_label} freeze hash mismatch: {hash_mismatches}'

    result_files = sorted(res_dir.glob('j*.json'), key=lambda p: int(p.stem[1:])) if res_dir.exists() else []
    per_project = {m: [] for m in METHODS}
    overall_cnt = {m: Counter() for m in METHODS}
    overall_inv = {m: Counter() for m in METHODS}
    cat_cnt = {m: {c: Counter() for c in ('digital', 'control', 'power_ground')} for m in METHODS}
    failure_samples = []

    for rf in result_files:
        rep = load_json(rf)
        idx = rep['idx']
        entry = freeze['projects'][idx - 1]
        meta = rep['meta']
        assert rep['freezeSha256'] == freeze_sha, f'{batch_label} freezeSha256 mismatch on j{idx}'
        assert [meta['projectName'], meta['commit'], meta['original']] == [entry['repo'], entry['commit'], entry['path']]
        sh = meta['sourceHash'].lower()
        assert sh not in hist_hashes, f'{batch_label} source hash leaked from history on j{idx}'
        assert sh not in seen_source_hashes, f'{batch_label} duplicate source hash across batches on j{idx}'
        seen_source_hashes.add(sh)

        tag = rep['tag']
        guard_tag = rep['guardTag']
        src_file = root / f'{tag}-input' / meta['fileName']
        assert sha256_file(src_file) == meta['sourceHash'], f'{batch_label} source file tampered on j{idx}'

        raw_tasks = {key(t): t for t in load_jsonl(root / tag / 'tasks-blind.jsonl')}
        raw_guards = {key(t): t for t in load_jsonl(root / guard_tag / 'blind.jsonl')}
        assert raw_tasks.keys() == raw_guards.keys(), f'{batch_label} task/guard key mismatch on j{idx}'
        nets = load_jsonl(root / tag / 'blind.jsonl')
        blocked_nets = {(n.get('pcbId'), tuple(e['id'] for e in n['endpoints'])) for n in nets if net_sig(n) in seen_sigs}
        seen_sigs.update(map(net_sig, nets))

        valid = {}
        for k, t in raw_tasks.items():
            if not k[1] or (k[1], k[3]) in blocked_nets:
                continue
            rem = set(t['numbers']) - set(raw_guards[k]['componentReasons'])
            if len(rem) > len(t['truth']):
                valid[k] = rem

        rec_keys = {key(r) for r in rep['records']}
        assert len(valid) == len(rep['records']) and valid.keys() == rec_keys, f'{batch_label} valid task set mismatch on j{idx}'

        groups = {}
        for gk, gv in rep.get('groups', {}).items():
            parts = gk.split('|')
            groups[(parts[0], None if parts[1] == 'None' else parts[1], parts[2])] = gv

        truth_owners = Counter()
        for r in rep['records']:
            k = key(r)
            actual = {raw_tasks[k]['numbers'][j] for j in raw_tasks[k]['truth']}
            assert actual == set(r['truth']), f'{batch_label} truth mismatch on j{idx} {k}'
            for p in actual:
                truth_owners[k[:3] + (p,)] += 1
        assert max(truth_owners.values(), default=0) <= 1, f'{batch_label} duplicate ground-truth pin on j{idx}'

        for m in METHODS:
            cnt = Counter()
            pin_owners = defaultdict(list)
            grp_splits = 0
            hard_viol = 0
            for ri, r in enumerate(rep['records']):
                k = key(r)
                actual = set(r['truth'])
                pred = r['predictions'][m]
                issued = pred is not None
                full_hit = issued and set(pred) == actual
                partial_hit = issued and bool(set(pred) & actual) and set(pred) != actual
                wrong = issued and not (set(pred) & actual)
                danger = is_dangerous(r, pred)
                t3_hit = bool(set(r['top3'][m]) & actual)
                is_multi = len(actual) > 1
                is_novel = bool(r['novel'])

                if issued:
                    assert all(p in valid[k] for p in pred), f'{batch_label} invalid/guarded pin by {m} on j{idx} {k}'
                    for p in pred:
                        pin_owners[k[:3] + (p,)].append(ri)
                    for gname, members in groups.get(k[:3], {}).items():
                        mset = set(members)
                        inter = set(pred) & mset
                        if inter and inter != mset:
                            grp_splits += 1
                    if danger:
                        hard_viol += 1

                cnt.update(
                    n=1,
                    issued=int(issued),
                    abstain=int(not issued),
                    fullHit=int(full_hit),
                    partialHit=int(partial_hit),
                    wrong=int(wrong),
                    dangerous=int(danger),
                    top3Hit=int(t3_hit),
                    multi=int(is_multi),
                    multiComplete=int(is_multi and full_hit),
                    novel=int(is_novel),
                    novelHit=int(is_novel and full_hit),
                )
                cat_cnt[m][r['category']].update(
                    n=1, issued=int(issued), fullHit=int(full_hit), top3Hit=int(t3_hit)
                )

                if m == 't2j' and not full_hit:
                    failure_samples.append([
                        batch_label, idx, meta['projectName'], r['target'], ','.join(r['origin']),
                        r['category'], int(is_novel), int(is_multi),
                        ','.join(sorted(actual)),
                        '' if pred is None else ','.join(sorted(pred)),
                        'abstain' if not issued else ('partial' if partial_hit else 'wrong'),
                        int(danger),
                        '' if r['predictions']['t2i'] is None else ','.join(sorted(r['predictions']['t2i'])),
                        '' if r['predictions']['t2h'] is None else ','.join(sorted(r['predictions']['t2h'])),
                    ])

            single_conf = sum(len(v) - 1 for v in pin_owners.values() if len(v) > 1)
            n = max(1, cnt['n'])
            per_project[m].append({
                'batch': batch_label,
                'idx': idx,
                'repo': meta['projectName'],
                'n': cnt['n'],
                'issued': cnt['issued'],
                'abstain': cnt['abstain'],
                'coverage': round(cnt['issued'] / n, 4),
                'fullHit': cnt['fullHit'],
                'hitRate': round(cnt['fullHit'] / n, 4),
                'top3Hit': cnt['top3Hit'],
                'top3Rate': round(cnt['top3Hit'] / n, 4),
                'multi': cnt['multi'],
                'multiComplete': cnt['multiComplete'],
                'novel': cnt['novel'],
                'novelHit': cnt['novelHit'],
                'dangerous': cnt['dangerous'],
                'singlePinConflicts': single_conf,
                'groupSplits': grp_splits,
            })
            overall_cnt[m].update(cnt)
            overall_inv[m].update(singlePinConflicts=single_conf, groupSplits=grp_splits, knownHardViolations=hard_viol)

    return {
        'freezeSha256': freeze_sha,
        'projectCount': len(result_files),
        'totalTasks': overall_cnt['t2j']['n'],
        'perProject': per_project,
        'overallCnt': overall_cnt,
        'overallInv': overall_inv,
        'catCnt': cat_cnt,
        'failureSamples': failure_samples,
    }


def main():
    hist_hashes = set()
    for p in [root / 'takeover-clean-final/manifest.jsonl', *root.glob('r21-blind*-input/manifest.jsonl')]:
        if re.search(r'r21-blind5\d\d-input', str(p)):
            continue
        if p.exists():
            for row in load_jsonl(p):
                if row.get('sourceHash'):
                    hist_hashes.add(row['sourceHash'].lower())

    hist_sigs = set()
    for hp in [root / 'r21-unit1/train.jsonl', root / 'r21-unit1/val.jsonl', *[root / f'r21-blind{j}/blind.jsonl' for j in [*range(1, 38), 423]]]:
        if hp.exists():
            for n in load_jsonl(hp):
                hist_sigs.add(net_sig(n))

    seen_sigs = set(hist_sigs)
    seen_source_hashes = set()

    batches_to_audit = [('batch1', j_dir / 'blind')]
    if (j_dir / 'blind-batch2/freeze.json').exists():
        batches_to_audit.append(('batch2', j_dir / 'blind-batch2'))

    raw_batches = {}
    comb_pp = {m: [] for m in METHODS}
    comb_cnt = {m: Counter() for m in METHODS}
    comb_inv = {m: Counter() for m in METHODS}
    comb_cat = {m: {c: Counter() for c in ('digital', 'control', 'power_ground')} for m in METHODS}
    comb_fails = []

    for label, bdir in batches_to_audit:
        rb = audit_batch(label, bdir, hist_hashes, seen_sigs, seen_source_hashes)
        raw_batches[label] = rb
        for m in METHODS:
            comb_pp[m].extend(rb['perProject'][m])
            comb_cnt[m].update(rb['overallCnt'][m])
            comb_inv[m].update(rb['overallInv'][m])
            for c in ('digital', 'control', 'power_ground'):
                comb_cat[m][c].update(rb['catCnt'][m][c])
        comb_fails.extend(rb['failureSamples'])

    batches_report = {}
    for label, rb in raw_batches.items():
        sm = build_summary(rb['perProject'], rb['overallCnt'], rb['overallInv'], rb['catCnt'])
        batches_report[label] = {
            'freezeSha256': rb['freezeSha256'],
            'validProjectCount': rb['projectCount'],
            'totalTasks': rb['totalTasks'],
            'summary': sm,
            'gate': {
                't2j_vs_t2i': check_gate(sm, 't2j', 't2i'),
                't2j_vs_rules': check_gate(sm, 't2j', 'rules'),
                't2j_vs_t2h_unsafe_ref': check_gate(sm, 't2j', 't2h'),
                't2j_assign_only_vs_t2i': check_gate(sm, 't2j_assign_only', 't2i'),
            },
        }

    comb_summary = build_summary(comb_pp, comb_cnt, comb_inv, comb_cat)
    comb_gate = {
        't2j_vs_t2i': check_gate(comb_summary, 't2j', 't2i'),
        't2j_vs_rules': check_gate(comb_summary, 't2j', 'rules'),
        't2j_vs_t2h_unsafe_ref': check_gate(comb_summary, 't2j', 't2h'),
        't2j_assign_only_vs_t2i': check_gate(comb_summary, 't2j_assign_only', 't2i'),
    }
    comb_projects = sum(rb['projectCount'] for rb in raw_batches.values())
    comb_tasks = comb_cnt['t2j']['n']

    report = {
        'hashChecksPassed': True,
        'leakageChecksPassed': True,
        'batches': batches_report,
        'combined': {
            'validProjectCount': comb_projects,
            'totalTasks': comb_tasks,
            'targetMet_4proj_150tasks': (comb_projects >= 4 and comb_tasks >= 150),
            'summary': comb_summary,
            'gate': comb_gate,
        },
    }
    (j_dir / 'j09-independent-audit.json').write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding='utf8')

    with (j_dir / 'j09-failure-samples.csv').open('w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['batch', 'idx', 'repo', 'target', 'origin', 'category', 'novel', 'multi', 'actual', 't2j_pred', 'status', 'dangerous', 't2i_pred', 't2h_pred'])
        w.writerows(comb_fails)

    def show_block(title, sm, gate_obj, np_cnt, nt_cnt):
        print(f'\n=== {title}: {np_cnt} valid projects, {nt_cnt} tasks ===')
        for m in METHODS:
            s = sm[m]
            a = s['all']
            inv = s['invariants']
            print(f"  {m:16s} | hit={a['fullHit']}/{a['n']} ({a['hitRate']:.4f}) | iss={a['issued']} ({a['coverage']:.4f}) "
                  f"| t3={a['top3Hit']} ({a['top3Rate']:.4f}) | macro={s['macroHitRate']:.4f} | multi={a['multiComplete']}/{a['multi']} "
                  f"| novel={a['novelHit']}/{a['novel']} | conf={inv['singlePinConflicts']} split={inv['groupSplits']} hard={inv['knownHardViolations']}")
        print('  GATE t2j_vs_t2i:', gate_obj['t2j_vs_t2i'])
        print('  GATE t2j_vs_rules:', gate_obj['t2j_vs_rules'])
        print('  GATE t2j_assign_only_vs_t2i:', gate_obj['t2j_assign_only_vs_t2i'])

    for label, br in batches_report.items():
        show_block(f'J09 AUDIT [{label}]', br['summary'], br['gate'], br['validProjectCount'], br['totalTasks'])
    show_block('J09 AUDIT [COMBINED J08]', comb_summary, comb_gate, comb_projects, comb_tasks)


if __name__ == '__main__':
    main()

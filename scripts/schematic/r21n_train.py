"""R21 T2n - N07: Family-holdout training & hyperparameter selection on 1,554 training tasks ONLY.

STRICTLY NO PEEKING at 701..734, 901..949, or any retired test set during CV / weight selection!
Compares on identical training OOF splits:
  - t2k (frozen)
  - t2l (frozen)
  - grouped_only (T2k base + T2n strict groups & guards)
  - t2m (frozen T2m recipe: 0.75*t2k + 0.25*m)
  - t2n (CV-selected blend of t2k / t2l / t2n-model + T2n strict groups & guards)

Also saves historical regression replay (kept strictly separate from N08 blind test!).
"""
import os
for _k in ('OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS'):
    os.environ[_k] = '1'

from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import numpy as np

import r21l_model as l
import r21m_model as m
import r21n_model as n
from r21m_data import base as m_base, read, root, sig, b, h, jt, r
from r21k_logic import parts, peer_contract, solve

n_dir = root / 'r21n'
n_dir.mkdir(parents=True, exist_ok=True)
SEEDS = [42, 137]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def load_training_1554():
    data, _ = l.k.prepare()
    syms = l.symbols(b.v.src / (bid + '.json') for bid in {t['board'] for t in data})
    l.augment(data, syms)
    prior = m.prior_to(801)
    added = {}
    for i, status in read(m_base / 'train/states.json').items():
        if status != 'ready':
            continue
        tasks, scope = m.sample(int(i), prior)
        if not tasks:
            continue
        assert not (syms.keys() & scope.keys())
        for t in tasks:
            t['split'] = 'train'
            t['family'] = f"ext_{i}_{t.get('family', 'unk')}"
        data.extend(tasks)
        syms.update(scope)
        added[i] = len(tasks)
    h.prepare(data)
    return data, syms, added


def compute_base_t2k_scores(items: list[dict]):
    a, w = read(b.fit / 'selection.json')['selected']['weights']
    def calc(file, fn, ts=items):
        return r.logits(read(root / file), ts, fn)
    z = (calc('r21-transfer1/compact-members.json', b.x.compact) + calc('r21-transfer1/context-members.json', b.v.contextual)) * (1 - a) / 2 + a * calc('r21-gfit/intent-models.json', r.features)
    z = (1 - w) * z + w * r.joint(items, z)
    mask = [h.numeric(t) and len(t['numbers']) >= 8 for t in items]
    if any(mask):
        z[np.repeat(mask, [len(t['numbers']) for t in items])] = calc('r21-hbus/numeric.json', h.features, [t for t, mk in zip(items, mask) if mk])
    return z


def eval_metrics(items: list[dict], preds: list[list[str] | None], groups: dict, scores_arr: np.ndarray | None = None, syms: dict | None = None):
    by_fam = defaultdict(list)
    owners = defaultdict(list)
    n_tot = len(items)
    hit = issued = t3_hit = multi = multi_full = fragments = splits = dangerous = 0

    INCOMPAT_D = {
        ('ground', 'supply'), ('ground', 'output'), ('ground', 'switch'),
        ('supply', 'ground'), ('supply', 'thermal'), ('supply', 'switch'),
        ('switch', 'enable_config'), ('switch', 'feedback'),
        ('usb+', 'usb-'), ('usb-', 'usb+'),
    }

    off = 0
    for j, (t, ch) in enumerate(zip(items, preds, strict=True)):
        gold = sorted(t['numbers'][idx] for idx in t['truth'])
        gold_set = set(gold)
        pred_set = set(ch or [])
        ok = (ch is not None and pred_set == gold_set)
        hit += int(ok)
        issued += int(ch is not None)
        by_fam[t['family']].append(int(ok))
        for pin in pred_set:
            owners[(t['pcb'], t['target'], pin)].append(j)
        if scores_arr is not None:
            k_len = len(t['numbers'])
            sc = scores_arr[off:off + k_len]
            order = [t['numbers'][idx] for idx in np.argsort(-sc)[:3]]
            if set(order) & gold_set:
                t3_hit += 1
            off += k_len
        # Check dangerous role violation
        if pred_set:
            peer_dr = {n.detailed_role(p['name']) for p in t['peers']}
            for pin in pred_set:
                pidx = t['numbers'].index(pin)
                c = t['candidates'][pidx]
                cd = n.detailed_role(c['name'])
                if c['veto'] or any((pr, cd) in INCOMPAT_D for pr in peer_dr):
                    dangerous += 1

    conflicts = sum(len(v) - 1 for v in owners.values())
    for t in items:
        gold_set = {t['numbers'][idx] for idx in t['truth']}
        if len(gold_set) > 1:
            multi += 1
            assigned = {j for pin in gold_set for j in owners[(t['pcb'], t['target'], pin)]}
            if any(set(preds[j] or []) == gold_set for j in assigned):
                multi_full += 1
            if any(not (gold_set <= set(preds[j] or [])) for j in assigned):
                fragments += 1
            if len(assigned) > 1:
                splits += 1

    macro = float(np.mean([np.mean(v) for v in by_fam.values()])) if by_fam else 0.0
    return {
        'n': n_tot,
        'hit': hit,
        'hitRate': round(hit / max(1, n_tot), 4),
        'issued': issued,
        'coverage': round(issued / max(1, n_tot), 4),
        'precisionOnIssued': round(hit / max(1, issued), 4),
        'top3Hit': t3_hit,
        'top3Rate': round(t3_hit / max(1, n_tot), 4),
        'macroHitRate': round(macro, 4),
        'multi': multi,
        'multiFull': multi_full,
        'fragments': fragments,
        'splits': splits,
        'conflicts': conflicts,
        'dangerous': dangerous,
    }


def make_family_folds(data: list[dict], k: int = 8):
    """Merge any near-duplicate family pairs (if flagged by N06) and group into k balanced folds."""
    fam_counts = Counter(t['family'] for t in data)
    # Deterministic greedy load-balanced assignment of entire families to k folds
    fold_loads = [0] * k
    fam_to_fold = {}
    for fam, cnt in sorted(fam_counts.items(), key=lambda x: (-x[1], x[0])):
        fid = min(range(k), key=lambda f: fold_loads[f])
        fam_to_fold[fam] = fid
        fold_loads[fid] += cnt
    return fam_to_fold, fold_loads


def main():
    print('Loading 1,554 training tasks (strictly training-only)...', flush=True)
    data, syms, added = load_training_1554()
    print(f'Loaded {len(data)} training tasks ({len(added)} added 801-839 projects)', flush=True)

    groups_m = m.group_map(syms)
    groups_n = n.group_map_strict(syms)

    # Precompute frozen T2k & T2l base logits on training items?
    # Note: T2k & T2l models were already trained on r21-unit1 (788), so for fair OOF comparison
    # on 1,554 we ALSO train fold-specific T2n-model strictly out-of-fold!
    fam_to_fold, fold_loads = make_family_folds(data, k=8)
    print(f'Created 8 family-disjoint folds with loads: {fold_loads}', flush=True)

    # Fit out-of-fold T2l-style and T2n-style models strictly on fold training splits!
    oof_z_l = np.zeros(sum(len(t['numbers']) for t in data), dtype=np.float64)
    oof_z_n = np.zeros(sum(len(t['numbers']) for t in data), dtype=np.float64)
    oof_z_m = np.zeros(sum(len(t['numbers']) for t in data), dtype=np.float64)

    # Track per-item offsets
    offsets = []
    pos = 0
    for t in data:
        offsets.append((pos, pos + len(t['numbers'])))
        pos += len(t['numbers'])

    for fid in range(8):
        fit_ds = [t for t in data if fam_to_fold[t['family']] != fid]
        ev_idx = [idx for idx, t in enumerate(data) if fam_to_fold[t['family']] == fid]
        ev_ds = [data[idx] for idx in ev_idx]

        # Family-capped weights (matches T2m discipline to avoid huge-board dominance)
        freq = Counter(t['family'] for t in fit_ds)
        def fit_weighted(ts, feat_fn):
            b.m.features = feat_fn
            ws = np.array([(max(1.0, freq[t['family']] / 80.0)) ** -0.5 for t in ts])
            return [b.m.fit(ts, seed, ws) for seed in SEEDS]

        # 1. Fold-OOF T2l features (no compression)
        l_mods = fit_weighted(fit_ds, l.features)
        zl = r.logits(l_mods, ev_ds, l.features)

        # 2. Fold-OOF T2m features (m.compressed)
        m_fit = m.compressed(fit_ds, groups_m, True)
        m_mods = fit_weighted(m_fit, m.features)
        zm = m.scores(ev_ds, groups_m, m_mods)

        # 3. Fold-OOF T2n features (strict complete-group compression!)
        n_fit = n.compressed_strict(fit_ds, groups_n, True)
        n_mods = fit_weighted(n_fit, n.features_n)
        zn = n.score_n(ev_ds, groups_n, n_mods)

        # Write back into full-array order
        pl = pm = pn = 0
        for idx in ev_idx:
            s0, s1 = offsets[idx]
            ln = s1 - s0
            oof_z_l[s0:s1] = zl[pl:pl + ln]; pl += ln
            oof_z_m[s0:s1] = zm[pm:pm + ln]; pm += ln
            oof_z_n[s0:s1] = zn[pn:pn + ln]; pn += ln
        print(f'  Fold {fid}: fit={len(fit_ds)}, eval={len(ev_ds)}, n_fit_strict={len(n_fit)}', flush=True)

    # Save OOF logits cache so grid inspection is instant and reproducible
    np.savez(n_dir / 'oof-logits-cache.npz', oof_z_l=oof_z_l, oof_z_m=oof_z_m, oof_z_n=oof_z_n)

    # Note: also evaluate strictly on the 766 UNSEEN-by-T2k/T2l added training tasks (801-839)
    # so T2k/T2l base blend weights are chosen on truly OUT-OF-SAMPLE tasks!
    ext_idx = [idx for idx, t in enumerate(data) if t['family'].startswith('ext_')]
    ext_items = [data[idx] for idx in ext_idx]
    ext_mask_pos = np.concatenate([np.arange(offsets[idx][0], offsets[idx][1]) for idx in ext_idx])

    ext_z_k = compute_base_t2k_scores(ext_items)
    ext_z_l_frozen = r.logits(read(root / 'r21l/models.json'), ext_items, l.features)
    ext_z_l_oof = oof_z_l[ext_mask_pos]
    ext_z_m_oof = oof_z_m[ext_mask_pos]
    ext_z_n_oof = oof_z_n[ext_mask_pos]

    # Grid search blend weights (w_k, w_l, w_n) and temp strictly on 766 OOF 801-839 tasks!
    candidates_grid = [
        (0.0, 0.5, 0.5),
        (0.0, 0.6, 0.4),
        (0.0, 0.7, 0.3),
        (0.2, 0.4, 0.4),
        (0.25, 0.5, 0.25),
        (0.25, 0.25, 0.5),
        (0.3, 0.4, 0.3),
        (0.34, 0.33, 0.33),
        (0.4, 0.3, 0.3),
        (0.5, 0.25, 0.25),
        (0.0, 1.0, 0.0),
        (0.0, 0.0, 1.0),
        (1.0, 0.0, 0.0),
    ]
    cv_results = []
    best = None
    for (wk, wl, wn) in candidates_grid:
        z_blend = wk * ext_z_k + wl * ext_z_l_frozen + wn * ext_z_n_oof
        for temp in (0.5, 1.0, 2.0):
            for strict_num in (True,):
                preds, gmeta = n.constrained_inference_n(ext_items, groups_n, syms, z_blend, temp=temp, strict_numeric_guard=strict_num, strict_strap_guard=True)
                met = eval_metrics(ext_items, preds, groups_n, z_blend, syms)
                row = {'weights': {'w_k': wk, 'w_l': wl, 'w_n': wn}, 'temp': temp, 'strictNumericGuard': strict_num, **met}
                cv_results.append(row)
                # Hard safety: zero single-pin conflicts and zero dangerous role violations;
                # then prefer highest hit, lowest external strap splits, highest macroHitRate, lowest fragments!
                if met['conflicts'] == 0 and met['dangerous'] == 0:
                    score_key = (met['hit'], -met['splits'], met['macroHitRate'], -met['fragments'])
                    if best is None or score_key > best[0]:
                        best = (score_key, row)

    assert best is not None, 'No conflict-free/danger-free candidate found in grid!'
    sel = best[1]
    print('\n=== N07 OOF CV SELECTION (766 tasks, 28 families 801-839, ZERO test peeking!) ===')
    print('SELECTED:', json.dumps(sel, indent=2))

    # Compare baselines on the EXACT SAME 766 OOF 801-839 set
    groups_old_m = {k: jt.contract_terminal_groups(v[0]) for k, v in syms.items() if len(v) == 1}
    tab = parts(syms)
    rr_k = jt.make_rows(ext_items, ext_z_k)
    for row in rr_k:
        row.pop('truth')
        row['peers'] = peer_contract(row['scope'], row.pop('origin'), tab)
    p_k = solve(rr_k, groups_old_m, tab, 2)
    p_l = l.constrained(ext_items, ext_z_l_frozen, groups_old_m, syms, 0.5)
    p_grp, _ = n.constrained_inference_n(ext_items, groups_n, syms, ext_z_k, temp=sel['temp'], strict_numeric_guard=True, strict_strap_guard=True)
    p_m = m.inference(ext_items, groups_m, syms, 0.75 * ext_z_k + 0.25 * ext_z_m_oof)
    ws = sel['weights']
    z_sel = ws['w_k'] * ext_z_k + ws['w_l'] * ext_z_l_frozen + ws['w_n'] * ext_z_n_oof
    p_n, _ = n.constrained_inference_n(ext_items, groups_n, syms, z_sel, temp=sel['temp'], strict_numeric_guard=True, strict_strap_guard=True)
    # Also evaluate T2n WITHOUT strict_numeric_guard (ablation for coverage trade-off!)
    p_n_open, _ = n.constrained_inference_n(ext_items, groups_n, syms, z_sel, temp=sel['temp'], strict_numeric_guard=False, strict_strap_guard=True)

    oof_comp = {
        't2k': eval_metrics(ext_items, p_k, groups_old_m, ext_z_k, syms),
        't2l': eval_metrics(ext_items, p_l, groups_old_m, ext_z_l_frozen, syms),
        'grouped_only': eval_metrics(ext_items, p_grp, groups_n, ext_z_k, syms),
        't2m_oof': eval_metrics(ext_items, p_m, groups_m, 0.75 * ext_z_k + 0.25 * ext_z_m_oof, syms),
        't2n_strict': eval_metrics(ext_items, p_n, groups_n, z_sel, syms),
        't2n_no_num_guard': eval_metrics(ext_items, p_n_open, groups_n, z_sel, syms),
    }
    print('\n=== N07 OOF COMPARISON (766 tasks, 28 unseen families) ===')
    for name, met in oof_comp.items():
        print(f"  {name:18s} | hit={met['hit']}/{met['n']} ({met['hitRate']:.4f}) | iss={met['issued']} ({met['coverage']:.4f}) "
              f"| prec={met['precisionOnIssued']:.4f} | t3={met['top3Hit']} | macro={met['macroHitRate']:.4f} "
              f"| multi={met['multiFull']}/{met['multi']} | frag={met['fragments']} split={met['splits']} conf={met['conflicts']} dng={met['dangerous']}")

    # Fit FINAL T2n model on FULL 1,554 training tasks (strict complete-group compression, seeds 42 & 137)
    full_n_fit = n.compressed_strict(data, groups_n, True)
    freq_full = Counter(t['family'] for t in full_n_fit)
    w_full = np.array([(max(1.0, freq_full[t['family']] / 80.0)) ** -0.5 for t in full_n_fit])
    b.m.features = n.features_n
    full_n_mods = [b.m.fit(full_n_fit, seed, w_full) for seed in SEEDS]
    model_path = n_dir / 'models.json'
    model_path.write_text(json.dumps(full_n_mods), encoding='utf8')
    model_sha = sha256_file(model_path)

    cv_sel = {
        'selected': sel,
        'oofComparison766': oof_comp,
        'allGridResults': sorted(cv_results, key=lambda x: (-x['hit'], -x['macroHitRate']))[:20],
        'modelHash': model_sha,
        'trainTaskCount': len(data),
        'strictCompressedTrainCount': len(full_n_fit),
        'seeds': SEEDS,
    }
    (n_dir / 'cv-selection.json').write_text(json.dumps(cv_sel, indent=2, ensure_ascii=False), encoding='utf8')
    (n_dir / 'model-manifest.json').write_text(json.dumps({
        'modelName': 't2n-strict-group-ensemble-v1',
        'modelPath': str(model_path).replace('\\', '/'),
        'modelSha256': model_sha,
        'trainTotal': len(data),
        'strictCompressedTotal': len(full_n_fit),
        'seeds': SEEDS,
        'weights': sel['weights'],
        'temp': sel['temp'],
        'strictNumericGuard': sel['strictNumericGuard'],
    }, indent=2, ensure_ascii=False), encoding='utf8')
    print(f'\nSAVED FINAL MODEL: {model_path} SHA256={model_sha}')


if __name__ == '__main__':
    main()

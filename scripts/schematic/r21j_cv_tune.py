"""R21 T2j - J04: Training-fold grouped CV tuning & 4-variant ablation + historical 261 regression.

Hyperparameters are selected STRICTLY on training-fold OOF CV (r21-unit1/train.jsonl, 788 tasks,
grouped by project family). Historical 113 & 148 sets are ONLY evaluated after freezing CV selection.
"""
from collections import Counter, defaultdict
import json
from pathlib import Path
import numpy as np

from r21j_runtime import load_frozen_pipeline
from r21j_assign import allocate_grouped, check_allocation_invariants, contract_terminal_groups
from r21j_diagnose_lost import get_logits_for_board, board_key, net_sig, load_json, load_jsonl

run, h, b = load_frozen_pipeline()
root = Path('.cache')
out_dir = root / 'r21j'
out_dir.mkdir(parents=True, exist_ok=True)


def build_train_symbols_by_scope():
    """Load symbol definitions for training boards from r21-unit1/epro*.json (if present) or fallback."""
    syms = defaultdict(list)
    for ep in root.glob('r21-unit1/epro*.json'):
        try:
            doc = load_json(ep)
        except Exception:
            continue
        for page in doc.get('pages', []):
            bid = page.get('source', {}).get('boardId')
            pcb = page.get('source', {}).get('pcb')
            for c in page.get('components', []):
                syms[(bid, pcb, c['designator'])].append(c)
    groups = {}
    for scope, slist in syms.items():
        if len(slist) == 1:
            g = contract_terminal_groups(slist[0])
            if g:
                groups[scope] = g
    return groups


def build_blind_groups(board_idx: int, board_dir: Path, scopes: set[tuple]):
    epro_files = list(board_dir.glob('epro*.json'))
    if not epro_files:
        return {}
    doc = load_json(epro_files[0])
    syms = defaultdict(list)
    for page in doc.get('pages', []):
        bid = page.get('source', {}).get('boardId')
        pcb = page.get('source', {}).get('pcb')
        for c in page.get('components', []):
            syms[(bid, pcb, c['designator'])].append(c)
    out = {}
    for scope in scopes:
        sl = syms.get(scope, [])
        if len(sl) == 1:
            g = contract_terminal_groups(sl[0])
            if g:
                out[scope] = g
    return out


def score_raw_top1(rows: list[dict], use_compat: bool = False):
    """Original raw ranking (no cross-task mutual exclusion; tracks collisions)."""
    ans = []
    for r in rows:
        best_pin = None
        best_val = -1e18
        tied = False
        for n, s, role, blocked in zip(r['pins'], r['scores'], r['roles'], r['blocked']):
            if blocked or not np.isfinite(s):
                continue
            val = float(s)
            if val > best_val + 1e-8:
                best_val = val
                best_pin = n
                tied = False
            elif abs(val - best_val) <= 1e-8:
                tied = True
        ans.append([best_pin] if (best_pin is not None and not tied) else None)
    return ans


def eval_predictions(rows: list[dict], choices: list[list[str] | None], groups_by_scope: dict):
    inv = check_allocation_invariants(rows, choices, groups_by_scope)
    st = Counter()
    for r, ch in zip(rows, choices):
        actual = set(r['truth'])
        issued = ch is not None
        full_hit = issued and set(ch) == actual
        any_hit = issued and bool(set(ch) & actual)
        st.update(
            n=1,
            issued=int(issued),
            abstain=int(not issued),
            fullHit=int(full_hit),
            anyHit=int(any_hit),
            multi=int(len(actual) > 1),
            multiFullHit=int(len(actual) > 1 and full_hit),
            multiIssued=int(len(actual) > 1 and issued),
            novel=int(r.get('novel', False)),
            novelHit=int(r.get('novel', False) and full_hit),
        )
    return {
        **dict(st),
        'hitRate': round(st['fullHit'] / max(1, st['n']), 4),
        'coverage': round(st['issued'] / max(1, st['n']), 4),
        'precisionIssued': round(st['fullHit'] / max(1, st['issued']), 4),
        **inv,
    }


def make_rows_from_dataset(items: list[dict], scores: np.ndarray):
    rows = []
    start = 0
    for t in items:
        n = len(t['numbers'])
        peers = {run.classify(p) for p in t['peers']} - {'other', 'num', 'gpio'}
        peer_role = next(iter(peers)) if len(peers) == 1 else None
        rows.append({
            'board': t['board'],
            'pcb': t.get('pcb'),
            'target': t['target'],
            'scope': board_key(t)[:3],
            'pins': list(t['numbers']),
            'pinNames': [p['name'] for p in t['candidates']],
            'roles': [run.classify(p) for p in t['candidates']],
            'peer': peer_role,
            'scores': [float(v) for v in scores[start:start + n]],
            'blocked': [bool(p['veto']) for p in t['candidates']],
            'truth': [t['numbers'][j] for j in t['truth']],
            'origin': list(t['origin']),
            'novel': bool(t.get('novel', False)),
            'fold': b.v.fold(t),
        })
        start += n
    assert start == len(scores)
    return rows


def get_training_oof_rows():
    """Generate clean OOF rows on r21-unit1/train.jsonl (788 tasks, 8 project-family folds) using exact T2h feature recipe."""
    b.v.src = root / 'r21-unit1'
    b.g.store = root / 'r21-guard2' if (root / 'r21-guard2').exists() else root / 'r21-guard221'
    # Load original train.jsonl tasks directly with exact T2g/T2h OOF predictions if cached
    oof_path = root / 'r21-gfit/oof.json'
    train_items, _ = b.g.dataset('train')
    h.prepare(train_items)
    # Build per-fold T2h logits cleanly (small, fast ~4s total!)
    all_rows = []
    a_w, w_j = load_json(b.fit / 'selection.json')['selected']['weights']
    folds = sorted({b.v.fold(t) for t in train_items})
    for f in folds:
        fit_ds = [t for t in train_items if b.v.fold(t) != f]
        ev_ds = [t for t in train_items if b.v.fold(t) == f]
        known = {t['signature'] for t in fit_ds}
        for t in ev_ds:
            t['novel'] = t['signature'] not in known

        z_parts = []
        for fn in (b.x.compact, b.v.contextual):
            b.m.features = fn
            mods = [b.m.fit(fit_ds, s) for s in (42, 137)]
            z_parts.append(run.logits(mods, ev_ds, fn))
        z = (z_parts[0] + z_parts[1]) / 2

        b.m.features = run.features
        i_mods = [b.m.fit(fit_ds, s) for s in (42, 137)]
        z = (1 - a_w) * z + a_w * run.logits(i_mods, ev_ds, run.features)
        z = (1 - w_j) * z + w_j * run.joint(ev_ds, z)

        nums = [t for t in ev_ds if h.numeric(t) and len(t['numbers']) >= 8]
        if nums:
            b.m.features = h.features
            n_mods = [b.m.fit(fit_ds, s) for s in (42, 137)]
            hs = run.logits(n_mods, nums, h.features)
            start = pos = 0
            for t in ev_ds:
                n = len(t['numbers'])
                if h.numeric(t) and n >= 8:
                    z[start:start + n] = hs[pos:pos + n]
                    pos += n
                start += n

        all_rows.extend(make_rows_from_dataset(ev_ds, z))
    return all_rows


def load_regression_261():
    seen = {
        net_sig(n)
        for p in [root / 'r21-unit1/train.jsonl', root / 'r21-unit1/val.jsonl']
        for n in load_jsonl(p)
    }
    packs = {'regression': [], 'blind': []}
    for i in [*range(1, 29), 423, *range(29, 38)]:
        p = root / f'r21-blind{i}'
        if not (p / 'blind.jsonl').exists():
            continue
        nets = load_jsonl(p / 'blind.jsonl')
        excluded = {(n.get('pcbId'), tuple(e['id'] for e in n['endpoints'])) for n in nets if net_sig(n) in seen}
        seen.update(map(net_sig, nets))
        if i not in [21, 24, 25, *range(29, 38)]:
            continue
        b.v.src = p
        b.g.store = root / f'r21-guard2{i}'
        items_ds, _ = b.g.dataset('blind')
        items_ds = [t for t in items_ds if t.get('pcb') and (t['pcb'], tuple(t['origin'])) not in excluded]
        if not items_ds:
            continue
        rep = load_json(root / f'r21-ires{i}/review.json')
        task_map = {board_key(t): t for t in items_ds}
        ordered = [task_map[board_key(r)] for r in rep['records']]
        rows, _ = get_logits_for_board(i, ordered)
        groups = build_blind_groups(i, p, {r['scope'] for r in rows})
        split = 'regression' if i < 29 else 'blind'
        packs[split].append((i, rows, groups, rep['records']))
    return packs


def main():
    print('=== Generating training-fold OOF rows (788 tasks, 8 family folds) ===', flush=True)
    # Note: r21-unit1 guard directory check
    if not (root / 'r21-guard2').exists():
        print('Finding exact guard dir for r21-unit1...')
        for d in sorted(root.glob('r21-guard*')):
            if (d / 'train.jsonl').exists():
                print('  found:', d)
    train_guard = root / 'r21-guard6'
    assert (train_guard / 'train.jsonl').exists(), 'r21-guard6/train.jsonl missing!'
    b.g.store = train_guard
    b.v.src = root / 'r21-unit1'
    # Build OOF with explicit train_guard
    train_items, _ = b.g.dataset('train')
    h.prepare(train_items)
    train_groups = build_train_symbols_by_scope()
    print(f'Train items={len(train_items)}, train atomic groups={len(train_groups)}', flush=True)

    a_w, w_j = load_json(b.fit / 'selection.json')['selected']['weights']
    folds = sorted({b.v.fold(t) for t in train_items})
    oof_rows = []
    for f in folds:
        fit_ds = [t for t in train_items if b.v.fold(t) != f]
        ev_ds = [t for t in train_items if b.v.fold(t) == f]
        known = {t['signature'] for t in fit_ds}
        for t in ev_ds:
            t['novel'] = t['signature'] not in known
        z_parts = []
        for fn in (b.x.compact, b.v.contextual):
            b.m.features = fn
            mods = [b.m.fit(fit_ds, s) for s in (42, 137)]
            z_parts.append(run.logits(mods, ev_ds, fn))
        z = (z_parts[0] + z_parts[1]) / 2
        b.m.features = run.features
        i_mods = [b.m.fit(fit_ds, s) for s in (42, 137)]
        z = (1 - a_w) * z + a_w * run.logits(i_mods, ev_ds, run.features)
        z = (1 - w_j) * z + w_j * run.joint(ev_ds, z)
        nums = [t for t in ev_ds if h.numeric(t) and len(t['numbers']) >= 8]
        if nums:
            b.m.features = h.features
            n_mods = [b.m.fit(fit_ds, s) for s in (42, 137)]
            hs = run.logits(n_mods, nums, h.features)
            start = pos = 0
            for t in ev_ds:
                n = len(t['numbers'])
                if h.numeric(t) and n >= 8:
                    z[start:start + n] = hs[pos:pos + n]
                    pos += n
                start += n
        oof_rows.extend(make_rows_from_dataset(ev_ds, z))
        print(f'  OOF fold {f}: {len(ev_ds)} tasks', flush=True)

    # Compare calibration parameters STRICTLY on training-fold OOF CV!
    # Never peek at historical 113 / 148 to choose hyperparameters!
    cv_grid = []
    for prob_mode in ('softmax', 'exp_gap'):
        for topk in (3, 5, 0):
            for tau in (0.0, 0.05, 0.1, 0.15, 0.2):
                for fill_bonus in (0.0, 0.25):
                    for unique_margin in (1e-7, 1e-4):
                        ch = allocate_grouped(
                            oof_rows, train_groups,
                            mode='calibrated', use_groups=True, use_compat=True,
                            prob_mode=prob_mode, topk=topk, tau=tau,
                            fill_bonus=fill_bonus, unique_margin=unique_margin,
                        )
                        met = eval_predictions(oof_rows, ch, train_groups)
                        cv_grid.append({
                            'params': {
                                'prob_mode': prob_mode, 'topk': topk, 'tau': tau,
                                'fill_bonus': fill_bonus, 'unique_margin': unique_margin,
                            },
                            **met,
                        })

    # Also test legacy_cost baseline on training OOF
    ch_legacy = allocate_grouped(oof_rows, train_groups, mode='legacy_cost', use_groups=False, use_compat=True)
    met_legacy = eval_predictions(oof_rows, ch_legacy, train_groups)

    # Select best hyperparameters on training OOF strictly requiring 0 conflicts & 0 splits,
    # maximizing fullHit, then precisionIssued, then coverage.
    safe_cv = [c for c in cv_grid if c['singlePinConflicts'] == 0 and c['groupSplits'] == 0]
    best_cfg = max(safe_cv, key=lambda c: (c['fullHit'], c['novelHit'], c['precisionIssued'], c['issued']))
    bp = best_cfg['params']
    print('BEST CV PARAMS (selected strictly on 788 train OOF):', bp)
    print('  best OOF:', {k: best_cfg[k] for k in ('fullHit', 'issued', 'precisionIssued', 'coverage', 'novelHit', 'singlePinConflicts', 'groupSplits')})

    # Compute the 4 required variants on training OOF:
    # 1. raw | 2. single_opt | 3. grouped_opt | 4. grouped_contract
    oof_ablation = {
        'raw': eval_predictions(oof_rows, score_raw_top1(oof_rows), train_groups),
        'legacy_t2i': met_legacy,
        'single_opt': eval_predictions(
            oof_rows,
            allocate_grouped(oof_rows, train_groups, mode='calibrated', use_groups=False, use_compat=False, **bp),
            train_groups,
        ),
        'grouped_opt': eval_predictions(
            oof_rows,
            allocate_grouped(oof_rows, train_groups, mode='calibrated', use_groups=True, use_compat=False, **bp),
            train_groups,
        ),
        'grouped_contract': eval_predictions(
            oof_rows,
            allocate_grouped(oof_rows, train_groups, mode='calibrated', use_groups=True, use_compat=True, **bp),
            train_groups,
        ),
    }

    # Evaluate FROZEN CV params once on historical 113 & 148 regression sets
    packs = load_regression_261()
    reg_results = {}
    for split_name in ('regression', 'blind'):
        variant_totals = defaultdict(Counter)
        per_board = []
        for idx_b, rows, groups, records in packs[split_name]:
            variants = {
                'raw': score_raw_top1(rows),
                'legacy_t2i': allocate_grouped(rows, groups, mode='legacy_cost', use_groups=False, use_compat=True),
                'single_opt': allocate_grouped(rows, groups, mode='calibrated', use_groups=False, use_compat=False, **bp),
                'grouped_opt': allocate_grouped(rows, groups, mode='calibrated', use_groups=True, use_compat=False, **bp),
                'grouped_contract': allocate_grouped(rows, groups, mode='calibrated', use_groups=True, use_compat=True, **bp),
            }
            # Verify order invariance on final variant
            rev = allocate_grouped(rows[::-1], groups, mode='calibrated', use_groups=True, use_compat=True, **bp)[::-1]
            assert rev == variants['grouped_contract'], f'Reverse invariance failed board {idx_b}'
            board_row = {'index': idx_b, 'n': len(rows)}
            for vn, ch in variants.items():
                m_v = eval_predictions(rows, ch, groups)
                board_row[vn] = m_v
                for k, val in m_v.items():
                    if isinstance(val, int):
                        variant_totals[vn][k] += val
            per_board.append(board_row)
        reg_results[split_name] = {
            'totals': {vn: dict(cnt) for vn, cnt in variant_totals.items()},
            'perBoard': per_board,
        }

    # Also test sensitivity with pure fill-free softmax (tau=0, fill_bonus=0, topk=0) reported strictly as diagnostic
    diag_no_fill = {}
    for split_name in ('regression', 'blind'):
        tot = Counter()
        for idx_b, rows, groups, records in packs[split_name]:
            ch = allocate_grouped(rows, groups, mode='calibrated', use_groups=True, use_compat=True,
                                  prob_mode='softmax', topk=0, tau=0.0, fill_bonus=0.0, unique_margin=1e-7)
            mv = eval_predictions(rows, ch, groups)
            for k, val in mv.items():
                if isinstance(val, int):
                    tot[k] += val
        diag_no_fill[split_name] = dict(tot)

    # Check targets from J04 spec
    r113 = reg_results['regression']['totals']['grouped_contract']
    r148 = reg_results['blind']['totals']['grouped_contract']
    targets_met = {
        'reg113_hit_ge_13': r113['fullHit'] >= 13,
        'reg113_issued_ge_36': r113['issued'] >= 36,
        'reg113_zero_conflict_split': r113['singlePinConflicts'] == 0 and r113['groupSplits'] == 0,
        'blind148_hit_ge_16': r148['fullHit'] >= 16,
        'blind148_issued_ge_58': r148['issued'] >= 58,
        'blind148_zero_conflict_split': r148['singlePinConflicts'] == 0 and r148['groupSplits'] == 0,
    }

    (out_dir / 'j04-cv-ablation.json').write_text(
        json.dumps({
            'selectedParams': bp,
            'trainOofAblation': oof_ablation,
            'cvGridTop10': sorted(safe_cv, key=lambda c: (c['fullHit'], c['novelHit'], c['precisionIssued']), reverse=True)[:10],
            'diagnosticZeroFillNoTopk': diag_no_fill,
        }, indent=2, ensure_ascii=False),
        encoding='utf8',
    )
    (out_dir / 'j04-regression-261.json').write_text(
        json.dumps({
            'selectedParams': bp,
            'targetsMet': targets_met,
            'results': reg_results,
        }, indent=2, ensure_ascii=False),
        encoding='utf8',
    )

    print('\n=== TRAIN OOF (788 tasks) 4-VARIANT ABLATION ===')
    for k, v in oof_ablation.items():
        print(f'  {k:18s}: hit={v["fullHit"]}/{v["n"]} issued={v["issued"]} prec={v["precisionIssued"]} conflicts={v["singlePinConflicts"]} splits={v["groupSplits"]}')
    print('\n=== HISTORICAL REGRESSION 113 ===')
    for k, v in reg_results['regression']['totals'].items():
        print(f'  {k:18s}: hit={v["fullHit"]}/{v["n"]} issued={v["issued"]} multi={v["multiFullHit"]}/{v["multi"]} conflicts={v["singlePinConflicts"]} splits={v["groupSplits"]}')
    print('\n=== HISTORICAL REGRESSION 148 ===')
    for k, v in reg_results['blind']['totals'].items():
        print(f'  {k:18s}: hit={v["fullHit"]}/{v["n"]} issued={v["issued"]} multi={v["multiFullHit"]}/{v["multi"]} conflicts={v["singlePinConflicts"]} splits={v["groupSplits"]}')
    print('\n=== DIAGNOSTIC (softmax, topk=0, tau=0, fill_bonus=0) ===')
    print(' ', diag_no_fill)
    print('\nTARGETS MET:', targets_met)


if __name__ == '__main__':
    main()

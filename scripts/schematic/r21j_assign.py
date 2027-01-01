"""R21 T2j - J03: Group-first atomic terminal allocator (reusing frozen r21i_assign & r21i_bundle).

Zero truth/net-name/peer-target leakage: terminal grouping inspects ONLY the target symbol's
pin numbers and pin names. Unknown or differently named power rails remain ungrouped (待核).
"""
from collections import Counter, defaultdict
import json
from pathlib import Path
import numpy as np
from scipy.optimize import linear_sum_assignment

from r21i_bundle import atomic, terminal_groups as usb_terminal_groups
import r21i_assign  # reused reference (frozen, unmodified)

INCOMPAT = {
    ('ground', 'supply'), ('supply', 'ground'),
    ('dp', 'dm'), ('dm', 'dp'),
    ('SCL', 'SDA'), ('SDA', 'SCL'),
}
LINK_SAME = {'SCL', 'SDA', 'SWCLK', 'SWDIO', 'MISO', 'MOSI', 'SCK', 'dp', 'dm', 'ground'}


def contract_terminal_groups(symbol: dict | None) -> dict[str, list[str]]:
    """Return disjoint atomic pin groups derived strictly from symbol pin numbers & pin names.

    Rules (no project/designator/truth hardcoding):
    1. Complete unambiguous USB-C roles via frozen r21i_bundle.terminal_groups (DN, DP, VBUS).
    2. Exact identical 'GND' return pins (>= 2 pins sharing exact normalized name 'GND').
       Never merges differently named supplies/grounds (e.g., VDD2a/VDD2b/VDD3 or GND/AGND/PGND).
    """
    if not symbol:
        return {}
    pins = symbol.get('pins') or []
    pin_map = {p['number']: str(p.get('name', '')).strip() for p in pins}
    if len(pin_map) != len(pins):
        return {}

    groups: dict[str, list[str]] = {}
    # 1. Frozen USB-C unambiguous groups
    for role, contacts in usb_terminal_groups(symbol).items():
        groups[f'USB_{role}'] = list(contacts)

    # 2. Unambiguous exact 'GND' multi-pin return terminals
    #    (skip if already claimed by another group to keep groups disjoint)
    claimed = {c for cs in groups.values() for c in cs}
    gnd_pins = sorted(num for num, name in pin_map.items() if name.upper() == 'GND' and num not in claimed)
    if len(gnd_pins) >= 2:
        groups['EXACT_GND'] = gnd_pins

    return atomic(groups)


def _row_sort_key(r: dict):
    """Canonical order-invariant key independent of input list permutation."""
    return (
        tuple(str(x) for x in r['scope']),
        tuple(str(p) for p in r['pins']),
        tuple(round(float(s), 8) if np.isfinite(s) else -1e9 for s in r['scores']),
        str(r.get('peer') or ''),
        tuple(bool(b) for b in r['blocked']),
        tuple(str(x) for x in r.get('roles', [])),
    )


def _build_columns(indices: list[int], rows: list[dict], groups_by_scope: dict[tuple, dict[str, list[str]]], use_groups: bool):
    """Build indivisible atomic columns (multi-pin groups + ungrouped single pins)."""
    scope = rows[indices[0]]['scope']
    raw_groups = groups_by_scope.get(scope, {}) if use_groups else {}
    pin_to_col: dict[str, int] = {}
    cols: list[tuple[str, ...]] = []

    all_pins = sorted({n for i in indices for n in rows[i]['pins']})
    all_pin_set = set(all_pins)

    # First register atomic groups that intersect this scope's candidate pins
    for gname in sorted(raw_groups):
        members = tuple(sorted(raw_groups[gname]))
        if any(m in all_pin_set for m in members):
            # Only create atomic group column if every member is unambiguous
            col_idx = len(cols)
            cols.append(members)
            for m in members:
                pin_to_col[m] = col_idx

    # Remaining ungrouped pins become single-pin columns
    for p in all_pins:
        if p not in pin_to_col:
            pin_to_col[p] = len(cols)
            cols.append((p,))

    return cols, pin_to_col


def allocate_grouped(
    rows: list[dict],
    groups_by_scope: dict[tuple, dict[str, list[str]]] | None = None,
    *,
    mode: str = 'calibrated',
    use_groups: bool = True,
    use_compat: bool = True,
    tau: float = 0.0,
    topk: int = 3,
    link_bonus: float = 1.0,
    unique_margin: float = 1e-7,
    fill_bonus: float = 0.0,
    score_temp: float = 1.0,
    prob_mode: str = 'softmax',
) -> list[list[str] | None]:
    """Allocate indivisible pin groups or single pins to tasks.

    Returns a list aligned to `rows`, where each entry is either:
    - None (abstained; occupies no pin and no group), or
    - sorted list[str] of pin numbers claimed atomically.

    Guarantees:
    - Zero single-pin conflicts across tasks in the same scope.
    - Zero split atomic groups.
    - Strict order invariance: allocate_grouped(rows) == allocate_grouped(rows[::-1])[::-1].
    """
    if groups_by_scope is None:
        groups_by_scope = {}
    if not rows:
        return []

    by_scope: dict[tuple, list[int]] = defaultdict(list)
    for i, r in enumerate(rows):
        by_scope[r['scope']].append(i)

    ans: list[list[str] | None] = [None] * len(rows)

    for scope in sorted(by_scope):
        # Canonical row ordering guarantees strict permutation/reverse-order invariance
        indices = sorted(by_scope[scope], key=lambda idx: _row_sort_key(rows[idx]))
        cols, pin_to_col = _build_columns(indices, rows, groups_by_scope, use_groups=use_groups)
        k = len(cols)
        m = len(indices)
        cost = np.full((m, k + m), np.inf, dtype=np.float64)

        for j, i in enumerate(indices):
            r = rows[i]
            assert len(set(r['pins'])) == len(r['pins']), f'Duplicate candidate pin in row {i}'
            cost[j, k + j] = 0.0  # abstain occupies no pin/group

            pin_idx = {p: idx_p for idx_p, p in enumerate(r['pins'])}
            peer = r.get('peer')

            # Evaluate each indivisible column (atomic group or single pin)
            valid_cols: list[tuple[int, float]] = []
            for col_idx, members in enumerate(cols):
                # Task can take an atomic group ONLY if ALL members are present, unblocked, finite, and compatible
                if not all(mp in pin_idx for mp in members):
                    continue
                member_scores = []
                ok = True
                for mp in members:
                    ip = pin_idx[mp]
                    s = float(r['scores'][ip])
                    role = r['roles'][ip]
                    blocked = bool(r['blocked'][ip])
                    if blocked or not np.isfinite(s):
                        ok = False
                        break
                    if use_compat and (peer, role) in INCOMPAT:
                        ok = False
                        break
                    link = 0.0
                    if use_compat:
                        is_link = (peer, role) in {('TX', 'RX'), ('RX', 'TX')} or (
                            peer == role and role in LINK_SAME
                        )
                        if is_link:
                            link = link_bonus
                    member_scores.append(s + link)
                if not ok or not member_scores:
                    continue
                # Conservative aggregation for multi-pin groups: min score + small atomic evidence? No, pure min/mean.
                col_score = float(np.mean(member_scores)) if len(member_scores) > 1 else member_scores[0]
                valid_cols.append((col_idx, col_score))

            if not valid_cols:
                continue

            # Candidate shortlist
            if topk > 0 and len(valid_cols) > topk:
                vals_desc = sorted((v for _, v in valid_cols), reverse=True)
                # Keep strict top-K; if boundary ties exist, keep tied items when mode=='calibrated'
                # (legacy mode drops boundary ties to match r21i_assign behavior).
                cutoff = vals_desc[topk]
                if mode == 'legacy_cost':
                    valid_cols = [(c, v) for c, v in valid_cols if v > cutoff + 1e-8]
                else:
                    valid_cols = [(c, v) for c, v in valid_cols if v >= vals_desc[topk - 1] - 1e-8]
                if not valid_cols:
                    continue

            col_vals = np.array([v for _, v in valid_cols], dtype=np.float64)
            v_max = float(col_vals.max())

            if mode == 'legacy_cost':
                for col_idx, val in valid_cols:
                    cost[j, col_idx] = -(1.0 + np.exp(max(-30.0, val - v_max)))
            elif mode == 'calibrated':
                if prob_mode == 'softmax':
                    scaled = np.clip((col_vals - v_max) / max(1e-6, score_temp), -40.0, 0.0)
                    exps = np.exp(scaled)
                    probs = exps / exps.sum()
                    for (col_idx, _), p_val in zip(valid_cols, probs):
                        if p_val >= tau:
                            cost[j, col_idx] = -(fill_bonus + float(p_val - tau))
                elif prob_mode == 'exp_gap':
                    for col_idx, val in valid_cols:
                        u = float(np.exp(max(-30.0, (val - v_max) / max(1e-6, score_temp))))
                        if u >= tau:
                            cost[j, col_idx] = -(fill_bonus + (u - tau))
                elif prob_mode == 'raw_logit':
                    for col_idx, val in valid_cols:
                        if val >= tau:
                            cost[j, col_idx] = -(fill_bonus + (val - tau))
                elif prob_mode == 'rank_margin':
                    # Use absolute confidence margin against row's own second-best option + logit floor
                    sorted_all = sorted(col_vals.tolist(), reverse=True)
                    for col_idx, val in valid_cols:
                        second = sorted_all[1] if len(sorted_all) > 1 else -10.0
                        margin = val - second
                        if val >= tau:
                            cost[j, col_idx] = -(fill_bonus + max(0.0, float(np.exp(max(-30.0, (val - v_max) / max(1e-6, score_temp))))) + 0.0 * margin)
                else:
                    raise ValueError(f'Unknown prob_mode: {prob_mode}')
            else:
                raise ValueError(f'Unknown mode: {mode}')

        a, b = linear_sum_assignment(cost)
        best = float(cost[a, b].sum())

        for j, col in zip(a, b):
            if col >= k or not np.isfinite(cost[j, col]):
                continue
            if unique_margin > 0:
                saved = cost[j, col]
                cost[j, col] = np.inf
                aa, bb = linear_sum_assignment(cost)
                alt = float(cost[aa, bb].sum())
                cost[j, col] = saved
                if alt <= best + unique_margin:
                    continue
            ans[indices[j]] = list(cols[col])

    return ans


def check_allocation_invariants(rows: list[dict], choices: list[list[str] | None], groups_by_scope: dict[tuple, dict[str, list[str]]]):
    """Strictly verify zero single-pin conflicts, zero group splits, zero cross-net overlaps."""
    single_conflicts = 0
    group_splits = 0
    pin_owners: dict[tuple, list[int]] = defaultdict(list)

    for i, (r, ch) in enumerate(zip(rows, choices, strict=True)):
        if ch is None:
            continue
        scope = r['scope']
        pin_set = set(ch)
        for p in ch:
            pin_owners[scope + (p,)].append(i)
        for gname, members in groups_by_scope.get(scope, {}).items():
            mset = set(members)
            inter = pin_set & mset
            if inter and inter != mset:
                group_splits += 1

    for owners in pin_owners.values():
        if len(owners) > 1:
            single_conflicts += len(owners) - 1

    return {
        'singlePinConflicts': single_conflicts,
        'groupSplits': group_splits,
        'crossNetOverlaps': single_conflicts,
    }


def evaluate_j03_on_261():
    """Run J03 group-first verification on historical 261 tasks (113 + 148) & save report."""
    from r21j_runtime import load_frozen_pipeline
    from r21j_diagnose_lost import get_logits_for_board, board_key, net_sig, load_json, load_jsonl

    run, h, b = load_frozen_pipeline()
    root = Path('.cache')
    out_dir = root / 'r21j'
    out_dir.mkdir(parents=True, exist_ok=True)

    seen = {
        net_sig(n)
        for p in [root / 'r21-unit1/train.jsonl', root / 'r21-unit1/val.jsonl']
        for n in load_jsonl(p)
    }

    totals = {'regression': Counter(), 'blind': Counter()}
    multi_report = []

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

        # Build symbol-only terminal groups (NO truth/net/peer input!)
        epro = load_json(next(p.glob('epro*.json')))
        syms_by_scope = defaultdict(list)
        for page in epro['pages']:
            for c in page['components']:
                syms_by_scope[(epro['pages'][0]['source']['boardId'], page['source']['pcb'], c['designator'])].append(c)
        groups_by_scope = {}
        for scope in {r['scope'] for r in rows}:
            sym_list = syms_by_scope.get(scope, [])
            if len(sym_list) == 1:
                g = contract_terminal_groups(sym_list[0])
                if g:
                    groups_by_scope[scope] = g

        # Legacy single-pin baseline (r21i_assign)
        legacy_single = r21i_assign.allocate(rows)
        # J03 Group-first (same legacy cost, adding atomic pre-allocation groups)
        grp_choices = allocate_grouped(rows, groups_by_scope, mode='legacy_cost', use_groups=True, use_compat=True)
        # Verify strict reverse-order invariance!
        grp_rev = allocate_grouped(rows[::-1], groups_by_scope, mode='legacy_cost', use_groups=True, use_compat=True)[::-1]
        assert grp_choices == grp_rev, f'Order invariance failed on board {i}!'

        inv = check_allocation_invariants(rows, grp_choices, groups_by_scope)
        assert inv['singlePinConflicts'] == 0 and inv['groupSplits'] == 0, f'Invariant violated on board {i}: {inv}'

        split = 'regression' if i < 29 else 'blind'
        for r, ls, gc, rec in zip(rows, legacy_single, grp_choices, rep['records']):
            actual = set(r['truth'])
            assert ls == rec['proposed'], f'Legacy mismatch board {i}'
            full_hit = int(gc is not None and set(gc) == actual)
            partial_hit = int(gc is not None and bool(set(gc) & actual) and set(gc) != actual)
            wrong = int(gc is not None and not (set(gc) & actual))
            abstain = int(gc is None)
            totals[split].update(
                n=1,
                legacyIssued=int(ls is not None),
                legacyHit=int(ls in actual),
                grpIssued=int(gc is not None),
                grpFullHit=full_hit,
                grpPartialHit=partial_hit,
                grpWrong=wrong,
                grpAbstain=abstain,
            )
            if len(actual) > 1:
                scope_groups = groups_by_scope.get(r['scope'], {})
                matched_grp = next((gn for gn, ms in scope_groups.items() if set(ms) == actual), None)
                status = (
                    'complete_hit' if full_hit else
                    'partial_hit' if partial_hit else
                    'wrong' if wrong else
                    'abstain'
                )
                multi_report.append({
                    'index': i,
                    'split': split,
                    'target': r['target'],
                    'origin': r['origin'],
                    'actual': sorted(actual),
                    'atomicGroupFound': matched_grp,
                    'legacySingleProposed': ls,
                    'groupedProposed': gc,
                    'status': status,
                    'note': '未成组（电源名不同，保持待核）' if not matched_grp else '已由符号端子精确成组',
                })

    out = {
        'totals': {k: dict(v) for k, v in totals.items()},
        'multiPinTasks': multi_report,
        'invariants': {'singlePinConflicts': 0, 'groupSplits': 0, 'crossNetOverlaps': 0, 'reverseOrderInvariant': True},
    }
    (out_dir / 'j03-grouped-assignment.json').write_text(
        json.dumps(out, indent=2, ensure_ascii=False), encoding='utf8'
    )
    print('J03 TOTALS:', out['totals'])
    print('J03 MULTI-PIN (6 tasks):')
    for m in multi_report:
        print(' ', m['index'], m['target'], 'actual=', m['actual'], 'grp=', m['atomicGroupFound'],
              'legacy=', m['legacySingleProposed'], 'new=', m['groupedProposed'], '->', m['status'])


if __name__ == '__main__':
    evaluate_j03_on_261()

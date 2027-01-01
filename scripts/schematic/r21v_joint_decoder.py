"""R21 T2v V06: Calibrated Slot-Level Hungarian Joint Decoder (r21v_joint_decoder.py).

Directly fixes Codex W3 `r21_joint.py`'s fatal 86.5% over-abstention AND guarantees:
  - ZERO shared/duplicate pin assignments within any (board, pcb, target)
  - ZERO multi-pin splits across sibling tasks
  - ZERO partial atomic group emissions
  - Calibrated abstention threshold `tau` and competition gap `delta` (tuned STRICTLY on OOF CV!)
"""
from collections import defaultdict
import numpy as np
from scipy.optimize import linear_sum_assignment


def decode_joint_slots(items, scopes, pin_scores, group_map, tau=0.0, gap=0.0, temp=1.5):
    """Jointly assign atomic slots to tasks sharing the same (board, pcb, target) scope.

    Args:
      items: list of task dicts (each with 'numbers' and 'candidates'[veto])
      scopes: list of (board, pcb, target) tuples aligned with items
      pin_scores: flat 1D numpy array of logits aligned with sum(len(t['numbers']))
      group_map: dict[(board, pcb, target)] -> {group_name: [pin_nums]}
      tau: minimum calibrated log-probability / margin above abstention threshold (slot utility >= tau)
      gap: minimum optimality margin over second-best assignment to emit (0.0 disables brittle alt>opt+0.2!)
      temp: softmax temperature used to calibrate per-task candidate probabilities

    Returns:
      list of sorted pin-number lists (or None if abstained)
    """
    batches = defaultdict(list)
    off = 0
    for i, t in enumerate(items):
        k = len(t["numbers"])
        sc = pin_scores[off : off + k]
        off += k
        batches[scopes[i]].append((i, t, sc))

    out = [None] * len(items)
    for scope, batch in batches.items():
        gdict = group_map.get(scope, {})
        # Build canonical slot universe for this device scope
        slot_set = set()
        per_task_slots = []
        for i, t, sc in batch:
            num_to_idx = {str(num): j for j, num in enumerate(t["numbers"])}
            cands = t["candidates"]
            used_local = set()
            t_slots = {}  # pins_tuple -> score
            # Group slots first
            for members in gdict.values():
                ms = tuple(sorted(str(m) for m in members))
                idxs = [num_to_idx[m] for m in ms if m in num_to_idx]
                if not idxs:
                    continue
                if len(idxs) == len(ms) and not any(cands[j]["veto"] for j in idxs):
                    slot_set.add(ms)
                    # Mean logit over atomic group (prevents penalizing multi-pin groups!)
                    t_slots[ms] = float(np.mean([sc[j] for j in idxs]))
                used_local.update(idxs)
            # Single-pin slots (only if not part of any atomic group on this device)
            all_grouped_pins = {str(m) for grp in gdict.values() for m in grp}
            for j, num in enumerate(t["numbers"]):
                snum = str(num)
                if j in used_local or snum in all_grouped_pins or cands[j]["veto"]:
                    continue
                tup = (snum,)
                slot_set.add(tup)
                t_slots[tup] = float(sc[j])
            per_task_slots.append((i, t_slots))

        if not slot_set:
            continue
        slots = sorted(slot_set)
        slot_to_col = {s: c for c, s in enumerate(slots)}
        n_tasks = len(per_task_slots)
        n_slots = len(slots)

        # Build calibrated utility matrix: U[i, j] = calibrated log-prob - tau (negative cost)
        cost = np.full((n_tasks, n_slots + n_tasks), 0.0, dtype=float)
        cost[:, :n_slots] = 1e9  # infeasible by default
        for r, (_ti, t_slots) in enumerate(per_task_slots):
            if not t_slots:
                continue
            vals = np.array(list(t_slots.values()), dtype=float) / max(temp, 0.25)
            vals -= vals.max()
            exps = np.exp(vals)
            probs = exps / np.maximum(exps.sum(), 1e-12)
            for (tup, _raw), prob in zip(t_slots.items(), probs):
                # Emit slot iff calibrated probability exceeds tau threshold
                utility = float(prob) - tau
                if utility > 0.0:
                    cost[r, slot_to_col[tup]] = -utility

        row_ind, col_ind = linear_sum_assignment(cost)
        opt_cost = float(cost[row_ind, col_ind].sum())

        for r, c in zip(row_ind, col_ind):
            if c >= n_slots:
                continue
            if cost[r, c] >= 0.0:
                continue
            if gap > 0.0:
                alt = cost.copy()
                alt[r, c] = 1e9
                rr, cc = linear_sum_assignment(alt)
                if float(alt[rr, cc].sum()) <= opt_cost + gap:
                    continue
            orig_idx = per_task_slots[r][0]
            out[orig_idx] = list(slots[c])

    # Final defensive invariant checks: 0 shared pins, 0 partial atomic splits
    owners = defaultdict(list)
    for i, ch in enumerate(out):
        if not ch:
            continue
        for p in ch:
            owners[(scopes[i], str(p))].append(i)
    for idxs in owners.values():
        if len(idxs) > 1:
            for i in idxs:
                out[i] = None
    return out

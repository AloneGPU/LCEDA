"""R21 T2w W03: Pin-Count-Normalized & Margin-Calibrated Hungarian Joint Decoder.

Directly addresses the W01 finding: 360/426 (84.5%) of hits lost by R21v vs R21u
were pure abstentions caused by flat `prob > 0.40` across 8-100+ pin ICs (258/426 on 9-64+ pin ICs).

Zero new neural architecture! Guarantees:
  - ZERO shared/duplicate pin assignments within any (board, pcb, target)
  - ZERO multi-pin splits across sibling tasks
  - ZERO partial atomic group emissions
  - Modes selectable STRICTLY on OOF CV:
      * "flat_prob"        : legacy R21v (prob > tau)
      * "lift_hungarian"   : adaptive floor tau_eff = max(tau_min, tau / (K_valid ** beta))
      * "margin_hungarian" : top1-vs-top2 logit margin >= margin_min AND prob >= tau_eff
"""
from collections import defaultdict
import numpy as np
from scipy.optimize import linear_sum_assignment


def decode_joint_slots_calibrated(
    items,
    scopes,
    pin_scores,
    group_map,
    mode="margin_hungarian",
    tau=0.40,
    beta=0.0,
    tau_min=0.05,
    margin_min=0.0,
    gap=0.0,
    temp=1.5,
    utility_mode="prob_margin",
):
    """Jointly assign atomic slots across sibling tasks sharing (board, pcb, target).

    Args:
      mode: "flat_prob" | "lift_hungarian" | "margin_hungarian"
      tau: base probability threshold (at K_valid=1)
      beta: pin-count normalization exponent (0.0 reproduces flat_prob)
      tau_min: hard minimum probability floor regardless of K_valid
      margin_min: minimum raw (or temp-scaled) logit gap over runner-up valid slot
      gap: optional second-best global assignment optimality margin
      temp: softmax temperature
      utility_mode: "prob" | "prob_margin" | "logit"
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
        all_grouped_pins = {str(m) for grp in gdict.values() for m in grp}
        slot_set = set()
        per_task_slots = []

        for i, t, sc in batch:
            num_to_idx = {str(num): j for j, num in enumerate(t["numbers"])}
            cands = t["candidates"]
            used_local = set()
            t_slots = {}
            for members in gdict.values():
                ms = tuple(sorted(str(m) for m in members))
                idxs = [num_to_idx[m] for m in ms if m in num_to_idx]
                if not idxs:
                    continue
                if len(idxs) == len(ms) and not any(cands[j]["veto"] for j in idxs):
                    slot_set.add(ms)
                    t_slots[ms] = float(np.mean([sc[j] for j in idxs]))
                used_local.update(idxs)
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

        cost = np.full((n_tasks, n_slots + n_tasks), 0.0, dtype=float)
        cost[:, :n_slots] = 1e9
        t_scale = max(float(temp), 0.25)

        for r, (_ti, t_slots) in enumerate(per_task_slots):
            if not t_slots:
                continue
            keys = list(t_slots.keys())
            raw = np.array([t_slots[k] for k in keys], dtype=float)
            k_valid = len(raw)
            scaled = raw / t_scale
            exps = np.exp(scaled - scaled.max())
            probs = exps / np.maximum(exps.sum(), 1e-12)

            if mode == "flat_prob":
                tau_eff = float(tau)
            else:
                tau_eff = max(float(tau_min), float(tau) / (max(k_valid, 1) ** float(beta)))

            # Precompute runner-up scaled logit for margin check
            if k_valid >= 2:
                order = np.argsort(-scaled)
                best_idx, second_idx = int(order[0]), int(order[1])
                best_val, second_val = float(scaled[best_idx]), float(scaled[second_idx])
            else:
                best_idx, best_val, second_val = 0, float(scaled[0]), float(scaled[0] - 5.0)

            for idx_k, (tup, prob, sl) in enumerate(zip(keys, probs, scaled)):
                other_max = second_val if idx_k == best_idx else best_val
                l_margin = float(sl - other_max)
                if float(prob) < tau_eff:
                    continue
                if mode == "margin_hungarian" and l_margin < float(margin_min):
                    continue
                if utility_mode == "logit":
                    utility = max(float(l_margin + 0.5), 1e-6)
                elif utility_mode == "prob_margin":
                    # Combines calibrated probability lift with margin confidence
                    p_lift = float(prob) * (max(k_valid, 1) ** (0.5 * float(beta)))
                    utility = max(p_lift + 0.15 * max(l_margin, 0.0) - float(tau_eff), 1e-6)
                else:
                    utility = max(float(prob) - float(tau_eff), 1e-6)
                cost[r, slot_to_col[tup]] = -utility

        row_ind, col_ind = linear_sum_assignment(cost)
        opt_cost = float(cost[row_ind, col_ind].sum())

        for r, c in zip(row_ind, col_ind):
            if c >= n_slots or cost[r, c] >= 0.0:
                continue
            if gap > 0.0:
                alt = cost.copy()
                alt[r, c] = 1e9
                rr, cc = linear_sum_assignment(alt)
                if float(alt[rr, cc].sum()) <= opt_cost + gap:
                    continue
            orig_idx = per_task_slots[r][0]
            out[orig_idx] = list(slots[c])

    # Final defensive invariant check: ZERO shared pins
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

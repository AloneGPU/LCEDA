"""Conflict-free shadow decoding. Scores and verified groups only."""
from collections import defaultdict
import numpy as np
from scipy.optimize import linear_sum_assignment


def assign(tasks):
    batches = defaultdict(list)
    result = [[] for _ in tasks]
    for i, (scope, scores, groups) in enumerate(tasks):
        batches[scope].append((i, scores, groups))
    for batch in batches.values():
        grouped = {tuple(sorted(map(str, g))) for _, _, groups in batch for g in groups if g}
        occupied = [p for g in grouped for p in g]
        if len(set(occupied)) != len(occupied):
            continue
        singles = {k for _, scores, _ in batch for k in scores} - set(occupied)
        slots = sorted(grouped | {(k,) for k in singles})
        n = len(batch)
        cost = np.full((n, len(slots)+n), np.inf)
        for i, (_, scores, _) in enumerate(batch):
            cost[i, len(slots)+i] = 0
            if not scores:
                continue
            best = max(scores.values())
            for j, slot in enumerate(slots):
                if all(p in scores for p in slot):
                    # Compete only within 1 logit of local maximum.
                    cost[i,j] = best - np.mean([scores[p] for p in slot]) - 1.
        row,col = linear_sum_assignment(cost)
        optimum = cost[row,col].sum()
        for i,j in zip(row,col):
            if j >= len(slots):
                continue
            alt = cost.copy()
            alt[i,j] = np.inf
            if alt[linear_sum_assignment(alt)].sum() > optimum + .2:
                result[batch[i][0]] = list(slots[j])
    return result

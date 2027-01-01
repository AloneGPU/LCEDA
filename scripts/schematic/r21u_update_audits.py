"""Update U02/U03/U04/U07 audit CSVs with final T2u predictions (r21u_update_audits.py).

Reads ONLY .cache/r21u/regression.csv, .cache/r21u/retired-526.csv, and prior
audit CSVs in .cache/r21u/. NEVER modifies any frozen file or r21u-handoff/.
"""
import ast
from collections import Counter, defaultdict
import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".cache" / "r21u"


def load_csv(path):
    with path.open(encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def save_csv(path, rows):
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def status_of(pred, gold, grp_preds, gold_set):
    y = set(pred)
    if len(gold_set) > 1 and sum(bool(gold_set & set(p)) for p in grp_preds) > 1:
        return "split"
    if y == gold_set:
        return "hit"
    if not y:
        return "abstain"
    if y < gold_set:
        return "partial"
    return "wrong"


def main():
    # Index regression.csv by (index, pcb, target, sorted_gold)
    # Use full (index, pcb, target, tuple(sorted(origin))) via row ordering match with handoff CSVs
    reg_rows = load_csv(OUT / "regression.csv")
    reg_by_key = {}
    reg_grp = defaultdict(list)
    for r in reg_rows:
        orig = tuple(sorted(ast.literal_eval(r["origin"])))
        k = (int(r["index"]), r["pcb"], r["target"], orig)
        r["u_list"] = ast.literal_eval(r["u"])
        r["t_list"] = ast.literal_eval(r["t"])
        r["s_list"] = ast.literal_eval(r["s"])
        r["gold_list"] = ast.literal_eval(r["gold"])
        reg_by_key[k] = r
        reg_grp[(int(r["index"]), r["pcb"], r["target"])].append(r)

    def match_reg(idx, pcb, target, gold_list):
        cands = [r for r in reg_grp[(idx, pcb, target)] if r["gold_list"] == gold_list]
        return cands[0] if len(cands) == 1 else (cands[0] if cands else None)

    # 1. Update original17.csv
    orig17 = load_csv(OUT / "original17.csv")
    o17_counts = Counter()
    for r in orig17:
        g = ast.literal_eval(r["gold"])
        rr = match_reg(int(r["index"]), r["pcb"], r["target"], g)
        if rr:
            grp_u = [x["u_list"] for x in reg_grp[(int(r["index"]), r["pcb"], r["target"])]]
            st_u = status_of(rr["u_list"], g, grp_u, set(g))
            r["u"] = str(rr["u_list"])
            r["status_u"] = st_u
            o17_counts[st_u] += 1
    save_csv(OUT / "original17.csv", orig17)
    print("original17 status_u:", dict(o17_counts))

    # 2. Update partial79.csv
    p79 = load_csv(OUT / "partial79.csv")
    p79_counts = Counter()
    for r in p79:
        g = ast.literal_eval(r["gold"])
        rr = match_reg(int(r["index"]), r["pcb"], r["target"], g)
        if rr:
            grp_u = [x["u_list"] for x in reg_grp[(int(r["index"]), r["pcb"], r["target"])]]
            st_u = status_of(rr["u_list"], g, grp_u, set(g))
            r["u"] = str(rr["u_list"])
            r["status_u"] = st_u
            p79_counts[st_u] += 1
    save_csv(OUT / "partial79.csv", p79)
    print("partial79 status_u:", dict(p79_counts))

    # 3. Update wrong94.csv
    w94 = load_csv(OUT / "wrong94.csv")
    w94_counts = Counter()
    for r in w94:
        g = ast.literal_eval(r["gold"])
        rr = match_reg(int(r["index"]), r["pcb"], r["target"], g)
        if rr:
            grp_u = [x["u_list"] for x in reg_grp[(int(r["index"]), r["pcb"], r["target"])]]
            st_u = status_of(rr["u_list"], g, grp_u, set(g))
            r["u"] = str(rr["u_list"])
            r["status_u"] = st_u
            w94_counts[st_u] += 1
    save_csv(OUT / "wrong94.csv", w94)
    print("wrong94 status_u:", dict(w94_counts))

    # 4. Update retired526-delta.csv & per-family.csv
    b_rows = load_csv(OUT / "retired-526.csv")
    b_grp = defaultdict(list)
    b_by_p = defaultdict(list)
    for r in b_rows:
        r["u_list"] = ast.literal_eval(r["u"])
        r["t_list"] = ast.literal_eval(r["t"])
        r["s_list"] = ast.literal_eval(r["s"])
        r["gold_list"] = ast.literal_eval(r["gold"])
        b_grp[(int(r["index"]), r["pcb"], r["target"])].append(r)
        b_by_p[int(r["index"])].append(r)

    r526 = load_csv(OUT / "retired526-delta.csv")
    for r in r526:
        g = ast.literal_eval(r["gold"])
        cands = [x for x in b_grp[(int(r["index"]), r["pcb"], r["target"])] if x["gold_list"] == g]
        if cands:
            rr = cands[0]
            grp_u = [x["u_list"] for x in b_grp[(int(r["index"]), r["pcb"], r["target"])]]
            r["u"] = str(rr["u_list"])
            r["status_u"] = status_of(rr["u_list"], g, grp_u, set(g))
    save_csv(OUT / "retired526-delta.csv", r526)

    pf = load_csv(OUT / "per-family.csv")
    for r in pf:
        idx = int(r["project"])
        rs = b_by_p[idx]
        r["u_hit"] = sum(x["u_list"] == x["gold_list"] for x in rs)
        r["u_issued"] = sum(bool(x["u_list"]) for x in rs)
        r["u_cov"] = round(r["u_issued"] / len(rs), 4) if rs else 0.0
        r["u_prec"] = round(r["u_hit"] / r["u_issued"], 4) if r["u_issued"] else 0.0
        r["u_multi_full"] = sum(len(x["gold_list"]) > 1 and x["u_list"] == x["gold_list"] for x in rs)
    save_csv(OUT / "per-family.csv", pf)
    print("Updated retired526-delta.csv and per-family.csv with u metrics.")


if __name__ == "__main__":
    main()

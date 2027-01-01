"""R21 T2u 3-batch separate regression replay (r21u_eval.py).

Replays STRICTLY SEPARATELY:
  1. Historical 6,834 tasks (1..1424) — with c1401 (493) subset reported separately
  2. Retired T2s blind 364 tasks (1501..1532)
  3. Retired T2t blind 526 tasks (1601..1631) — WITH and WITHOUT 1613!
Also runs cross-ablation: old T2t weights + new T2u policy (6,834 & 526).
Verifies exact net-change identity: new = old + gained - lost.
"""
import ast
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
import statistics
import sys
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21o_eval import tr, read, b, r, sig
import r21n_model as n
import r21u_model as umodel
import r21u_policy as upolicy
from r21u_groups import groups as ugroups
from r21u_topology import build_non_target_index

CACHE = Path(".cache")
D = CACHE / "r21u"
T = CACHE / "r21t"
D.mkdir(parents=True, exist_ok=True)


def save_csv(path, rows):
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def calc_metrics(items, k):
    hits = Counter()
    ns = Counter()
    grps = defaultdict(list)
    for t in items:
        idx = t["index"]
        ns[idx] += 1
        hits[idx] += int(t[k] == t["gold"])
        grps[(idx, t["pcb"], t["target"])].append(t)
    splits = []
    conflicts = 0
    partials = 0
    wrongs = 0
    for (idx, _pcb, tgt), grp in grps.items():
        for t in grp:
            g, y = set(t["gold"]), set(t[k])
            if len(g) > 1:
                if sum(bool(g & set(u[k])) for u in grp) > 1:
                    splits.append([idx, tgt, t["gold"]])
                elif y and y < g:
                    partials += 1
                elif y and y != g:
                    wrongs += 1
        owners = Counter(p for t in grp for p in t[k])
        conflicts += sum(v > 1 for v in owners.values())
    issued = sum(bool(t[k]) for t in items)
    hit = sum(hits.values())
    multi = sum(len(t["gold"]) > 1 for t in items)
    full = sum(t[k] == t["gold"] and len(t["gold"]) > 1 for t in items)
    macro = statistics.mean(hits[idx] / ns[idx] for idx in ns) if ns else 0.0
    if ns:
        largest = max(ns, key=ns.get)
        drop_n = sum(v for idx, v in ns.items() if idx != largest)
        drop_h = sum(hits[idx] for idx in ns if idx != largest)
    else:
        drop_h = drop_n = 0
    return dict(
        n=len(items), projects=len(ns), hit=hit, issued=issued,
        wrong=issued - hit, abstain=len(items) - issued,
        coverage=round(issued / len(items), 4) if items else 0.0,
        precision=round(hit / issued, 4) if issued else 0.0,
        multi=multi, full=full, split=splits, multi_partial=partials, multi_wrong=wrongs,
        conflict=conflicts, macro=round(macro, 4), dropLargest=[drop_h, drop_n],
    )


def predict_u(ts, sy, models_bundle, cv_pick, use_old_t2t_weights=False):
    items = [dict(t, truth=[], origin=[e for e in t["origin"] if e.rsplit(".", 1)[0] != t["target"]]) for t in ts]
    net_idx = build_non_target_index(ts)
    g_strict = n.group_map_strict(sy)
    g_u = ugroups(sy)
    zk = np.array(tr.compute_base_t2k_scores(items), dtype=float)
    zl = np.array(r.logits(read(CACHE / "r21l/models.json"), items, tr.l.features), dtype=float)
    if use_old_t2t_weights:
        t2t_b = read(T / "models.json")
        t2t_p = read(T / "cv.json")["pick"]
        import r21t_model as tmodel
        from r21t_groups import groups as tgroups
        zn = np.array(n.score_n(items, g_strict, t2t_b["n_models"]), dtype=float)
        zt = np.array(tmodel.score(items, tgroups(sy), t2t_b["t_models"], syms=sy, net_idx=net_idx, use_topo=True), dtype=float)
        pw = t2t_p["w"]
        z = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw["t"] * zt
        preds = upolicy.infer(ts, sy, z, temp=t2t_p["temp"], margin=t2t_p["margin"], use_topo=True, use_contract=True, net_idx=net_idx)
    else:
        zn = np.array(n.score_n(items, g_strict, models_bundle["n_models"]), dtype=float)
        zu = np.array(umodel.score(items, g_u, models_bundle["u_models"], syms=sy, net_idx=net_idx, use_topo=True), dtype=float)
        pw = cv_pick["w"]
        z = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw["u"] * zu
        preds = upolicy.infer(ts, sy, z, temp=cv_pick["temp"], margin=cv_pick["margin"], use_topo=True, use_contract=True, net_idx=net_idx)
    return [sorted(p or []) for p in preds], items


def predict_all_for_blind(ts, sy, models_bundle, cv_pick):
    """Run ALL baselines (m, t2n_strict, o, p, q, r, s, t) + u on a brand-new blind project."""
    from r21t_eval import predict_all_for_blind as t_predict_all
    base_cases = t_predict_all(ts, sy, read(T / "models.json"), read(T / "cv.json")["pick"])
    u_preds, _items = predict_u(ts, sy, models_bundle, cv_pick)
    for c, up in zip(base_cases, u_preds, strict=True):
        c["u"] = up
    return base_cases


def _replay(clist, start_idx, idx_range, models_bundle, cv_pick, do_cross=False):
    out_rows = []
    before = tr.m.prior_to(start_idx)
    seen = {t["index"] for t in clist}
    for i in idx_range:
        f = CACHE / f"r21-blind{i}/blind.jsonl"
        if i not in seen:
            if f.exists():
                before.update(map(sig, b.g.rows(f)))
            continue
        tf = CACHE / f"r21-blind{i}/tasks-blind.jsonl"
        if not tf.exists() or not tf.read_text(encoding="utf-8").strip():
            continue
        ts, sy = tr.m.sample(i, before)
        upreds, items = predict_u(ts, sy, models_bundle, cv_pick)
        cpreds = predict_u(ts, sy, models_bundle, cv_pick, use_old_t2t_weights=True)[0] if do_cross else None
        original = [t for t in clist if t["index"] == i]
        for j, (t, it, up) in enumerate(zip(original, items, upreds, strict=True)):
            assert (it["target"], it["pcb"]) == (t["target"], t["pcb"])
            t["u"] = up
            if do_cross:
                t["old_w_new_p"] = cpreds[j]
            out_rows.append(t)
    return out_rows


def delta_identity(rows, old_k, new_k):
    old_h = sum(r[old_k] == r["gold"] for r in rows)
    new_h = sum(r[new_k] == r["gold"] for r in rows)
    gain = sum(r[new_k] == r["gold"] and r[old_k] != r["gold"] for r in rows)
    loss = sum(r[old_k] == r["gold"] and r[new_k] != r["gold"] for r in rows)
    assert new_h == old_h + gain - loss, f"identity broken: {new_h} != {old_h}+{gain}-{loss}"
    return {"old_hit": old_h, "new_hit": new_h, "gained": gain, "lost": loss, "identity_ok": True}


def main():
    models_bundle = read(D / "models.json")
    cv_pick = read(D / "cv.json")["pick"]

    # 1. Load frozen 6,834 regression rows from r21t/regression.csv
    reg6834 = []
    for row in csv.DictReader((T / "regression.csv").open(encoding="utf-8-sig")):
        reg6834.append(dict(
            index=int(row["index"]), pcb=row["pcb"], target=row["target"],
            origin=ast.literal_eval(row["origin"]), gold=ast.literal_eval(row["gold"]),
            m=ast.literal_eval(row["m"]), t2n_strict=ast.literal_eval(row["t2n_strict"]),
            r=ast.literal_eval(row["r"]), s=ast.literal_eval(row["s"]), t=ast.literal_eval(row["t"]),
        ))
    assert len(reg6834) == 6834
    reg_out = _replay(reg6834, 1, range(1, 1425), models_bundle, cv_pick, do_cross=True)
    save_csv(D / "regression.csv", reg_out)

    # 2. Retired 364 (1501..1532)
    ret364 = []
    for row in csv.DictReader((T / "retired-1501.csv").open(encoding="utf-8-sig")):
        ret364.append(dict(
            index=int(row["index"]), pcb=row["pcb"], target=row["target"],
            origin=ast.literal_eval(row["origin"]), gold=ast.literal_eval(row["gold"]),
            m=ast.literal_eval(row["m"]), t2n_strict=ast.literal_eval(row["t2n_strict"]),
            r=ast.literal_eval(row["r"]), s=ast.literal_eval(row["s"]), t=ast.literal_eval(row["t"]),
        ))
    ret364_out = _replay(ret364, 1501, range(1501, 1533), models_bundle, cv_pick)
    save_csv(D / "retired-364.csv", ret364_out)

    # 3. Retired 526 (1601..1631)
    ret526 = []
    for row in csv.DictReader((T / "blind-cases.csv").open(encoding="utf-8-sig")):
        ret526.append(dict(
            index=int(row["index"]), pcb=row["pcb"], target=row["target"],
            origin=ast.literal_eval(row["origin"]), gold=ast.literal_eval(row["gold"]),
            m=ast.literal_eval(row["m"]), t2n_strict=ast.literal_eval(row["t2n_strict"]),
            r=ast.literal_eval(row["r"]), s=ast.literal_eval(row["s"]), t=ast.literal_eval(row["t"]),
        ))
    ret526_out = _replay(ret526, 1601, range(1601, 1632), models_bundle, cv_pick, do_cross=True)
    save_csv(D / "retired-526.csv", ret526_out)

    # Metrics
    c1401 = [x for x in reg_out if 1401 <= x["index"] <= 1424]
    p906 = [x for x in reg_out if x["index"] == 906]
    no1613 = [x for x in ret526_out if x["index"] != 1613]
    keys_all = ("m", "t2n_strict", "r", "s", "t", "u")

    reg_report = {
        "all_6834": {k: calc_metrics(reg_out, k) for k in (*keys_all, "old_w_new_p")},
        "c1401_retired_493": {k: calc_metrics(c1401, k) for k in (*keys_all, "old_w_new_p")},
        "p906_single": {k: calc_metrics(p906, k) for k in keys_all},
    }
    ret364_report = {k: calc_metrics(ret364_out, k) for k in keys_all}
    ret526_report = {
        "with_1613": {k: calc_metrics(ret526_out, k) for k in (*keys_all, "old_w_new_p")},
        "without_1613": {k: calc_metrics(no1613, k) for k in keys_all},
    }

    # Check lost13 + original17 updates
    lost13 = json.loads((CACHE / "r21n-recheck/lost13.json").read_bytes())
    rmap = {(x["index"], x["pcb"], x["target"], tuple(sorted(x["origin"]))): x for x in reg_out}
    lost_rows = []
    for t in lost13:
        k = (int(t["index"]), t["pcb"], t["target"], tuple(sorted(t["origin"])))
        rr = rmap[k]
        up = rr["u"]
        st = "hit" if up == rr["gold"] else ("wrong" if up else "abstain")
        lost_rows.append({"index": k[0], "target": k[2], "gold": rr["gold"], "t": rr["t"], "u": up, "status_u": st})
    save_csv(D / "lost13.csv", lost_rows)

    old_review = json.loads((CACHE / "r21s-independent/T2t-review-only.json").read_bytes())
    old17_keys = {(int(x["project"]), x["pcb"], x["target"], tuple(sorted(x["origin"]))) for x in old_review if "split" in x["tags"]}
    grps_reg = defaultdict(list)
    for x in reg_out:
        grps_reg[(x["index"], x["pcb"], x["target"])].append(x)
    o17_status = Counter()
    trans_rows = []
    for x in reg_out:
        k = (x["index"], x["pcb"], x["target"], tuple(sorted(x["origin"])))
        if len(x["gold"]) > 1 or k in old17_keys:
            grp = grps_reg[k[:3]]
            g = set(x["gold"])
            def st_of(col):
                y = set(x[col])
                if len(g) > 1 and sum(bool(g & set(u[col])) for u in grp) > 1:
                    return "split"
                return "hit" if y == g else "abstain" if not y else "partial" if y < g else "wrong"
            st_t, st_u = st_of("t"), st_of("u")
            if k in old17_keys:
                o17_status[st_u] += 1
            if st_t != st_u or k in old17_keys:
                trans_rows.append({"index": k[0], "target": k[2], "orig17": int(k in old17_keys), "gold": x["gold"], "t": x["t"], "u": x["u"], "status_t": st_t, "status_u": st_u})
    save_csv(D / "group-transition.csv", trans_rows)

    deltas = {
        "all_6834_u_vs_t": delta_identity(reg_out, "t", "u"),
        "all_6834_u_vs_s": delta_identity(reg_out, "s", "u"),
        "c1401_u_vs_t": delta_identity(c1401, "t", "u"),
        "ret364_u_vs_t": delta_identity(ret364_out, "t", "u"),
        "ret526_u_vs_t": delta_identity(ret526_out, "t", "u"),
        "ret526_u_vs_s": delta_identity(ret526_out, "s", "u"),
        "original17_status_u": dict(o17_status),
        "lost13_status_u": dict(Counter(r["status_u"] for r in lost_rows)),
    }

    (D / "regression.json").write_text(json.dumps(reg_report, indent=2), encoding="utf-8")
    (D / "retired-364.json").write_text(json.dumps(ret364_report, indent=2), encoding="utf-8")
    (D / "retired-526.json").write_text(json.dumps(ret526_report, indent=2), encoding="utf-8")
    (D / "delta-summary.json").write_text(json.dumps(deltas, indent=2), encoding="utf-8")

    # Compact summary printout
    for name, bkt in [
        ("all_6834", reg_report["all_6834"]),
        ("c1401_493", reg_report["c1401_retired_493"]),
        ("906", reg_report["p906_single"]),
        ("ret364", ret364_report),
        ("ret526_with1613", ret526_report["with_1613"]),
        ("ret526_no1613", ret526_report["without_1613"]),
    ]:
        u = bkt["u"]
        t = bkt["t"]
        print(
            f"{name}: t={t['hit']}/{t['n']}(iss={t['issued']},prec={t['precision']:.4f},fl={t['full']},sp={len(t['split'])}) "
            f"-> u={u['hit']}/{u['n']}(iss={u['issued']},prec={u['precision']:.4f},fl={u['full']},sp={len(u['split'])},part={u['multi_partial']},wr={u['multi_wrong']},cf={u['conflict']},macro={u['macro']:.4f})"
        )
    print("DELTAS:", json.dumps(deltas, indent=2))


if __name__ == "__main__":
    main()

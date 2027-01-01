"""R21 T2v V08: Full Separate Historical Regression (r21v_eval.py).

Replays STRICTLY SEPARATELY (never retuning weights on retired sets!):
  1. all_6834 (1..1424) — gate: >=1310, multi>=108, split=0, conflict=0
  2. c1401_493 subset — gate: >=127
  3. p906_855 single — gate: >=158, coil 32/32
  4. ret364 (1501..1532) — gate: >=69
  5. ret526 (1601..1631) — gate: >=173, multi>=22 (with & without 1613)
  6. ret673 (1701..1725) — gate: >=138, macro>=T2t 0.2194, multi>=13, split=0
Compares: rules_only, m, t2n_strict, s, t, u, gnn_only, v (v_hybrid).
"""
import ast
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
import statistics
import sys
import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21o_eval import tr, read, b, r, sig
import r21n_model as n
import r21v_policy as vpolicy
import r21v_gnn as vgnn
from r21v_groups import groups as vgroups
from r21u_topology import build_non_target_index
import r21v_train as vtrain

CACHE = Path(".cache")
D = CACHE / "r21v"
U = CACHE / "r21u"


def save_csv(path, rows):
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def calc_metrics(items, k):
    hits, ns = Counter(), Counter()
    grps = defaultdict(list)
    for t in items:
        idx = t["index"]
        ns[idx] += 1
        hits[idx] += int(t[k] == t["gold"])
        grps[(idx, t["pcb"], t["target"])].append(t)
    splits, conflicts, partials, wrongs = [], 0, 0, 0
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
    largest = max(ns, key=ns.get) if ns else None
    dl_n = sum(v for idx, v in ns.items() if idx != largest)
    dl_h = sum(hits[idx] for idx in ns if idx != largest)
    return dict(
        n=len(items), projects=len(ns), hit=hit, issued=issued,
        wrong=issued - hit, abstain=len(items) - issued,
        coverage=round(issued / len(items), 4) if items else 0.0,
        precision=round(hit / issued, 4) if issued else 0.0,
        multi=multi, full=full, split=splits, multi_partial=partials, multi_wrong=wrongs,
        conflict=conflicts, macro=round(macro, 4), dropLargest=[dl_h, dl_n],
    )


def load_v_artifacts():
    mb = read(D / "models.json")
    pick = read(D / "cv.json")["pick"]
    gnn_ckpt = torch.load(D / "gnn-bundle.pt", map_location="cpu")
    return mb, pick, gnn_ckpt


def predict_v_variants(ts, sy, mb, pick, gnn_ckpt):
    items = [dict(t, truth=[], origin=[e for e in t["origin"] if e.rsplit(".", 1)[0] != t["target"]]) for t in ts]
    net_idx = build_non_target_index(ts)
    g_strict = n.group_map_strict(sy)
    g_v = vgroups(sy)
    ctx_v = vpolicy.prepare_context(items, sy, use_topo=True, use_contract=True, net_idx=net_idx, gm=g_v)

    zk = np.array(tr.compute_base_t2k_scores(items), dtype=float)
    zl = np.array(r.logits(read(CACHE / "r21l/models.json"), items, tr.l.features), dtype=float)
    zn = np.array(n.score_n(items, g_strict, mb["n_models"]), dtype=float)
    zv = vtrain.score_v_feat(items, g_v, mb["v_models"], sy, net_idx)
    zg = vgnn.score_gnn_ensemble(items, gnn_ckpt["bundles"], sy, net_idx)
    zg_std = (zg - gnn_ckpt["zg_mean"]) / max(gnn_ckpt["zg_std"], 1e-6) * max(gnn_ckpt["zv_std"], 1e-6)

    pw = pick["w"]
    z = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw["v"] * zv + pw["g"] * zg_std

    p_rules = vpolicy.infer(items, sy, np.zeros_like(zv), temp=1.5, margin=999.0, use_topo=True, use_contract=True, ctx=ctx_v)
    p_gnn = vpolicy.infer(items, sy, zg, temp=1.5, decoder="joint_hungarian", tau=0.30, gap=0.0, use_topo=True, use_contract=True, ctx=ctx_v)
    p_v = vpolicy.infer(items, sy, z, temp=pick["temp"], margin=pick["margin"], decoder=pick["decoder"], tau=pick["tau"], use_topo=True, use_contract=True, ctx=ctx_v)
    return {
        "rules": [sorted(p or []) for p in p_rules],
        "gnn": [sorted(p or []) for p in p_gnn],
        "v": [sorted(p or []) for p in p_v],
    }, items


def replay(csv_path, start_idx, idx_range, cols_keep, mb, pick, gnn_ckpt):
    clist = []
    for row in csv.DictReader(csv_path.open(encoding="utf-8-sig")):
        rec = dict(index=int(row["index"]), pcb=row["pcb"], target=row["target"],
                   origin=ast.literal_eval(row["origin"]), gold=ast.literal_eval(row["gold"]))
        for c in cols_keep:
            rec[c] = ast.literal_eval(row[c])
        clist.append(rec)
    out = []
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
        vp, items = predict_v_variants(ts, sy, mb, pick, gnn_ckpt)
        orig = [t for t in clist if t["index"] == i]
        for j, (t, it) in enumerate(zip(orig, items, strict=True)):
            assert (it["target"], it["pcb"]) == (t["target"], t["pcb"])
            t["rules"] = vp["rules"][j]
            t["gnn"] = vp["gnn"][j]
            t["v"] = vp["v"][j]
            out.append(t)
    return out


def delta_id(rows, old_k, new_k):
    oh = sum(r[old_k] == r["gold"] for r in rows)
    nh = sum(r[new_k] == r["gold"] for r in rows)
    g = sum(r[new_k] == r["gold"] and r[old_k] != r["gold"] for r in rows)
    l = sum(r[old_k] == r["gold"] and r[new_k] != r["gold"] for r in rows)
    assert nh == oh + g - l
    return {"old": oh, "new": nh, "gained": g, "lost": l, "identity_ok": True}


def main():
    mb, pick, gnn_ckpt = load_v_artifacts()
    cols_u = ("m", "t2n_strict", "r", "s", "t", "u")
    all_keys = ("rules", "m", "t2n_strict", "r", "s", "t", "u", "gnn", "v")

    reg = replay(U / "regression.csv", 1, range(1, 1425), cols_u, mb, pick, gnn_ckpt)
    ret364 = replay(U / "retired-364.csv", 1501, range(1501, 1533), cols_u, mb, pick, gnn_ckpt)
    ret526 = replay(U / "retired-526.csv", 1601, range(1601, 1632), cols_u, mb, pick, gnn_ckpt)
    ret673 = replay(U / "blind-cases.csv", 1701, range(1701, 1726), cols_u, mb, pick, gnn_ckpt)

    save_csv(D / "v08-regression-6834.csv", reg)
    save_csv(D / "v08-retired-364.csv", ret364)
    save_csv(D / "v08-retired-526.csv", ret526)
    save_csv(D / "v08-retired-673.csv", ret673)

    c1401 = [x for x in reg if 1401 <= x["index"] <= 1424]
    p906 = [x for x in reg if x["index"] == 906]
    no1613 = [x for x in ret526 if x["index"] != 1613]

    summary = {
        "all_6834": {k: calc_metrics(reg, k) for k in all_keys},
        "c1401_493": {k: calc_metrics(c1401, k) for k in all_keys},
        "p906_855": {k: calc_metrics(p906, k) for k in all_keys},
        "ret364": {k: calc_metrics(ret364, k) for k in all_keys},
        "ret526_with1613": {k: calc_metrics(ret526, k) for k in all_keys},
        "ret526_no1613": {k: calc_metrics(no1613, k) for k in all_keys},
        "ret673": {k: calc_metrics(ret673, k) for k in all_keys},
        "deltas_v_vs_u": {
            "all_6834": delta_id(reg, "u", "v"),
            "c1401_493": delta_id(c1401, "u", "v"),
            "ret364": delta_id(ret364, "u", "v"),
            "ret526": delta_id(ret526, "u", "v"),
            "ret673": delta_id(ret673, "u", "v"),
        },
        "gates": {
            "all_6834_hit_ge_1310": calc_metrics(reg, "v")["hit"] >= 1310,
            "all_6834_multi_ge_108": calc_metrics(reg, "v")["full"] >= 108,
            "all_6834_split_0": len(calc_metrics(reg, "v")["split"]) == 0,
            "all_6834_conflict_0": calc_metrics(reg, "v")["conflict"] == 0,
            "c1401_ge_127": calc_metrics(c1401, "v")["hit"] >= 127,
            "p906_ge_158": calc_metrics(p906, "v")["hit"] >= 158,
            "ret364_ge_69": calc_metrics(ret364, "v")["hit"] >= 69,
            "ret526_ge_173": calc_metrics(ret526, "v")["hit"] >= 173,
            "ret526_multi_ge_22": calc_metrics(ret526, "v")["full"] >= 22,
            "ret673_ge_138": calc_metrics(ret673, "v")["hit"] >= 138,
            "ret673_macro_ge_t2t": calc_metrics(ret673, "v")["macro"] >= calc_metrics(ret673, "t")["macro"],
            "ret673_multi_ge_13": calc_metrics(ret673, "v")["full"] >= 13,
            "ret673_split_0": len(calc_metrics(ret673, "v")["split"]) == 0,
        },
    }
    # Save lost13 & group-transition & 1421 USB4 / 906 coil checks
    lost13 = json.loads((CACHE / "r21n-recheck/lost13.json").read_bytes())
    rmap = {(x["index"], x["pcb"], x["target"], tuple(sorted(x["origin"]))): x for x in reg}
    lost_rows = []
    for t in lost13:
        k = (int(t["index"]), t["pcb"], t["target"], tuple(sorted(t["origin"])))
        rr = rmap[k]
        vp = rr["v"]
        st = "hit" if vp == rr["gold"] else ("wrong" if vp else "abstain")
        lost_rows.append({"index": k[0], "target": k[2], "gold": rr["gold"], "u": rr["u"], "v": vp, "status_v": st})
    save_csv(D / "lost13.csv", lost_rows)

    old_review = json.loads((CACHE / "r21s-independent/T2t-review-only.json").read_bytes())
    old17_keys = {(int(x["project"]), x["pcb"], x["target"], tuple(sorted(x["origin"]))) for x in old_review if "split" in x["tags"]}
    grps_reg = defaultdict(list)
    for x in reg:
        grps_reg[(x["index"], x["pcb"], x["target"])].append(x)
    o17_status = Counter()
    trans_rows = []
    for x in reg:
        k = (x["index"], x["pcb"], x["target"], tuple(sorted(x["origin"])))
        if len(x["gold"]) > 1 or k in old17_keys:
            grp = grps_reg[k[:3]]
            g = set(x["gold"])
            def st_of(col):
                y = set(x[col])
                if len(g) > 1 and sum(bool(g & set(u[col])) for u in grp) > 1:
                    return "split"
                return "hit" if y == g else "abstain" if not y else "partial" if y < g else "wrong"
            st_u, st_v = st_of("u"), st_of("v")
            if k in old17_keys:
                o17_status[st_v] += 1
            if st_u != st_v or k in old17_keys:
                trans_rows.append({"index": k[0], "target": k[2], "orig17": int(k in old17_keys), "gold": x["gold"], "u": x["u"], "v": x["v"], "status_u": st_u, "status_v": st_v})
    save_csv(D / "group-transition.csv", trans_rows)

    # Check 1421 USB4 & 906 coil exact counts
    usb4_rows = [x for x in reg if x["index"] == 1421 and x["target"] == "USB4"]
    usb4_v = sum(x["v"] == x["gold"] for x in usb4_rows)
    coil_rows = [x for x in p906 if x["target"].startswith("K") and x["gold"] in (["1"], ["10"])]
    coil_v = sum(x["v"] == x["gold"] for x in coil_rows)

    summary["special_checks"] = {
        "lost13_v_status": dict(Counter(r["status_v"] for r in lost_rows)),
        "original17_v_status": dict(o17_status),
        "usb4_1421_v": [usb4_v, len(usb4_rows)],
        "coil_906_v": [coil_v, len(coil_rows)],
    }
    (D / "regression-summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    for name in ("all_6834", "c1401_493", "p906_855", "ret364", "ret526_with1613", "ret673"):
        u = summary[name]["u"]
        g = summary[name]["gnn"]
        v = summary[name]["v"]
        print(f"{name:16s} | u={u['hit']:4d}/{u['n']:4d}(fl={u['full']:3d},sp={len(u['split'])}) | gnn={g['hit']:4d}(fl={g['full']:3d},sp={len(g['split'])}) | v={v['hit']:4d}(iss={v['issued']:4d},prec={v['precision']:.4f},fl={v['full']:3d},sp={len(v['split'])},cf={v['conflict']},macro={v['macro']:.4f})")
    print("SPECIAL:", summary["special_checks"])
    print("GATES:", summary["gates"])


if __name__ == "__main__":
    main()

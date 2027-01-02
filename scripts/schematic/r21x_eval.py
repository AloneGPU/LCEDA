"""R21 T2x X03: Full Separate Historical Regression & Recovery Audits (r21x_eval.py).

Replays STRICTLY SEPARATELY across all 8 frozen/retired batches:
  1. all_6834 (1..1424)
  2. c1401_493 subset
  3. p906_855 single
  4. ret364 (1501..1532)
  5. ret526 (1601..1631, with & without 1613)
  6. ret673 (1701..1725)
  7. ret1901_26 (1901..1906)
  8. ret2101_2 (newly retired 2101 TickBand — tests w_g>=0.10 generalization!)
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
import r21u_model as umodel
import r21v_gnn as vgnn
import r21v_train as vtrain
from r21u_topology import build_non_target_index
import r21x_policy as xpolicy
from r21w_groups import groups as wgroups

CACHE = Path(".cache")
V = CACHE / "r21v"
U = CACHE / "r21u"
W = CACHE / "r21w"
X = CACHE / "r21x"


def save_csv(path, rows):
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def parse_l(x):
    if isinstance(x, list):
        return x
    if not x or x == "[]":
        return []
    return ast.literal_eval(x)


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


def load_artifacts():
    mb_v = read(V / "models.json")
    mb_u = read(U / "models.json")
    pick = read(X / "cv.json")["pick"]
    gnn_ckpt = torch.load(V / "gnn-bundle.pt", map_location="cpu")
    return mb_v, mb_u, pick, gnn_ckpt


def predict_x(ts, sy, mb_v, mb_u, pick, gnn_ckpt):
    items = [dict(t, truth=[], origin=[e for e in t["origin"] if e.rsplit(".", 1)[0] != t["target"]]) for t in ts]
    net_idx = build_non_target_index(ts)
    g_strict = n.group_map_strict(sy)
    g_x = wgroups(sy, enable_rs485_rede=pick["enable_rs485_rede"], enable_usb_shield_gnd=pick["enable_usb_shield_gnd"])
    ctx_x = xpolicy.prepare_context(
        items, sy, use_topo=True, use_contract=True,
        enable_rs485_rede=pick["enable_rs485_rede"],
        enable_usb_shield_gnd=pick["enable_usb_shield_gnd"],
        net_idx=net_idx, gm=g_x,
    )

    zk = np.array(tr.compute_base_t2k_scores(items), dtype=float)
    zl = np.array(r.logits(read(CACHE / "r21l/models.json"), items, tr.l.features), dtype=float)
    zn = np.array(n.score_n(items, g_strict, mb_v["n_models"]), dtype=float)
    zu = np.array(umodel.score(items, g_x, mb_u["u_models"], syms=sy, net_idx=net_idx, use_topo=True), dtype=float) if pick["w"].get("u", 0) > 0 else np.zeros_like(zn)
    zv = vtrain.score_v_feat(items, g_x, mb_v["v_models"], sy, net_idx) if pick["w"].get("v", 0) > 0 else np.zeros_like(zn)
    zg = vgnn.score_gnn_ensemble(items, gnn_ckpt["bundles"], sy, net_idx)
    zg_std = (zg - gnn_ckpt["zg_mean"]) / max(gnn_ckpt["zg_std"], 1e-6) * max(gnn_ckpt["zv_std"], 1e-6)

    pw = pick["w"]
    z = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw.get("u", 0.0) * zu + pw.get("v", 0.0) * zv + pw.get("g", 0.0) * zg_std

    p_x = xpolicy.infer(
        items, sy, z, temp=pick["temp"], decoder=pick["decoder"],
        tau=pick["tau"], beta=pick["beta"], tau_min=pick["tau_min"],
        margin_min=pick["margin_min"], header_margin_min=pick["header_margin_min"],
        utility_mode=pick["utility_mode"],
        enable_rs485_rede=pick["enable_rs485_rede"],
        enable_usb_shield_gnd=pick["enable_usb_shield_gnd"],
        ctx=ctx_x,
    )
    return [sorted(p or []) for p in p_x], items


def replay(csv_path, start_idx, idx_range, cols_keep, mb_v, mb_u, pick, gnn_ckpt):
    clist = []
    for row in csv.DictReader(csv_path.open(encoding="utf-8-sig")):
        rec = dict(index=int(row["index"]), pcb=row["pcb"], target=row["target"],
                   origin=parse_l(row["origin"]), gold=parse_l(row["gold"]))
        for c in cols_keep:
            rec[c] = parse_l(row[c])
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
        px_list, items = predict_x(ts, sy, mb_v, mb_u, pick, gnn_ckpt)
        orig = [t for t in clist if t["index"] == i]
        for j, (t, it) in enumerate(zip(orig, items, strict=True)):
            assert (it["target"], it["pcb"]) == (t["target"], t["pcb"])
            t["x"] = px_list[j]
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
    mb_v, mb_u, pick, gnn_ckpt = load_artifacts()
    cols_w = ("rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w")
    all_keys = ("rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w", "x")

    reg = replay(W / "w05-regression-6834.csv", 1, range(1, 1425), cols_w, mb_v, mb_u, pick, gnn_ckpt)
    ret364 = replay(W / "w05-retired-364.csv", 1501, range(1501, 1533), cols_w, mb_v, mb_u, pick, gnn_ckpt)
    ret526 = replay(W / "w05-retired-526.csv", 1601, range(1601, 1632), cols_w, mb_v, mb_u, pick, gnn_ckpt)
    ret673 = replay(W / "w05-retired-673.csv", 1701, range(1701, 1726), cols_w, mb_v, mb_u, pick, gnn_ckpt)
    ret1901 = replay(W / "w05-retired-1901.csv", 1901, range(1901, 1907), cols_w, mb_v, mb_u, pick, gnn_ckpt)
    ret2101 = replay(W / "w09-blind-cases.csv", 2101, range(2101, 2102), cols_w, mb_v, mb_u, pick, gnn_ckpt)

    save_csv(X / "x03-regression-6834.csv", reg)
    save_csv(X / "x03-retired-364.csv", ret364)
    save_csv(X / "x03-retired-526.csv", ret526)
    save_csv(X / "x03-retired-673.csv", ret673)
    save_csv(X / "x03-retired-1901.csv", ret1901)
    save_csv(X / "x03-retired-2101.csv", ret2101)

    c1401 = [x for x in reg if 1401 <= x["index"] <= 1424]
    p906 = [x for x in reg if x["index"] == 906]
    no1613 = [x for x in ret526 if x["index"] != 1613]

    # Recovery audits
    lost426_rows = [
        {"index": x["index"], "target": x["target"], "gold": x["gold"], "v": x["v"], "w": x["w"], "x": x["x"],
         "status_x": "recovered_hit" if x["x"] == x["gold"] else ("abstain" if not x["x"] else "wrong")}
        for x in reg if x["u"] == x["gold"] and x["v"] != x["gold"]
    ]
    save_csv(X / "lost426-recovery.csv", lost426_rows)

    o17_audit = read(W / "orig17-audit.json")["items"]
    o17_keys = {(int(it["index"]), it["pcb"], it["target"], tuple(sorted(it["gold"]))) for it in o17_audit}
    grps_reg = defaultdict(list)
    for x in reg:
        grps_reg[(x["index"], x["pcb"], x["target"])].append(x)

    def st_of(x, col):
        grp = grps_reg[(x["index"], x["pcb"], x["target"])]
        g, y = set(x["gold"]), set(x[col])
        if len(g) > 1 and sum(bool(g & set(u[col])) for u in grp) > 1:
            return "split"
        return "hit" if y == g else "abstain" if not y else "partial" if y < g else "wrong"

    o17_rows = [
        {"index": x["index"], "target": x["target"], "gold": x["gold"], "u": x["u"], "w": x["w"], "x": x["x"],
         "status_w": st_of(x, "w"), "status_x": st_of(x, "x")}
        for x in reg if (x["index"], x["pcb"], x["target"], tuple(sorted(x["gold"]))) in o17_keys
    ]
    save_csv(X / "orig17-recovery.csv", o17_rows)

    p59_rows = [
        {"index": x["index"], "target": x["target"], "gold": x["gold"], "v": x["v"], "w": x["w"], "x": x["x"], "status_x": st_of(x, "x")}
        for x in reg if len(x["gold"]) > 1 and x["v"] and set(x["v"]) < set(x["gold"])
    ]
    save_csv(X / "partial59-recovery.csv", p59_rows)

    lost13 = read(CACHE / "r21n-recheck/lost13.json")
    rmap = {(x["index"], x["pcb"], x["target"], tuple(sorted(x["origin"]))): x for x in reg}
    l13_rows = []
    for t in lost13:
        k = (int(t["index"]), t["pcb"], t["target"], tuple(sorted(t["origin"])))
        rr = rmap[k]
        xp = rr["x"]
        l13_rows.append({"index": k[0], "target": k[2], "gold": rr["gold"], "w": rr["w"], "x": xp, "status_x": "hit" if xp == rr["gold"] else ("wrong" if xp else "abstain")})
    save_csv(X / "lost13-recovery.csv", l13_rows)

    # Check sibling RS-485 pins on 1123 U11 & U12 (ensure zero false triggers!)
    rs485_1123 = [
        {"target": x["target"], "gold": x["gold"], "w": x["w"], "x": x["x"], "ok": x["x"] == x["gold"] if x["x"] else None}
        for x in reg if x["index"] == 1123 and x["target"] in ("U11", "U12") and (x["gold"] == ["2", "3"] or x["x"] == ["2", "3"])
    ]

    summary = {
        "pick": pick,
        "all_6834": {k: calc_metrics(reg, k) for k in all_keys},
        "c1401_493": {k: calc_metrics(c1401, k) for k in all_keys},
        "p906_855": {k: calc_metrics(p906, k) for k in all_keys},
        "ret364": {k: calc_metrics(ret364, k) for k in all_keys},
        "ret526_with1613": {k: calc_metrics(ret526, k) for k in all_keys},
        "ret526_no1613": {k: calc_metrics(no1613, k) for k in all_keys},
        "ret673": {k: calc_metrics(ret673, k) for k in all_keys},
        "ret1901_26": {k: calc_metrics(ret1901, k) for k in all_keys},
        "ret2101_2": {k: calc_metrics(ret2101, k) for k in all_keys},
        "deltas_x_vs_w": {
            "all_6834": delta_id(reg, "w", "x"),
            "c1401_493": delta_id(c1401, "w", "x"),
            "ret364": delta_id(ret364, "w", "x"),
            "ret526": delta_id(ret526, "w", "x"),
            "ret673": delta_id(ret673, "w", "x"),
            "ret1901_26": delta_id(ret1901, "w", "x"),
            "ret2101_2": delta_id(ret2101, "w", "x"),
        },
        "recovery_audits": {
            "lost426_x_status": dict(Counter(r["status_x"] for r in lost426_rows)),
            "orig17_x_status": dict(Counter(r["status_x"] for r in o17_rows)),
            "partial59_x_status": dict(Counter(r["status_x"] for r in p59_rows)),
            "lost13_x_status": dict(Counter(r["status_x"] for r in l13_rows)),
            "rs485_1123_check": rs485_1123,
            "usb4_1421_x": [sum(x["x"] == x["gold"] for x in reg if x["index"] == 1421 and x["target"] == "USB4"), sum(1 for x in reg if x["index"] == 1421 and x["target"] == "USB4")],
            "coil_906_x": [sum(x["x"] == x["gold"] for x in p906 if x["target"].startswith("K") and x["gold"] in (["1"], ["10"])), sum(1 for x in p906 if x["target"].startswith("K") and x["gold"] in (["1"], ["10"]))],
        },
        "gates": {
            "all_6834_hit_ge_1310": calc_metrics(reg, "x")["hit"] >= 1310,
            "all_6834_multi_ge_108": calc_metrics(reg, "x")["full"] >= 108,
            "all_6834_split_0": len(calc_metrics(reg, "x")["split"]) == 0,
            "all_6834_conflict_0": calc_metrics(reg, "x")["conflict"] == 0,
            "c1401_ge_127": calc_metrics(c1401, "x")["hit"] >= 127,
            "p906_ge_158": calc_metrics(p906, "x")["hit"] >= 158,
            "ret364_ge_69": calc_metrics(ret364, "x")["hit"] >= 69,
            "ret526_ge_173": calc_metrics(ret526, "x")["hit"] >= 173,
            "ret526_multi_ge_22": calc_metrics(ret526, "x")["full"] >= 22,
            "ret673_ge_138": calc_metrics(ret673, "x")["hit"] >= 138,
            "ret673_macro_ge_t2t": calc_metrics(ret673, "x")["macro"] >= calc_metrics(ret673, "t")["macro"],
            "ret673_multi_ge_13": calc_metrics(ret673, "x")["full"] >= 13,
            "ret673_split_0": len(calc_metrics(ret673, "x")["split"]) == 0,
        },
    }
    (X / "regression-summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    for name in ("all_6834", "c1401_493", "p906_855", "ret364", "ret526_with1613", "ret673", "ret1901_26", "ret2101_2"):
        u = summary[name]["u"]
        w = summary[name]["w"]
        x = summary[name]["x"]
        print(f"{name:16s} | u={u['hit']:4d} | w={w['hit']:4d}(prec={w['precision']:.3f}) | x={x['hit']:4d}(iss={x['issued']:4d},prec={x['precision']:.3f},fl={x['full']:3d},sp={len(x['split'])},cf={x['conflict']},macro={x['macro']:.4f})")
    print("RECOVERY:", summary["recovery_audits"])
    print("GATES:", summary["gates"])


if __name__ == "__main__":
    main()

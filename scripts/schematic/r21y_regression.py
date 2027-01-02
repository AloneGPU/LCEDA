"""R21 T2y Y05/Y07/Y09: Full Separate Historical Regression (13 Gates), Recovery Ledgers & Logic/Group Audit.

Replays STRICTLY SEPARATELY across all 9 frozen/retired batches (ZERO cross-batch double counting!):
  1. all_6834 (1..1424)
  2. c1401_493 subset
  3. p906_855 single
  4. ret364 (1501..1532)
  5. ret526 (1601..1631, with & without 1613)
  6. ret673 (1701..1725)
  7. ret1901_26 (1901..1906)
  8. ret2101_2 (2101 TickBand)
  9. ret2202_2203_140 (2202 QWEBOX + 2203 MT7621 router — retired from X05!)

Outputs:
  - .cache/r21y/y09-regression-6834.csv
  - .cache/r21y/y09-retired-{364,526,673,1901,2101,2202_2203}.csv
  - .cache/r21y/lost426-recovery.csv
  - .cache/r21y/orig17-recovery.csv
  - .cache/r21y/lost13-recovery.csv
  - .cache/r21y/partial59-recovery.csv
  - .cache/r21y/partial55-x-audit.csv
  - .cache/r21y/transitions.csv
  - .cache/r21y/logic-paths.json
  - .cache/r21y/group-audit.csv
  - .cache/r21y/danger-audit.json
  - .cache/r21y/regression-summary.json
"""
import ast
from collections import Counter, defaultdict
import csv
from datetime import datetime, timezone, timedelta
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
from r21y_groups import groups as ygroups, is_4pin_crystal_with_dual_gnd, is_symmetric_multi_gate_logic
import r21y_policy as ypolicy

CACHE = Path(".cache")
V = CACHE / "r21v"
U = CACHE / "r21u"
W = CACHE / "r21w"
X = CACHE / "r21x"
Y = CACHE / "r21y"
Y.mkdir(parents=True, exist_ok=True)


def save_csv(path, rows):
    if not rows:
        path.write_text("", encoding="utf-8-sig")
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
        precision=round(hit / issued, 4) if issued else None,
        multi=multi, full=full, split=splits, multi_partial=partials, multi_wrong=wrongs,
        conflict=conflicts, macro=round(macro, 4), dropLargest=[dl_h, dl_n],
    )


def load_artifacts():
    mb_v = read(V / "models.json")
    mb_u = read(U / "models.json")
    pick = read(Y / "cv.json")["pick"]
    gnn_ckpt = torch.load(V / "gnn-bundle.pt", map_location="cpu")
    return mb_v, mb_u, pick, gnn_ckpt


def predict_y(ts, sy, mb_v, mb_u, pick, gnn_ckpt):
    items = [dict(t, truth=[], origin=[e for e in t["origin"] if e.rsplit(".", 1)[0] != t["target"]]) for t in ts]
    net_idx = build_non_target_index(ts)
    g_strict = n.group_map_strict(sy)
    g_y = ygroups(
        sy,
        enable_rs485_rede=pick.get("enable_rs485_rede", True),
        enable_usb_shield_gnd=pick.get("enable_usb_shield_gnd", True),
        enable_xtal_gnd=pick.get("enable_xtal_gnd", True),
    )
    ctx_y = ypolicy.prepare_context(
        items, sy, use_topo=True, use_contract=True,
        enable_rs485_rede=pick.get("enable_rs485_rede", True),
        enable_usb_shield_gnd=pick.get("enable_usb_shield_gnd", True),
        enable_xtal_gnd=pick.get("enable_xtal_gnd", True),
        enable_multigate_guard=pick.get("enable_multigate_guard", True),
        net_idx=net_idx, gm=g_y,
    )

    zk = np.array(tr.compute_base_t2k_scores(items), dtype=float)
    zl = np.array(r.logits(read(CACHE / "r21l/models.json"), items, tr.l.features), dtype=float)
    zn = np.array(n.score_n(items, g_strict, mb_v["n_models"]), dtype=float)
    zu = np.array(umodel.score(items, g_y, mb_u["u_models"], syms=sy, net_idx=net_idx, use_topo=True), dtype=float) if pick["w"].get("u", 0) > 0 else np.zeros_like(zn)
    zv = vtrain.score_v_feat(items, g_y, mb_v["v_models"], sy, net_idx) if pick["w"].get("v", 0) > 0 else np.zeros_like(zn)
    zg = vgnn.score_gnn_ensemble(items, gnn_ckpt["bundles"], sy, net_idx)
    zg_std = (zg - gnn_ckpt["zg_mean"]) / max(gnn_ckpt["zg_std"], 1e-6) * max(gnn_ckpt["zv_std"], 1e-6)

    pw = pick["w"]
    z = pw.get("k", 0.0) * zk + pw.get("l", 0.0) * zl + pw.get("n", 0.0) * zn + pw.get("u", 0.0) * zu + pw.get("v", 0.0) * zv + pw.get("g", 0.0) * zg_std

    p_y, trace, stats = ypolicy.infer(
        items, sy, z, temp=pick["temp"], decoder=pick["decoder"],
        tau=pick["tau"], beta=pick["beta"], tau_min=pick["tau_min"],
        margin_min=pick["margin_min"], header_margin_min=pick.get("header_margin_min", 0.0),
        utility_mode=pick.get("utility_mode", "prob_margin"),
        enable_rs485_rede=pick.get("enable_rs485_rede", True),
        enable_usb_shield_gnd=pick.get("enable_usb_shield_gnd", True),
        enable_xtal_gnd=pick.get("enable_xtal_gnd", True),
        enable_multigate_guard=pick.get("enable_multigate_guard", True),
        return_trace=True, ctx=ctx_y,
    )
    return [sorted(p or []) for p in p_y], items, trace, stats, ctx_y


def replay(csv_path, start_idx, idx_range, cols_keep, mb_v, mb_u, pick, gnn_ckpt, trace_sink=None):
    clist = []
    for row in csv.DictReader(csv_path.open(encoding="utf-8-sig")):
        rec = dict(index=int(row["index"]), pcb=row["pcb"], target=row["target"],
                   origin=parse_l(row["origin"]), gold=parse_l(row["gold"]))
        for c in cols_keep:
            rec[c] = parse_l(row.get(c, "[]"))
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
        py_list, items, trace, stats, _ctx = predict_y(ts, sy, mb_v, mb_u, pick, gnn_ckpt)
        if trace_sink is not None and (trace or stats["repair_scopes"] or stats["multigate_blocked"]):
            trace_sink.append({"index": i, "stats": stats, "trace": trace})
        orig = [t for t in clist if t["index"] == i]
        for j, (t, it) in enumerate(zip(orig, items, strict=True)):
            assert (it["target"], it["pcb"]) == (t["target"], t["pcb"])
            t["y"] = py_list[j]
            out.append(t)
    return out


def delta_id(rows, old_k, new_k):
    oh = sum(r[old_k] == r["gold"] for r in rows)
    nh = sum(r[new_k] == r["gold"] for r in rows)
    g = sum(r[new_k] == r["gold"] and r[old_k] != r["gold"] for r in rows)
    l = sum(r[old_k] == r["gold"] and r[new_k] != r["gold"] for r in rows)
    assert nh == oh + g - l
    return {"old": oh, "new": nh, "gained": g, "lost": l, "net": g - l, "identity_ok": True}


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    mb_v, mb_u, pick, gnn_ckpt = load_artifacts()
    cols_x = ("rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w", "x")
    all_keys = cols_x + ("y",)
    traces = []

    reg = replay(X / "x03-regression-6834.csv", 1, range(1, 1425), cols_x, mb_v, mb_u, pick, gnn_ckpt, traces)
    ret364 = replay(X / "x03-retired-364.csv", 1501, range(1501, 1533), cols_x, mb_v, mb_u, pick, gnn_ckpt, traces)
    ret526 = replay(X / "x03-retired-526.csv", 1601, range(1601, 1632), cols_x, mb_v, mb_u, pick, gnn_ckpt, traces)
    ret673 = replay(X / "x03-retired-673.csv", 1701, range(1701, 1726), cols_x, mb_v, mb_u, pick, gnn_ckpt, traces)
    ret1901 = replay(X / "x03-retired-1901.csv", 1901, range(1901, 1907), cols_x, mb_v, mb_u, pick, gnn_ckpt, traces)
    ret2101 = replay(X / "x03-retired-2101.csv", 2101, range(2101, 2102), cols_x, mb_v, mb_u, pick, gnn_ckpt, traces)
    ret2202 = replay(X / "x05-blind-cases.csv", 2201, range(2201, 2204), cols_x, mb_v, mb_u, pick, gnn_ckpt, traces)

    save_csv(Y / "y09-regression-6834.csv", reg)
    save_csv(Y / "y09-retired-364.csv", ret364)
    save_csv(Y / "y09-retired-526.csv", ret526)
    save_csv(Y / "y09-retired-673.csv", ret673)
    save_csv(Y / "y09-retired-1901.csv", ret1901)
    save_csv(Y / "y09-retired-2101.csv", ret2101)
    save_csv(Y / "y09-retired-2202_2203.csv", ret2202)

    c1401 = [x for x in reg if 1401 <= x["index"] <= 1424]
    p906 = [x for x in reg if x["index"] == 906]
    no1613 = [x for x in ret526 if x["index"] != 1613]

    # Build group status helper on reg
    grps_reg = defaultdict(list)
    for x in reg:
        grps_reg[(x["index"], x["pcb"], x["target"])].append(x)

    def st_of(x, col, grp_map=grps_reg):
        grp = grp_map[(x["index"], x["pcb"], x["target"])]
        g, y = set(x["gold"]), set(x[col])
        if len(g) > 1 and sum(bool(g & set(u[col])) for u in grp) > 1:
            return "split"
        return "hit" if y == g else "abstain" if not y else "partial" if y < g else "wrong"

    # 4 Separate Fixed Recovery Sets (NEVER SUM!)
    lost426_rows = [
        {"index": x["index"], "target": x["target"], "gold": x["gold"], "u": x["u"], "v": x["v"], "w": x["w"], "x": x["x"], "y": x["y"],
         "status_w": st_of(x, "w"), "status_x": st_of(x, "x"), "status_y": st_of(x, "y")}
        for x in reg if x["u"] == x["gold"] and x["v"] != x["gold"]
    ]
    save_csv(Y / "lost426-recovery.csv", lost426_rows)

    o17_audit = read(W / "orig17-audit.json")["items"]
    o17_keys = {(int(it["index"]), it["pcb"], it["target"], tuple(sorted(it["gold"]))) for it in o17_audit}
    o17_rows = [
        {"index": x["index"], "target": x["target"], "gold": x["gold"], "u": x["u"], "w": x["w"], "x": x["x"], "y": x["y"],
         "status_w": st_of(x, "w"), "status_x": st_of(x, "x"), "status_y": st_of(x, "y")}
        for x in reg if (x["index"], x["pcb"], x["target"], tuple(sorted(x["gold"]))) in o17_keys
    ]
    save_csv(Y / "orig17-recovery.csv", o17_rows)

    p59_rows = [
        {"index": x["index"], "target": x["target"], "gold": x["gold"], "v": x["v"], "w": x["w"], "x": x["x"], "y": x["y"],
         "status_x": st_of(x, "x"), "status_y": st_of(x, "y")}
        for x in reg if len(x["gold"]) > 1 and x["v"] and set(x["v"]) < set(x["gold"])
    ]
    save_csv(Y / "partial59-recovery.csv", p59_rows)

    p55_rows = [
        {"index": x["index"], "target": x["target"], "gold": x["gold"], "x": x["x"], "y": x["y"], "status_y": st_of(x, "y")}
        for x in reg if len(x["gold"]) > 1 and x["x"] and set(x["x"]) < set(x["gold"])
    ]
    save_csv(Y / "partial55-x-audit.csv", p55_rows)

    lost13 = read(CACHE / "r21n-recheck/lost13.json")
    rmap = {(x["index"], x["pcb"], x["target"], tuple(sorted(x["origin"]))): x for x in reg}
    l13_rows = []
    for t in lost13:
        k = (int(t["index"]), t["pcb"], t["target"], tuple(sorted(t["origin"])))
        rr = rmap[k]
        l13_rows.append({"index": k[0], "target": k[2], "gold": rr["gold"], "w": rr["w"], "x": rr["x"], "y": rr["y"], "status_y": st_of(rr, "y")})
    save_csv(Y / "lost13-recovery.csv", l13_rows)

    # Transitions ledger (w->x 119 losses, x->y, u->y)
    trans_rows = []
    for x in reg:
        if (x["w"] == x["gold"]) != (x["x"] == x["gold"]) or (x["x"] == x["gold"]) != (x["y"] == x["gold"]) or (x["u"] == x["gold"]) != (x["y"] == x["gold"]):
            trans_rows.append({
                "index": x["index"], "pcb": x["pcb"], "target": x["target"], "gold": x["gold"],
                "u": x["u"], "w": x["w"], "x": x["x"], "y": x["y"],
                "wx_event": "lost" if (x["w"] == x["gold"] and x["x"] != x["gold"]) else ("gained" if (x["w"] != x["gold"] and x["x"] == x["gold"]) else "same"),
                "xy_event": "lost" if (x["x"] == x["gold"] and x["y"] != x["gold"]) else ("gained" if (x["x"] != x["gold"] and x["y"] == x["gold"]) else "same"),
                "uy_event": "lost" if (x["u"] == x["gold"] and x["y"] != x["gold"]) else ("gained" if (x["u"] != x["gold"] and x["y"] == x["gold"]) else "same"),
            })
    save_csv(Y / "transitions.csv", trans_rows)

    # Special audit checks (AUDIT ONLY — zero hardcoding in prediction!)
    def subset_check(rows, idx, tgt):
        return [{"target": x["target"], "gold": x["gold"], "u": x["u"], "w": x["w"], "x": x["x"], "y": x["y"]} for x in rows if x["index"] == idx and x["target"] == tgt]

    group_audit_rows = []
    for label, rows, idx, tgt in [
        ("525_U12_split", reg, 525, "U12"),
        ("1724_X1_split", ret673, 1724, "X1"),
        ("1123_U12_rs485", reg, 1123, "U12"),
        ("1123_U11_rs485", reg, 1123, "U11"),
        ("1401_U2_rs485", reg, 1401, "U2"),
        ("32_H3_header", reg, 32, "H3"),
        ("1714_U2_testen", ret673, 1714, "U2"),
        ("1715_URST_sup", ret673, 1715, "U_RST"),
    ]:
        for rec in subset_check(rows, idx, tgt):
            group_audit_rows.append({"case": label, "index": idx, **rec})
    save_csv(Y / "group-audit.csv", group_audit_rows)

    # Compute exact metrics & ALL 13 regression gates!
    m_all = {k: calc_metrics(reg, k) for k in all_keys}
    m_1401 = {k: calc_metrics(c1401, k) for k in all_keys}
    m_906 = {k: calc_metrics(p906, k) for k in all_keys}
    m_364 = {k: calc_metrics(ret364, k) for k in all_keys}
    m_526 = {k: calc_metrics(ret526, k) for k in all_keys}
    m_526_no1613 = {k: calc_metrics(no1613, k) for k in all_keys}
    m_673 = {k: calc_metrics(ret673, k) for k in all_keys}
    m_1901 = {k: calc_metrics(ret1901, k) for k in all_keys}
    m_2101 = {k: calc_metrics(ret2101, k) for k in all_keys}
    m_2202 = {k: calc_metrics(ret2202, k) for k in all_keys}

    my = m_all["y"]
    gates = {
        "g01_all6834_hit_ge_1310": my["hit"] >= 1310,
        "g02_all6834_full_ge_108": my["full"] >= 108,
        "g03_all6834_split_eq_0": len(my["split"]) == 0,
        "g04_all6834_conflict_eq_0": my["conflict"] == 0,
        "g05_c1401_hit_ge_127": m_1401["y"]["hit"] >= 127,
        "g06_p906_hit_ge_158": m_906["y"]["hit"] >= 158,
        "g07_ret364_hit_ge_69": m_364["y"]["hit"] >= 69,
        "g08_ret526_hit_ge_173": m_526["y"]["hit"] >= 173,
        "g09_ret526_full_ge_22": m_526["y"]["full"] >= 22,
        "g10_ret673_hit_ge_138": m_673["y"]["hit"] >= 138,
        "g11_ret673_macro_ge_t2t": m_673["y"]["macro"] >= m_673["t"]["macro"],
        "g12_ret673_full_ge_13": m_673["y"]["full"] >= 13,
        "g13_ret673_split_eq_0": len(m_673["y"]["split"]) == 0,
    }

    # Audit counts
    def cnt_st(rows, col):
        return dict(Counter(r[col] for r in rows))

    usb4_1421 = [
        sum(x["y"] == x["gold"] for x in reg if x["index"] == 1421 and x["target"] == "USB4" and x["gold"]),
        sum(1 for x in reg if x["index"] == 1421 and x["target"] == "USB4" and x["gold"]),
    ]
    coil_906 = [
        sum(x["y"] != x["gold"] and bool(x["y"]) for x in reg if x["index"] == 906 and x["target"].startswith("K")),
        sum(1 for x in reg if x["index"] == 906 and x["target"].startswith("K")),
    ]
    h3_32_wrong = sum(bool(x["y"]) and x["y"] != x["gold"] for x in reg if x["index"] == 32 and x["target"] == "H3")
    rs485_1123 = [
        {"target": x["target"], "gold": x["gold"], "x": x["x"], "y": x["y"], "ok": x["y"] == x["gold"] if x["y"] else None}
        for x in reg if x["index"] == 1123 and x["target"] in ("U11", "U12") and (x["gold"] == ["2", "3"] or x["y"] == ["2", "3"])
    ]

    summary = {
        "generated_at": now_iso,
        "pick": pick,
        "all_6834": m_all,
        "c1401_493": m_1401,
        "p906_855": m_906,
        "ret364": m_364,
        "ret526_with1613": m_526,
        "ret526_no1613": m_526_no1613,
        "ret673": m_673,
        "ret1901_26": m_1901,
        "ret2101_2": m_2101,
        "ret2202_2203_140": m_2202,
        "transitions": {
            "u_to_y": delta_id(reg, "u", "y"),
            "v_to_y": delta_id(reg, "v", "y"),
            "w_to_y": delta_id(reg, "w", "y"),
            "x_to_y": delta_id(reg, "x", "y"),
            "w_to_x": delta_id(reg, "w", "x"),
        },
        "fixed_recovery_sets_do_not_sum": {
            "lost426_y": cnt_st(lost426_rows, "status_y"),
            "orig17_y": cnt_st(o17_rows, "status_y"),
            "lost13_y": cnt_st(l13_rows, "status_y"),
            "partial59_y": cnt_st(p59_rows, "status_y"),
            "partial55_x_y": cnt_st(p55_rows, "status_y"),
        },
        "special_audits": {
            "rs485_1123": rs485_1123,
            "h3_32_wrong": h3_32_wrong,
            "usb4_1421": usb4_1421,
            "coil_906_wrong_of_total": coil_906,
            "all6834_splits": my["split"],
            "ret673_splits": m_673["y"]["split"],
            "ret526_splits": m_526["y"]["split"],
        },
        "gates_13": gates,
        "gates_passed": sum(gates.values()),
        "gates_total": len(gates),
        "all_13_gates_pass": all(gates.values()),
    }
    (Y / "regression-summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    (Y / "logic-paths.json").write_text(json.dumps({"trace_events": len(traces), "samples": traces[:80]}, indent=2, ensure_ascii=False), encoding="utf-8")
    (Y / "danger-audit.json").write_text(json.dumps({
        "all6834_conflicts": my["conflict"],
        "all6834_splits": my["split"],
        "ret673_splits": m_673["y"]["split"],
        "ret526_splits": m_526["y"]["split"],
        "h3_32_wrong": h3_32_wrong,
        "coil_906_wrong": coil_906[0],
        "usb4_1421_ok": usb4_1421[0] == usb4_1421[1],
    }, indent=2, ensure_ascii=False), encoding="utf-8")

    # Compact report printout
    print(f"=== Y09 REGRESSION SUMMARY (T2y pick={pick['config']}) ===")
    for label, md in [("all_6834", m_all), ("c1401", m_1401), ("p906", m_906), ("ret364", m_364), ("ret526", m_526), ("ret673", m_673), ("ret1901", m_1901), ("ret2101", m_2101), ("ret2202_3", m_2202)]:
        sy = md["y"]
        print(f"  {label:10s}: u={md['u']['hit']:4d} x={md['x']['hit']:4d} -> y={sy['hit']:4d}/{sy['n']:4d} (iss={sy['issued']:4d} prec={sy['precision']} fl={sy['full']:3d} sp={len(sy['split'])} cf={sy['conflict']} macro={sy['macro']})")
    print(f"  TRANS x->y: {summary['transitions']['x_to_y']} | u->y: {summary['transitions']['u_to_y']}")
    print(f"  FIXED SETS: {summary['fixed_recovery_sets_do_not_sum']}")
    print(f"  SPECIAL: rs485_1123={rs485_1123} | h3_32_wrong={h3_32_wrong} | usb4={usb4_1421} | coil906_wrong={coil_906}")
    print(f"  GATES: {summary['gates_passed']}/{summary['gates_total']} -> {gates}")


if __name__ == "__main__":
    main()

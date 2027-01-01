"""R21 T2w W05: Full Separate Historical Regression & Exact Recovery Audits (r21w_eval.py).

Replays STRICTLY SEPARATELY with frozen models & OOF-selected R21-T2w config:
  1. all_6834 (1..1424)
  2. c1401_493 subset
  3. p906_855 single
  4. ret364 (1501..1532)
  5. ret526 (1601..1631, with & without 1613)
  6. ret673 (1701..1725)
  7. ret1901_26 (newly retired V09 blind batch!)

Writes exact recovery CSVs:
  - lost426-recovery.csv
  - orig17-recovery.csv
  - partial59-recovery.csv
  - lost13-recovery.csv
  - regression-summary.json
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
from r21o_eval import tr, read, b, r
import r21n_model as n
import r21u_model as umodel
import r21v_gnn as vgnn
import r21v_train as vtrain
from r21u_topology import build_non_target_index
import r21w_policy as wpolicy
from r21w_groups import groups as wgroups

CACHE = Path(".cache")
V = CACHE / "r21v"
U = CACHE / "r21u"
W = CACHE / "r21w"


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
    pick = read(W / "cv.json")["pick"]
    gnn_ckpt = torch.load(V / "gnn-bundle.pt", map_location="cpu")
    return mb_v, mb_u, pick, gnn_ckpt


def predict_w(ts, sy, mb_v, mb_u, pick, gnn_ckpt):
    items = [dict(t, truth=[], origin=[e for e in t["origin"] if e.rsplit(".", 1)[0] != t["target"]]) for t in ts]
    net_idx = build_non_target_index(ts)
    g_strict = n.group_map_strict(sy)
    g_w = wgroups(sy, enable_rs485_rede=pick["enable_rs485_rede"], enable_usb_shield_gnd=pick["enable_usb_shield_gnd"])
    ctx_w = wpolicy.prepare_context(
        items, sy, use_topo=True, use_contract=True,
        enable_rs485_rede=pick["enable_rs485_rede"],
        enable_usb_shield_gnd=pick["enable_usb_shield_gnd"],
        net_idx=net_idx, gm=g_w,
    )

    zk = np.array(tr.compute_base_t2k_scores(items), dtype=float)
    zl = np.array(r.logits(read(CACHE / "r21l/models.json"), items, tr.l.features), dtype=float)
    zn = np.array(n.score_n(items, g_strict, mb_v["n_models"]), dtype=float)
    zu = np.array(umodel.score(items, g_w, mb_u["u_models"], syms=sy, net_idx=net_idx, use_topo=True), dtype=float) if pick["w"].get("u", 0) > 0 else np.zeros_like(zn)
    zv = vtrain.score_v_feat(items, g_w, mb_v["v_models"], sy, net_idx) if pick["w"].get("v", 0) > 0 else np.zeros_like(zn)
    zg = vgnn.score_gnn_ensemble(items, gnn_ckpt["bundles"], sy, net_idx)
    zg_std = (zg - gnn_ckpt["zg_mean"]) / max(gnn_ckpt["zg_std"], 1e-6) * max(gnn_ckpt["zv_std"], 1e-6)

    pw = pick["w"]
    z = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw.get("u", 0.0) * zu + pw.get("v", 0.0) * zv + pw.get("g", 0.0) * zg_std

    p_w = wpolicy.infer(
        items, sy, z, temp=pick["temp"], margin=0.0,
        decoder=pick["decoder"], tau=pick["tau"], beta=pick["beta"],
        tau_min=pick["tau_min"], margin_min=pick["margin_min"],
        utility_mode=pick["utility_mode"],
        enable_rs485_rede=pick["enable_rs485_rede"],
        enable_usb_shield_gnd=pick["enable_usb_shield_gnd"],
        ctx=ctx_w,
    )
    return [sorted(p or []) for p in p_w], items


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
    from r21o_eval import sig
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
        pw_list, items = predict_w(ts, sy, mb_v, mb_u, pick, gnn_ckpt)
        orig = [t for t in clist if t["index"] == i]
        for j, (t, it) in enumerate(zip(orig, items, strict=True)):
            assert (it["target"], it["pcb"]) == (t["target"], t["pcb"])
            t["w"] = pw_list[j]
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
    cols_v = ("rules", "m", "t2n_strict", "r", "s", "t", "u", "gnn", "v")
    cols_1901 = ("rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v")
    all_keys = ("rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w")

    reg = replay(V / "v08-regression-6834.csv", 1, range(1, 1425), cols_v, mb_v, mb_u, pick, gnn_ckpt)
    ret364 = replay(V / "v08-retired-364.csv", 1501, range(1501, 1533), cols_v, mb_v, mb_u, pick, gnn_ckpt)
    ret526 = replay(V / "v08-retired-526.csv", 1601, range(1601, 1632), cols_v, mb_v, mb_u, pick, gnn_ckpt)
    ret673 = replay(V / "v08-retired-673.csv", 1701, range(1701, 1726), cols_v, mb_v, mb_u, pick, gnn_ckpt)
    ret1901 = replay(V / "v09-blind-cases.csv", 1901, range(1901, 1907), cols_1901, mb_v, mb_u, pick, gnn_ckpt)

    save_csv(W / "w05-regression-6834.csv", reg)
    save_csv(W / "w05-retired-364.csv", ret364)
    save_csv(W / "w05-retired-526.csv", ret526)
    save_csv(W / "w05-retired-673.csv", ret673)
    save_csv(W / "w05-retired-1901.csv", ret1901)

    c1401 = [x for x in reg if 1401 <= x["index"] <= 1424]
    p906 = [x for x in reg if x["index"] == 906]
    no1613 = [x for x in ret526 if x["index"] != 1613]

    # Exact recovery audits requested by user!
    # 1. lost426 recovery (tasks where u==gold and v!=gold)
    lost426_rows = []
    for x in reg:
        if x["u"] == x["gold"] and x["v"] != x["gold"]:
            st_w = "recovered_hit" if x["w"] == x["gold"] else ("abstain" if not x["w"] else "wrong")
            lost426_rows.append({"index": x["index"], "target": x["target"], "gold": x["gold"], "v": x["v"], "w": x["w"], "status_w": st_w})
    save_csv(W / "lost426-recovery.csv", lost426_rows)
    lost426_cnt = dict(Counter(r["status_w"] for r in lost426_rows))

    # 2. orig17 recovery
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

    o17_rows = []
    for x in reg:
        k = (x["index"], x["pcb"], x["target"], tuple(sorted(x["gold"])))
        if k in o17_keys:
            o17_rows.append({"index": x["index"], "target": x["target"], "gold": x["gold"], "u": x["u"], "v": x["v"], "w": x["w"], "status_u": st_of(x, "u"), "status_v": st_of(x, "v"), "status_w": st_of(x, "w")})
    save_csv(W / "orig17-recovery.csv", o17_rows)

    # 3. partial59 recovery (tasks where len(gold)>1 and v and set(v)<set(gold))
    p59_rows = []
    for x in reg:
        g, v = set(x["gold"]), set(x["v"])
        if len(g) > 1 and v and v < g:
            p59_rows.append({"index": x["index"], "target": x["target"], "gold": x["gold"], "v": x["v"], "w": x["w"], "status_w": st_of(x, "w")})
    save_csv(W / "partial59-recovery.csv", p59_rows)

    # 4. lost13 recovery
    lost13 = read(CACHE / "r21n-recheck/lost13.json")
    rmap = {(x["index"], x["pcb"], x["target"], tuple(sorted(x["origin"]))): x for x in reg}
    l13_rows = []
    for t in lost13:
        k = (int(t["index"]), t["pcb"], t["target"], tuple(sorted(t["origin"])))
        rr = rmap[k]
        wp = rr["w"]
        st = "hit" if wp == rr["gold"] else ("wrong" if wp else "abstain")
        l13_rows.append({"index": k[0], "target": k[2], "gold": rr["gold"], "u": rr["u"], "v": rr["v"], "w": wp, "status_w": st})
    save_csv(W / "lost13-recovery.csv", l13_rows)

    usb4_rows = [x for x in reg if x["index"] == 1421 and x["target"] == "USB4"]
    usb4_w = sum(x["w"] == x["gold"] for x in usb4_rows)
    coil_rows = [x for x in p906 if x["target"].startswith("K") and x["gold"] in (["1"], ["10"])]
    coil_w = sum(x["w"] == x["gold"] for x in coil_rows)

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
        "deltas_w_vs_u": {
            "all_6834": delta_id(reg, "u", "w"),
            "c1401_493": delta_id(c1401, "u", "w"),
            "ret364": delta_id(ret364, "u", "w"),
            "ret526": delta_id(ret526, "u", "w"),
            "ret673": delta_id(ret673, "u", "w"),
            "ret1901_26": delta_id(ret1901, "u", "w"),
        },
        "deltas_w_vs_v": {
            "all_6834": delta_id(reg, "v", "w"),
            "c1401_493": delta_id(c1401, "v", "w"),
            "ret364": delta_id(ret364, "v", "w"),
            "ret526": delta_id(ret526, "v", "w"),
            "ret673": delta_id(ret673, "v", "w"),
            "ret1901_26": delta_id(ret1901, "v", "w"),
        },
        "recovery_audits": {
            "lost426_w_status": lost426_cnt,
            "lost426_total": len(lost426_rows),
            "orig17_w_status": dict(Counter(r["status_w"] for r in o17_rows)),
            "orig17_total": len(o17_rows),
            "partial59_w_status": dict(Counter(r["status_w"] for r in p59_rows)),
            "partial59_total": len(p59_rows),
            "lost13_w_status": dict(Counter(r["status_w"] for r in l13_rows)),
            "usb4_1421_w": [usb4_w, len(usb4_rows)],
            "coil_906_w": [coil_w, len(coil_rows)],
        },
        "gates": {
            "all_6834_hit_ge_1310": calc_metrics(reg, "w")["hit"] >= 1310,
            "all_6834_multi_ge_108": calc_metrics(reg, "w")["full"] >= 108,
            "all_6834_split_0": len(calc_metrics(reg, "w")["split"]) == 0,
            "all_6834_conflict_0": calc_metrics(reg, "w")["conflict"] == 0,
            "c1401_ge_127": calc_metrics(c1401, "w")["hit"] >= 127,
            "p906_ge_158": calc_metrics(p906, "w")["hit"] >= 158,
            "ret364_ge_69": calc_metrics(ret364, "w")["hit"] >= 69,
            "ret526_ge_173": calc_metrics(ret526, "w")["hit"] >= 173,
            "ret526_multi_ge_22": calc_metrics(ret526, "w")["full"] >= 22,
            "ret673_ge_138": calc_metrics(ret673, "w")["hit"] >= 138,
            "ret673_macro_ge_t2t": calc_metrics(ret673, "w")["macro"] >= calc_metrics(ret673, "t")["macro"],
            "ret673_multi_ge_13": calc_metrics(ret673, "w")["full"] >= 13,
            "ret673_split_0": len(calc_metrics(ret673, "w")["split"]) == 0,
        },
    }
    (W / "regression-summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    for name in ("all_6834", "c1401_493", "p906_855", "ret364", "ret526_with1613", "ret673", "ret1901_26"):
        u = summary[name]["u"]
        v = summary[name]["v"]
        w = summary[name]["w"]
        print(f"{name:16s} | u={u['hit']:4d} | v={v['hit']:4d}(prec={v['precision']:.3f}) | w={w['hit']:4d}(iss={w['issued']:4d},prec={w['precision']:.3f},fl={w['full']:3d},sp={len(w['split'])},cf={w['conflict']},macro={w['macro']:.4f})")
    print("RECOVERY:", summary["recovery_audits"])
    print("GATES:", summary["gates"])


if __name__ == "__main__":
    main()

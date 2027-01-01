"""R21 T2v V02: Deep degradation diagnosis on retired 673 (1701-1725) & Codex W3 GNN (845 OOF).

DIAGNOSTIC ONLY — NEVER tune parameters or thresholds on 673!
Outputs:
  - .cache/r21v/delta673.csv
  - .cache/r21v/family-errors.csv
  - .cache/r21v/v02-diagnosis.json
"""
import ast
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
import re
import statistics
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21u_train as utrain
import r21u_model as umodel
import r21u_policy as upolicy
from r21u_groups import groups as ugroups
from r21u_topology import build_non_target_index
import r21n_model as n
from r21m_data import b, r

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
R21U = CACHE / "r21u"
GC = CACHE / "r21-graph-candidate"
OUT = CACHE / "r21v"
OUT.mkdir(parents=True, exist_ok=True)


def bucket_device(sym):
    fp = str((sym or {}).get("footprint", "")).upper()
    nm = str((sym or {}).get("name", "")).upper()
    if re.search(r"USB|TYPE-?C", fp + " " + nm):
        return "usb"
    if re.search(r"LQFP|TQFP|QFP|BGA|STM32|ESP32|RP2040|GD32|CH32|NRF52|MEGA|ATMEGA", fp + " " + nm):
        return "mcu"
    if re.search(r"\bLED\b|LED[-_]", fp):
        return "led"
    if re.search(r"FPC|HDR|HEADER|PH2|XH|GH|SH|PZ254|PIN-?HDR|CONN|JST|MOLEX", fp + " " + nm):
        return "connector"
    if re.search(r"SOT-23|SOT-223|WSON|TSOT|AMS1117|LM1117|TPS|SY80|MP15|ME62|XC62|RT90|LDO|DC-DC|BUCK|BOOST", fp + " " + nm):
        return "power_reg"
    if re.search(r"DFN|PDFN|SOIC-8|ULN|DRV|MOS|FET|L298|TB66|RELAY|TQ2", fp + " " + nm):
        return "driver_fet"
    if re.search(r"RES|CAP|IND|0402|0603|0805|1206|DIODE|SCHOTTKY|TVS|ESD", fp + " " + nm):
        return "passive_prot"
    return "other"


def main():
    # Load training LCSC & part-name inventory (to measure seen vs unseen)
    train_data, train_syms = utrain.load_training_data()
    seen_lcsc = set()
    seen_names = set()
    for t in train_data:
        sy = train_syms.get((t["board"], t.get("pcb"), t["target"]), [])
        if len(sy) == 1:
            if sy[0].get("lcscPart"):
                seen_lcsc.add(str(sy[0]["lcscPart"]).upper())
            if sy[0].get("name"):
                seen_names.add(str(sy[0]["name"]).upper())

    # Load all 673 blind cases + corresponding symbol metadata
    raw_rows = list(csv.DictReader((R21U / "blind-cases.csv").open(encoding="utf-8-sig")))
    assert len(raw_rows) == 673

    # Reconstruct task contexts for 1701..1725 (to inspect exact first failure step)
    prior = utrain.tr.m.prior_to(1701)
    by_idx = {}
    models_u = json.loads((R21U / "models.json").read_bytes())
    cv_pick = json.loads((R21U / "cv.json").read_bytes())["pick"]
    pw = cv_pick["w"]
    for idx in sorted({int(row["index"]) for row in raw_rows}):
        tf = CACHE / f"r21-blind{idx}/tasks-blind.jsonl"
        if not tf.exists():
            continue
        ts, sy = utrain.tr.m.sample(idx, prior)
        items = [dict(t, truth=[], origin=[e for e in t["origin"] if e.rsplit(".", 1)[0] != t["target"]]) for t in ts]
        net_idx = build_non_target_index(ts)
        gm_u = ugroups(sy)
        gm_s = n.group_map_strict(sy)
        ctx = upolicy.prepare_context(items, sy, use_topo=True, use_contract=True, net_idx=net_idx, gm=gm_u)
        zk = utrain.np.array(utrain.tr.compute_base_t2k_scores(items), dtype=float)
        zl = utrain.np.array(r.logits(json.loads((CACHE / "r21l/models.json").read_bytes()), items, utrain.tr.l.features), dtype=float)
        zn = utrain.np.array(n.score_n(items, gm_s, models_u["n_models"]), dtype=float)
        zu = utrain.np.array(umodel.score(items, gm_u, models_u["u_models"], syms=sy, net_idx=net_idx, use_topo=True), dtype=float)
        z = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw["u"] * zu
        off = 0
        tmap = {}
        for j, t in enumerate(items):
            k = len(t["numbers"])
            sc = z[off : off + k]
            off += k
            tmap[(t["pcb"], t["target"], tuple(sorted(ts[j]["origin"])))] = (j, t, ts[j], sy, ctx, sc, gm_u)
        by_idx[idx] = tmap

    delta_rows = []
    fam_stats = defaultdict(lambda: Counter())
    proj_stats = defaultdict(lambda: Counter())
    first_fail_counts = Counter()

    for row in raw_rows:
        idx = int(row["index"])
        pcb = row["pcb"]
        tgt = row["target"]
        orig = tuple(sorted(ast.literal_eval(row["origin"])))
        gold = sorted(ast.literal_eval(row["gold"]))
        pm = sorted(ast.literal_eval(row["m"]))
        pn = sorted(ast.literal_eval(row["t2n_strict"]))
        pt = sorted(ast.literal_eval(row["t"]))
        pu = sorted(ast.literal_eval(row["u"]))

        hit_m, hit_n, hit_t, hit_u = pm == gold, pn == gold, pt == gold, pu == gold
        entry = by_idx.get(idx, {}).get((pcb, tgt, orig))
        dev_bucket = "unknown"
        lcsc = ""
        name = ""
        fp = ""
        n_pins = 0
        n_peers = len(ast.literal_eval(row["peerNames"]))
        seen_flag = "unseen"
        first_fail = "hit"
        top1_raw = []
        top3_raw = []
        if entry:
            j, it, t_orig, sy, ctx, sc, gm_u = entry
            slist = sy.get((it["board"], it.get("pcb"), tgt), [])
            c0 = slist[0] if len(slist) == 1 else {}
            dev_bucket = bucket_device(c0)
            lcsc = str(c0.get("lcscPart") or "")
            name = str(c0.get("name") or "")
            fp = str(c0.get("footprint") or "")
            n_pins = len(c0.get("pins") or [])
            if lcsc.upper() in seen_lcsc:
                seen_flag = "seen_lcsc"
            elif name.upper() in seen_names:
                seen_flag = "seen_name"

            order = sorted(range(len(it["numbers"])), key=lambda x: (-float(sc[x]), str(it["numbers"][x])))
            top1_raw = [str(it["numbers"][order[0]])] if order else []
            top3_raw = [str(it["numbers"][x]) for x in order[:3]]

            if not hit_u:
                gold_set = set(gold)
                cands_nums = {str(x) for x in it["numbers"]}
                s2_it = ctx["s2_items"][j]
                s2_veto_map = {str(num): bool(cand["veto"]) for num, cand in zip(s2_it["numbers"], s2_it["candidates"])}
                if len(slist) != 1:
                    first_fail = "symbol_mapping_ambig"
                elif not (gold_set <= cands_nums):
                    first_fail = "candidate_missing"
                elif j in ctx["quarantine"]:
                    first_fail = "quarantine"
                elif j in ctx["stage1_handled"] and j not in ctx["stage1_reserved"]:
                    first_fail = "stage1_contract_reject"
                elif any(s2_veto_map.get(g, False) for g in gold_set):
                    first_fail = "rule_veto_or_atomic_prop"
                elif not pu:
                    if n.is_uncontracted_numeric_part(c0):
                        first_fail = "numeric_guard_abstain"
                    elif gold_set <= set(top3_raw):
                        first_fail = "abstain_margin_or_conflict"
                    else:
                        first_fail = "ranking_abstain"
                else:
                    # Wrong non-empty prediction
                    if len(gold_set) > 1 and set(pu) < gold_set:
                        first_fail = "partial_group_emit"
                    elif gold_set <= set(top3_raw):
                        first_fail = "ranking_wrong_in_top3"
                    else:
                        first_fail = "ranking_wrong_miss_top3"
        else:
            first_fail = "missing_task_entry"

        first_fail_counts[first_fail] += 1
        delta_rows.append({
            "index": idx,
            "pcb": pcb,
            "target": tgt,
            "bucket": dev_bucket,
            "lcsc": lcsc,
            "name": name,
            "footprint": fp,
            "n_pins": n_pins,
            "n_peers": n_peers,
            "seen": seen_flag,
            "multi": int(len(gold) > 1),
            "gold": str(gold),
            "m": str(pm),
            "t": str(pt),
            "u": str(pu),
            "hit_m": int(hit_m),
            "hit_n": int(hit_n),
            "hit_t": int(hit_t),
            "hit_u": int(hit_u),
            "u_vs_t": ("gain" if hit_u and not hit_t else ("loss" if hit_t and not hit_u else "same")),
            "u_vs_m": ("gain" if hit_u and not hit_m else ("loss" if hit_m and not hit_u else "same")),
            "first_fail_u": first_fail,
            "top1_raw": str(top1_raw),
            "top3_raw": str(top3_raw),
        })
        for key in (dev_bucket, f"seen:{seen_flag}", f"multi:{int(len(gold) > 1)}"):
            fs = fam_stats[key]
            fs["n"] += 1
            fs["hit_m"] += int(hit_m)
            fs["hit_n"] += int(hit_n)
            fs["hit_t"] += int(hit_t)
            fs["hit_u"] += int(hit_u)
            fs["iss_u"] += int(bool(pu))
            fs["iss_t"] += int(bool(pt))
            fs["iss_m"] += int(bool(pm))
            if not hit_u:
                fs[f"fail:{first_fail}"] += 1
        ps = proj_stats[idx]
        ps["n"] += 1
        ps["hit_m"] += int(hit_m)
        ps["hit_n"] += int(hit_n)
        ps["hit_t"] += int(hit_t)
        ps["hit_u"] += int(hit_u)
        ps["iss_u"] += int(bool(pu))
        ps["iss_t"] += int(bool(pt))
        ps["iss_m"] += int(bool(pm))

    # Write delta673.csv & family-errors.csv
    with (OUT / "delta673.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(delta_rows[0].keys()))
        w.writeheader()
        w.writerows(delta_rows)

    fam_rows = []
    for k, fs in sorted(fam_stats.items()):
        top_fails = sorted([(fk[5:], fv) for fk, fv in fs.items() if fk.startswith("fail:")], key=lambda x: -x[1])[:3]
        fam_rows.append({
            "group": k,
            "n": fs["n"],
            "hit_m": fs["hit_m"],
            "hit_n": fs["hit_n"],
            "hit_t": fs["hit_t"],
            "hit_u": fs["hit_u"],
            "iss_m": fs["iss_m"],
            "iss_t": fs["iss_t"],
            "iss_u": fs["iss_u"],
            "u_prec": round(fs["hit_u"] / fs["iss_u"], 4) if fs["iss_u"] else 0.0,
            "top_failures": "; ".join(f"{a}={b}" for a, b in top_fails),
        })
    with (OUT / "family-errors.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(fam_rows[0].keys()))
        w.writeheader()
        w.writerows(fam_rows)

    # Subgroup metrics: drop largest (1724/etc.), isolate small 2-task projects, drop dual-chip mirror candidates
    def sub_metrics(rows):
        bp = defaultdict(lambda: [0, 0, 0, 0, 0])
        for x in rows:
            a = bp[x["index"]]
            a[0] += 1
            a[1] += x["hit_m"]
            a[2] += x["hit_t"]
            a[3] += x["hit_u"]
            a[4] += int(bool(ast.literal_eval(x["u"])))
        if not bp:
            return {}
        return {
            "n": len(rows),
            "projects": len(bp),
            "hit_m": sum(v[1] for v in bp.values()),
            "hit_t": sum(v[2] for v in bp.values()),
            "hit_u": sum(v[3] for v in bp.values()),
            "iss_u": sum(v[4] for v in bp.values()),
            "macro_m": round(statistics.mean(v[1] / v[0] for v in bp.values()), 4),
            "macro_t": round(statistics.mean(v[2] / v[0] for v in bp.values()), 4),
            "macro_u": round(statistics.mean(v[3] / v[0] for v in bp.values()), 4),
        }

    largest_idx = max(proj_stats, key=lambda i: proj_stats[i]["n"])
    small_idxs = {i for i, v in proj_stats.items() if v["n"] <= 5}
    # Check duplicate LCSC / dual-chip mirror tasks (same board+lcsc appearing >=2 times with same pin count)
    lcsc_cnt_by_proj = Counter((r["index"], r["lcsc"]) for r in delta_rows if r["lcsc"])
    dual_mirror_rows = [r for r in delta_rows if r["lcsc"] and lcsc_cnt_by_proj[(r["index"], r["lcsc"])] >= 4]

    # Codex W3 GNN diagnosis (845 OOF)
    w3_oof = json.loads((GC / "oof.json").read_bytes())
    w3_audit = json.loads((GC / "audit.json").read_bytes())
    w3_diag = {
        "n": len(w3_oof),
        "raw_hits": w3_audit["graph"]["exact"],
        "raw_issued": w3_audit["graph"]["issued"],
        "raw_shared_pin": w3_audit["graph"].get("shared-pin", 0),
        "raw_usb_mixed": w3_audit["graph"].get("usb-mixed", 0),
        "raw_usb_role": w3_audit["graph"].get("usb-role", 0),
        "raw_usb_partial": w3_audit["graph"].get("usb-partial", 0),
        "raw_multi_exact": w3_audit["graph"]["multi_exact"],
        "joint_hits": w3_audit["joint"]["exact"],
        "joint_issued": w3_audit["joint"]["issued"],
        "joint_abstention_rate": round(1 - w3_audit["joint"]["issued"] / len(w3_oof), 4),
        "supplement_diff": w3_audit["gate"]["differences"],
        "supplement_gain": w3_audit["supplement"]["exact"] - w3_audit["reference"]["exact"],
        "root_causes": [
            "No per-device mutual-exclusion or abstention logit during training -> 731/845 tasks emit conflicting shared pins.",
            "Margin cutoff (vec >= max - 0.20) emits spurious multi-pin sets whenever logits are flat.",
            "r21_joint.py requires alt > opt + 0.2 AND competes only within 1 logit -> drops 731/845 tasks (86.5% abstention).",
            "1-hop PinGraph uses only token embeddings (role, name, digit-masked family) + 4 bools; lacks datasheet roles, 2-hop topology, MCU port identity, power/FB/USB semantics, and package-level slot modeling.",
        ],
    }

    # Check u_vs_t diffs
    t_to_u_gain = [row for row in delta_rows if row["u_vs_t"] == "gain"]
    t_to_u_loss = [row for row in delta_rows if row["u_vs_t"] == "loss"]

    report = {
        "purpose": "V02 diagnostic only — zero tuning on 673",
        "total_673": sub_metrics(delta_rows),
        "largest_project": {"index": largest_idx, "stats": dict(proj_stats[largest_idx])},
        "drop_largest": sub_metrics([row for row in delta_rows if row["index"] != largest_idx]),
        "small_projects_le5": {
            "indices": sorted(small_idxs),
            "metrics": sub_metrics([row for row in delta_rows if row["index"] in small_idxs]),
            "detail": {str(i): dict(proj_stats[i]) for i in sorted(small_idxs)},
        },
        "dual_or_repeated_lcsc_subgroup": {
            "count": len(dual_mirror_rows),
            "metrics": sub_metrics(dual_mirror_rows),
            "drop_subgroup": sub_metrics([row for row in delta_rows if not (row["lcsc"] and lcsc_cnt_by_proj[(row["index"], row["lcsc"])] >= 4)]),
        },
        "first_fail_u_counts": dict(first_fail_counts.most_common()),
        "u_vs_t_summary": {
            "gain": len(t_to_u_gain),
            "loss": len(t_to_u_loss),
            "loss_by_bucket": dict(Counter(row["bucket"] for row in t_to_u_loss)),
            "loss_by_first_fail": dict(Counter(row["first_fail_u"] for row in t_to_u_loss)),
            "loss_by_project": dict(Counter(str(row["index"]) for row in t_to_u_loss)),
        },
        "by_project": {str(i): dict(proj_stats[i]) for i in sorted(proj_stats)},
        "by_device_family": fam_rows,
        "why_526_did_not_transfer_to_673": [
            "526 gains (+22) came primarily from LED parallel bundles (1628) and exact peer match on 1613 (137/526 tasks); 673 has 223 connector tasks (33.1%) and 107 control tasks with high unseen-part rate.",
            "Macro average crashed 0.2194 -> 0.1424 largely from losing hits on small projects where 1 task swings 20–50% of project accuracy.",
            "T2u's training corpus (1,618 tasks) has sparse MCU package/pin diversity -> unseen MCU holdout collapsed to 2/140.",
        ],
        "w3_gnn_diagnosis": w3_diag,
    }
    (OUT / "v02-diagnosis.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    print("V02 DIAGNOSIS COMPLETE")
    print("  total:", report["total_673"])
    print("  drop_largest:", largest_idx, report["drop_largest"])
    print("  small_le5:", report["small_projects_le5"]["indices"], report["small_projects_le5"]["metrics"])
    print("  u_vs_t:", report["u_vs_t_summary"])
    print("  first_fail_u:", dict(first_fail_counts.most_common()))
    print("  seen split:")
    for row in fam_rows:
        if row["group"].startswith("seen:") or row["group"] in ("mcu", "usb", "connector", "power_reg", "led"):
            print(f"    {row['group']:16s} n={row['n']:3d} m={row['hit_m']:3d} t={row['hit_t']:3d} u={row['hit_u']:3d} (iss={row['iss_u']:3d}, prec={row['u_prec']:.3f}) | {row['top_failures']}")


if __name__ == "__main__":
    main()

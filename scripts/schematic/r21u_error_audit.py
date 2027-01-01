"""R21 T2u read-only error dissection (U02, U03, U04, U05, U07) — r21u_error_audit.py.

STRICTLY READ-ONLY OFFLINE AUDIT. NEVER imported by training or inference.
Produces:
  - .cache/r21u/original17.csv
  - .cache/r21u/partial79.csv
  - .cache/r21u/wrong94.csv
  - .cache/r21u/retired526-delta.csv
  - .cache/r21u/per-family.csv
  - .cache/r21u/audit-summary.json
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
from r21o_eval import tr, b, sig
from r21t_groups import groups as tgroups
from r21t_topology import build_non_target_index, is_usb_connector, norm, trace_upstream_roles

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
OUT = CACHE / "r21u"
OUT.mkdir(parents=True, exist_ok=True)
HANDOFF = CACHE / "r21u-handoff"
R21T = CACHE / "r21t"


def save_csv(path, rows):
    if not rows:
        return
    keys = list(rows[0].keys())
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        w.writerows(rows)


def load_symbols_for_projects(proj_indices):
    """Load exact raw tasks & symbol dicts for a set of project indices."""
    sy_map = {}   # (index, pcb, target) -> sym dict
    raw_tasks_by_key = {}  # (index, pcb, target, tuple(sorted(origin))) -> raw task
    gm_map = {}   # (index, pcb, target) -> atomic group dict
    net_idx_by_proj = {}
    proj_set = set(proj_indices)
    max_idx = max(proj_set) if proj_set else 0
    # Use r21m prior_to(1) and advance
    before = tr.m.prior_to(1)
    all_idx = sorted({
        int(p.name.replace("r21-blind", ""))
        for p in CACHE.glob("r21-blind*")
        if p.is_dir() and p.name.replace("r21-blind", "").isdigit()
    })
    for i in all_idx:
        if i > max_idx:
            break
        bf = CACHE / f"r21-blind{i}/blind.jsonl"
        if i not in proj_set:
            if bf.exists():
                before.update(map(sig, b.g.rows(bf)))
            continue
        tf = CACHE / f"r21-blind{i}/tasks-blind.jsonl"
        if not tf.exists() or not tf.read_text(encoding="utf-8").strip():
            continue
        ts, sy = tr.m.sample(i, before)
        gm = tgroups(sy)
        net_idx_by_proj[i] = (sy, build_non_target_index(ts))
        for t in ts:
            scope = (t["board"], t.get("pcb"), t["target"])
            sy_list = sy.get(scope, [])
            if len(sy_list) == 1:
                sy_map[(i, t.get("pcb"), t["target"])] = sy_list[0]
            gm_map[(i, t.get("pcb"), t["target"])] = gm.get(scope, {})
            k = (i, t.get("pcb"), t["target"], tuple(sorted(t.get("origin") or [])))
            raw_tasks_by_key[k] = t
    return sy_map, raw_tasks_by_key, gm_map, net_idx_by_proj


def categorize_partial(row, sym, gdict, siblings):
    """Classify a partial multi-pin prediction (non-empty strict subset of gold)."""
    if not sym:
        return "missing_symbol"
    fp = str(sym.get("footprint", "")).upper()
    name = str(sym.get("name", "")).upper()
    gold = set(row["gold"])
    pred = set(row["t"])
    missing = gold - pred
    pin_names = {str(p["number"]): norm(p.get("name", "")) for p in (sym.get("pins") or [])}
    gold_names = [pin_names.get(p, "") for p in sorted(gold)]
    miss_names = [pin_names.get(p, "") for p in sorted(missing)]
    # Check if already grouped in tgroups
    for gname, gpins in gdict.items():
        if gold <= set(gpins):
            return f"in_group_but_partial:{gname}"
    if any(re.fullmatch(r"(?:[ADP]?GND|VSS|AGND|DGND|PGND)[0-9]*", x) for x in gold_names):
        if any(re.search(r"\d$", x) for x in gold_names if x):
            return "numbered_power_return"
        return "identical_return_gnd"
    if any(re.fullmatch(r"(?:VCC|VDD|VIN|VOUT|VBUS|VBAT|VS|AVDD|DVDD|AVSS|DVSS)[A-Z0-9]*", x) for x in gold_names):
        if any(re.search(r"\d$", x) for x in gold_names if x):
            return "numbered_power_return"
        return "identical_power_rail"
    if re.search(r"CRYSTAL|OSC|XTAL|HC-?49|SMD-?3225|SMD-?2520|SMD-?5032|4P", fp) or ("X" == row["target"][:1] or "Y" == row["target"][:1]):
        return "crystal_4pin_or_osc"
    if is_usb_connector(sym):
        return "usb_diff_or_power"
    if any(x in ("DP", "DN", "D+", "D-", "DP1", "DP2", "DN1", "DN2", "S", "D", "G") for x in gold_names):
        if {"S", "D"} & set(gold_names):
            return "mosfet_parallel_sd"
        return "diff_pair_parallel"
    if any(x in ("EP", "EPAD", "TAB", "PAD", "MP", "SHLD", "SHIELD", "EH", "MH") for x in gold_names):
        return "thermal_or_shield_pad"
    if re.search(r"SW|LX|COM|COIL|OUT|SH\d|PHASE", " ".join(gold_names)):
        return "power_stage_parallel_pins"
    if re.search(r"CONN|HDR|HEADER|PH\d|XH|GH|FPC|JST|PIN|USB|TYPE-?C|DC-?005|RJ45", fp):
        return "connector_parallel"
    if re.search(r"MOS|NMOS|PMOS|DFN|SOP-?8|SOIC-?8|SOT-?23|TO-?252|QFN", fp) and len(sym.get("pins") or []) <= 9:
        if any(x in ("1", "2", "3", "4", "5", "6", "7", "8", "9") for x in gold_names):
            return "mosfet_or_small_ic_numeric"
    if any(x.isdigit() for x in gold_names):
        return "numeric_pin_names"
    if any(x in ("EN", "CE", "RE", "DE", "OE", "SEL", "CFG", "ADDR", "A0", "A1", "A2") for x in miss_names):
        return "control_or_strap"
    return "other_parallel_ic"


def categorize_wrong(row, sym, siblings):
    """Classify a wrong multi-pin prediction."""
    gold = set(row["gold"])
    pred = set(row["t"])
    if not sym:
        return "missing_symbol"
    pin_names = {str(p["number"]): norm(p.get("name", "")) for p in (sym.get("pins") or [])}
    g_names = {pin_names.get(p, "") for p in gold}
    p_names = {pin_names.get(p, "") for p in pred}
    # Check exact swap with a sibling task on the same device
    sib_golds = [set(s["gold"]) for s in siblings if set(s["gold"]) != gold]
    exact_swap = any(pred == sg for sg in sib_golds)
    overlap_swap = any(bool(pred & sg) for sg in sib_golds)
    if gold < pred:
        return "superset"
    if gold & pred and not (gold < pred) and not (pred < gold):
        return "mixed_overlap"
    if exact_swap:
        if ({"D"} <= g_names and {"S"} <= p_names) or ({"S"} <= g_names and {"D"} <= p_names) or (gold in ({"1","2","3"}, {"5","6","7","8"}, {"5","6","7","8","9"}) and pred in ({"1","2","3"}, {"5","6","7","8"}, {"5","6","7","8","9"})):
            return "mosfet_sd_swap"
        if any("DP" in x for x in g_names) and any("DN" in x for x in p_names) or any("DN" in x for x in g_names) and any("DP" in x for x in p_names):
            return "polarity_swap_dp_dn"
        return "exact_sibling_swap"
    if overlap_swap:
        g_pwr = any(re.fullmatch(r"(?:[ADP]?GND|VSS|VCC\d*|VDD[A-Z0-9]*|VIN|VOUT|VBUS)", x) for x in g_names)
        p_pwr = any(re.fullmatch(r"(?:[ADP]?GND|VSS|VCC\d*|VDD[A-Z0-9]*|VIN|VOUT|VBUS)", x) for x in p_names)
        if g_pwr != p_pwr:
            return "cross_domain_or_pwr_sig"
        return "sibling_overlap_swap"
    return "unrelated_wrong_pins"


def main():
    # Load regression.csv (6,834)
    reg_all = []
    by_dev_reg = defaultdict(list)
    by_key_reg = {}
    for row in csv.DictReader((R21T / "regression.csv").open(encoding="utf-8-sig")):
        d = {
            "index": int(row["index"]),
            "pcb": row["pcb"],
            "target": row["target"],
            "origin": ast.literal_eval(row["origin"]),
            "gold": ast.literal_eval(row["gold"]),
            "m": ast.literal_eval(row["m"]),
            "n": ast.literal_eval(row["t2n_strict"]),
            "r": ast.literal_eval(row["r"]),
            "s": ast.literal_eval(row["s"]),
            "t": ast.literal_eval(row["t"]),
        }
        reg_all.append(d)
        by_dev_reg[(d["index"], d["pcb"], d["target"])].append(d)
        by_key_reg[(d["index"], d["pcb"], d["target"], tuple(sorted(d["origin"])))] = d

    # Load handoff review CSVs (READ-ONLY audit only!)
    h_rows = list(csv.DictReader((HANDOFF / "historical-review-only.csv").open(encoding="utf-8-sig")))
    b_rows = list(csv.DictReader((HANDOFF / "retired526-review-only.csv").open(encoding="utf-8-sig")))
    for lst in (h_rows, b_rows):
        for r in lst:
            r["index"] = int(r["index"])
            for k in ("origin", "gold", "s", "t"):
                r[k] = ast.literal_eval(r[k])

    # Load blind-cases.csv for full model columns (m, t2n_strict, r, s, t)
    by_key_blind = {}
    by_dev_blind = defaultdict(list)
    for row in csv.DictReader((R21T / "blind-cases.csv").open(encoding="utf-8-sig")):
        d = {
            "index": int(row["index"]),
            "pcb": row["pcb"],
            "target": row["target"],
            "origin": ast.literal_eval(row["origin"]),
            "gold": ast.literal_eval(row["gold"]),
            "m": ast.literal_eval(row["m"]),
            "n": ast.literal_eval(row["t2n_strict"]),
            "r": ast.literal_eval(row["r"]),
            "s": ast.literal_eval(row["s"]),
            "t": ast.literal_eval(row["t"]),
        }
        by_dev_blind[(d["index"], d["pcb"], d["target"])].append(d)
        by_key_blind[(d["index"], d["pcb"], d["target"], tuple(sorted(d["origin"])))] = d

    # Collect projects needing symbol lookup
    proj_needed = sorted({r["index"] for r in h_rows} | {r["index"] for r in b_rows})
    print(f"Loading raw symbols for {len(proj_needed)} projects...")
    sy_map, raw_tasks, gm_map, _net_idx = load_symbols_for_projects(proj_needed)
    print(f"Loaded {len(sy_map)} device symbols, {len(raw_tasks)} raw tasks.")

    def pin_info_str(sym, pins):
        if not sym:
            return ""
        pm = {str(p["number"]): p.get("name", "") for p in (sym.get("pins") or [])}
        return ";".join(f"{p}:{pm.get(p,'?')}" for p in pins)

    # 1. U02: original17.csv
    orig17_out = []
    for r in h_rows:
        if "original17" not in r["tags"]:
            continue
        k = (r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))
        reg_r = by_key_reg[k]
        sym = sy_map.get((r["index"], r["pcb"], r["target"]), {})
        rt = raw_tasks.get(k, {})
        gdict = gm_map.get((r["index"], r["pcb"], r["target"]), {})
        sibs = by_dev_reg[(r["index"], r["pcb"], r["target"])]
        cands = {str(num): c for num, c in zip(rt.get("numbers", []), rt.get("candidates", []))} if rt else {}
        gold_in_cands = all(p in cands for p in r["gold"]) if cands else False
        gold_base_vetoed = [p for p in r["gold"] if p in cands and cands[p].get("veto")] if cands else []
        gold_in_same_group = any(set(r["gold"]) <= set(gp) for gp in gdict.values())
        peers_str = ";".join(f"{p.get('ref','')}.{p.get('pin','')}:{p.get('name','')}" for p in (rt.get("peers") or []))
        if r["status"] == "split":
            first_fail = "split_atomic_group_missing_or_partial"
        elif r["status"] == "partial":
            first_fail = "partial_group_missing_atomic_bundle"
        elif r["status"] == "abstain":
            first_fail = "vetoed_or_uncontracted_guard" if gold_base_vetoed or str(sym.get("footprint","")).startswith("FPC-") else "abstain_threshold_or_guard"
        else:
            first_fail = "wrong_group_or_strap_swap"
        orig17_out.append({
            "index": r["index"], "pcb": r["pcb"], "target": r["target"],
            "part": sym.get("name", ""), "lcsc": sym.get("lcscPart", ""),
            "footprint": sym.get("footprint", ""), "pin_count": len(sym.get("pins") or []),
            "status_t2t": r["status"], "first_failure_step": first_fail,
            "gold": r["gold"], "gold_pin_names": pin_info_str(sym, r["gold"]),
            "m": reg_r["m"], "n": reg_r["n"], "r": reg_r["r"], "s": reg_r["s"], "t": reg_r["t"],
            "t_pin_names": pin_info_str(sym, reg_r["t"]),
            "gold_in_raw_cands": gold_in_cands, "gold_base_vetoed": gold_base_vetoed,
            "gold_in_same_tgroup": gold_in_same_group,
            "tgroups": str(gdict),
            "siblings": str([(s["gold"], s["t"]) for s in sibs if s["origin"] != r["origin"]]),
            "peers": peers_str[:220],
        })
    save_csv(OUT / "original17.csv", orig17_out)

    # 2. U03: partial79.csv
    partial_out = []
    part_cats = Counter()
    for r in h_rows:
        if r["status"] != "partial":
            continue
        k = (r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))
        sym = sy_map.get((r["index"], r["pcb"], r["target"]), {})
        gdict = gm_map.get((r["index"], r["pcb"], r["target"]), {})
        sibs = by_dev_reg[(r["index"], r["pcb"], r["target"])]
        cat = categorize_partial(r, sym, gdict, sibs)
        part_cats[cat] += 1
        missing = sorted(set(r["gold"]) - set(r["t"]))
        partial_out.append({
            "index": r["index"], "pcb": r["pcb"], "target": r["target"],
            "part": sym.get("name", ""), "lcsc": sym.get("lcscPart", ""),
            "footprint": sym.get("footprint", ""), "pin_count": len(sym.get("pins") or []),
            "category": cat,
            "gold": r["gold"], "gold_pin_names": pin_info_str(sym, r["gold"]),
            "t": r["t"], "missing": missing, "missing_names": pin_info_str(sym, missing),
            "m": by_key_reg[k]["m"], "r": by_key_reg[k]["r"], "s": r["s"],
            "tgroups": str(gdict),
            "siblings": str([(s["gold"], s["t"]) for s in sibs if s["origin"] != r["origin"]]),
        })
    save_csv(OUT / "partial79.csv", partial_out)

    # 3. U04: wrong94.csv
    wrong_out = []
    wrong_cats = Counter()
    for r in h_rows:
        if r["status"] != "wrong":
            continue
        k = (r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))
        sym = sy_map.get((r["index"], r["pcb"], r["target"]), {})
        sibs = by_dev_reg[(r["index"], r["pcb"], r["target"])]
        cat = categorize_wrong(r, sym, sibs)
        wrong_cats[cat] += 1
        wrong_out.append({
            "index": r["index"], "pcb": r["pcb"], "target": r["target"],
            "part": sym.get("name", ""), "lcsc": sym.get("lcscPart", ""),
            "footprint": sym.get("footprint", ""), "pin_count": len(sym.get("pins") or []),
            "category": cat,
            "gold": r["gold"], "gold_pin_names": pin_info_str(sym, r["gold"]),
            "t": r["t"], "t_pin_names": pin_info_str(sym, r["t"]),
            "m": by_key_reg[k]["m"], "r": by_key_reg[k]["r"], "s": r["s"],
            "siblings": str([(s["gold"], s["t"]) for s in sibs if s["origin"] != r["origin"]]),
        })
    save_csv(OUT / "wrong94.csv", wrong_out)

    # 4. U07: retired526-delta.csv & per-family.csv
    b_delta_out = []
    for r in b_rows:
        if not (len(r["gold"]) > 1 or "loss_vs_s" in r["tags"] or "gain_vs_s" in r["tags"]):
            continue
        k = (r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))
        br = by_key_blind[k]
        sym = sy_map.get((r["index"], r["pcb"], r["target"]), {})
        rt = raw_tasks.get(k, {})
        gdict = gm_map.get((r["index"], r["pcb"], r["target"]), {})
        peers_str = ";".join(f"{p.get('name','')}" for p in (rt.get("peers") or []))
        b_delta_out.append({
            "index": r["index"], "pcb": r["pcb"], "target": r["target"],
            "part": sym.get("name", ""), "lcsc": sym.get("lcscPart", ""),
            "footprint": sym.get("footprint", ""),
            "status_t2t": r["status"], "tags": r["tags"],
            "gold": r["gold"], "gold_pin_names": pin_info_str(sym, r["gold"]),
            "m": br["m"], "n": br["n"], "r": br["r"], "s": br["s"], "t": br["t"],
            "t_pin_names": pin_info_str(sym, br["t"]),
            "s_pin_names": pin_info_str(sym, br["s"]),
            "r_pin_names": pin_info_str(sym, br["r"]),
            "tgroups": str(gdict),
            "peers": peers_str[:180],
        })
    save_csv(OUT / "retired526-delta.csv", b_delta_out)

    # Per-project table on retired 526
    proj_rows = []
    by_p = defaultdict(list)
    for r in b_rows:
        by_p[r["index"]].append(r)
    for idx in sorted(by_p):
        rs = by_p[idx]
        n_tot = len(rs)
        t_hits = sum(r["status"] == "hit" for r in rs)
        t_iss = sum(bool(r["t"]) for r in rs)
        s_hits = sum(r["s"] == r["gold"] for r in rs)
        m_hits = sum(by_key_blind[(r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))]["m"] == r["gold"] for r in rs)
        n_hits = sum(by_key_blind[(r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))]["n"] == r["gold"] for r in rs)
        r_hits = sum(by_key_blind[(r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))]["r"] == r["gold"] for r in rs)
        multi = sum(len(r["gold"]) > 1 for r in rs)
        m_full = sum(len(r["gold"]) > 1 and r["status"] == "hit" for r in rs)
        m_part = sum(r["status"] == "partial" for r in rs)
        m_wrong = sum(len(r["gold"]) > 1 and r["status"] == "wrong" for r in rs)
        m_abs = sum(len(r["gold"]) > 1 and r["status"] == "abstain" for r in rs)
        flag = "largest_1613" if idx == 1613 else "zero_hit" if t_hits == 0 else "low_hit" if t_hits / n_tot < 0.10 else "small_sample" if n_tot < 10 else "normal"
        proj_rows.append({
            "project": idx, "n": n_tot,
            "m_hit": m_hits, "n_hit": n_hits, "r_hit": r_hits, "s_hit": s_hits, "t_hit": t_hits,
            "t_issued": t_iss, "t_abstain": n_tot - t_iss,
            "t_cov": round(t_iss / n_tot, 4),
            "t_prec": round(t_hits / t_iss, 4) if t_iss else 0.0,
            "t_acc": round(t_hits / n_tot, 4),
            "multi_n": multi, "multi_full": m_full, "multi_partial": m_part,
            "multi_wrong": m_wrong, "multi_abstain": m_abs,
            "flag": flag,
        })
    save_csv(OUT / "per-family.csv", proj_rows)

    # WITH vs WITHOUT 1613 summary
    no1613 = [r for r in b_rows if r["index"] != 1613]
    def summarize_sub(rows, label):
        n_t = len(rows)
        th = sum(r["status"] == "hit" for r in rows)
        ti = sum(bool(r["t"]) for r in rows)
        sh = sum(r["s"] == r["gold"] for r in rows)
        mh = sum(by_key_blind[(r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"])))]["m"] == r["gold"] for r in rows)
        return {"slice": label, "n": n_t, "m_hit": mh, "s_hit": sh, "t_hit": th, "t_issued": ti, "t_cov": round(ti/n_t, 4), "t_prec": round(th/ti, 4) if ti else 0.0}

    summary = {
        "original17_count": len(orig17_out),
        "partial79_count": len(partial_out),
        "partial79_categories": dict(part_cats.most_common()),
        "wrong94_count": len(wrong_out),
        "wrong94_categories": dict(wrong_cats.most_common()),
        "retired526_with_1613": summarize_sub(b_rows, "with_1613"),
        "retired526_without_1613": summarize_sub(no1613, "without_1613"),
    }
    (OUT / "audit-summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(summary, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

"""R21 T2y Y09: STRICTLY INDEPENDENT Zero-Model-Import Blind Scorer (r21y_blind_score.py).

HARD INDEPENDENCE GUARANTEE:
  Imports ONLY Python stdlib (ast, collections, csv, hashlib, json, pathlib, statistics)!
  NEVER imports torch, numpy, r21n_model, r21u_policy, r21v_gnn, r21x_policy, r21y_policy, or ANY model!
Verifies SHA-256 of sealed predictions before reading real gold endpoints.
When issued == 0, reports precision = "N/A" (never 0.0% or fake 100%).
"""
import ast
from collections import Counter, defaultdict
import csv
import hashlib
import json
from pathlib import Path
import statistics
import sys

ROOT = Path(__file__).resolve().parents[2]
Y = ROOT / ".cache" / "r21y"


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else ""


def parse_pins(x):
    if isinstance(x, list):
        return sorted(str(v) for v in x)
    s = str(x or "").strip()
    if not s or s in ("[]", "None", "null"):
        return []
    try:
        v = ast.literal_eval(s)
        if isinstance(v, (list, tuple, set)):
            return sorted(str(a) for a in v)
    except Exception:
        pass
    return sorted(a.strip(" '\"[]") for a in s.split(",") if a.strip(" '\"[]"))


def score_model(rows, key):
    hits, ns = Counter(), Counter()
    grps = defaultdict(list)
    for r in rows:
        idx = r["index"]
        ns[idx] += 1
        g = parse_pins(r["gold"])
        p = parse_pins(r.get(key, []))
        hits[idx] += int(p == g)
        grps[(idx, r["pcb"], r["target"])].append((g, p))
    splits = conflicts = partials = wrong_grp = 0
    for grp in grps.values():
        for g, p in grp:
            gs, ps = set(g), set(p)
            if len(gs) > 1:
                if sum(bool(gs & set(op)) for _og, op in grp) > 1:
                    splits += 1
                elif ps and ps < gs:
                    partials += 1
                elif ps and ps != gs:
                    wrong_grp += 1
        owners = Counter(x for _g, p in grp for x in p)
        conflicts += sum(v > 1 for v in owners.values())
    n = len(rows)
    issued = sum(bool(parse_pins(r.get(key, []))) for r in rows)
    hit = sum(hits.values())
    multi = sum(len(parse_pins(r["gold"])) > 1 for r in rows)
    full = sum(parse_pins(r.get(key, [])) == parse_pins(r["gold"]) and len(parse_pins(r["gold"])) > 1 for r in rows)
    macro = statistics.mean(hits[idx] / ns[idx] for idx in ns) if ns else 0.0
    largest = max(ns, key=ns.get) if ns else None
    dl_n = sum(v for idx, v in ns.items() if idx != largest)
    dl_h = sum(hits[idx] for idx in ns if idx != largest)
    max_share = round(max(ns.values()) / n, 4) if (ns and n) else 0.0
    return {
        "n": n, "projects": len(ns), "hit": hit, "hit_rate": round(hit / n, 4) if n else 0.0,
        "issued": issued, "abstain": n - issued, "coverage": round(issued / n, 4) if n else 0.0,
        "precision": round(hit / issued, 4) if issued else "N/A",
        "multi": multi, "full": full, "multi_full_rate": round(full / multi, 4) if multi else "N/A",
        "splits": splits, "partial_groups": partials, "wrong_groups": wrong_grp,
        "conflicts": conflicts, "macro": round(macro, 4),
        "drop_largest": [dl_h, dl_n], "max_project_share": max_share,
    }


def main():
    lock_p = Y / "lock.json"
    sealed_p = Y / "sealed.json"
    if not lock_p.exists() or not sealed_p.exists():
        print("ERROR: lock.json or sealed.json missing")
        sys.exit(1)
    lock = json.loads(lock_p.read_text(encoding="utf-8"))
    sealed = json.loads(sealed_p.read_text(encoding="utf-8"))
    sealed_files = sealed.get("pred_files") or {}
    verified = True
    for fn, exp_sha in sealed_files.items():
        fp = Y / "blind-pred" / fn
        if sha256_file(fp) != exp_sha:
            verified = False
    pred_csv = Y / "y09-blind-cases.csv"
    if not pred_csv.exists():
        rep = {
            "sealed_verified": verified,
            "scorer_imports_model": False,
            "valid_projects": 0, "tasks": 0, "multi": 0, "mcu_projects": 0,
            "gate_pass": False,
            "status": "FAIL_INSUFFICIENT_NEW_BLIND_SAMPLES",
            "note": "No new unexposed compliant .epro/.epro2 projects passed qualification in 2301+ batch.",
        }
        (Y / "blind-report.json").write_text(json.dumps(rep, indent=2, ensure_ascii=False), encoding="utf-8")
        print(json.dumps(rep, ensure_ascii=False))
        return

    rows = list(csv.DictReader(pred_csv.open(encoding="utf-8-sig")))
    models = [m for m in ["rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w", "x", "y"] if rows and m in rows[0]]
    scores = {m: score_model(rows, m) for m in models}
    n_proj = len({r["index"] for r in rows})
    n_multi = sum(len(parse_pins(r["gold"])) > 1 for r in rows)
    mcu_proj = len(lock.get("mcu_indices") or [])
    enough = (n_proj >= 15 and len(rows) >= 600 and n_multi >= 60 and mcu_proj >= 5)
    y_sc = scores.get("y", {})
    gate_pass = bool(verified and enough and y_sc.get("splits", 99) == 0 and y_sc.get("conflicts", 99) == 0)
    rep = {
        "sealed_verified": verified,
        "scorer_imports_model": False,
        "lock_sha256": sha256_file(lock_p),
        "valid_projects": n_proj, "tasks": len(rows), "multi": n_multi, "mcu_projects": mcu_proj,
        "models": scores,
        "sample_threshold_met": enough,
        "gate_pass": gate_pass,
        "status": "PASS" if gate_pass else ("FAIL_INSUFFICIENT_SAMPLES" if not enough else "FAIL_METRIC_GATE"),
    }
    (Y / "blind-report.json").write_text(json.dumps(rep, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Y09 BLIND SCORED: verified={verified} proj={n_proj} tasks={len(rows)} multi={n_multi} status={rep['status']}")
    for m, s in scores.items():
        print(f"  {m:11s}: {s['hit']:3d}/{s['n']} iss={s['issued']:3d} prec={s['precision']} fl={s['full']}/{s['multi']} sp={s['splits']} cf={s['conflicts']} mac={s['macro']}")


if __name__ == "__main__":
    main()

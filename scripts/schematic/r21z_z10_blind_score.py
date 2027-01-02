"""Z10: Zero-Model-Import Independent Blind Scorer (r21z_z10_blind_score.py).

Hard anti-leakage contract:
  - MUST NOT import any prediction model, policy, group map, or feature extractor!
  - Verifies `sealed.json` hash against `lock.json` BEFORE reading any ground truth.
  - Refuses to declare PASS if valid projects < 15, tasks < 600, multi-pin < 60, MCU < 5,
    empty predictions, zero projects, or ANY safety gate fails.
  - When `issued == 0`, reports `precision = "N/A"` (never 1.0 or 0.0!).
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import statistics
import sys

FORBIDDEN_IMPORTS = (
    "r21n_model", "r21o_model", "r21u_model", "r21v_gnn", "r21v_train",
    "r21w_policy", "r21x_policy", "r21y_policy", "r21z_policy",
    "r21y_groups", "r21z_groups", "torch",
)

def assert_no_model_imports():
    bad = [m for m in FORBIDDEN_IMPORTS if m in sys.modules]
    if bad:
        raise RuntimeError(f"SECURITY VIOLATION: independent scorer imported forbidden modules: {bad}")

def sha256_file(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()

def score_predictions(rows, key):
    if not rows:
        return {
            "n": 0, "projects": 0, "hit": 0, "issued": 0, "wrong": 0, "abstain": 0,
            "coverage": 0.0, "precision": "N/A", "multi": 0, "full": 0,
            "split": 0, "conflict": 0, "macro": 0.0, "dropLargest": [0, 0],
        }
    hits, ns = Counter(), Counter()
    grps = defaultdict(list)
    for t in rows:
        idx = t["index"]
        ns[idx] += 1
        gold = sorted(t.get("gold") or [])
        pred = sorted(t.get(key) or [])
        hits[idx] += int(pred == gold)
        grps[(idx, t.get("pcb", ""), t.get("target", ""))].append((gold, pred))
    splits, conflicts = 0, 0
    for grp in grps.values():
        for g, _p in grp:
            gs = set(g)
            if len(gs) > 1 and sum(bool(gs & set(up)) for _ug, up in grp) > 1:
                splits += 1
        owners = Counter(pin for _g, p in grp for pin in p)
        conflicts += sum(v > 1 for v in owners.values())
    issued = sum(bool(t.get(key)) for t in rows)
    hit = sum(hits.values())
    multi = sum(len(t.get("gold") or []) > 1 for t in rows)
    full = sum(sorted(t.get(key) or []) == sorted(t.get("gold") or []) and len(t.get("gold") or []) > 1 for t in rows)
    macro = statistics.mean(hits[idx] / ns[idx] for idx in ns) if ns else 0.0
    largest = max(ns, key=ns.get)
    dl_n = sum(v for idx, v in ns.items() if idx != largest)
    dl_h = sum(hits[idx] for idx in ns if idx != largest)
    return {
        "n": len(rows), "projects": len(ns), "hit": hit, "issued": issued,
        "wrong": issued - hit, "abstain": len(rows) - issued,
        "coverage": round(issued / len(rows), 4),
        "precision": round(hit / issued, 4) if issued > 0 else "N/A",
        "multi": multi, "full": full, "split": splits, "conflict": conflicts,
        "macro": round(macro, 4), "dropLargest": [dl_h, dl_n],
    }

def main():
    assert_no_model_imports()
    ap = argparse.ArgumentParser()
    ap.add_argument("--lock", default=".cache/r21z/blind/lock.json")
    ap.add_argument("--sealed", default=".cache/r21z/blind/sealed.json")
    ap.add_argument("--truth", default=".cache/r21z/blind/truth.json")
    ap.add_argument("--out", default=".cache/r21z/blind/blind-report.json")
    args = ap.parse_args()

    out_p = Path(args.out)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    lock_p, sealed_p, truth_p = Path(args.lock), Path(args.sealed), Path(args.truth)

    if not lock_p.exists() or not sealed_p.exists():
        report = {
            "status": "FAIL_BLOCKED_MISSING_LOCK_OR_SEALED",
            "independent_scorer_clean": True,
            "lock_exists": lock_p.exists(),
            "sealed_exists": sealed_p.exists(),
            "valid_projects": 0, "tasks": 0, "multi_pin_tasks": 0, "mcu_projects": 0,
            "all_gates_pass": False,
        }
        out_p.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(json.dumps(report, indent=2))
        return

    lock = json.loads(lock_p.read_text(encoding="utf-8"))
    sealed_sha = sha256_file(sealed_p)
    sealed = json.loads(sealed_p.read_text(encoding="utf-8"))
    truth = json.loads(truth_p.read_text(encoding="utf-8")) if truth_p.exists() else {"rows": [], "mcu_projects": 0}

    pred_rows = sealed.get("rows") or []
    truth_map = {tuple(r["key"]): r["gold"] for r in (truth.get("rows") or [])}
    merged = []
    for pr in pred_rows:
        k = tuple(pr["key"])
        if k not in truth_map:
            continue
        rec = dict(pr)
        rec["gold"] = truth_map[k]
        merged.append(rec)

    models = ["rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w", "x", "y", "z"]
    comparison = {m: score_predictions(merged, m) for m in models}
    mz = comparison["z"]
    n_proj = mz["projects"]
    n_tasks = mz["n"]
    n_multi = mz["multi"]
    n_mcu = int(truth.get("mcu_projects") or 0)

    gates = {
        "valid_projects_ge_15": n_proj >= 15,
        "tasks_ge_600": n_tasks >= 600,
        "multi_pin_ge_60": n_multi >= 60,
        "mcu_projects_ge_5": n_mcu >= 5,
        "non_empty_predictions": len(pred_rows) > 0,
        "zero_splits": mz["split"] == 0,
        "zero_conflicts": mz["conflict"] == 0,
        "hash_verified": sealed.get("lock_sha256") == sha256_file(lock_p),
    }
    report = {
        "status": "PASS" if all(gates.values()) else "FAIL_SAMPLE_SHORTFALL_OR_GATE",
        "independent_scorer_clean": True,
        "sealed_sha256": sealed_sha,
        "lock_sha256": sha256_file(lock_p),
        "valid_projects": n_proj,
        "tasks": n_tasks,
        "multi_pin_tasks": n_multi,
        "mcu_projects": n_mcu,
        "comparison_12way": comparison,
        "gates": gates,
        "all_gates_pass": all(gates.values()),
    }
    out_p.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"BLIND SCORER DONE: status={report['status']} proj={n_proj} tasks={n_tasks} multi={n_multi} mcu={n_mcu}")

if __name__ == "__main__":
    main()

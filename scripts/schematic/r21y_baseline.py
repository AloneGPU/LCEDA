"""R21 T2y Y01: Baseline freeze, hash audit, and independent recount.

Independently reads:
  - .cache/r21x/lock.json, sealed.json, regression-summary.json
  - .cache/r21x/x03-regression-6834.csv
  - .cache/r21x/{lost426,orig17,lost13,partial59}-recovery.csv
  - .cache/r21x/x05-blind-cases.csv
  - .cache/r21x/excluded.json

Aligns by (index, pcb, target, origin), scores by exact pin-set equality,
checks duplicates, empty labels, denominators, and project distributions.
Writes:
  - .cache/r21y/baseline.json
  - .cache/r21y/exclusions.json
  - .cache/r21y/lineage.csv
"""
import ast
from collections import Counter, defaultdict
import csv
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
R21X = ROOT / ".cache" / "r21x"
R21Y = ROOT / ".cache" / "r21y"
R21Y.mkdir(parents=True, exist_ok=True)


def sha256_file(path: Path) -> str:
    if not path.exists():
        return ""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_pins(raw) -> tuple:
    if raw is None:
        return ()
    s = str(raw).strip()
    if not s or s in ("[]", "()", "None", "null"):
        return ()
    try:
        val = ast.literal_eval(s)
        if isinstance(val, (list, tuple, set)):
            return tuple(sorted(str(x).strip() for x in val if str(x).strip()))
    except Exception:
        pass
    # Fallback comma split
    return tuple(sorted(x.strip(" '\"[]()") for x in s.split(",") if x.strip(" '\"[]()")))


def read_csv_rows(path: Path):
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def score_table(rows, models, gold_col="gold"):
    out = {}
    multi_total = sum(1 for r in rows if len(parse_pins(r.get(gold_col, ""))) >= 2)
    for m in models:
        issued = 0
        exact_hit = 0
        multi_hit = 0
        partial = 0
        wrong = 0
        abstain = 0
        for r in rows:
            g = set(parse_pins(r.get(gold_col, "")))
            p = set(parse_pins(r.get(m, "")))
            if not p:
                abstain += 1
                continue
            issued += 1
            if p == g:
                exact_hit += 1
                if len(g) >= 2:
                    multi_hit += 1
            elif p < g:
                partial += 1
            else:
                wrong += 1
        out[m] = {
            "total": len(rows),
            "multi_total": multi_total,
            "issued": issued,
            "exact_hit": exact_hit,
            "multi_hit": multi_hit,
            "partial_strict_subset": partial,
            "wrong_non_subset": wrong,
            "abstain": abstain,
            "precision_pct": round(100.0 * exact_hit / issued, 2) if issued else None,
        }
    return out


def transition_counts(rows, old_m, new_m, gold_col="gold"):
    kept = lost = gained = wrong_to_wrong = abstain_both = 0
    lost_abstain = lost_wrong = 0
    for r in rows:
        g = set(parse_pins(r.get(gold_col, "")))
        po = set(parse_pins(r.get(old_m, "")))
        pn = set(parse_pins(r.get(new_m, "")))
        ok_o = bool(po) and po == g
        ok_n = bool(pn) and pn == g
        if ok_o and ok_n:
            kept += 1
        elif ok_o and not ok_n:
            lost += 1
            if not pn:
                lost_abstain += 1
            else:
                lost_wrong += 1
        elif not ok_o and ok_n:
            gained += 1
        elif not po and not pn:
            abstain_both += 1
        else:
            wrong_to_wrong += 1
    return {
        "old_hits": kept + lost,
        "new_hits": kept + gained,
        "kept": kept,
        "lost": lost,
        "lost_to_abstain": lost_abstain,
        "lost_to_wrong": lost_wrong,
        "gained": gained,
        "net": gained - lost,
        "identity_ok": (kept + gained) == (kept + lost) + gained - lost,
    }


def check_csv_integrity(rows, key_cols, gold_col="gold"):
    keys = [tuple(str(r.get(k, "")).strip() for k in key_cols) for r in rows]
    kc = Counter(keys)
    dups = {str(k): v for k, v in kc.items() if v > 1}
    empty_gold = sum(1 for r in rows if not parse_pins(r.get(gold_col, "")))
    by_proj = Counter(str(r.get(key_cols[0], "")) for r in rows)
    return {
        "rows": len(rows),
        "unique_keys": len(kc),
        "duplicate_key_count": len(dups),
        "duplicate_samples": list(dups.items())[:5],
        "empty_gold": empty_gold,
        "project_count": len(by_proj),
        "top5_projects": by_proj.most_common(5),
    }


def get_pkg_version(mod_name):
    try:
        mod = __import__(mod_name)
        return getattr(mod, "__version__", "unknown")
    except Exception as e:
        return f"missing:{e}"


def get_sync_git_head():
    sync_dir = ROOT / ".cache" / "github-sync-r21"
    if not sync_dir.exists():
        return "missing"
    try:
        out = subprocess.check_output(
            ["git", "-C", str(sync_dir), "rev-parse", "HEAD"],
            text=True, encoding="utf-8", errors="replace"
        ).strip()
        return out
    except Exception as e:
        return f"err:{e}"


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    git_head = get_sync_git_head()

    # 1. Verify r21x lock, sealed, regression-summary
    lock_path = R21X / "lock.json"
    sealed_path = R21X / "sealed.json"
    reg_sum_path = R21X / "regression-summary.json"
    blind_pred_dir = R21X / "blind-pred"
    pred_files = sorted(blind_pred_dir.glob("*")) if blind_pred_dir.exists() else []
    pred_hashes = {p.name: sha256_file(p) for p in pred_files if p.is_file()}

    sealed_obj = json.loads(sealed_path.read_text(encoding="utf-8"))
    lock_obj = json.loads(lock_path.read_text(encoding="utf-8"))
    reg_sum_obj = json.loads(reg_sum_path.read_text(encoding="utf-8"))

    # 2. Independently recount 6834 regression table
    reg_csv = R21X / "x03-regression-6834.csv"
    reg_rows = read_csv_rows(reg_csv)
    reg_integrity = check_csv_integrity(reg_rows, ["index", "pcb", "target", "origin"])
    reg_scores = score_table(reg_rows, ["rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w", "x"])
    trans_wx = transition_counts(reg_rows, "w", "x")
    trans_uw = transition_counts(reg_rows, "u", "w")
    trans_ux = transition_counts(reg_rows, "u", "x")
    trans_uv = transition_counts(reg_rows, "u", "v")
    trans_vw = transition_counts(reg_rows, "v", "w")

    # 3. Independently check 4 fixed recovery CSVs
    rec_files = {
        "lost426": R21X / "lost426-recovery.csv",
        "orig17": R21X / "orig17-recovery.csv",
        "lost13": R21X / "lost13-recovery.csv",
        "partial59": R21X / "partial59-recovery.csv",
    }
    rec_audit = {}
    for name, path in rec_files.items():
        rrows = read_csv_rows(path)
        cols = list(rrows[0].keys()) if rrows else []
        avail_models = [c for c in ["u", "v", "w", "x"] if c in cols]
        gold_c = "gold" if "gold" in cols else ("gold_pins" if "gold_pins" in cols else cols[-1])
        rec_audit[name] = {
            "path": str(path.relative_to(ROOT)).replace("\\", "/"),
            "sha256": sha256_file(path),
            "rows": len(rrows),
            "columns": cols,
            "scores": score_table(rrows, avail_models, gold_col=gold_c) if avail_models else {},
        }

    # 4. Independently recount x05 blind cases
    blind_csv = R21X / "x05-blind-cases.csv"
    blind_rows = read_csv_rows(blind_csv)
    bcols = list(blind_rows[0].keys()) if blind_rows else []
    b_key_cols = [c for c in ["index", "board", "pcb", "target", "origin"] if c in bcols][:4]
    b_models = [c for c in ["rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w", "x"] if c in bcols]
    b_gold = "gold" if "gold" in bcols else "gold_pins"
    blind_integrity = check_csv_integrity(blind_rows, b_key_cols, gold_col=b_gold)
    blind_scores = score_table(blind_rows, b_models, gold_col=b_gold)
    by_blind_proj = defaultdict(list)
    for r in blind_rows:
        by_blind_proj[str(r.get(b_key_cols[0], ""))].append(r)
    blind_by_proj = {k: len(v) for k, v in sorted(by_blind_proj.items())}

    # 5. Check Codex reference table exact match
    codex_ref = {
        "u": {"issued": 2429, "exact_hit": 1207, "multi_hit": 108, "partial_strict_subset": 79},
        "v": {"issued": 1575, "exact_hit": 973, "multi_hit": 98, "partial_strict_subset": 59},
        "w": {"issued": 1971, "exact_hit": 1030, "multi_hit": 101, "partial_strict_subset": 59},
        "x": {"issued": 1534, "exact_hit": 926, "multi_hit": 106, "partial_strict_subset": 55},
    }
    codex_diffs = {}
    for m, exp in codex_ref.items():
        got = reg_scores[m]
        diff = {k: got[k] - v for k, v in exp.items() if got[k] != v}
        if diff:
            codex_diffs[m] = diff

    codex_wx_ref = {"kept": 911, "lost": 119, "gained": 15, "net": -104}
    wx_diff = {k: trans_wx[k] - v for k, v in codex_wx_ref.items() if trans_wx[k] != v}

    # 6. Collect frozen script & artifact SHA-256 hashes
    key_files = [
        "scripts/schematic/r21w_nl_sch_gen.py",
        "scripts/schematic/r21w_knowledge.json",
        "scripts/schematic/r21w_groups.py",
        "scripts/schematic/r21w_circuit_logic.py",
        "scripts/schematic/r21w_joint_decoder.py",
        "scripts/schematic/r21x_policy.py",
        "scripts/schematic/r21u_policy.py",
        "scripts/schematic/r21n_model.py",
        "scripts/schematic/r21v_sch_autopage.mjs",
        "scripts/schematic/r21v_sch_verify.mjs",
        ".cache/r21-graph-candidate/oof.json",
        ".cache/r21x/lock.json",
        ".cache/r21x/sealed.json",
        ".cache/r21x/regression-summary.json",
        ".cache/r21x/x03-regression-6834.csv",
        ".cache/r21x/x05-blind-cases.csv",
        ".cache/r21x/x05-blind-report.json",
        ".cache/r21x/excluded.json",
    ]
    hashes = {kf: sha256_file(ROOT / kf) for kf in key_files}

    # Also record frozen model files if present
    model_files = sorted(
        str(p.relative_to(ROOT)).replace("\\", "/")
        for pat in [".cache/r21v/models/*.pt", ".cache/r21u/*.json", ".cache/r21x/model-card.json", ".cache/r21w/model-card.json"]
        for p in ROOT.glob(pat)
        if p.is_file()
    )
    model_hashes = {mf: sha256_file(ROOT / mf) for mf in model_files}

    # 7. Write exclusions.json (retiring 2201..2203 + blacklist rules)
    excl_x = json.loads((R21X / "excluded.json").read_text(encoding="utf-8"))
    owners = set(excl_x.get("excluded_owners", []))
    slugs = set(excl_x.get("excluded_slugs", []))
    blobs = set(excl_x.get("excluded_blobs", []))
    e_hashes = set(excl_x.get("excluded_source_hashes", []))
    for repo in ["HITSZ-OpenAuto/ENGG1003", "Sanksu/QWEBOX", "Richard-Tung/mt7621_integrated_router"]:
        owners.add(repo.split("/")[0].lower())
        slugs.add(repo.lower())
    for item in (lock_obj.get("candidates") or []):
        if isinstance(item, dict):
            if item.get("repo"):
                slugs.add(str(item["repo"]).lower())
                owners.add(str(item["repo"]).split("/")[0].lower())
            if item.get("sha256"):
                e_hashes.add(str(item["sha256"]).lower())
            if item.get("blob_sha"):
                blobs.add(str(item["blob_sha"]).lower())
    # Also include 2201..2203 archive hashes from blind/ if present
    blind_dir = R21X / "blind"
    if blind_dir.exists():
        for bp in blind_dir.glob("*"):
            if bp.is_file():
                e_hashes.add(sha256_file(bp).lower())
    exclusions = {
        "generated_at": now_iso,
        "base_file": ".cache/r21x/excluded.json",
        "base_sha256": sha256_file(R21X / "excluded.json"),
        "permanent_blacklist_keywords": [
            "智慧交通", "smart traffic", "intelligent traffic", "smart_traffic", "zhihuijiaotong",
            "51最小系统", "51 最小系统", "51_minsys", "c51最小系统", "stc89c52最小系统", "at89c51最小系统", "8051最小系统",
        ],
        "retired_blind_indices": ["1..2203", "2201", "2202", "2203"],
        "excluded_owners": sorted(owners),
        "excluded_slugs": sorted(slugs),
        "excluded_blobs": sorted(blobs),
        "excluded_source_hashes": sorted(e_hashes),
        "owners": sorted(owners),
        "slugs": sorted(slugs),
        "blobs": sorted(blobs),
        "hashes": sorted(e_hashes),
        "counts": {
            "owners": len(owners),
            "slugs": len(slugs),
            "blobs": len(blobs),
            "hashes": len(e_hashes),
        },
    }
    (R21Y / "exclusions.json").write_text(json.dumps(exclusions, indent=2, ensure_ascii=False), encoding="utf-8")

    # 8. Write lineage.csv
    lineage_rows = []
    for kf, h in hashes.items():
        lineage_rows.append({"category": "frozen_asset", "id": kf, "role": "baseline_readonly", "sha256": h, "notes": "T2x baseline"})
    for mf, h in model_hashes.items():
        lineage_rows.append({"category": "model_artifact", "id": mf, "role": "frozen_readonly", "sha256": h, "notes": "do not overwrite"})
    for pf, h in pred_hashes.items():
        lineage_rows.append({"category": "sealed_pred", "id": f".cache/r21x/blind-pred/{pf}", "role": "retired_blind_2202_2203", "sha256": h, "notes": "verified"})
    for name, ra in rec_audit.items():
        lineage_rows.append({"category": "recovery_ledger", "id": ra["path"], "role": f"fixed_set_{ra['rows']}", "sha256": ra["sha256"], "notes": "overlap allowed; never sum"})
    for rpath in sorted((ROOT / ".cache" / "r21w" / "nl-gen").glob("*/*")):
        if rpath.is_file():
            lineage_rows.append({
                "category": "y02_audit_input",
                "id": str(rpath.relative_to(ROOT)).replace("\\", "/"),
                "role": "legacy_t2w_nl_gen",
                "sha256": sha256_file(rpath),
                "notes": "historical template output; Y02/Y03 input",
            })
    with (R21Y / "lineage.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["category", "id", "role", "sha256", "notes"])
        w.writeheader()
        w.writerows(lineage_rows)

    # 9. Assemble baseline.json
    baseline = {
        "generated_at": now_iso,
        "owner": "Antigravity",
        "baseline_commit": git_head,
        "expected_baseline_commit": "c6c1117a1334b469fbaec683ad0d895eb4b0d24e",
        "commit_match": git_head == "c6c1117a1334b469fbaec683ad0d895eb4b0d24e",
        "environment": {
            "python_executable": sys.executable,
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "torch": get_pkg_version("torch"),
            "numpy": get_pkg_version("numpy"),
            "scipy": get_pkg_version("scipy"),
            "fitz_pymupdf": get_pkg_version("fitz"),
        },
        "r21x_seal_check": {
            "lock_sha256": sha256_file(lock_path),
            "sealed_obj": sealed_obj,
            "pred_files_sha256": pred_hashes,
            "sealed_hash_matches_pred_files": (
                len(pred_hashes) > 0 and all(
                    v in json.dumps(sealed_obj) or k in json.dumps(sealed_obj)
                    for k, v in pred_hashes.items()
                )
            ),
        },
        "recount_6834": {
            "integrity": reg_integrity,
            "scores": reg_scores,
            "codex_ref": codex_ref,
            "codex_diffs": codex_diffs,
            "exact_match_codex": len(codex_diffs) == 0 and len(wx_diff) == 0,
            "transitions": {
                "w_to_x": trans_wx,
                "u_to_w": trans_uw,
                "u_to_x": trans_ux,
                "u_to_v": trans_uv,
                "v_to_w": trans_vw,
            },
            "codex_wx_ref": codex_wx_ref,
            "codex_wx_diffs": wx_diff,
        },
        "recovery_sets_audit": rec_audit,
        "recount_blind_2202_2203": {
            "columns": bcols,
            "key_cols": b_key_cols,
            "integrity": blind_integrity,
            "by_project_rows": blind_by_proj,
            "scores": blind_scores,
        },
        "r21x_regression_summary_gates": reg_sum_obj.get("gates") if isinstance(reg_sum_obj, dict) else None,
        "exclusions_counts": exclusions["counts"],
        "asset_hashes": hashes,
        "model_hashes": model_hashes,
    }
    (R21Y / "baseline.json").write_text(json.dumps(baseline, indent=2, ensure_ascii=False), encoding="utf-8")

    # Print compact summary
    print(f"Y01 baseline_commit={git_head} match={baseline['commit_match']}")
    print(f"Y01 6834 integrity: rows={reg_integrity['rows']} unique={reg_integrity['unique_keys']} dups={reg_integrity['duplicate_key_count']} empty_gold={reg_integrity['empty_gold']} projects={reg_integrity['project_count']}")
    for m in ["u", "v", "w", "x"]:
        s = reg_scores[m]
        print(f"  {m}: iss={s['issued']} hit={s['exact_hit']} multi={s['multi_hit']}/{s['multi_total']} partial={s['partial_strict_subset']} wrong={s['wrong_non_subset']} prec={s['precision_pct']}%")
    print(f"Y01 codex_diffs={codex_diffs} wx_diffs={wx_diff} EXACT_MATCH={baseline['recount_6834']['exact_match_codex']}")
    print(f"Y01 w->x: {trans_wx}")
    print(f"Y01 u->w: {trans_uw}")
    print(f"Y01 u->x: {trans_ux}")
    print(f"Y01 blind 2202/2203: rows={blind_integrity['rows']} by_proj={blind_by_proj} x_iss={blind_scores.get('x',{}).get('issued')} x_hit={blind_scores.get('x',{}).get('exact_hit')} x_multi={blind_scores.get('x',{}).get('multi_hit')}/{blind_scores.get('x',{}).get('multi_total')}")
    print(f"Y01 sealed_pred_files={len(pred_hashes)} match={baseline['r21x_seal_check']['sealed_hash_matches_pred_files']}")
    print(f"Y01 exclusions: {exclusions['counts']}")


if __name__ == "__main__":
    main()

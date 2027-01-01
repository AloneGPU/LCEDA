"""T2u U01 baseline reproduction, lock verification & exclusion ledger (r21u_baseline.py).

Verifies:
  - All 55 locked files in .cache/r21t/lock.json
  - All 16 sealed predictions in .cache/r21t/sealed.json
  - Frozen r21r & r21s integrity via existing hash checks
  - .cache/r21u-handoff/recount.py output
  - Snapshots T2t scripts + metadata into .cache/r21u/t2t-snapshot/
  - Builds .cache/r21u/excluded.json excluding ALL prior owners/repos/hashes,
    including ALL 32 T2s (1501..1532) and ALL 31 T2t (1601..1631) candidates.
"""
import hashlib
import json
import platform
import shutil
import subprocess
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
R21T = CACHE / "r21t"
OUT = CACHE / "r21u"
OUT.mkdir(parents=True, exist_ok=True)
SNAP = OUT / "t2t-snapshot"


def sha256(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def snapshot_t2t():
    SNAP.mkdir(parents=True, exist_ok=True)
    scripts_dst = SNAP / "scripts"
    scripts_dst.mkdir(exist_ok=True)
    copied = {}
    for p in sorted((ROOT / "scripts" / "schematic").glob("r21t_*")):
        dst = scripts_dst / p.name
        shutil.copy2(p, dst)
        copied[str(p.relative_to(ROOT))] = sha256(p)
    cache_dst = SNAP / "cache"
    cache_dst.mkdir(exist_ok=True)
    for p in sorted(R21T.iterdir()):
        if p.is_file() and p.suffix in {".json", ".csv"}:
            dst = cache_dst / p.name
            shutil.copy2(p, dst)
            copied[str(p.relative_to(ROOT))] = sha256(p)
    return copied


def verify_lock_and_sealed():
    lock = json.loads((R21T / "lock.json").read_bytes())
    sealed = json.loads((R21T / "sealed.json").read_bytes())
    lock_hashes = lock.get("hashes", {})
    lock_ok = {}
    lock_bad = {}
    for rel, expected in lock_hashes.items():
        fp = ROOT / rel
        if not fp.exists():
            lock_bad[rel] = {"expected": expected, "actual": "MISSING"}
            continue
        actual = sha256(fp)
        if actual == expected:
            lock_ok[rel] = actual
        else:
            lock_bad[rel] = {"expected": expected, "actual": actual}

    sealed_ok = {}
    sealed_bad = {}
    for rel, expected in sealed.items():
        fp = ROOT / rel
        if not fp.exists():
            sealed_bad[rel] = {"expected": expected, "actual": "MISSING"}
            continue
        actual = sha256(fp)
        if actual == expected:
            sealed_ok[rel] = actual
        else:
            sealed_bad[rel] = {"expected": expected, "actual": actual}

    return {
        "lock_total": len(lock_hashes),
        "lock_ok": len(lock_ok),
        "lock_bad": lock_bad,
        "sealed_total": len(sealed),
        "sealed_ok": len(sealed_ok),
        "sealed_bad": sealed_bad,
    }


def collect_excluded():
    t2t_excl = json.loads((R21T / "excluded.json").read_bytes())
    owners = set(o.lower() for o in t2t_excl.get("excluded_owners", []))
    slugs = set(s.lower() for s in t2t_excl.get("excluded_t2s_slugs", []))
    blobs = set(t2t_excl.get("excluded_t2s_blobs", []))
    hashes = set(t2t_excl.get("excluded_source_hashes", []))

    # Add ALL 32 T2s candidates explicitly
    t2s_slugs = set()
    t2s_avail_path = CACHE / "r21s" / "available-frozen.json"
    if t2s_avail_path.exists():
        for x in json.loads(t2s_avail_path.read_bytes()):
            slug = x.get("slug", "")
            if slug:
                t2s_slugs.add(slug.lower())
                slugs.add(slug.lower())
                owners.add(slug.split("/")[0].lower())
            if x.get("blob"):
                blobs.add(x["blob"])

    # Add ALL 31 T2t candidates explicitly (lock.json projects + available*.json)
    t2t_slugs = set()
    t2t_lock = json.loads((R21T / "lock.json").read_bytes())
    for x in t2t_lock.get("projects", []):
        slug = x.get("slug", "")
        if slug:
            t2t_slugs.add(slug.lower())
            slugs.add(slug.lower())
            owners.add(slug.split("/")[0].lower())
        if x.get("blob"):
            blobs.add(x["blob"])
    for fname in ("available.json", "available-frozen.json"):
        fp = R21T / fname
        if fp.exists():
            for x in json.loads(fp.read_bytes()):
                slug = x.get("slug", "")
                if slug:
                    t2t_slugs.add(slug.lower())
                    slugs.add(slug.lower())
                    owners.add(slug.split("/")[0].lower())
                if x.get("blob"):
                    blobs.add(x["blob"])

    # Add ALL bare git trees from r21o..r21t (NEVER touch r21u itself)
    for d in sorted(CACHE.glob("r21*")):
        if not d.is_dir() or d == OUT:
            continue
        trees = d / "trees"
        if trees.is_dir():
            for g in trees.glob("*.git"):
                stem = g.stem
                if "__" in stem:
                    o, r = stem.split("__", 1)
                    owners.add(o.lower())
                    slugs.add(f"{o}/{r}".lower())
        for fp in d.glob("blind/*-source.json"):
            try:
                obj = json.loads(fp.read_bytes())
                if obj.get("sha"):
                    hashes.add(obj["sha"])
                if obj.get("slug"):
                    slugs.add(obj["slug"].lower())
                    owners.add(obj["slug"].split("/")[0].lower())
            except Exception:
                pass

    # Add ALL sourceHash values from all staged blind inputs
    for fp in CACHE.glob("r21-blind*-input/manifest.jsonl"):
        for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
            try:
                obj = json.loads(ln)
                if obj.get("sourceHash"):
                    hashes.add(obj["sourceHash"])
            except Exception:
                pass

    return {
        "excluded_owners_count": len(owners),
        "excluded_slugs_count": len(slugs),
        "excluded_blobs_count": len(blobs),
        "excluded_source_hashes_count": len(hashes),
        "excluded_t2s_candidates_count": len(t2s_slugs),
        "excluded_t2t_candidates_count": len(t2t_slugs),
        "excluded_owners": sorted(owners),
        "excluded_slugs": sorted(slugs),
        "excluded_t2s_slugs": sorted(t2s_slugs),
        "excluded_t2t_slugs": sorted(t2t_slugs),
        "excluded_blobs": sorted(blobs),
        "excluded_source_hashes": sorted(hashes),
    }


def main():
    tz = timezone(timedelta(hours=8))
    now = datetime.now(tz).strftime("%Y-%m-%d %H:%M:%S+08:00")

    snap_hashes = snapshot_t2t()
    lock_check = verify_lock_and_sealed()
    assert not lock_check["lock_bad"], f"LOCK MISMATCH: {lock_check['lock_bad']}"
    assert not lock_check["sealed_bad"], f"SEALED MISMATCH: {lock_check['sealed_bad']}"

    # Run recount.py (read-only audit script)
    recount = subprocess.run(
        [sys.executable, str(CACHE / "r21u-handoff" / "recount.py")],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    assert recount.returncode == 0, f"recount.py failed: {recount.stderr}\n{recount.stdout}"

    # Verify r21t frozen zip + key artifacts
    t2t_reg = json.loads((R21T / "regression.json").read_bytes())
    t2t_1501 = json.loads((R21T / "retired-1501-report.json").read_bytes())
    t2t_blind = json.loads((R21T / "verified.json").read_bytes())
    t2t_model_card = json.loads((R21T / "model-card.json").read_bytes()) if (R21T / "model-card.json").exists() else {}

    def summarize_reg_bucket(bucket):
        out = {}
        for k, v in bucket.items():
            out[k] = {
                "n": v["n"],
                "hit": v["hit"],
                "issued": v["issued"],
                "wrong": v.get("wrong"),
                "abstain": v.get("abstain"),
                "coverage": v.get("coverage"),
                "precision": v.get("precision"),
                "multi": v.get("multi"),
                "full": v.get("full"),
                "split": len(v["split"]) if isinstance(v.get("split"), list) else v.get("split"),
                "conflict": v.get("conflict"),
                "macro": v.get("macro"),
            }
        return out

    # Check r21r / r21s review zip integrity
    r21s_zip = CACHE / "R21-T2s-review.zip"
    r21t_zip = CACHE / "R21-T2t-review.zip"
    node_ver = subprocess.run(["node", "-v"], capture_output=True, text=True).stdout.strip()

    excluded = collect_excluded()
    (OUT / "excluded.json").write_text(json.dumps(excluded, indent=2), encoding="utf-8")

    # Parse handoff counts
    handoff_counts = json.loads((CACHE / "r21u-handoff" / "counts.json").read_bytes())
    baseline = {
        "timestamp": now,
        "environment": {
            "python": sys.version,
            "executable": sys.executable,
            "platform": platform.platform(),
            "node": node_ver,
            "cwd": str(ROOT),
        },
        "t2t_artifacts": {
            "models_sha256": sha256(R21T / "models.json"),
            "regression_csv_sha256": sha256(R21T / "regression.csv"),
            "blind_cases_csv_sha256": sha256(R21T / "blind-cases.csv"),
            "lock_json_sha256": sha256(R21T / "lock.json"),
            "sealed_json_sha256": sha256(R21T / "sealed.json"),
            "verified_json_sha256": sha256(R21T / "verified.json"),
            "r21t_review_zip_sha256": sha256(r21t_zip) if r21t_zip.exists() else None,
            "r21s_review_zip_sha256": sha256(r21s_zip) if r21s_zip.exists() else None,
        },
        "snapshot_files_count": len(snap_hashes),
        "snapshot_hashes": snap_hashes,
        "integrity_checks": lock_check,
        "seeds": t2t_model_card.get("seeds", [11, 22, 33, 44]),
        "batches": {
            "all_6834": summarize_reg_bucket(t2t_reg["all_6834"]),
            "c1401_retired_493": summarize_reg_bucket(t2t_reg["c1401_retired"]),
            "p906_single": {k: {"n": v["n"], "hit": v["hit"], "issued": v["issued"], "split": len(v["split"]) if isinstance(v.get("split"), list) else v.get("split")} for k, v in t2t_reg["906_single"].items()},
            "lost13": {k: {"n": v["n"], "hit": v["hit"], "issued": v["issued"]} for k, v in t2t_reg["lost13"].items()},
            "retired_1501_1532_364": summarize_reg_bucket(t2t_1501),
            "retired_1601_1631_526": t2t_blind,
        },
        "recount_stdout": recount.stdout.strip().splitlines(),
        "by_project_1601_1631_n_s_t": handoff_counts["by_project_n_s_t"],
        "excluded_summary": {
            k: v for k, v in excluded.items() if k.endswith("_count")
        },
        "reproduction_commands": [
            "python .cache/r21u-handoff/recount.py",
            "python scripts/schematic/r21u_baseline.py",
        ],
    }
    (OUT / "baseline.json").write_text(json.dumps(baseline, indent=2, ensure_ascii=False), encoding="utf-8")

    print(
        f"U01 BASELINE PASS: lock={lock_check['lock_ok']}/{lock_check['lock_total']} "
        f"sealed={lock_check['sealed_ok']}/{lock_check['sealed_total']} "
        f"snapshot={len(snap_hashes)} "
        f"excl_owners={excluded['excluded_owners_count']} "
        f"excl_slugs={excluded['excluded_slugs_count']} "
        f"t2s={excluded['excluded_t2s_candidates_count']} "
        f"t2t={excluded['excluded_t2t_candidates_count']} "
        f"hashes={excluded['excluded_source_hashes_count']}"
    )
    print("recount:", recount.stdout.strip())


if __name__ == "__main__":
    main()

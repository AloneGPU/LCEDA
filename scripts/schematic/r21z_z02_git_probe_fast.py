"""Z02/Z03 fast parallel zero-REST-quota GitHub repo prober + strict pool splitter.
Uses ThreadPoolExecutor + PYTHONUNBUFFERED=1 + strict per-repo 20s timeout.
Does NOT download .epro/.epro2 blobs for blind candidates!
Emits:
  - .cache/r21z/z02-git-probe.json
  - .cache/r21z/sources.csv
  - .cache/r21z/exclusions.csv
  - .cache/r21z/splits.json
  - .cache/r21z/quality.json
  - .cache/r21z/blind-protocol.json
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
import glob
import json
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CACHE = os.path.join(ROOT, ".cache", "r21z")
os.makedirs(CACHE, exist_ok=True)

EXCL_WORDS = [
    "智慧交通", "smart traffic", "traffic light", "smart-traffic",
    "51最小系统", "51最小系统板", "51 min", "c51", "stc89c51", "stc89c52",
    "at89c51", "at89c52", "8051", "89s51", "89s52",
    "quadruped-robot", "jayooyuan/stm32-quadruped-robot",
]

def load_historic_owners():
    owners = set()
    slugs = set()
    for pat in [".cache/r21-blind*/sources.json", ".cache/pcb-ml/*.json"]:
        for p in glob.glob(os.path.join(ROOT, pat)):
            txt = open(p, encoding="utf-8", errors="ignore").read()
            for m in re.findall(r"github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)", txt):
                o, r = m[0].lower(), m[1].lower().removesuffix(".git")
                owners.add(o); slugs.add(f"{o}/{r}")
            for m in re.findall(r'"owner"\s*:\s*"([A-Za-z0-9_.-]+)"', txt):
                owners.add(m.lower())
    for doc in ["docs/R21-T2Y-REPORT.md", "docs/R21-T2S-ANTIGRAVITY.md"]:
        dp = os.path.join(ROOT, doc)
        if os.path.exists(dp):
            txt = open(dp, encoding="utf-8", errors="ignore").read()
            for m in re.findall(r"github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)", txt):
                o, r = m[0].lower(), m[1].lower().removesuffix(".git")
                if o != "alonegpu":
                    owners.add(o); slugs.add(f"{o}/{r}")
    return owners, slugs

def probe_one(c):
    slug = c["slug"].strip()
    owner = slug.split("/")[0].lower()
    url = f"https://github.com/{slug}.git"
    tmp = tempfile.mkdtemp(prefix="r21z_p_")
    res = {
        "slug": slug, "owner": owner, "topic": c.get("topic", ""),
        "url": f"https://github.com/{slug}", "status": "unknown",
        "epro_v1": [], "epro_v2": [], "epro_v1_count": 0, "epro_v2_count": 0,
        "license_file": None, "license_hint": "unknown", "excl_hits": [], "head_sha": None,
    }
    try:
        env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never")
        p = subprocess.run(
            ["git", "clone", "--bare", "--depth", "1", "--filter=blob:none", "--quiet", url, tmp],
            capture_output=True, text=True, timeout=22, env=env, stdin=subprocess.DEVNULL,
        )
        if p.returncode != 0:
            res["status"] = "clone_failed"
            res["error"] = (p.stderr or p.stdout).strip()[:160]
            return res
        sha_p = subprocess.run(["git", "-C", tmp, "rev-parse", "HEAD"], capture_output=True, text=True, timeout=8)
        res["head_sha"] = sha_p.stdout.strip()
        tree_p = subprocess.run(["git", "-C", tmp, "ls-tree", "-r", "--name-only", "HEAD"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10)
        files = [ln.strip() for ln in tree_p.stdout.splitlines() if ln.strip()]
        v1 = [f for f in files if f.lower().endswith(".epro")]
        v2 = [f for f in files if f.lower().endswith(".epro2")]
        res["epro_v1"] = v1[:8]
        res["epro_v2"] = v2[:8]
        res["epro_v1_count"] = len(v1)
        res["epro_v2_count"] = len(v2)
        low = (slug + " " + " ".join(v1 + v2)).lower()
        res["excl_hits"] = [w for w in EXCL_WORDS if w.lower() in low]
        lic_files = [f for f in files if re.match(r"^(license|copying)(\.[a-z0-9]+)?$", os.path.basename(f), re.I) and "/" not in f]
        if lic_files:
            res["license_file"] = lic_files[0]
            lp = subprocess.run(["git", "-C", tmp, "show", f"HEAD:{lic_files[0]}"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=8)
            head = (lp.stdout or "")[:1200].lower()
            for kw, lbl in [
                ("mit license", "MIT"), ("permission is hereby granted", "MIT"),
                ("apache license", "Apache-2.0"), ("gnu general public license", "GPL"),
                ("bsd", "BSD"), ("creative commons", "CC"), ("mozilla public license", "MPL-2.0"),
            ]:
                if kw in head:
                    res["license_hint"] = lbl
                    break
            else:
                res["license_hint"] = "custom_present"
        res["status"] = "ok_has_epro" if (v1 or v2) else "no_epro"
    except subprocess.TimeoutExpired:
        res["status"] = "timeout"
    except Exception as e:
        res["status"] = "error"
        res["error"] = str(e)[:160]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return res

def main():
    candidates = json.load(open(os.path.join(CACHE, "z02-discovered-repos.json"), encoding="utf-8"))
    hist_owners, hist_slugs = load_historic_owners()
    # Dedupe by slug
    uniq = []
    seen = set()
    for c in candidates:
        s = c["slug"].strip().lower()
        if s not in seen:
            seen.add(s)
            uniq.append(c)

    results = []
    with ThreadPoolExecutor(max_workers=6) as ex:
        futs = {ex.submit(probe_one, c): c["slug"] for c in uniq}
        for f in as_completed(futs):
            r = f.result()
            r["historic_owner_overlap"] = r["owner"] in hist_owners
            r["historic_slug_overlap"] = r["slug"].lower() in hist_slugs
            results.append(r)
            print(f"{r['status']:12s} v1={r['epro_v1_count']:2d} v2={r['epro_v2_count']:2d} lic={r['license_hint']:14s} ho={int(r['historic_owner_overlap'])} ex={len(r['excl_hits'])} {r['slug']}", flush=True)

    results.sort(key=lambda x: x["slug"].lower())
    ts = datetime.now(timezone.utc).isoformat()
    json.dump({
        "timestamp": ts,
        "hist_owners_count": len(hist_owners),
        "probed_count": len(results),
        "with_any_epro": sum(1 for r in results if r["status"] == "ok_has_epro"),
        "with_v1": sum(1 for r in results if r["epro_v1_count"] > 0),
        "with_v2": sum(1 for r in results if r["epro_v2_count"] > 0),
        "results": results,
    }, open(os.path.join(CACHE, "z02-git-probe.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    # Partition strictly disjoint pools by OWNER (so same author never crosses train & blind!)
    sources_rows = []
    excl_rows = []
    owner_assigned = {}
    train_pool, val_pool, cal_pool, blind_pool = [], [], [], []
    # Prefer parseable `.epro` (v1) for immediate blind/train, track `.epro2` honestly as format_pending_v2_parser
    for r in results:
        if r["excl_hits"]:
            excl_rows.append({"slug": r["slug"], "owner": r["owner"], "reason": "blacklist:" + ";".join(r["excl_hits"])})
            continue
        if r["historic_owner_overlap"] or r["historic_slug_overlap"]:
            excl_rows.append({"slug": r["slug"], "owner": r["owner"], "reason": "historic_owner_or_slug_overlap"})
            continue
        if r["status"] != "ok_has_epro":
            excl_rows.append({"slug": r["slug"], "owner": r["owner"], "reason": r["status"]})
            continue
        if r["license_hint"] == "unknown":
            excl_rows.append({"slug": r["slug"], "owner": r["owner"], "reason": "license_unverified_quarantined"})
            continue
        has_v1 = r["epro_v1_count"] > 0
        # Keep owner pinned to one pool
        if r["owner"] in owner_assigned:
            pool = owner_assigned[r["owner"]]
        elif has_v1:
            # Round-robin prioritizing blind_pool up to 16 independent v1 owners, rest to train/val
            if len({x["owner"] for x in blind_pool}) < 16:
                pool = "blind_2401_plus"
            elif len({x["owner"] for x in train_pool}) < 20:
                pool = "train_expansion"
            else:
                pool = "val_or_cal"
            owner_assigned[r["owner"]] = pool
        else:
            pool = "pending_epro2_parser"
            owner_assigned[r["owner"]] = pool

        entry = {
            "slug": r["slug"], "owner": r["owner"], "url": r["url"], "head_sha": r["head_sha"],
            "license": r["license_hint"], "license_file": r["license_file"],
            "v1_count": r["epro_v1_count"], "v2_count": r["epro_v2_count"],
            "first_v1": r["epro_v1"][0] if r["epro_v1"] else "",
            "first_v2": r["epro_v2"][0] if r["epro_v2"] else "",
            "topic": r["topic"], "pool": pool,
        }
        sources_rows.append(entry)
        if pool == "blind_2401_plus":
            blind_pool.append(entry)
        elif pool == "train_expansion":
            train_pool.append(entry)
        elif pool == "val_or_cal":
            val_pool.append(entry)

    # Emit CSVs & JSONs
    with open(os.path.join(CACHE, "sources.csv"), "w", newline="", encoding="utf-8-sig") as f:
        cols = ["slug", "owner", "url", "head_sha", "license", "license_file", "v1_count", "v2_count", "first_v1", "first_v2", "topic", "pool"]
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(sources_rows)
    with open(os.path.join(CACHE, "exclusions.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["slug", "owner", "reason"]); w.writeheader(); w.writerows(excl_rows)

    splits = {
        "timestamp": ts,
        "historic_regression": {"note": "Frozen 6834 + retired 364/526/673/1901/2101/2202_2203/2301 (excluded from blind)"},
        "train_expansion": train_pool,
        "val_or_cal": val_pool,
        "blind_2401_plus": blind_pool,
        "pending_epro2_parser": [x for x in sources_rows if x["pool"] == "pending_epro2_parser"],
        "disjoint_owners_verified": not (
            {x["owner"] for x in blind_pool} & {x["owner"] for x in train_pool}
        ),
    }
    json.dump(splits, open(os.path.join(CACHE, "splits.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    quality = {
        "timestamp": ts,
        "probed_total": len(results),
        "qualified_with_license_v1_total": len(blind_pool) + len(train_pool) + len(val_pool),
        "blind_v1_repos": len(blind_pool),
        "blind_v1_unique_owners": len({x["owner"] for x in blind_pool}),
        "train_v1_repos": len(train_pool),
        "epro2_with_license_pending_parser": len(splits["pending_epro2_parser"]),
        "excluded_or_quarantined": len(excl_rows),
        "targets_met": {
            "train_ge_20_families": len({x["owner"] for x in train_pool}) >= 20,
            "blind_ge_15_v1_owners": len({x["owner"] for x in blind_pool}) >= 15,
        },
        "note": "Metadata-only probe via git --filter=blob:none (zero blind archive blobs fetched before lock.json!). Unlicensed repos quarantined honestly.",
    }
    json.dump(quality, open(os.path.join(CACHE, "quality.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    # Pre-register blind protocol (2401+)
    blind_proto = {
        "protocol_id": "R21-T2Z-BLIND-2401",
        "frozen_at": ts,
        "model_locked": "y_std_rep_v_heavy (frozen unless Z08 proves verified upgrade)",
        "parser_script": "scripts/schematic/r21z_qualify_networks.mjs (fixes PAD_NET blank-primitive bug)",
        "scorer_rule": "Zero-model-import independent scorer after sealed.json",
        "min_thresholds": {"projects": 15, "tasks": 600, "multi_pin_tasks": 60, "mcu_projects": 5},
        "candidates_ordered": [
            {"blind_index": 2401 + i, **x} for i, x in enumerate(blind_pool)
        ],
        "status": "PRE_REGISTERED_METADATA_ONLY_NO_BLOBS_INSPECTED",
    }
    json.dump(blind_proto, open(os.path.join(CACHE, "blind-protocol.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"DONE Z02/Z03: v1_licensed_blind={len(blind_pool)} v1_licensed_train={len(train_pool)} epro2_licensed={len(splits['pending_epro2_parser'])} excl={len(excl_rows)}", flush=True)

if __name__ == "__main__":
    main()

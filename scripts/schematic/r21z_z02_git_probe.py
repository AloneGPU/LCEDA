"""Z02/Z03 zero-REST-quota GitHub repo prober using git clone --bare --depth 1 --filter=blob:none.
Only inspects tree paths & LICENSE headers (does NOT download .epro/.epro2 blobs for blind candidates!).
Also audits historic owners/hashes/exclusions to keep train & blind pools strictly disjoint.
"""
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
    "quadruped-robot", "jayooyuan/stm32-quadruped-robot",  # 2301 permanently retired from blind
]

def load_historic_owners_and_slugs():
    owners = set()
    slugs = set()
    for pat in [
        ".cache/r21-blind*/**/sources.json",
        ".cache/r21-blind*/sources.json",
        ".cache/r21*/**/sources.json",
        ".cache/r21*/**/*sources*.json",
        ".cache/pcb-ml/*.json",
    ]:
        for p in glob.glob(os.path.join(ROOT, pat), recursive=True):
            try:
                txt = open(p, encoding="utf-8", errors="ignore").read()
            except OSError:
                continue
            for m in re.findall(r"github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)", txt):
                o, r = m[0].lower(), m[1].lower().removesuffix(".git")
                owners.add(o)
                slugs.add(f"{o}/{r}")
            for m in re.findall(r'"repo"\s*:\s*"([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)"', txt):
                o, r = m[0].lower(), m[1].lower().removesuffix(".git")
                owners.add(o)
                slugs.add(f"{o}/{r}")
            for m in re.findall(r'"owner"\s*:\s*"([A-Za-z0-9_.-]+)"', txt):
                owners.add(m.lower())
    # Also scan local-sources.json file names / paths for known owners
    # Explicitly add known 2201-2301 owners if present in docs
    for doc in ["docs/R21-T2Y-REPORT.md", "docs/R21-T2S-ANTIGRAVITY.md"]:
        dp = os.path.join(ROOT, doc)
        if os.path.exists(dp):
            txt = open(dp, encoding="utf-8", errors="ignore").read()
            for m in re.findall(r"github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)", txt):
                o, r = m[0].lower(), m[1].lower().removesuffix(".git")
                if o not in ("alonegpu",):
                    owners.add(o)
                    slugs.add(f"{o}/{r}")
    return owners, slugs

def check_excl(text):
    low = text.lower()
    hits = [w for w in EXCL_WORDS if w.lower() in low]
    return hits

def probe_repo(slug, topic):
    url = f"https://github.com/{slug}.git"
    tmp = tempfile.mkdtemp(prefix="r21z_probe_")
    res = {
        "slug": slug,
        "owner": slug.split("/")[0].lower(),
        "topic": topic,
        "url": f"https://github.com/{slug}",
        "status": "unknown",
        "epro_v1": [],
        "epro_v2": [],
        "license_file": None,
        "license_hint": "unknown",
        "excl_hits": [],
        "head_sha": None,
        "error": None,
    }
    try:
        env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
        p = subprocess.run(
            ["git", "clone", "--bare", "--depth", "1", "--filter=blob:none", "--quiet", url, tmp],
            capture_output=True, text=True, timeout=35, env=env,
        )
        if p.returncode != 0:
            res["status"] = "clone_failed"
            res["error"] = (p.stderr or p.stdout).strip()[:200]
            return res
        sha_p = subprocess.run(["git", "-C", tmp, "rev-parse", "HEAD"], capture_output=True, text=True, timeout=10)
        res["head_sha"] = sha_p.stdout.strip()
        tree_p = subprocess.run(["git", "-C", tmp, "ls-tree", "-r", "--name-only", "HEAD"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15)
        files = [ln.strip() for ln in tree_p.stdout.splitlines() if ln.strip()]
        res["total_files"] = len(files)
        v1 = [f for f in files if f.lower().endswith(".epro")]
        v2 = [f for f in files if f.lower().endswith(".epro2")]
        res["epro_v1"] = v1[:12]
        res["epro_v2"] = v2[:12]
        res["epro_v1_count"] = len(v1)
        res["epro_v2_count"] = len(v2)
        res["excl_hits"] = check_excl(slug + " " + " ".join(v1 + v2))
        lic_files = [f for f in files if re.match(r"^(license|copying)(\.[a-z0-9]+)?$", os.path.basename(f), re.I) and "/" not in f]
        if lic_files:
            res["license_file"] = lic_files[0]
            lp = subprocess.run(["git", "-C", tmp, "show", f"HEAD:{lic_files[0]}"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15)
            head = (lp.stdout or "")[:1200].lower()
            if "mit license" in head or "permission is hereby granted, free of charge" in head:
                res["license_hint"] = "MIT"
            elif "apache license" in head:
                res["license_hint"] = "Apache-2.0"
            elif "gnu general public license" in head or "gpl" in head:
                res["license_hint"] = "GPL"
            elif "bsd" in head or "redistribution and use in source and binary forms" in head:
                res["license_hint"] = "BSD"
            elif "creative commons" in head or "cc-by" in head:
                res["license_hint"] = "CC"
            elif "mozilla public license" in head:
                res["license_hint"] = "MPL-2.0"
            else:
                res["license_hint"] = "custom_present"
        if v1 or v2:
            res["status"] = "ok_has_epro"
        else:
            res["status"] = "no_epro"
    except subprocess.TimeoutExpired:
        res["status"] = "timeout"
        res["error"] = "git probe timeout"
    except Exception as e:
        res["status"] = "error"
        res["error"] = str(e)[:200]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return res

def main():
    disc_path = os.path.join(CACHE, "z02-discovered-repos.json")
    candidates = json.load(open(disc_path, encoding="utf-8"))
    hist_owners, hist_slugs = load_historic_owners_and_slugs()
    results = []
    seen_slug = set()
    for c in candidates:
        slug = c["slug"].strip()
        if slug.lower() in seen_slug:
            continue
        seen_slug.add(slug.lower())
        r = probe_repo(slug, c.get("topic", ""))
        r["historic_owner_overlap"] = r["owner"] in hist_owners
        r["historic_slug_overlap"] = slug.lower() in hist_slugs
        results.append(r)
        print(f"{r['status']:14s} v1={r.get('epro_v1_count',0):2d} v2={r.get('epro_v2_count',0):2d} lic={r['license_hint']:14s} hist_own={int(r['historic_owner_overlap'])} excl={len(r['excl_hits'])} {slug}")

    out_json = os.path.join(CACHE, "z02-git-probe.json")
    json.dump({
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "hist_owners_count": len(hist_owners),
        "hist_owners": sorted(hist_owners),
        "probed_count": len(results),
        "with_v1": sum(1 for r in results if r.get("epro_v1_count", 0) > 0),
        "with_v2": sum(1 for r in results if r.get("epro_v2_count", 0) > 0),
        "with_any_epro": sum(1 for r in results if r["status"] == "ok_has_epro"),
        "results": results,
    }, open(out_json, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"SAVED {out_json}: any={sum(1 for r in results if r['status']=='ok_has_epro')}, v1={sum(1 for r in results if r.get('epro_v1_count',0)>0)}, v2={sum(1 for r in results if r.get('epro_v2_count',0)>0)}")

if __name__ == "__main__":
    main()

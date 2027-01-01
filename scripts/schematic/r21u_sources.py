"""R21 T2u U09 metadata-only discovery of brand-new unique-owner .epro2 repos (1701+).

Strictly excludes ALL prior owners across 1..1631, r21-unit1, AND ALL r21n..r21t
trees (including ALL 32 T2s + ALL 31 T2t candidates!), SKIPPING r21u itself.
Uses unexplored pages/slices of high-yield EasyEDA Pro / JLCPCB / 嘉立创EDA专业版 queries
with 7s spacing, verifying GIT_NO_LAZY_FETCH=1 cat-file -e <blob> != 0.
"""
import concurrent.futures
import json
import os
import re
import subprocess
import time
import urllib.parse
import urllib.request
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21n_run import forbid_re
from r21s_sources import BAD, CACHE

D = CACHE / "r21u"
D.mkdir(parents=True, exist_ok=True)
TREES = D / "trees"
TREES.mkdir(parents=True, exist_ok=True)


def collect_t2u_excluded_owners():
    excl = set()
    excl_json = D / "excluded.json"
    if excl_json.exists():
        excl.update(o.lower() for o in json.loads(excl_json.read_bytes()).get("excluded_owners", []))
    for lock_p in CACHE.glob("r21*/lock.json"):
        if lock_p.parent == D:
            continue
        for p in json.loads(lock_p.read_bytes()).get("projects", []):
            if "slug" in p:
                excl.add(p["slug"].split("/")[0].lower())
    for av in CACHE.glob("r21*/available*.json"):
        if av.parent == D:
            continue
        try:
            arr = json.loads(av.read_bytes())
            if isinstance(arr, list):
                for x in arr:
                    if isinstance(x, dict) and "slug" in x:
                        excl.add(x["slug"].split("/")[0].lower())
        except Exception:
            pass
    for d in CACHE.glob("r21*"):
        if d == D:
            continue
        td = d / "trees"
        if td.exists():
            for t in td.glob("*.git"):
                excl.add(t.name.split("__")[0].lower())
    return excl


def inspect_tree(x):
    slug = x["full_name"]
    git = TREES / (slug.replace("/", "__") + ".git")

    def run(*a, timeout=20):
        return subprocess.check_output(["git", *a], timeout=timeout, stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")

    try:
        if not (git / "HEAD").exists():
            run("clone", "--bare", "--depth=1", "--filter=blob:none", "--single-branch", f"https://github.com/{slug}.git", str(git), timeout=22)
        paths = run("--git-dir=" + str(git), "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "HEAD", timeout=15).splitlines()
        if any(BAD.search(p) and not re.search(r"backup|ProDoc_", p, re.I) for p in paths):
            return None
        ps = [p for p in paths if p.lower().endswith(".epro2") and not BAD.search(p) and not forbid_re.search(p)]
        if not ps:
            return None
        chosen = min(ps, key=lambda p: (len(p), p))
        commit = run("--git-dir=" + str(git), "rev-parse", "HEAD", timeout=10).strip()
        blob = run("--git-dir=" + str(git), "rev-parse", f"{commit}:{chosen}", timeout=10).strip()
        rc = subprocess.run(
            ["git", "--git-dir=" + str(git), "cat-file", "-e", blob],
            env=dict(os.environ, GIT_NO_LAZY_FETCH="1"),
            stderr=subprocess.DEVNULL,
        ).returncode
        if rc == 0:
            return None
        return dict(
            slug=slug,
            gitDir=git.as_posix(),
            commit=commit,
            blob=blob,
            path=chosen,
            epro2_count=len(ps),
            license=(x.get("license") or {}).get("spdx_id", "unknown"),
            pushed_at=x.get("pushed_at"),
            blob_local_before_lock=False,
        )
    except Exception:
        return None


def main():
    old = collect_t2u_excluded_owners()
    existing = json.loads((D / "available.json").read_bytes()) if (D / "available.json").exists() else []
    for r in existing:
        old.add(r["slug"].split("/")[0].lower())
    for t in TREES.glob("*.git"):
        old.add(t.name.split("__")[0].lower())
    print(f"T2U DISCOVERY START existing={len(existing)} excluded_owners={len(old)}", flush=True)

    # Unexplored pages/slices across high-yield queries
    queries = [
        ('"JLCPCB" "EasyEDA Pro" in:readme', "updated", "desc", 6),
        ('"JLCPCB" "EasyEDA Pro" in:readme', "stars", "desc", 1),
        ('"EasyEDA Pro" in:readme pushed:2025-06-01..2026-05-31', "updated", "desc", 1),
        ('"EasyEDA Pro" in:readme pushed:2025-06-01..2026-05-31', "updated", "desc", 2),
        ('"EasyEDA Pro" in:readme pushed:2025-06-01..2026-05-31', "updated", "desc", 3),
        ('"EasyEDA Pro" in:readme pushed:>2026-06-01', "updated", "desc", 6),
        ('"EasyEDA Pro" in:readme pushed:>2026-06-01', "updated", "desc", 7),
        ('"EasyEDA Pro" in:readme pushed:>2026-06-01', "updated", "desc", 8),
        ('"嘉立创EDA专业版" in:readme pushed:2025-01-01..2026-05-31', "updated", "desc", 1),
        ('"嘉立创EDA专业版" in:readme pushed:2025-01-01..2026-05-31', "updated", "desc", 2),
        ('"嘉立创EDA专业版" in:readme pushed:2025-01-01..2026-05-31', "updated", "desc", 3),
        ('"嘉立创EDA专业版" in:readme pushed:>2026-06-01', "updated", "desc", 8),
        ('"嘉立创EDA专业版" in:readme pushed:>2026-06-01', "updated", "desc", 9),
        ('"立创EDA专业版" in:readme pushed:>2026-01-01', "updated", "desc", 4),
        ('"立创EDA专业版" in:readme pushed:>2026-01-01', "updated", "desc", 5),
        ('"立创EDA专业版" in:readme pushed:>2026-01-01', "updated", "desc", 6),
        ('"EasyEDA Pro" "hardware" in:readme', "stars", "desc", 2),
        ('"EasyEDA Pro" "hardware" in:readme', "stars", "desc", 3),
        ('"EasyEDA Pro" "RP2040" in:readme', "updated", "desc", 1),
        ('"EasyEDA Pro" "CAN" in:readme', "updated", "desc", 1),
        ('"嘉立创EDA专业版" "PCB" in:readme', "stars", "desc", 1),
        ('"嘉立创EDA专业版" "PCB" in:readme', "stars", "desc", 2),
    ]
    pool = {}
    for qi, (q, sort, order, page) in enumerate(queries):
        if qi > 0:
            time.sleep(7.0)
        params = dict(q=q, per_page=100, sort=sort, order=order, page=page)
        url = "https://api.github.com/search/repositories?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url, headers={"User-Agent": "LCEDA-R21U-DISC/1.0", "Accept": "application/vnd.github+json"})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = json.loads(resp.read().decode("utf-8"))
                items = body.get("items", [])
                tot = body.get("total_count")
            added = 0
            for x in items:
                owner = x["owner"]["login"].lower()
                if (
                    owner not in old
                    and owner not in pool
                    and not x.get("fork")
                    and not x.get("archived")
                    and not BAD.search(x["full_name"] + " " + (x.get("description") or ""))
                    and not forbid_re.search(x["full_name"])
                ):
                    pool[owner] = x
                    added += 1
            print(f"[{qi+1}/{len(queries)}] {q!r} p{page} tot={tot} items={len(items)} new={added} pool={len(pool)}", flush=True)
        except Exception as e:
            print(f"[{qi+1}/{len(queries)}] {q!r} p{page} ERR={e!r}", flush=True)
            if "403" in str(e) or "429" in str(e):
                time.sleep(25)
        if len(pool) >= 600:
            break

    print(f"T2U SCANNING_TREES={len(pool)}", flush=True)
    results = list(existing)
    with concurrent.futures.ThreadPoolExecutor(12) as ex:
        for res in ex.map(inspect_tree, list(pool.values())):
            if res:
                results.append(res)
                (D / "available.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
                print(f"FOUND {len(results)}: {res['slug']} -> {res['path']} (blob={res['blob'][:10]})", flush=True)
            if len(results) >= 32:
                break
    print(f"T2U_DISCOVERY_DONE total_available={len(results)}", flush=True)


if __name__ == "__main__":
    main()

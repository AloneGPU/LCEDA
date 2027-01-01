"""R21 T2v: Unified .epro + .epro2 Metadata-Only Pool Discovery (V03 1801+ & V09 1901+).

Step 1: Immediately scans ALL 162+ already-cloned bare repos in .cache/r21v/trees-pool/ (0 API calls!).
Step 2: Runs focused rate-limit-safe Wave 2 (180s budget, 8.5s spacing) over unexplored queries.
Prefers .epro2 when a repo contains both; accepts .epro (v1) otherwise.
Strictly excludes all 2,393+ prior owners/slugs and blacklist patterns (智慧交通, 51最小系统板).
Partitions discovered unique-owner repos STRICTLY BY METADATA before fetching ANY blobs:
  - .cache/r21v/v03-available.json         (first half, V03 Training 1801+)
  - .cache/r21v/v09-available-frozen.json  (second disjoint half, V09 Blind 1901+)
"""
import concurrent.futures
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21n_run import forbid_re
from r21s_sources import BAD, CACHE

OUT = CACHE / "r21v"
OUT.mkdir(parents=True, exist_ok=True)
TREES = OUT / "trees-pool"
TREES.mkdir(parents=True, exist_ok=True)

BLACKLIST_RX = re.compile(
    r"智慧交通|smart.?traffic|traffic.?light|51.?最小系统|stc89|at89c51|c51.?min|51.?min|51.?core|mcs.?51|8051|51开发板|51单片机",
    re.I,
)
MCU_KW_RX = re.compile(r"stm32|esp32|rp2040|gd32|ch32|nrf52|at32|mcu|fpga|motor|power|buck|ldo|sensor|can|rs485|电池|电源|电机|传感器", re.I)


def load_excluded():
    d = json.loads((OUT / "excluded.json").read_bytes())
    owners = set(o.lower() for o in d.get("excluded_owners", []))
    slugs = set(s.lower() for s in d.get("excluded_slugs", []))
    return owners, slugs


def inspect_existing_tree(git: Path, excl_owners: set, excl_slugs: set):
    if not (git / "HEAD").exists() or "__" not in git.stem:
        return None
    owner, repo = git.stem.split("__", 1)
    if owner.lower() in excl_owners:
        return None
    slug = f"{owner}/{repo}"
    if slug.lower() in excl_slugs:
        return None
    if BAD.search(slug) or BLACKLIST_RX.search(slug) or forbid_re.search(slug):
        return None

    def run(*a, timeout=12):
        return subprocess.check_output(["git", *a], timeout=timeout, stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")

    try:
        paths = run("--git-dir=" + str(git), "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "HEAD").splitlines()
        if any((BAD.search(p) or BLACKLIST_RX.search(p)) and not re.search(r"backup|ProDoc_", p, re.I) for p in paths):
            return None
        e2 = [p for p in paths if p.lower().endswith(".epro2") and not BAD.search(p) and not forbid_re.search(p) and not BLACKLIST_RX.search(p)]
        e1 = [p for p in paths if p.lower().endswith(".epro") and not BAD.search(p) and not forbid_re.search(p) and not BLACKLIST_RX.search(p)]
        ps = e2 if e2 else e1
        if not ps:
            return None
        fmt = "epro2" if e2 else "epro"
        chosen = min(ps, key=lambda p: (len(p), p))
        commit = run("--git-dir=" + str(git), "rev-parse", "HEAD").strip()
        blob = run("--git-dir=" + str(git), "rev-parse", f"{commit}:{chosen}").strip()
        rc = subprocess.run(
            ["git", "--git-dir=" + str(git), "cat-file", "-e", blob],
            env=dict(os.environ, GIT_NO_LAZY_FETCH="1"),
            stderr=subprocess.DEVNULL,
        ).returncode
        if rc == 0:
            return None
        return {
            "slug": slug,
            "gitDir": git.as_posix(),
            "commit": commit,
            "blob": blob,
            "path": chosen,
            "format": fmt,
            "archive_count": len(ps),
            "license": "public_github_cached_tree",
            "mcu_hint": bool(MCU_KW_RX.search(slug + " " + chosen)),
            "source_wave": "cached_trees_162",
        }
    except Exception:
        return None


def inspect_remote(x):
    slug = x["full_name"]
    git = TREES / (slug.replace("/", "__") + ".git")

    def run(*a, timeout=20):
        return subprocess.check_output(["git", *a], timeout=timeout, stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")

    try:
        if not (git / "HEAD").exists():
            run("clone", "--bare", "--depth=1", "--filter=blob:none", "--single-branch", f"https://github.com/{slug}.git", str(git), timeout=20)
        paths = run("--git-dir=" + str(git), "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "HEAD", timeout=12).splitlines()
        if any((BAD.search(p) or BLACKLIST_RX.search(p)) and not re.search(r"backup|ProDoc_", p, re.I) for p in paths):
            return None
        e2 = [p for p in paths if p.lower().endswith(".epro2") and not BAD.search(p) and not forbid_re.search(p) and not BLACKLIST_RX.search(p)]
        e1 = [p for p in paths if p.lower().endswith(".epro") and not BAD.search(p) and not forbid_re.search(p) and not BLACKLIST_RX.search(p)]
        ps = e2 if e2 else e1
        if not ps:
            return None
        fmt = "epro2" if e2 else "epro"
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
        desc = (x.get("description") or "")[:160]
        return {
            "slug": slug,
            "gitDir": git.as_posix(),
            "commit": commit,
            "blob": blob,
            "path": chosen,
            "format": fmt,
            "archive_count": len(ps),
            "license": (x.get("license") or {}).get("spdx_id", "unknown"),
            "pushed_at": x.get("pushed_at"),
            "description": desc,
            "mcu_hint": bool(MCU_KW_RX.search(slug + " " + desc + " " + chosen)),
            "source_wave": "wave2_search",
        }
    except Exception:
        return None


def main():
    t_start = time.time()
    excl_owners, excl_slugs = load_excluded()
    results = []
    seen_owners = set()

    # Step 1: Scan ALL already-cloned trees in trees-pool/ (zero API calls!)
    existing_gits = sorted(TREES.glob("*.git"))
    print(f"STEP 1: Scanning {len(existing_gits)} already-cloned trees (excluded_owners={len(excl_owners)})...", flush=True)
    with concurrent.futures.ThreadPoolExecutor(10) as ex:
        for res in ex.map(lambda g: inspect_existing_tree(g, excl_owners, excl_slugs), existing_gits):
            if res:
                own = res["slug"].split("/")[0].lower()
                if own in seen_owners:
                    continue
                seen_owners.add(own)
                results.append(res)
    print(f"STEP 1 DONE: harvested {len(results)} repos (epro2={sum(r['format']=='epro2' for r in results)}, epro={sum(r['format']=='epro' for r in results)}) in {time.time()-t_start:.1f}s", flush=True)

    # Step 2: Focused Wave 2 GitHub search (up to 160s budget) to reach ~50-55 unique-owner repos
    already_cloned_owners = {g.stem.split("__")[0].lower() for g in existing_gits if "__" in g.stem}
    queries = [
        ('"oshwhub.com" in:readme pushed:2024-01-01..2024-05-31', "updated", "desc", 1),
        ('"oshwhub.com" in:readme pushed:>2026-01-01', "updated", "desc", 3),
        ('"oshwhub.com" in:readme pushed:>2026-01-01', "updated", "desc", 4),
        ('"ProPrj_" in:readme', "updated", "desc", 1),
        ('"立创EDA" "STM32" in:readme', "updated", "desc", 1),
        ('"立创EDA" "ESP32" in:readme', "updated", "desc", 1),
        ('"EasyEDA Pro" in:readme pushed:2025-06-01..2025-12-31', "updated", "desc", 1),
        ('"嘉立创EDA" "PCB" in:readme pushed:2025-01-01..2025-12-31', "updated", "desc", 1),
    ]
    pool = {}
    if len(results) < 55:
        for qi, (q, sort, order, page) in enumerate(queries):
            if time.time() - t_start > 140:
                break
            if qi > 0:
                time.sleep(8.5)
            url = "https://api.github.com/search/repositories?" + urllib.parse.urlencode(dict(q=q, per_page=100, sort=sort, order=order, page=page))
            req = urllib.request.Request(url, headers={"User-Agent": "LCEDA-R21V-W2/1.0", "Accept": "application/vnd.github+json"})
            try:
                with urllib.request.urlopen(req, timeout=18) as resp:
                    body = json.loads(resp.read().decode("utf-8"))
                    items = body.get("items", [])
                    rem = resp.headers.get("X-RateLimit-Remaining", "?")
                added = 0
                for x in items:
                    owner = x["owner"]["login"].lower()
                    slug = x["full_name"].lower()
                    desc = x.get("description") or ""
                    if (
                        owner not in excl_owners
                        and owner not in already_cloned_owners
                        and owner not in seen_owners
                        and owner not in pool
                        and slug not in excl_slugs
                        and not x.get("fork")
                        and not x.get("archived")
                        and not BAD.search(slug + " " + desc)
                        and not BLACKLIST_RX.search(slug + " " + desc)
                        and not forbid_re.search(slug)
                    ):
                        pool[owner] = x
                        added += 1
                print(f"[W2 {qi+1}/{len(queries)}] rem={rem} {q!r} p{page} items={len(items)} new={added} pool={len(pool)}", flush=True)
            except urllib.error.HTTPError as e:
                print(f"[W2 {qi+1}/{len(queries)}] HTTP {e.code} skipping", flush=True)
                if e.code in (403, 429):
                    break
            except Exception as e:
                print(f"[W2 {qi+1}/{len(queries)}] ERR={e!r}", flush=True)
            if len(pool) >= 220:
                break

    if pool:
        print(f"STEP 2: Scanning {len(pool)} new Wave-2 candidate trees...", flush=True)
        with concurrent.futures.ThreadPoolExecutor(12) as ex:
            for res in ex.map(inspect_remote, list(pool.values())[:220]):
                if res:
                    own = res["slug"].split("/")[0].lower()
                    if own in seen_owners:
                        continue
                    seen_owners.add(own)
                    results.append(res)
                    print(f"FOUND {len(results)}: {res['slug']} [{res['format']}] mcu={res['mcu_hint']} -> {res['path']}", flush=True)
                if len(results) >= 55:
                    break

    # Save full pool & partition STRICTLY BY METADATA before fetching ANY blobs
    (OUT / "pool-discovered.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    mcu_yes = [r for r in results if r.get("mcu_hint")]
    mcu_no = [r for r in results if not r.get("mcu_hint")]
    v03, v09 = [], []
    for idx, item in enumerate(mcu_yes):
        (v03 if idx % 2 == 0 else v09).append(item)
    for idx, item in enumerate(mcu_no):
        (v03 if idx % 2 == 0 else v09).append(item)
    v03 = v03[:28]
    v09 = v09[:28]
    assert not ({x["slug"].split("/")[0].lower() for x in v03} & {x["slug"].split("/")[0].lower() for x in v09})
    (OUT / "v03-available.json").write_text(json.dumps(v03, indent=2, ensure_ascii=False), encoding="utf-8")
    (OUT / "v09-available-frozen.json").write_text(json.dumps(v09, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"POOL COMPLETE total={len(results)} (epro2={sum(r['format']=='epro2' for r in results)}, epro={sum(r['format']=='epro' for r in results)})")
    print(f"  v03={len(v03)} (mcu={sum(x['mcu_hint'] for x in v03)}) | v09={len(v09)} (mcu={sum(x['mcu_hint'] for x in v09)}) elapsed={time.time()-t_start:.1f}s")


if __name__ == "__main__":
    main()

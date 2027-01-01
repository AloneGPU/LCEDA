"""R21 T2w W04: Multi-Query Rate-Limit-Safe Real .epro/.epro2 Pool Discovery.

Strictly excludes ALL 2,407 owners / 2,086 slugs in .cache/r21w/excluded.json
(including 1..1906, V03, V09, smart traffic, 51 min-system) BEFORE reading any blobs.
Uses fresh date-sliced Chinese/English GitHub search queries (7.5s spacing) + GitLab check.
Prioritizes populating:
  - .cache/r21w/w09-available-frozen.json (2101+ blind pool, target >=25 candidates)
  - .cache/r21w/w03-available.json        (2001+ training expansion pool)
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

W = CACHE / "r21w"
W.mkdir(parents=True, exist_ok=True)
TREES = W / "trees-pool"
TREES.mkdir(parents=True, exist_ok=True)

BLACKLIST_RX = re.compile(
    r"智慧交通|smart.?traffic|traffic.?light|51.?最小系统|stc89|at89c51|c51.?min|51.?min|51.?core|mcs.?51|8051|51开发板|51单片机",
    re.I,
)
MCU_KW_RX = re.compile(r"stm32|esp32|rp2040|gd32|ch32|nrf52|at32|mcu|fpga|motor|foc|bms|power|buck|ldo|sensor|can|rs485|电池|电源|电机|电调|飞控|传感器", re.I)


def load_excluded():
    d = json.loads((W / "excluded.json").read_bytes())
    return (
        set(o.lower() for o in d.get("excluded_owners", [])),
        set(s.lower() for s in d.get("excluded_slugs", [])),
        set(d.get("excluded_blobs", [])),
    )


def inspect_remote(x):
    slug = x["full_name"]
    git = TREES / (slug.replace("/", "__") + ".git")
    clone_url = x.get("clone_url") or f"https://github.com/{slug}.git"

    def run(*a, timeout=20):
        return subprocess.check_output(["git", *a], timeout=timeout, stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")

    try:
        if not (git / "HEAD").exists():
            run("clone", "--bare", "--depth=1", "--filter=blob:none", "--single-branch", clone_url, str(git), timeout=22)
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
            "license": x.get("license_spdx", "unknown"),
            "pushed_at": x.get("pushed_at"),
            "description": desc,
            "mcu_hint": bool(MCU_KW_RX.search(slug + " " + desc + " " + chosen)),
            "source_wave": x.get("source_wave", "w04_github"),
        }
    except Exception:
        return None


def main():
    t0 = time.time()
    excl_owners, excl_slugs, excl_blobs = load_excluded()
    # Also avoid re-cloning repos already in r21v/trees-pool
    v_trees = CACHE / "r21v" / "trees-pool"
    v_cloned = {g.stem.split("__")[0].lower() for g in v_trees.glob("*.git") if "__" in g.stem} if v_trees.exists() else set()
    print(f"W04 START: excl_owners={len(excl_owners)} excl_slugs={len(excl_slugs)} v_cloned={len(v_cloned)}", flush=True)

    pool = {}
    queries = [
        # Fresh queries & date slices not exhausted in V03
        ('"epro2" in:readme', "updated", "desc", 1),
        ('"立创EDA" "电源" in:readme', "updated", "desc", 1),
        ('"立创EDA" "传感器" in:readme', "updated", "desc", 1),
        ('"立创EDA" "扩展板" in:readme', "updated", "desc", 1),
        ('"立创EDA" "开发板" in:readme', "updated", "desc", 1),
        ('"立创EDA" "电机" in:readme', "updated", "desc", 1),
        ('"立创EDA" "CAN" in:readme', "updated", "desc", 1),
        ('"立创EDA" "RS485" in:readme', "updated", "desc", 1),
        ('"立创EDA" "RP2040" in:readme', "updated", "desc", 1),
        ('"立创EDA" "CH32" in:readme', "updated", "desc", 1),
        ('"立创EDA" "GD32" in:readme', "updated", "desc", 1),
        ('"立创EDA" "FOC" in:readme', "updated", "desc", 1),
        ('"立创EDA" "BMS" in:readme', "updated", "desc", 1),
        ('"嘉立创EDA" "原理图" in:readme', "updated", "desc", 1),
        ('"嘉立创EDA" "STM32" in:readme', "updated", "desc", 1),
        ('"嘉立创EDA" "ESP32" in:readme', "updated", "desc", 1),
        ('"嘉立创EDA" "Type-C" in:readme', "updated", "desc", 1),
        ('"EasyEDA Pro" "STM32" in:readme', "updated", "desc", 1),
        ('"EasyEDA Pro" "ESP32" in:readme', "updated", "desc", 1),
        ('"EasyEDA Pro" "PCB" in:readme pushed:2024-06-01..2025-05-31', "updated", "desc", 1),
        ('"EasyEDA Pro" "schematic" in:readme', "updated", "desc", 1),
        ('"oshwhub.com" in:readme pushed:2023-01-01..2023-12-31', "updated", "desc", 1),
        ('"oshwhub.com" in:readme pushed:2024-06-01..2024-12-31', "updated", "desc", 1),
        ('"oshwhub.com" in:readme pushed:2025-01-01..2025-06-30', "updated", "desc", 1),
        ('"oshwhub.com" in:readme pushed:2025-07-01..2025-12-31', "updated", "desc", 1),
        ('"lceda.cn" in:readme pushed:2024-01-01..2025-12-31', "updated", "desc", 1),
        ('"LCEDA-Pro" OR "EasyEDA-Pro" in:readme', "updated", "desc", 1),
        ('extension:epro2', "updated", "desc", 1),
        ('"epro" "嘉立创" in:readme', "updated", "desc", 1),
        ('"proprj" "oshwhub" in:readme', "updated", "desc", 1),
    ]

    rate_blocked = 0
    for qi, (q, sort, order, page) in enumerate(queries):
        if time.time() - t0 > 240:
            break
        if qi > 0:
            time.sleep(7.2)
        url = "https://api.github.com/search/repositories?" + urllib.parse.urlencode(dict(q=q, per_page=100, sort=sort, order=order, page=page))
        req = urllib.request.Request(url, headers={"User-Agent": "LCEDA-R21W-W04/1.0", "Accept": "application/vnd.github+json"})
        try:
            with urllib.request.urlopen(req, timeout=16) as resp:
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
                    and owner not in v_cloned
                    and owner not in pool
                    and slug not in excl_slugs
                    and not x.get("fork")
                    and not x.get("archived")
                    and not BAD.search(slug + " " + desc)
                    and not BLACKLIST_RX.search(slug + " " + desc)
                    and not forbid_re.search(slug)
                ):
                    pool[owner] = {
                        "full_name": x["full_name"],
                        "clone_url": x.get("clone_url") or f"https://github.com/{x['full_name']}.git",
                        "description": desc,
                        "pushed_at": x.get("pushed_at"),
                        "license_spdx": (x.get("license") or {}).get("spdx_id", "unknown"),
                        "source_wave": "w04_github",
                    }
                    added += 1
            rate_blocked = 0
            print(f"[GH {qi+1}/{len(queries)}] rem={rem} {q[:45]!r} items={len(items)} new={added} pool={len(pool)}", flush=True)
        except urllib.error.HTTPError as e:
            rate_blocked += 1
            print(f"[GH {qi+1}/{len(queries)}] HTTP {e.code} (streak={rate_blocked})", flush=True)
            if e.code in (403, 429):
                if rate_blocked >= 2:
                    break
                time.sleep(20)
        except Exception as e:
            print(f"[GH {qi+1}/{len(queries)}] ERR={type(e).__name__}", flush=True)
        if len(pool) >= 450:
            break

    # Optional GitLab public API check
    for glq in ("epro2", "EasyEDA Pro"):
        try:
            url = "https://gitlab.com/api/v4/projects?" + urllib.parse.urlencode(dict(search=glq, per_page=40, visibility="public"))
            req = urllib.request.Request(url, headers={"User-Agent": "LCEDA-R21W-W04/1.0"})
            with urllib.request.urlopen(req, timeout=12) as resp:
                gl_items = json.loads(resp.read().decode("utf-8"))
            gl_add = 0
            for gx in gl_items:
                slug = str(gx.get("path_with_namespace") or "")
                owner = slug.split("/")[0].lower() if "/" in slug else ""
                if not owner or owner in excl_owners or owner in pool or slug.lower() in excl_slugs:
                    continue
                if BAD.search(slug) or BLACKLIST_RX.search(slug) or forbid_re.search(slug):
                    continue
                pool[owner] = {
                    "full_name": slug,
                    "clone_url": gx.get("http_url_to_repo") or f"https://gitlab.com/{slug}.git",
                    "description": (gx.get("description") or "")[:160],
                    "pushed_at": gx.get("last_activity_at"),
                    "license_spdx": "public_gitlab",
                    "source_wave": "w04_gitlab",
                }
                gl_add += 1
            print(f"[GL] {glq!r} items={len(gl_items)} new={gl_add} pool={len(pool)}", flush=True)
        except Exception as e:
            print(f"[GL] {glq!r} skip: {type(e).__name__}", flush=True)

    print(f"W04 CLONING & TREE-SCANNING {len(pool)} candidate repos...", flush=True)
    results = []
    seen_owners = set()
    with concurrent.futures.ThreadPoolExecutor(12) as ex:
        for res in ex.map(inspect_remote, list(pool.values())):
            if not res:
                continue
            own = res["slug"].split("/")[0].lower()
            if own in seen_owners or res["blob"] in excl_blobs:
                continue
            seen_owners.add(own)
            results.append(res)
            print(f"FOUND {len(results)}: {res['slug']} [{res['format']}] mcu={res['mcu_hint']} -> {res['path']}", flush=True)

    (W / "pool-discovered.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")

    # Prioritize w09 blind set FIRST (up to 30 candidates, balanced MCU ratio), remaining -> w03 training
    mcu_yes = [r for r in results if r.get("mcu_hint")]
    mcu_no = [r for r in results if not r.get("mcu_hint")]
    w09, w03 = [], []
    # Interleave 65% to blind until 30, rest to train (or alternate if >40)
    for idx, item in enumerate(mcu_yes):
        (w09 if (len(w09) < 18 and idx % 3 != 2) else w03).append(item)
    for idx, item in enumerate(mcu_no):
        (w09 if (len(w09) < 30 and idx % 3 != 2) else w03).append(item)

    assert not ({x["slug"].split("/")[0].lower() for x in w09} & {x["slug"].split("/")[0].lower() for x in w03})
    (W / "w09-available-frozen.json").write_text(json.dumps(w09, indent=2, ensure_ascii=False), encoding="utf-8")
    (W / "w03-available.json").write_text(json.dumps(w03, indent=2, ensure_ascii=False), encoding="utf-8")
    print(
        f"W04 DONE total={len(results)} (epro2={sum(r['format']=='epro2' for r in results)}, epro={sum(r['format']=='epro' for r in results)}) "
        f"| w09={len(w09)} (mcu={sum(r['mcu_hint'] for r in w09)}) "
        f"| w03={len(w03)} (mcu={sum(r['mcu_hint'] for r in w03)}) "
        f"| elapsed={time.time()-t0:.1f}s",
        flush=True,
    )


if __name__ == "__main__":
    main()

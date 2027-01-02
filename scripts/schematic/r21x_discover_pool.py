"""R21 T2x X04 (Fast Surgical): GitLab EDA-exact + Cooled-Down GitHub Search Discovery.

Skips noisy GitLab substring 'epro' (257/257 were non-EDA like 'repro'/'wireproxy'!).
Focuses exclusively on real EDA queries across GitLab (epro2, easyeda, lceda) & GitHub.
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

X = CACHE / "r21x"
TREES = X / "trees-pool"
TREES.mkdir(parents=True, exist_ok=True)
BLACKLIST_RX = re.compile(
    r"智慧交通|smart.?traffic|traffic.?light|51.?最小系统|stc89|at89c51|c51.?min|51.?min|51.?core|mcs.?51|8051|51开发板|51单片机",
    re.I,
)
MCU_KW_RX = re.compile(r"stm32|esp32|rp2040|gd32|ch32|nrf52|at32|mcu|fpga|motor|foc|bms|power|buck|ldo|sensor|can|rs485|电池|电源|电机|电调|飞控|传感器", re.I)


def inspect_remote(item):
    slug = item["full_name"]
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "__", slug)
    git = TREES / (safe + ".git")
    clone_url = item["clone_url"]

    def run(*a, timeout=20):
        return subprocess.check_output(["git", *a], timeout=timeout, stderr=subprocess.DEVNULL).decode("utf-8", errors="replace")

    try:
        if not (git / "HEAD").exists():
            run("clone", "--bare", "--depth=1", "--filter=blob:none", "--single-branch", clone_url, str(git), timeout=20)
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
        desc = (item.get("description") or "")[:160]
        return {
            "slug": slug, "gitDir": git.as_posix(), "commit": commit, "blob": blob,
            "path": chosen, "format": fmt, "archive_count": len(ps),
            "license": item.get("license_spdx", "unknown"), "pushed_at": item.get("pushed_at"),
            "description": desc, "mcu_hint": bool(MCU_KW_RX.search(slug + " " + desc + " " + chosen)),
            "source_wave": item["source_wave"],
        }
    except Exception:
        return None


def main():
    t0 = time.time()
    d = json.loads((X / "excluded.json").read_bytes())
    excl_owners = set(o.lower() for o in d["excluded_owners"])
    excl_slugs = set(s.lower() for s in d["excluded_slugs"])
    excl_blobs = set(d["excluded_blobs"])
    cloned_owners = set()
    for tp in (CACHE / "r21v/trees-pool", CACHE / "r21w/trees-pool", TREES):
        if tp.exists():
            cloned_owners.update(g.stem.split("__")[0].lower() for g in tp.glob("*.git") if "__" in g.stem)

    pool = {}
    # High-signal GitHub Chinese/English EasyEDA Pro queries (fresh cooled-down quota!)
    gh_queries = [
        ('"立创EDA" "扩展板" in:readme', 1),
        ('"立创EDA" "开发板" in:readme', 1),
        ('"立创EDA" "RP2040" in:readme', 1),
        ('"立创EDA" "CH32" in:readme', 1),
        ('"立创EDA" "GD32" in:readme', 1),
        ('"立创EDA" "RS485" in:readme', 1),
        ('"立创EDA" "FOC" in:readme', 1),
        ('"立创EDA" "BMS" in:readme', 1),
        ('"立创EDA" "机器人" in:readme', 1),
        ('"立创EDA" "示波器" in:readme', 1),
        ('"立创EDA" "电调" in:readme', 1),
        ('"嘉立创" "epro" in:readme', 1),
        ('"EasyEDA Pro" "STM32" in:readme', 1),
        ('"EasyEDA Pro" "ESP32" in:readme', 1),
        ('"EasyEDA Pro" "RP2040" in:readme', 1),
        ('"oshwhub.com" in:readme pushed:2025-01-01..2025-06-30', 1),
        ('"oshwhub.com" in:readme pushed:2025-07-01..2025-12-31', 1),
        ('"epro2" in:readme', 1),
    ]
    streak = 0
    for qi, (q, page) in enumerate(gh_queries):
        if time.time() - t0 > 180:
            break
        if qi > 0:
            time.sleep(7.5)
        url = "https://api.github.com/search/repositories?" + urllib.parse.urlencode(dict(q=q, per_page=100, sort="updated", order="desc", page=page))
        req = urllib.request.Request(url, headers={"User-Agent": "LCEDA-R21X-FAST/1.0", "Accept": "application/vnd.github+json"})
        try:
            with urllib.request.urlopen(req, timeout=16) as resp:
                body = json.loads(resp.read().decode("utf-8"))
                items = body.get("items", [])
                rem = resp.headers.get("X-RateLimit-Remaining", "?")
            add = 0
            for x in items:
                owner = x["owner"]["login"].lower()
                slug = x["full_name"].lower()
                desc = x.get("description") or ""
                if (
                    owner not in excl_owners and owner not in cloned_owners and owner not in pool
                    and slug not in excl_slugs and not x.get("fork") and not x.get("archived")
                    and not BAD.search(slug + " " + desc) and not BLACKLIST_RX.search(slug + " " + desc) and not forbid_re.search(slug)
                ):
                    pool[owner] = {
                        "full_name": x["full_name"],
                        "clone_url": x.get("clone_url") or f"https://github.com/{x['full_name']}.git",
                        "description": desc, "pushed_at": x.get("pushed_at"),
                        "license_spdx": (x.get("license") or {}).get("spdx_id", "unknown"),
                        "source_wave": "x04_github_fast",
                    }
                    add += 1
            streak = 0
            print(f"[GH {qi+1}/{len(gh_queries)}] rem={rem} {q[:38]!r} items={len(items)} new={add} pool={len(pool)}", flush=True)
        except urllib.error.HTTPError as e:
            streak += 1
            print(f"[GH {qi+1}/{len(gh_queries)}] HTTP {e.code} (streak={streak})", flush=True)
            if e.code in (403, 429) and streak >= 2:
                break
        except Exception as e:
            print(f"[GH {qi+1}/{len(gh_queries)}] err={type(e).__name__}", flush=True)

    print(f"X04-FAST CLONING & SCANNING {len(pool)} high-signal EDA repos...", flush=True)
    results, seen_owners = [], set()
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

    (X / "pool-discovered.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    x05_blind = results[:30]
    x04_extra = results[30:]
    (X / "x05-blind-frozen.json").write_text(json.dumps(x05_blind, indent=2, ensure_ascii=False), encoding="utf-8")
    (X / "x04-train-extra.json").write_text(json.dumps(x04_extra, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"X04-FAST DONE total={len(results)} (epro2={sum(r['format']=='epro2' for r in results)}, epro={sum(r['format']=='epro' for r in results)}) blind={len(x05_blind)} extra={len(x04_extra)} elapsed={time.time()-t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()

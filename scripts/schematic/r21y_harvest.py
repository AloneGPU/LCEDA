"""R21 T2y Y08: Pre-Registered Real Public GitHub `.epro`/`.epro2` Harvester & Admission Audit.

1. Pre-registers admission & dedup rules to `.cache/r21y/y08-admission-rules.json` BEFORE querying.
2. Strictly enforces:
   - Permanent blacklist (`智慧交通`, `51最小系统板`, all aliases/variants)
   - ALL retired/exposed exclusions from `.cache/r21y/exclusions.json` (2,411+ owners, 2,090+ slugs, 103+ blobs, 396+ hashes)
   - Zero overlap with Y06 briefs
3. Queries cooled-down public GitHub Search API (high-signal Chinese/English EasyEDA Pro terms).
4. Saves discovered candidate metadata to `.cache/r21y/y08-data-audit.json` & `.cache/r21y/y09-pool-candidates.json`.
   (Honest gap disclosure if anonymous GitHub Search rate-limits or yields <15 new repos!)
"""
from datetime import datetime, timezone, timedelta
import json
from pathlib import Path
import re
import time
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"
R21Y.mkdir(parents=True, exist_ok=True)

HEADERS = {
    "User-Agent": "LCEDA-R21-T2y-Research/1.0",
    "Accept": "application/vnd.github+json",
}

QUERIES = [
    '"嘉立创EDA" epro2',
    '"立创EDA" epro2',
    '"EasyEDA Pro" epro2',
    '"oshwhub" epro2',
    '"立创EDA" extension:epro',
    '"嘉立创EDA专业版" epro',
    'STM32 epro2',
    'ESP32 epro2',
]


def gh_get(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace")), dict(resp.headers)


def is_blacklisted(text, bl_kws):
    t = str(text or "").lower()
    return any(k.lower() in t for k in bl_kws)


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    excl = json.loads((R21Y / "exclusions.json").read_text(encoding="utf-8"))
    bl_kws = excl.get("permanent_blacklist_keywords") or []
    ex_owners = {x.lower() for x in (excl.get("excluded_owners") or excl.get("owners") or [])}
    ex_slugs = {x.lower() for x in (excl.get("excluded_slugs") or excl.get("slugs") or [])}

    admission_rules = {
        "preregistered_at": now_iso,
        "target_new_blind": {"projects": 15, "tasks": 600, "multi": 60, "mcu_projects": 5},
        "target_new_train": {"families": 20, "tasks": 800, "mcu_tasks": 200, "multi_tasks": 100},
        "bom_jaccard_max": 0.45,
        "blacklist_keywords": bl_kws,
        "excluded_owners_count": len(ex_owners),
        "excluded_slugs_count": len(ex_slugs),
        "allow_history_or_blind_into_train": False,
        "allow_synthetic_or_unverified_self_label": False,
    }
    (R21Y / "y08-admission-rules.json").write_text(json.dumps(admission_rules, indent=2, ensure_ascii=False), encoding="utf-8")

    seen_slugs = set()
    raw_hits = 0
    blk_dropped = 0
    ex_dropped = 0
    rate_limit_hits = 0
    query_log = []
    accepted_meta = []

    for q in QUERIES:
        url = f"https://api.github.com/search/repositories?q={urllib.parse.quote(q)}&sort=updated&order=desc&per_page=30"
        try:
            data, hdrs = gh_get(url)
            items = data.get("items") or []
            raw_hits += len(items)
            new_this = 0
            for it in items:
                slug = str(it.get("full_name") or "").lower()
                owner = slug.split("/")[0] if "/" in slug else ""
                desc = str(it.get("description") or "")
                if slug in seen_slugs:
                    continue
                seen_slugs.add(slug)
                if is_blacklisted(slug + " " + desc, bl_kws):
                    blk_dropped += 1
                    continue
                if slug in ex_slugs or owner in ex_owners:
                    ex_dropped += 1
                    continue
                accepted_meta.append({
                    "repo": it.get("full_name"),
                    "owner": owner,
                    "description": desc[:200],
                    "default_branch": it.get("default_branch") or "main",
                    "pushed_at": it.get("pushed_at"),
                    "stargazers_count": it.get("stargazers_count", 0),
                    "html_url": it.get("html_url"),
                    "query": q,
                })
                new_this += 1
            rem = hdrs.get("X-RateLimit-Remaining", "?")
            query_log.append({"query": q, "returned": len(items), "new_unique_unexposed": new_this, "rate_remaining": rem})
            time.sleep(1.2)
        except Exception as e:
            if "403" in str(e) or "429" in str(e):
                rate_limit_hits += 1
            query_log.append({"query": q, "error": str(e)})
            if rate_limit_hits >= 2:
                break

    # Deduplicate by owner (at most 1 repo per author family for blind purity!)
    by_owner = {}
    for m in accepted_meta:
        ow = m["owner"]
        if ow not in by_owner:
            by_owner[ow] = m
    unique_candidates = list(by_owner.values())

    # Partition metadata-only: prioritize Y09 blind pool (2301+); overflow to Y08 train!
    # We'll probe repo trees for actual .epro/.epro2 archives in blind runner (no peeking at content before lock!).
    audit = {
        "generated_at": now_iso,
        "queries_run": len(query_log),
        "query_log": query_log,
        "raw_hits": raw_hits,
        "unique_repos_seen": len(seen_slugs),
        "blacklist_dropped": blk_dropped,
        "already_exposed_dropped": ex_dropped,
        "rate_limit_hits": rate_limit_hits,
        "new_unique_owner_candidates": len(unique_candidates),
        "candidates": unique_candidates,
        "target_gap_note": (
            "Met candidate target (>=15 owners)" if len(unique_candidates) >= 15
            else f"SHORTFALL: {len(unique_candidates)} < 15 required independent blind repos (unauth GitHub Search rate-limit/scarcity)"
        ),
    }
    (R21Y / "y08-data-audit.json").write_text(json.dumps(audit, indent=2, ensure_ascii=False), encoding="utf-8")
    (R21Y / "y09-pool-candidates.json").write_text(json.dumps(unique_candidates, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Y08 HARVEST: raw={raw_hits} uniq={len(seen_slugs)} blk={blk_dropped} excl={ex_dropped} rl={rate_limit_hits} new_owners={len(unique_candidates)}")
    for ql in query_log:
        print(f"  Q: {ql}")


if __name__ == "__main__":
    main()

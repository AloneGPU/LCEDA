"""R21 T2y Y08/Y09: High-Recall Broader GitHub Search for Unexposed `.epro`/`.epro2` Repos.

Uses distinct year/keyword slices to avoid returning the same 22 already-exposed repos.
Strictly enforces `exclusions.json` (2,411 owners / 2,090 slugs) + permanent blacklist.
"""
from datetime import datetime, timezone, timedelta
import json
from pathlib import Path
import time
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"

HEADERS = {
    "User-Agent": "LCEDA-R21-T2y-Research/1.0",
    "Accept": "application/vnd.github+json",
}

QUERIES = [
    '"嘉立创" "原理图" created:2025-01-01..2026-12-31',
    '"立创EDA" "工程" created:2025-01-01..2026-12-31',
    '"EasyEDA" "epro2" created:2024-01-01..2026-12-31',
    '"嘉立创EDA" "STM32"',
    '"立创EDA" "ESP32"',
    '"嘉立创EDA" "PCB" created:2024-06-01..2025-12-31',
]


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    excl = json.loads((R21Y / "exclusions.json").read_text(encoding="utf-8"))
    bl_kws = excl.get("permanent_blacklist_keywords") or []
    ex_owners = {x.lower() for x in (excl.get("excluded_owners") or excl.get("owners") or [])}
    ex_slugs = {x.lower() for x in (excl.get("excluded_slugs") or excl.get("slugs") or [])}

    prev_cands = []
    pcp = R21Y / "y09-pool-candidates.json"
    if pcp.exists():
        prev_cands = json.loads(pcp.read_text(encoding="utf-8"))
    seen_owners = {c["owner"].lower() for c in prev_cands}
    seen_slugs = {c["repo"].lower() for c in prev_cands}

    qlog = []
    new_epro_hits = []
    for q in QUERIES:
        url = f"https://api.github.com/search/repositories?q={urllib.parse.quote(q)}&sort=pushed&order=desc&per_page=30"
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
                rem = resp.headers.get("X-RateLimit-Remaining", "?")
            items = data.get("items") or []
            added = 0
            for it in items:
                slug = str(it.get("full_name") or "").lower()
                ow = slug.split("/")[0] if "/" in slug else ""
                desc = str(it.get("description") or "")
                if slug in seen_slugs or ow in seen_owners:
                    continue
                if any(k.lower() in (slug + " " + desc).lower() for k in bl_kws):
                    continue
                if slug in ex_slugs or ow in ex_owners:
                    continue
                seen_slugs.add(slug)
                seen_owners.add(ow)
                rec = {
                    "repo": it.get("full_name"), "owner": ow, "description": desc[:200],
                    "default_branch": it.get("default_branch") or "main",
                    "pushed_at": it.get("pushed_at"), "html_url": it.get("html_url"), "query": q,
                }
                prev_cands.append(rec)
                new_epro_hits.append(rec)
                added += 1
            qlog.append({"query": q, "returned": len(items), "added": added, "rate_rem": rem})
            time.sleep(1.8)
        except Exception as e:
            qlog.append({"query": q, "error": str(e)})
            if "403" in str(e) or "429" in str(e):
                break

    # Save updated metadata pool (no file content downloaded yet — pure metadata discovery!)
    pcp.write_text(json.dumps(prev_cands, indent=2, ensure_ascii=False), encoding="utf-8")
    # Update y08-data-audit.json
    aud_p = R21Y / "y08-data-audit.json"
    aud = json.loads(aud_p.read_text(encoding="utf-8")) if aud_p.exists() else {}
    aud["extra_harvest_at"] = now_iso
    aud["extra_query_log"] = qlog
    aud["extra_added_owners"] = len(new_epro_hits)
    aud["total_unexposed_owner_candidates"] = len(prev_cands)
    aud["candidates"] = prev_cands
    aud_p.write_text(json.dumps(aud, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"EXTRA HARVEST: added={len(new_epro_hits)}, total_unexposed_owners={len(prev_cands)}")
    for ql in qlog:
        print("  ", ql)


if __name__ == "__main__":
    main()

"""R21 T2u U09 Wave 2 metadata-only discovery to reach ~28-32 candidates before locking (r21u_sources_wave2.py)."""
import concurrent.futures
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21n_run import forbid_re
from r21s_sources import BAD
from r21u_sources import D, TREES, collect_t2u_excluded_owners, inspect_tree


def main():
    old = collect_t2u_excluded_owners()
    existing = json.loads((D / "available.json").read_bytes()) if (D / "available.json").exists() else []
    for r in existing:
        old.add(r["slug"].split("/")[0].lower())
    for t in TREES.glob("*.git"):
        old.add(t.name.split("__")[0].lower())
    print(f"T2U W2 START existing={len(existing)} excluded_owners={len(old)}", flush=True)

    queries = [
        ('"EasyEDA Pro" "hardware" in:readme', "stars", "desc", 2),
        ('"EasyEDA Pro" in:readme pushed:>2026-06-01', "updated", "desc", 9),
        ('"EasyEDA Pro" in:readme pushed:>2026-06-01', "updated", "desc", 10),
        ('"嘉立创EDA专业版" in:readme pushed:>2026-06-01', "updated", "desc", 10),
        ('"嘉立创EDA专业版" "PCB" in:readme', "stars", "desc", 3),
        ('"嘉立创EDA专业版" "PCB" in:readme', "stars", "desc", 4),
        ('"EasyEDA Pro" "ESP32" in:readme', "updated", "desc", 2),
        ('"EasyEDA Pro" "STM32" in:readme', "updated", "desc", 2),
        ('"嘉立创EDA专业版" "ESP32" in:readme', "updated", "desc", 2),
        ('"嘉立创EDA专业版" "STM32" in:readme', "updated", "desc", 2),
        ('"EasyEDA Pro" "USB" in:readme', "updated", "desc", 1),
        ('"EasyEDA Pro" "relay" in:readme', "updated", "desc", 1),
        ('"嘉立创EDA专业版" "继电器" in:readme', "updated", "desc", 1),
    ]
    pool = {}
    for qi, (q, sort, order, page) in enumerate(queries):
        if qi > 0:
            time.sleep(7.0)
        params = dict(q=q, per_page=100, sort=sort, order=order, page=page)
        url = "https://api.github.com/search/repositories?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url, headers={"User-Agent": "LCEDA-R21U-W2/1.0", "Accept": "application/vnd.github+json"})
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
        if len(pool) >= 400:
            break

    print(f"T2U W2 SCANNING_TREES={len(pool)}", flush=True)
    results = list(existing)
    with concurrent.futures.ThreadPoolExecutor(12) as ex:
        for res in ex.map(inspect_tree, list(pool.values())):
            if res:
                results.append(res)
                (D / "available.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
                print(f"FOUND {len(results)}: {res['slug']} -> {res['path']} (blob={res['blob'][:10]})", flush=True)
            if len(results) >= 32:
                break
    print(f"T2U_W2_DONE total_available={len(results)}", flush=True)


if __name__ == "__main__":
    main()

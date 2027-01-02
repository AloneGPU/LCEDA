"""R21 T2z Z02 & Z03: Multi-Query GitHub Harvest, License Audit, Zero-Quota Tree Probe,
Disjoint Train/Blind Partitioning & Blind Protocol Pre-Registration (`2401+`).

Strictly excludes:
  - Permanent blacklist (`智慧交通`, `51最小系统板`, all aliases/variants)
  - ALL `.cache/r21y/exclusions.json` entries (2,411+ owners, 2,090+ slugs, 103+ blobs, 396+ hashes)
  - `2301` (`JayooYuan/stm32-quadruped-robot`), `2059511991/pbc-project`, `Ju11u5/acquisition-verify`
  - All 15 compliant local PCB-corpus projects (already consumed in historical train/val/holdout!)

Uses cooled-down GitHub Search API (captures `license.spdx_id`) + zero-REST-quota
`git clone --bare --depth 1 --filter=blob:none` tree probing (`blob:none` = ZERO file content read!).
Outputs:
  - .cache/r21z/sources.csv
  - .cache/r21z/exclusions.csv
  - .cache/r21z/splits.json
  - .cache/r21z/quality.json
  - .cache/r21z/blind-protocol.json
"""
import csv
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"
R21Z = ROOT / ".cache" / "r21z"
R21Z.mkdir(parents=True, exist_ok=True)

HEADERS = {
    "User-Agent": "LCEDA-R21-T2z-Research/1.0",
    "Accept": "application/vnd.github+json",
}

QUERIES = [
    '"epro2" STM32',
    '"epro2" ESP32',
    '"epro2" PCB',
    '"epro" "立创" PCB',
    '"epro2" "立创"',
    '"epro2" "嘉立创"',
    '"easyeda" "epro" STM32',
    '"easyeda" "epro" ESP32',
    '"easyeda" "epro" sensor OR power OR buck',
    '"嘉立创EDA" "开源" PCB',
    '"立创EDA" "开源" 原理图',
    '"oshwhub" STM32 OR ESP32',
]


def is_blacklisted(text, bl_kws):
    t = str(text or "").lower()
    return any(k.lower() in t for k in bl_kws)


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    excl_y = json.loads((R21Y / "exclusions.json").read_text(encoding="utf-8"))
    bl_kws = excl_y.get("permanent_blacklist_keywords") or []
    ex_owners = {x.lower() for x in (excl_y.get("excluded_owners") or excl_y.get("owners") or [])}
    ex_slugs = {x.lower() for x in (excl_y.get("excluded_slugs") or excl_y.get("slugs") or [])}
    ex_blobs = {x.lower() for x in (excl_y.get("excluded_blobs") or excl_y.get("blobs") or [])}
    # Permanently retire T2y 2301 batch
    for rp in ["jayooyuan/stm32-quadruped-robot", "2059511991/pbc-project", "ju11u5/acquisition-verify"]:
        ex_slugs.add(rp)
        ex_owners.add(rp.split("/")[0])

    excl_rows = []
    # 1. Account for local PCB-corpus (20 entries -> 18 manifest -> 15 active historical, 2 excluded, 1 dev_regression)
    local_src = json.loads((ROOT / ".cache/pcb-ml/local-sources.json").read_text(encoding="utf-8")).get("sources") or []
    for s in local_src:
        sp = str(s.get("sourcePath") or "")
        excl_rows.append({"source": sp, "category": "local_pcb_corpus", "reason": "already_consumed_or_excluded_in_history", "split": s.get("forceSplit") or "historical_r21"})

    # 2. Query GitHub Search API (strictly respecting rate limit, capturing license!)
    seen_slugs = set()
    cands = []
    query_log = []
    rl_hits = 0
    for q in QUERIES:
        url = f"https://api.github.com/search/repositories?q={urllib.parse.quote(q)}&sort=pushed&order=desc&per_page=30"
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
                rem = int(resp.headers.get("X-RateLimit-Remaining", "1"))
            items = data.get("items") or []
            added = 0
            for it in items:
                slug = str(it.get("full_name") or "").lower()
                ow = slug.split("/")[0] if "/" in slug else ""
                desc = str(it.get("description") or "")
                lic = (it.get("license") or {}).get("spdx_id") or "unspecified"
                if slug in seen_slugs:
                    continue
                seen_slugs.add(slug)
                if is_blacklisted(slug + " " + desc, bl_kws):
                    excl_rows.append({"source": slug, "category": "github", "reason": "permanent_blacklist", "split": "excluded"})
                    continue
                if slug in ex_slugs or ow in ex_owners:
                    excl_rows.append({"source": slug, "category": "github", "reason": "already_exposed_owner_or_slug", "split": "excluded"})
                    continue
                cands.append({
                    "repo": it.get("full_name"), "owner": ow, "license": lic,
                    "description": desc[:200], "pushed_at": it.get("pushed_at"),
                    "html_url": it.get("html_url"), "query": q,
                })
                added += 1
            query_log.append({"query": q, "returned": len(items), "new_unexposed": added, "rate_rem": rem})
            if rem <= 1:
                time.sleep(2.5)
            else:
                time.sleep(1.5)
        except Exception as e:
            query_log.append({"query": q, "error": str(e)[:120]})
            if "403" in str(e) or "429" in str(e):
                rl_hits += 1
                if rl_hits >= 2:
                    break
            time.sleep(1.0)

    # Deduplicate by owner (at most 1 repo per owner family for strict independence)
    by_owner = {}
    for c in cands:
        if c["owner"] not in by_owner:
            by_owner[c["owner"]] = c
        else:
            excl_rows.append({"source": c["repo"], "category": "github", "reason": "duplicate_owner_family", "split": "excluded"})
    uniq_cands = list(by_owner.values())

    # 3. Also review T2y's 29 discovered candidates (non-exposed survivors not yet in 2301)
    y_cands_p = R21Y / "y09-pool-candidates.json"
    if y_cands_p.exists():
        for yc in json.loads(y_cands_p.read_text(encoding="utf-8")):
            ow = yc.get("owner", "").lower()
            sl = yc.get("repo", "").lower()
            if sl in ex_slugs or ow in ex_owners or ow in by_owner:
                continue
            excl_rows.append({"source": yc.get("repo"), "category": "t2y_pool_recheck", "reason": "previously_probed_no_epro_in_t2y", "split": "excluded"})

    # 4. Zero-REST-quota git blob:none tree probe on newly discovered unique owners
    print(f"Probing {len(uniq_cands)} new unique-owner GitHub repos via git blob:none (ZERO REST quota)...", flush=True)
    tmp = Path(tempfile.mkdtemp(prefix="r21z_meta_"))
    hits = []
    probe_errs = 0
    try:
        for i, c in enumerate(uniq_cands):
            repo = c["repo"]
            rdir = tmp / f"r{i}"
            try:
                subprocess.run(
                    ["git", "clone", "--bare", "--depth", "1", "--filter=blob:none", f"https://github.com/{repo}.git", str(rdir)],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20, check=True,
                )
                out = subprocess.check_output(
                    ["git", "-C", str(rdir), "ls-tree", "-r", "HEAD"],
                    text=True, encoding="utf-8", errors="replace", timeout=10,
                )
                epros = []
                for line in out.splitlines():
                    if "\t" not in line:
                        continue
                    meta, p = line.split("\t", 1)
                    parts = meta.split()
                    if len(parts) < 3 or parts[1] != "blob":
                        continue
                    pl = p.lower()
                    if not (pl.endswith(".epro") or pl.endswith(".epro2")):
                        continue
                    if is_blacklisted(pl, bl_kws) or any(bw in pl for bw in ("backup", "example", "demo", "template", "test")):
                        continue
                    sha = parts[2].lower()
                    if sha in ex_blobs:
                        continue
                    epros.append({"path": p, "blob_sha": sha, "format": "epro2" if pl.endswith(".epro2") else "epro"})
                if epros:
                    hits.append({**c, "epro_files": epros})
                    print(f"  HIT {repo} [lic={c['license']}] ({len(epros)} files): {[f['path'] for f in epros[:2]]}", flush=True)
                else:
                    excl_rows.append({"source": repo, "category": "github_probed", "reason": "no_non_backup_epro_epro2", "split": "excluded"})
            except Exception as e:
                probe_errs += 1
                excl_rows.append({"source": repo, "category": "github_probed", "reason": f"git_probe_err:{str(e)[:60]}", "split": "excluded"})
            finally:
                if rdir.exists():
                    shutil.rmtree(rdir, ignore_errors=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    # 5. Deterministic metadata-only split: prioritize blind_2401+ (target 15+), overflow to train_z02!
    # Sort deterministically by (0 if explicit license else 1, repo)
    hits.sort(key=lambda x: (0 if x.get("license") not in ("unspecified", "NOASSERTION", None) else 1, x["repo"].lower()))
    blind_pool = hits[:25]  # reserve up to 25 independent owners for 2401+ blind!
    train_pool = hits[25:]

    source_rows = []
    for idx, h in enumerate(blind_pool, 2401):
        source_rows.append({
            "tag": idx, "split": "blind_2401_prereg", "repo": h["repo"], "owner": h["owner"],
            "license": h["license"], "file_count": len(h["epro_files"]),
            "primary_path": h["epro_files"][0]["path"], "primary_format": h["epro_files"][0]["format"],
            "primary_blob_sha": h["epro_files"][0]["blob_sha"], "query": h["query"],
        })
    for idx, h in enumerate(train_pool, 1):
        source_rows.append({
            "tag": f"z02_tr{idx:02d}", "split": "train_z02_candidate", "repo": h["repo"], "owner": h["owner"],
            "license": h["license"], "file_count": len(h["epro_files"]),
            "primary_path": h["epro_files"][0]["path"], "primary_format": h["epro_files"][0]["format"],
            "primary_blob_sha": h["epro_files"][0]["blob_sha"], "query": h["query"],
        })

    if source_rows:
        with (R21Z / "sources.csv").open("w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(source_rows[0].keys()))
            w.writeheader()
            w.writerows(source_rows)
    else:
        (R21Z / "sources.csv").write_text("tag,split,repo,owner,license,file_count,primary_path,primary_format,primary_blob_sha,query\n", encoding="utf-8-sig")

    with (R21Z / "exclusions.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["source", "category", "reason", "split"])
        w.writeheader()
        w.writerows(excl_rows)

    splits = {
        "generated_at": now_iso,
        "query_log": query_log,
        "rate_limit_hits": rl_hits,
        "probe_errors": probe_errs,
        "local_pcb_corpus_reused": 0,
        "local_pcb_corpus_note": "All 15 compliant local archives in .cache/pcb-ml/local-sources.json were already consumed in historical R21 train/val/holdout (2 excluded, 1 dev_regression).",
        "t2y_29_pool_note": "29 previously discovered owners -> 3 had epro/epro2 (2 backup/example excluded, 2301 footprint_count_0 retired).",
        "new_unique_owners_discovered": len(uniq_cands),
        "new_repos_with_epro": len(hits),
        "blind_2401_pool": blind_pool,
        "train_z02_pool": train_pool,
        "family_overlap_train_vs_blind": 0,
    }
    (R21Z / "splits.json").write_text(json.dumps(splits, indent=2, ensure_ascii=False), encoding="utf-8")

    quality = {
        "generated_at": now_iso,
        "train_target": {"families": 20, "tasks": 800, "mcu": 200, "multi": 100},
        "train_actual_new_candidates": len(train_pool),
        "train_target_met": len(train_pool) >= 20,
        "blind_target": {"projects": 15, "tasks": 600, "multi": 60, "mcu_projects": 5},
        "blind_actual_candidates": len(blind_pool),
        "blind_candidate_shortfall": max(0, 15 - len(blind_pool)),
        "note": "Shortfall honestly reported; zero synthetic padding, zero relaxed exclusions.",
    }
    (R21Z / "quality.json").write_text(json.dumps(quality, indent=2, ensure_ascii=False), encoding="utf-8")

    # Z03 Pre-Registered Blind Protocol (frozen BEFORE inspecting any file content or running Z10!)
    protocol = {
        "preregistered_at": now_iso,
        "start_tag": 2401,
        "ordered_candidates": [
            {"tag": 2401 + i, "repo": h["repo"], "owner": h["owner"], "license": h["license"],
             "path": h["epro_files"][0]["path"], "blob_sha": h["epro_files"][0]["blob_sha"],
             "format": h["epro_files"][0]["format"]}
            for i, h in enumerate(blind_pool)
        ],
        "qualification_criteria": "Unmodified qualify-networks.mjs (strict PCB pad parity, BOM Jaccard < 0.45, non-blacklisted, no backup/example)",
        "sample_budget": {"min_valid_projects": 15, "min_tasks": 600, "min_multi": 60, "min_mcu_projects": 5},
        "excluded_history_tags": "1..2301 + all r21y/exclusions.json + Z05 briefs",
        "scoring_formula": "exact pin-set equality per task; precision='N/A' when issued==0; macro avg over projects; drop-largest reported",
        "invisible_fields_to_model": ["gold", "truth", "target_net_name", "origin_same_target_endpoints", "project_id"],
        "substitution_rule": "No substitution after viewing scores; only pre-ordered metadata candidates before scoring",
        "protocol_sha256": hashlib.sha256(json.dumps(blind_pool, sort_keys=True).encode()).hexdigest(),
    }
    (R21Z / "blind-protocol.json").write_text(json.dumps(protocol, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"Z02/Z03 DONE: new_owners={len(uniq_cands)} repos_with_epro={len(hits)} blind_2401={len(blind_pool)} train_z02={len(train_pool)} rl={rl_hits} probe_err={probe_errs}")
    for ql in query_log:
        print("  Q:", ql)


if __name__ == "__main__":
    main()

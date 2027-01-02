"""R21 T2y Y09: Metadata-Only Git Tree Probe for `.epro`/`.epro2` files across 29 unexposed repos.

Strictly checks ONLY tree file paths & blob SHAs (NO file content downloaded or read before lock.json!).
Excludes any blob SHA already in `exclusions.json`.
"""
from datetime import datetime, timezone, timedelta
import json
from pathlib import Path
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"

HEADERS = {
    "User-Agent": "LCEDA-R21-T2y-Research/1.0",
    "Accept": "application/vnd.github+json",
}


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    cands = json.loads((R21Y / "y09-pool-candidates.json").read_text(encoding="utf-8"))
    excl = json.loads((R21Y / "exclusions.json").read_text(encoding="utf-8"))
    ex_blobs = {x.lower() for x in (excl.get("excluded_blobs") or excl.get("blobs") or [])}
    bl_kws = excl.get("permanent_blacklist_keywords") or []

    hits = []
    errors = []
    for c in cands:
        repo = c["repo"]
        br = c.get("default_branch") or "main"
        url = f"https://api.github.com/repos/{repo}/git/trees/{br}?recursive=1"
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            epros = []
            for node in (data.get("tree") or []):
                if node.get("type") != "blob":
                    continue
                p = str(node.get("path") or "")
                pl = p.lower()
                if not (pl.endswith(".epro") or pl.endswith(".epro2")):
                    continue
                if any(k.lower() in pl for k in bl_kws):
                    continue
                sha = str(node.get("sha") or "").lower()
                if sha in ex_blobs:
                    continue
                epros.append({"path": p, "blob_sha": sha, "size": node.get("size", 0)})
            if epros:
                hits.append({
                    "repo": repo, "owner": c["owner"], "branch": br,
                    "description": c.get("description", ""), "epro_files": epros,
                })
            time.sleep(0.35)
        except Exception as e:
            errors.append({"repo": repo, "error": str(e)})
            if "403" in str(e) or "429" in str(e):
                break

    out = {
        "probed_at": now_iso,
        "candidates_checked": len(cands),
        "repos_with_epro": len(hits),
        "errors": errors,
        "hits": hits,
    }
    (R21Y / "y09-tree-hits.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Y09 TREE PROBE: checked={len(cands)} repos_with_epro={len(hits)} errors={len(errors)}")
    for h in hits:
        print(f"  HIT {h['repo']} ({len(h['epro_files'])} files): {[f['path'] for f in h['epro_files'][:2]]}")


if __name__ == "__main__":
    main()

"""R21 T2y Y09: Zero-REST-Quota Metadata-Only Tree Probe via `git clone --bare --filter=blob:none`.

Never hits api.github.com (60/hr unauth limit)!
Never downloads file contents (blob:none)!
Lists only `.epro`/`.epro2` file paths & blob SHAs across the 29 unexposed repos.
"""
from datetime import datetime, timezone, timedelta
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
R21Y = ROOT / ".cache" / "r21y"


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    cands = json.loads((R21Y / "y09-pool-candidates.json").read_text(encoding="utf-8"))
    excl = json.loads((R21Y / "exclusions.json").read_text(encoding="utf-8"))
    ex_blobs = {x.lower() for x in (excl.get("excluded_blobs") or excl.get("blobs") or [])}
    bl_kws = excl.get("permanent_blacklist_keywords") or []

    hits = []
    errors = []
    tmp = Path(tempfile.mkdtemp(prefix="r21y_meta_"))
    try:
        for i, c in enumerate(cands):
            repo = c["repo"]
            url = f"https://github.com/{repo}.git"
            rdir = tmp / f"r{i}"
            try:
                subprocess.run(
                    ["git", "clone", "--bare", "--depth", "1", "--filter=blob:none", url, str(rdir)],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20, check=True,
                )
                out = subprocess.check_output(
                    ["git", "-C", str(rdir), "ls-tree", "-r", "HEAD"],
                    text=True, encoding="utf-8", errors="replace", timeout=10,
                )
                epros = []
                for line in out.splitlines():
                    # <mode> <type> <sha>\t<path>
                    if "\t" not in line:
                        continue
                    meta, p = line.split("\t", 1)
                    parts = meta.split()
                    if len(parts) < 3 or parts[1] != "blob":
                        continue
                    pl = p.lower()
                    if not (pl.endswith(".epro") or pl.endswith(".epro2")):
                        continue
                    if any(k.lower() in pl for k in bl_kws):
                        continue
                    sha = parts[2].lower()
                    if sha in ex_blobs:
                        continue
                    epros.append({"path": p, "blob_sha": sha})
                if epros:
                    hits.append({
                        "repo": repo, "owner": c["owner"], "branch": c.get("default_branch") or "main",
                        "description": c.get("description", ""), "epro_files": epros,
                    })
                    print(f"  HIT {repo} ({len(epros)} files): {[f['path'] for f in epros[:2]]}", flush=True)
            except Exception as e:
                errors.append({"repo": repo, "error": str(e)[:120]})
            finally:
                if rdir.exists():
                    shutil.rmtree(rdir, ignore_errors=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    out_obj = {
        "probed_at": now_iso,
        "method": "git_clone_bare_blob_none_zero_rest_quota",
        "candidates_checked": len(cands),
        "repos_with_epro": len(hits),
        "total_epro_files": sum(len(h["epro_files"]) for h in hits),
        "errors": errors,
        "hits": hits,
    }
    (R21Y / "y09-tree-hits.json").write_text(json.dumps(out_obj, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Y09 ZERO-QUOTA TREE PROBE DONE: checked={len(cands)} repos_with_epro={len(hits)} files={out_obj['total_epro_files']} errs={len(errors)}")


if __name__ == "__main__":
    main()

"""R21 T2u U05 lost13 deep public-repo evidence check (r21u_lost13_check.py).

Clones bare blobless trees for the 4 public repos (21, 25, 32, 36) into
.cache/r21u/lost13-repos/ (avoids GitHub REST 403 rate limits) and inspects ONLY
file lists and non-netlist docs/firmware headers (README, .h/.c/.cpp/.ino/.md/.txt).
NEVER reads .epro/.epro2 netlists or fabricates pinout contracts.
Writes .cache/r21u/lost13-repo-scan.json and updates .cache/r21u/lost13.csv.
"""
import ast
from collections import Counter
import csv
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
OUT = CACHE / "r21u"
REPOS_DIR = OUT / "lost13-repos"
REPOS_DIR.mkdir(parents=True, exist_ok=True)

REPOS = [
    (21, "jirouvan/ads1299-and-f4-mcu", "b24ba431f0e6072f9eef4a616b7642ccae1da41f", ["H4", "H2", "PB3", "PD6", "PE3", "DRDY", "SCLK", "PM254"]),
    (25, "SovIoTech/UWB-Receiver-Module", "25800c97c6832a7e8130b02ec4765d6c900e5dca", ["H1", "U4", "EXTON", "DW3220", "X6511"]),
    (32, "MinghaoStark/STM32G431CBU6_Mini_Board", "556e0cb509d472b3009b882bc23a786cc3412a37", ["H1", "H3", "U26", "PB0", "PA3", "X6511"]),
    (36, "ReikiC/SmartHome-Hardwares", "ba51cbc4839101e9bd8056481d5b0a40c77e6ea1", ["H1", "H3", "H4", "U5", "U6", "VON", "ES8311", "PZ254"]),
]


def scan_repo(idx, slug, commit, tokens):
    git = REPOS_DIR / (slug.replace("/", "__") + ".git")
    info = {"index": idx, "slug": slug, "commit": commit, "status": "ok", "all_files": [], "doc_files": [], "pinout_hits": []}
    try:
        if not (git / "HEAD").exists():
            subprocess.check_call(
                ["git", "clone", "--bare", "--depth=1", "--filter=blob:none", "--single-branch", f"https://github.com/{slug}.git", str(git)],
                timeout=30,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        head = subprocess.check_output(["git", "--git-dir=" + str(git), "rev-parse", "HEAD"], timeout=10).decode().strip()
        info["head_commit"] = head
        info["commit_match"] = (head == commit)
        paths = subprocess.check_output(
            ["git", "--git-dir=" + str(git), "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "HEAD"],
            timeout=15,
        ).decode("utf-8", errors="replace").splitlines()
        info["all_files"] = paths
        doc_exts = (".md", ".txt", ".h", ".hpp", ".c", ".cpp", ".ino", ".py", ".csv", ".ioc")
        docs = [p for p in paths if p.lower().endswith(doc_exts) and not p.lower().endswith((".epro", ".epro2"))]
        info["doc_files"] = docs[:40]
        pat = re.compile(r"\b(" + "|".join(re.escape(t) for t in tokens) + r")\b", re.I)
        for dp in docs[:20]:
            try:
                txt = subprocess.check_output(
                    ["git", "--git-dir=" + str(git), "show", f"HEAD:{dp}"],
                    timeout=15,
                    stderr=subprocess.DEVNULL,
                ).decode("utf-8", errors="replace")
            except Exception:
                continue
            for ln_no, line in enumerate(txt.splitlines(), 1):
                if pat.search(line):
                    info["pinout_hits"].append({"file": dp, "line": ln_no, "text": line.strip()[:160]})
                    if len(info["pinout_hits"]) >= 30:
                        break
    except Exception as e:
        info["status"] = f"error:{e!r}"
    return info


def main():
    scan = [scan_repo(*r) for r in REPOS]
    (OUT / "lost13-repo-scan.json").write_text(json.dumps(scan, indent=2, ensure_ascii=False), encoding="utf-8")
    scan_by_idx = {s["index"]: s for s in scan}
    for s in scan:
        print(f"REPO {s['index']} {s['slug']}: status={s['status']} files={len(s['all_files'])} docs={len(s['doc_files'])} hits={len(s['pinout_hits'])} match={s.get('commit_match')}")
        for d in s["doc_files"][:8]:
            print("   doc:", d)
        for h in s["pinout_hits"][:6]:
            print(f"   hit {h['file']}:{h['line']} -> {h['text']}")

    # Write full provenance lost13.csv (incorporates latest u predictions if regression.csv exists)
    lost13 = json.loads((CACHE / "r21n-recheck/lost13.json").read_bytes())
    t2t_map = {}
    with (CACHE / "r21t/regression.csv").open(encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            k = (int(row["index"]), row["pcb"], row["target"], tuple(sorted(ast.literal_eval(row["origin"]))))
            t2t_map[k] = row

    t2u_map = {}
    if (OUT / "regression.csv").exists():
        with (OUT / "regression.csv").open(encoding="utf-8-sig") as f:
            for row in csv.DictReader(f):
                k = (int(row["index"]), row["pcb"], row["target"], tuple(sorted(ast.literal_eval(row["origin"]))))
                t2u_map[k] = row

    rows = []
    for t in lost13:
        idx = int(t["index"])
        k = (idx, t["pcb"], t["target"], tuple(sorted(t["origin"])))
        rt = t2t_map.get(k, {})
        ru = t2u_map.get(k, {})
        gold = t["gold"]
        s_pred = ast.literal_eval(rt["s"]) if rt.get("s") else []
        t_pred = ast.literal_eval(rt["t"]) if rt.get("t") else []
        u_pred = ast.literal_eval(ru["u"]) if ru.get("u") else t_pred
        u_status = "hit" if u_pred == gold else ("wrong" if u_pred else "abstain")
        sc = scan_by_idx[idx]
        hits_count = len(sc["pinout_hits"])
        if u_status == "hit" and idx == 21 and t["target"] == "H2":
            disp = "preserved_recovered_21_H2"
            missing = "none"
            ev_src = f"local_regression_preserved (repo {sc['slug']} HEAD={sc.get('head_commit','')[:10]})"
        else:
            disp = "blocked_missing_independent_evidence"
            missing = (
                "independent mating harness pinout table / module pin-mapping doc / firmware GPIO header "
                f"(repo {sc['slug']} scanned: {len(sc['doc_files'])} docs, {hits_count} token mentions — insufficient to uniquely assign board-end pin order without mirroring risk)"
            )
            ev_src = f"git_bare_tree_scan:{sc['slug']}@{sc.get('head_commit','')[:10]} (status={sc['status']}, docs={len(sc['doc_files'])}, hits={hits_count})"

        rows.append({
            "index": idx,
            "pcb": t["pcb"],
            "target": t["target"],
            "origin": ";".join(t["origin"]),
            "gold": gold,
            "s_pred": s_pred,
            "t_pred": t_pred,
            "u_pred": u_pred,
            "u_status": u_status,
            "evidence_source": ev_src,
            "commit_match": sc.get("commit_match"),
            "disposition": disp,
            "missing_material": missing,
        })

    with (OUT / "lost13.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    print("U05 LOST13 SUMMARY:", dict(Counter(r["u_status"] for r in rows)))


if __name__ == "__main__":
    main()

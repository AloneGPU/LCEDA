"""R21 T2w W06: STRICTLY INDEPENDENT SCORER (r21w_independent_scorer.py).

MUST NOT IMPORT ANY PREDICTION MODEL, TRAINING SCRIPT, OR POLICY MODULE!
Verifies .cache/r21w/sealed.json hashes, re-extracts raw PCB PAD_NET directly from git blobs
(supporting BOTH .epro2 and .epro v1 archives with verified ATTR/PAD_NET indices),
and independently scores ALL methods (rules, m, t2n_strict, s, t, u, gnn, v, w).
"""
from collections import Counter, defaultdict
import csv
import hashlib
import io
import json
from pathlib import Path
import re
import statistics
import subprocess
import sys
import zipfile

# STRICT ZERO-MODEL IMPORTS: only pure epro2 zip parser for raw PAD_NET extraction
sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21s_ep as ep_s

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
W = CACHE / "r21w"


def sha_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def metrics_for(rows, key):
    by_proj = defaultdict(lambda: [0, 0])
    grps = defaultdict(list)
    for r in rows:
        idx = r["index"]
        by_proj[idx][1] += 1
        if sorted(r[key]) == sorted(r["gold"]):
            by_proj[idx][0] += 1
        grps[(idx, r["pcb"], r["target"])].append(r)
    splits, conflicts, partials = 0, 0, 0
    for grp in grps.values():
        for r in grp:
            g, y = set(r["gold"]), set(r[key])
            if len(g) > 1:
                if sum(bool(g & set(u[key])) for u in grp) > 1:
                    splits += 1
                elif y and y < g:
                    partials += 1
        owners = Counter(p for r in grp for p in r[key])
        conflicts += sum(v > 1 for v in owners.values())
    hit = sum(v[0] for v in by_proj.values())
    issued = sum(bool(r[key]) for r in rows)
    multi = sum(len(r["gold"]) > 1 for r in rows)
    full = sum(sorted(r[key]) == sorted(r["gold"]) and len(r["gold"]) > 1 for r in rows)
    macro = statistics.mean(h / n for h, n in by_proj.values()) if by_proj else 0.0
    largest = max(by_proj, key=lambda idx: by_proj[idx][1]) if by_proj else None
    dl_h = sum(v[0] for idx, v in by_proj.items() if idx != largest)
    dl_n = sum(v[1] for idx, v in by_proj.items() if idx != largest)
    return {
        "n": len(rows), "projects": len(by_proj), "hit": hit,
        "hitRate": round(hit / len(rows), 4) if rows else 0.0,
        "issued": issued, "coverage": round(issued / len(rows), 4) if rows else 0.0,
        "abstainRate": round(1 - issued / len(rows), 4) if rows else 0.0,
        "precision": round(hit / issued, 4) if issued else 0.0,
        "multi": multi, "multiFull": full,
        "multiFullRate": round(full / multi, 4) if multi else 0.0,
        "splits": splits, "partials": partials, "conflicts": conflicts,
        "macro": round(macro, 4), "dropLargest": [dl_h, dl_n],
    }


def main():
    sealed = json.loads((W / "sealed.json").read_bytes())
    for rel, exp in sealed.items():
        assert sha_file(ROOT / rel) == exp, f"SEAL BROKEN: {rel}"

    rows = []
    mcu_projects = set()
    for f in sorted((W / "blind-pred").glob("*.json")):
        i = int(f.stem)
        source = json.loads((W / "blind" / f"{i}-source.json").read_bytes())
        raw = subprocess.check_output(["git", "--git-dir=" + source["gitDir"], "show", f"{source['commit']}:{source['path']}"], timeout=90)
        assert hashlib.sha256(raw).hexdigest() == source["sha"]
        fmt = source.get("format") or ("epro2" if source["path"].lower().endswith(".epro2") else "epro")
        nets = defaultdict(list)
        if fmt == "epro2":
            for (kind, uid), doc in ep_s.documents(raw).items():
                if kind != "PCB":
                    continue
                refs = ep_s.attrs(doc)
                for k, v in doc["PAD_NET"].items():
                    _, parent, num, _ = json.loads(k)
                    if v["padNet"]:
                        nets[(uid, v["padNet"])].append(f"{refs[parent].get('Designator')}.{num}")
        else:
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                p_info = json.loads(z.read("project.json").decode("utf-8-sig"))
                for uid in p_info.get("pcbs", {}):
                    epcb_name = f"PCB/{uid}.epcb"
                    if epcb_name not in z.namelist():
                        matches_ep = [nm for nm in z.namelist() if nm.endswith(".epcb") and uid in nm]
                        if not matches_ep:
                            continue
                        epcb_name = matches_ep[0]
                    comps = {}
                    for ln in z.read(epcb_name).decode("utf-8-sig", errors="replace").splitlines():
                        ln = ln.strip()
                        if not ln.startswith("["):
                            continue
                        try:
                            arr = json.loads(ln)
                        except Exception:
                            continue
                        if arr[0] == "ATTR" and len(arr) >= 9 and arr[7] == "Designator":
                            comps[str(arr[3])] = str(arr[8])
                        elif arr[0] == "ATTR" and len(arr) >= 6 and arr[4] == "Designator":
                            comps[str(arr[2])] = str(arr[5])
                        elif arr[0] == "PAD_NET" and len(arr) >= 4:
                            cid, pad_num, net_name = str(arr[1]), str(arr[2]), str(arr[3] or "")
                            if net_name and comps.get(cid):
                                nets[(uid, net_name)].append(f"{comps[cid]}.{pad_num}")
        physical = {(u, tuple(sorted(p))) for (u, _), p in nets.items()}
        for q in json.loads(f.read_bytes()):
            prefix = q["target"] + "."
            matches = [
                ends for u, ends in physical
                if u == q["pcb"]
                and any(e.startswith(prefix) for e in ends)
                and sorted(e for e in ends if not e.startswith(prefix)) == sorted(q["peers"])
            ]
            assert len(matches) == 1, (i, q["target"], len(matches))
            origin = matches[0]
            if re.search(r"PA\d|PB\d|PC\d|GPIO\d|STM32|ESP32|RP2040", " ".join(str(x) for x in q.get("names", {}).values()), re.I):
                mcu_projects.add(i)
            rows.append({
                "index": i,
                "origin": origin,
                "gold": sorted(e.rsplit(".", 1)[1] for e in origin if e.startswith(prefix)),
                **q,
            })

    if not rows:
        report = {"n_tasks": 0, "n_projects": 0, "n_multi": 0, "n_mcu_projects": 0, "methods": {}, "gates": {"projects_ge_15": False, "tasks_ge_600": False, "multi_ge_60": False, "mcu_projects_ge_5": False}, "sealed_verified": True, "scorer_imports_model": False}
        (W / "w09-blind-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print("W06 INDEPENDENT SCORE: 0 ready blind tasks")
        return

    assert len(rows) == len({(r["index"], r["pcb"], r["target"], tuple(sorted(r["origin"]))) for r in rows})
    with (W / "w09-blind-cases.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    keys = ("rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w")
    report = {
        "n_tasks": len(rows),
        "n_projects": len({r["index"] for r in rows}),
        "n_multi": sum(len(r["gold"]) > 1 for r in rows),
        "n_mcu_projects": len(mcu_projects),
        "methods": {k: metrics_for(rows, k) for k in keys if k in rows[0]},
        "gates": {
            "projects_ge_15": len({r["index"] for r in rows}) >= 15,
            "tasks_ge_600": len(rows) >= 600,
            "multi_ge_60": sum(len(r["gold"]) > 1 for r in rows) >= 60,
            "mcu_projects_ge_5": len(mcu_projects) >= 5,
        },
        "sealed_verified": True,
        "scorer_imports_model": False,
    }
    (W / "w09-blind-report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"W06 INDEPENDENT SCORE: projects={report['n_projects']} tasks={report['n_tasks']} multi={report['n_multi']} mcu={report['n_mcu_projects']}")
    for k, m in report["methods"].items():
        print(f"  {k:12s} hit={m['hit']:3d}/{m['n']} ({m['hitRate']*100:5.2f}%) iss={m['issued']:3d} prec={m['precision']*100:5.2f}% fl={m['multiFull']:2d}/{m['multi']} sp={m['splits']} cf={m['conflicts']} macro={m['macro']:.4f}")


if __name__ == "__main__":
    main()

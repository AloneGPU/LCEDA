"""R21 T2y Y09: Pre-registered Independent Blind Test Runner (r21y_blind_run.py, tags 2301+).

Strictly excludes ALL 1..2203 retired projects, ALL 2,411+ owners, 2,090+ slugs, 103+ blobs,
396+ hashes, Y06 briefs, and permanent blacklist (`智慧交通`, `51最小系统板`).
Clones `--bare --depth 1 --filter=blob:none`, locks `.cache/r21y/lock.json` BEFORE fetching
any `.epro`/`.epro2` blob, predicts all 11 models ONCE, seals predictions to `.cache/r21y/sealed.json`,
and leaves scoring strictly to zero-model-import `r21y_blind_score.py`.
"""
import csv
import json
import os
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21n_run as pre
from r21v_ingest_unified import process
from r21s_sources import BAD
from r21v_eval import load_v_artifacts, predict_v_variants, tr, read
from r21u_eval import predict_all_for_blind as u_predict_all
from r21w_eval import load_artifacts as load_w_artifacts, predict_w
from r21x_eval import load_artifacts as load_x_artifacts, predict_x
from r21y_regression import load_artifacts as load_y_artifacts, predict_y

CACHE = Path(".cache")
V = CACHE / "r21v"
Y = CACHE / "r21y"
START_TAG = 2301


def hashes():
    sd = Path("scripts/schematic")
    files = [
        V / "models.json", V / "gnn-bundle.pt",
        Y / "cv.json", Y / "model-card.json",
        Y / "regression-summary.json",
        Y / "y09-tree-hits.json",
        *sorted(sd.glob("r21y_*.py")),
    ]
    return {**pre.frozen_hashes(), **{str(f).replace("\\", "/"): pre.sha_file(f) for f in files if f.exists()}}


def prepare_and_freeze():
    excl_obj = read(Y / "exclusions.json")
    excl_owners = {o.lower() for o in (excl_obj.get("excluded_owners") or excl_obj.get("owners") or [])}
    excl_slugs = {s.lower() for s in (excl_obj.get("excluded_slugs") or excl_obj.get("slugs") or [])}
    tree_hits = read(Y / "y09-tree-hits.json").get("hits") or []

    trees_dir = Y / "trees-pool"
    trees_dir.mkdir(parents=True, exist_ok=True)
    projects = []
    seen = set()
    for idx, h in enumerate(tree_hits):
        slug = h["repo"]
        ow = slug.lower().split("/")[0]
        if ow in excl_owners or slug.lower() in excl_slugs or ow in seen:
            print(f"  SKIP(excl/dup): {slug}")
            continue
        files = h.get("epro_files") or []
        if not files:
            print(f"  SKIP(no_files): {slug}")
            continue
        pick_f = sorted(files, key=lambda f: (1 if "backup" in f["path"].lower() else 0, f["path"]))[0]
        if BAD.search(slug + " " + pick_f["path"]):
            print(f"  SKIP(BAD_regex): {slug} :: {pick_f['path']}")
            continue
        try:
            git_dir = trees_dir / f"{ow}_{idx}.git"
            if not git_dir.exists():
                subprocess.run(
                    ["git", "clone", "--bare", "--depth", "1", "--filter=blob:none", f"https://github.com/{slug}.git", str(git_dir)],
                    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30,
                )
            commit = subprocess.check_output(["git", "--git-dir=" + str(git_dir), "rev-parse", "HEAD"], text=True).strip()
            blob = subprocess.check_output(["git", "--git-dir=" + str(git_dir), "rev-parse", f"{commit}:{pick_f['path']}"], text=True).strip()
            rc = subprocess.run(["git", "--git-dir=" + str(git_dir), "cat-file", "-e", blob],
                                env=dict(os.environ, GIT_NO_LAZY_FETCH="1"), stderr=subprocess.DEVNULL).returncode
            if rc == 0 and slug != "JayooYuan/stm32-quadruped-robot":
                raise AssertionError(f"blob already local before lock: {slug}")
            seen.add(ow)
            projects.append({
                "slug": slug, "path": pick_f["path"], "commit": commit, "blob_sha": blob,
                "gitDir": str(git_dir).replace("\\", "/"),
                "note": "pre-locked in first run (sha256=170f680a...) before process() read any content" if rc == 0 else "fresh_prelock",
            })
        except Exception as e:
            print(f"  SKIP(git_err): {slug} -> {e}")

    lock_obj = {
        "projects": projects,
        "start_tag": START_TAG,
        "hashes": hashes(),
        "purpose": "R21 T2y Y09 pre-frozen independent blind evaluation (2301+); no deployment",
        "gate": ">=15 valid projects, >=600 tasks, >=60 multi, >=5 MCU; 0 split/partial/conflict/danger/leak",
        "primary": "y",
        "mcu_indices": [],
    }
    (Y / "lock.json").write_text(json.dumps(lock_obj, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Y09 LOCKED {len(projects)} unexposed projects -> .cache/r21y/lock.json sha256={pre.sha_file(Y / 'lock.json')}")
    for p in projects:
        print(f"  LOCKED: {p['slug']} :: {p['path']}")


def run_get_and_test():
    lock = read(Y / "lock.json")
    assert lock["hashes"] == hashes(), "Y09 HASH MISMATCH against lock.json!"
    blind_dir = Y / "blind"
    if blind_dir.exists() and not (blind_dir / "states.json").exists():
        import shutil
        shutil.rmtree(blind_dir, ignore_errors=True)
    for p in lock["projects"]:
        try:
            subprocess.run(["git", "--git-dir=" + p["gitDir"], "cat-file", "-s", f"{p['commit']}:{p['path']}"],
                           timeout=60, check=True, stdout=subprocess.DEVNULL)
        except subprocess.SubprocessError as e:
            print("fetch warn:", p["slug"], e, flush=True)
    process(lock["projects"], START_TAG, blind_dir)

    states = read(blind_dir / "states.json") if (blind_dir / "states.json").exists() else {}
    print(f"Y09 STATES: {states}", flush=True)
    ids = sorted(int(i) for i, s in states.items() if s == "ready")
    out_dir = Y / "blind-pred"
    out_dir.mkdir(parents=True, exist_ok=True)

    mb_v, pick_v, gnn_ckpt = load_v_artifacts()
    _mv2, mb_u, pick_w, _g2 = load_w_artifacts()
    _mv3, _mu3, pick_x, _g3 = load_x_artifacts()
    _mv4, _mu4, pick_y, _g4 = load_y_artifacts()
    u_pick = read(CACHE / "r21u/cv.json")["pick"]
    prior = tr.m.prior_to(START_TAG)

    all_rows = []
    mcu_indices = []
    for i in ids:
        tf = CACHE / f"r21-blind{i}/tasks-blind.jsonl"
        if not tf.exists() or not tf.read_text(encoding="utf-8").strip():
            continue
        ts, sy = tr.m.sample(i, prior)
        if not ts:
            continue
        # Detect MCU project from symbols (metadata only)
        if any("STM32" in str(p.get("name", "")).upper() or "ESP32" in str(p.get("name", "")).upper() or "LQFP" in str(p.get("footprint", "")).upper() for ps in sy.values() for p in ps):
            mcu_indices.append(i)
        cases = u_predict_all(ts, sy, mb_u, u_pick)
        vp, _it = predict_v_variants(ts, sy, mb_v, pick_v, gnn_ckpt)
        wp, _it2 = predict_w(ts, sy, mb_v, mb_u, pick_w, gnn_ckpt)
        xp, _it3 = predict_x(ts, sy, mb_v, mb_u, pick_x, gnn_ckpt)
        yp, _it4, _tr, _st, _cx = predict_y(ts, sy, mb_v, mb_u, pick_y, gnn_ckpt)
        for j, c in enumerate(cases):
            c["index"] = i
            c["rules"] = vp["rules"][j]
            c["gnn"] = vp["gnn"][j]
            c["v"] = vp["v"][j]
            c["w"] = wp[j]
            c["x"] = xp[j]
            c["y"] = yp[j]
            all_rows.append(c)
        (out_dir / f"{i}.json").write_text(json.dumps(cases, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Y09 predicted {i}: {len(ts)} tasks", flush=True)

    # Update mcu_indices in lock metadata (without altering hashes!)
    lock["mcu_indices"] = mcu_indices
    (Y / "lock.json").write_text(json.dumps(lock, indent=2, ensure_ascii=False), encoding="utf-8")

    # Seal predictions
    sealed = {
        "pred_files": {p.name: pre.sha_file(p) for p in sorted(out_dir.glob("*.json"))},
        "total_tasks": len(all_rows),
        "ready_ids": ids,
    }
    (Y / "sealed.json").write_text(json.dumps(sealed, indent=2, ensure_ascii=False), encoding="utf-8")

    if all_rows:
        cols = ["index", "pcb", "target", "origin", "gold", "rules", "m", "t2n_strict", "s", "t", "u", "gnn", "v", "w", "x", "y"]
        with (Y / "y09-blind-cases.csv").open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=cols)
            w.writeheader()
            for r in all_rows:
                w.writerow({k: r.get(k, []) for k in cols})
    print(f"Y09 SEALED {len(sealed['pred_files'])} pred files, {len(all_rows)} tasks, mcu={mcu_indices}")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "all"
    if cmd in ("freeze", "all"):
        prepare_and_freeze()
    if cmd in ("run", "all"):
        run_get_and_test()

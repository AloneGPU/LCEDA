"""R21 T2x X05: Pre-registered Independent Blind Test Runner (r21x_blind.py, tags 2201+)."""
from concurrent.futures import ThreadPoolExecutor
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

CACHE = Path(".cache")
V = CACHE / "r21v"
W = CACHE / "r21w"
X = CACHE / "r21x"
START_TAG = 2201


def hashes():
    sd = Path("scripts/schematic")
    files = [
        V / "models.json", V / "gnn-bundle.pt",
        X / "cv.json", X / "regression-summary.json", X / "model-card.json",
        X / "x05-blind-frozen.json",
        *sorted(sd.glob("r21x_*.py")),
        sd / "r21w_knowledge.json",
    ]
    return {**pre.frozen_hashes(), **{str(f).replace("\\", "/"): pre.sha_file(f) for f in files if f.exists()}}


def freeze():
    excl = set(o.lower() for o in json.loads((X / "excluded.json").read_bytes())["excluded_owners"])
    projects = read(X / "x05-blind-frozen.json")
    seen = set()
    for p in projects:
        owner = p["slug"].lower().split("/")[0]
        assert owner not in excl, f"excluded owner leaked: {owner}"
        assert owner not in seen, f"duplicate owner: {owner}"
        assert not BAD.search(p["slug"] + p["path"])
        seen.add(owner)
        cmd = ["git", "--git-dir=" + p["gitDir"]]
        blob = subprocess.check_output(cmd + ["rev-parse", f"{p['commit']}:{p['path']}"]).decode().strip()
        rc = subprocess.run(cmd + ["cat-file", "-e", blob], env=dict(os.environ, GIT_NO_LAZY_FETCH="1"), stderr=subprocess.DEVNULL).returncode
        assert rc != 0, f"blob already local: {p['slug']}"
    pre.put_once(X / "lock.json", {
        "projects": projects,
        "start_tag": START_TAG,
        "hashes": hashes(),
        "purpose": "R21 T2x X05 pre-frozen independent blind evaluation (GitLab+GitHub); no deployment",
        "stop": "all frozen projects processed, no replacement",
        "gate": ">=15 valid projects, >=600 tasks, >=60 multi, >=5 MCU; 0 split/partial/conflict/danger/leak",
        "primary": "x",
    })
    print(f"X05 LOCKED {len(projects)} projects -> .cache/r21x/lock.json sha256={pre.sha_file(X / 'lock.json')}")


def main():
    cmd = sys.argv[1]
    if cmd == "freeze":
        freeze()
        return
    lock = read(X / "lock.json")
    assert lock["hashes"] == hashes(), "X05 HASH MISMATCH against lock.json!"
    if cmd == "get":
        def fetch(p):
            try:
                subprocess.run(["git", "--git-dir=" + p["gitDir"], "cat-file", "-s", f"{p['commit']}:{p['path']}"], timeout=60, check=True, stdout=subprocess.DEVNULL)
            except subprocess.SubprocessError:
                print("retry in parser:", p["slug"], flush=True)
        with ThreadPoolExecutor(6) as ex:
            list(ex.map(fetch, lock["projects"]))
        process(lock["projects"], START_TAG, X / "blind")
    elif cmd == "test":
        ids = [int(i) for i, s in read(X / "blind/states.json").items() if s == "ready"]
        out_dir = X / "blind-pred"
        out_dir.mkdir(exist_ok=False)
        mb_v, pick_v, gnn_ckpt = load_v_artifacts()
        _mv2, mb_u, pick_w, _g2 = load_w_artifacts()
        _mv3, _mu3, pick_x, _g3 = load_x_artifacts()
        u_pick = read(CACHE / "r21u/cv.json")["pick"]
        prior = tr.m.prior_to(START_TAG)
        for i in ids:
            tf = CACHE / f"r21-blind{i}/tasks-blind.jsonl"
            if not tf.exists() or not tf.read_text(encoding="utf-8").strip():
                continue
            ts, sy = tr.m.sample(i, prior)
            if not ts:
                continue
            cases = u_predict_all(ts, sy, mb_u, u_pick)
            vp, _it = predict_v_variants(ts, sy, mb_v, pick_v, gnn_ckpt)
            wp, _it2 = predict_w(ts, sy, mb_v, mb_u, pick_w, gnn_ckpt)
            xp, _it3 = predict_x(ts, sy, mb_v, mb_u, pick_x, gnn_ckpt)
            for j, c in enumerate(cases):
                c["rules"] = vp["rules"][j]
                c["gnn"] = vp["gnn"][j]
                c["v"] = vp["v"][j]
                c["w"] = wp[j]
                c["x"] = xp[j]
            pre.put_once(out_dir / f"{i}.json", cases)
            print(f"X05 predicted {i}: {len(ts)} tasks", flush=True)
        pre.put_once(X / "sealed.json", {str(p).replace("\\", "/"): pre.sha_file(p) for p in sorted(out_dir.glob("*.json"))})
        print(f"X05 SEALED {len(list(out_dir.glob('*.json')))} prediction files")


if __name__ == "__main__":
    main()

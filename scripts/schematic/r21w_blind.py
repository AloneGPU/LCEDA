"""R21 T2w W06: Pre-registered Independent Blind Test Runner (r21w_blind.py, tags 2101+).

Commands:
  freeze -> locks candidate list, hashes, scripts, models, rules BEFORE fetching any blob
  get    -> fetches & ingests blobs via r21v_ingest_unified (BOM Jaccard < 0.45 inter & intra batch)
  test   -> predicts ALL methods (rules, m, t2n_strict, s, t, u, gnn, v, w) and seals sealed.json
"""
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

CACHE = Path(".cache")
W = CACHE / "r21w"
V = CACHE / "r21v"
START_TAG = 2101


def hashes():
    sd = Path("scripts/schematic")
    files = [
        V / "models.json", V / "gnn-bundle.pt",
        W / "cv.json", W / "regression-summary.json", W / "model-card.json",
        W / "ablation.json", W / "w09-available-frozen.json",
        *sorted(sd.glob("r21w_*.py")),
        sd / "r21w_knowledge.json",
    ]
    return {**pre.frozen_hashes(), **{str(f).replace("\\", "/"): pre.sha_file(f) for f in files if f.exists()}}


def freeze():
    excl = set(o.lower() for o in json.loads((W / "excluded.json").read_bytes())["excluded_owners"])
    projects = read(W / "w09-available-frozen.json")
    seen = set()
    for x in projects:
        owner = x["slug"].lower().split("/")[0]
        assert owner not in excl, f"excluded owner leaked: {owner}"
        assert owner not in seen, f"duplicate owner: {owner}"
        assert not BAD.search(x["slug"] + x["path"])
        seen.add(owner)
        cmd = ["git", "--git-dir=" + x["gitDir"]]
        blob = subprocess.check_output(cmd + ["rev-parse", f"{x['commit']}:{x['path']}"]).decode().strip()
        rc = subprocess.run(cmd + ["cat-file", "-e", blob], env=dict(os.environ, GIT_NO_LAZY_FETCH="1"), stderr=subprocess.DEVNULL).returncode
        assert rc != 0, f"blob already local: {x['slug']}"
    pre.put_once(W / "lock.json", {
        "projects": projects,
        "start_tag": START_TAG,
        "hashes": hashes(),
        "purpose": "R21 T2w W06 pre-frozen independent blind evaluation; no deployment",
        "stop": "all frozen projects processed, no replacement",
        "gate": ">=15 valid projects, >=600 tasks, >=60 multi, >=5 MCU; 0 split/partial/conflict/danger/leak",
        "primary": "w",
    })
    print(f"W06 LOCKED {len(projects)} projects -> .cache/r21w/lock.json sha256={pre.sha_file(W / 'lock.json')}")


def main():
    cmd = sys.argv[1]
    if cmd == "freeze":
        freeze()
        return
    lock = read(W / "lock.json")
    assert lock["hashes"] == hashes(), "W06 HASH MISMATCH against lock.json!"
    if cmd == "get":
        def fetch(x):
            try:
                subprocess.run(["git", "--git-dir=" + x["gitDir"], "cat-file", "-s", f"{x['commit']}:{x['path']}"], timeout=60, check=True, stdout=subprocess.DEVNULL)
            except subprocess.SubprocessError:
                print("retry in parser:", x["slug"], flush=True)
        with ThreadPoolExecutor(5) as ex:
            list(ex.map(fetch, lock["projects"]))
        process(lock["projects"], START_TAG, W / "blind")
    elif cmd == "test":
        ids = [int(i) for i, s in read(W / "blind/states.json").items() if s == "ready"]
        out_dir = W / "blind-pred"
        out_dir.mkdir(exist_ok=False)
        mb_v, pick_v, gnn_ckpt = load_v_artifacts()
        _mb_v2, mb_u, pick_w, _gnn2 = load_w_artifacts()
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
            vp, _items = predict_v_variants(ts, sy, mb_v, pick_v, gnn_ckpt)
            wp, _items2 = predict_w(ts, sy, mb_v, mb_u, pick_w, gnn_ckpt)
            for j, c in enumerate(cases):
                c["rules"] = vp["rules"][j]
                c["gnn"] = vp["gnn"][j]
                c["v"] = vp["v"][j]
                c["w"] = wp[j]
            pre.put_once(out_dir / f"{i}.json", cases)
            print(f"W06 predicted {i}: {len(ts)} tasks", flush=True)
        pre.put_once(W / "sealed.json", {str(p).replace("\\", "/"): pre.sha_file(p) for p in sorted(out_dir.glob("*.json"))})
        print(f"W06 SEALED {len(list(out_dir.glob('*.json')))} prediction files")


if __name__ == "__main__":
    main()

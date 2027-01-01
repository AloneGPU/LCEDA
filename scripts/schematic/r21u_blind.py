"""R21 T2u U09 pre-frozen independent blind test runner (r21u_blind.py, tags 1701+).

Strict immutable sequence:
  1. freeze -> writes .cache/r21u/lock.json (0 local blobs + all hashes)
  2. get    -> fetches & ingests via r21s_ingest (r21s_ep.py, BOM Jaccard < 0.45 inter & intra batch)
  3. test   -> predicts m/t2n_strict/o/p/q/r/s/t/u & seals .cache/r21u/sealed.json
  4. audit  -> verifies seal, re-extracts raw git PAD_NET, scores all models + slice counts
"""
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21n_run as pre
import r21s_ep as ep_s
from r21s_ingest import process
from r21s_sources import BAD
from r21u_sources import collect_t2u_excluded_owners
from r21u_eval import read, save_csv, calc_metrics, predict_all_for_blind, tr

CACHE = Path(".cache")
D = CACHE / "r21u"
START_TAG = 1701


def hashes():
    sd = Path("scripts/schematic")
    files = [
        D / "models.json", D / "cv.json", D / "regression.json",
        D / "retired-364.json", D / "retired-526.json",
        D / "model-card.json", D / "ablation.json", D / "available-frozen.json",
        *sorted(sd.glob("r21u_*.py")),
        sd / "r21u_knowledge.json",
        CACHE / "r21t/models.json", CACHE / "r21t/cv.json", CACHE / "r21t/lock.json",
        CACHE / "r21s/models.json", CACHE / "r21s/cv.json", CACHE / "r21s/lock.json",
        CACHE / "r21r/models.json", CACHE / "r21r/cv.json", CACHE / "r21r/lock.json",
    ]
    return {**pre.frozen_hashes(), **{str(f).replace("\\", "/"): pre.sha_file(f) for f in files}}


def freeze():
    projects = read(D / "available-frozen.json")
    excl = collect_t2u_excluded_owners()
    seen = set()
    for x in projects:
        owner = x["slug"].lower().split("/")[0]
        assert owner not in excl, f"excluded owner leaked: {owner}"
        assert owner not in seen, f"duplicate owner: {owner}"
        assert not BAD.search(x["slug"] + x["path"])
        seen.add(owner)
        cmd = ["git", "--git-dir=" + x["gitDir"]]
        blob = subprocess.check_output(cmd + ["rev-parse", f"{x['commit']}:{x['path']}"]).decode().strip()
        rc = subprocess.run(
            cmd + ["cat-file", "-e", blob],
            env=dict(os.environ, GIT_NO_LAZY_FETCH="1"),
            stderr=subprocess.DEVNULL,
        ).returncode
        assert rc != 0, f"blob already local: {x['slug']}"
    pre.put_once(
        D / "lock.json",
        dict(
            projects=projects,
            start_tag=START_TAG,
            hashes=hashes(),
            purpose="R21 T2u pre-frozen independent blind evaluation; no deployment",
            stop="all frozen projects processed, no replacement",
            gate=">=7 valid projects, >=180 tasks, >=20 multi; match/beat best of m/s/t on hit/cov/prec/macro/dropL; multi>=best; 0 split/partial/conflict/danger/risk",
            primary="u",
        ),
    )
    print(f"LOCKED {len(projects)} projects -> .cache/r21u/lock.json sha256={pre.sha_file(D / 'lock.json')}")


def audit():
    rows = []
    slice_counts = Counter()
    for f in sorted((D / "blind-pred").glob("*.json")):
        i = int(f.stem)
        source = read(D / "blind" / f"{i}-source.json")
        raw = subprocess.check_output(
            ["git", "--git-dir=" + source["gitDir"], "show", f"{source['commit']}:{source['path']}"],
            timeout=90,
        )
        assert hashlib.sha256(raw).hexdigest() == source["sha"]
        nets = defaultdict(list)
        for (kind, uid), doc in ep_s.documents(raw).items():
            if kind != "PCB":
                continue
            refs = ep_s.attrs(doc)
            for k, v in doc["PAD_NET"].items():
                _, parent, num, _ = json.loads(k)
                if v["padNet"]:
                    nets[(uid, v["padNet"])].append(f"{refs[parent].get('Designator')}.{num}")
        physical = {(u, tuple(sorted(p))) for (u, _), p in nets.items()}
        for q in read(f):
            prefix = q["target"] + "."
            matches = [
                ends
                for u, ends in physical
                if u == q["pcb"]
                and any(e.startswith(prefix) for e in ends)
                and sorted(e for e in ends if not e.startswith(prefix)) == sorted(q["peers"])
            ]
            assert len(matches) == 1, (i, q["target"], len(matches))
            origin = matches[0]
            names_dict = q.get("names", {})
            pin_vals = {str(v).upper() for v in names_dict.values()}
            if pin_vals & {"DP1", "DP2", "DN1", "DN2", "CC1", "CC2", "D+", "D-"}:
                slice_counts["usb"] += 1
            if q["target"].startswith(("K", "RLY")):
                slice_counts["relay_like"] += 1
            if q["target"].startswith(("H", "J", "CN", "P")):
                slice_counts["connector"] += 1
            if pin_vals & {"EN", "CE", "CE#", "RST", "NRST", "SHDN", "DE", "RE#"}:
                slice_counts["control"] += 1
            rows.append(
                dict(
                    index=i,
                    origin=origin,
                    gold=sorted(e.rsplit(".", 1)[1] for e in origin if e.startswith(prefix)),
                    **q,
                )
            )
    key = lambda t: (t["index"], t["pcb"], t["target"], tuple(sorted(t["origin"])))
    assert len(rows) == len({key(t) for t in rows})
    save_csv(D / "blind-cases.csv", rows)
    report = {mk: calc_metrics(rows, mk) for mk in ("m", "t2n_strict", "o", "p", "q", "r", "s", "t", "u")}
    report["_slice_counts"] = dict(slice_counts)
    pre.put_once(D / "blind-report.json", report)
    print(f"SCORED {len(rows)} tasks across {len({r['index'] for r in rows})} projects slices={dict(slice_counts)}")


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "freeze":
        freeze()
    lock = read(D / "lock.json")
    assert lock["hashes"] == hashes(), "HASH MISMATCH against lock.json!"
    if cmd == "get":
        def fetch(x):
            try:
                subprocess.run(
                    ["git", "--git-dir=" + x["gitDir"], "cat-file", "-s", f"{x['commit']}:{x['path']}"],
                    timeout=60,
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
            except subprocess.SubprocessError:
                print("retry in parser:", x["slug"], flush=True)

        with ThreadPoolExecutor(5) as ex:
            list(ex.map(fetch, lock["projects"]))
        process(lock["projects"], START_TAG, D / "blind")
    elif cmd == "test":
        ids = [int(i) for i, s in read(D / "blind/states.json").items() if s == "ready"]
        out_dir = D / "blind-pred"
        out_dir.mkdir(exist_ok=False)
        mb = read(D / "models.json")
        pick = read(D / "cv.json")["pick"]
        prior = tr.m.prior_to(START_TAG)
        for i in ids:
            tf = CACHE / f"r21-blind{i}/tasks-blind.jsonl"
            if not tf.exists() or not tf.read_text(encoding="utf-8").strip():
                continue
            ts, sy = tr.m.sample(i, prior)
            if ts:
                pre.put_once(out_dir / f"{i}.json", predict_all_for_blind(ts, sy, mb, pick))
                print(f"predicted {i}: {len(ts)} tasks", flush=True)
        pre.put_once(D / "sealed.json", {str(p).replace("\\", "/"): pre.sha_file(p) for p in sorted(out_dir.glob("*.json"))})
        print(f"SEALED {len(list(out_dir.glob('*.json')))} prediction files")
    elif cmd == "audit":
        assert all(pre.sha_file(Path(p)) == v for p, v in read(D / "sealed.json").items())
        audit()

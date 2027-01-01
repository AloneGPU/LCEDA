"""U09 post-seal independent CSV counter; ZERO model imports."""
import ast
import csv
import hashlib
import json
import statistics
from collections import Counter, defaultdict
from pathlib import Path

D = Path(".cache/r21u")
read = lambda p: json.loads((D / p).read_bytes())

lock = read("lock.json")
assert all(hashlib.sha256(Path(p).read_bytes()).hexdigest() == v for p, v in lock["hashes"].items()), "lock hash drift"
assert all(hashlib.sha256(Path(p).read_bytes()).hexdigest() == v for p, v in read("sealed.json").items()), "seal hash drift"

report = read("blind-report.json")
model_keys = [k for k in report if not k.startswith("_")]
a = list(csv.DictReader((D / "blind-cases.csv").open(encoding="utf-8-sig")))
for t in a:
    for k in ["gold", "origin", *model_keys]:
        t[k] = ast.literal_eval(t[k])
    assert sorted(e.split(".")[-1] for e in t["origin"] if e.rsplit(".", 1)[0] == t["target"]) == t["gold"]

scores = {}
for k in model_keys:
    v = report[k]
    hits = Counter()
    ns = Counter()
    groups = defaultdict(list)
    for t in a:
        i = int(t["index"])
        ns[i] += 1
        hits[i] += int(t[k] == t["gold"])
        groups[(i, t["pcb"], t["target"])].append(t)
    splits = sum(
        sum(bool(set(t["gold"]) & set(u[k])) for u in grp) > 1
        for grp in groups.values()
        for t in grp
        if len(t["gold"]) > 1
    )
    partials = sum(
        bool(t[k]) and set(t[k]) < set(t["gold"]) and len(t["gold"]) > 1
        for t in a
    )
    assert splits == len(v["split"]), (k, splits, len(v["split"]))
    assert v["hit"] == sum(hits.values()) and v["n"] == len(a)
    assert v["full"] == sum(t[k] == t["gold"] and len(t["gold"]) > 1 for t in a)
    assert v["issued"] == sum(bool(t[k]) for t in a)
    assert abs(statistics.mean(hits[i] / ns[i] for i in ns) - v["macro"]) < 1e-3
    scores[k] = dict(
        n=len(a),
        projects=len(ns),
        hits=v["hit"],
        issued=v["issued"],
        coverage=round(v["issued"] / len(a), 4) if a else 0.0,
        precision=round(v["hit"] / v["issued"], 4) if v["issued"] else 0.0,
        multi=v["multi"],
        full=v["full"],
        split=splits,
        partial=partials,
        macro=round(statistics.mean(hits[i] / ns[i] for i in ns), 4) if ns else 0.0,
        drop=v["dropLargest"],
        conflict=v["conflict"],
    )
    print(k, scores[k])

assert len(lock["projects"]) == len(read("blind/states.json")) == len(read("available-frozen.json"))
print("slice_counts:", report.get("_slice_counts", {}))
print("unique peer duties:", len({(t["index"], t["pcb"], tuple(sorted(t["origin"]))) for t in a}))
(D / "verified.json").write_text(json.dumps(scores, indent=2), encoding="utf-8")

"""U09 source-net risk scanner for T2u blind set (r21u_audit.py)."""
import hashlib
import json
from collections import defaultdict
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21s_quality import risks
from r21s_ep import documents, attrs

D = Path(".cache/r21u")


def read(p):
    return json.loads(p.read_bytes())


def audit_nets(ids, name):
    flags = []
    sources = {}
    scanned = 0
    for i in ids:
        root = D.parent / f"r21-blind{i}"
        src = root.with_name(root.name + "-input")
        if not (src / "manifest.jsonl").exists():
            continue
        m = read(src / "manifest.jsonl")
        raw = (src / m["fileName"]).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == m["sourceHash"]
        sources[i] = m["sourceHash"]
        symbols = defaultdict(list)
        for pg in read(next(root.glob("epro*.json")))["pages"]:
            for c in pg["components"]:
                symbols[(pg["source"]["pcb"], c["designator"])].append(c)
        for (kind, uid), doc in documents(raw).items():
            if kind != "PCB":
                continue
            ref = attrs(doc)
            nets = defaultdict(list)
            for k, v in doc["PAD_NET"].items():
                _, parent, num, _ = json.loads(k)
                des = ref[parent].get("Designator")
                sy = symbols[(uid, des)]
                if len(sy) != 1 or not v["padNet"]:
                    continue
                c = sy[0]
                labels = [p["name"] for p in c["pins"] if p["number"] == str(num)]
                if len(labels) != 1:
                    continue
                nets[v["padNet"]].append(dict(id=f"{des}.{num}", pin=str(num), part=c.get("lcscPart"), name=labels[0]))
            for net, ends in nets.items():
                scanned += 1
                why = risks(ends)
                if why:
                    flags.append(dict(index=i, pcb=uid, net=net, reasons=sorted(why), endpoints=ends))
    (D / name).write_text(json.dumps(dict(sources=sources, scanned=scanned, flags=flags), indent=1), encoding="utf-8")
    print(name, len(sources), scanned, len(flags))


if __name__ == "__main__":
    if (D / "blind-pred").exists():
        audit_nets(sorted(int(p.stem) for p in (D / "blind-pred").glob("*.json")), "new-risk.json")

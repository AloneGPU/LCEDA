"""R21 T2v V09: Source-net risk scanner for V09 blind batch (r21v_audit.py)."""
import hashlib
import io
import json
from collections import defaultdict
from pathlib import Path
import sys
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21s_quality import risks
from r21s_ep import documents, attrs

D = Path(".cache/r21v")


def read(p):
    return json.loads(p.read_bytes())


def extract_pcb_nets(raw: bytes, fmt: str):
    if fmt == "epro2":
        for (kind, uid), doc in documents(raw).items():
            if kind != "PCB":
                continue
            ref = attrs(doc)
            nets = defaultdict(list)
            for k, v in doc["PAD_NET"].items():
                _, parent, num, _ = json.loads(k)
                if v["padNet"]:
                    nets[v["padNet"]].append((ref[parent].get("Designator"), str(num)))
            yield uid, nets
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
                nets = defaultdict(list)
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
                            nets[net_name].append((comps[cid], pad_num))
                yield uid, nets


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
        fmt = "epro2" if m["fileName"].lower().endswith(".epro2") else "epro"
        symbols = defaultdict(list)
        for pg in read(next(root.glob("epro*.json")))["pages"]:
            for c in pg["components"]:
                symbols[(pg["source"]["pcb"], c["designator"])].append(c)
        for uid, raw_nets in extract_pcb_nets(raw, fmt):
            nets = defaultdict(list)
            for net_name, pairs in raw_nets.items():
                for des, num in pairs:
                    sy = symbols[(uid, des)]
                    if len(sy) != 1:
                        continue
                    c = sy[0]
                    labels = [p["name"] for p in c["pins"] if p["number"] == str(num)]
                    if len(labels) != 1:
                        continue
                    nets[net_name].append(dict(id=f"{des}.{num}", pin=str(num), part=c.get("lcscPart"), name=labels[0]))
            for net, ends in nets.items():
                scanned += 1
                why = risks(ends)
                if why:
                    flags.append(dict(index=i, pcb=uid, net=net, reasons=sorted(why), endpoints=ends))
    (D / name).write_text(json.dumps(dict(sources=sources, scanned=scanned, flags=flags), indent=1), encoding="utf-8")
    print(f"V09 RISK SCAN {name}: projects={len(sources)} nets_scanned={scanned} flags={len(flags)}")


if __name__ == "__main__":
    if (D / "blind-pred").exists():
        audit_nets(sorted(int(p.stem) for p in (D / "blind-pred").glob("*.json")), "v09-risk.json")

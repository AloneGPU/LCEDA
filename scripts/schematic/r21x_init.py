"""R21 T2x X01: Build excluded.json (retiring 2101) & unit-verify RS-485/32 H3 fixes."""
import json
from pathlib import Path
import sys
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from r21o_eval import tr
import r21x_policy as xpolicy

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
W = CACHE / "r21w"
X = CACHE / "r21x"
X.mkdir(parents=True, exist_ok=True)


def build_excluded():
    base = json.loads((W / "excluded.json").read_bytes())
    owners = set(o.lower() for o in base["excluded_owners"])
    slugs = set(s.lower() for s in base["excluded_slugs"])
    blobs = set(base["excluded_blobs"])
    hashes = set(base["excluded_source_hashes"])
    sf = W / "blind" / "2101-source.json"
    if sf.exists():
        src = json.loads(sf.read_bytes())
        owners.add(src["slug"].split("/")[0].lower())
        slugs.add(src["slug"].lower())
        if src.get("blob"):
            blobs.add(src["blob"])
        if src.get("sha"):
            hashes.add(src["sha"])
    out = {
        "excluded_owners": sorted(owners),
        "excluded_slugs": sorted(slugs),
        "excluded_blobs": sorted(blobs),
        "excluded_source_hashes": sorted(hashes),
        "retired_w06_slugs": ["q2499491064-gif/TickBand"],
        "counts": {"owners": len(owners), "slugs": len(slugs), "blobs": len(blobs), "hashes": len(hashes)},
    }
    (X / "excluded.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    print("EXCLUDED:", out["counts"])


def unit_verify():
    print("=== X01 UNIT VERIFY: 1123 U12, 1401 U2, 32 H3 ===")
    for idx, tgt in ((1123, "U12"), (1401, "U2"), (32, "H3")):
        ts, sy = tr.m.sample(idx, tr.m.prior_to(idx))
        items = [dict(t, truth=[], origin=[e for e in t["origin"] if e.rsplit(".", 1)[0] != t["target"]]) for t in ts]
        ctx = xpolicy.prepare_context(items, sy, enable_rs485_rede=True, enable_usb_shield_gnd=True)
        # Use flat zero scores except test header guard
        z = np.zeros(sum(len(t["numbers"]) for t in items))
        preds, trace = xpolicy.infer(items, sy, z, ctx=ctx, header_margin_min=999.0, return_trace=True)
        tgt_rows = []
        for j, t in enumerate(ts):
            if t["target"] == tgt:
                gold = sorted(t["numbers"][k] for k in t["truth"])
                tgt_rows.append((gold, sorted(preds[j] or []), [p["name"] for p in t["peers"]][:3]))
        rs_tr = [trc for trc in trace if trc.get("rule") == "rs485_half_duplex_rede_pulled"]
        print(f"  PROJ {idx} {tgt}: rs485_reserved={rs_tr}")
        for g, p, pn in tgt_rows:
            if len(g) > 1 or p or idx == 32:
                print(f"    gold={g} pred={p} peers={pn}")


if __name__ == "__main__":
    build_excluded()
    unit_verify()

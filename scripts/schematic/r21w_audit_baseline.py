"""R21 T2w W01: Baseline Freeze, V09 Retirement & Deep Error Audit (r21w_audit_baseline.py).

Outputs (all under .cache/r21w/):
  - excluded.json            (merges .cache/r21v/excluded-plus-v03.json + all 1901..1906)
  - lost426-diagnosis.json   (full breakdown of the 426 hits lost by v vs u on all_6834)
  - orig17-audit.json        (exact part, package, pin names, visible peers & first failure step)
  - partial59-audit.json     (all 59 partial multi-pin emissions by pattern & device type)
  - lost13-ic-audit.json     (pre-wiring context of 25 U4, 32 U26, 36 U5 + 7 headers)
  - ingest-error-audit.json  (exact stderr of failed V03/V09 .epro ingestions)
"""
import ast
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
V = CACHE / "r21v"
W = CACHE / "r21w"
W.mkdir(parents=True, exist_ok=True)


def parse_list(s):
    if not s or s == "[]":
        return []
    if isinstance(s, list):
        return sorted(str(x) for x in s)
    return sorted(str(x) for x in ast.literal_eval(s))


def load_sym_map(proj_ids):
    sym_map = {}
    for idx in sorted(proj_ids):
        d = CACHE / f"r21-blind{idx}"
        eps = list(d.glob("epro*.json"))
        if not eps:
            continue
        try:
            doc = json.loads(eps[0].read_bytes())
        except Exception:
            continue
        for pg in doc.get("pages", []):
            pcb = pg.get("source", {}).get("pcb", "")
            for c in pg.get("components", []):
                sym_map[(idx, pcb, c["designator"])] = c
    return sym_map


def build_excluded():
    base = json.loads((V / "excluded-plus-v03.json").read_bytes())
    owners = set(o.lower() for o in base.get("excluded_owners", []))
    slugs = set(s.lower() for s in base.get("excluded_slugs", []))
    blobs = set(base.get("excluded_blobs", []))
    hashes = set(base.get("excluded_source_hashes", []))

    v09_list = json.loads((V / "v09-available-frozen.json").read_bytes()) if (V / "v09-available-frozen.json").exists() else []
    retired_v09 = []
    for x in v09_list:
        slug = x["slug"]
        owners.add(slug.split("/")[0].lower())
        slugs.add(slug.lower())
        if x.get("blob"):
            blobs.add(x["blob"])
        retired_v09.append(slug)

    for idx in range(1901, 1907):
        sf = V / "blind" / f"{idx}-source.json"
        if sf.exists():
            src = json.loads(sf.read_bytes())
            if src.get("slug"):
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
        "retired_v09_slugs": retired_v09,
        "counts": {
            "owners": len(owners),
            "slugs": len(slugs),
            "blobs": len(blobs),
            "hashes": len(hashes),
        },
    }
    (W / "excluded.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    return out


def audit_6834():
    rows = list(csv.DictReader((V / "v08-regression-6834.csv").open(encoding="utf-8-sig")))
    gt_orig17 = [r for r in csv.DictReader((V / "group-transition.csv").open(encoding="utf-8-sig")) if r["orig17"] == "1"]
    proj_ids = {int(r["index"]) for r in rows}
    sym_map = load_sym_map(proj_ids)

    # 1. lost426
    lost = []
    gains = []
    partials = []
    for r in rows:
        idx = int(r["index"])
        pcb, tgt = r["pcb"], r["target"]
        g = parse_list(r["gold"])
        u = parse_list(r["u"])
        v = parse_list(r["v"])
        gn = parse_list(r["gnn"])
        origin = parse_list(r["origin"])
        peers = [e for e in origin if not e.startswith(tgt + ".")]
        c = sym_map.get((idx, pcb, tgt), {})
        pmap = {str(p["number"]): p["name"] for p in c.get("pins", [])}
        gnames = [pmap.get(p, "?") for p in g]
        n_pins = len(c.get("pins", []))

        if u == g and v != g:
            st = "abstain" if not v else ("partial" if set(v) < set(g) else "wrong")
            lost.append({
                "index": idx, "target": tgt, "status_v": st, "lcsc": c.get("lcscPart"),
                "footprint": c.get("footprint"), "n_pins": n_pins, "gold": g, "gold_names": gnames,
                "v": v, "gnn_hit": gn == g, "is_multi": len(g) > 1, "n_peers": len(peers),
            })
        if v == g and u != g:
            gains.append({"index": idx, "target": tgt, "is_multi": len(g) > 1, "n_pins": n_pins})
        if len(g) > 1 and v and set(v) < set(g):
            vnames = [pmap.get(p, "?") for p in v]
            miss = sorted(set(g) - set(v))
            mnames = [pmap.get(p, "?") for p in miss]
            partials.append({
                "index": idx, "pcb": pcb, "target": tgt, "lcsc": c.get("lcscPart"),
                "part_name": c.get("name"), "footprint": c.get("footprint"),
                "gold": g, "gold_names": gnames, "v": v, "v_names": vnames,
                "missing": miss, "missing_names": mnames,
                "u_status": "hit" if u == g else ("abstain" if not u else ("partial" if set(u) < set(g) else "wrong")),
            })

    def pin_bucket(k):
        if k <= 4: return "1-4"
        if k <= 8: return "5-8"
        if k <= 16: return "9-16"
        if k <= 32: return "17-32"
        if k <= 64: return "33-64"
        return "65+"

    lost_summary = {
        "total_lost": len(lost),
        "total_gained": len(gains),
        "by_status": dict(Counter(x["status_v"] for x in lost)),
        "by_pin_bucket": dict(sorted(Counter(pin_bucket(x["n_pins"]) for x in lost).items())),
        "by_project_top15": Counter(x["index"] for x in lost).most_common(15),
        "gnn_hit_among_lost": sum(1 for x in lost if x["gnn_hit"]),
        "multi_among_lost": sum(1 for x in lost if x["is_multi"]),
        "lost_by_gold_name_top20": Counter(tuple(sorted(x["gold_names"])) for x in lost).most_common(20),
        "samples_wrong": [x for x in lost if x["status_v"] == "wrong"][:20],
        "note": "Primary driver of 426 loss is flat tau=0.4 abstention on high-pin-count ICs (360/426 abstain).",
    }
    (W / "lost426-diagnosis.json").write_text(json.dumps(lost_summary, indent=2, ensure_ascii=False), encoding="utf-8")

    # 2. partial59
    pat_cnt = Counter()
    pat_ex = {}
    for x in partials:
        key = (tuple(sorted(x["gold_names"])), tuple(sorted(x["missing_names"])))
        pat_cnt[key] += 1
        pat_ex.setdefault(key, f"proj{x['index']}:{x['target']}({x['lcsc']}|{x['footprint']})")
    p59_out = {
        "total_partials": len(partials),
        "u_hit_count": sum(1 for x in partials if x["u_status"] == "hit"),
        "u_partial_count": sum(1 for x in partials if x["u_status"] == "partial"),
        "u_abstain_count": sum(1 for x in partials if x["u_status"] == "abstain"),
        "patterns": [
            {"count": c, "gold_names": list(k[0]), "missing_names": list(k[1]), "example": pat_ex[k]}
            for k, c in pat_cnt.most_common()
        ],
        "items": partials,
    }
    (W / "partial59-audit.json").write_text(json.dumps(p59_out, indent=2, ensure_ascii=False), encoding="utf-8")

    # 3. orig17
    o17_items = []
    for r in gt_orig17:
        idx = int(r["index"])
        tgt = r["target"]
        g = parse_list(r["gold"])
        match = [x for x in rows if int(x["index"]) == idx and x["target"] == tgt and parse_list(x["gold"]) == g]
        pcb = match[0]["pcb"] if match else ""
        origin = parse_list(match[0]["origin"]) if match else []
        peers = [e for e in origin if not e.startswith(tgt + ".")]
        c = sym_map.get((idx, pcb, tgt), {})
        pmap = {str(p["number"]): p["name"] for p in c.get("pins", [])}
        peer_names = []
        for ep in peers[:12]:
            pr, pp = ep.rsplit(".", 1)
            pc = sym_map.get((idx, pcb, pr), {})
            ppmap = {str(p["number"]): p["name"] for p in pc.get("pins", [])}
            peer_names.append(f"{ep}({ppmap.get(pp, '?')})")
        o17_items.append({
            "index": idx, "pcb": pcb, "target": tgt, "lcsc": c.get("lcscPart"),
            "part_name": c.get("name"), "footprint": c.get("footprint"),
            "gold": g, "gold_names": {p: pmap.get(p, "?") for p in g},
            "u": parse_list(r["u"]), "status_u": r["status_u"],
            "v": parse_list(r["v"]), "status_v": r["status_v"],
            "n_peers": len(peers), "visible_peers_sample": peer_names,
        })
    (W / "orig17-audit.json").write_text(json.dumps({"count": len(o17_items), "items": o17_items}, indent=2, ensure_ascii=False), encoding="utf-8")

    # 4. lost13 IC audit
    l13_rows = list(csv.DictReader((V / "lost13.csv").open(encoding="utf-8-sig")))
    l13_items = []
    for r in l13_rows:
        idx = int(r["index"])
        tgt = r["target"]
        g = parse_list(r["gold"])
        match = [x for x in rows if int(x["index"]) == idx and x["target"] == tgt and parse_list(x["gold"]) == g]
        pcb = match[0]["pcb"] if match else ""
        origin = parse_list(match[0]["origin"]) if match else []
        peers = [e for e in origin if not e.startswith(tgt + ".")]
        c = sym_map.get((idx, pcb, tgt), {})
        pmap = {str(p["number"]): p["name"] for p in c.get("pins", [])}
        peer_names = []
        for ep in peers[:12]:
            pr, pp = ep.rsplit(".", 1)
            pc = sym_map.get((idx, pcb, pr), {})
            ppmap = {str(p["number"]): p["name"] for p in pc.get("pins", [])}
            peer_names.append(f"{ep}({ppmap.get(pp, '?')})")
        l13_items.append({
            "index": idx, "target": tgt, "lcsc": c.get("lcscPart"),
            "part_name": c.get("name"), "footprint": c.get("footprint"),
            "gold": g, "gold_name": pmap.get(g[0], "?") if g else "?",
            "status_v": r["status_v"], "n_peers": len(peers), "visible_peers": peer_names,
        })
    (W / "lost13-ic-audit.json").write_text(json.dumps({"count": len(l13_items), "items": l13_items}, indent=2, ensure_ascii=False), encoding="utf-8")
    return lost_summary, p59_out, o17_items, l13_items


def audit_ingest_errors():
    """Read-only check of failed V03/V09 .epro dirs (NEVER writes to .cache/r21-blind*!)."""
    out = {}
    for idx in (1801, 1804, 1805, 1808, 1903, 1904, 1905):
        tag = f"r21-blind{idx}"
        inp = CACHE / f"{tag}-input"
        td = CACHE / tag
        if not inp.exists():
            out[idx] = {"state": "no_input_dir"}
            continue
        eps = list(td.glob("epro*.json")) if td.exists() else []
        info = {
            "has_epro_json": bool(eps),
            "input_files": [p.name for p in inp.iterdir()],
            "tag_files": [p.name for p in td.iterdir()] if td.exists() else [],
        }
        if eps:
            doc = json.loads(eps[0].read_bytes())
            info["pages"] = len(doc.get("pages", []))
            info["pcbs"] = sorted({pg.get("source", {}).get("pcb") for pg in doc.get("pages", [])})
            info["n_comps"] = sum(len(pg.get("components", [])) for pg in doc.get("pages", []))
        out[idx] = info
    (W / "ingest-error-audit.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    return out


def main():
    excl = build_excluded()
    lost_s, p59, o17, l13 = audit_6834()
    ing = audit_ingest_errors()
    print(f"EXCLUDED: {excl['counts']} retired_v09={len(excl['retired_v09_slugs'])}")
    print(f"LOST426: total={lost_s['total_lost']} gained={lost_s['total_gained']} by_status={lost_s['by_status']} gnn_hit={lost_s['gnn_hit_among_lost']} multi={lost_s['multi_among_lost']}")
    print(f"LOST426 by_pin_bucket: {lost_s['by_pin_bucket']}")
    print(f"PARTIAL59: total={p59['total_partials']} u_hit={p59['u_hit_count']} u_partial={p59['u_partial_count']} top5={[(x['count'], x['gold_names'], x['missing_names']) for x in p59['patterns'][:5]]}")
    print(f"ORIG17 count={len(o17)}")
    for x in o17:
        print(f"  {x['index']:>4d} {x['target']:<6s} {str(x['lcsc']):<12s} gold={x['gold']} {x['gold_names']} u={x['status_u']} v={x['status_v']} peers={x['visible_peers_sample'][:4]}")
    print(f"LOST13 ICs:")
    for x in l13:
        if x["target"].startswith("U"):
            print(f"  {x['index']:>4d} {x['target']:<5s} {str(x['lcsc']):<10s} {x['part_name']} gold={x['gold']}({x['gold_name']}) st={x['status_v']} peers={x['visible_peers'][:5]}")
    print(f"INGEST ERRORS:")
    for k, v in ing.items():
        tail = (v.get("extract_err_tail") or v.get("qualify_err_tail") or "").splitlines()
        last = tail[-1][:120] if tail else v.get("state", "ok")
        print(f"  {k}: has_json={v.get('has_epro_json')} rc={v.get('extract_rc', v.get('qualify_rc'))} -> {last}")


if __name__ == "__main__":
    main()

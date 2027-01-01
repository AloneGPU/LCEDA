"""W5/V06 diagnostic inspector: 2 new splits (1714 U2, 1715 U_RST), 8 u-review prompts, 9 W3 disagreements."""
import ast, csv, json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
rows = list(csv.DictReader((ROOT / ".cache/r21u/blind-cases.csv").open(encoding="utf-8-sig")))

out = {"new_splits": {}, "u_review_8": [], "w3_disagreements_9": []}
for idx, tgt in [(1714, "U2"), (1715, "U_RST")]:
    items = []
    for r in rows:
        if int(r["index"]) == idx and r["target"] == tgt:
            nm = ast.literal_eval(r["names"])
            g = ast.literal_eval(r["gold"])
            t = ast.literal_eval(r["t"])
            u = ast.literal_eval(r["u"])
            items.append({
                "gold": g, "gold_names": {p: nm.get(p) for p in g},
                "t": t, "t_names": {p: nm.get(p) for p in t},
                "u": u, "u_names": {p: nm.get(p) for p in u},
                "peers": ast.literal_eval(r["peerNames"]),
            })
    out["new_splits"][f"{idx}_{tgt}"] = items
    print(f"=== {idx} {tgt} ({len(items)} tasks) ===")
    for it in items:
        print("  gold=", it["gold"], it["gold_names"], "| u=", it["u"], it["u_names"], "| peers=", it["peers"])

urev = json.loads((ROOT / ".cache/r21-graph-candidate/u-review.json").read_bytes())
print("=== 8 U-REVIEW PROMPTS ===")
for x in urev:
    r = rows[x["key"]]
    nm = ast.literal_eval(r["names"])
    u = ast.literal_eval(r["u"])
    g = ast.literal_eval(r["gold"])
    rec = {
        "key": x["key"], "index": int(r["index"]), "target": r["target"],
        "reasons": x["reasons"], "exact": x["exact"],
        "u": u, "u_names": {p: nm.get(p) for p in u},
        "gold": g, "gold_names": {p: nm.get(p) for p in g},
        "peers": ast.literal_eval(r["peerNames"]),
    }
    out["u_review_8"].append(rec)
    print(f"  idx={rec['index']} {rec['target']} exact={rec['exact']} reasons={rec['reasons']} u={u}{list(rec['u_names'].values())} gold={g}{list(rec['gold_names'].values())} peers={rec['peers']}")

oof = json.loads((ROOT / ".cache/r21-graph-candidate/oof.json").read_bytes())
oof_map = {r["key"]: r for r in oof}
dis = json.loads((ROOT / ".cache/r21-graph-candidate/disagreements.json").read_bytes())
print("=== 9 W3 DISAGREEMENTS ===")
for d in dis:
    r = oof_map[d["key"]]
    cn = [r["names"].get(p) for p in d["candidate"]]
    gn = [r["names"].get(p) for p in r["gold"]]
    hit = set(d["candidate"]) == set(r["gold"])
    rec = {
        "key": d["key"], "family": r["family"],
        "candidate": d["candidate"], "candidate_names": cn,
        "gold": r["gold"], "gold_names": gn,
        "hit": hit, "peers": r["peers"],
    }
    out["w3_disagreements_9"].append(rec)
    print(f"  fam={r['family']} cand={d['candidate']}{cn} gold={r['gold']}{gn} hit={hit} peers={r['peers'][:6]}")

(ROOT / ".cache/r21v/v05-v06-cases.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")

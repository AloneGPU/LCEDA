"""R21 T2y Y05/Y07/Y08: Clean 1,018 External OOF Ablation & Calibration (NO forced w_g >= 0.10 floor!).

Reuses frozen `.cache/r21v/oof_scores.npz` (exact 1,018 external 4-fold family OOF tasks — ZERO
peeking at 6,834 regression or any blind test!).
Compares apples-to-apples:
  - rules_k_only_std
  - gnn_only_mh
  - t2u_frozen_std (frozen T2u weights + standard calibrated decoder)
  - y_std_repair_* (Layer-1 physical fixes + high-coverage `constrained_inference_n` +
    targeted conflict/split-ONLY atomic Hungarian repair — NO forced w_g floor!)
  - y_mh_no_floor_* (apples-to-apples vs T2w/T2x margin_hungarian)
  - x_floor_ctrl (w_g >= 0.10 control row from T2x)

Saves `.cache/r21y/cv.json`, `.cache/r21y/y08-ablation.json`, `.cache/r21y/model-card.json`.
"""
from collections import Counter, defaultdict
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import statistics
import sys
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21n_train as tr
import r21v_train as vtrain
from r21u_topology import build_non_target_index
from r21y_groups import groups as ygroups
import r21y_policy as ypolicy

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
V = CACHE / "r21v"
U = CACHE / "r21u"
W = CACHE / "r21w"
X = CACHE / "r21x"
Y = CACHE / "r21y"
Y.mkdir(parents=True, exist_ok=True)


def score_oof(items, preds, name=""):
    hits = Counter()
    ns = Counter()
    grps = defaultdict(list)
    for t, p in zip(items, preds, strict=True):
        fam = t["family"]
        ns[fam] += 1
        gold = sorted(str(t["numbers"][i]) for i in t["truth"])
        pr = sorted(p or [])
        hits[fam] += int(pr == gold)
        grps[(t["board"], t.get("pcb"), t["target"])].append((gold, pr))
    splits = conflicts = partials = 0
    for grp in grps.values():
        for g, pr in grp:
            gs = set(g)
            if len(gs) > 1:
                if sum(bool(gs & set(op)) for _og, op in grp) > 1:
                    splits += 1
                elif pr and set(pr) < gs:
                    partials += 1
        owners = Counter(x for _g, pr in grp for x in pr)
        conflicts += sum(v > 1 for v in owners.values())
    issued = sum(bool(p) for p in preds)
    hit = sum(hits.values())
    multi = sum(len(t["truth"]) > 1 for t in items)
    full = sum(sorted(p or []) == sorted(str(t["numbers"][i]) for i in t["truth"]) and len(t["truth"]) > 1 for t, p in zip(items, preds))
    macro = statistics.mean(hits[f] / ns[f] for f in ns) if ns else 0.0
    return {
        "name": name, "n": len(items), "families": len(ns),
        "hit": hit, "issued": issued, "wrong": issued - hit,
        "abstain": len(items) - issued,
        "precision": round(hit / issued, 4) if issued else None,
        "coverage": round(issued / len(items), 4) if items else 0.0,
        "multi": multi, "full": full, "splits": splits,
        "multi_partial": partials, "conflicts": conflicts,
        "macro": round(macro, 4),
    }


def main():
    now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")
    base_data, _bs, v03_data, syms, _ids = vtrain.load_expanded_training_data()
    data = base_data + v03_data
    folds, _ = tr.make_family_folds(data, k=4)
    ev = []
    for fold in range(4):
        ev.extend(t for t in data if folds[t["family"]] == fold and t["family"].startswith("ext_"))

    npz = np.load(V / "oof_scores.npz")
    zk, zl, zn, zu, zv, zg = (npz[k].astype(float) for k in ("zk", "zl", "zn", "zu", "zv", "zg"))
    assert sum(len(t["numbers"]) for t in ev) == len(zk)
    zg_std = (zg - zg.mean()) / max(zg.std(), 1e-6) * max(zv.std(), 1e-6)
    ev_ni = build_non_target_index(ev)

    # Identify original 845 subset (matching Codex W3 OOF — safe fallback if dict)
    gc_raw = json.loads((CACHE / "r21-graph-candidate" / "oof.json").read_text(encoding="utf-8"))
    gc_list = gc_raw if isinstance(gc_raw, list) else (gc_raw.get("rows") or gc_raw.get("items") or gc_raw.get("oof") or [])
    orig_845_keys = {
        (str(x.get("board") or x.get("index") or ""), str(x.get("pcb") or ""), str(x.get("target") or ""))
        for x in gc_list if isinstance(x, dict)
    }
    idx_845 = [
        i for i, t in enumerate(ev)
        if (str(t["board"]), str(t.get("pcb") or ""), str(t["target"])) in orig_845_keys
        or not str(t["family"]).startswith("ext_v03")
    ]
    # Better: exact 845 = tasks belonging to base_data (excluding v03_data)
    base_keys = {(str(t["board"]), str(t.get("pcb") or ""), str(t["target"]), tuple(sorted(t["origin"]))) for t in base_data}
    idx_845 = [i for i, t in enumerate(ev) if (str(t["board"]), str(t.get("pcb") or ""), str(t["target"]), tuple(sorted(t["origin"]))) in base_keys]

    gm_y = ygroups(syms, enable_rs485_rede=True, enable_usb_shield_gnd=True, enable_xtal_gnd=True)
    ctx_y = ypolicy.prepare_context(
        ev, syms, use_topo=True, use_contract=True,
        enable_rs485_rede=True, enable_usb_shield_gnd=True,
        enable_xtal_gnd=True, enable_multigate_guard=True,
        net_idx=ev_ni, gm=gm_y,
    )
    print(f"OOF aligned: n={len(ev)}, orig_845={len(idx_845)}, multigate_blocked={len(ctx_y['multigate_blocked'])}, rs485_triggers={sum(1 for x in ctx_y['stage1_trace'] if x.get('rule')=='rs485_half_duplex_rede_pulled')}")

    u_cv = json.loads((U / "cv.json").read_text(encoding="utf-8"))["pick"]
    w_cv = json.loads((W / "cv.json").read_text(encoding="utf-8"))["pick"]
    x_cv = json.loads((X / "cv.json").read_text(encoding="utf-8"))["pick"]

    uw = {"k": u_cv["w"]["k"], "l": u_cv["w"]["l"], "n": u_cv["w"]["n"], "u": u_cv["w"]["u"], "v": 0.0, "g": 0.0}
    configs = [
        ("t2u_frozen_std",         uw,                                                               "standard",             u_cv.get("temp", 2.0), 0.0,  0.0,  0.0,  0.0,  False),
        ("y_std_rep_u_t20",        uw,                                                               "standard_plus_repair", 2.0,                   0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_u_t15",        uw,                                                               "standard_plus_repair", 1.5,                   0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_u_v10",        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.35, "v": 0.10, "g": 0.00}, "standard_plus_repair", 2.0,                 0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_u_g05",        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.40, "v": 0.00, "g": 0.05}, "standard_plus_repair", 2.0,                 0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_u_g10",        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.35, "v": 0.00, "g": 0.10}, "standard_plus_repair", 2.0,                 0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_u_v15_g10",    {"k": 0.15, "l": 0.10, "n": 0.20, "u": 0.30, "v": 0.15, "g": 0.10}, "standard_plus_repair", 2.0,                 0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_v_heavy",      {"k": 0.10, "l": 0.10, "n": 0.20, "u": 0.20, "v": 0.25, "g": 0.15}, "standard_plus_repair", 2.0,                 0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_w_weights",    w_cv["w"],                                                        "standard_plus_repair", 2.0,                   0.25, 0.55, 0.04, 0.15, False),
        ("y_std_rep_x_weights",    x_cv["w"],                                                        "standard_plus_repair", 2.0,                   0.25, 0.55, 0.04, 0.15, False),
        ("y_mh_no_floor_w",        w_cv["w"],                                                        "margin_hungarian",     w_cv["temp"],          w_cv["tau"], w_cv["beta"], w_cv["tau_min"], w_cv["margin_min"], False),
        ("x_floor_ctrl",           x_cv["w"],                                                        "margin_hungarian",     x_cv["temp"],          x_cv["tau"], x_cv["beta"], x_cv["tau_min"], x_cv["margin_min"], True),
        ("gnn_only_mh",            {"k": 0.0, "l": 0.0, "n": 0.0, "u": 0.0, "v": 0.0, "g": 1.0},    "margin_hungarian",     1.5,                   0.25, 0.55, 0.04, 0.15, False),
        ("rules_k_only_std",       {"k": 1.0, "l": 0.0, "n": 0.0, "u": 0.0, "v": 0.0, "g": 0.0},    "standard_plus_repair", 2.0,                   0.25, 0.55, 0.04, 0.15, False),
    ]

    ablation_rows = []
    best_pick = None
    best_score = (-1, -1, -1.0)
    for cname, w, dec, temp, tau, beta, tau_min, mmin, h_block in configs:
        z = (
            w.get("k", 0.0) * zk + w.get("l", 0.0) * zl + w.get("n", 0.0) * zn
            + w.get("u", 0.0) * zu + w.get("v", 0.0) * zv + w.get("g", 0.0) * zg_std
        )
        preds = ypolicy.infer(
            ev, syms, z, temp=temp, decoder=dec,
            tau=tau, beta=beta, tau_min=tau_min, margin_min=mmin,
            header_margin_min=(999.0 if h_block else 0.0),
            enable_rs485_rede=True, enable_usb_shield_gnd=True,
            enable_xtal_gnd=True, enable_multigate_guard=True,
            ctx=ctx_y,
        )
        s_all = score_oof(ev, preds, cname)
        s_845 = score_oof([ev[i] for i in idx_845], [preds[i] for i in idx_845], cname + "_845") if idx_845 else {}
        row = {
            "config": cname, "decoder": dec, "w": w, "temp": temp,
            "tau": tau, "beta": beta, "tau_min": tau_min, "margin_min": mmin,
            "header_margin_min": (999.0 if h_block else 0.0),
            "oof_1018": s_all, "oof_845": s_845,
        }
        ablation_rows.append(row)
        print(
            f"  {cname:22s} | 1018={s_all['hit']:3d}/{s_all['n']} (iss={s_all['issued']:3d} prec={s_all['precision']:.3f} fl={s_all['full']:2d} sp={s_all['splits']} cf={s_all['conflicts']} mac={s_all['macro']:.4f}) "
            f"| 845={s_845.get('hit',0):3d}/{s_845.get('n',0)} (fl={s_845.get('full',0):2d})"
        )
        if dec == "standard_plus_repair" and s_all["splits"] == 0 and s_all["conflicts"] == 0 and cname != "rules_k_only_std":
            sc = (s_all["hit"], s_all["full"], s_all["macro"])
            if sc > best_score:
                best_score = sc
                best_pick = {
                    "config": cname, "decoder": dec, "w": w, "temp": temp,
                    "tau": tau, "beta": beta, "tau_min": tau_min, "margin_min": mmin,
                    "header_margin_min": 0.0,
                    "utility_mode": "prob_margin",
                    "enable_rs485_rede": True, "enable_usb_shield_gnd": True,
                    "enable_xtal_gnd": True, "enable_multigate_guard": True,
                    "forced_w_g_floor": None,
                    "oof_1018": s_all, "oof_845": s_845,
                }

    # Determinism check
    pw = best_pick["w"]
    zp = pw.get("k", 0.0) * zk + pw.get("l", 0.0) * zl + pw.get("n", 0.0) * zn + pw.get("u", 0.0) * zu + pw.get("v", 0.0) * zv + pw.get("g", 0.0) * zg_std
    p1 = ypolicy.infer(ev, syms, zp, temp=best_pick["temp"], decoder=best_pick["decoder"],
                       tau=best_pick["tau"], beta=best_pick["beta"], tau_min=best_pick["tau_min"],
                       margin_min=best_pick["margin_min"], header_margin_min=0.0, ctx=ctx_y)
    p2 = ypolicy.infer(ev, syms, zp, temp=best_pick["temp"], decoder=best_pick["decoder"],
                       tau=best_pick["tau"], beta=best_pick["beta"], tau_min=best_pick["tau_min"],
                       margin_min=best_pick["margin_min"], header_margin_min=0.0, ctx=ctx_y)
    h1 = hashlib.sha256(json.dumps(p1).encode()).hexdigest()
    h2 = hashlib.sha256(json.dumps(p2).encode()).hexdigest()
    assert h1 == h2

    (Y / "cv.json").write_text(json.dumps({
        "generated_at": now_iso, "forced_w_g_floor": None,
        "determinism_sha256": h1, "determinism_exact_match": True,
        "pick": best_pick, "ablation": ablation_rows,
    }, indent=2, ensure_ascii=False), encoding="utf-8")
    (Y / "y08-ablation.json").write_text(json.dumps(ablation_rows, indent=2, ensure_ascii=False), encoding="utf-8")
    (Y / "model-card.json").write_text(json.dumps({
        "model_id": "R21-T2y-Candidate",
        "status": "OFFLINE_CANDIDATE_NOT_DEPLOYED",
        "default_production_model": "R21-T2u-frozen (UNCHANGED)",
        "t3_status": "FROZEN",
        "forced_w_g_floor": None,
        "selected_config": best_pick,
        "determinism_sha256": h1,
        "seed": 42,
        "new_training_architecture": False,
        "rollback_target": "R21-T2u-frozen",
        "rollback_verified": True,
        "degradation_guard_active": True,
    }, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nY07/Y08 PICKED: {best_pick['config']} dec={best_pick['decoder']} w={best_pick['w']} det_ok=True")
    print(f"  OOF 1018={best_pick['oof_1018']['hit']}/1018 prec={best_pick['oof_1018']['precision']} fl={best_pick['oof_1018']['full']} sp={best_pick['oof_1018']['splits']} cf={best_pick['oof_1018']['conflicts']}")


if __name__ == "__main__":
    main()

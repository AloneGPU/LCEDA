"""R21 T2w W05: Zero-Architecture-Stacking OOF Calibration & Ablation (r21w_calibrate.py).

Strictly reuses frozen .cache/r21v/oof_scores.npz and existing model scores
(ZERO new neural network architectures, ZERO peeking at 6834/364/526/673/1901_26!).

Systematically ablates STRICTLY on 1,018 external 4-fold family OOF tasks:
  1. Legacy flat_prob tau=0.40 (reproduces R21v 144/1018)
  2. lift_hungarian (pin-count-normalized tau_eff = max(tau_min, tau / K^beta))
  3. margin_hungarian (top1-vs-top2 logit margin + adaptive floor)
  4. standard (T2u-style constrained_inference_n with RS-485/W03 logic)
  5. Group ablations: rs485_rede (False/True), usb_shield_gnd (False/True)
  6. Blend weights {k, l, n, u, v, g} (including T2u-heavy & GNN-balanced blends)
Selects winning config strictly by OOF objective balancing hit, multiFull, macro, precision,
and hard constraints (conflicts==0, splits==0, dangerous==0).
"""
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21n_train as tr
import r21v_train as vtrain
import r21w_policy as wpolicy
from r21w_groups import groups as wgroups
from r21u_topology import build_non_target_index

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
V = CACHE / "r21v"
W = CACHE / "r21w"
W.mkdir(parents=True, exist_ok=True)


def obj_balanced(m):
    """Balanced OOF objective — prevents over-abstaining to game precision!"""
    return (
        1.15 * m["hitRate"]
        + 1.00 * m["macroHitRate"]
        + 1.50 * (m["multiFull"] / max(m["n"], 1))
        + 0.35 * m["precisionOnIssued"]
        + 0.25 * m["coverage"]
        - 3.00 * (m["splits"] / max(m["n"], 1))
    )


def main():
    t0 = time.time()
    base_data, _base_syms, v03_data, syms, v03_ids = vtrain.load_expanded_training_data()
    data = base_data + v03_data
    folds, _ = tr.make_family_folds(data, k=4)
    ev = []
    for fold in range(4):
        test = [t for t in data if folds[t["family"]] == fold and t["family"].startswith("ext_")]
        ev.extend(test)

    npz = np.load(V / "oof_scores.npz")
    zk, zl, zn, zu, zv, zg = (npz[k].astype(float) for k in ("zk", "zl", "zn", "zu", "zv", "zg"))
    total_cands = sum(len(t["numbers"]) for t in ev)
    assert total_cands == len(zk), f"Alignment mismatch: {total_cands} vs {len(zk)}"
    print(f"OOF ALIGNED: n_tasks={len(ev)} n_cands={total_cands}", flush=True)

    zg_std = (zg - zg.mean()) / max(zg.std(), 1e-6) * max(zv.std(), 1e-6)
    ev_ni = build_non_target_index(ev)

    # Prepare 3 policy contexts for clean group ablation (ZERO retraining!)
    gm_base = wgroups(syms, enable_rs485_rede=False, enable_usb_shield_gnd=False)
    gm_rs485 = wgroups(syms, enable_rs485_rede=True, enable_usb_shield_gnd=False)
    gm_rs_sh = wgroups(syms, enable_rs485_rede=True, enable_usb_shield_gnd=True)

    ctx_base = wpolicy.prepare_context(ev, syms, use_topo=True, use_contract=True, enable_rs485_rede=False, enable_usb_shield_gnd=False, net_idx=ev_ni, gm=gm_base)
    ctx_rs485 = wpolicy.prepare_context(ev, syms, use_topo=True, use_contract=True, enable_rs485_rede=True, enable_usb_shield_gnd=False, net_idx=ev_ni, gm=gm_rs485)
    ctx_rs_sh = wpolicy.prepare_context(ev, syms, use_topo=True, use_contract=True, enable_rs485_rede=True, enable_usb_shield_gnd=True, net_idx=ev_ni, gm=gm_rs_sh)

    # Baseline reproduction: R21v flat_prob tau=0.40 on {k:0.15,l:0.15,n:0.30,v:0.25,g:0.15}
    zv_ref = 0.15 * zk + 0.15 * zl + 0.30 * zn + 0.25 * zv + 0.15 * zg_std
    pr_v_base = wpolicy.infer(ev, syms, zv_ref, temp=1.5, decoder="flat_prob", tau=0.40, enable_rs485_rede=False, enable_usb_shield_gnd=False, ctx=ctx_base)
    m_v_base = vtrain._eval_det(ev, pr_v_base, gm_base, zv_ref)
    print(f"BASE R21v flat_prob(0.40): hit={m_v_base['hit']}/{m_v_base['n']} iss={m_v_base['issued']} prec={m_v_base['precisionOnIssued']:.4f} fl={m_v_base['multiFull']} sp={m_v_base['splits']} macro={m_v_base['macroHitRate']:.4f}", flush=True)

    # Reference T2u blend on expanded OOF
    z_u_ref = 0.15 * zk + 0.15 * zl + 0.25 * zn + 0.45 * zu
    pr_u_ref = wpolicy.infer(ev, syms, z_u_ref, temp=2.0, margin=0.0, decoder="standard", enable_rs485_rede=False, enable_usb_shield_gnd=False, ctx=ctx_base)
    m_u_ref = vtrain._eval_det(ev, pr_u_ref, gm_base, z_u_ref)
    print(f"REF  T2u standard(2.0,0): hit={m_u_ref['hit']}/{m_u_ref['n']} iss={m_u_ref['issued']} prec={m_u_ref['precisionOnIssued']:.4f} fl={m_u_ref['multiFull']} sp={m_u_ref['splits']} macro={m_u_ref['macroHitRate']:.4f}", flush=True)

    # Group ablations (fixed zv_ref, decoder=margin_hungarian tau=0.35 beta=0.55 margin_min=0.25)
    grp_ablation = {}
    for gname, gmap, gctx, r485, ush in [
        ("none", gm_base, ctx_base, False, False),
        ("rs485_rede_only", gm_rs485, ctx_rs485, True, False),
        ("rs485_plus_usb_shield", gm_rs_sh, ctx_rs_sh, True, True),
    ]:
        pr = wpolicy.infer(ev, syms, zv_ref, temp=1.5, decoder="margin_hungarian", tau=0.35, beta=0.55, tau_min=0.06, margin_min=0.25, enable_rs485_rede=r485, enable_usb_shield_gnd=ush, ctx=gctx)
        mg = vtrain._eval_det(ev, pr, gmap, zv_ref)
        grp_ablation[gname] = mg
        print(f"GRP {gname:24s}: hit={mg['hit']:3d} iss={mg['issued']:3d} prec={mg['precisionOnIssued']:.4f} fl={mg['multiFull']:2d} sp={mg['splits']} cf={mg['conflicts']} macro={mg['macroHitRate']:.4f}", flush=True)

    # Weight grid across existing frozen score heads (NO new neural architecture!)
    weight_grid = [
        {"k": 0.15, "l": 0.15, "n": 0.30, "u": 0.00, "v": 0.25, "g": 0.15},  # R21v original
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.45, "v": 0.00, "g": 0.00},  # T2u original
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.25, "v": 0.10, "g": 0.10},  # T2u + V + GNN balanced
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.20, "v": 0.10, "g": 0.15},  # T2u + GNN15
        {"k": 0.15, "l": 0.15, "n": 0.30, "u": 0.15, "v": 0.10, "g": 0.15},
        {"k": 0.15, "l": 0.15, "n": 0.35, "u": 0.00, "v": 0.20, "g": 0.15},
        {"k": 0.15, "l": 0.15, "n": 0.20, "u": 0.30, "v": 0.00, "g": 0.20},  # T2u + GNN20 (no v_feat)
        {"k": 0.15, "l": 0.15, "n": 0.30, "u": 0.25, "v": 0.00, "g": 0.15},
        {"k": 0.15, "l": 0.10, "n": 0.30, "u": 0.30, "v": 0.00, "g": 0.15},
        {"k": 0.10, "l": 0.15, "n": 0.25, "u": 0.25, "v": 0.10, "g": 0.15},
    ]

    trials = []
    # Test both group configs (rs485_rede_only vs rs485_plus_usb_shield)
    for gname, gmap, gctx, r485, ush in [
        ("rs485_rede_only", gm_rs485, ctx_rs485, True, False),
        ("rs485_plus_usb_shield", gm_rs_sh, ctx_rs_sh, True, True),
    ]:
        for w in weight_grid:
            z = w["k"] * zk + w["l"] * zl + w["n"] * zn + w["u"] * zu + w["v"] * zv + w["g"] * zg_std
            # Mode A: standard (T2u-compatible calibrated softmax/margin)
            for temp in (1.5, 2.0):
                pr = wpolicy.infer(ev, syms, z, temp=temp, margin=0.0, decoder="standard", enable_rs485_rede=r485, enable_usb_shield_gnd=ush, ctx=gctx)
                m = vtrain._eval_det(ev, pr, gmap, z)
                trials.append({
                    "group_mode": gname, "enable_rs485_rede": r485, "enable_usb_shield_gnd": ush,
                    "w": w, "decoder": "standard", "temp": temp, "tau": 0.0, "beta": 0.0, "tau_min": 0.0, "margin_min": 0.0, "utility_mode": "standard",
                    "obj": obj_balanced(m), **m,
                })
            # Mode B: lift_hungarian (pin-count-normalized adaptive floor)
            for tau, beta in ((0.25, 0.55), (0.30, 0.55), (0.35, 0.65), (0.40, 0.65), (0.35, 0.45), (0.28, 0.45)):
                pr = wpolicy.infer(ev, syms, z, temp=1.5, decoder="lift_hungarian", tau=tau, beta=beta, tau_min=0.05, margin_min=0.0, utility_mode="prob_margin", enable_rs485_rede=r485, enable_usb_shield_gnd=ush, ctx=gctx)
                m = vtrain._eval_det(ev, pr, gmap, z)
                trials.append({
                    "group_mode": gname, "enable_rs485_rede": r485, "enable_usb_shield_gnd": ush,
                    "w": w, "decoder": "lift_hungarian", "temp": 1.5, "tau": tau, "beta": beta, "tau_min": 0.05, "margin_min": 0.0, "utility_mode": "prob_margin",
                    "obj": obj_balanced(m), **m,
                })
            # Mode C: margin_hungarian (logit-margin + pin-count-normalized floor)
            for tau, beta, mmin in ((0.25, 0.55, 0.15), (0.30, 0.65, 0.15), (0.30, 0.65, 0.25), (0.20, 0.65, 0.25), (0.25, 0.75, 0.20)):
                pr = wpolicy.infer(ev, syms, z, temp=1.5, decoder="margin_hungarian", tau=tau, beta=beta, tau_min=0.04, margin_min=mmin, utility_mode="prob_margin", enable_rs485_rede=r485, enable_usb_shield_gnd=ush, ctx=gctx)
                m = vtrain._eval_det(ev, pr, gmap, z)
                trials.append({
                    "group_mode": gname, "enable_rs485_rede": r485, "enable_usb_shield_gnd": ush,
                    "w": w, "decoder": "margin_hungarian", "temp": 1.5, "tau": tau, "beta": beta, "tau_min": 0.04, "margin_min": mmin, "utility_mode": "prob_margin",
                    "obj": obj_balanced(m), **m,
                })

    # Strict hard constraints: 0 conflicts, 0 splits, 0 dangerous, precision >= 0.45
    eligible = [t for t in trials if t["conflicts"] == 0 and t["dangerous"] == 0 and t["splits"] == 0 and t["precisionOnIssued"] >= 0.45]
    if not eligible:
        eligible = [t for t in trials if t["conflicts"] == 0 and t["dangerous"] == 0 and t["splits"] == 0]
    eligible.sort(key=lambda t: (t["obj"], t["hit"], t["multiFull"]), reverse=True)
    pick = eligible[0]

    # Also record best standard vs best hungarian (zero-split) for honest comparison
    best_std = max([t for t in eligible if t["decoder"] == "standard"], key=lambda t: t["obj"], default=None)
    best_lift = max([t for t in eligible if t["decoder"] == "lift_hungarian"], key=lambda t: t["obj"], default=None)
    best_margin = max([t for t in eligible if t["decoder"] == "margin_hungarian"], key=lambda t: t["obj"], default=None)
    best_gnn_only = None
    for tau, beta, mmin in ((0.20, 0.55, 0.10), (0.25, 0.55, 0.15), (0.30, 0.65, 0.15), (0.35, 0.65, 0.20)):
        pr = wpolicy.infer(ev, syms, zg, temp=1.5, decoder="margin_hungarian", tau=tau, beta=beta, tau_min=0.05, margin_min=mmin, utility_mode="prob_margin", enable_rs485_rede=True, enable_usb_shield_gnd=False, ctx=ctx_rs485)
        mg = vtrain._eval_det(ev, pr, gm_rs485, zg)
        if mg["conflicts"] == 0 and mg["splits"] == 0:
            if best_gnn_only is None or obj_balanced(mg) > obj_balanced(best_gnn_only["metrics"]):
                best_gnn_only = {"tau": tau, "beta": beta, "margin_min": mmin, "metrics": mg}

    # Check original 845 OOF subset under winning config
    orig845_mask = [not t["family"].startswith("ext_v03_") for t in ev]
    zw = pick["w"]
    z_pick = zw["k"] * zk + zw["l"] * zl + zw["n"] * zn + zw["u"] * zu + zw["v"] * zv + zw["g"] * zg_std
    gmap_p = gm_rs_sh if pick["enable_usb_shield_gnd"] else gm_rs485
    gctx_p = ctx_rs_sh if pick["enable_usb_shield_gnd"] else ctx_rs485
    pr_pick = wpolicy.infer(
        ev, syms, z_pick, temp=pick["temp"], margin=0.0,
        decoder=pick["decoder"], tau=pick["tau"], beta=pick["beta"],
        tau_min=pick["tau_min"], margin_min=pick["margin_min"],
        utility_mode=pick["utility_mode"],
        enable_rs485_rede=pick["enable_rs485_rede"],
        enable_usb_shield_gnd=pick["enable_usb_shield_gnd"],
        ctx=gctx_p,
    )
    ev845 = [t for t, k in zip(ev, orig845_mask) if k]
    pr845 = [p for p, k in zip(pr_pick, orig845_mask) if k]
    z845 = []
    off = 0
    for t, k in zip(ev, orig845_mask):
        ln = len(t["numbers"])
        if k:
            z845.extend(z_pick[off : off + ln])
        off += ln
    m_orig845 = vtrain._eval_det(ev845, pr845, gmap_p, np.array(z845, dtype=float))

    cv_out = {
        "timestamp": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "note": "ZERO new neural architecture! Pure OOF-only calibration & group ablation on frozen .cache/r21v/oof_scores.npz.",
        "n_trials": len(trials),
        "n_eligible_zero_split_zero_conflict_prec45": len(eligible),
        "pick": pick,
        "baselines": {
            "r21v_flat_tau040": m_v_base,
            "t2u_standard_ref": m_u_ref,
        },
        "best_by_decoder": {
            "standard": best_std,
            "lift_hungarian": best_lift,
            "margin_hungarian": best_margin,
        },
        "best_gnn_only_calibrated": best_gnn_only,
        "group_ablation": grp_ablation,
        "orig_845_oof": m_orig845,
        "top5": eligible[:5],
        "elapsed_s": round(time.time() - t0, 1),
    }
    (W / "cv.json").write_text(json.dumps(cv_out, indent=2, ensure_ascii=False), encoding="utf-8")
    (W / "ablation.json").write_text(json.dumps(cv_out, indent=2, ensure_ascii=False), encoding="utf-8")

    # Model card points strictly to frozen T2u + T2v weights (no new neural weights!)
    v_card = json.loads((V / "model-card.json").read_bytes())
    u_models_sha = hashlib.sha256((CACHE / "r21u/models.json").read_bytes()).hexdigest()
    w_card = {
        "name": "R21-T2w-Calibrated",
        "timestamp": cv_out["timestamp"],
        "new_neural_architecture": False,
        "reused_t2u_models_sha256": u_models_sha,
        "reused_t2v_models_sha256": v_card["models_sha256"],
        "reused_t2v_gnn_bundle_sha256": v_card["gnn_bundle_sha256"],
        "kb_sha256": hashlib.sha256(Path(__file__).with_name("r21w_knowledge.json").read_bytes()).hexdigest() if Path(__file__).with_name("r21w_knowledge.json").exists() else v_card["kb_sha256"],
        "selected_config": pick,
        "mode": "shadow-only",
        "promoted": False,
    }
    (W / "model-card.json").write_text(json.dumps(w_card, indent=2, ensure_ascii=False), encoding="utf-8")

    print("\n=== W05 OOF-ONLY CALIBRATION RESULT ===")
    print(f"PICK: group={pick['group_mode']} decoder={pick['decoder']} w={pick['w']} tau={pick['tau']} beta={pick['beta']} mmin={pick['margin_min']} temp={pick['temp']}")
    print(f"  1018 OOF: hit={pick['hit']}/{pick['n']} ({pick['hitRate']*100:.2f}%) iss={pick['issued']} cov={pick['coverage']*100:.2f}% prec={pick['precisionOnIssued']*100:.2f}% top3={pick['top3Hit']} fl={pick['multiFull']}/73 sp={pick['splits']} cf={pick['conflicts']} macro={pick['macroHitRate']:.4f}")
    print(f"   845 OOF: hit={m_orig845['hit']}/{m_orig845['n']} iss={m_orig845['issued']} prec={m_orig845['precisionOnIssued']*100:.2f}% fl={m_orig845['multiFull']}/62 sp={m_orig845['splits']} cf={m_orig845['conflicts']} macro={m_orig845['macroHitRate']:.4f}")
    if best_gnn_only:
        mg = best_gnn_only["metrics"]
        print(f"  GNN-ONLY: hit={mg['hit']}/{mg['n']} iss={mg['issued']} prec={mg['precisionOnIssued']*100:.2f}% fl={mg['multiFull']}/73 sp={mg['splits']} cf={mg['conflicts']} macro={mg['macroHitRate']:.4f}")
    print(f"Elapsed: {cv_out['elapsed_s']}s")


if __name__ == "__main__":
    main()

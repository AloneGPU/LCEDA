"""R21 T2x X02: OOF-Only Calibration with w_g >= 0.10 Generalization Floor (r21x_calibrate.py).

Zero new neural architecture! Strictly reuses frozen .cache/r21v/oof_scores.npz
(1,018 external 4-fold family OOF tasks).
Fixes W06 lesson where w_g=0.0 missed 2101 TickBand (gnn=2/2, v=2/2 vs w=0/2) by
requiring `w['g'] >= 0.10` during OOF selection, plus tests strict numeric pin-header guard
(`header_margin_min=999.0` vs `2.0` vs `1.5`).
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
import r21x_policy as xpolicy
from r21w_groups import groups as wgroups
from r21u_topology import build_non_target_index

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
V = CACHE / "r21v"
X = CACHE / "r21x"
X.mkdir(parents=True, exist_ok=True)


def obj_balanced(m):
    return (
        1.15 * m["hitRate"]
        + 1.00 * m["macroHitRate"]
        + 1.50 * (m["multiFull"] / max(m["n"], 1))
        + 0.40 * m["precisionOnIssued"]
        + 0.25 * m["coverage"]
        - 3.00 * (m["splits"] / max(m["n"], 1))
    )


def main():
    t0 = time.time()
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

    gm_rs = wgroups(syms, enable_rs485_rede=True, enable_usb_shield_gnd=False)
    gm_sh = wgroups(syms, enable_rs485_rede=True, enable_usb_shield_gnd=True)
    ctx_rs = xpolicy.prepare_context(ev, syms, enable_rs485_rede=True, enable_usb_shield_gnd=False, net_idx=ev_ni, gm=gm_rs)
    ctx_sh = xpolicy.prepare_context(ev, syms, enable_rs485_rede=True, enable_usb_shield_gnd=True, net_idx=ev_ni, gm=gm_sh)

    # Check if RS-485 Stage-1 triggered on any OOF task
    oof_rs485 = [trc for trc in ctx_sh["stage1_trace"] if trc.get("rule") == "rs485_half_duplex_rede_pulled"]
    print(f"OOF ALIGNED: n={len(ev)} | rs485_stage1_triggers={len(oof_rs485)}", flush=True)

    # Weight grid STRICTLY enforcing w_g >= 0.10 (preserving GNN cross-project generalization!)
    weight_grid = [
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.35, "v": 0.00, "g": 0.10},
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.30, "v": 0.00, "g": 0.15},
        {"k": 0.15, "l": 0.15, "n": 0.20, "u": 0.30, "v": 0.00, "g": 0.20},
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.25, "v": 0.10, "g": 0.10},
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.20, "v": 0.10, "g": 0.15},
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.20, "v": 0.05, "g": 0.20},
        {"k": 0.15, "l": 0.15, "n": 0.20, "u": 0.25, "v": 0.00, "g": 0.25},
        {"k": 0.15, "l": 0.15, "n": 0.30, "u": 0.15, "v": 0.10, "g": 0.15},
        {"k": 0.15, "l": 0.15, "n": 0.30, "u": 0.25, "v": 0.00, "g": 0.15},
        {"k": 0.15, "l": 0.10, "n": 0.25, "u": 0.25, "v": 0.10, "g": 0.15},
        {"k": 0.15, "l": 0.15, "n": 0.30, "u": 0.00, "v": 0.25, "g": 0.15},
        {"k": 0.15, "l": 0.15, "n": 0.25, "u": 0.00, "v": 0.25, "g": 0.20},
    ]

    trials = []
    for gname, gmap, gctx, ush in (
        ("rs485_plus_usb_shield", gm_sh, ctx_sh, True),
        ("rs485_only", gm_rs, ctx_rs, False),
    ):
        for w in weight_grid:
            assert w["g"] >= 0.10
            z = w["k"] * zk + w["l"] * zl + w["n"] * zn + w["u"] * zu + w["v"] * zv + w["g"] * zg_std
            for tau, beta, mmin in (
                (0.25, 0.55, 0.15),
                (0.28, 0.55, 0.15),
                (0.30, 0.55, 0.15),
                (0.30, 0.65, 0.20),
                (0.35, 0.65, 0.20),
                (0.35, 0.55, 0.25),
            ):
                for h_min in (999.0, 2.0):
                    pr = xpolicy.infer(
                        ev, syms, z, temp=1.5, decoder="margin_hungarian",
                        tau=tau, beta=beta, tau_min=0.04, margin_min=mmin,
                        header_margin_min=h_min, enable_rs485_rede=True,
                        enable_usb_shield_gnd=ush, ctx=gctx,
                    )
                    m = vtrain._eval_det(ev, pr, gmap, z)
                    trials.append({
                        "group_mode": gname, "enable_rs485_rede": True, "enable_usb_shield_gnd": ush,
                        "w": w, "decoder": "margin_hungarian", "temp": 1.5,
                        "tau": tau, "beta": beta, "tau_min": 0.04, "margin_min": mmin,
                        "header_margin_min": h_min, "utility_mode": "prob_margin",
                        "obj": obj_balanced(m), **m,
                    })

    eligible = [t for t in trials if t["conflicts"] == 0 and t["dangerous"] == 0 and t["splits"] == 0 and t["precisionOnIssued"] >= 0.50]
    if not eligible:
        eligible = [t for t in trials if t["conflicts"] == 0 and t["dangerous"] == 0 and t["splits"] == 0]
    eligible.sort(key=lambda t: (t["obj"], t["hit"], t["multiFull"]), reverse=True)
    pick = eligible[0]

    # Verify original 845 OOF subset
    orig845_mask = [not t["family"].startswith("ext_v03_") for t in ev]
    zw = pick["w"]
    zp = zw["k"] * zk + zw["l"] * zl + zw["n"] * zn + zw["u"] * zu + zw["v"] * zv + zw["g"] * zg_std
    gmap_p = gm_sh if pick["enable_usb_shield_gnd"] else gm_rs
    gctx_p = ctx_sh if pick["enable_usb_shield_gnd"] else ctx_rs
    pr_p = xpolicy.infer(
        ev, syms, zp, temp=pick["temp"], decoder=pick["decoder"],
        tau=pick["tau"], beta=pick["beta"], tau_min=pick["tau_min"],
        margin_min=pick["margin_min"], header_margin_min=pick["header_margin_min"],
        enable_rs485_rede=True, enable_usb_shield_gnd=pick["enable_usb_shield_gnd"], ctx=gctx_p,
    )
    ev845 = [t for t, k in zip(ev, orig845_mask) if k]
    pr845 = [p for p, k in zip(pr_p, orig845_mask) if k]
    z845, off = [], 0
    for t, k in zip(ev, orig845_mask):
        ln = len(t["numbers"])
        if k:
            z845.extend(zp[off : off + ln])
        off += ln
    m845 = vtrain._eval_det(ev845, pr845, gmap_p, np.array(z845, dtype=float))

    cv_out = {
        "timestamp": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "note": "OOF-only calibration enforcing w_g >= 0.10 + RS-485 pre-veto fix + strict numeric header guard. Zero new neural architecture.",
        "n_trials": len(trials),
        "n_eligible": len(eligible),
        "oof_rs485_triggers": len(oof_rs485),
        "pick": pick,
        "orig_845_oof": m845,
        "top5": eligible[:5],
        "elapsed_s": round(time.time() - t0, 1),
    }
    (X / "cv.json").write_text(json.dumps(cv_out, indent=2, ensure_ascii=False), encoding="utf-8")
    (X / "ablation.json").write_text(json.dumps(cv_out, indent=2, ensure_ascii=False), encoding="utf-8")
    v_card = json.loads((V / "model-card.json").read_bytes())
    (X / "model-card.json").write_text(json.dumps({
        "name": "R21-T2x-Calibrated-GNN10",
        "timestamp": cv_out["timestamp"],
        "new_neural_architecture": False,
        "reused_t2u_models_sha256": hashlib.sha256((CACHE / "r21u/models.json").read_bytes()).hexdigest(),
        "reused_t2v_models_sha256": v_card["models_sha256"],
        "reused_t2v_gnn_bundle_sha256": v_card["gnn_bundle_sha256"],
        "selected_config": pick,
        "mode": "shadow-only",
        "promoted": False,
    }, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"X02 PICK: group={pick['group_mode']} w={pick['w']} tau={pick['tau']} beta={pick['beta']} mmin={pick['margin_min']} hmin={pick['header_margin_min']}")
    print(f"  1018 OOF: hit={pick['hit']}/{pick['n']} iss={pick['issued']} prec={pick['precisionOnIssued']*100:.2f}% top3={pick['top3Hit']} fl={pick['multiFull']}/73 sp={pick['splits']} cf={pick['conflicts']} macro={pick['macroHitRate']:.4f}")
    print(f"   845 OOF: hit={m845['hit']}/{m845['n']} iss={m845['issued']} prec={m845['precisionOnIssued']*100:.2f}% fl={m845['multiFull']}/62 sp={m845['splits']} cf={m845['conflicts']} macro={m845['macroHitRate']:.4f}")
    print(f"Elapsed: {cv_out['elapsed_s']}s")


if __name__ == "__main__":
    main()

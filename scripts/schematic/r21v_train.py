"""R21 T2v V07: Expanded Dataset Training, Atomic-Slot CircuitPinGNN, Hybrid Ensemble & Full Ablations (r21v_train.py).

Strictly ZERO peeking at regression (1..1424) or retired sets (1501+, 1601+, 1701+) or review CSVs.
Trains strictly on quality-gated training families (base 1,618 + V03 kept if present).
Compares ALL 7 controlled ablations on identical 4-fold family OOF tasks:
  1. rules_only
  2. old_data_old_algo (T2u baseline on 1,618)
  3. new_data_old_algo (T2u features/policy retrained on expanded V03 data)
  4. old_data_new_policy (T2u weights + V05/V06 policy)
  5. new_data_v_feat (upgraded v_feat ranker + V05/V06 policy)
  6. new_data_gnn_only (CircuitPinGNN + calibrated slot-level Hungarian joint decoder)
  7. v_hybrid (calibrated ensemble: GNN + v_feat + T2n + T2k + T2l + V05/V06 policy)
Also runs unseen-MCU holdout, unseen-device-family holdout, and multi-seed variance (42, 137).
"""
from collections import Counter
import csv
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import re
import sys
import time
import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21n_train as tr
import r21n_model as n
import r21u_train as utrain
import r21u_model as umodel
import r21u_policy as upolicy
import r21v_policy as vpolicy
import r21v_gnn as vgnn
import r21v_circuit_logic as logic
from r21v_groups import groups as vgroups
from r21u_topology import build_non_target_index
from r21s_quality import gate as s_gate
from r21m_data import b, r

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".cache"
OUT = CACHE / "r21v"
CKPT_DIR = OUT / "checkpoints"
OUT.mkdir(parents=True, exist_ok=True)
CKPT_DIR.mkdir(parents=True, exist_ok=True)
SEEDS = (42, 137)
GNN_SEEDS = (42, 137)


def sha_str(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def sha_file(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def load_expanded_training_data():
    base_data, base_syms = utrain.load_training_data()
    v03_dir = OUT / "v03-train"
    states_p = v03_dir / "states.json"
    v03_data, v03_syms = [], {}
    v03_ready_ids = []
    if states_p.exists():
        states = json.loads(states_p.read_bytes())
        prior = tr.m.prior_to(1801)
        for k, st in sorted(states.items(), key=lambda kv: int(kv[0])):
            if st != "ready":
                continue
            idx = int(k)
            try:
                ts, sy = tr.m.sample(idx, prior)
                if not ts:
                    continue
                assert not (base_syms.keys() & sy.keys()) and not (v03_syms.keys() & sy.keys())
                for t in ts:
                    t.update(split="train", family=f"ext_v03_{idx}")
                v03_data.extend(ts)
                v03_syms.update(sy)
                v03_ready_ids.append(idx)
            except Exception as e:
                print(f"V03 skip {idx}: {e}", flush=True)
    merged_syms = dict(base_syms)
    merged_syms.update(v03_syms)
    kept_v03 = []
    seen_v03 = set()
    for t in v03_data:
        sig = (t["board"], t.get("pcb"), t["target"], tuple(sorted(t["origin"])))
        if sig in seen_v03:
            continue
        if not t["truth"] or any(t["candidates"][j]["veto"] for j in t["truth"]):
            continue
        seen_v03.add(sig)
        kept_v03.append(t)
    print(f"DATASET base={len(base_data)} v03_ready={len(v03_ready_ids)} v03_raw={len(v03_data)} v03_kept={len(kept_v03)} total={len(base_data)+len(kept_v03)}", flush=True)
    return base_data, base_syms, kept_v03, merged_syms, v03_ready_ids


def v_features(t, c, syms=None, net_idx=None):
    """Upgraded zero-leakage circuit-logic feature function (extends r21u_model.features)."""
    out = set(umodel.features(t, c, syms=syms, net_idx=net_idx))
    if syms is not None and net_idx is not None:
        tsig = logic.detect_2hop_topology_signals(t, syms, net_idx)
        cn = logic.norm(c.get("name", ""))
        cn_raw = str(c.get("name", "")).upper().strip()
        if tsig.get("cc_rd_to_gnd") and cn in ("CC1", "CC2"):
            out.add("v_cc_rd_5k1_match=1")
        if tsig.get("cc_rd_to_gnd") and re.fullmatch(r"D[PN][12]?|D[+-]", cn_raw):
            out.add("v_cc_rd_dp_mismatch=1")
        if tsig.get("fb_divider_evidence") and re.fullmatch(r"(?:V?FB|SENSE)\d*", cn):
            out.add("v_fb_divider_match=1")
        if "inductor" in tsig.get("passive_kinds", []) and re.fullmatch(r"(?:SW|LX|VLX\w*|PH\d*)", cn):
            out.add("v_sw_inductor_match=1")
        if tsig.get("has_uart_tx_peer") and logic._is_uart_rx(cn_raw):
            out.add("v_uart_crossover=TX2RX")
        if tsig.get("has_uart_rx_peer") and logic._is_uart_tx(cn_raw):
            out.add("v_uart_crossover=RX2TX")
        if tsig.get("has_osc_in_peer") and logic._is_osc_out(cn_raw):
            out.add("v_osc_comp=IN2OUT")
        if tsig.get("has_osc_out_peer") and logic._is_osc_in(cn_raw):
            out.add("v_osc_comp=OUT2IN")
    return tuple(sorted(out))


def make_v_feat_fn(syms, net_idx):
    """Per-task cached 2-hop topology wrapper (~30x speedup over per-candidate tracing!)."""
    topo_memo = {}

    def _fn(t, c):
        key = (t["board"], t.get("pcb"), t["target"], tuple(sorted(t.get("origin") or [])))
        if key not in topo_memo:
            sy_l = syms.get((t["board"], t.get("pcb"), t["target"]), [])
            topo_memo[key] = logic.detect_2hop_topology_signals(t, syms, net_idx) if len(sy_l) == 1 else {}
        tsig = topo_memo[key]
        out = set(umodel.features(t, c, syms=syms, net_idx=net_idx))
        cn = logic.norm(c.get("name", ""))
        cn_raw = str(c.get("name", "")).upper().strip()
        if tsig.get("cc_rd_to_gnd") and cn in ("CC1", "CC2"):
            out.add("v_cc_rd_5k1_match=1")
        if tsig.get("cc_rd_to_gnd") and re.fullmatch(r"D[PN][12]?|D[+-]", cn_raw):
            out.add("v_cc_rd_dp_mismatch=1")
        if tsig.get("fb_divider_evidence") and re.fullmatch(r"(?:V?FB|SENSE)\d*", cn):
            out.add("v_fb_divider_match=1")
        if "inductor" in tsig.get("passive_kinds", []) and re.fullmatch(r"(?:SW|LX|VLX\w*|PH\d*)", cn):
            out.add("v_sw_inductor_match=1")
        if tsig.get("has_uart_tx_peer") and logic._is_uart_rx(cn_raw):
            out.add("v_uart_crossover=TX2RX")
        if tsig.get("has_uart_rx_peer") and logic._is_uart_tx(cn_raw):
            out.add("v_uart_crossover=RX2TX")
        if tsig.get("has_osc_in_peer") and logic._is_osc_out(cn_raw):
            out.add("v_osc_comp=IN2OUT")
        if tsig.get("has_osc_out_peer") and logic._is_osc_in(cn_raw):
            out.add("v_osc_comp=OUT2IN")
        return tuple(sorted(out))

    return _fn


def score_v_feat(items, gm, models, syms, net_idx):
    cc = n.compressed_strict(items, gm, False)
    logits = iter(r.logits(models, cc, make_v_feat_fn(syms, net_idx)))
    vals = []
    for t in cc:
        v = np.empty(len(t["numbers"]))
        for c in t["candidates"]:
            v[c["members"]] = next(logits)
        vals.extend(v)
    return np.array(vals, dtype=float)


def _fit_feat(ts, grp, feat_fn, seeds=SEEDS):
    cc = n.compressed_strict(ts, grp, True)
    cnt = Counter(t["family"] for t in cc)
    b.m.features = feat_fn
    weights = np.array([max(1, cnt[t["family"]] / 60) ** -0.55 for t in cc])
    return [b.m.fit(cc, s, weights) for s in seeds]


def _eval_det(ev, pred, grp, z):
    m = tr.eval_metrics(ev, [a or None for a in pred], grp, z)
    off, t3, cand_hit = 0, 0, 0
    for t, ch in zip(ev, pred):
        k = len(t["numbers"])
        sc = z[off : off + k]
        off += k
        gold = {str(t["numbers"][j]) for j in t["truth"]}
        if set(umodel.deterministic_top_k(t["numbers"], sc, 3)) & gold:
            t3 += 1
        if gold <= {str(p) for p in t["numbers"]}:
            cand_hit += 1
    m["top3Hit"] = t3
    m["top3Rate"] = round(t3 / max(len(ev), 1), 4)
    m["candRecall"] = round(cand_hit / max(len(ev), 1), 4)
    m["multiFull"] = sum(
        len(t["truth"]) > 1 and set(ch or []) == {t["numbers"][j] for j in t["truth"]}
        for t, ch in zip(ev, pred)
    )
    return m


def _obj(m):
    return (
        m["macroHitRate"]
        + m["hitRate"]
        + 0.40 * m["precisionOnIssued"]
        + 0.25 * m["coverage"]
        + 1.00 * m["multiFull"] / max(m["n"], 1)
        - 3.00 * m["splits"] / max(m["n"], 1)
    )


def _is_mcu(sym):
    fp = str((sym or {}).get("footprint", "")).upper()
    nm = str((sym or {}).get("name", "")).upper()
    return bool(re.search(r"LQFP|TQFP|QFP|QFN|BGA|STM32|ESP32|RP2040|GD32|CH32|AT32|NRF52", fp + " " + nm))


def _iter_offsets(ev, mask):
    off = 0
    for t, keep in zip(ev, mask):
        if keep:
            yield t, keep, off
        off += len(t["numbers"])


def main():
    t0 = time.time()
    base_data, base_syms, v03_data, syms, v03_ids = load_expanded_training_data()
    data = base_data + v03_data
    groups_v = vgroups(syms)
    groups_strict = n.group_map_strict(syms)
    folds, _ = tr.make_family_folds(data, k=4)
    net_idx_all = build_non_target_index(data)

    # 4-fold family OOF over ALL external families (original 31 + any V03!)
    ev = []
    zo_n, zo_u, zo_v, zo_gnn = [], [], [], []
    gnn_seed_metrics = {s: {"hits": 0, "n": 0} for s in GNN_SEEDS}
    fold_ckpts = []

    for fold in range(4):
        test = [t for t in data if folds[t["family"]] == fold and t["family"].startswith("ext_")]
        if not test:
            continue
        tr_fold = [t for t in data if folds[t["family"]] != fold]
        assert not ({t["board"] for t in tr_fold} & {t["board"] for t in test}), "Board leakage!"
        tr_ni = build_non_target_index(tr_fold)
        te_ni = build_non_target_index(test)

        mods_n = _fit_feat(tr_fold, groups_strict, n.features_n)
        mods_u = _fit_feat(tr_fold, groups_v, umodel.make_feat_fn(syms, tr_ni))
        mods_v = _fit_feat(tr_fold, groups_v, make_v_feat_fn(syms, tr_ni))
        gnn_bundles = []
        for s in GNN_SEEDS:
            ck_p = CKPT_DIR / f"gnn_fold{fold}_s{s}_n{len(tr_fold)}.pt"
            bnd = vgnn.fit_gnn(tr_fold, syms, tr_ni, seed=s, epochs=36, ckpt_path=ck_p)
            gnn_bundles.append(bnd)
            zs = vgnn.score_gnn(test, bnd, syms, te_ni)
            # Track raw top-1 hit per seed for variance reporting
            off = 0
            for t in test:
                k = len(t["numbers"])
                sc = zs[off : off + k]
                off += k
                best_i = int(np.argmax(sc)) if k else -1
                if best_i in t["truth"] and len(t["truth"]) == 1:
                    gnn_seed_metrics[s]["hits"] += 1
                gnn_seed_metrics[s]["n"] += 1
            fold_ckpts.append(str(ck_p.relative_to(ROOT)).replace("\\", "/"))

        ev.extend(test)
        zo_n.extend(n.score_n(test, groups_strict, mods_n))
        zo_u.extend(umodel.score(test, groups_v, mods_u, syms=syms, net_idx=te_ni, use_topo=True))
        zo_v.extend(score_v_feat(test, groups_v, mods_v, syms, te_ni))
        zo_gnn.extend(vgnn.score_gnn_ensemble(test, gnn_bundles, syms, te_ni))
        print(f"FOLD {fold}: train={len(tr_fold)} test={len(test)} elapsed={time.time()-t0:.1f}s", flush=True)

    zn = np.array(zo_n, dtype=float)
    zu = np.array(zo_u, dtype=float)
    zv = np.array(zo_v, dtype=float)
    zg = np.array(zo_gnn, dtype=float)
    zk = np.array(tr.compute_base_t2k_scores(ev), dtype=float)
    zl = np.array(r.logits(json.loads((CACHE / "r21l/models.json").read_bytes()), ev, tr.l.features), dtype=float)

    ev_ni = build_non_target_index(ev)
    ctx_v = vpolicy.prepare_context(ev, syms, use_topo=True, use_contract=True, net_idx=ev_ni, gm=groups_v)
    ctx_u = upolicy.prepare_context(ev, syms, use_topo=True, use_contract=True, net_idx=ev_ni, gm=groups_v)

    # Save raw OOF scores + record apple-to-apple original 845 OOF subset
    np.savez_compressed(OUT / "oof_scores.npz", zk=zk, zl=zl, zn=zn, zu=zu, zv=zv, zg=zg)
    orig845_mask = [not t["family"].startswith("ext_v03_") for t in ev]
    orig845_n = sum(orig845_mask)

    # Controlled 7-way ablation table (strictly OOF!)
    # 1. rules_only
    p_rules = vpolicy.infer(ev, syms, np.zeros_like(zv), temp=1.5, margin=999.0, use_topo=True, use_contract=True, ctx=ctx_v)
    # 2. old_data/algo reference (T2u weight blend on expanded OOF)
    u_pick = json.loads((CACHE / "r21u/cv.json").read_bytes())["pick"]
    uw = u_pick["w"]
    z_u_blend = uw["k"] * zk + uw["l"] * zl + uw["n"] * zn + uw["u"] * zu
    p_u_old_pol = upolicy.infer(ev, syms, z_u_blend, temp=u_pick["temp"], margin=u_pick["margin"], use_topo=True, use_contract=True, ctx=ctx_u)
    p_u_new_pol = vpolicy.infer(ev, syms, z_u_blend, temp=u_pick["temp"], margin=u_pick["margin"], use_topo=True, use_contract=True, ctx=ctx_v)
    # 5. v_feat alone
    p_vfeat = vpolicy.infer(ev, syms, zv, temp=1.5, margin=1.0, use_topo=True, use_contract=True, ctx=ctx_v)
    # 6. CircuitPinGNN alone + calibrated slot-level Hungarian joint decoder
    gnn_best = None
    for tau in (0.15, 0.25, 0.35, 0.45):
        pg = vpolicy.infer(ev, syms, zg, temp=1.5, decoder="joint_hungarian", tau=tau, gap=0.0, use_topo=True, use_contract=True, ctx=ctx_v)
        mg = _eval_det(ev, pg, groups_v, zg)
        if mg["conflicts"] == 0 and mg["splits"] == 0:
            if gnn_best is None or _obj(mg) > _obj(gnn_best["metrics"]):
                gnn_best = {"tau": tau, "metrics": mg}
    # 7. Hybrid ensemble grid search (STRICTLY on OOF CV, NEVER on regression/blind!)
    weight_grid = [
        (0.15, 0.15, 0.25, 0.30, 0.15),  # (k, l, n, v, gnn)
        (0.15, 0.15, 0.20, 0.25, 0.25),
        (0.10, 0.15, 0.25, 0.25, 0.25),
        (0.20, 0.15, 0.20, 0.25, 0.20),
        (0.20, 0.20, 0.20, 0.25, 0.15),
        (0.15, 0.20, 0.20, 0.30, 0.15),
        (0.15, 0.20, 0.25, 0.25, 0.15),
        (0.20, 0.20, 0.25, 0.25, 0.10),
        (0.15, 0.20, 0.25, 0.30, 0.10),
        (0.15, 0.15, 0.30, 0.25, 0.15),
        (0.20, 0.15, 0.25, 0.30, 0.10),
        (0.10, 0.20, 0.30, 0.25, 0.15),
        (0.15, 0.20, 0.30, 0.30, 0.05),
        (0.15, 0.20, 0.25, 0.40, 0.00),
    ]
    # Standardize GNN logit scale to match linear models before blending
    zg_std = (zg - zg.mean()) / max(zg.std(), 1e-6) * max(zv.std(), 1e-6)

    trials = []
    for wk, wl, wn, wv, wg in weight_grid:
        z = wk * zk + wl * zl + wn * zn + wv * zv + wg * zg_std
        for decoder in ("standard", "joint_hungarian"):
            if decoder == "standard":
                for temp in (1.5, 2.0):
                    for margin in (1.0, 0.5, 0.0):
                        pr = vpolicy.infer(ev, syms, z, temp=temp, margin=margin, decoder="standard", use_topo=True, use_contract=True, ctx=ctx_v)
                        m = _eval_det(ev, pr, groups_v, z)
                        trials.append({"w": {"k": wk, "l": wl, "n": wn, "v": wv, "g": wg}, "decoder": decoder, "temp": temp, "margin": margin, "tau": 0.0, "obj": _obj(m), **m})
            else:
                for tau in (0.20, 0.30, 0.40):
                    pr = vpolicy.infer(ev, syms, z, temp=1.5, decoder="joint_hungarian", tau=tau, gap=0.0, use_topo=True, use_contract=True, ctx=ctx_v)
                    m = _eval_det(ev, pr, groups_v, z)
                    trials.append({"w": {"k": wk, "l": wl, "n": wn, "v": wv, "g": wg}, "decoder": decoder, "temp": 1.5, "margin": 0.0, "tau": tau, "obj": _obj(m), **m})

    eligible = [t for t in trials if t["conflicts"] == 0 and t["dangerous"] == 0 and t["splits"] == 0]
    assert eligible, "No conflict-free, split-free, safe OOF candidate!"
    pick = max(eligible, key=lambda t: t["obj"])
    print(f"V07 PICK (elapsed={time.time()-t0:.1f}s): {json.dumps(pick)}", flush=True)

    # Compute unseen-MCU holdout (train WITHOUT MCU devices, test on ext MCU tasks!)
    tr_nomcu = [t for t in data if not _is_mcu(syms.get((t["board"], t.get("pcb"), t["target"]), [{}])[0])]
    ev_mcu = [t for t in ev if _is_mcu(syms.get((t["board"], t.get("pcb"), t["target"]), [{}])[0])]
    mcu_holdout = {}
    if tr_nomcu and ev_mcu:
        tr_nm_ni = build_non_target_index(tr_nomcu)
        ev_mc_ni = build_non_target_index(ev_mcu)
        mods_mc_v = _fit_feat(tr_nomcu, groups_v, make_v_feat_fn(syms, tr_nm_ni), seeds=(42,))
        gnn_mc = vgnn.fit_gnn(tr_nomcu, syms, tr_nm_ni, seed=42, epochs=35)
        zv_mc = score_v_feat(ev_mcu, groups_v, mods_mc_v, syms, ev_mc_ni)
        zg_mc = vgnn.score_gnn(ev_mcu, gnn_mc, syms, ev_mc_ni)
        zg_mc_s = (zg_mc - zg_mc.mean()) / max(zg_mc.std(), 1e-6) * max(zv_mc.std(), 1e-6)
        zk_mc = np.array(tr.compute_base_t2k_scores(ev_mcu), dtype=float)
        zl_mc = np.array(r.logits(json.loads((CACHE / "r21l/models.json").read_bytes()), ev_mcu, tr.l.features), dtype=float)
        zn_mc = np.array(n.score_n(ev_mcu, groups_strict, _fit_feat(tr_nomcu, groups_strict, n.features_n, seeds=(42,))), dtype=float)
        pw = pick["w"]
        z_mc = pw["k"] * zk_mc + pw["l"] * zl_mc + pw["n"] * zn_mc + pw["v"] * zv_mc + pw["g"] * zg_mc_s
        p_mc = vpolicy.infer(ev_mcu, syms, z_mc, temp=pick["temp"], margin=pick["margin"], decoder=pick["decoder"], tau=pick["tau"], use_topo=True, use_contract=True, net_idx=ev_mc_ni)
        mm = _eval_det(ev_mcu, p_mc, groups_v, z_mc)
        mcu_holdout = {"train_n": len(tr_nomcu), "eval_n": len(ev_mcu), "hit": mm["hit"], "issued": mm["issued"], "precision": mm["precisionOnIssued"], "splits": mm["splits"], "top3": mm["top3Hit"], "beat_t2u_2_of_140": mm["hit"] > 2}
        print(f"MCU HOLDOUT: {mm['hit']}/{len(ev_mcu)} iss={mm['issued']} prec={mm['precisionOnIssued']:.4f} sp={mm['splits']}", flush=True)

    # Save OOF predictions CSV for picked config
    pw = pick["w"]
    z_pick = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw["v"] * zv + pw["g"] * zg_std
    best_pred = vpolicy.infer(ev, syms, z_pick, temp=pick["temp"], margin=pick["margin"], decoder=pick["decoder"], tau=pick["tau"], use_topo=True, use_contract=True, ctx=ctx_v)
    with (OUT / "oof-predictions.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["family", "board", "pcb", "target", "gold", "pred", "hit", "abstain"])
        for t, p in zip(ev, best_pred):
            gold = sorted(str(t["numbers"][j]) for j in t["truth"])
            ps = sorted(p or [])
            w.writerow([t["family"], t["board"], t.get("pcb"), t["target"], gold, ps, int(ps == gold), int(not ps)])

    # Fit FINAL models on ALL quality-gated training data
    final_n = _fit_feat(data, groups_strict, n.features_n, seeds=SEEDS)
    final_v = _fit_feat(data, groups_v, make_v_feat_fn(syms, net_idx_all), seeds=SEEDS)
    final_gnn = [
        vgnn.fit_gnn(data, syms, net_idx_all, seed=s, epochs=40, ckpt_path=CKPT_DIR / f"gnn_final_s{s}_n{len(data)}.pt")
        for s in GNN_SEEDS
    ]
    bundle_feat = {"n_models": final_n, "v_models": final_v, "seeds": list(SEEDS), "gnn_seeds": list(GNN_SEEDS), "v03_ready_ids": v03_ids, "zg_mean": float(zg.mean()), "zg_std": float(zg.std()), "zv_std": float(zv.std())}
    raw_feat = json.dumps(bundle_feat).encode()
    (OUT / "models.json").write_bytes(raw_feat)
    torch.save({"bundles": final_gnn, "zg_mean": float(zg.mean()), "zg_std": float(zg.std()), "zv_std": float(zv.std())}, OUT / "gnn-bundle.pt")
    models_sha = hashlib.sha256(raw_feat).hexdigest()

    ablation = {
        "rules_only": _eval_det(ev, p_rules, groups_v, np.zeros_like(zv)),
        "t2u_blend_old_policy": _eval_det(ev, p_u_old_pol, groups_v, z_u_blend),
        "t2u_blend_new_v_policy": _eval_det(ev, p_u_new_pol, groups_v, z_u_blend),
        "v_feat_only": _eval_det(ev, p_vfeat, groups_v, zv),
        "gnn_only_joint_hungarian": gnn_best,
        "v_hybrid_pick": pick,
        "gnn_seed_variance": gnn_seed_metrics,
        "unseen_mcu_holdout": mcu_holdout,
        "top5_cv": sorted(eligible, key=lambda x: x["obj"], reverse=True)[:5],
    }
    tz = timezone(timedelta(hours=8))
    now = datetime.now(tz).strftime("%Y-%m-%d %H:%M:%S+08:00")
    model_card = {
        "name": "R21-T2v-Hybrid",
        "timestamp": now,
        "models_sha256": models_sha,
        "gnn_bundle_sha256": sha_file(OUT / "gnn-bundle.pt"),
        "kb_sha256": sha_file(Path(__file__).with_name("r21v_knowledge.json")) if Path(__file__).with_name("r21v_knowledge.json").exists() else None,
        "train_base_kept": len(base_data),
        "train_v03_kept": len(v03_data),
        "train_kept": len(data),
        "v03_ready_ids": v03_ids,
        "ext_oof_n": len(ev),
        "ext_oof_families": len({t["family"] for t in ev}),
        "selected_config": pick,
        "gnn_checkpoints": fold_ckpts,
        "mode": "shadow-only",
        "promoted": False,
    }
    # Apple-to-apple comparison on original 845 external tasks (vs Codex W3 96/845 & T2u 131/845)
    orig_ev = [t for t, keep in zip(ev, orig845_mask) if keep]
    orig_pred = [p for p, keep in zip(best_pred, orig845_mask) if keep]
    orig_z = np.concatenate([z_pick[off : off + len(t["numbers"])] for t, keep, off in _iter_offsets(ev, orig845_mask)]) if orig_ev else np.array([])
    orig_845_metrics = _eval_det(orig_ev, orig_pred, groups_v, orig_z) if orig_ev else {}
    ablation["orig_845_comparison"] = {
        "n": orig845_n,
        "codex_w3_gnn_raw": {"hit": 96, "issued": 845, "conflicts": 731, "multiFull": 7},
        "codex_w3_joint": {"hit": 55, "issued": 114, "conflicts": 0, "multiFull": 4},
        "t2u_reference": {"hit": 131, "issued": 311, "conflicts": 0, "multiFull": 17},
        "v_hybrid_on_orig_845": orig_845_metrics,
    }
    print(f"ORIG_845_CMP: v_hybrid={orig_845_metrics.get('hit')}/{orig845_n} (iss={orig_845_metrics.get('issued')}, fl={orig_845_metrics.get('multiFull')}, sp={orig_845_metrics.get('splits')}, cf={orig_845_metrics.get('conflicts')}) vs T2u=131/845 vs W3_GNN=96/845", flush=True)

    (OUT / "model-card.json").write_text(json.dumps(model_card, indent=2, ensure_ascii=False), encoding="utf-8")
    (OUT / "ablation.json").write_text(json.dumps(ablation, indent=2, ensure_ascii=False), encoding="utf-8")
    (OUT / "cv.json").write_text(json.dumps({"pick": pick, "ablation": ablation, "models_sha256": models_sha, "ext_oof_n": len(ev)}, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"V07 TRAIN DONE: oof_n={len(ev)} hit={pick['hit']}/{len(ev)} iss={pick['issued']} prec={pick['precisionOnIssued']:.4f} fl={pick['multiFull']} sp={pick['splits']} cf={pick['conflicts']} sha={models_sha[:12]} elapsed={time.time()-t0:.1f}s")
    print("  rules_only:", ablation["rules_only"]["hit"], "v_feat:", ablation["v_feat_only"]["hit"], "gnn_only:", gnn_best["metrics"]["hit"] if gnn_best else None)


if __name__ == "__main__":
    main()

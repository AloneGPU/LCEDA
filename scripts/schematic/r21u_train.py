"""R21 T2u leak-free 4-fold family CV training, unseen-device-family holdout,
fast precomputed grid search, strict 6-field OOF cache binding & controlled ablations (r21u_train.py).

Strictly zero peeking at regression (1..1424) or retired blind (1501+, 1601+) or review CSVs.
"""
from collections import Counter, defaultdict
import csv
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import r21n_train as tr
import r21n_model as n
import r21t_policy as tpolicy
import r21u_model as umodel
import r21u_policy as upolicy
from r21u_groups import groups as ugroups
from r21u_topology import build_non_target_index
from r21s_quality import gate as s_gate
from r21m_data import b, r
from r21o_ledger import D as OLD, read

D = OLD.parent / "r21u"
D.mkdir(parents=True, exist_ok=True)
KB_PATH = Path(__file__).with_name("r21u_knowledge.json")
SEEDS = (42, 137)


def sha_str(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def sha_file(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def load_training_data():
    """Load 1,554 + 1051..1053 (1,654 total) -> quality gate (1,618 kept)."""
    data, syms, _ = tr.load_training_1554()
    assert len(data) == 1554
    prior = tr.m.prior_to(1051)
    for i, status in read(OLD / "train/states.json").items():
        if status != "ready":
            continue
        ts, sy = tr.m.sample(int(i), prior)
        assert not (syms.keys() & sy.keys())
        for t in ts:
            t.update(split="train", family="ext_" + i)
        syms.update(sy)
        data += ts
    kept = s_gate(data, syms)
    print(f"LOADED raw={len(data)} kept={len(kept)}", flush=True)
    return kept, syms


def _fit_one(ts, grp, feat_fn, seeds=SEEDS):
    cc = n.compressed_strict(ts, grp, True)
    cnt = Counter(t["family"] for t in cc)
    b.m.features = feat_fn
    weights = np.array([max(1, cnt[t["family"]] / 60) ** -0.55 for t in cc])
    return [b.m.fit(cc, s, weights) for s in seeds]


def _eval_det(ev, pred, grp, z):
    m = tr.eval_metrics(ev, [a or None for a in pred], grp, z)
    off = 0
    t3 = 0
    cand_hit = 0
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
    m["top3Rate"] = round(t3 / len(ev), 4)
    m["candRecall"] = round(cand_hit / len(ev), 4)
    m["multiFull"] = sum(
        len(t["truth"]) > 1 and set(ch or []) == {t["numbers"][j] for j in t["truth"]}
        for t, ch in zip(ev, pred)
    )
    return m


def _obj(m):
    return (
        m["macroHitRate"]
        + m["hitRate"]
        + 0.35 * m["precisionOnIssued"]
        + 0.20 * m["coverage"]
        + 0.90 * m["multiFull"] / m["n"]
        - 2.50 * m["splits"] / m["n"]
    )


def device_family_bucket(sym):
    """Coarse unseen-device-family bucket (used ONLY for holdout audit, NEVER as a feature)."""
    fp = str((sym or {}).get("footprint", "")).upper()
    nm = str((sym or {}).get("name", "")).upper()
    if "USB" in fp or "TYPE-C" in fp or "TYPEC" in nm:
        return "usb_conn"
    if "LED" in fp:
        return "led"
    if "LQFP" in fp or "BGA" in fp or "STM32" in nm:
        return "mcu"
    if "SOT-23" in fp or "SOT-223" in fp or "WSON" in fp or "TSOT" in fp:
        return "power_reg"
    if "DFN" in fp or "PDFN" in fp or "SOIC-8" in fp:
        return "driver_fet_io"
    return "other"


def train():
    t0 = time.time()
    data, syms = load_training_data()
    groups_u = ugroups(syms)
    groups_strict = n.group_map_strict(syms)
    folds, _ = tr.make_family_folds(data, k=4)
    net_idx_all = build_non_target_index(data)

    ev = [t for i in range(4) for t in data if folds[t["family"]] == i and t["family"].startswith("ext_")]

    # Strict 6-field OOF cache key binding
    sample_order_sig = "|".join(f"{t['board']}:{t.get('pcb')}:{t['target']}:{','.join(sorted(t['origin']))}" for t in ev)
    code_sig = sha_str(
        sha_file(Path(__file__).with_name("r21u_model.py"))
        + sha_file(Path(__file__).with_name("r21u_groups.py"))
        + sha_file(Path(__file__).with_name("r21u_topology.py"))
    )
    cache_key = {
        "sample_order_sha": sha_str(sample_order_sig),
        "feature_version": umodel.FEATURE_VERSION,
        "code_sha": code_sig,
        "kb_sha": sha_file(KB_PATH),
        "folds_sha": sha_str(json.dumps(folds, sort_keys=True)),
        "seeds": list(SEEDS),
    }
    cache_npz = D / "oof_scores.npz"
    cache_meta = D / "oof_cache_meta.json"
    loaded = False
    if cache_npz.exists() and cache_meta.exists():
        if json.loads(cache_meta.read_bytes()) == cache_key:
            arr = np.load(cache_npz)
            zk, zl, zn, zu = arr["zk"], arr["zl"], arr["zn"], arr["zu"]
            loaded = True
            print(f"OOF cache hit (6-field key verified): n_tasks={len(ev)}", flush=True)

    if not loaded:
        ev = []
        zo_n = []
        zo_u = []
        for i in range(4):
            test = [t for t in data if folds[t["family"]] == i and t["family"].startswith("ext_")]
            if not test:
                continue
            tr_fold = [t for t in data if folds[t["family"]] != i]
            fold_net_idx = build_non_target_index(tr_fold)
            test_net_idx = build_non_target_index(test)
            mods_n = _fit_one(tr_fold, groups_strict, n.features_n)
            mods_u = _fit_one(tr_fold, groups_u, umodel.make_feat_fn(syms, fold_net_idx))
            ev.extend(test)
            zo_n.extend(n.score_n(test, groups_strict, mods_n))
            zo_u.extend(umodel.score(test, groups_u, mods_u, syms=syms, net_idx=test_net_idx, use_topo=True))
            print(f"fold {i}: eval={len(test)} train={len(tr_fold)} elapsed={time.time()-t0:.1f}s", flush=True)
        zn = np.array(zo_n, dtype=float)
        zu = np.array(zo_u, dtype=float)
        zk = np.array(tr.compute_base_t2k_scores(ev), dtype=float)
        zl = np.array(r.logits(read(D.parent / "r21l/models.json"), ev, tr.l.features), dtype=float)
        np.savez_compressed(cache_npz, zk=zk, zl=zl, zn=zn, zu=zu)
        cache_meta.write_text(json.dumps(cache_key, indent=2), encoding="utf-8")
        print(f"OOF saved (6-field key): n_tasks={len(ev)} elapsed={time.time()-t0:.1f}s", flush=True)

    # Precompute context ONCE for fast grid search!
    ev_net_idx = build_non_target_index(ev)
    ctx_full = upolicy.prepare_context(ev, syms, use_topo=True, use_contract=True, net_idx=ev_net_idx, gm=groups_u)
    ctx_topo = upolicy.prepare_context(ev, syms, use_topo=True, use_contract=False, net_idx=ev_net_idx, gm=groups_u)
    ctx_none = upolicy.prepare_context(ev, syms, use_topo=False, use_contract=False, net_idx=ev_net_idx, gm=groups_strict)

    weight_grid = [
        (0.25, 0.25, 0.25, 0.25),
        (0.20, 0.20, 0.30, 0.30),
        (0.20, 0.25, 0.30, 0.25),
        (0.20, 0.25, 0.25, 0.30),
        (0.25, 0.20, 0.30, 0.25),
        (0.25, 0.20, 0.25, 0.30),
        (0.15, 0.20, 0.35, 0.30),
        (0.15, 0.20, 0.30, 0.35),
        (0.15, 0.15, 0.45, 0.25),
        (0.15, 0.15, 0.25, 0.45),
        (0.15, 0.15, 0.35, 0.35),
        (0.15, 0.30, 0.30, 0.25),
        (0.15, 0.30, 0.25, 0.30),
        (0.20, 0.30, 0.25, 0.25),
        (0.25, 0.30, 0.25, 0.20),
        (0.30, 0.25, 0.25, 0.20),
        (0.30, 0.20, 0.25, 0.25),
        (0.10, 0.20, 0.35, 0.35),
        (0.10, 0.20, 0.40, 0.30),
        (0.10, 0.20, 0.30, 0.40),
    ]

    trials = []
    for wk, wl, wn, wu in weight_grid:
        z = wk * zk + wl * zl + wn * zn + wu * zu
        for temp in (1.5, 2.0):
            for margin in (2.0, 1.0, 0.5, 0.0):
                pred = upolicy.infer(ev, syms, z, temp=temp, margin=margin, use_topo=True, use_contract=True, ctx=ctx_full)
                m = _eval_det(ev, pred, groups_u, z)
                trials.append(dict(w=dict(k=wk, l=wl, n=wn, u=wu), temp=temp, margin=margin, obj=_obj(m), **m))

    eligible = [t for t in trials if t["conflicts"] == 0 and t["dangerous"] == 0]
    assert eligible, "no conflict-free, safe CV candidate"
    pick = max(eligible, key=lambda t: t["obj"])
    print(f"T2U PICK (elapsed={time.time()-t0:.1f}s): {json.dumps(pick)}", flush=True)

    pw = pick["w"]
    z_pick = pw["k"] * zk + pw["l"] * zl + pw["n"] * zn + pw["u"] * zu

    # Controlled ablations (Axis A: policy/constraints, Axis B: model family, Axis C: old vs new cross)
    axis_a = {}
    for label, ut, uc, ctx_i, grp_i in [
        ("no_guard", False, False, ctx_none, groups_strict),
        ("topo_only", True, False, ctx_topo, groups_u),
        ("topo_and_contract_t2u", True, True, ctx_full, groups_u),
    ]:
        pa = upolicy.infer(ev, syms, z_pick, temp=pick["temp"], margin=pick["margin"], use_topo=ut, use_contract=uc, ctx=ctx_i)
        axis_a[label] = _eval_det(ev, pa, grp_i, z_pick)
        print(f"AXIS_A {label}: hit={axis_a[label]['hit']}/{len(ev)} iss={axis_a[label]['issued']} prec={axis_a[label]['precisionOnIssued']:.4f} sp={axis_a[label]['splits']}", flush=True)

    # Cross-ablation: new weights + old T2t policy vs new weights + new T2u policy
    pred_new_w_old_p = tpolicy.infer(ev, syms, z_pick, temp=pick["temp"], margin=pick["margin"], use_topo=True, use_contract=True, net_idx=ev_net_idx)
    axis_a["new_weights_plus_old_t2t_policy"] = _eval_det(ev, pred_new_w_old_p, groups_u, z_pick)

    axis_b = {}
    for label, zm in [
        ("T2k", zk),
        ("T2l", zl),
        ("T2n_fold", zn),
        ("T2u_fold", zu),
        ("ensemble_pick", z_pick),
    ]:
        pm = upolicy.infer(ev, syms, zm, temp=pick["temp"], margin=pick["margin"], use_topo=True, use_contract=True, ctx=ctx_full)
        axis_b[label] = _eval_det(ev, pm, groups_u, zm)
        print(f"AXIS_B {label}: hit={axis_b[label]['hit']}/{len(ev)} iss={axis_b[label]['issued']} prec={axis_b[label]['precisionOnIssued']:.4f} sp={axis_b[label]['splits']} t3={axis_b[label]['top3Hit']}", flush=True)

    # Unseen device-family holdout (train without each bucket, evaluate on ext_ items in that bucket)
    bucket_holdout = {}
    ext_buckets = Counter()
    for t in ev:
        sy_l = syms.get((t["board"], t.get("pcb"), t["target"]), [])
        ext_buckets[device_family_bucket(sy_l[0] if len(sy_l) == 1 else {})] += 1
    for bk, cnt in sorted(ext_buckets.items()):
        if cnt < 10:
            continue
        tr_b = [t for t in data if device_family_bucket((syms.get((t["board"], t.get("pcb"), t["target"]), [{}])[0])) != bk]
        ev_b = [t for t in ev if device_family_bucket((syms.get((t["board"], t.get("pcb"), t["target"]), [{}])[0])) == bk]
        if not tr_b or not ev_b:
            continue
        mods_b = _fit_one(tr_b, groups_u, umodel.make_feat_fn(syms, build_non_target_index(tr_b)), seeds=(42,))
        zb = umodel.score(ev_b, groups_u, mods_b, syms=syms, net_idx=build_non_target_index(ev_b), use_topo=True)
        pb = upolicy.infer(ev_b, syms, zb, temp=pick["temp"], margin=pick["margin"], use_topo=True, use_contract=True)
        mb = _eval_det(ev_b, pb, groups_u, zb)
        bucket_holdout[bk] = {"train_n": len(tr_b), "eval_n": len(ev_b), "hit": mb["hit"], "issued": mb["issued"], "precision": mb["precisionOnIssued"], "splits": mb["splits"], "top3": mb["top3Hit"]}
        print(f"HOLDOUT {bk}: {mb['hit']}/{len(ev_b)} iss={mb['issued']} prec={mb['precisionOnIssued']:.4f} sp={mb['splits']}", flush=True)

    # Save OOF predictions CSV
    best_pred = upolicy.infer(ev, syms, z_pick, temp=pick["temp"], margin=pick["margin"], use_topo=True, use_contract=True, ctx=ctx_full)
    off = 0
    with (D / "oof-predictions.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["family", "board", "pcb", "target", "gold", "pred", "top3", "hit", "abstain"])
        for t, p in zip(ev, best_pred):
            k = len(t["numbers"])
            sc = z_pick[off : off + k]
            off += k
            gold = sorted(str(t["numbers"][j]) for j in t["truth"])
            ps = sorted(p or [])
            t3 = umodel.deterministic_top_k(t["numbers"], sc, 3)
            w.writerow([t["family"], t["board"], t.get("pcb"), t["target"], gold, ps, t3, int(ps == gold), int(not ps)])

    # Fit final models on ALL quality-gated training tasks
    final_n = _fit_one(data, groups_strict, n.features_n, seeds=SEEDS)
    final_u = _fit_one(data, groups_u, umodel.make_feat_fn(syms, net_idx_all), seeds=SEEDS)
    bundle = {"n_models": final_n, "u_models": final_u, "seeds": list(SEEDS), "feature_version": umodel.FEATURE_VERSION}
    raw = json.dumps(bundle).encode()
    (D / "models.json").write_bytes(raw)
    sha = hashlib.sha256(raw).hexdigest()

    fam_counts = Counter(t["family"] for t in data)
    model_card = {
        "name": "R21-T2u",
        "feature_version": umodel.FEATURE_VERSION,
        "models_sha256": sha,
        "kb_sha256": cache_key["kb_sha"],
        "cache_key": cache_key,
        "train_total_raw": 1654,
        "train_kept": len(data),
        "families_count": len(fam_counts),
        "ext_oof_n": len(ev),
        "seeds": list(SEEDS),
        "selected_config": pick,
        "tie_breaking": "deterministic (-score, str(pin_number))",
    }
    ablation = {
        "axis_a_policy_constraints": axis_a,
        "axis_b_model_families": axis_b,
        "unseen_device_family_holdout": bucket_holdout,
        "top5_cv": sorted(eligible, key=lambda x: x["obj"], reverse=True)[:5],
    }
    (D / "model-card.json").write_text(json.dumps(model_card, indent=2), encoding="utf-8")
    (D / "ablation.json").write_text(json.dumps(ablation, indent=2), encoding="utf-8")
    (D / "cv.json").write_text(json.dumps({
        "cache_key": cache_key,
        "total_kept": len(data),
        "oof_eval_n": len(ev),
        "trials_count": len(trials),
        "pick": pick,
        "ablation": ablation,
        "models_sha256": sha,
    }, indent=2), encoding="utf-8")
    print(f"SAVED .cache/r21u/models.json sha256={sha} total_elapsed={time.time()-t0:.1f}s")


if __name__ == "__main__":
    train()

#!/usr/bin/env python3
"""
M5 Reproducible CPU Training & Evaluation for Local PCB Routing Candidate Ranking.
- Strictly uses ONLY the 25 pre-decision features (zero label/path/name leakage).
- Capped per-board sample weighting so no single large board dominates training.
- Runs locked split evaluation (train -> val -> test_holdout + dev_regression)
  AND Leave-One-Family-Out (LOFO) cross-validation for small-sample honesty.
- Exports pure JSON model artifacts (linear / tree / 64-32 MLP) with full provenance.
"""
import argparse
import hashlib
import json
import math
import os
import platform
import sys
import time
from collections import defaultdict
from pathlib import Path

os.environ["OMP_NUM_THREADS"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"

import numpy as np
import sklearn
from sklearn.ensemble import GradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier

FEATURE_NAMES = [
    "target_net_count",
    "target_pad_count",
    "target_bbox_span_mm",
    "target_bbox_area_mm2",
    "fixed_track_density_per_cm2",
    "fixed_via_density_per_cm2",
    "has_usb_net",
    "has_crystal_net",
    "min_space_mm",
    "min_trace_mm",
    "board_layers",
    "cand_track_count",
    "cand_segment_count",
    "cand_total_length_mm",
    "cand_length_over_hpwl",
    "cand_via_count",
    "cand_top_length_ratio",
    "cand_inner_length_ratio",
    "cand_min_segment_mm",
    "cand_stub_segment_count",
    "cand_right_angle_count",
    "cand_acute_angle_count",
    "cand_min_foreign_clearance_mm",
    "cand_near_clearance_count",
    "cand_nets_with_copper_ratio",
    "cand_net_length_cv",
    "cand_pad_endpoint_hit_ratio",
]

FORBIDDEN_LEAKAGE_KEYS = {
    "boardId",
    "familyId",
    "taskId",
    "candidateId",
    "strategyId",
    "passed",
    "outcomeRank",
    "targetOpenConnections",
    "newForeignOpens",
    "hardErrorsDelta",
    "warningsDelta",
    "qualityKey",
    "verifyTimeMs",
}


def load_jsonl(path: Path):
    rows = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def extract_feature_vector(cand):
    feats = cand.get("preDecisionFeatures") or {}
    # Guard against accidental leakage fields
    leaked = FORBIDDEN_LEAKAGE_KEYS.intersection(feats.keys())
    if leaked:
        raise ValueError(f"Detected forbidden post-verification/identifier leakage keys: {sorted(leaked)}")
    vec = []
    for name in FEATURE_NAMES:
        val = feats.get(name, 0.0)
        if val is None or not isinstance(val, (int, float)) or not math.isfinite(val):
            val = 0.0
        vec.append(float(val))
    return vec


def deterministic_rule_score(cand):
    f = cand["preDecisionFeatures"]
    return (
        f["cand_pad_endpoint_hit_ratio"] * 100.0
        + f["cand_nets_with_copper_ratio"] * 50.0
        - f["cand_stub_segment_count"] * 4.0
        - f["cand_acute_angle_count"] * 6.0
        - f["cand_right_angle_count"] * 0.5
        - f["cand_near_clearance_count"] * 2.0
        - f["cand_via_count"] * 1.5
        - min(10.0, f["cand_length_over_hpwl"]) * 3.0
        + min(1.0, max(-0.5, f["cand_min_foreign_clearance_mm"])) * 10.0
    )


def fit_scaler(X: np.ndarray):
    mean = X.mean(axis=0)
    std = X.std(axis=0)
    std = np.where(std < 1e-8, 1.0, std)
    return mean, std


def apply_scaler(X: np.ndarray, mean: np.ndarray, std: np.ndarray):
    return (X - mean) / std


def build_training_arrays(tasks_subset, cand_by_task, out_by_cand, board_weight_cap=12.0):
    """
    Constructs pointwise (X, y, sample_weight) and pairwise (X_diff, y_pair, w_pair)
    datasets from gate-valid unique policy_bc candidates with per-board capped total weight.
    """
    rows = []
    pair_rows = []
    board_task_counts = defaultdict(int)
    for t in tasks_subset:
        board_task_counts[t["boardId"]] += 1

    for t in tasks_subset:
        pool = [
            c
            for c in cand_by_task.get(t["taskId"], [])
            if c["poolGroup"] == "policy_bc" and not c["duplicateOfCandidateId"] and c["hardGate"]["passed"]
        ]
        if not pool:
            continue
        # Per-board weight cap ensures a single big board cannot dominate training
        board_n = max(1, board_task_counts[t["boardId"]])
        task_w = min(1.0, board_weight_cap / float(board_n))

        ranks = [out_by_cand[c["candidateId"]]["outcomeRank"] for c in pool if c["candidateId"] in out_by_cand]
        has_distinct = len(set(ranks)) >= 2

        for c in pool:
            out = out_by_cand.get(c["candidateId"])
            if not out:
                continue
            y = 1 if (out["passed"] or out["outcomeRank"] == 1) else 0
            w = task_w * (1.5 if has_distinct else 0.4)
            rows.append((extract_feature_vector(c), y, w))

        # Pairwise preference pairs within the same task
        if has_distinct:
            for i in range(len(pool)):
                oi = out_by_cand.get(pool[i]["candidateId"])
                if not oi:
                    continue
                vi = np.array(extract_feature_vector(pool[i]), dtype=np.float64)
                for j in range(i + 1, len(pool)):
                    oj = out_by_cand.get(pool[j]["candidateId"])
                    if not oj:
                        continue
                    ri, rj = oi["outcomeRank"], oj["outcomeRank"]
                    if ri is None or rj is None or ri == rj:
                        continue
                    vj = np.array(extract_feature_vector(pool[j]), dtype=np.float64)
                    diff = vi - vj
                    # Add both (i-j, +1/-1) and (j-i, -1/+1) for symmetric zero-intercept ranking
                    label = 1 if ri < rj else 0
                    pair_rows.append((diff, label, task_w))
                    pair_rows.append((-diff, 1 - label, task_w))

    if not rows:
        return None
    X = np.array([r[0] for r in rows], dtype=np.float64)
    y = np.array([r[1] for r in rows], dtype=np.int32)
    w = np.array([r[2] for r in rows], dtype=np.float64)
    if pair_rows:
        Xp = np.array([r[0] for r in pair_rows], dtype=np.float64)
        yp = np.array([r[1] for r in pair_rows], dtype=np.int32)
        wp = np.array([r[2] for r in pair_rows], dtype=np.float64)
    else:
        Xp, yp, wp = np.zeros((0, len(FEATURE_NAMES))), np.zeros((0,), dtype=np.int32), np.zeros((0,))
    return {"X": X, "y": y, "w": w, "Xp": Xp, "yp": yp, "wp": wp}


def export_sklearn_gbdt(clf: GradientBoostingClassifier):
    trees = []
    for est_arr in clf.estimators_:
        t = est_arr[0].tree_
        trees.append(
            {
                "childrenLeft": [int(v) for v in t.children_left.tolist()],
                "childrenRight": [int(v) for v in t.children_right.tolist()],
                "feature": [int(v) for v in t.feature.tolist()],
                "threshold": [round(float(v), 8) for v in t.threshold.tolist()],
                "value": [round(float(v[0][0]), 8) for v in t.value.tolist()],
            }
        )
    # Initial raw prior (log-odds)
    init_pred = float(clf._raw_predict_init(np.zeros((1, len(FEATURE_NAMES))))[0][0])
    return {
        "kind": "gbdt_binary",
        "learningRate": float(clf.learning_rate),
        "initRaw": round(init_pred, 8),
        "trees": trees,
    }


def predict_exported_model(model_weights, X: np.ndarray) -> np.ndarray:
    kind = model_weights["kind"]
    mean = np.array(model_weights["scalerMean"], dtype=np.float64)
    std = np.array(model_weights["scalerStd"], dtype=np.float64)
    Xs = (X - mean) / std

    if kind == "linear_pairwise":
        coef = np.array(model_weights["coef"], dtype=np.float64)
        intercept = float(model_weights["intercept"])
        return Xs @ coef + intercept

    if kind == "gbdt_binary":
        raw = np.full(len(Xs), float(model_weights["initRaw"]), dtype=np.float64)
        lr = float(model_weights["learningRate"])
        for tree in model_weights["trees"]:
            cl = tree["childrenLeft"]
            cr = tree["childrenRight"]
            feat = tree["feature"]
            thr = tree["threshold"]
            val = tree["value"]
            for i in range(len(Xs)):
                node = 0
                while cl[node] != -1:
                    if Xs[i, feat[node]] <= thr[node]:
                        node = cl[node]
                    else:
                        node = cr[node]
                raw[i] += lr * val[node]
        return 1.0 / (1.0 + np.exp(-np.clip(raw, -30.0, 30.0)))

    if kind == "mlp_relu_binary":
        h = Xs
        layers = model_weights["layers"]
        for idx, layer in enumerate(layers):
            W = np.array(layer["weights"], dtype=np.float64)
            b = np.array(layer["bias"], dtype=np.float64)
            h = h @ W + b
            if layer["activation"] == "relu":
                h = np.maximum(0.0, h)
            elif layer["activation"] == "sigmoid":
                h = 1.0 / (1.0 + np.exp(-np.clip(h, -30.0, 30.0)))
        return h.reshape(-1)

    raise ValueError(f"Unknown model kind: {kind}")


def train_single_model(model_type: str, data, seed: int):
    t0 = time.perf_counter()
    X, y, w = data["X"], data["y"], data["w"]
    mean, std = fit_scaler(X)
    Xs = apply_scaler(X, mean, std)

    if model_type == "linear":
        if len(data["Xp"]) >= 4 and len(set(data["yp"].tolist())) >= 2:
            # Scale pairwise differences by std only (differences cancel mean)
            Xps = data["Xp"] / std
            clf = LogisticRegression(C=0.5, fit_intercept=False, max_iter=500, random_state=seed)
            clf.fit(Xps, data["yp"], sample_weight=data["wp"])
            coef = clf.coef_[0].tolist()
            intercept = 0.0
            objective = "within_task_pairwise_logistic"
        else:
            clf = LogisticRegression(C=0.5, max_iter=500, random_state=seed)
            clf.fit(Xs, y, sample_weight=w)
            coef = clf.coef_[0].tolist()
            intercept = float(clf.intercept_[0])
            objective = "pointwise_logistic_fallback"
        weights = {
            "kind": "linear_pairwise",
            "objective": objective,
            "scalerMean": [round(float(v), 8) for v in mean.tolist()],
            "scalerStd": [round(float(v), 8) for v in std.tolist()],
            "coef": [round(float(v), 8) for v in coef],
            "intercept": round(intercept, 8),
        }
        train_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return weights, train_ms

    if model_type == "tree":
        clf = GradientBoostingClassifier(
            n_estimators=40,
            max_depth=3,
            learning_rate=0.08,
            min_samples_leaf=4,
            subsample=0.85,
            random_state=seed,
        )
        clf.fit(Xs, y, sample_weight=w)
        exported = export_sklearn_gbdt(clf)
        exported["objective"] = "pointwise_top_rank_or_pass_gbdt"
        exported["scalerMean"] = [round(float(v), 8) for v in mean.tolist()]
        exported["scalerStd"] = [round(float(v), 8) for v in std.tolist()]
        train_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return exported, train_ms

    if model_type == "mlp":
        # Small 64/32 CPU MLP per M5 spec; repeat samples proportionally to capped weights
        # because sklearn MLPClassifier does not take sample_weight directly in all versions.
        rep_counts = np.maximum(1, np.round(w * 2.0).astype(int))
        X_rep = np.repeat(Xs, rep_counts, axis=0)
        y_rep = np.repeat(y, rep_counts, axis=0)
        clf = MLPClassifier(
            hidden_layer_sizes=(64, 32),
            activation="relu",
            solver="adam",
            alpha=0.02,
            batch_size=min(32, max(8, len(X_rep) // 4)),
            learning_rate_init=0.003,
            max_iter=350,
            early_stopping=False,
            random_state=seed,
        )
        clf.fit(X_rep, y_rep)
        layers = []
        for idx, (W, b) in enumerate(zip(clf.coefs_, clf.intercepts_)):
            is_last = idx == len(clf.coefs_) - 1
            layers.append(
                {
                    "inDim": int(W.shape[0]),
                    "outDim": int(W.shape[1]),
                    "activation": "sigmoid" if is_last else "relu",
                    "weights": [[round(float(v), 8) for v in row] for row in W.tolist()],
                    "bias": [round(float(v), 8) for v in b.tolist()],
                }
            )
        weights = {
            "kind": "mlp_relu_binary",
            "objective": "pointwise_top_rank_or_pass_mlp_64_32",
            "hiddenLayers": [64, 32],
            "iterations": int(clf.n_iter_),
            "finalLoss": round(float(clf.loss_), 6),
            "scalerMean": [round(float(v), 8) for v in mean.tolist()],
            "scalerStd": [round(float(v), 8) for v in std.tolist()],
            "layers": layers,
        }
        train_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return weights, train_ms

    raise ValueError(f"Unsupported model_type: {model_type}")


def evaluate_scorer(policy_name, tasks_subset, cand_by_task, out_by_cand, score_fn):
    total_tasks = len(tasks_subset)
    if total_tasks == 0:
        return None

    t0 = time.perf_counter()
    board_acc = {}
    total_passed = 0
    total_best = 0
    total_opens = 0
    total_vias = 0
    total_len = 0.0
    eff_rank = 0
    eff_pass_diff = 0
    single_cand = 0

    for t in tasks_subset:
        pool = [
            c
            for c in cand_by_task.get(t["taskId"], [])
            if c["poolGroup"] == "policy_bc" and not c["duplicateOfCandidateId"] and c["hardGate"]["passed"]
        ]
        if len(pool) <= 1:
            single_cand += 1
        outs = [out_by_cand[c["candidateId"]] for c in pool if c["candidateId"] in out_by_cand]
        distinct_ranks = len({o["outcomeRank"] for o in outs})
        has_pass_diff = any(o["passed"] for o in outs) and any(not o["passed"] for o in outs)
        if len(pool) >= 2 and distinct_ranks >= 2:
            eff_rank += 1
        if len(pool) >= 2 and has_pass_diff:
            eff_pass_diff += 1

        chosen = None
        if pool:
            scored = [(float(score_fn(c)), c["candidateId"], c) for c in pool]
            scored.sort(key=lambda x: (-x[0], x[1]))
            chosen = scored[0][2]

        out = out_by_cand.get(chosen["candidateId"]) if chosen else None
        is_pass = bool(out and out["passed"])
        is_best = bool(out and out["outcomeRank"] == 1 and out["gatePassed"])
        opens = (out["targetOpenConnections"] + out["newForeignOpens"]) if out else t["targetPadCount"]
        vias = out["viaCount"] if out else 0
        length = out["totalLengthMm"] if out else 0.0

        total_passed += int(is_pass)
        total_best += int(is_best)
        total_opens += opens
        total_vias += vias
        total_len += length

        b = board_acc.setdefault(
            t["boardId"],
            {
                "boardId": t["boardId"],
                "familyId": t["familyId"],
                "split": t["split"],
                "tasks": 0,
                "passed": 0,
                "best": 0,
                "opens": 0,
                "vias": 0,
                "len": 0.0,
            },
        )
        b["tasks"] += 1
        b["passed"] += int(is_pass)
        b["best"] += int(is_best)
        b["opens"] += opens
        b["vias"] += vias
        b["len"] += length

    infer_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    per_board = []
    fam_pass = defaultdict(list)
    fam_best = defaultdict(list)
    for bid in sorted(board_acc.keys()):
        b = board_acc[bid]
        pr = round(b["passed"] / b["tasks"], 4)
        br = round(b["best"] / b["tasks"], 4)
        fam_pass[b["familyId"]].append(pr)
        fam_best[b["familyId"]].append(br)
        per_board.append(
            {
                "boardId": bid,
                "familyId": b["familyId"],
                "split": b["split"],
                "tasks": b["tasks"],
                "top1PassRate": pr,
                "bestRankHitRate": br,
                "meanOpenConnections": round(b["opens"] / b["tasks"], 4),
                "meanVias": round(b["vias"] / b["tasks"], 4),
                "meanLengthMm": round(b["len"] / b["tasks"], 4),
            }
        )

    fam_macro_pass = round(sum(sum(v) / len(v) for v in fam_pass.values()) / max(1, len(fam_pass)), 4)
    fam_macro_best = round(sum(sum(v) / len(v) for v in fam_best.values()) / max(1, len(fam_best)), 4)

    return {
        "policyName": policy_name,
        "totalTasks": total_tasks,
        "singleCandidateTasks": single_cand,
        "effectiveRankingTasks": eff_rank,
        "effectivePassDiffTasks": eff_pass_diff,
        "familyMacroTop1PassRate": fam_macro_pass,
        "microTop1PassRate": round(total_passed / total_tasks, 4),
        "familyMacroBestRankHitRate": fam_macro_best,
        "microBestRankHitRate": round(total_best / total_tasks, 4),
        "meanTop1OpenConnections": round(total_opens / total_tasks, 4),
        "meanTop1Vias": round(total_vias / total_tasks, 4),
        "meanTop1LengthMm": round(total_len / total_tasks, 4),
        "inferenceTotalMs": infer_ms,
        "inferencePerTaskMs": round(infer_ms / max(1, total_tasks), 4),
        "perBoard": per_board,
    }


def run_lofo_cv(model_type: str, indep_tasks, cand_by_task, out_by_cand, seed: int):
    families = sorted({t["familyId"] for t in indep_tasks})
    fold_reports = []
    all_lofo_scores = {}

    for held_fam in families:
        tr_tasks = [t for t in indep_tasks if t["familyId"] != held_fam]
        te_tasks = [t for t in indep_tasks if t["familyId"] == held_fam]
        tr_data = build_training_arrays(tr_tasks, cand_by_task, out_by_cand)
        if tr_data is None or len(set(tr_data["y"].tolist())) < 2:
            continue
        weights, _ = train_single_model(model_type, tr_data, seed)
        for t in te_tasks:
            pool = [
                c
                for c in cand_by_task.get(t["taskId"], [])
                if c["poolGroup"] == "policy_bc" and not c["duplicateOfCandidateId"] and c["hardGate"]["passed"]
            ]
            if not pool:
                continue
            X_pool = np.array([extract_feature_vector(c) for c in pool], dtype=np.float64)
            preds = predict_exported_model(weights, X_pool)
            for c, s in zip(pool, preds.tolist()):
                all_lofo_scores[c["candidateId"]] = float(s)
        fold_eval = evaluate_scorer(
            f"{model_type}_lofo_{held_fam}",
            te_tasks,
            cand_by_task,
            out_by_cand,
            lambda c, m=all_lofo_scores: m.get(c["candidateId"], -1e9),
        )
        fold_reports.append({"heldOutFamily": held_fam, "eval": fold_eval})

    agg = evaluate_scorer(
        f"{model_type}_lofo_all",
        indep_tasks,
        cand_by_task,
        out_by_cand,
        lambda c: all_lofo_scores.get(c["candidateId"], -1e9),
    )
    return {"folds": len(fold_reports), "aggregate": agg, "perFamilyFolds": fold_reports}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True, choices=["linear", "tree", "mlp", "all"])
    ap.add_argument("--dataset", default=".cache/pcb-ml")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out-dir", default="", help="Optional isolated output directory (defaults to models/versions/<run>_s<seed>_<ts>)")
    args = ap.parse_args()

    dataset_dir = Path(args.dataset).resolve()
    run_dir = dataset_dir / "runs" / args.run
    run_summary_path = run_dir / "run-summary.json"
    provenance = json.loads(run_summary_path.read_text(encoding="utf-8")) if run_summary_path.exists() else {}
    task_hash = hashlib.sha256((dataset_dir / "tasks.jsonl").read_bytes()).hexdigest()
    if provenance.get("tasksSha256") != task_hash:
        raise SystemExit("候选记录与当前任务清单不一致或缺少清单哈希，请从当前数据集重新生成候选")
    version_tag = f"{args.run}_s{args.seed}_{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}"
    models_dir = (
        Path(args.out_dir).resolve()
        if args.out_dir
        else (dataset_dir / "models" / "versions" / version_tag)
    )
    models_dir.mkdir(parents=True, exist_ok=True)

    tasks = load_jsonl(dataset_dir / "tasks.jsonl")
    candidates = load_jsonl(run_dir / "candidates.jsonl")
    outcomes = load_jsonl(run_dir / "outcomes.jsonl")
    dataset_summary = json.loads((dataset_dir / "dataset-summary.json").read_text(encoding="utf-8"))

    policy = json.loads((Path(__file__).resolve().parents[2] / "src/lib/pcbExcludedSources.json").read_text(encoding="utf-8"))
    def allowed(row):
        import unicodedata
        family = row.get("familyId", "")
        name = "".join(unicodedata.normalize("NFKC", " ".join(str(row.get(k) or "") for k in ("familyId","projectName","fileName"))).lower().split())
        compact = name.translate(str.maketrans("", "", "-_.·"))
        return (row.get("boardId") not in policy["boardIds"]
                and not any(row["taskId"].startswith(b + "_") for b in policy["boardIds"])
                and not any(family.startswith(p) for p in policy["familyPrefixes"])
                and not any(label.lower() in name or label in compact for label in policy["names"]))
    tasks = [t for t in tasks if allowed(t)]
    valid_ids = {t["taskId"] for t in tasks}
    candidates = [c for c in candidates if c["taskId"] in valid_ids]
    outcomes = [o for o in outcomes if o["taskId"] in valid_ids]
    cand_by_task = defaultdict(list)
    for c in candidates:
        cand_by_task[c["taskId"]].append(c)
    out_by_cand = {o["candidateId"]: o for o in outcomes}

    train_tasks = [t for t in tasks if t["split"] == "train"]
    val_tasks = [t for t in tasks if t["split"] == "val"]
    holdout_tasks = [t for t in tasks if t["split"] == "test_holdout"]
    dev_tasks = [t for t in tasks if t["split"] == "dev_regression"]
    indep_tasks = [t for t in tasks if t["split"] in ("train", "val", "test_holdout")]

    holdout_families = sorted({t["familyId"] for t in holdout_tasks})
    train_data = build_training_arrays(train_tasks, cand_by_task, out_by_cand)
    if train_data is None or len(set(train_data["y"].tolist())) < 2:
        print("错误：训练分组中没有足够的正负样本用于训练。", file=sys.stderr)
        sys.exit(2)

    code_digest = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:16]
    model_types = ["linear", "tree", "mlp"] if args.model == "all" else [args.model]
    trained_summaries = []

    for mtype in model_types:
        weights, train_ms = train_single_model(mtype, train_data, args.seed)

        def make_scorer(w_dict):
            def _score(c):
                x = np.array([extract_feature_vector(c)], dtype=np.float64)
                return float(predict_exported_model(w_dict, x)[0])

            return _score

        scorer = make_scorer(weights)
        split_evals = {
            "train": evaluate_scorer(mtype, train_tasks, cand_by_task, out_by_cand, scorer),
            "val": evaluate_scorer(mtype, val_tasks, cand_by_task, out_by_cand, scorer),
            "test_holdout": evaluate_scorer(mtype, holdout_tasks, cand_by_task, out_by_cand, scorer),
            "dev_regression": evaluate_scorer(mtype, dev_tasks, cand_by_task, out_by_cand, scorer),
        }
        lofo_eval = run_lofo_cv(mtype, indep_tasks, cand_by_task, out_by_cand, args.seed)

        # Sample parity vectors for Python <-> TypeScript inference verification
        parity_samples = []
        for c in candidates[:12]:
            if c["poolGroup"] == "policy_bc":
                vec = extract_feature_vector(c)
                py_score = float(predict_exported_model(weights, np.array([vec], dtype=np.float64))[0])
                parity_samples.append({"candidateId": c["candidateId"], "features": vec, "pythonScore": round(py_score, 8)})

        holdout_eff = (split_evals["test_holdout"] or {}).get("effectiveRankingTasks", 0)
        is_exploratory = len(holdout_families) < 10 or holdout_eff < 100

        model_id = f"{args.run}_{mtype}_s{args.seed}"
        artifact = {
            "modelId": model_id,
            "modelType": mtype,
            "runId": args.run,
            "seed": args.seed,
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "tasksSha256": task_hash,
            "datasetParserVersion": dataset_summary.get("parserVersion"),
            "ruleVersion": tasks[0].get("ruleVersion") if tasks else "unknown",
            "supportedBoardTypes": ["2L", "4L", "6L", "8L"],
            "featureOrder": FEATURE_NAMES,
            "missingPolicy": "finite_float_else_0",
            "environment": {
                "python": platform.python_version(),
                "numpy": np.__version__,
                "scikitLearn": sklearn.__version__,
                "device": "cpu_single_thread",
            },
            "codeDigest": code_digest,
            "trainTimeMs": train_ms,
            "trainSamples": int(len(train_data["X"])),
            "trainPairwiseSamples": int(len(train_data["Xp"])),
            "evaluationTier": "exploratory_small_sample" if is_exploratory else "release_candidate",
            "knownLimitations": [
                "支持 2L/4L/6L/8L 局部布线候选排序，不负责整板摆件、自动写板或官方 DRC 替代",
                f"当前独立留出家族={len(holdout_families)}（建议>=10），留出有效排序任务={holdout_eff}（建议>=100），结论仅作探索性参考"
                if is_exploratory
                else "已达到建议留出门槛，仍须通过设计安全门控与独立工程实测",
            ],
            "metrics": {
                "splits": split_evals,
                "lofoCv": lofo_eval,
            },
            "paritySamples": parity_samples,
            "weights": weights,
        }

        content_bytes = json.dumps(artifact, ensure_ascii=False, indent=2).encode("utf-8")
        content_sha256 = hashlib.sha256(content_bytes).hexdigest()
        artifact["contentSha256"] = content_sha256
        artifact["artifactSha256"] = content_sha256
        out_path = models_dir / f"{model_id}.model.json"
        final_bytes = (json.dumps(artifact, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        # Atomic write in isolated version directory (never mutates existing active model files)
        tmp_path = models_dir / f".{model_id}.{os.getpid()}.tmp"
        tmp_path.write_bytes(final_bytes)
        tmp_path.replace(out_path)
        file_sha256 = hashlib.sha256(out_path.read_bytes()).hexdigest()

        trained_summaries.append(
            {
                "modelId": model_id,
                "versionTag": version_tag,
                "modelType": mtype,
                "artifactPath": str(out_path),
                "contentSha256": content_sha256,
                "fileSha256": file_sha256,
                "artifactSha256": file_sha256,
                "trainTimeMs": train_ms,
                "evaluationTier": artifact["evaluationTier"],
                "val": split_evals["val"],
                "test_holdout": split_evals["test_holdout"],
                "dev_regression": split_evals["dev_regression"],
                "lofoAggregate": lofo_eval["aggregate"],
            }
        )

    print(json.dumps({"runId": args.run, "seed": args.seed, "trained": trained_summaries}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

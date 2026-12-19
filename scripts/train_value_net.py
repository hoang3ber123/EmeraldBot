#!/usr/bin/env python3
"""Train a 40 -> 64 (ReLU) -> 32 (ReLU) -> 1 (Sigmoid) Value Network in NumPy."""

import json
import math
import os
import sys
import time
import numpy as np

DATASET_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "../data/hybrid_dataset.jsonl"))
OUT_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "../data/value_net_weights.json"))

FEATURE_NAMES = [
    "bot_active_hp", "player_active_hp", "bot_avg_alive_hp", "player_avg_alive_hp",
    "bot_alive_ratio", "player_alive_ratio",
    "bot_atk_stage", "bot_def_stage", "bot_spa_stage", "bot_spd_stage", "bot_spe_stage",
    "player_atk_stage", "player_def_stage", "player_spa_stage", "player_spd_stage", "player_spe_stage",
    "bot_status_par", "bot_status_brn", "bot_status_tox", "bot_status_psn", "bot_status_slp", "bot_status_frz",
    "player_status_par", "player_status_brn", "player_status_tox", "player_status_psn", "player_status_slp", "player_status_frz",
    "bot_spikes", "player_spikes", "bot_screens", "player_screens",
    "weather_sun", "weather_rain", "weather_sand",
    "speed_advantage", "bot_best_dmg_norm", "bot_can_2hko", "player_threat_norm", "best_bench_matchup",
]


def load_dataset(path: str):
    if not os.path.exists(path):
        print(f"[train:value] ERROR: Dataset not found at {path}", file=sys.stderr)
        sys.exit(1)

    match_ids = []
    features = []
    outcomes = []
    nan_count = 0

    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            feat = row["features"]
            out = float(row["outcome"])
            if not all(math.isfinite(x) for x in feat) or not math.isfinite(out):
                nan_count += 1
                continue
            match_ids.append(int(row["matchId"]))
            features.append(feat)
            outcomes.append(out)

    X = np.asarray(features, dtype=np.float32)
    y = np.asarray(outcomes, dtype=np.float32).reshape(-1, 1)
    m_ids = np.asarray(match_ids, dtype=np.int64)
    return m_ids, X, y, nan_count


def sigmoid(z: np.ndarray) -> np.ndarray:
    z_clip = np.clip(z, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-z_clip))


def eval_metrics(params, X: np.ndarray, y: np.ndarray):
    W1, b1, W2, b2, W3, b3 = params
    a1 = np.maximum(0.0, X @ W1 + b1)
    a2 = np.maximum(0.0, a1 @ W2 + b2)
    p = sigmoid(a2 @ W3 + b3)
    p_clip = np.clip(p, 1e-7, 1.0 - 1e-7)
    bce = float(-np.mean(y * np.log(p_clip) + (1.0 - y) * np.log(1.0 - p_clip)))
    acc = float(np.mean((p >= 0.5) == (y >= 0.5)))
    brier = float(np.mean((p - y) ** 2))
    return bce, acc, brier


def main():
    t0 = time.time()
    m_ids, X, y, nan_count = load_dataset(DATASET_PATH)
    unique_matches = np.unique(m_ids)
    n_matches = len(unique_matches)
    n_samples = len(y)
    pos_rate = float(np.mean(y))

    print(
        f"[train:value] Loaded {n_samples} samples from {n_matches} matches "
        f"(outcome=1: {pos_rate*100:.2f}%, outcome=0: {(1-pos_rate)*100:.2f}%, NaN/Inf skipped: {nan_count})"
    )
    assert nan_count == 0, f"Found {nan_count} NaN/Inf rows!"
    assert X.shape[1] == len(FEATURE_NAMES), f"Expected {len(FEATURE_NAMES)} dims, got {X.shape[1]}"

    # Strict matchId split (85% train / 15% val)
    rng = np.random.default_rng(42)
    perm_matches = rng.permutation(unique_matches)
    split_idx = int(0.85 * n_matches)
    train_match_set = set(perm_matches[:split_idx].tolist())
    train_mask = np.array([m in train_match_set for m in m_ids], dtype=bool)
    val_mask = ~train_mask

    X_train, y_train = X[train_mask], y[train_mask]
    X_val, y_val = X[val_mask], y[val_mask]
    print(
        f"[train:value] Match-level split: {split_idx} train matches ({len(y_train)} samples), "
        f"{n_matches - split_idx} val matches ({len(y_val)} samples)"
    )

    # He initialization for ReLU layers, Xavier for output
    in_dim, h1, h2, out_dim = X.shape[1], 64, 32, 1
    W1 = (rng.standard_normal((in_dim, h1)) * math.sqrt(2.0 / in_dim)).astype(np.float32)
    b1 = np.zeros((1, h1), dtype=np.float32)
    W2 = (rng.standard_normal((h1, h2)) * math.sqrt(2.0 / h1)).astype(np.float32)
    b2 = np.zeros((1, h2), dtype=np.float32)
    W3 = (rng.standard_normal((h2, out_dim)) * math.sqrt(1.0 / h2)).astype(np.float32)
    b3 = np.zeros((1, out_dim), dtype=np.float32)

    params = [W1, b1, W2, b2, W3, b3]
    m_adam = [np.zeros_like(p) for p in params]
    v_adam = [np.zeros_like(p) for p in params]

    lr = 1e-3
    weight_decay = 1e-4
    batch_size = 512
    epochs = 25
    patience = 5
    beta1, beta2, eps = 0.9, 0.999, 1e-8

    best_val_loss = float("inf")
    best_epoch = 0
    best_params = [p.copy() for p in params]
    best_metrics = (0.0, 0.0, 0.0, 0.0)
    step = 0
    no_improve = 0

    for epoch in range(1, epochs + 1):
        idx_perm = rng.permutation(len(y_train))
        for start in range(0, len(y_train), batch_size):
            batch_idx = idx_perm[start : start + batch_size]
            xb = X_train[batch_idx]
            yb = y_train[batch_idx]
            bs = float(len(yb))

            # Forward
            z1 = xb @ params[0] + params[1]
            a1 = np.maximum(0.0, z1)
            z2 = a1 @ params[2] + params[3]
            a2 = np.maximum(0.0, z2)
            z3 = a2 @ params[4] + params[5]
            p_hat = sigmoid(z3)

            # Backward (BCE with Sigmoid derivative = (p_hat - yb) / bs)
            dz3 = (p_hat - yb) / bs
            dW3 = a2.T @ dz3 + weight_decay * params[4]
            db3 = np.sum(dz3, axis=0, keepdims=True)

            da2 = dz3 @ params[4].T
            dz2 = da2 * (z2 > 0)
            dW2 = a1.T @ dz2 + weight_decay * params[2]
            db2 = np.sum(dz2, axis=0, keepdims=True)

            da1 = dz2 @ params[2].T
            dz1 = da1 * (z1 > 0)
            dW1 = xb.T @ dz1 + weight_decay * params[0]
            db1 = np.sum(dz1, axis=0, keepdims=True)

            grads = [dW1, db1, dW2, db2, dW3, db3]
            step += 1
            b1_corr = 1.0 - (beta1 ** step)
            b2_corr = 1.0 - (beta2 ** step)

            for k in range(len(params)):
                m_adam[k] = beta1 * m_adam[k] + (1.0 - beta1) * grads[k]
                v_adam[k] = beta2 * v_adam[k] + (1.0 - beta2) * (grads[k] ** 2)
                m_hat = m_adam[k] / b1_corr
                v_hat = v_adam[k] / b2_corr
                params[k] -= lr * m_hat / (np.sqrt(v_hat) + eps)

        tr_loss, tr_acc, _ = eval_metrics(params, X_train, y_train)
        va_loss, va_acc, va_brier = eval_metrics(params, X_val, y_val)

        marker = ""
        if va_loss < best_val_loss - 1e-5:
            best_val_loss = va_loss
            best_epoch = epoch
            best_params = [p.copy() for p in params]
            best_metrics = (tr_loss, va_loss, va_acc, va_brier)
            no_improve = 0
            marker = " *"
        else:
            no_improve += 1

        print(
            f"[Epoch {epoch:02d}/{epochs}] train_bce={tr_loss:.4f} (acc={tr_acc*100:.2f}%) | "
            f"val_bce={va_loss:.4f} | val_acc={va_acc*100:.2f}% | val_brier={va_brier:.4f}{marker}"
        )

        if no_improve >= patience:
            print(f"[train:value] Early stopping at epoch {epoch} (best epoch {best_epoch}).")
            break

    # Verify zero NaN/Inf in best_params
    for idx, arr in enumerate(best_params):
        assert np.all(np.isfinite(arr)), f"Non-finite weights in tensor {idx}"

    # Export clean JSON with W as [out_dim][in_dim] or [in_dim][out_dim] (document clearly: W[in][out])
    export_obj = {
        "featureDim": in_dim,
        "featureNames": FEATURE_NAMES,
        "architecture": [in_dim, h1, h2, out_dim],
        "activations": ["relu", "relu", "sigmoid"],
        "weightLayout": "in_by_out",
        "layers": [
            {
                "W": np.round(best_params[0], 6).tolist(),
                "b": np.round(best_params[1].reshape(-1), 6).tolist(),
            },
            {
                "W": np.round(best_params[2], 6).tolist(),
                "b": np.round(best_params[3].reshape(-1), 6).tolist(),
            },
            {
                "W": np.round(best_params[4], 6).tolist(),
                "b": np.round(best_params[5].reshape(-1), 6).tolist(),
            },
        ],
        "metrics": {
            "bestEpoch": best_epoch,
            "trainLoss": round(best_metrics[0], 5),
            "valLoss": round(best_metrics[1], 5),
            "valAcc": round(best_metrics[2], 5),
            "valBrier": round(best_metrics[3], 5),
            "numMatches": n_matches,
            "numSamples": n_samples,
        },
    }

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(export_obj, f)

    size_kb = os.path.getsize(OUT_PATH) / 1024.0
    elapsed = time.time() - t0
    print(
        f"[train:value] Saved {OUT_PATH} ({size_kb:.1f} KB) in {elapsed:.2f}s | "
        f"Best Epoch {best_epoch}: val_bce={best_metrics[1]:.4f}, val_acc={best_metrics[2]*100:.2f}%, val_brier={best_metrics[3]:.4f}"
    )


if __name__ == "__main__":
    main()

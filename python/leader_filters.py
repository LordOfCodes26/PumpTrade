"""How does the leader choose tokens? Compare its picks with the tokens it skipped.

    python/.venv/bin/python python/leader_filters.py [data/snapshots.csv ...]

Uses the snapshot rows (every token crossing 45 SOL) and the leader_bought label. Features
measured with the leader's own trades excluded (*_x, history, holder columns) are used where
present; for older files the leader's 1.5 SOL crossing buy is subtracted from the 5m columns.
Prints, per feature, the quartiles for picks vs skipped and the AUC (0.5 = no difference), then a
small cross-validated decision tree as readable rules. Needs scikit-learn and pandas.
"""
import sys
import numpy as np
import pandas as pd
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict
from sklearn.tree import DecisionTreeClassifier, export_text

files = sys.argv[1:] or ["data/snapshots.csv"]
df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True)
df["picked"] = (df.leader_bought == 1).astype(int)

if "trades_5m_x" not in df:  # older files: remove the leader's crossing buy by hand
    own = (df.picked == 1) & (df.leader_delay_sec.fillna(99).abs() <= 1)
    df.loc[own, "buy_sol_5m"] = (df.loc[own, "buy_sol_5m"] - 1.5).clip(lower=0)
    df.loc[own, "trades_5m"] = (df.loc[own, "trades_5m"] - 1).clip(lower=0)
    df["trades_5m_x"], df["buy_sol_5m_x"], df["sell_sol_5m_x"] = df.trades_5m, df.buy_sol_5m, df.sell_sol_5m

df["age_min"] = df.age_sec / 60
df["avg_trade_5m"] = (df.buy_sol_5m_x + df.sell_sol_5m_x) / df.trades_5m_x.replace(0, np.nan)
df["sell_share_5m"] = df.sell_sol_5m_x / (df.buy_sol_5m_x + df.sell_sol_5m_x).replace(0, np.nan)
if "mcap_15m_ago" in df:
    df["rise_15m_x"] = df.mcap / df.mcap_15m_ago
    df["rise_60m_x"] = df.mcap / df.mcap_60m_ago
    df["sell_share_60m"] = df.sell_sol_60m / (df.buy_sol_60m + df.sell_sol_60m).replace(0, np.nan)

candidates = ["age_min", "trades_5m_x", "buy_sol_5m_x", "sell_share_5m", "avg_trade_5m", "unique_buyers_seen",
              "traders_15m", "traders_60m", "buy_sol_60m", "sell_share_60m", "max_buy_15m", "avg_buy_15m",
              "rise_15m_x", "rise_60m_x", "min_mcap_60m", "min_since_30", "total_trades",
              "holders", "top1_pct", "top10_pct", "holders_over_1pct", "dev_hold_pct",
              "has_twitter", "has_website", "has_telegram", "desc_len"]
feats = [f for f in candidates if f in df and df[f].notna().any()]

p, s = df[df.picked == 1], df[df.picked == 0]
print(f"{len(df)} crossings, {len(p)} leader picks ({len(p) / len(df) * 100:.1f}%)\n")
print(f"{'feature':20} {'picks 25/50/75%':>26} {'skipped 25/50/75%':>26}   AUC   n(picks)")
rows = []
for f in feats:
    a, b = p[f].dropna(), s[f].dropna()
    if len(a) < 5 or len(b) < 5:
        continue
    auc = roc_auc_score(np.r_[np.ones(len(a)), np.zeros(len(b))], np.r_[a, b])
    rows.append((abs(auc - 0.5), f, a, b, auc))
for _, f, a, b, auc in sorted(rows, reverse=True):
    q = lambda x: " ".join(f"{v:7.1f}" for v in x.quantile([0.25, 0.5, 0.75]))
    print(f"{f:20} {q(a):>26} {q(b):>26}  {auc:5.2f}  {len(a):5}")
print("\nSorted by how strongly a feature separates picks (AUC far from 0.5).")

X, y = df[feats].fillna(-1).values, df.picked.values
if y.sum() >= 10:
    tree = DecisionTreeClassifier(max_depth=3, min_samples_leaf=8, class_weight="balanced", random_state=0)
    pred = cross_val_predict(tree, X, y, cv=StratifiedKFold(5, shuffle=True, random_state=0), method="predict_proba")[:, 1]
    print(f"\nDecision tree, cross-validated AUC {roc_auc_score(y, pred):.2f} (0.5 = random, 1.0 = perfect)")
    print(export_text(tree.fit(X, y), feature_names=feats, decimals=1))

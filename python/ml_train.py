"""Train a model that scores tokens at the 45 SOL crossing: "would buying here make money?"

    python/.venv/bin/python python/ml_train.py            # train, evaluate, write data/model.json

Data: every row of data/snapshots.csv (features measured at the crossing, leaders' own trades
excluded) is joined to its recorded price path (data/paths/*.jsonl). On that path we simulate the
slowcook exits (30 SOL stop, 30% trailing stop after a 2x, 12 h max, fees + slippage) and label
the row a win if the trade made money. The model is trained on the older part of the data and
judged only on the newest part, so the numbers show how it would have done on days it never saw.

The model is a small gradient-boosted tree ensemble, exported to JSON so the bot (TypeScript) can
score tokens live without Python (src/ml.ts).
"""
import glob
import json
import sys
from collections import defaultdict

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier
from sklearn.metrics import roc_auc_score

FEE, SLIP = 0.0125, 0.02
STOP, TRAIL_AFTER, TRAIL_PCT, MAX_HOLD_MS = 30.0, 2.0, 0.30, 12 * 3600_000
FILL = -1.0  # value for missing features (same in src/ml.ts)
DELAY_MS, MAX_CHASE = 1500, 1.25  # like the bot: fills land 1.5 s after the signal; skip if price ran > 25%

FEATURES = [
    "age_sec", "age_exact", "mcap", "unique_buyers_seen",
    "trades_5m_x", "buy_sol_5m_x", "sell_sol_5m_x", "traders_5m",
    "trades_15m", "buy_sol_15m", "sell_sol_15m", "traders_15m",
    "trades_60m", "buy_sol_60m", "sell_sol_60m", "traders_60m",
    "max_buy_15m", "avg_buy_15m", "mcap_5m_ago", "mcap_15m_ago", "mcap_30m_ago", "mcap_60m_ago",
    "min_mcap_60m", "min_since_30", "total_buy_sol", "total_sell_sol", "total_trades",
    "holders", "top1_pct", "top10_pct", "holders_over_1pct", "dev_hold_pct",
]


def load_paths():
    """mint -> list of (start_time, [(t, mcap, kind)])"""
    segs = defaultdict(list)
    for f in sorted(glob.glob("data/paths/*.jsonl")):
        for line in open(f):
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if o["k"] == "start":
                segs[o["mint"]].append((o["t"], [(o["t"], o["m"], "p")]))
            elif segs.get(o["mint"]):
                last = segs[o["mint"]][-1][1]
                last.append((o["t"], o.get("m", last[-1][1]), o["k"]))
    return segs


def price_at(evs, t, default):
    """Last recorded price at or before time t."""
    p = default
    for e in evs:
        if e[0] > t:
            break
        p = e[1]
    return p


def simulate(entry_t, signal_m, evs):
    """Return of a slowcook-style trade signalled at the crossing, with real-world latency: the buy
    fills DELAY_MS later at the price then (no trade -> 0.0 if it ran more than MAX_CHASE), and each
    exit fills DELAY_MS after its trigger. None if there is no path after the signal."""
    evs = sorted(evs, key=lambda e: e[0])
    if not any(e[0] > entry_t for e in evs):
        return None
    fill_t = entry_t + DELAY_MS
    entry_m = price_at(evs, fill_t, signal_m)
    if entry_m > signal_m * MAX_CHASE:
        return 0.0  # a real buy would have been cancelled
    after = [e for e in evs if e[0] > fill_t]
    if not after:
        return None
    high = entry_m
    exit_t = None
    for t, m, k in after:
        high = max(high, m)
        if m <= STOP or (high >= entry_m * TRAIL_AFTER and m <= high * (1 - TRAIL_PCT)) or t - fill_t > MAX_HOLD_MS:
            exit_t = t
            break
    exit_m = price_at(evs, exit_t + DELAY_MS, after[-1][1]) if exit_t is not None else after[-1][1]
    return (exit_m / entry_m) * ((1 - FEE) * (1 - SLIP)) ** 2 - 1


def build():
    # current file plus archived ones with the same measurements (columns can differ a little)
    files = sorted(glob.glob("data/archive/snapshots_features_*.csv")) + ["data/snapshots.csv"]
    df = pd.concat([pd.read_csv(f) for f in files if glob.os.path.exists(f)], ignore_index=True)
    df = df.drop_duplicates(subset=["mint", "crossed_at"])
    df = df[df["trades_5m_x"].notna()].copy()  # rows with the full feature set
    df["t"] = (pd.to_datetime(df.crossed_at) - pd.Timestamp("1970-01-01", tz="UTC")) // pd.Timedelta(milliseconds=1)
    segs = load_paths()
    rets = []
    for mint, t, m in zip(df.mint, df.t, df.mcap):
        r = None
        for st, evs in segs.get(mint, []):
            if abs(st - t) <= 10_000:  # the path recorder starts on the same crossing
                r = simulate(t, m, evs)
                break
        rets.append(r)
    df["ret"] = rets
    df = df[df.ret.notna()].sort_values("t")
    df["win"] = (df.ret > 0).astype(int)
    return df


def export(model, feats, threshold, meta):
    trees = []
    for est in model.estimators_[:, 0]:
        tr = est.tree_
        trees.append({
            "feature": tr.feature.tolist(), "threshold": [round(x, 6) for x in tr.threshold.tolist()],
            "left": tr.children_left.tolist(), "right": tr.children_right.tolist(),
            "value": [round(v[0][0], 6) for v in tr.value.tolist()],
        })
    init = float(model.init_.class_prior_[1])
    out = {
        "features": feats, "fill": FILL, "learning_rate": model.learning_rate,
        "init_log_odds": float(np.log(init / (1 - init))), "trees": trees, "threshold": threshold, "meta": meta,
    }
    json.dump(out, open("data/model.json", "w"))


def main():
    df = build()
    feats = [f for f in FEATURES if f in df]
    X, y, r = df[feats].fillna(FILL).values, df.win.values, df.ret.values
    cut = int(len(df) * 0.7)
    print(f"{len(df)} crossings with features and a price path; win rate {y.mean() * 100:.1f}%, "
          f"average return {r.mean() * 100:+.1f}% per trade if you bought all of them")
    print(f"train: {cut} older rows · test: {len(df) - cut} newest rows ({df.crossed_at.iloc[cut]} onward)\n")

    model = GradientBoostingClassifier(n_estimators=150, max_depth=3, learning_rate=0.05, subsample=0.8,
                                       min_samples_leaf=20, random_state=0)
    model.fit(X[:cut], y[:cut])
    p_train, p_test = model.predict_proba(X[:cut])[:, 1], model.predict_proba(X[cut:])[:, 1]
    yt, rt = y[cut:], r[cut:]
    print(f"test AUC {roc_auc_score(yt, p_test):.3f}  (0.5 = no skill)")
    # A few post-migration monsters (+5,000% and more) dominate averages, so also show measures
    # they cannot inflate: win rate, median, profit factor and PnL without the 3 best trades.
    print(f"\n{'selection on the TEST days':36} {'n':>5} {'win%':>5} {'median':>7} {'PF':>5} {'PnL SOL':>8} {'w/o best 3':>10}")
    def line(name, mask):
        n = int(mask.sum())
        if not n:
            return print(f"{name:36} {0:5}")
        rr = np.sort(rt[mask]) * 0.1
        gw, gl = rr[rr > 0].sum(), -rr[rr <= 0].sum()
        print(f"{name:36} {n:5} {yt[mask].mean() * 100:4.0f}% {np.median(rr) * 1000:+6.0f}% {gw / gl if gl else float('inf'):5.2f} "
              f"{rr.sum():+8.2f} {rr[:-3].sum():+10.2f}")
    test = df.iloc[cut:]
    line("buy every crossing", np.ones(len(yt), bool))
    slow = ((test.age_sec >= 1800) & (test.top10_pct <= 20) & (test.max_buy_15m <= 1.5)
            & (test.min_since_30 >= 5) & (test.buy_sol_5m_x <= 7)).values
    line("slowcook rules", slow)
    line("leader's picks", (test.leader_bought == 1).values)
    for q in [0.8, 0.9, 0.95]:
        thr = float(np.quantile(p_train, q))
        line(f"model: top {100 - int(q * 100)}% score (>= {thr:.3f})", p_test >= thr)
    thr = float(np.quantile(p_train, 0.9))

    imp = sorted(zip(model.feature_importances_, feats), reverse=True)[:10]
    print("\nmost useful measurements:", ", ".join(f"{f} {v * 100:.0f}%" for v, f in imp))

    # Refit on everything for live use; keep the top-10% threshold from training scores.
    final = GradientBoostingClassifier(n_estimators=150, max_depth=3, learning_rate=0.05, subsample=0.8,
                                       min_samples_leaf=20, random_state=0).fit(X, y)
    thr_all = float(np.quantile(final.predict_proba(X)[:, 1], 0.9))
    export(final, feats, thr_all, {"rows": len(df), "trained_until": df.crossed_at.iloc[-1], "test_auc": round(roc_auc_score(yt, p_test), 3)})
    print(f"\nwrote data/model.json ({len(final.estimators_)} trees, live threshold {thr_all:.3f} = top 10% of scores)")


if __name__ == "__main__":
    sys.exit(main())

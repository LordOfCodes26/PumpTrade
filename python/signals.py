"""Signal lab: which facts about a pump.fun token, known at the moment, change what its price does
next? A signal that predicts a rise is a buy signal; one that predicts a drop is an avoid / sell signal.

    python/.venv/bin/python python/signals.py              # build decision points, then analyse
    SL_REUSE=1 python/.venv/bin/python python/signals.py   # analyse data/signals_points.csv.gz again
    SL_DAYS=4  last N days of data/trades_raw only (less RAM)

Decision points: every launch (as in sniper.py) at ages 30 s, 1, 2, 5, 10 and 30 min if it traded in the
last 60 s ("age"), and the first trade that takes its market cap past 40, 60, 100 and 200 SOL ("cross"). Signals use only trades up to that moment; "smart" wallets are scored point-in-time with the
smart-money lab's rule (>= 3 closed, PnL >= 2 SOL, win rate >= 50%, <= half flipped in 60 s).

Trades logged twice (the RPC's repeated notifications) are dropped, as in the checker.

Outcome: our buy lands 1.5 s later and fills at the next trade (cancelled if the price ran > 25%), then
the price 1, 5 and 30 min after the fill. "ret" is after fee + slippage on both sides; "move" is the raw
price change (what a holder saves by selling); "dump" = price fell to half within 5 min.

Signals are binned on the older 60% of launches and judged on the newest 40%; a gradient-boosted model
on all signals together shows the best any combination does. Those train-only models (the ones judged
above) go to data/signal_models.json; the checker and the site show the risk model's dump risk
(src/signals.ts):
  buy    predicted 5-min return; threshold = top 1% of the test scores (not used live: no edge)
  risk   chance the price halves within 5 min
"""
import json
import glob
import os
import sys
import time

import numpy as np
import pandas as pd
from pandas.api.types import union_categoricals

sys.path.insert(0, os.path.dirname(__file__))
from lab import CHASE, COST, DELAY  # noqa: E402
from smartmoney import score_wallets  # noqa: E402

DAYS = int(os.environ.get("SL_DAYS", 0))
POINTS = "data/signals_points.csv.gz"
EXPORT = "data/signal_models.json"
BUY_TOP = 0.01
SUPPLY = 1e15  # raw token units
LAUNCH_MCAP = 36.0
WARMUP, TAIL = 6 * 3600_000, 3600_000  # smart scores need history; outcomes need 30 + 30 min
CHECKS = [30, 60, 120, 300, 600, 1800]  # seconds after launch
CROSS = [40, 60, 100, 200]  # market cap in SOL, first time crossed
HORIZONS = [60, 300, 1800]  # seconds after our fill
TRAIN = 0.6
FEATS = ["age_s", "mcap", "ret_60s", "from_peak", "buy_sol_60s", "sell_sol_60s", "net_sol_60s", "trades_60s",
         "buyers_60s", "buy_share_60s", "avg_buy_60s", "trades", "buyers", "volume", "holders", "top10_pct",
         "dev_buy_sol", "dev_hold_pct", "dev_sold_pct", "early_hold_pct", "smart_buyers", "smart_hold_pct",
         "smart_sell_60s"]


# ---------------------------------------------------------------- data
def load():
    files = sorted(glob.glob("data/trades_raw/*.csv*"))
    files = files[-DAYS:] if DAYS else files
    parts = []
    for f in files:
        d = pd.read_csv(f, on_bad_lines="skip", dtype={"mint": "category", "wallet": "category", "side": "category",
                                                       "venue": "category"})
        for c in ("t", "sol", "tokens", "mcap"):
            d[c] = pd.to_numeric(d[c], errors="coerce")
        parts.append(d.dropna(subset=["t", "sol", "tokens", "mcap", "mint", "wallet", "side"]))
        print(f"loaded {f}: {len(parts[-1]):,} trades", flush=True)
    df = pd.DataFrame({"t": np.concatenate([p.t.values for p in parts]).astype(np.int64),
                       "k": union_categoricals([p.mint for p in parts]).codes.astype(np.int32),
                       "w": union_categoricals([p.wallet for p in parts]).codes.astype(np.int32),
                       "side": np.concatenate([p.side.astype(str).values for p in parts]),
                       "sol": np.concatenate([p.sol.values for p in parts]),
                       "tokens": np.concatenate([p.tokens.values for p in parts]),
                       "mcap": np.concatenate([p.mcap.values for p in parts]),
                       "venue": np.concatenate([p.venue.astype(str).values for p in parts])})
    del parts
    df = df.sort_values("t", kind="stable").reset_index(drop=True)
    # until the stream deduplicated by signature, the public RPC's repeated notifications were logged
    # again; drop them like the checker does (RawRepeats): same wallet, token, side, amount within 5 s
    gap = df.groupby(["k", "w", "side", "tokens"], sort=False).t.diff()
    rep = (gap < 5_000).values
    print(f"dropped {rep.sum():,} repeated trades ({100 * rep.mean():.0f}%)", flush=True)
    return df[~rep].reset_index(drop=True)


def build(df):
    t_start = time.time()
    score_wallets(df)
    df["smart"] = (df.s_n >= 3) & (df.s_pnl >= 2) & (df.s_wr >= 0.5) & (df.s_flip <= 0.5)
    print(f"wallets scored in {time.time() - t_start:.0f} s", flush=True)
    order = np.argsort(df.k.values, kind="stable")
    k = df.k.values[order]
    start = np.searchsorted(k, np.arange(k.max() + 2))
    T, M, W = df.t.values[order], df.mcap.values[order], df.w.values[order]
    B, S, Q = (df.side.values == "b")[order], df.sol.values[order], df.tokens.values[order]
    V, SM = df.venue.values[order], df.smart.values[order]
    lo, hi = T.min() + WARMUP, T.max() - TAIL

    rows = []
    for mk in range(len(start) - 1):
        a, b = start[mk], start[mk + 1]
        if b - a < 2 or V[a] != "c" or not B[a] or M[a] > LAUNCH_MCAP or not lo <= T[a] <= hi:
            continue
        t, m, buy, sol, q = T[a:b], M[a:b], B[a:b], S[a:b], Q[a:b]
        smart = SM[a:b]
        _, inv = np.unique(W[a:b], return_inverse=True)
        t0, dev = t[0], inv[0]
        signed = np.where(buy, q, -q)
        early = np.unique(inv[(t - t0 <= 1000) & buy & (inv != dev)])
        times = [("age", t0 + c * 1000) for c in CHECKS]
        for lvl in CROSS:
            x = np.flatnonzero(m >= lvl)
            if len(x) and t[x[0]] - t0 <= 6 * 3600_000:
                times.append((f"cross {lvl}", t[x[0]]))
        for kind, now in times:
            i = np.searchsorted(t, now, side="right")
            if t[i - 1] < now - 60_000:
                continue  # quiet: nobody would look at it
            # our fill
            j = np.searchsorted(t, now + DELAY)
            if j < len(t):
                if m[j] > m[j - 1] * CHASE:
                    continue
                fill, tf = m[j], t[j]
            else:
                fill, tf, j = m[-1], now + DELAY, len(t) - 1
            out = {}
            for h in HORIZONS:
                e = np.searchsorted(t, tf + h * 1000, side="right") - 1
                out[f"move_{h // 60}m"] = m[max(e, j)] / fill - 1
            e5 = max(np.searchsorted(t, tf + 300_000, side="right") - 1, j)
            out["dump"] = m[j:e5 + 1].min() <= 0.5 * fill
            # signals
            g = np.searchsorted(t, now - 60_000)
            w60 = slice(g, i)
            b60, s60 = buy[w60], sol[w60]
            buy_sol, sell_sol = s60[b60].sum(), s60[~b60].sum()
            bal = np.clip(np.bincount(inv[:i], weights=signed[:i], minlength=inv.max() + 1), 0, None)
            hold = bal > 1e9  # >= 0.0001% of supply
            top = np.sort(bal)[-10:]
            smart_w = np.unique(inv[:i][smart[:i] & buy[:i]])
            dev_bought = q[:i][buy[:i] & (inv[:i] == dev)].sum()
            price = m[i - 1]
            rows.append({
                "mint": mk, "t0": t0, "kind": kind, "age_s": (now - t0) / 1000, "mcap": price,
                "ret_60s": price / m[max(g - 1, 0)] - 1,
                "from_peak": price / m[:i].max() - 1,
                "buy_sol_60s": buy_sol, "sell_sol_60s": sell_sol, "net_sol_60s": buy_sol - sell_sol,
                "trades_60s": i - g, "buyers_60s": len(np.unique(inv[w60][b60])),
                "buy_share_60s": buy_sol / (buy_sol + sell_sol) if buy_sol + sell_sol else 0.5,
                "avg_buy_60s": buy_sol / b60.sum() if b60.any() else 0.0,
                "trades": i, "buyers": len(np.unique(inv[:i][buy[:i]])), "volume": sol[:i].sum(),
                "holders": int(hold.sum()), "top10_pct": 100 * top.sum() / SUPPLY,
                "dev_buy_sol": sol[0], "dev_hold_pct": 100 * bal[dev] / SUPPLY,
                "dev_sold_pct": 100 * (1 - bal[dev] / dev_bought) if dev_bought else 0.0,
                "early_hold_pct": 100 * bal[early].sum() / SUPPLY,
                "smart_buyers": len(smart_w), "smart_hold_pct": 100 * bal[smart_w].sum() / SUPPLY,
                "smart_sell_60s": s60[smart[w60] & ~b60].sum(),
                **out})
    p = pd.DataFrame(rows)
    print(f"{len(p):,} decision points from {p.mint.nunique():,} launches in {time.time() - t_start:.0f} s", flush=True)
    return p


# ---------------------------------------------------------------- analysis
def add_returns(p):
    for h in HORIZONS:
        p[f"ret_{h // 60}m"] = (1 + p[f"move_{h // 60}m"]) * COST - 1
    split = p.t0.quantile(TRAIN)
    p["test"] = p.t0 >= split
    return split


def cap(p, col):
    """Clip the top 0.1% (set on train) so a few 100x tokens don't decide the means."""
    return p[col].clip(upper=p.loc[~p.test, col].quantile(0.999))


def line(s, r, base_dump):
    if not len(s):
        return f"{'':>7} {'':>8} {'':>6} {'':>6}"
    return (f"{len(s):>7,} {100 * r[s.index].mean():>+7.1f}% {100 * (r[s.index] > 0).mean():>5.0f}% "
            f"{100 * s.dump.mean():>5.0f}%{'!' if s.dump.mean() > 1.5 * base_dump else ' '}")


def per_signal(p, r):
    tr, te = p[~p.test], p[p.test]
    bd = tr.dump.mean(), te.dump.mean()
    head = f"{'n':>7} {'ret 5m':>8} {'win':>6} {'dump':>6}"
    print(f"\nEach signal in 5 bins (edges from train). ret 5m after costs, capped; ! = dump rate >= 1.5x normal")
    print(f"{'signal':<15} {'bin':<22} {'TRAIN ' + head:<36}  {'TEST ' + head}")
    print(f"{'all':<15} {'':<22} {line(tr, r, bd[0]):<35}  {'':5}{line(te, r, bd[1])}")
    found = []
    for f in FEATS:
        edges = np.unique(tr[f].quantile([0.2, 0.4, 0.6, 0.8]).values)
        b = np.digitize(p[f], edges, right=True)
        for k in range(len(edges) + 1):
            lo = f"{edges[k - 1]:.3g}" if k else "min"
            hi = f"{edges[k]:.3g}" if k < len(edges) else "max"
            s_tr, s_te = tr[b[~p.test] == k], te[b[p.test] == k]
            name = f if k == 0 else ""
            print(f"{name:<15} {'(' + lo + ', ' + hi + ']':<22} {line(s_tr, r, bd[0]):<35}  {'':5}{line(s_te, r, bd[1])}")
            if len(s_tr) >= 300 and len(s_te) >= 200:
                found.append((f, f"({lo}, {hi}]", len(s_te), r[s_tr.index].mean(), r[s_te.index].mean(),
                              s_tr.dump.mean() / bd[0], s_te.dump.mean() / bd[1],
                              s_tr.move_5m.median(), s_te.move_5m.median()))
    return pd.DataFrame(found, columns=["signal", "bin", "n_test", "ret_tr", "ret_te", "dumpx_tr", "dumpx_te",
                                        "move_tr", "move_te"])


def verdict(found, base):
    print("\nBUY signals: bins profitable after costs on train AND test")
    buy = found[(found.ret_tr > 0) & (found.ret_te > 0)].sort_values("ret_te", ascending=False)
    if buy.empty:
        best = found.sort_values("ret_te", ascending=False).head(5)
        print("  none. Best five on test:")
        buy = best
    for _, x in buy.iterrows():
        print(f"  {x.signal:<15} {x.bin:<22} test n {x.n_test:>6,}  ret {100 * x.ret_tr:+.1f}% -> {100 * x.ret_te:+.1f}%")
    print(f"\nAVOID / SELL signals: bins where the price falls more than usual on train AND test "
          f"(normal median move 5m: {100 * base:+.1f}%)")
    bad = found[(found.dumpx_tr >= 1.3) & (found.dumpx_te >= 1.3)].sort_values("dumpx_te", ascending=False)
    if bad.empty:
        print("  none")
    for _, x in bad.iterrows():
        print(f"  {x.signal:<15} {x.bin:<22} test n {x.n_test:>6,}  dump rate x{x.dumpx_tr:.1f} -> x{x.dumpx_te:.1f}"
              f"  median move {100 * x.move_tr:+.0f}% -> {100 * x.move_te:+.0f}%")


def trees(est):
    """HistGradientBoosting trees as arrays (leaf: left = -1; leaf values already include the learning rate)."""
    out = []
    for [t] in est._predictors:
        n = t.nodes
        leaf = n["is_leaf"].astype(bool)
        out.append({"feature": n["feature_idx"].tolist(), "threshold": [float(x) for x in n["num_threshold"]],
                    "left": np.where(leaf, -1, n["left"].astype(np.int64)).tolist(), "right": n["right"].tolist(),
                    "value": [float(x) for x in n["value"]], "nan_left": n["missing_go_to_left"].astype(int).tolist()})
    return {"baseline": float(est._baseline_prediction.ravel()[0]), "trees": out}


def model(p, days_test):
    from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
    tr, te = p[~p.test], p[p.test]
    X, Xt = tr[FEATS].values, te[FEATS].values
    print(f"\nAll signals together (gradient boosting on train, judged on test, {days_test:.1f} test days)")
    buy = None
    for h in HORIZONS:
        col = f"ret_{h // 60}m"
        r = cap(p, col)
        reg = HistGradientBoostingRegressor(max_iter=300, learning_rate=0.05, min_samples_leaf=200, random_state=1)
        reg.fit(X, r[~p.test])
        score = reg.predict(Xt)
        if h == 300:
            buy = (reg, float(np.quantile(score, 1 - BUY_TOP)))
        rt = r[p.test].values
        print(f"\n  buy, {col} (test mean {100 * rt.mean():+.1f}%):")
        print(f"  {'pick':<12} {'trades':>7} {'/day':>6} {'mean':>8} {'median':>8} {'win':>6} {'SOL/day @0.1':>13}")
        for top in (0.2, 0.1, 0.05, 0.01):
            sel = score >= np.quantile(score, 1 - top)
            n = int(sel.sum())
            print(f"  top {100 * top:>4.0f}%    {n:>7,} {n / days_test:>6.0f} {100 * rt[sel].mean():>+7.1f}% "
                  f"{100 * np.median(rt[sel]):>+7.1f}% {100 * (rt[sel] > 0).mean():>5.0f}% "
                  f"{0.1 * rt[sel].sum() / days_test:>+13.2f}")
    clf = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, min_samples_leaf=200, random_state=1)
    clf.fit(X, tr.dump.values)
    pd_ = clf.predict_proba(Xt)[:, 1]
    print(f"\n  avoid / sell: chance of halving within 5 min (test base rate {100 * te.dump.mean():.0f}%)")
    print(f"  {'risk decile':<12} {'points':>7} {'dumped':>7} {'median move 5m':>15}")
    dec = np.minimum((pd.Series(pd_).rank(pct=True).values * 10).astype(int), 9)
    for d in range(10):
        s = dec == d
        print(f"  {d + 1:>2}{' (safest)' if d == 0 else ' (riskiest)' if d == 9 else '':<10} {int(s.sum()):>7,} "
              f"{100 * te.dump.values[s].mean():>6.0f}% {100 * np.median(te.move_5m.values[s]):>+14.0f}%")
    imp = pd.Series(pd_).corr(te.dump.reset_index(drop=True).astype(float))
    print(f"  correlation of predicted risk with real dumps: {imp:.2f}")
    print(f"  {'predicted':<12} {'points':>7} {'dumped':>7}")
    for lo, hi in [(0, 0.1), (0.1, 0.25), (0.25, 0.5), (0.5, 1.01)]:
        s = (pd_ >= lo) & (pd_ < hi)
        print(f"  {f'{lo:.0%}-{min(hi, 1):.0%}':<12} {int(s.sum()):>7,} {100 * te.dump.values[s].mean():>6.0f}%")
    return buy, clf


def export(buy, clf, p):
    reg, thr = buy
    meta = {"trained": pd.Timestamp.now(tz="UTC").strftime("%Y-%m-%d %H:%M"), "points": int((~p.test).sum()),
            "train_until": pd.Timestamp(p.loc[p.test, "t0"].min(), unit="ms").strftime("%Y-%m-%d %H:%M"),
            "buy_top": BUY_TOP, "checks_s": CHECKS, "cross_sol": CROSS, "launch_mcap": LAUNCH_MCAP}
    json.dump({"features": FEATS, "buy": {**trees(reg), "threshold": thr}, "risk": trees(clf), "meta": meta},
              open(EXPORT, "w"))
    print(f"\nwrote {EXPORT} (buy threshold {100 * thr:+.1f}% predicted 5-min return)")


def main():
    if os.environ.get("SL_REUSE"):
        p = pd.read_csv(POINTS)
    else:
        df = load()
        p = build(df)
        del df
        p.to_csv(POINTS, index=False)
        print(f"saved {POINTS}")
    split = add_returns(p)
    days = (p.t0.max() - p.t0.min()) / 86_400_000
    days_test = (p.t0.max() - split) / 86_400_000
    print(f"\n{len(p):,} points, {p.mint.nunique():,} launches over {days:.1f} days; "
          f"test = launches after {pd.Timestamp(split, unit='ms'):%m-%d %H:%M} UTC ({days_test:.1f} days)")
    r = cap(p, "ret_5m")
    print(f"\n{'trigger':<12} {'TRAIN n':>8} {'ret 5m':>8} {'win':>5} {'dump':>5}  {'TEST n':>7} {'ret 5m':>8} {'win':>5} {'dump':>5}")
    for kind, g in p.groupby("kind", sort=False):
        a, b = g[~g.test], g[g.test]
        print(f"{kind:<12} " + "  ".join(f"{len(x):>7,} {100 * r[x.index].mean():>+7.1f}% {100 * (r[x.index] > 0).mean():>4.0f}%"
                                          f" {100 * x.dump.mean():>4.0f}%" for x in (a, b)))
    found = per_signal(p, r)
    verdict(found, p.loc[~p.test, "move_5m"].median())
    buy, clf = model(p, days_test)
    export(buy, clf, p)


if __name__ == "__main__":
    main()

"""Copy filter lab: would a "does this coin look good?" check have improved the REAL copy trades?

    python/.venv/bin/python python/copyfilter.py | tee data/copyfilter_<date>.log

Real trades = the website wallet's on-chain history (data/web/chain/<wallet>.jsonl: SOL in/out per token,
fees included), only tokens that were fully sold. For each one we rebuild what the token looked like just
before our first buy from data/trades_raw (the same features as signals.py, our own wallets left out) and
ask, for each check: P&L of the trades it lets through vs the ones it skips.

The raw log misses part of the trades (see the stream notes), so counts like buyers and holders are low;
the site sees roughly the same partial feed. Dump risk uses the exported model with the smart-wallet
features at 0 (the smart list is not rebuilt here), so it reads a little lower than on the site.
"""
import glob
import json
import os
import sys

import numpy as np
import pandas as pd

WALLETS = json.loads(os.environ.get("CF_WALLETS", '["8S74bd1FQv9MpVQFW7KU7261QRv6RRpzsrEDABwrkKaP"]'))
SUPPLY = 1e15
LAUNCH_MCAP = 36.0
LOOK_MS = 500  # what was known this long before our buy landed


def real_trades():
    pos = {}
    for w in WALLETS:
        for line in open(f"data/web/chain/{w}.jsonl"):
            d = json.loads(line)
            for tr in d.get("trades") or []:
                m = pos.setdefault(tr["mint"], {"buy": 0.0, "sell": 0.0, "bt": 0, "st": 0, "t0": None, "t1": 0})
                if tr["buy"]:
                    m["buy"] += tr["sol"]; m["bt"] += tr["tokens"]
                    m["t0"] = d["t"] if m["t0"] is None else min(m["t0"], d["t"])
                else:
                    m["sell"] += tr["sol"]; m["st"] += tr["tokens"]
                m["t1"] = max(m["t1"], d["t"])
    # the site's own log has the send time in ms (chain block times are whole seconds)
    sent = {}
    for line in open("data/web/trades.jsonl"):
        r = json.loads(line)
        if r["ok"] and r["side"] == "buy":
            sent[r["mint"]] = min(sent.get(r["mint"], r["t"]), r["t"])
    df = pd.DataFrame([{"mint": k, **v} for k, v in pos.items()])
    df = df[df.t0.notna() & (df.st >= df.bt * 0.98)].copy()
    df["t_buy"] = [min(sent.get(m, t), t) for m, t in zip(df.mint, df.t0)]
    df["pnl"] = df.sell - df.buy
    df["pct"] = df.pnl / df.buy * 100
    df["hold_min"] = (df.t1 - df.t0) / 60000
    auto = json.load(open("data/web/auto.json")).get("friend", {}).get("mints", {})
    df["auto"] = df.mint.isin(auto)
    return df.reset_index(drop=True)


def raw_for(mints, t_from):
    keep = set(mints)
    parts = []
    for f in sorted(glob.glob("data/trades_raw/*.csv*")):
        day = os.path.basename(f)[:10]
        if day < pd.to_datetime(t_from - 86400_000, unit="ms").strftime("%Y-%m-%d"):
            continue
        d = pd.read_csv(f, on_bad_lines="skip")
        d = d[d.mint.isin(keep)]
        for c in ("t", "sol", "tokens", "mcap"):
            d[c] = pd.to_numeric(d[c], errors="coerce")
        parts.append(d.dropna(subset=["t", "sol", "tokens", "mcap", "wallet", "side"]))
        print(f"loaded {f}: {len(parts[-1]):,} trades on our tokens", flush=True)
    df = pd.concat(parts).sort_values("t", kind="stable").reset_index(drop=True)
    rep = (df.groupby(["mint", "wallet", "side", "tokens"], sort=False).t.diff() < 5_000).values
    df = df[~rep & ~df.wallet.isin(WALLETS)]
    print(f"{len(df):,} trades after dropping repeats and our own", flush=True)
    return df


def features(g, now):
    """Token state from its trades before `now` (signals.py / src/signals.ts names)."""
    g = g[g.t < now]
    if g.empty:
        return None
    t, m, w = g.t.values, g.mcap.values, g.wallet.values
    buy, sol, q = (g.side.values == "b"), g.sol.values, g.tokens.values
    launched = buy[0] and m[0] <= LAUNCH_MCAP and g.venue.values[0] == "c"
    _, inv = np.unique(w, return_inverse=True)
    signed = np.where(buy, q, -q)
    bal = np.clip(np.bincount(inv, weights=signed, minlength=inv.max() + 1), 0, None)
    w60 = t >= now - 60_000
    b60, s60 = buy & w60, ~buy & w60
    buy_sol, sell_sol = sol[b60].sum(), sol[s60].sum()
    i60 = np.flatnonzero(w60)
    before = m[i60[0] - 1] if len(i60) and i60[0] > 0 else m[0]
    f = {
        "age_s": (now - t[0]) / 1000, "mcap": m[-1], "ret_60s": m[-1] / before - 1, "from_peak": m[-1] / m.max() - 1,
        "buy_sol_60s": buy_sol, "sell_sol_60s": sell_sol, "net_sol_60s": buy_sol - sell_sol, "trades_60s": int(w60.sum()),
        "buyers_60s": len(np.unique(inv[b60])), "buy_share_60s": buy_sol / (buy_sol + sell_sol) if buy_sol + sell_sol else 0.5,
        "avg_buy_60s": buy_sol / b60.sum() if b60.any() else 0.0, "trades": len(t), "buyers": len(np.unique(inv[buy])),
        "volume": sol.sum(), "holders": int((bal > 1e9).sum()), "top10_pct": 100 * np.sort(bal)[-10:].sum() / SUPPLY,
        "top1_pct": 100 * bal.max() / SUPPLY,
        "launched": launched,
        "dev_buy_sol": np.nan, "dev_hold_pct": np.nan, "dev_sold_pct": np.nan, "early_hold_pct": np.nan,
        "bundle_pct": np.nan, "smart_buyers": 0, "smart_hold_pct": 0.0, "smart_sell_60s": 0.0,
    }
    if launched:
        dev = inv[0]
        dev_bought = q[buy & (inv == dev)].sum()
        early_mask = (t - t[0] <= 1000) & buy & (inv != dev)
        early = np.unique(inv[early_mask])
        f.update({"dev_buy_sol": sol[0], "dev_hold_pct": 100 * bal[dev] / SUPPLY,
                  "dev_sold_pct": 100 * (1 - bal[dev] / dev_bought) if dev_bought else 0.0,
                  "early_hold_pct": 100 * bal[early].sum() / SUPPLY, "bundle_pct": 100 * q[early_mask].sum() / SUPPLY})
    return f


def risk_model():
    m = json.load(open("data/signal_models.json"))
    feats, e = m["features"], m["risk"]

    def predict(f):
        if not f["launched"] or f["age_s"] > 6 * 3600:
            return np.nan
        x = [f[k] for k in feats]
        z = e["baseline"]
        for tr in e["trees"]:
            n = 0
            while tr["left"][n] != -1:
                v = x[tr["feature"][n]]
                go_left = v <= tr["threshold"][n] if np.isfinite(v) else tr["nan_left"][n]
                n = tr["left"][n] if go_left else tr["right"][n]
            z += tr["value"][n]
        return 1 / (1 + np.exp(-z))
    return predict


def row(name, d, keep):
    a, b = d[keep], d[~keep]
    def s(x):
        if not len(x):
            return f"{0:>4}  {'':>8} {'':>7} {'':>5}"
        return f"{len(x):>4}  {x.pnl.sum():+8.4f} {x.pnl.sum() / x.buy.sum() * 100:+6.1f}% {(x.pnl > 0).mean() * 100:4.0f}%"
    top = d.nlargest(1, "pnl").mint.iloc[0]
    a2 = a[a.mint != top]
    trim = f"{a2.pnl.sum() / a2.buy.sum() * 100:+6.1f}%" if len(a2) else ""
    print(f"{name:<34} KEEP {s(a)}  (no top win {trim})   SKIP {s(b)}")


def main():
    d = real_trades()
    raw = raw_for(d.mint, d.t_buy.min())
    by = dict(tuple(raw.groupby("mint")))
    risk = risk_model()
    fs = []
    for mint, now in zip(d.mint, d.t_buy):
        f = features(by[mint], now - LOOK_MS) if mint in by else None
        if f:
            f["risk"] = risk(f)
        fs.append(f or {})
    d = pd.concat([d, pd.DataFrame(fs)], axis=1)
    seen = d.mcap.notna()
    print(f"\n{len(d)} closed real trades (fees incl.), {seen.sum()} with raw trades before our buy; "
          f"{d.launched.fillna(False).astype(bool).sum()} with the launch seen (dev / bundle known)")
    d = d[seen].copy()
    print(f"these: {d.pnl.sum():+.4f} SOL on {d.buy.sum():.3f} SOL ({d.pnl.sum() / d.buy.sum() * 100:+.1f}%), win {(d.pnl > 0).mean():.0%}")
    print("\nmedians at our buy:", d[["age_s", "mcap", "buyers", "holders", "top1_pct", "top10_pct", "buyers_60s",
                                     "net_sol_60s", "bundle_pct", "early_hold_pct", "dev_sold_pct", "risk"]].median().round(2).to_dict())
    print("\nwinners vs losers (medians):")
    print(d.groupby(d.pnl > 0)[["age_s", "mcap", "buyers", "holders", "top1_pct", "top10_pct", "buyers_60s", "net_sol_60s",
                                 "buy_share_60s", "bundle_pct", "early_hold_pct", "dev_sold_pct", "risk", "from_peak"]].median().round(2).T.to_string())

    print(f"\n{'check (KEEP = would still buy)':<34}      n       SOL    ROI  win")
    L = d.launched.fillna(False).astype(bool)
    rules = {
        "all": d.pnl == d.pnl,
        "buyers >= 10": d.buyers >= 10,
        "buyers >= 20": d.buyers >= 20,
        "holders >= 10": d.holders >= 10,
        "buyers 60s >= 3": d.buyers_60s >= 3,
        "biggest holder <= 10%": d.top1_pct <= 10,
        "biggest holder <= 20%": d.top1_pct <= 20,
        "top10 <= 35%": d.top10_pct <= 35,
        "top10 <= 50%": d.top10_pct <= 50,
        "net SOL in 60s > 0": d.net_sol_60s > 0,
        "buy share 60s >= 60%": d.buy_share_60s >= 0.6,
        "not off high > 30%": d.from_peak > -0.3,
        "mcap <= 50": d.mcap <= 50,
        "age >= 2 min": d.age_s >= 120,
        "bundle < 20% (or unknown)": ~(L & (d.bundle_pct >= 20)),
        "bundle not holding >5% (or unk.)": ~(L & (d.early_hold_pct > 5)),
        "dev not sold out (or unknown)": ~(L & (d.dev_sold_pct >= 90)),
        "dev buy <= 3 SOL (or unknown)": ~(L & (d.dev_buy_sol > 3)),
        "dump risk < 25% (or unknown)": ~(d.risk >= 0.25),
        "dump risk < 10% (or unknown)": ~(d.risk >= 0.10),
    }
    for k, v in rules.items():
        row(k, d, v.fillna(False).values)
    combo = (rules["biggest holder <= 20%"] & rules["bundle < 20% (or unknown)"] & rules["dev not sold out (or unknown)"]
             & rules["dump risk < 25% (or unknown)"])
    row("checklist: top1<=20,bundle,dev,risk", d, combo.values)
    combo2 = combo & rules["buyers >= 10"] & rules["net SOL in 60s > 0"]
    row("  + buyers>=10, net in > 0", d, combo2.values)

    # stability: does a rule help in both halves?
    half = d.t_buy <= d.t_buy.median()
    print("\nfirst half vs second half ROI of KEEP (SKIP):")
    for k, v in list(rules.items())[1:] + [("checklist", combo)]:
        v = v.fillna(False).values
        out = []
        for h in (half.values, ~half.values):
            a, b = d[h & v], d[h & ~v]
            fa = f"{a.pnl.sum() / a.buy.sum() * 100:+6.1f}%" if len(a) else "   -  "
            fb = f"{b.pnl.sum() / b.buy.sum() * 100:+6.1f}%" if len(b) else "   -  "
            out.append(f"{fa} ({fb}, n={len(a)}/{len(b)})")
        print(f"  {k:<34} {out[0]:<32} {out[1]}")
    d.to_csv(os.environ.get("CF_OUT", "data/copyfilter_points.csv"), index=False)


if __name__ == "__main__":
    main()

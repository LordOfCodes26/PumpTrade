"""Bundle lab: what happens around launch bundles (wallets other than the dev that buy in the first second)?

  1. size: how much supply the bundle takes, how many wallets
  2. bundle result: SOL out + value still held - SOL in, and how fast it sells half
  3. later buyers (first buy after the first second, not the dev): their result per token, split by
     bundle size and by whether the bundle has dumped at check points; this is what the checker's
     "bundle holds X%" and "bundles dumped" warnings should predict
  4. repeat bundlers: bundle wallets seen in earlier bundles (point in time). Wallets that bought in the
     first second of more than BOT_SEEN launches overall are bots that buy everything and are left out.

Results are gross (no fees). Value still held = tokens * last market cap seen in the data.
    python/.venv/bin/python python/bundlelab.py | tee data/bundlelab_<date>.log
"""
import os
import sys
from collections import defaultdict

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
import signals as sl  # noqa: E402

EARLY_MS = 1000
BOT_SEEN = 20
CHECKS = [60, 300]  # seconds after launch: did the bundle dump by then?
TAIL_MS = 2 * 3600_000  # launches in the last 2 h of data have no settled outcome


def pct(x):
    return f"{100 * x:5.1f}%"


def roi(x, trim=0.001):
    """Pooled ROI of positions x (pnl, sin), with and without the top `trim` share of winners."""
    full = x.pnl.sum() / max(x.sin.sum(), 1e-9)
    keep = x[x.pnl <= x.pnl.quantile(1 - trim)] if len(x) >= 1000 else x
    return f"{full:+7.1%} (trim {keep.pnl.sum() / max(keep.sin.sum(), 1e-9):+6.1%})"


def main():
    df = sl.load()
    first = df.groupby("k", sort=False).head(1).set_index("k")
    first = first[(first.venue == "c") & (first.side == "b") & (first.mcap <= sl.LAUNCH_MCAP)
                  & (first.t <= df.t.max() - TAIL_MS)]
    t0 = first.t
    dev = first.w
    d = df[df.k.isin(first.index)].copy()
    d["age"] = d.t.values - t0.reindex(d.k.values).values
    d["dev"] = d.w.values == dev.reindex(d.k.values).values
    d["buy"] = d.side.values == "b"
    last_mcap = d.groupby("k").mcap.last()
    peak = d.groupby("k").mcap.max()
    print(f"\n{len(first):,} launches seen, {len(d):,} trades on them", flush=True)

    # per (token, wallet) flows
    d["tin"] = np.where(d.buy, d.tokens, -d.tokens)
    d["sin"] = np.where(d.buy, d.sol, 0.0)
    d["sout"] = np.where(d.buy, 0.0, d.sol)
    g = d.groupby(["k", "w"], sort=False)
    kw = pd.DataFrame({"held": g.tin.sum().clip(lower=0), "sin": g.sin.sum(), "sout": g.sout.sum(),
                       "first_buy": d[d.buy].groupby(["k", "w"]).age.min(), "dev": g.dev.first()})
    kw = kw.reset_index()
    kw["value"] = kw.held / sl.SUPPLY * last_mcap.reindex(kw.k.values).values
    kw["pnl"] = kw.sout + kw.value - kw.sin
    kw["bundle"] = (kw.first_buy <= EARLY_MS) & ~kw.dev
    kw["later"] = (kw.first_buy > EARLY_MS) & ~kw.dev

    seen = kw[kw.bundle].groupby("w").size()
    bots = set(seen[seen > BOT_SEEN].index)
    kw["bot"] = kw.w.isin(bots)
    print(f"{len(bots):,} bot wallets (first-second buyer in >{BOT_SEEN} launches), "
          f"{kw[kw.bundle & ~kw.bot].w.nunique():,} other bundle wallets")

    # 1. size: supply bought in the first second
    early_buys = d[(d.age <= EARLY_MS) & d.buy & ~d.dev]
    early_buys = early_buys.assign(bot=early_buys.w.isin(bots))
    L = pd.DataFrame(index=first.index)
    L["b_pct"] = early_buys.groupby("k").tokens.sum().reindex(L.index).fillna(0) / sl.SUPPLY * 100
    L["b_pct_nobot"] = early_buys[~early_buys.bot].groupby("k").tokens.sum().reindex(L.index).fillna(0) / sl.SUPPLY * 100
    L["b_wallets"] = early_buys[~early_buys.bot].groupby("k").w.nunique().reindex(L.index).fillna(0)
    L["peak_x"] = peak.reindex(L.index) / first.mcap

    print("\n== 1. bundle size (non-bot first-second buyers) ==")
    print(f"launches with any bundle: {pct((L.b_wallets > 0).mean())}  (with bots counted: {pct((L.b_pct > 0).mean())})")
    q = L[L.b_wallets > 0]
    print(f"when present: wallets median {q.b_wallets.median():.0f}, p90 {q.b_wallets.quantile(.9):.0f}; "
          f"supply median {q.b_pct_nobot.median():.1f}%, p90 {q.b_pct_nobot.quantile(.9):.1f}%")

    # 2. bundle result
    print("\n== 2. bundle wallets' result (gross SOL) ==")
    for name, m in [("non-bot bundle", kw.bundle & ~kw.bot), ("bots", kw.bundle & kw.bot), ("dev", kw.dev)]:
        x = kw[m]
        print(f"{name:15s} positions {len(x):8,}  in {x.sin.sum():9.1f}  pnl {x.pnl.sum():+9.1f}  "
              f"ROI {roi(x)}  win {pct((x.pnl > 0).mean())}")
    # how fast the bundle sells half of what it bought
    bw = kw[kw.bundle & ~kw.bot][["k", "w"]]
    bt = d.merge(bw, on=["k", "w"])
    bought = bt[bt.buy].groupby("k").tokens.sum()
    sells = bt[~bt.buy].sort_values("t")
    sells["cum"] = sells.groupby("k").tokens.cumsum()
    half = sells[sells.cum >= 0.5 * bought.reindex(sells.k.values).values].groupby("k").age.min() / 1000
    hs = half.reindex(bought.index)
    print(f"bundles that sold half within 1 min {pct((hs <= 60).mean())}, 5 min {pct((hs <= 300).mean())}, "
          f"1 h {pct((hs <= 3600).mean())}, never {pct(hs.isna().mean())}; median {hs.median():.0f} s")

    # 3. later buyers by bundle size
    later = kw[kw.later]
    per = later.groupby("k").agg(n=("w", "size"), sin=("sin", "sum"), pnl=("pnl", "sum"),
                                 lose=("pnl", lambda x: (x < 0).mean()))
    L = L.join(per)
    L["roi"] = L.pnl / L.sin
    bins = [-0.01, 0, 5, 10, 20, 100]
    L["size_bin"] = pd.cut(L.b_pct_nobot, bins, labels=["none", "0-5%", "5-10%", "10-20%", ">20%"])
    print("\n== 3. later buyers by bundle size (non-bot, % supply in first second) ==")
    later = later.assign(size_bin=L.size_bin.reindex(later.k.values).values, repeat=0)
    print(f"{'bundle':8s} {'launches':>9s} {'buyers':>9s} {'SOL in':>9s} {'ROI':>25s} {'lose':>7s} {'peak>=3x':>9s}")
    for b, x in L.groupby("size_bin", observed=True):
        y = later[later.size_bin == b]
        print(f"{b:8s} {len(x):9,} {len(y):9,} {y.sin.sum():9.0f} {roi(y):>25s} "
              f"{pct((y.pnl < 0).mean())} {pct((x.peak_x >= 3).mean()):>9s}")

    # dumped by check point: bundle holds < half of what it bought; later buyers who enter after it
    print("\nlater buyers entering after a check point, bundle >= 5% at launch:")
    big = L[L.b_pct_nobot >= 5].index
    for c in CHECKS:
        ms = c * 1000
        e = bt[bt.k.isin(big) & (bt.age <= ms)]
        held = e.groupby("k").tin.sum() / bought.reindex(e.k.unique())
        dumped = set(held[held < 0.5].index)
        lb = later[later.k.isin(big) & (later.first_buy > ms)]
        for name, m in [("dumped", lb.k.isin(dumped)), ("holding", ~lb.k.isin(dumped))]:
            x = lb[m]
            print(f"  at {c:4d} s {name:8s} launches {x.k.nunique():6,}  buyers {len(x):8,}  "
                  f"ROI {roi(x)}  lose {pct((x.pnl < 0).mean())}")

    # 4. repeat bundlers, point in time
    print("\n== 4. repeat bundle wallets (non-bot, seen in an earlier launch's bundle) ==")
    ev = kw[kw.bundle & ~kw.bot][["k", "w"]].assign(t=lambda x: t0.reindex(x.k.values).values).sort_values("t")
    count = defaultdict(int)
    rep = defaultdict(int)
    for k, w in zip(ev.k.values, ev.w.values):
        if count[w]:
            rep[k] += 1
        count[w] += 1
    L["repeat"] = pd.Series(rep).reindex(L.index).fillna(0)
    print(f"bundle wallets in 2+ launches: {sum(v >= 2 for v in count.values()):,} of {len(count):,}")
    has = L[L.b_wallets > 0]
    for name, m in [("no repeat wallet", has.repeat == 0), ("1+ repeat wallet", has.repeat >= 1),
                    ("3+ repeat wallets", has.repeat >= 3)]:
        x = has[m]
        y = later[later.k.isin(x.index)]
        print(f"{name:18s} launches {len(x):6,}  later-buyer ROI {roi(y)}  "
              f"lose {pct((y.pnl < 0).mean())}  peak>=3x {pct((x.peak_x >= 3).mean())}")
    # same, within the same bundle-size bin so size is not the driver
    print("same, by bundle size:")
    for b, x in has.groupby("size_bin", observed=True):
        r = [x[x.repeat == 0], x[x.repeat >= 1]]
        if min(len(r[0]), len(r[1])) < 30:
            continue
        y = [later[later.k.isin(z.index)] for z in r]
        print(f"  {b:7s} no repeat ROI {roi(y[0])} ({len(r[0]):,})   repeat ROI {roi(y[1])} ({len(r[1]):,})")


if __name__ == "__main__":
    main()

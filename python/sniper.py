"""Sniper lab: do wallets that buy in the first seconds of a pump.fun launch make money, does it
persist, and what would we get sniping ourselves?

    python/.venv/bin/python python/sniper.py

Launches: mints whose first logged curve trade has market cap <= 36 SOL (the creator's buy at
create), seen at least 10 min after the log starts and 2 h before it ends. t0 = that first trade.
Times are when our listener received the trade, not slots, so "0-1 s" means "about the same block".

Wallet PnL per token: sells + remaining tokens at the token's last logged price - buys, with the
pump.fun fee on each side. Priority fees and Jito tips are not in the log, so real snipers earn
less than shown. Tokens that graduated to a PumpSwap pool we did not watch keep their migration
price, which flatters holders; "closed" shows how much of the result is realized.

Our own sniping: land at t0 + delay, fill at the next trade (cancel if the price ran > 25%), sell
after a fixed hold or on take-profit / stop, fee + slippage each side as in lab.py.
"""
import glob

import numpy as np
import pandas as pd

FEE, SLIP, CHASE = 0.0125, 0.02, 1.25
COST = ((1 - FEE) * (1 - SLIP)) ** 2
LAUNCH_MCAP = 36.0
EDGE_MS = 10 * 60_000, 2 * 3600_000
BUCKETS = [(0, 1000, "0-1 s"), (1000, 3000, "1-3 s"), (3000, 10_000, "3-10 s"), (10_000, 60_000, "10-60 s"),
           (60_000, 300_000, "1-5 min")]


def load():
    frames = []
    for f in sorted(glob.glob("data/trades_raw/*.csv*")):
        frames.append(pd.read_csv(f, dtype={"t": np.int64, "mint": str, "wallet": str, "side": str, "sol": np.float64,
                                            "tokens": np.float64, "mcap": np.float64, "venue": str},
                                  on_bad_lines="skip"))
        print(f"loaded {f}: {len(frames[-1]):,} trades", flush=True)
    df = pd.concat(frames, ignore_index=True).dropna()
    df["mint"] = df.mint.astype("category")
    df["wallet"] = df.wallet.astype("category")
    df["buy"] = df.side == "b"
    df = df.sort_values(["mint", "t"], kind="stable").reset_index(drop=True)
    return df


def launches(df):
    lo, hi = df.t.min() + EDGE_MS[0], df.t.max() - EDGE_MS[1]
    curve = df[df.venue == "c"]
    first = curve.groupby("mint", observed=True).head(1).set_index("mint")
    ok = (first.mcap <= LAUNCH_MCAP) & first.buy & (first.t >= lo) & (first.t <= hi)
    first = first[ok]
    return pd.DataFrame({"t0": first.t, "creator": first.wallet.astype(str), "dev_sol": first.sol})


def positions(df, L):
    d = df[df.mint.isin(L.index)].copy()
    d["mint"] = d.mint.astype(str)
    d = d.join(L, on="mint")
    d["dt"] = d.t - d.t0
    last = d.groupby("mint").mcap.last()
    d["bsol"] = np.where(d.buy, d.sol, 0.0)
    d["ssol"] = np.where(d.buy, 0.0, d.sol)
    d["btok"] = np.where(d.buy, d.tokens, 0.0)
    d["stok"] = np.where(d.buy, 0.0, d.tokens)
    g = d.groupby(["mint", "wallet"], observed=True)
    p = g.agg(bsol=("bsol", "sum"), ssol=("ssol", "sum"), btok=("btok", "sum"), stok=("stok", "sum"),
              buys=("buy", "sum"), n=("buy", "size"), t0=("t0", "first"), creator=("creator", "first"))
    fb = d[d.buy].groupby(["mint", "wallet"], observed=True).dt.min()
    p = p.join(fb.rename("first_dt"), how="inner").reset_index()
    p["wallet"] = p.wallet.astype(str)
    p = p[(p.wallet != p.creator) & (p.bsol > 0)]
    left = (p.btok - p.stok).clip(lower=0)
    p["val"] = left * p.mint.map(last).values / 1e15
    p["closed"] = left <= 0.05 * p.btok
    p["net"] = (p.ssol + p.val) * (1 - FEE) - p.bsol * (1 + FEE)
    p["real"] = p.ssol * (1 - FEE) - p.bsol * (1 + FEE)
    p["dev_sol"] = p.mint.map(L.dev_sol).values
    return p, d


def summary(p, label):
    n = len(p)
    if not n:
        return f"{label:<14} {0:>8}"
    inv = p.bsol.sum()
    return (f"{label:<14} {n:>8,} {p.bsol.median():>8.3f} {inv:>10.1f} {p.net.sum():>+10.1f} {100 * p.net.sum() / inv:>+7.1f}%"
            f" {100 * (p.net > 0).mean():>5.0f}% {100 * p.closed.mean():>6.0f}% {p.real.sum():>+10.1f}")


HEAD = f"{'':<14} {'positions':>8} {'med buy':>8} {'SOL in':>10} {'net SOL':>10} {'ROI':>8} {'win':>6} {'closed':>7} {'realized':>10}"


def wallets(p):
    w = p.groupby("wallet").agg(n=("net", "size"), inv=("bsol", "sum"), net=("net", "sum"), win=("net", lambda x: (x > 0).mean()))
    w["roi"] = w.net / w.inv
    return w


def persistence(snipes, L):
    mid = L.t0.median()
    a, b = snipes[snipes.t0 < mid], snipes[snipes.t0 >= mid]
    wa, wb = wallets(a), wallets(b)
    print(f"\nPersistence: rank snipers on launches before {pd.to_datetime(mid, unit='ms'):%m-%d %H:%M} UTC, judge after")
    print(f"{'group (first half)':<34} {'wallets':>7} {'2nd-half snipes':>15} {'SOL in':>9} {'net SOL':>9} {'ROI':>8}")
    act = wa[wa.n >= 10]
    groups = [("all snipers", wa.index), ("active (>= 10 snipes)", act.index),
              ("active, profitable", act[act.net > 0].index),
              ("active, ROI > +20%", act[act.roi > 0.2].index),
              ("top 20 by net SOL", act.sort_values("net").tail(20).index),
              ("active, losing", act[act.net <= 0].index)]
    for name, ix in groups:
        s = wb[wb.index.isin(ix)]
        inv = s.inv.sum()
        print(f"{name:<34} {len(ix):>7,} {int(s.n.sum()):>15,} {inv:>9.1f} {s.net.sum():>+9.1f} "
              f"{(100 * s.net.sum() / inv if inv else 0):>+7.1f}%")
    return wa, wb


def our_snipe(d, L):
    """Replay our own buys at t0 + delay through simple exits."""
    by = {m: (g.t.values, g.mcap.values) for m, g in d.groupby("mint")[["t", "mcap"]]}
    res = []
    exits = [("hold 10 s", 10_000, None, None), ("hold 30 s", 30_000, None, None), ("hold 60 s", 60_000, None, None),
             ("hold 5 min", 300_000, None, None), ("TP +50% / SL -25%, 5 min", 300_000, 1.5, 0.75),
             ("TP +100% / SL -30%, 10 min", 600_000, 2.0, 0.7)]
    for delay in (300, 1500):
        for mint, t0, dev in zip(L.index, L.t0.values, L.dev_sol.values):
            ts, ms = by[mint]
            i = np.searchsorted(ts, t0 + delay)
            if i >= len(ts):
                continue  # nobody traded after the launch: we would have bought, value ~ launch price
            m0 = ms[i - 1]  # state when our transaction lands
            fill = ms[i]
            if fill > m0 * CHASE:
                continue
            te = ts[i]
            for name, hold, tp, sl in exits:
                j = np.searchsorted(ts, te + hold, side="right") - 1
                out = ms[j]
                if tp:
                    seg = ms[i + 1:j + 1] / fill
                    hit = np.flatnonzero((seg >= tp) | (seg <= sl))
                    if len(hit):
                        out = ms[i + 1 + hit[0]]
                res.append((delay, name, dev, out / fill * COST - 1))
    r = pd.DataFrame(res, columns=["delay", "exit", "dev", "ret"])
    print("\nOur snipe, 0.1 SOL a launch (fee + 2% slippage each side, no tips):")
    print(f"{'delay':>6} {'exit':<28} {'trades':>7} {'mean':>8} {'median':>8} {'win':>6} {'SOL/day':>9}")
    days = (L.t0.max() - L.t0.min()) / 86_400_000
    for (delay, ex), g in r.groupby(["delay", "exit"], sort=False):
        print(f"{delay:>5}ms {ex:<28} {len(g):>7,} {100 * g.ret.mean():>+7.1f}% {100 * g.ret.median():>+7.1f}%"
              f" {100 * (g.ret > 0).mean():>5.0f}% {0.1 * g.ret.sum() / days:>+9.1f}")
    print("\n  by creator buy, 300 ms, hold 30 s:")
    g = r[(r.delay == 300) & (r.exit == "hold 30 s")]
    for lo, hi in [(0, 0.5), (0.5, 1), (1, 2), (2, 5), (5, 1e9)]:
        s = g[(g.dev >= lo) & (g.dev < hi)]
        if len(s):
            print(f"  dev {lo:>4}-{hi if hi < 1e9 else '':<4} SOL {len(s):>7,} {100 * s.ret.mean():>+7.1f}% win {100 * (s.ret > 0).mean():>3.0f}%")


def main():
    df = load()
    L = launches(df)
    days = (L.t0.max() - L.t0.min()) / 86_400_000
    print(f"\n{len(L):,} launches over {days:.1f} days ({len(L) / days:,.0f}/day)")
    p, d = positions(df, L)
    del df

    print("\nEvery non-creator wallet, by when it first bought:")
    print(HEAD)
    for lo, hi, name in BUCKETS:
        print(summary(p[(p.first_dt >= lo) & (p.first_dt < hi)], name))
    print(summary(p[p.first_dt >= 300_000], "later"))

    snipes = p[p.first_dt < 3000]
    print("\nSnipers (first buy < 3 s) by creator buy:")
    print(HEAD)
    for lo, hi in [(0, 0.5), (0.5, 1), (1, 2), (2, 5), (5, 1e9)]:
        print(summary(snipes[(snipes.dev_sol >= lo) & (snipes.dev_sol < hi)], f"dev {lo}-{hi if hi < 1e9 else ''}"))

    w = wallets(snipes)
    act = w[w.n >= 10]
    print(f"\nSniper wallets: {len(w):,}; with >= 10 snipes: {len(act):,} "
          f"({100 * (act.net > 0).mean():.0f}% profitable, they did {int(act.n.sum()):,} snipes)")
    print("Top 15 by net SOL (>= 10 snipes):")
    print(f"{'wallet':<46} {'snipes':>6} {'SOL in':>8} {'net':>8} {'ROI':>7} {'win':>5}")
    for wal, r in act.sort_values("net", ascending=False).head(15).iterrows():
        print(f"{wal:<46} {int(r.n):>6} {r.inv:>8.1f} {r.net:>+8.2f} {100 * r.roi:>+6.0f}% {100 * r.win:>4.0f}%")
    conc = act.sort_values("net", ascending=False)
    pos = conc[conc.net > 0].net
    print(f"Profit concentration: top 10 wallets hold {100 * pos.head(10).sum() / pos.sum():.0f}% of all sniper profit")

    persistence(snipes, L)
    our_snipe(d, L)


if __name__ == "__main__":
    main()

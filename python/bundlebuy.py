"""Bundle buy lab: can we make money buying launches based on what their bundle does?

    python/.venv/bin/python python/bundlebuy.py | tee data/bundlebuy_<date>.log
    SL_DAYS=4  last N days of data/trades_raw only (less RAM)

Bundle = non-dev wallets buying in the first second of a launch (as bundlelab.py). Wallets that already
bought in the first second of more than BOT_SEEN earlier launches are buy-everything bots and are left
out; this is counted point in time, so the first WARMUP hours only build those counts and are not traded.

Entries (at most one per launch each):
  dumpF_wW  the bundle has sold F of what it bought in the first second (within 30 min of launch);
            we buy W seconds later. Split by bundle size (% supply bought in the first second).
  ageX      every launch still trading at X s old, split by bundle state then: none, small (< 5%),
            big still holding, big dumped (sold half). This is the "skip big bundles" filter test.
Fills as lab.py: our buy lands DELAY after the signal at the next trade, cancelled if the price ran
> 25%; fee + slippage both sides. Exits: take profit, stop loss, max hold; the sell also lands DELAY
after the trigger. The exit is chosen on the older 60% of entries and judged on the newest 40%.

The stream misses part of the trades (see the stream notes), so some dumps are seen late or not at all.
"""
import os
import sys
from collections import defaultdict

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
import signals as sl  # noqa: E402
from lab import CHASE, COST, DELAY  # noqa: E402

EARLY_MS = 1000
BOT_SEEN = 20
WARMUP = 24 * 3600_000
HOLDS = [2, 10, 30, 120]  # minutes
TPS = [1.3, 1.5, 2.0, 3.0, None]
STOPS = [0.2, 0.35, 0.5]
TAIL = (max(HOLDS) + 30) * 60_000
DUMP_FRACS = [0.5, 0.9]
WAITS = [0, 5, 30, 120]  # seconds after the dump
DUMP_WITHIN = 30 * 60_000
AGES = [30, 60, 300]
SIZES = [("any", 0), (">=5%", 5), (">=20%", 20)]
TRAIN = 0.6
EXITS = [(tp, st, h) for tp in TPS for st in STOPS for h in HOLDS]


def ename(e):
    tp, st, h = e
    return f"TP {'none' if tp is None else f'{tp:.1f}x'} stop -{st:.0%} hold {h}m"


def main():
    df = sl.load()
    first = df.groupby("k", sort=False).head(1).set_index("k")
    first = first[(first.venue == "c") & (first.side == "b") & (first.mcap <= sl.LAUNCH_MCAP)
                  & (first.t <= df.t.max() - TAIL)]
    t_start = df.t.min()
    d = df[df.k.isin(first.index)].copy()
    del df
    t0 = first.t
    d["age"] = d.t.values - t0.reindex(d.k.values).values
    d["dev"] = d.w.values == first.w.reindex(d.k.values).values
    d["buy"] = d.side.values == "b"
    d["tin"] = np.where(d.buy, d.tokens, -d.tokens)
    print(f"\n{len(first):,} launches, {len(d):,} trades on them", flush=True)

    # price paths per token
    d = d.sort_values(["k", "t"], kind="stable").reset_index(drop=True)
    ks = d.k.values
    starts = np.searchsorted(ks, first.index.values.astype(ks.dtype).min())  # noqa: F841 (keeps dtype check)
    uk, lo = np.unique(ks, return_index=True)
    hi = np.append(lo[1:], len(ks))
    T, M = d.t.values, d.mcap.values
    span = {k: (a, b) for k, a, b in zip(uk, lo, hi)}

    # bots and bundle wallets, point in time
    early = d[(d.age <= EARLY_MS) & d.buy & ~d.dev]
    by_launch = early.groupby("k").w.unique()
    order = t0.reindex(by_launch.index).sort_values().index
    seen = defaultdict(int)
    bundle_pairs = []
    for k in order:
        for w in by_launch[k]:
            if seen[w] <= BOT_SEEN:
                bundle_pairs.append((k, w))
            seen[w] += 1
    key = (d.k.values.astype(np.int64) << 32) | d.w.values.astype(np.int64)
    bkeys = np.array([(np.int64(k) << 32) | np.int64(w) for k, w in bundle_pairs], dtype=np.int64)
    bt = d[np.isin(key, bkeys)]
    bought = bt[(bt.age <= EARLY_MS) & bt.buy].groupby("k").tokens.sum()
    L = pd.DataFrame(index=first.index)
    L["t0"] = t0
    L["b_pct"] = (bought.reindex(L.index).fillna(0) / sl.SUPPLY * 100)
    cum = bt.groupby("k").tin.cumsum()
    for f in DUMP_FRACS:
        lim = (1 - f) * bought.reindex(bt.k.values).values
        hit = bt[(cum.values <= lim) & (bt.age.values > EARLY_MS)]
        L[f"dump{f}"] = hit.groupby("k").age.min().reindex(L.index)
    L = L[L.t0 >= t_start + WARMUP]
    print(f"{len(L):,} launches after the {WARMUP // 3600_000} h warm-up; with a bundle {(L.b_pct > 0).mean():.1%}, "
          f">=5% {(L.b_pct >= 5).mean():.1%}, >=20% {(L.b_pct >= 20).mean():.1%}", flush=True)
    for f in DUMP_FRACS:
        x = L[L.b_pct >= 5][f"dump{f}"] / 1000
        print(f"  big bundles that sold {f:.0%} within 1 min {(x <= 60).mean():.0%}, 30 min {(x <= 1800).mean():.0%}, "
              f"median {x.median():.0f} s")

    # ---------------------------------------------------------------- trading
    def fill(a, b, t):
        i = a + np.searchsorted(T[a:b], t, side="left")
        if i < b and T[i] - t <= 30_000:
            return M[i]
        j = a + np.searchsorted(T[a:b], t, side="right") - 1
        return M[max(j, a)]

    def trade(k, ts):
        """Returns per-exit returns, 'cancel', or None (no data)."""
        a, b = span[k]
        j = a + np.searchsorted(T[a:b], ts, side="right") - 1
        if j < a or ts - T[j] > 60_000:
            return None  # not trading at the signal
        sm = M[j]
        ft = ts + DELAY
        em = fill(a, b, ft)
        if em > sm * CHASE:
            return "cancel"
        s = a + np.searchsorted(T[a:b], ft, side="right")
        e = a + np.searchsorted(T[a:b], ft + max(HOLDS) * 60_000, side="right")
        t, m = T[s:e], M[s:e]
        n = len(t)

        def first_idx(cond):
            return int(np.argmax(cond)) if cond.any() else n

        stop_i = {st: first_idx(m <= em * (1 - st)) for st in STOPS}
        tp_i = {tp: first_idx(m >= em * tp) for tp in TPS if tp}
        tp_i[None] = n
        out = np.empty(len(EXITS))
        for x, (tp, st, h) in enumerate(EXITS):
            i = min(stop_i[st], tp_i[tp])
            cut = ft + h * 60_000
            if i < n and t[i] <= cut:
                xm = fill(a, b, t[i] + DELAY)
            else:
                xm = fill(a, b, cut + DELAY)
            out[x] = xm / em * COST - 1
        return out

    def run(name, sig):
        """sig: Series launch -> signal time (ms)."""
        rows, ts, cancels = [], [], 0
        for k, tsig in sig.dropna().items():
            r = trade(k, int(tsig))
            if r is None:
                continue
            if isinstance(r, str):
                cancels += 1
                continue
            rows.append(r)
            ts.append(tsig)
        if len(rows) < 50:
            print(f"{name:28s} n={len(rows):5d}  too few")
            return
        R = np.array(rows)[np.argsort(ts, kind="stable")]
        cut = int(len(R) * TRAIN)
        tr, te = R[:cut], R[cut:]
        best = int(np.argmax(tr.mean(0)))
        y = np.sort(te[:, best])
        trim = y[: max(1, int(len(y) * 0.995))].mean()
        hind = te.mean(0).max()
        print(f"{name:28s} n={len(R):5d} cxl={cancels:4d}  train {tr[:, best].mean():+6.1%}  "
              f"TEST {y.mean():+6.1%} (trim {trim:+6.1%}) win {(y > 0).mean():4.0%}  "
              f"best-test-exit {hind:+6.1%}  [{ename(EXITS[best])}]", flush=True)

    print("\n== buy after the bundle dumps ==")
    for f in DUMP_FRACS:
        for lab_, lo_ in SIZES:
            base = L[(L.b_pct > lo_) if lo_ == 0 else (L.b_pct >= lo_)]
            base = base[base[f"dump{f}"] <= DUMP_WITHIN]
            for w in WAITS:
                run(f"dump{f:.0%} {lab_:5s} wait {w:3d}s", base.t0 + base[f"dump{f}"] + w * 1000)

    print("\n== buy at a fixed age, by bundle state then (skip filter test) ==")
    for x in AGES:
        ms = x * 1000
        dumped = L["dump0.5"] <= ms
        groups = [("all", L.b_pct >= 0), ("no bundle", L.b_pct == 0), ("small <5%", (L.b_pct > 0) & (L.b_pct < 5)),
                  ("big holding", (L.b_pct >= 5) & ~dumped), ("big dumped", (L.b_pct >= 5) & dumped),
                  ("skip big holding", ~((L.b_pct >= 5) & ~dumped))]
        for g, m in groups:
            run(f"age {x:3d}s {g}", L[m].t0 + ms)


if __name__ == "__main__":
    main()

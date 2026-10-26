"""Smart-money lab: score wallets from the raw trade log using only what was known at each moment,
then replay "k good wallets buy the same token" entries through buy-side and sell-side exits, with
the same fills as lab.py (1.5 s latency, next-trade fill, cancel if the price ran > 25%, fee +
slippage each side). Exits are chosen on the older data and judged on the newest.

    python/.venv/bin/python python/smartmoney.py            # full search
    python/.venv/bin/python python/smartmoney.py --quick    # smaller grid
    SM_WARMUP_H=6  hours of history before the first signal counts (default 6)

Wallet score (as of each trade): closed positions on distinct tokens (bought and sold back to
<= 5% of what was bought, buys seen in the log), realized PnL over them, win rate, and the share
closed within 60 s ("flip": snipers and bots).

Diagnostics:
  buys    forward return after buys, by the buyer's score
  sells   forward return after a wallet dumps >= 50% of its bag, by the seller's score: do good
          wallets sell before the drop?
Exits:
  stop / trail       as in lab.py
  mirror             sell the same share of our position as the trigger wallets sell of theirs
  first              sell everything when the first trigger wallet has sold >= 50% of its bag
  smart              sell everything when any qualified wallet sells >= 0.3 SOL of the token
  pressure X         sell everything when net selling over the last 60 s reaches X SOL
"""
import collections
import glob
import itertools
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
from lab import CHASE, COST, DELAY, HORIZON, SIZE, fmt, stats  # noqa: E402

WARMUP = float(os.environ.get("SM_WARMUP_H", 6)) * 3600_000
CLOSED_AT = 0.05  # a position is closed when <= 5% of the bought tokens are left
FLIP_SEC = 60
PRESSURE_MS = 60_000


# ---------------------------------------------------------------- data
def load_trades(days=None):
    files = sorted(glob.glob("data/trades_raw/*.csv*"))[-days:] if days else sorted(glob.glob("data/trades_raw/*.csv*"))
    if not files:
        sys.exit("no data/trades_raw/*.csv files: enable RECORD_RAW_TRADES and let the bot run")
    frames = [pd.read_csv(f, on_bad_lines="skip", dtype={"side": "category", "venue": "category"}) for f in files]
    df = pd.concat(frames, ignore_index=True)
    for c in ("t", "sol", "tokens", "mcap"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df = df.dropna(subset=["t", "sol", "tokens", "mcap"]).sort_values("t", kind="stable").reset_index(drop=True)
    df["w"], wallets = pd.factorize(df.wallet)
    df["k"], mints = pd.factorize(df.mint)
    print(f"{len(df):,} trades, {len(wallets):,} wallets, {len(mints):,} tokens, "
          f"{pd.Timestamp(df.t.iloc[0], unit='ms')} .. {pd.Timestamp(df.t.iloc[-1], unit='ms')} UTC")
    return df


def score_wallets(df):
    """One pass in time order. Per trade: the wallet's stats before it, and for sells the share of
    its bag sold (nan when its buys were not seen)."""
    n_w = int(df.w.max()) + 1
    pnl, ncl, nwin, nflip = [0.0] * n_w, [0] * n_w, [0] * n_w, [0] * n_w
    pos = {}  # (wallet, mint) -> [held, bought, cost, proceeds, first_t, ok]
    N = len(df)
    o_pnl, o_n, o_wr, o_flip, o_share = (np.empty(N) for _ in range(5))
    T, W, K, B, S, Q = (df.t.tolist(), df.w.tolist(), df.k.tolist(), (df.side == "b").tolist(),
                        df.sol.tolist(), df.tokens.tolist())
    for i in range(N):
        w = W[i]
        n = ncl[w]
        o_pnl[i], o_n[i] = pnl[w], n
        o_wr[i] = nwin[w] / n if n else np.nan
        o_flip[i] = nflip[w] / n if n else np.nan
        o_share[i] = np.nan
        key = (w, K[i])
        p = pos.get(key)
        if B[i]:
            if p is None:
                pos[key] = [Q[i], Q[i], S[i], 0.0, T[i], True]
            else:
                p[0] += Q[i]
                p[1] += Q[i]
                p[2] += S[i]
            continue
        if p is None:
            continue  # bought before the log started
        if Q[i] > p[0] * 1.02:
            p[5] = False  # holds more than we saw it buy
        o_share[i] = min(Q[i] / p[0], 1.0) if p[0] > 0 else 1.0
        p[0] = max(p[0] - Q[i], 0.0)
        p[3] += S[i]
        if p[0] <= p[1] * CLOSED_AT:
            if p[5]:
                r = p[3] - p[2]
                pnl[w] += r
                ncl[w] += 1
                nwin[w] += r > 0
                nflip[w] += (T[i] - p[4]) < FLIP_SEC * 1000
            del pos[key]
    df["s_pnl"], df["s_n"], df["s_wr"], df["s_flip"], df["share"] = o_pnl, o_n, o_wr, o_flip, o_share
    return pnl, ncl, nwin, nflip  # final stats per wallet code


class Mints:
    """Per-token trade arrays (the frame is sorted by time, so each token's rows stay in order)."""

    def __init__(self, df):
        order = np.argsort(df.k.values, kind="stable")
        self.row = order  # position in df of each sorted row
        k = df.k.values[order]
        self.start = np.searchsorted(k, np.arange(k.max() + 2))
        self.t = df.t.values[order].astype(np.int64)
        self.m = df.mcap.values[order]
        self.buy = (df.side == "b").values[order]
        self.sol = df.sol.values[order]
        self.w = df.w.values[order]
        self.q = df.tokens.values[order]
        self.share = df.share.values[order]
        self.good = np.zeros(len(df), bool)  # set per entry config: seller qualifies
        self.flow = np.cumsum(np.where(self.buy, self.sol, -self.sol))
        self.lag = np.empty(len(df), np.int64)  # index of the last trade >= 60 s earlier (same token)
        for kk in range(len(self.start) - 1):
            a, b = self.start[kk], self.start[kk + 1]
            self.lag[a:b] = a + np.searchsorted(self.t[a:b], self.t[a:b] - PRESSURE_MS, side="right") - 1
        self.pos = np.empty(len(df), np.int64)
        self.pos[order] = np.arange(len(df))

    def span(self, k):
        return self.start[k], self.start[k + 1]

    def fill(self, k, t):
        """Next trade at or after t (within 30 s), else the last one before."""
        a, b = self.span(k)
        i = a + np.searchsorted(self.t[a:b], t, side="left")
        if i < b and self.t[i] - t <= 30_000:
            return float(self.m[i])
        return float(self.m[max(i - 1, a)])


# ---------------------------------------------------------------- diagnostics
def forward(df, mi, rows, minutes):
    """Return from each row's price to the token's last price minutes later (nan past the data end)."""
    out = np.full(len(rows), np.nan)
    end = df.t.values[-1]
    for j, r in enumerate(rows):
        t1 = df.t.values[r] + minutes * 60_000
        if t1 > end:
            continue
        k = df.k.values[r]
        a, b = mi.span(k)
        i = a + np.searchsorted(mi.t[a:b], t1, side="right") - 1
        out[j] = mi.m[i] / df.mcap.values[r] - 1
    return out


def describe(label, x):
    x = x[~np.isnan(x)]
    if len(x) < 20:
        return f"   {label:34} n={len(x):6}  (too few)"
    return (f"   {label:34} n={len(x):6}  median {np.median(x) * 100:+6.1f}%  mean {np.mean(x) * 100:+7.1f}%  "
            f"up {np.mean(x > 0) * 100:3.0f}%  <-30% {np.mean(x < -0.3) * 100:3.0f}%")


def diagnostics(df, mi, rng):
    curve = (df.venue == "c").values
    late = df.t.values >= df.t.values[0] + WARMUP
    buys = (df.side == "b").values & curve & late & (df.sol.values >= 0.1)
    known = df.s_n.values >= 3
    groups = {
        "buyer unknown (< 3 closed)": buys & ~known,
        "buyer known, PnL < 0": buys & known & (df.s_pnl.values < 0),
        "buyer PnL 0-2 SOL": buys & known & (df.s_pnl.values >= 0) & (df.s_pnl.values < 2),
        "buyer PnL >= 2 SOL": buys & known & (df.s_pnl.values >= 2),
        "buyer PnL >= 2, win >= 50%, flip <= 50%": buys & known & (df.s_pnl.values >= 2)
        & (df.s_wr.values >= 0.5) & (df.s_flip.values <= 0.5),
    }
    for minutes in (10, 60):
        print(f"\nBUYS (>= 0.1 SOL, curve): token return over the next {minutes} min")
        for label, mask in groups.items():
            rows = np.nonzero(mask)[0]
            if len(rows) > 20000:
                rows = rng.choice(rows, 20000, replace=False)
            print(describe(label, forward(df, mi, rows, minutes)))

    dump = (df.side == "s").values & late & (df.share.values >= 0.5) & (df.sol.values >= 0.2)
    sgroups = {
        "any trade (baseline)": late & curve,
        "dump by unknown wallet": dump & ~known,
        "dump by wallet with PnL < 0": dump & known & (df.s_pnl.values < 0),
        "dump by wallet with PnL >= 2 SOL": dump & known & (df.s_pnl.values >= 2),
        "dump by PnL >= 2, win >= 50%": dump & known & (df.s_pnl.values >= 2) & (df.s_wr.values >= 0.5),
    }
    for minutes in (5, 30):
        print(f"\nSELLS (sold >= 50% of its bag, >= 0.2 SOL): token return over the next {minutes} min")
        for label, mask in sgroups.items():
            rows = np.nonzero(mask)[0]
            if len(rows) > 20000:
                rows = rng.choice(rows, 20000, replace=False)
            print(describe(label, forward(df, mi, rows, minutes)))


# ---------------------------------------------------------------- entries
def qualified(df, e):
    return ((df.s_n.values >= e["n"]) & (df.s_pnl.values >= e["pnl"])
            & (np.nan_to_num(df.s_wr.values, nan=0) >= e["wr"]) & (np.nan_to_num(df.s_flip.values, nan=1) <= e["flip"]))


def signals(df, good, e):
    """First moment k distinct qualified wallets have bought >= 0.1 SOL of a curve token within the window."""
    t0 = df.t.values[0] + WARMUP
    mask = good & (df.side == "b").values & (df.venue == "c").values & (df.sol.values >= 0.1) \
        & (df.mcap.values <= e["mcap"]) & (df.t.values >= t0)
    recent = collections.defaultdict(collections.deque)  # mint -> (t, wallet)
    done, out = set(), []
    for r in np.nonzero(mask)[0]:
        k = df.k.values[r]
        if k in done:
            continue
        t, q = df.t.values[r], recent[k]
        q.append((t, df.w.values[r]))
        while q and q[0][0] < t - e["win"] * 60_000:
            q.popleft()
        ws = {w for _, w in q}
        if len(ws) >= e["k"]:
            out.append((r, ws))
            done.add(k)
    return out


def prepare(df, mi, sig):
    r, ws = sig
    k, ts, sm = df.k.values[r], df.t.values[r], df.mcap.values[r]
    ft = ts + DELAY
    em = mi.fill(k, ft)
    if em > sm * CHASE:
        return "cancel"
    a, b = mi.span(k)
    lo = a + np.searchsorted(mi.t[a:b], ft, side="left")
    hi = a + np.searchsorted(mi.t[a:b], ft + HORIZON, side="right")
    if hi <= lo:
        return None
    # trigger wallets' bags at the signal, then their sells (share of that bag) after it
    i_sig = mi.pos[r]
    bag, sells = {}, []
    for w in ws:
        sel = (mi.w[a:i_sig + 1] == w)
        bag[w] = mi.q[a:i_sig + 1][sel & mi.buy[a:i_sig + 1]].sum() - mi.q[a:i_sig + 1][sel & ~mi.buy[a:i_sig + 1]].sum()
    after = np.arange(i_sig + 1, hi)
    for i in after[np.isin(mi.w[after], list(ws)) & ~mi.buy[after]]:
        w = mi.w[i]
        if bag[w] > 0:
            sells.append((int(mi.t[i]), w, min(mi.q[i] / bag[w], 1.0)))
    return {"t": ts, "k": k, "ft": ft, "em": em, "lo": lo, "hi": hi, "n": len(ws), "sells": sells,
            "cmax": np.maximum.accumulate(np.maximum(mi.m[lo:hi], em))}


# ---------------------------------------------------------------- exits
def exit_return(mi, p, x):
    lo, hi, em = p["lo"], p["hi"], p["em"]
    m, t = mi.m[lo:hi], mi.t[lo:hi]
    cond = m <= em * (1 - x["stop"])
    if x["trail"]:
        cond |= (p["cmax"] >= em * x["trail"][0]) & (m <= p["cmax"] * (1 - x["trail"][1]))
    if x["pressure"]:
        net = mi.flow[lo:hi] - mi.flow[mi.lag[lo:hi]]
        cond |= -net >= x["pressure"]
    if x["follow"] == "smart":
        cond |= mi.good[lo:hi] & ~mi.buy[lo:hi] & (mi.sol[lo:hi] >= 0.3)
    partial = []  # (time, share of our position)
    if x["follow"] == "first":
        sold = collections.defaultdict(float)
        for ts, w, sh in p["sells"]:
            sold[w] += sh
            if sold[w] >= 0.5:
                partial.append((max(ts, p["ft"]), 1.0))
                break
    elif x["follow"] == "mirror":
        sold = collections.defaultdict(float)
        for ts, w, sh in p["sells"]:
            f = min(sh, 1.0 - sold[w])
            sold[w] += f
            if f > 0:
                partial.append((max(ts, p["ft"]), f / p["n"]))
    idx = int(np.argmax(cond)) if cond.any() else -1
    t_full = t[idx] if idx >= 0 else np.iinfo(np.int64).max
    left, got = 1.0, 0.0
    for ts, f in partial:
        if ts >= t_full or left <= 1e-9:
            break
        f = min(f, left)
        got += f * mi.fill(p["k"], ts + DELAY)
        left -= f
    if left > 1e-9:
        got += left * (mi.fill(p["k"], t_full + DELAY) if idx >= 0 else float(m[-1]))
    return got / em * COST - 1


def exit_label(x):
    s = f"stop -{x['stop'] * 100:.0f}%"
    if x["trail"]:
        s += f" trail {x['trail'][0]}x/{x['trail'][1] * 100:.0f}%"
    if x["follow"]:
        s += f" {x['follow']}"
    if x["pressure"]:
        s += f" press {x['pressure']}"
    return s


# ---------------------------------------------------------------- search
def main():
    quick = "--quick" in sys.argv
    df = load_trades()
    score_wallets(df)
    mi = Mints(df)
    diagnostics(df, mi, np.random.default_rng(0))

    entries = [dict(zip(("n", "pnl", "wr", "flip", "k", "win", "mcap"), v)) for v in itertools.product(
        (3, 8), (0.5, 2), (0, 0.5), (1, 0.5), (1, 2, 3), (5,), (100, 400))]
    exits = [dict(zip(("stop", "trail", "follow", "pressure"), v)) for v in itertools.product(
        (0.2, 0.35), (None, (1.5, 0.25), (2, 0.3)), (None, "mirror", "first", "smart"), (0, 2, 5))]
    if quick:
        entries = [e for e in entries if e["n"] == 3 and e["wr"] == 0.5 and e["flip"] == 0.5]
        exits = [x for x in exits if x["stop"] == 0.35 and x["trail"] != (1.5, 0.25)]
    baseline = dict(stop=0.35, trail=(2, 0.3), follow=None, pressure=0)
    print(f"\n{len(entries)} entry x {len(exits)} exit combinations; signals start after "
          f"{WARMUP / 3600_000:.0f} h of history")

    results = []
    for e in entries:
        good = qualified(df, e)
        sigs = signals(df, good, e)
        preps = [prepare(df, mi, s) for s in sigs]
        cancelled = sum(1 for p in preps if p == "cancel")
        preps = [p for p in preps if isinstance(p, dict)]
        if len(preps) < 30:
            continue
        mi.good[:] = good[mi.row]
        split = np.quantile([p["t"] for p in preps], 0.6)
        train = [p for p in preps if p["t"] < split]
        test = [p for p in preps if p["t"] >= split]
        best = max(((x, stats([exit_return(mi, p, x) for p in train])) for x in exits),
                   key=lambda r: r[1]["pnl_x3"])
        results.append((e, len(sigs), cancelled, train, test, best, good))

    if not results:
        print("too few signals for any entry; let the raw trade log grow")
        return
    results.sort(key=lambda r: r[5][1]["pnl_x3"], reverse=True)
    print("\nTOP ENTRIES (exit chosen on train, judged on test)")
    for e, n, c, train, test, (x, st), good in results[:10]:
        mi.good[:] = good[mi.row]
        te = [exit_return(mi, p, x) for p in test]
        days = collections.defaultdict(float)
        for p, r in zip(test, te):
            days[pd.Timestamp(p["t"], unit="ms").strftime("%m-%d")] += r * SIZE
        span_h = (max(p["t"] for p in train + test) - min(p["t"] for p in train + test)) / 3_600_000
        print(f"\n{e}  {n} signals (~{n / max(span_h, 1):.1f}/h), {c} cancelled\n"
              f"   {exit_label(x):40} train: {fmt(st)}\n   {'':40} TEST:  {fmt(stats(te))}  "
              f"days {dict((d, round(v, 2)) for d, v in sorted(days.items()))}")

    # selling side: every exit on the best entry's test trades
    e, _, _, train, test, _, good = results[0]
    mi.good[:] = good[mi.row]
    print(f"\nEXITS on the best entry's test trades ({len(test)}), all {len(exits)} rules, best 15 + baseline:")
    rows = sorted(((exit_label(x), stats([exit_return(mi, p, x) for p in test])) for x in exits),
                  key=lambda r: r[1]["pnl_x3"], reverse=True)
    for label, st in rows[:15]:
        print(f"   {label:40} {fmt(st)}")
    print(f"   {'baseline: ' + exit_label(baseline):40} {fmt(stats([exit_return(mi, p, baseline) for p in test]))}")


if __name__ == "__main__":
    main()

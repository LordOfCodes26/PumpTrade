"""Strategy lab: replay recorded price paths through many entry x exit combinations, with the same
realistic fills as the bot (1.5 s latency, cancel if the price ran > 25%, fee + slippage each side),
choose on the older data and judge on the newest data.

    python/.venv/bin/python python/lab.py            # full search
    python/.venv/bin/python python/lab.py --quick    # smaller exit grid

Entries ("families"):
  cross_all       every 45 SOL crossing
  cross_slow      45 SOL crossing + current slowcook rules
  cross_slow_lo   45 SOL crossing + looser slowcook rules
  leader          the copied wallet's buys (entry <= 60 SOL, >= 0.2 SOL)
  migration       right after a tracked token migrates to PumpSwap
Exits: stop at -X% from entry, trailing stop (start after entry*X, sell Y% below the high),
optional time stop (after T min, exit unless the high reached +G%), 12 h max hold.
"""
import glob
import itertools
import json
import sys
from collections import defaultdict

import numpy as np
import pandas as pd

import os
FEE, SLIP, CHASE, HORIZON = 0.0125, 0.02, 1.25, 12 * 3600_000
DELAY = int(os.environ.get("LAB_DELAY_MS", 1500))  # signal -> our transaction lands
SIZE = 0.1
LEADER = "jmemehQbZXX7QqNE7Eyi81MdTZw6cEAT6TU4Kinwtru"
COST = ((1 - FEE) * (1 - SLIP)) ** 2


# ---------------------------------------------------------------- data
def load_paths():
    segs = defaultdict(list)  # mint -> [dict(start, t[], m[], grad, lb[])]
    for f in sorted(glob.glob("data/paths/*.jsonl")):
        for line in open(f):
            try:
                o = json.loads(line)
            except ValueError:
                continue
            k = o["k"]
            if k == "start":
                segs[o["mint"]].append({"start": o["t"], "t": [o["t"]], "m": [o["m"]], "grad": None, "lb": []})
                continue
            if not segs.get(o["mint"]):
                continue
            s = segs[o["mint"]][-1]
            if k == "grad":
                s["grad"] = o["t"]
                continue
            s["t"].append(o["t"])
            s["m"].append(o["m"])
            if k == "lb" and o.get("w") == LEADER:
                s["lb"].append((o["t"], o["m"], o.get("sol", 0)))
    for ss in segs.values():
        for s in ss:
            order = np.argsort(s["t"], kind="stable")
            s["t"] = np.asarray(s["t"], dtype=np.int64)[order]
            s["m"] = np.asarray(s["m"], dtype=np.float64)[order]
    return segs


def load_snapshots():
    files = sorted(glob.glob("data/archive/snapshots_features_*.csv")) + ["data/snapshots.csv"]
    frames = []
    for f in files:
        # files written during the 2026-10-18 reboot contain a few corrupted lines: skip them
        frames.append(pd.read_csv(f, engine="python", on_bad_lines="skip", encoding_errors="replace"))
    df = pd.concat(frames, ignore_index=True).drop_duplicates(subset=["mint", "crossed_at"])
    df = df[df["trades_5m_x"].notna()].copy()
    when = pd.to_datetime(df.crossed_at, errors="coerce", utc=True)
    for c in ["mcap", "age_sec", "top10_pct", "max_buy_15m", "min_since_30", "buy_sol_5m_x", "ml_score"]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    bad = when.isna() | df.mcap.isna()
    if bad.any():
        print(f"(skipped {int(bad.sum())} malformed snapshot rows)")
    df, when = df[~bad].copy(), when[~bad]
    df["t"] = (when - pd.Timestamp("1970-01-01", tz="UTC")) // pd.Timedelta(milliseconds=1)
    return df


def find_seg(segs, mint, t):
    for s in segs.get(mint, []):
        if abs(s["start"] - t) <= 10_000 or (s["start"] <= t <= s["t"][-1]):
            return s
    return None


# ---------------------------------------------------------------- signals
def signals(segs, snaps):
    fam = defaultdict(list)  # family -> list of (t, signal_mcap, seg)
    slow = ((snaps.age_sec >= 1800) & (snaps.top10_pct <= 20) & (snaps.max_buy_15m <= 1.5)
            & (snaps.min_since_30 >= 5) & (snaps.buy_sol_5m_x <= 7))
    slow_lo = ((snaps.age_sec >= 600) & (snaps.top10_pct <= 20) & (snaps.max_buy_15m <= 2)
               & (snaps.min_since_30 >= 2) & (snaps.buy_sol_5m_x <= 7))
    strict = ((snaps.age_sec >= 3600) & (snaps.top10_pct <= 15) & (snaps.max_buy_15m <= 1.0)
              & (snaps.min_since_30 >= 10) & (snaps.buy_sol_5m_x <= 5))
    # ml scores: only rows scored by the model retrained with latency labels (live from 2026-10-18 07:36 UTC+2),
    # i.e. tokens it never saw in training
    ml_live = snaps.t >= int(pd.Timestamp("2026-10-18 05:36", tz="UTC").timestamp() * 1000)
    sc = snaps.ml_score.where(ml_live)
    q95, q98 = sc.quantile(0.95), sc.quantile(0.98)
    ml5, ml2 = (sc >= q95).fillna(False), (sc >= q98).fillna(False)
    print(f"ml score cut-offs: top 5% >= {q95:.3f}, top 2% >= {q98:.3f} ({int(ml_live.sum())} scored crossings)")
    for (_, r), a, b, c, d, e in zip(snaps.iterrows(), slow.values, slow_lo.values, strict.values, ml5.values, ml2.values):
        s = find_seg(segs, r.mint, r.t)
        if s is None:
            continue
        fam["cross_all"].append((r.t, r.mcap, s))
        if a:
            fam["cross_slow"].append((r.t, r.mcap, s))
        if b:
            fam["cross_slow_lo"].append((r.t, r.mcap, s))
        if c:
            fam["cross_slow_strict"].append((r.t, r.mcap, s))
        if d:
            fam["ml_top5"].append((r.t, r.mcap, s))
        if e:
            fam["ml_top2"].append((r.t, r.mcap, s))
    for ss in segs.values():
        for s in ss:
            seen = set()
            for t, m, sol in s["lb"]:
                if sol >= 0.2 and m <= 60 and "x" not in seen:  # first qualifying buy per token
                    fam["leader"].append((t, m, s))
                    seen.add("x")
            if s["grad"]:
                i = np.searchsorted(s["t"], s["grad"], side="right") - 1
                fam["migration"].append((s["grad"], float(s["m"][max(i, 0)]), s))
    return fam


# ---------------------------------------------------------------- simulation
def price_at(s, t):
    i = np.searchsorted(s["t"], t, side="right") - 1
    return float(s["m"][i]) if i >= 0 else float(s["m"][0])


def fill_price(s, t):
    """Price a transaction landing at time t gets: the next recorded trade at or after t (within 30 s),
    else the last known price. Using only the last price before t lets a gap hide a jump: right after
    migration the first PumpSwap trade can arrive seconds later at many times the curve price."""
    i = np.searchsorted(s["t"], t, side="left")
    if i < len(s["t"]) and s["t"][i] - t <= 30_000:
        return float(s["m"][i])
    return price_at(s, t)


def prepare(sig):
    """Fill the entry; return arrays after the fill, or None if cancelled / no data."""
    t0, sm, s = sig
    ft = t0 + DELAY
    em = fill_price(s, ft)
    if em > sm * CHASE:
        return "cancel"
    lo, hi = np.searchsorted(s["t"], ft, side="right"), np.searchsorted(s["t"], ft + HORIZON, side="right")
    if hi <= lo:
        return None
    t, m = s["t"][lo:hi], s["m"][lo:hi]
    return {"ft": ft, "em": em, "t": t, "m": m, "cmax": np.maximum.accumulate(np.maximum(m, em)), "seg": s}


def exit_return(p, stop, trail_x, trail_p, ts_min, ts_gain):
    em, t, m, cmax = p["em"], p["t"], p["m"], p["cmax"]
    cond = m <= em * (1 - stop)
    if trail_x:
        cond |= (cmax >= em * trail_x) & (m <= cmax * (1 - trail_p))
    if ts_min:
        cond |= ((t - p["ft"]) > ts_min * 60_000) & (cmax < em * (1 + ts_gain))
    idx = np.argmax(cond) if cond.any() else -1
    xm = fill_price(p["seg"], t[idx] + DELAY) if idx >= 0 else float(m[-1])
    return xm / em * COST - 1


def stats(rets):
    r = np.sort(np.asarray(rets)) * SIZE
    if not len(r):
        return dict(n=0, win=0, pf=0, pnl=0, pnl_x3=0, med=0)
    gw, gl = r[r > 0].sum(), -r[r <= 0].sum()
    return dict(n=len(r), win=(r > 0).mean() * 100, pf=gw / gl if gl else float("inf"), pnl=r.sum(),
                pnl_x3=r[:-3].sum() if len(r) > 3 else 0.0, med=np.median(r) / SIZE * 100)


def fmt(st):
    pf = "inf" if st["pf"] == float("inf") else f"{st['pf']:.2f}"
    return f"n={st['n']:4} win={st['win']:3.0f}% PF={pf:>5} pnl={st['pnl']:+7.2f} w/o3={st['pnl_x3']:+7.2f} med={st['med']:+5.0f}%"


# ---------------------------------------------------------------- search
def main():
    quick = "--quick" in sys.argv
    segs = load_paths()
    snaps = load_snapshots()
    fam = signals(segs, snaps)
    stops = [0.15, 0.2, 0.25, 0.36] if not quick else [0.2, 0.36]
    trails = [(1.5, 0.2), (1.5, 0.3), (2, 0.2), (2, 0.3), (2, 0.4), (3, 0.3), (3, 0.4)] if not quick else [(2, 0.3)]
    tstops = [(0, 0), (30, 0.1), (60, 0.2), (120, 0.3)] if not quick else [(0, 0), (60, 0.2)]
    grid = list(itertools.product(stops, trails, tstops))
    baseline = (0.36, (2, 0.3), (0, 0))  # ~ what the bot runs now (30 SOL stop from ~47 entry)
    all_t = sorted(t for v in fam.values() for t, _, _ in v)
    split = all_t[int(len(all_t) * 0.65)]
    print(f"split: train before {pd.Timestamp(split, unit='ms')} UTC, test after; {len(grid)} exit combinations\n")

    for name, sigs in fam.items():
        preps = [(sig[0], prepare(sig)) for sig in sigs]
        cancelled = sum(1 for _, p in preps if p == "cancel")
        preps = [(t, p) for t, p in preps if isinstance(p, dict)]
        train = [p for t, p in preps if t < split]
        test = [p for t, p in preps if t >= split]
        span_h = (max(t for t, _, _ in sigs) - min(t for t, _, _ in sigs)) / 3_600_000 if sigs else 0
        print(f"=== {name}: {len(sigs)} signals (~{len(sigs) / max(span_h, 1):.1f}/hour), {cancelled} cancelled (price ran away), train {len(train)} / test {len(test)}")
        if len(train) < 20 or len(test) < 10:
            print("   too few signals\n")
            continue
        res = []
        for stop, (tx, tp), (tm, tg) in grid:
            st = stats([exit_return(p, stop, tx, tp, tm, tg) for p in train])
            res.append(((stop, tx, tp, tm, tg), st))
        res.sort(key=lambda x: x[1]["pnl_x3"], reverse=True)
        b = baseline
        bt = stats([exit_return(p, b[0], b[1][0], b[1][1], b[2][0], b[2][1]) for p in test])
        print(f"   current exits     test: {fmt(bt)}")
        for (stop, tx, tp, tm, tg), st in res[:5]:
            te = stats([exit_return(p, stop, tx, tp, tm, tg) for p in test])
            label = f"stop -{stop*100:.0f}% trail {tx}x/{tp*100:.0f}%" + (f" time {tm}m<+{tg*100:.0f}%" if tm else "")
            print(f"   {label:34} train: {fmt(st)}\n   {'':34} TEST:  {fmt(te)}")
        print()


if __name__ == "__main__":
    main()

"""Dev-history lab: does the track record of a token's creator (and of the team behind it) predict
what the token does next? Same decision points, fills, costs and train/test split as signals.py, plus
these signals, all point-in-time (only earlier launches whose first hour is over count):

  dev_*   the creator wallet's earlier launches
  team_*  earlier launches linked to this one through a shared wallet: the creator, or a wallet that
          bought in the first second (bundles). Creators who switch wallets often reuse their bundle
          wallets. Wallets that bought early in more than TEAM_MAX_SEEN earlier launches are snipers
          (they buy everything) and do not link.

Outcome of an earlier launch: its peak market cap in the first hour (as a multiple of its launch
market cap), whether it reached 100 SOL, and how fast its creator first sold. -1 = no history.

    python/.venv/bin/python python/devlab.py      # writes data/devlab_<date>.log via tee
Nothing is exported: data/signal_models.json (the live dump-risk model) is left alone.
"""
import os
import sys
from collections import defaultdict

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
import signals as sl  # noqa: E402

HOUR = 3600_000
EARLY_MS = 1000
TEAM_MAX_SEEN = 20
HIT = 100.0  # SOL
DEV_FEATS = ["dev_prev", "dev_known", "dev_peak_med", "dev_peak_max", "dev_hit100", "dev_sell_med_s", "dev_gap_s",
             "team_known", "team_peak_med", "team_hit100", "team_sell_med_s"]


def launches(df):
    """One row per launch we saw (first trade a curve buy at launch market cap): creator, early buyers, outcome."""
    first = df.groupby("k", sort=False).head(1).set_index("k")
    first = first[(first.venue == "c") & (first.side == "b") & (first.mcap <= sl.LAUNCH_MCAP)]
    t0 = pd.Series(first.t.values, index=first.index)
    dev = pd.Series(first.w.values, index=first.index)
    d = df[df.k.isin(first.index)]
    age = d.t.values - t0.reindex(d.k.values).values
    in_hour = age <= HOUR
    peak = d[in_hour].groupby("k").mcap.max()
    is_dev = d.w.values == dev.reindex(d.k.values).values
    sells = d[in_hour & is_dev & (d.side.values == "s")]
    dev_sell = (sells.groupby("k").t.min() - t0).reindex(first.index) / 1000
    early = d[(age <= EARLY_MS) & (d.side.values == "b") & ~is_dev].groupby("k").w.unique()
    L = pd.DataFrame({"t0": t0, "dev": dev, "peak_x": peak.reindex(first.index) / first.mcap,
                      "hit": peak.reindex(first.index) >= HIT, "sell_s": dev_sell.fillna(3600.0)})
    L["early"] = early.reindex(first.index)
    L["early"] = L.early.apply(lambda x: x if isinstance(x, np.ndarray) else np.empty(0, np.int32))
    return L.sort_values("t0")


def history(L):
    """Point-in-time dev and team history for every launch."""
    by_key = defaultdict(list)  # wallet -> earlier launch positions linked to it (as creator or early buyer)
    dev_launches = defaultdict(list)
    seen_early = defaultdict(int)  # wallet -> earlier launches it bought in the first second
    t0, dev, early = L.t0.values, L.dev.values, L.early.values
    px, hit, sell = L.peak_x.values, L.hit.values, L.sell_s.values
    rows = []
    for i in range(len(L)):
        now = t0[i]
        mine = dev_launches[dev[i]]
        done = [j for j in mine if t0[j] + HOUR <= now]
        keys = [dev[i]] + [w for w in early[i] if seen_early[w] < TEAM_MAX_SEEN]
        team = set()
        for w in keys:
            team.update(j for j in by_key[w] if t0[j] + HOUR <= now)
        team = sorted(team)
        r = {"dev_prev": len(mine), "dev_known": len(done), "team_known": len(team),
             "dev_gap_s": (now - t0[mine[-1]]) / 1000 if mine else -1.0}
        for pre, js in (("dev", done), ("team", team)):
            if js:
                r[f"{pre}_peak_med"] = float(np.median(px[js]))
                r[f"{pre}_hit100"] = float(hit[js].mean())
                r[f"{pre}_sell_med_s"] = float(np.median(sell[js]))
            else:
                r[f"{pre}_peak_med"] = r[f"{pre}_hit100"] = r[f"{pre}_sell_med_s"] = -1.0
        r["dev_peak_max"] = float(px[done].max()) if done else -1.0
        rows.append(r)
        # register this launch for later ones
        dev_launches[dev[i]].append(i)
        by_key[dev[i]].append(i)
        for w in early[i]:
            if seen_early[w] < TEAM_MAX_SEEN:
                by_key[w].append(i)
            seen_early[w] += 1
    return pd.DataFrame(rows, index=L.index)


def table(p):
    """Plain question first: do tokens from creators / teams with a good record do better?"""
    def grp(x):
        if x.dev_prev == 0 and x.team_known == 0:
            return "new creator, no team link"
        if x.dev_prev == 0:
            return "new creator, linked team"
        if x.dev_known == 0:
            return "repeat creator, no outcome yet"
        if x.dev_hit100 > 0:
            return "creator had a 100 SOL token"
        if x.dev_peak_med >= 1.5:
            return "creator's tokens rose (med 1.5x+)"
        return "creator's tokens flopped"
    p["group"] = p.apply(grp, axis=1)
    print("\nDecision points at 30 s and 60 s after launch, by creator record (ret after costs, capped)")
    r5, r30 = sl.cap(p, "ret_5m"), sl.cap(p, "ret_30m")
    first = p.kind.isin(["age"]) & (p.age_s <= 60)
    print(f"{'group':<36} {'part':<5} {'n':>7} {'ret 5m':>8} {'ret 30m':>8} {'win 30m':>8} {'dump':>6} {'reach 2x 30m':>13}")
    for g, s in p[first].groupby("group"):
        for part, x in (("train", s[~s.test]), ("TEST", s[s.test])):
            print(f"{g:<36} {part:<5} {len(x):>7,} {100 * r5[x.index].mean():>+7.1f}% {100 * r30[x.index].mean():>+7.1f}% "
                  f"{100 * (r30[x.index] > 0).mean():>7.0f}% {100 * x.dump.mean():>5.0f}% {100 * (x.move_30m >= 1).mean():>12.1f}%")


def main():
    df = sl.load()
    L = launches(df)
    H = history(L)
    print(f"{len(L):,} launches; creator launched before: {(H.dev_prev > 0).mean():.0%}; "
          f"outcome known for an earlier one: {(H.dev_known > 0).mean():.0%}; "
          f"team history (incl. creator): {(H.team_known > 0).mean():.0%}; "
          f"team but not creator: {((H.team_known > 0) & (H.dev_known == 0)).mean():.0%}", flush=True)
    p = sl.build(df)
    del df
    p = p.join(H, on="mint")  # p.mint is the mint code k
    p[DEV_FEATS] = p[DEV_FEATS].fillna(-1.0)
    split = sl.add_returns(p)
    days_test = (p.t0.max() - split) / 86_400_000
    print(f"{len(p):,} points; test = launches after {pd.Timestamp(split, unit='ms'):%m-%d %H:%M} UTC ({days_test:.1f} days)")
    table(p)
    base = sl.FEATS
    sl.FEATS = DEV_FEATS
    found = sl.per_signal(p, sl.cap(p, "ret_5m"))
    sl.verdict(found, p.loc[~p.test, "move_5m"].median())
    print("\n================ model WITHOUT dev history (as live) ================")
    sl.FEATS = base
    sl.model(p, days_test)
    print("\n================ model WITH dev history ================")
    sl.FEATS = base + DEV_FEATS
    sl.model(p, days_test)


if __name__ == "__main__":
    main()

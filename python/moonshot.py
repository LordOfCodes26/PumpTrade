"""Moonshot lab (2026-11-10): can a filter at launch find enough 10x-100x tokens to pay for all the
losers ("lottery" buying)? Per launched token: features 60 s / 180 s after launch, outcome over the
next 24 h, and returns for take-profit at 3/10/20/50/100x, hold, a -50% stop, and a 3x/10x/30x ladder,
3.5% cost each way. One-variable filters are chosen on the first two thirds of days and scored on
the last third.

Run from the repo root: python python/moonshot.py  (extraction is cached in data/moonshot.pkl)

Result 10-21..11-10: 20x happens for ~1 in 1700 tokens; buying all loses 9-12%/trade with every exit.
Filters that raise the 20x rate 5-9x (mcap, SOL bought, buyers) pick busy tokens that dump hardest:
-30% to -55%/trade. No filter pays.
"""
import glob, os, sys, numpy as np, pandas as pd
CACHE = "data/moonshot.pkl"
fs = sorted(glob.glob("data/trades_raw/2026-1*.csv*"))
def load(f):
    d = pd.read_csv(f, dtype={"t": "str", "mint": "str", "wallet": "str", "side": "category", "venue": "category"},
                    usecols=["t", "mint", "wallet", "side", "sol", "mcap", "venue"], on_bad_lines="skip")
    d = d[d.t.str.len() == 13]; d["t"] = d.t.astype("int64"); return d[d.mcap > 0]
TS = [60, 180]
FEE = 0.035  # per side: fee + slippage
def sim(x, tp, sl):
    # take profit at tp x entry, stop at sl x entry (0 = none), else last price within 24 h
    i_tp = np.argmax(x >= tp) if (x >= tp).any() else len(x)
    i_sl = np.argmax(x <= sl) if sl and (x <= sl).any() else len(x)
    out = tp if i_tp < i_sl else (x[i_sl] if i_sl < len(x) else x[-1])
    return float(out * (1 - FEE) / (1 + FEE) - 1)
def ladder(x, sl):
    # sell 1/3 at 3x, 1/3 at 10x, last 1/3 at 30x; stop on whatever is left
    parts, left, tps = 0.0, 1.0, [3, 10, 30]
    i_sl = np.argmax(x <= sl) if sl and (x <= sl).any() else len(x)
    for tp in tps:
        i = np.argmax(x >= tp) if (x >= tp).any() else len(x)
        if i < i_sl and i < len(x): parts += tp / 3; left -= 1 / 3
    exitp = x[i_sl] if i_sl < len(x) else x[-1]
    return float((parts + left * exitp) * (1 - FEE) / (1 + FEE) - 1)
TPS = (3, 10, 20, 50, 100, 1e9); SLS = (0, 0.5)
def extract():
    rows = []
    prev = load(fs[0])
    for i in range(len(fs)):
        nxt = load(fs[i + 1]) if i + 1 < len(fs) else None
        D = pd.concat([prev, nxt]) if nxt is not None else prev
        first = prev.sort_values("t").groupby("mint").first()
        launched = first[(first.mcap < 33) & (first.venue == "c")].index
        D = D[D.mint.isin(launched)].sort_values(["mint", "t"], kind="stable")
        for m, g in D.groupby("mint", sort=False):
            t = g.t.values; mc = g.mcap.values; sd = (g.side.values == "b"); sol = g.sol.values; w = g.wallet.values
            t0 = t[0]; dev = w[0]; devbuy = sol[0] if sd[0] else 0
            for T in TS:
                k = np.searchsorted(t, t0 + T * 1000, side="right")
                if k < 2 or k >= len(t): continue
                e = mc[k - 1]
                ft = t[k:]; hz = np.searchsorted(ft, t0 + T * 1000 + 86400_000); fut = mc[k:][:hz]
                if not len(fut): continue
                x = fut / e
                b = sd[:k]; bs = sol[:k]
                early = (t[:k] <= t0 + 2000) & b
                byw = pd.Series(bs[b]).groupby(w[:k][b]).sum() if b.any() else pd.Series(dtype=float)
                r = dict(mint=m, T=T, t0=t0, day=pd.Timestamp(t0, unit="ms").strftime("%m-%d"),
                         hour=pd.Timestamp(t0, unit="ms").hour,
                         mc=e, mc_max_sofar=mc[:k].max(), buys=int(b.sum()), sells=int((~b).sum()),
                         buyers=len(set(w[:k][b])), sellers=len(set(w[:k][~b])),
                         buy_sol=float(bs[b].sum()), sell_sol=float(bs[~b].sum()),
                         devbuy=float(devbuy), dev_sold=bool(((w[:k] == dev) & ~b).any()),
                         bundle_sol=float(bs[early].sum() - devbuy),
                         top_share=float(byw.max() / byw.sum()) if len(byw) else np.nan,
                         small_frac=float((bs[b] < 0.05).mean()) if b.any() else np.nan,
                         max_x=float(x.max()), end_x=float(x[-1]), min_x=float(x.min()),
                         graduated=bool((g.venue.values[k:] == "a").any()))
                for tp in TPS:
                    for sl in SLS:
                        r[f"r_tp{tp:g}_sl{int(sl*100)}"] = sim(x, tp, sl)
                for sl in SLS: r[f"r_ladder_sl{int(sl*100)}"] = ladder(x, sl)
                rows.append(r)
        print(fs[i], len(launched), len(rows), flush=True)
        prev = nxt
    r = pd.DataFrame(rows); r.to_pickle(CACHE); print("done", len(r))
    return r
r = pd.read_pickle(CACHE) if os.path.exists(CACHE) else extract()
r["bundle_share"] = r.bundle_sol / (r.buy_sol + 1e-9)
r["net_sol"] = r.buy_sol - r.sell_sol
r["sell_ratio"] = r.sells / (r.buys + 1)
r["mc_vs_max"] = r.mc / r.mc_max_sofar
days = sorted(r.day.unique()); split = days[len(days) * 2 // 3]
r["test"] = r.day >= split
print("days", days[0], "..", days[-1], "| test from", split)
RET = ["r_tp3_sl0", "r_tp10_sl0", "r_tp20_sl0", "r_tp50_sl0", "r_tp100_sl0", "r_tp1e+09_sl0",
       "r_tp20_sl50", "r_tp1e+09_sl50", "r_ladder_sl0", "r_ladder_sl50"]
def summ(d):
    return dict(n=len(d), **{f"hit{k}": (d.max_x >= k).mean() * 100 for k in (10, 20, 50, 100)},
                **{c.replace("r_", "").replace("1e+09", "hold"): d[c].mean() * 100 for c in RET})
pd.set_option("display.width", 250); pd.set_option("display.max_columns", 30)
for T in (60, 180):
    d = r[r["T"] == T]
    print(f"\n=== entry {T}s after launch: all tokens ===")
    print(pd.DataFrame([summ(d), summ(d[~d.test]), summ(d[d.test])], index=["all", "train", "test"]).round(2))
    # one-variable filters: thresholds at quantiles
    feats = ["mc", "buyers", "buys", "buy_sol", "net_sol", "devbuy", "bundle_share", "top_share", "small_frac",
             "sell_ratio", "mc_vs_max", "sellers"]
    out = []
    tr = d[~d.test]; base20 = (tr.max_x >= 20).mean()
    for f in feats:
        for q in (0.2, 0.4, 0.6, 0.8, 0.9, 0.95):
            th = tr[f].quantile(q)
            for side in (">", "<="):
                m = (tr[f] > th) if side == ">" else (tr[f] <= th)
                if m.mean() < 0.03: continue
                rate = (tr[m].max_x >= 20).mean()
                keep = (tr[m].max_x >= 20).sum() / max((tr.max_x >= 20).sum(), 1)
                out.append(dict(f=f, side=side, th=th, pass_pct=m.mean() * 100, moon_keep_pct=keep * 100,
                                lift=rate / base20, hold_ret=tr[m]["r_tp1e+09_sl0"].mean() * 100,
                                ladder=tr[m]["r_ladder_sl0"].mean() * 100))
    o = pd.DataFrame(out).sort_values("lift", ascending=False)
    print(f"\n-- best single filters on TRAIN days by 20x-rate lift (base 20x rate {base20*100:.2f}%) --")
    print(o.head(15).round(3).to_string(index=False))
    # score top filters on test
    te = d[d.test]; tb = (te.max_x >= 20).mean()
    print(f"\n-- same filters on TEST days (base 20x rate {tb*100:.2f}%) --")
    res = []
    for _, x in o.head(15).iterrows():
        m = (te[x.f] > x.th) if x.side == ">" else (te[x.f] <= x.th)
        s = te[m]
        res.append(dict(f=x.f, side=x.side, th=round(x.th, 3), n=len(s), pass_pct=m.mean() * 100,
                        moon_keep_pct=(s.max_x >= 20).sum() / max((te.max_x >= 20).sum(), 1) * 100,
                        hit20=(s.max_x >= 20).mean() * 100, lift=(s.max_x >= 20).mean() / tb,
                        **{c.replace("r_", "").replace("1e+09", "hold"): s[c].mean() * 100 for c in
                           ["r_tp20_sl0", "r_tp50_sl0", "r_tp1e+09_sl0", "r_ladder_sl0", "r_tp3_sl0"]}))
    print(pd.DataFrame(res).round(2).to_string(index=False))

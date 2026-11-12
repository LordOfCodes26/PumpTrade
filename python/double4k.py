"""Double-from-4k dip lab (2026-11-12): once a pump.fun token's price doubles from the price it had at a
~$4k market cap, buy the first time it falls 20% (also 10/30/40%, and 0 = buy at the doubling) below its ATH (SOL ~$83 -> 48 SOL mcap, trigger at 96 SOL). Also tested: doubling from the
launch price (first trade mcap x2). Entry at the trigger trade, and 2 s later (realistic fill).
Exits: take profit 1.3/1.5/2/3/5x or hold, stop none/-30%/-50%, time limit 30 min/2 h/24 h; 3.5% cost
each way. Exit rules are picked on the first two thirds of days and scored on the last third.

Run from the repo root: python python/double4k.py  (extraction is cached in data/double4k.pkl)
NOTE: drop rows whose doubling happened <3 s after launch (trig_age = age_s - wait_s): creator bundles buy
the whole curve in the launch block (28 -> 410 SOL in ms); those fake a +450%/trade result.

Result 10-21..11-12 (doubling >=3 s after launch, 2 s fill delay): 20% dip from ATH loses -8% to -30%/trade
with every exit (best: 3x TP, 30 min limit, -8% on 11-05..11-12, 24% wins); 19 of 23 days negative.
Every dip (0-40%), both references (4k / launch) and every exit lose with a 2 s fill; no exit positive on
both halves. Filling at the exact dip print looks ~10 points better, but that price is gone 2 s later.
"""
import glob, os, numpy as np, pandas as pd
CACHE = "data/double4k.pkl"
fs = sorted(glob.glob("data/trades_raw/2026-1*.csv*"))
FEE = 0.035
REF_SOL = 48.0   # ~$4k at SOL $83
DIPS = (0, 0.1, 0.2, 0.3, 0.4)
TPS = (1.3, 1.5, 2, 3, 5, 1e9); SLS = (0, 0.7, 0.5); LIMS = (1800, 7200, 86400)
def load(f):
    d = pd.read_csv(f, dtype={"t": "str", "mint": "str", "wallet": "str", "side": "category", "venue": "category"},
                    usecols=["t", "mint", "wallet", "side", "sol", "mcap", "venue"], on_bad_lines="skip")
    d = d[d.t.str.len() == 13]; d["t"] = d.t.astype("int64"); return d[d.mcap > 0]
def sim(x, ft, tp, sl):
    i_tp = np.argmax(x >= tp) if (x >= tp).any() else len(x)
    i_sl = np.argmax(x <= sl) if sl and (x <= sl).any() else len(x)
    out = tp if i_tp < i_sl else (x[i_sl] if i_sl < len(x) else x[-1])
    return float(out * (1 - FEE) / (1 + FEE) - 1)
def extract():
    rows = []; prev = load(fs[0])
    for i in range(len(fs)):
        nxt = load(fs[i + 1]) if i + 1 < len(fs) else None
        D = pd.concat([prev, nxt]) if nxt is not None else prev
        first = prev.sort_values("t").groupby("mint").first()
        launched = first[(first.mcap < 33) & (first.venue == "c")].index
        D = D[D.mint.isin(launched)].sort_values(["mint", "t"], kind="stable")
        for m, g in D.groupby("mint", sort=False):
            t = g.t.values; mc = g.mcap.values; sd = g.side.values == "b"; sol = g.sol.values; w = g.wallet.values
            t0 = t[0]
            for kind, ref in (("4k", REF_SOL), ("launch", mc[0])):
                above = np.nonzero(mc >= ref)[0]
                if not len(above): continue
                ir = above[0]
                hit = np.nonzero(mc[ir:] >= 2 * ref)[0]
                if not len(hit): continue
                k0 = ir + hit[0]
                ath = np.maximum.accumulate(mc)
                for dip in DIPS:
                  if dip == 0: k = k0
                  else:
                    dd = np.nonzero(mc[k0:] <= (1 - dip) * ath[k0:])[0]
                    if not len(dd): continue
                    k = k0 + dd[0]
                  for delay in (0, 2000):
                    ke = k if delay == 0 else np.searchsorted(t, t[k] + delay, side="left")
                    if ke >= len(t) - 1: continue
                    e = mc[ke]; te = t[ke]
                    fut_t = t[ke + 1:]; fut = mc[ke + 1:]
                    hz = np.searchsorted(fut_t, te + 86400_000); fut_t = fut_t[:hz]; fut = fut[:hz]
                    if not len(fut): continue
                    x = fut / e
                    b = sd[:k + 1]; bs = sol[:k + 1]
                    byw = pd.Series(bs[b]).groupby(w[:k + 1][b]).sum() if b.any() else pd.Series(dtype=float)
                    r = dict(mint=m, kind=kind, dip=dip, delay=delay, ath_x=ath[k] / ref, wait_s=(t[k] - t[k0]) / 1000, day=pd.Timestamp(t0, unit="ms").strftime("%m-%d"),
                             ref=ref, entry_mc=e, slip=e / mc[k], age_s=(t[k] - t0) / 1000, rise_s=(t[k] - t[ir]) / 1000,
                             buyers=len(set(w[:k + 1][b])), buy_sol=float(bs[b].sum()), sell_sol=float(bs[~b].sum()),
                             top_share=float(byw.max() / byw.sum()) if len(byw) else np.nan,
                             max_x=float(x.max()), min_x=float(x.min()), end_x=float(x[-1]))
                    for lim in LIMS:
                        n = np.searchsorted(fut_t, te + lim * 1000, side="right")
                        xl = x[:max(n, 1)]
                        for tp in TPS:
                            for sl in SLS:
                                r[f"tp{tp:g}_sl{int(sl*100)}_L{lim}"] = sim(xl, None, tp, sl)
                    rows.append(r)
        print(fs[i], len(launched), len(rows), flush=True)
        prev = nxt
    r = pd.DataFrame(rows); r.to_pickle(CACHE); print("done", len(r)); return r
r = pd.read_pickle(CACHE) if os.path.exists(CACHE) else extract()
days = sorted(r.day.unique()); split = days[len(days) * 2 // 3]; r["test"] = r.day >= split
RC = [c for c in r.columns if c.startswith("tp")]
pd.set_option("display.width", 250); pd.set_option("display.max_columns", 40)
print("days", days[0], "..", days[-1], "| test from", split)
for kind in ("4k", "launch"):
  for dip in DIPS:
    for delay in (0, 2000):
        d = r[(r.kind == kind) & (r.dip == dip) & (r.delay == delay)]; tr, te = d[~d.test], d[d.test]
        print(f"\n===== 2x from {kind} price, then buy {dip*100:.0f}% below ATH, entry delay {delay} ms =====")
        print(f"median ATH at entry {d.ath_x.median():.2f}x ref, median wait after 2x {d.wait_s.median():.0f}s")
        print(f"tokens triggered {len(d)} (train {len(tr)}, test {len(te)}); median entry mc {d.entry_mc.median():.0f} SOL, "
              f"median slip x{d.slip.median():.3f}, median age {d.age_s.median():.0f}s, median 1x->2x {d.rise_s.median():.0f}s")
        print("reach from entry (24h): " + ", ".join(f"{k}x {(d.max_x >= k).mean()*100:.1f}%" for k in (1.3, 1.5, 2, 3, 5, 10))
              + f" | ends below -50%: {(d.end_x < 0.5).mean()*100:.0f}%")
        m_tr = tr[RC].mean().sort_values(ascending=False)
        print("best 5 exits on TRAIN, then their TEST result (avg % per trade, win %):")
        for c in m_tr.index[:5]:
            print(f"  {c:22s} train {m_tr[c]*100:+6.1f}%  test {te[c].mean()*100:+6.1f}%  win {(te[c] > 0).mean()*100:4.0f}%  n={len(te)}")
        print(f"  worst/median of all {len(RC)} exits on TEST: {te[RC].mean().min()*100:+.1f}% / {te[RC].mean().median()*100:+.1f}%; "
              f"positive on both halves: {((tr[RC].mean() > 0) & (te[RC].mean() > 0)).sum()}")
        # split by speed of the doubling and by age
        best = m_tr.index[0]
        for col, bins in (("rise_s", [0, 10, 60, 300, 1800, 1e9]), ("age_s", [0, 60, 300, 1800, 3 * 3600, 1e9]),
                          ("buyers", [0, 10, 25, 50, 100, 1e9])):
            g = d.groupby(pd.cut(d[col], bins), observed=True)
            print(f"  by {col} (exit {best}): " + " | ".join(
                f"{iv}: n={len(s)} tr {s[~s.test][best].mean()*100:+.0f}% te {s[s.test][best].mean()*100:+.0f}%" for iv, s in g))

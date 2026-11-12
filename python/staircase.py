"""Staircase lab (2026-11-12): pump.fun tokens that rise in "steps" — a quiet token, then one big buy
(>= 1 SOL) with 3+ other wallets buying within the same 2 s, then quiet again (e.g. GZ2p 11-12: 8cM6 8.85 SOL
with jmem + 4 others in one second; the same 8-wallet group buying together at 08:40 and 09:48).
Question: does buying right after a step pay if we sell when the step's own wallets ("the group") sell?

Step = buy >= 1 SOL at token age >= 60 s, >= 4 distinct buyers and >= 1.5 SOL bought within +-2 s of it,
<= 2 trades in the 2 min before, price up >= 10% across the window; steps < 60 s apart are merged.
Entry: price 2 s after the step's last trade (realistic fill). 3.5% cost each way.
Exits (fill = price 2 s after the trigger): time 1/5/10/30/60 min; "group" = first sell by any wallet seen in a
step so far; "group2" = 2 group sells within 30 s; "whale" = a step leader sells; "big" = any sell >= 1 SOL;
"any" = group or whale or big. Each signal exit also has a 2 h cap, and a variant with a -30% stop.
Exit rules are compared on the first two thirds of days and checked on the last third.

Run from the repo root: python python/staircase.py  (extraction cached in data/staircase.pkl)
"""
import glob, os, sys, numpy as np, pandas as pd
CACHE = "data/staircase.pkl"
FEE = 0.035; DELAY = 2000
TIMES = (60, 300, 600, 1800, 3600)
SIGNALS = ("group", "group2", "whale", "big", "any")
fs = sorted(glob.glob("data/trades_raw/2026-1*.csv*"))

def load(f):
    d = pd.read_csv(f, dtype={"t": "str", "mint": "str", "wallet": "str", "side": "category", "venue": "category"},
                    usecols=["t", "mint", "wallet", "side", "sol", "mcap", "venue"], on_bad_lines="skip")
    d = d[d.t.str.len() == 13]; d["t"] = d.t.astype("int64"); return d[d.mcap > 0]

def price_at(t, mc, T):
    return mc[max(np.searchsorted(t, T, side="right") - 1, 0)]

def steps_of(t, w, sd, sol, mc):
    t0 = t[0]; out = []; nxt_ok = -10**18
    for a in np.nonzero(sd & (t - t0 >= 60_000))[0]:
        if t[a] < nxt_ok: continue
        q = np.searchsorted(t, t[a] - 120_000, side="left")
        if a - q > 2: continue                                     # quiet: <= 2 trades in the 2 min before
        b = np.searchsorted(t, t[a] + 60_000, side="right")        # the burst: up to 60 s from its first buy
        # end the burst at its last buy before a 15 s gap
        e = a
        while e + 1 < b and t[e + 1] - t[e] <= 15_000: e += 1
        bw = sd[a:e + 1]
        if len(set(w[a:e + 1][bw])) < 4 or sol[a:e + 1][bw].sum() < 1.5: continue
        before = mc[a - 1] if a > 0 else mc[a]
        if mc[e] / before < 1.08: continue
        lead = w[a:e + 1][bw][np.argmax(sol[a:e + 1][bw])]
        out.append(dict(i0=a, i1=e, members=set(w[a:e + 1][bw]), lead=lead, buy_sol=float(sol[a:e + 1][bw].sum()),
                        lead_sol=float(sol[a:e + 1][bw].max()), n=int(len(set(w[a:e + 1][bw]))), rise=float(mc[e] / before)))
        nxt_ok = t[e] + 1
    return out

def simulate(t, w, sd, sol, mc, steps, k):
    s = steps[k]; te = t[s["i1"]] + DELAY; e = price_at(t, mc, te)
    j0 = np.searchsorted(t, te, side="right"); jend = np.searchsorted(t, te + 7200_000, side="right")
    r = {}
    for T in TIMES: r[f"t{T}"] = price_at(t, mc, te + T * 1000) / e
    group = set().union(*(x["members"] for x in steps[:k + 1])); leads = {x["lead"] for x in steps[:k + 1]}
    nxt = k + 1; trig = {}; gsells = []
    stop_hit = None
    for j in range(j0, jend):
        while nxt < len(steps) and steps[nxt]["i0"] <= j:          # later steps: their wallets join the group
            group |= steps[nxt]["members"]; leads.add(steps[nxt]["lead"]); nxt += 1
        if stop_hit is None and mc[j] / e <= 0.7: stop_hit = t[j]
        if sd[j]: continue
        if w[j] in group:
            trig.setdefault("group", t[j]); gsells = [x for x in gsells if t[j] - x <= 30_000] + [t[j]]
            if len(gsells) >= 2: trig.setdefault("group2", t[j])
        if w[j] in leads: trig.setdefault("whale", t[j])
        if sol[j] >= 1.0: trig.setdefault("big", t[j])
        if len(trig) == 4: break
    cands = [trig[x] for x in ("group", "whale", "big") if x in trig]
    if cands: trig["any"] = min(cands)
    cap = te + 7200_000
    for sname in SIGNALS:
        T = min(trig.get(sname, cap), cap)
        r[sname] = price_at(t, mc, T + DELAY) / e
        r[sname + "_s"] = (T - te) / 1000
        Ts = min(T, stop_hit) if stop_hit else T
        r[sname + "_stop"] = price_at(t, mc, Ts + DELAY) / e
    future = mc[j0:jend]
    r.update(entry_mc=float(e), max_x=float(future.max() / e) if len(future) else 1.0)
    return r

def extract():
    rows = []; prev = load(fs[0])
    for i in range(len(fs)):
        nxt = load(fs[i + 1]) if i + 1 < len(fs) else None
        D = pd.concat([prev, nxt]) if nxt is not None else prev
        first = prev.sort_values("t").groupby("mint").first()
        launched = first[(first.mcap < 33) & (first.venue == "c")].index
        big = prev[(prev.side == "b") & (prev.sol >= 1.0)].mint.unique()
        D = D[D.mint.isin(launched) & D.mint.isin(big) & (D.venue == "c")].sort_values(["mint", "t"], kind="stable")
        for m, g in D.groupby("mint", sort=False):
            t = g.t.values; w = g.wallet.values; sd = (g.side.values == "b"); sol = g.sol.values; mc = g.mcap.values
            st = steps_of(t, w, sd, sol, mc)
            for k in range(len(st)):
                if st[k]["i1"] >= len(t) - 1: continue
                r = dict(mint=m, day=pd.Timestamp(t[0], unit="ms").strftime("%m-%d"), step=k + 1, n_steps=len(st),
                         age_s=(t[st[k]["i0"]] - t[0]) / 1000, step_mc=float(mc[st[k]["i1"]]), lead_sol=st[k]["lead_sol"],
                         buyers=st[k]["n"], rise=st[k]["rise"],
                         jmem=any(x.startswith("jmemeh") for x in st[k]["members"]))
                r.update(simulate(t, w, sd, sol, mc, st, k)); rows.append(r)
        print(fs[i], len(launched), len(rows), flush=True)
        prev = nxt
    d = pd.DataFrame(rows); d.to_pickle(CACHE); return d

def net(x): return x * (1 - FEE) / (1 + FEE) - 1

def report(d):
    days = sorted(d.day.unique()); cut = days[int(len(days) * 2 / 3)]
    print(f"\n{len(d)} step entries on {d.mint.nunique()} tokens, {days[0]}..{days[-1]} (test from {cut})")
    print(f"median step: {d.buyers.median():.0f} buyers, lead {d.lead_sol.median():.2f} SOL, rise x{d.rise.median():.2f}, "
          f"mcap {d.step_mc.median():.0f} SOL, age {d.age_s.median()/60:.0f} min; jmem in {d.jmem.mean():.0%}")
    gz = d[d.mint.str.startswith("GZ2pDdip")]
    if len(gz): print("GZ2p steps:", gz[["step", "step_mc", "lead_sol", "buyers"]].to_dict("records"))
    exits = [f"t{T}" for T in TIMES] + list(SIGNALS) + [s + "_stop" for s in SIGNALS]
    for name, sub in (("all steps", d), ("step 1", d[d.step == 1]), ("step 2", d[d.step == 2]), ("step 3+", d[d.step >= 3]),
                      ("lead >= 3 SOL", d[d.lead_sol >= 3]), ("6+ buyers", d[d.buyers >= 6]), ("jmem in step", d[d.jmem])):
        if len(sub) < 20: print(f"\n{name}: only {len(sub)}"); continue
        print(f"\n== {name}: n={len(sub)}, still rising 2 h later (max>2x) {(sub.max_x > 2).mean():.0%}")
        print(f"{'exit':14}{'mean':>8}{'median':>8}{'win':>6}{'w/o top3':>9}{'train':>8}{'test':>8}  hold")
        for x in exits:
            r = net(sub[x]); tr = net(sub[sub.day < cut][x]); te = net(sub[sub.day >= cut][x])
            hold = f"{sub[x + '_s'].median():.0f}s" if x + "_s" in sub else ""
            print(f"{x:14}{r.mean():+8.1%}{r.median():+8.1%}{(r > 0).mean():6.0%}{r.sort_values().iloc[:-3].mean():+9.1%}"
                  f"{tr.mean():+8.1%}{te.mean():+8.1%}  {hold}")
    print("\nper day, exit 'any':", " ".join(f"{k}:{net(v).mean():+.0%}" for k, v in d.groupby("day")["any"]))

if __name__ == "__main__":
    d = pd.read_pickle(CACHE) if os.path.exists(CACHE) and "--fresh" not in sys.argv else extract()
    report(d)

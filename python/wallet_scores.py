"""Smart-wallet list for the token checker bot: wallets whose closed pump.fun positions in the raw
trade log are profitable, using the rule the smart-money lab found most informative (at least 3
closed positions, realized PnL >= 2 SOL, win rate >= 50%, at most half of them flipped within 60 s).

    python/.venv/bin/python python/wallet_scores.py            # last 7 days of data/trades_raw/
    WS_DAYS=14 python/.venv/bin/python python/wallet_scores.py

Writes data/smart_wallets.json = {"updated", "days", "rule", "wallets": {address: [pnl, closed, win_rate, flip]}}
and data/devs.json = {"updated", "days", "devs": {address: [launched, migrated, best_mcap_sol]}} for wallets that
created >= 2 tokens (a launch is a token whose first trade is a curve buy below 60 SOL market cap; its creator
comes from the chain via src/checker/creators.ts, run first);
the checker reloads both when they change. Run daily (deploy/pumpcheck-scores.timer).
"""
import json
import os
import shutil
import subprocess
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from smartmoney import load_trades, score_wallets  # noqa: E402

DAYS = int(os.environ.get("WS_DAYS", 7))
MIN_CLOSED, MIN_PNL, MIN_WR, MAX_FLIP = 3, 2.0, 0.5, 0.5
OUT = "data/smart_wallets.json"
DEV_OUT = "data/devs.json"
CREATORS = "data/checker/creators.jsonl"
LAUNCH_MCAP, MIGRATED_MCAP = 60, 400


def main():
    # creators of new launches, from the chain (appends to data/checker/creators.jsonl)
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    subprocess.run([shutil.which("node") or "/usr/bin/node", "--require", "./node_modules/tsx/dist/preflight.cjs",
                    "--import", f"file://{root}/node_modules/tsx/dist/loader.mjs", "src/checker/creators.ts"], cwd=root, check=False)
    df = load_trades(DAYS)
    pnl, ncl, nwin, nflip = (np.asarray(x, dtype=float) for x in score_wallets(df))
    addr = df.groupby("w", sort=True).wallet.first().to_numpy()
    with np.errstate(invalid="ignore", divide="ignore"):
        wr, flip = nwin / ncl, nflip / ncl
    ok = (ncl >= MIN_CLOSED) & (pnl >= MIN_PNL) & (wr >= MIN_WR) & (flip <= MAX_FLIP)
    wallets = {addr[i]: [round(pnl[i], 2), int(ncl[i]), round(wr[i], 2), round(flip[i], 2)] for i in np.nonzero(ok)[0]}
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"updated": int(time.time() * 1000), "days": DAYS,
                   "rule": f"closed>={MIN_CLOSED} pnl>={MIN_PNL} win>={MIN_WR} flip<={MAX_FLIP}", "wallets": wallets}, f)
    os.replace(tmp, OUT)
    print(f"{len(wallets):,} smart wallets of {int((ncl >= MIN_CLOSED).sum()):,} with >= {MIN_CLOSED} closed positions -> {OUT}")
    devs(df)


def devs(df):
    """Launches per creator. Tokens already trading when the log starts are skipped."""
    creators = {}
    if os.path.exists(CREATORS):
        for line in open(CREATORS):
            try:
                o = json.loads(line)
                creators[o["mint"]] = o["creator"]
            except ValueError:
                pass
    t0 = df.t.iloc[0] + 30 * 60_000
    per = df.groupby("k", sort=False).agg(first_t=("t", "first"), first_side=("side", "first"), first_mcap=("mcap", "first"),
                                          mint=("mint", "first"), venue=("venue", "first"), best=("mcap", "max"))
    amm = set(df.k[df.venue == "a"].unique())
    per = per[(per.first_t >= t0) & (per.first_side == "b") & (per.venue == "c") & (per.first_mcap <= LAUNCH_MCAP)].copy()
    per["dev"] = per.mint.map(creators)
    missing = int(per.dev.isna().sum())
    per = per[per.dev.notna()]
    per["migrated"] = per.index.isin(amm) | (per.best >= MIGRATED_MCAP)
    g = per.groupby("dev").agg(launched=("first_t", "size"), migrated=("migrated", "sum"), best=("best", "max"))
    g = g[g.launched >= 2]
    out = {w: [int(r.launched), int(r.migrated), round(float(r.best), 1)] for w, r in g.iterrows()}
    with open(DEV_OUT + ".tmp", "w") as f:
        json.dump({"updated": int(time.time() * 1000), "days": DAYS, "devs": out}, f)
    os.replace(DEV_OUT + ".tmp", DEV_OUT)
    serial = int((g.launched >= 5).sum())
    print(f"{len(per):,} launches by {per.dev.nunique():,} creators ({missing:,} without a known creator); "
          f"{len(out):,} launched >= 2, {serial:,} launched >= 5 -> {DEV_OUT}")


if __name__ == "__main__":
    main()

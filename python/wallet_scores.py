"""Smart-wallet list for the token checker bot: wallets whose closed pump.fun positions in the raw
trade log are profitable, using the rule the smart-money lab found most informative (at least 3
closed positions, realized PnL >= 2 SOL, win rate >= 50%, at most half of them flipped within 60 s).

    python/.venv/bin/python python/wallet_scores.py            # last 7 days of data/trades_raw/
    WS_DAYS=14 python/.venv/bin/python python/wallet_scores.py

Writes data/smart_wallets.json = {"updated", "days", "rule", "wallets": {address: [pnl, closed, win_rate, flip]}};
the checker reloads it when it changes. Run daily (deploy/pumpcheck-scores.timer).
"""
import json
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from smartmoney import load_trades, score_wallets  # noqa: E402

DAYS = int(os.environ.get("WS_DAYS", 7))
MIN_CLOSED, MIN_PNL, MIN_WR, MAX_FLIP = 3, 2.0, 0.5, 0.5
OUT = "data/smart_wallets.json"


def main():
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


if __name__ == "__main__":
    main()

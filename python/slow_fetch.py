"""Download hourly price history (GeckoTerminal, free API) for migrated pump.fun tokens, for the
slow-market lab: trading larger, older tokens over hours or days.

    python/.venv/bin/python python/slow_fetch.py               # every migration in data/paths/
    python/.venv/bin/python python/slow_fetch.py mints.txt     # or a list of mints, one per line

Every migrated token is included, dead ones too, so the lab is not biased toward survivors.
Output: data/slow/<mint>.json = {"mint", "pool", "dex", "candles": [[t, o, h, l, c, vol_usd], ...]}
(oldest first, USD). Resumable: tokens already downloaded are skipped. Free API: ~30 calls/min.
"""
import glob
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://api.geckoterminal.com/api/v2/networks/solana"
OUT = "data/slow"
PAUSE = 2.2  # seconds between calls (stays under the free limit)


def get(path):
    for attempt in range(5):
        time.sleep(PAUSE)
        try:
            req = urllib.request.Request(API + path, headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            time.sleep(30 * (attempt + 1) if e.code == 429 else 5)
        except (urllib.error.URLError, TimeoutError, ValueError):
            time.sleep(5)
    return None


def migrated_mints():
    mints = []
    for f in sorted(glob.glob("data/paths/*.jsonl")):
        for line in open(f):
            if '"k":"grad"' in line:
                try:
                    mints.append(json.loads(line)["mint"])
                except ValueError:
                    pass
    return list(dict.fromkeys(mints))


def candles(pool):
    """All hourly candles of a pool, paging back in time."""
    out, before = [], None
    while True:
        q = f"/pools/{pool}/ohlcv/hour?limit=1000&currency=usd" + (f"&before_timestamp={before}" if before else "")
        d = get(q)
        rows = (d or {}).get("data", {}).get("attributes", {}).get("ohlcv_list", [])
        out += rows
        if len(rows) < 1000:
            break
        before = rows[-1][0]
    return sorted({r[0]: r for r in out}.values())


def main():
    os.makedirs(OUT, exist_ok=True)
    mints = [l.strip() for l in open(sys.argv[1]) if l.strip()] if len(sys.argv) > 1 else migrated_mints()
    todo = [m for m in mints if not os.path.exists(f"{OUT}/{m}.json")]
    print(f"{len(mints)} tokens, {len(todo)} to download (~{len(todo) * 2 * PAUSE / 60:.0f} min)", flush=True)
    for i, mint in enumerate(todo, 1):
        d = get(f"/tokens/{mint}/pools?page=1")
        pools = (d or {}).get("data", [])
        if not pools:
            rec = {"mint": mint, "pool": None, "dex": None, "candles": []}
        else:
            p = pools[0]  # highest liquidity first
            pool = p["attributes"]["address"]
            rec = {"mint": mint, "pool": pool, "dex": p["relationships"]["dex"]["data"]["id"], "candles": candles(pool)}
        with open(f"{OUT}/{mint}.json", "w") as f:
            json.dump(rec, f)
        if i % 50 == 0:
            print(f"{i}/{len(todo)}", flush=True)
    print("done", flush=True)


if __name__ == "__main__":
    main()

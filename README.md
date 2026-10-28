# PumpBot

TypeScript trading bot for pump.fun (Solana). Currently **paper trading only**: it streams live
pump.fun events and simulates entries and exits against the real bonding-curve state.

## Setup

Requires Node 20+.

```bash
npm install
cp .env.example .env   # then edit settings
```

## Run

For long runs use the control script; the bot keeps running when the terminal or editor closes:

```bash
./bot.sh start      # detached; log in data/bot.log
./bot.sh status     # pid + latest stats
./bot.sh log        # follow the log
./bot.sh restart    # graceful stop (archives log + trade CSVs to data/archive/), then start
./bot.sh stop
```

Or in the foreground:

```bash
npm run watch        # print live launches, trades, graduations
npm start            # paper trade; results go to data/trades_<strategy>.csv
npm start -- -v      # also log why tokens were skipped
npm run backtest     # replay recorded price paths through strategy variants
npm run leader       # leader picks vs skipped tokens (from data/snapshots.csv)
npm run analyze      # per strategy: win rate, PnL, profit factor by exit and entry conditions
npm run typecheck
```

Ctrl+C closes open paper positions at the current price, so the trade log is complete.

## Strategies

`STRATEGIES=copy,callout,callout15,slowcook,ml` (current) runs them side by side, each with its own paper balance, positions,
risk limits and `data/trades_<name>.csv`:

| | early | mcap |
|---|---|---|
| Entry age | 5-60 s | 2-30 min |
| Entry market cap | any | 60-90 SOL (~2-3x launch) |
| Unique buyers | >= 6 | >= 25 |
| Creator sold | ignored | skip token |
| TP / SL / max hold | +50% / -25% / 5 min | +100% / -30% / 30 min |

All values are in `.env` (`MCAP_*` for the mcap strategy).

**copy** mirrors the pump.fun bonding-curve trades of the wallets in `COPY_WALLETS`: it buys
`COPY_BUY_SIZE_SOL` when a leader buys, and sells the same share of the position when the leader
sells (40% of their bag -> 40% of ours). A 50% stop loss and 1 h max hold are safety nets.
Not covered yet: leader trades on PumpSwap (graduated tokens); a copied token that graduates is
sold at graduation.

**revival** buys tokens at least 10 minutes old when their market cap climbs back through
45 SOL (max 52), stops out at 30 SOL, and takes profit at 300 SOL, the pattern the copied leader
wallet trades.

**callout** follows the leader's own advice to followers: after a leader buys (entry at most
60 SOL), wait until the token reaches 2x the leader's entry (max 2.5x), then hold to migration.
It stops out if the market cap falls back to the leader's entry, and exits when the leader has
sold its whole bag.

**callout15** is the same as callout but buys at 1.5x the leader's entry (max 1.9x).

**slowcook** needs no leader: at the 45 SOL crossing it buys tokens that look like the leader's
picks (30+ min old, took 5+ min to climb from 30 SOL, top-10 holders <= 20%, no buy above 1.5 SOL
in 15 min, <= 7 SOL bought in 5 min). Exits: 30 SOL stop, 30% trailing stop after a 2x, 12 h max
hold, held through migration. early, mcap and revival lost money in testing and are off.

## Snapshots: why does the leader pick a token?

Every token that crosses `SNAPSHOT_MCAP_SOL` (45) is recorded in `data/snapshots.csv` an hour
later: age, distance from its high, 5-minute volume, buyers, creator sold, whether a leader
bought it, and its 1-hour outcome. `npm run leader` compares leader picks with skipped tokens,
and tokens that ran with tokens that died.

## Telegram

Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (your user id, a group, or a channel) and
`TELEGRAM_OWNER_ID` in `.env`. The bot posts buys, sells, hourly summaries and a daily report,
and answers commands only in the configured chat and the owner's private chat:

| Command | |
|---|---|
| `/status` | Running/paused, equity, today's PnL, open positions |
| `/positions` | Open positions with live PnL |
| `/trades` | Last 10 closed trades |
| `/pnl` | Session stats |
| `/pause`, `/resume` | Owner only: stop / restart new entries |
| `/help` | Command list |

Commands from other chats are ignored and logged with the chat id, which is how to find a new
group's id.

## Layout

| Path | Purpose |
|---|---|
| `src/listener.ts` | `logsSubscribe` on the pump.fun program, ping/pong, auto-reconnect |
| `src/pump/events.ts` | Decode `CreateEvent` / `TradeEvent` / `CompleteEvent` with the IDL from `@pump-fun/pump-sdk` |
| `src/pump/curve.ts` | Bonding-curve math: buy/sell quotes, price, progress (bigint) |
| `src/strategy.ts` | Entry filters on young tokens (age, buys, unique buyers, inflow, dev buy) |
| `src/risk.ts` | Max positions, balance check, daily loss limit |
| `src/executor.ts` | Paper fills (real per-trade fees + slippage penalty) |
| `src/tracker.ts` | Positions, TP/SL/max-hold exits, CSV log |
| `python/` | Earlier Python version, kept for reference and log analysis |

## Notes

- Only SOL-quoted, non-mayhem curves are traded. pump.fun also has curves quoted in other
  tokens, and "mayhem mode" coins that its own automated trader buys and sells.
- Fees are read from each live trade (protocol + creator + cashback), not configured.
- Paper results are optimistic: fills use the reserves from the triggering trade, and a real
  transaction lands later. `PAPER_SLIPPAGE_BPS` is a rough correction.

## Backtesting

The bot records price paths to `data/paths/YYYY-MM-DD.jsonl`: every token that crosses 45 SOL
(`PATHS_MCAP_SOL`) or that a leader buys is followed for 12 h or until migration, with a point
per 2% move and every leader buy / sell. `npm run backtest` replays them through the presets in
`src/backtest.ts` (copy, callout and own-selection variants with different stops, trailing
stops, partial sells and time stops) and ranks them; `--detail <preset>` lists the trades.

`python/.venv/bin/python python/smartmoney.py` uses the raw trade log (`data/trades_raw/`): it scores
every wallet as of each moment (closed positions, realized PnL, win rate, quick flips), shows whether
buys and dumps by good wallets predict the price, and replays "k good wallets buy within 5 min"
entries through stop/trail exits and sell-side exits (mirror the trigger wallets' sells, exit on the
first trigger dump or any good wallet's sell, exit on net selling pressure). Needs ~3 days of raw
trades; the first 6 h (`SM_WARMUP_H`) only build history.

`python/.venv/bin/python python/signals.py` (signal lab) measures 23 facts about fresh launches at
fixed ages and market-cap crossings (flows, holders, dev, launch bundle, smart wallets) and checks
which ones change the next 1 / 5 / 30 min, alone and combined, on held-out days. Result so far: no
buy signal survives costs, but the dump risk (chance of halving within 5 min) is predicted well. That
model goes to `data/signal_models.json`; the checker report and the website show it for curve tokens
whose launch we saw, up to 6 h old (`src/signals.ts`). Re-run it to retrain; services reload the file.

`python/.venv/bin/python python/devlab.py` (dev-history lab) adds the creator's and the team's record
(earlier launches by the creator wallet, or linked by shared first-second buyers) to the same test.
Result (2026-10-27): no buy edge; tokens from creators with a past 100 SOL token did worse (−17% at
30 min vs −7%), and the dump risk did not improve, so nothing is exported.

## Token checker bot

A separate public Telegram bot (`src/checker/`, `npm run checker`, `deploy/pumpcheck.service`) in
English and Chinese. Users send a pump.fun token address or link and get a report: market cap,
curve progress, launch bundle (wallets that bought in the first second and what they still hold),
dev buys/sells, top holders, smart wallets holding or selling, 5-minute flows, selling pressure and
the signal lab's dump risk.
🔔 Watch adds the token to the user's watchlist (max `CHECKER_MAX_WATCH`); the bot then messages
them when net selling over 60 s reaches 2 SOL (0.5% of market cap for larger tokens, the exit rule
the smart-money lab validated), a smart wallet sells half its bag, the dev sells, or the token
migrates. Trade buttons come from `CHECKER_LINKS` (referral links go there).

- Holders, dev and bundle data exist only for tokens whose launch the checker saw; transfers are
  invisible. Migrated tokens are followed on PumpSwap only while watched (or for 30 min after a
  check); otherwise the report fetches a fresh price and says flows are not tracked.
- After a restart it rebuilds the last 24 h from `data/trades_raw/` and its launch log
  (`data/checker/launches/`). Users and watchlists: `data/checker/users.json`.
- Smart wallets: `python/wallet_scores.py` (daily, `deploy/pumpcheck-scores.timer`) writes
  `data/smart_wallets.json` from the last 7 days of raw trades: >= 3 closed positions, >= 2 SOL
  realized, >= 50% wins, <= 50% flipped within 60 s. Only those holding at least `CHECKER_SMART_MIN_USD`
  ($10K) in SOL count as smart; balances are refreshed every 30 min (about 30 of ~950 wallets pass).
- Reports also use DexScreener (age, 6h/24h change, volume, transaction counts), the chain (the
  creator from the bonding curve account and its current balance) and the token metadata (socials),
  each cached and given at most 6 s (`src/checker/enrich.ts`). Tokens launched while no create
  event was seen get an estimated launch from their first trade, confirmed against the real
  creation time and creator; the dev makes the first buy in only ~40% of launches.
- Dev history: `src/checker/creators.ts` reads each launch's creator from the chain (cached in
  `data/checker/creators.jsonl`) and `wallet_scores.py` writes `data/devs.json` (launches,
  migrations and best market cap per creator).
- Owner commands: `/stats`, `/link <source>`.
- Channels (`src/checker/channel.ts`): with `CHECKER_CHANNEL_EN` / `CHECKER_CHANNEL_ZH` set to channels where
  the bot is an admin, it posts dev sell-outs (the dev of a token with >= 30 SOL of buys sold >= 90% of its
  bag for >= 2 SOL; about 24 a day, at most 3 an hour) with the full report, the tokens that graduated every
  2 hours, smart-wallet dumps (2+ smart wallets each sold half or more of their bag within 30 min; about
  9 a day), dump-warning hits (each token is rated once at 60 SOL; a high rating followed by halving within
  5 min, at least 30 s later, at most one an hour, with the day's halving rate of high-rated vs other
  tokens: 46% vs 16% on 2026-10-26), and a daily recap at 00:00 UTC. Token links in posts open the bot with `?start=c_<mint>`, which
  runs the check; those users count as source "channel".

## PumpSwap (after migration)

Migrated tokens trade on PumpSwap. A second, low-traffic WebSocket subscribes only to the leader
wallets and to the pools of migrated tokens the bot holds or records (`MentionStream` in
`src/listener.ts`). Pool trades are normalized to the curve trade shape (`src/pump/amm.ts`), so
positions, exits and price recording continue after migration. copy holds through migration and
follows the leader's PumpSwap sells (`COPY_HOLD_THROUGH_MIGRATION`); callout and revival sell at
migration unless configured otherwise.

## Dashboard

The bot serves a live, read-only monitoring page on `http://127.0.0.1:8080` (`DASHBOARD_PORT`):
strategy equity and charts, open positions with live PnL, a trade feed, the leader's trades, the
callout watchlist and data counters. It listens on localhost only; open it via VS Code port
forwarding (Ports panel) or `ssh -L 8080:127.0.0.1:8080 <server>`.

## AI

**ML model.** `python/.venv/bin/python python/ml_train.py` joins the snapshots with the recorded price
paths, labels each 45 SOL crossing by whether a slowcook-style trade would have made money, trains a
small gradient-boosted tree model on the older data and reports results on the newest data (win rate,
median, profit factor, PnL without the best trades). It writes `data/model.json`, which the bot loads at
start (`src/ml.ts`): every snapshot gets an `ml_score`, and the **ml** strategy buys crossings scoring in
the top 10% (`ML_THRESHOLD` overrides). Retrain as data grows, then restart the bot.

**Narrative AI.** With `ANTHROPIC_API_KEY` in `.env`, Claude (`AI_MODEL`, default `claude-opus-5-5`)
rates the name, description and links of every token a leader buys and of crossings with
`ml_score >= AI_MIN_ML_SCORE`, at most `AI_MAX_PER_HOUR` calls. Record-only: ratings go to
`data/ai_scores.csv` for comparison with outcomes; no trade uses them yet.

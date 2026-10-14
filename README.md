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

```bash
npm run watch        # print live launches, trades, graduations
npm start            # paper trade; results go to data/trades.csv
npm start -- -v      # also log why tokens were skipped
npm run analyze      # win rate, PnL and profit factor by exit and entry conditions
npm run typecheck
```

Ctrl+C closes open paper positions at the current price, so the trade log is complete.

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

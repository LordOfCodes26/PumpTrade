import "dotenv/config";

const num = (name: string, def: number): number => {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") return def;
  const n = Number(v.split("#")[0].trim());
  if (Number.isNaN(n)) throw new Error(`${name} must be a number, got "${v}"`);
  return n;
};

const str = (name: string, def = ""): string => (process.env[name] ?? def).split("#")[0].trim();

/** Entry, exit and sizing rules for one strategy. Each strategy paper-trades its own balance. */
export interface StrategyParams {
  name: string;
  // filter = entry rules on new tokens; copy = mirror leader wallets;
  // revival = buy any older token when its market cap crosses entryMcapSol upward
  kind: "filter" | "copy" | "revival";
  copyWallets: Set<string>;
  copyMinBuySol: number; // ignore leader buys smaller than this
  // entry
  minAgeSec: number; // token must be at least this old...
  maxAgeSec: number; // ...and no older than this (stop watching after)
  minBuys: number;
  minUniqueBuyers: number;
  minNetSolInflow: number;
  entryMcapSol: number; // revival: buy when market cap crosses this upward
  minMcapSol: number; // 0 = no limit
  maxMcapSol: number; // 0 = no limit
  maxCurveProgress: number; // reject for good once the curve is further along than this
  maxDevBuySol: number;
  rejectIfDevSold: boolean;
  // exits (0 disables)
  takeProfitPct: number;
  stopLossPct: number;
  maxHoldSec: number;
  stopMcapSol: number; // exit when market cap falls to this
  takeProfitMcapSol: number; // exit when market cap reaches this
  // sizing / risk
  paperStartBalanceSol: number;
  buySizeSol: number;
  maxOpenPositions: number;
  dailyLossLimitSol: number;
}

export function loadConfig() {
  const filter = {
    kind: "filter" as const, copyWallets: new Set<string>(), copyMinBuySol: 0,
    entryMcapSol: 0, stopMcapSol: 0, takeProfitMcapSol: 0,
  };
  const shared = {
    paperStartBalanceSol: num("PAPER_START_BALANCE_SOL", 5),
    buySizeSol: num("BUY_SIZE_SOL", 0.1),
    maxOpenPositions: num("MAX_OPEN_POSITIONS", 3),
    dailyLossLimitSol: num("DAILY_LOSS_LIMIT_SOL", 1.0),
  };

  // "early": buy the first seconds of momentum.
  const early: StrategyParams = {
    name: "early",
    ...filter,
    minAgeSec: num("MIN_TOKEN_AGE_SEC", 5),
    maxAgeSec: num("WATCH_WINDOW_SEC", 60),
    minBuys: num("MIN_BUYS", 8),
    minUniqueBuyers: num("MIN_UNIQUE_BUYERS", 6),
    minNetSolInflow: num("MIN_NET_SOL_INFLOW", 2.0),
    minMcapSol: 0,
    maxMcapSol: 0,
    maxCurveProgress: num("MAX_CURVE_PROGRESS", 0.4),
    maxDevBuySol: num("MAX_DEV_BUY_SOL", 3.0),
    rejectIfDevSold: false,
    takeProfitPct: num("TAKE_PROFIT_PCT", 50),
    stopLossPct: num("STOP_LOSS_PCT", 25),
    maxHoldSec: num("MAX_HOLD_SEC", 300),
    ...shared,
  };

  // "mcap": wait until a token has survived launch and reached ~2-3x launch market cap.
  const mcap: StrategyParams = {
    name: "mcap",
    ...filter,
    minAgeSec: num("MCAP_MIN_AGE_SEC", 120),
    maxAgeSec: num("MCAP_MAX_AGE_SEC", 1800),
    minBuys: num("MCAP_MIN_BUYS", 30),
    minUniqueBuyers: num("MCAP_MIN_UNIQUE_BUYERS", 25),
    minNetSolInflow: num("MCAP_MIN_NET_SOL_INFLOW", 0),
    minMcapSol: num("MCAP_MIN_MCAP_SOL", 60),
    maxMcapSol: num("MCAP_MAX_MCAP_SOL", 90),
    maxCurveProgress: num("MCAP_MAX_CURVE_PROGRESS", 1),
    maxDevBuySol: num("MCAP_MAX_DEV_BUY_SOL", 3.0),
    rejectIfDevSold: num("MCAP_REJECT_IF_DEV_SOLD", 1) !== 0,
    takeProfitPct: num("MCAP_TAKE_PROFIT_PCT", 100),
    stopLossPct: num("MCAP_STOP_LOSS_PCT", 30),
    maxHoldSec: num("MCAP_MAX_HOLD_SEC", 1800),
    ...shared,
  };

  // "copy": mirror the bonding-curve trades of leader wallets (buy when they buy, sell the share they sell).
  const copy: StrategyParams = {
    name: "copy",
    kind: "copy",
    copyWallets: new Set(str("COPY_WALLETS").split(",").map((s) => s.trim()).filter(Boolean)),
    copyMinBuySol: num("COPY_MIN_BUY_SOL", 0.2),
    entryMcapSol: 0,
    stopMcapSol: 0,
    takeProfitMcapSol: 0,
    minAgeSec: 0,
    maxAgeSec: 0,
    minBuys: 0,
    minUniqueBuyers: 0,
    minNetSolInflow: 0,
    minMcapSol: 0,
    maxMcapSol: num("COPY_MAX_MCAP_SOL", 0),
    maxCurveProgress: 1,
    maxDevBuySol: Infinity,
    rejectIfDevSold: false,
    takeProfitPct: num("COPY_TAKE_PROFIT_PCT", 0),
    stopLossPct: num("COPY_STOP_LOSS_PCT", 50),
    maxHoldSec: num("COPY_MAX_HOLD_SEC", 0), // leader holds winners for hours
    ...shared,
    buySizeSol: num("COPY_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("COPY_MAX_OPEN_POSITIONS", 5),
  };

  // "revival": like the copied leader, buy tokens at least minAgeSec old when they climb back
  // through ~45 SOL market cap; stop out near the launch level, take profit near graduation.
  const revival: StrategyParams = {
    name: "revival",
    kind: "revival",
    copyWallets: new Set(),
    copyMinBuySol: 0,
    entryMcapSol: num("REVIVAL_ENTRY_MCAP_SOL", 45),
    minAgeSec: num("REVIVAL_MIN_AGE_SEC", 600),
    maxAgeSec: 0,
    minBuys: 0,
    minUniqueBuyers: 0,
    minNetSolInflow: 0,
    minMcapSol: 0,
    maxMcapSol: num("REVIVAL_MAX_ENTRY_MCAP_SOL", 52), // skip if one big buy jumped far past the trigger
    maxCurveProgress: 1,
    maxDevBuySol: Infinity,
    rejectIfDevSold: false,
    takeProfitPct: 0,
    stopLossPct: 0,
    maxHoldSec: num("REVIVAL_MAX_HOLD_SEC", 6 * 3600),
    stopMcapSol: num("REVIVAL_STOP_MCAP_SOL", 30),
    takeProfitMcapSol: num("REVIVAL_TAKE_PROFIT_MCAP_SOL", 300),
    ...shared,
    buySizeSol: num("REVIVAL_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("REVIVAL_MAX_OPEN_POSITIONS", 10),
  };

  const all = { early, mcap, copy, revival };
  const names = str("STRATEGIES", "early,mcap").split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of names) if (!(n in all)) throw new Error(`unknown strategy "${n}" in STRATEGIES (have: ${Object.keys(all).join(", ")})`);

  const cfg = {
    rpcWsUrl: process.env.RPC_WS_URL || "wss://api.mainnet-beta.solana.com",
    mode: str("MODE", "paper").toLowerCase(),
    strategies: names.map((n) => all[n as keyof typeof all]),
    paperSlippageBps: num("PAPER_SLIPPAGE_BPS", 200),
    snapshotMcapSol: num("SNAPSHOT_MCAP_SOL", 45), // 0 disables data/snapshots.csv

    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || "").trim(),
    telegramChatId: str("TELEGRAM_CHAT_ID"),
    telegramOwnerId: str("TELEGRAM_OWNER_ID"), // can /pause and /resume
    telegramTrades: num("TELEGRAM_TRADES", 1) !== 0, // post every buy / sell
    telegramSummaryMin: num("TELEGRAM_SUMMARY_MIN", 60), // 0 disables periodic summaries
  };
  if (cfg.mode !== "paper") throw new Error("Only MODE=paper is implemented so far.");
  if (!cfg.strategies.length) throw new Error("STRATEGIES is empty");
  if (names.includes("copy") && !copy.copyWallets.size) throw new Error("strategy copy needs COPY_WALLETS");
  return cfg;
}

export type Config = ReturnType<typeof loadConfig>;

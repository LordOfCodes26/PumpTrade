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
  // entry
  minAgeSec: number; // token must be at least this old...
  maxAgeSec: number; // ...and no older than this (stop watching after)
  minBuys: number;
  minUniqueBuyers: number;
  minNetSolInflow: number;
  minMcapSol: number; // 0 = no limit
  maxMcapSol: number; // 0 = no limit
  maxCurveProgress: number; // reject for good once the curve is further along than this
  maxDevBuySol: number;
  rejectIfDevSold: boolean;
  // exits
  takeProfitPct: number;
  stopLossPct: number;
  maxHoldSec: number;
  // sizing / risk
  paperStartBalanceSol: number;
  buySizeSol: number;
  maxOpenPositions: number;
  dailyLossLimitSol: number;
}

export function loadConfig() {
  const shared = {
    paperStartBalanceSol: num("PAPER_START_BALANCE_SOL", 5),
    buySizeSol: num("BUY_SIZE_SOL", 0.1),
    maxOpenPositions: num("MAX_OPEN_POSITIONS", 3),
    dailyLossLimitSol: num("DAILY_LOSS_LIMIT_SOL", 1.0),
  };

  // "early": buy the first seconds of momentum.
  const early: StrategyParams = {
    name: "early",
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

  const all = { early, mcap };
  const names = str("STRATEGIES", "early,mcap").split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of names) if (!(n in all)) throw new Error(`unknown strategy "${n}" in STRATEGIES (have: ${Object.keys(all).join(", ")})`);

  const cfg = {
    rpcWsUrl: process.env.RPC_WS_URL || "wss://api.mainnet-beta.solana.com",
    mode: str("MODE", "paper").toLowerCase(),
    strategies: names.map((n) => all[n as keyof typeof all]),
    paperSlippageBps: num("PAPER_SLIPPAGE_BPS", 200),

    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || "").trim(),
    telegramChatId: str("TELEGRAM_CHAT_ID"),
    telegramOwnerId: str("TELEGRAM_OWNER_ID"), // can /pause and /resume
    telegramTrades: num("TELEGRAM_TRADES", 1) !== 0, // post every buy / sell
    telegramSummaryMin: num("TELEGRAM_SUMMARY_MIN", 60), // 0 disables periodic summaries
  };
  if (cfg.mode !== "paper") throw new Error("Only MODE=paper is implemented so far.");
  if (!cfg.strategies.length) throw new Error("STRATEGIES is empty");
  return cfg;
}

export type Config = ReturnType<typeof loadConfig>;

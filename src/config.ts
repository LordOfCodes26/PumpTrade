import "dotenv/config";

const num = (name: string, def: number): number => {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") return def;
  const n = Number(v.split("#")[0].trim());
  if (Number.isNaN(n)) throw new Error(`${name} must be a number, got "${v}"`);
  return n;
};

export function loadConfig() {
  const cfg = {
    rpcWsUrl: process.env.RPC_WS_URL || "wss://api.mainnet-beta.solana.com",
    mode: (process.env.MODE || "paper").split("#")[0].trim().toLowerCase(),
    paperStartBalanceSol: num("PAPER_START_BALANCE_SOL", 5),

    watchWindowSec: num("WATCH_WINDOW_SEC", 60),
    minTokenAgeSec: num("MIN_TOKEN_AGE_SEC", 5),
    minBuys: num("MIN_BUYS", 8),
    minUniqueBuyers: num("MIN_UNIQUE_BUYERS", 6),
    minNetSolInflow: num("MIN_NET_SOL_INFLOW", 2.0),
    maxCurveProgress: num("MAX_CURVE_PROGRESS", 0.4),
    maxDevBuySol: num("MAX_DEV_BUY_SOL", 3.0),

    buySizeSol: num("BUY_SIZE_SOL", 0.1),
    maxOpenPositions: num("MAX_OPEN_POSITIONS", 3),
    dailyLossLimitSol: num("DAILY_LOSS_LIMIT_SOL", 1.0),

    takeProfitPct: num("TAKE_PROFIT_PCT", 50),
    stopLossPct: num("STOP_LOSS_PCT", 25),
    maxHoldSec: num("MAX_HOLD_SEC", 300),

    paperSlippageBps: num("PAPER_SLIPPAGE_BPS", 200),

    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || "").trim(),
    telegramChatId: (process.env.TELEGRAM_CHAT_ID || "").split("#")[0].trim(),
    telegramOwnerId: (process.env.TELEGRAM_OWNER_ID || "").split("#")[0].trim(), // can /pause and /resume
    telegramTrades: num("TELEGRAM_TRADES", 1) !== 0, // post every buy / sell
    telegramSummaryMin: num("TELEGRAM_SUMMARY_MIN", 60), // 0 disables periodic summaries
  };
  if (cfg.mode !== "paper") throw new Error("Only MODE=paper is implemented so far.");
  return cfg;
}

export type Config = ReturnType<typeof loadConfig>;

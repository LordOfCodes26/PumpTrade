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
  // revival = buy any older token when its market cap crosses entryMcapSol upward;
  // callout = after a leader buys, buy once the token reaches entryMultiple x the leader's entry
  // slowcook = our own version of the leader's selection, at the 45 SOL crossing, no leader needed
  // ml = buy at the 45 SOL crossing when the trained model's score is high enough
  // sniper = buy new launches within the first second when they pass the launch filters
  // checklist = buy while real buying comes in, only coins that pass every check of src/checklist.ts
  kind: "filter" | "copy" | "revival" | "callout" | "slowcook" | "ml" | "sniper" | "checklist";
  mlThreshold?: number; // ml: minimum score (0 = use the threshold stored with the model)
  trailAfterX?: number; // trailing stop: once mcap reached entry x this...
  trailPct?: number; // ...exit when it falls this % below its high
  slowcook?: SlowcookRules;
  sniper?: SniperRules;
  checklist?: ChecklistRules;
  entryDelayMs?: number; // overrides ENTRY_DELAY_MS for this strategy
  exitDelayMs?: number; // overrides EXIT_DELAY_MS for this strategy
  telegramTrades?: boolean; // false: no Telegram message per buy / sell (summaries still include it)
  entryMultiple: number; // callout: buy at this multiple of the leader's entry market cap...
  maxEntryMultiple: number; // ...but not above this one (don't chase)
  exitWithLeader: boolean; // callout: sell everything when the leader has sold its whole bag
  stopAtLeaderEntry: boolean; // callout: stop out if market cap falls back to the leader's entry
  holdThroughMigration: boolean; // keep the position on PumpSwap after the curve completes (else sell at migration)
  copyAmmBuys: boolean; // copy: also copy leader buys of already-migrated tokens on PumpSwap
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

/** Entry rules learned from the leader's picks (see python/leader_filters.py). */
export interface SlowcookRules {
  minAgeSec: number; // token at least this old
  maxTop10Pct: number; // top-10 holders own at most this % of supply
  maxBuy15mSol: number; // no single buy above this in the last 15 min
  minMinSince30: number; // took at least this many minutes to climb from 30 SOL
  maxBuySol5m: number; // at most this much SOL bought in the last 5 min
}

/** Entry rules of the checklist strategy (src/checklist.ts decides "safe"; these decide "now"). */
export interface ChecklistRules {
  minAgeSec: number; // launch seen at least this long ago
  maxAgeSec: number;
  minHolders: number;
  minNet60sSol: number; // SOL bought minus sold in the last 60 s
}

/** Launch filters for the sniper (see python/sniper.py, bundlelab.py, devlab.py). */
export interface SniperRules {
  decideMs: number; // wait this long after the create to see the same-block bundle, then decide
  minDevBuySol: number; // creator's own buy at launch
  maxDevBuySol: number;
  maxBundlePct: number; // other wallets' buys before the decision, % of supply (0 = off)
  maxDevBestMcapSol: number; // skip creators whose earlier token reached this market cap (0 = off)
}

export function loadConfig() {
  const noCallout = {
    entryMultiple: 0, maxEntryMultiple: 0, exitWithLeader: false, stopAtLeaderEntry: false,
    holdThroughMigration: false, copyAmmBuys: false,
  };
  const filter = {
    kind: "filter" as const, copyWallets: new Set<string>(), copyMinBuySol: 0,
    entryMcapSol: 0, stopMcapSol: 0, takeProfitMcapSol: 0, ...noCallout,
  };
  const leaders = new Set(str("COPY_WALLETS").split(",").map((s) => s.trim()).filter(Boolean));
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
    copyWallets: leaders,
    ...noCallout,
    holdThroughMigration: num("COPY_HOLD_THROUGH_MIGRATION", 1) !== 0, // keep following the leader on PumpSwap
    copyAmmBuys: num("COPY_AMM_BUYS", 0) !== 0,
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
    maxHoldSec: num("COPY_MAX_HOLD_SEC", 12 * 3600), // leader holds winners for hours, and dead bags forever
    ...shared,
    buySizeSol: num("COPY_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("COPY_MAX_OPEN_POSITIONS", 20), // the leader holds many slow tokens at once
  };

  // "revival": like the copied leader, buy tokens at least minAgeSec old when they climb back
  // through ~45 SOL market cap; stop out near the launch level, take profit near graduation.
  const revival: StrategyParams = {
    name: "revival",
    kind: "revival",
    copyWallets: new Set(),
    ...noCallout,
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

  // "callout": the leader's own advice for followers. After a leader buys (its main setup, entry at
  // most CALLOUT_MAX_LEADER_ENTRY_MCAP_SOL), wait for the token to reach 2x the leader's entry,
  // then buy and hold to migration. Stop if it falls back to the leader's entry, or when the
  // leader has sold its whole bag.
  const makeCallout = (name: string, mult: number, maxMult: number): StrategyParams => ({
    name,
    kind: "callout",
    copyWallets: leaders,
    copyMinBuySol: num("COPY_MIN_BUY_SOL", 0.2),
    entryMultiple: mult,
    maxEntryMultiple: maxMult,
    exitWithLeader: num("CALLOUT_EXIT_WITH_LEADER", 1) !== 0,
    stopAtLeaderEntry: num("CALLOUT_STOP_AT_LEADER_ENTRY", 1) !== 0,
    holdThroughMigration: num("CALLOUT_HOLD_THROUGH_MIGRATION", 0) !== 0,
    copyAmmBuys: false,
    entryMcapSol: 0,
    minAgeSec: 0,
    maxAgeSec: num("CALLOUT_WATCH_SEC", 24 * 3600), // stop waiting for the 2x after this
    minBuys: 0,
    minUniqueBuyers: 0,
    minNetSolInflow: 0,
    minMcapSol: 0,
    maxMcapSol: num("CALLOUT_MAX_LEADER_ENTRY_MCAP_SOL", 60),
    maxCurveProgress: 1,
    maxDevBuySol: Infinity,
    rejectIfDevSold: false,
    takeProfitPct: 0,
    stopLossPct: num("CALLOUT_STOP_LOSS_PCT", 0),
    maxHoldSec: 0,
    stopMcapSol: 0,
    takeProfitMcapSol: 0, // exit at migration (graduation)
    ...shared,
    buySizeSol: num("CALLOUT_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("CALLOUT_MAX_OPEN_POSITIONS", 20),
  });
  const callout = makeCallout("callout", num("CALLOUT_ENTRY_MULTIPLE", 2), num("CALLOUT_MAX_ENTRY_MULTIPLE", 2.5));
  const callout15 = makeCallout("callout15", num("CALLOUT15_ENTRY_MULTIPLE", 1.5), num("CALLOUT15_MAX_ENTRY_MULTIPLE", 1.9));

  // "slowcook": buy at the 45 SOL crossing when a token looks like the leader's picks: older, slow
  // climb from 30 SOL, spread-out holders, only small buys. Exits: 30 SOL stop, 30% trailing stop
  // after a 2x, hold through migration.
  const slowcook: StrategyParams = {
    name: "slowcook",
    kind: "slowcook",
    copyWallets: new Set(),
    ...noCallout,
    holdThroughMigration: num("SLOWCOOK_HOLD_THROUGH_MIGRATION", 1) !== 0,
    copyMinBuySol: 0,
    entryMcapSol: num("SLOWCOOK_ENTRY_MCAP_SOL", 45),
    minAgeSec: 0,
    maxAgeSec: 0,
    minBuys: 0,
    minUniqueBuyers: 0,
    minNetSolInflow: 0,
    minMcapSol: 0,
    maxMcapSol: num("SLOWCOOK_MAX_ENTRY_MCAP_SOL", 52),
    maxCurveProgress: 1,
    maxDevBuySol: Infinity,
    rejectIfDevSold: false,
    takeProfitPct: 0,
    stopLossPct: 0,
    maxHoldSec: num("SLOWCOOK_MAX_HOLD_SEC", 12 * 3600),
    stopMcapSol: num("SLOWCOOK_STOP_MCAP_SOL", 30),
    takeProfitMcapSol: 0,
    trailAfterX: num("SLOWCOOK_TRAIL_AFTER_X", 2),
    trailPct: num("SLOWCOOK_TRAIL_PCT", 30),
    slowcook: {
      minAgeSec: num("SLOWCOOK_MIN_AGE_SEC", 1800),
      maxTop10Pct: num("SLOWCOOK_MAX_TOP10_PCT", 20),
      maxBuy15mSol: num("SLOWCOOK_MAX_BUY_15M_SOL", 1.5),
      minMinSince30: num("SLOWCOOK_MIN_MINUTES_FROM_30", 5),
      maxBuySol5m: num("SLOWCOOK_MAX_BUY_SOL_5M", 7),
    },
    ...shared,
    buySizeSol: num("SLOWCOOK_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("SLOWCOOK_MAX_OPEN_POSITIONS", 20),
  };

  // "ml": the model from python/ml_train.py decides at the 45 SOL crossing; exits as slowcook.
  const ml: StrategyParams = {
    ...slowcook,
    name: "ml",
    kind: "ml",
    slowcook: undefined,
    mlThreshold: num("ML_THRESHOLD", 0),
    entryMcapSol: num("ML_ENTRY_MCAP_SOL", 45),
    maxMcapSol: num("ML_MAX_ENTRY_MCAP_SOL", 52),
    stopMcapSol: num("ML_STOP_MCAP_SOL", 30),
    trailAfterX: num("ML_TRAIL_AFTER_X", 2),
    trailPct: num("ML_TRAIL_PCT", 30),
    maxHoldSec: num("ML_MAX_HOLD_SEC", 12 * 3600),
    holdThroughMigration: num("ML_HOLD_THROUGH_MIGRATION", 1) !== 0,
    buySizeSol: num("ML_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("ML_MAX_OPEN_POSITIONS", 30),
  };

  // "sniper": buy new launches about half a second after the create, if the launch passes the
  // filters (dev buy size, bundle share, no famous creator); quick take profit / stop / time exit.
  const sniper: StrategyParams = {
    name: "sniper",
    ...filter,
    kind: "sniper",
    minAgeSec: 0,
    maxAgeSec: 0,
    minBuys: 0,
    minUniqueBuyers: 0,
    minNetSolInflow: 0,
    minMcapSol: 0,
    maxMcapSol: 0,
    maxCurveProgress: 1,
    maxDevBuySol: Infinity, // checked in sniper.maxDevBuySol
    rejectIfDevSold: false,
    takeProfitPct: num("SNIPER_TAKE_PROFIT_PCT", 50),
    stopLossPct: num("SNIPER_STOP_LOSS_PCT", 25),
    maxHoldSec: num("SNIPER_MAX_HOLD_SEC", 60),
    sniper: {
      decideMs: num("SNIPER_DECIDE_MS", 200),
      minDevBuySol: num("SNIPER_MIN_DEV_BUY_SOL", 0),
      maxDevBuySol: num("SNIPER_MAX_DEV_BUY_SOL", 3),
      maxBundlePct: num("SNIPER_MAX_BUNDLE_PCT", 20),
      maxDevBestMcapSol: num("SNIPER_MAX_DEV_BEST_MCAP_SOL", 100),
    },
    entryDelayMs: num("SNIPER_ENTRY_DELAY_MS", 400), // fast pump.fun buy + Helius Sender lands in ~1 slot
    exitDelayMs: num("SNIPER_EXIT_DELAY_MS", 400),
    telegramTrades: num("SNIPER_TELEGRAM_TRADES", 0) !== 0, // dozens of trades an hour
    ...shared,
    buySizeSol: num("SNIPER_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("SNIPER_MAX_OPEN_POSITIONS", 10),
    dailyLossLimitSol: num("SNIPER_DAILY_LOSS_LIMIT_SOL", shared.dailyLossLimitSol),
  };

  // "checklist": a coin that passes every check (dev holds, no bundle holding, no whale, low dump risk,
  // enough holders) while net buying comes in. Paper test of "what traders look for"; see python/copyfilter.py.
  const checklist: StrategyParams = {
    ...sniper,
    name: "checklist",
    kind: "checklist",
    sniper: undefined,
    minMcapSol: num("CHECKLIST_MIN_MCAP_SOL", 40),
    maxMcapSol: num("CHECKLIST_MAX_MCAP_SOL", 150),
    takeProfitPct: num("CHECKLIST_TAKE_PROFIT_PCT", 50),
    stopLossPct: num("CHECKLIST_STOP_LOSS_PCT", 30),
    maxHoldSec: num("CHECKLIST_MAX_HOLD_SEC", 1800),
    checklist: {
      minAgeSec: num("CHECKLIST_MIN_AGE_SEC", 60),
      maxAgeSec: num("CHECKLIST_MAX_AGE_SEC", 1800),
      minHolders: num("CHECKLIST_MIN_HOLDERS", 15),
      minNet60sSol: num("CHECKLIST_MIN_NET_60S_SOL", 1),
    },
    entryDelayMs: undefined,
    exitDelayMs: undefined,
    telegramTrades: num("CHECKLIST_TELEGRAM_TRADES", 0) !== 0,
    buySizeSol: num("CHECKLIST_BUY_SIZE_SOL", shared.buySizeSol),
    maxOpenPositions: num("CHECKLIST_MAX_OPEN_POSITIONS", 10),
    dailyLossLimitSol: num("CHECKLIST_DAILY_LOSS_LIMIT_SOL", shared.dailyLossLimitSol),
  };

  const all = { early, mcap, copy, revival, callout, callout15, slowcook, ml, sniper, checklist };
  const names = str("STRATEGIES", "early,mcap").split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of names) if (!(n in all)) throw new Error(`unknown strategy "${n}" in STRATEGIES (have: ${Object.keys(all).join(", ")})`);

  const cfg = {
    rpcWsUrl: process.env.RPC_WS_URL || "wss://api.mainnet-beta.solana.com",
    rpcWsConnections: num("RPC_WS_CONNECTIONS", 3), // merged pump.fun streams: each one drops different transactions
    mode: str("MODE", "paper").toLowerCase(),
    strategies: names.map((n) => all[n as keyof typeof all]),
    paperSlippageBps: num("PAPER_SLIPPAGE_BPS", 200),
    // A real transaction lands ~1-2 s after the signal. Paper fills wait this long and use the
    // price at that moment; a buy is cancelled if the price ran more than ENTRY_MAX_CHASE_PCT.
    entryDelayMs: num("ENTRY_DELAY_MS", 1500),
    exitDelayMs: num("EXIT_DELAY_MS", 1500),
    entryMaxChasePct: num("ENTRY_MAX_CHASE_PCT", 25),
    snapshotMcapSol: num("SNAPSHOT_MCAP_SOL", 45), // 0 disables data/snapshots.csv
    snapshotHorizonMin: num("SNAPSHOT_HORIZON_MIN", 360),
    dashboardPort: num("DASHBOARD_PORT", 8080), // 0 disables the monitoring page
    dashboardHost: str("DASHBOARD_HOST", "127.0.0.1"), // local only; use VS Code port forwarding / SSH tunnel
    pathsMcapSol: num("PATHS_MCAP_SOL", 45), // record price paths for backtesting (0 disables)
    recordRawTrades: num("RECORD_RAW_TRADES", 1) !== 0, // every trade -> data/trades_raw/ (wallet statistics)
    // Narrative AI (src/ai.ts): record-only Claude ratings of token narratives
    aiEnabled: num("AI_NARRATIVE", process.env.ANTHROPIC_API_KEY ? 1 : 0) !== 0,
    aiModel: str("AI_MODEL", "claude-opus-5-5"),
    aiMaxPerHour: num("AI_MAX_PER_HOUR", 40),
    aiMinMlScore: num("AI_MIN_ML_SCORE", 0.2), // also rate 45 SOL crossings the model scores at least this high
    rpcHttpUrl: str("RPC_HTTP_URL") || (process.env.RPC_WS_URL || "wss://api.mainnet-beta.solana.com").replace(/^ws/, "http"),

    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || "").trim(),
    telegramChatId: str("TELEGRAM_CHAT_ID"),
    telegramOwnerId: str("TELEGRAM_OWNER_ID"), // can /pause and /resume
    telegramTrades: num("TELEGRAM_TRADES", 1) !== 0, // post every buy / sell
    telegramSummaryMin: num("TELEGRAM_SUMMARY_MIN", 60), // 0 disables periodic summaries
  };
  if (cfg.mode !== "paper") throw new Error("Only MODE=paper is implemented so far.");
  if (!cfg.strategies.length) throw new Error("STRATEGIES is empty");
  for (const n of ["copy", "callout", "callout15"]) if (names.includes(n) && !leaders.size) throw new Error(`strategy ${n} needs COPY_WALLETS`);
  return cfg;
}

export type Config = ReturnType<typeof loadConfig>;

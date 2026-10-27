// Dump risk from the signal lab (python/signals.py): the same 23 measurements of a fresh pump.fun
// token, computed from a TokenBook token, scored by the lab's exported risk model
// (data/signal_models.json): the chance the price halves within 5 min. On held-out days the
// riskiest tenth of moments halved 46% of the time, versus 5% overall. (The lab's buy model found
// no edge once repeated trades were removed, so it is not used.) The model only knows launches we saw (first trade a buy below 36 SOL market cap), on the curve,
// up to 6 h old; for anything else the features are null.
import { existsSync, readFileSync, statSync } from "node:fs";
import type { SmartWallets, Token } from "./checker/tokens";
import { log } from "./log";

const SUPPLY = 1e15; // base units
const WINDOW_MS = 60_000;
const MAX_AGE_MS = 6 * 3600_000;
const LAUNCH_MCAP = 36;

interface Tree { feature: number[]; threshold: number[]; left: number[]; right: number[]; value: number[]; nan_left: number[] }
interface Ensemble { baseline: number; trees: Tree[] }
interface Models {
  features: string[];
  risk: Ensemble;
  meta: Record<string, unknown>;
}

function raw(e: Ensemble, x: number[]): number {
  let z = e.baseline;
  for (const t of e.trees) {
    let n = 0;
    while (t.left[n] !== -1) {
      const v = x[t.feature[n]];
      n = (Number.isFinite(v) ? v <= t.threshold[n] : t.nan_left[n]) ? t.left[n] : t.right[n];
    }
    z += t.value[n];
  }
  return z;
}

export class SignalModels {
  private m: Models | null = null;
  private mtime = 0;

  constructor(private path = "data/signal_models.json") {
    this.reload();
  }

  /** (Re)load the models when the file changed. */
  reload(): void {
    if (!existsSync(this.path)) return;
    const mtime = statSync(this.path).mtimeMs;
    if (mtime === this.mtime) return;
    try {
      this.m = JSON.parse(readFileSync(this.path, "utf8")) as Models;
      this.mtime = mtime;
      log.info(`dump risk model: ${this.m.risk.trees.length} trees, ${JSON.stringify(this.m.meta)}`);
    } catch (e: any) {
      log.warn(`signal models not loaded: ${e.message}`);
    }
  }

  get ready(): boolean {
    return this.m !== null;
  }

  /** Chance (0..1) that the price halves within 5 min. */
  risk(f: Record<string, number>): number {
    return this.m ? 1 / (1 + Math.exp(-raw(this.m.risk, this.m.features.map((k) => f[k])))) : NaN;
  }
}

/** Shared instance for the checker and the site (summarize); picks up a retrained file within a minute. */
let shared: SignalModels | null = null;
let checkedAt = 0;
export function signalModels(): SignalModels {
  shared ??= new SignalModels();
  if (Date.now() - checkedAt > 60_000) {
    checkedAt = Date.now();
    shared.reload();
  }
  return shared;
}

/** Can the models judge this token: a launch we saw, still on the curve, at most 6 h old? */
export function inDomain(tok: Token, now: number): boolean {
  return tok.launch !== null && tok.first.buy && tok.first.mcap <= LAUNCH_MCAP && !tok.migrated && now - tok.firstSeen <= MAX_AGE_MS;
}

/** The lab's measurements at time `now` (trades up to now), named as in python/signals.py; null outside the domain. */
export function signalFeatures(tok: Token, smart: SmartWallets, now: number): Record<string, number> | null {
  if (!inDomain(tok, now)) return null;
  let before = tok.before ?? tok.first.mcap; // market cap at the last trade more than 60 s ago
  let buySol = 0, sellSol = 0, buys = 0, trades = 0, smartSell = 0;
  const buyers = new Set<string>();
  for (const tr of tok.recent) {
    if (tr.t > now) break;
    if (tr.t < now - WINDOW_MS) {
      before = tr.mcap;
      continue;
    }
    trades++;
    if (tr.buy) {
      buySol += tr.sol;
      buys++;
      buyers.add(tr.user);
    } else {
      sellSol += tr.sol;
      if (smart.has(tr.user)) smartSell += tr.sol;
    }
  }
  const dev = tok.first.user;
  const devBal = tok.balances.get(dev) ?? 0;
  const devBought = tok.flows.get(dev)?.[0] ?? 0;
  let early = 0;
  for (const w of tok.bundle.keys()) early += tok.balances.get(w) ?? 0;
  let allBuyers = 0, smartBuyers = 0, smartHold = 0;
  for (const [w, f] of tok.flows) {
    if (f[0] <= 0) continue; // never bought
    allBuyers++;
    if (smart.has(w)) {
      smartBuyers++;
      smartHold += tok.balances.get(w) ?? 0;
    }
  }
  const bals = [...tok.balances.values()];
  const top10 = bals.sort((a, b) => b - a).slice(0, 10).reduce((a, b) => a + b, 0);
  const pct = (units: number) => (100 * units) / SUPPLY;
  return {
    age_s: (now - tok.firstSeen) / 1000,
    mcap: tok.mcap,
    ret_60s: tok.mcap / before - 1,
    from_peak: tok.mcap / tok.ath - 1,
    buy_sol_60s: buySol,
    sell_sol_60s: sellSol,
    net_sol_60s: buySol - sellSol,
    trades_60s: trades,
    buyers_60s: buyers.size,
    buy_share_60s: buySol + sellSol ? buySol / (buySol + sellSol) : 0.5,
    avg_buy_60s: buys ? buySol / buys : 0,
    trades: tok.trades,
    buyers: allBuyers,
    volume: tok.buySol + tok.sellSol,
    holders: bals.filter((b) => b > 1e9).length,
    top10_pct: pct(top10),
    dev_buy_sol: tok.first.sol,
    dev_hold_pct: pct(devBal),
    dev_sold_pct: devBought ? 100 * (1 - devBal / devBought) : 0,
    early_hold_pct: pct(early),
    smart_buyers: smartBuyers,
    smart_hold_pct: pct(smartHold),
    smart_sell_60s: smartSell,
  };
}

/** Dump risk (0..1) for a token now, or null when the models can't judge it. */
export function dumpRisk(tok: Token, smart: SmartWallets, now: number): number | null {
  const m = signalModels();
  if (!m.ready) return null;
  const f = signalFeatures(tok, smart, now);
  return f ? m.risk(f) : null;
}

// Lightweight state for every bonding-curve token we see trade, not just new launches.
// Used by the revival strategy and the snapshot recorder.
import { mcapSol, toSol } from "./pump/curve";
import type { CreateEvent, TradeEvent } from "./pump/events";

const MAX_BUYERS = 1_000; // cap per token to bound memory
const HIST_FROM_MCAP = 25; // keep per-trade history only for tokens that got this far
const HIST_MS = 60 * 60_000;
const HIST_MAX = 3_000;
const MAX_WALLETS = 3_000; // per token, for holder balances

/** One trade, kept for feature calculation (market cap after the trade). */
export interface HistTrade { t: number; m: number; sol: number; buy: boolean; user: string }
const IDLE_PRUNE_MS = 60 * 60_000;

export interface MintState {
  mint: string;
  firstSeenAt: number;
  createdAt: number | null; // known only if we saw the create event
  create: CreateEvent | null;
  mcap: number;
  prevMcap: number; // before the latest trade
  athMcap: number; // highest since we started seeing it
  trades: number;
  buyers: Set<string>;
  devSold: boolean;
  lastTradeAt: number;
  last: TradeEvent;
  minutes: { minute: number; buySol: number; sellSol: number; trades: number }[]; // last 5 minutes
  hist: HistTrade[]; // last 60 minutes, once mcap reached HIST_FROM_MCAP
  firstAt30: number | null; // when mcap first reached 30 SOL (while we watched)
  totalBuySol: number;
  totalSellSol: number;
  balances: Map<string, bigint>; // wallet -> tokens, from the trades we saw (transfers are invisible)
}

export class Market {
  readonly startedAt = Date.now();
  private mints = new Map<string, MintState>();
  private pendingCreates = new Map<string, { ev: CreateEvent; at: number }>(); // launched, not traded yet

  onCreate(ev: CreateEvent): void {
    this.pendingCreates.set(ev.mint, { ev, at: Date.now() });
  }

  onTrade(t: TradeEvent): MintState {
    const now = Date.now();
    let s = this.mints.get(t.mint);
    const m = mcapSol(t.virtualSolReserves, t.virtualTokenReserves);
    if (!s) {
      const pc = this.pendingCreates.get(t.mint);
      this.pendingCreates.delete(t.mint);
      s = {
        mint: t.mint, firstSeenAt: now, createdAt: pc?.at ?? null, create: pc?.ev ?? null,
        mcap: m, prevMcap: m, athMcap: m, trades: 0, buyers: new Set(), devSold: false,
        lastTradeAt: now, last: t, minutes: [], hist: [], firstAt30: null, totalBuySol: 0, totalSellSol: 0,
        balances: new Map(),
      };
      this.mints.set(t.mint, s);
    }
    s.prevMcap = s.mcap;
    s.mcap = m;
    s.athMcap = Math.max(s.athMcap, m);
    s.trades++;
    if (t.isBuy && s.buyers.size < MAX_BUYERS) s.buyers.add(t.user);
    if (!t.isBuy && s.create && (t.user === s.create.user || t.user === s.create.creator)) s.devSold = true;
    s.lastTradeAt = now;
    s.last = t;
    const sol = toSol(t.solAmount);
    if (t.isBuy) s.totalBuySol += sol;
    else s.totalSellSol += sol;
    const bal = (s.balances.get(t.user) ?? 0n) + (t.isBuy ? t.tokenAmount : -t.tokenAmount);
    if (bal > 0n) {
      if (s.balances.has(t.user) || s.balances.size < MAX_WALLETS) s.balances.set(t.user, bal);
    } else s.balances.delete(t.user);
    if (s.firstAt30 === null && m >= 30) s.firstAt30 = now;
    if (s.hist.length || m >= HIST_FROM_MCAP) {
      s.hist.push({ t: now, m, sol, buy: t.isBuy, user: t.user });
      while (s.hist.length && (s.hist[0].t < now - HIST_MS || s.hist.length > HIST_MAX)) s.hist.shift();
    }

    const minute = Math.floor(now / 60_000);
    let b = s.minutes.at(-1);
    if (!b || b.minute !== minute) s.minutes.push((b = { minute, buySol: 0, sellSol: 0, trades: 0 }));
    while (s.minutes.length && s.minutes[0].minute <= minute - 5) s.minutes.shift();
    b.trades++;
    if (t.isBuy) b.buySol += toSol(t.solAmount);
    else b.sellSol += toSol(t.solAmount);
    return s;
  }

  get(mint: string): MintState | undefined {
    return this.mints.get(mint);
  }

  /** Token age, or a lower bound when we never saw the launch (it predates the bot). */
  ageSec(s: MintState): { sec: number; exact: boolean } {
    if (s.createdAt !== null) return { sec: (Date.now() - s.createdAt) / 1000, exact: true };
    return { sec: (Date.now() - this.startedAt) / 1000, exact: false };
  }

  /** Volume over the last 5 minutes. */
  recent(s: MintState): { buySol: number; sellSol: number; trades: number } {
    const minute = Math.floor(Date.now() / 60_000);
    const live = s.minutes.filter((b) => b.minute > minute - 5);
    return {
      buySol: live.reduce((a, b) => a + b.buySol, 0),
      sellSol: live.reduce((a, b) => a + b.sellSol, 0),
      trades: live.reduce((a, b) => a + b.trades, 0),
    };
  }

  prune(keep: (mint: string) => boolean): void {
    const cutoff = Date.now() - IDLE_PRUNE_MS;
    for (const [mint, s] of this.mints) if (s.lastTradeAt < cutoff && !keep(mint)) this.mints.delete(mint);
    for (const mint of this.pendingCreates.keys()) {
      if (this.pendingCreates.size <= 5_000) break;
      this.pendingCreates.delete(mint); // oldest first
    }
  }

  get size(): number {
    return this.mints.size;
  }
}

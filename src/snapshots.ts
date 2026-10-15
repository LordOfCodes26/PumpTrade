// Record every token that crosses a market-cap level (default 45 SOL, where the copied leader
// tends to buy): what it looked like at the crossing, whether a leader bought it, and what
// happened over the next horizonMin minutes. Rows go to data/snapshots.csv once that time is over.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { Market, MintState } from "./market";

const LOG = "data/snapshots.csv";
const RECROSS_MS = 30 * 60_000; // record the same token again only after this
const LEADER_BEFORE_MS = 60_000; // a leader buy this long before the crossing counts (it may *be* the crossing)

const COLUMNS = [
  "crossed_at", "mint", "symbol", "age_sec", "age_exact", "mcap", "ath_mcap_seen", "drawdown_from_ath_pct",
  "trades_5m", "buy_sol_5m", "sell_sol_5m", "unique_buyers_seen", "dev_sold",
  "leader_bought", "leader_delay_sec", "horizon_min", "max_mcap", "min_mcap", "first_hit", "complete",
];

interface Pending {
  at: number;
  row: Record<string, string | number>;
  maxMcap: number;
  minMcap: number;
  firstHit: string; // "up" (reached upMcap), "down" (fell to downMcap), "" = neither yet
  leaderDelay: number | null;
}

export class SnapshotRecorder {
  private pending = new Map<string, Pending>();
  private lastCross = new Map<string, number>();
  private lastLeaderBuy = new Map<string, number>();
  private readonly horizonMs: number;

  constructor(
    private market: Market,
    private crossMcap: number,
    private upMcap: number, // outcome levels, e.g. 300 (take profit) and 30 (stop)
    private downMcap: number,
    private horizonMin = 360, // slowcooks: the leader's picks rarely resolve within an hour
  ) {
    this.horizonMs = horizonMin * 60_000;
    mkdirSync("data", { recursive: true });
    if (!existsSync(LOG)) writeFileSync(LOG, COLUMNS.join(",") + "\n");
  }

  onLeaderBuy(mint: string): void {
    const now = Date.now();
    this.lastLeaderBuy.set(mint, now);
    const p = this.pending.get(mint);
    if (p && p.leaderDelay === null) p.leaderDelay = (now - p.at) / 1000;
  }

  onTrade(s: MintState): void {
    const now = Date.now();
    const p = this.pending.get(s.mint);
    if (p) {
      p.maxMcap = Math.max(p.maxMcap, s.mcap);
      p.minMcap = Math.min(p.minMcap, s.mcap);
      if (!p.firstHit && s.mcap >= this.upMcap) p.firstHit = "up";
      if (!p.firstHit && s.mcap <= this.downMcap) p.firstHit = "down";
    }
    const crossed = s.prevMcap < this.crossMcap && s.mcap >= this.crossMcap;
    if (!crossed || p || now - (this.lastCross.get(s.mint) ?? 0) < RECROSS_MS) return;
    this.lastCross.set(s.mint, now);

    const age = this.market.ageSec(s);
    const recent = this.market.recent(s);
    const leaderAt = this.lastLeaderBuy.get(s.mint);
    this.pending.set(s.mint, {
      at: now,
      maxMcap: s.mcap,
      minMcap: s.mcap,
      firstHit: "",
      leaderDelay: leaderAt !== undefined && now - leaderAt <= LEADER_BEFORE_MS ? (leaderAt - now) / 1000 : null,
      row: {
        crossed_at: new Date(now).toISOString().slice(0, 19) + "Z",
        mint: s.mint,
        symbol: (s.create?.symbol ?? "").replace(/[",\n]/g, " "),
        age_sec: age.sec.toFixed(0),
        age_exact: age.exact ? 1 : 0,
        mcap: s.mcap.toFixed(1),
        ath_mcap_seen: s.athMcap.toFixed(1),
        drawdown_from_ath_pct: ((s.mcap / s.athMcap - 1) * 100).toFixed(1),
        trades_5m: recent.trades,
        buy_sol_5m: recent.buySol.toFixed(2),
        sell_sol_5m: recent.sellSol.toFixed(2),
        unique_buyers_seen: s.buyers.size,
        dev_sold: s.create ? (s.devSold ? 1 : 0) : "",
      },
    });
  }

  /** Write snapshots whose hour is over (or all of them on shutdown, marked incomplete). */
  flush(all = false): void {
    const now = Date.now();
    for (const [mint, p] of this.pending) {
      if (!all && now - p.at < this.horizonMs) continue;
      const row = {
        ...p.row,
        leader_bought: p.leaderDelay !== null ? 1 : 0,
        leader_delay_sec: p.leaderDelay !== null ? p.leaderDelay.toFixed(0) : "",
        horizon_min: this.horizonMin,
        max_mcap: p.maxMcap.toFixed(1),
        min_mcap: p.minMcap.toFixed(1),
        first_hit: p.firstHit || "neither",
        complete: now - p.at >= this.horizonMs ? 1 : 0,
      };
      appendFileSync(LOG, COLUMNS.map((c) => String((row as any)[c] ?? "")).join(",") + "\n");
      this.pending.delete(mint);
    }
    for (const [mint, at] of this.lastLeaderBuy) if (now - at > this.horizonMs) this.lastLeaderBuy.delete(mint);
    for (const [mint, at] of this.lastCross) if (now - at > this.horizonMs) this.lastCross.delete(mint);
  }

  isPending(mint: string): boolean {
    return this.pending.has(mint);
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}

// Open positions, exit rules and a CSV trade log.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { StrategyParams } from "./config";
import { mcapSol } from "./pump/curve";
import type { TradeEvent } from "./pump/events";

export class Position {
  readonly openedAt = Date.now();
  stopMcap = 0; // per-position stop level in market cap (0 = none)
  leader = ""; // copy / callout: the wallet this position follows
  readonly entryMcap: number;
  highMcap: number; // highest market cap seen while held (for the trailing stop)
  closing = false; // a full sell is scheduled (paper fills wait like a real transaction)

  constructor(
    readonly mint: string,
    readonly symbol: string,
    public tokens: bigint, // reduced by partial sells
    public costSol: number, // cost basis of the tokens still held
    public state: TradeEvent, // latest curve state seen for this mint
    readonly reason: string,
  ) {
    this.entryMcap = mcapSol(state.virtualSolReserves, state.virtualTokenReserves);
    this.highMcap = this.entryMcap;
  }

  holdSec(): number {
    return (Date.now() - this.openedAt) / 1000;
  }
}

export interface ClosedTrade {
  mint: string;
  symbol: string;
  pnlSol: number;
  pnlPct: number;
  exit: string; // exit type, e.g. "stop loss"
  strategy: string;
  closedAt: number;
}

export interface Stats {
  n: number;
  winRate: number;
  pnlSol: number;
  profitFactor: number;
  best: ClosedTrade | null;
  worst: ClosedTrade | null;
}

const csv = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

export class Tracker {
  positions = new Map<string, Position>();
  closed = 0;
  wins = 0;
  realizedSol = 0;
  history: ClosedTrade[] = [];
  readonly logPath: string;

  constructor(private p: StrategyParams) {
    this.logPath = `data/trades_${p.name}.csv`;
    mkdirSync("data", { recursive: true });
    if (!existsSync(this.logPath)) {
      writeFileSync(this.logPath, "closed_at,mint,symbol,cost_sol,proceeds_sol,pnl_sol,pnl_pct,hold_sec,entry_reason,exit_reason\n");
    }
  }

  exitReason(pos: Position, valueSol: number, graduated: boolean): string | null {
    const pct = (valueSol / pos.costSol - 1) * 100;
    const p = `${pct >= 0 ? "+" : ""}${pct.toFixed(0)}%`;
    if (graduated && !this.p.holdThroughMigration) return `migration ${p}`;
    const mcap = mcapSol(pos.state.virtualSolReserves, pos.state.virtualTokenReserves);
    if (this.p.takeProfitMcapSol && mcap >= this.p.takeProfitMcapSol) return `take profit ${p}`;
    if (this.p.stopMcapSol && mcap <= this.p.stopMcapSol) return `stop loss ${p}`;
    if (pos.stopMcap && mcap <= pos.stopMcap) return `stop loss ${p}`;
    pos.highMcap = Math.max(pos.highMcap, mcap);
    const { trailAfterX, trailPct } = this.p;
    if (trailAfterX && trailPct && pos.highMcap >= pos.entryMcap * trailAfterX && mcap <= pos.highMcap * (1 - trailPct / 100)) {
      return `trailing stop ${p}`;
    }
    if (this.p.takeProfitPct && pct >= this.p.takeProfitPct) return `take profit ${p}`;
    if (this.p.stopLossPct && pct <= -this.p.stopLossPct) return `stop loss ${p}`;
    if (this.p.maxHoldSec && pos.holdSec() >= this.p.maxHoldSec) return `max hold ${p}`;
    return null;
  }

  close(pos: Position, proceedsSol: number, reason: string): number {
    this.positions.delete(pos.mint);
    return this.record(pos, pos.costSol, proceedsSol, reason);
  }

  /** Sell part of a position: `tokens` out of pos.tokens. Logged as its own trade row. */
  closePart(pos: Position, tokens: bigint, proceedsSol: number, reason: string): number {
    const cost = pos.costSol * (Number(tokens) / Number(pos.tokens));
    pos.tokens -= tokens;
    pos.costSol -= cost;
    return this.record(pos, cost, proceedsSol, reason);
  }

  private record(pos: Position, costSol: number, proceedsSol: number, reason: string): number {
    const pnl = proceedsSol - costSol;
    this.closed++;
    if (pnl > 0) this.wins++;
    this.realizedSol += pnl;
    const pnlPct = (proceedsSol / costSol - 1) * 100;
    this.history.push({
      mint: pos.mint, symbol: pos.symbol, pnlSol: pnl, pnlPct,
      exit: reason.split(" · ")[0].replace(/\s*[+-]\d+%$/, ""), strategy: this.p.name, closedAt: Date.now(),
    });
    const row = [
      new Date().toISOString().slice(0, 19) + "Z", pos.mint, pos.symbol,
      costSol.toFixed(4), proceedsSol.toFixed(4), pnl.toFixed(4),
      pnlPct.toFixed(1), pos.holdSec().toFixed(0), pos.reason, reason,
    ];
    appendFileSync(this.logPath, row.map(csv).join(",") + "\n");
    return pnl;
  }

  /** Stats over trades closed at or after `sinceMs` (default: whole session). */
  stats(sinceMs = 0): Stats {
    const ts = this.history.filter((t) => t.closedAt >= sinceMs);
    const grossWin = ts.filter((t) => t.pnlSol > 0).reduce((a, t) => a + t.pnlSol, 0);
    const grossLoss = -ts.filter((t) => t.pnlSol <= 0).reduce((a, t) => a + t.pnlSol, 0);
    const byPct = [...ts].sort((a, b) => b.pnlPct - a.pnlPct);
    return {
      n: ts.length,
      winRate: ts.length ? (ts.filter((t) => t.pnlSol > 0).length / ts.length) * 100 : 0,
      pnlSol: ts.reduce((a, t) => a + t.pnlSol, 0),
      profitFactor: grossLoss ? grossWin / grossLoss : grossWin ? Infinity : NaN,
      best: byPct[0] ?? null,
      worst: byPct[byPct.length - 1] ?? null,
    };
  }

  summary(): string {
    const wr = this.closed ? `${((this.wins / this.closed) * 100).toFixed(0)}%` : "-";
    const r = this.realizedSol;
    return `closed=${this.closed} win_rate=${wr} realized=${r >= 0 ? "+" : ""}${r.toFixed(4)} SOL open=${this.positions.size}`;
  }
}

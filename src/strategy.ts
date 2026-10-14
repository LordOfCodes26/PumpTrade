// Entry signal: watch each new token during its first seconds and enter on early momentum.
import type { Config } from "./config";
import { curveProgress, toSol } from "./pump/curve";
import type { CreateEvent, TradeEvent } from "./pump/events";

export class TokenWatch {
  readonly createdAt = Date.now();
  devBuySol = 0;
  buys = 0;
  buyers = new Set<string>();
  netInflowSol = 0;
  lastTrade: TradeEvent | null = null;
  decided = false; // entered or rejected; never re-evaluate

  constructor(readonly create: CreateEvent, readonly createSig: string) {}

  ageSec(): number {
    return (Date.now() - this.createdAt) / 1000;
  }

  onTrade(sig: string, t: TradeEvent): void {
    const sol = toSol(t.solAmount);
    if (sig === this.createSig && t.user === this.create.user) {
      this.devBuySol += sol; // creator's own buy bundled into the launch tx
    } else if (t.isBuy) {
      this.buys++;
      this.buyers.add(t.user);
    }
    this.netInflowSol += t.isBuy ? sol : -sol;
    this.lastTrade = t;
  }
}

export type Decision = { enter: boolean; reason: string };
const WAIT: Decision = { enter: false, reason: "" };

export class Strategy {
  constructor(private cfg: Config) {}

  expired(w: TokenWatch): boolean {
    return w.ageSec() > this.cfg.watchWindowSec;
  }

  /** An empty reason means "no decision yet, keep watching". */
  evaluate(w: TokenWatch): Decision {
    const c = this.cfg;
    const t = w.lastTrade;
    if (w.decided || !t) return WAIT;
    if (!w.create.solQuoted) return { enter: false, reason: "not SOL-quoted" };
    if (w.create.mayhem) return { enter: false, reason: "mayhem mode" };
    if (w.devBuySol > c.maxDevBuySol) return { enter: false, reason: `dev bought ${w.devBuySol.toFixed(2)} SOL` };
    if (curveProgress(t.realTokenReserves) > c.maxCurveProgress) return { enter: false, reason: "curve too far along" };
    if (w.ageSec() < c.minTokenAgeSec) return WAIT; // too early to tell
    if (w.buys >= c.minBuys && w.buyers.size >= c.minUniqueBuyers && w.netInflowSol >= c.minNetSolInflow) {
      return {
        enter: true,
        reason: `${w.buys} buys / ${w.buyers.size} buyers / ${w.netInflowSol >= 0 ? "+" : ""}${w.netInflowSol.toFixed(2)} SOL in ${w.ageSec().toFixed(0)}s`,
      };
    }
    return WAIT;
  }
}

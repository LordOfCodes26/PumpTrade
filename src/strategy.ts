// Entry signals. Every new token gets one TokenWatch; each strategy evaluates it on every trade
// until it enters, rejects it, or the token is older than the strategy's window.
import type { StrategyParams } from "./config";
import { curveProgress, mcapSol, toSol } from "./pump/curve";
import type { CreateEvent, TradeEvent } from "./pump/events";

export class TokenWatch {
  readonly createdAt = Date.now();
  devBuySol = 0;
  devSold = false;
  buys = 0;
  buyers = new Set<string>();
  netInflowSol = 0;
  bundleTokens = 0n; // tokens bought by wallets other than the creator (sniper: before its decision)
  lastTrade: TradeEvent | null = null;
  decidedBy = new Set<string>(); // strategies that entered or rejected; never re-evaluated by them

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
      if (t.user !== this.create.user && t.user !== this.create.creator) this.bundleTokens += t.tokenAmount;
    }
    if (!t.isBuy && (t.user === this.create.user || t.user === this.create.creator)) this.devSold = true;
    this.netInflowSol += t.isBuy ? sol : -sol;
    this.lastTrade = t;
  }
}

export type Decision = { enter: boolean; reason: string };
const WAIT: Decision = { enter: false, reason: "" };
const reject = (reason: string): Decision => ({ enter: false, reason });

export class Strategy {
  constructor(readonly p: StrategyParams) {}

  get name(): string {
    return this.p.name;
  }

  expired(w: TokenWatch): boolean {
    return w.ageSec() > this.p.maxAgeSec;
  }

  /** An empty reason means "no decision yet, keep watching". */
  evaluate(w: TokenWatch): Decision {
    const p = this.p;
    const t = w.lastTrade;
    if (w.decidedBy.has(p.name) || !t || this.expired(w)) return WAIT;
    if (!w.create.solQuoted) return reject("not SOL-quoted");
    if (w.create.mayhem) return reject("mayhem mode");
    if (w.devBuySol > p.maxDevBuySol) return reject(`dev bought ${w.devBuySol.toFixed(2)} SOL`);
    if (p.rejectIfDevSold && w.devSold) return reject("dev sold");
    if (curveProgress(t.realTokenReserves) > p.maxCurveProgress) return reject("curve too far along");

    if (w.ageSec() < p.minAgeSec) return WAIT; // too early to tell
    const mcap = mcapSol(t.virtualSolReserves, t.virtualTokenReserves);
    if ((p.minMcapSol && mcap < p.minMcapSol) || (p.maxMcapSol && mcap > p.maxMcapSol)) return WAIT;
    if (w.buys < p.minBuys || w.buyers.size < p.minUniqueBuyers || w.netInflowSol < p.minNetSolInflow) return WAIT;

    const inflow = `${w.netInflowSol >= 0 ? "+" : ""}${w.netInflowSol.toFixed(2)}`;
    return {
      enter: true,
      reason: `${w.buys} buys / ${w.buyers.size} buyers / ${inflow} SOL in ${w.ageSec().toFixed(0)}s · mcap ${mcap.toFixed(0)} SOL${w.devSold ? " · dev sold" : ""}`,
    };
  }
}

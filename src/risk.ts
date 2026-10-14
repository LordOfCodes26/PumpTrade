import type { StrategyParams } from "./config";

const today = () => new Date().toISOString().slice(0, 10);

export class RiskManager {
  private day = today();
  realizedToday = 0;

  constructor(private p: StrategyParams) {}

  recordPnl(pnlSol: number): void {
    this.rollDay();
    this.realizedToday += pnlSol;
  }

  canOpen(openPositions: number, balanceSol: number): { ok: boolean; why: string } {
    this.rollDay();
    if (this.realizedToday <= -this.p.dailyLossLimitSol) return { ok: false, why: "daily loss limit hit" };
    if (openPositions >= this.p.maxOpenPositions) return { ok: false, why: "max open positions" };
    if (balanceSol < this.p.buySizeSol) return { ok: false, why: "insufficient balance" };
    return { ok: true, why: "" };
  }

  private rollDay(): void {
    if (today() !== this.day) {
      this.day = today();
      this.realizedToday = 0;
    }
  }
}

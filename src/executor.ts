// Order execution. Only paper (simulated) fills for now; live trading will use OnlinePumpSdk.
import { solOutForTokens, toLamports, toSol, tokensOutForSol } from "./pump/curve";
import type { TradeEvent } from "./pump/events";

/** Fills against the latest observed curve reserves, minus the trade's real fees and a slippage penalty. */
export class PaperExecutor {
  balanceSol: number;

  constructor(startBalanceSol: number, private slippageBps: number) {
    this.balanceSol = startBalanceSol;
  }

  private haircut(amount: bigint): bigint {
    return (amount * BigInt(10_000 - this.slippageBps)) / 10_000n;
  }

  buy(state: TradeEvent, sol: number): bigint {
    const tokens = tokensOutForSol(toLamports(sol), state.virtualSolReserves, state.virtualTokenReserves, state.feeBps);
    this.balanceSol -= sol;
    return this.haircut(tokens);
  }

  quoteSell(state: TradeEvent, tokens: bigint): number {
    const lamports = solOutForTokens(tokens, state.virtualSolReserves, state.virtualTokenReserves, state.feeBps);
    return toSol(this.haircut(lamports));
  }

  sell(state: TradeEvent, tokens: bigint): number {
    const sol = this.quoteSell(state, tokens);
    this.balanceSol += sol;
    return sol;
  }
}

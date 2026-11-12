// Pure paper-trading maths for the Polymarket BTC 5-minute bot: fills, fees, signal and stats.
export type Level = [price: number, size: number];
export type Side = "up" | "down";

export interface Entry {
  start: number; // window start, unix seconds
  side: Side;
  ret: number; // Binance move over the previous 5-minute window
  shares: number;
  vwap: number;
  fee: number;
  cost: number; // shares * vwap + fee
  signalT: number;
  fillT: number;
}

export interface Result {
  start: number;
  winner: Side;
  priceToBeat: number | null;
  finalPrice: number | null;
  volume: number | null;
}

/** Buy `shares` as a taker by walking the asks (lowest first); null if the book is too thin. */
export function walkAsks(asks: Level[], shares: number, feeRate: number) {
  let left = shares;
  let paid = 0;
  let fee = 0;
  for (const [price, size] of asks) {
    const take = Math.min(left, size);
    paid += take * price;
    fee += take * feeRate * price * (1 - price);
    left -= take;
    if (left <= 1e-9) return { vwap: paid / shares, fee, cost: paid + fee };
  }
  return null;
}

/** After a big move, bet on the opposite direction. */
export function reversalSide(ret: number, threshold: number): Side | null {
  if (Math.abs(ret) <= threshold) return null;
  return ret > 0 ? "down" : "up";
}

export const tradePnl = (e: Entry, winner: Side) => (e.side === winner ? e.shares : 0) - e.cost;

export function summarize(entries: Entry[], results: Result[]) {
  const winners = new Map(results.map((r) => [r.start, r.winner]));
  let settled = 0, wins = 0, cost = 0, pnl = 0, fees = 0;
  for (const e of entries) {
    const w = winners.get(e.start);
    if (!w) continue;
    settled++;
    if (e.side === w) wins++;
    cost += e.cost;
    fees += e.fee;
    pnl += tradePnl(e, w);
  }
  const shares = entries.filter((e) => winners.has(e.start)).reduce((s, e) => s + e.shares, 0);
  return {
    settled,
    open: entries.length - settled,
    wins,
    winRate: settled ? wins / settled : 0,
    breakEven: shares ? cost / shares : 0, // win rate needed at the prices actually paid
    pnl,
    fees,
    roi: cost ? pnl / cost : 0,
  };
}

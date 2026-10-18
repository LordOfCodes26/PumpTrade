// Measurements of a token at the moment it crosses the snapshot level, used to work out how the
// leader chooses tokens. Trade-history features exclude the leader wallets' own trades, so a
// pick is described as it looked *before* the leader bought.
import type { Market, MintState } from "./market";

const TOTAL_SUPPLY = 1_000_000_000; // pump.fun tokens, whole tokens

/** Trade-history features (numbers; NaN when not available). */
export function historyFeatures(s: MintState, exclude: Set<string>): Record<string, number> {
  const now = Date.now();
  const h = s.hist.filter((x) => !exclude.has(x.user));
  const win = (min: number) => h.filter((x) => x.t >= now - min * 60_000);
  const f: Record<string, number> = {};
  for (const min of [5, 15, 60]) {
    const w = win(min);
    f[`trades_${min}m`] = w.length;
    f[`buy_sol_${min}m`] = round(w.filter((x) => x.buy).reduce((a, x) => a + x.sol, 0));
    f[`sell_sol_${min}m`] = round(w.filter((x) => !x.buy).reduce((a, x) => a + x.sol, 0));
    f[`traders_${min}m`] = new Set(w.map((x) => x.user)).size;
  }
  const buys15 = win(15).filter((x) => x.buy);
  f.max_buy_15m = round(Math.max(0, ...buys15.map((x) => x.sol)));
  f.avg_buy_15m = buys15.length ? round(buys15.reduce((a, x) => a + x.sol, 0) / buys15.length) : NaN;
  // Market cap N minutes ago: last recorded trade at or before that time.
  for (const min of [5, 15, 30, 60]) {
    const before = h.filter((x) => x.t <= now - min * 60_000);
    f[`mcap_${min}m_ago`] = before.length ? round(before[before.length - 1].m) : NaN;
  }
  f.min_mcap_60m = h.length ? round(Math.min(...h.map((x) => x.m))) : NaN;
  f.min_since_30 = s.firstAt30 !== null ? round((now - s.firstAt30) / 60_000) : NaN;
  f.total_buy_sol = round(s.totalBuySol);
  f.total_sell_sol = round(s.totalSellSol);
  f.total_trades = s.trades;
  return f;
}

const round = (x: number) => Math.round(x * 100) / 100;

/**
 * Holder concentration from wallet balances built up from the trades we saw (the public RPC
 * blocks getTokenLargestAccounts). Complete only for tokens whose launch we saw; tokens moved by
 * plain transfers are invisible. Leader wallets are excluded.
 */
export function holderFeatures(s: MintState, exclude: Set<string>): Record<string, number> {
  const amounts = [...s.balances].filter(([w]) => !exclude.has(w)).map(([, b]) => Number(b) / 1e6).sort((a, b) => b - a);
  const pct = (x: number) => round((x / TOTAL_SUPPLY) * 100);
  const f: Record<string, number> = {
    holders: amounts.length,
    top1_pct: pct(amounts[0] ?? 0),
    top10_pct: pct(amounts.slice(0, 10).reduce((a, x) => a + x, 0)),
    holders_over_1pct: amounts.filter((x) => x >= TOTAL_SUPPLY * 0.01).length,
  };
  if (s.create) {
    const dev = (s.balances.get(s.create.user) ?? 0n) + (s.create.creator !== s.create.user ? s.balances.get(s.create.creator) ?? 0n : 0n);
    f.dev_hold_pct = pct(Number(dev) / 1e6);
  }
  return f;
}

/** Socials from the token's metadata file (only known for tokens whose launch we saw). */
export async function metadataFeatures(uri: string): Promise<Record<string, number>> {
  // ipfs.io no longer serves plain requests; pump.fun's own gateway does.
  const cid = uri.match(/\/ipfs\/([^/?#]+)/)?.[1];
  const res = await fetch(cid ? `https://pump.mypinata.cloud/ipfs/${cid}` : uri, { signal: AbortSignal.timeout(8_000) });
  const j: any = await res.json();
  const has = (k: string) => (typeof j[k] === "string" && j[k].trim() ? 1 : 0);
  return {
    has_twitter: has("twitter"),
    has_website: has("website"),
    has_telegram: has("telegram"),
    desc_len: typeof j.description === "string" ? j.description.length : 0,
  };
}

/**
 * All numeric measurements at a crossing, named like the data/snapshots.csv columns. Used by the
 * snapshot recorder and by the ml strategy, so the live model sees exactly what it was trained on.
 */
export function crossingFeatures(s: MintState, market: Market, exclude: Set<string>): Record<string, number> {
  const age = market.ageSec(s);
  const hist = historyFeatures(s, exclude);
  const f: Record<string, number> = {
    age_sec: Math.round(age.sec),
    age_exact: age.exact ? 1 : 0,
    mcap: Math.round(s.mcap * 10) / 10,
    unique_buyers_seen: s.buyers.size,
    trades_5m_x: hist.trades_5m,
    buy_sol_5m_x: hist.buy_sol_5m,
    sell_sol_5m_x: hist.sell_sol_5m,
    ...holderFeatures(s, exclude),
  };
  for (const [k, v] of Object.entries(hist)) if (!/_5m$/.test(k) || k === "traders_5m") f[k] = v;
  return f;
}

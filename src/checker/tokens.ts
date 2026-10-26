// State of every pump.fun token for the checker bot: holders, launch buyers (bundles), the dev,
// recent trades and selling pressure. Every update takes an explicit timestamp, so the state can be
// rebuilt from the raw trade log (data/trades_raw/) and the launch log after a restart.
import { appendFile, createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { log } from "../log";

const SUPPLY = 1e15; // 1B tokens in base units (6 decimals)
const LAUNCH_MS = 1_000; // buys this soon after the create event count as launch (bundle) buys
const PRESSURE_MS = 60_000;
const RECENT_MS = 60 * 60_000;
const IDLE_MS = 24 * 3600_000; // forget tokens without trades for this long
const LAUNCH_DIR = "data/checker/launches";
// Bonding curve: constant product over virtual reserves, starting at 30 SOL / 1.073B tokens.
const CURVE_K = 30 * 1_073_000_000;
const CURVE_REAL_TOKENS = 793_100_000;

/** Curve progress (0..1) from the market cap in SOL. */
export const progressFromMcap = (mcap: number) =>
  Math.min(1, Math.max(0, 1 - (Math.sqrt(CURVE_K / (mcap / 1e9)) - (1_073_000_000 - CURVE_REAL_TOKENS)) / CURVE_REAL_TOKENS));

export interface Trade {
  t: number;
  user: string;
  buy: boolean;
  sol: number;
  tokens: number; // base units
  mcap: number; // SOL, after the trade
}

export interface Launch {
  t: number;
  mint: string;
  name: string;
  symbol: string;
  uri: string;
  creator: string;
  user: string;
}

export interface Token {
  mint: string;
  launch: Launch | null; // null when we did not see the create event
  name: string;
  symbol: string;
  firstSeen: number;
  lastT: number;
  mcap: number;
  ath: number;
  migrated: boolean;
  balances: Map<string, number>; // wallet -> tokens, from the trades we saw
  bundle: Map<string, number>; // launch buyers (not the dev) -> tokens held at the end of the launch window
  devBought: number;
  devSold: number; // SOL
  recent: Trade[]; // last 60 minutes
  before: number | null; // market cap at the last trade older than `recent`
  buySol: number;
  sellSol: number;
  trades: number;
}

export type SmartWallets = Map<string, [pnl: number, closed: number, winRate: number, flip: number]>;

/** What happened on one trade, for watchlist alerts. */
export interface TradeNews {
  tok: Token;
  trade: Trade;
  heldBefore: number; // the trader's balance before this trade
}

export class TokenBook {
  private tokens = new Map<string, Token>();
  private launches = new Map<string, Launch>(); // create events whose first trade is still to come
  smart: SmartWallets = new Map();
  private smartMtime = 0;

  constructor() {
    mkdirSync(LAUNCH_DIR, { recursive: true });
  }

  get(mint: string): Token | undefined {
    return this.tokens.get(mint);
  }

  get size(): number {
    return this.tokens.size;
  }

  onCreate(l: Launch, record = true): void {
    this.launches.set(l.mint, l);
    const tok = this.tokens.get(l.mint);
    if (tok && !tok.launch) Object.assign(tok, { launch: l, name: l.name, symbol: l.symbol });
    if (record) appendFile(`${LAUNCH_DIR}/${new Date(l.t).toISOString().slice(0, 10)}.jsonl`, JSON.stringify(l) + "\n", () => {});
  }

  onTrade(mint: string, tr: Trade, amm: boolean): TradeNews {
    let tok = this.tokens.get(mint);
    if (!tok) {
      const l = this.launches.get(mint) ?? null;
      this.launches.delete(mint);
      tok = {
        mint, launch: l, name: l?.name ?? "", symbol: l?.symbol ?? "", firstSeen: tr.t, lastT: tr.t, mcap: tr.mcap, ath: tr.mcap,
        migrated: false, balances: new Map(), bundle: new Map(), devBought: 0, devSold: 0, recent: [], before: null, buySol: 0, sellSol: 0, trades: 0,
      };
      this.tokens.set(mint, tok);
    }
    const heldBefore = tok.balances.get(tr.user) ?? 0;
    const bal = heldBefore + (tr.buy ? tr.tokens : -tr.tokens);
    if (bal > 0) tok.balances.set(tr.user, bal);
    else tok.balances.delete(tr.user);

    const l = tok.launch;
    const isDev = l !== null && (tr.user === l.creator || tr.user === l.user);
    if (isDev) {
      if (tr.buy) tok.devBought += tr.tokens;
      else tok.devSold += tr.sol;
    } else if (l && tr.t - l.t <= LAUNCH_MS && (tr.buy || tok.bundle.has(tr.user))) {
      tok.bundle.set(tr.user, Math.max(0, bal)); // what it holds when the launch window ends
    }

    tok.lastT = tr.t;
    tok.mcap = tr.mcap;
    tok.ath = Math.max(tok.ath, tr.mcap);
    tok.trades++;
    if (tr.buy) tok.buySol += tr.sol;
    else tok.sellSol += tr.sol;
    if (amm) tok.migrated = true;
    tok.recent.push(tr);
    while (tok.recent.length && tok.recent[0].t < tr.t - RECENT_MS) tok.before = tok.recent.shift()!.mcap;
    return { tok, trade: tr, heldBefore };
  }

  onComplete(mint: string): Token | undefined {
    const tok = this.tokens.get(mint);
    if (tok) tok.migrated = true;
    return tok;
  }

  /** Forget idle tokens (except `keep`) and stale create events. */
  prune(now: number, keep: (mint: string) => boolean): void {
    for (const [mint, tok] of this.tokens) if (tok.lastT < now - IDLE_MS && !keep(mint)) this.tokens.delete(mint);
    for (const [mint, l] of this.launches) if (l.t < now - IDLE_MS) this.launches.delete(mint);
  }

  /** (Re)load data/smart_wallets.json when it changed. */
  loadSmart(path = "data/smart_wallets.json"): void {
    if (!existsSync(path)) return;
    const mtime = statSync(path).mtimeMs;
    if (mtime === this.smartMtime) return;
    try {
      const j = JSON.parse(readFileSync(path, "utf8"));
      this.smart = new Map(Object.entries(j.wallets) as [string, [number, number, number, number]][]);
      this.smartMtime = mtime;
      log.info(`checker: ${this.smart.size} smart wallets loaded (${j.rule})`);
    } catch (e: any) {
      log.warn(`checker: could not read ${path}: ${e.message}`);
    }
  }

  /** Rebuild the last `hours` from the launch log and the raw trade log. */
  async replay(hours: number): Promise<void> {
    const since = Date.now() - hours * 3600_000;
    const days = [...new Set([since, Date.now()].map((t) => new Date(t).toISOString().slice(0, 10)))];
    if (days.length === 2 && days[0] === days[1]) days.pop();
    let launches = 0;
    for (const day of days) {
      const f = `${LAUNCH_DIR}/${day}.jsonl`;
      if (!existsSync(f)) continue;
      for (const line of readFileSync(f, "utf8").split("\n")) {
        if (!line) continue;
        try {
          const l: Launch = JSON.parse(line);
          if (l.t >= since) this.onCreate(l, false), launches++;
        } catch {
          // partial line
        }
      }
    }
    let n = 0;
    const repeats = new RawRepeats();
    for (const day of days) {
      const csv = `data/trades_raw/${day}.csv`;
      const file = existsSync(csv) ? csv : existsSync(`${csv}.gz`) ? `${csv}.gz` : null;
      if (!file) continue;
      const input = file.endsWith(".gz") ? createReadStream(file).pipe(createGunzip()) : createReadStream(file);
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        const c = line.split(",");
        const t = Number(c[0]);
        if (c.length !== 8 || !(t >= since) || repeats.isRepeat(t, c[1], c[2], c[3], c[5])) continue;
        this.onTrade(c[1], { t, user: c[2], buy: c[3] === "b", sol: Number(c[4]), tokens: Number(c[5]), mcap: Number(c[6]) }, c[7] === "a");
        n++;
      }
    }
    log.info(`checker: replayed ${n.toLocaleString()} trades and ${launches} launches from the last ${hours} h (${this.tokens.size} tokens)`);
  }
}

/**
 * Lines of data/trades_raw/ recorded twice: until the stream deduplicated by signature, the
 * public RPC's repeated notifications were logged again about a second later. A trade counts as
 * a repeat when the same wallet traded the same amount of the same token on the same side < 5 s
 * earlier. Lines must come in time order.
 */
export class RawRepeats {
  private last = new Map<string, number>();
  private pruneAt = 0;

  isRepeat(t: number, mint: string, wallet: string, side: string, tokens: string): boolean {
    const key = `${mint}${wallet}${side}${tokens}`;
    const prev = this.last.get(key);
    this.last.set(key, t);
    if (t > this.pruneAt) {
      for (const [k, at] of this.last) if (at < t - 5_000) this.last.delete(k);
      this.pruneAt = t + 60_000;
    }
    return prev !== undefined && t - prev < 5_000;
  }
}

/** Everything the report and the alerts show about a token at time `now`. */
export interface Summary {
  mcap: number;
  ath: number;
  progress: number;
  migrated: boolean;
  ageMs: number | null; // null when the launch was not seen
  change5m: number | null; // fraction
  change1h: number | null;
  buy5m: number;
  sell5m: number;
  holders: number;
  top1: number; // % of supply
  top10: number;
  dev: { holdPct: number; boughtPct: number; soldSol: number } | null;
  bundle: { wallets: number; launchPct: number; holdPct: number } | null; // % held after the launch window / now
  smart: { holding: number; holdPct: number; sold1h: number };
  net60s: number; // SOL bought minus sold in the last 60 s
  dumpAt: number; // net selling that counts as a dump for this market cap
  watchedSince: number;
  launchSeen: boolean; // holders, dev and bundle are only known when we saw the launch
  live: boolean; // false for a migrated token whose pool we do not follow: price and flows are stale
}

const pct = (units: number) => (units / SUPPLY) * 100;

/** Net selling (SOL) that counts as a dump: 2 SOL, more for larger tokens (0.5% of market cap). */
export const dumpThreshold = (mcap: number) => Math.max(2, mcap * 0.005);

export function summarize(tok: Token, smart: SmartWallets, now: number, live = true): Summary {
  const mcapAt = (ms: number): number | null => {
    if (now - tok.firstSeen < ms) return null; // not watched that long
    let m = tok.before;
    for (const tr of tok.recent) {
      if (tr.t > now - ms) break;
      m = tr.mcap;
    }
    return m;
  };
  const change = (ms: number) => {
    const m = mcapAt(ms);
    return m ? tok.mcap / m - 1 : null;
  };
  let buy5m = 0, sell5m = 0, net60s = 0;
  const sold1h = new Set<string>();
  for (const tr of tok.recent) {
    if (tr.t >= now - 5 * 60_000) tr.buy ? (buy5m += tr.sol) : (sell5m += tr.sol);
    if (tr.t >= now - PRESSURE_MS) net60s += tr.buy ? tr.sol : -tr.sol;
    if (!tr.buy && smart.has(tr.user) && tr.sol >= 0.1) sold1h.add(tr.user);
  }
  const amounts = [...tok.balances.values()].sort((a, b) => b - a);
  const l = tok.launch;
  let dev: Summary["dev"] = null;
  if (l) {
    const held = (tok.balances.get(l.creator) ?? 0) + (l.user !== l.creator ? tok.balances.get(l.user) ?? 0 : 0);
    dev = { holdPct: pct(held), boughtPct: pct(tok.devBought), soldSol: tok.devSold };
  }
  let bundle: Summary["bundle"] = null;
  if (l) {
    let launchHeld = 0, held = 0;
    for (const [w, b] of tok.bundle) {
      launchHeld += b;
      held += Math.min(tok.balances.get(w) ?? 0, b);
    }
    bundle = { wallets: tok.bundle.size, launchPct: pct(launchHeld), holdPct: pct(held) };
  }
  let holding = 0, smartUnits = 0;
  for (const [w, b] of tok.balances) {
    if (smart.has(w)) {
      holding++;
      smartUnits += b;
    }
  }
  return {
    mcap: tok.mcap,
    ath: tok.ath,
    progress: tok.migrated ? 1 : progressFromMcap(tok.mcap),
    migrated: tok.migrated,
    ageMs: l ? now - l.t : null,
    change5m: change(5 * 60_000),
    change1h: change(60 * 60_000),
    buy5m,
    sell5m,
    holders: amounts.length,
    top1: pct(amounts[0] ?? 0),
    top10: pct(amounts.slice(0, 10).reduce((a, x) => a + x, 0)),
    dev,
    bundle,
    smart: { holding, holdPct: pct(smartUnits), sold1h: sold1h.size },
    net60s,
    dumpAt: dumpThreshold(tok.mcap),
    watchedSince: tok.firstSeen,
    launchSeen: l !== null,
    live: live || !tok.migrated,
  };
}

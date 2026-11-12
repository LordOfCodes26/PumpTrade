// State of every pump.fun token for the checker bot: holders, launch buyers (bundles), the dev,
// recent trades and selling pressure. Every update takes an explicit timestamp, so the state can be
// rebuilt from the raw trade log (data/trades_raw/) and the launch log after a restart.
import { appendFile, createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { log } from "../log";
import { dumpRisk } from "../signals";

const SUPPLY = 1e15; // 1B tokens in base units (6 decimals)
const LAUNCH_MS = 1_000; // buys this soon after the create event count as launch (bundle) buys
const SNIPE_MS = 10_000; // other buys this soon count as snipers
const INFER_MCAP = 60; // a token first seen with a buy below this is taken as launched then (the dev buy comes first)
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
  inferred?: boolean; // no create event: launch taken from the first trade (dev buy), to be confirmed
}

export interface Token {
  mint: string;
  launch: Launch | null; // null when we did not see the create event
  name: string;
  symbol: string;
  firstSeen: number;
  first: { user: string; buy: boolean; sol: number; mcap: number }; // the first trade we saw (a launch: the dev's buy)
  lastT: number;
  mcap: number;
  ath: number;
  migrated: boolean;
  balances: Map<string, number>; // wallet -> tokens, from the trades we saw
  bundle: Map<string, number>; // launch buyers (not the dev) -> tokens held at the end of the launch window
  snipers: Map<string, number>; // other buyers of the first SNIPE_MS -> tokens held at the end of that window
  flows: Map<string, [bought: number, soldSol: number, boughtSol: number]>; // per wallet: tokens bought, SOL received from sells, SOL spent on buys
  recent: Trade[]; // last 60 minutes
  before: number | null; // market cap at the last trade older than `recent`
  buySol: number;
  sellSol: number;
  trades: number;
}

export type SmartWallets = Map<string, [pnl: number, closed: number, winRate: number, flip: number]>;
/** Launches per dev wallet in the raw trade log: [tokens launched, reached migration, best market cap in SOL]. */
export type DevHistory = Map<string, [launched: number, migrated: number, bestMcap: number]>;

/** What happened on one trade, for watchlist alerts. */
export interface TradeNews {
  tok: Token;
  trade: Trade;
  heldBefore: number; // the trader's balance before this trade
}

export class TokenBook {
  private tokens = new Map<string, Token>();
  private launches = new Map<string, Launch>(); // create events whose first trade is still to come
  profitable: SmartWallets = new Map(); // data/smart_wallets.json
  smart: SmartWallets = new Map(); // the profitable wallets with at least $10K in SOL (setRich)
  private rich: Set<string> | null = null; // null until balances are known: then all profitable wallets count
  devs: DevHistory = new Map();
  private mtimes = new Map<string, number>();

  constructor() {
    mkdirSync(LAUNCH_DIR, { recursive: true });
  }

  get(mint: string): Token | undefined {
    return this.tokens.get(mint);
  }

  get size(): number {
    return this.tokens.size;
  }

  all(): Token[] {
    return [...this.tokens.values()];
  }

  onCreate(l: Launch, record = true): void {
    this.launches.set(l.mint, l);
    const tok = this.tokens.get(l.mint);
    if (tok && (!tok.launch || tok.launch.inferred)) Object.assign(tok, { launch: l, name: l.name, symbol: l.symbol });
    if (record) appendFile(`${LAUNCH_DIR}/${new Date(l.t).toISOString().slice(0, 10)}.jsonl`, JSON.stringify(l) + "\n", () => {});
  }

  onTrade(mint: string, tr: Trade, amm: boolean): TradeNews {
    let tok = this.tokens.get(mint);
    if (!tok) {
      let l = this.launches.get(mint) ?? null;
      this.launches.delete(mint);
      if (!l && tr.buy && !amm && tr.mcap <= INFER_MCAP) {
        l = { t: tr.t, mint, name: "", symbol: "", uri: "", creator: tr.user, user: tr.user, inferred: true };
      }
      tok = {
        mint, launch: l, name: l?.name ?? "", symbol: l?.symbol ?? "", firstSeen: tr.t, lastT: tr.t,
        first: { user: tr.user, buy: tr.buy && !amm, sol: tr.sol, mcap: tr.mcap }, mcap: tr.mcap, ath: tr.mcap,
        migrated: false, balances: new Map(), bundle: new Map(), snipers: new Map(), flows: new Map(), recent: [], before: null, buySol: 0, sellSol: 0, trades: 0,
      };
      this.tokens.set(mint, tok);
    }
    const heldBefore = tok.balances.get(tr.user) ?? 0;
    const bal = heldBefore + (tr.buy ? tr.tokens : -tr.tokens);
    if (bal > 0) tok.balances.set(tr.user, bal);
    else tok.balances.delete(tr.user);

    const f = tok.flows.get(tr.user) ?? [0, 0, 0];
    if (tr.buy) (f[0] += tr.tokens), (f[2] += tr.sol);
    else f[1] += tr.sol;
    tok.flows.set(tr.user, f);

    const l = tok.launch;
    const isDev = l !== null && (tr.user === l.creator || tr.user === l.user);
    if (isDev) {
      // the dev's own trades are counted in summarize()
    } else if (l && tr.t - l.t <= LAUNCH_MS && (tr.buy || tok.bundle.has(tr.user))) {
      tok.bundle.set(tr.user, Math.max(0, bal)); // what it holds when the launch window ends
    } else if (l && tr.t - l.t <= SNIPE_MS && !tok.bundle.has(tr.user) && (tr.buy || tok.snipers.has(tr.user))) {
      tok.snipers.set(tr.user, Math.max(0, bal));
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

  /**
   * Check an inferred launch against the real creation time and creator (from a price API and the
   * chain). Wrong guesses (an old token that happened to trade low when we started) are dropped.
   */
  confirmLaunch(tok: Token, createdAt: number | null, creator: string | null): void {
    const l = tok.launch;
    if (!l?.inferred) return;
    if (createdAt !== null && Math.abs(createdAt - l.t) > 120_000) {
      tok.launch = null;
      tok.bundle.clear();
      tok.snipers.clear();
      return;
    }
    if (creator && creator !== l.creator && createdAt !== null) {
      // the dev did not buy at launch: the first buyer was a sniper, part of the launch bundle
      const first = l.creator;
      tok.bundle.set(first, tok.flows.get(first)?.[0] ?? 0); // what it bought; its sells in the first second are not known any more
      l.creator = l.user = creator;
      tok.bundle.delete(creator);
      tok.snipers.delete(creator);
    }
    if (createdAt !== null) l.inferred = false;
  }

  /** Forget idle tokens (except `keep`) and stale create events. */
  prune(now: number, keep: (mint: string) => boolean): void {
    for (const [mint, tok] of this.tokens) if (tok.lastT < now - IDLE_MS && !keep(mint)) this.tokens.delete(mint);
    for (const [mint, l] of this.launches) if (l.t < now - IDLE_MS) this.launches.delete(mint);
  }

  /** (Re)load data/smart_wallets.json and data/devs.json when they changed. */
  loadSmart(path = "data/smart_wallets.json", devPath = "data/devs.json"): void {
    for (const [file, set] of [
      [path, (j: any) => {
        this.profitable = new Map(Object.entries(j.wallets) as [string, [number, number, number, number]][]);
        this.applyRich();
      }],
      [devPath, (j: any) => (this.devs = new Map(Object.entries(j.devs) as [string, [number, number, number]][]))],
    ] as const) {
      if (!existsSync(file)) continue;
      const mtime = statSync(file).mtimeMs;
      if (mtime === this.mtimes.get(file)) continue;
      try {
        const j = JSON.parse(readFileSync(file, "utf8"));
        set(j);
        this.mtimes.set(file, mtime);
        log.info(`checker: loaded ${file} (${Object.keys(j.wallets ?? j.devs).length} wallets)`);
      } catch (e: any) {
        log.warn(`checker: could not read ${file}: ${e.message}`);
      }
    }
  }

  /** Profitable wallets whose SOL balance is at least `minUsd` become the smart wallets. */
  setRich(balances: Map<string, number>, solUsd: number, minUsd: number): void {
    this.rich = new Set([...balances].filter(([, b]) => b * solUsd >= minUsd).map(([w]) => w));
    this.applyRich();
  }

  private applyRich(): void {
    const rich = this.rich;
    this.smart = rich ? new Map([...this.profitable].filter(([w]) => rich.has(w))) : this.profitable;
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
  buy5m: number; // SOL
  sell5m: number;
  buys5m: number; // count
  sells5m: number;
  traders1h: number; // distinct wallets
  bigBuy1h: number; // largest single buy / sell in the last hour, SOL
  bigSell1h: number;
  holders: number;
  top1: number; // % of supply
  top10: number;
  top: { pct: number; tags: Tag[] }[]; // 5 largest holders we know of
  dev: { wallet: string; holdPct: number; boughtPct: number; soldSol: number } | null;
  bundle: { wallets: number; launchPct: number; holdPct: number } | null; // % held after the launch window / now
  snipers: { wallets: number; launchPct: number; holdPct: number } | null; // same, first 10 s after the bundle
  smart: { holding: number; holdPct: number; sold1h: number; bought1h: number };
  net60s: number; // SOL bought minus sold in the last 60 s
  dumpRisk: number | null; // signal lab model: chance (0..1) the price halves within 5 min; null when it can't judge
  dumpAt: number; // net selling that counts as a dump for this market cap
  watchedSince: number;
  launchSeen: boolean; // holders, dev and bundle are only known when we saw the launch
  live: boolean; // false for a migrated token whose pool we do not follow: price and flows are stale
  stairs: Stairs;
}

/** "Staircase" pump in the last hour: steps where one big buy and 3+ other wallets buy in the same moment on a quiet token. */
export interface Stairs {
  steps: { t: number; lead: string; leadSol: number; buyers: number; from: number; to: number }[];
  wallets: number; // distinct buyers across the steps ("the group")
  holdPct: number; // % of supply the group still holds (from the trades we saw)
  sold: number; // group wallets that sold after their step buy
  leadsSold: number; // step leaders (the big buyer of each step) that sold since
  lastSellT: number | null; // latest sell by a group wallet
}

/** Step rule from the staircase lab (python/staircase.py): after <= 2 trades in 2 min, a burst starting with a buy
 * (token age >= 60 s) and running until a 15 s gap (max 60 s) with >= 4 buyers, >= 1.5 SOL bought and price up >= 8%. */
export function stairsOf(tok: Token, now: number): Stairs {
  const tr = tok.recent.filter((x) => x.t > now - RECENT_MS);
  const start = tok.launch?.t ?? tok.firstSeen;
  const steps: Stairs["steps"] = [];
  const joined = new Map<string, number>(); // group wallet -> time of its first step buy
  for (let a = 0; a < tr.length; a++) {
    const x = tr[a];
    if (!x.buy || x.t - start < 60_000) continue;
    let before = 0;
    for (let q = a - 1; q >= 0 && tr[q].t >= x.t - 120_000; q--) before++;
    if (before > 2) continue;
    let e = a;
    while (e + 1 < tr.length && tr[e + 1].t - tr[e].t <= 15_000 && tr[e + 1].t <= x.t + 60_000) e++;
    const buys = tr.slice(a, e + 1).filter((y) => y.buy);
    const buyers = new Set(buys.map((y) => y.user));
    if (buyers.size < 4 || buys.reduce((s, y) => s + y.sol, 0) < 1.5) continue;
    const from = a > 0 ? tr[a - 1].mcap : (tok.before ?? x.mcap);
    const to = tr[e].mcap;
    if (to / from < 1.08) continue;
    const lead = buys.reduce((m, y) => (y.sol > m.sol ? y : m));
    steps.push({ t: x.t, lead: lead.user, leadSol: lead.sol, buyers: buyers.size, from, to });
    for (const w of buyers) if (!joined.has(w)) joined.set(w, x.t);
    a = e;
  }
  const sellers = new Set<string>(), leads = new Set(steps.map((s) => s.lead)), leadSellers = new Set<string>();
  let lastSellT: number | null = null;
  for (const x of tr) {
    const j = joined.get(x.user);
    if (x.buy || j === undefined || x.t <= j) continue;
    sellers.add(x.user);
    if (leads.has(x.user)) leadSellers.add(x.user);
    lastSellT = x.t;
  }
  let held = 0;
  for (const w of joined.keys()) held += tok.balances.get(w) ?? 0;
  return { steps, wallets: joined.size, holdPct: pct(held), sold: sellers.size, leadsSold: leadSellers.size, lastSellT };
}

const pct = (units: number) => (units / SUPPLY) * 100;

export type Tag = "dev" | "bundle" | "sniper" | "smart";

/** Wallets of one launch group: how many, % held when its window ended, % held now. */
function group(m: Map<string, number>, balances: Map<string, number>) {
  let launchHeld = 0, held = 0;
  for (const [w, b] of m) {
    launchHeld += b;
    held += Math.min(balances.get(w) ?? 0, b);
  }
  return { wallets: m.size, launchPct: pct(launchHeld), holdPct: pct(held) };
}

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
  let buy5m = 0, sell5m = 0, buys5m = 0, sells5m = 0, net60s = 0, bigBuy1h = 0, bigSell1h = 0;
  const sold1h = new Set<string>(), bought1h = new Set<string>(), traders = new Set<string>();
  for (const tr of tok.recent) {
    if (tr.t >= now - 5 * 60_000) tr.buy ? ((buy5m += tr.sol), buys5m++) : ((sell5m += tr.sol), sells5m++);
    if (tr.t >= now - PRESSURE_MS) net60s += tr.buy ? tr.sol : -tr.sol;
    if (tr.t < now - RECENT_MS) continue;
    traders.add(tr.user);
    if (tr.buy) bigBuy1h = Math.max(bigBuy1h, tr.sol);
    else bigSell1h = Math.max(bigSell1h, tr.sol);
    if (smart.has(tr.user) && tr.sol >= 0.1) (tr.buy ? bought1h : sold1h).add(tr.user);
  }
  const l = tok.launch;
  const isDev = (w: string) => l !== null && (w === l.creator || w === l.user);
  const sorted = [...tok.balances].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 5).map(([w, b]) => {
    const tags: Tag[] = [];
    if (isDev(w)) tags.push("dev");
    if (tok.bundle.has(w)) tags.push("bundle");
    if (tok.snipers.has(w)) tags.push("sniper");
    if (smart.has(w)) tags.push("smart");
    return { pct: pct(b), tags };
  });
  let dev: Summary["dev"] = null;
  if (l) {
    const ws = l.user !== l.creator ? [l.creator, l.user] : [l.creator];
    const sum = (k: 0 | 1) => ws.reduce((a, w) => a + (tok.flows.get(w)?.[k] ?? 0), 0);
    const held = ws.reduce((a, w) => a + (tok.balances.get(w) ?? 0), 0);
    dev = { wallet: l.creator, holdPct: pct(held), boughtPct: pct(sum(0)), soldSol: sum(1) };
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
    buys5m,
    sells5m,
    traders1h: traders.size,
    bigBuy1h,
    bigSell1h,
    holders: sorted.length,
    top1: pct(sorted[0]?.[1] ?? 0),
    top10: pct(sorted.slice(0, 10).reduce((a, x) => a + x[1], 0)),
    top,
    dev,
    bundle: l ? group(tok.bundle, tok.balances) : null,
    snipers: l ? group(tok.snipers, tok.balances) : null,
    smart: { holding, holdPct: pct(smartUnits), sold1h: sold1h.size, bought1h: bought1h.size },
    net60s,
    dumpRisk: live || !tok.migrated ? dumpRisk(tok, smart, now) : null,
    dumpAt: dumpThreshold(tok.mcap),
    watchedSince: tok.firstSeen,
    launchSeen: l !== null,
    live: live || !tok.migrated,
    stairs: stairsOf(tok, now),
  };
}

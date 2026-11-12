// State behind the website: the token book (from the pump.fun stream), each user's wallets and
// what they hold, the cost of those wallets' trades, the trades of the wallets they copy, and the
// sell alerts. Read-only: it never holds a private key and never sends a transaction.
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { appendFileSync, chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { RawRepeats, summarize, TokenBook, type Summary, type Token, type Trade, type TradeNews } from "../checker/tokens";
import { checklist } from "../checklist";
import { gmgnApi, GmgnError } from "../gmgn";
import { log } from "../log";
import { ammEventsFromLogs, fetchPoolMints, toTradeEvent } from "../pump/amm";
import { mcapSol, toSol } from "../pump/curve";
import { eventsFromLogs, type TradeEvent } from "../pump/events";

const DIR = "data/web";
const SETTINGS = `${DIR}/settings.json`;
const SOL_HISTORY = `${DIR}/sol_history.json`;
const SOL_KEEP_MS = 7 * 86_400_000;
const OWN_HISTORY_MS = 60 * 86_400_000; // how far back an own wallet is first read from the chain; then kept in CHAIN_DIR
const CHAIN_DIR = "data/web/chain"; // own wallets' transactions as read from the chain, one file per wallet
const GMGN_KEYS = `${DIR}/gmgn_keys.json`; // user -> GMGN API key; owner-only file, never sent to the browser
const GMGN_GAP_MS = 2_000; // wallet_stats weighs 3 of the free plan's 5 per second
// a smart wallet: profitable (on the smart list: 7-day profit of 2+ SOL) and at least this much in the account (SOL balance)
const SMART_MIN_USD = Number(process.env.WEB_SMART_MIN_USD ?? 10_000);
const ACCOUNT_TTL_MS = 15 * 60_000;
// pump.fun bonding curve: constant product of the virtual reserves, 30 SOL x 1.073 B tokens at launch
const CURVE_V_SOL = 30;
const CURVE_K = CURVE_V_SOL * 1_073_000_000;
const TOKEN_PROGRAMS = [TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()];
// Held tokens that are not memecoins: no price from the book, no signals
const SKIP_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // wSOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);
const MAX_WALLET_TRADES = 3000; // a busy copied wallet makes ~200 trades a day
const WSOL = "So11111111111111111111111111111111111111112";
const MAX_ALERTS = 200;

export const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

export interface Settings {
  wallets: string[]; // the user's own (copy-trade) wallets
  copied: string[]; // wallets the copy trade follows
  tgChatId: string; // optional: alerts also go to this Telegram chat
}

export interface Alert {
  id: number;
  t: number;
  level: "high" | "warn" | "ok"; // ok: something done for you (an automatic buy)
  mint: string;
  symbol: string;
  text: string;
}

export interface GmgnStats {
  realized: number; // USD
  unrealized: number;
  winRate: number | null; // 0..1
  pnl: number | null; // realized / cost
  buys: number;
  sells: number;
}

export interface GmgnWallet {
  d7: GmgnStats | null;
  d30: GmgnStats | null;
  tags: string[];
  twitter: string | null;
}

export interface BigWallet {
  wallet: string;
  name: string | null; // GMGN display name
  twitter: string | null;
  tags: string[];
  smart: boolean;
  mine: boolean; // one of the user's own or copied wallets
  accountUsd: number | null; // SOL balance in USD; null while unknown
  pct: number; // of the supply
  valueUsd: number | null; // GMGN
  valueSol: number | null; // the site's own data
  boughtMcapUsd: number | null; // the market cap at its average buy price
  boughtMcapSol: number | null;
  pnlUsd: number | null;
  pnlSol: number | null;
  pnlPct: number | null;
  paid: number | null; // what it spent on this token, USD from GMGN or SOL from the site's data (same unit as pnl)
  soldFor: number | null; // what its sales brought back
  soldPct: number | null; // part of what it bought that it sold
  since: number | null; // first bought (GMGN)
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export interface Signal {
  level: "high" | "warn";
  text: string;
}

export interface WalletTrade extends Trade {
  mint: string;
  share: number | null; // sells: part of the bag sold, from the trades we saw
}

interface Cost {
  buySol: number;
  sellSol: number;
  bought: number; // tokens, base units
  sold: number;
}

/** The token book, plus a hook that sees every trade (also the replayed ones). */
class WebBook extends TokenBook {
  hook: (news: TradeNews, mint: string) => void = () => {};
  override onTrade(mint: string, tr: Trade, amm: boolean): TradeNews {
    const news = super.onTrade(mint, tr, amm);
    this.hook(news, mint);
    return news;
  }
}

/** The Check tab's token filters: market caps in SOL, ages in minutes, risk 0..1, percentages 0..100. */
export interface TokenFilters {
  minMcap: number; maxMcap: number; minAge: number; maxAge: number; activeMin: number; minVol5m: number; minChange5m: number; minHolders: number;
  maxRisk: number; maxBundle: number; hideDevSold: boolean; maxTop10: number; maxOffHigh: number; copiedOnly: boolean; venue: string; text: string; sort: string; limit: number;
}
const SUMMARY_MAX = 1500;

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const symbolOf = (tok: Token | undefined, mint: string) => tok?.symbol || short(mint);

export class Engine {
  book = new WebBook();
  settings: Record<string, Settings> = {};
  live = false; // false while replaying: no alerts for old trades
  solUsd = 0;

  private own = new Set<string>(); // every user's wallets
  private copied = new Set<string>(); // every user's copied wallets
  private costs = new Map<string, Cost>(); // `${wallet}:${mint}`
  siteCost: (wallet: string, mint: string) => Cost | undefined = () => undefined; // trades made from the site, in case the feed missed them
  private walletTrades = new Map<string, WalletTrade[]>(); // wallet -> newest last
  private chainSigs = new Map<string, Set<string>>(); // copied wallet -> signatures already read from the chain
  private poolMints = new Map<string, string | null>(); // PumpSwap pool -> its token (null: not a SOL pool)
  holdings = new Map<string, { at: number; items: Map<string, number>; error: string | null; sol?: number; empty?: { n: number; sol: number } }>();
  private heldBy = new Map<string, Set<string>>(); // mint -> users holding it
  private alerts = new Map<string, Alert[]>(); // user -> newest last
  private nextAlert = 1;
  private cooldown = new Map<string, number>(); // `${user}:${mint}:${kind}` -> time
  private prices = new Map<string, { at: number; mcap: number | null }>(); // gecko fallback, SOL market cap
  private solHistory = new Map<string, [t: number, sol: number][]>(); // copied wallet -> SOL balance samples
  private gmgnKeys: Record<string, string> = {};
  private gmgn = new Map<string, { at: number; error: string | null; until: number; wallets: Map<string, GmgnWallet> }>(); // user ->
  private gmgnBusy = new Set<string>();
  private gmgnQueue = new Map<string, Promise<unknown>>(); // per key: calls run one at a time, GMGN_GAP_MS apart
  private holdersCache = new Map<string, { at: number; data: BigWallet[] }>(); // `${user}:${mint}`, GMGN top holders
  private accounts = new Map<string, { at: number; sol: number }>(); // wallet -> SOL balance (smart wallet check)
  private accountQueue = new Set<string>();
  private pools = new Map<string, { at: number; sol: number | null }>(); // migrated token -> SOL side of its main pool (GeckoTerminal)
  private poolQueue = new Set<string>();

  constructor(
    users: string[],
    private httpUrl: string,
    private sendTelegram: (chatId: string, html: string) => void,
    private onHeld: (mints: Set<string>) => void, // follow the pools of held (possibly migrated) tokens
  ) {
    mkdirSync(DIR, { recursive: true });
    try {
      if (existsSync(SETTINGS)) this.settings = JSON.parse(readFileSync(SETTINGS, "utf8"));
    } catch (e: any) {
      log.warn(`web: could not read ${SETTINGS}: ${e.message}`);
    }
    for (const u of users) this.settings[u] ??= { wallets: [], copied: [], tgChatId: "" };
    try {
      if (existsSync(SOL_HISTORY)) this.solHistory = new Map(Object.entries(JSON.parse(readFileSync(SOL_HISTORY, "utf8"))));
    } catch (e: any) {
      log.warn(`web: could not read ${SOL_HISTORY}: ${e.message}`);
    }
    try {
      if (existsSync(GMGN_KEYS)) this.gmgnKeys = JSON.parse(readFileSync(GMGN_KEYS, "utf8"));
    } catch (e: any) {
      log.warn(`web: could not read ${GMGN_KEYS}: ${e.message}`);
    }
    this.rebuildSets();
    setInterval(() => void this.nextAccount(), 2_000).unref(); // up to 100 balances per call, to spare RPC credits
    setInterval(() => void this.nextPool(), 2_500).unref(); // GeckoTerminal allows ~30 calls a minute
    this.book.hook = (news, mint) => this.onTrade(news, mint);
  }

  /** Called for each fresh buy of a copied wallet, with the users who copy it (automatic buys). */
  onCopiedBuy: (users: string[], mint: string, tr: Trade) => void = () => {};
  /** A copied wallet sold a token this user holds; share is the part of its bag it sold (null: unknown). */
  onCopiedSell: (user: string, mint: string, tr: Trade, share: number | null) => void = () => {};

  /** Each live trade's market cap in SOL (exit rules). */
  onPrice: (mint: string, mcap: number) => void = () => {};

  private rebuildSets(): void {
    this.own = new Set(Object.values(this.settings).flatMap((s) => s.wallets));
    this.copied = new Set(Object.values(this.settings).flatMap((s) => s.copied));
  }

  /** Save a user's settings; trades of newly added wallets are read back from the raw trade log. */
  saveSettings(user: string, s: Settings): void {
    const known = new Set([...this.own, ...this.copied]);
    this.settings[user] = s;
    this.rebuildSets();
    writeFileSync(SETTINGS, JSON.stringify(this.settings, null, 2));
    const added = [...s.wallets, ...s.copied].filter((w) => !known.has(w));
    if (added.length) void this.scanRaw(new Set(added), 24);
    void this.refreshHoldings(s.wallets.filter((w) => !this.holdings.has(w)));
  }

  private onTrade({ tok, trade: tr, heldBefore }: TradeNews, mint: string): void {
    const own = this.own.has(tr.user);
    const copied = this.copied.has(tr.user);
    if (own || copied) this.record(tr.user, mint, tr, !tr.buy && heldBefore > 0 ? Math.min(1, tr.tokens / heldBefore) : null);
    if (own) this.ownTraded(tr.user);
    if (!this.live) return;
    if (Date.now() - tr.t < 30_000) this.onPrice(mint, tr.mcap);
    // a fresh buy only: the stream can repeat older trades after a reconnect
    if (copied && tr.buy && Date.now() - tr.t < 30_000) {
      const users = Object.keys(this.settings).filter((u) => this.settings[u].copied.includes(tr.user));
      if (users.length) this.onCopiedBuy(users, mint, tr);
    }
    const holders = this.heldBy.get(mint);
    if (!holders) return;
    const l = tok.launch;
    const isDev = l !== null && (tr.user === l.creator || tr.user === l.user);
    for (const user of holders) {
      const s = this.settings[user];
      if (!tr.buy && s.copied.includes(tr.user)) {
        const part = heldBefore > 0 ? Math.min(1, tr.tokens / heldBefore) : null;
        const share = part !== null ? ` ${Math.round(part * 100)}% of its bag` : "";
        this.alert(user, "high", tok, `copied wallet ${short(tr.user)} sold${share} (${tr.sol.toFixed(2)} SOL)`);
        if (Date.now() - tr.t < 30_000) this.onCopiedSell(user, mint, tr, part);
      } else if (!tr.buy && isDev && tr.sol >= 0.05) {
        this.alert(user, "high", tok, `dev sold ${tr.sol.toFixed(2)} SOL`, "dev", 60_000);
      }
    }
  }

  private record(wallet: string, mint: string, tr: Trade, share: number | null): void {
    const list = this.walletTrades.get(wallet) ?? [];
    // the same trade twice: the RPC repeats notifications (the raw log has both), or the live feed and the
    // chain both saw it. Same token, side and amount (in base units) within 10 minutes is one trade: the
    // public feed can deliver a trade a minute after its block time.
    for (let i = list.length - 1; i >= 0 && i >= list.length - 300; i--) {
      const x = list[i];
      if (x.mint === mint && x.buy === tr.buy && x.tokens === tr.tokens && Math.abs(x.t - tr.t) < 600_000) return;
    }
    const key = `${wallet}:${mint}`;
    const c = this.costs.get(key) ?? { buySol: 0, sellSol: 0, bought: 0, sold: 0 };
    if (tr.buy) (c.buySol += tr.sol), (c.bought += tr.tokens);
    else (c.sellSol += tr.sol), (c.sold += tr.tokens);
    this.costs.set(key, c);
    if (this.own.has(wallet)) this.ownVersion++;
    list.push({ ...tr, mint, share });
    if (list.length > MAX_WALLET_TRADES && !this.own.has(wallet)) list.shift(); // own wallets: all of it, for History
    this.walletTrades.set(wallet, list);
  }

  /** Trades of `wallets` from the raw trade log (for wallets added after the start). */
  /**
   * The copied (and own) wallets' trades read back from the chain: the shared pump.fun stream drops some, and a
   * restart rebuilds from what it saved. Each transaction is read once; trades already seen live are
   * not counted twice (same token, side and amount).
   */
  private syncing = false;
  async syncCopied(hours = 24): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      await this.syncAll(hours);
    } finally {
      this.syncing = false;
    }
  }

  private async syncAll(hours: number): Promise<void> {
    // the users' own wallets too, over a week: their ended trades are the History list
    const wallets = new Map([...this.own].map((w) => [w, OWN_HISTORY_MS]));
    for (const w of this.copied) wallets.set(w, Math.max(wallets.get(w) ?? 0, hours * 3600_000));
    for (const [w, span] of wallets) {
      try {
        await this.syncWallet(w, Date.now() - span);
      } catch (e: any) {
        log.warn(`web: chain sync of ${w}: ${e.message}`);
      }
    }
  }

  /** The users' own wallets read from the chain again (every minute, and soon after each of their trades). */
  async syncOwn(wallets = [...this.own]): Promise<void> {
    for (const w of wallets) {
      try {
        await this.syncWallet(w, Date.now() - OWN_HISTORY_MS);
      } catch (e: any) {
        log.warn(`web: chain sync of ${w}: ${e.message}`);
      }
    }
  }

  /** An own wallet traded: read it back a few seconds later, and again once the transaction is surely visible. */
  ownTraded(wallet: string): void {
    if (this.ownSyncSoon.has(wallet)) return;
    this.ownSyncSoon.add(wallet);
    setTimeout(() => {
      this.ownSyncSoon.delete(wallet);
      void this.syncOwn([wallet]);
    }, 3_000).unref();
    setTimeout(() => void this.syncOwn([wallet]), 20_000).unref();
  }

  /** When each wallet was last read from the chain. */
  syncedAt = new Map<string, number>();
  private ownSyncSoon = new Set<string>();
  private syncLocks = new Map<string, Promise<void>>();
  private syncWaiting = new Map<string, Promise<void>>();
  private chainRetry = new Map<string, Map<string, number>>(); // wallet -> signature -> time, not read yet
  /** Goes up whenever an own wallet's trades change: the page reloads History only then. */
  ownVersion = 0;
  private ownNames = new Map<string, { symbol: string; name: string }>(); // tokens of own wallets' saved trades

  /** One wallet at a time: two reads at once would count the same trades twice. */
  private syncWallet(wallet: string, since: number): Promise<void> {
    const waiting = this.syncWaiting.get(wallet);
    if (waiting) return waiting; // one read already waits its turn: it will see the same transactions
    const p = (this.syncLocks.get(wallet) ?? Promise.resolve()).catch(() => {}).then(() => {
      this.syncWaiting.delete(wallet);
      return this.syncWalletNow(wallet, since);
    });
    this.syncWaiting.set(wallet, p);
    this.syncLocks.set(wallet, p);
    return p;
  }

  private async syncWalletNow(wallet: string, since: number): Promise<void> {
    if (this.own.has(wallet) && !this.chainSigs.has(wallet)) this.loadOwn(wallet);
    const seen = this.chainSigs.get(wallet) ?? new Set<string>();
    const first = !this.chainSigs.has(wallet);
    const todo: { sig: string; t: number }[] = [];
    let before: string | undefined;
    for (let page = 0; page < 5; page++) {
      let sigs: any[] | null = null;
      for (let i = 0; i < 4 && !sigs; i++) {
        if (i) await new Promise((r) => setTimeout(r, 1000 * i)); // rate-limited: wait and ask again
        sigs = await rpc(this.httpUrl, "getSignaturesForAddress", [wallet, { limit: 1000, before, commitment: "confirmed" }]).then((x) => x ?? [], (e) => (i === 3 ? Promise.reject(e) : null));
      }
      sigs ??= [];
      let done = sigs.length < 1000;
      for (const x of sigs) {
        if (!x.blockTime || x.blockTime * 1000 < since || seen.has(x.signature)) { done = true; break; }
        if (!x.err) todo.push({ sig: x.signature, t: x.blockTime * 1000 });
      }
      if (done) break;
      before = sigs[sigs.length - 1].signature;
    }
    // transactions a sync could not read: the list above stops at the newest one already read, so it would skip them
    const retry = this.chainRetry.get(wallet) ?? new Map<string, number>();
    for (const [sig, t] of retry) {
      if (t < since) retry.delete(sig);
      else if (!todo.some((x) => x.sig === sig)) todo.unshift({ sig, t });
    }
    todo.sort((a, b) => b.t - a.t);
    const found: [string, Trade, number | null][] = [];
    const saved: ChainLine[] = []; // own wallets: every transaction read, for the file
    let failed = 0;
    for (const { sig, t } of todo.reverse()) {
      let tx: any = null;
      for (let i = 0; i < 4 && !tx?.meta; i++) {
        await new Promise((r) => setTimeout(r, i ? 1000 * i : 100)); // stay under the RPC's rate limit; wait longer after a refusal
        tx = await rpc(this.httpUrl, "getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]).catch(() => null);
      }
      const all = tx?.meta ? await this.tradesIn(tx.meta.logMessages ?? []) : null;
      if (!all) { failed++; retry.set(sig, t); saved.push({ sig, t, failed: true }); continue; } // read again on the next sync
      retry.delete(sig);
      seen.add(sig);
      const evs = all.filter(([, ev]) => ev.user === wallet && ev.solQuoted && !ev.mayhem);
      // own wallets: what the trade really cost or brought, fees included (one trade per transaction only)
      const flow = this.own.has(wallet) && evs.length === 1 ? walletFlow(tx, wallet) : null;
      for (const [mint, ev] of evs) {
        const sol = flow === null ? toSol(ev.solAmount) : Math.max(0, ev.isBuy ? -flow : flow);
        const tr: Trade = { t, user: wallet, buy: ev.isBuy, sol, tokens: Number(ev.tokenAmount), mcap: mcapSol(ev.virtualSolReserves, ev.virtualTokenReserves) };
        const pre = (tx.meta.preTokenBalances ?? []).find((b: any) => b.owner === wallet && b.mint === mint);
        const held = pre ? Number(pre.uiTokenAmount.amount) : 0;
        found.push([mint, tr, !tr.buy && held > 0 ? Math.min(1, tr.tokens / held) : null]);
      }
      const tok = (m: string) => this.book.get(m);
      saved.push({ sig, t, trades: found.slice(found.length - evs.length).map(([mint, tr, share]) => ({ mint, buy: tr.buy, sol: tr.sol, tokens: tr.tokens, mcap: tr.mcap, share, symbol: tok(mint)?.symbol || this.ownNames.get(mint)?.symbol || "", name: tok(mint)?.name || this.ownNames.get(mint)?.name || "" })) });
    }
    if (this.own.has(wallet) && saved.length) {
      mkdirSync(CHAIN_DIR, { recursive: true });
      appendFileSync(`${CHAIN_DIR}/${wallet}.jsonl`, saved.map((x) => JSON.stringify(x) + "\n").join(""));
      for (const x of saved) for (const y of x.trades ?? []) if (y.symbol) this.ownNames.set(y.mint, { symbol: y.symbol, name: y.name });
    }
    this.chainSigs.set(wallet, seen);
    this.chainRetry.set(wallet, retry);
    if (!failed) this.syncedAt.set(wallet, Date.now());
    const key = (mint: string, tr: Trade) => `${mint}:${tr.buy ? "b" : "s"}:${tr.tokens}`;
    const live = this.walletTrades.get(wallet) ?? [];
    if (first) {
      // the chain is the record for the window; keep only live trades it does not have yet
      const have = new Set(found.map(([m, tr]) => key(m, tr)));
      const keep = live.filter((x) => x.t >= since && !have.has(key(x.mint, x)));
      this.walletTrades.delete(wallet);
      for (const k of [...this.costs.keys()]) if (k.startsWith(`${wallet}:`)) this.costs.delete(k);
      for (const [m, tr, share] of found) this.record(wallet, m, tr, share);
      for (const x of keep) this.record(wallet, x.mint, x, x.share);
    } else {
      const have = new Map(live.map((x) => [key(x.mint, x), x]));
      for (const [m, tr, share] of found) {
        const x = have.get(key(m, tr));
        if (!x) this.record(wallet, m, tr, share);
        else if (this.own.has(wallet) && x.sol !== tr.sol) {
          // seen live without the fees: take the chain's amount
          const c = this.costs.get(`${wallet}:${m}`);
          if (c && tr.buy) c.buySol += tr.sol - x.sol;
          else if (c) c.sellSol += tr.sol - x.sol;
          x.sol = tr.sol;
          this.ownVersion++;
        }
      }
    }
    this.walletTrades.get(wallet)?.sort((a, b) => a.t - b.t);
    if (found.length || first) log.info(`web: chain sync ${wallet.slice(0, 6)}…: ${todo.length} new transactions, ${found.length} trades${failed ? `, ${failed} not read (${[...retry.keys()][0]?.slice(0, 12)}…)` : ""}`);
  }

  /**
   * An own wallet's saved transactions: its trades become the record (live trades not in the file are
   * kept), and the next read from the chain stops where the file ends.
   */
  private loadOwn(wallet: string): void {
    const file = `${CHAIN_DIR}/${wallet}.jsonl`;
    if (!existsSync(file)) return;
    const seen = new Set<string>(), failed = new Map<string, number>(), trades: [string, Trade, number | null][] = [];
    for (const line of readFileSync(file, "utf8").split("\n")) {
      let x: ChainLine;
      try {
        x = JSON.parse(line);
      } catch {
        continue;
      }
      if (x.failed) { if (!seen.has(x.sig)) failed.set(x.sig, x.t); continue; }
      if (seen.has(x.sig)) continue;
      seen.add(x.sig);
      failed.delete(x.sig);
      for (const y of x.trades ?? []) {
        trades.push([y.mint, { t: x.t, user: wallet, buy: y.buy, sol: y.sol, tokens: y.tokens, mcap: y.mcap }, y.share]);
        if (y.symbol) this.ownNames.set(y.mint, { symbol: y.symbol, name: y.name });
      }
    }
    const key = (mint: string, tr: Trade) => `${mint}:${tr.buy ? "b" : "s"}:${tr.tokens}`;
    const have = new Set(trades.map(([m, tr]) => key(m, tr)));
    const keep = (this.walletTrades.get(wallet) ?? []).filter((x) => !have.has(key(x.mint, x)));
    this.walletTrades.delete(wallet);
    for (const k of [...this.costs.keys()]) if (k.startsWith(`${wallet}:`)) this.costs.delete(k);
    for (const [m, tr, share] of trades.sort((a, b) => a[1].t - b[1].t)) this.record(wallet, m, tr, share);
    for (const x of keep) this.record(wallet, x.mint, x, x.share);
    this.walletTrades.get(wallet)?.sort((a, b) => a.t - b.t);
    this.chainSigs.set(wallet, seen);
    this.chainRetry.set(wallet, failed);
    log.info(`web: loaded ${trades.length} trades of ${wallet.slice(0, 6)}… from ${file}`);
  }

  /** The pump.fun curve and PumpSwap trades in one transaction's logs, with their token; null when a pool could not be looked up. */
  private async tradesIn(logs: string[]): Promise<[string, TradeEvent][] | null> {
    const out: [string, TradeEvent][] = [];
    for (const ev of eventsFromLogs(logs)) if (ev.kind === "trade") out.push([ev.data.mint, ev.data]);
    for (const e of ammEventsFromLogs(logs)) {
      if (!("isBuy" in e)) continue;
      if (!this.poolMints.has(e.pool)) {
        let p = null;
        for (let i = 0; i < 3 && !p; i++) {
          if (i) await new Promise((r) => setTimeout(r, 1000 * i));
          p = await fetchPoolMints(this.httpUrl, e.pool); // null also when rate-limited: never remember that
        }
        if (!p) return null;
        this.poolMints.set(e.pool, p.quoteMint === WSOL ? p.baseMint : null);
      }
      const mint = this.poolMints.get(e.pool);
      if (mint) out.push([mint, toTradeEvent(e, mint, WSOL)]);
    }
    return out;
  }

  private async scanRaw(wallets: Set<string>, hours: number): Promise<void> {
    const since = Date.now() - hours * 3600_000;
    const found: [string, string, Trade][] = [];
    const repeats = new RawRepeats();
    for (const day of [...new Set([since, Date.now()].map((t) => new Date(t).toISOString().slice(0, 10)))]) {
      const csv = `data/trades_raw/${day}.csv`;
      const file = existsSync(csv) ? csv : existsSync(`${csv}.gz`) ? `${csv}.gz` : null;
      if (!file) continue;
      const input = file.endsWith(".gz") ? createReadStream(file).pipe(createGunzip()) : createReadStream(file);
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        const c = line.split(",");
        const t = Number(c[0]);
        if (c.length !== 8 || !(t >= since) || !wallets.has(c[2]) || repeats.isRepeat(t, c[1], c[2], c[3], c[5])) continue;
        found.push([c[2], c[1], { t, user: c[2], buy: c[3] === "b", sol: Number(c[4]), tokens: Number(c[5]), mcap: Number(c[6]) }]);
      }
    }
    // trades seen live while scanning are already recorded; keep only the older ones
    for (const [w, mint, tr] of found) if (tr.t < (this.walletTrades.get(w)?.[0]?.t ?? Infinity)) this.record(w, mint, tr, null);
    for (const w of wallets) this.walletTrades.get(w)?.sort((a, b) => a.t - b.t);
    log.info(`web: ${found.length} past trades of ${wallets.size} new wallet(s)`);
  }

  private alert(user: string, level: Alert["level"], tok: Token, text: string, kind = text, coolMs = 0): void {
    const key = `${user}:${tok.mint}:${kind}`;
    const now = Date.now();
    if (coolMs && (this.cooldown.get(key) ?? 0) > now - coolMs) return;
    this.cooldown.set(key, now);
    const a: Alert = { id: this.nextAlert++, t: now, level, mint: tok.mint, symbol: symbolOf(tok, tok.mint), text };
    const list = this.alerts.get(user) ?? [];
    list.push(a);
    if (list.length > MAX_ALERTS) list.shift();
    this.alerts.set(user, list);
    log.info(`web alert for ${user}: ${a.symbol} ${text}`);
    const chat = this.settings[user]?.tgChatId;
    if (chat) this.sendTelegram(chat, `${level === "high" ? "🚨" : level === "ok" ? "✅" : "⚠️"} <b>${esc(a.symbol)}</b>: ${esc(text)}\n<code>${tok.mint}</code>`);
  }

  /** An alert (and Telegram message) from outside the engine, e.g. about an automatic buy. */
  notify(user: string, level: Alert["level"], mint: string, text: string, kind = text, coolMs = 0): void {
    const key = `${user}::${kind}`; // the cooldown covers every token: one "not enough SOL", not one per token
    if (coolMs && (this.cooldown.get(key) ?? 0) > Date.now() - coolMs) return;
    this.cooldown.set(key, Date.now());
    const tok = this.book.get(mint) ?? ({ mint, name: "", symbol: "" } as unknown as Token);
    this.alert(user, level, tok, text);
  }

  /** A buy made from the site: count the token as held now, not at the next balance refresh. */
  markHeld(user: string, wallet: string, mint: string, tokens: number): void {
    const h = this.holdings.get(wallet);
    if (h && !h.items.has(mint)) h.items.set(mint, tokens);
    if (!this.heldBy.has(mint)) this.heldBy.set(mint, new Set());
    this.heldBy.get(mint)!.add(user);
    this.onHeld(new Set(this.heldBy.keys()));
  }

  /** Does any of the user's wallets hold this token now? */
  holds(user: string, mint: string): boolean {
    return this.settings[user].wallets.some((w) => (this.holdings.get(w)?.items.get(mint) ?? 0) > 0);
  }

  alertsFor(user: string, since: number): Alert[] {
    return (this.alerts.get(user) ?? []).filter((a) => a.id > since);
  }

  /** Every 5 s: alerts that depend on the flow, not on one trade. */
  checkFlows(): void {
    const now = Date.now();
    for (const [mint, users] of this.heldBy) {
      const tok = this.book.get(mint);
      if (!tok || tok.lastT < now - 60_000) continue;
      const sum = summarize(tok, this.book.smart, now);
      for (const user of users) {
        if (sum.net60s <= -sum.dumpAt) this.alert(user, "high", tok, `dump: ${(-sum.net60s).toFixed(1)} SOL net sold in 60 s`, "dump", 5 * 60_000);
        if (sum.smart.sold1h >= 2) this.alert(user, "warn", tok, `${sum.smart.sold1h} smart wallets sold in the last hour`, "smart", 30 * 60_000);
      }
    }
    for (const [k, t] of this.cooldown) if (t < now - 3600_000) this.cooldown.delete(k);
  }

  /** Token balances of `wallets` (all users' wallets when omitted), read from the chain. */
  async refreshHoldings(wallets = [...this.own]): Promise<void> {
    for (const w of wallets) {
      const got = await fetchHoldings(this.httpUrl, w);
      const prev = this.holdings.get(w);
      // a token came or went: a trade, maybe one the stream missed
      if (got && prev && this.live && (got.items.size !== prev.items.size || [...got.items.keys()].some((m) => !prev.items.has(m)))) this.ownTraded(w);
      if (got) this.holdings.set(w, { at: Date.now(), items: got.items, empty: got.empty, error: null });
      else this.holdings.set(w, { at: prev?.at ?? 0, items: prev?.items ?? new Map(), error: "RPC error, showing the last known balances" });
      await new Promise((r) => setTimeout(r, 1_000)); // stay under the public RPC's rate limit
    }
    for (const [w, sol] of await fetchSols(this.httpUrl, wallets.slice(0, 100))) {
      const h = this.holdings.get(w);
      if (h) h.sol = sol;
    }
    for (const w of this.holdings.keys()) if (!this.own.has(w)) this.holdings.delete(w);
    const heldBy = new Map<string, Set<string>>();
    for (const [user, s] of Object.entries(this.settings)) {
      for (const w of s.wallets) {
        for (const mint of this.holdings.get(w)?.items.keys() ?? []) {
          if (!heldBy.has(mint)) heldBy.set(mint, new Set());
          heldBy.get(mint)!.add(user);
        }
      }
    }
    this.heldBy = heldBy;
    this.onHeld(new Set(heldBy.keys()));
    await this.refreshPrices([...heldBy.keys()]);
  }

  keep = (mint: string) => this.heldBy.has(mint);

  /** SOL balance of every copied wallet (the chain has no history: we sample it ourselves). */
  async sampleSol(): Promise<void> {
    const now = Date.now();
    const copied = [...this.copied];
    for (let i = 0; i < copied.length; i += 100) {
      for (const [w, sol] of await fetchSols(this.httpUrl, copied.slice(i, i + 100))) {
        const h = this.solHistory.get(w) ?? [];
        h.push([now, sol]);
        while (h.length && h[0][0] < now - SOL_KEEP_MS) h.shift();
        this.solHistory.set(w, h);
      }
    }
    for (const w of this.solHistory.keys()) if (!this.copied.has(w)) this.solHistory.delete(w);
    writeFileSync(SOL_HISTORY, JSON.stringify(Object.fromEntries(this.solHistory)));
  }

  /** Balance now, its change over the last 24 h (or since the first sample), and a series for a chart. */
  private balanceOf(w: string, now: number) {
    const h = this.solHistory.get(w);
    if (!h?.length) return null;
    const day = h.filter(([t]) => t >= now - 86_400_000);
    const from = [...h].reverse().find(([t]) => t <= now - 86_400_000) ?? day[0] ?? h[h.length - 1];
    const step = Math.max(1, Math.ceil(day.length / 96)); // at most ~96 chart points
    return {
      sol: h[h.length - 1][1], at: h[h.length - 1][0],
      change: h[h.length - 1][1] - from[1], since: from[0],
      series: day.filter((_, i) => i % step === 0 || i === day.length - 1).map(([, sol]) => +sol.toFixed(4)),
    };
  }

  /** Market caps from GeckoTerminal for held tokens the stream has no live price for. */
  private async refreshPrices(mints: string[]): Promise<void> {
    const now = Date.now();
    const need = mints.filter((m) => !this.livePrice(m) && (this.prices.get(m)?.at ?? 0) < now - 60_000);
    for (let i = 0; i < need.length && this.solUsd > 0; i += 30) {
      const batch = need.slice(i, i + 30);
      try {
        const res = await fetch(`https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${batch.join(",")}`, { signal: AbortSignal.timeout(10_000) });
        const prices = ((await res.json()) as any).data?.attributes?.token_prices ?? {};
        for (const m of batch) {
          const usd = Number(prices[m]);
          this.prices.set(m, { at: now, mcap: usd > 0 ? (usd * 1e9) / this.solUsd : null });
        }
      } catch {
        // keep the old prices
      }
    }
  }

  /** The token, when the stream's price for it is current (curve tokens, followed pools). */
  private livePrice(mint: string): Token | null {
    const tok = this.book.get(mint);
    return tok && (!tok.migrated || tok.lastT > Date.now() - 10 * 60_000) ? tok : null;
  }

  mcapOf(mint: string): number | null {
    return this.livePrice(mint)?.mcap ?? this.prices.get(mint)?.mcap ?? this.book.get(mint)?.mcap ?? null;
  }

  hasGmgnKey(user: string): boolean {
    return Boolean(this.gmgnKeys[user]);
  }

  gmgnKeyHint(user: string): string | null {
    const k = this.gmgnKeys[user];
    return k ? `…${k.slice(-4)}` : null;
  }

  /** Save (or with null remove) a user's GMGN API key. */
  setGmgnKey(user: string, key: string | null): void {
    if (key) this.gmgnKeys[user] = key;
    else delete this.gmgnKeys[user];
    this.gmgn.delete(user);
    writeFileSync(GMGN_KEYS, JSON.stringify(this.gmgnKeys, null, 2), { mode: 0o600 });
    chmodSync(GMGN_KEYS, 0o600);
  }

  /** GMGN profit and win rate of a user's copied wallets, read with that user's own key. */
  async refreshGmgn(user: string): Promise<void> {
    const key = this.gmgnKeys[user];
    const prev = this.gmgn.get(user);
    if (!key || this.gmgnBusy.has(user) || (prev && Date.now() < prev.until)) return;
    this.gmgnBusy.add(user);
    const wallets = new Map(prev?.wallets ?? []);
    let error: string | null = null, until = 0;
    try {
      for (const w of this.settings[user]?.copied ?? []) {
        const out: GmgnWallet = { d7: null, d30: null, tags: [], twitter: null };
        for (const period of ["7d", "30d"] as const) {
          const d = await this.gmgnCall(key, "/v1/user/wallet_stats", { chain: "sol", wallet_address: w, period });
          const x = Array.isArray(d) ? d[0] : d;
          if (!x) continue;
          const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
          out[period === "7d" ? "d7" : "d30"] = {
            realized: num(x.realized_profit) ?? 0, unrealized: num(x.unrealized_profit) ?? 0, winRate: num(x.winrate), pnl: num(x.pnl),
            buys: num(x.buy_count ?? x.buy) ?? 0, sells: num(x.sell_count ?? x.sell) ?? 0,
          };
          out.tags = Array.isArray(x.common?.tags) ? x.common.tags.map(String).slice(0, 4) : out.tags;
          out.twitter = x.common?.twitter_username || out.twitter;
        }
        wallets.set(w, out);
      }
    } catch (e: any) {
      error = e.message;
      // the free plan bans for up to 5 minutes and every request during the ban extends it
      if (e instanceof GmgnError && e.code.startsWith("RATE_LIMIT")) until = Math.max(e.resetAt ?? 0, Date.now() + 5 * 60_000);
      else if (e instanceof GmgnError) until = Date.now() + 10 * 60_000;
      log.warn(`web: GMGN for ${user}: ${e.message}`);
      // GMGN slow or unreachable for a moment: try again in a minute instead of at the next 10-minute refresh
      if (!(e instanceof GmgnError)) setTimeout(() => void this.refreshGmgn(user), 60_000).unref();
    }
    for (const w of wallets.keys()) if (!this.settings[user]?.copied.includes(w)) wallets.delete(w);
    this.gmgn.set(user, { at: error ? prev?.at ?? 0 : Date.now(), error, until, wallets });
    this.gmgnBusy.delete(user);
  }

  /** A GMGN call with this key, after the key's earlier calls and GMGN_GAP_MS apart (the free plan's rate limit). */
  private gmgnCall<T = any>(key: string, path: string, query: Record<string, string>): Promise<T> {
    const run = async () => {
      await new Promise((r) => setTimeout(r, GMGN_GAP_MS));
      return gmgnApi<T>(key, path, query);
    };
    const p = (this.gmgnQueue.get(key) ?? Promise.resolve()).then(run, run);
    this.gmgnQueue.set(key, p.catch(() => {}));
    return p;
  }

  /**
   * The big wallets already in a token: smart wallets and large holders, with how much they hold, the
   * market cap they bought at and their profit. From GMGN when the user has a key (names, X handles,
   * full history), else from the trades this site saw (the last 24 h and live).
   */
  async bigWallets(user: string, mint: string): Promise<{ source: "gmgn" | "stream"; wallets: BigWallet[]; note: string | null }> {
    const key = this.gmgnKeys[user];
    let note: string | null = null;
    if (key) {
      const ck = `${user}:${mint}`;
      const hit = this.holdersCache.get(ck);
      if (hit && Date.now() - hit.at < 2 * 60_000) return { source: "gmgn", wallets: hit.data, note: null };
      try {
        const [top, smart] = await Promise.all([
          this.gmgnCall(key, "/v1/market/token_top_holders", { chain: "sol", address: mint, limit: "30", order_by: "amount_percentage", direction: "desc" }),
          this.gmgnCall(key, "/v1/market/token_top_holders", { chain: "sol", address: mint, limit: "20", tag: "smart_degen", order_by: "amount_percentage", direction: "desc" }),
        ]);
        const mine = new Set([...(this.settings[user]?.copied ?? []), ...(this.settings[user]?.wallets ?? [])]);
        const seen = new Set<string>();
        const data: BigWallet[] = [];
        for (const x of [...(smart?.list ?? []), ...(top?.list ?? [])]) {
          if (!x?.address || seen.has(x.address) || x.addr_type === 2) continue; // 2: the pool or an exchange
          seen.add(x.address);
          const tags = [...new Set([...(x.tags ?? []), ...(x.maker_token_tags ?? [])].map(String))];
          const pct = num(x.amount_percentage) * 100;
          const profitable = this.book.smart.has(x.address) || tags.includes("smart_degen");
          const kol = tags.includes("renowned") || tags.includes("kol");
          const accountUsd = x.native_balance != null && this.solUsd ? (num(x.native_balance) / 1e9) * this.solUsd : this.accountUsd(x.address);
          const isSmart = profitable && (accountUsd ?? 0) >= SMART_MIN_USD;
          if (!isSmart && !kol && pct < 1 && !mine.has(x.address)) continue;
          if (isSmart) tags.unshift("smart");
          else if (profitable) tags.unshift("profitable");
          const avgCost = num(x.avg_cost);
          data.push({
            wallet: x.address, name: String(x.name || x.twitter_name || "") || null, twitter: x.twitter_username || null, tags,
            smart: isSmart, mine: mine.has(x.address), accountUsd, pct, valueUsd: num(x.usd_value), valueSol: null,
            boughtMcapUsd: avgCost > 0 ? avgCost * 1e9 : null, boughtMcapSol: null, // pump.fun tokens: 1 billion supply
            pnlUsd: x.profit == null ? null : num(x.profit), pnlSol: null, pnlPct: x.profit_change == null ? null : num(x.profit_change) * 100,
            paid: x.total_cost == null ? null : num(x.total_cost), soldFor: num(x.history_sold_income) + num(x.history_transfer_out_income),
            soldPct: num(x.sell_amount_percentage) * 100, since: x.start_holding_at ? Number(x.start_holding_at) * 1000 : null,
          });
        }
        data.sort((a, b) => Number(b.smart) - Number(a.smart) || b.pct - a.pct);
        this.holdersCache.set(ck, { at: Date.now(), data: data.slice(0, 25) });
        return { source: "gmgn", wallets: data.slice(0, 25), note: null };
      } catch (e: any) {
        note = `GMGN unavailable (${e.message.replace(/^GMGN: /, "")}), showing the site's own data.`;
      }
    }
    return { source: "stream", wallets: this.bigFromBook(user, mint), note };
  }

  private bigFromBook(user: string, mint: string): BigWallet[] {
    const tok = this.book.get(mint);
    if (!tok) return [];
    const mine = new Set([...(this.settings[user]?.copied ?? []), ...(this.settings[user]?.wallets ?? [])]);
    const out: BigWallet[] = [];
    for (const [w, bal] of tok.balances) {
      const pct = (bal / 1e15) * 100; // 1 billion tokens with 6 decimals
      const sm = this.book.smart.get(w); // on the smart list: profitable
      if (!sm && pct < 1 && !mine.has(w)) continue;
      const accountUsd = this.accountUsd(w);
      const smart = !!sm && (accountUsd ?? 0) >= SMART_MIN_USD;
      const [bought, soldSol, boughtSol] = tok.flows.get(w) ?? [0, 0, 0];
      const valueSol = (bal / 1e15) * tok.mcap;
      const known = bought >= bal * 0.95; // we saw (nearly) all of its buys
      const tags = [
        smart ? "smart" : sm ? "profitable" : "", tok.launch && (w === tok.launch.creator || w === tok.launch.user) ? "dev" : "",
        tok.bundle.has(w) ? "bundler" : "", tok.snipers.has(w) ? "sniper" : "",
      ].filter(Boolean);
      out.push({
        wallet: w, name: null, twitter: null, tags, smart, mine: mine.has(w), accountUsd, pct, valueUsd: null, valueSol,
        boughtMcapUsd: null, boughtMcapSol: known && bought > 0 ? boughtSol / (bought / 1e15) : null,
        pnlUsd: null, pnlSol: known ? valueSol + soldSol - boughtSol : null, pnlPct: known && boughtSol > 0 ? ((valueSol + soldSol - boughtSol) / boughtSol) * 100 : null,
        paid: known ? boughtSol : null, soldFor: known ? soldSol : null,
        soldPct: bought > 0 ? Math.max(0, (1 - bal / bought) * 100) : null, since: null,
      });
    }
    return out.sort((a, b) => Number(b.smart) - Number(a.smart) || b.pct - a.pct).slice(0, 25);
  }

  /** For the holding rows: how many smart wallets and large holders (1 %+) the token has, from the trades seen. */
  /** Big wallets in a token besides `except`: the same list as the dialog once it was read from GMGN
   * (last 15 min), else from the trades this site saw. */
  bigCount(mint: string, except: string, user: string): { n: number; smart: number } {
    const hit = this.holdersCache.get(`${user}:${mint}`);
    if (hit && Date.now() - hit.at < 15 * 60_000) {
      const others = hit.data.filter((x) => x.wallet !== except && !x.mine);
      return { n: others.length, smart: others.filter((x) => x.smart).length };
    }
    const tok = this.book.get(mint);
    let n = 0, smart = 0;
    for (const [w, bal] of tok?.balances ?? []) {
      if (w === except) continue;
      const sm = this.book.smart.has(w) && this.isRich(w);
      if (sm) smart++;
      if (sm || bal >= 1e13) n++;
    }
    return { n, smart };
  }

  /** The account's value in USD (its SOL balance), null until read; reads (and refreshes) it in the background. */
  accountUsd(w: string): number | null {
    const a = this.accounts.get(w);
    if (!a || Date.now() - a.at > ACCOUNT_TTL_MS) this.accountQueue.add(w);
    return a && this.solUsd ? a.sol * this.solUsd : null;
  }

  private isRich(w: string): boolean {
    return (this.accountUsd(w) ?? 0) >= SMART_MIN_USD;
  }

  private async nextAccount(): Promise<void> {
    const batch = [...this.accountQueue].slice(0, 100);
    if (!batch.length) return;
    for (const w of batch) this.accountQueue.delete(w);
    const sols = await fetchSols(this.httpUrl, batch);
    for (const [w, sol] of sols) this.accounts.set(w, { at: Date.now(), sol });
    if (this.accounts.size > 20_000) for (const [k, a] of this.accounts) if (Date.now() - a.at > ACCOUNT_TTL_MS) this.accounts.delete(k);
  }

  async refreshAllGmgn(): Promise<void> {
    for (const user of Object.keys(this.gmgnKeys)) await this.refreshGmgn(user);
  }

  gmgnStatus(user: string) {
    const g = this.gmgn.get(user);
    return { set: this.hasGmgnKey(user), at: g?.at ?? 0, error: g?.error ?? null, loading: this.gmgnBusy.has(user) };
  }

  positions(user: string) {
    const s = this.settings[user];
    const now = Date.now();
    const out = [];
    for (const wallet of s.wallets) {
      for (const [mint, amount] of this.holdings.get(wallet)?.items ?? []) {
        const tok = this.book.get(mint);
        const mcap = this.mcapOf(mint);
        const valueSol = mcap !== null ? (amount / 1e15) * mcap : null;
        // P&L only when we saw (nearly) all of the buys behind the balance
        const covers = (x: Cost | undefined) => !!x && x.bought - x.sold >= amount * 0.95;
        const fed = this.costs.get(`${wallet}:${mint}`), site = this.siteCost(wallet, mint);
        const c = covers(fed) ? fed : covers(site) ? site : fed;
        const known = covers(c) && c;
        const pnlSol = known && valueSol !== null ? valueSol + c.sellSol - c.buySol : null;
        const sum = tok ? summarize(tok, this.book.smart, now) : null;
        const copiedSells = this.copiedSells(s.copied, mint);
        out.push({
          wallet, mint, symbol: symbolOf(tok, mint), name: tok?.name ?? "", amount, mcap, valueSol,
          spentSol: c?.buySol ?? null, pnlSol, pnlPct: pnlSol !== null && c!.buySol > 0 ? (pnlSol / c!.buySol) * 100 : null,
          entryMcap: known && c.bought > 0 ? c.buySol / (c.bought / 1e15) : null, // the market cap at my average buy price
          leader: this.leaderIn(s.copied, mint),
          liquidity: this.liquidity(mint, amount),
          summary: sum, signals: sum ? signals(sum, copiedSells) : [],
          copiedSells,
        });
      }
    }
    return out.sort((a, b) => (b.valueSol ?? 0) - (a.valueSol ?? 0));
  }

  /**
   * Where a copied wallet stands in a token, from the trades we saw (the last 24 h and live):
   * still holding (and which part of what it bought) or sold out, with profit in SOL.
   */
  private positionOf(wallet: string, mint: string) {
    const c = this.costs.get(`${wallet}:${mint}`);
    if (!c) return null;
    if (c.bought <= 0) return { status: "sold" as const, heldPct: null, valueSol: null, pnlSol: null, pnlPct: null, buySol: 0 }; // bought before we watched
    const left = Math.max(0, c.bought - c.sold);
    const heldPct = left / c.bought;
    if (heldPct < 0.02) {
      const pnlSol = c.sellSol - c.buySol;
      return { status: "out" as const, heldPct: 0, valueSol: 0, pnlSol, pnlPct: c.buySol > 0 ? (pnlSol / c.buySol) * 100 : null, buySol: c.buySol };
    }
    const mcap = this.mcapOf(mint);
    const valueSol = mcap !== null ? (left / 1e15) * mcap : null;
    const pnlSol = valueSol !== null ? valueSol + c.sellSol - c.buySol : null;
    return {
      status: heldPct > 0.98 ? ("holding" as const) : ("partial" as const), heldPct, valueSol, pnlSol,
      pnlPct: pnlSol !== null && c.buySol > 0 ? (pnlSol / c.buySol) * 100 : null, buySol: c.buySol,
    };
  }

  /** One row per token a copied wallet traded, newest activity first: where it stands and the check. */
  private tokensOf(user: string, w: string, positionOf: (w: string, mint: string) => ReturnType<Engine["positionOf"]>, signalsOf: (mint: string) => Signal[] | null, limit = 50) {
    const by = new Map<string, { firstT: number; lastT: number; buys: number; sells: number }>();
    for (const tr of this.walletTrades.get(w) ?? []) {
      const x = by.get(tr.mint) ?? { firstT: tr.t, lastT: tr.t, buys: 0, sells: 0 };
      x.lastT = tr.t;
      if (tr.buy) x.buys++;
      else x.sells++;
      by.set(tr.mint, x);
    }
    return [...by].sort((a, b) => b[1].lastT - a[1].lastT).slice(0, limit).map(([mint, x]) => {
      const tok = this.book.get(mint), saved = this.ownNames.get(mint);
      return { mint, symbol: tok?.symbol || saved?.symbol || symbolOf(tok, mint), name: tok?.name || saved?.name || "", ...x, position: positionOf(w, mint), signals: signalsOf(mint), big: this.bigCount(mint, w, user) };
    });
  }

  /** The copied wallet that traded this token: where it bought, and whether it still holds. */
  private leaderIn(copied: string[], mint: string) {
    for (const w of copied) {
      const c = this.costs.get(`${w}:${mint}`);
      if (!c || c.bought <= 0) continue;
      const first = (this.walletTrades.get(w) ?? []).find((tr) => tr.mint === mint && tr.buy);
      return { wallet: w, entryMcap: c.buySol / (c.bought / 1e15), boughtAt: first?.t ?? null, position: this.positionOf(w, mint) };
    }
    return null;
  }

  /**
   * How much SOL is behind the price, and what selling `amount` (base units) would get: from the
   * bonding curve's reserves for curve tokens, from the pool's reserves (GeckoTerminal) for migrated ones.
   */
  private liquidity(mint: string, amount: number): { sol: number | null; outSol: number | null; impactPct: number | null; pool: boolean } | null {
    const mcap = this.mcapOf(mint);
    if (mcap === null || mcap <= 0) return null;
    const tok = this.book.get(mint);
    const a = amount / 1e6, price = mcap / 1e9; // whole tokens, SOL per token
    let x: number, y: number, real: number | null;
    if (tok && !tok.migrated) {
      x = Math.sqrt(CURVE_K * price); // virtual SOL
      y = CURVE_K / x;
      real = Math.max(0, x - CURVE_V_SOL);
    } else {
      const p = this.pools.get(mint);
      if (!p || Date.now() - p.at > 5 * 60_000) this.poolQueue.add(mint);
      if (!p?.sol) return { sol: null, outSol: null, impactPct: null, pool: true };
      x = p.sol;
      y = x / price;
      real = x;
    }
    const outSol = (x * a) / (y + a);
    return { sol: real, outSol, impactPct: a > 0 ? (1 - outSol / (a * price)) * 100 : 0, pool: !(tok && !tok.migrated) };
  }

  private async nextPool(): Promise<void> {
    const mint = this.poolQueue.values().next().value;
    if (!mint || !this.solUsd) return;
    this.poolQueue.delete(mint);
    try {
      const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/pools?page=1`, { signal: AbortSignal.timeout(10_000) });
      const top = ((await res.json()) as any).data?.[0]?.attributes;
      const usd = Number(top?.reserve_in_usd);
      this.pools.set(mint, { at: Date.now(), sol: usd > 0 ? usd / 2 / this.solUsd : null }); // half of a pool's value is SOL
    } catch {
      this.pools.set(mint, { at: Date.now() - 4 * 60_000, sol: this.pools.get(mint)?.sol ?? null }); // try again in a minute
    }
  }

  /** The user's own wallets' ended positions (sold out after a buy the site saw), newest first. */
  resultsOf(user: string) {
    const positions = new Map<string, ReturnType<Engine["positionOf"]>>();
    const positionOf = (w: string, mint: string) => {
      const k = `${w}:${mint}`;
      if (!positions.has(k)) positions.set(k, this.positionOf(w, mint));
      return positions.get(k)!;
    };
    return this.settings[user].wallets.flatMap((w) => this.tokensOf(user, w, positionOf, () => null, Infinity))
      .filter((t) => t.position?.status === "out").sort((a, b) => b.lastT - a.lastT);
  }

  /** Sells of the user's copied wallets in this token during the last 24 h. */
  private copiedSells(copied: string[], mint: string) {
    // only sells after its latest buy: a wallet that sold and bought the token again holds it now
    return copied.flatMap((w) => {
      const trades = (this.walletTrades.get(w) ?? []).filter((tr) => tr.mint === mint);
      const lastBuy = trades.reduce((t, tr) => (tr.buy ? Math.max(t, tr.t) : t), 0);
      return trades.filter((tr) => !tr.buy && tr.t > lastBuy).map((tr) => ({ wallet: w, t: tr.t, sol: tr.sol, share: tr.share }));
    });
  }

  walletsOf(user: string) {
    const now = Date.now();
    // the token check of each traded token, once per token (null: no trades seen in the book)
    const checked = new Map<string, Signal[] | null>();
    const signalsOf = (mint: string) => {
      if (!checked.has(mint)) checked.set(mint, this.check(mint)?.signals ?? null);
      return checked.get(mint)!;
    };
    const positions = new Map<string, ReturnType<Engine["positionOf"]>>();
    const positionOf = (w: string, mint: string) => {
      const k = `${w}:${mint}`;
      if (!positions.has(k)) positions.set(k, this.positionOf(w, mint));
      return positions.get(k)!;
    };
    return this.settings[user].copied.map((w) => {
      const day = (this.walletTrades.get(w) ?? []).filter((tr) => tr.t > now - 86_400_000);
      const score = this.book.smart.get(w);
      return {
        wallet: w,
        score: score ? { pnl: score[0], closed: score[1], winRate: score[2], flip: score[3] } : null,
        smart: !!score && this.isRich(w),
        accountUsd: this.accountUsd(w),
        buys24h: day.filter((tr) => tr.buy).length,
        sells24h: day.filter((tr) => !tr.buy).length,
        net24h: day.reduce((a, tr) => a + (tr.buy ? -tr.sol : tr.sol), 0),
        balance: this.balanceOf(w, now),
        gmgn: this.gmgn.get(user)?.wallets.get(w) ?? null,
        tokens: this.tokensOf(user, w, positionOf, signalsOf),
      };
    });
  }

  private listSums = new Map<string, { at: number; lastT: number; sum: Summary }>();

  /** Every token in the book matching the Check tab's filters (market caps in SOL, ages in minutes). */
  /** Tokens the user's copied wallets bought: mint -> wallet, time of the first buy, still holding. */
  copiedBuys(user: string) {
    const out = new Map<string, { wallet: string; t: number; sol: number; holds: boolean }>();
    for (const w of this.settings[user]?.copied ?? []) {
      const net = new Map<string, number>();
      for (const tr of this.walletTrades.get(w) ?? []) {
        net.set(tr.mint, (net.get(tr.mint) ?? 0) + (tr.buy ? tr.tokens : -tr.tokens));
        if (tr.buy && !out.has(tr.mint)) out.set(tr.mint, { wallet: w, t: tr.t, sol: tr.sol, holds: true });
      }
      for (const [m, x] of out) if (x.wallet === w) x.holds = (net.get(m) ?? 0) > 0;
    }
    return out;
  }

  tokenList(q: TokenFilters, user = "") {
    const now = Date.now();
    const copied = this.copiedBuys(user);
    const text = q.text.toLowerCase();
    type Row = { mint: string; symbol: string; name: string; mcap: number; ath: number; ageMin: number; launchSeen: boolean; lastT: number; vol5m: number; change5m: number | null; holders: number; migrated: boolean;
      risk: number | null; bundlePct: number | null; devSold: boolean | null; devHoldPct: number | null; top10: number;
      copied: { wallet: string; t: number; sol: number; holds: boolean } | null };
    const rows: Row[] = [];
    for (const tok of this.book.all()) {
      if (tok.mcap < q.minMcap || tok.mcap > q.maxMcap || now - tok.lastT > q.activeMin * 60_000) continue;
      if (q.venue === "curve" ? tok.migrated : q.venue === "migrated" ? !tok.migrated : false) continue;
      // age from the launch when we saw it, else at least since we first saw the token
      const born = tok.launch?.t ?? tok.firstSeen;
      const ageMin = (now - born) / 60_000;
      if (ageMin < q.minAge || ageMin > q.maxAge || tok.balances.size < q.minHolders) continue;
      if (q.copiedOnly && !copied.has(tok.mint)) continue;
      if (tok.ath > 0 && 1 - tok.mcap / tok.ath > q.maxOffHigh) continue;
      if (text && !(tok.symbol.toLowerCase().includes(text) || tok.name.toLowerCase().includes(text) || tok.mint.toLowerCase() === text)) continue;
      let vol5m = 0, m5: number | null = tok.firstSeen <= now - 5 * 60_000 ? tok.before : null;
      for (const tr of tok.recent) {
        if (tr.t >= now - 5 * 60_000) vol5m += tr.sol;
        else m5 = tr.mcap;
      }
      const change5m = m5 ? tok.mcap / m5 - 1 : null;
      if (vol5m < q.minVol5m || (q.minChange5m > -1 && (change5m ?? -1) < q.minChange5m)) continue;
      rows.push({ mint: tok.mint, symbol: symbolOf(tok, tok.mint), name: tok.name, mcap: tok.mcap, ath: tok.ath, ageMin, launchSeen: !!tok.launch, lastT: tok.lastT, vol5m, change5m, holders: tok.balances.size, migrated: tok.migrated,
        risk: null, bundlePct: null, devSold: null, devHoldPct: null, top10: 0, copied: copied.get(tok.mint) ?? null });
    }
    const key: Record<string, (r: Row) => number> = {
      mcap: (r) => -r.mcap, new: (r) => r.ageMin, vol: (r) => -r.vol5m, change: (r) => -(r.change5m ?? -Infinity), holders: (r) => -r.holders, active: (r) => -r.lastT,
      risk: (r) => r.risk ?? 2, top10: (r) => r.top10,
    };
    const byCheap = q.sort === "risk" || q.sort === "top10" ? key.vol : key[q.sort] ?? key.vol;
    rows.sort((a, b) => byCheap(a) - byCheap(b));
    // the full summary (dump risk, holders, dev, bundle) is costly: only for the first SUMMARY_MAX rows
    const scored = rows.slice(0, SUMMARY_MAX);
    for (const r of scored) {
      // reuse a summary of the same trade state for 10 s: the list refreshes every few seconds
      const tok = this.book.get(r.mint)!, c = this.listSums.get(r.mint);
      const sum = c && c.lastT === tok.lastT && now - c.at < 10_000 ? c.sum : summarize(tok, this.book.smart, now, !!this.livePrice(r.mint));
      if (sum !== c?.sum) this.listSums.set(r.mint, { at: now, lastT: tok.lastT, sum });
      Object.assign(r, { risk: sum.dumpRisk, bundlePct: sum.bundle ? sum.bundle.holdPct : null, devSold: sum.dev ? sum.dev.soldSol > 0.01 : null, devHoldPct: sum.dev ? sum.dev.holdPct : null, top10: sum.top10 });
    }
    const kept = scored.filter((r) => (q.maxRisk >= 1 || (r.risk ?? 0) <= q.maxRisk) && (q.maxBundle >= 100 || (r.bundlePct ?? 0) <= q.maxBundle) &&
      (!q.hideDevSold || r.devSold !== true) && r.top10 <= q.maxTop10);
    if (this.listSums.size > 20_000) for (const [m, c] of this.listSums) if (now - c.at > 60_000) this.listSums.delete(m);
    const k = key[q.sort] ?? key.vol;
    kept.sort((a, b) => k(a) - k(b));
    return { total: kept.length, capped: rows.length > SUMMARY_MAX, tokens: kept.slice(0, q.limit) };
  }

  /** The token's trades of the last hour for the check's candle chart: [time, market cap SOL, SOL, buy 1/0]. */
  chart(mint: string, user: string) {
    const tok = this.book.get(mint);
    if (!tok) return null;
    const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
    const feed = tok.recent.slice(-30).reverse().map((tr) => ({ t: tr.t, buy: tr.buy, sol: r4(tr.sol), mcap: r4(tr.mcap), wallet: tr.user, tags: this.walletTags(tok, tr.user, user) }));
    // the user's own and copied wallets' trades, drawn on the chart
    const own = new Set(this.settings[user]?.wallets ?? []), copied = new Set(this.settings[user]?.copied ?? []);
    const marks = tok.recent.filter((tr) => own.has(tr.user) || copied.has(tr.user)).map((tr) => ({ t: tr.t, mcap: r4(tr.mcap), buy: tr.buy, sol: r4(tr.sol), who: own.has(tr.user) ? "you" : short(tr.user) }));
    return { before: tok.before, firstSeen: tok.firstSeen, trades: tok.recent.map((tr) => [tr.t, r4(tr.mcap), r4(tr.sol), tr.buy ? 1 : 0]), feed, marks };
  }

  /** What we know about a wallet in this token: dev, launch bundle, sniper, smart, the user's own or copied wallet. */
  private walletTags(tok: Token, w: string, user: string): string[] {
    const tags: string[] = [];
    const l = tok.launch;
    if (l && (w === l.creator || w === l.user)) tags.push("dev");
    if (tok.bundle.has(w)) tags.push("bundle");
    if (tok.snipers.has(w)) tags.push("sniper");
    if (this.book.smart.has(w)) tags.push("smart");
    if (this.settings[user]?.wallets.includes(w)) tags.push("you");
    if (this.settings[user]?.copied.includes(w)) tags.push("copied");
    return tags;
  }

  check(mint: string, user?: string) {
    const tok = this.book.get(mint);
    if (!tok) return null;
    const sum = summarize(tok, this.book.smart, Date.now(), !!this.livePrice(mint));
    // 10 largest holders we know of (from the trades seen; the pool's own account never trades)
    const holders = user ? [...tok.balances].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([w, b]) => ({ wallet: w, pct: (b / 1e15) * 100, tags: this.walletTags(tok, w, user) })) : [];
    return { mint, symbol: symbolOf(tok, mint), name: tok.name, summary: sum, signals: signals(sum, []), checklist: checklist(sum), holders, copied: user ? this.copiedBuys(user).get(mint) ?? null : null };
  }
}

/** Reasons to think about selling, most urgent first. */
export function signals(s: Summary, copiedSells: { t: number; share: number | null }[]): Signal[] {
  const out: Signal[] = [];
  const recent = copiedSells.filter((x) => x.t > Date.now() - 3600_000);
  if (recent.length) {
    const all = recent.some((x) => x.share !== null && x.share > 0.9);
    out.push({ level: "high", text: all ? "copied wallet sold out" : "copied wallet selling" });
  }
  if (s.net60s <= -s.dumpAt) out.push({ level: "high", text: `dump −${(-s.net60s).toFixed(1)} SOL/60s` });
  // signal lab model: >= 25% is 5x the all-token 5% chance of halving within 5 min (at 60+ SOL about 40% halve anyway)
  if (s.dumpRisk !== null && s.dumpRisk >= 0.1) {
    out.push({ level: s.dumpRisk >= 0.25 ? "high" : "warn", text: `dump risk ${Math.round(s.dumpRisk * 100)}% (5 min)` });
  }
  // staircase pump: one group lifts a quiet token in steps (big buy + 3+ wallets in the same moment), then sells together
  const st = s.stairs;
  if (st.steps.length && (st.leadsSold > 0 || (st.lastSellT !== null && st.lastSellT > Date.now() - 120_000 && st.sold >= 2))) {
    out.push({ level: "high", text: st.leadsSold ? "staircase whale sold" : `staircase group selling (${st.sold} wallets)` });
  } else if (st.steps.length >= 2) {
    out.push({ level: "warn", text: `staircase pump: ${st.steps.length} steps by a ${st.wallets}-wallet group` });
  }
  if (s.dev && s.dev.boughtPct > 0.5 && s.dev.holdPct < 0.05) out.push({ level: "high", text: "dev sold out" });
  else if (s.dev && s.dev.soldSol >= 0.05) out.push({ level: "warn", text: `dev sold ${s.dev.soldSol.toFixed(2)} SOL` });
  if (s.smart.sold1h >= 2) out.push({ level: "warn", text: `${s.smart.sold1h} smart wallets sold` });
  if (s.bundle && s.bundle.launchPct >= 5 && s.bundle.holdPct < s.bundle.launchPct / 2) out.push({ level: "warn", text: "bundles dumped" });
  if (s.ath > 0 && s.mcap < s.ath * 0.6) out.push({ level: "warn", text: `${Math.round((1 - s.mcap / s.ath) * 100)}% off high` });
  if (s.top10 > 40) out.push({ level: "warn", text: `top 10 hold ${Math.round(s.top10)}%` });
  return out;
}

/** SOL balance of up to 100 wallets in one call; wallets that fail are left out. */
async function rpc(httpUrl: string, method: string, params: unknown[]): Promise<any> {
  const res = await fetch(httpUrl, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j: any = await res.json();
  if (j.error) throw new Error(j.error.message ?? "RPC error");
  return j.result;
}

async function fetchSols(httpUrl: string, owners: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const res = await fetch(httpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [owners, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: "confirmed" }] }),
      signal: AbortSignal.timeout(10_000),
    });
    ((await res.json()) as any).result?.value?.forEach((a: any, i: number) => out.set(owners[i], a ? a.lamports / 1e9 : 0));
  } catch {}
  return out;
}

/** Token balances of a wallet, and its empty token accounts (their rent comes back when closed). */
async function fetchHoldings(httpUrl: string, owner: string): Promise<{ items: Map<string, number>; empty: { n: number; sol: number } } | null> {
  const items = new Map<string, number>();
  const empty = { n: 0, sol: 0 };
  for (const programId of TOKEN_PROGRAMS) {
    let body: any = null;
    for (let attempt = 0; attempt < 3 && !body?.result; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1_500 * attempt));
      try {
        const res = await fetch(httpUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner",
            params: [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
          }),
          signal: AbortSignal.timeout(15_000),
        });
        body = await res.json();
      } catch (e: any) {
        log.debug(`web: holdings of ${owner} failed: ${e.message}`);
      }
    }
    if (!body?.result) return null;
    for (const a of body.result.value) {
      const info = a.account.data.parsed.info;
      const amount = Number(info.tokenAmount.amount);
      if (amount > 0 && info.tokenAmount.decimals === 6 && !SKIP_MINTS.has(info.mint)) items.set(info.mint, (items.get(info.mint) ?? 0) + amount);
      if (amount === 0) (empty.n++), (empty.sol += a.account.lamports / 1e9);
    }
  }
  return { items, empty };
}

/**
 * SOL the wallet gained (negative: spent) in a transaction, fees included. Its token accounts count as
 * its own: rent put into a new one is not spent, and rent back from a closed one is not income.
 */
/** One transaction of an own wallet in CHAIN_DIR: its trades, or that it could not be read yet. */
interface ChainLine {
  sig: string;
  t: number;
  failed?: true;
  trades?: { mint: string; buy: boolean; sol: number; tokens: number; mcap: number; share: number | null; symbol: string; name: string }[];
}

function walletFlow(tx: any, wallet: string): number | null {
  const m = tx.meta;
  const keys: string[] = [...tx.transaction.message.accountKeys, ...(m.loadedAddresses?.writable ?? []), ...(m.loadedAddresses?.readonly ?? [])];
  const i = keys.indexOf(wallet);
  if (i < 0) return null;
  let lamports = m.postBalances[i] - m.preBalances[i];
  const owned = new Set([...(m.preTokenBalances ?? []), ...(m.postTokenBalances ?? [])].filter((b: any) => b.owner === wallet).map((b: any) => b.accountIndex as number));
  for (const j of owned) lamports += m.postBalances[j] - m.preBalances[j];
  return lamports / 1e9;
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

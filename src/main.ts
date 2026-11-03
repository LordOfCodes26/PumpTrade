// PumpBot entry point.
//   npm start            paper-trade on live pump.fun data (all strategies in STRATEGIES)
//   npm run watch        just print live launches / trades / graduations
//   npm start -- -v      also log why tokens were skipped
import { existsSync, readFileSync, statSync } from "node:fs";
import { summarize, TokenBook } from "./checker/tokens";
import { checklist } from "./checklist";
import { CommandListener, type Command } from "./commands";
import { loadConfig, type Config, type StrategyParams } from "./config";
import { PaperExecutor } from "./executor";
import { Dashboard } from "./dashboard";
import { crossingFeatures, historyFeatures, holderFeatures } from "./features";
import { TokenModel } from "./ml";
import { NarrativeScorer } from "./ai";
import { MentionStream, streamEvents, streamHealth } from "./listener";
import { log } from "./log";
import { Market, type MintState } from "./market";
import { PathRecorder } from "./paths";
import { RawTradeRecorder } from "./rawtrades";
import { msg, Notifier, type BookView } from "./notify";
import { ammEventsFromLogs, fetchPoolMints, isPoolCreated, poolForMint, toTradeEvent, type AmmTrade } from "./pump/amm";
import { curveProgress, INITIAL_REAL_TOKEN_RESERVES, mcapSol, priceSol, toSol } from "./pump/curve";
import type { CompleteEvent, CreateEvent, PumpEvent, TradeEvent } from "./pump/events";
import { tokenBalance } from "./reconcile";
import { RiskManager } from "./risk";
import { SnapshotRecorder } from "./snapshots";
import { Strategy, TokenWatch } from "./strategy";
import { Position, Tracker } from "./tracker";

/** One strategy with its own paper wallet, positions, risk limits and trade log. */
class Book {
  readonly strategy: Strategy;
  readonly risk: RiskManager;
  readonly executor: PaperExecutor;
  readonly tracker: Tracker;
  /** copy strategy: token balance each leader built up while we watched, per mint */
  readonly leaderTokens = new Map<string, bigint>();
  /** revival / callout: tokens already entered this run (one entry per token) */
  readonly entered = new Set<string>();
  /** callout strategy: leader entries waiting for the 2x */
  readonly leaderEntries = new Map<string, { mcap: number; at: number; who: string; leader: string }>();
  /** buys waiting for their delayed fill */
  readonly pending = new Set<string>();
  /** sniper: launches seen, and why the rest were skipped */
  launches = 0;
  readonly skips = new Map<string, number>();

  holds(mint: string): boolean {
    return this.tracker.positions.has(mint) || this.pending.has(mint);
  }

  constructor(readonly p: StrategyParams, slippageBps: number) {
    this.strategy = new Strategy(p);
    this.risk = new RiskManager(p);
    this.executor = new PaperExecutor(p.paperStartBalanceSol, slippageBps);
    this.tracker = new Tracker(p);
  }

  get name(): string {
    return this.p.name;
  }

  /** Current sell value of all open positions (balance only counts closed trades). */
  openValueSol(): number {
    let v = 0;
    for (const pos of this.tracker.positions.values()) v += this.executor.quoteSell(pos.state, pos.tokens);
    return v;
  }

  view(sinceMs = 0): BookView {
    return {
      name: this.name,
      stats: this.tracker.stats(sinceMs),
      balanceSol: this.executor.balanceSol,
      equitySol: this.executor.balanceSol + this.openValueSol(),
      startBalanceSol: this.p.paperStartBalanceSol,
      todayPnlSol: this.risk.realizedToday,
      open: this.tracker.positions.size,
      maxOpen: this.p.maxOpenPositions,
    };
  }
}

export class Bot {
  readonly books: Book[];
  private watching = new Map<string, TokenWatch>();
  private readonly watchSec: number;
  readonly market = new Market();
  private readonly snapshots: SnapshotRecorder | null;
  private readonly leaders: Set<string>;
  readonly model = TokenModel.load();
  private readonly ai: NarrativeScorer | null;
  private readonly paths: PathRecorder | null;
  private readonly raw: RawTradeRecorder | null;
  private readonly mentions: MentionStream;
  private poolMint = new Map<string, { mint: string; quoteMint: string }>(); // PumpSwap pool -> token
  private devs = new Map<string, number>(); // creator -> best market cap of its earlier tokens (data/devs.json)
  private devsMtime = 0;
  private launchFeeBps = 125; // fee on the latest trade of a fresh curve, for launches with no trade seen yet
  private ammTrades = 0;
  // checklist strategy: the checker's view of each token (holders, dev, bundle, dump risk), as the site shows it
  private readonly tokens: TokenBook | null;
  private checkedAt = new Map<string, number>(); // mint -> last full check (summaries are not free)
  private tokensPrunedAt = 0;
  // dashboard
  dashboard: Dashboard | null = null;
  private feed: Record<string, unknown>[] = []; // our buys / sells, newest first
  private leaderFeed: Record<string, unknown>[] = []; // leader trades, newest first
  private equityHistory = new Map<string, [number, number][]>(); // strategy -> [time, equity]
  private mentionTxs = 0;
  private leaderTxs = 0;
  readonly notifier: Notifier;
  readonly startedAt = Date.now();
  paused = false; // set by /pause: no new entries, open positions still exit

  constructor(private cfg: Config) {
    this.books = cfg.strategies.map((p) => new Book(p, cfg.paperSlippageBps));
    // New-token watches feed only the filter strategies (early, mcap).
    this.watchSec = Math.max(60, ...cfg.strategies.filter((p) => p.kind === "filter").map((p) => p.maxAgeSec));
    this.notifier = new Notifier(cfg.telegramBotToken, cfg.telegramChatId);
    this.leaders = new Set(cfg.strategies.flatMap((p) => [...p.copyWallets]));
    const rev = cfg.strategies.find((p) => p.kind === "revival");
    this.snapshots = cfg.snapshotMcapSol
      ? new SnapshotRecorder(this.market, cfg.snapshotMcapSol, rev?.takeProfitMcapSol || 300, rev?.stopMcapSol || 30, cfg.snapshotHorizonMin, this.leaders, this.model ? (f) => this.model!.score(f) : undefined)
      : null;
    this.raw = cfg.recordRawTrades ? new RawTradeRecorder() : null;
    this.paths = cfg.pathsMcapSol ? new PathRecorder(this.market, cfg.pathsMcapSol, this.leaders, (t) => this.leaderRemaining(t)) : null;
    this.ai = cfg.aiEnabled ? new NarrativeScorer(cfg.rpcHttpUrl, cfg.aiModel, cfg.aiMaxPerHour) : null;
    this.mentions = new MentionStream(cfg.rpcWsUrl, (sig, logs, key) => this.onMentionLogs(sig, logs, key));
    for (const w of this.leaders) this.mentions.add(w); // the leaders' PumpSwap trades
    this.tokens = cfg.strategies.some((p) => p.kind === "checklist") ? new TokenBook() : null;
    this.tokens?.loadSmart();
  }

  private symbolFor(mint: string): string {
    return this.market.get(mint)?.create?.symbol ?? this.watching.get(mint)?.create.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  }

  onEvent(sig: string, ev: PumpEvent): void {
    if (ev.kind === "create") this.onCreate(sig, ev.data);
    else if (ev.kind === "trade") this.onTrade(sig, ev.data);
    else this.onComplete(ev.data);
  }

  private onCreate(sig: string, ev: CreateEvent): void {
    const w = new TokenWatch(ev, sig);
    this.watching.set(ev.mint, w);
    this.market.onCreate(ev);
    if (ev.solQuoted && !ev.mayhem) this.tokens?.onCreate({ t: Date.now(), mint: ev.mint, name: ev.name, symbol: ev.symbol, uri: ev.uri, creator: ev.creator, user: ev.user }, false);
    for (const book of this.books) {
      if (book.p.kind === "sniper") setTimeout(() => this.checkSniper(book, w), book.p.sniper!.decideMs);
    }
  }

  /** sniper strategy: decide on a launch decideMs after its create, from what the stream has shown so far. */
  private checkSniper(book: Book, w: TokenWatch): void {
    const r = book.p.sniper!, c = w.create;
    book.launches++;
    const bundlePct = (Number(w.bundleTokens) / 1e15) * 100; // supply is 1B tokens with 6 decimals
    const best = this.devs.get(c.creator) ?? 0;
    const why =
      !c.solQuoted ? "not SOL-quoted" :
      c.mayhem ? "mayhem mode" :
      w.devSold ? "dev sold" :
      w.devBuySol < r.minDevBuySol ? "dev buy too small" :
      w.devBuySol > r.maxDevBuySol ? "dev buy too big" :
      r.maxBundlePct && bundlePct > r.maxBundlePct ? "bundle too big" :
      r.maxDevBestMcapSol && best >= r.maxDevBestMcapSol ? "famous creator" : "";
    if (why) {
      book.skips.set(why, (book.skips.get(why) ?? 0) + 1);
      return void log.debug(`[${book.name}] skip ${c.symbol}: ${why}`);
    }
    // No trade seen yet (the dev did not buy, or the stream missed it): the curve is still at its start.
    const t: TradeEvent = w.lastTrade ?? {
      mint: c.mint, user: c.user, isBuy: true, solAmount: 0n, tokenAmount: 0n,
      virtualSolReserves: 30_000_000_000n, virtualTokenReserves: 1_073_000_000_000_000n, realTokenReserves: INITIAL_REAL_TOKEN_RESERVES,
      feeBps: this.launchFeeBps, solQuoted: true, mayhem: false,
    };
    const mcap = mcapSol(t.virtualSolReserves, t.virtualTokenReserves);
    this.enter(book, c.symbol, t,
      `snipe · dev buy ${w.devBuySol.toFixed(2)} SOL · bundle ${bundlePct.toFixed(1)}% (${w.buyers.size} wallets) · ` +
        `creator best ${best ? best.toFixed(0) + " SOL" : "new"} · mcap ${mcap.toFixed(0)} SOL`);
  }

  /** (Re)load data/devs.json ({devs: {address: [launched, migrated, best_mcap_sol]}}) when it changed. */
  private loadDevs(): void {
    const path = "data/devs.json";
    if (!this.books.some((b) => b.p.sniper?.maxDevBestMcapSol) || !existsSync(path)) return;
    const mtime = statSync(path).mtimeMs;
    if (mtime === this.devsMtime) return;
    try {
      const j = JSON.parse(readFileSync(path, "utf8"));
      this.devs = new Map(Object.entries(j.devs as Record<string, number[]>).map(([a, v]) => [a, v[2]]));
      this.devsMtime = mtime;
      log.info(`loaded ${this.devs.size} creators from ${path}`);
    } catch (e: any) {
      log.warn(`could not read ${path}: ${e.message}`);
    }
  }

  private onTrade(sig: string, t: TradeEvent): void {
    if (t.solQuoted && !t.mayhem) {
      this.raw?.onTrade(t, "c");
      const s = this.market.onTrade(t);
      if (s.mcap < 35) this.launchFeeBps = t.feeBps;
      if (t.isBuy && this.leaders.has(t.user)) this.snapshots?.onLeaderBuy(t.mint); // before onTrade: it may be the crossing
      if (this.leaders.has(t.user)) this.pushLeader(t, "curve");
      if (this.ai) this.maybeRateNarrative(s, t);
      this.snapshots?.onTrade(s);
      this.paths?.onTrade(s, t);
      for (const book of this.books) {
        if (book.p.kind === "revival") this.checkRevival(book, s, t);
        else if (book.p.kind === "callout") this.checkCallout(book, s, t);
        else if (book.p.kind === "slowcook") this.checkSlowcook(book, s, t);
        else if (book.p.kind === "ml") this.checkMl(book, s, t);
      }
      if (this.tokens) {
        this.tokens.onTrade(t.mint, { t: Date.now(), user: t.user, buy: t.isBuy, sol: toSol(t.solAmount), tokens: Number(t.tokenAmount), mcap: s.mcap }, false);
        for (const book of this.books) if (book.p.kind === "checklist") this.checkChecklist(book, t);
      }
    }
    for (const book of this.books) {
      const pos = book.tracker.positions.get(t.mint);
      if (pos) {
        pos.state = t;
        this.checkExit(book, pos);
      }
    }
    for (const book of this.books) {
      if ((book.p.kind === "copy" || book.p.kind === "callout") && book.p.copyWallets.has(t.user)) this.onLeaderTrade(book, t);
    }
    const w = this.watching.get(t.mint);
    if (!w) return;
    w.onTrade(sig, t);
    for (const book of this.books) {
      if (book.p.kind !== "filter" || book.holds(t.mint)) continue;
      const { enter, reason } = book.strategy.evaluate(w);
      if (!reason) continue;
      w.decidedBy.add(book.name);
      if (!enter) {
        log.debug(`[${book.name}] skip ${w.create.symbol}: ${reason}`);
        continue;
      }
      this.enter(book, w.create.symbol, t, reason);
    }
  }

  /** Do we still care about this migrated token's PumpSwap price? */
  private needsPool(mint: string): boolean {
    return Boolean(this.paths?.isTracked(mint)) || this.books.some((b) => b.tracker.positions.has(mint));
  }

  /** Transactions from the mention stream (leader wallets, watched pools): PumpSwap events only. */
  private onMentionLogs(sig: string, logs: string[], key: string): void {
    this.mentionTxs++;
    if (this.leaders.has(key)) {
      this.leaderTxs++;
      log.debug(`leader tx ${sig.slice(0, 16)} via wallet subscription`);
    }
    for (const e of ammEventsFromLogs(logs)) {
      if (isPoolCreated(e)) {
        this.poolMint.set(e.pool, { mint: e.baseMint, quoteMint: e.quoteMint });
        continue;
      }
      const info = this.poolMint.get(e.pool);
      if (info) this.onAmmTrade(toTradeEvent(e, info.mint, info.quoteMint));
      else if (this.leaders.has(e.user)) void this.resolvePool(e); // a pool we never saw created
    }
  }

  private async resolvePool(e: AmmTrade): Promise<void> {
    const info = await fetchPoolMints(this.cfg.rpcHttpUrl, e.pool);
    if (!info) return void log.debug(`could not read pool ${e.pool}`);
    this.poolMint.set(e.pool, { mint: info.baseMint, quoteMint: info.quoteMint });
    this.onAmmTrade(toTradeEvent(e, info.baseMint, info.quoteMint));
  }

  /** A PumpSwap trade of a token we hold, record, or that a leader traded. */
  private onAmmTrade(t: TradeEvent): void {
    if (!t.solQuoted || t.mayhem) return;
    this.ammTrades++;
    this.raw?.onTrade(t, "a");
    const s = this.market.onTrade(t);
    this.paths?.onTrade(s, t);
    this.tokens?.onTrade(t.mint, { t: Date.now(), user: t.user, buy: t.isBuy, sol: toSol(t.solAmount), tokens: Number(t.tokenAmount), mcap: s.mcap }, true);
    for (const book of this.books) {
      const pos = book.tracker.positions.get(t.mint);
      if (pos) {
        pos.state = t;
        this.checkExit(book, pos);
      }
      if ((book.p.kind === "copy" || book.p.kind === "callout") && book.p.copyWallets.has(t.user)) this.onLeaderTrade(book, t, true);
    }
    if (this.leaders.has(t.user)) {
      this.pushLeader(t, "PumpSwap");
      log.debug(`leader PumpSwap ${t.isBuy ? "buy" : "sell"} ${this.symbolFor(t.mint)} ${toSol(t.solAmount).toFixed(3)} SOL · mcap ${mcapSol(t.virtualSolReserves, t.virtualTokenReserves).toFixed(0)} SOL`);
    }
  }

  /** revival strategy: an older token just climbed through the entry market cap. */
  private checkRevival(book: Book, s: MintState, t: TradeEvent): void {
    const p = book.p;
    if (!(s.prevMcap < p.entryMcapSol && s.mcap >= p.entryMcapSol)) return;
    if (book.entered.has(s.mint) || book.tracker.positions.has(s.mint)) return;
    if (p.maxMcapSol && s.mcap > p.maxMcapSol) return void log.debug(`[${book.name}] skip ${this.symbolFor(s.mint)}: jumped to ${s.mcap.toFixed(0)} SOL`);
    const age = this.market.ageSec(s);
    if (age.sec < p.minAgeSec) return;
    book.entered.add(s.mint);
    const r = this.market.recent(s);
    const ageText = `${age.exact ? "" : ">"}${Math.round(age.sec / 60)}m`;
    this.enter(book, this.symbolFor(s.mint), t,
      `revival · age ${ageText} · mcap ${s.mcap.toFixed(0)} SOL (high ${s.athMcap.toFixed(0)}) · 5m buy ${r.buySol.toFixed(1)}/sell ${r.sellSol.toFixed(1)} SOL`);
  }

  /** Ask the narrative AI about leader buys and about crossings the model likes (record-only). */
  private maybeRateNarrative(s: MintState, t: TradeEvent): void {
    const known = s.create ? { name: s.create.name, symbol: s.create.symbol, uri: s.create.uri } : undefined;
    const crossed = s.prevMcap < 45 && s.mcap >= 45;
    const leaderBuy = t.isBuy && this.leaders.has(t.user);
    if (!crossed && !leaderBuy) return;
    const ml = this.model ? this.model.score(crossingFeatures(s, this.market, this.leaders)) : null;
    if (leaderBuy) this.ai!.request(s.mint, "leader_buy", ml, known);
    else if (ml !== null && ml >= this.cfg.aiMinMlScore) this.ai!.request(s.mint, "crossing", ml, known);
  }

  /** slowcook strategy: a token crossing the entry level that looks like the leader's picks. */
  private checkSlowcook(book: Book, s: MintState, t: TradeEvent): void {
    const p = book.p, r = p.slowcook!;
    if (!(s.prevMcap < p.entryMcapSol && s.mcap >= p.entryMcapSol)) return;
    if (book.entered.has(s.mint) || book.tracker.positions.has(s.mint)) return;
    if (p.maxMcapSol && s.mcap > p.maxMcapSol) return; // one big buy jumped past the level
    const age = this.market.ageSec(s);
    if (age.sec < r.minAgeSec) return;
    const h = historyFeatures(s, this.leaders); // same measurements the snapshot analysis used
    const hold = holderFeatures(s, this.leaders);
    const fromThirty = h.min_since_30; // NaN if we never saw it below 30 SOL
    const why =
      !(hold.top10_pct <= r.maxTop10Pct) ? `top-10 holders ${hold.top10_pct}%` :
      !(h.max_buy_15m <= r.maxBuy15mSol) ? `big buy ${h.max_buy_15m} SOL` :
      !(fromThirty >= r.minMinSince30) ? `climbed from 30 SOL in ${Number.isNaN(fromThirty) ? "?" : fromThirty.toFixed(1)} min` :
      !(h.buy_sol_5m <= r.maxBuySol5m) ? `${h.buy_sol_5m} SOL bought in 5 min` : "";
    book.entered.add(s.mint); // one decision per token per run
    if (why) return void log.debug(`[${book.name}] skip ${this.symbolFor(s.mint)}: ${why}`);
    const ageText = `${age.exact ? "" : ">"}${Math.round(age.sec / 60)}m`;
    this.enter(book, this.symbolFor(s.mint), t,
      `slowcook · age ${ageText} · ${fromThirty.toFixed(0)}m from 30 SOL · top10 ${hold.top10_pct}% · max buy ${h.max_buy_15m} · 5m buy ${h.buy_sol_5m} SOL · mcap ${s.mcap.toFixed(0)} SOL`);
  }

  /** ml strategy: score the token at the crossing with the trained model. */
  private checkMl(book: Book, s: MintState, t: TradeEvent): void {
    const p = book.p;
    if (!this.model || !(s.prevMcap < p.entryMcapSol && s.mcap >= p.entryMcapSol)) return;
    if (book.entered.has(s.mint) || book.tracker.positions.has(s.mint)) return;
    if (p.maxMcapSol && s.mcap > p.maxMcapSol) return; // one big buy jumped past the level
    book.entered.add(s.mint); // one decision per token per run
    const score = this.model.score(crossingFeatures(s, this.market, this.leaders));
    const thr = p.mlThreshold || this.model.threshold;
    if (score < thr) return void log.debug(`[${book.name}] skip ${this.symbolFor(s.mint)}: score ${score.toFixed(3)} < ${thr.toFixed(3)}`);
    const age = this.market.ageSec(s);
    this.enter(book, this.symbolFor(s.mint), t,
      `ml score ${score.toFixed(3)} (>= ${thr.toFixed(3)}) · age ${age.exact ? "" : ">"}${Math.round(age.sec / 60)}m · mcap ${s.mcap.toFixed(0)} SOL`);
  }

  /**
   * checklist strategy: a young curve token with net buying coming in that passes every check of
   * src/checklist.ts (unknown counts as a fail here). Cheap tests first; the full check at most every 2 s.
   */
  private checkChecklist(book: Book, t: TradeEvent): void {
    const p = book.p, r = p.checklist!, now = Date.now();
    if (!t.isBuy || book.entered.has(t.mint) || book.holds(t.mint)) return;
    const tok = this.tokens!.get(t.mint);
    if (!tok?.launch || tok.launch.inferred || tok.migrated) return;
    const age = (now - tok.launch.t) / 1000;
    if (age < r.minAgeSec || age > r.maxAgeSec || tok.balances.size < r.minHolders) return;
    if (tok.mcap < p.minMcapSol || (p.maxMcapSol && tok.mcap > p.maxMcapSol)) return;
    if (now - (this.checkedAt.get(t.mint) ?? 0) < 2_000) return;
    this.checkedAt.set(t.mint, now);
    const sum = summarize(tok, this.tokens!.smart, now);
    if (sum.net60s < r.minNet60sSol) return;
    const list = checklist(sum, r.minHolders);
    const bad = list.find((c) => c.ok !== true);
    if (bad) return void log.debug(`[${book.name}] skip ${tok.symbol || t.mint.slice(0, 6)}: ${bad.label} (${bad.detail})`);
    book.entered.add(t.mint); // one entry per token per run
    this.enter(book, this.symbolFor(t.mint), t,
      `checklist · age ${Math.round(age / 60)}m · ${sum.holders} holders · top1 ${sum.top1.toFixed(0)}% · bundle holds ${sum.bundle!.holdPct.toFixed(1)}% · ` +
        `risk ${Math.round(sum.dumpRisk! * 100)}% · net 60s ${sum.net60s.toFixed(1)} SOL · mcap ${sum.mcap.toFixed(0)} SOL`);
  }

  /** callout strategy: a token the leader bought reached the entry multiple of its entry. */
  private checkCallout(book: Book, s: MintState, t: TradeEvent): void {
    const le = book.leaderEntries.get(s.mint);
    if (!le || book.entered.has(s.mint) || book.tracker.positions.has(s.mint)) return;
    const x = s.mcap / le.mcap;
    if (x < book.p.entryMultiple || x > book.p.maxEntryMultiple) return; // not there yet, or jumped past (may come back)
    book.entered.add(s.mint);
    const ageMin = Math.round((Date.now() - le.at) / 60_000);
    this.enter(book, this.symbolFor(s.mint), t,
      `callout · ${le.who} entry ${le.mcap.toFixed(0)} → ${s.mcap.toFixed(0)} SOL (${x.toFixed(1)}x) after ${ageMin}m · mcap ${s.mcap.toFixed(0)} SOL`,
      (pos) => {
        pos.leader = le.leader;
        if (book.p.stopAtLeaderEntry) pos.stopMcap = le.mcap;
      });
  }

  /** copy / callout strategies: a leader wallet traded on a bonding curve. */
  private onLeaderTrade(book: Book, t: TradeEvent, amm = false): void {
    const key = `${t.user}:${t.mint}`;
    const held = book.leaderTokens.get(key) ?? 0n;
    const sol = toSol(t.solAmount);
    const mcap = mcapSol(t.virtualSolReserves, t.virtualTokenReserves);
    const who = `${t.user.slice(0, 4)}…${t.user.slice(-4)}`;
    const symbol = this.symbolFor(t.mint);
    if (book.p.kind === "callout") {
      if (t.isBuy) {
        book.leaderTokens.set(key, held + t.tokenAmount);
        if (amm || book.leaderEntries.has(t.mint) || book.entered.has(t.mint) || !t.solQuoted || t.mayhem) return;
        if (sol < book.p.copyMinBuySol || (book.p.maxMcapSol && mcap > book.p.maxMcapSol)) return;
        book.leaderEntries.set(t.mint, { mcap, at: Date.now(), who, leader: t.user });
        log.info(`[${book.name}] watching ${symbol}: ${who} bought at ${mcap.toFixed(0)} SOL, entry at ${(mcap * book.p.entryMultiple).toFixed(0)}`);
        return;
      }
      const est = held > t.tokenAmount ? held - t.tokenAmount : 0n; // our own tally, fallback only
      if (est > 0n) book.leaderTokens.set(key, est);
      else book.leaderTokens.delete(key);
      void this.leaderRemaining(t).then((rem) => {
        if ((rem ?? est) > 0n) return; // partial sell: keep holding to migration
        book.leaderEntries.delete(t.mint); // leader is out: don't enter later
        const pos = book.tracker.positions.get(t.mint);
        if (pos && book.p.exitWithLeader) {
          this.sell(book, pos, pos.tokens, `leader exited · ${who} holds none${rem === null ? " (estimated)" : ""} · mcap ${mcap.toFixed(0)} SOL`);
        }
      });
      return;
    }
    if (t.isBuy) {
      book.leaderTokens.set(key, held + t.tokenAmount);
      if (book.holds(t.mint)) return; // already following this token; don't add
      if (amm && !book.p.copyAmmBuys) return; // migrated token: only its sells matter to us
      if (!t.solQuoted || t.mayhem) return;
      if (sol < book.p.copyMinBuySol) return void log.debug(`[${book.name}] skip ${who} buy of ${sol.toFixed(3)} SOL: too small`);
      if (book.p.maxMcapSol && mcap > book.p.maxMcapSol) return void log.debug(`[${book.name}] skip ${symbol}: mcap ${mcap.toFixed(0)} SOL`);
      this.enter(book, symbol, t, `copy ${who} buy ${sol.toFixed(2)} SOL · mcap ${mcap.toFixed(0)} SOL`, (pos) => (pos.leader = t.user));
      return;
    }
    // Leader sold: sell the same share of our position.
    const estShare = held > 0n ? Math.min(1, Number(t.tokenAmount) / Number(held)) : 1; // fallback only
    const left = held > t.tokenAmount ? held - t.tokenAmount : 0n;
    if (left > 0n) book.leaderTokens.set(key, left);
    else book.leaderTokens.delete(key);
    if (!book.tracker.positions.has(t.mint)) return;
    void this.leaderRemaining(t).then((rem) => {
      const pos = book.tracker.positions.get(t.mint); // may have closed meanwhile; its state is the latest trade
      if (!pos) return;
      const share = rem === null ? estShare : Number(t.tokenAmount) / Number(t.tokenAmount + rem);
      const detail = `${who} sold ${(share * 100).toFixed(0)}% of bag${rem === null ? " (estimated)" : ""} · mcap ${mcap.toFixed(0)} SOL`;
      if (share >= 0.95) this.sell(book, pos, pos.tokens, `leader sold · ${detail}`);
      else this.sell(book, pos, (pos.tokens * BigInt(Math.round(share * 10_000))) / 10_000n, `leader sold part · ${detail}`);
    });
  }

  /**
   * Buy for a strategy. Like a real transaction, the paper fill happens entryDelayMs after the
   * signal at the price then; it is cancelled if the price ran away by more than entryMaxChasePct.
   */
  private enter(book: Book, symbol: string, t: TradeEvent, reason: string, onFilled?: (pos: Position) => void): void {
    const tag = `[${book.name}]`;
    if (this.paused) return void log.info(`${tag} signal on ${symbol} but paused`);
    const { ok, why } = book.risk.canOpen(book.tracker.positions.size + book.pending.size, book.executor.balanceSol);
    if (!ok) return void log.info(`${tag} signal on ${symbol} but blocked: ${why}`);
    if (book.holds(t.mint)) return;
    const signalMcap = mcapSol(t.virtualSolReserves, t.virtualTokenReserves);
    book.pending.add(t.mint);
    const fill = () => {
      book.pending.delete(t.mint);
      const state = this.market.get(t.mint)?.last ?? t; // latest trade, curve or PumpSwap
      const nowMcap = mcapSol(state.virtualSolReserves, state.virtualTokenReserves);
      if (nowMcap > signalMcap * (1 + this.cfg.entryMaxChasePct / 100)) {
        return void log.info(`${tag} cancel ${symbol}: price ran from ${signalMcap.toFixed(0)} to ${nowMcap.toFixed(0)} SOL before our buy would land`);
      }
      const size = book.p.buySizeSol;
      if (book.executor.balanceSol < size) return;
      const tokens = book.executor.buy(state, size);
      const pos = new Position(t.mint, symbol, tokens, size, state, reason);
      book.tracker.positions.set(t.mint, pos);
      log.info(
        `${tag} BUY  ${symbol.padEnd(10)} ${size.toFixed(3)} SOL @ ` +
          `${priceSol(state.virtualSolReserves, state.virtualTokenReserves).toExponential(3)} (signal ${signalMcap.toFixed(0)} → fill ${nowMcap.toFixed(0)} SOL)  fee=${state.feeBps}bps  (${reason})  ${t.mint}`,
      );
      if (this.cfg.telegramTrades && book.p.telegramTrades !== false) this.notifier.send(msg.buy(book.name, symbol, t.mint, size, reason));
      this.pushFeed({ type: "buy", strategy: book.name, symbol, mint: t.mint, sol: size, reason });
      onFilled?.(pos);
    };
    const delay = book.p.entryDelayMs ?? this.cfg.entryDelayMs;
    if (delay > 0) setTimeout(fill, delay);
    else fill();
  }


  private onComplete(ev: CompleteEvent): void {
    this.watching.delete(ev.mint);
    this.paths?.onGraduate(ev.mint);
    try {
      const pool = poolForMint(ev.mint);
      this.poolMint.set(pool, { mint: ev.mint, quoteMint: "So11111111111111111111111111111111111111112" });
      if (this.needsPool(ev.mint)) this.mentions.add(pool); // keep pricing it on PumpSwap
    } catch (e: any) {
      log.warn(`no PumpSwap pool for ${ev.mint}: ${e.message}`);
    }
    for (const book of this.books) {
      const pos = book.tracker.positions.get(ev.mint);
      if (pos) this.checkExit(book, pos, true);
    }
  }

  private checkExit(book: Book, pos: Position, graduated = false, forceReason?: string): void {
    if (pos.closing && !forceReason) return;
    const value = book.executor.quoteSell(pos.state, pos.tokens);
    const reason = forceReason ?? book.tracker.exitReason(pos, value, graduated);
    if (reason) this.sell(book, pos, pos.tokens, reason, forceReason === "shutdown");
  }

  /** Sell `tokens` of a position (all of it closes the position) at its latest curve state. */
  /** Sell; like a real transaction the paper fill happens exitDelayMs later, at the price then. */
  private sell(book: Book, pos: Position, tokens: bigint, reason: string, immediate = false): void {
    if (tokens <= 0n) return;
    const full = tokens >= pos.tokens;
    if (full) {
      if (pos.closing && !immediate) return;
      pos.closing = true;
    }
    const delay = book.p.exitDelayMs ?? this.cfg.exitDelayMs;
    if (immediate || delay <= 0) return this.sellNow(book, pos, full ? pos.tokens : tokens, reason);
    setTimeout(() => this.sellNow(book, pos, full ? pos.tokens : tokens, reason), delay);
  }

  private sellNow(book: Book, pos: Position, tokens: bigint, reason: string): void {
    if (!book.tracker.positions.has(pos.mint)) return; // already closed
    if (pos.closing) tokens = pos.tokens; // a full exit takes whatever is left
    tokens = tokens > pos.tokens ? pos.tokens : tokens;
    if (tokens <= 0n) return;
    const full = tokens >= pos.tokens;
    const cost = full ? pos.costSol : pos.costSol * (Number(tokens) / Number(pos.tokens));
    const proceeds = book.executor.sell(pos.state, full ? pos.tokens : tokens);
    // the trigger's "+47%" was the price at the signal; label the exit with what the fill got
    reason = reason.replace(/([+-]\d+%)$/, () => `${proceeds >= cost ? "+" : ""}${((proceeds / cost - 1) * 100).toFixed(0)}%`);
    const pnl = full ? book.tracker.close(pos, proceeds, reason) : book.tracker.closePart(pos, tokens, proceeds, reason);
    book.risk.recordPnl(pnl);
    if (this.cfg.telegramTrades && book.p.telegramTrades !== false) {
      const pct = (proceeds / cost - 1) * 100;
      this.notifier.send(
        msg.sell(book.name, pos.symbol, pos.mint, pnl, pct, reason.replace(/\s*[+-]\d+%$/, ""), pos.holdSec(), book.executor.balanceSol),
      );
    }
    this.pushFeed({ type: "sell", strategy: book.name, symbol: pos.symbol, mint: pos.mint, pnl, pct: (proceeds / cost - 1) * 100, reason });
    log.info(
      `[${book.name}] SELL ${pos.symbol.padEnd(10)} ${pnl >= 0 ? "+" : ""}${pnl.toFixed(4)} SOL  (${reason})  ` +
        `balance=${book.executor.balanceSol.toFixed(4)} SOL`,
    );
  }

  private pushFeed(item: Record<string, unknown>): void {
    this.feed.unshift({ t: Date.now(), ...item });
    if (this.feed.length > 100) this.feed.pop();
    this.dashboard?.push();
  }

  private pushLeader(t: TradeEvent, venue: string): void {
    this.leaderFeed.unshift({
      t: Date.now(), isBuy: t.isBuy, symbol: this.symbolFor(t.mint), mint: t.mint, sol: toSol(t.solAmount),
      mcap: mcapSol(t.virtualSolReserves, t.virtualTokenReserves), venue,
    });
    if (this.leaderFeed.length > 60) this.leaderFeed.pop();
    this.dashboard?.push();
  }

  /** Record each strategy's equity once a minute for the dashboard charts (last 24 h). */
  sampleEquity(): void {
    const now = Date.now();
    for (const b of this.books) {
      const h = this.equityHistory.get(b.name) ?? [];
      h.push([now, +(b.executor.balanceSol + b.openValueSol()).toFixed(4)]);
      if (h.length > 1440) h.shift();
      this.equityHistory.set(b.name, h);
    }
  }

  /** Everything the dashboard shows. No secrets. */
  state(): unknown {
    const now = Date.now();
    const positions = this.books.flatMap((b) =>
      [...b.tracker.positions.values()].map((p) => {
        const value = b.executor.quoteSell(p.state, p.tokens);
        return {
          strategy: b.name, symbol: p.symbol, mint: p.mint, costSol: p.costSol, valueSol: value,
          pct: (value / p.costSol - 1) * 100, holdSec: p.holdSec(), reason: p.reason,
          mcap: mcapSol(p.state.virtualSolReserves, p.state.virtualTokenReserves),
        };
      }));
    const watching = this.books.flatMap((b) =>
      [...b.leaderEntries].map(([mint, le]) => ({
        symbol: this.symbolFor(mint), mint, leaderMcap: le.mcap, target: le.mcap * b.p.entryMultiple,
        mcapNow: this.market.get(mint)?.mcap ?? 0, ageSec: (now - le.at) / 1000,
      })));
    return {
      now, uptimeSec: (now - this.startedAt) / 1000, paused: this.paused,
      health: {
        reconnects: streamHealth.reconnects,
        lastMessageAgoSec: streamHealth.lastMessageAt ? (now - streamHealth.lastMessageAt) / 1000 : null,
        mentions: this.mentions.size,
      },
      books: this.books.map((b) => {
        const v = b.view();
        const sniper = b.p.kind === "sniper" ? { launches: b.launches, skips: Object.fromEntries(b.skips) } : {};
        return { name: b.name, equity: v.equitySol, balance: v.balanceSol, start: v.startBalanceSol, stats: v.stats, open: v.open, maxOpen: v.maxOpen, ...sniper, history: this.equityHistory.get(b.name) ?? [] };
      }),
      positions,
      trades: this.books.flatMap((b) => b.tracker.history).sort((a, b) => b.closedAt - a.closedAt).slice(0, 30),
      feed: this.feed,
      leader: this.leaderFeed,
      watching,
      data: {
        snapshotsPending: this.snapshots?.pendingCount ?? 0, pathsTracked: this.paths?.size ?? 0, tokensTracked: this.market.size,
        leaderTxs: this.leaderTxs, ammTrades: this.ammTrades,
      },
    };
  }

  private remainingCache = new Map<string, { at: number; p: Promise<bigint | null> }>();

  /**
   * The leader's token balance right after one of its sells, read from the chain ("processed",
   * so it already includes that sell). Its bag can be bigger than the buys we saw (bought before
   * the bot started, or during a disconnect), so this, not our own tally, decides what share it
   * sold. One lookup per sell, shared by all strategies. null if the RPC call failed.
   */
  leaderRemaining(t: TradeEvent): Promise<bigint | null> {
    const key = `${t.user}:${t.mint}:${t.tokenAmount}`;
    const now = Date.now();
    for (const [k, v] of this.remainingCache) if (now - v.at > 30_000) this.remainingCache.delete(k);
    let c = this.remainingCache.get(key);
    if (!c) {
      c = { at: now, p: tokenBalance(this.cfg.rpcHttpUrl, t.user, t.mint, "processed") };
      this.remainingCache.set(key, c);
    }
    return c.p;
  }

  private reconciling = false;

  /** Exit positions whose leader no longer holds the token (its sell may have been missed). */
  async reconcileLeaders(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      for (const book of this.books) {
        if (book.p.kind !== "copy" && book.p.kind !== "callout") continue;
        for (const pos of [...book.tracker.positions.values()]) {
          if (!pos.leader || pos.holdSec() < 120) continue; // the chain can lag the stream
          const bal = await tokenBalance(this.cfg.rpcHttpUrl, pos.leader, pos.mint);
          await new Promise((r) => setTimeout(r, 1_000)); // stay under the public RPC's per-call limit
          if (bal !== 0n || !book.tracker.positions.has(pos.mint)) continue;
          book.leaderTokens.delete(`${pos.leader}:${pos.mint}`);
          if (book.p.kind === "copy" || book.p.exitWithLeader) {
            this.sell(book, pos, pos.tokens, `leader exited · balance check: ${pos.leader.slice(0, 4)}… holds none`);
          }
        }
        // Watchlist entries are dropped when a leader sell shows it holds nothing (see onLeaderTrade).
      }
    } finally {
      this.reconciling = false;
    }
  }

  housekeeping(): void {
    this.loadDevs();
    if (this.tokens) {
      // the strategy only looks at tokens up to maxAgeSec old: keep 2 h of idle tokens, not the checker's 24 h
      const now = Date.now();
      if (now - this.tokensPrunedAt > 60_000) {
        this.tokensPrunedAt = now;
        this.tokens.prune(now + 24 * 3600_000 - 2 * 3600_000, (mint) => this.books.some((b) => b.tracker.positions.has(mint)));
        this.tokens.loadSmart();
        for (const [mint, at] of this.checkedAt) if (now - at > 3600_000) this.checkedAt.delete(mint);
      }
    }
    for (const [mint, w] of this.watching) if (w.ageSec() > this.watchSec) this.watching.delete(mint);
    this.market.prune((mint) => this.snapshots?.isPending(mint) || this.paths?.isTracked(mint) || this.books.some((b) => b.tracker.positions.has(mint)));
    this.snapshots?.flush();
    for (const [pool, info] of this.poolMint) {
      if (this.mentions.has(pool) && !this.needsPool(info.mint)) this.mentions.remove(pool);
    }
    if (this.poolMint.size > 20_000) this.poolMint = new Map([...this.poolMint].slice(-10_000));
    for (const book of this.books) {
      for (const [mint, le] of book.leaderEntries) if (Date.now() - le.at > book.p.maxAgeSec * 1000) book.leaderEntries.delete(mint);
    }
    for (const book of this.books) {
      for (const pos of [...book.tracker.positions.values()]) this.checkExit(book, pos); // time exits for quiet tokens
    }
  }

  stats(): void {
    for (const book of this.books) {
      const skips = book.p.kind === "sniper" ? ` launches=${book.launches} skipped: ${[...book.skips].map(([k, n]) => `${k} ${n}`).join(", ") || "none"}` : "";
      log.info(`[stats] [${book.name}] ${book.tracker.summary()} balance=${book.executor.balanceSol.toFixed(4)} SOL${skips}`);
    }
    log.info(`[stats] watching=${this.watching.size} tracked=${this.market.size} snapshots_pending=${this.snapshots?.pendingCount ?? 0} paths=${this.paths?.size ?? 0} mentions=${this.mentions.size} mention_txs=${this.mentionTxs} leader_txs=${this.leaderTxs} amm_trades=${this.ammTrades}`);
  }

  /** Telegram commands. Read-only ones are open to everyone in the bot's chats. */
  commands(): Record<string, Command> {
    const cmds: Record<string, Command> = {
      status: {
        description: "Equity, today's PnL, open positions per strategy",
        run: () =>
          msg.status({
            paused: this.paused,
            uptimeSec: (Date.now() - this.startedAt) / 1000,
            watching: this.watching.size,
            books: this.books.map((b) => b.view()),
          }),
      },
      positions: {
        description: "Open positions with live PnL",
        run: () =>
          msg.positions(
            this.books.flatMap((b) =>
              [...b.tracker.positions.values()].map((p) => ({
                strategy: b.name, symbol: p.symbol, mint: p.mint, costSol: p.costSol,
                valueSol: b.executor.quoteSell(p.state, p.tokens), holdSec: p.holdSec(),
              })),
            ),
          ),
      },
      trades: {
        description: "Last 10 closed trades",
        run: () =>
          msg.trades(
            this.books
              .flatMap((b) => b.tracker.history)
              .sort((a, b) => b.closedAt - a.closedAt)
              .slice(0, 10),
          ),
      },
      pnl: { description: "Session stats per strategy", run: () => msg.summary("Session", this.books.map((b) => b.view())) },
      pause: {
        description: "Stop opening new positions",
        ownerOnly: true,
        run: () => {
          this.paused = true;
          log.info("paused via Telegram");
          return "⏸ Paused. No new positions; open ones still exit normally. /resume to continue.";
        },
      },
      resume: {
        description: "Start opening positions again",
        ownerOnly: true,
        run: () => {
          this.paused = false;
          log.info("resumed via Telegram");
          return "▶️ Resumed.";
        },
      },
      help: { description: "List commands", run: () => msg.help(cmds) },
    };
    return cmds;
  }

  postSummary(title: string, sinceMs = 0): void {
    this.notifier.send(msg.summary(title, this.books.map((b) => b.view(sinceMs))));
  }

  /** Mark open positions to market so the trade logs are complete, then flush Telegram. */
  async shutdown(): Promise<void> {
    for (const book of this.books) {
      for (const pos of [...book.tracker.positions.values()]) this.checkExit(book, pos, false, "shutdown");
      log.info(`[final] [${book.name}] ${book.tracker.summary()} balance=${book.executor.balanceSol.toFixed(4)} SOL`);
    }
    this.snapshots?.flush(true);
    this.paths?.flush();
    this.raw?.flush();
    this.notifier.send(msg.stopped(this.books.map((b) => b.view())));
    await this.notifier.drain();
  }
}

function watch(sig: string, ev: PumpEvent): void {
  if (ev.kind === "create") {
    const d = ev.data;
    log.info(`NEW   ${d.symbol.padEnd(10)} ${d.name.slice(0, 30).padEnd(30)} ${d.mint}${d.solQuoted ? "" : "  (non-SOL quote)"}${d.mayhem ? "  (mayhem)" : ""}`);
  } else if (ev.kind === "trade") {
    const t = ev.data;
    if (!t.solQuoted || t.mayhem) return;
    log.info(
      `${t.isBuy ? "BUY  " : "SELL "} ${toSol(t.solAmount).toFixed(3).padStart(8)} SOL  mint=${t.mint}  ` +
        `price=${priceSol(t.virtualSolReserves, t.virtualTokenReserves).toExponential(3)}  ` +
        `curve=${(curveProgress(t.realTokenReserves) * 100).toFixed(1).padStart(4)}%  fee=${t.feeBps}bps`,
    );
  } else {
    log.info(`GRADUATED ${ev.data.mint}`);
  }
}

function main(): void {
  const args = process.argv.slice(2);
  log.setVerbose(args.includes("-v") || args.includes("--verbose"));
  const cfg = loadConfig();

  if (args.includes("--watch")) return streamEvents(cfg.rpcWsUrl, watch, cfg.rpcWsConnections);

  const bot = new Bot(cfg);
  const names = cfg.strategies.map((p) => p.name);
  log.info(`paper trading strategies ${names.join(", ")} with ${cfg.strategies[0].paperStartBalanceSol.toFixed(2)} SOL each`);
  streamEvents(cfg.rpcWsUrl, (sig, ev) => bot.onEvent(sig, ev), cfg.rpcWsConnections);
  setInterval(() => bot.housekeeping(), 5_000);
  setInterval(() => void bot.reconcileLeaders(), 300_000);
  setInterval(() => bot.stats(), 60_000);
  setInterval(() => bot.sampleEquity(), 60_000);
  bot.sampleEquity();
  if (cfg.dashboardPort) bot.dashboard = new Dashboard(() => bot.state(), cfg.dashboardHost, cfg.dashboardPort);

  if (bot.notifier.enabled) {
    log.info(`posting to Telegram chat ${cfg.telegramChatId}`);
    bot.notifier.send(msg.started(names, cfg.strategies[0].paperStartBalanceSol));
    if (cfg.telegramSummaryMin > 0) {
      setInterval(() => bot.postSummary(`Last ${cfg.telegramSummaryMin} min`, Date.now() - cfg.telegramSummaryMin * 60_000), cfg.telegramSummaryMin * 60_000);
    }
    // Daily report just after midnight UTC, covering the day that ended.
    const scheduleDaily = () => {
      const now = new Date();
      const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 5);
      setTimeout(() => {
        bot.postSummary(`Daily report ${new Date(next - 86_400_000).toISOString().slice(0, 10)}`, next - 86_400_000 - 5_000);
        scheduleDaily();
      }, next - now.getTime());
    };
    scheduleDaily();

    const chats = new Set([cfg.telegramChatId, cfg.telegramOwnerId].filter(Boolean));
    bot.notifier.onChatMigrated = (id) => chats.add(id); // keep answering commands in the upgraded group
    void new CommandListener(cfg.telegramBotToken, chats, cfg.telegramOwnerId, bot.commands()).start();
  }

  let stopping = false; // signals can arrive twice (e.g. tsx forwards them); shut down once
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void bot.shutdown().finally(() => process.exit(0));
    });
  }
}

if (require.main === module) main();

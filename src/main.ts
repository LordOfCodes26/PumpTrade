// PumpBot entry point.
//   npm start            paper-trade on live pump.fun data (all strategies in STRATEGIES)
//   npm run watch        just print live launches / trades / graduations
//   npm start -- -v      also log why tokens were skipped
import { CommandListener, type Command } from "./commands";
import { loadConfig, type Config, type StrategyParams } from "./config";
import { PaperExecutor } from "./executor";
import { streamEvents } from "./listener";
import { log } from "./log";
import { msg, Notifier, type BookView } from "./notify";
import { curveProgress, priceSol, toSol } from "./pump/curve";
import type { CompleteEvent, CreateEvent, PumpEvent, TradeEvent } from "./pump/events";
import { RiskManager } from "./risk";
import { Strategy, TokenWatch } from "./strategy";
import { Position, Tracker } from "./tracker";

/** One strategy with its own paper wallet, positions, risk limits and trade log. */
class Book {
  readonly strategy: Strategy;
  readonly risk: RiskManager;
  readonly executor: PaperExecutor;
  readonly tracker: Tracker;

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

class Bot {
  readonly books: Book[];
  private watching = new Map<string, TokenWatch>();
  private readonly watchSec: number;
  readonly notifier: Notifier;
  readonly startedAt = Date.now();
  paused = false; // set by /pause: no new entries, open positions still exit

  constructor(private cfg: Config) {
    this.books = cfg.strategies.map((p) => new Book(p, cfg.paperSlippageBps));
    this.watchSec = Math.max(...cfg.strategies.map((p) => p.maxAgeSec));
    this.notifier = new Notifier(cfg.telegramBotToken, cfg.telegramChatId);
  }

  onEvent(sig: string, ev: PumpEvent): void {
    if (ev.kind === "create") this.onCreate(sig, ev.data);
    else if (ev.kind === "trade") this.onTrade(sig, ev.data);
    else this.onComplete(ev.data);
  }

  private onCreate(sig: string, ev: CreateEvent): void {
    this.watching.set(ev.mint, new TokenWatch(ev, sig));
  }

  private onTrade(sig: string, t: TradeEvent): void {
    for (const book of this.books) {
      const pos = book.tracker.positions.get(t.mint);
      if (pos) {
        pos.state = t;
        this.checkExit(book, pos);
      }
    }
    const w = this.watching.get(t.mint);
    if (!w) return;
    w.onTrade(sig, t);
    for (const book of this.books) {
      if (book.tracker.positions.has(t.mint)) continue;
      const { enter, reason } = book.strategy.evaluate(w);
      if (!reason) continue;
      w.decidedBy.add(book.name);
      if (!enter) {
        log.debug(`[${book.name}] skip ${w.create.symbol}: ${reason}`);
        continue;
      }
      this.enter(book, w, t, reason);
    }
  }

  private enter(book: Book, w: TokenWatch, t: TradeEvent, reason: string): void {
    const tag = `[${book.name}]`;
    if (this.paused) return void log.info(`${tag} signal on ${w.create.symbol} but paused`);
    const { ok, why } = book.risk.canOpen(book.tracker.positions.size, book.executor.balanceSol);
    if (!ok) return void log.info(`${tag} signal on ${w.create.symbol} but blocked: ${why}`);

    const size = book.p.buySizeSol;
    const tokens = book.executor.buy(t, size);
    book.tracker.positions.set(t.mint, new Position(t.mint, w.create.symbol, tokens, size, t, reason));
    log.info(
      `${tag} BUY  ${w.create.symbol.padEnd(10)} ${size.toFixed(3)} SOL @ ` +
        `${priceSol(t.virtualSolReserves, t.virtualTokenReserves).toExponential(3)}  fee=${t.feeBps}bps  (${reason})  ${t.mint}`,
    );
    if (this.cfg.telegramTrades) this.notifier.send(msg.buy(book.name, w.create.symbol, t.mint, size, reason));
  }

  private onComplete(ev: CompleteEvent): void {
    this.watching.delete(ev.mint);
    for (const book of this.books) {
      const pos = book.tracker.positions.get(ev.mint);
      if (pos) this.checkExit(book, pos, true);
    }
  }

  private checkExit(book: Book, pos: Position, graduated = false, forceReason?: string): void {
    const value = book.executor.quoteSell(pos.state, pos.tokens);
    const reason = forceReason ?? book.tracker.exitReason(pos, value, graduated);
    if (!reason) return;
    const proceeds = book.executor.sell(pos.state, pos.tokens);
    const pnl = book.tracker.close(pos, proceeds, reason);
    book.risk.recordPnl(pnl);
    if (this.cfg.telegramTrades) {
      const pct = (proceeds / pos.costSol - 1) * 100;
      this.notifier.send(
        msg.sell(book.name, pos.symbol, pos.mint, pnl, pct, reason.replace(/\s*[+-]\d+%$/, ""), pos.holdSec(), book.executor.balanceSol),
      );
    }
    log.info(
      `[${book.name}] SELL ${pos.symbol.padEnd(10)} ${pnl >= 0 ? "+" : ""}${pnl.toFixed(4)} SOL  (${reason})  ` +
        `balance=${book.executor.balanceSol.toFixed(4)} SOL`,
    );
  }

  housekeeping(): void {
    for (const [mint, w] of this.watching) if (w.ageSec() > this.watchSec) this.watching.delete(mint);
    for (const book of this.books) {
      for (const pos of [...book.tracker.positions.values()]) this.checkExit(book, pos); // time exits for quiet tokens
    }
  }

  stats(): void {
    for (const book of this.books) {
      log.info(`[stats] [${book.name}] ${book.tracker.summary()} balance=${book.executor.balanceSol.toFixed(4)} SOL`);
    }
    log.info(`[stats] watching=${this.watching.size}`);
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

  if (args.includes("--watch")) return streamEvents(cfg.rpcWsUrl, watch);

  const bot = new Bot(cfg);
  const names = cfg.strategies.map((p) => p.name);
  log.info(`paper trading strategies ${names.join(", ")} with ${cfg.strategies[0].paperStartBalanceSol.toFixed(2)} SOL each`);
  streamEvents(cfg.rpcWsUrl, (sig, ev) => bot.onEvent(sig, ev));
  setInterval(() => bot.housekeeping(), 5_000);
  setInterval(() => bot.stats(), 60_000);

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

main();

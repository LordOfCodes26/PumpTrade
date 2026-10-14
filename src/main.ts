// PumpBot entry point.
//   npm start            paper-trade on live pump.fun data
//   npm run watch        just print live launches / trades / graduations
//   npm start -- -v      also log why tokens were skipped
import { loadConfig, type Config } from "./config";
import { PaperExecutor } from "./executor";
import { streamEvents } from "./listener";
import { log } from "./log";
import { msg, Notifier } from "./notify";
import { curveProgress, priceSol, toSol } from "./pump/curve";
import type { CompleteEvent, CreateEvent, PumpEvent, TradeEvent } from "./pump/events";
import { RiskManager } from "./risk";
import { Strategy, TokenWatch } from "./strategy";
import { Position, Tracker } from "./tracker";

class Bot {
  private strategy: Strategy;
  private risk: RiskManager;
  private executor: PaperExecutor;
  private tracker: Tracker;
  private watching = new Map<string, TokenWatch>();
  readonly notifier: Notifier;

  constructor(private cfg: Config) {
    this.strategy = new Strategy(cfg);
    this.risk = new RiskManager(cfg);
    this.executor = new PaperExecutor(cfg);
    this.tracker = new Tracker(cfg);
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
    const pos = this.tracker.positions.get(t.mint);
    if (pos) {
      pos.state = t;
      this.checkExit(pos);
      return;
    }
    const w = this.watching.get(t.mint);
    if (!w) return;
    w.onTrade(sig, t);
    const { enter, reason } = this.strategy.evaluate(w);
    if (!reason) return;
    w.decided = true;
    if (!enter) return void log.debug(`skip ${w.create.symbol}: ${reason}`);

    const { ok, why } = this.risk.canOpen(this.tracker.positions.size, this.executor.balanceSol);
    if (!ok) return void log.info(`signal on ${w.create.symbol} but blocked: ${why}`);

    const tokens = this.executor.buy(t, this.cfg.buySizeSol);
    this.tracker.positions.set(t.mint, new Position(t.mint, w.create.symbol, tokens, this.cfg.buySizeSol, t, reason));
    log.info(
      `BUY  ${w.create.symbol.padEnd(10)} ${this.cfg.buySizeSol.toFixed(3)} SOL @ ` +
        `${priceSol(t.virtualSolReserves, t.virtualTokenReserves).toExponential(3)}  fee=${t.feeBps}bps  (${reason})  ${t.mint}`,
    );
    if (this.cfg.telegramTrades) this.notifier.send(msg.buy(w.create.symbol, t.mint, this.cfg.buySizeSol, reason));
  }

  private onComplete(ev: CompleteEvent): void {
    this.watching.delete(ev.mint);
    const pos = this.tracker.positions.get(ev.mint);
    if (pos) this.checkExit(pos, true);
  }

  private checkExit(pos: Position, graduated = false, forceReason?: string): void {
    const value = this.executor.quoteSell(pos.state, pos.tokens);
    const reason = forceReason ?? this.tracker.exitReason(pos, value, graduated);
    if (!reason) return;
    const proceeds = this.executor.sell(pos.state, pos.tokens);
    const pnl = this.tracker.close(pos, proceeds, reason);
    this.risk.recordPnl(pnl);
    if (this.cfg.telegramTrades) {
      const pct = (proceeds / pos.costSol - 1) * 100;
      this.notifier.send(msg.sell(pos.symbol, pos.mint, pnl, pct, reason.replace(/\s*[+-]\d+%$/, ""), pos.holdSec(), this.executor.balanceSol));
    }
    log.info(
      `SELL ${pos.symbol.padEnd(10)} ${pnl >= 0 ? "+" : ""}${pnl.toFixed(4)} SOL  (${reason})  balance=${this.executor.balanceSol.toFixed(4)} SOL`,
    );
  }

  housekeeping(): void {
    for (const [mint, w] of this.watching) if (this.strategy.expired(w)) this.watching.delete(mint);
    for (const pos of [...this.tracker.positions.values()]) this.checkExit(pos); // time exits for quiet tokens
  }

  stats(): void {
    log.info(`[stats] ${this.tracker.summary()} balance=${this.executor.balanceSol.toFixed(4)} SOL watching=${this.watching.size}`);
  }

  postSummary(title: string, sinceMs = 0): void {
    this.notifier.send(msg.summary(title, this.tracker.stats(sinceMs), this.executor.balanceSol, this.tracker.positions.size));
  }

  /** Mark open positions to market so the trade log is complete, then flush Telegram. */
  async shutdown(): Promise<void> {
    for (const pos of [...this.tracker.positions.values()]) this.checkExit(pos, false, "shutdown");
    log.info(`[final] ${this.tracker.summary()} balance=${this.executor.balanceSol.toFixed(4)} SOL`);
    this.notifier.send(msg.stopped(this.tracker.stats(), this.executor.balanceSol));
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
  log.info(`paper trading with ${cfg.paperStartBalanceSol.toFixed(2)} SOL`);
  streamEvents(cfg.rpcWsUrl, (sig, ev) => bot.onEvent(sig, ev));
  setInterval(() => bot.housekeeping(), 5_000);
  setInterval(() => bot.stats(), 60_000);

  if (bot.notifier.enabled) {
    log.info(`posting to Telegram chat ${cfg.telegramChatId}`);
    bot.notifier.send(msg.started(cfg.paperStartBalanceSol));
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
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void bot.shutdown().finally(() => process.exit(0));
    });
  }
}

main();

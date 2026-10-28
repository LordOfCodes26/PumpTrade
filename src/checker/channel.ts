// Posts to public Telegram channels (CHECKER_CHANNEL_EN / CHECKER_CHANNEL_ZH, the bot must be an
// admin there): warnings and facts, never buy calls.
//   🚨 dev sold out    the dev of a token with real volume sold (nearly) all of it: post + full report
//   🧠 smart selling   SMART_DUMPS_MIN smart wallets each sold half or more of their bag within
//                      SMART_WINDOW_MS: post + full report
//   🎓 graduations     every GRAD_EVERY_H hours, the tokens that migrated, with their holder flags
//   🎯 warning hits    every token is rated once, at its first trade at HIT_MCAP+ (dump risk, src/signals.ts);
//                      one rated high (RISK_HIGH+) that then halves within 5 min is a hit: at most one post per
//                      HIT_EVERY_MS, with the day's halving rate of high-rated vs other tokens
//   📊 daily recap     at 00:00 UTC: launches, graduations, dev sell-outs, dump-warning hit rate, biggest runners
// Warning hits, replayed on 2026-10-26: of 658 tokens rated at 60 SOL, the 498 rated high halved within 5 min
// 46% of the time, the others 17% (all: 39%; 5% is the rate over all tokens, mostly tiny ones). Posts and
// the recap quote both rates, so the hits are not cherry-picked.
// About 24 sell-outs and 9 smart-wallet dumps a day pass the thresholds (raw trade log, 2026-10-25). Fast crashes were left
// out: dozens a day even at 1000 SOL highs, many of them the price step at migration.
// Counters and posted tokens persist in data/checker/channel.json, so a restart does not repost.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { log } from "../log";
import { within } from "./enrich";
import { dumpRisk } from "../signals";
import { t, tokenTitle, fmtPct, HIT_MCAP, RISK_HIGH, type Lang } from "./i18n";
import { summarize, type Token, type TokenBook, type TradeNews } from "./tokens";

const STATE_FILE = "data/checker/channel.json";
const SOLD_OUT_MIN_SOL = 2; // the dev received at least this much from sells
const SOLD_OUT_LEFT = 0.1; // and holds at most this share of what it bought
const SOLD_OUT_MIN_VOLUME = 30; // SOL of buys in the token: skip dead tokens nobody bought
const SMART_DUMP_MIN_SOL = 0.3; // a smart wallet's sell counts as a dump at this size
const SMART_DUMP_SHARE = 0.5; // and when it sells at least this share of its bag
const SMART_DUMPS_MIN = 2; // distinct smart wallets dumping the same token...
const SMART_WINDOW_MS = 30 * 60_000; // ...within this window
const MAX_ALERTS_PER_HOUR = 4; // sell-outs and smart-wallet posts together
const GRAD_EVERY_H = 2;
const HIT_WINDOW_MS = 5 * 60_000; // the model's horizon
const HIT_EVERY_MS = 3600_000;
const HIT_MIN_LEAD_MS = 30_000; // a crash seconds after the rating is no usable warning: counted, not posted
const HIT_RATE_MIN = 30; // quote the day's rates once this many tokens were rated high
const GRAD_MAX_LIST = 20;

export interface ChannelOptions {
  channels: { chat: string; lang: Lang }[];
  username: () => string; // the bot's @username, known after start
  report: (lang: Lang, mint: string) => Promise<string | null>; // also confirms an estimated launch
  send: (chat: string, html: string, markup?: object) => void;
  names: (mint: string) => Promise<{ name: string; symbol: string } | null>; // on-chain metadata
  links: { label: string; url: string }[];
}

interface State {
  day: string; // UTC date the counters are for
  launches: number;
  grads: number;
  soldOuts: number;
  smartDumps: number;
  warns: number; // tokens rated high dump risk today
  hits: number; // ...that halved within HIT_WINDOW_MS
  calm: number; // tokens rated below RISK_HIGH
  calmHits: number;
  lastHitPost: number;
  posted: Record<string, number>; // `${kind}:${mint}` -> time
  pendingGrads: string[];
  lastGradPost: number;
}

export class ChannelPoster {
  private s: State = { day: today(), launches: 0, grads: 0, soldOuts: 0, smartDumps: 0, warns: 0, hits: 0, calm: 0, calmHits: 0, lastHitPost: 0, posted: {}, pendingGrads: [], lastGradPost: Date.now() };
  private checking = new Set<string>();
  private sentAt: number[] = [];
  private warned = new Map<string, { t: number; mcap: number; risk: number }>(); // mint -> rating in its 5-min window
  private dumps = new Map<string, { t: number; wallet: string; sol: number }[]>(); // mint -> recent smart-wallet dumps
  private dirty = false;

  constructor(private book: TokenBook, private o: ChannelOptions) {
    if (existsSync(STATE_FILE)) Object.assign(this.s, JSON.parse(readFileSync(STATE_FILE, "utf8")));
    setInterval(() => this.tick(), 60_000).unref();
  }

  get enabled(): boolean {
    return this.o.channels.length > 0;
  }

  onLaunch(): void {
    this.s.launches++;
    this.dirty = true;
  }

  onMigrated(mint: string): void {
    this.s.grads++;
    if (!this.s.pendingGrads.includes(mint)) this.s.pendingGrads.push(mint);
    this.dirty = true;
  }

  /** Called for every live trade. */
  onTrade(n: TradeNews): void {
    const { tok, trade: tr } = n;
    if (!tr.buy && this.book.smart.has(tr.user)) this.onSmartSell(n);
    this.onRisk(tok, tr.t);
    const l = tok.launch;
    if (tr.buy || !l || (tr.user !== l.creator && tr.user !== l.user) || tok.buySol < SOLD_OUT_MIN_VOLUME) return;
    const key = `out:${tok.mint}`;
    if (this.s.posted[key] || this.checking.has(tok.mint)) return;
    const s = summarize(tok, this.book.smart, tr.t);
    if (!s.dev || s.dev.soldSol < SOLD_OUT_MIN_SOL || s.dev.boughtPct <= 0 || s.dev.holdPct > s.dev.boughtPct * SOLD_OUT_LEFT) return;
    this.checking.add(tok.mint);
    void this.postSoldOut(tok.mint, tr.user, s.dev.soldSol).finally(() => this.checking.delete(tok.mint));
  }

  private onSmartSell(n: TradeNews): void {
    const { tok, trade: tr } = n;
    if (tr.sol < SMART_DUMP_MIN_SOL || n.heldBefore <= 0 || tr.tokens / n.heldBefore < SMART_DUMP_SHARE || tok.buySol < SOLD_OUT_MIN_VOLUME) return;
    const list = (this.dumps.get(tok.mint) ?? []).filter((d) => d.t > tr.t - SMART_WINDOW_MS && d.wallet !== tr.user);
    list.push({ t: tr.t, wallet: tr.user, sol: tr.sol });
    this.dumps.set(tok.mint, list);
    for (const [m, l] of this.dumps) if (l[l.length - 1].t < tr.t - SMART_WINDOW_MS) this.dumps.delete(m);
    const key = `smart:${tok.mint}`;
    if (list.length < SMART_DUMPS_MIN || this.s.posted[key]) return;
    this.s.posted[key] = Date.now();
    this.s.smartDumps++;
    this.dirty = true;
    const sold = list.map((d) => d.sol);
    void this.post(tok.mint, (L) => L.chSmartSelling(sold.length, sold), `${sold.length} smart wallets sold ${tok.mint}`);
  }

  /** Rate each token once, at its first trade at HIT_MCAP+, and count which ones halve within 5 min. */
  private onRisk(tok: Token, now: number): void {
    const w = this.warned.get(tok.mint);
    if (w) {
      if (now - w.t > HIT_WINDOW_MS) this.warned.delete(tok.mint);
      else if (tok.mcap <= w.mcap / 2) {
        this.warned.delete(tok.mint);
        this.dirty = true;
        if (w.risk < RISK_HIGH) return void this.s.calmHits++;
        this.s.hits++;
        if (now - w.t >= HIT_MIN_LEAD_MS && now - this.s.lastHitPost >= HIT_EVERY_MS) {
          this.s.lastHitPost = now;
          void this.postHit(tok, w, now);
        }
      }
      return;
    }
    if (tok.mcap < HIT_MCAP || this.s.posted[`risk:${tok.mint}`]) return;
    const risk = dumpRisk(tok, this.book.smart, now);
    if (risk === null) return;
    this.s.posted[`risk:${tok.mint}`] = now;
    if (risk >= RISK_HIGH) this.s.warns++;
    else this.s.calm++;
    this.dirty = true;
    this.warned.set(tok.mint, { t: now, mcap: tok.mcap, risk });
  }

  private async postHit(tok: Token, w: { t: number; mcap: number; risk: number }, now: number): Promise<void> {
    await this.named([tok]);
    for (const c of this.o.channels) {
      const L = t(c.lang);
      const head = L.chHit(tokenTitle(tok.name, tok.symbol, tok.mint), w.risk, w.mcap, tok.mcap, Math.round((now - w.t) / 1000));
      const rate = this.s.warns >= HIT_RATE_MIN ? `\n\n${L.chHitRate(this.s.warns, this.s.hits, this.s.calm, this.s.calmHits)}` : "";
      this.o.send(c.chat, `${head}${rate}${this.footer(c.lang)}`, this.keyboard(c.lang, tok.mint));
    }
    log.info(`checker: channel post, dump warning hit on ${tok.mint}`);
  }

  /** A warning post with the token's full report, within the hourly limit. */
  private async post(mint: string, headline: (L: ReturnType<typeof t>) => string, what: string): Promise<void> {
    const now = Date.now();
    this.sentAt = this.sentAt.filter((x) => x > now - 3600_000);
    if (this.sentAt.length >= MAX_ALERTS_PER_HOUR) return; // counted for the recap, not posted
    this.sentAt.push(now);
    const reports = await Promise.all(this.o.channels.map((c) => this.o.report(c.lang, mint)));
    this.o.channels.forEach((c, i) => {
      const html = reports[i];
      if (html) this.o.send(c.chat, `${headline(t(c.lang))}\n\n${html}${this.footer(c.lang)}`, this.keyboard(c.lang, mint));
    });
    log.info(`checker: channel post, ${what}`);
  }

  private async postSoldOut(mint: string, seller: string, soldSol: number): Promise<void> {
    // the report confirms an estimated launch: the seller may turn out not to be the dev
    await Promise.all(this.o.channels.map((c) => this.o.report(c.lang, mint)));
    const l = this.book.get(mint)?.launch;
    if (!l || l.inferred || (seller !== l.creator && seller !== l.user)) return;
    const key = `out:${mint}`;
    if (this.s.posted[key]) return;
    this.s.posted[key] = Date.now();
    this.s.soldOuts++;
    this.dirty = true;
    await this.post(mint, (L) => L.chSoldOut(soldSol), `dev sold out of ${mint}`);
  }

  private tick(): void {
    const now = Date.now();
    if (now - this.s.lastGradPost >= GRAD_EVERY_H * 3600_000) {
      this.s.lastGradPost = now;
      if (this.s.pendingGrads.length) void this.postGrads(this.s.pendingGrads.splice(0));
      this.dirty = true;
    }
    if (today() !== this.s.day) {
      void this.postRecap(this.s.day, this.s.launches, this.s.grads, this.s.soldOuts, this.s.smartDumps, this.s.warns, this.s.hits, this.s.calm, this.s.calmHits);
      Object.assign(this.s, { day: today(), launches: 0, grads: 0, soldOuts: 0, smartDumps: 0, warns: 0, hits: 0, calm: 0, calmHits: 0 });
      for (const [k, at] of Object.entries(this.s.posted)) if (at < now - 3 * 24 * 3600_000) delete this.s.posted[k];
      this.dirty = true;
    }
    for (const [m, w] of this.warned) if (now - w.t > HIT_WINDOW_MS) this.warned.delete(m);
    this.save();
  }

  /** Tokens first seen by a trade have no name yet: look it up (at most 6 s each, in parallel). */
  private async named(toks: Token[]): Promise<void> {
    await Promise.all(toks.filter((tok) => !tok.name && !tok.symbol).map(async (tok) => {
      const m = await within(this.o.names(tok.mint), 6_000);
      if (m) Object.assign(tok, { name: m.name, symbol: m.symbol });
    }));
  }

  private async postGrads(mints: string[]): Promise<void> {
    await this.named(mints.slice(0, GRAD_MAX_LIST).map((m) => this.book.get(m)).filter((x): x is Token => Boolean(x)));
    const now = Date.now();
    for (const c of this.o.channels) {
      const L = t(c.lang);
      const lines = mints.slice(0, GRAD_MAX_LIST).map((m) => {
        const tok = this.book.get(m);
        const title = tokenTitle(tok?.name ?? "", tok?.symbol ?? "", m);
        const flags: string[] = [];
        if (tok?.launch && !tok.launch.inferred) {
          const s = summarize(tok, this.book.smart, now);
          if (s.dev) flags.push(L.chDevHolds(fmtPct(s.dev.holdPct)));
          if (s.bundle) flags.push(L.chBundle(fmtPct(s.bundle.holdPct)));
          flags.push(L.chTop10(fmtPct(s.top10)));
        }
        return `• ${title}${flags.length ? " · " + flags.join(" · ") : ""} · <a href="${this.startLink(m)}">${L.chCheck}</a>`;
      });
      const more = mints.length > GRAD_MAX_LIST ? `\n${L.chMore(mints.length - GRAD_MAX_LIST)}` : "";
      this.o.send(c.chat, `${L.chGrads(mints.length, GRAD_EVERY_H)}\n\n${lines.join("\n")}${more}${this.footer(c.lang)}`);
    }
    log.info(`checker: channel post, ${mints.length} graduations`);
  }

  private async postRecap(day: string, launches: number, grads: number, soldOuts: number, smartDumps: number, warns: number, hits: number, calm: number, calmHits: number): Promise<void> {
    const dayStart = Date.parse(`${day}T00:00:00Z`);
    const runners = this.book.all()
      .filter((tok) => tok.launch && tok.launch.t >= dayStart && tok.launch.t < dayStart + 24 * 3600_000)
      .sort((a, b) => b.ath - a.ath)
      .slice(0, 5);
    await this.named(runners);
    for (const c of this.o.channels) {
      const L = t(c.lang);
      const top = runners.map((tok, i) =>
        `${i + 1}. ${tokenTitle(tok.name, tok.symbol, tok.mint)} ${L.chRunner(tok.ath.toFixed(0), ((1 - tok.mcap / tok.ath) * 100).toFixed(0))} · <a href="${this.startLink(tok.mint)}">${L.chCheck}</a>`);
      const rate = launches ? ((grads / launches) * 100).toFixed(1) : "–";
      this.o.send(c.chat, [
        L.chRecap(day),
        "",
        L.chRecapCounts(launches, grads, rate, soldOuts, smartDumps),
        ...(warns >= HIT_RATE_MIN ? [L.chHitRate(warns, hits, calm, calmHits)] : []),
        ...(top.length ? ["", L.chRunners, ...top] : []),
        this.footer(c.lang),
      ].join("\n"));
    }
    log.info(`checker: channel post, recap of ${day}`);
  }

  /** Opens the bot and checks the token; the user's source is "channel". */
  private startLink(mint: string): string {
    return `https://t.me/${this.o.username()}?start=c_${mint}`;
  }

  private footer(lang: Lang): string {
    const u = this.o.username();
    return u ? `\n\n${t(lang).chFooter(`<a href="https://t.me/${u}?start=channel">@${u}</a>`)}` : "";
  }

  private keyboard(lang: Lang, mint: string): object {
    const rows: object[][] = [[{ text: t(lang).chCheckBtn, url: this.startLink(mint) }]];
    if (this.o.links.length) rows.push(this.o.links.map((l) => ({ text: l.label, url: l.url.replace("{mint}", mint) })));
    return { inline_keyboard: rows };
  }

  private save(): void {
    if (!this.dirty) return;
    this.dirty = false;
    writeFileSync(STATE_FILE + ".tmp", JSON.stringify(this.s));
    renameSync(STATE_FILE + ".tmp", STATE_FILE);
  }

  flush(): void {
    this.dirty = true;
    this.save();
  }
}

const today = () => new Date().toISOString().slice(0, 10);

// Public Telegram bot: token reports on request, per-user watchlists and dump alerts.
// Long polling (getUpdates). Users and watchlists persist in data/checker/users.json.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { log } from "../log";
import { tgCall } from "../notify";
import { within, type Enricher } from "./enrich";
import { card, report, RISK_HIGH, t, tokenTitle, fmtChange, fmtPct, type Lang } from "./i18n";
import { dumpRisk } from "../signals";
import { dumpThreshold, summarize, type TokenBook, type TradeNews } from "./tokens";

const USERS_FILE = "data/checker/users.json";
const GROUPS_FILE = "data/checker/groups.json";
const SOURCE_RE = /^[A-Za-z0-9_-]{1,64}$/; // allowed in t.me/<bot>?start=<source>
const MINT_RE = /[1-9A-HJ-NP-Za-km-z]{32,44}/;
const CHANNEL_START_RE = /^c_([1-9A-HJ-NP-Za-km-z]{32,44})$/; // ?start=c_<mint>: a token link from a channel post
const CHECKS_PER_MIN = 20;
const ALERT_COOLDOWN_MS = 10 * 60_000;
const SEND_GAP_MS = 40; // stay well under Telegram's ~30 messages/s
// group chats: any token address in a message, also inside links; only tokens we saw trade get a card
const ADDRESS_RE = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;
const AUTO_REPEAT_MS = 10 * 60_000; // the same token at most once per group in this time
const AUTO_PER_MIN = 5; // automatic cards per group per minute

interface User {
  lang: Lang;
  watch: string[];
  joined: number;
  checks: number;
  source?: string; // where the user came from: the t.me/<bot>?start=<source> link they first opened, or "group"
}

interface Group {
  title: string;
  joined: number;
  checks: number;
  auto?: boolean; // reply to token addresses posted in the group (default on; /auto off)
}

export interface CheckerOptions {
  token: string;
  ownerId: string;
  links: { label: string; url: string }[]; // url contains {mint}
  maxWatch: number;
  solUsd: () => number;
  names: (mint: string) => Promise<{ name: string; symbol: string } | null>; // on-chain metadata
  onWatch: (mint: string, watched: boolean) => void; // first watcher added / last removed
  live: (mint: string) => boolean; // do we receive this migrated token's pool trades?
  follow: (mint: string) => void; // follow its pool for a while (a migrated token someone checked)
  enrich: Enricher;
}

const langOf = (from: any): Lang => (String(from?.language_code ?? "").startsWith("zh") ? "zh" : "en");

export class CheckerBot {
  private users = new Map<string, User>();
  private groups = new Map<string, Group>(); // group chats the bot was used in
  private watchers = new Map<string, Set<string>>(); // mint -> user ids
  private offset = 0;
  private dirty = false;
  private sendChain: Promise<unknown> = Promise.resolve();
  private recentChecks = new Map<string, number[]>();
  private lastAlert = new Map<string, number>(); // `${mint}:${kind}` -> time
  private lastRisk = new Map<string, number>(); // watched mint -> dump risk at its previous trade
  private autoSent = new Map<string, number>(); // `${chat}:${mint}` -> time of the automatic card
  private autoRecent = new Map<string, number[]>(); // chat -> times of automatic cards
  private readsGroups = true; // false while BotFather privacy mode hides plain group messages
  private checksToday = 0;
  username = "";

  constructor(private book: TokenBook, private o: CheckerOptions) {
    if (existsSync(USERS_FILE)) {
      for (const [id, u] of Object.entries(JSON.parse(readFileSync(USERS_FILE, "utf8")) as Record<string, User>)) {
        this.users.set(id, u);
        for (const m of u.watch) this.addWatcher(m, id);
      }
    }
    if (existsSync(GROUPS_FILE)) this.groups = new Map(Object.entries(JSON.parse(readFileSync(GROUPS_FILE, "utf8"))));
    setInterval(() => this.save(), 5_000).unref();
    setInterval(() => (this.checksToday = 0), 24 * 3600_000).unref();
  }

  watched(mint: string): boolean {
    return this.watchers.has(mint);
  }

  get watchedMints(): string[] {
    return [...this.watchers.keys()];
  }

  async start(): Promise<void> {
    const me = await tgCall(this.o.token, "getMe", {});
    this.username = me.result?.username ?? "";
    this.readsGroups = me.result?.can_read_all_group_messages ?? true;
    if (!this.readsGroups) log.warn("checker: privacy mode is on, so groups only reach me with commands: @BotFather → /setprivacy → Disable");
    for (const lang of ["en", "zh"] as const) {
      await tgCall(this.o.token, "setMyCommands", {
        commands: [
          { command: "check", description: lang === "en" ? "Check a token: /check <address>" : "检测代币：/check <地址>" },
          { command: "list", description: lang === "en" ? "Your watchlist" : "我的监控列表" },
          { command: "unwatch", description: lang === "en" ? "Stop watching: /unwatch <address>" : "取消监控：/unwatch <地址>" },
          { command: "lang", description: "English / 中文" },
          { command: "help", description: lang === "en" ? "How it works" : "使用说明" },
        ],
        ...(lang === "zh" ? { language_code: "zh" } : {}),
      }).catch(() => {});
      // shown to new users before they press Start
      await tgCall(this.o.token, "setMyDescription", {
        description: lang === "en"
          ? "Send a pump.fun token address: I check launch bundles, dev, top holders, smart wallets and selling pressure, and alert you when a watched token is dumped. Not financial advice."
          : "发送 pump.fun 代币地址：检测开盘捆绑、开发者、前十持有人、聪明钱和抛压，并在你监控的代币被砸盘时提醒你。不构成投资建议。",
        ...(lang === "zh" ? { language_code: "zh" } : {}),
      }).catch(() => {});
      // the "About" line on the bot's profile and in shared links
      await tgCall(this.o.token, "setMyShortDescription", {
        short_description: lang === "en"
          ? "Check any pump.fun token for bundles, dev dumps and smart-money sells. Dump alerts. EN/中文"
          : "检测任意 pump.fun 代币：开盘捆绑、开发者砸盘、聪明钱卖出，并提供砸盘提醒。中文/EN",
        ...(lang === "zh" ? { language_code: "zh" } : {}),
      }).catch(() => {});
    }
    log.info(`checker: telegram bot @${this.username} ready, ${this.users.size} users, ${this.watchers.size} watched tokens`);
    void this.poll();
  }

  // ------------------------------------------------------------------ alerts
  /** Called for every trade of a watched token. */
  onTrade(n: TradeNews): void {
    const { tok, trade: tr } = n;
    const risk = dumpRisk(tok, this.book.smart, tr.t);
    if (risk !== null) {
      // alert when the risk crosses into "high", not on every trade while it stays there
      if (risk >= RISK_HIGH && (this.lastRisk.get(tok.mint) ?? 0) < RISK_HIGH) this.alert(tok.mint, "risk", (L) => L.aRisk(risk, tok.mcap));
      this.lastRisk.set(tok.mint, risk);
    }
    if (!tr.buy) {
      let net = 0;
      for (let i = tok.recent.length - 1; i >= 0 && tok.recent[i].t >= tr.t - 60_000; i--) net += tok.recent[i].buy ? tok.recent[i].sol : -tok.recent[i].sol;
      if (-net >= dumpThreshold(tok.mcap)) {
        const s = summarize(tok, this.book.smart, tr.t);
        this.alert(tok.mint, "dump", (L) => L.aDump(net, tok.mcap, fmtChange(s.change5m)));
      }
      const sm = this.book.smart.get(tr.user);
      if (sm && tr.sol >= 0.3 && n.heldBefore > 0 && tr.tokens / n.heldBefore >= 0.5) {
        this.alert(tok.mint, "smart", (L) => L.aSmart(sm[0], sm[2], Math.min(1, tr.tokens / n.heldBefore), tr.sol));
      }
      const l = tok.launch;
      if (l && (tr.user === l.creator || tr.user === l.user) && tr.sol >= 0.1) {
        const s = summarize(tok, this.book.smart, tr.t);
        this.alert(tok.mint, "dev", (L) => L.aDev(tr.sol, fmtPct(s.dev?.holdPct ?? 0)));
      }
    }
  }

  onMigrated(mint: string): void {
    this.alert(mint, "migrated", (L) => L.aMigrated);
  }

  private alert(mint: string, kind: string, text: (L: ReturnType<typeof t>) => string): void {
    const ids = this.watchers.get(mint);
    if (!ids?.size) return;
    const key = `${mint}:${kind}`;
    const now = Date.now();
    if (now - (this.lastAlert.get(key) ?? 0) < ALERT_COOLDOWN_MS) return;
    this.lastAlert.set(key, now);
    const tok = this.book.get(mint);
    for (const id of ids) {
      const u = this.users.get(id);
      if (!u) continue;
      const L = t(u.lang);
      this.send(id, `🔔 ${tokenTitle(tok?.name ?? "", tok?.symbol ?? "", mint)}\n${text(L)}${this.via("alert")}`, this.keyboard(u.lang, mint, true, true));
    }
    log.info(`checker: ${kind} alert for ${mint} to ${ids.size} users`);
  }

  // ------------------------------------------------------------------ telegram
  private async poll(): Promise<void> {
    for (;;) {
      try {
        const body = await tgCall(this.o.token, "getUpdates", { offset: this.offset, timeout: 30, allowed_updates: ["message", "callback_query", "my_chat_member"] });
        for (const u of body.result ?? []) {
          this.offset = u.update_id + 1;
          try {
            if (u.message) await this.onMessage(u.message);
            else if (u.callback_query) await this.onCallback(u.callback_query);
            else if (u.my_chat_member) this.onMembership(u.my_chat_member);
          } catch (e: any) {
            log.warn(`checker: update failed: ${e.message}`);
          }
        }
        if (!body.ok) await new Promise((r) => setTimeout(r, 5_000));
      } catch (e: any) {
        log.warn(`checker: poll failed: ${e.message}`);
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }
  }

  private user(from: any, source?: string): User {
    const id = String(from.id);
    let u = this.users.get(id);
    if (!u) {
      u = { lang: langOf(from), watch: [], joined: Date.now(), checks: 0, source };
      this.users.set(id, u);
      this.dirty = true;
    }
    return u;
  }

  private async onMessage(m: any): Promise<void> {
    if (!m.from || m.from.is_bot) return;
    const chat = String(m.chat.id);
    const isPrivate = m.chat.type === "private";
    const text: string = (m.text ?? m.caption ?? "").trim();
    if (!isPrivate && !text.startsWith("/")) return this.autoCheck(chat, m.chat.title, text, langOf(m.from));
    const u = this.user(m.from, isPrivate ? undefined : "group");
    const L = t(u.lang);
    let cmd = "", arg = text;
    if (text.startsWith("/")) {
      const [head, ...rest] = text.split(/\s+/);
      const [name, at] = head.slice(1).split("@");
      if (at && this.username && at.toLowerCase() !== this.username.toLowerCase()) return; // another bot's command
      cmd = name.toLowerCase();
      arg = rest.join(" ");
    }
    const mint = arg.match(MINT_RE)?.[0];

    switch (cmd) {
      case "start": {
        // first link a user opened counts as their source; a channel's token link is also a check
        const fromChannel = arg.match(CHANNEL_START_RE)?.[1];
        if (!u.source && SOURCE_RE.test(arg)) {
          u.source = fromChannel ? "channel" : arg;
          this.dirty = true;
        }
        if (fromChannel && isPrivate) return this.check(chat, String(m.from.id), u, fromChannel, true);
        return this.send(chat, L.welcome, this.langKeyboard());
      }
      case "help":
        return this.send(chat, L.welcome, this.langKeyboard());
      case "lang":
        return this.send(chat, "🌐 Language / 语言", this.langKeyboard());
      case "list":
        return this.sendList(chat, u);
      case "unwatch":
        if (!mint) return this.send(chat, L.badAddress);
        this.setWatch(String(m.from.id), u, mint, false);
        return this.send(chat, L.unwatched(this.label(mint)));
      case "auto": {
        if (isPrivate) return this.send(chat, L.welcome, this.langKeyboard());
        const g = this.noteGroup(chat, m.chat.title, false);
        if (arg !== "on" && arg !== "off") return this.send(chat, g.auto === false ? L.autoOff : L.autoOn);
        if (!(await this.isAdmin(chat, m.from.id))) return this.send(chat, L.adminOnly);
        g.auto = arg === "on";
        this.dirty = true;
        return this.send(chat, g.auto ? L.autoOn : L.autoOff);
      }
      case "stats":
        if (String(m.from.id) !== this.o.ownerId) return;
        return this.send(chat, this.stats());
      case "link":
        if (String(m.from.id) !== this.o.ownerId) return;
        if (!SOURCE_RE.test(arg)) return this.send(chat, "Usage: /link &lt;source&gt;, e.g. /link x_post1 (letters, digits, _ and -)");
        return this.send(chat, `🔗 Tracking link for <b>${arg}</b>:\nhttps://t.me/${this.username}?start=${arg}\n\nUsers who start the bot through it show up as "${arg}" in /stats.`);
      case "check":
      case "":
        if (!mint) return cmd ? this.send(chat, L.badAddress) : undefined;
        if (!isPrivate) this.noteGroup(chat, m.chat.title);
        return this.check(chat, String(m.from.id), u, mint, isPrivate);
      default:
        if (isPrivate) return this.send(chat, L.welcome, this.langKeyboard());
    }
  }

  private async onCallback(q: any): Promise<void> {
    const id = String(q.from.id);
    const u = this.user(q.from);
    const [kind, value] = String(q.data ?? "").split(":");
    const chat = String(q.message?.chat?.id ?? id);
    const isPrivate = q.message?.chat?.type === "private";
    let toast = "";
    if (kind === "l" && (value === "en" || value === "zh")) {
      u.lang = value;
      this.dirty = true;
      toast = t(value).langSet;
    } else if (kind === "w" || kind === "u") {
      const res = this.setWatch(id, u, value, kind === "w");
      toast = res;
      if (q.message) {
        await tgCall(this.o.token, "editMessageReplyMarkup", {
          chat_id: chat, message_id: q.message.message_id, reply_markup: this.keyboard(u.lang, value, isPrivate, this.isWatching(u, value)),
        }).catch(() => {});
      }
    } else if (kind === "r" && q.message) {
      const html = await this.reportFor(u.lang, value);
      if (html) {
        await tgCall(this.o.token, "editMessageText", {
          chat_id: chat, message_id: q.message.message_id, text: html + this.via(isPrivate ? "fwd" : "grp"), parse_mode: "HTML",
          link_preview_options: { is_disabled: true }, reply_markup: this.keyboard(u.lang, value, isPrivate, this.isWatching(u, value)),
        }).catch(() => {});
      }
    }
    await tgCall(this.o.token, "answerCallbackQuery", { callback_query_id: q.id, text: toast }).catch(() => {});
  }

  private async check(chat: string, userId: string, u: User, mint: string, isPrivate: boolean): Promise<void> {
    const L = t(u.lang);
    const now = Date.now();
    const recent = (this.recentChecks.get(userId) ?? []).filter((x) => x > now - 60_000);
    if (recent.length >= CHECKS_PER_MIN) return this.send(chat, L.tooFast);
    recent.push(now);
    this.recentChecks.set(userId, recent);
    u.checks++;
    this.checksToday++;
    this.dirty = true;
    void tgCall(this.o.token, "sendChatAction", { chat_id: chat, action: "typing" }).catch(() => {});
    const html = await this.reportFor(u.lang, mint);
    if (!html) return this.send(chat, L.notFound);
    this.send(chat, html + this.via(isPrivate ? "fwd" : "grp"), this.keyboard(u.lang, mint, isPrivate, this.isWatching(u, mint)));
  }

  /** Group message without a command: a short card for the first token address we know. */
  private autoCheck(chat: string, title: string | undefined, text: string, lang: Lang): void {
    if (this.groups.get(chat)?.auto === false) return;
    const now = Date.now();
    for (const [mint] of text.matchAll(ADDRESS_RE)) {
      const tok = this.book.get(mint);
      if (!tok) continue; // a wallet, a signature, or a token we never saw trade: stay quiet
      const key = `${chat}:${mint}`;
      if (now - (this.autoSent.get(key) ?? 0) < AUTO_REPEAT_MS) return;
      const recent = (this.autoRecent.get(chat) ?? []).filter((x) => x > now - 60_000);
      if (recent.length >= AUTO_PER_MIN) return;
      recent.push(now);
      this.autoRecent.set(chat, recent);
      this.autoSent.set(key, now);
      if (this.autoSent.size > 10_000) for (const [k, at] of this.autoSent) if (at < now - AUTO_REPEAT_MS) this.autoSent.delete(k);
      this.noteGroup(chat, title);
      this.checksToday++;
      const s = summarize(tok, this.book.smart, now, !tok.migrated || this.o.live(mint));
      return this.send(chat, card(lang, tok.name, tok.symbol, mint, s) + this.via("grp"), this.keyboard(lang, mint, false, false, true));
    }
  }

  /** The bot was added to or removed from a group. */
  private onMembership(u: any): void {
    const chat = u.chat;
    if (chat.type === "private" || chat.type === "channel") return;
    const was = u.old_chat_member?.status, now = u.new_chat_member?.status;
    const inside = (x: string) => x === "member" || x === "administrator";
    if (inside(now) && !inside(was)) {
      this.noteGroup(String(chat.id), chat.title, false);
      log.info(`checker: added to group ${chat.title ?? chat.id}`);
      this.send(String(chat.id), t(langOf(u.from)).groupHello(this.username));
    } else if (!inside(now) && inside(was)) log.info(`checker: removed from group ${chat.title ?? chat.id}`);
  }

  private async isAdmin(chat: string, userId: number): Promise<boolean> {
    const r = await tgCall(this.o.token, "getChatMember", { chat_id: chat, user_id: userId }).catch(() => null);
    return ["creator", "administrator"].includes(r?.result?.status);
  }

  /** Footer linking back to the bot, so forwarded reports and group checks bring new users. */
  private via(source: string): string {
    return this.username ? `\n🤖 <a href="https://t.me/${this.username}?start=${source}">@${this.username}</a>` : "";
  }

  private noteGroup(chat: string, title: string | undefined, isCheck = true): Group {
    const g = this.groups.get(chat) ?? { title: "", joined: Date.now(), checks: 0 };
    g.title = title ?? g.title;
    if (isCheck) g.checks++;
    this.groups.set(chat, g);
    this.dirty = true;
    return g;
  }

  /** Our trade data plus DexScreener, the chain and metadata (each given at most 6 s). */
  async reportFor(lang: Lang, mint: string): Promise<string | null> {
    const tok = this.book.get(mint);
    const e = this.o.enrich;
    const l = tok?.launch;
    const [dex, chain, socials, meta] = await Promise.all([
      within(e.dex(mint), 6_000),
      within(e.chain(mint), 6_000),
      within(e.socials(mint, l?.uri ? l : undefined), 6_000),
      tok && !tok.name && !tok.symbol ? within(this.o.names(mint), 6_000) : Promise.resolve(null),
    ]);
    if (!tok && !dex) return null;
    if (tok) {
      if (meta) Object.assign(tok, { name: meta.name, symbol: meta.symbol });
      this.book.confirmLaunch(tok, dex?.createdAt ?? null, chain?.creator ?? null);
    }
    const live = tok ? !tok.migrated || this.o.live(mint) : false;
    if (tok && !live) this.o.follow(mint);
    const s = tok ? summarize(tok, this.book.smart, Date.now(), live) : null;
    const devWallet = s?.dev?.wallet ?? chain?.creator ?? null;
    return report(lang, {
      mint,
      name: tok?.name || meta?.name || "",
      symbol: tok?.symbol || meta?.symbol || "",
      s,
      launchEstimated: Boolean(tok?.launch?.inferred),
      dex,
      chain,
      socials,
      devHistory: devWallet ? this.book.devs.get(devWallet) ?? null : null,
      solUsd: this.o.solUsd(),
      now: Date.now(),
    });
  }

  private isWatching(u: User, mint: string): boolean {
    return u.watch.includes(mint);
  }

  /** Add or remove a watch; returns the message for the user. */
  private setWatch(id: string, u: User, mint: string, on: boolean): string {
    const L = t(u.lang);
    const label = this.label(mint);
    if (on) {
      if (u.watch.includes(mint)) return L.alreadyWatched(label);
      if (u.watch.length >= this.o.maxWatch) return L.watchFull(this.o.maxWatch);
      u.watch.push(mint);
      this.addWatcher(mint, id);
    } else {
      u.watch = u.watch.filter((m) => m !== mint);
      const set = this.watchers.get(mint);
      set?.delete(id);
      if (set && !set.size) {
        this.watchers.delete(mint);
        this.o.onWatch(mint, false);
      }
    }
    this.dirty = true;
    return on ? L.watched(label) : L.unwatched(label);
  }

  private addWatcher(mint: string, id: string): void {
    let set = this.watchers.get(mint);
    if (!set) {
      this.watchers.set(mint, (set = new Set()));
      this.o.onWatch(mint, true);
    }
    set.add(id);
  }

  private label(mint: string): string {
    const tok = this.book.get(mint);
    return tok?.symbol ? `$${tok.symbol}` : `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  }

  private sendList(chat: string, u: User): void {
    const L = t(u.lang);
    if (!u.watch.length) return this.send(chat, L.listEmpty);
    const now = Date.now();
    const lines = u.watch.map((m) => {
      const tok = this.book.get(m);
      if (!tok) return `• <code>${m}</code>`;
      const s = summarize(tok, this.book.smart, now);
      return `• ${tokenTitle(tok.name, tok.symbol, m)} ${s.mcap.toFixed(0)} SOL · 1h ${fmtChange(s.change1h)}\n  <code>${m}</code>`;
    });
    this.send(chat, `${L.listTitle}\n${lines.join("\n")}`);
  }

  private stats(): string {
    const users = [...this.users.values()];
    const watches = users.reduce((a, u) => a + u.watch.length, 0);
    const active = users.filter((u) => u.checks > 0).length;
    const week = Date.now() - 7 * 24 * 3600_000;
    const bySource = new Map<string, { n: number; active: number; week: number }>();
    for (const u of users) {
      const s = bySource.get(u.source ?? "direct") ?? { n: 0, active: 0, week: 0 };
      s.n++;
      if (u.checks > 0) s.active++;
      if (u.joined >= week) s.week++;
      bySource.set(u.source ?? "direct", s);
    }
    const sources = [...bySource].sort((a, b) => b[1].n - a[1].n)
      .map(([k, s]) => `• ${k}: ${s.n} users (${s.active} active, ${s.week} this week)`);
    const groups = [...this.groups.values()].sort((a, b) => b.checks - a.checks).slice(0, 10)
      .map((g) => `• ${g.title.replace(/[<>&]/g, "")}: ${g.checks} checks`);
    return [
      `${t("en").statsTitle}`,
      `users ${users.length} (${active} checked something) · watches ${watches} on ${this.watchers.size} tokens`,
      `checks today ${this.checksToday} · tokens in memory ${this.book.size} · smart wallets ${this.book.smart.size}`,
      ...(this.readsGroups ? [] : ["⚠️ privacy mode is on: groups get no automatic checks (@BotFather → /setprivacy → Disable)"]),
      "", "<b>Where users came from</b>", ...sources,
      ...(groups.length ? ["", `<b>Groups (${this.groups.size})</b>`, ...groups] : []),
      "", "Make a tracking link: /link &lt;source&gt;",
    ].join("\n");
  }

  /** `short`: the message is a group card, so the refresh button opens the full report. */
  private keyboard(lang: Lang, mint: string, canWatch: boolean, watching: boolean, short = false): object {
    const L = t(lang);
    const rows: object[][] = [];
    const top: object[] = [{ text: short ? L.btnFull : L.btnRefresh, callback_data: `r:${mint}` }];
    if (canWatch) top.unshift({ text: watching ? L.btnUnwatch : L.btnWatch, callback_data: `${watching ? "u" : "w"}:${mint}` });
    rows.push(top);
    if (this.o.links.length) rows.push(this.o.links.map((l) => ({ text: l.label, url: l.url.replace("{mint}", mint) })));
    return { inline_keyboard: rows };
  }

  private langKeyboard(): object {
    return { inline_keyboard: [[{ text: "English", callback_data: "l:en" }, { text: "中文", callback_data: "l:zh" }]] };
  }

  send(chat: string, text: string, markup?: object): void {
    this.sendChain = this.sendChain.then(async () => {
      const body = await tgCall(this.o.token, "sendMessage", {
        chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(markup ? { reply_markup: markup } : {}),
      }).catch((e) => ({ ok: false, description: e.message }));
      if (!body.ok) {
        if (body.status === 429) await new Promise((r) => setTimeout(r, (body.parameters?.retry_after ?? 5) * 1000));
        else if (body.status === 403) this.dropUser(chat); // blocked the bot
        else log.warn(`checker: send to ${chat} failed: ${body.description}`);
      }
      await new Promise((r) => setTimeout(r, SEND_GAP_MS));
    });
  }

  /** A user who blocked the bot gets no more alerts. */
  private dropUser(id: string): void {
    const u = this.users.get(id);
    if (!u) return;
    for (const m of [...u.watch]) this.setWatch(id, u, m, false);
  }

  private save(): void {
    if (!this.dirty) return;
    this.dirty = false;
    writeFileSync(USERS_FILE + ".tmp", JSON.stringify(Object.fromEntries(this.users)));
    renameSync(USERS_FILE + ".tmp", USERS_FILE);
    writeFileSync(GROUPS_FILE + ".tmp", JSON.stringify(Object.fromEntries(this.groups)));
    renameSync(GROUPS_FILE + ".tmp", GROUPS_FILE);
  }

  flush(): void {
    this.dirty = true;
    this.save();
  }
}

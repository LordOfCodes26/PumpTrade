// Post bot activity to a Telegram chat. Messages are queued and sent in the background
// at most once every few seconds (Telegram allows ~20 messages/min per channel); when
// several are waiting they are combined into one message.
import { log } from "./log";
import type { ClosedTrade, Stats } from "./tracker";

const SEND_EVERY_MS = 3_000;
const MAX_LEN = 4_000; // Telegram limit is 4096 chars

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sign = (x: number, d: number) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;
const fmtDuration = (sec: number) =>
  sec < 60 ? `${sec.toFixed(0)}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${Math.floor(sec % 60)}s` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
const coinLink = (mint: string, symbol: string) => `<a href="https://pump.fun/coin/${mint}">${esc(symbol)}</a>`;

/** Call a Telegram Bot API method; resolves with the JSON body (check `ok`). */
export async function tgCall(token: string, method: string, body: object): Promise<any> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as object) };
}

export class Notifier {
  private queue: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private pausedUntil = 0;
  onChatMigrated?: (newChatId: string) => void;

  constructor(private token: string, private chatId: string) {
    if (this.enabled) this.timer = setInterval(() => void this.flush(), SEND_EVERY_MS);
  }

  get enabled(): boolean {
    return Boolean(this.token && this.chatId);
  }

  send(html: string): void {
    if (this.enabled) this.queue.push(html);
  }

  /** Send whatever is queued (used on shutdown), giving up after `timeoutMs`. */
  async drain(timeoutMs = 10_000): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    const deadline = Date.now() + timeoutMs;
    while (this.queue.length && Date.now() < deadline) {
      await this.flush();
      if (this.queue.length) await new Promise((r) => setTimeout(r, 1_000));
    }
  }

  private async flush(): Promise<void> {
    if (!this.queue.length || Date.now() < this.pausedUntil) return;
    // Combine queued messages up to the length limit.
    let text = this.queue[0];
    let n = 1;
    while (n < this.queue.length && text.length + 2 + this.queue[n].length <= MAX_LEN) text += "\n\n" + this.queue[n++];
    this.queue.splice(0, n);

    try {
      const body = await tgCall(this.token, "sendMessage", {
        chat_id: this.chatId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
      if (body.ok) return;
      if (body.status === 429) {
        // Rate limited: put the message back and wait as told.
        this.queue.unshift(text);
        this.pausedUntil = Date.now() + (body.parameters?.retry_after ?? 5) * 1000;
      } else if (body.parameters?.migrate_to_chat_id) {
        // The group was upgraded to a supergroup, which has a new id. Follow it and resend.
        const newId = String(body.parameters.migrate_to_chat_id);
        log.warn(`telegram group moved to ${newId}; set TELEGRAM_CHAT_ID=${newId} in .env`);
        this.chatId = newId;
        this.queue.unshift(text);
        this.onChatMigrated?.(newId);
      } else {
        log.warn(`telegram: ${body.description ?? body.status}`); // bad chat id, bot not admin...
      }
    } catch (e: any) {
      this.queue.unshift(text);
      log.warn(`telegram send failed: ${e.message}`);
    }
  }
}

/** One strategy's book as shown in Telegram. */
export interface BookView {
  name: string;
  stats: Stats;
  balanceSol: number; // free cash
  equitySol: number; // cash + open positions at current value
  startBalanceSol: number;
  todayPnlSol: number;
  open: number;
  maxOpen: number;
}

const tag = (strategy: string) => `<b>[${esc(strategy)}]</b>`;
const pf = (s: Stats) => (Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "-");
const winRate = (s: Stats) => (s.n ? `${s.winRate.toFixed(0)}%` : "-");

export const msg = {
  started: (strategies: string[], balanceSol: number) =>
    `🤖 <b>PumpBot started</b> (📝 paper trading, simulated)\n` +
    `Strategies: ${strategies.map(esc).join(", ")} · ${balanceSol.toFixed(2)} SOL each`,

  buy: (strategy: string, symbol: string, mint: string, sol: number, reason: string) =>
    `🟢 ${tag(strategy)} <b>BUY</b> ${coinLink(mint, symbol)}  ${sol.toFixed(3)} SOL\n${esc(reason)}`,

  sell: (strategy: string, symbol: string, mint: string, pnlSol: number, pnlPct: number, reason: string, holdSec: number, balanceSol: number) =>
    `${pnlSol > 0 ? "✅" : "🔴"} ${tag(strategy)} <b>SELL</b> ${coinLink(mint, symbol)}  <b>${sign(pnlPct, 1)}%</b> (${sign(pnlSol, 4)} SOL)\n` +
    `${esc(reason)}, held ${fmtDuration(holdSec)} · balance ${balanceSol.toFixed(4)} SOL`,

  summary: (title: string, books: BookView[]) =>
    `📊 <b>${esc(title)}</b> (📝 paper)\n` +
    books
      .map((b) => {
        const s = b.stats;
        const lines = [
          `${tag(b.name)} ${s.n} trades · ${winRate(s)} wins · <b>${sign(s.pnlSol, 4)} SOL</b> · PF ${pf(s)}`,
          `   equity ${b.equitySol.toFixed(4)} SOL · open ${b.open}`,
        ];
        if (s.best) lines.push(`   best ${coinLink(s.best.mint, s.best.symbol)} ${sign(s.best.pnlPct, 1)}%`);
        if (s.worst && s.n > 1) lines.push(`   worst ${coinLink(s.worst.mint, s.worst.symbol)} ${sign(s.worst.pnlPct, 1)}%`);
        return lines.join("\n");
      })
      .join("\n"),

  status: (o: { paused: boolean; uptimeSec: number; watching: number; books: BookView[] }) =>
    [
      `${o.paused ? "⏸ <b>Paused</b> (no new entries)" : "▶️ <b>Running</b>"} · 📝 paper · up ${fmtDuration(o.uptimeSec)} · watching ${o.watching} tokens`,
      ...o.books.map(
        (b) =>
          `${tag(b.name)} equity <b>${b.equitySol.toFixed(4)} SOL</b> (${sign(b.equitySol - b.startBalanceSol, 4)})\n` +
          `   today ${sign(b.todayPnlSol, 4)} · ${b.stats.n} trades, ${winRate(b.stats)} wins · open ${b.open}/${b.maxOpen}`,
      ),
    ].join("\n"),

  positions: (ps: { strategy: string; symbol: string; mint: string; costSol: number; valueSol: number; holdSec: number }[]) =>
    ps.length
      ? `📂 <b>Open positions</b>\n` +
        ps
          .map((p) => {
            const pct = (p.valueSol / p.costSol - 1) * 100;
            return `${pct >= 0 ? "🟢" : "🔴"} ${tag(p.strategy)} ${coinLink(p.mint, p.symbol)} ${sign(pct, 1)}% (${sign(p.valueSol - p.costSol, 4)} SOL) · ${fmtDuration(p.holdSec)}`;
          })
          .join("\n")
      : "📂 No open positions.",

  trades: (ts: ClosedTrade[]) =>
    ts.length
      ? `🧾 <b>Last ${ts.length} trades</b>\n` +
        ts
          .map(
            (t) =>
              `${t.pnlSol > 0 ? "✅" : "🔴"} ${tag(t.strategy)} ${coinLink(t.mint, t.symbol)} <b>${sign(t.pnlPct, 1)}%</b> · ` +
              `${esc(t.exit)} · ${new Date(t.closedAt).toISOString().slice(11, 16)} UTC`,
          )
          .join("\n")
      : "🧾 No closed trades yet.",

  help: (cmds: Record<string, { description: string; ownerOnly?: boolean }>) =>
    `🤖 <b>PumpBot commands</b>\n` +
    Object.entries(cmds)
      .map(([name, c]) => `/${name} - ${esc(c.description)}${c.ownerOnly ? " (owner)" : ""}`)
      .join("\n"),

  stopped: (books: BookView[]) =>
    `🛑 <b>PumpBot stopped</b>\n` +
    books.map((b) => `${tag(b.name)} ${b.stats.n} trades · ${sign(b.stats.pnlSol, 4)} SOL · balance ${b.balanceSol.toFixed(4)} SOL`).join("\n"),
};

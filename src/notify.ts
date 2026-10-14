// Post bot activity to a Telegram channel. Messages are queued and sent in the background
// at most once every few seconds (Telegram allows ~20 messages/min per channel); when
// several are waiting they are combined into one message.
import { log } from "./log";
import type { Stats } from "./tracker";

const SEND_EVERY_MS = 3_000;
const MAX_LEN = 4_000; // Telegram limit is 4096 chars

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sign = (x: number, d: number) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;
const coinLink = (mint: string, symbol: string) => `<a href="https://pump.fun/coin/${mint}">${esc(symbol)}</a>`;

export class Notifier {
  private queue: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private pausedUntil = 0;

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
      const res = await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: this.chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
      });
      const body: any = await res.json();
      if (body.ok) return;
      if (res.status === 429) {
        // Rate limited: put the message back and wait as told.
        this.queue.unshift(text);
        this.pausedUntil = Date.now() + (body.parameters?.retry_after ?? 5) * 1000;
      } else {
        log.warn(`telegram: ${body.description ?? res.status}`); // bad chat id, bot not admin...
      }
    } catch (e: any) {
      this.queue.unshift(text);
      log.warn(`telegram send failed: ${e.message}`);
    }
  }
}

export const msg = {
  started: (balanceSol: number) =>
    `🤖 <b>PumpBot started</b> (📝 paper trading, simulated)\nBalance: ${balanceSol.toFixed(2)} SOL`,

  buy: (symbol: string, mint: string, sol: number, reason: string) =>
    `🟢 <b>BUY</b> ${coinLink(mint, symbol)}  ${sol.toFixed(3)} SOL\n${esc(reason)}`,

  sell: (symbol: string, mint: string, pnlSol: number, pnlPct: number, reason: string, holdSec: number, balanceSol: number) =>
    `${pnlSol > 0 ? "✅" : "🔴"} <b>SELL</b> ${coinLink(mint, symbol)}  <b>${sign(pnlPct, 1)}%</b> (${sign(pnlSol, 4)} SOL)\n` +
    `${esc(reason)}, held ${holdSec.toFixed(0)}s · balance ${balanceSol.toFixed(4)} SOL`,

  summary: (title: string, s: Stats, balanceSol: number, openPositions: number) => {
    const lines = [
      `📊 <b>${esc(title)}</b> (📝 paper)`,
      `Trades: ${s.n} · Win rate: ${s.n ? s.winRate.toFixed(0) + "%" : "-"}`,
      `PnL: <b>${sign(s.pnlSol, 4)} SOL</b> · Profit factor: ${Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "-"}`,
      `Balance: ${balanceSol.toFixed(4)} SOL · Open: ${openPositions}`,
    ];
    if (s.best) lines.push(`Best: ${coinLink(s.best.mint, s.best.symbol)} ${sign(s.best.pnlPct, 1)}%`);
    if (s.worst && s.n > 1) lines.push(`Worst: ${coinLink(s.worst.mint, s.worst.symbol)} ${sign(s.worst.pnlPct, 1)}%`);
    return lines.join("\n");
  },

  stopped: (s: Stats, balanceSol: number) =>
    `🛑 <b>PumpBot stopped</b>\n${s.n} trades this session · PnL ${sign(s.pnlSol, 4)} SOL · balance ${balanceSol.toFixed(4)} SOL`,
};

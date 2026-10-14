// Telegram commands via long polling (getUpdates). Only messages from the configured chats are
// answered; owner-only commands additionally require the sender to be TELEGRAM_OWNER_ID.
import { log } from "./log";
import { tgCall } from "./notify";

export interface Command {
  description: string;
  ownerOnly?: boolean;
  run: () => string; // returns HTML reply
}

export class CommandListener {
  private offset = 0;
  private readonly startedAt = Math.floor(Date.now() / 1000);
  private stopped = false;

  constructor(
    private token: string,
    private allowedChats: Set<string>,
    private ownerId: string,
    private commands: Record<string, Command>,
  ) {}

  async start(): Promise<void> {
    // Shows the command list in Telegram's "/" menu.
    await tgCall(this.token, "setMyCommands", {
      commands: Object.entries(this.commands).map(([command, c]) => ({
        command,
        description: c.description + (c.ownerOnly ? " (owner)" : ""),
      })),
    }).catch((e) => log.warn(`telegram setMyCommands failed: ${e.message}`));
    void this.poll();
  }

  stop(): void {
    this.stopped = true;
  }

  private async poll(): Promise<void> {
    while (!this.stopped) {
      try {
        const body = await tgCall(this.token, "getUpdates", { offset: this.offset, timeout: 30, allowed_updates: ["message"] });
        for (const u of body.result ?? []) {
          this.offset = u.update_id + 1;
          if (u.message) await this.handle(u.message);
        }
      } catch (e: any) {
        log.warn(`telegram poll failed: ${e.message}`);
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }
  }

  private async handle(m: any): Promise<void> {
    const chatId = String(m.chat?.id);
    const text: string = m.text ?? "";
    if (!text.startsWith("/") || m.date < this.startedAt) return; // ignore chatter and backlog
    if (!this.allowedChats.has(chatId)) {
      return void log.info(`ignored command from chat ${chatId} (${m.chat?.type} "${m.chat?.title ?? m.chat?.username ?? ""}")`);
    }

    const name = text.slice(1).split(/[\s@]/)[0].toLowerCase(); // "/status@GruPumpBot_bot" -> "status"
    const cmd = this.commands[name === "start" ? "help" : name];
    let reply: string;
    if (!cmd) reply = "Unknown command. Try /help";
    else if (cmd.ownerOnly && String(m.from?.id) !== this.ownerId) reply = "⛔ Only the bot owner can do that.";
    else {
      try {
        reply = cmd.run();
      } catch (e: any) {
        reply = "Something went wrong.";
        log.warn(`command /${name} failed: ${e.message}`);
      }
    }
    log.info(`telegram /${name} from ${m.from?.username ?? m.from?.id} in ${chatId}`);
    await tgCall(this.token, "sendMessage", {
      chat_id: chatId,
      text: reply,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: m.message_id },
    }).catch((e) => log.warn(`telegram reply failed: ${e.message}`));
  }
}

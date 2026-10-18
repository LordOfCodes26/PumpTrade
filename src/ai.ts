// Narrative check with Claude: the leader says its bot "doesn't see the chart, socials, or the
// current market narrative" and followers should filter for that. Claude reads a token's name,
// symbol, description and links and rates the narrative. Record-only for now: results go to
// data/ai_scores.csv to be compared with outcomes before they influence any trade.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { log } from "./log";
import { fetchTokenMetadata, type TokenMetadata } from "./metadata";

const LOG = "data/ai_scores.csv";
const COLUMNS = ["at", "mint", "symbol", "name", "context", "ml_score", "ai_score", "verdict", "reason", "model",
  "has_twitter", "has_website", "has_telegram", "desc_len"];

const Rating = z.object({
  score: z.number().int().min(0).max(100),
  verdict: z.enum(["strong", "average", "weak"]),
  reason: z.string(),
});

const SYSTEM = `You rate memecoin narratives on pump.fun for a trading research tool.
You get a token's name, symbol, description and social links. Judge only the narrative and presentation:
- strong: original or culturally resonant idea, clear and coherent theme, ties to a live trend or event, real effort (description, working-looking links)
- average: plausible but generic theme, little effort, or unclear hook
- weak: low-effort copy of a famous coin or meme, random or empty metadata, spam or scam signals, offensive content
Return a score from 0 (worthless) to 100 (exceptional narrative), a verdict, and a reason of at most 25 words.
You cannot verify links or trends beyond your knowledge; say so in the reason when it matters.`;

const csv = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export class NarrativeScorer {
  private client = new Anthropic();
  private queue: (() => Promise<void>)[] = [];
  private running = 0;
  private seen = new Set<string>();
  private hourCalls: number[] = [];

  constructor(private httpUrl: string, private model: string, private maxPerHour: number) {
    mkdirSync("data", { recursive: true });
    if (!existsSync(LOG)) writeFileSync(LOG, COLUMNS.join(",") + "\n");
    log.info(`narrative AI on: ${model}, at most ${maxPerHour} calls/hour, record-only -> ${LOG}`);
  }

  /** Rate a token once per run (queued, at most 2 at a time and maxPerHour per hour). */
  request(mint: string, context: string, mlScore: number | null, known?: { name: string; symbol: string; uri: string }): void {
    if (this.seen.has(mint)) return;
    const now = Date.now();
    this.hourCalls = this.hourCalls.filter((t) => now - t < 3_600_000);
    if (this.hourCalls.length >= this.maxPerHour) return;
    this.seen.add(mint);
    this.hourCalls.push(now);
    this.queue.push(() => this.rate(mint, context, mlScore, known));
    this.pump();
  }

  private pump(): void {
    while (this.running < 2 && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      void job().finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private async rate(mint: string, context: string, mlScore: number | null, known?: { name: string; symbol: string; uri: string }): Promise<void> {
    const md = await fetchTokenMetadata(this.httpUrl, mint, known).catch(() => null);
    if (!md) return void log.debug(`ai: no metadata for ${mint}`);
    const row: Record<string, unknown> = {
      at: new Date().toISOString().slice(0, 19) + "Z", mint, symbol: md.symbol, name: md.name, context,
      ml_score: mlScore === null ? "" : mlScore.toFixed(4), model: this.model,
      has_twitter: md.twitter ? 1 : 0, has_website: md.website ? 1 : 0, has_telegram: md.telegram ? 1 : 0, desc_len: md.description.length,
    };
    try {
      const response = await this.client.messages.parse({
        model: this.model,
        max_tokens: 1024,
        system: SYSTEM,
        output_config: { effort: "low", format: zodOutputFormat(Rating) },
        messages: [{ role: "user", content: describe(md) }],
      });
      if (response.stop_reason === "refusal") {
        Object.assign(row, { verdict: "refused", reason: response.stop_details?.category ?? "" });
      } else if (response.parsed_output) {
        Object.assign(row, { ai_score: response.parsed_output.score, verdict: response.parsed_output.verdict, reason: response.parsed_output.reason });
      } else {
        Object.assign(row, { verdict: "unparsed", reason: response.stop_reason ?? "" });
      }
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) log.warn("ai: authentication failed - check ANTHROPIC_API_KEY");
      else if (e instanceof Anthropic.RateLimitError) log.debug("ai: rate limited");
      else if (e instanceof Anthropic.APIError) log.warn(`ai: API error ${e.status}: ${e.message}`);
      else log.warn(`ai: ${(e as Error).message}`);
      return;
    }
    appendFileSync(LOG, COLUMNS.map((c) => csv(row[c])).join(",") + "\n");
    log.debug(`ai: ${md.symbol} ${row.ai_score ?? row.verdict} (${row.reason})`);
  }
}

function describe(md: TokenMetadata): string {
  return [
    `Name: ${md.name}`, `Symbol: ${md.symbol}`,
    `Description: ${md.description || "(none)"}`,
    `X/Twitter: ${md.twitter || "(none)"}`, `Website: ${md.website || "(none)"}`, `Telegram: ${md.telegram || "(none)"}`,
  ].join("\n");
}

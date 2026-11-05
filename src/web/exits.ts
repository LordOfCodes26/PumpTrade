// Exit rules for auto-bought tokens of chosen copied wallets. Until the take-profit fires, these rules are the
// only automatic exit: sell tpPct% once the price reaches tpX times our entry, or everything once it is stopPct%
// below it. After the take-profit the rest follows the copied wallet's sells (Auto-sell) or a sell by hand, and,
// with restAtEntry, is sold if the price falls back to our entry. A rule that fired stays fired until its sell is
// done, even if the price recovers.
// Prices come from the live trades of the token, with a Jupiter quote as a check on tokens the stream is quiet on.
// Positions are saved in data/web/exits.json, so a restart keeps watching them.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { log } from "../log";

export interface ExitRule { wallets: string[]; tpX: number; tpPct: number; stopPct: number; restAtEntry?: boolean }
export const DEFAULT_EXIT: ExitRule = { wallets: [], tpX: 2, tpPct: 60, stopPct: 20, restAtEntry: true };

export interface ExitPos {
  user: string; mint: string; leader: string; at: number;
  entryMcap: number; // market cap in SOL at the price we paid, buy fees included
  tokens: string; // base units, for the Jupiter check
  tpX: number; tpPct: number; stopPct: number; // the rule when bought: changing Settings does not move open positions
  restAtEntry?: boolean; tpDone?: boolean; // tpDone: the take profit was sold, only the rest is left
  pending?: "tp" | "stop" | "entry"; lastPrice?: number;
}

export interface ExitDeps {
  sell(user: string, mint: string, pct: number): Promise<{ ok: boolean; signature: string | null; error: string | null; sol: number | null }>;
  balance(user: string, mint: string): Promise<bigint>;
  quoteMcap(mint: string, tokens: bigint): Promise<number | null>; // market cap implied by a sell quote
  holds(user: string, mint: string): boolean;
  isBusy(user: string): boolean;
  notify(user: string, level: "ok" | "warn" | "high", mint: string, text: string, kind?: string, coolMs?: number): void;
  file?: string | null; // null: not saved (tests)
  wait?: (ms: number) => Promise<void>;
}

const FILE = "data/web/exits.json";
const QUIET_MS = 60_000; // no live price for this long: ask Jupiter
const GRACE_MS = 3 * 60_000; // the balances the site reads can lag a new buy

export class Exits {
  private list = new Map<string, ExitPos>(); // `${user} ${mint}`
  private sending = new Set<string>();
  private retry = new Map<string, { n: number; at: number }>();
  private lastPriceAt = new Map<string, number>();
  private file: string | null;
  private wait: (ms: number) => Promise<void>;
  private polling = false;

  constructor(private d: ExitDeps) {
    this.file = d.file === undefined ? FILE : d.file;
    this.wait = d.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    if (this.file && existsSync(this.file)) for (const p of JSON.parse(readFileSync(this.file, "utf8")) as ExitPos[]) this.list.set(`${p.user} ${p.mint}`, p);
  }

  private save(): void {
    if (this.file) writeFileSync(this.file, JSON.stringify([...this.list.values()], null, 1));
  }

  positions(user?: string): ExitPos[] {
    return [...this.list.values()].filter((p) => !user || p.user === user);
  }

  /** Should a copied wallet's sell be ignored for this token? Yes until the take-profit is done. */
  blocksFollow(user: string, mint: string): boolean {
    const p = this.list.get(`${user} ${mint}`);
    return !!p && !p.tpDone;
  }

  /** A buy was sent: start watching once the tokens are in the wallet. Entry = the SOL spent over the tokens received. */
  async open(user: string, mint: string, leader: string, sol: number, rule: ExitRule): Promise<void> {
    if (!(sol > 0)) throw new Error("the SOL spent is not known");
    let tokens = 0n;
    for (let i = 0; i < 8 && !tokens; i++) {
      if (i) await this.wait(3_000);
      tokens = await this.d.balance(user, mint).catch(() => 0n);
    }
    if (!tokens) return; // an unconfirmed buy that never landed
    const entryMcap = sol / (Number(tokens) / 1e15);
    const p: ExitPos = { user, mint, leader, at: Date.now(), entryMcap, tokens: tokens.toString(), tpX: rule.tpX, tpPct: rule.tpPct, stopPct: rule.stopPct, restAtEntry: rule.restAtEntry };
    this.list.set(`${user} ${mint}`, p);
    this.save();
    this.d.notify(user, "ok", mint, `exit rules on: sell ${rule.tpPct}% at ${rule.tpX}x (${(entryMcap * rule.tpX).toFixed(0)} SOL mcap), sell all at -${rule.stopPct}% (${(entryMcap * (1 - rule.stopPct / 100)).toFixed(1)} SOL mcap)${rule.restAtEntry ? "; after the take profit, the rest is sold if the price falls back to entry" : ""}`);
  }

  /** A new price for a token (market cap in SOL). */
  onPrice(mint: string, mcap: number): void {
    if (!(mcap > 0)) return;
    this.lastPriceAt.set(mint, Date.now());
    for (const p of this.list.values()) if (p.mint === mint) this.check(p, mcap);
  }

  private check(p: ExitPos, mcap: number): void {
    p.lastPrice = mcap;
    if (!p.pending) {
      if (p.tpDone) {
        if (mcap > p.entryMcap) return;
        p.pending = "entry";
      } else if (mcap >= p.entryMcap * p.tpX) p.pending = "tp";
      else if (mcap <= p.entryMcap * (1 - p.stopPct / 100)) p.pending = "stop";
      else return;
      this.save();
    }
    void this.fire(p);
  }

  /** One sell of a rule that fired; a failure is tried again by tick(), waiting longer each time. */
  private async fire(p: ExitPos): Promise<void> {
    const key = `${p.user} ${p.mint}`;
    if (this.sending.has(key) || !p.pending) return;
    const r = this.retry.get(key);
    if (r && Date.now() < r.at) return;
    this.sending.add(key);
    const kind = p.pending;
    const pct = kind === "tp" ? p.tpPct : 100;
    const what = kind === "stop" ? `stop -${p.stopPct}%` : kind === "entry" ? "back at entry" : `take profit ${p.tpX}x`;
    try {
      const before = await this.d.balance(p.user, p.mint);
      if (!before) return this.close(p); // sold by hand
      for (let i = 0; i < 20 && this.d.isBusy(p.user); i++) await this.wait(250);
      const x = await this.d.sell(p.user, p.mint, pct).catch((e: Error) => ({ ok: false, signature: null as string | null, error: e.message, sol: null }));
      let done = x.ok;
      if (!done && x.signature) {
        // not confirmed in time, but it may have landed: a second sell would sell too much
        await this.wait(5_000);
        done = (await this.d.balance(p.user, p.mint).catch(() => before)) < before;
      }
      if (done) {
        this.d.notify(p.user, "ok", p.mint, `${what}: sold ${pct}%${x.sol !== null ? ` for ${x.sol} SOL` : ""}${kind === "tp" ? `; the other ${100 - pct}% now follows the copied wallet or your own sell${p.restAtEntry ? ", and is sold if the price falls back to entry" : ""}` : ""}`);
        if (kind === "tp" && p.restAtEntry && pct < 100) {
          // stays on the list for its second stop; a new balance read could lag, and only sizes the Jupiter check
          p.tpDone = true;
          p.pending = undefined;
          p.tokens = ((before * BigInt(100 - pct)) / 100n).toString();
          this.retry.delete(key);
          return this.save();
        }
        return this.close(p);
      }
      const n = (r?.n ?? 0) + 1;
      this.retry.set(key, { n, at: Date.now() + Math.min(60_000, 2_000 * 2 ** (n - 1)) });
      this.d.notify(p.user, "high", p.mint, `${what}: sell failed (${x.error ?? "unknown"}), trying again. Sell by hand if you want out now.`, `exit-fail:${p.mint}`, 5 * 60_000);
    } catch (e: any) {
      const n = (r?.n ?? 0) + 1;
      this.retry.set(key, { n, at: Date.now() + Math.min(60_000, 2_000 * 2 ** (n - 1)) });
      log.warn(`web: exit rule for ${p.mint}: ${e.message}`);
    } finally {
      this.sending.delete(key);
    }
  }

  private close(p: ExitPos): void {
    const key = `${p.user} ${p.mint}`;
    this.list.delete(key);
    this.retry.delete(key);
    this.save();
  }

  /** Every few seconds: sells to try again, tokens sold by hand, and at most one Jupiter check of a quiet token. */
  async tick(now = Date.now()): Promise<void> {
    for (const p of [...this.list.values()]) {
      if (p.pending) void this.fire(p);
      else if (now - p.at > GRACE_MS && !this.d.holds(p.user, p.mint) && !this.sending.has(`${p.user} ${p.mint}`)) {
        // the site's balances say it is gone: make sure before dropping the stop
        const left = await this.d.balance(p.user, p.mint).catch(() => null);
        if (left === 0n) this.close(p);
      }
    }
    if (this.polling) return;
    const quiet = [...this.list.values()].filter((p) => !p.pending && now - (this.lastPriceAt.get(p.mint) ?? 0) > QUIET_MS).sort((a, b) => (this.lastPriceAt.get(a.mint) ?? 0) - (this.lastPriceAt.get(b.mint) ?? 0))[0];
    if (!quiet) return;
    this.polling = true;
    this.lastPriceAt.set(quiet.mint, now); // whatever the answer: the next quiet token gets its turn
    try {
      const mcap = await this.d.quoteMcap(quiet.mint, BigInt(quiet.tokens));
      if (mcap !== null) this.onPrice(quiet.mint, mcap);
    } catch (e: any) {
      log.warn(`web: exit price check of ${quiet.mint}: ${e.message}`);
    } finally {
      this.polling = false;
    }
  }
}

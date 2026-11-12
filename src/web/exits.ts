// Exit rules for auto-bought tokens of chosen copied wallets. Any part can be left out.
// - Take-profit steps: sell pct% of the position bought (not of what is left) when the price reaches x times our entry.
// - Stop: sell everything stopPct% below entry, while no step has been sold yet (0: no stop).
// - restAtEntry: after the first step, sell what is left if the price falls back to entry.
// With a stop, the copied wallet's sells are ignored until the first step; otherwise they are followed as usual
// (Auto-sell). A rule that fired stays fired until its sell is done, even if the price recovers.
// Prices come from the live trades of the token, with a Jupiter quote as a check on tokens the stream is quiet on.
// Positions are saved in data/web/exits.json, so a restart keeps watching them.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { log } from "../log";

export interface ExitStep { x: number; pct: number }
export interface ExitRule { wallets: string[]; steps: ExitStep[]; stopPct: number; restAtEntry?: boolean }
export const DEFAULT_EXIT: ExitRule = { wallets: [], steps: [], stopPct: 0, restAtEntry: false };

/** A saved rule, including the older form with one take profit (tpX, tpPct). */
export function normRule(r: any): ExitRule {
  const steps: ExitStep[] = r?.steps ?? (r?.tpX ? [{ x: r.tpX, pct: r.tpPct }] : []);
  return { wallets: r?.wallets ?? [], steps: [...steps].sort((a, b) => a.x - b.x), stopPct: r?.stopPct ?? 0, restAtEntry: !!r?.restAtEntry };
}

/** Does this rule ever sell anything? */
export const ruleActive = (r: ExitRule) => r.steps.length > 0 || r.stopPct > 0;

export interface ExitPos {
  user: string; mint: string; leader: string; at: number;
  entryMcap: number; // market cap in SOL at the price we paid, buy fees included
  tokens: string; // base units, for the Jupiter check
  steps: ExitStep[]; stopPct: number; restAtEntry?: boolean; // the rule when bought: changing Settings does not move open positions
  next: number; // the next step to sell; above 0 means a take profit was sold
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
    if (this.file && existsSync(this.file)) for (const x of JSON.parse(readFileSync(this.file, "utf8")) as any[]) {
      // saved before take-profit steps: one step, sold or not
      const p: ExitPos = x.steps ? x : { ...x, steps: x.tpX ? [{ x: x.tpX, pct: x.tpPct }] : [], next: x.tpDone ? 1 : 0 };
      this.list.set(`${p.user} ${p.mint}`, p);
    }
  }

  private save(): void {
    if (this.file) writeFileSync(this.file, JSON.stringify([...this.list.values()], null, 1));
  }

  positions(user?: string): ExitPos[] {
    return [...this.list.values()].filter((p) => !user || p.user === user);
  }

  /** Should a copied wallet's sell be ignored for this token? Yes while a stop protects it, until the first take profit. */
  blocksFollow(user: string, mint: string): boolean {
    const p = this.list.get(`${user} ${mint}`);
    return !!p && p.next === 0 && p.stopPct > 0;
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
    const p: ExitPos = { user, mint, leader, at: Date.now(), entryMcap, tokens: tokens.toString(), steps: rule.steps, stopPct: rule.stopPct, restAtEntry: rule.restAtEntry, next: 0 };
    this.list.set(`${user} ${mint}`, p);
    this.save();
    const parts = rule.steps.map((x) => `sell ${x.pct}% at ${x.x}x (${(entryMcap * x.x).toFixed(0)} SOL mcap)`);
    if (rule.stopPct > 0) parts.push(`sell all at -${rule.stopPct}% (${(entryMcap * (1 - rule.stopPct / 100)).toFixed(1)} SOL mcap)`);
    if (rule.restAtEntry && rule.steps.length) parts.push("after a take profit, the rest is sold if the price falls back to entry");
    this.d.notify(user, "ok", mint, `exit rules on: ${parts.join("; ")}`);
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
      const step = p.steps[p.next];
      if (step && mcap >= p.entryMcap * step.x) p.pending = "tp";
      else if (p.next > 0 && p.restAtEntry && mcap <= p.entryMcap) p.pending = "entry";
      else if (p.next === 0 && p.stopPct > 0 && mcap <= p.entryMcap * (1 - p.stopPct / 100)) p.pending = "stop";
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
    const step = p.steps[p.next];
    const soldPct = p.steps.slice(0, p.next).reduce((a, x) => a + x.pct, 0);
    // a step is a share of the position bought, a sell a share of what is left
    const share = kind === "tp" ? step.pct : 100 - soldPct;
    const pct = kind === "tp" ? Math.min(100, +((100 * step.pct) / (100 - soldPct)).toFixed(2)) : 100;
    const what = kind === "stop" ? `stop -${p.stopPct}%` : kind === "entry" ? "back at entry" : `take profit ${step.x}x`;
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
        const more = kind === "tp" && pct < 100 && (p.next + 1 < p.steps.length || p.restAtEntry);
        const left = kind === "tp" ? 100 - soldPct - step.pct : 0;
        this.d.notify(p.user, "ok", p.mint, `${what}: sold ${share}% of the position${x.sol !== null ? ` for ${x.sol} SOL` : ""}${left > 0 ? `; ${left}% left, which follows the copied wallet or your own sell${more ? " and the rules still open" : ""}` : ""}`);
        if (!more) return this.close(p);
        p.next++;
        p.pending = undefined;
        p.tokens = ((before * BigInt(Math.round((100 - pct) * 100))) / 10_000n).toString(); // only sizes the Jupiter check
        this.retry.delete(key);
        this.save();
        // the price may already be past the next step: go on without waiting for a new trade
        if (p.lastPrice !== undefined) setTimeout(() => this.check(p, p.lastPrice!), 0);
        return;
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

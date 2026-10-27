// Real trades from the website: each user stores the private key of their own trading wallet, the
// server builds the swap with Jupiter (pump.fun curve and PumpSwap pools included), signs it and sends
// it through our RPC. Keys live only in data/web/trade.json (mode 0600) and never go to the browser.
// Limits per user: max SOL per buy and slippage; one trade at a time per user.
// Auto-buy (off by default): when a copied wallet buys, buy the same token once with a fixed amount,
// up to a daily SOL cap, skipping tokens the check marks as high risk.
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { log } from "../log";

const FILE = "data/web/trade.json";
const TRADE_LOG = "data/web/trades.jsonl";
const AUTO_FILE = "data/web/auto.json"; // user -> today's spend and the tokens auto-bought
const JUP = process.env.WEB_JUPITER_URL ?? "https://lite-api.jup.ag/swap/v1";
const WSOL = "So11111111111111111111111111111111111111112";
const MAX_PRIORITY_LAMPORTS = Number(process.env.WEB_TRADE_PRIORITY_LAMPORTS ?? 1_000_000); // 0.001 SOL cap per trade

export interface TradeConf {
  key: string; maxBuySol: number; slippagePct: number;
  enabled?: boolean; // missing = on
  auto?: boolean; autoSol?: number; dailyCapSol?: number; skipRisky?: boolean; // auto-buy
}
export interface AutoChange { auto?: boolean; autoSol?: number; dailyCapSol?: number; skipRisky?: boolean }
interface AutoState { day: string; spent: number; buys: number; mints: Record<string, number> } // mint -> when bought
export interface Quote { side: "buy" | "sell"; mint: string; inAmount: string; outAmount: string; minOut: string; impactPct: number; route: string; tokens?: string; jup: any }
export interface TradeResult { ok: boolean; signature: string | null; error: string | null; side: "buy" | "sell"; mint: string; sol: number | null; tokens: number | null }

export const DEFAULT_LIMITS = { maxBuySol: 0.1, slippagePct: 20 };
export const DEFAULT_AUTO = { auto: false, autoSol: 0.02, dailyCapSol: 0.3, skipRisky: true };
const today = () => new Date().toISOString().slice(0, 10);

export class Trader {
  private conf: Record<string, TradeConf> = {};
  private busy = new Set<string>();
  private autoState: Record<string, AutoState> = {};

  constructor(private httpUrl: string) {
    if (existsSync(FILE)) this.conf = JSON.parse(readFileSync(FILE, "utf8"));
    if (existsSync(AUTO_FILE)) this.autoState = JSON.parse(readFileSync(AUTO_FILE, "utf8"));
  }

  /** What the browser may see: the wallet address and limits, never the key. */
  info(user: string) {
    const c = this.conf[user];
    const a = this.autoOf(user);
    const auto = { auto: c?.auto ?? DEFAULT_AUTO.auto, autoSol: c?.autoSol ?? DEFAULT_AUTO.autoSol, dailyCapSol: c?.dailyCapSol ?? DEFAULT_AUTO.dailyCapSol,
      skipRisky: c?.skipRisky ?? DEFAULT_AUTO.skipRisky, today: { spent: +a.spent.toFixed(4), buys: a.buys } };
    return c ? { wallet: this.keypair(user)!.publicKey.toBase58(), enabled: c.enabled !== false, maxBuySol: c.maxBuySol, slippagePct: c.slippagePct, ...auto }
      : { wallet: null, enabled: false, ...DEFAULT_LIMITS, ...auto };
  }

  /** Checks a pasted private key (base58, or a JSON byte array as Solana CLI keeps it); gives its address. */
  static parseKey(raw: string): Keypair | null {
    try {
      const s = raw.trim();
      const bytes = s.startsWith("[") ? Uint8Array.from(JSON.parse(s)) : bs58.decode(s);
      return bytes.length === 64 ? Keypair.fromSecretKey(bytes) : null;
    } catch {
      return null;
    }
  }

  set(user: string, change: { key?: Keypair | null; maxBuySol?: number; slippagePct?: number; enabled?: boolean } & AutoChange): void {
    if (change.key === null) delete this.conf[user];
    else {
      const c = this.conf[user] ?? (change.key ? { key: "", ...DEFAULT_LIMITS } : null);
      if (!c) return;
      if (change.key) c.key = bs58.encode(change.key.secretKey);
      if (change.maxBuySol !== undefined) c.maxBuySol = change.maxBuySol;
      if (change.slippagePct !== undefined) c.slippagePct = change.slippagePct;
      if (change.enabled !== undefined) c.enabled = change.enabled;
      for (const k of ["auto", "autoSol", "dailyCapSol", "skipRisky"] as const) if (change[k] !== undefined) (c as any)[k] = change[k];
      this.conf[user] = c;
    }
    writeFileSync(FILE, JSON.stringify(this.conf, null, 2), { mode: 0o600 });
    chmodSync(FILE, 0o600);
  }

  private autoOf(user: string): AutoState {
    const a = this.autoState[user];
    if (a && a.day === today()) return a;
    // a new day: the spend starts again; bought tokens are remembered for a week
    const mints = Object.fromEntries(Object.entries(a?.mints ?? {}).filter(([, t]) => t > Date.now() - 7 * 86_400_000));
    return (this.autoState[user] = { day: today(), spent: 0, buys: 0, mints });
  }

  private saveAuto(): void {
    writeFileSync(AUTO_FILE, JSON.stringify(this.autoState));
  }

  /** Is auto-buy on for this user (key saved, trading on, auto on)? */
  autoOn(user: string): boolean {
    const c = this.conf[user];
    return !!c && c.enabled !== false && !!c.auto;
  }

  /**
   * One automatic buy after a copied wallet bought. Gives why it was skipped (null: say nothing), or
   * the trade result. `risk` is the check's high-risk reason, if any.
   */
  async autoBuy(user: string, mint: string, risk: string | null): Promise<{ skipped: string | null } | { result: TradeResult }> {
    const c = this.conf[user];
    if (!c || !this.autoOn(user)) return { skipped: null };
    const a = this.autoOf(user);
    if (a.mints[mint]) return { skipped: null }; // once per token
    const sol = Math.min(c.autoSol ?? DEFAULT_AUTO.autoSol, c.maxBuySol);
    const cap = c.dailyCapSol ?? DEFAULT_AUTO.dailyCapSol;
    if (a.spent + sol > cap + 1e-9) return { skipped: `daily cap reached (${a.spent.toFixed(2)} of ${cap} SOL spent today)` };
    if (risk && (c.skipRisky ?? true)) return { skipped: `high risk: ${risk}` };
    a.mints[mint] = Date.now(); // before the trade: a second copied buy of the same token must not buy again
    this.saveAuto();
    const result = await this.trade(user, "buy", mint, sol);
    if (result.ok || result.signature) (a.spent += sol), a.buys++;
    else delete a.mints[mint]; // nothing sent: the next copied buy may try again
    this.saveAuto();
    return { result };
  }

  private keypair(user: string): Keypair | null {
    const c = this.conf[user];
    return c ? Keypair.fromSecretKey(bs58.decode(c.key)) : null;
  }

  /** Buy: `amount` is SOL to spend. Sell: `amount` is the percent of the wallet's tokens to sell. */
  async quote(user: string, side: "buy" | "sell", mint: string, amount: number): Promise<Quote> {
    const c = this.conf[user];
    const kp = this.keypair(user);
    if (!c || !kp) throw new Error("Add your trading wallet's private key in Settings first");
    if (c.enabled === false) throw new Error("Trading is turned off (turn it on in Settings)");
    let inAmount: bigint, tokens: bigint | undefined;
    if (side === "buy") {
      if (!(amount > 0)) throw new Error("Enter an amount of SOL");
      if (amount > c.maxBuySol) throw new Error(`Above your limit of ${c.maxBuySol} SOL per buy (change it in Settings)`);
      const bal = await this.rpc("getBalance", [kp.publicKey.toBase58(), { commitment: "confirmed" }]);
      if (bal.value < amount * 1e9 + 5_000_000) throw new Error(`Not enough SOL: the wallet has ${(bal.value / 1e9).toFixed(3)} SOL (keep ~0.005 for fees)`);
      inAmount = BigInt(Math.round(amount * 1e9));
    } else {
      if (!(amount > 0 && amount <= 100)) throw new Error("Choose how much to sell");
      tokens = await this.tokenBalance(kp.publicKey.toBase58(), mint);
      if (!tokens) throw new Error("This wallet holds none of this token");
      inAmount = amount >= 100 ? tokens : (tokens * BigInt(Math.round(amount * 100))) / 10_000n;
    }
    const q = new URLSearchParams({
      inputMint: side === "buy" ? WSOL : mint, outputMint: side === "buy" ? mint : WSOL,
      amount: inAmount.toString(), slippageBps: String(Math.round(c.slippagePct * 100)), restrictIntermediateTokens: "true",
    });
    const res = await fetch(`${JUP}/quote?${q}`, { signal: AbortSignal.timeout(10_000) });
    const jup: any = await res.json().catch(() => ({}));
    if (!res.ok || jup.error || !jup.outAmount) throw new Error(`No route for this token right now${jup.error ? ` (${jup.error})` : ""}`);
    return {
      side, mint, inAmount: jup.inAmount, outAmount: jup.outAmount, minOut: jup.otherAmountThreshold,
      impactPct: Number(jup.priceImpactPct ?? 0) * 100, route: (jup.routePlan ?? []).map((r: any) => r.swapInfo?.label).filter(Boolean).join(" → "),
      tokens: tokens?.toString(), jup,
    };
  }

  /** Quotes again (prices move), then signs and sends; waits up to ~60 s for confirmation. */
  async trade(user: string, side: "buy" | "sell", mint: string, amount: number): Promise<TradeResult> {
    if (this.busy.has(user)) throw new Error("A trade is already running");
    this.busy.add(user);
    const out: TradeResult = { ok: false, signature: null, error: null, side, mint, sol: null, tokens: null };
    try {
      const q = await this.quote(user, side, mint, amount);
      const kp = this.keypair(user)!;
      const res = await fetch(`${JUP}/swap`, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({
          quoteResponse: q.jup, userPublicKey: kp.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, dynamicSlippage: false,
          prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: MAX_PRIORITY_LAMPORTS, priorityLevel: "veryHigh" } },
        }),
      });
      const j: any = await res.json().catch(() => ({}));
      if (!res.ok || !j.swapTransaction) throw new Error(`Could not build the swap${j.error ? ` (${j.error})` : ""}`);
      const tx = VersionedTransaction.deserialize(Buffer.from(j.swapTransaction, "base64"));
      tx.sign([kp]);
      const raw = Buffer.from(tx.serialize()).toString("base64");
      out.signature = await this.rpc("sendTransaction", [raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]);
      const sol = Number(side === "buy" ? q.inAmount : q.outAmount) / 1e9;
      out.sol = +sol.toFixed(6);
      // resend every 2 s until it lands or the blockhash expires (~60 s)
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 2_000));
        const st = (await this.rpc("getSignatureStatuses", [[out.signature]]).catch(() => null))?.value?.[0];
        if (st?.err) throw new Error(failure(st.err));
        if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { out.ok = true; break; }
        if (i % 2 === 1) await this.rpc("sendTransaction", [raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]).catch(() => null);
      }
      if (!out.ok) throw new Error("Not confirmed in 60 s: it may still land, check the link");
      out.tokens = Number(side === "buy" ? q.outAmount : q.inAmount) / 1e6;
    } catch (e: any) {
      out.error = e.message;
    } finally {
      this.busy.delete(user);
      appendFileSync(TRADE_LOG, JSON.stringify({ t: Date.now(), user, ...out }) + "\n");
      log.info(`web: ${user} ${side} ${mint} ${out.ok ? "ok" : `failed: ${out.error}`} ${out.signature ?? ""}`);
    }
    return out;
  }

  private async tokenBalance(owner: string, mint: string): Promise<bigint> {
    const r = await this.rpc("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    return (r.value ?? []).reduce((a: bigint, acc: any) => a + BigInt(acc.account.data.parsed.info.tokenAmount.amount), 0n);
  }

  private async rpc(method: string, params: unknown[]): Promise<any> {
    const res = await fetch(this.httpUrl, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const j: any = await res.json();
    if (j.error) throw new Error(`RPC: ${j.error.message}`);
    return j.result;
  }
}

/** A readable reason for a failed swap; slippage is by far the most common one on pump.fun. */
function failure(err: any): string {
  const s = JSON.stringify(err);
  if (/"Custom":(6001|6017|6024|6004)\b/.test(s) || /Slippage/i.test(s)) return "Failed: price moved more than your slippage";
  if (/InsufficientFunds|"Custom":1\b/.test(s)) return "Failed: not enough SOL for the trade and fees";
  return `Failed on chain: ${s.slice(0, 120)}`;
}

// Real trades from the website: each user stores the private key of their own trading wallet, the
// server builds the swap, signs it and sends it through our RPC (Helius). Buys of tokens still on the
// pump.fun curve are built here with the pump SDK (one RPC call, ~100 ms); everything else (sells,
// migrated tokens) goes through Jupiter. Keys live only in data/web/trade.json (mode 0600) and never go to the browser.
// Limits per user: max SOL per buy and slippage; one trade at a time per user.
// Multi-wallet buy: extra wallets (keys stored like the main one) buy the same token at the same moment
// as the trading wallet, each with the amount given; pump.fun curve tokens only.
// Auto-buy (off by default): when a copied wallet buys, buy the same token once with a fixed amount,
// up to a daily SOL cap, skipping tokens the check marks as high risk.
import { getBuyV3TokenAmountFromQuoteAmount, getSellSolAmountFromTokenAmount, OnlinePumpSdk, PUMP_SDK, type FeeConfig, type Global } from "@pump-fun/pump-sdk";
import { createCloseAccountInstruction, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import BN from "bn.js";
import bs58 from "bs58";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Summary } from "../checker/tokens";
import { autoSkipReason } from "../checklist";
import { log } from "../log";
import { normRule, ruleActive, type ExitRule } from "./exits";

const FILE = "data/web/trade.json";
const TRADE_LOG = "data/web/trades.jsonl";
const AUTO_FILE = "data/web/auto.json"; // user -> today's spend and the tokens auto-bought
const JUP = process.env.WEB_JUPITER_URL ?? "https://lite-api.jup.ag/swap/v1";
const WSOL = "So11111111111111111111111111111111111111112";
const MAX_PRIORITY_LAMPORTS = Number(process.env.WEB_TRADE_PRIORITY_LAMPORTS ?? 1_000_000); // 0.001 SOL cap per trade
// pump.fun curve buys: a fixed priority fee (0.0002 SOL by default) over a 150k compute limit (a buy uses ~60-85k)
const FAST_PRIORITY_LAMPORTS = Number(process.env.WEB_FAST_PRIORITY_LAMPORTS ?? 200_000);
const FAST_CU = 150_000;
// Helius Sender: sends a buy on several fast routes at once; each transaction must tip one of these
// accounts (0.001 SOL: every route; less: fewer routes). Keyless (1 send/s), as the regional endpoints
// are plain HTTP and would expose the API key. https://www.helius.dev/docs/sending-transactions/sender
const SENDER_URL = process.env.WEB_SENDER_URL ?? "http://fra-sender.helius-rpc.com/fast";
const SENDER_TIP_ACCOUNTS = [
  "4ACfpUFoaSD9bfPdeu6DBt89gB6ENTeHBXCAi87NhDEE", "D2L6yPZ2FmmmTKPgzaMKdhu6EWZcTpLy1Vhx8uvZe7NZ", "9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta",
  "5VY91ws6B2hMmBFRsXkoAAdsPHBJwRfBht4DXox3xkwn", "2nyhqdwKcJZR2vcqCyrYsaPVdAnFoJjiksCXJ7hfEYgD", "2q5pghRs6arqVjRvT5gfgWfWcHWmw1ZuCzphgd5KfWGJ",
  "wyvPkWjVZz1M8fHQnMMCDTQDbkManefNNhweYk5WkcF", "3KCKozbAaF75qEU33jtzozcJ29yJuaLJTy2jFdzUY8bT", "4vieeGHPYPG2MmyPRcYjdiDmmhN3ww7hsFNap8pVN3Ey",
  "4TQLFNWK8AovT1gFvda5jfw2oJeRMKEmw7aH6MGBJ3or",
].map((a) => new PublicKey(a));
export const SENDER_TIPS = [0, 0.0002, 0.001]; // SOL: off, fewer routes, every route

export interface TradeConf {
  key: string; maxBuySol: number; slippagePct: number;
  enabled?: boolean; // missing = on
  senderTip?: number; // SOL tip per pump.fun buy for Helius Sender; 0 or missing = off
  auto?: boolean; autoSol?: number; dailyCapSol?: number; skipRisky?: boolean; // auto-buy
  checklist?: boolean; minHolders?: number; // auto-buy: skip coins failing src/checklist.ts (minHolders 0 = off)
  followSells?: boolean; // sell when a copied wallet sells
  extraKeys?: string[]; // more wallets (base58 keys) that join a multi-wallet buy
  exitRule?: ExitRule; // automatic take-profit and stop on auto-buys of these copied wallets (src/web/exits.ts)
}
export interface AutoChange { auto?: boolean; autoSol?: number; dailyCapSol?: number; skipRisky?: boolean; followSells?: boolean; checklist?: boolean; minHolders?: number; exitRule?: ExitRule }
interface AutoState { day: string; spent: number; buys: number; mints: Record<string, number> } // mint -> when bought
export interface Quote { side: "buy" | "sell"; mint: string; inAmount: string; outAmount: string; minOut: string; impactPct: number; route: string; tokens?: string; jup: any }
export interface TradeResult {
  ok: boolean; signature: string | null; error: string | null; side: "buy" | "sell"; mint: string; sol: number | null; tokens: number | null;
  route?: "pump.fun" | "pump.fun+sender" | "jupiter"; sendMs?: number; // how long from the call to the transaction sent
}

export const DEFAULT_LIMITS = { maxBuySol: 0.1, slippagePct: 20 };
export const DEFAULT_AUTO = { auto: false, autoSol: 0.02, dailyCapSol: 0.3, skipRisky: true, followSells: false, checklist: false, minHolders: 0 };
const today = () => new Date().toISOString().slice(0, 10);

export class Trader {
  private conf: Record<string, TradeConf> = {};
  private busy = new Set<string>();
  private autoState: Record<string, AutoState> = {};
  private conn: Connection;
  private sdk: OnlinePumpSdk;
  // kept warm so a buy needs a single RPC call: pump.fun's global state and fees, and a recent blockhash
  private pump: { global: Global; fees: FeeConfig | null; at: number } | null = null;
  private blockhash: { hash: string; at: number } | null = null;
  onBought: (user: string, wallet: string, mint: string, tokens: number) => void = () => {}; // tokens in base units
  onTraded: (wallet: string) => void = () => {}; // any confirmed trade
  private mintPrograms = new Map<string, PublicKey>(); // mint -> its token program, which never changes
  private costs = new Map<string, { buySol: number; sellSol: number; bought: number; sold: number }>(); // `${wallet}:${mint}`, from the site's own trades

  constructor(private httpUrl: string) {
    if (existsSync(FILE)) this.conf = JSON.parse(readFileSync(FILE, "utf8"));
    if (existsSync(AUTO_FILE)) this.autoState = JSON.parse(readFileSync(AUTO_FILE, "utf8"));
    if (existsSync(TRADE_LOG)) {
      for (const line of readFileSync(TRADE_LOG, "utf8").split("\n")) {
        const x = line ? JSON.parse(line) : null;
        const wallet = x?.wallet ?? (x && this.conf[x.user] ? this.keypair(x.user)?.publicKey.toBase58() : null); // older lines had no wallet
        if (x?.ok && wallet) this.addCost(wallet, x);
      }
    }
    this.conn = new Connection(httpUrl, "processed");
    this.sdk = new OnlinePumpSdk(this.conn);
    const warm = () => void this.warm().catch((e) => log.warn(`web: trade warm-up: ${e.message}`));
    warm();
    setInterval(warm, 20_000).unref(); // a blockhash stays valid ~60 s
  }

  private addCost(wallet: string, r: { side: string; mint: string; sol: number | null; tokens: number | null }): void {
    const key = `${wallet}:${r.mint}`;
    const c = this.costs.get(key) ?? { buySol: 0, sellSol: 0, bought: 0, sold: 0 };
    if (r.side === "buy") (c.buySol += r.sol ?? 0), (c.bought += (r.tokens ?? 0) * 1e6);
    else (c.sellSol += r.sol ?? 0), (c.sold += (r.tokens ?? 0) * 1e6);
    this.costs.set(key, c);
  }

  /** What this wallet paid and got back on a token through the site (base units for tokens). */
  cost(wallet: string, mint: string) {
    return this.costs.get(`${wallet}:${mint}`);
  }

  /** What the browser may see: the wallet address and limits, never the key. */
  info(user: string) {
    const c = this.conf[user];
    const a = this.autoOf(user);
    const auto = { auto: c?.auto ?? DEFAULT_AUTO.auto, autoSol: c?.autoSol ?? DEFAULT_AUTO.autoSol, dailyCapSol: c?.dailyCapSol ?? DEFAULT_AUTO.dailyCapSol,
      skipRisky: c?.skipRisky ?? DEFAULT_AUTO.skipRisky, followSells: c?.followSells ?? DEFAULT_AUTO.followSells,
      checklist: c?.checklist ?? DEFAULT_AUTO.checklist, minHolders: c?.minHolders ?? DEFAULT_AUTO.minHolders, exitRule: normRule(c?.exitRule), today: { spent: +a.spent.toFixed(4), buys: a.buys } };
    const extraWallets = this.keypairs(user).slice(1).map((k) => k.publicKey.toBase58());
    return c ? { wallet: this.keypair(user)!.publicKey.toBase58(), extraWallets, enabled: c.enabled !== false, maxBuySol: c.maxBuySol, slippagePct: c.slippagePct, senderTip: c.senderTip ?? 0, ...auto }
      : { wallet: null, extraWallets, enabled: false, ...DEFAULT_LIMITS, senderTip: 0, ...auto };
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

  set(user: string, change: { key?: Keypair | null; extraKeys?: Keypair[]; maxBuySol?: number; slippagePct?: number; enabled?: boolean; senderTip?: number } & AutoChange): void {
    if (change.key === null) delete this.conf[user];
    else {
      const c = this.conf[user] ?? (change.key ? { key: "", ...DEFAULT_LIMITS } : null);
      if (!c) return;
      if (change.key) c.key = bs58.encode(change.key.secretKey);
      if (change.extraKeys) c.extraKeys = change.extraKeys.map((k) => bs58.encode(k.secretKey));
      if (change.maxBuySol !== undefined) c.maxBuySol = change.maxBuySol;
      if (change.slippagePct !== undefined) c.slippagePct = change.slippagePct;
      if (change.enabled !== undefined) c.enabled = change.enabled;
      if (change.senderTip !== undefined) c.senderTip = change.senderTip;
      for (const k of ["auto", "autoSol", "dailyCapSol", "skipRisky", "followSells", "checklist", "minHolders", "exitRule"] as const) if (change[k] !== undefined) (c as any)[k] = change[k];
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

  followsSells(user: string): boolean {
    const c = this.conf[user];
    return !!c && c.enabled !== false && !!c.followSells;
  }

  /** The exit rule for tokens auto-bought because this copied wallet bought; null when it has none or the rule sells nothing. */
  exitRuleFor(user: string, leader: string): ExitRule | null {
    const r = normRule(this.conf[user]?.exitRule);
    return r.wallets.includes(leader) && ruleActive(r) ? r : null;
  }

  /** How many tokens of this mint the trading wallet holds (base units). */
  async balanceOf(user: string, mint: string): Promise<bigint> {
    const kp = this.keypair(user);
    if (!kp) throw new Error("No trading wallet");
    return this.tokenBalance(kp.publicKey.toBase58(), mint);
  }

  /** The market cap (SOL) implied by what selling these tokens would give, from Jupiter; null: no route now. */
  async quoteMcap(mint: string, tokens: bigint): Promise<number | null> {
    if (!tokens) return null;
    const q = new URLSearchParams({ inputMint: mint, outputMint: WSOL, amount: tokens.toString(), slippageBps: "2000", restrictIntermediateTokens: "true" });
    const res = await fetch(`${JUP}/quote?${q}`, { signal: AbortSignal.timeout(10_000) });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || j.error || !j.outAmount) return null;
    return Number(j.outAmount) / 1e9 / (Number(tokens) / 1e15);
  }

  isBusy(user: string): boolean {
    return this.busy.has(user);
  }

  /**
   * One automatic buy after a copied wallet bought. Gives why it was skipped (null: say nothing), or
   * the trade result. `risk` is the check's high-risk reason, if any; `sum` the token's summary, for the checklist.
   */
  async autoBuy(user: string, mint: string, risk: string | null, sum: Summary | null = null): Promise<{ skipped: string | null } | { result: TradeResult }> {
    const c = this.conf[user];
    if (!c || !this.autoOn(user)) return { skipped: null };
    const a = this.autoOf(user);
    if (a.mints[mint]) return { skipped: null }; // once per token
    const sol = Math.min(c.autoSol ?? DEFAULT_AUTO.autoSol, c.maxBuySol);
    const cap = c.dailyCapSol ?? DEFAULT_AUTO.dailyCapSol;
    if (a.spent + sol > cap + 1e-9) return { skipped: `daily cap reached (${a.spent.toFixed(2)} of ${cap} SOL spent today)` };
    if (risk && (c.skipRisky ?? true)) return { skipped: `high risk: ${risk}` };
    const failed = sum && autoSkipReason(sum, { checklist: c.checklist ?? DEFAULT_AUTO.checklist, minHolders: c.minHolders ?? DEFAULT_AUTO.minHolders });
    if (failed) return { skipped: failed };
    if (this.busy.has(user)) return { skipped: "another trade was being sent" };
    a.mints[mint] = Date.now(); // before the trade: a second copied buy of the same token must not buy again
    this.saveAuto();
    const result = await this.trade(user, "buy", mint, sol);
    if (result.ok || result.signature) (a.spent += sol), a.buys++;
    else delete a.mints[mint]; // nothing sent: the next copied buy may try again
    this.saveAuto();
    return { result };
  }

  private async warm(): Promise<void> {
    if (!Object.keys(this.conf).length) return; // nobody trades: spare the RPC credits
    const [bh, pump] = await Promise.all([
      this.conn.getLatestBlockhash("confirmed"),
      !this.pump || Date.now() - this.pump.at > 10 * 60_000
        ? Promise.all([this.sdk.fetchGlobal(), this.sdk.fetchFeeConfig().catch(() => null)]).then(([global, fees]) => ({ global, fees, at: Date.now() }))
        : this.pump,
    ]);
    this.blockhash = { hash: bh.blockhash, at: Date.now() };
    this.pump = pump;
    // keep the connection to Sender open, so a buy does not wait for a new one
    if (Object.values(this.conf).some((c) => c.senderTip)) void fetch(SENDER_URL.replace(/\/fast$/, "/ping"), { signal: AbortSignal.timeout(3_000) }).catch(() => null);
  }

  /**
   * A signed pump.fun curve buy ("buy exact SOL in": spends at most `lamports`, fees included, and
   * wants the quoted tokens less slippage), or null when the token is not on the curve (migrated, not
   * pump.fun, or a kind the SDK does not build): the caller then goes through Jupiter.
   */
  private async fastBuy(kp: Keypair, mint: string, lamports: bigint, slippagePct: number, tipSol: number): Promise<{ raw: string; tokens: bigint } | null> {
    if (!this.pump || !this.blockhash || Date.now() - this.blockhash.at > 50_000) await this.warm();
    const { global, fees } = this.pump!;
    if (!fees) return null;
    const mintKey = new PublicKey(mint);
    // the mint's owner is its token program (classic or Token-2022): read alongside the curve
    const [st, mintInfo] = await Promise.all([this.sdk.fetchBuyState(mintKey, kp.publicKey).catch(() => null), this.conn.getAccountInfo(mintKey).catch(() => null)]);
    if (!st || !mintInfo || st.bondingCurve.complete) return null;
    this.mintPrograms.set(mint, mintInfo.owner);
    const quoteAmount = new BN(lamports.toString());
    let amount: BN, ixs;
    try {
      amount = getBuyV3TokenAmountFromQuoteAmount({ global, feeConfig: fees, mintSupply: st.bondingCurve.tokenTotalSupply, bondingCurve: st.bondingCurve, amount: quoteAmount, curveBaseTokenBalance: st.curveBaseTokenBalance });
      // no user token account passed: the SDK adds an idempotent create, right for either token program
      ixs = await PUMP_SDK.buyExactQuoteInV3Instructions({
        bondingCurve: st.bondingCurve, associatedUserAccountInfo: null, mint: mintKey, user: kp.publicKey, amount, quoteAmount,
        slippage: slippagePct, tokenProgram: mintInfo.owner, quoteTokenProgram: st.quoteTokenProgram,
      });
    } catch (e: any) {
      log.warn(`web: pump.fun buy of ${mint} not built (${e.message}), using Jupiter`);
      return null;
    }
    return { raw: this.signFast(kp, ixs, tipSol), tokens: BigInt(amount.toString()) };
  }

  /** A pump.fun curve sell of `pct` percent of the wallet's tokens, built here like fastBuy. Null: not on the curve. */
  private async fastSell(kp: Keypair, mint: string, pct: number, slippagePct: number, tipSol: number): Promise<{ raw: string; tokens: bigint; sol: number } | null> {
    if (!this.pump || !this.blockhash || Date.now() - this.blockhash.at > 50_000) await this.warm();
    const { global, fees } = this.pump!;
    if (!fees) return null;
    const mintKey = new PublicKey(mint);
    // the sell state looks up the wallet's token account, so it needs the mint's token program first (classic or Token-2022)
    const tokenProgram = this.mintPrograms.get(mint) ?? (await this.conn.getAccountInfo(mintKey).catch(() => null))?.owner;
    if (tokenProgram) this.mintPrograms.set(mint, tokenProgram);
    const [st, held] = await Promise.all([
      tokenProgram ? this.sdk.fetchSellState(mintKey, kp.publicKey, tokenProgram).catch(() => null) : null, this.tokenBalance(kp.publicKey.toBase58(), mint),
    ]);
    if (!held) throw new Error("This wallet holds none of this token");
    if (!st || !tokenProgram || st.bondingCurve.complete) return null;
    const tokens = pct >= 100 ? held : (held * BigInt(Math.round(pct * 100))) / 10_000n;
    const amount = new BN(tokens.toString());
    let quoteAmount: BN, ixs;
    try {
      quoteAmount = getSellSolAmountFromTokenAmount({ global, feeConfig: fees, mintSupply: st.bondingCurve.tokenTotalSupply, bondingCurve: st.bondingCurve, amount });
      ixs = await PUMP_SDK.sellV3Instructions({
        bondingCurve: st.bondingCurve, mint: mintKey, user: kp.publicKey, amount, quoteAmount,
        slippage: slippagePct, tokenProgram, quoteTokenProgram: st.quoteTokenProgram,
      });
    } catch (e: any) {
      log.warn(`web: pump.fun sell of ${mint} not built (${e.message}), using Jupiter`);
      return null;
    }
    return { raw: this.signFast(kp, ixs, tipSol), tokens, sol: +(Number(quoteAmount.toString()) / 1e9).toFixed(6) };
  }

  private signFast(kp: Keypair, ixs: TransactionInstruction[], tipSol: number): string {
    const msg = new TransactionMessage({
      payerKey: kp.publicKey, recentBlockhash: this.blockhash!.hash,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: FAST_CU }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: Math.floor((FAST_PRIORITY_LAMPORTS * 1e6) / FAST_CU) }),
        ...ixs,
        ...(tipSol > 0 ? [SystemProgram.transfer({
          fromPubkey: kp.publicKey, toPubkey: SENDER_TIP_ACCOUNTS[Math.floor(Math.random() * SENDER_TIP_ACCOUNTS.length)], lamports: Math.round(tipSol * 1e9),
        })] : []),
      ],
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    tx.sign([kp]);
    return Buffer.from(tx.serialize()).toString("base64");
  }

  private keypair(user: string): Keypair | null {
    const c = this.conf[user];
    return c ? Keypair.fromSecretKey(bs58.decode(c.key)) : null;
  }

  /** The trading wallet first, then the extra wallets of a multi-wallet buy. */
  private keypairs(user: string): Keypair[] {
    const c = this.conf[user];
    return c ? [c.key, ...(c.extraKeys ?? [])].map((k) => Keypair.fromSecretKey(bs58.decode(k))) : [];
  }

  /** Buy: `amount` is SOL to spend. Sell: `amount` is the percent of the wallet's tokens to sell. */
  async quote(user: string, side: "buy" | "sell", mint: string, amount: number, kpArg?: Keypair): Promise<Quote> {
    const c = this.conf[user];
    const kp = kpArg ?? this.keypair(user);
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

  /** Quotes again (prices move), then signs and sends; waits up to ~60 s for confirmation. One trade
   * per user (per extra wallet: `kpArg`) is being built and sent at a time; confirmations can overlap. */
  async trade(user: string, side: "buy" | "sell", mint: string, amount: number, kpArg?: Keypair): Promise<TradeResult> {
    const lock = kpArg ? `${user}:${kpArg.publicKey.toBase58()}` : user;
    if (this.busy.has(lock)) throw new Error("A trade is already running");
    this.busy.add(lock);
    const out: TradeResult = { ok: false, signature: null, error: null, side, mint, sol: null, tokens: null };
    const t0 = Date.now();
    const kp = kpArg ?? this.keypair(user);
    try {
      const c = this.conf[user];
      let raw: string | null = null, tokensOut = 0n;
      if (side === "buy" && c && kp && c.enabled !== false && amount > 0 && amount <= c.maxBuySol) {
        // the balance check runs alongside the build: no extra wait
        const lamports = BigInt(Math.round(amount * 1e9));
        const [fast, bal] = await Promise.all([this.fastBuy(kp, mint, lamports, c.slippagePct, c.senderTip ?? 0), this.rpc("getBalance", [kp.publicKey.toBase58(), { commitment: "processed" }])]);
        if (bal.value < (amount + (c.senderTip ?? 0)) * 1e9 + 5_000_000) throw new Error(`Not enough SOL: the wallet has ${(bal.value / 1e9).toFixed(3)} SOL (keep ~0.005 for fees)`);
        if (fast) (raw = fast.raw), (tokensOut = fast.tokens), (out.route = c.senderTip ? "pump.fun+sender" : "pump.fun"), (out.sol = amount);
      } else if (side === "sell" && c && kp && c.enabled !== false && amount > 0 && amount <= 100) {
        const fast = await this.fastSell(kp, mint, amount, c.slippagePct, c.senderTip ?? 0);
        if (fast) (raw = fast.raw), (tokensOut = fast.tokens), (out.route = c.senderTip ? "pump.fun+sender" : "pump.fun"), (out.sol = fast.sol);
      }
      if (raw && c?.senderTip) out.signature = await this.sendBoth(raw);
      else if (raw) out.signature = await this.rpc("sendTransaction", [raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]);
      else {
        out.route = "jupiter"; // sells, migrated tokens, and anything not on the pump.fun curve
        const q = await this.quote(user, side, mint, amount, kp ?? undefined);
        const res = await fetch(`${JUP}/swap`, {
          method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            quoteResponse: q.jup, userPublicKey: kp!.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, dynamicSlippage: false,
            prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: MAX_PRIORITY_LAMPORTS, priorityLevel: "veryHigh" } },
          }),
        });
        const j: any = await res.json().catch(() => ({}));
        if (!res.ok || !j.swapTransaction) throw new Error(`Could not build the swap${j.error ? ` (${j.error})` : ""}`);
        const tx = VersionedTransaction.deserialize(Buffer.from(j.swapTransaction, "base64"));
        tx.sign([kp!]);
        raw = Buffer.from(tx.serialize()).toString("base64");
        out.signature = await this.rpc("sendTransaction", [raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]);
        out.sol = +(Number(side === "buy" ? q.inAmount : q.outAmount) / 1e9).toFixed(6);
        tokensOut = BigInt(side === "buy" ? q.outAmount : q.inAmount);
      }
      out.sendMs = Date.now() - t0;
      this.busy.delete(lock); // sent: the next trade need not wait for this one to confirm
      await this.land(out.signature!, raw);
      out.ok = true;
      out.tokens = Number(tokensOut) / 1e6;
    } catch (e: any) {
      out.error = e.message;
    } finally {
      this.busy.delete(lock);
      this.finish(user, kp?.publicKey.toBase58() ?? null, out, t0);
      // sold out: close the token account, which gives back its rent (~0.002 SOL); a separate transaction,
      // so a balance that changed meanwhile cannot make the sell itself fail
      if (out.ok && side === "sell" && amount >= 100) void this.closeEmpty(user, [mint], kp ?? undefined).catch((e) => log.warn(`web: closing ${mint} account: ${e.message}`));
    }
    return out;
  }

  /**
   * Buys `solEach` SOL of a pump.fun curve token from the trading wallet and every extra wallet at once:
   * all transactions are built and signed first, then sent together. One result per wallet, in order.
   */
  async multiBuy(user: string, mint: string, solEach: number): Promise<(TradeResult & { wallet: string })[]> {
    const c = this.conf[user];
    const kps = this.keypairs(user);
    if (!c || !kps.length) throw new Error("Add your trading wallet's private key in Settings first");
    if (c.enabled === false) throw new Error("Trading is turned off (turn it on in Settings)");
    if (!(solEach > 0 && solEach <= c.maxBuySol)) throw new Error(`Each wallet buys above 0 and at most ${c.maxBuySol} SOL (your max per buy)`);
    if (this.busy.has(user)) throw new Error("A trade is already running");
    this.busy.add(user);
    const t0 = Date.now();
    const tip = c.senderTip ?? 0;
    const lamports = BigInt(Math.round(solEach * 1e9));
    const outs = kps.map((kp) => ({ wallet: kp.publicKey.toBase58(), ok: false, signature: null, error: null, side: "buy", mint, sol: null, tokens: null } as TradeResult & { wallet: string }));
    const built: ({ raw: string; tokens: bigint } | null)[] = kps.map(() => null);
    try {
      await Promise.all(kps.map(async (kp, i) => {
        const [fast, bal] = await Promise.all([
          this.fastBuy(kp, mint, lamports, c.slippagePct, tip).catch((e: Error) => e),
          this.rpc("getBalance", [kp.publicKey.toBase58(), { commitment: "processed" }]).catch(() => null),
        ]);
        if (fast instanceof Error) outs[i].error = fast.message;
        else if (!fast) outs[i].error = "Multi-wallet buys work only for tokens still on the pump.fun curve";
        else if (bal && bal.value < (solEach + tip) * 1e9 + 5_000_000) outs[i].error = `Not enough SOL: the wallet has ${(bal.value / 1e9).toFixed(3)} SOL (keep ~0.005 for fees)`;
        else built[i] = fast;
      }));
      // all at once, so they land in the same few blocks
      await Promise.all(kps.map(async (_, i) => {
        const b = built[i];
        if (!b) return;
        try {
          outs[i].signature = tip ? await this.sendBoth(b.raw) : await this.rpc("sendTransaction", [b.raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]);
          outs[i].route = tip ? "pump.fun+sender" : "pump.fun";
          outs[i].sol = solEach;
          outs[i].sendMs = Date.now() - t0;
        } catch (e: any) {
          outs[i].error = e.message;
          built[i] = null;
        }
      }));
    } finally {
      this.busy.delete(user);
    }
    await Promise.all(outs.map(async (out, i) => {
      const b = built[i];
      if (b && out.signature) {
        try {
          await this.land(out.signature, b.raw);
          out.ok = true;
          out.tokens = Number(b.tokens) / 1e6;
        } catch (e: any) {
          out.error = e.message;
        }
      }
      this.finish(user, out.wallet, out, t0);
    }));
    log.info(`web: ${user} multi-wallet buy ${mint}: ${outs.filter((o) => o.ok).length} of ${outs.length} wallets ok`);
    return outs;
  }

  /** Sells `pct` percent of a token from every wallet of the user (trading wallet and extra wallets) that holds it, all at once. */
  async multiSell(user: string, mint: string, pct: number): Promise<(TradeResult & { wallet: string })[]> {
    const kps = this.keypairs(user);
    if (!kps.length) throw new Error("Add your trading wallet's private key in Settings first");
    const held = await Promise.all(kps.map((kp) => this.tokenBalance(kp.publicKey.toBase58(), mint).catch(() => 0n)));
    const holders = kps.filter((_, i) => held[i] > 0n);
    if (!holders.length) throw new Error("None of your wallets hold this token");
    return Promise.all(holders.map(async (kp) => {
      const wallet = kp.publicKey.toBase58();
      // the trading wallet without kpArg, so it shares the user's one-trade-at-a-time lock
      const r = await this.trade(user, "sell", mint, pct, kp === kps[0] ? undefined : kp)
        .catch((e: Error): TradeResult => ({ ok: false, signature: null, error: e.message, side: "sell", mint, sol: null, tokens: null }));
      return { ...r, wallet };
    }));
  }

  /** Resends every 2 s until the transaction lands or its blockhash expires (~60 s); throws if it failed or never landed. */
  private async land(signature: string, raw: string): Promise<void> {
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2_000));
      const st = (await this.rpc("getSignatureStatuses", [[signature]]).catch(() => null))?.value?.[0];
      if (st?.err) throw new Error(failure(st.err));
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
      if (i % 2 === 1) await this.rpc("sendTransaction", [raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]).catch(() => null);
    }
    throw new Error("Not confirmed in 60 s: it may still land, check the link");
  }

  /** After a trade: costs, holdings and the trade log. */
  private finish(user: string, wallet: string | null, out: TradeResult, t0: number): void {
    if (out.ok && wallet) this.addCost(wallet, out);
    if (out.ok && wallet && out.side === "buy") this.onBought(user, wallet, out.mint, (out.tokens ?? 0) * 1e6);
    if (out.ok && wallet) this.onTraded(wallet);
    appendFileSync(TRADE_LOG, JSON.stringify({ t: Date.now(), user, wallet, ...out }) + "\n");
    log.info(`web: ${user} ${out.side} ${out.mint}${wallet ? ` (${wallet.slice(0, 4)})` : ""} via ${out.route ?? "-"}${out.sendMs != null ? ` sent in ${out.sendMs} ms` : ` stopped after ${Date.now() - t0} ms`} ${out.ok ? "ok" : `failed: ${out.error}`} ${out.signature ?? ""}`);
  }

  /**
   * Closes the wallet's empty token accounts (only those of `mints` when given): the rent each one holds
   * (~0.002 SOL) goes back to the wallet. Up to 20 per transaction; waits for each to confirm.
   */
  async closeEmpty(user: string, mints?: string[], kpArg?: Keypair): Promise<{ closed: number; sol: number; signatures: string[]; error: string | null }> {
    const kp = kpArg ?? this.keypair(user);
    if (!kp) throw new Error("Add your trading wallet's private key in Settings first");
    const owner = kp.publicKey.toBase58();
    const empty: { pubkey: PublicKey; program: PublicKey; lamports: number }[] = [];
    for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const r = await this.rpc("getTokenAccountsByOwner", [owner, { programId: program.toBase58() }, { encoding: "jsonParsed", commitment: "confirmed" }]);
      for (const a of r.value ?? []) {
        const info = a.account.data.parsed.info;
        if (info.tokenAmount.amount !== "0" || (mints && !mints.includes(info.mint))) continue;
        if (info.closeAuthority && info.closeAuthority !== owner) continue;
        // Token-2022 transfer fees still held in the account block closing it
        if ((info.extensions ?? []).some((x: any) => x.extension === "transferFeeAmount" && x.state?.withheldAmount > 0)) continue;
        empty.push({ pubkey: new PublicKey(a.pubkey), program, lamports: a.account.lamports });
      }
    }
    const out = { closed: 0, sol: 0, signatures: [] as string[], error: null as string | null };
    for (let i = 0; i < empty.length; i += 20) {
      const part = empty.slice(i, i + 20);
      const { blockhash } = await this.conn.getLatestBlockhash("confirmed");
      const msg = new TransactionMessage({
        payerKey: kp.publicKey, recentBlockhash: blockhash,
        instructions: part.map((a) => createCloseAccountInstruction(a.pubkey, kp.publicKey, kp.publicKey, [], a.program)),
      }).compileToV0Message();
      const tx = new VersionedTransaction(msg);
      tx.sign([kp]);
      const raw = Buffer.from(tx.serialize()).toString("base64");
      const sig: string = await this.rpc("sendTransaction", [raw, { encoding: "base64", maxRetries: 0 }]);
      out.signatures.push(sig);
      let ok = false;
      for (let k = 0; k < 30 && !ok; k++) {
        await new Promise((r) => setTimeout(r, 2_000));
        const st = (await this.rpc("getSignatureStatuses", [[sig]]).catch(() => null))?.value?.[0];
        if (st?.err) { out.error = `Failed on chain: ${JSON.stringify(st.err).slice(0, 120)}`; break; }
        ok = st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized";
        if (!ok && k % 2 === 1) await this.rpc("sendTransaction", [raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]).catch(() => null);
      }
      if (!ok) { out.error ??= "Not confirmed in 60 s: it may still land, check the link"; break; }
      out.closed += part.length;
      out.sol += part.reduce((a, x) => a + x.lamports, 0) / 1e9;
    }
    log.info(`web: ${user} closed ${out.closed} of ${empty.length} empty token accounts, +${out.sol.toFixed(4)} SOL${out.error ? `, ${out.error}` : ""}`);
    return out;
  }

  /** Sends to Helius Sender and our RPC at once; the first to accept it gives the signature. */
  private sendBoth(raw: string): Promise<string> {
    const params = [raw, { encoding: "base64", skipPreflight: true, maxRetries: 0 }];
    const sender = fetch(SENDER_URL, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(5_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params }),
    }).then(async (r) => {
      const j: any = await r.json();
      if (!j.result) throw new Error(`Sender: ${j.error?.message ?? r.status}`);
      return j.result as string;
    });
    sender.catch((e) => log.warn(`web: ${e.message}`));
    return Promise.any([sender, this.rpc("sendTransaction", params)]).catch((e: AggregateError) => {
      throw e.errors?.[1] ?? e;
    });
  }

  private async tokenBalance(owner: string, mint: string): Promise<bigint> {
    const r = await this.rpc("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    return (r.value ?? []).reduce((a: bigint, acc: any) => a + BigInt(acc.account.data.parsed.info.tokenAmount.amount), 0n);
  }

  private async rpc(method: string, params: unknown[]): Promise<any> {
    // the site's chain sync shares this RPC key and can use up its rate limit: a trade waits briefly and tries again
    let res: Response | null = null;
    for (const wait of [0, 200, 400, 800]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      res = await fetch(this.httpUrl, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (res.status !== 429) break;
    }
    if (res!.status === 429) throw new Error("The RPC is rate-limiting requests right now (too many requests); try again in a moment");
    const j: any = await res!.json().catch(() => {
      throw new Error(`RPC answered ${res!.status} without data`);
    });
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

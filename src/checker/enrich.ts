// Extra data for token reports from outside our own trade stream, cached briefly:
//   DexScreener  creation time, price change, volume and transaction counts (works on the curve too)
//   the chain    the creator (from the bonding curve account) and its current token balance
//   metadata     social links (Twitter / Telegram / website)
// Every lookup may fail (rate limits, timeouts); callers treat a null as "unknown".
import { BorshCoder } from "@coral-xyz/anchor";
import { bondingCurvePda, pumpIdl } from "@pump-fun/pump-sdk";
import { PublicKey } from "@solana/web3.js";
import { fetchTokenMetadata } from "../metadata";

const SUPPLY_TOKENS = 1e9;
const coder = new BorshCoder(pumpIdl as any);

export interface DexInfo {
  createdAt: number | null; // ms
  mcapUsd: number | null;
  change: { m5?: number; h1?: number; h6?: number; h24?: number }; // %
  volUsd: { h1?: number; h6?: number; h24?: number };
  txns24: { buys: number; sells: number } | null;
  migrated: boolean; // has a PumpSwap pool
}

export interface ChainInfo {
  creator: string | null;
  creatorHoldPct: number | null; // creator wallet's current balance, % of supply
}

export interface Socials {
  twitter: string;
  telegram: string;
  website: string;
}

class Cache<T> {
  private m = new Map<string, { at: number; v: Promise<T | null> }>();
  constructor(private ttlMs: number) {}
  get(key: string, load: () => Promise<T | null>): Promise<T | null> {
    const hit = this.m.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.v;
    const v = load().catch(() => null);
    this.m.set(key, { at: Date.now(), v });
    if (this.m.size > 5_000) this.m.delete(this.m.keys().next().value!);
    return v;
  }
}

export class Enricher {
  private dexCache = new Cache<DexInfo>(60_000);
  private chainCache = new Cache<ChainInfo>(60_000);
  private socialCache = new Cache<Socials>(3600_000);

  constructor(private httpUrl: string) {}

  dex(mint: string): Promise<DexInfo | null> {
    return this.dexCache.get(mint, async () => {
      const res = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, { signal: AbortSignal.timeout(6_000) });
      const pairs: any[] = await res.json();
      if (!Array.isArray(pairs) || !pairs.length) return null;
      // the pump.fun curve or its PumpSwap pool; else the most liquid pair
      const p = pairs.find((x) => x.dexId === "pumpswap") ?? pairs.find((x) => x.dexId === "pumpfun") ?? pairs[0];
      const created = Math.min(...pairs.map((x) => x.pairCreatedAt).filter((x) => x > 0));
      return {
        createdAt: Number.isFinite(created) ? created : null,
        mcapUsd: p.marketCap ?? p.fdv ?? null,
        change: p.priceChange ?? {},
        volUsd: p.volume ?? {},
        txns24: p.txns?.h24 ?? null,
        migrated: pairs.some((x) => x.dexId === "pumpswap"),
      };
    });
  }

  chain(mint: string): Promise<ChainInfo | null> {
    return this.chainCache.get(mint, async () => {
      const acc = await this.rpc("getAccountInfo", [bondingCurvePda(new PublicKey(mint)).toBase58(), { encoding: "base64" }]);
      const data = acc?.value?.data?.[0];
      if (!data) return null;
      const curve: any = coder.accounts.decode("BondingCurve", Buffer.from(data, "base64"));
      const creator: string = curve.creator.toBase58();
      let creatorHoldPct: number | null = null;
      const toks = await this.rpc("getTokenAccountsByOwner", [creator, { mint }, { encoding: "jsonParsed" }]).catch(() => null);
      if (toks?.value) {
        const ui = toks.value.reduce((a: number, x: any) => a + Number(x.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
        creatorHoldPct = (ui / SUPPLY_TOKENS) * 100;
      }
      return { creator, creatorHoldPct };
    });
  }

  socials(mint: string, known?: { name: string; symbol: string; uri: string }): Promise<Socials | null> {
    return this.socialCache.get(mint, async () => {
      const m = await fetchTokenMetadata(this.httpUrl, mint, known?.uri ? known : undefined);
      return m ? { twitter: m.twitter, telegram: m.telegram, website: m.website } : null;
    });
  }

  /** SOL balance of each wallet (100 per request); wallets that fail are left out. */
  async solBalances(wallets: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (let i = 0; i < wallets.length; i += 100) {
      const batch = wallets.slice(i, i + 100);
      const res = await this.rpc("getMultipleAccounts", [batch, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]).catch(() => null);
      res?.value?.forEach((a: any, j: number) => out.set(batch[j], a ? a.lamports / 1e9 : 0));
    }
    return out;
  }

  private async rpc(method: string, params: unknown[]): Promise<any> {
    const res = await fetch(this.httpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(6_000),
    });
    const j: any = await res.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  }
}

/** Resolve within `ms` or give null, so one slow source never holds up a report. */
export const within = <T>(p: Promise<T | null>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

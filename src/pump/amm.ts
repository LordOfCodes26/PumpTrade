// PumpSwap (pump.fun's AMM, where tokens trade after migrating off the bonding curve).
// Trades are normalized into the bonding-curve TradeEvent shape: a pool prices like the curve,
// constant product over (quote + virtual quote) and base reserves, so the curve math,
// market cap and exits all apply unchanged.
import { BorshCoder, EventParser } from "@coral-xyz/anchor";
import { canonicalPumpPoolPda } from "@pump-fun/pump-sdk";
import { PUMP_AMM_PROGRAM_ID, pumpAmmJson } from "@pump-fun/pump-swap-sdk";
import { PublicKey } from "@solana/web3.js";
import type { TradeEvent } from "./events";

export const AMM_PROGRAM_ID = PUMP_AMM_PROGRAM_ID.toBase58();
const WSOL = "So11111111111111111111111111111111111111112";

const coder = new BorshCoder(pumpAmmJson as any);
const parser = new EventParser(PUMP_AMM_PROGRAM_ID, coder);
const str = (v: any): string => (v?.toBase58 ? v.toBase58() : String(v));
const big = (v: any): bigint => BigInt(v?.toString() ?? 0);

export interface AmmTrade {
  pool: string;
  user: string;
  isBuy: boolean;
  baseAmount: bigint; // tokens
  quoteAmount: bigint; // lamports (for SOL pools)
  baseReserves: bigint;
  quoteReserves: bigint; // real + virtual
  feeBps: number;
}

export interface AmmPoolCreated {
  pool: string;
  baseMint: string;
  quoteMint: string;
}

export function ammEventsFromLogs(logs: string[]): (AmmTrade | AmmPoolCreated)[] {
  const out: (AmmTrade | AmmPoolCreated)[] = [];
  try {
    for (const { name, data: d } of parser.parseLogs(logs) as Iterable<{ name: string; data: any }>) {
      if (name === "BuyEvent" || name === "SellEvent") {
        const isBuy = name === "BuyEvent";
        out.push({
          pool: str(d.pool),
          user: str(d.user),
          isBuy,
          baseAmount: big(isBuy ? d.base_amount_out : d.base_amount_in),
          quoteAmount: big(isBuy ? d.quote_amount_in : d.quote_amount_out),
          baseReserves: big(d.pool_base_token_reserves),
          quoteReserves: big(d.pool_quote_token_reserves) + big(d.virtual_quote_reserves),
          feeBps: Number(big(d.lp_fee_basis_points) + big(d.protocol_fee_basis_points) + big(d.coin_creator_fee_basis_points)),
        });
      } else if (name === "CreatePoolEvent") {
        out.push({ pool: str(d.pool), baseMint: str(d.base_mint), quoteMint: str(d.quote_mint) });
      }
    }
  } catch {
    // unexpected logs: skip
  }
  return out;
}

export const isPoolCreated = (e: AmmTrade | AmmPoolCreated): e is AmmPoolCreated => "baseMint" in e;

/** Pool a SOL-quoted pump.fun token migrates into. */
export function poolForMint(mint: string): string {
  return canonicalPumpPoolPda(new PublicKey(mint)).toBase58();
}

/** Read a pool account to learn its mints (for pools we did not see created). */
export async function fetchPoolMints(httpUrl: string, pool: string): Promise<AmmPoolCreated | null> {
  try {
    const res = await fetch(httpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [pool, { encoding: "base64" }] }),
    });
    const body: any = await res.json();
    const data = body.result?.value?.data?.[0];
    if (!data) return null;
    const acc: any = coder.accounts.decode("Pool", Buffer.from(data, "base64"));
    return { pool, baseMint: str(acc.base_mint), quoteMint: str(acc.quote_mint) };
  } catch {
    return null;
  }
}

/** A pool trade in the curve TradeEvent shape (sol fields = quote side). */
export function toTradeEvent(t: AmmTrade, mint: string, quoteMint: string): TradeEvent {
  return {
    mint,
    user: t.user,
    isBuy: t.isBuy,
    solAmount: t.quoteAmount,
    tokenAmount: t.baseAmount,
    virtualSolReserves: t.quoteReserves,
    virtualTokenReserves: t.baseReserves,
    realTokenReserves: 0n, // curve is complete
    feeBps: t.feeBps,
    solQuoted: quoteMint === WSOL,
    mayhem: false,
  };
}

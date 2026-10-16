// Decode pump.fun events from transaction logs using the IDL shipped in the official SDK.
// The Anchor coder returns snake_case fields and BN values; we normalize to bigint.
import { BorshCoder, EventParser } from "@coral-xyz/anchor";
import { PUMP_PROGRAM_ID, pumpIdl } from "@pump-fun/pump-sdk";

// SOL-quoted curves report the default pubkey as quote mint. Others are quoted in
// another token (stablecoin, pump coin...) and their sol_* fields are zero.
const SOL_QUOTE = "11111111111111111111111111111111";

export interface CreateEvent {
  name: string;
  symbol: string;
  uri: string;
  mint: string;
  user: string;
  creator: string;
  solQuoted: boolean;
  mayhem: boolean; // pump.fun's automated trader also trades it; curve does not behave normally
}

export interface TradeEvent {
  mint: string;
  user: string;
  isBuy: boolean;
  solAmount: bigint;
  tokenAmount: bigint;
  virtualSolReserves: bigint;
  virtualTokenReserves: bigint;
  realTokenReserves: bigint;
  feeBps: number; // protocol + creator + cashback fee charged on this trade
  solQuoted: boolean;
  mayhem: boolean;
}

export interface CompleteEvent {
  mint: string;
}

export type PumpEvent =
  | { kind: "create"; data: CreateEvent }
  | { kind: "trade"; data: TradeEvent }
  | { kind: "complete"; data: CompleteEvent };

const parser = new EventParser(PUMP_PROGRAM_ID, new BorshCoder(pumpIdl as any));

const str = (v: any): string => (v?.toBase58 ? v.toBase58() : String(v));
const big = (v: any): bigint => BigInt(v?.toString() ?? 0);

export function eventsFromLogs(logs: string[]): PumpEvent[] {
  const out: PumpEvent[] = [];
  try {
    for (const { name, data: d } of parser.parseLogs(logs) as Iterable<{ name: string; data: any }>) {
      if (name === "CreateEvent") {
        out.push({
          kind: "create",
          data: {
            name: d.name,
            symbol: d.symbol,
            uri: d.uri,
            mint: str(d.mint),
            user: str(d.user),
            creator: str(d.creator),
            solQuoted: str(d.quote_mint) === SOL_QUOTE,
            mayhem: Boolean(d.is_mayhem_mode),
          },
        });
      } else if (name === "TradeEvent") {
        out.push({
          kind: "trade",
          data: {
            mint: str(d.mint),
            user: str(d.user),
            isBuy: Boolean(d.is_buy),
            solAmount: big(d.sol_amount),
            tokenAmount: big(d.token_amount),
            virtualSolReserves: big(d.virtual_sol_reserves),
            virtualTokenReserves: big(d.virtual_token_reserves),
            realTokenReserves: big(d.real_token_reserves),
            feeBps: Number(big(d.fee_basis_points) + big(d.creator_fee_basis_points) + big(d.cashback_fee_basis_points)),
            solQuoted: str(d.quote_mint) === SOL_QUOTE,
            mayhem: Boolean(d.mayhem_mode),
          },
        });
      } else if (name === "CompleteEvent") {
        out.push({ kind: "complete", data: { mint: str(d.mint) } });
      }
    }
  } catch {
    // Truncated or unexpected logs: skip the transaction.
  }
  return out;
}

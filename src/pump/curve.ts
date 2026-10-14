// Bonding curve math: constant product over virtual reserves (bigint, base units).
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const TOKEN_DECIMALS = 6;
export const INITIAL_REAL_TOKEN_RESERVES = 793_100_000n * 10n ** BigInt(TOKEN_DECIMALS);

/** Token base units received for `solIn` lamports (fee taken from input). */
export function tokensOutForSol(solIn: bigint, vSol: bigint, vToken: bigint, feeBps: number): bigint {
  const net = (solIn * BigInt(10_000 - feeBps)) / 10_000n;
  return vToken - (vSol * vToken) / (vSol + net);
}

/** Lamports received for selling `tokenIn` base units (fee taken from output). */
export function solOutForTokens(tokenIn: bigint, vSol: bigint, vToken: bigint, feeBps: number): bigint {
  const gross = vSol - (vSol * vToken) / (vToken + tokenIn);
  return (gross * BigInt(10_000 - feeBps)) / 10_000n;
}

/** Spot price in SOL per whole token. */
export function priceSol(vSol: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  return Number(vSol) / Number(LAMPORTS_PER_SOL) / (Number(vToken) / 10 ** TOKEN_DECIMALS);
}

/** 0 at launch, 1 when the curve is full and the token graduates. */
export function curveProgress(realTokenReserves: bigint): number {
  return 1 - Number(realTokenReserves) / Number(INITIAL_REAL_TOKEN_RESERVES);
}

export const toSol = (lamports: bigint): number => Number(lamports) / Number(LAMPORTS_PER_SOL);
export const toLamports = (sol: number): bigint => BigInt(Math.round(sol * Number(LAMPORTS_PER_SOL)));

/** Market cap in SOL (spot price x 1B token supply). A fresh curve starts at ~28 SOL. */
export function mcapSol(vSol: bigint, vToken: bigint): number {
  return priceSol(vSol, vToken) * 1_000_000_000;
}

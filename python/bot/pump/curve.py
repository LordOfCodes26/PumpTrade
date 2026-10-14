"""Bonding curve math: constant product over virtual reserves."""

from .constants import (
    INITIAL_REAL_TOKEN_RESERVES,
    INITIAL_VIRTUAL_SOL_RESERVES,
    LAMPORTS_PER_SOL,
    TOKEN_DECIMALS,
)


def tokens_out_for_sol(sol_in: int, v_sol: int, v_token: int, fee_bps: int) -> int:
    """Base units of token received for `sol_in` lamports (fee taken from input)."""
    net = sol_in * (10_000 - fee_bps) // 10_000
    return v_token - (v_sol * v_token) // (v_sol + net)


def sol_out_for_tokens(token_in: int, v_sol: int, v_token: int, fee_bps: int) -> int:
    """Lamports received for selling `token_in` base units (fee taken from output)."""
    gross = v_sol - (v_sol * v_token) // (v_token + token_in)
    return gross * (10_000 - fee_bps) // 10_000


def price_sol(v_sol: int, v_token: int) -> float:
    """Spot price in SOL per whole token."""
    return (v_sol / LAMPORTS_PER_SOL) / (v_token / 10**TOKEN_DECIMALS)


def curve_progress(real_token_reserves: int) -> float:
    """0.0 at launch, 1.0 when the curve is full and the token graduates."""
    return 1 - real_token_reserves / INITIAL_REAL_TOKEN_RESERVES


def is_standard_curve(v_sol: int, real_token_reserves: int) -> bool:
    """True for a regular SOL-quoted curve. Some newer pump.fun curves (non-SOL quote,
    custom supply) report reserves this math does not model, so we skip them."""
    return v_sol >= INITIAL_VIRTUAL_SOL_RESERVES and real_token_reserves <= INITIAL_REAL_TOKEN_RESERVES

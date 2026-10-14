import os
from dataclasses import dataclass

from dotenv import load_dotenv


def _f(name: str, default: float) -> float:
    return float(os.getenv(name, default))


def _i(name: str, default: int) -> int:
    return int(os.getenv(name, default))


@dataclass(frozen=True)
class Config:
    rpc_ws_url: str
    mode: str
    paper_start_balance_sol: float

    watch_window_sec: float
    min_token_age_sec: float
    min_buys: int
    min_unique_buyers: int
    min_net_sol_inflow: float
    max_curve_progress: float
    max_dev_buy_sol: float

    buy_size_sol: float
    max_open_positions: int
    daily_loss_limit_sol: float

    take_profit_pct: float
    stop_loss_pct: float
    max_hold_sec: float

    fee_bps: int
    paper_slippage_bps: int


def load_config() -> Config:
    load_dotenv()
    cfg = Config(
        rpc_ws_url=os.getenv("RPC_WS_URL", "wss://api.mainnet-beta.solana.com"),
        mode=os.getenv("MODE", "paper").lower(),
        paper_start_balance_sol=_f("PAPER_START_BALANCE_SOL", 5),
        watch_window_sec=_f("WATCH_WINDOW_SEC", 60),
        min_token_age_sec=_f("MIN_TOKEN_AGE_SEC", 5),
        min_buys=_i("MIN_BUYS", 8),
        min_unique_buyers=_i("MIN_UNIQUE_BUYERS", 6),
        min_net_sol_inflow=_f("MIN_NET_SOL_INFLOW", 2.0),
        max_curve_progress=_f("MAX_CURVE_PROGRESS", 0.40),
        max_dev_buy_sol=_f("MAX_DEV_BUY_SOL", 3.0),
        buy_size_sol=_f("BUY_SIZE_SOL", 0.1),
        max_open_positions=_i("MAX_OPEN_POSITIONS", 3),
        daily_loss_limit_sol=_f("DAILY_LOSS_LIMIT_SOL", 1.0),
        take_profit_pct=_f("TAKE_PROFIT_PCT", 50),
        stop_loss_pct=_f("STOP_LOSS_PCT", 25),
        max_hold_sec=_f("MAX_HOLD_SEC", 300),
        fee_bps=_i("FEE_BPS", 125),
        paper_slippage_bps=_i("PAPER_SLIPPAGE_BPS", 200),
    )
    if cfg.mode != "paper":
        raise SystemExit("Only MODE=paper is implemented so far.")
    return cfg

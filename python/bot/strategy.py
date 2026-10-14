"""Entry signal: watch each new token during its first seconds and enter on early momentum."""

import time
from dataclasses import dataclass, field

from .config import Config
from .pump.constants import LAMPORTS_PER_SOL
from .pump.curve import curve_progress, is_standard_curve
from .pump.events import CreateEvent, TradeEvent


@dataclass
class TokenWatch:
    create: CreateEvent
    create_sig: str
    created_at: float = field(default_factory=time.monotonic)
    dev_buy_sol: float = 0.0
    buys: int = 0
    buyers: set[str] = field(default_factory=set)
    net_inflow_sol: float = 0.0
    last_trade: TradeEvent | None = None
    decided: bool = False  # entered or rejected; never re-evaluate

    def age(self) -> float:
        return time.monotonic() - self.created_at

    def on_trade(self, sig: str, t: TradeEvent) -> None:
        sol = t.sol_amount / LAMPORTS_PER_SOL
        if sig == self.create_sig and t.user == self.create.user:
            self.dev_buy_sol += sol  # creator's own buy bundled into the launch tx
        elif t.is_buy:
            self.buys += 1
            self.buyers.add(t.user)
        self.net_inflow_sol += sol if t.is_buy else -sol
        self.last_trade = t


class Strategy:
    def __init__(self, cfg: Config):
        self.cfg = cfg

    def expired(self, w: TokenWatch) -> bool:
        return w.age() > self.cfg.watch_window_sec

    def should_enter(self, w: TokenWatch) -> tuple[bool, str]:
        c = self.cfg
        if w.decided or w.last_trade is None:
            return False, ""
        t = w.last_trade
        if not is_standard_curve(t.virtual_sol_reserves, t.real_token_reserves):
            return False, "non-standard curve"
        if w.dev_buy_sol > c.max_dev_buy_sol:
            return False, f"dev bought {w.dev_buy_sol:.2f} SOL"
        if curve_progress(t.real_token_reserves) > c.max_curve_progress:
            return False, "curve too far along"
        if w.age() < c.min_token_age_sec:
            return False, ""  # too early to tell; keep watching
        if (
            w.buys >= c.min_buys
            and len(w.buyers) >= c.min_unique_buyers
            and w.net_inflow_sol >= c.min_net_sol_inflow
        ):
            return True, (
                f"{w.buys} buys / {len(w.buyers)} buyers / "
                f"{w.net_inflow_sol:+.2f} SOL in {w.age():.0f}s"
            )
        return False, ""

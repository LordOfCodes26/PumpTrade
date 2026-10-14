from datetime import date

from .config import Config


class RiskManager:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self._day = date.today()
        self.realized_today = 0.0

    def record_pnl(self, pnl_sol: float) -> None:
        self._roll_day()
        self.realized_today += pnl_sol

    def can_open(self, open_positions: int, balance_sol: float) -> tuple[bool, str]:
        self._roll_day()
        if self.realized_today <= -self.cfg.daily_loss_limit_sol:
            return False, "daily loss limit hit"
        if open_positions >= self.cfg.max_open_positions:
            return False, "max open positions"
        if balance_sol < self.cfg.buy_size_sol:
            return False, "insufficient balance"
        return True, ""

    def _roll_day(self) -> None:
        if date.today() != self._day:
            self._day = date.today()
            self.realized_today = 0.0

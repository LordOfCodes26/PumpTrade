"""Open positions, exit rules and a CSV trade log."""

import csv
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from .config import Config
from .pump.events import TradeEvent

TRADE_LOG = Path("data/trades.csv")


@dataclass
class Position:
    mint: str
    symbol: str
    tokens: int
    cost_sol: float
    state: TradeEvent  # latest curve state seen for this mint
    reason: str
    opened_at: float = field(default_factory=time.monotonic)

    def hold_sec(self) -> float:
        return time.monotonic() - self.opened_at


class Tracker:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.positions: dict[str, Position] = {}
        self.closed = 0
        self.wins = 0
        self.realized_sol = 0.0
        TRADE_LOG.parent.mkdir(exist_ok=True)
        if not TRADE_LOG.exists():
            with TRADE_LOG.open("w", newline="") as f:
                csv.writer(f).writerow([
                    "closed_at", "mint", "symbol", "cost_sol", "proceeds_sol",
                    "pnl_sol", "pnl_pct", "hold_sec", "entry_reason", "exit_reason",
                ])

    def exit_reason(self, pos: Position, value_sol: float, graduated: bool) -> str | None:
        pnl_pct = (value_sol / pos.cost_sol - 1) * 100
        if graduated:
            return "graduated"
        if pnl_pct >= self.cfg.take_profit_pct:
            return f"take profit {pnl_pct:+.0f}%"
        if pnl_pct <= -self.cfg.stop_loss_pct:
            return f"stop loss {pnl_pct:+.0f}%"
        if pos.hold_sec() >= self.cfg.max_hold_sec:
            return f"max hold {pnl_pct:+.0f}%"
        return None

    def close(self, pos: Position, proceeds_sol: float, reason: str) -> float:
        del self.positions[pos.mint]
        pnl = proceeds_sol - pos.cost_sol
        self.closed += 1
        self.wins += pnl > 0
        self.realized_sol += pnl
        with TRADE_LOG.open("a", newline="") as f:
            csv.writer(f).writerow([
                datetime.now(timezone.utc).isoformat(timespec="seconds"), pos.mint, pos.symbol,
                f"{pos.cost_sol:.4f}", f"{proceeds_sol:.4f}", f"{pnl:.4f}",
                f"{(proceeds_sol / pos.cost_sol - 1) * 100:.1f}", f"{pos.hold_sec():.0f}",
                pos.reason, reason,
            ])
        return pnl

    def summary(self) -> str:
        wr = f"{self.wins / self.closed * 100:.0f}%" if self.closed else "-"
        return (
            f"closed={self.closed} win_rate={wr} realized={self.realized_sol:+.4f} SOL "
            f"open={len(self.positions)}"
        )

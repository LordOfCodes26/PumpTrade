"""Order execution. Only paper (simulated) fills for now."""

from .config import Config
from .pump.constants import LAMPORTS_PER_SOL
from .pump.curve import sol_out_for_tokens, tokens_out_for_sol
from .pump.events import TradeEvent


class PaperExecutor:
    """Fills against the latest observed curve reserves, minus fees and a slippage penalty."""

    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.balance_sol = cfg.paper_start_balance_sol

    def _haircut(self, amount: int) -> int:
        return amount * (10_000 - self.cfg.paper_slippage_bps) // 10_000

    def buy(self, state: TradeEvent, sol: float) -> int:
        lamports = int(sol * LAMPORTS_PER_SOL)
        tokens = tokens_out_for_sol(
            lamports, state.virtual_sol_reserves, state.virtual_token_reserves, self.cfg.fee_bps
        )
        self.balance_sol -= sol
        return self._haircut(tokens)

    def quote_sell(self, state: TradeEvent, tokens: int) -> float:
        lamports = sol_out_for_tokens(
            tokens, state.virtual_sol_reserves, state.virtual_token_reserves, self.cfg.fee_bps
        )
        return self._haircut(lamports) / LAMPORTS_PER_SOL

    def sell(self, state: TradeEvent, tokens: int) -> float:
        sol = self.quote_sell(state, tokens)
        self.balance_sol += sol
        return sol

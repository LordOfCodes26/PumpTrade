"""PumpBot entry point.

    python main.py           # paper-trade on live pump.fun data
    python main.py --watch   # just print live launches / trades / graduations
"""

import argparse
import asyncio
import logging

from bot.config import Config, load_config
from bot.executor import PaperExecutor
from bot.listener import stream_events
from bot.pump.constants import LAMPORTS_PER_SOL
from bot.pump.curve import curve_progress, is_standard_curve, price_sol
from bot.pump.events import CompleteEvent, CreateEvent, TradeEvent
from bot.risk import RiskManager
from bot.strategy import Strategy, TokenWatch
from bot.tracker import Position, Tracker

log = logging.getLogger("pumpbot")


class Bot:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.strategy = Strategy(cfg)
        self.risk = RiskManager(cfg)
        self.executor = PaperExecutor(cfg)
        self.tracker = Tracker(cfg)
        self.watching: dict[str, TokenWatch] = {}

    def on_create(self, sig: str, ev: CreateEvent) -> None:
        self.watching[ev.mint] = TokenWatch(create=ev, create_sig=sig)

    def on_trade(self, sig: str, t: TradeEvent) -> None:
        pos = self.tracker.positions.get(t.mint)
        if pos:
            pos.state = t
            self.check_exit(pos)
            return
        w = self.watching.get(t.mint)
        if w is None:
            return
        w.on_trade(sig, t)
        enter, reason = self.strategy.should_enter(w)
        if not reason:
            return
        w.decided = True
        if not enter:
            log.debug("skip %s: %s", w.create.symbol, reason)
            return
        ok, why = self.risk.can_open(len(self.tracker.positions), self.executor.balance_sol)
        if not ok:
            log.info("signal on %s but blocked: %s", w.create.symbol, why)
            return
        tokens = self.executor.buy(t, self.cfg.buy_size_sol)
        self.tracker.positions[t.mint] = Position(
            mint=t.mint, symbol=w.create.symbol, tokens=tokens,
            cost_sol=self.cfg.buy_size_sol, state=t, reason=reason,
        )
        log.info(
            "BUY  %-10s %.3f SOL @ %.3e  (%s)  %s",
            w.create.symbol, self.cfg.buy_size_sol,
            price_sol(t.virtual_sol_reserves, t.virtual_token_reserves), reason, t.mint,
        )

    def on_complete(self, ev: CompleteEvent) -> None:
        self.watching.pop(ev.mint, None)
        pos = self.tracker.positions.get(ev.mint)
        if pos:
            self.check_exit(pos, graduated=True)

    def check_exit(self, pos: Position, graduated: bool = False) -> None:
        value = self.executor.quote_sell(pos.state, pos.tokens)
        reason = self.tracker.exit_reason(pos, value, graduated)
        if reason is None:
            return
        proceeds = self.executor.sell(pos.state, pos.tokens)
        pnl = self.tracker.close(pos, proceeds, reason)
        self.risk.record_pnl(pnl)
        log.info(
            "SELL %-10s %+.4f SOL  (%s)  balance=%.4f SOL",
            pos.symbol, pnl, reason, self.executor.balance_sol,
        )

    async def housekeeping(self) -> None:
        tick = 0
        while True:
            await asyncio.sleep(5)
            for mint, w in list(self.watching.items()):
                if self.strategy.expired(w):
                    del self.watching[mint]
            for pos in list(self.tracker.positions.values()):
                self.check_exit(pos)  # time-based exits when a token goes quiet
            tick += 1
            if tick % 12 == 0:
                log.info(
                    "[stats] %s balance=%.4f SOL watching=%d",
                    self.tracker.summary(), self.executor.balance_sol, len(self.watching),
                )

    async def run(self) -> None:
        log.info("paper trading with %.2f SOL", self.executor.balance_sol)
        hk = asyncio.create_task(self.housekeeping())
        try:
            async for sig, ev in stream_events(self.cfg.rpc_ws_url):
                if isinstance(ev, CreateEvent):
                    self.on_create(sig, ev)
                elif isinstance(ev, TradeEvent):
                    self.on_trade(sig, ev)
                elif isinstance(ev, CompleteEvent):
                    self.on_complete(ev)
        finally:
            hk.cancel()
            log.info("[final] %s", self.tracker.summary())


async def watch(cfg: Config) -> None:
    async for sig, ev in stream_events(cfg.rpc_ws_url):
        if isinstance(ev, CreateEvent):
            log.info("NEW   %-10s %-30.30s %s", ev.symbol, ev.name, ev.mint)
        elif isinstance(ev, TradeEvent):
            if not is_standard_curve(ev.virtual_sol_reserves, ev.real_token_reserves):
                continue
            log.info(
                "%s %8.3f SOL  mint=%s  price=%.3e  curve=%4.1f%%",
                "BUY  " if ev.is_buy else "SELL ", ev.sol_amount / LAMPORTS_PER_SOL, ev.mint,
                price_sol(ev.virtual_sol_reserves, ev.virtual_token_reserves),
                curve_progress(ev.real_token_reserves) * 100,
            )
        elif isinstance(ev, CompleteEvent):
            log.info("GRADUATED %s", ev.mint)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--watch", action="store_true", help="print live events only")
    p.add_argument("-v", "--verbose", action="store_true")
    args = p.parse_args()
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)-5s %(message)s",
        datefmt="%H:%M:%S",
    )
    logging.getLogger("websockets").setLevel(logging.WARNING)
    cfg = load_config()
    try:
        asyncio.run(watch(cfg) if args.watch else Bot(cfg).run())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

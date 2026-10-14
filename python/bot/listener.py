"""Stream pump.fun events over a Solana JSON-RPC WebSocket (logsSubscribe)."""

import asyncio
import json
import logging
from collections.abc import AsyncIterator

import websockets

from .pump.constants import PUMP_PROGRAM_ID
from .pump.events import Event, events_from_logs

log = logging.getLogger(__name__)


async def stream_events(ws_url: str) -> AsyncIterator[tuple[str, Event]]:
    """Yield (signature, event) forever, reconnecting with backoff on errors."""
    backoff = 1
    while True:
        try:
            async with websockets.connect(ws_url, ping_interval=20, max_size=None) as ws:
                await ws.send(json.dumps({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "logsSubscribe",
                    "params": [{"mentions": [PUMP_PROGRAM_ID]}, {"commitment": "processed"}],
                }))
                log.info("subscribed to pump.fun logs via %s", ws_url)
                backoff = 1
                async for raw in ws:
                    msg = json.loads(raw)
                    if msg.get("method") != "logsNotification":
                        continue
                    value = msg["params"]["result"]["value"]
                    if value.get("err") is not None:
                        continue  # failed tx: no state change
                    for ev in events_from_logs(value.get("logs") or []):
                        yield value["signature"], ev
        except (websockets.WebSocketException, OSError) as e:
            log.warning("websocket error: %s; reconnecting in %ss", e, backoff)
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30)

"""Decode pump.fun Anchor events from transaction logs.

Anchor emits events as `Program data: <base64>` log lines, where the payload is
an 8-byte discriminator (sha256("event:<Name>")[:8]) followed by Borsh fields.
pump.fun has appended fields to its events over time, so we decode the leading
fields we rely on and ignore any trailing bytes.
"""

import base64
import hashlib
import struct
from dataclasses import dataclass

from solders.pubkey import Pubkey


def _disc(name: str) -> bytes:
    return hashlib.sha256(f"event:{name}".encode()).digest()[:8]


CREATE_DISC = _disc("CreateEvent")
TRADE_DISC = _disc("TradeEvent")
COMPLETE_DISC = _disc("CompleteEvent")


class _Reader:
    def __init__(self, data: bytes):
        self.data = data
        self.pos = 0

    def remaining(self) -> int:
        return len(self.data) - self.pos

    def take(self, n: int) -> bytes:
        if self.pos + n > len(self.data):
            raise ValueError("buffer underrun")
        out = self.data[self.pos : self.pos + n]
        self.pos += n
        return out

    def u64(self) -> int:
        return struct.unpack("<Q", self.take(8))[0]

    def i64(self) -> int:
        return struct.unpack("<q", self.take(8))[0]

    def bool(self) -> bool:
        return self.take(1) != b"\x00"

    def pubkey(self) -> str:
        return str(Pubkey.from_bytes(self.take(32)))

    def string(self) -> str:
        n = struct.unpack("<I", self.take(4))[0]
        return self.take(n).decode("utf-8", errors="replace")


@dataclass
class CreateEvent:
    name: str
    symbol: str
    uri: str
    mint: str
    bonding_curve: str
    user: str
    creator: str | None


@dataclass
class TradeEvent:
    mint: str
    sol_amount: int
    token_amount: int
    is_buy: bool
    user: str
    timestamp: int
    virtual_sol_reserves: int
    virtual_token_reserves: int
    real_sol_reserves: int
    real_token_reserves: int


@dataclass
class CompleteEvent:
    user: str
    mint: str
    bonding_curve: str


Event = CreateEvent | TradeEvent | CompleteEvent


def decode_event(data: bytes) -> Event | None:
    disc, r = data[:8], _Reader(data[8:])
    try:
        if disc == CREATE_DISC:
            name, symbol, uri = r.string(), r.string(), r.string()
            mint, curve, user = r.pubkey(), r.pubkey(), r.pubkey()
            creator = r.pubkey() if r.remaining() >= 32 else None
            return CreateEvent(name, symbol, uri, mint, curve, user, creator)
        if disc == TRADE_DISC:
            return TradeEvent(
                mint=r.pubkey(),
                sol_amount=r.u64(),
                token_amount=r.u64(),
                is_buy=r.bool(),
                user=r.pubkey(),
                timestamp=r.i64(),
                virtual_sol_reserves=r.u64(),
                virtual_token_reserves=r.u64(),
                real_sol_reserves=r.u64(),
                real_token_reserves=r.u64(),
            )
        if disc == COMPLETE_DISC:
            return CompleteEvent(user=r.pubkey(), mint=r.pubkey(), bonding_curve=r.pubkey())
    except (ValueError, UnicodeDecodeError):
        return None
    return None


def events_from_logs(logs: list[str]) -> list[Event]:
    events = []
    for line in logs:
        if not line.startswith("Program data: "):
            continue
        try:
            raw = base64.b64decode(line[len("Program data: ") :])
        except ValueError:
            continue
        ev = decode_event(raw)
        if ev is not None:
            events.append(ev)
    return events

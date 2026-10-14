// Stream pump.fun events over a Solana JSON-RPC WebSocket (logsSubscribe), reconnecting on failure.
import WebSocket from "ws";
import { PUMP_PROGRAM_ID } from "@pump-fun/pump-sdk";
import { eventsFromLogs, type PumpEvent } from "./pump/events";
import { log } from "./log";

export function streamEvents(wsUrl: string, onEvent: (sig: string, ev: PumpEvent) => void): void {
  let backoff = 1_000;

  const connect = () => {
    const ws = new WebSocket(wsUrl, { maxPayload: 0 });
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate(); // no pong since last ping
      alive = false;
      ws.ping();
    }, 20_000);

    ws.on("pong", () => (alive = true));
    ws.on("open", () => {
      backoff = 1_000;
      ws.send(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "logsSubscribe",
        params: [{ mentions: [PUMP_PROGRAM_ID.toBase58()] }, { commitment: "processed" }],
      }));
      log.info(`subscribed to pump.fun logs via ${wsUrl}`);
    });
    ws.on("message", (raw) => {
      alive = true;
      const msg = JSON.parse(raw.toString());
      if (msg.method !== "logsNotification") return;
      const value = msg.params.result.value;
      if (value.err !== null) return; // failed tx: no state change
      for (const ev of eventsFromLogs(value.logs ?? [])) onEvent(value.signature, ev);
    });
    ws.on("error", (e) => log.warn(`websocket error: ${e.message}`));
    ws.on("close", () => {
      clearInterval(ping);
      log.warn(`websocket closed; reconnecting in ${backoff / 1000}s`);
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 30_000);
    });
  };

  connect();
}

// Stream pump.fun events over a Solana JSON-RPC WebSocket (logsSubscribe), reconnecting on failure.
import WebSocket from "ws";
import { PUMP_PROGRAM_ID } from "@pump-fun/pump-sdk";
import { eventsFromLogs, type PumpEvent } from "./pump/events";
import { log } from "./log";

/** Health of the main pump.fun stream, for the dashboard. */
export const streamHealth = { connectedAt: 0, lastMessageAt: 0, reconnects: 0 };

/**
 * `connections` > 1 opens that many identical subscriptions and merges them: the public endpoint
 * drops notifications in bursts that differ per connection (one alone caught 54-100% of on-chain
 * pump.fun transactions in a test, three merged caught all of them).
 */
export function streamEvents(wsUrl: string, onEvent: (sig: string, ev: PumpEvent) => void, connections = 1): void {
  // The RPC can deliver a transaction twice (the public endpoint does it for about half of them),
  // and merged connections deliver it once each
  let seen = new Set<string>();

  const connect = (n: number, backoff: number) => {
    const ws = new WebSocket(wsUrl, { maxPayload: 0 });
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate(); // no pong since last ping
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping(); // ping() throws while CONNECTING
    }, 20_000);

    ws.on("pong", () => (alive = true));
    ws.on("open", () => {
      backoff = 1_000;
      streamHealth.connectedAt = Date.now();
      ws.send(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "logsSubscribe",
        params: [{ mentions: [PUMP_PROGRAM_ID.toBase58()] }, { commitment: "processed" }],
      }));
      log.info(`subscribed to pump.fun logs via ${wsUrl.replace(/\?.*$/, "")}${connections > 1 ? ` (connection ${n + 1}/${connections})` : ""}`); // no query string: it can hold an API key
    });
    ws.on("message", (raw) => {
      alive = true;
      streamHealth.lastMessageAt = Date.now();
      const msg = JSON.parse(raw.toString());
      if (msg.method !== "logsNotification") return;
      const value = msg.params.result.value;
      if (value.err !== null || seen.has(value.signature)) return; // failed tx: no state change
      seen.add(value.signature);
      if (seen.size > 50_000) seen = new Set([...seen].slice(-25_000));
      for (const ev of eventsFromLogs(value.logs ?? [])) onEvent(value.signature, ev);
    });
    ws.on("error", (e) => log.warn(`websocket error: ${e.message}`));
    ws.on("close", () => {
      clearInterval(ping);
      streamHealth.reconnects++;
      log.warn(`websocket${connections > 1 ? ` ${n + 1}` : ""} closed; reconnecting in ${backoff / 1000}s`);
      setTimeout(() => connect(n, Math.min(backoff * 2, 30_000)), backoff);
    });
  };

  for (let n = 0; n < connections; n++) setTimeout(() => connect(n, 1_000), n * 300);
}

/**
 * A second, low-traffic connection with one `mentions` subscription per address (leader wallets,
 * pools of migrated tokens we hold or record). Subscriptions are restored after reconnects.
 * Each transaction is delivered once even if it mentions several watched addresses.
 */
export class MentionStream {
  private ws: WebSocket | null = null;
  private keys = new Set<string>();
  private subIdByKey = new Map<string, number>();
  private keyBySubId = new Map<number, string>();
  private keyByReq = new Map<number, string>();
  private nextReq = 1;
  private seen = new Set<string>();
  private backoff = 1_000;

  constructor(private wsUrl: string, private onLogs: (sig: string, logs: string[], key: string) => void) {
    this.connect();
  }

  add(key: string): void {
    if (this.keys.has(key)) return;
    this.keys.add(key);
    this.subscribe(key);
  }

  remove(key: string): void {
    if (!this.keys.delete(key)) return;
    const id = this.subIdByKey.get(key);
    this.subIdByKey.delete(key);
    if (id === undefined) return;
    this.keyBySubId.delete(id);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id: this.nextReq++, method: "logsUnsubscribe", params: [id] }));
    }
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  get size(): number {
    return this.keys.size;
  }

  private subscribe(key: string): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return; // sent on (re)connect
    const id = this.nextReq++;
    this.keyByReq.set(id, key);
    this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method: "logsSubscribe", params: [{ mentions: [key] }, { commitment: "processed" }] }));
  }

  private connect(): void {
    const ws = new WebSocket(this.wsUrl, { maxPayload: 0 });
    this.ws = ws;
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping(); // ping() throws while CONNECTING
    }, 20_000);
    ws.on("pong", () => (alive = true));
    ws.on("open", () => {
      this.backoff = 1_000;
      this.subIdByKey.clear();
      this.keyBySubId.clear();
      this.keyByReq.clear();
      for (const k of this.keys) this.subscribe(k);
    });
    ws.on("message", (raw) => {
      alive = true;
      const msg = JSON.parse(raw.toString());
      if (msg.id !== undefined && typeof msg.result === "number") {
        const key = this.keyByReq.get(msg.id);
        this.keyByReq.delete(msg.id);
        if (key === undefined) return;
        if (!this.keys.has(key)) {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: this.nextReq++, method: "logsUnsubscribe", params: [msg.result] }));
          return;
        }
        this.subIdByKey.set(key, msg.result);
        this.keyBySubId.set(msg.result, key);
        return;
      }
      if (msg.method !== "logsNotification") return;
      const value = msg.params.result.value;
      if (value.err !== null || this.seen.has(value.signature)) return;
      this.seen.add(value.signature);
      if (this.seen.size > 10_000) this.seen = new Set([...this.seen].slice(-5_000));
      this.onLogs(value.signature, value.logs ?? [], this.keyBySubId.get(msg.params.subscription) ?? "");
    });
    ws.on("error", (e) => log.debug(`mention stream error: ${e.message}`));
    ws.on("close", () => {
      clearInterval(ping);
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30_000);
    });
  }
}

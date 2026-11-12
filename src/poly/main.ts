// Polymarket BTC 5-minute Up/Down: data recorder and PAPER bot. It reads public data only; it holds no
// wallet or key and has no code that places orders. Run from data/poly (see deploy/polybot.service).
// Writes to the working directory:
//   ticks_YYYY-MM-DD.jsonl  once a second: Binance bid/ask, Chainlink price, top of both order books
//   results.jsonl           official result of each window
//   paper_entries.jsonl     paper trades (P&L comes from joining these with results, so restarts lose nothing)
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import WebSocket from "ws";
import { Notifier } from "../notify";
import { reversalSide, summarize, walkAsks, type Entry, type Level, type Result, type Side } from "./logic";

dotenv.config({ path: path.join(__dirname, "../../.env"), quiet: true });

const WINDOW_S = 300;
const SHARES = 10;
const REVERSAL_MOVE = Number(process.env.POLY_REVERSAL_MOVE ?? 0.002); // 0.2% move in the previous window
const MAX_COST_PER_SHARE = 0.54; // the signal's tested win rate: paying more cannot break even
const SIGNAL_LATE_S = 3; // only signal at the very start of a window
const FILL_LATE_S = 10;
const SUMMARY_MS = 6 * 3600_000;
const LEVELS = 5;
const STALL_MS = 60_000;
const GAMMA = "https://gamma-api.polymarket.com";
const CLOB = "https://clob.polymarket.com";

const stamp = () => new Date().toISOString();
const info = (msg: string) => console.log(`${stamp()} ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const windowOf = (ms: number) => Math.floor(ms / 1000 / WINDOW_S) * WINDOW_S;
const writeLine = (file: string, row: object) => appendFileSync(file, JSON.stringify(row) + "\n");
const readLines = <T>(file: string): T[] =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : [];

/** Fetch JSON with a hard deadline covering headers and body, so one stuck request cannot stall the loop. */
async function getJson(url: string, timeoutMs = 5_000, init?: RequestInit): Promise<any> {
  const abort = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new Error(`timeout after ${timeoutMs} ms: ${url}`));
    }, timeoutMs);
  });
  const request = async () => {
    const res = await fetch(url, { ...init, signal: abort.signal });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.json();
  };
  try {
    return await Promise.race([request(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** A websocket that reconnects when it closes or goes silent. */
function feed(name: string, url: string, onOpen: (ws: WebSocket) => void, onMessage: (text: string) => void) {
  const connect = () => {
    const ws = new WebSocket(url);
    let last = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - last > 30_000) {
        info(`${name}: silent for 30 s, reconnecting`);
        ws.terminate();
        return;
      }
      if (ws.readyState === WebSocket.OPEN && name === "chainlink") ws.send("PING");
    }, 5_000);
    ws.on("open", () => {
      info(`${name}: connected`);
      onOpen(ws);
    });
    ws.on("message", (m) => {
      last = Date.now();
      onMessage(String(m));
    });
    ws.on("error", (e) => info(`${name}: ${e.message}`));
    ws.on("close", () => {
      clearInterval(timer);
      setTimeout(connect, 2_000);
    });
  };
  connect();
}

let bid = 0;
let ask = 0;
let chainlink: number | null = null;
let chainlinkT: number | null = null;

feed("binance", "wss://data-stream.binance.vision/ws/btcusdt@bookTicker", () => {}, (text) => {
  const m = JSON.parse(text);
  bid = Number(m.b);
  ask = Number(m.a);
});

feed(
  "chainlink",
  "wss://ws-live-data.polymarket.com",
  (ws) =>
    ws.send(
      JSON.stringify({
        action: "subscribe",
        subscriptions: [{ topic: "crypto_prices_chainlink", type: "*", filters: '{"symbol":"btc/usd"}' }],
      }),
    ),
  (text) => {
    if (!text.startsWith("{")) return;
    const p = JSON.parse(text).payload;
    // The first message is a batch of recent prices; later ones are single updates.
    const point = Array.isArray(p?.data) ? p.data[p.data.length - 1] : p;
    if (typeof point?.value === "number") {
      chainlink = point.value;
      chainlinkT = point.timestamp;
    }
  },
);

interface Market {
  start: number;
  upToken: string;
  downToken: string;
  feeRate: number | null;
}

async function getMarket(start: number): Promise<Market> {
  const rows = await getJson(`${GAMMA}/markets?slug=btc-updown-5m-${start}`);
  if (!rows.length) throw new Error(`no market for window ${start}`);
  const m = rows[0];
  const outcomes: string[] = JSON.parse(m.outcomes);
  const tokens: string[] = JSON.parse(m.clobTokenIds);
  const upToken = tokens[outcomes.indexOf("Up")];
  const downToken = tokens[outcomes.indexOf("Down")];
  if (!upToken || !downToken) throw new Error(`unexpected outcomes ${m.outcomes}`);
  return { start, upToken, downToken, feeRate: m.feesEnabled ? (m.feeSchedule?.rate ?? null) : 0 };
}

type Book = { bids: Level[]; asks: Level[] };

async function getBooks(m: Market): Promise<{ up: Book; down: Book }> {
  const rows: any[] = await getJson(`${CLOB}/books`, 900, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([{ token_id: m.upToken }, { token_id: m.downToken }]),
  });
  const parse = (token: string): Book => {
    const row = rows.find((r) => r.asset_id === token);
    if (!row) throw new Error("book missing");
    const levels = (xs: any[]): Level[] => xs.map((x) => [Number(x.price), Number(x.size)]);
    return {
      bids: levels(row.bids).sort((a, b) => b[0] - a[0]),
      asks: levels(row.asks).sort((a, b) => a[0] - b[0]),
    };
  };
  return { up: parse(m.upToken), down: parse(m.downToken) };
}

const entries = readLines<Entry>("paper_entries.jsonl");
const results = readLines<Result>("results.jsonl");
const known = new Set(results.map((r) => r.start));
const toResolve = new Set<number>(entries.filter((e) => !known.has(e.start)).map((e) => e.start));
const firstWindow = windowOf(Date.now());
for (let i = 1; i <= 24; i++) if (!known.has(firstWindow - i * WINDOW_S)) toResolve.add(firstWindow - i * WINDOW_S);

const opens = new Map<number, number>(); // Binance mid at each window start
let market: Market | null = null;
let pending: { start: number; side: Side; ret: number; signalT: number } | null = null;
const stats = { ticks: 0, bookFails: 0 };
let lastTick = Date.now();

function signalFor(start: number, now: number) {
  const sec = now / 1000 - start;
  const open = opens.get(start);
  const prev = opens.get(start - WINDOW_S);
  if (sec > SIGNAL_LATE_S || !open || !prev) return;
  const ret = open / prev - 1;
  const side = reversalSide(ret, REVERSAL_MOVE);
  if (side) pending = { start, side, ret, signalT: now };
}

function tryFill(books: { up: Book; down: Book }, m: Market, now: number) {
  if (!pending || pending.start !== m.start || now - pending.signalT < 1_000) return;
  const p = pending;
  pending = null;
  const skip = (why: string) => info(`skip ${m.start} ${p.side}: ${why}`);
  if (now / 1000 - m.start > FILL_LATE_S) return skip("too late to fill");
  if (m.feeRate === null) return skip("fee rate unknown");
  const fill = walkAsks(books[p.side].asks, SHARES, m.feeRate);
  if (!fill) return skip("book too thin");
  if (fill.cost / SHARES > MAX_COST_PER_SHARE) return skip(`cost ${(fill.cost / SHARES).toFixed(3)} too high`);
  const entry: Entry = { start: m.start, side: p.side, ret: p.ret, shares: SHARES, ...fill, signalT: p.signalT, fillT: now };
  entries.push(entry);
  writeLine("paper_entries.jsonl", entry);
  info(`PAPER buy ${SHARES} ${p.side} at ${fill.vwap.toFixed(3)} (fee ${fill.fee.toFixed(3)}) after ${(p.ret * 100).toFixed(2)}% move`);
}

async function tick() {
  if (!bid || !ask) return; // Binance not connected yet
  const now = Date.now();
  const start = windowOf(now);
  if (bid && ask && !opens.has(start) && now / 1000 - start <= SIGNAL_LATE_S) {
    opens.set(start, (bid + ask) / 2);
    opens.delete(start - 3 * WINDOW_S);
    signalFor(start, now);
    toResolve.add(start - WINDOW_S);
  }
  if (market?.start !== start) market = await getMarket(start);
  const row: Record<string, unknown> = { t: now, s: start, bb: bid, ba: ask, cl: chainlink, clT: chainlinkT };
  try {
    const books = await getBooks(market);
    row.up = { b: books.up.bids.slice(0, LEVELS), a: books.up.asks.slice(0, LEVELS) };
    row.dn = { b: books.down.bids.slice(0, LEVELS), a: books.down.asks.slice(0, LEVELS) };
    tryFill(books, market, Date.now());
  } catch (e) {
    stats.bookFails++;
    row.bookError = String(e);
  }
  writeLine(`ticks_${new Date(now).toISOString().slice(0, 10)}.jsonl`, row);
  stats.ticks++;
  lastTick = Date.now();
}

async function resolveLoop() {
  for (;;) {
    const due = [...toResolve].filter((s) => (s + WINDOW_S) * 1000 + 60_000 < Date.now()).sort((a, b) => a - b).slice(0, 20);
    for (const start of due) {
      try {
        const [event] = await getJson(`${GAMMA}/events?slug=btc-updown-5m-${start}`);
        const m = event?.markets?.[0];
        if (!event?.closed || !m?.closed) continue;
        const outcomes: string[] = JSON.parse(m.outcomes);
        const prices: string[] = JSON.parse(m.outcomePrices);
        const won = outcomes[prices.findIndex((p) => Number(p) === 1)];
        if (won !== "Up" && won !== "Down") continue;
        const r: Result = {
          start,
          winner: won === "Up" ? "up" : "down",
          priceToBeat: event.eventMetadata?.priceToBeat ?? null,
          finalPrice: event.eventMetadata?.finalPrice ?? null,
          volume: m.volumeNum ?? null,
        };
        results.push(r);
        writeLine("results.jsonl", r);
        toResolve.delete(start);
      } catch (e) {
        info(`result ${start}: ${e}`);
      }
    }
    await sleep(20_000);
  }
}

const notifier = new Notifier((process.env.TELEGRAM_BOT_TOKEN || "").trim(), (process.env.TELEGRAM_CHAT_ID || "").split("#")[0].trim());

function report() {
  const s = summarize(entries, results);
  notifier.send(
    `<b>Polymarket BTC 5m (PAPER, no real money)</b>\n` +
      `Trades: ${s.settled} settled, ${s.open} open\n` +
      `Win rate: ${(s.winRate * 100).toFixed(1)}% (needs ${(s.breakEven * 100).toFixed(1)}%)\n` +
      `P&L: $${s.pnl.toFixed(2)} (${(s.roi * 100).toFixed(1)}%), fees $${s.fees.toFixed(2)}\n` +
      `Recorded: ${stats.ticks} ticks, ${stats.bookFails} book errors since restart`,
  );
}

async function main() {
  info(`started: ${entries.length} paper entries, ${results.length} results, telegram ${notifier.enabled ? "on" : "off"}`);
  void resolveLoop();
  setInterval(report, SUMMARY_MS);
  setInterval(() => {
    if (Date.now() - lastTick < STALL_MS) return;
    info(`no tick for ${STALL_MS / 1000} s, exiting so the service restarts`);
    process.exit(1);
  }, 5_000);
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => void notifier.drain(5_000).finally(() => process.exit(0)));
  }
  for (;;) {
    try {
      await tick();
    } catch (e) {
      info(`tick: ${e}`);
    }
    await sleep(1000 - (Date.now() % 1000));
  }
}

void main();

// Token checker bot: a public Telegram bot that reports on pump.fun tokens (bundles, dev, holders,
// smart wallets, selling pressure) and alerts users when a watched token is dumped.
//   npm run checker
// Separate from the paper-trading bot: own process, own Telegram bot (CHECKER_BOT_TOKEN), own
// stream. After a restart it rebuilds the last CHECKER_REPLAY_H hours from data/trades_raw/
// (written by the paper bot, or by this process with CHECKER_RECORD_RAW=1).
import "dotenv/config";
import { MentionStream, streamEvents } from "../listener";
import { log } from "../log";
import { fetchTokenMetadata } from "../metadata";
import { ammEventsFromLogs, isPoolCreated, poolForMint, toTradeEvent } from "../pump/amm";
import { mcapSol, toSol } from "../pump/curve";
import type { TradeEvent } from "../pump/events";
import { RawTradeRecorder } from "../rawtrades";
import { CheckerBot } from "./bot";
import { ChannelPoster } from "./channel";
import { Enricher } from "./enrich";
import { TokenBook } from "./tokens";

const WSOL = "So11111111111111111111111111111111111111112";
const env = (k: string, def = "") => (process.env[k] ?? def).trim();
const DEFAULT_LINKS = "GMGN|https://gmgn.ai/sol/token/{mint},DexScreener|https://dexscreener.com/solana/{mint},pump.fun|https://pump.fun/coin/{mint}";

async function main(): Promise<void> {
  const token = env("CHECKER_BOT_TOKEN");
  if (!token) throw new Error("set CHECKER_BOT_TOKEN in .env (a new bot from @BotFather, not the paper bot's)");
  const wsUrl = env("RPC_WS_URL", "wss://api.mainnet-beta.solana.com");
  const httpUrl = env("RPC_HTTP_URL") || wsUrl.replace(/^ws/, "http");
  // "Label|https://...{mint}..." pairs, comma separated; put referral links here
  const links = env("CHECKER_LINKS", DEFAULT_LINKS).split(",").map((s) => s.split("|")).filter((p) => p.length === 2 && p[1].includes("{mint}"))
    .map(([label, url]) => ({ label: label.trim(), url: url.trim() }));

  const book = new TokenBook();
  const enrich = new Enricher(httpUrl);
  book.loadSmart();
  setInterval(() => book.loadSmart(), 10 * 60_000).unref();
  await book.replay(Number(env("CHECKER_REPLAY_H", "24")));
  const raw = env("CHECKER_RECORD_RAW") === "1" ? new RawTradeRecorder() : null;

  let solUsd = 0;
  const refreshPrice = async () => {
    try {
      const res = await fetch(`https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${WSOL}`, { signal: AbortSignal.timeout(10_000) });
      const p = Number(((await res.json()) as any).data.attributes.token_prices[WSOL]);
      if (p > 0) solUsd = p;
    } catch {
      // keep the last price; reports show SOL only until one is known
    }
  };
  await refreshPrice();
  setInterval(() => void refreshPrice(), 5 * 60_000).unref();

  // smart wallet = profitable (smart_wallets.json) and at least CHECKER_SMART_MIN_USD in SOL
  const smartMinUsd = Number(env("CHECKER_SMART_MIN_USD", "10000"));
  const refreshRich = async () => {
    if (!solUsd || !book.profitable.size) return;
    const bal = await enrich.solBalances([...book.profitable.keys()]);
    if (bal.size < book.profitable.size * 0.9) return log.warn(`checker: only ${bal.size} wallet balances, keeping the smart list`);
    book.setRich(bal, solUsd, smartMinUsd);
    log.info(`checker: ${book.smart.size} of ${book.profitable.size} profitable wallets hold $${smartMinUsd.toLocaleString()}+ in SOL`);
  };
  await refreshRich();
  setInterval(() => void refreshRich(), 30 * 60_000).unref();

  const onTrade = (t: TradeEvent, amm: boolean) => {
    if (!t.solQuoted || t.mayhem) return;
    raw?.onTrade(t, amm ? "a" : "c");
    const news = book.onTrade(t.mint, {
      t: Date.now(), user: t.user, buy: t.isBuy, sol: toSol(t.solAmount), tokens: Number(t.tokenAmount),
      mcap: mcapSol(t.virtualSolReserves, t.virtualTokenReserves),
    }, amm);
    if (bot.watched(t.mint)) bot.onTrade(news);
    if (channel.enabled && !amm) channel.onTrade(news);
  };

  // PumpSwap trades of watched tokens (after migration): one subscription per pool. Migrated
  // tokens someone only checked are followed for FOLLOW_MS.
  const FOLLOW_MS = 30 * 60_000;
  const poolMint = new Map<string, string>();
  const followUntil = new Map<string, number>(); // pool -> time
  const mentions = new MentionStream(wsUrl, (_sig, logs) => {
    for (const e of ammEventsFromLogs(logs)) {
      if (isPoolCreated(e)) continue;
      const mint = poolMint.get(e.pool);
      if (mint) onTrade(toTradeEvent(e, mint, WSOL), true);
    }
  });

  const bot: CheckerBot = new CheckerBot(book, {
    token,
    ownerId: env("CHECKER_OWNER_ID") || env("TELEGRAM_OWNER_ID"),
    links,
    maxWatch: Number(env("CHECKER_MAX_WATCH", "20")),
    solUsd: () => solUsd,
    names: async (mint) => fetchTokenMetadata(httpUrl, mint),
    onWatch: (mint, on) => {
      const pool = poolForMint(mint);
      if (on) {
        poolMint.set(pool, mint);
        mentions.add(pool);
      } else if (!followUntil.has(pool)) {
        poolMint.delete(pool);
        mentions.remove(pool);
      }
    },
    live: (mint) => poolMint.has(poolForMint(mint)),
    follow: (mint) => {
      const pool = poolForMint(mint);
      if (!poolMint.has(pool)) {
        poolMint.set(pool, mint);
        mentions.add(pool);
      }
      if (!bot.watched(mint)) followUntil.set(pool, Date.now() + FOLLOW_MS);
    },
    enrich,
  });
  // CHECKER_CHANNEL_EN / _ZH: @channel names (or ids) the bot posts to, as an admin
  const channel = new ChannelPoster(book, {
    channels: ([["en", env("CHECKER_CHANNEL_EN")], ["zh", env("CHECKER_CHANNEL_ZH")]] as const)
      .filter(([, chat]) => chat).map(([lang, chat]) => ({ chat, lang })),
    username: () => bot.username,
    report: (lang, mint) => bot.reportFor(lang, mint),
    send: (chat, html, markup) => bot.send(chat, html, markup),
    names: async (mint) => fetchTokenMetadata(httpUrl, mint),
    links,
  });

  setInterval(() => {
    const now = Date.now();
    for (const [pool, until] of followUntil) {
      if (until > now) continue;
      followUntil.delete(pool);
      const mint = poolMint.get(pool);
      if (mint && bot.watched(mint)) continue;
      poolMint.delete(pool);
      mentions.remove(pool);
    }
  }, 60_000).unref();

  streamEvents(wsUrl, (_sig, ev) => {
    if (ev.kind === "create") {
      const c = ev.data;
      if (c.solQuoted && !c.mayhem) {
        book.onCreate({ t: Date.now(), mint: c.mint, name: c.name, symbol: c.symbol, uri: c.uri, creator: c.creator, user: c.user });
        channel.onLaunch();
      }
    } else if (ev.kind === "trade") onTrade(ev.data, false);
    else if (book.onComplete(ev.data.mint)) {
      if (bot.watched(ev.data.mint)) bot.onMigrated(ev.data.mint);
      channel.onMigrated(ev.data.mint);
    }
  });
  await bot.start();

  setInterval(() => {
    book.prune(Date.now(), (m) => bot.watched(m));
    log.info(`checker: ${book.size} tokens · ${bot.watchedMints.length} watched · SOL $${solUsd.toFixed(2)}`);
  }, 10 * 60_000).unref();

  const stop = () => {
    bot.flush();
    channel.flush();
    raw?.flush();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e) => {
  log.warn(`checker: ${e.message}`);
  process.exit(1);
});

// Private website for copy trading: the copy trade buys, you decide when to sell. Shows what your
// wallets hold with live sell signals and alerts, the wallets you copy, a token check and the
// paper bot. Trades too, when a user stores their trading wallet's key (src/web/trade.ts).
//   npm run web
// Separate from the Telegram bots: own process, own stream. Needs WEB_USERS in .env
// ("name:password,name2:password2"). WEB_PORT (8090), WEB_HOST (0.0.0.0), WEB_TRUST_PROXY=1
// behind a reverse proxy (Caddy / nginx for HTTPS).
import "dotenv/config";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { gmgnApi, GmgnError } from "../gmgn";
import { MentionStream, streamEvents } from "../listener";
import { log } from "../log";
import { fetchTokenMetadata } from "../metadata";
import { tgCall } from "../notify";
import { ammEventsFromLogs, fetchPoolMints, isPoolCreated, poolForMint, toTradeEvent } from "../pump/amm";
import { mcapSol, toSol } from "../pump/curve";
import { eventsFromLogs, type TradeEvent } from "../pump/events";
import { Auth } from "./auth";
import { Engine, isAddress, type Settings } from "./engine";
import { ICON_SVG } from "./icon";
import { APP, LOGIN } from "./page";
import { SENDER_TIPS, Trader, type TradeResult } from "./trade";

const WSOL = "So11111111111111111111111111111111111111112";
const env = (k: string, def = "") => (process.env[k] ?? def).trim();
const DEFAULT_LINKS = "GMGN|https://gmgn.ai/sol/token/{mint},DexScreener|https://dexscreener.com/solana/{mint},pump.fun|https://pump.fun/coin/{mint}";

async function main(): Promise<void> {
  const auth = new Auth(env("WEB_USERS"), env("WEB_TRUST_PROXY") === "1");
  if (!auth.names.length) throw new Error('set WEB_USERS in .env, e.g. WEB_USERS="me:long-password,friend:another-password"');
  const wsUrl = env("RPC_WS_URL", "wss://api.mainnet-beta.solana.com");
  const httpUrl = env("RPC_HTTP_URL") || wsUrl.replace(/^ws/, "http");
  const trader = new Trader(httpUrl);
  const botState = `http://127.0.0.1:${env("DASHBOARD_PORT", "8080")}/api/state`;
  const tgToken = env("TELEGRAM_BOT_TOKEN");
  const links = env("WEB_LINKS", DEFAULT_LINKS).split(",").map((s) => s.split("|")).filter((p) => p.length === 2 && p[1].includes("{mint}"))
    .map(([label, url]) => ({ label: label.trim(), url: url.trim() }));

  // PumpSwap trades: pools of held tokens, and every swap of a copied wallet
  const poolMint = new Map<string, string>();
  // copied wallets and held pools: a small stream, so it can use a faster paid RPC (Helius) without
  // burning credits; the full pump.fun stream stays on RPC_WS_URL
  const fastWsUrl = env("WEB_FAST_WS_URL") || wsUrl;
  // a curve trade can come from both streams: the first one to see the transaction handles it
  let curveBy = new Map<string, "fast" | "full">(); // signature -> stream
  const claim = (sig: string, by: "fast" | "full") => {
    const had = curveBy.get(sig);
    if (had && had !== by) return false;
    curveBy.set(sig, by);
    if (curveBy.size > 50_000) curveBy = new Map([...curveBy].slice(-25_000));
    return true;
  };
  const mentions = new MentionStream(fastWsUrl, (sig, logs) => {
    const curve = eventsFromLogs(logs).filter((ev) => ev.kind === "trade");
    if (curve.length && claim(sig, "fast")) for (const ev of curve) if (ev.kind === "trade") onTrade(ev.data, false);
    for (const e of ammEventsFromLogs(logs)) {
      if (isPoolCreated(e)) continue;
      const mint = poolMint.get(e.pool);
      if (mint) onTrade(toTradeEvent(e, mint, WSOL), true);
      else void fetchPoolMints(httpUrl, e.pool).then((p) => {
        if (p?.quoteMint !== WSOL) return;
        poolMint.set(e.pool, p.baseMint);
        onTrade(toTradeEvent(e, p.baseMint, WSOL), true);
      });
    }
  });
  const heldPools = new Set<string>();
  const engine = new Engine(
    auth.names,
    httpUrl,
    (chatId, html) => {
      if (tgToken) void tgCall(tgToken, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }).catch((e) => log.warn(`web: telegram failed: ${e.message}`));
    },
    (mints) => {
      const want = new Set([...mints].map((m) => poolForMint(m)));
      for (const m of mints) poolMint.set(poolForMint(m), m);
      for (const p of want) if (!heldPools.has(p)) mentions.add(p), heldPools.add(p);
      for (const p of heldPools) if (!want.has(p)) mentions.remove(p), heldPools.delete(p);
    },
  );
  engine.siteCost = (wallet, mint) => trader.cost(wallet, mint);
  trader.onBought = (user, wallet, mint, tokens) => engine.markHeld(user, wallet, mint, tokens);
  trader.onTraded = (wallet) => engine.ownTraded(wallet);
  // automatic sells: a copied wallet sold a token the user holds, so sell the same part of the user's bag
  engine.onCopiedSell = (user, mint, tr, share) => {
    if (!trader.followsSells(user)) return;
    const lead = `copied wallet ${tr.user.slice(0, 4)}… sold ${share !== null ? `${Math.round(share * 100)}% of its bag` : `${tr.sol.toFixed(2)} SOL`}`;
    if (share !== null && share < 0.1) return engine.notify(user, "warn", mint, `not following a small sell (${lead}); a sell this small costs more in fees than it saves`, "follow-small", 10 * 60_000);
    const pct = share === null || share >= 0.9 ? 100 : Math.round(share * 100); // its whole bag or unknown: sell all
    void (async () => {
      for (let i = 0; i < 10 && trader.isBusy(user); i++) await new Promise((r) => setTimeout(r, 500)); // another trade is being sent
      const x = await trader.trade(user, "sell", mint, pct).catch((e: Error) => ({ ok: false, error: e.message, signature: null }) as TradeResult);
      if (x.ok) engine.notify(user, "ok", mint, `auto-sold ${pct}% for ${x.sol} SOL (${lead}; sent in ${x.sendMs} ms via ${x.route})`);
      else if (x.signature) engine.notify(user, "high", mint, `auto-sell not confirmed: ${x.error} (tx ${x.signature.slice(0, 8)}…). Check the token and sell by hand if needed.`);
      else engine.notify(user, "high", mint, `auto-sell failed: ${x.error} (${lead}). Sell by hand if you want out.`);
    })();
  };
  // automatic buys: a copied wallet bought, so buy the same token for each user with auto-buy on
  engine.onCopiedBuy = (users, mint, tr) => {
    for (const user of users) {
      if (!trader.autoOn(user) || engine.holds(user, mint)) continue;
      const high = engine.check(mint)?.signals.filter((x) => x.level === "high").map((x) => x.text) ?? [];
      void trader.autoBuy(user, mint, high.length ? high.join(", ") : null).then((r) => {
        const lead = `copied wallet ${tr.user.slice(0, 4)}… bought ${tr.sol.toFixed(2)} SOL`;
        if ("result" in r) {
          const x = r.result;
          if (x.ok) engine.notify(user, "ok", mint, `auto-bought for ${x.sol} SOL (${lead}; sent in ${x.sendMs} ms via ${x.route})`);
          // the same failure (e.g. not enough SOL) is said once per 10 min, not for every copied buy
          else if (x.signature) engine.notify(user, "high", mint, `auto-buy not confirmed: ${x.error} (tx ${x.signature.slice(0, 8)}…)`);
          else engine.notify(user, "high", mint, `auto-buy failed: ${x.error}`, `auto-fail:${(x.error ?? "").split(":")[0]}`, 10 * 60_000);
        } else if (r.skipped) engine.notify(user, "warn", mint, `auto-buy skipped, ${r.skipped}`, `auto-skip:${r.skipped.split(" ")[0]}`, 10 * 60_000);
      }, (e) => log.warn(`web: auto-buy for ${user}: ${e.message}`));
    }
  };
  const followCopied = () => {
    for (const s of Object.values(engine.settings)) for (const w of s.copied) mentions.add(w);
  };
  followCopied();

  const onTrade = (t: TradeEvent, amm: boolean) => {
    if (!t.solQuoted || t.mayhem) return;
    engine.book.onTrade(t.mint, {
      t: Date.now(), user: t.user, buy: t.isBuy, sol: toSol(t.solAmount), tokens: Number(t.tokenAmount),
      mcap: mcapSol(t.virtualSolReserves, t.virtualTokenReserves),
    }, amm);
  };

  const refreshPrice = async () => {
    try {
      const res = await fetch(`https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${WSOL}`, { signal: AbortSignal.timeout(10_000) });
      const p = Number(((await res.json()) as any).data.attributes.token_prices[WSOL]);
      if (p > 0) engine.solUsd = p;
    } catch {
      // keep the last price
    }
  };
  await refreshPrice();
  setInterval(() => void refreshPrice(), 5 * 60_000).unref();

  engine.book.loadSmart();
  setInterval(() => engine.book.loadSmart(), 10 * 60_000).unref();
  await engine.book.replay(Number(env("WEB_REPLAY_H", "24")));
  engine.live = true;
  // the copied wallets' trades from the chain: fills what the shared stream dropped, also after a restart
  const syncCopied = () => void engine.syncCopied().catch((e) => log.warn(`web: chain sync: ${e.message}`));
  syncCopied();
  setInterval(syncCopied, 10 * 60_000).unref();
  setInterval(() => void engine.syncOwn(), 60_000).unref(); // own wallets: few transactions, so cheap

  streamEvents(wsUrl, (sig, ev) => {
    if (ev.kind === "trade" && !claim(sig, "full")) return;
    if (ev.kind === "create") {
      const c = ev.data;
      if (c.solQuoted && !c.mayhem) engine.book.onCreate({ t: Date.now(), mint: c.mint, name: c.name, symbol: c.symbol, uri: c.uri, creator: c.creator, user: c.user });
    } else if (ev.kind === "trade") onTrade(ev.data, false);
    else engine.book.onComplete(ev.data.mint);
  });

  let refreshing = false;
  const refresh = async () => {
    if (refreshing) return;
    refreshing = true;
    await engine.refreshHoldings().catch((e) => log.warn(`web: holdings: ${e.message}`));
    refreshing = false;
  };
  void refresh();
  setInterval(() => void refresh(), Number(env("WEB_HOLDINGS_SEC", "5")) * 1000).unref();
  setInterval(() => engine.checkFlows(), 5_000).unref();
  const sampleSol = () => void engine.sampleSol().catch((e) => log.warn(`web: SOL balances: ${e.message}`));
  sampleSol();
  setInterval(sampleSol, 5 * 60_000).unref();
  const refreshGmgn = () => void engine.refreshAllGmgn().catch((e) => log.warn(`web: GMGN: ${e.message}`));
  refreshGmgn();
  setInterval(refreshGmgn, 10 * 60_000).unref();
  setInterval(() => {
    engine.book.prune(Date.now(), engine.keep);
    log.info(`web: ${engine.book.size} tokens · SOL $${engine.solUsd.toFixed(2)}`);
  }, 10 * 60_000).unref();

  // token names for tokens whose launch we did not see: one lookup at a time (the public RPC
  // rate-limits bursts), failures retried after 10 minutes
  type Meta = { name: string; symbol: string } | null;
  const names = new Map<string, { at: number; ok: boolean; p: Promise<Meta> }>();
  let queue: Promise<unknown> = Promise.resolve();
  const nameOf = (mint: string): Promise<Meta> => {
    const c = names.get(mint);
    if (c && (c.ok || Date.now() - c.at < 10 * 60_000)) return c.p;
    const p: Promise<Meta> = queue.then(() => fetchTokenMetadata(httpUrl, mint)).catch(() => null);
    queue = p.then(() => new Promise((r) => setTimeout(r, 250)));
    const entry = { at: Date.now(), ok: false, p };
    void p.then((m) => (entry.ok = m !== null));
    names.set(mint, entry);
    return p;
  };
  const named = async <T extends { mint: string; symbol: string; name: string }>(x: T): Promise<T> => {
    if (x.name) return x;
    const m = await Promise.race([nameOf(x.mint), new Promise<null>((r) => setTimeout(() => r(null), 1_500))]);
    return m ? { ...x, name: m.name, symbol: m.symbol || x.symbol } : x;
  };

  let botCache: { at: number; body: string } = { at: 0, body: "" };
  const bot = async (): Promise<string> => {
    if (Date.now() - botCache.at < 2_000) return botCache.body;
    try {
      const s: any = await (await fetch(botState, { signal: AbortSignal.timeout(5_000) })).json();
      const body = JSON.stringify({
        ok: true, uptimeSec: s.uptimeSec, paused: s.paused, health: s.health,
        books: s.books.map(({ history, ...b }: any) => b), positions: s.positions, trades: s.trades.slice(0, 20),
      });
      botCache = { at: Date.now(), body };
    } catch (e: any) {
      botCache = { at: Date.now(), body: JSON.stringify({ ok: false, error: `paper bot not reachable (${e.message})` }) };
    }
    return botCache.body;
  };

  const server = createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (e: any) {
      log.warn(`web: ${req.method} ${req.url}: ${e.message}`);
      if (!res.headersSent) send(res, 500, { error: "server error" });
    }
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://x");
    const user = auth.user(req);
    if (url.pathname === "/login" && req.method === "POST") {
      const form = new URLSearchParams(await body(req));
      const sid = auth.login(form.get("user") ?? "", form.get("password") ?? "", auth.ip(req));
      if (sid === "locked") return html(res, 429, LOGIN("Too many wrong passwords. Try again in 15 minutes."));
      if (!sid) return html(res, 401, LOGIN("Wrong name or password."));
      log.info(`web: ${form.get("user")} logged in from ${auth.ip(req)}`);
      res.writeHead(303, { location: "/", "set-cookie": auth.cookie(sid, req) }).end();
      return;
    }
    if (url.pathname === "/logout" && req.method === "POST") {
      auth.logout(req);
      res.writeHead(303, { location: "/", "set-cookie": "sid=; Path=/; Max-Age=0" }).end();
      return;
    }
    if (url.pathname === "/") return html(res, 200, user ? APP : LOGIN(""));
    const asset = ASSETS[url.pathname];
    if (asset) return void res.writeHead(200, { "content-type": asset.type, "cache-control": "public, max-age=86400" }).end(asset.body);
    if (!url.pathname.startsWith("/api/")) return void res.writeHead(404).end();
    if (!user) return send(res, 401, { error: "not logged in" });

    switch (url.pathname) {
      case "/api/me":
        return send(res, 200, { user, settings: engine.settings[user], links, solUsd: engine.solUsd, gmgn: gmgnInfo(user), trade: trader.info(user) });
      case "/api/settings": {
        if (req.method !== "POST" || !String(req.headers["content-type"]).startsWith("application/json")) return send(res, 400, { error: "POST JSON" });
        const j = JSON.parse(await body(req));
        const list = (v: unknown) => [...new Set(String(v ?? "").split(/[\s,]+/).filter(Boolean))];
        const wallets = list(j.wallets), copied = list(j.copied);
        const bad = [...wallets, ...copied].filter((w) => !isAddress(w));
        if (bad.length) return send(res, 400, { error: `not a Solana address: ${bad.join(", ")}` });
        if (wallets.length > 10 || copied.length > 50) return send(res, 400, { error: "at most 10 own wallets and 50 copied wallets" });
        // accept what @userinfobot's reply looks like when copied whole ("Id: 123456789")
        let tgChatId = String(j.tgChatId ?? "").trim();
        if (tgChatId && !/^-?\d{4,20}$/.test(tgChatId)) tgChatId = tgChatId.match(/-?\d{5,20}/)?.[0] ?? tgChatId;
        if (tgChatId && !/^-?\d{4,20}$/.test(tgChatId)) return send(res, 400, { error: "Telegram chat id: digits only, like 123456789 (not a @username). Leave it empty if you don’t use Telegram.", field: "s-t" });
        const gmgnKey = String(j.gmgnKey ?? "").trim();
        if (gmgnKey && !/^[\w.-]{8,256}$/.test(gmgnKey)) return send(res, 400, { error: "That does not look like a GMGN API key" });
        const tradeKey = String(j.tradeKey ?? "").trim();
        const kp = tradeKey ? Trader.parseKey(tradeKey) : null;
        if (tradeKey && !kp) return send(res, 400, { error: "That is not a Solana private key (base58 text, as Phantom or GMGN export it)" });
        if (kp && !wallets.includes(kp.publicKey.toBase58())) return send(res, 400, { error: `This key belongs to ${kp.publicKey.toBase58()}: add that address to My wallets first` });
        const maxBuySol = Number(j.maxBuySol), slippagePct = Number(j.slippagePct);
        if (j.maxBuySol !== undefined && !(maxBuySol > 0 && maxBuySol <= 10)) return send(res, 400, { error: "Max buy is between 0 and 10 SOL" });
        if (j.slippagePct !== undefined && !(slippagePct >= 1 && slippagePct <= 50)) return send(res, 400, { error: "Slippage is between 1% and 50%" });
        const autoSol = Number(j.autoSol), dailyCapSol = Number(j.dailyCapSol), senderTip = Number(j.senderTip);
        if (j.senderTip !== undefined && !SENDER_TIPS.includes(senderTip)) return send(res, 400, { error: "Unknown Sender tip" });
        if (j.autoSol !== undefined && !(autoSol > 0 && autoSol <= (j.maxBuySol !== undefined ? maxBuySol : trader.info(user).maxBuySol))) return send(res, 400, { error: "SOL per auto-buy must be above 0 and at most your max per buy" });
        if (j.dailyCapSol !== undefined && !(dailyCapSol > 0 && dailyCapSol <= 100)) return send(res, 400, { error: "Daily cap is between 0 and 100 SOL" });
        let warning = "";
        if (gmgnKey) {
          // check the key before saving it: a wrong key would only show up later as an error on the wallets page
          const err = await gmgnApi(gmgnKey, "/v1/user/info").then(() => null, (e: Error) => e);
          if (err instanceof GmgnError && !err.code.startsWith("RATE_LIMIT")) return send(res, 400, { error: `GMGN did not accept this key (${err.message.replace(/^GMGN: /, "")})` });
          if (err) warning = "GMGN key saved, but GMGN could not be reached to check it right now.";
        }
        const s: Settings = { wallets, copied, tgChatId };
        const newCopied = copied.some((w) => !engine.settings[user].copied.includes(w));
        const newOwn = wallets.some((w) => !engine.settings[user].wallets.includes(w));
        engine.saveSettings(user, s);
        followCopied();
        if (newCopied) sampleSol();
        if (newCopied || newOwn) syncCopied();
        if (gmgnKey) engine.setGmgnKey(user, gmgnKey);
        else if (j.gmgnRemove === true) engine.setGmgnKey(user, null);
        if (gmgnKey || newCopied) void engine.refreshGmgn(user);
        const wasAuto = trader.autoOn(user);
        const wasFollow = trader.followsSells(user);
        if (j.tradeRemove === true) trader.set(user, { key: null });
        else trader.set(user, { key: kp ?? undefined, maxBuySol: j.maxBuySol !== undefined ? maxBuySol : undefined, slippagePct: j.slippagePct !== undefined ? slippagePct : undefined, enabled: typeof j.tradeEnabled === "boolean" ? j.tradeEnabled : undefined,
          auto: typeof j.auto === "boolean" ? j.auto : undefined, followSells: typeof j.followSells === "boolean" ? j.followSells : undefined, skipRisky: typeof j.skipRisky === "boolean" ? j.skipRisky : undefined,
          autoSol: j.autoSol !== undefined ? autoSol : undefined, senderTip: j.senderTip !== undefined ? senderTip : undefined, dailyCapSol: j.dailyCapSol !== undefined ? dailyCapSol : undefined });
        if (wasAuto !== trader.autoOn(user)) log.info(`web: ${user} turned auto-buy ${wasAuto ? "off" : "on"}`);
        if (wasFollow !== trader.followsSells(user)) log.info(`web: ${user} turned follow sells ${wasFollow ? "off" : "on"}`);
        if (typeof j.tradeEnabled === "boolean" && !kp) log.info(`web: ${user} turned trading ${j.tradeEnabled ? "on" : "off"}`);
        if (kp) log.info(`web: ${user} set trading wallet ${kp.publicKey.toBase58()}`);
        if (warning) return send(res, 200, { settings: s, gmgn: gmgnInfo(user), trade: trader.info(user), warning });
        if (tgChatId && tgToken) {
          const r = await tgCall(tgToken, "sendMessage", { chat_id: tgChatId, text: "✅ PumpBot website alerts will arrive here." }).catch(() => null);
          if (!r?.ok) return send(res, 200, { settings: s, gmgn: gmgnInfo(user), trade: trader.info(user), warning: "Saved, but the Telegram test message failed. Open the bot in Telegram and press Start first." });
        }
        return send(res, 200, { settings: s, gmgn: gmgnInfo(user), trade: trader.info(user) });
      }
      case "/api/positions": {
        const all = engine.positions(user); // sorted by value; names only for the top ones (one RPC call each)
        const positions = [...(await Promise.all(all.slice(0, 60).map(named))), ...all.slice(60)];
        const wallets = engine.settings[user].wallets.map((w) => ({ wallet: w, at: engine.holdings.get(w)?.at ?? 0, error: engine.holdings.get(w)?.error ?? null, sol: engine.holdings.get(w)?.sol ?? null, empty: engine.holdings.get(w)?.empty ?? null }));
        const historyAt = Math.min(...engine.settings[user].wallets.map((w) => engine.syncedAt.get(w) ?? 0));
        return send(res, 200, { positions, wallets, historyVersion: engine.ownVersion, historyAt: Number.isFinite(historyAt) ? historyAt : 0, alerts: engine.alertsFor(user, Number(url.searchParams.get("since") ?? 0)), solUsd: engine.solUsd });
      }
      case "/api/history": {
        // every ended trade of the user's wallets, newest first; names looked up for the newest ones only
        const ended = engine.resultsOf(user).map(({ signals, big, ...t }) => t);
        const results = [...(await Promise.all(ended.slice(0, 30).map(named))), ...ended.slice(30)];
        return send(res, 200, { results, version: engine.ownVersion });
      }
      case "/api/password": {
        if (req.method !== "POST" || !String(req.headers["content-type"]).startsWith("application/json")) return send(res, 400, { error: "POST JSON" });
        const j = JSON.parse(await body(req));
        const err = auth.changePassword(req, String(j.current ?? ""), String(j.next ?? ""));
        if (err) return send(res, 400, { error: err });
        log.info(`web: ${user} changed their password`);
        return send(res, 200, { ok: true });
      }
      case "/api/quote":
      case "/api/trade": {
        // JSON only, from our own page: a form on another site cannot send JSON with the cookie
        if (req.method !== "POST" || !String(req.headers["content-type"]).startsWith("application/json")) return send(res, 400, { error: "POST JSON" });
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "wrong origin" });
        const j = JSON.parse(await body(req));
        const side = j.side === "sell" ? "sell" : j.side === "buy" ? "buy" : null;
        const mint = String(j.mint ?? "").trim();
        if (!side || !isAddress(mint)) return send(res, 400, { error: "bad trade" });
        if (url.pathname === "/api/trade") return send(res, 200, await trader.trade(user, side, mint, Number(j.amount)));
        try {
          const { jup, ...q } = await trader.quote(user, side, mint, Number(j.amount));
          return send(res, 200, q);
        } catch (e: any) {
          return send(res, 400, { error: e.message });
        }
      }
      case "/api/close-empty": {
        if (req.method !== "POST" || !String(req.headers["content-type"]).startsWith("application/json")) return send(res, 400, { error: "POST JSON" });
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "wrong origin" });
        try {
          const r = await trader.closeEmpty(user);
          const w = trader.info(user).wallet;
          if (w) void engine.refreshHoldings([w]).catch(() => null);
          return send(res, 200, r);
        } catch (e: any) {
          return send(res, 400, { error: e.message });
        }
      }
      case "/api/wallets": {
        const wallets = await Promise.all(engine.walletsOf(user).map(async (w) => ({ ...w, tokens: await Promise.all(w.tokens.map(named)) })));
        return send(res, 200, { wallets, gmgn: engine.gmgnStatus(user) });
      }
      case "/api/token": {
        const mint = (url.searchParams.get("mint") ?? "").trim();
        if (!isAddress(mint)) return send(res, 400, { error: "not a Solana address" });
        // follow a migrated token's pool for a while so the next check is live
        const pool = poolForMint(mint);
        if (!poolMint.has(pool)) poolMint.set(pool, mint), mentions.add(pool), setTimeout(() => !heldPools.has(pool) && mentions.remove(pool), 30 * 60_000).unref();
        const r = engine.check(mint);
        if (!r) {
          const meta = await nameOf(mint);
          return send(res, 200, { mint, unknown: true, name: meta?.name ?? "", symbol: meta?.symbol ?? "" });
        }
        return send(res, 200, await named(r));
      }
      case "/api/bigwallets": {
        const mint = (url.searchParams.get("mint") ?? "").trim();
        if (!isAddress(mint)) return send(res, 400, { error: "not a Solana address" });
        const tok = engine.book.get(mint);
        return send(res, 200, { mint, symbol: tok?.symbol ?? "", name: tok?.name ?? "", hasKey: engine.hasGmgnKey(user), ...(await engine.bigWallets(user, mint)) });
      }
      case "/api/bot":
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        return void res.end(await bot());
    }
    send(res, 404, { error: "unknown" });
  }

  function gmgnInfo(user: string) {
    return { set: engine.hasGmgnKey(user), hint: engine.gmgnKeyHint(user), createUrl: gmgnCreateUrl() };
  }

  const port = Number(env("WEB_PORT", "8090"));
  const host = env("WEB_HOST", "0.0.0.0");
  server.listen(port, host, () => log.info(`web: http://${host}:${port} for ${auth.names.join(", ")}`));

  const stop = () => process.exit(0);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

/**
 * GMGN's key form, pre-filled with the public half of a fresh Ed25519 pair. GMGN needs a public key
 * to create an API key; the private half is thrown away, so a key made this way can only read data.
 */
function gmgnCreateUrl(): string {
  const pem = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString().trim();
  return `https://gmgn.ai/ai/generateapi?pbk=${encodeURIComponent(pem)}`;
}

// icons and the manifest ("add to home screen"); public, so the login page has them too
const png = (n: number) => ({ type: "image/png", body: readFileSync(join(__dirname, `icon-${n}.png`)) });
const ASSETS: Record<string, { type: string; body: string | Buffer }> = {
  "/favicon.svg": { type: "image/svg+xml", body: ICON_SVG },
  "/favicon.ico": png(180),
  "/apple-touch-icon.png": png(180),
  "/icon-512.png": png(512),
  "/manifest.webmanifest": {
    type: "application/manifest+json",
    body: JSON.stringify({
      name: "PumpBot Desk", short_name: "PumpDesk", start_url: "/", display: "standalone", background_color: "#0b0d12", theme_color: "#0b0d12",
      icons: [{ src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png" }],
    }),
  },
};

function body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => {
      s += c;
      if (s.length > 100_000) req.destroy(new Error("body too large"));
    });
    req.on("end", () => resolve(s));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data, (_k, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v)));
}

function html(res: ServerResponse, status: number, page: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "x-frame-options": "DENY", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'",
  });
  res.end(page);
}

main().catch((e) => {
  log.warn(`web: ${e.message}`);
  process.exit(1);
});

// Private website for copy trading: the copy trade buys, you decide when to sell. Shows what your
// wallets hold with live sell signals and alerts, the wallets you copy, a token check and the
// paper bot. Trades too, when a user stores their trading wallet's key (src/web/trade.ts).
//   npm run web
// Separate from the Telegram bots: own process, own stream. Needs WEB_USERS in .env
// ("name:password,name2:password2"). WEB_PORT (8090), WEB_HOST (0.0.0.0), WEB_TRUST_PROXY=1
// behind a reverse proxy (Caddy / nginx for HTTPS).
import "dotenv/config";
import { generateKeyPairSync } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { gmgnApi, GmgnError } from "../gmgn";
import { MentionStream, streamEvents } from "../listener";
import { log } from "../log";
import { Exits } from "./exits";
import { fetchTokenMetadata, type TokenMetadata } from "../metadata";
import { tgCall } from "../notify";
import { ammEventsFromLogs, fetchPoolMints, isPoolCreated, poolForMint, toTradeEvent } from "../pump/amm";
import { mcapSol, toSol } from "../pump/curve";
import { eventsFromLogs, type TradeEvent } from "../pump/events";
import { Auth } from "./auth";
import { Engine, isAddress, type Settings, type TokenFilters } from "./engine";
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
  const sniperState = `http://127.0.0.1:${env("WEB_SNIPER_DASHBOARD_PORT", "8081")}/api/state`; // the sniper paper test (pumpbot-sniper)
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
      // the token itself (its bonding-curve trades mention it; the public stream drops about half) and its pool
      const want = new Set([...mints].flatMap((m) => [m, poolForMint(m)]));
      for (const m of mints) poolMint.set(poolForMint(m), m);
      for (const p of want) if (!heldPools.has(p)) mentions.add(p), heldPools.add(p);
      for (const p of heldPools) if (!want.has(p)) mentions.remove(p), heldPools.delete(p);
    },
  );
  engine.siteCost = (wallet, mint) => trader.cost(wallet, mint);
  trader.onBought = (user, wallet, mint, tokens) => engine.markHeld(user, wallet, mint, tokens);
  trader.onTraded = (wallet) => engine.ownTraded(wallet);
  // automatic sells: a copied wallet sold a token the user holds, so sell the same part of the user's bag
  const soldAll = new Map<string, number>(); // user + mint → when an automatic sell of the whole bag was sent
  const exits = new Exits({
    sell: (user, mint, pct) => trader.trade(user, "sell", mint, pct),
    balance: (user, mint) => trader.balanceOf(user, mint),
    quoteMcap: (mint, tokens) => trader.quoteMcap(mint, tokens),
    holds: (user, mint) => engine.holds(user, mint),
    isBusy: (user) => trader.isBusy(user),
    notify: (user, level, mint, text, kind, coolMs) => engine.notify(user, level, mint, text, kind, coolMs),
  });
  engine.onPrice = (mint, mcap) => exits.onPrice(mint, mcap);
  setInterval(() => void exits.tick().catch((e) => log.warn(`web: exit rules: ${e.message}`)), 3_000).unref();
  engine.onCopiedSell = (user, mint, tr, share) => {
    if (!trader.followsSells(user)) return;
    if (exits.blocksFollow(user, mint)) return engine.notify(user, "warn", mint, `copied wallet ${tr.user.slice(0, 4)}… sold; not following, your stop decides until the first take profit`, `exit-nofollow:${mint}`, 10 * 60_000);
    // two copied wallets selling the same token at once would send two whole-bag sells; the second fails on chain
    if (Date.now() - (soldAll.get(`${user} ${mint}`) ?? 0) < 60_000) return;
    const lead = `copied wallet ${tr.user.slice(0, 4)}… sold ${share !== null ? `${Math.round(share * 100)}% of its bag` : `${tr.sol.toFixed(2)} SOL`}`;
    if (share !== null && share < 0.1) return engine.notify(user, "warn", mint, `not following a small sell (${lead}); a sell this small costs more in fees than it saves`, "follow-small", 10 * 60_000);
    const pct = share === null || share >= 0.9 ? 100 : Math.round(share * 100); // its whole bag or unknown: sell all
    if (pct === 100) soldAll.set(`${user} ${mint}`, Date.now());
    void (async () => {
      for (let i = 0; i < 10 && trader.isBusy(user); i++) await new Promise((r) => setTimeout(r, 500)); // another trade is being sent
      const x = await trader.trade(user, "sell", mint, pct).catch((e: Error) => ({ ok: false, error: e.message, signature: null }) as TradeResult);
      if (!x.signature) soldAll.delete(`${user} ${mint}`); // nothing sent: a later copied sell may try again
      if (x.ok) engine.notify(user, "ok", mint, `auto-sold ${pct}% for ${x.sol} SOL (${lead}; sent in ${x.sendMs} ms via ${x.route})`);
      else if (x.signature) engine.notify(user, "high", mint, `auto-sell not confirmed: ${x.error} (tx ${x.signature.slice(0, 8)}…). Check the token and sell by hand if needed.`);
      else engine.notify(user, "high", mint, `auto-sell failed: ${x.error} (${lead}). Sell by hand if you want out.`);
    })();
  };
  // automatic buys: a copied wallet bought, so buy the same token for each user with auto-buy on
  engine.onCopiedBuy = (users, mint, tr) => {
    for (const user of users) {
      if (!trader.autoOn(user) || engine.holds(user, mint)) continue;
      const chk = engine.check(mint);
      const high = chk?.signals.filter((x) => x.level === "high").map((x) => x.text) ?? [];
      void trader.autoBuy(user, mint, high.length ? high.join(", ") : null, chk?.summary ?? null).then((r) => {
        const lead = `copied wallet ${tr.user.slice(0, 4)}… bought ${tr.sol.toFixed(2)} SOL`;
        if ("result" in r) {
          const x = r.result;
          const rule = trader.exitRuleFor(user, tr.user);
          // also when not confirmed in time: it may still have landed, and then it needs its stop
          if (rule && x.signature) void exits.open(user, mint, tr.user, x.sol ?? 0, rule).catch((e) => engine.notify(user, "high", mint, `exit rules NOT on for this token (${e.message}). Sell by hand.`));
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
    // a call that never returns must not stop all later refreshes (balances once froze for 6 h)
    let timer: NodeJS.Timeout | undefined;
    const stuck = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("refresh took over 60 s, starting a new one")), 60_000)));
    await Promise.race([engine.refreshHoldings(), stuck]).catch((e) => log.warn(`web: holdings: ${e.message}`));
    clearTimeout(timer);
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
  type Meta = TokenMetadata | null;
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
      const get = (url: string) => fetch(url, { signal: AbortSignal.timeout(5_000) }).then((r) => r.json());
      const [s, sn]: any[] = await Promise.all([get(botState), get(sniperState).catch(() => null)]); // the sniper runs only while tested
      const body = JSON.stringify({
        ok: true, uptimeSec: s.uptimeSec, paused: s.paused, health: s.health,
        books: [...s.books, ...(sn?.books ?? [])].map(({ history, ...b }: any) => b), positions: [...s.positions, ...(sn?.positions ?? [])],
        trades: [...s.trades, ...(sn?.trades ?? [])].sort((a: any, b: any) => b.closedAt - a.closedAt).slice(0, 20),
      });
      botCache = { at: Date.now(), body };
    } catch (e: any) {
      botCache = { at: Date.now(), body: JSON.stringify({ ok: false, error: `paper bot not reachable (${e.message})` }) };
    }
    return botCache.body;
  };

  const NOTES = join("data/web", "notes.jsonl");
  const PRESETS = join("data/web", "presets.json");

  /** Token-list filters from the page's form fields (strings; market caps in USD). */
  const filtersFrom = (f: Record<string, string>): TokenFilters => {
    const n = (k: string, d: number) => { const v = Number(f[k]); return f[k] === undefined || f[k] === "" || !Number.isFinite(v) ? d : v; };
    const px = engine.solUsd || 0;
    const toSolMcap = (usdV: number) => (px ? usdV / px : usdV);
    return {
      minMcap: toSolMcap(n("minMcap", 0)), maxMcap: toSolMcap(n("maxMcap", Infinity)), minAge: n("minAge", 0), maxAge: n("maxAge", Infinity),
      activeMin: n("active", 10), minVol5m: n("minVol", 0), minChange5m: n("minChange", -100) / 100, minHolders: n("minHolders", 0),
      maxRisk: n("maxRisk", 100) / 100, maxBundle: n("maxBundle", 100), hideDevSold: f.devSold === "hide", maxTop10: n("maxTop10", 100), copiedOnly: f.copied === "only", maxOffHigh: n("maxOffHigh", 100) / 100,
      venue: f.venue ?? "", text: (f.q ?? "").trim(), sort: f.sort ?? "vol", limit: Math.min(n("limit", 100), 300),
    };
  };

  // saved presets: an alert when a token newly matches one with alert on
  const presets: Record<string, { id: string; name: string; alert: boolean; filters: Record<string, string> }[]> = existsSync(PRESETS) ? JSON.parse(readFileSync(PRESETS, "utf8")) : {};
  const presetSeen = new Map<string, Set<string> | null>(); // user:preset -> mints already matched (null: not run yet)
  setInterval(() => {
    if (!engine.live) return;
    for (const [user, list] of Object.entries(presets)) {
      if (!engine.settings[user]) continue;
      for (const p of list) {
        if (!p.alert) continue;
        const key = `${user}:${p.id}`;
        const now = engine.tokenList({ ...filtersFrom(p.filters), limit: 50 }, user).tokens;
        const seen = presetSeen.get(key);
        if (seen) {
          let sent = 0;
          for (const t of now) {
            if (seen.has(t.mint)) continue;
            seen.add(t.mint);
            if (sent++ < 3) engine.notify(user, "warn", t.mint, `matches your preset "${p.name}" · ${t.mcap.toFixed(0)} SOL mcap · ${t.ageMin < 60 ? Math.round(t.ageMin) + " min" : (t.ageMin / 60).toFixed(1) + " h"} old`, `preset:${p.id}:${t.mint}`);
          }
          if (seen.size > 5000) presetSeen.set(key, new Set(now.map((t) => t.mint)));
        } else presetSeen.set(key, new Set(now.map((t) => t.mint)));
      }
    }
  }, 20_000).unref();

  // notes: the highest and lowest market cap in the hour after each note, while the book still has it
  setInterval(() => {
    if (!engine.live || !existsSync(NOTES)) return;
    const lines = readFileSync(NOTES, "utf8").split("\n").filter(Boolean);
    let changed = false;
    const out = lines.map((l) => {
      const n = JSON.parse(l);
      if (n.done || !n.summary) return l;
      const tok = engine.book.get(n.mint), end = n.t + 3600_000;
      if (tok) {
        let hi = n.hi1h ?? n.summary.mcap, lo = n.lo1h ?? n.summary.mcap;
        for (const tr of tok.recent) if (tr.t >= n.t && tr.t <= end) (hi = Math.max(hi, tr.mcap)), (lo = Math.min(lo, tr.mcap));
        if (hi !== n.hi1h || lo !== n.lo1h) (n.hi1h = hi), (n.lo1h = lo), (changed = true);
      }
      if (Date.now() > end + 60_000) (n.done = true), (changed = true);
      return JSON.stringify(n);
    });
    if (changed) writeFileSync(NOTES, out.join("\n") + "\n");
  }, 60_000).unref();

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
        // extra wallets for multi-wallet buys: replace the saved list when given
        const extraRaw = String(j.tradeExtraKeys ?? "").split(/\s+/).filter(Boolean);
        const extra = extraRaw.map((k) => Trader.parseKey(k));
        if (extra.some((k) => !k)) return send(res, 400, { error: "Extra buy wallets: one Solana private key per line", field: "s-xk" });
        const extraKps = [...new Map(extra.map((k) => [k!.publicKey.toBase58(), k!])).values()];
        const mainWallet = kp?.publicKey.toBase58() ?? trader.info(user).wallet;
        if (extraKps.length && !mainWallet) return send(res, 400, { error: "Save the trading wallet's key first, then the extra wallets", field: "s-k" });
        const notOwn = extraKps.map((k) => k.publicKey.toBase58()).filter((w) => !wallets.includes(w));
        if (notOwn.length) return send(res, 400, { error: `Extra buy wallets: add ${notOwn.join(", ")} to My wallets first`, field: "s-xk" });
        if (extraKps.some((k) => k.publicKey.toBase58() === mainWallet)) return send(res, 400, { error: "Extra buy wallets: that key is the trading wallet itself", field: "s-xk" });
        const maxBuySol = Number(j.maxBuySol), slippagePct = Number(j.slippagePct);
        if (j.maxBuySol !== undefined && !(maxBuySol > 0 && maxBuySol <= 10)) return send(res, 400, { error: "Max buy is between 0 and 10 SOL" });
        if (j.slippagePct !== undefined && !(slippagePct >= 1 && slippagePct <= 50)) return send(res, 400, { error: "Slippage is between 1% and 50%" });
        const autoSol = Number(j.autoSol), dailyCapSol = Number(j.dailyCapSol), senderTip = Number(j.senderTip);
        if (j.senderTip !== undefined && !SENDER_TIPS.includes(senderTip)) return send(res, 400, { error: "Unknown Sender tip" });
        if (j.autoSol !== undefined && !(autoSol > 0 && autoSol <= (j.maxBuySol !== undefined ? maxBuySol : trader.info(user).maxBuySol))) return send(res, 400, { error: "SOL per auto-buy must be above 0 and at most your max per buy" });
        if (j.dailyCapSol !== undefined && !(dailyCapSol > 0 && dailyCapSol <= 100)) return send(res, 400, { error: "Daily cap is between 0 and 100 SOL" });
        const exitWallets = j.exitWallets !== undefined ? [...new Set(String(j.exitWallets).split(/\s+/).filter(Boolean))] : null;
        if (exitWallets?.some((w) => !isAddress(w))) return send(res, 400, { error: "Exit rules: one wallet address per line", field: "x-w" });
        const stopPct = Number(j.exitStopPct ?? 0);
        // a page still open from before take-profit steps sends one step as exitTpX and exitTpPct
        const rawSteps: any[] = Array.isArray(j.exitSteps) ? j.exitSteps : j.exitTpX ? [{ x: j.exitTpX, pct: j.exitTpPct }] : [];
        const exitSteps = rawSteps.map((x) => ({ x: Number(x?.x), pct: Number(x?.pct) })).sort((a, b) => a.x - b.x);
        if (exitWallets) {
          if (exitSteps.length > 10) return send(res, 400, { error: "Exit rules: at most 10 take profit steps" });
          if (exitSteps.some((x) => !(x.x > 1 && x.x <= 1000))) return send(res, 400, { error: "Take profit is a multiple above 1, like 2" });
          if (exitSteps.some((x) => !(x.pct >= 1 && x.pct <= 100))) return send(res, 400, { error: "Sell at take profit is 1 to 100%" });
          if (exitSteps.some((x, i) => i > 0 && x.x === exitSteps[i - 1].x)) return send(res, 400, { error: "Two take profit steps have the same multiple" });
          if (exitSteps.reduce((a, x) => a + x.pct, 0) > 100) return send(res, 400, { error: "Take profit steps sell more than 100% of the position" });
          if (!(stopPct >= 0 && stopPct <= 99)) return send(res, 400, { error: "Stop is 0 (no stop) to 99% below entry", field: "x-s" });
        }
        const minHolders = Number(j.minHolders);
        if (j.minHolders !== undefined && !(Number.isInteger(minHolders) && minHolders >= 0 && minHolders <= 1000)) return send(res, 400, { error: "Min holders is a whole number from 0 to 1000", field: "a-hold" });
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
        else trader.set(user, { key: kp ?? undefined, extraKeys: extraKps.length ? extraKps : j.tradeExtraRemove === true ? [] : undefined, maxBuySol: j.maxBuySol !== undefined ? maxBuySol : undefined, slippagePct: j.slippagePct !== undefined ? slippagePct : undefined, enabled: typeof j.tradeEnabled === "boolean" ? j.tradeEnabled : undefined,
          auto: typeof j.auto === "boolean" ? j.auto : undefined, followSells: typeof j.followSells === "boolean" ? j.followSells : undefined, skipRisky: typeof j.skipRisky === "boolean" ? j.skipRisky : undefined,
          checklist: typeof j.checklist === "boolean" ? j.checklist : undefined, minHolders: j.minHolders !== undefined ? minHolders : undefined, exitRule: exitWallets ? { wallets: exitWallets, steps: exitSteps, stopPct, restAtEntry: j.exitRestAtEntry === true } : undefined,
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
        if (url.pathname === "/api/trade" && j.multi === true) {
          try {
            const pct = Number(j.amount);
            if (side === "sell" && !(pct > 0 && pct <= 100)) throw new Error("Choose how much to sell");
            const results = side === "buy" ? await trader.multiBuy(user, mint, Number(j.amount)) : await trader.multiSell(user, mint, pct);
            return send(res, 200, { ok: results.some((r) => r.ok), results });
          } catch (e: any) {
            return send(res, 200, { ok: false, error: e.message });
          }
        }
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
        const r = engine.check(mint, user);
        // name and social links from the token's metadata file (cached; don't wait long for it)
        const meta = await Promise.race([nameOf(mint), new Promise<null>((ok) => setTimeout(() => ok(null), 1_500))]);
        const links = meta ? { twitter: meta.twitter, telegram: meta.telegram, website: meta.website, description: meta.description } : null;
        if (!r) return send(res, 200, { mint, unknown: true, name: meta?.name ?? "", symbol: meta?.symbol ?? "", links });
        return send(res, 200, { ...r, name: r.name || meta?.name || "", symbol: meta?.symbol || r.symbol, links });
      }
      case "/api/bigwallets": {
        const mint = (url.searchParams.get("mint") ?? "").trim();
        if (!isAddress(mint)) return send(res, 400, { error: "not a Solana address" });
        const tok = engine.book.get(mint);
        return send(res, 200, { mint, symbol: tok?.symbol ?? "", name: tok?.name ?? "", hasKey: engine.hasGmgnKey(user), ...(await engine.bigWallets(user, mint)) });
      }
      case "/api/chart": {
        const mint = (url.searchParams.get("mint") ?? "").trim();
        if (!isAddress(mint)) return send(res, 400, { error: "not a Solana address" });
        return send(res, 200, engine.chart(mint, user) ?? { trades: [], feed: [], marks: [] });
      }
      case "/api/tokens": {
        return send(res, 200, { solUsd: engine.solUsd, ...engine.tokenList(filtersFrom(Object.fromEntries(url.searchParams)), user) });
      }
      case "/api/note": {
        // "I'd buy this": the token's state at this moment, to test the user's picks later
        if (req.method !== "POST" || !String(req.headers["content-type"]).startsWith("application/json")) return send(res, 400, { error: "POST JSON" });
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "wrong origin" });
        const j = JSON.parse(await body(req));
        const mint = String(j.mint ?? "").trim();
        if (!isAddress(mint)) return send(res, 400, { error: "not a Solana address" });
        const c = engine.check(mint);
        const note = { t: Date.now(), user, mint, symbol: c?.symbol ?? "", text: String(j.text ?? "").trim().slice(0, 300), summary: c?.summary ?? null };
        appendFileSync(NOTES, JSON.stringify(note) + "\n");
        log.info(`web: ${user} noted ${mint}`);
        return send(res, 200, { ok: true });
      }
      case "/api/notes": {
        const mine = !existsSync(NOTES) ? [] : readFileSync(NOTES, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((n) => n.user === user);
        const notes = mine.slice(-30).reverse().map((n) => ({ t: n.t, mint: n.mint, symbol: n.symbol, text: n.text, mcap: n.summary?.mcap ?? null, nowMcap: engine.check(n.mint)?.summary.mcap ?? null,
          hi1h: n.hi1h ?? null, lo1h: n.lo1h ?? null, done: !!n.done }));
        return send(res, 200, { notes, total: mine.length });
      }
      case "/api/presets": {
        // saved token-list filters; with alert on, a new matching token sends an alert
        if (req.method === "POST") {
          if (!String(req.headers["content-type"]).startsWith("application/json")) return send(res, 400, { error: "POST JSON" });
          const origin = req.headers.origin;
          if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "wrong origin" });
          const j = JSON.parse(await body(req));
          const list = (Array.isArray(j.presets) ? j.presets : []).slice(0, 20).map((p: any) => ({
            id: String(p.id ?? "").slice(0, 20) || Math.random().toString(36).slice(2, 10), name: String(p.name ?? "").trim().slice(0, 40) || "preset", alert: !!p.alert,
            filters: Object.fromEntries(Object.entries(p.filters ?? {}).filter(([k, v]) => /^[a-zA-Z]{1,20}$/.test(k) && typeof v === "string").slice(0, 30).map(([k, v]) => [k, (v as string).slice(0, 60)])),
          }));
          presets[user] = list;
          writeFileSync(PRESETS, JSON.stringify(presets, null, 2));
          for (const p of list) if (!presetSeen.has(`${user}:${p.id}`)) presetSeen.set(`${user}:${p.id}`, null); // first run only records what matches now
          return send(res, 200, { presets: list });
        }
        return send(res, 200, { presets: presets[user] ?? [] });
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

// Checker bot texts in English and Simplified Chinese (Telegram HTML).
import { esc } from "../notify";
import type { Summary } from "./tokens";

export type Lang = "en" | "zh";

const sign = (x: number, d = 0) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;
const pctOf = (x: number | null) => (x === null ? "–" : `${sign(x * 100)}%`);
const p1 = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const sol = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));
const usd = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${x.toFixed(0)}`);

function dur(ms: number, lang: Lang): string {
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (lang === "zh") return d ? `${d}天${h % 24}小时` : h ? `${h}小时${m % 60}分` : `${m}分钟`;
  return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}

const T = {
  en: {
    welcome:
      "👋 <b>Pump.fun Token Checker</b>\n\n" +
      "Send me a pump.fun token address (or a pump.fun / GMGN / DexScreener link) and I'll check it:\n" +
      "• launch bundles and snipers\n• dev and top holders\n• profitable (\"smart\") wallets holding or selling\n• selling pressure right now\n\n" +
      "Tap 🔔 <b>Watch</b> on a report and I'll message you when a dump starts, a smart wallet sells, or the dev sells.\n\n" +
      "Commands: /check &lt;address&gt; · /list · /unwatch &lt;address&gt; · /lang\n\n" +
      "<i>Information only, not financial advice. Most pump.fun tokens go to zero. Trade buttons may be referral links.</i>",
    notFound: "🤷 No pump.fun trades seen for this token in the last 24 h. I only cover pump.fun tokens (bonding curve, and PumpSwap for watched tokens).",
    badAddress: "Send a token address, e.g. /check 7xKX…pump",
    tooFast: "⏳ Too many checks, wait a minute.",
    watched: (s: string) => `🔔 Watching ${s}. I'll alert you on dumps, smart-wallet sells and dev sells.`,
    alreadyWatched: (s: string) => `🔔 Already watching ${s}.`,
    unwatched: (s: string) => `🔕 Stopped watching ${s}.`,
    watchFull: (n: number) => `Watchlist full (${n} tokens). Remove one with /unwatch first.`,
    listEmpty: "Your watchlist is empty. Check a token and tap 🔔 Watch.",
    listTitle: "🔔 <b>Your watchlist</b>",
    langSet: "Language: English",
    btnWatch: "🔔 Watch",
    btnUnwatch: "🔕 Unwatch",
    btnRefresh: "🔄 Refresh",
    mcap: "Mcap",
    ath: "ATH",
    curve: "Curve",
    migrated: "Migrated to PumpSwap",
    age: "Age",
    ageUnknown: "launch not seen",
    holders: (n: number, t10: string, t1: string) => `👥 Holders ${n} · Top 10 ${t10}% · Top 1 ${t1}%`,
    holdersNone: "👥 Holders: unknown (launch not seen)",
    smartSold: (sold: number) => `🧠 Smart wallets: ${sold} sold in the last hour`,
    notLive: "📡 Migrated and not watched: price fetched now, but recent flows are not tracked. I follow this pool for 30 min; tap 🔄 Refresh in a minute, or 🔔 Watch.",
    devNone: "👨‍💻 Dev: unknown (launch not seen)",
    dev: (hold: string, bought: string, soldSol: number) =>
      `👨‍💻 Dev: bought ${bought}%, holds ${hold}%` + (soldSol > 0 ? `, sold ${sol(soldSol)} SOL` : ""),
    bundleNone: "📦 Launch bundle: unknown (launch not seen)",
    bundle: (n: number, bought: string, hold: string) =>
      n ? `📦 Launch bundle: ${n} wallets held ${bought}% after the first second, ${hold}% now` : "📦 Launch bundle: none",
    smart: (n: number, pct: string, sold: number) =>
      `🧠 Smart wallets: ${n} holding (${pct}%)` + (sold ? ` · ${sold} sold in the last hour` : ""),
    flow: (b: string, s: string) => `🔁 Last 5 min: bought ${b} · sold ${s} SOL`,
    pressure: (net: number, level: 0 | 1 | 2) =>
      `🌊 Last 60 s: net ${sign(net, 2)} SOL → ` + ["✅ calm", "⚠️ selling", "🚨 <b>DUMP</b>"][level],
    risks: "⚠️ <b>Risks</b>",
    noRisks: "✅ No major red flags in the data I see.",
    rTop10: (x: string) => `Top 10 holders own ${x}%`,
    rBundle: (x: string) => `Launch bundle still holds ${x}%`,
    rDev: (x: string) => `Dev holds ${x}%`,
    rDevSold: "Dev has sold",
    rSmartSold: (n: number) => `${n} smart wallets sold in the last hour`,
    rDump: "Heavy selling right now",
    rDown: (x: string) => `Down ${x}% in the last hour`,
    rNew: "Very new token (< 10 min)",
    rFromAth: (x: string) => `${x}% below its high`,
    footer: (since: string) => `<i>Based on trades seen since ${since} (transfers are invisible). Not financial advice.</i>`,
    aDump: (net: number, mcap: number, ch: string) => `🚨 <b>DUMP</b>: net selling ${sol(-net)} SOL in 60 s · mcap ${sol(mcap)} SOL · 5m ${ch}`,
    aSmart: (pnl: number, wr: number, share: number, s: number) =>
      `🧠 <b>Smart wallet selling</b>: a wallet with ${sign(pnl, 0)} SOL profit (${(wr * 100).toFixed(0)}% wins) sold ${(share * 100).toFixed(0)}% of its bag (${sol(s)} SOL)`,
    aDev: (s: number, hold: string) => `👨‍💻 <b>Dev selling</b>: sold ${sol(s)} SOL, now holds ${hold}%`,
    aMigrated: "🎓 <b>Migrated</b> to PumpSwap",
    statsTitle: "📊 <b>Checker stats</b>",
  },
  zh: {
    welcome:
      "👋 <b>Pump.fun 代币检测</b>\n\n" +
      "发送 pump.fun 代币地址（或 pump.fun / GMGN / DexScreener 链接），我来检测：\n" +
      "• 开盘捆绑与狙击钱包\n• 开发者与前十持有人\n• 盈利（\"聪明钱\"）钱包的持仓与卖出\n• 当前抛压\n\n" +
      "在报告上点 🔔 <b>监控</b>，出现砸盘、聪明钱卖出或开发者卖出时我会通知你。\n\n" +
      "命令：/check &lt;地址&gt; · /list · /unwatch &lt;地址&gt; · /lang\n\n" +
      "<i>仅供参考，不构成投资建议。大多数 pump.fun 代币最终归零。交易按钮可能是推荐链接。</i>",
    notFound: "🤷 过去 24 小时没有看到该代币的 pump.fun 交易。本机器人只覆盖 pump.fun 代币（内盘，以及已监控代币的 PumpSwap）。",
    badAddress: "请发送代币地址，例如 /check 7xKX…pump",
    tooFast: "⏳ 查询太频繁，请稍等一分钟。",
    watched: (s: string) => `🔔 已开始监控 ${s}。出现砸盘、聪明钱卖出、开发者卖出时会通知你。`,
    alreadyWatched: (s: string) => `🔔 已在监控 ${s}。`,
    unwatched: (s: string) => `🔕 已停止监控 ${s}。`,
    watchFull: (n: number) => `监控列表已满（${n} 个）。请先用 /unwatch 移除一个。`,
    listEmpty: "监控列表为空。检测一个代币后点 🔔 监控。",
    listTitle: "🔔 <b>我的监控列表</b>",
    langSet: "语言：中文",
    btnWatch: "🔔 监控",
    btnUnwatch: "🔕 取消监控",
    btnRefresh: "🔄 刷新",
    mcap: "市值",
    ath: "最高",
    curve: "内盘进度",
    migrated: "已迁移到 PumpSwap",
    age: "年龄",
    ageUnknown: "未看到开盘",
    holders: (n: number, t10: string, t1: string) => `👥 持有人 ${n} · 前十 ${t10}% · 第一 ${t1}%`,
    holdersNone: "👥 持有人：未知（未看到开盘）",
    smartSold: (sold: number) => `🧠 聪明钱：近 1 小时 ${sold} 个卖出`,
    notLive: "📡 已迁移且未监控：价格为实时获取，但近期买卖数据未跟踪。接下来 30 分钟我会跟踪该池子；稍后点 🔄 刷新，或点 🔔 监控。",
    devNone: "👨‍💻 开发者：未知（未看到开盘）",
    dev: (hold: string, bought: string, soldSol: number) =>
      `👨‍💻 开发者：买入 ${bought}%，持有 ${hold}%` + (soldSol > 0 ? `，已卖出 ${sol(soldSol)} SOL` : ""),
    bundleNone: "📦 开盘捆绑：未知（未看到开盘）",
    bundle: (n: number, bought: string, hold: string) =>
      n ? `📦 开盘捆绑：${n} 个钱包第一秒后持有 ${bought}%，现在持有 ${hold}%` : "📦 开盘捆绑：无",
    smart: (n: number, pct: string, sold: number) =>
      `🧠 聪明钱：${n} 个持有（${pct}%）` + (sold ? ` · 近 1 小时 ${sold} 个卖出` : ""),
    flow: (b: string, s: string) => `🔁 近 5 分钟：买入 ${b} · 卖出 ${s} SOL`,
    pressure: (net: number, level: 0 | 1 | 2) =>
      `🌊 近 60 秒：净 ${sign(net, 2)} SOL → ` + ["✅ 平稳", "⚠️ 有抛压", "🚨 <b>砸盘</b>"][level],
    risks: "⚠️ <b>风险</b>",
    noRisks: "✅ 在我看到的数据中没有明显风险。",
    rTop10: (x: string) => `前十持有 ${x}%`,
    rBundle: (x: string) => `开盘捆绑钱包仍持有 ${x}%`,
    rDev: (x: string) => `开发者持有 ${x}%`,
    rDevSold: "开发者已卖出",
    rSmartSold: (n: number) => `近 1 小时 ${n} 个聪明钱卖出`,
    rDump: "当前抛压很大",
    rDown: (x: string) => `近 1 小时下跌 ${x}%`,
    rNew: "非常新的代币（不到 10 分钟）",
    rFromAth: (x: string) => `比最高点低 ${x}%`,
    footer: (since: string) => `<i>基于 ${since} 以来看到的交易（看不到转账）。不构成投资建议。</i>`,
    aDump: (net: number, mcap: number, ch: string) => `🚨 <b>砸盘</b>：60 秒净卖出 ${sol(-net)} SOL · 市值 ${sol(mcap)} SOL · 5 分钟 ${ch}`,
    aSmart: (pnl: number, wr: number, share: number, s: number) =>
      `🧠 <b>聪明钱卖出</b>：一个盈利 ${sign(pnl, 0)} SOL（胜率 ${(wr * 100).toFixed(0)}%）的钱包卖出了 ${(share * 100).toFixed(0)}% 持仓（${sol(s)} SOL）`,
    aDev: (s: number, hold: string) => `👨‍💻 <b>开发者卖出</b>：卖出 ${sol(s)} SOL，现持有 ${hold}%`,
    aMigrated: "🎓 <b>已迁移</b>到 PumpSwap",
    statsTitle: "📊 <b>机器人统计</b>",
  },
};

export const t = (lang: Lang) => T[lang];

export const tokenTitle = (name: string, symbol: string, mint: string) =>
  `<b>${esc(name || symbol || mint.slice(0, 6))}</b>${symbol ? ` ($${esc(symbol)})` : ""}`;

/** The full token report. */
export function report(lang: Lang, name: string, symbol: string, mint: string, s: Summary, solUsd: number): string {
  const L = T[lang];
  const level: 0 | 1 | 2 = -s.net60s >= s.dumpAt ? 2 : -s.net60s >= s.dumpAt / 2 ? 1 : 0;
  const lines = [
    `🔎 ${tokenTitle(name, symbol, mint)}`,
    `<code>${mint}</code>`,
    `💰 ${L.mcap} <b>${sol(s.mcap)} SOL</b>${solUsd ? ` (~${usd(s.mcap * solUsd)})` : ""} · ${L.ath} ${sol(s.ath)} SOL`,
    (s.live ? `📈 5m ${pctOf(s.change5m)} · 1h ${pctOf(s.change1h)} · ` : "") +
      (s.migrated ? `🎓 ${L.migrated}` : `${L.curve} ${(s.progress * 100).toFixed(0)}%`),
    `⏱ ${L.age} ${s.ageMs === null ? L.ageUnknown : dur(s.ageMs, lang)}`,
    s.launchSeen ? L.holders(s.holders, p1(s.top10), p1(s.top1)) : L.holdersNone,
    s.dev ? L.dev(p1(s.dev.holdPct), p1(s.dev.boughtPct), s.dev.soldSol) : L.devNone,
    s.bundle ? L.bundle(s.bundle.wallets, p1(s.bundle.launchPct), p1(s.bundle.holdPct)) : L.bundleNone,
    s.launchSeen ? L.smart(s.smart.holding, p1(s.smart.holdPct), s.smart.sold1h) : L.smartSold(s.smart.sold1h),
    ...(s.live ? [L.flow(sol(s.buy5m), sol(s.sell5m)), L.pressure(s.net60s, level)] : [L.notLive]),
  ];
  const risks: string[] = [];
  if (s.launchSeen && s.top10 >= 30) risks.push(L.rTop10(p1(s.top10)));
  if (s.bundle && s.bundle.holdPct >= 10) risks.push(L.rBundle(p1(s.bundle.holdPct)));
  if (s.dev && s.dev.holdPct >= 5) risks.push(L.rDev(p1(s.dev.holdPct)));
  if (s.dev && s.dev.soldSol > 0) risks.push(L.rDevSold);
  if (s.smart.sold1h >= 2) risks.push(L.rSmartSold(s.smart.sold1h));
  if (s.live && level === 2) risks.push(L.rDump);
  if (s.live && s.change1h !== null && s.change1h <= -0.5) risks.push(L.rDown((-s.change1h * 100).toFixed(0)));
  if (s.mcap <= s.ath * 0.4) risks.push(L.rFromAth(((1 - s.mcap / s.ath) * 100).toFixed(0)));
  if (s.ageMs !== null && s.ageMs < 10 * 60_000) risks.push(L.rNew);
  lines.push("", risks.length ? `${L.risks}\n` + risks.map((r) => `• ${r}`).join("\n") : L.noRisks);
  lines.push("", L.footer(new Date(s.watchedSince).toISOString().slice(0, 16).replace("T", " ") + " UTC"));
  return lines.join("\n");
}

export const fmtChange = pctOf;
export const fmtPct = p1;

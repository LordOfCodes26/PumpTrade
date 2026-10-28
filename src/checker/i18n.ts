// Checker bot texts in English and Simplified Chinese (Telegram HTML), and the token report.
import { esc } from "../notify";
import type { ChainInfo, DexInfo, Socials } from "./enrich";
import type { Summary, Tag } from "./tokens";

export type Lang = "en" | "zh";

const sign = (x: number, d = 0) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;
const pctOf = (x: number | null) => (x === null ? "–" : `${sign(x * 100)}%`);
const p1 = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const sol = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));
const usd = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${x.toFixed(0)}`);
const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

function dur(ms: number, lang: Lang): string {
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (lang === "zh") return d ? `${d}天${h % 24}小时` : h ? `${h}小时${m % 60}分` : `${m}分钟`;
  return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}

const TAG_ICON: Record<Tag, string> = { dev: "👨‍💻", bundle: "📦", sniper: "🎯", smart: "🧠" };
// dump risk (signal lab model, well calibrated): >= 25% is 5x the all-token rate (5%), but near the rate of tokens at 60+ SOL (40%)
export const RISK_HIGH = 0.25;
export const HIT_MCAP = 60; // SOL: channel dump-warning hits rate tokens here (channel.ts)
const RISK_WARN = 0.1;
const pct0 = (x: number) => `${Math.round(x * 100)}%`;
// share of moments that halved within 5 min, by market cap (signal lab points, 2026-10-27): small tokens
// rarely halve (it would take them below launch), at 60+ SOL about 40% do
export const typicalDump = (mcap: number) => (mcap >= 60 ? 0.4 : mcap >= 45 ? 0.07 : 0.01);
const riskIcon = (x: number) => (x >= RISK_HIGH ? "🚨" : x >= RISK_WARN ? "⚠️" : "✅");
const LEVEL = { en: ["✅ calm", "⚠️ selling", "🚨 <b>DUMP</b>"], zh: ["✅ 平稳", "⚠️ 有抛压", "🚨 <b>砸盘</b>"] };

const T = {
  en: {
    welcome:
      "👋 <b>Pump.fun Token Checker</b>\n\n" +
      "Send me a pump.fun token address (or a pump.fun / GMGN / DexScreener link) and I'll check it:\n" +
      "• launch bundles and snipers\n• the dev: holdings, sells and how many tokens they launched\n• top holders\n" +
      "• smart wallets (profitable in the last 7 days, $10K+ in SOL) buying or selling\n• volume, price moves and selling pressure right now\n" +
      "• <b>dump risk</b>: the chance it halves in the next 5 minutes, from a model tested on 100K+ past moments\n\n" +
      "Tap 🔔 <b>Watch</b> on a report and I'll message you when a dump starts, the dump risk turns high, a smart wallet sells, or the dev sells.\n\n" +
      "👥 Add me to your group: I reply to pump.fun addresses posted there with a short check.\n\n" +
      "Commands: /check &lt;address&gt; · /list · /unwatch &lt;address&gt; · /lang\n\n" +
      "<i>Information only, not financial advice. Most pump.fun tokens go to zero. Trade buttons may be referral links.</i>",
    notFound: "🤷 I can't find this token: no pump.fun trades in the last 24 h and nothing on DexScreener. Is it a pump.fun token address?",
    badAddress: "Send a token address, e.g. /check 7xKX…pump",
    tooFast: "⏳ Too many checks, wait a minute.",
    watched: (s: string) => `🔔 Watching ${s}. I'll alert you on dumps, high dump risk, smart-wallet sells and dev sells.`,
    alreadyWatched: (s: string) => `🔔 Already watching ${s}.`,
    unwatched: (s: string) => `🔕 Stopped watching ${s}.`,
    watchFull: (n: number) => `Watchlist full (${n} tokens). Remove one with /unwatch first.`,
    listEmpty: "Your watchlist is empty. Check a token and tap 🔔 Watch.",
    listTitle: "🔔 <b>Your watchlist</b>",
    langSet: "Language: English",
    btnWatch: "🔔 Watch",
    btnUnwatch: "🔕 Unwatch",
    btnRefresh: "🔄 Refresh",
    btnFull: "📋 Full report",
    // groups
    groupHello: (bot: string) =>
      `👋 Thanks for adding me! When someone posts a pump.fun token address here, I reply with a short check: dump risk, launch bundles, dev and top holders. Tap 📋 <b>Full report</b> for the rest.\n\nAdmins: /auto off stops the automatic checks, /check &lt;address&gt; always works. Alerts for watched tokens: open @${bot}.`,
    autoOn: "✅ Automatic checks are on: I reply to pump.fun addresses posted here.",
    autoOff: "⏸ Automatic checks are off. /check &lt;address&gt; still works; /auto on turns them back on.",
    adminOnly: "Only group admins can change this.",
    cardLaunch: (bundle: string, dev: string, top10: string) => `📦 bundle ${bundle}% · 👨‍💻 dev ${dev}% · top 10 ${top10}%`,
    cardNoLaunch: "launch not seen: holders unknown",
    cardRisk: (x: number) => `${riskIcon(x)} dump risk ${pct0(x)} (5 min)`,
    // report
    noSocials: "🔗 No socials",
    sMarket: "📊 <b>Market</b>",
    sHolders: "👥 <b>Holders</b>",
    sActivity: "🌊 <b>Activity</b>",
    mcap: (m: string, u: string, ath: string) => `💰 Mcap <b>${m}</b>${u}${ath}`,
    athOf: (a: string, off: string) => ` · ATH ${a} SOL (${off})`,
    vol: (h1: string, h24: string, tx: string) => `💵 Volume 1h ${h1} · 24h ${h24}${tx}`,
    txns: (b: number, s: number) => ` · 24h ${b} buys / ${s} sells`,
    age: (a: string, est: boolean) => `⏱ Age ${a}${est ? " (estimated)" : ""}`,
    curve: (p: string) => `Curve ${p}%`,
    migrated: "🎓 Migrated to PumpSwap",
    holders: (n: number, t10: string, t1: string) => `Holders ${n} · Top 10 ${t10}% · Top 1 ${t1}%`,
    top5: "Top 5:",
    colon: ": ",
    comma: ", ",
    legend: "👨‍💻 dev · 📦 bundle · 🎯 sniper · 🧠 smart wallet",
    noLaunch: "<i>Launch not seen (launched before I started watching), so holders, bundles and snipers are unknown.</i>",
    dev: (w: string) => `👨‍💻 Dev <code>${w}</code>`,
    devTrades: (bought: string, sold: number) => `bought ${bought}%` + (sold > 0 ? `, sold ${sol(sold)} SOL` : ", hasn't sold"),
    devHolds: (x: string) => `holds ${x}%`,
    devHistory: (n: number, mig: number, best: string) => `   History: ${n} launches in the last days, ${mig} migrated, best ${best} SOL`,
    devFirst: "   History: no other launches seen",
    bundle: (n: number, a: string, b: string) => (n ? `📦 Bundle (1st second): ${n} wallets held ${a}%, ${b}% now` : "📦 Bundle (1st second): none"),
    snipers: (n: number, a: string, b: string) => (n ? `🎯 Snipers (first 10 s): ${n} wallets held ${a}%, ${b}% now` : "🎯 Snipers (first 10 s): none"),
    smart: (n: number, pct: string, b: number, s: number) => `🧠 Smart wallets: ${n} holding (${pct}%) · last hour ${b} bought / ${s} sold`,
    smartSold: (b: number, s: number) => `🧠 Smart wallets, last hour: ${b} bought / ${s} sold`,
    flow5: (b: number, bs: string, s: number, ss: string) => `Last 5 min: ${b} buys ${bs} SOL / ${s} sells ${ss} SOL`,
    flow1h: (n: number, bb: string, bs: string) => `Last hour: ${n} traders · biggest buy ${bb} / sell ${bs} SOL`,
    pressure: (net: number, level: number) => `Last 60 s: net ${sign(net, 2)} SOL → ${LEVEL.en[level]}`,
    dumpRisk: (x: number, mcap: number) => `${riskIcon(x)} Dump risk: ${pct0(x)} chance it halves in the next 5 min (typical at this market cap: ${pct0(typicalDump(mcap))})`,
    notLive: "📡 Migrated and not watched: price is current, but recent flows aren't tracked. I'll follow this pool for 30 min; tap 🔄 Refresh in a minute, or 🔔 Watch.",
    noFlows: "<i>No trades of this token in the last 24 h on my stream.</i>",
    risks: "⚠️ <b>Risks</b>",
    noRisks: "✅ No major red flags in the data I see.",
    partialNoRisks: "ℹ️ No red flags in what I could check (partial check: launch not seen).",
    rSerial: (n: number, mig: number) => `Dev launched ${n} tokens recently, ${mig} migrated`,
    rTop10: (x: string) => `Top 10 holders own ${x}%`,
    rBundle: (x: string) => `Launch bundle still holds ${x}%`,
    rSnipers: (x: string) => `Snipers still hold ${x}%`,
    rDev: (x: string) => `Dev holds ${x}%`,
    rDevSold: (x: string) => `Dev has sold ${x} SOL`,
    rSmartSold: (n: number) => `${n} smart wallets sold in the last hour`,
    rDump: "Heavy selling right now",
    rDumpRisk: (x: string) => `High dump risk: ${x} chance it halves within 5 min`,
    rDown: (x: string) => `Down ${x}% in the last hour`,
    rFromAth: (x: string) => `${x}% below its high`,
    rNew: "Very new token (&lt; 10 min)",
    rNoSocials: "No socials (no Twitter, Telegram or website)",
    footer: (since: string) => `<i>Holder data from trades seen since ${since} (transfers are invisible). Not financial advice.</i>`,
    // alerts
    aDump: (net: number, mcap: number, ch: string) => `🚨 <b>DUMP</b>: net selling ${sol(-net)} SOL in 60 s · mcap ${sol(mcap)} SOL · 5m ${ch}`,
    aSmart: (pnl: number, wr: number, share: number, s: number) =>
      `🧠 <b>Smart wallet selling</b>: a wallet with ${sign(pnl, 0)} SOL profit (${(wr * 100).toFixed(0)}% wins) sold ${(share * 100).toFixed(0)}% of its bag (${sol(s)} SOL)`,
    aDev: (s: number, hold: string) => `👨‍💻 <b>Dev selling</b>: sold ${sol(s)} SOL, now holds ${hold}%`,
    aMigrated: "🎓 <b>Migrated</b> to PumpSwap",
    aRisk: (x: number, mcap: number) => `🚨 <b>High dump risk</b>: ${pct0(x)} chance it halves within 5 min (typical at this market cap: ${pct0(typicalDump(mcap))})`,
    statsTitle: "📊 <b>Checker stats</b>",
    // channel posts
    chSoldOut: (s: number) => `🚨 <b>DEV SOLD OUT</b>: the dev sold nearly all of their tokens for ${sol(s)} SOL`,
    chGrads: (n: number, h: number) => `🎓 <b>${n} tokens graduated</b> to PumpSwap in the last ${h} h`,
    chDevHolds: (x: string) => `dev ${x}%`,
    chBundle: (x: string) => `bundle ${x}%`,
    chTop10: (x: string) => `top 10 ${x}%`,
    chMore: (n: number) => `…and ${n} more`,
    chCheck: "check",
    chCheckBtn: "🔍 Full check",
    chRecap: (day: string) => `📊 <b>pump.fun daily recap</b>, ${day} (UTC)`,
    chSmartSelling: (n: number, sold: number[]) =>
      `🧠 <b>SMART WALLETS SELLING</b>: ${n} smart wallets (profitable, $10K+ in SOL) sold half or more of their bags within 30 min (${sold.map(sol).join(" + ")} SOL)`,
    chRecapCounts: (launches: number, grads: number, rate: string, outs: number, smart: number) =>
      `🚀 Launches: ${launches}\n🎓 Graduated: ${grads} (${rate}%)\n🚨 Dev sell-outs on tokens with volume: ${outs}\n🧠 Tokens dumped by smart wallets: ${smart}`,
    chHit: (title: string, risk: number, from: number, to: number, secs: number) =>
      `🎯 <b>DUMP WARNING HIT</b>: ${title}\nOur model rated it ${pct0(risk)} dump risk at ${sol(from)} SOL market cap. ${secs < 90 ? `${secs} s` : `${Math.round(secs / 60)} min`} later it was at ${sol(to)} SOL (${sign((to / from - 1) * 100)}%).`,
    chHitRate: (warns: number, hits: number, calm: number, calmHits: number) =>
      `📉 Today, tokens reaching ${HIT_MCAP} SOL: ${warns} rated high dump risk, ${pct0(hits / Math.max(1, warns))} of them halved within 5 min. The other ${calm}: ${pct0(calmHits / Math.max(1, calm))}.`,
    chRunners: "🏆 <b>Highest market caps of the day's launches</b>",
    chRunner: (ath: string, off: string) => `ATH ${ath} SOL, now ${off}% below`,
    chFooter: (bot: string) => `🔍 Check any token before you buy: ${bot}\n<i>Not financial advice.</i>`,
  },
  zh: {
    welcome:
      "👋 <b>Pump.fun 代币检测</b>\n\n" +
      "发送 pump.fun 代币地址（或 pump.fun / GMGN / DexScreener 链接），我来检测：\n" +
      "• 开盘捆绑与狙击钱包\n• 开发者：持仓、卖出、发过多少币\n• 前几大持有人\n" +
      "• 聪明钱（近 7 天盈利且持有 1 万美元以上 SOL）的买入与卖出\n• 成交量、涨跌和当前抛压\n" +
      "• <b>砸盘风险</b>：未来 5 分钟腰斩的概率，模型经过 10 万多个历史时点检验\n\n" +
      "在报告上点 🔔 <b>监控</b>，出现砸盘、砸盘风险变高、聪明钱卖出或开发者卖出时我会通知你。\n\n" +
      "👥 把我拉进你的群：群里有人发 pump.fun 地址时，我会回复一份简短检测。\n\n" +
      "命令：/check &lt;地址&gt; · /list · /unwatch &lt;地址&gt; · /lang\n\n" +
      "<i>仅供参考，不构成投资建议。大多数 pump.fun 代币最终归零。交易按钮可能是推荐链接。</i>",
    notFound: "🤷 找不到该代币：过去 24 小时没有 pump.fun 交易，DexScreener 上也没有。确认是 pump.fun 代币地址吗？",
    badAddress: "请发送代币地址，例如 /check 7xKX…pump",
    tooFast: "⏳ 查询太频繁，请稍等一分钟。",
    watched: (s: string) => `🔔 已开始监控 ${s}。出现砸盘、砸盘风险高、聪明钱卖出、开发者卖出时会通知你。`,
    alreadyWatched: (s: string) => `🔔 已在监控 ${s}。`,
    unwatched: (s: string) => `🔕 已停止监控 ${s}。`,
    watchFull: (n: number) => `监控列表已满（${n} 个）。请先用 /unwatch 移除一个。`,
    listEmpty: "监控列表为空。检测一个代币后点 🔔 监控。",
    listTitle: "🔔 <b>我的监控列表</b>",
    langSet: "语言：中文",
    btnWatch: "🔔 监控",
    btnUnwatch: "🔕 取消监控",
    btnRefresh: "🔄 刷新",
    btnFull: "📋 完整报告",
    groupHello: (bot: string) =>
      `👋 感谢拉我进群！群里有人发 pump.fun 代币地址时，我会回复一份简短检测：砸盘风险、开盘捆绑、开发者和前十持有人。点 📋 <b>完整报告</b> 查看全部。\n\n管理员：/auto off 关闭自动检测，/check &lt;地址&gt; 始终可用。监控提醒请私聊 @${bot}。`,
    autoOn: "✅ 自动检测已开启：群里发 pump.fun 地址时我会回复。",
    autoOff: "⏸ 自动检测已关闭。/check &lt;地址&gt; 仍可用；/auto on 重新开启。",
    adminOnly: "只有群管理员可以修改此设置。",
    cardLaunch: (bundle: string, dev: string, top10: string) => `📦 捆绑 ${bundle}% · 👨‍💻 开发者 ${dev}% · 前十 ${top10}%`,
    cardNoLaunch: "未看到开盘：持有人未知",
    cardRisk: (x: number) => `${riskIcon(x)} 砸盘风险 ${pct0(x)}（5 分钟）`,
    noSocials: "🔗 无社交链接",
    sMarket: "📊 <b>行情</b>",
    sHolders: "👥 <b>持有人</b>",
    sActivity: "🌊 <b>交易动态</b>",
    mcap: (m: string, u: string, ath: string) => `💰 市值 <b>${m}</b>${u}${ath}`,
    athOf: (a: string, off: string) => ` · 最高 ${a} SOL（${off}）`,
    vol: (h1: string, h24: string, tx: string) => `💵 成交额 1小时 ${h1} · 24小时 ${h24}${tx}`,
    txns: (b: number, s: number) => ` · 24小时 买 ${b} / 卖 ${s} 笔`,
    age: (a: string, est: boolean) => `⏱ 年龄 ${a}${est ? "（估计）" : ""}`,
    curve: (p: string) => `内盘进度 ${p}%`,
    migrated: "🎓 已迁移到 PumpSwap",
    holders: (n: number, t10: string, t1: string) => `持有人 ${n} · 前十 ${t10}% · 第一 ${t1}%`,
    top5: "前五：",
    colon: "：",
    comma: "，",
    legend: "👨‍💻 开发者 · 📦 捆绑 · 🎯 狙击 · 🧠 聪明钱",
    noLaunch: "<i>未看到开盘（在我开始监控之前发行），持有人、捆绑和狙击数据未知。</i>",
    dev: (w: string) => `👨‍💻 开发者 <code>${w}</code>`,
    devTrades: (bought: string, sold: number) => `买入 ${bought}%` + (sold > 0 ? `，已卖出 ${sol(sold)} SOL` : "，未卖出"),
    devHolds: (x: string) => `持有 ${x}%`,
    devHistory: (n: number, mig: number, best: string) => `   历史：近几天发了 ${n} 个币，${mig} 个迁移，最高 ${best} SOL`,
    devFirst: "   历史：没看到其他发币",
    bundle: (n: number, a: string, b: string) => (n ? `📦 捆绑（第一秒）：${n} 个钱包持有 ${a}%，现在 ${b}%` : "📦 捆绑（第一秒）：无"),
    snipers: (n: number, a: string, b: string) => (n ? `🎯 狙击（前 10 秒）：${n} 个钱包持有 ${a}%，现在 ${b}%` : "🎯 狙击（前 10 秒）：无"),
    smart: (n: number, pct: string, b: number, s: number) => `🧠 聪明钱：${n} 个持有（${pct}%）· 近 1 小时 买 ${b} / 卖 ${s}`,
    smartSold: (b: number, s: number) => `🧠 聪明钱近 1 小时：买 ${b} / 卖 ${s}`,
    flow5: (b: number, bs: string, s: number, ss: string) => `近 5 分钟：买 ${b} 笔 ${bs} SOL / 卖 ${s} 笔 ${ss} SOL`,
    flow1h: (n: number, bb: string, bs: string) => `近 1 小时：${n} 个交易者 · 最大买 ${bb} / 卖 ${bs} SOL`,
    pressure: (net: number, level: number) => `近 60 秒：净 ${sign(net, 2)} SOL → ${LEVEL.zh[level]}`,
    dumpRisk: (x: number, mcap: number) => `${riskIcon(x)} 砸盘风险：未来 5 分钟腰斩的概率 ${pct0(x)}（此市值通常为 ${pct0(typicalDump(mcap))}）`,
    notLive: "📡 已迁移且未监控：价格为实时，但近期买卖未跟踪。接下来 30 分钟我会跟踪该池子；稍后点 🔄 刷新，或点 🔔 监控。",
    noFlows: "<i>过去 24 小时我没有看到该代币的交易。</i>",
    risks: "⚠️ <b>风险</b>",
    noRisks: "✅ 在我看到的数据中没有明显风险。",
    partialNoRisks: "ℹ️ 在可检测的数据中没有明显风险（部分检测：未看到开盘）。",
    rSerial: (n: number, mig: number) => `开发者近期发了 ${n} 个币，${mig} 个迁移`,
    rTop10: (x: string) => `前十持有 ${x}%`,
    rBundle: (x: string) => `开盘捆绑钱包仍持有 ${x}%`,
    rSnipers: (x: string) => `狙击钱包仍持有 ${x}%`,
    rDev: (x: string) => `开发者持有 ${x}%`,
    rDevSold: (x: string) => `开发者已卖出 ${x} SOL`,
    rSmartSold: (n: number) => `近 1 小时 ${n} 个聪明钱卖出`,
    rDump: "当前抛压很大",
    rDumpRisk: (x: string) => `砸盘风险高：5 分钟内腰斩的概率 ${x}`,
    rDown: (x: string) => `近 1 小时下跌 ${x}%`,
    rFromAth: (x: string) => `比最高点低 ${x}%`,
    rNew: "非常新的代币（不到 10 分钟）",
    rNoSocials: "没有社交链接（无推特、电报或网站）",
    footer: (since: string) => `<i>持有人数据基于 ${since} 以来看到的交易（看不到转账）。不构成投资建议。</i>`,
    aDump: (net: number, mcap: number, ch: string) => `🚨 <b>砸盘</b>：60 秒净卖出 ${sol(-net)} SOL · 市值 ${sol(mcap)} SOL · 5 分钟 ${ch}`,
    aSmart: (pnl: number, wr: number, share: number, s: number) =>
      `🧠 <b>聪明钱卖出</b>：一个盈利 ${sign(pnl, 0)} SOL（胜率 ${(wr * 100).toFixed(0)}%）的钱包卖出了 ${(share * 100).toFixed(0)}% 持仓（${sol(s)} SOL）`,
    aDev: (s: number, hold: string) => `👨‍💻 <b>开发者卖出</b>：卖出 ${sol(s)} SOL，现持有 ${hold}%`,
    aMigrated: "🎓 <b>已迁移</b>到 PumpSwap",
    aRisk: (x: number, mcap: number) => `🚨 <b>砸盘风险高</b>：5 分钟内腰斩的概率 ${pct0(x)}（此市值通常为 ${pct0(typicalDump(mcap))}）`,
    statsTitle: "📊 <b>机器人统计</b>",
    chSoldOut: (s: number) => `🚨 <b>开发者清仓</b>：开发者卖出了几乎全部代币，得到 ${sol(s)} SOL`,
    chGrads: (n: number, h: number) => `🎓 过去 ${h} 小时 <b>${n} 个代币毕业</b>到 PumpSwap`,
    chDevHolds: (x: string) => `开发者 ${x}%`,
    chBundle: (x: string) => `捆绑 ${x}%`,
    chTop10: (x: string) => `前十 ${x}%`,
    chMore: (n: number) => `……还有 ${n} 个`,
    chCheck: "检测",
    chCheckBtn: "🔍 完整检测",
    chRecap: (day: string) => `📊 <b>pump.fun 每日回顾</b>，${day}（UTC）`,
    chSmartSelling: (n: number, sold: number[]) =>
      `🧠 <b>聪明钱卖出</b>：${n} 个聪明钱钱包（盈利，持有 1 万美元以上 SOL）在 30 分钟内卖出了一半以上持仓（${sold.map(sol).join(" + ")} SOL）`,
    chRecapCounts: (launches: number, grads: number, rate: string, outs: number, smart: number) =>
      `🚀 发行：${launches}\n🎓 毕业：${grads}（${rate}%）\n🚨 有成交量的代币中开发者清仓：${outs}\n🧠 被聪明钱卖出的代币：${smart}`,
    chHit: (title: string, risk: number, from: number, to: number, secs: number) =>
      `🎯 <b>砸盘预警命中</b>：${title}\n我们的模型在市值 ${sol(from)} SOL 时给出 ${pct0(risk)} 的砸盘风险。${secs < 90 ? `${secs} 秒` : `${Math.round(secs / 60)} 分钟`}后市值为 ${sol(to)} SOL（${sign((to / from - 1) * 100)}%）。`,
    chHitRate: (warns: number, hits: number, calm: number, calmHits: number) =>
      `📉 今日市值达到 ${HIT_MCAP} SOL 的代币：${warns} 个被评为高砸盘风险，其中 ${pct0(hits / Math.max(1, warns))} 在 5 分钟内腰斩；其余 ${calm} 个：${pct0(calmHits / Math.max(1, calm))}。`,
    chRunners: "🏆 <b>当日发行代币的最高市值</b>",
    chRunner: (ath: string, off: string) => `最高 ${ath} SOL，现在低 ${off}%`,
    chFooter: (bot: string) => `🔍 买入前先检测：${bot}\n<i>不构成投资建议。</i>`,
  },
};

export const t = (lang: Lang) => T[lang];

export const tokenTitle = (name: string, symbol: string, mint: string) =>
  `<b>${esc(name || symbol || mint.slice(0, 6))}</b>${symbol ? ` ($${esc(symbol)})` : ""}`;

/** Everything one report can show; any part may be missing. */
export interface ReportData {
  mint: string;
  name: string;
  symbol: string;
  s: Summary | null; // our own trade data (null: no trades in our window)
  launchEstimated: boolean; // launch inferred from the first trade, not confirmed
  dex: DexInfo | null;
  chain: ChainInfo | null;
  socials: Socials | null;
  devHistory: [launched: number, migrated: number, bestMcap: number] | null;
  solUsd: number;
  now: number;
}

const safeUrl = (u: string) => (/^https?:\/\//i.test(u) ? u : `https://${u}`).replace(/"/g, "%22");

function socialsLine(lang: Lang, so: Socials | null): string | null {
  if (!so) return null;
  const parts: string[] = [];
  if (so.twitter) parts.push(`<a href="${esc(safeUrl(so.twitter))}">𝕏 Twitter</a>`);
  if (so.telegram) parts.push(`<a href="${esc(safeUrl(so.telegram))}">Telegram</a>`);
  if (so.website) parts.push(`<a href="${esc(safeUrl(so.website))}">${lang === "en" ? "Website" : "网站"}</a>`);
  return parts.length ? `🔗 ${parts.join(" · ")}` : T[lang].noSocials;
}

/** The full token report. */
export function report(lang: Lang, d: ReportData): string {
  const L = T[lang];
  const { s, dex } = d;
  const live = s !== null && s.live;
  const out: string[] = [`🔎 ${tokenTitle(d.name, d.symbol, d.mint)}`, `<code>${d.mint}</code>`];
  const so = socialsLine(lang, d.socials);
  if (so) out.push(so);

  // market
  const mcapSol = live ? s!.mcap : dex?.mcapUsd && d.solUsd ? dex.mcapUsd / d.solUsd : s?.mcap ?? null;
  out.push("", L.sMarket);
  if (mcapSol !== null) {
    const ath = s && s.ath >= mcapSol ? L.athOf(sol(s.ath), `${sign((mcapSol / s.ath - 1) * 100)}%`) : "";
    out.push(L.mcap(`${sol(mcapSol)} SOL`, d.solUsd ? ` (~${usd(mcapSol * d.solUsd)})` : "", ath));
  }
  const ch = (ours: number | null | undefined, theirs: number | undefined) =>
    live && ours !== null && ours !== undefined ? pctOf(ours) : theirs !== undefined ? pctOf(theirs / 100) : "–";
  out.push(`📈 5m ${ch(s?.change5m, dex?.change.m5)} · 1h ${ch(s?.change1h, dex?.change.h1)} · 6h ${ch(null, dex?.change.h6)} · 24h ${ch(null, dex?.change.h24)}`);
  if (dex && (dex.volUsd.h24 !== undefined || dex.txns24)) {
    out.push(L.vol(usd(dex.volUsd.h1 ?? 0), usd(dex.volUsd.h24 ?? 0), dex.txns24 ? L.txns(dex.txns24.buys, dex.txns24.sells) : ""));
  }
  const ageMs = s?.ageMs ?? (dex?.createdAt ? d.now - dex.createdAt : null);
  const stage = s?.migrated || dex?.migrated ? L.migrated : s ? L.curve((s.progress * 100).toFixed(0)) : "";
  out.push([ageMs !== null ? L.age(dur(ageMs, lang), d.launchEstimated && s?.ageMs !== null) : "", stage].filter(Boolean).join(" · "));

  // holders
  out.push("", L.sHolders);
  const risks: string[] = [];
  // an unconfirmed (estimated) launch may have the wrong dev: then only the chain's creator counts
  const ourDev = d.launchEstimated ? null : s?.dev ?? null;
  const devWallet = d.chain?.creator ?? ourDev?.wallet ?? null;
  if (s?.launchSeen) {
    out.push(L.holders(s.holders, p1(s.top10), p1(s.top1)));
    if (s.top.length) {
      out.push(L.top5 + (lang === "en" ? " " : "") + s.top.map((h) => `${p1(h.pct)}%${h.tags.length ? " " + h.tags.map((x) => TAG_ICON[x]).join("") : ""}`).join(" · "));
    }
  } else out.push(L.noLaunch);
  if (devWallet) {
    const hold = d.chain?.creatorHoldPct ?? ourDev?.holdPct ?? null; // the chain is exact, our tally misses transfers
    const parts = [ourDev ? L.devTrades(p1(ourDev.boughtPct), ourDev.soldSol) : "", hold !== null ? L.devHolds(p1(hold)) : ""].filter(Boolean);
    out.push(L.dev(short(devWallet)) + (parts.length ? L.colon + parts.join(L.comma) : ""));
    const h = d.devHistory;
    out.push(h ? L.devHistory(h[0], h[1], sol(h[2])) : L.devFirst);
    if (h && h[0] >= 5) risks.push(L.rSerial(h[0], h[1]));
    if (hold !== null && hold >= 5) risks.push(L.rDev(p1(hold)));
    if (ourDev && ourDev.soldSol >= 0.5) risks.push(L.rDevSold(sol(ourDev.soldSol)));
  }
  if (s?.launchSeen && s.bundle && s.snipers) {
    out.push(L.bundle(s.bundle.wallets, p1(s.bundle.launchPct), p1(s.bundle.holdPct)));
    out.push(L.snipers(s.snipers.wallets, p1(s.snipers.launchPct), p1(s.snipers.holdPct)));
    out.push(L.smart(s.smart.holding, p1(s.smart.holdPct), s.smart.bought1h, s.smart.sold1h));
    if (s.top10 >= 30) risks.push(L.rTop10(p1(s.top10)));
    if (s.bundle.holdPct >= 10) risks.push(L.rBundle(p1(s.bundle.holdPct)));
    if (s.snipers.holdPct >= 15) risks.push(L.rSnipers(p1(s.snipers.holdPct)));
  } else if (s) out.push(L.smartSold(s.smart.bought1h, s.smart.sold1h));
  if (s && s.smart.sold1h >= 2) risks.push(L.rSmartSold(s.smart.sold1h));
  if (s?.top.some((h) => h.tags.length)) out.push(`<i>${L.legend}</i>`);

  // activity
  out.push("", L.sActivity);
  if (!s) out.push(L.noFlows);
  else if (!live) out.push(L.notLive);
  else {
    const level = -s.net60s >= s.dumpAt ? 2 : -s.net60s >= s.dumpAt / 2 ? 1 : 0;
    out.push(L.flow5(s.buys5m, sol(s.buy5m), s.sells5m, sol(s.sell5m)));
    out.push(L.flow1h(s.traders1h, sol(s.bigBuy1h), sol(s.bigSell1h)));
    out.push(L.pressure(s.net60s, level));
    if (s.dumpRisk !== null) out.push(L.dumpRisk(s.dumpRisk, s.mcap));
    if (level === 2) risks.push(L.rDump);
    if (s.dumpRisk !== null && s.dumpRisk >= RISK_HIGH) risks.push(L.rDumpRisk(pct0(s.dumpRisk)));
    if (s.change1h !== null && s.change1h <= -0.5) risks.push(L.rDown((-s.change1h * 100).toFixed(0)));
    if (s.mcap <= s.ath * 0.4) risks.push(L.rFromAth(((1 - s.mcap / s.ath) * 100).toFixed(0)));
  }
  if (ageMs !== null && ageMs < 10 * 60_000) risks.push(L.rNew);
  if (d.socials && !d.socials.twitter && !d.socials.telegram && !d.socials.website) risks.push(L.rNoSocials);

  out.push("", risks.length ? `${L.risks}\n` + risks.map((r) => `• ${r}`).join("\n") : s?.launchSeen ? L.noRisks : L.partialNoRisks);
  if (s) out.push("", L.footer(new Date(s.watchedSince).toISOString().slice(0, 16).replace("T", " ") + " UTC"));
  return out.join("\n");
}

/** Short check for group chats: price, dump risk and the launch facts in three lines. */
export function card(lang: Lang, name: string, symbol: string, mint: string, s: Summary): string {
  const L = T[lang];
  const head = `🔍 ${tokenTitle(name, symbol, mint)} · ${sol(s.mcap)} SOL · 5m ${pctOf(s.change5m)}${s.migrated ? " · PumpSwap" : ""}`;
  const launch = s.launchSeen && s.bundle && s.dev ? L.cardLaunch(p1(s.bundle.holdPct), p1(s.dev.holdPct), p1(s.top10)) : L.cardNoLaunch;
  return [head, ...(s.dumpRisk !== null ? [L.cardRisk(s.dumpRisk)] : []), launch, `<code>${mint}</code>`].join("\n");
}

export const fmtChange = pctOf;
export const fmtPct = p1;

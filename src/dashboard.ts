// Live monitoring page served by the bot itself. Binds to 127.0.0.1 only (open it through VS Code
// port forwarding or an SSH tunnel). Read-only: no controls, no secrets in the state.
//   GET /            the page
//   GET /api/state   current state as JSON
//   GET /events      server-sent events: "state" every 2 s and immediately after a trade
import { createServer, type ServerResponse } from "node:http";
import { log } from "./log";

export type StateFn = () => unknown;

export class Dashboard {
  private clients = new Set<ServerResponse>();

  constructor(private getState: StateFn, host: string, port: number) {
    const server = createServer((req, res) => {
      const url = (req.url ?? "/").split("?")[0];
      if (url === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(PAGE);
      } else if (url === "/api/state") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(this.json());
      } else if (url === "/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(`event: state\ndata: ${this.json()}\n\n`);
        this.clients.add(res);
        req.on("close", () => this.clients.delete(res));
      } else {
        res.writeHead(404).end();
      }
    });
    server.on("error", (e) => log.warn(`dashboard: ${e.message}`));
    server.listen(port, host, () => log.info(`dashboard on http://${host}:${port}`));
    setInterval(() => this.push(), 2_000).unref();
  }

  private json(): string {
    return JSON.stringify(this.getState(), (_k, v) =>
      typeof v === "bigint" ? v.toString() : typeof v === "number" && !Number.isFinite(v) ? null : v);
  }

  /** Send the current state to every open page now (called after trades). */
  push(): void {
    if (!this.clients.size) return;
    const msg = `event: state\ndata: ${this.json()}\n\n`;
    for (const c of this.clients) c.write(msg);
  }
}

const PAGE = /* html */ `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PumpBot Monitor</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--mute:#69707d;--line:#e3e6ea;--up:#0a8f4e;--down:#c8372d;--accent:#3b5bdb;--chip:#eef1f5}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e7e9ee;--mute:#8b93a1;--line:#262b35;--up:#33c27f;--down:#ef6a5e;--accent:#7c95ff;--chip:#20252f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
h1{font-size:16px;margin:0 12px 0 0}.chip{background:var(--chip);border-radius:999px;padding:2px 10px;font-size:12px;color:var(--mute)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle}
main{padding:16px;display:grid;gap:16px;max-width:1300px;margin:0 auto}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;min-width:0}
.card h2{font-size:13px;margin:0 0 10px;color:var(--mute);font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.big{font-size:22px;font-weight:650;font-variant-numeric:tabular-nums}.sub{color:var(--mute);font-size:12px}
.up{color:var(--up)}.down{color:var(--down)}.num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
table{width:100%;border-collapse:collapse}td,th{padding:6px 6px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:12px;color:var(--mute);font-weight:600}.scroll{overflow-x:auto}
.feed{list-style:none;margin:0;padding:0;max-height:360px;overflow:auto}.feed li{padding:6px 0;border-bottom:1px solid var(--line)}
.tag{font-size:11px;background:var(--chip);border-radius:4px;padding:1px 6px;margin-right:4px;color:var(--mute)}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}svg{display:block;width:100%;height:56px;margin-top:8px}
.two{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(340px,1fr))}.empty{color:var(--mute);padding:8px 0}
</style></head><body>
<header><h1>PumpBot</h1><span class="chip">📝 paper trading</span><span class="chip" id="run">connecting…</span><span class="chip" id="health"></span><span class="chip" id="data"></span></header>
<main>
<div class="grid" id="books"></div>
<div class="card"><h2>Open positions</h2><div class="scroll"><table id="positions"></table></div></div>
<div class="two">
 <div class="card"><h2>Live feed</h2><ul class="feed" id="feed"></ul></div>
 <div class="card"><h2>Leader wallet</h2><ul class="feed" id="leader"></ul></div>
</div>
<div class="two">
 <div class="card"><h2>Callout watchlist (waiting for 2x)</h2><div class="scroll"><table id="watch"></table></div></div>
 <div class="card"><h2>Recent closed trades</h2><div class="scroll"><table id="trades"></table></div></div>
</div>
</main>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const sgn = (x, d = 4) => (x >= 0 ? "+" : "") + Number(x).toFixed(d);
const cls = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");
const dur = (s) => s < 60 ? Math.round(s) + "s" : s < 3600 ? Math.floor(s / 60) + "m" : Math.floor(s / 3600) + "h" + String(Math.floor(s % 3600 / 60)).padStart(2, "0") + "m";
const hhmm = (t) => new Date(t).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit", second: "2-digit"});
const coin = (mint, sym) => '<a href="https://pump.fun/coin/' + esc(mint) + '" target="_blank" rel="noopener">' + esc(sym || mint.slice(0, 6)) + "</a>";
function spark(pts, start) {
  if (!pts || pts.length < 2) return '<div class="sub" style="margin-top:8px">equity chart appears after a few minutes</div>';
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]).concat([start]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), w = 300, h = 56;
  const X = (x) => (x1 === x0 ? 0 : (x - x0) / (x1 - x0) * w), Y = (y) => (y1 === y0 ? h / 2 : h - 4 - (y - y0) / (y1 - y0) * (h - 8));
  const d = pts.map((p, i) => (i ? "L" : "M") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1)).join("");
  const last = pts[pts.length - 1][1], color = last >= start ? "var(--up)" : "var(--down)";
  return '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none" role="img" aria-label="equity over time">' +
    '<line x1="0" x2="' + w + '" y1="' + Y(start) + '" y2="' + Y(start) + '" stroke="var(--line)" stroke-dasharray="3 3"/>' +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>';
}
function render(s) {
  const ago = s.health.lastMessageAgoSec;
  const ok = ago !== null && ago < 30;
  document.getElementById("run").innerHTML = (s.paused ? "⏸ paused" : "▶ running") + " · up " + dur(s.uptimeSec);
  document.getElementById("health").innerHTML = '<span class="dot" style="background:' + (ok ? "var(--up)" : "var(--down)") + '"></span>stream ' +
    (ok ? "live" : "silent " + (ago === null ? "" : Math.round(ago) + "s")) + " · " + s.health.reconnects + " reconnects";
  document.getElementById("data").textContent = s.data.snapshotsPending + " snapshots pending · " + s.data.pathsTracked + " paths · " + s.data.tokensTracked + " tokens tracked";
  document.getElementById("books").innerHTML = s.books.map((b) => {
    const pnl = b.equity - b.start, st = b.stats;
    return '<div class="card"><h2>' + esc(b.name) + '</h2><div class="big ' + cls(pnl) + '">' + sgn(pnl) + ' SOL</div>' +
      '<div class="sub">equity ' + b.equity.toFixed(4) + " SOL · " + st.n + " trades · " + (st.n ? st.winRate.toFixed(0) + "% wins" : "no closed trades") +
      (st.profitFactor !== null && st.n ? " · PF " + st.profitFactor.toFixed(2) : "") + " · open " + b.open + "/" + b.maxOpen + "</div>" + spark(b.history, b.start) + "</div>";
  }).join("");
  const pos = s.positions;
  document.getElementById("positions").innerHTML = pos.length ? "<tr><th>strategy</th><th>token</th><th class=num>PnL</th><th class=num>value</th><th class=num>mcap</th><th class=num>held</th><th>entry reason</th></tr>" +
    pos.map((p) => "<tr><td><span class=tag>" + esc(p.strategy) + "</span></td><td>" + coin(p.mint, p.symbol) + '</td><td class="num ' + cls(p.pct) + '">' + sgn(p.pct, 1) + "%</td><td class=num>" +
      p.valueSol.toFixed(4) + "</td><td class=num>" + p.mcap.toFixed(0) + "</td><td class=num>" + dur(p.holdSec) + '</td><td class="sub">' + esc(p.reason) + "</td></tr>").join("")
    : '<tr><td class="empty">No open positions.</td></tr>';
  document.getElementById("feed").innerHTML = s.feed.length ? s.feed.map((f) => "<li><span class=sub>" + hhmm(f.t) + "</span> " +
    (f.type === "buy" ? "🟢" : f.pnl > 0 ? "✅" : "🔴") + " <span class=tag>" + esc(f.strategy) + "</span><b>" + (f.type === "buy" ? "BUY" : "SELL") + "</b> " + coin(f.mint, f.symbol) + " " +
    (f.type === "buy" ? f.sol.toFixed(3) + " SOL" : '<span class="' + cls(f.pnl) + '">' + sgn(f.pct, 1) + "% (" + sgn(f.pnl) + " SOL)</span>") +
    '<div class="sub">' + esc(f.reason) + "</div></li>").join("") : '<li class="empty">No trades yet.</li>';
  document.getElementById("leader").innerHTML = s.leader.length ? s.leader.map((l) => "<li><span class=sub>" + hhmm(l.t) + "</span> " +
    (l.isBuy ? "🟢 buy" : "🔴 sell") + " " + coin(l.mint, l.symbol) + " " + l.sol.toFixed(3) + " SOL · mcap " + l.mcap.toFixed(0) + ' <span class="tag">' + esc(l.venue) + "</span></li>").join("")
    : '<li class="empty">No leader trades since start.</li>';
  document.getElementById("watch").innerHTML = s.watching.length ? "<tr><th>token</th><th class=num>his entry</th><th class=num>target</th><th class=num>now</th><th class=num>since</th></tr>" +
    s.watching.map((w) => "<tr><td>" + coin(w.mint, w.symbol) + "</td><td class=num>" + w.leaderMcap.toFixed(0) + "</td><td class=num>" + w.target.toFixed(0) +
      '</td><td class="num ' + (w.mcapNow >= w.target ? "up" : "") + '">' + (w.mcapNow ? w.mcapNow.toFixed(0) : "-") + "</td><td class=num>" + dur(w.ageSec) + "</td></tr>").join("")
    : '<tr><td class="empty">Nothing waiting.</td></tr>';
  document.getElementById("trades").innerHTML = s.trades.length ? "<tr><th>time</th><th>strategy</th><th>token</th><th class=num>PnL</th><th>exit</th></tr>" +
    s.trades.map((t) => "<tr><td class=sub>" + hhmm(t.closedAt) + "</td><td><span class=tag>" + esc(t.strategy) + "</span></td><td>" + coin(t.mint, t.symbol) +
      '</td><td class="num ' + cls(t.pnlSol) + '">' + sgn(t.pnlPct, 1) + "%</td><td class=sub>" + esc(t.exit) + "</td></tr>").join("")
    : '<tr><td class="empty">No closed trades yet.</td></tr>';
}
let es;
function connect() {
  es = new EventSource("/events");
  es.addEventListener("state", (e) => render(JSON.parse(e.data)));
  es.onerror = () => { document.getElementById("run").textContent = "bot not reachable, retrying…"; };
}
connect();
</script></body></html>`;

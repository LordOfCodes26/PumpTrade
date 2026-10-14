// Summarize paper-trading logs.
//   npm run analyze                 # every data/trades_<strategy>.csv
//   npm run analyze -- some.csv
import { existsSync, readdirSync, readFileSync } from "node:fs";

interface Trade {
  pnlSol: number;
  pnlPct: number;
  holdSec: number;
  exit: string; // exit type without the percentage, e.g. "stop loss"
  ageSec: number; // token age at entry
  buyers: number;
  inflowSol: number;
  mcapSol: number; // market cap at entry (newer logs only)
  devSold: boolean;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\r") continue; // tolerate CRLF (Python csv module)
    else if (c === "\n") row.push(cell), rows.push(row), (row = []), (cell = "");
    else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows;
}

function load(path: string): Trade[] {
  const [header, ...rows] = parseCsv(readFileSync(path, "utf8"));
  const col = (name: string) => header.indexOf(name);
  return rows.filter((r) => r.length === header.length).map((r) => {
    const entry = r[col("entry_reason")];
    // entry reason looks like "15 buys / 15 buyers / +3.81 SOL in 6s"
    const m = entry.match(/(\d+) buyers \/ ([+-][\d.]+) SOL in (\d+)s/);
    const mc = entry.match(/mcap (\d+) SOL/);
    return {
      pnlSol: Number(r[col("pnl_sol")]),
      pnlPct: Number(r[col("pnl_pct")]),
      holdSec: Number(r[col("hold_sec")]),
      exit: r[col("exit_reason")].split(" · ")[0].replace(/\s*[+-]\d+%$/, ""),
      buyers: m ? Number(m[1]) : NaN,
      inflowSol: m ? Number(m[2]) : NaN,
      ageSec: m ? Number(m[3]) : NaN,
      mcapSol: mc ? Number(mc[1]) : NaN,
      devSold: entry.includes("dev sold"),
    };
  });
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const sign = (x: number, d = 4) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;

function stats(ts: Trade[]) {
  const wins = ts.filter((t) => t.pnlSol > 0);
  const losses = ts.filter((t) => t.pnlSol <= 0);
  const grossWin = sum(wins.map((t) => t.pnlSol));
  const grossLoss = -sum(losses.map((t) => t.pnlSol));
  return {
    n: ts.length,
    winRate: ts.length ? (wins.length / ts.length) * 100 : 0,
    pnl: sum(ts.map((t) => t.pnlSol)),
    avgPct: ts.length ? sum(ts.map((t) => t.pnlPct)) / ts.length : 0,
    profitFactor: grossLoss ? grossWin / grossLoss : Infinity,
    avgHold: ts.length ? sum(ts.map((t) => t.holdSec)) / ts.length : 0,
  };
}

function table(title: string, groups: [string, Trade[]][]): void {
  console.log(`\n${title}`);
  console.log("  group              n   win%    pnl SOL   avg %   PF     hold");
  for (const [name, ts] of groups) {
    if (!ts.length) continue;
    const s = stats(ts);
    const pf = Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "inf";
    console.log(
      `  ${name.padEnd(16)} ${String(s.n).padStart(3)}  ${s.winRate.toFixed(0).padStart(4)}%  ${sign(s.pnl).padStart(9)}` +
        `  ${sign(s.avgPct, 1).padStart(6)}  ${pf.padStart(5)}  ${s.avgHold.toFixed(0).padStart(5)}s`,
    );
  }
}

function bucket(ts: Trade[], key: (t: Trade) => number, edges: number[], unit: string): [string, Trade[]][] {
  const out: [string, Trade[]][] = [];
  for (let i = 0; i <= edges.length; i++) {
    const lo = i === 0 ? -Infinity : edges[i - 1];
    const hi = i === edges.length ? Infinity : edges[i];
    const name = i === 0 ? `< ${hi}${unit}` : i === edges.length ? `>= ${lo}${unit}` : `${lo}-${hi}${unit}`;
    out.push([name, ts.filter((t) => key(t) >= lo && key(t) < hi)]);
  }
  return out;
}

function report(path: string): void {
  const trades = load(path);
  if (!trades.length) return void console.log(`\n${path}: no trades yet`);
  table(`${path}: overall`, [["all", trades]]);
  table("by exit", [...new Set(trades.map((t) => t.exit))].map((e) => [e, trades.filter((t) => t.exit === e)]));
  table("by token age at entry", bucket(trades, (t) => t.ageSec, [10, 60, 300, 900], "s"));
  table("by unique buyers at entry", bucket(trades, (t) => t.buyers, [10, 25, 50], ""));
  table("by net SOL inflow at entry", bucket(trades, (t) => t.inflowSol, [3, 5, 10, 20], " SOL"));
  if (trades.some((t) => !Number.isNaN(t.mcapSol))) table("by market cap at entry", bucket(trades, (t) => t.mcapSol, [40, 60, 90, 120], " SOL"));
  table("by creator sold before entry", [["creator sold", trades.filter((t) => t.devSold)], ["creator holding", trades.filter((t) => !t.devSold)]]);
}

const paths = process.argv.length > 2
  ? process.argv.slice(2)
  : existsSync("data") ? readdirSync("data").filter((f) => /^trades_[a-z]+\.csv$/.test(f)).map((f) => `data/${f}`) : [];
if (!paths.length) console.log("no trade logs found (data/trades_<strategy>.csv)");
for (const p of paths) report(p);
console.log("\nPF = profit factor (gross wins / gross losses); > 1 means profitable.");

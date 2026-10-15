// Why does the leader pick the tokens it picks? Compares data/snapshots.csv rows the leader
// bought with the ones it skipped, feature by feature, and shows how both groups did afterwards.
//   npm run leader
//   npm run leader -- some/snapshots.csv
import { readFileSync } from "node:fs";

const path = process.argv[2] ?? "data/snapshots.csv";
const [header, ...lines] = readFileSync(path, "utf8").trim().split("\n");
const cols = header.split(",");
const rows = lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])) as Record<string, string>);
const num = (r: Record<string, string>, k: string) => (r[k] === "" || r[k] === undefined ? NaN : Number(r[k]));
const maxMcap = (r: Record<string, string>) => num(r, r.max_mcap !== undefined ? "max_mcap" : "max_mcap_1h"); // older files: 1h columns
const horizon = rows.length ? (rows[0].horizon_min ?? "60") : "60";

const complete = rows.filter((r) => r.complete === "1");
const picked = rows.filter((r) => r.leader_bought === "1");
const skipped = rows.filter((r) => r.leader_bought !== "1");
console.log(`${path}: ${rows.length} crossings (${complete.length} with full ${horizon}-min outcome), leader bought ${picked.length}`);
if (picked.length < 10) console.log(`⚠️  only ${picked.length} leader picks so far; let it collect more (aim for 30+) before trusting the comparison`);

const q = (xs: number[], p: number) => {
  const s = xs.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN;
};
const fmt = (x: number) => (Number.isNaN(x) ? "-" : Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(1));
const range = (xs: number[]) => `${fmt(q(xs, 0.25)).padStart(6)} ${fmt(q(xs, 0.5)).padStart(6)} ${fmt(q(xs, 0.75)).padStart(6)}`;

const features: [string, (r: Record<string, string>) => number][] = [
  ["age (min)", (r) => num(r, "age_sec") / 60],
  ["mcap at cross", (r) => num(r, "mcap")],
  ["high seen (mcap)", (r) => num(r, "ath_mcap_seen")],
  ["below high %", (r) => num(r, "drawdown_from_ath_pct")],
  ["trades 5m", (r) => num(r, "trades_5m")],
  ["buy SOL 5m", (r) => num(r, "buy_sol_5m")],
  ["sell SOL 5m", (r) => num(r, "sell_sol_5m")],
  ["buy/sell ratio 5m", (r) => num(r, "buy_sol_5m") / Math.max(0.01, num(r, "sell_sol_5m"))],
  ["unique buyers", (r) => num(r, "unique_buyers_seen")],
];

function compare(title: string, a: [string, typeof rows], b: [string, typeof rows]): void {
  console.log(`\n${title}   (25th / median / 75th percentile)`);
  console.log(`  ${"feature".padEnd(18)} ${a[0].padStart(20)}   ${b[0].padStart(20)}`);
  for (const [name, f] of features) console.log(`  ${name.padEnd(18)} ${range(a[1].map(f))}   ${range(b[1].map(f))}`);
  const devSold = (rs: typeof rows) => {
    const known = rs.filter((r) => r.dev_sold !== "");
    return known.length ? `${((known.filter((r) => r.dev_sold === "1").length / known.length) * 100).toFixed(0)}% (n=${known.length})` : "-";
  };
  console.log(`  ${"creator sold".padEnd(18)} ${devSold(a[1]).padStart(20)}   ${devSold(b[1]).padStart(20)}`);
}

function outcomes(name: string, rs: typeof rows): void {
  const done = rs.filter((r) => r.complete === "1");
  if (!done.length) return void console.log(`  ${name.padEnd(10)} no complete rows yet`);
  const pct = (k: string) => `${((done.filter((r) => r.first_hit === k).length / done.length) * 100).toFixed(0)}%`;
  console.log(
    `  ${name.padEnd(10)} n=${String(done.length).padEnd(5)} reached take-profit first ${pct("up").padStart(4)} · ` +
      `stop first ${pct("down").padStart(4)} · neither ${pct("neither").padStart(4)} · median high ${fmt(q(done.map(maxMcap), 0.5))} SOL`,
  );
}

compare("Leader picks vs skipped tokens", ["leader bought", picked], ["skipped", skipped]);
console.log(`\nWhat happened in the ${horizon} minutes after the crossing`);
outcomes("bought", picked);
outcomes("skipped", skipped);

// Independent of the leader: which features separate tokens that ran from ones that died?
const up = complete.filter((r) => r.first_hit === "up");
const down = complete.filter((r) => r.first_hit === "down");
if (up.length && down.length) compare("All tokens: ran to take-profit vs hit stop first", ["ran (up)", up], ["died (down)", down]);

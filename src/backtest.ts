// Replay recorded price paths (data/paths/*.jsonl) through strategy variants and rank them.
//   npm run backtest                       # all presets on all recorded days
//   npm run backtest -- --detail callout-2x  # per-trade list for one preset
//   npm run backtest -- data/paths/2026-10-16.jsonl
//
// Fills: price is proportional to market cap; each fill pays the pump.fun fee and a slippage
// penalty (our own 0.1 SOL size barely moves the curve). Points are recorded every 2% move, so
// stops fill at the first recorded price past them, like a real gap.
import { readdirSync, readFileSync } from "node:fs";

const FEE = 0.0125;
const SLIP = 0.02;
const SIZE_SOL = 0.1;

interface Start { mint: string; t: number; m: number; sym: string; age: number; exact: number; ath: number; tr5: number; b5: number; s5: number; buyers: number; dev: number; why: string }
interface Ev { t: number; m: number; k: "p" | "lb" | "ls" | "grad"; share?: number; sol?: number }
interface Seg { start: Start; evs: Ev[]; grad: boolean }

// ---------- load ----------
function load(files: string[]): Seg[] {
  const segs: Seg[] = [];
  const open = new Map<string, Seg>();
  for (const f of files) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line) continue;
      let o: any;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.k === "start") {
        const seg: Seg = { start: o, evs: [{ t: o.t, m: o.m, k: "p" }], grad: false };
        segs.push(seg);
        open.set(o.mint, seg);
        continue;
      }
      const seg = open.get(o.mint);
      if (!seg) continue;
      if (o.k === "grad") {
        seg.grad = true;
        seg.evs.push({ t: o.t, m: seg.evs.at(-1)!.m, k: "grad" });
        open.delete(o.mint);
      } else seg.evs.push({ t: o.t, m: o.m, k: o.k, share: o.share, sol: o.sol });
    }
  }
  for (const s of segs) s.evs.sort((a, b) => a.t - b.t); // sells are written after an async balance lookup
  return segs;
}

// ---------- strategy spec ----------
interface Spec {
  name: string;
  entry:
    | { kind: "leader"; maxLeaderMcap?: number; minLeaderSol?: number }
    | { kind: "callout"; mult: number; maxMult: number; maxLeaderMcap?: number }
    | { kind: "cross"; filter: (s: Start) => boolean };
  stopMcap?: number;
  stopAtLeaderEntry?: boolean;
  stopPct?: number;
  tpMcap?: number;
  tpX?: number; // take profit at entry * tpX
  partial?: { atX: number; frac: number }; // sell part at entry * atX
  trail?: { afterX: number; pct: number }; // once entry * afterX is reached, exit pct below the high
  noNewHighMin?: number; // exit if no new high for this long
  maxHoldMin?: number;
  withLeader?: "proportional" | "all"; // follow leader sells
  holdThroughMigration?: boolean; // keep holding on PumpSwap instead of selling at migration
}

interface Trade { mint: string; sym: string; pnl: number; ret: number; holdMin: number; exit: string }

function simulate(seg: Seg, sp: Spec): Trade | null {
  const evs = seg.evs;
  let i0 = -1, entryM = 0, leaderEntry = 0;
  const e = sp.entry;
  if (e.kind === "cross") {
    if (seg.start.why !== "cross" || !e.filter(seg.start)) return null;
    i0 = 0;
    entryM = evs[0].m;
  } else {
    const lb = evs.findIndex((x) => x.k === "lb");
    if (lb < 0) return null;
    leaderEntry = evs[lb].m;
    if (e.maxLeaderMcap && leaderEntry > e.maxLeaderMcap) return null;
    if (e.kind === "leader") {
      if (e.minLeaderSol && (evs[lb].sol ?? 0) < e.minLeaderSol) return null;
      i0 = lb;
      entryM = leaderEntry; // we buy right after its trade
    } else {
      for (let i = lb + 1; i < evs.length; i++) {
        if (evs[i].k === "ls" && (evs[i].share ?? 0) >= 0.95) return null; // leader out before the 2x
        const x = evs[i].m / leaderEntry;
        if (x >= e.mult && x <= e.maxMult) { i0 = i; entryM = evs[i].m; break; }
      }
      if (i0 < 0) return null;
    }
  }

  const t0 = evs[i0].t;
  let left = 1; // fraction of the position still held
  let proceeds = 0; // in units of entry value
  let high = entryM, highT = t0, partialDone = false, trailOn = false;
  const sellAt = (m: number, frac: number) => {
    proceeds += frac * (m / entryM) * (1 - FEE) * (1 - SLIP);
    left -= frac;
  };
  let exit = "end of data", lastT = t0;
  for (let i = i0 + 1; i < evs.length && left > 1e-9; i++) {
    const x = evs[i], m = x.m;
    lastT = x.t;
    if (m > high) { high = m; highT = x.t; }
    if (x.k === "grad") {
      if (!sp.holdThroughMigration) { sellAt(m, left); exit = "migration"; break; }
      continue;
    }
    const stop = Math.max(sp.stopMcap ?? 0, sp.stopAtLeaderEntry ? leaderEntry : 0, sp.stopPct ? entryM * (1 - sp.stopPct / 100) : 0);
    if (stop && m <= stop) { sellAt(m, left); exit = "stop"; break; }
    if (sp.tpMcap && m >= sp.tpMcap) { sellAt(m, left); exit = "take profit"; break; }
    if (sp.tpX && m >= entryM * sp.tpX) { sellAt(m, left); exit = "take profit"; break; }
    if (sp.partial && !partialDone && m >= entryM * sp.partial.atX) { sellAt(m, Math.min(left, sp.partial.frac)); partialDone = true; }
    if (sp.trail) {
      if (high >= entryM * sp.trail.afterX) trailOn = true;
      if (trailOn && m <= high * (1 - sp.trail.pct / 100)) { sellAt(m, left); exit = "trailing stop"; break; }
    }
    if (x.k === "ls" && sp.withLeader) {
      const share = x.share ?? 1;
      if (share >= 0.95) { sellAt(m, left); exit = "leader sold"; break; } // leader is out
      if (sp.withLeader === "proportional") sellAt(m, left * share); // "all": ignore partial sells
    }
    if (sp.noNewHighMin && x.t - highT > sp.noNewHighMin * 60_000) { sellAt(m, left); exit = "no new high"; break; }
    if (sp.maxHoldMin && x.t - t0 > sp.maxHoldMin * 60_000) { sellAt(m, left); exit = "max hold"; break; }
  }
  if (left > 1e-9) sellAt(evs.at(-1)!.m, left); // mark to market at the end of the recording
  const ret = proceeds * (1 - FEE) * (1 - SLIP) - 1; // entry costs too
  return { mint: seg.start.mint, sym: seg.start.sym, pnl: ret * SIZE_SOL, ret, holdMin: (lastT - t0) / 60_000, exit };
}

// ---------- presets ----------
const leaderMain = { kind: "leader" as const, maxLeaderMcap: 60, minLeaderSol: 0.2 };
const presets: Spec[] = [
  // copy the leader's entries
  { name: "copy: follow sells", entry: leaderMain, withLeader: "proportional", stopPct: 50, maxHoldMin: 720 },
  { name: "copy: his exits (30/300)", entry: leaderMain, stopMcap: 30, tpMcap: 300 },
  { name: "copy: 30 stop, hold to migration", entry: leaderMain, stopMcap: 30 },
  { name: "copy: 30 stop + trail 30% after 2x", entry: leaderMain, stopMcap: 30, trail: { afterX: 2, pct: 30 } },
  { name: "copy: 30 stop + 1/3 at 2x + migration", entry: leaderMain, stopMcap: 30, partial: { atX: 2, frac: 1 / 3 } },
  { name: "copy: 30 stop + no new high 60m", entry: leaderMain, stopMcap: 30, noNewHighMin: 60 },
  { name: "copy: 30 stop + no new high 180m", entry: leaderMain, stopMcap: 30, noNewHighMin: 180 },
  { name: "copy: 35 stop + trail 40% after 3x", entry: leaderMain, stopMcap: 35, trail: { afterX: 3, pct: 40 } },
  { name: "copy: follow sells, hold through migration", entry: leaderMain, withLeader: "proportional", stopPct: 50, maxHoldMin: 720, holdThroughMigration: true },
  { name: "copy: 30 stop + trail 30% after 2x, through migration", entry: leaderMain, stopMcap: 30, trail: { afterX: 2, pct: 30 }, holdThroughMigration: true },
  // the leader's callout advice
  { name: "callout 2x: stop at his entry, migration", entry: { kind: "callout", mult: 2, maxMult: 2.5, maxLeaderMcap: 60 }, stopAtLeaderEntry: true, withLeader: "all" },
  { name: "callout 2x: stop -30%, migration", entry: { kind: "callout", mult: 2, maxMult: 2.5, maxLeaderMcap: 60 }, stopPct: 30 },
  { name: "callout 2x: stop his entry + trail 30% after 1.5x", entry: { kind: "callout", mult: 2, maxMult: 2.5, maxLeaderMcap: 60 }, stopAtLeaderEntry: true, trail: { afterX: 1.5, pct: 30 } },
  { name: "callout 2x: stop his entry + trail 30% after 3x, through migration", entry: { kind: "callout", mult: 2, maxMult: 2.5, maxLeaderMcap: 60 }, stopAtLeaderEntry: true, trail: { afterX: 3, pct: 30 }, holdThroughMigration: true },
  { name: "callout 1.5x: stop his entry, migration", entry: { kind: "callout", mult: 1.5, maxMult: 1.9, maxLeaderMcap: 60 }, stopAtLeaderEntry: true, withLeader: "all" },
  // our own selection at the 45 SOL crossing (no leader needed)
  { name: "cross: any, 30/300", entry: { kind: "cross", filter: () => true }, stopMcap: 30, tpMcap: 300 },
  { name: "cross: age>=60m, 30/300", entry: { kind: "cross", filter: (s) => s.age >= 3600 }, stopMcap: 30, tpMcap: 300 },
  { name: "cross: age>=60m buyers>=10, 30/300", entry: { kind: "cross", filter: (s) => s.age >= 3600 && s.buyers >= 10 }, stopMcap: 30, tpMcap: 300 },
  { name: "cross: age>=60m buyers>=10 sells>0, 30/300", entry: { kind: "cross", filter: (s) => s.age >= 3600 && s.buyers >= 10 && s.s5 > 0 }, stopMcap: 30, tpMcap: 300 },
  { name: "cross: age>=60m buyers>=10 sells>0, 30 + no new high 120m", entry: { kind: "cross", filter: (s) => s.age >= 3600 && s.buyers >= 10 && s.s5 > 0 }, stopMcap: 30, noNewHighMin: 120 },
];

// ---------- report ----------
function summarize(trades: Trade[]) {
  const wins = trades.filter((t) => t.pnl > 0);
  const gw = wins.reduce((a, t) => a + t.pnl, 0);
  const gl = -trades.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0);
  const holds = trades.map((t) => t.holdMin).sort((a, b) => a - b);
  return {
    n: trades.length,
    win: trades.length ? (wins.length / trades.length) * 100 : 0,
    pnl: trades.reduce((a, t) => a + t.pnl, 0),
    avg: trades.length ? (trades.reduce((a, t) => a + t.ret, 0) / trades.length) * 100 : 0,
    pf: gl ? gw / gl : gw ? Infinity : NaN,
    best: trades.length ? Math.max(...trades.map((t) => t.ret)) * 100 : 0,
    hold: holds.length ? holds[Math.floor(holds.length / 2)] : 0,
  };
}

const args = process.argv.slice(2);
const detail = args.includes("--detail") ? args[args.indexOf("--detail") + 1] : null;
const fileArgs = args.filter((a, i) => a.endsWith(".jsonl") && args[i - 1] !== "--detail");
const files = fileArgs.length ? fileArgs : readdirSync("data/paths").filter((f) => f.endsWith(".jsonl")).sort().map((f) => `data/paths/${f}`);
const segs = load(files);
const hours = segs.length ? (Math.max(...segs.map((s) => s.evs.at(-1)!.t)) - Math.min(...segs.map((s) => s.start.t))) / 3600_000 : 0;
console.log(`${files.length} file(s), ${segs.length} recorded tokens over ${hours.toFixed(1)} h, ${segs.filter((s) => s.evs.some((e) => e.k === "lb")).length} with a leader buy, ${segs.filter((s) => s.grad).length} migrated`);
console.log(`fills: fee ${FEE * 100}% + slippage ${SLIP * 100}% per side, ${SIZE_SOL} SOL per trade\n`);

const rows = presets.map((sp) => {
  const trades = segs.map((s) => simulate(s, sp)).filter((t): t is Trade => t !== null);
  return { sp, trades, s: summarize(trades) };
}).sort((a, b) => b.s.pnl - a.s.pnl);

console.log(`${"strategy".padEnd(58)} ${"n".padStart(5)} ${"win%".padStart(5)} ${"pnl SOL".padStart(8)} ${"avg%".padStart(7)} ${"PF".padStart(5)} ${"best%".padStart(7)} ${"hold".padStart(6)}`);
for (const { sp, s } of rows) {
  const pf = Number.isFinite(s.pf) ? s.pf.toFixed(2) : s.n ? "inf" : "-";
  console.log(`${sp.name.padEnd(58)} ${String(s.n).padStart(5)} ${s.win.toFixed(0).padStart(5)} ${s.pnl.toFixed(3).padStart(8)} ${s.avg.toFixed(1).padStart(7)} ${pf.padStart(5)} ${s.best.toFixed(0).padStart(7)} ${(s.hold.toFixed(0) + "m").padStart(6)}`);
}
console.log("\nPF = profit factor (gross wins / gross losses). Small samples are noisy: check n before trusting a row.");

if (detail) {
  const r = rows.find((x) => x.sp.name.startsWith(detail));
  if (!r) console.log(`\nno preset starting with "${detail}"`);
  else {
    console.log(`\n${r.sp.name}: trades`);
    for (const t of r.trades.sort((a, b) => b.ret - a.ret)) {
      console.log(`  ${(t.sym || t.mint.slice(0, 8)).padEnd(12)} ${(t.ret * 100).toFixed(1).padStart(7)}%  ${t.exit.padEnd(14)} ${t.holdMin.toFixed(0).padStart(5)}m  ${t.mint}`);
    }
  }
}

// Record price paths for backtesting. A token starts being recorded when it crosses the trigger
// market cap (45 SOL) or when a leader buys it, and is followed for 12 hours; after migration it
// continues with PumpSwap prices. Lines go to data/paths/YYYY-MM-DD.jsonl:
//   {"k":"start","mint","t","m","sym","age","exact","ath","tr5","b5","s5","buyers","dev","why"}
//   {"k":"p","mint","t","m"}                      price point (market cap, SOL)
//   {"k":"lb"|"ls","mint","t","m","w","sol","share"}   leader buy / sell (share = part of its bag sold, from its on-chain balance)
//   {"k":"grad","mint","t"}                       curve completed (migration); later points are PumpSwap
import { appendFile, mkdirSync } from "node:fs";
import type { Market, MintState } from "./market";
import { toSol } from "./pump/curve";
import type { TradeEvent } from "./pump/events";

const HORIZON_MS = 12 * 3600_000;
const MOVE = 0.02; // write a point when market cap moved 2% since the last one...
const HEARTBEAT_MS = 30_000; // ...or this long passed (on the next trade)

interface Tracked {
  until: number;
  lastT: number;
  lastM: number;
}

export class PathRecorder {
  private tracked = new Map<string, Tracked>();
  private leaderBags = new Map<string, bigint>(); // `${leader}:${mint}` -> tokens
  private buf: string[] = [];

  constructor(
    private market: Market,
    private triggerMcap: number,
    private leaders: Set<string>,
    private remaining?: (t: TradeEvent) => Promise<bigint | null>, // leader balance after a sell, from the chain
  ) {
    mkdirSync("data/paths", { recursive: true });
    setInterval(() => this.flush(), 2_000).unref();
  }

  private write(o: object): void {
    this.buf.push(JSON.stringify(o));
  }

  flush(): void {
    if (!this.buf.length) return;
    const file = `data/paths/${new Date().toISOString().slice(0, 10)}.jsonl`;
    const data = this.buf.join("\n") + "\n";
    this.buf = [];
    appendFile(file, data, () => {});
  }

  private start(s: MintState, why: string): void {
    const now = Date.now();
    const age = this.market.ageSec(s);
    const r = this.market.recent(s);
    this.tracked.set(s.mint, { until: now + HORIZON_MS, lastT: now, lastM: s.mcap });
    this.write({
      k: "start", mint: s.mint, t: now, m: +s.mcap.toFixed(2), sym: s.create?.symbol ?? "",
      age: Math.round(age.sec), exact: age.exact ? 1 : 0, ath: +s.athMcap.toFixed(2),
      tr5: r.trades, b5: +r.buySol.toFixed(2), s5: +r.sellSol.toFixed(2), buyers: s.buyers.size,
      dev: s.create ? (s.devSold ? 1 : 0) : -1, why,
    });
  }

  onTrade(s: MintState, t: TradeEvent): void {
    const now = Date.now();
    const isLeader = this.leaders.has(t.user);
    let tr = this.tracked.get(s.mint);
    if (tr && now > tr.until) {
      this.tracked.delete(s.mint);
      tr = undefined;
    }
    if (!tr && ((s.prevMcap < this.triggerMcap && s.mcap >= this.triggerMcap) || (isLeader && t.isBuy))) {
      this.start(s, isLeader && t.isBuy ? "leader" : "cross");
      tr = this.tracked.get(s.mint)!;
    }
    if (isLeader) {
      const key = `${t.user}:${t.mint}`;
      const held = this.leaderBags.get(key) ?? 0n;
      let share = 0;
      if (t.isBuy) this.leaderBags.set(key, held + t.tokenAmount);
      else {
        share = held > 0n ? Math.min(1, Number(t.tokenAmount) / Number(held)) : 1;
        if (held > t.tokenAmount) this.leaderBags.set(key, held - t.tokenAmount);
        else this.leaderBags.delete(key);
      }
      if (tr) {
        const line = { k: t.isBuy ? "lb" : "ls", mint: s.mint, t: now, m: +s.mcap.toFixed(2), w: t.user, sol: +toSol(t.solAmount).toFixed(3), share: +share.toFixed(3) };
        if (!t.isBuy && this.remaining) {
          // Our tally misses buys made before we watched; the chain knows the real remainder.
          void this.remaining(t).then((rem) => {
            if (rem !== null) line.share = +(Number(t.tokenAmount) / Number(t.tokenAmount + rem)).toFixed(3);
            this.write(line);
          });
        } else this.write(line);
        tr.lastT = now;
        tr.lastM = s.mcap;
        return;
      }
    }
    if (!tr) return;
    if (Math.abs(s.mcap / tr.lastM - 1) >= MOVE || now - tr.lastT >= HEARTBEAT_MS) {
      this.write({ k: "p", mint: s.mint, t: now, m: +s.mcap.toFixed(2) });
      tr.lastT = now;
      tr.lastM = s.mcap;
    }
  }

  onGraduate(mint: string): void {
    if (!this.tracked.has(mint)) return;
    this.write({ k: "grad", mint, t: Date.now() }); // keep following: PumpSwap prices come next
  }

  isTracked(mint: string): boolean {
    const tr = this.tracked.get(mint);
    if (tr && Date.now() > tr.until) this.tracked.delete(mint);
    return this.tracked.has(mint);
  }

  get size(): number {
    return this.tracked.size;
  }
}
